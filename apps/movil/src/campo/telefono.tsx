// Llamar al cliente desde la orden (E4c fase 3, contratos/voz.md §3.12; maqueta aprobada por el PM:
// pantallas 23 a 36), igual que `ProveedorTelefonoCampo` de la app del navegador
// (`apps/web/app/campo/_componentes/telefono.tsx`): mismas reglas, estados y textos
// (`@iris/sync/campo`, `telefono.ts`).
//  - «Llamar por la empresa»: la extensión del técnico por el puente de Iris con `@iris/telefono`
//    (el mismo motor del panel, con `dispositivo: app`: solo marca, sin REGISTER ni entrantes). Solo
//    con señal y con el teléfono disponible (`GET /telefono`). El micrófono se pide al tocarlo, con
//    una explicación antes del permiso del sistema. La conexión se abre solo para llamar y se cierra
//    al colgar. El número lo pone el servidor (`POST /telefono/llamar { ordenId, telefono }`); la
//    contraseña SIP nunca llega al teléfono (la pone el puente) y el ticket no se escribe en ningún log.
//  - «Llamar desde mi celular»: `tel:` con el número de la orden guardada (también sin señal) y
//    `llamada.directa` a la cola (se anota en la orden con la hora real).
// Sin `centralita.llamar`, «Llamar» es el `tel:` de siempre (no hay dónde anotarla).
//  - Llamadas entrantes (E4c fase 4, `entrantes.ts`): con «Recibir llamadas en este teléfono» la app
//    enciende y renueva la guardia del servidor (`POST /telefono/guardia`) al abrirse y al volver al
//    frente. Una llamada llega por push: la notificación de llamada del sistema y, con la app abierta,
//    la pantalla «Llamada de la empresa». Contestar abre el WebSocket con el timbre (la app hereda la
//    llamada de la guardia) y contesta; rechazar usa la clave del push.
import type { OrdenVista } from "@iris/sync";
import { enlaceTelefono, finDeLlamada, horaLlamada, senalDebil, TEXTOS_LLAMADA, textoDirectaAnotada, textoLlamadaTerminada, type AvisoLlamada, type FinLlamada, type NumeroOrden } from "@iris/sync/campo";
import { esErrorDeApi, esErrorMicrofono, MotorTelefono, type ConfigUa, type EstadoTelefono, type GuardiaTelefono, type TelefonoMio, type UaSip } from "@iris/telefono";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Linking } from "react-native";
import type { TimbreNativo } from "../../modules/llamada-activa";
import { entorno, type AlmacenClaves } from "../entorno";
import { usePush } from "../push/contexto";
import { useCampo } from "./contexto";
import { escucharPushLlamada, esperarEntrante, estadoRecibir, guardarRecibir, leerRecibir, RENOVAR_GUARDIA_MS, TEXTOS_ENTRANTE, type EstadoRecibir, type TimbreApp } from "./entrantes";
import type { TelefonoApi } from "./telefono-api";
import type { NativoTelefono } from "./telefono-nativo";

export type { AvisoLlamada };

/**
 * La llamada por la empresa que se muestra a pantalla completa: la que se marcó desde una orden, o una
 * entrante contestada (`entrante`, sin orden).
 */
export type LlamadaActiva =
    | { orden: OrdenVista; numero: NumeroOrden; id: string | null; entrante?: undefined }
    | { orden: null; numero: null; id: string | null; entrante: { titulo: string; numero: string } };

/** La llamada que suena en la app (todavía sin contestar). */
export type EntranteApp = TimbreApp & { silenciado: boolean };

export interface ContextoTelefonoCampo {
    /** Puede llamar con su extensión y anotar la llamada directa (`centralita.llamar`). */
    puede: boolean;
    mio: TelefonoMio | null;
    estado: EstadoTelefono;
    /** La hoja «Llamar a…» abierta (una orden) o `null`. */
    hoja: OrdenVista | null;
    abrirHoja: (orden: OrdenVista) => void;
    cerrarHoja: () => void;
    /** La explicación antes del permiso del micrófono. */
    permiso: { orden: OrdenVista; numero: NumeroOrden } | null;
    cerrarPermiso: () => void;
    permitirMicrofono: () => Promise<void>;
    aviso: { ordenId: number; tipo: AvisoLlamada; numero: NumeroOrden } | null;
    cerrarAviso: () => void;
    llamarEmpresa: (orden: OrdenVista, numero: NumeroOrden) => Promise<void>;
    llamarCelular: (orden: OrdenVista, numero: NumeroOrden) => Promise<void>;
    activa: LlamadaActiva | null;
    altavoz: boolean;
    cambiarAltavoz: () => void;
    silenciar: () => void;
    tono: (digito: string) => void;
    colgar: () => void;
    abrirAjustes: () => void;
    /** Sube cuando termina una llamada (la tarjeta «Llamadas» se vuelve a leer). */
    version: number;
    api: TelefonoApi | null;
    /** La llamada que suena (pantalla «Llamada de la empresa»). */
    entrante: EntranteApp | null;
    contestarEntrante: () => Promise<void>;
    rechazarEntrante: () => Promise<void>;
    silenciarEntrante: () => void;
    /** «Recibir llamadas en este teléfono» (en «Yo»). */
    recibir: boolean;
    cambiarRecibir: (si: boolean) => void;
    estadoRecibir: EstadoRecibir;
    /** Android 14+: falta «Notificaciones a pantalla completa». */
    faltaPantallaCompleta: boolean;
    permitirPantallaCompleta: () => void;
}

const Contexto = createContext<ContextoTelefonoCampo | null>(null);

export function useTelefonoCampo(): ContextoTelefonoCampo | null {
    return useContext(Contexto);
}

/** Espera a que el motor quede listo (o falle), hasta `ms`. */
export function esperarListo(motor: MotorTelefono, ms = 15_000): Promise<EstadoTelefono["conexion"]> {
    return new Promise((resolver) => {
        const fin = (c: EstadoTelefono["conexion"]) => {
            quitar();
            globalThis.clearTimeout(t);
            resolver(c);
        };
        const revisar = () => {
            const c = motor.leer().conexion;
            // `apagado`: se colgó antes de conectar (`encender` ya pasó a «conectando» al llamarlo).
            if (c.fase === "listo" || c.fase === "error" || c.fase === "no_disponible" || c.fase === "apagado") fin(c);
        };
        const quitar = motor.suscribir(revisar);
        const t = globalThis.setTimeout(() => fin(motor.leer().conexion), ms);
        revisar();
    });
}

let claveAzar = 0;
/** `Idempotency-Key` de cada marcación (uno por intento). */
const nuevaClave = () => `${Date.now().toString(36)}-${(claveAzar++).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** La calidad de la red del teléfono, si se sabe (como la Network Information API del navegador). */
export type LeerRed = () => { effectiveType?: string; rtt?: number } | undefined;

export function ProveedorTelefonoCampo({
    api,
    nativo,
    leerRed = () => undefined,
    claves = null,
    alVolverAlFrente,
    children,
}: {
    api: TelefonoApi | null;
    nativo: NativoTelefono | null;
    leerRed?: LeerRed;
    /** Donde se guarda «Recibir llamadas en este teléfono». */
    claves?: AlmacenClaves | null;
    alVolverAlFrente?: (fn: () => void) => () => void;
    children: ReactNode;
}) {
    const { estado: sync, sesion, motor: cola, notificar } = useCampo();
    const push = usePush();
    const puedeLlamar = sesion.permisos?.includes("centralita.llamar") ?? false;
    const [mio, setMio] = useState<TelefonoMio | null>(null);
    const [releer, setReleer] = useState(0);
    const [hoja, setHoja] = useState<OrdenVista | null>(null);
    const [permiso, setPermiso] = useState<{ orden: OrdenVista; numero: NumeroOrden } | null>(null);
    const [aviso, setAviso] = useState<ContextoTelefonoCampo["aviso"]>(null);
    const [activa, setActiva] = useState<LlamadaActiva | null>(null);
    const [altavoz, setAltavoz] = useState(false);
    const [version, setVersion] = useState(0);
    const fabricaUa = useRef<((c: ConfigUa) => UaSip) | null>(null);
    /** El timbre con que se abre la siguiente conexión (contestar una entrante); se usa una sola vez. */
    const timbreParaAbrir = useRef<string | null>(null);
    const [entrante, setEntrante] = useState<EntranteApp | null>(null);
    const [recibir, setRecibir] = useState(() => leerRecibir(claves, sesion.usuarioId));
    const [guardia, setGuardia] = useState<GuardiaTelefono | null>(null);
    const [faltaPantallaCompleta, setFaltaPantallaCompleta] = useState(() => (nativo ? !nativo.entrantes.puedePantallaCompleta() : false));
    const renovadaEn = useRef(0);
    /** Cada «Llamar por la empresa» es un intento; colgar mientras conecta lo deja sin efecto. */
    const intento = useRef(0);
    const [motor] = useState(
        () =>
            new MotorTelefono({
                abrir: () => {
                    const timbre = timbreParaAbrir.current;
                    timbreParaAbrir.current = null;
                    return api ? api.abrir(timbre ?? undefined) : Promise.reject(new Error("sin API"));
                },
                crearUa: (c) => {
                    if (!fabricaUa.current) throw new Error("JsSIP sin cargar");
                    return fabricaUa.current(c);
                },
                pedirMicrofono: () => (nativo ? nativo.pedirMicrofono() : Promise.reject(new Error("sin micrófono"))),
                reproducir: (s) => (nativo ? nativo.reproducir(s) : () => undefined),
                timbre: () => ({ detener: () => undefined }),
                revisar: () => setReleer((n) => n + 1),
                registrar: false,
                // El WebSocket va al mismo origen que la API (la app no tiene `window.location`).
                origen: entorno().baseUrl,
                ...(nativo ? { azar: () => nativo.azar() } : {}),
            }),
    );
    const estado = useSyncExternalStore(motor.suscribir, motor.leer, motor.leer);

    // Al desmontarse (cerrar sesión, cambiar de empresa, salir) no queda ninguna llamada, micrófono
    // ni notificación de llamada abiertos.
    useEffect(
        () => () => {
            motor.detenerUa();
            nativo?.audio.terminar();
            nativo?.llamadaActiva.detener();
        },
        [motor, nativo],
    );

    // ¿Puedo llamar por la empresa? Solo con señal (y se relee al volver la señal).
    const enLinea = sync.conexion === "en_linea";
    useEffect(() => {
        if (!enLinea || !puedeLlamar || !api) return;
        let vigente = true;
        api.leer().then(
            (r) => {
                if (!vigente) return;
                setMio(r);
                setGuardia(r.guardia);
            },
            () => undefined,
        );
        return () => {
            vigente = false;
        };
    }, [enLinea, puedeLlamar, releer, api]);

    // Al volver al frente: se relee el teléfono (y su guardia) y el permiso de pantalla completa.
    useEffect(() => {
        if (!alVolverAlFrente) return;
        return alVolverAlFrente(() => {
            setReleer((n) => n + 1);
            if (nativo) setFaltaPantallaCompleta(!nativo.entrantes.puedePantallaCompleta());
        });
    }, [alVolverAlFrente, nativo]);

    // «Recibir llamadas en este teléfono»: la guardia del servidor se enciende (y se renueva, vale 24 h)
    // solo con las notificaciones listas (sin push no hay cómo avisar de la llamada) y el teléfono de
    // la empresa disponible; se apaga si el técnico lo apaga o niega las notificaciones.
    const pushListo = push ? push.disponible && push.permiso === "concedido" : false;
    const puedeRecibir = !!mio?.disponible && !!mio.puede.recibir;
    const guardiaActiva = (guardia ?? mio?.guardia)?.activa ?? false;
    const permisoPush = push?.permiso ?? null;
    // La respuesta se aplica aunque las dependencias cambien mientras tanto (el pedido no se repite antes
    // de 10 min): solo se descarta si el teléfono se desmontó.
    const montado = useRef(true);
    useEffect(() => {
        montado.current = true;
        return () => {
            montado.current = false;
        };
    }, []);
    useEffect(() => {
        if (!api || !enLinea || !mio) return;
        if (recibir && pushListo && puedeRecibir) {
            if (Date.now() - renovadaEn.current >= RENOVAR_GUARDIA_MS) {
                renovadaEn.current = Date.now();
                api.guardia(true).then(
                    (g) => montado.current && setGuardia(g),
                    () => {
                        renovadaEn.current = 0;
                    },
                );
            }
        } else if (guardiaActiva && (!recibir || permisoPush === "denegado")) {
            renovadaEn.current = 0;
            api.guardia(false).then(
                (g) => montado.current && setGuardia(g),
                () => undefined,
            );
        }
    }, [api, enLinea, mio, recibir, pushListo, puedeRecibir, guardiaActiva, permisoPush]);

    // Las llamadas que suenan: el push con la app al frente, la notificación tocada («Contestar» o
    // pantalla completa) y la que ya sonaba al abrir la app desde la notificación.
    const actualEntrante = useRef<EntranteApp | null>(null);
    useEffect(() => {
        actualEntrante.current = entrante;
    }, [entrante]);
    const [pedidoContestar, setPedidoContestar] = useState<string | null>(null);
    useEffect(() => {
        const mostrar = (t: TimbreApp) => {
            if (t.venceEn <= Date.now()) return;
            if (actualEntrante.current?.id === t.id) return;
            const e = { ...t, silenciado: false };
            actualEntrante.current = e;
            setEntrante(e);
        };
        const terminar = (id: string, perdida: boolean) => {
            const e = actualEntrante.current;
            if (e?.id !== id) return;
            actualEntrante.current = null;
            setEntrante(null);
            if (perdida) notificar({ tono: "warning", texto: TEXTOS_ENTRANTE.perdida(e.titulo) });
        };
        const deNativo = (t: TimbreNativo) => {
            if (t.accion === "rechazado") return terminar(t.id, false);
            mostrar({ id: t.id, titulo: t.titulo, numero: t.numero, clave: t.clave, venceEn: t.venceEn });
            if (t.accion === "contestar") setPedidoContestar(t.id);
        };
        const pendiente = nativo?.entrantes.pendiente();
        if (pendiente) deNativo(pendiente);
        const quitarNativo = nativo?.entrantes.escuchar(deNativo);
        const quitarPush = escucharPushLlamada((p) => {
            if (p.usuarioId !== sesion.usuarioId) return;
            if (p.estado === "sonando") mostrar(p.timbre);
            else terminar(p.id, p.motivo === "cancelado" || p.motivo === "sin_respuesta");
        });
        const quitarFrente = alVolverAlFrente?.(() => {
            const p = nativo?.entrantes.pendiente();
            if (p) deNativo(p);
        });
        return () => {
            quitarNativo?.();
            quitarPush();
            quitarFrente?.();
        };
    }, [nativo, sesion.usuarioId, alVolverAlFrente, notificar]);

    // Sin respuesta a tiempo, la pantalla se va sola (la centralita ya pasó la llamada al buzón).
    useEffect(() => {
        if (!entrante) return;
        const t = globalThis.setTimeout(
            () => {
                if (actualEntrante.current?.id !== entrante.id) return;
                actualEntrante.current = null;
                setEntrante(null);
                nativo?.entrantes.quitar(entrante.id);
            },
            Math.max(entrante.venceEn - Date.now(), 0) + 2_000,
        );
        return () => globalThis.clearTimeout(t);
    }, [entrante, nativo]);

    // Sobre la pantalla bloqueada mientras suena o se habla de una entrante.
    const sobreBloqueo = !!entrante || !!activa?.entrante;
    useEffect(() => {
        nativo?.entrantes.sobreBloqueo(sobreBloqueo);
    }, [sobreBloqueo, nativo]);

    const soltarAudio = useCallback(() => {
        nativo?.audio.terminar();
        nativo?.llamadaActiva.detener();
        setAltavoz(false);
    }, [nativo]);

    // La llamada en curso: lo último que dijo el motor de ella. Al terminar, el aviso o el resumen.
    useEffect(() => {
        if (!activa?.id) return;
        const visto = { contestada: false, causa: null as string | null, hecho: false, desde: null as number | null, cortada: false };
        const quitar = motor.suscribir(() => {
            if (visto.hecho) return;
            const l = motor.leer().llamadas.find((x) => x.id === activa.id);
            if (l) {
                if (l.desde !== null) {
                    visto.contestada = true;
                    visto.desde = l.desde;
                }
                if (l.fase === "terminada") visto.causa = l.causa;
                return;
            }
            // Terminó: se cierra la conexión (la app solo la abre para llamar). Una sola vez: apagar el
            // motor vuelve a avisar a los oyentes.
            visto.hecho = true;
            // ¿Se cayó la conexión con la centralita mientras tanto? Entonces no fue el cliente.
            visto.cortada = motor.leer().conexion.fase === "error";
            quitar();
            motor.apagado(null);
            soltarAudio();
            setActiva(null);
            setVersion((v) => v + 1);
            const fin: FinLlamada = visto.cortada && !visto.contestada ? "fallo" : finDeLlamada(visto.causa ?? undefined, visto.contestada);
            if (activa.entrante) {
                // Una entrante: no hay orden donde dejar el aviso.
                if (visto.contestada) {
                    notificar({ tono: "success", texto: textoLlamadaTerminada(visto.desde === null ? null : (Date.now() - visto.desde) / 1000) });
                } else {
                    notificar({ tono: "error", texto: TEXTOS_ENTRANTE.noSePudo });
                }
            } else if (fin === "terminada") {
                notificar({ tono: "success", texto: textoLlamadaTerminada(visto.desde === null ? null : (Date.now() - visto.desde) / 1000) });
            } else {
                setAviso({ ordenId: activa.orden.id, tipo: fin === "no_contesto" || fin === "ocupado" ? fin : "iris", numero: activa.numero });
            }
        });
        return quitar;
    }, [activa, motor, notificar, soltarAudio]);

    async function marcar(orden: OrdenVista, numero: NumeroOrden) {
        const este = ++intento.current;
        setAviso(null);
        setActiva({ orden, numero, id: null });
        const fallar = (tipo: AvisoLlamada) => {
            // Colgó mientras conectaba: ya se soltó todo y no hay aviso que mostrar.
            if (intento.current !== este) return;
            motor.apagado(null);
            soltarAudio();
            setActiva(null);
            setAviso({ ordenId: orden.id, tipo, numero });
        };
        if (!api || !nativo) return fallar("iris");
        try {
            fabricaUa.current ??= await nativo.cargarUa();
        } catch {
            return fallar("iris");
        }
        // Modo llamada desde ya: el tono de llamada sale por el auricular y la proximidad apaga la pantalla.
        nativo.audio.iniciar();
        nativo.llamadaActiva.iniciar("Llamada en curso", "Toca para volver a la llamada");
        void motor.encender(mio?.extension ?? null);
        const c = await esperarListo(motor);
        if (c.fase !== "listo") {
            return fallar(c.fase === "error" && c.error.tipo === "microfono" ? "microfono" : "iris");
        }
        if (intento.current !== este) return;
        let marcacion;
        try {
            marcacion = await api.llamar({ ordenId: orden.id, telefono: numero.clave }, nuevaClave());
        } catch (e) {
            return fallar(esErrorDeApi(e) && e.codigo === "limite_llamadas" ? "limite" : "iris");
        }
        const nombre = orden.cliente?.nombre ?? orden.contacto.nombre ?? numero.telefono.mostrar;
        let id: string | null = null;
        try {
            id = await motor.llamar(marcacion.destino, { numero: numero.telefono.mostrar, nombre, llamadaId: marcacion.llamada?.id ?? null, interna: false });
        } catch {
            id = null;
        }
        if (intento.current !== este) {
            // Colgó mientras marcaba: la llamada que alcanzó a salir se cuelga.
            if (id) motor.colgar(id);
            return;
        }
        if (!id) {
            const conexion = motor.leer().conexion;
            return fallar(conexion.fase === "error" && conexion.error.tipo === "microfono" ? "microfono" : "iris");
        }
        setActiva({ orden, numero, id });
    }

    async function llamarEmpresa(orden: OrdenVista, numero: NumeroOrden) {
        if (senalDebil(leerRed())) {
            setHoja(null);
            setAviso({ ordenId: orden.id, tipo: "senal", numero });
            return;
        }
        const p = nativo ? await nativo.permisoMicrofono() : "denied";
        setHoja(null);
        if (p === "denied") {
            setAviso({ ordenId: orden.id, tipo: "microfono", numero });
            return;
        }
        if (p !== "granted") {
            // Primero la explicación; el permiso del sistema, al tocar «Permitir el micrófono».
            setPermiso({ orden, numero });
            return;
        }
        await marcar(orden, numero);
    }

    async function permitirMicrofono() {
        const p = permiso;
        setPermiso(null);
        if (!p) return;
        try {
            const flujo = await (nativo ? nativo.pedirMicrofono() : Promise.reject(new Error("sin micrófono")));
            for (const t of flujo.getTracks()) t.stop();
        } catch (e) {
            setAviso({ ordenId: p.orden.id, tipo: esErrorMicrofono(e) ? "microfono" : "iris", numero: p.numero });
            return;
        }
        await marcar(p.orden, p.numero);
    }

    /** Contesta la que suena: el WebSocket con el timbre hereda la llamada de la guardia y se contesta. */
    async function contestarEntrante() {
        const e = actualEntrante.current;
        if (!e) return;
        actualEntrante.current = null;
        setEntrante(null);
        nativo?.entrantes.quitar(e.id);
        const este = ++intento.current;
        const datos = { titulo: e.titulo, numero: e.numero };
        const fallar = (texto: string) => {
            if (intento.current !== este) return;
            motor.apagado(null);
            soltarAudio();
            setActiva(null);
            notificar({ tono: "error", texto });
        };
        if (!api || !nativo) return fallar(TEXTOS_ENTRANTE.noSePudo);
        setActiva({ orden: null, numero: null, id: null, entrante: datos });
        const p = await nativo.permisoMicrofono();
        if (p === "denied") return fallar(TEXTOS_ENTRANTE.microfono);
        if (p !== "granted") {
            try {
                const flujo = await nativo.pedirMicrofono();
                for (const t of flujo.getTracks()) t.stop();
            } catch {
                return fallar(TEXTOS_ENTRANTE.microfono);
            }
        }
        try {
            fabricaUa.current ??= await nativo.cargarUa();
        } catch {
            return fallar(TEXTOS_ENTRANTE.noSePudo);
        }
        if (intento.current !== este) return;
        nativo.audio.iniciar();
        nativo.llamadaActiva.iniciar("Llamada en curso", "Toca para volver a la llamada");
        timbreParaAbrir.current = e.id;
        void motor.encender(mio?.extension ?? null);
        const c = await esperarListo(motor);
        if (c.fase !== "listo") return fallar(c.fase === "error" && c.error.tipo === "microfono" ? TEXTOS_ENTRANTE.microfono : TEXTOS_ENTRANTE.noSePudo);
        const id = await esperarEntrante(motor);
        if (intento.current !== este) {
            if (id) motor.colgar(id);
            return;
        }
        if (!id || !(await motor.contestar(id))) return fallar(TEXTOS_ENTRANTE.noSePudo);
        setActiva({ orden: null, numero: null, id, entrante: datos });
    }

    useEffect(() => {
        if (pedidoContestar && entrante?.id === pedidoContestar) {
            setPedidoContestar(null);
            void contestarEntrante();
        }
        // contestarEntrante cambia en cada render; el pedido es lo que manda.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pedidoContestar, entrante]);

    async function rechazarEntrante() {
        const e = actualEntrante.current;
        if (!e) return;
        actualEntrante.current = null;
        setEntrante(null);
        nativo?.entrantes.quitar(e.id);
        try {
            await api?.rechazarTimbre(e.id, e.clave);
            notificar({ tono: "success", texto: TEXTOS_ENTRANTE.rechazada });
        } catch {
            // Ya no sonaba (colgaron) o sin señal: en la centralita vence sola.
        }
    }

    function silenciarEntrante() {
        const e = actualEntrante.current;
        if (!e || e.silenciado) return;
        nativo?.entrantes.silenciar(e.id);
        const callado = { ...e, silenciado: true };
        actualEntrante.current = callado;
        setEntrante(callado);
    }

    async function llamarCelular(orden: OrdenVista, numero: NumeroOrden) {
        setHoja(null);
        setPermiso(null);
        setAviso(null);
        // Primero en la cola (con la hora de ahora): si se cierra la app, la llamada igual queda anotada.
        try {
            await cola.registrar("llamada.directa", orden.id, { telefono: numero.clave });
        } catch {
            // Sin poder anotarla igual se llama: el técnico la necesita.
        }
        const hora = horaLlamada(new Date().toISOString());
        notificar(cola.obtenerEstado().conexion === "sin_conexion" ? { tono: "warning", texto: TEXTOS_LLAMADA.directaGuardada } : { tono: "success", texto: textoDirectaAnotada(hora) });
        void Linking.openURL(enlaceTelefono(numero.telefono)).catch(() => undefined);
    }

    const local = activa?.id ? (estado.llamadas.find((l) => l.id === activa.id) ?? null) : null;

    const valor: ContextoTelefonoCampo = {
        puede: puedeLlamar && api !== null,
        mio,
        estado,
        hoja,
        abrirHoja: (o) => {
            setAviso(null);
            setHoja(o);
        },
        cerrarHoja: () => setHoja(null),
        permiso,
        cerrarPermiso: () => setPermiso(null),
        permitirMicrofono,
        aviso,
        cerrarAviso: () => setAviso(null),
        llamarEmpresa,
        llamarCelular,
        activa,
        altavoz,
        cambiarAltavoz: () => {
            const si = !altavoz;
            nativo?.audio.altavoz(si);
            setAltavoz(si);
        },
        silenciar: () => {
            if (local) motor.silenciar(local.id, !local.silenciada);
        },
        tono: (d) => {
            if (local) motor.tono(local.id, d);
        },
        colgar: () => {
            if (local) motor.colgar(local.id);
            else {
                // Aún no marcaba (conectando): se suelta todo y no queda aviso.
                intento.current++;
                motor.apagado(null);
                soltarAudio();
                setActiva(null);
            }
        },
        abrirAjustes: () => nativo?.abrirAjustes(),
        version,
        api,
        entrante,
        contestarEntrante,
        rechazarEntrante,
        silenciarEntrante,
        recibir,
        cambiarRecibir: (si) => {
            guardarRecibir(claves, sesion.usuarioId, si);
            renovadaEn.current = 0;
            setRecibir(si);
        },
        estadoRecibir: estadoRecibir({ recibir, enLinea, pushListo, mio, guardia: guardia ?? mio?.guardia ?? null }),
        faltaPantallaCompleta,
        permitirPantallaCompleta: () => nativo?.entrantes.abrirAjustesPantallaCompleta(),
    };

    return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}
