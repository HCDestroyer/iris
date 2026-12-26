"use client";

import { avisar } from "@iris/ui";
import type { EstadoChat, MensajeVista, MotorChat, VistaConversacion } from "@iris/sync/chat";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { EliminacionesDiferidas, ESPERA_DESHACER_MS } from "@/lib/chat/eliminar-diferido";
import { abrirChatPanel } from "@/lib/chat/motor";
import { contadoresFiltros, hayPunto, type FiltroChat } from "@/lib/chat/presentacion";
import { eliminarAlSalir, mencionesDe, pedirResumen, type ResumenChat } from "@/lib/chat/api";
import { useSesion } from "@/lib/sesion";

/*
 * Chat del equipo en el panel: un solo motor (y una sola lista de conversaciones) para el panel
 * lateral, la página «Equipo» y la pestaña de la orden. Vive con la sesión y la empresa activa: al
 * cambiar de empresa se vuelve a montar.
 */

/** Cuánto puede durar «conectando» antes de decir «Reconectando…» (un flujo nuevo tarda ~1 s). */
const GRACIA_RECONEXION_MS = 4_000;
/** Respiro antes de volver a pedir `GET /resumen` tras un cambio (§2.1). */
const RESPIRO_RESUMEN_MS = 1_000;

export type EstadoEnVivo = "en_vivo" | "conectando" | "reconectando" | "sin_conexion" | "sesion";

type ContextoChatEquipo = {
    motor: MotorChat;
    estado: EstadoChat;
    yoId: number;
    puedeEnviar: boolean;
    puedeSupervisar: boolean;
    /** `GET /resumen`, o null si aún no llega o falló (entonces cuenta lo cargado). */
    resumen: ResumenChat | null;
    contadores: Record<FiltroChat, number>;
    /** Hay algo nuevo sin número (un punto). */
    punto: boolean;
    enVivo: EstadoEnVivo;
    reintentar: () => void;
    /** Mensajes que se ven eliminados mientras dura su «Deshacer». */
    eliminando: ReadonlySet<string>;
    /** Eliminar un mensaje propio con 5 s para «Deshacer» (vuelve a comprobar el plazo). */
    eliminar: (m: MensajeVista) => void;
    /**
     * Manda ya lo pendiente de eliminar por la cola del motor (verifica la sesión) y espera, como
     * mucho 3 s, a que salga. Lo llama «Cerrar sesión» antes de cerrarla.
     */
    vaciar: () => Promise<void>;
    /** Panel lateral: abierto y la conversación que muestra (null = la lista). */
    panel: { abierto: boolean; conversacion: number | null };
    abrirPanel: (conversacion?: number | null) => void;
    cerrarPanel: () => void;
    elegirEnPanel: (conversacion: number | null) => void;
    /**
     * Lo escrito y sin enviar por conversación, solo en memoria de esta pestaña (se pierde al
     * recargar y al cambiar de usuario o de empresa): cerrar y volver a abrir el panel lo conserva.
     */
    borradores: Map<number, BorradorChat>;
};

/** Texto sin enviar del compositor y las menciones ya elegidas. */
export type BorradorChat = { texto: string; elegidos: { id: number; nombre: string }[] };

const Contexto = createContext<ContextoChatEquipo | null>(null);

/** El chat del equipo, o null sin `chat.ver` (o mientras arranca). */
export function useChatEquipo(): ContextoChatEquipo | null {
    return useContext(Contexto);
}

export function useConversacionChat(motor: MotorChat, id: number): VistaConversacion {
    const obtener = useCallback(() => motor.obtenerConversacion(id), [motor, id]);
    return useSyncExternalStore(motor.suscribir, obtener, obtener);
}

/**
 * Arranque del chat: `null` sin permiso o cuando ya arrancó. `sin_empresa`: tiene `chat.ver` pero
 * no hay empresa activa (el chat es de cada empresa).
 */
type Arranque = { estado: "cargando" } | { estado: "error"; error: unknown; reintentar: () => void } | { estado: "sin_empresa" };
const ContextoArranque = createContext<Arranque | null>(null);
const SIN_EMPRESA: Arranque = { estado: "sin_empresa" };

/** Si el chat no pudo arrancar, aún arranca o falta la empresa: para decirlo con «Reintentar» o «Elegir». */
export function useArranqueChat(): Arranque | null {
    return useContext(ContextoArranque);
}

/**
 * Monta el chat solo con `chat.ver` y la empresa resuelta. Sin permiso deja pasar a los hijos; con
 * permiso y sin empresa activa (hay varias y falta elegir, o no tiene ninguna) lo dice en el
 * arranque (`sin_empresa`), para que el ícono se vea y explique por qué no abre.
 */
export function ProveedorChatEquipo({ children }: { children: ReactNode }) {
    const { yo, puede } = useSesion();
    if (!puede(["chat.ver"])) return children;
    if (yo.modoEmpresa !== "sin_conector" && yo.empresaActiva === undefined) {
        return <ContextoArranque.Provider value={SIN_EMPRESA}>{children}</ContextoArranque.Provider>;
    }
    return (
        <ConMotor key={`${yo.usuario.id}-${yo.empresaActiva?.id ?? 0}`} usuarioId={yo.usuario.id} empresaId={yo.empresaActiva?.id}>
            {children}
        </ConMotor>
    );
}

/** Lo que dura como mucho «vaciar» antes de seguir (cerrar sesión no espera más). */
const TOPE_VACIAR_MS = 3_000;

function ConMotor({ usuarioId, empresaId, children }: { usuarioId: number; empresaId: number | undefined; children: ReactNode }) {
    const [abierto, setAbierto] = useState<{ intento: number; motor: MotorChat } | { intento: number; error: unknown } | null>(null);
    const [intento, setIntento] = useState(0);
    useEffect(() => {
        let vivo = true;
        let motor: MotorChat | null = null;
        abrirChatPanel({ usuarioId, empresaId }).then(
            (c) => {
                if (!vivo) return;
                motor = c;
                setAbierto({ intento, motor: c });
            },
            (error: unknown) => {
                if (vivo) setAbierto({ intento, error });
            },
        );
        return () => {
            vivo = false;
            motor?.detener();
        };
    }, [usuarioId, empresaId, intento]);
    const reintentar = useCallback(() => setIntento((i) => i + 1), []);
    const actual = abierto?.intento === intento ? abierto : null;
    const arranque = useMemo<Arranque>(
        () => (actual && "error" in actual ? { estado: "error", error: actual.error, reintentar } : { estado: "cargando" }),
        [actual, reintentar],
    );
    const motor = actual && "motor" in actual ? actual.motor : null;
    const [chat, setChat] = useState<ContextoChatEquipo | null>(null);
    // Los hijos son el panel entero. Van siempre en el mismo lugar del árbol: si al arrancar el motor (o al
    // reintentar) cambiara lo que los envuelve, la pantalla se montaría otra vez y se perdería lo escrito.
    return (
        <ContextoArranque.Provider value={motor ? null : arranque}>
            <Contexto.Provider value={motor ? chat : null}>{children}</Contexto.Provider>
            {motor ? <ChatActivo motor={motor} yoId={usuarioId} empresaId={empresaId} publicar={setChat} /> : null}
        </ContextoArranque.Provider>
    );
}

/** El chat ya arrancado: vive junto al panel (no lo envuelve) y publica su valor. */
function ChatActivo({ motor, yoId, empresaId, publicar }: { motor: MotorChat; yoId: number; empresaId: number | undefined; publicar: (valor: ContextoChatEquipo | null) => void }) {
    const { puede } = useSesion();
    const estado = useSyncExternalStore(motor.suscribir, motor.obtenerEstado, motor.obtenerEstado);

    // Ciclo de vida: envío siempre; tiempo real solo con la pestaña a la vista.
    useEffect(() => {
        motor.establecerConexion(navigator.onLine);
        if (document.visibilityState === "visible") motor.primerPlano();
        else motor.segundoPlano();
        motor.iniciar();
        const enLinea = () => motor.establecerConexion(true);
        const sinLinea = () => motor.establecerConexion(false);
        const visible = () => (document.visibilityState === "visible" ? motor.primerPlano() : motor.segundoPlano());
        window.addEventListener("online", enLinea);
        window.addEventListener("offline", sinLinea);
        document.addEventListener("visibilitychange", visible);
        return () => {
            window.removeEventListener("online", enLinea);
            window.removeEventListener("offline", sinLinea);
            document.removeEventListener("visibilitychange", visible);
            motor.detener();
        };
    }, [motor]);

    // «Eliminar» con 5 s para «Deshacer» (§3.1). El plazo se vuelve a comprobar al pedirlo y al salir.
    const [, setVersionEliminando] = useState(0);
    // Eliminaciones que pasaron su «Deshacer» y se están encolando en el motor (guardar es async):
    // `vaciar` las espera antes de mandar la cola, para que ninguna quede detrás de cerrar sesión.
    const [encolando] = useState(() => new Set<Promise<void>>());
    const eliminaciones = useMemo(
        () =>
            new EliminacionesDiferidas({
                ejecutar: (id) => {
                    const p: Promise<void> = motor
                        .eliminar(id)
                        .catch((e: unknown) => {
                            avisar({ tono: "error", titulo: "No se pudo eliminar el mensaje", descripcion: e instanceof Error ? e.message : undefined });
                        })
                        .finally(() => encolando.delete(p));
                    encolando.add(p);
                },
                alVencer: () => avisar({ tono: "error", titulo: "No se eliminó el mensaje", descripcion: "Ya pasaron los 15 minutos para eliminarlo: sigue visible para todos." }),
                // La empresa de este chat (fija), nunca la activa al momento de salir.
                alSalir: (id) => eliminarAlSalir(id, empresaId),
                alCambiar: () => setVersionEliminando((v) => v + 1),
            }),
        [motor, empresaId, encolando],
    );
    /*
     * Antes de cerrar sesión (o al ocultar la pestaña): lo que espera su «Deshacer» se encola ya, se
     * esperan las que se están encolando y se manda la cola del motor **siempre** (aunque no haya
     * nada esperando aquí: una eliminación pudo vencer su «Deshacer» un instante antes). Si en
     * `TOPE_VACIAR_MS` alguna eliminación sigue sin respuesta, sale con `keepalive` antes de seguir.
     */
    const vaciar = useCallback(async () => {
        const ids = eliminaciones.sacarTodo();
        let tope: ReturnType<typeof setTimeout> | undefined;
        const todo = (async () => {
            for (const id of ids) {
                await motor.eliminar(id).catch(() => undefined);
            }
            await Promise.all([...encolando]);
            await motor.enviarPendientes().catch(() => undefined);
        })();
        await Promise.race([todo, new Promise<void>((r) => (tope = setTimeout(r, TOPE_VACIAR_MS)))]);
        clearTimeout(tope);
        for (const id of motor.eliminacionesPendientes()) eliminarAlSalir(id, empresaId);
    }, [eliminaciones, motor, encolando, empresaId]);
    useEffect(() => {
        // La página se descarga: no hay tiempo de esperar, sale con `keepalive`.
        const descarga = () => eliminaciones.vaciarAlSalir();
        // Pestaña oculta: sale ya por la cola del motor (verifica la sesión antes de enviar).
        const oculta = () => {
            if (document.visibilityState === "hidden") void vaciar();
        };
        window.addEventListener("pagehide", descarga);
        document.addEventListener("visibilitychange", oculta);
        return () => {
            window.removeEventListener("pagehide", descarga);
            document.removeEventListener("visibilitychange", oculta);
            descarga();
        };
    }, [eliminaciones, vaciar]);
    const eliminar = useCallback(
        (m: MensajeVista) => {
            if (!eliminaciones.pedir(m)) {
                avisar({ tono: "error", titulo: "Ya no se puede eliminar", descripcion: "Pasaron los 15 minutos desde que se envió." });
                return;
            }
            avisar({
                tono: "info",
                titulo: "Mensaje eliminado",
                duracion: ESPERA_DESHACER_MS,
                accion: {
                    texto: "Deshacer",
                    alPresionar: () => {
                        if (eliminaciones.deshacer(m.id)) {
                            avisar({ titulo: "Mensaje restaurado" });
                        } else {
                            avisar({ tono: "error", titulo: "Ya se eliminó; no se pudo deshacer" });
                        }
                    },
                },
            });
        },
        [eliminaciones],
    );

    // Contadores: `GET /resumen` con un respiro tras cada cambio de lo no leído (§2.1).
    const [resumen, setResumen] = useState<ResumenChat | null>(null);
    const claveNoLeidos = estado.conversaciones.map((c) => `${c.id}:${c.no_leidos}:${mencionesDe(c)}`).join(",");
    const ultimaRecarga = useRef(0);
    useEffect(() => {
        if (!estado.listo || estado.sesionCerrada) return undefined;
        const control = new AbortController();
        const t = setTimeout(() => {
            pedirResumen(control.signal)
                .then((r) => {
                    setResumen(r);
                    // Una mención nueva llega por el feed sin su contador por conversación: si el
                    // total no cuadra con lo cargado, se vuelve a leer la lista (como mucho cada 10 s).
                    const locales = estado.conversaciones.reduce((n, c) => n + Math.min(mencionesDe(c), Math.max(0, c.no_leidos)), 0);
                    if (r.menciones !== locales && Date.now() - ultimaRecarga.current > 10_000) {
                        ultimaRecarga.current = Date.now();
                        void motor.recargar();
                    }
                })
                .catch(() => {
                    if (!control.signal.aborted) setResumen(null);
                });
        }, RESPIRO_RESUMEN_MS);
        return () => {
            clearTimeout(t);
            control.abort();
        };
        // Solo cuando cambia lo no leído.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [motor, claveNoLeidos, estado.listo, estado.sesionCerrada]);

    // «En vivo» / «Reconectando…»: conectar es normal entre flujos; solo se avisa si dura.
    const [largo, setLargo] = useState(false);
    const conectando = estado.tiempoReal === "conectando";
    useEffect(() => {
        if (!conectando) return undefined;
        const t = setTimeout(() => setLargo(true), GRACIA_RECONEXION_MS);
        return () => {
            clearTimeout(t);
            setLargo(false);
        };
    }, [conectando]);
    const enVivo: EstadoEnVivo = estado.sesionCerrada
        ? "sesion"
        : !estado.enLinea || estado.tiempoReal === "sin_conexion"
          ? "sin_conexion"
          : conectando
            ? largo
                ? "reconectando"
                : "conectando"
            : estado.tiempoReal === "detenido"
              ? "conectando"
              : "en_vivo";

    const [panel, setPanel] = useState<{ abierto: boolean; conversacion: number | null }>({ abierto: false, conversacion: null });
    const abrirPanel = useCallback((conversacion?: number | null) => setPanel((p) => ({ abierto: true, conversacion: conversacion === undefined ? p.conversacion : conversacion })), []);
    const cerrarPanel = useCallback(() => setPanel((p) => ({ ...p, abierto: false })), []);
    const elegirEnPanel = useCallback((conversacion: number | null) => setPanel({ abierto: true, conversacion }), []);
    const [borradores] = useState(() => new Map<number, BorradorChat>());
    const reintentar = useCallback(() => {
        motor.reintentarAhora();
        void motor.recargar();
    }, [motor]);

    const puedeEnviar = puede(["chat.enviar"]);
    const puedeSupervisar = puede(["chat.supervisar"]);
    const eliminando = eliminaciones.pendientes;
    const valor = useMemo<ContextoChatEquipo>(
        () => ({
            motor,
            estado,
            yoId,
            puedeEnviar,
            puedeSupervisar,
            resumen,
            contadores: contadoresFiltros(estado.conversaciones, resumen),
            punto: hayPunto(estado.conversaciones),
            enVivo,
            reintentar,
            eliminando,
            eliminar,
            vaciar,
            panel,
            abrirPanel,
            cerrarPanel,
            elegirEnPanel,
            borradores,
        }),
        [motor, estado, yoId, puedeEnviar, puedeSupervisar, resumen, enVivo, reintentar, eliminando, eliminar, vaciar, panel, abrirPanel, cerrarPanel, elegirEnPanel, borradores],
    );
    // Antes de pintar: el panel ve el valor en el mismo cuadro.
    useLayoutEffect(() => publicar(valor), [publicar, valor]);
    useLayoutEffect(() => () => publicar(null), [publicar]);
    return null;
}
