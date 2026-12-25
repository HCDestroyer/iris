"use client";

import { Aviso, avisar, Boton, Cargando, EstadoVacio, MarcaIris } from "@iris/ui";
import { Building2, KeyRound, LogOut, RefreshCw, UserRoundX, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ErrorApi } from "@/lib/api/errores";
import { abrirMotor, nombreBase, type MotorAbierto } from "@/lib/campo/motor";
import { olvidarAlCerrarSesion, vigilarSesionPerdida } from "@/lib/campo/sensibles";
import { olvidarTeselas, prepararTeselas } from "@/lib/campo/teselas";
import { dependenciasNavegador, olvidarTurno, RastreadorUbicacion } from "@/lib/campo/ubicacion";
import {
    cerrarSesionApi,
    cierrePendiente,
    elegirEmpresa,
    empresaDeTrabajo,
    empresaElegida,
    guardarSesion,
    irACambiarContrasena,
    leerYo,
    marcarCierrePendiente,
    olvidarSesion,
    recordarUsuario,
    sesionDesdeYo,
    limpiezaDeBases,
    sesionGuardada,
    usableSinSenal,
    CODIGO_CAMBIO_CONTRASENA,
    type SesionCampo,
} from "@/lib/campo/sesion";
import { avisoSinConexion, TEXTO_SENSIBLES_BORRADAS, textoCambiosAjenosBorrados } from "@iris/sync/campo";
import { AlmacenDexie } from "@iris/sync/dexie";
import { ProveedorHistorial } from "./acciones-orden";
import { ProveedorAgenda } from "./agenda-datos";
import { ProveedorChat } from "./chat-datos";
import { EntrarCampo } from "./entrar";
import { ProveedorCampo, type CerrarSesion } from "./contexto";
import { ProveedorTelefonoCampo } from "./telefono";
import { ElegirEmpresa } from "./elegir-empresa";
import { ProveedorInventario } from "./inventario-datos";
import { ProveedorLibres } from "./libres-datos";
import { Pantallas } from "./pantallas";
import { ProveedorUbicacion, TurnoAutomatico } from "./ubicacion";

type Arranque =
    | { fase: "cargando" }
    /** Sin sesión: la entrada del técnico (`EntrarCampo`). */
    | { fase: "sin_sesion" }
    /** Contraseña temporal: va a `/cambiar-contrasena?siguiente=/campo`. */
    | { fase: "cambiar_contrasena" }
    /** Sin señal y sin una verificación reciente de la sesión guardada (o tras cerrar sesión). */
    | { fase: "conectate"; motivo: "sin_verificar" | "sesion_cerrada" }
    | { fase: "error"; error: unknown }
    /** Entró otra persona en este navegador mientras la app estaba abierta. */
    | { fase: "ajena"; nombre: string }
    | { fase: "lista"; sesion: SesionCampo; desdeCache: boolean };

/**
 * Entrada del técnico: la de la propia app (`EntrarCampo`, en /campo y bajo su service worker), no
 * la del panel. Se le suma `&motivo=expirada` cuando la sesión terminó.
 */
export const RUTA_ENTRAR = "/campo?entrar=1";

/** «motivo=expirada» de la URL (la sesión terminó en la app). */
function motivoDeUrl(): "expirada" | null {
    return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("motivo") === "expirada" ? "expirada" : null;
}

/** La entrada del técnico a pantalla completa, con el lienzo de la app y sus zonas seguras. */
function PantallaEntrar({ children }: { children: ReactNode }) {
    return (
        <main className="campo-app mx-auto min-h-dvh w-full max-w-md px-5 pt-[calc(env(safe-area-inset-top)+3rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)]">{children}</main>
    );
}

function Centro({ children }: { children: ReactNode }) {
    return <main className="mx-auto grid min-h-dvh w-full max-w-md place-content-center gap-6 px-4 py-10">{children}</main>;
}

/**
 * App de campo. Se abre con datos solo con un GET /yo correcto de ese usuario o, sin señal, con
 * la sesión guardada verificada en línea hace menos de HORAS_SIN_SENAL (y sin cierre de sesión).
 * Luego, empresa activa y el motor de ese usuario y empresa.
 */
export function AppCampo() {
    const [arranque, setArranque] = useState<Arranque>({ fase: "cargando" });
    const [intento, setIntento] = useState(0);

    useEffect(() => {
        let vivo = true;
        (async () => {
            if (cierrePendiente()) {
                // Se cerró sesión sin señal: primero se cierra en la API y luego a entrar.
                try {
                    await cerrarSesionApi();
                    marcarCierrePendiente(false);
                    window.location.replace(RUTA_ENTRAR);
                    return;
                } catch {
                    if (vivo) {
                        setArranque({ fase: "conectate", motivo: "sesion_cerrada" });
                    }
                    return;
                }
            }
            const cache = sesionGuardada();
            try {
                const yo = await leerYo(cache ? empresaElegida(cache.usuarioId) : null);
                if (yo.usuario.cambioContrasenaRequerido) {
                    // Contraseña temporal: lo único que la sesión puede hacer es cambiarla.
                    if (vivo) {
                        setArranque({ fase: "cambiar_contrasena" });
                    }
                    irACambiarContrasena();
                    return;
                }
                const sesion = sesionDesdeYo(yo);
                guardarSesion(sesion);
                // La próxima vez la entrada lo recuerda (solo nombre y correo) y pide solo la contraseña.
                recordarUsuario({ nombre: sesion.nombre, correo: sesion.correo });
                if (vivo) {
                    setArranque({ fase: "lista", sesion, desdeCache: false });
                }
            } catch (e) {
                if (!vivo) {
                    return;
                }
                if (e instanceof ErrorApi && e.codigo === CODIGO_CAMBIO_CONTRASENA) {
                    setArranque({ fase: "cambiar_contrasena" });
                    irACambiarContrasena();
                } else if (e instanceof ErrorApi && e.estado === 401) {
                    setArranque({ fase: "sin_sesion" });
                } else if (e instanceof ErrorApi && e.estado === 0) {
                    // Sin señal: solo con una verificación reciente de este mismo usuario.
                    setArranque(cache && usableSinSenal(cache) ? { fase: "lista", sesion: cache, desdeCache: true } : { fase: "conectate", motivo: "sin_verificar" });
                } else {
                    setArranque({ fase: "error", error: e });
                }
            }
        })();
        return () => {
            vivo = false;
        };
    }, [intento]);

    // Los datos de las bases de campo no se quedan sin la sesión de su dueño (sync.md §1, §3.4.8):
    // sin sesión (401 por sesión vencida o revocada, o sin entrar) se borra de todas lo que vino del
    // servidor y lo sensible, y la cola queda para su dueño; al entrar una persona, las bases de las
    // demás se borran enteras y, si tenían cambios sin enviar, se avisa.
    const usuarioLista = arranque.fase === "lista" ? arranque.sesion.usuarioId : undefined;
    useEffect(() => {
        const limpieza = limpiezaDeBases(arranque.fase, usuarioLista, arranque.fase === "conectate" ? arranque.motivo : undefined);
        if (limpieza) {
            void AlmacenDexie.limpiarBasesDeCampo(limpieza)
                .then(({ descartadas }) => {
                    const aviso = textoCambiosAjenosBorrados(descartadas);
                    if (aviso) avisar({ tono: "warning", titulo: aviso, duracion: 0 });
                })
                .catch(() => undefined);
        }
        // Lo visto del mapa (caché del service worker), igual: sin sesión se borra; si entró otra
        // persona, también (prepararTeselas cambia de dueño y borra las del anterior).
        if (usuarioLista !== undefined) {
            void prepararTeselas(usuarioLista);
        } else if (limpieza) {
            void olvidarTeselas();
        }
    }, [arranque, usuarioLista]);

    // En la entrada «Sin conexión»: al volver la señal se intenta de nuevo solo.
    const sinSenal = arranque.fase === "conectate" && arranque.motivo === "sin_verificar";
    useEffect(() => {
        if (!sinSenal) {
            return undefined;
        }
        const alVolver = () => setIntento((n) => n + 1);
        window.addEventListener("online", alVolver);
        return () => window.removeEventListener("online", alVolver);
    }, [sinSenal]);

    const alSesionAjena = useCallback((nombre: string) => setArranque({ fase: "ajena", nombre }), []);
    const alCerrarSesion = useCallback((sinSenal: boolean) => {
        if (sinSenal) {
            setArranque({ fase: "conectate", motivo: "sesion_cerrada" });
        } else {
            window.location.assign(RUTA_ENTRAR);
        }
    }, []);

    if (arranque.fase === "sin_sesion" || (arranque.fase === "conectate" && arranque.motivo === "sin_verificar")) {
        return (
            <PantallaEntrar>
                <EntrarCampo
                    motivo={motivoDeUrl()}
                    sinConexion={arranque.fase === "conectate" ? avisoSinConexion(false) : null}
                    alEntrar={() => {
                        // Carga completa de /campo (sin `entrar`): GET /yo con la sesión nueva.
                        window.location.replace("/campo");
                    }}
                />
            </PantallaEntrar>
        );
    }
    if (arranque.fase === "cargando" || arranque.fase === "cambiar_contrasena") {
        const texto = arranque.fase === "cargando" ? "Abriendo Iris Campo…" : "Tienes que cambiar tu contraseña: llevándote a cambiarla…";
        return (
            <Centro>
                <MarcaIris />
                <Cargando visible texto={texto} />
            </Centro>
        );
    }
    if (arranque.fase === "conectate") {
        return (
            <Centro>
                <MarcaIris />
                <EstadoVacio
                    icono={arranque.motivo === "sesion_cerrada" ? LogOut : WifiOff}
                    titulo={arranque.motivo === "sesion_cerrada" ? "Cerraste sesión en este teléfono" : "Conéctate para entrar"}
                    descripcion={
                        arranque.motivo === "sesion_cerrada"
                            ? "Conéctate para entrar de nuevo. Lo que quedó sin enviar se guarda y se envía cuando su técnico vuelva a entrar; si entra otra persona, se borra."
                            : "Para abrir Iris Campo sin señal, antes tienes que haber entrado con señal en las últimas horas."
                    }
                    accion={
                        <Boton tamano="lg" onClick={() => setIntento((n) => n + 1)}>
                            <RefreshCw aria-hidden />
                            Reintentar
                        </Boton>
                    }
                />
            </Centro>
        );
    }
    if (arranque.fase === "ajena") {
        return (
            <Centro>
                <MarcaIris />
                <EstadoVacio
                    icono={UserRoundX}
                    titulo="Entró otra persona en este navegador"
                    descripcion={`No se envió nada con su sesión. Al continuar se borra de este teléfono lo de ${arranque.nombre}, también lo que no alcanzó a enviar.`}
                    accion={
                        <Boton tamano="lg" onClick={() => window.location.reload()}>
                            <KeyRound aria-hidden />
                            Continuar
                        </Boton>
                    }
                />
            </Centro>
        );
    }
    if (arranque.fase === "error") {
        return (
            <Centro>
                <MarcaIris />
                <EstadoVacio
                    icono={RefreshCw}
                    titulo="No se pudo abrir la sesión"
                    descripcion="Inténtalo de nuevo en un momento."
                    accion={
                        <Boton tamano="lg" onClick={() => setIntento((n) => n + 1)}>
                            <RefreshCw aria-hidden />
                            Reintentar
                        </Boton>
                    }
                />
            </Centro>
        );
    }
    return <ConEmpresa sesion={arranque.sesion} alSesionAjena={alSesionAjena} alCerrarSesion={alCerrarSesion} />;
}

type Salidas = { alSesionAjena: (nombre: string) => void; alCerrarSesion: (sinSenal: boolean) => void };

function ConEmpresa({ sesion, ...salidas }: { sesion: SesionCampo } & Salidas) {
    const [elegida, setElegida] = useState(() => empresaElegida(sesion.usuarioId));
    const empresa = empresaDeTrabajo(sesion, elegida);
    const [eligiendo, setEligiendo] = useState(false);
    /** Termina el turno del motor abierto (lo registra `ConMotor`). */
    const finTurno = useRef<(() => void) | null>(null);
    const registrarFinTurno = useCallback((fn: () => void) => {
        finTurno.current = fn;
    }, []);

    const cambiar = useCallback(
        (id: number) => {
            if (id !== empresa) {
                // El turno es de una empresa: al cambiar, se termina el de la anterior.
                finTurno.current?.();
                finTurno.current = null;
            }
            elegirEmpresa(sesion.usuarioId, id);
            setElegida(id);
            setEligiendo(false);
        },
        [sesion.usuarioId, empresa],
    );

    if (sesion.modoEmpresa === "sin_empresa" || (sesion.modoEmpresa !== "sin_conector" && sesion.empresas.length === 0)) {
        return (
            <Centro>
                <MarcaIris />
                <EstadoVacio
                    icono={Building2}
                    titulo="No tienes empresas asignadas"
                    descripcion="Pide a tu supervisor que te asigne la empresa en la que trabajas."
                />
            </Centro>
        );
    }
    if (empresa === undefined || eligiendo) {
        return (
            <Centro>
                <MarcaIris />
                <ElegirEmpresa empresas={sesion.empresas} actual={empresa ?? null} alElegir={cambiar} alCancelar={empresa === undefined ? undefined : () => setEligiendo(false)} />
            </Centro>
        );
    }
    return (
        <ConMotor
            key={`${sesion.usuarioId}-${empresa ?? 0}`}
            sesion={sesion}
            empresa={empresa}
            pedirEmpresa={() => setEligiendo(true)}
            registrarFinTurno={registrarFinTurno}
            {...salidas}
        />
    );
}

function ConMotor({
    sesion,
    empresa,
    pedirEmpresa,
    registrarFinTurno,
    alSesionAjena,
    alCerrarSesion,
}: { sesion: SesionCampo; empresa: number | null; pedirEmpresa: () => void; registrarFinTurno: (fn: () => void) => void } & Salidas) {
    const [abierto, setAbierto] = useState<MotorAbierto | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [intento, setIntento] = useState(0);

    useEffect(() => {
        let vivo = true;
        let actual: MotorAbierto | null = null;
        // Entró otra persona: se detiene y se desmonta sin enviar nada; su base queda intacta.
        const ajena = () => {
            actual?.motor.detener();
            actual?.posiciones.detener();
            actual?.chat.detener();
            actual?.vivo?.detener();
            // Una verificación tardía del motor de una sesión ya cerrada no saca a quien entró después.
            if (vivo) {
                alSesionAjena(sesion.nombre);
            }
        };
        // EventSource no lleva `X-Iris-Empresa`: con varias empresas el chat sondea.
        abrirMotor({ usuarioId: sesion.usuarioId, empresaId: empresa }, ajena, { flujoChat: sesion.empresas.length <= 1 })
            .then((m) => {
                actual = m;
                if (vivo && m.almacen.borradasPorSeguridad() > 0) {
                    avisar({ tono: "warning", titulo: TEXTO_SENSIBLES_BORRADAS, duracion: 0 });
                }
                if (vivo) {
                    setAbierto(m);
                } else {
                    m.motor.detener();
                    m.posiciones.detener();
                    m.chat.detener();
                    m.vivo?.detener();
                    m.almacen.cerrar();
                }
            })
            .catch((e: unknown) => vivo && setError(e));
        return () => {
            vivo = false;
            actual?.motor.detener();
            actual?.posiciones.detener();
            actual?.chat.detener();
            actual?.vivo?.detener();
            actual?.almacen.cerrar();
        };
    }, [sesion.usuarioId, sesion.nombre, empresa, intento, alSesionAjena, sesion.empresas.length]);

    // El teléfono (E4c): cerrar sesión cuelga y suelta el micrófono antes de esperar a nada (también sin señal).
    const detenerTelefono = useRef<(() => void) | null>(null);
    const registrarTelefono = useCallback((detener: (() => void) | null) => {
        detenerTelefono.current = detener;
    }, []);

    // Uno por motor abierto: cerrar sesión termina su turno antes de esperar a nada.
    const rastreador = useMemo(
        () => (abierto ? new RastreadorUbicacion(abierto.posiciones, dependenciasNavegador(sesion.usuarioId, empresa)) : null),
        [abierto, sesion.usuarioId, empresa],
    );

    useEffect(() => {
        if (rastreador) {
            registrarFinTurno(() => rastreador.terminarTurno());
        }
    }, [rastreador, registrarFinTurno]);

    // Aviso en vivo (GET /campo/eventos): solo con la app a la vista; al ocultarla se cierra y al
    // volver se reabre (el motor ya sincroniza al volver la señal o la vista).
    useEffect(() => {
        const vivoCampo = abierto?.vivo;
        if (!vivoCampo) {
            return undefined;
        }
        const alCambiar = () => (document.visibilityState === "visible" ? vivoCampo.alFrente() : vivoCampo.aSegundoPlano());
        alCambiar();
        document.addEventListener("visibilitychange", alCambiar);
        return () => {
            document.removeEventListener("visibilitychange", alCambiar);
            vivoCampo.aSegundoPlano();
        };
    }, [abierto]);

    // Un 401 con la app abierta (sesión vencida o revocada): en el momento se borra lo que vino del
    // servidor (órdenes, chat, adjuntos subidos), lo sensible y las teselas, de esta base y de las
    // demás, igual que al cerrar sesión conservando lo pendiente. La cola queda para su dueño.
    useEffect(() => {
        if (!abierto) {
            return undefined;
        }
        const base = nombreBase({ usuarioId: sesion.usuarioId, empresaId: empresa });
        return vigilarSesionPerdida(abierto.motor, {
            propias: async () => {
                await abierto.motor.olvidarDatosDelServidor();
                await abierto.almacen.olvidarSensibles();
                await abierto.chat.olvidarCache();
            },
            todas: () => Promise.all([AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", exceptoBase: base }), olvidarTeselas()]),
        });
    }, [abierto, sesion.usuarioId, empresa]);

    const cerrarSesion = useCallback<CerrarSesion>(
        async ({ conservarPendientes }) => {
            if (!abierto) {
                return;
            }
            const { motor, posiciones, almacen, chat, vivo: avisoVivo } = abierto;
            // Antes del primer await: con mala señal, `cerrarSesionApi` tarda y no deben entrar
            // puntos nuevos después de tocar «Cerrar sesión» (la cola, además, queda cerrada).
            rastreador?.terminarTurno();
            detenerTelefono.current?.();
            motor.detener();
            posiciones.detener();
            chat.detener();
            avisoVivo?.detener();
            // El turno es de esta persona: el próximo que entre en el teléfono empieza fuera de turno.
            olvidarTurno(sesion.usuarioId, empresa);
            if (conservarPendientes) {
                // Solo la cola, los adjuntos y las ubicaciones pendientes; nada que se pueda ver sin entrar.
                await motor.olvidarDatosDelServidor();
                // Los datos del titular (documento, contacto y fotos) nunca quedan sin sesión (§3.4.8).
                await almacen.olvidarSensibles();
                // La caché del chat se borra; lo que quedó por enviar sale al volver a entrar.
                await chat.olvidarCache();
            } else {
                await almacen.borrar();
            }
            olvidarSesion(sesion.usuarioId);
            // Con o sin señal: de las demás bases de campo de este navegador, lo del servidor y lo
            // sensible (sync.md §1, §3.4.8); esta ya se limpió arriba.
            const base = nombreBase({ usuarioId: sesion.usuarioId, empresaId: empresa });
            await olvidarAlCerrarSesion({ todas: () => AlmacenDexie.limpiarBasesDeCampo({ modo: "sin_sesion", exceptoBase: base }) });
            await olvidarTeselas();
            try {
                await cerrarSesionApi();
                alCerrarSesion(false);
            } catch {
                // Sin señal: la cookie sigue en la API; se cierra allí al volver la señal.
                marcarCierrePendiente(true);
                alCerrarSesion(true);
            }
        },
        [abierto, rastreador, sesion.usuarioId, empresa, alCerrarSesion],
    );

    if (error) {
        return (
            <Centro>
                <MarcaIris />
                <Aviso
                    tono="error"
                    titulo="No se pudo abrir el almacenamiento del teléfono"
                    accion={
                        <Boton
                            variante="secundario"
                            tamano="lg"
                            onClick={() => {
                                setError(null);
                                setIntento((n) => n + 1);
                            }}
                        >
                            Reintentar
                        </Boton>
                    }
                >
                    Revisa que el navegador no esté en modo privado y que haya espacio libre.
                </Aviso>
            </Centro>
        );
    }
    if (!abierto || !rastreador) {
        return (
            <Centro>
                <MarcaIris />
                <Cargando visible texto="Abriendo tus órdenes…" />
            </Centro>
        );
    }
    return (
        <ProveedorUbicacion cola={abierto.posiciones} rastreador={rastreador}>
            <ProveedorCampo motor={abierto.motor} sesion={sesion} cerrarSesion={cerrarSesion}>
                <ProveedorTelefonoCampo registrar={registrarTelefono}>
                    <ProveedorInventario inventario={abierto.inventario}>
                        <ProveedorAgenda leer={abierto.agenda}>
                            <ProveedorLibres api={abierto.libres}>
                                <ProveedorHistorial leer={abierto.historialCliente}>
                                    {/* Sin `chat.ver` (rol lectura u otro) el chat no arranca ni se ofrece. */}
                                    {sesion.permisos?.includes("chat.ver") ? (
                                        <ProveedorChat chat={abierto.chat} puedeEnviar={sesion.permisos.includes("chat.enviar")}>
                                            <TurnoAutomatico rastreador={rastreador} />
                                            <Pantallas empresa={empresa} pedirEmpresa={pedirEmpresa} />
                                        </ProveedorChat>
                                    ) : (
                                        <>
                                            <TurnoAutomatico rastreador={rastreador} />
                                            <Pantallas empresa={empresa} pedirEmpresa={pedirEmpresa} />
                                        </>
                                    )}
                                </ProveedorHistorial>
                            </ProveedorLibres>
                        </ProveedorAgenda>
                    </ProveedorInventario>
                </ProveedorTelefonoCampo>
            </ProveedorCampo>
        </ProveedorUbicacion>
    );
}
