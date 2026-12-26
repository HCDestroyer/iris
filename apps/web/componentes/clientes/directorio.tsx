"use client";

import { Aviso, Boton, Cargando, InsigniaEstado, ListaOpciones } from "@iris/ui";
import { ArrowLeft, Building2, CircleAlert, Copy, Headset, Mail, MapPin, Phone, RotateCw, Search, Server, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { BotonVincularArgos } from "@/componentes/integraciones/abrir-argos";
import { api, resolver } from "@/lib/api/cliente";
import { PERMISO_ABRIR_ARGOS } from "@/lib/asistente/permisos";
import { telefonos as partirTelefonos, type Telefono } from "@/lib/datos/telefono";
import { etiquetaServicio, type ServicioLinea } from "@/lib/datos/servicio";
import {
    AVISO_SOLO_ATENCION,
    claveExterno,
    cuantosClientes,
    directorioVisible,
    enOtraEmpresa,
    errorExterno,
    lineaExterna,
    lugarDe,
    nombresServidores,
    ordenarServiciosExternos,
    personasDistintas,
    porConfirmar,
    PERMISO_DIRECTORIO,
    presentacionGeneral,
    reducirBusqueda,
    refDeFicha,
    refDeFila,
    textoEspera,
    textoFallo,
    textoServicios,
    type ClienteDirectorio,
    type Disponibilidad,
    type EstadoBusqueda,
    type FichaDirectorio,
    type GrupoServidor,
    type SeleccionExterna,
    type ServicioDirectorio,
} from "@/lib/directorio/directorio";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { useSesion } from "@/lib/sesion";
import { LineaServicio } from "./linea-servicio";

/*
 * Clientes de otros servidores Argos (contrato con Argos 0.20.0 §16): buscar cuando la persona lo pide
 * (nunca al escribir), leer la ficha en vivo y mostrarla. Solo atención. Todo vive en memoria: ni los
 * resultados ni la ficha se guardan en el navegador.
 */

/** Etiqueta del servidor al que pertenece el cliente. */
export function InsigniaServidor({ nombre }: { nombre: string }) {
    return <InsigniaEstado tono="neutral" icono={Server} texto={nombre} title="Cliente de otro servidor Argos" data-servidor={nombre} className="max-w-full border-border bg-card" />;
}

export function InsigniaSoloAtencion() {
    return <InsigniaEstado tono="info" icono={Headset} texto="Solo atención" />;
}

export function AvisoSoloAtencion() {
    return <Aviso tono="info" titulo={<span className="font-normal text-foreground">{AVISO_SOLO_ATENCION}</span>} data-testid="aviso-solo-atencion" />;
}

// ¿Se puede buscar? ----------------------------------------------------------------------------------

export type EstadoDirectorio = { tipo: "oculto" } | { tipo: "error"; error: unknown } | { tipo: "listo"; datos: Disponibilidad };

/**
 * `GET /directorio/servidores`, una vez al montar y solo con `clientes.directorio`. `oculto`: sin el
 * permiso, mientras se lee o si la instalación no lo tiene; entonces no se muestra nada.
 */
export function useDirectorio(activo: boolean): { estado: EstadoDirectorio; reintentar: () => void } {
    const { puede } = useSesion();
    const empresa = useEmpresaPantalla();
    const pedir = activo && puede([PERMISO_DIRECTORIO]);
    const [estado, setEstado] = useState<EstadoDirectorio>({ tipo: "oculto" });
    const [intento, setIntento] = useState(0);
    useEffect(() => {
        if (!pedir) return undefined;
        const control = new AbortController();
        const vale = () => !control.signal.aborted && empresa.vigente();
        resolver(api().GET("/api/v1/directorio/servidores", { signal: control.signal, headers: empresa.cabeceras })).then(
            (datos) => {
                if (vale()) setEstado(directorioVisible(datos) ? { tipo: "listo", datos } : { tipo: "oculto" });
            },
            (error: unknown) => {
                // Un 4xx (sin permiso, un token) no se arregla reintentando: no se ofrece.
                if (vale()) setEstado(errorExterno(error).reintentable ? { tipo: "error", error } : { tipo: "oculto" });
            },
        );
        return () => control.abort();
    }, [pedir, empresa, intento]);
    const reintentar = useCallback(() => {
        setEstado({ tipo: "oculto" });
        setIntento((n) => n + 1);
    }, []);
    return { estado: pedir ? estado : { tipo: "oculto" }, reintentar };
}

/** Cuenta atrás tras un 429: mientras corre, no se puede volver a pedir. */
export function useEspera(): { segundos: number; esperar: (segundos: number) => void } {
    const [hasta, setHasta] = useState(0);
    const [ahora, setAhora] = useState(0);
    useEffect(() => {
        if (hasta === 0) return undefined;
        const t = setInterval(() => {
            const n = Date.now();
            setAhora(n);
            if (n >= hasta) setHasta(0);
        }, 1000);
        return () => clearInterval(t);
    }, [hasta]);
    const esperar = useCallback((segundos: number) => {
        const n = Date.now();
        setAhora(n);
        setHasta(n + segundos * 1000);
    }, []);
    return { segundos: hasta > ahora ? Math.ceil((hasta - ahora) / 1000) : 0, esperar };
}

export type BusquedaDirectorio = {
    estado: EstadoBusqueda | null;
    espera: number;
    esperar: (segundos: number) => void;
    buscar: (q: string) => void;
    /** Repite solo en ese servidor. */
    reintentar: (g: GrupoServidor) => void;
    limpiar: () => void;
};

/**
 * La búsqueda en los otros servidores. Cada una lleva su número y su `AbortController`: al escribir otra
 * cosa, salir o cambiar de empresa, lo que venga en camino se cancela y, si llega, se descarta.
 */
export function useBusquedaDirectorio(): BusquedaDirectorio {
    const empresa = useEmpresaPantalla();
    const [estado, despachar] = useReducer(reducirBusqueda, null);
    const { segundos: espera, esperar } = useEspera();
    const numero = useRef(0);
    const control = useRef<AbortController | null>(null);
    useEffect(() => () => control.current?.abort(), []);

    const limpiar = useCallback(() => {
        control.current?.abort();
        control.current = null;
        numero.current += 1;
        despachar({ tipo: "limpiar" });
    }, []);

    const pedir = (q: string, servidores: number[] | undefined, senal: AbortSignal) =>
        resolver(api().POST("/api/v1/directorio/buscar", { body: { q, ...(servidores ? { servidores } : {}) }, headers: empresa.cabeceras, signal: senal }));

    /** Corre la petición; solo avisa si la búsqueda sigue siendo la vigente y la empresa es la misma. */
    function correr<T>(peticion: Promise<T>, senal: AbortSignal, llego: (r: T) => void, fallo: (e: unknown) => void) {
        const vale = () => {
            if (senal.aborted) return false;
            if (empresa.vigente()) return true;
            limpiar();
            return false;
        };
        peticion.then(
            (r) => {
                if (vale()) llego(r);
            },
            (e: unknown) => {
                if (!vale()) return;
                const segundos = errorExterno(e).espera;
                if (segundos) esperar(segundos);
                fallo(e);
            },
        );
    }

    function buscar(q: string) {
        limpiar();
        if (!empresa.vigente()) return;
        const c = new AbortController();
        control.current = c;
        const n = numero.current;
        despachar({ tipo: "iniciar", n, q });
        correr(
            pedir(q, undefined, c.signal),
            c.signal,
            (r) => despachar({ tipo: "llego", n, r }),
            (error) => despachar({ tipo: "fallo", n, error }),
        );
    }

    function reintentar(g: GrupoServidor) {
        const c = control.current;
        if (!estado || !c || g.reintentando) return;
        const { n, q } = estado;
        const { servidorUid, id } = g.servidor;
        despachar({ tipo: "reintentar", n, servidorUid });
        correr(
            pedir(q, [id], c.signal),
            c.signal,
            (r) => despachar({ tipo: "reintento_llego", n, servidorUid, r }),
            (error) => despachar({ tipo: "reintento_fallo", n, servidorUid, error }),
        );
    }

    return { estado, espera, esperar, buscar, reintentar, limpiar };
}

// Piezas de la búsqueda -------------------------------------------------------------------------------

/** El error de la API con lo que se puede hacer: «Reintentar» (con espera tras un 429) o vincular el usuario. */
export function ErrorDirectorio({ error, titulo, espera, reintentar }: { error: unknown; titulo: string; espera: number; reintentar: () => void }) {
    const { puede } = useSesion();
    const e = errorExterno(error);
    return (
        <Aviso
            tono={e.espera ? "warning" : "error"}
            titulo={titulo}
            data-testid="error-directorio"
            accion={
                e.reintentable || e.sinVinculo ? (
                    <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={reintentar}>
                        <RotateCw />
                        {espera > 0 ? `Reintentar en ${textoEspera(espera)}` : "Reintentar"}
                    </Boton>
                ) : undefined
            }
        >
            {e.detalle ?? e.titulo}
            {e.sinVinculo && puede([PERMISO_ABRIR_ARGOS]) ? <BotonVincularArgos className="mt-2" /> : null}
        </Aviso>
    );
}

/** Por qué no se puede buscar, con el texto de la API. */
function porQueNo(d: Exclude<EstadoDirectorio, { tipo: "oculto" }>): string {
    if (d.tipo === "listo") return d.datos.detalle ?? "Intenta más tarde.";
    const e = errorExterno(d.error);
    return e.detalle ?? e.titulo;
}

/** «¿No está aquí?»: el botón para buscar en los otros servidores, o por qué no se puede. */
export function CajaOtrosArgos({ directorio, espera, alBuscar, alReintentar }: { directorio: EstadoDirectorio; espera: number; alBuscar: () => void; alReintentar: () => void }) {
    const { puede } = useSesion();
    if (directorio.tipo === "oculto") return null;
    const datos = directorio.tipo === "listo" ? directorio.datos : null;
    const reintentable = directorio.tipo === "error" || datos?.motivo === "argos_no_disponible";
    return (
        <div className="grid justify-items-start gap-2 rounded-xl border border-border bg-elevated px-3.5 py-3.5" data-testid="otros-argos">
            <span className="text-sm font-semibold">{datos?.disponible ? "¿No está aquí?" : "No se puede buscar en otros Argos"}</span>
            <p className="text-[0.8125rem] text-muted-foreground">
                {datos?.disponible ? `Puede ser cliente de ${nombresServidores((datos.servidores ?? []).map((s) => s.nombre))}.` : porQueNo(directorio)}
            </p>
            {datos?.disponible ? (
                <Boton variante="secundario" disabled={espera > 0} onClick={alBuscar}>
                    <Server />
                    {espera > 0 ? `Podrás buscar en ${textoEspera(espera)}` : "Buscar en otros Argos"}
                </Boton>
            ) : datos?.motivo === "sin_vinculo" && puede([PERMISO_ABRIR_ARGOS]) ? (
                <BotonVincularArgos />
            ) : reintentable ? (
                <Boton variante="secundario" tamano="sm" onClick={alReintentar}>
                    <RotateCw />
                    Reintentar
                </Boton>
            ) : null}
        </div>
    );
}

function CabeceraGrupo({ nombre, detalle }: { nombre: string; detalle?: ReactNode }) {
    return (
        <div className="flex min-w-0 items-center justify-between gap-3 bg-elevated px-3.5 py-2.5 text-[0.8125rem]">
            <span className="flex min-w-0 items-center gap-2 font-semibold">
                <Server aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-words">{nombre}</span>
            </span>
            {detalle ? <span className="shrink-0 text-muted-foreground">{detalle}</span> : null}
        </div>
    );
}

function NotaGrupo({ children }: { children: ReactNode }) {
    return <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3 text-sm text-muted-foreground">{children}</div>;
}

/** Los resultados propios dentro de la misma lista, bajo «Este Argos». */
export type GrupoPropio = { detalle: string | null; opciones: { valor: string; texto: string; contenido: ReactNode }[]; nota: ReactNode; alElegir: (valor: string) => void };

/** Resultados agrupados por servidor, con los propios arriba. Un servidor que falla lo dice y se reintenta solo él. */
export function ResultadosDirectorio({
    propio,
    busqueda,
    servidores,
    alElegir,
}: {
    propio: GrupoPropio;
    busqueda: BusquedaDirectorio;
    /** Los que se están consultando (para «Buscando en…»). */
    servidores: readonly string[];
    alElegir: (c: ClienteDirectorio) => void;
}) {
    const { estado, espera } = busqueda;
    if (!estado) return null;
    const grupos = estado.fase === "listo" ? estado.grupos : [];
    const llegaron = grupos.reduce((n, g) => n + personasDistintas(g.clientes), 0);
    const dudosos = porConfirmar(grupos).map((g) => g.servidor.nombre);
    const sinConfirmar = grupos.some((g) => g.servidor.estado === "ok" && !g.confirmado);
    const faltan = grupos.filter((g) => g.servidor.estado !== "ok").map((g) => g.servidor.nombre);
    const resumen =
        estado.fase === "buscando"
            ? "Buscando en otros Argos…"
            : estado.fase === "error"
              ? ""
              : [llegaron > 0 ? `Otros Argos: ${cuantosClientes(llegaron, sinConfirmar)}.` : "No llegaron clientes de otros Argos.", faltan.length > 0 ? `Falta la respuesta de ${nombresServidores(faltan, "y")}.` : ""].join(" ").trim();
    return (
        <div className="grid gap-3" data-testid="resultados-directorio" data-busqueda={estado.fase}>
            <span className="sr-only" role="status">
                {resumen}
            </span>
            <div className="overflow-hidden rounded-xl border border-border bg-card">
                <section aria-label="Este Argos" data-grupo="propio">
                    <CabeceraGrupo nombre="Este Argos" detalle={propio.detalle} />
                    {propio.opciones.length > 0 ? <ListaOpciones variante="filas" etiqueta="Clientes de este Argos" opciones={propio.opciones} alElegir={propio.alElegir} /> : <NotaGrupo>{propio.nota}</NotaGrupo>}
                </section>
                {grupos.map((g) => (
                    <GrupoDeServidor key={g.servidor.servidorUid} grupo={g} espera={espera} alElegir={alElegir} alReintentar={() => busqueda.reintentar(g)} />
                ))}
                {estado.fase === "buscando" ? (
                    <div className="border-t border-separador px-3.5 py-3">
                        <Cargando texto={`Buscando en ${nombresServidores(servidores, "y")}…`} visible />
                    </div>
                ) : null}
            </div>
            {estado.fase === "error" ? <ErrorDirectorio error={estado.error} titulo="No se pudo buscar en otros Argos" espera={espera} reintentar={() => busqueda.buscar(estado.q)} /> : null}
            {dudosos.length > 0 ? (
                <Aviso
                    tono="warning"
                    titulo="Puede faltar algún cliente"
                    accion={
                        <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={() => busqueda.buscar(estado.q)}>
                            <RotateCw />
                            Buscar otra vez
                        </Boton>
                    }
                >
                    {`La respuesta de ${nombresServidores(dudosos, "y")} puede no estar completa.`}
                </Aviso>
            ) : null}
        </div>
    );
}

function GrupoDeServidor({ grupo: g, espera, alElegir, alReintentar }: { grupo: GrupoServidor; espera: number; alElegir: (c: ClienteDirectorio) => void; alReintentar: () => void }) {
    const s = g.servidor;
    const ok = s.estado === "ok";
    const fallo = g.error ? errorExterno(g.error) : null;
    return (
        <section aria-label={s.nombre} data-grupo={s.servidorUid} data-estado-servidor={s.estado} className="border-t border-separador">
            <CabeceraGrupo nombre={s.nombre} detalle={ok && g.clientes.length > 0 ? cuantosClientes(personasDistintas(g.clientes), s.truncado || !g.confirmado) : null} />
            {!ok ? (
                <NotaGrupo>
                    {g.reintentando ? (
                        <Cargando texto={`Buscando en ${s.nombre}…`} visible />
                    ) : (
                        <>
                            <span className="flex min-w-0 flex-1 items-start gap-1.5 text-foreground">
                                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                                <span className="min-w-0">{fallo ? (fallo.detalle ?? fallo.titulo) : textoFallo(s)}</span>
                            </span>
                            <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={alReintentar}>
                                <RotateCw />
                                {espera > 0 ? `Reintentar en ${textoEspera(espera)}` : "Reintentar"}
                                <span className="sr-only"> · {s.nombre}</span>
                            </Boton>
                        </>
                    )}
                </NotaGrupo>
            ) : g.clientes.length === 0 ? (
                <NotaGrupo>{g.confirmado ? "Ningún cliente coincide en este servidor." : "No llegaron clientes de este servidor."}</NotaGrupo>
            ) : (
                <>
                    <ListaOpciones
                        variante="filas"
                        etiqueta={`Clientes de ${s.nombre}`}
                        opciones={g.clientes.map((c) => ({ valor: claveExterno(refDeFila(c)), texto: `${c.nombre}, ${c.codigo}, ${c.empresa.nombre}`, contenido: <OpcionExterna cliente={c} repetido={enOtraEmpresa(c, g.clientes)} /> }))}
                        alElegir={(clave) => {
                            const c = g.clientes.find((x) => claveExterno(refDeFila(x)) === clave);
                            if (c) alElegir(c);
                        }}
                    />
                    {s.truncado ? <NotaGrupo>Hay más en este servidor: escribe el nombre más completo, el teléfono o el código.</NotaGrupo> : null}
                </>
            )}
        </section>
    );
}

function OpcionExterna({ cliente: c, repetido }: { cliente: ClienteDirectorio; repetido: boolean }) {
    const estado = presentacionGeneral(c.estadoGeneral);
    const lugar = lugarDe(c);
    return (
        <span className="grid min-w-0 gap-1" data-externo={claveExterno(refDeFila(c))}>
            <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-semibold break-words">{c.nombre}</span>
                <span className="font-mono text-xs text-muted-foreground">{c.codigo}</span>
            </span>
            {lugar ? <Linea icono={MapPin}>{lugar}</Linea> : null}
            <span className="flex flex-wrap gap-x-4 gap-y-0.5">
                {c.telefonoFinal ? (
                    <Linea icono={Phone}>
                        <span aria-hidden>•••• {c.telefonoFinal}</span>
                        <span className="sr-only">Teléfono que termina en {c.telefonoFinal}</span>
                    </Linea>
                ) : null}
                <Linea icono={Building2}>{c.empresa.nombre}</Linea>
            </span>
            {repetido ? <Linea icono={Copy}>Mismo cliente en otra empresa</Linea> : null}
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{textoServicios(c)}</span>
                {estado ? <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} /> : null}
            </span>
        </span>
    );
}

function Linea({ icono: Icono, children }: { icono: typeof Phone; children: ReactNode }) {
    return (
        <span className="inline-flex min-w-0 items-start gap-1.5 text-muted-foreground">
            <Icono aria-hidden className="mt-[0.1875rem] size-3.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
        </span>
    );
}

// Elegir ----------------------------------------------------------------------------------------------

type LecturaFicha = { tipo: "cargando" } | { tipo: "error"; error: unknown } | { tipo: "listo"; ficha: FichaDirectorio; servicios: ServicioDirectorio[] };

/**
 * Paso 2: leer la ficha en su servidor (`POST /directorio/clientes/leer`) y, con varios servicios,
 * preguntar cuál. Sin servicios en la respuesta (nivel básico) se sigue sin servicio.
 */
export function ConfirmarExterno({ elegido, espera, esperar, alVolver, alTerminar }: { elegido: ClienteDirectorio; espera: number; esperar: (s: number) => void; alVolver: () => void; alTerminar: (s: SeleccionExterna) => void }) {
    const empresa = useEmpresaPantalla();
    const [lectura, setLectura] = useState<LecturaFicha>({ tipo: "cargando" });
    const [intento, setIntento] = useState(0);
    const salidas = useRef({ alTerminar, alVolver });
    useEffect(() => {
        salidas.current = { alTerminar, alVolver };
    }, [alTerminar, alVolver]);
    const { servidorUid, clienteId } = elegido;
    const empresaId = elegido.empresa.id;

    useEffect(() => {
        const control = new AbortController();
        const pedido = { servidorUid, empresaId, clienteId };
        resolver(api().POST("/api/v1/directorio/clientes/leer", { body: pedido, headers: empresa.cabeceras, signal: control.signal })).then(
            (ficha) => {
                if (control.signal.aborted) return;
                // Otra empresa activa, o una ficha que no es la pedida: no se usa ni un dato.
                if (!empresa.vigente() || claveExterno(refDeFicha(ficha)) !== claveExterno(pedido)) {
                    salidas.current.alVolver();
                    return;
                }
                const servicios = ordenarServiciosExternos(ficha.servicios ?? []);
                if (servicios.length <= 1) {
                    salidas.current.alTerminar({ ficha, servicio: servicios[0] ?? null });
                    return;
                }
                setLectura({ tipo: "listo", ficha, servicios });
            },
            (error: unknown) => {
                if (control.signal.aborted) return;
                const segundos = errorExterno(error).espera;
                if (segundos) esperar(segundos);
                setLectura({ tipo: "error", error });
            },
        );
        return () => control.abort();
    }, [servidorUid, empresaId, clienteId, empresa, esperar, intento]);

    return (
        <div className="grid content-start gap-3 rounded-xl border bg-elevated p-3.5" data-testid="elegir-externo">
            <Boton variante="fantasma" tamano="sm" className="justify-self-start" onClick={alVolver}>
                <ArrowLeft />
                Volver a los resultados
            </Boton>
            <div className="grid justify-items-start gap-1">
                <span className="font-semibold">{elegido.nombre}</span>
                <InsigniaServidor nombre={elegido.servidorNombre} />
                {lectura.tipo === "listo" ? <span className="text-sm text-muted-foreground">Tiene varios servicios: elige a cuál se refiere.</span> : null}
            </div>
            {lectura.tipo === "cargando" ? <Cargando texto={`Leyendo la ficha en ${elegido.servidorNombre}…`} visible /> : null}
            {lectura.tipo === "error" ? (
                <ErrorDirectorio
                    error={lectura.error}
                    titulo="No se pudo leer la ficha del cliente"
                    espera={espera}
                    reintentar={() => {
                        setLectura({ tipo: "cargando" });
                        setIntento((n) => n + 1);
                    }}
                />
            ) : null}
            {lectura.tipo === "listo" ? (
                <>
                    <ListaOpciones
                        etiqueta="Servicios del cliente"
                        autoFocus
                        alElegir={(id) => {
                            const servicio = lectura.servicios.find((s) => String(s.id) === id);
                            if (servicio) alTerminar({ ficha: lectura.ficha, servicio });
                        }}
                        opciones={lectura.servicios.map((s) => ({ valor: String(s.id), texto: `${etiquetaServicio(lineaExterna(s))}, ${s.codigo}`, contenido: <LineaServicio servicio={lineaExterna(s)} /> }))}
                    />
                    <Boton variante="contorno" className="justify-self-start" onClick={() => alTerminar({ ficha: lectura.ficha, servicio: null })}>
                        Continuar sin servicio específico
                    </Boton>
                </>
            ) : null}
        </div>
    );
}

// Tarjeta ---------------------------------------------------------------------------------------------

/** Los datos de un cliente de otro servidor, igual al elegirlo y en la ficha del ticket. */
export function DatosExternos({
    nombre,
    servidor,
    codigo,
    empresa,
    telefonos,
    correo,
    direccion,
    servicio,
    alQuitar,
}: {
    nombre: string;
    servidor: string;
    codigo: string | null;
    empresa: string;
    telefonos: readonly Telefono[];
    correo: string | null;
    /** La dirección leída en vivo, o el botón para leerla. */
    direccion?: ReactNode;
    servicio: ServicioLinea | null;
    alQuitar?: () => void;
}) {
    return (
        // El cliente elegido no está en un control del formulario: «Deshacer» de la isla no lo devuelve y lo avisa.
        <div className="grid gap-2 rounded-xl border bg-elevated p-3.5 text-sm" data-testid="cliente-externo" {...(alQuitar ? { "data-sin-restaurar": "Vuelve a elegir el cliente" } : {})}>
            <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-base font-semibold break-words">{nombre}</span>
                {alQuitar ? (
                    <Boton variante="fantasma" tamano="icono-sm" className="-my-1 -mr-1 shrink-0" aria-label="Quitar cliente" title="Quitar cliente" onClick={alQuitar}>
                        <X />
                    </Boton>
                ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
                <InsigniaServidor nombre={servidor} />
                <InsigniaSoloAtencion />
            </div>
            <span className="break-words text-muted-foreground">
                {codigo ? <span className="font-mono text-xs">{codigo}</span> : null}
                {codigo ? " · " : null}
                {empresa}
            </span>
            {telefonos.length > 0 || correo ? (
                <span className="flex flex-wrap gap-x-4 gap-y-1">
                    {telefonos.map((t) => (
                        <Linea key={`${t.tipo}:${t.original}`} icono={Phone}>
                            <span className="sr-only">Teléfono </span>
                            <span className="tabular-nums">{t.mostrar}</span>
                        </Linea>
                    ))}
                    {correo ? (
                        <Linea icono={Mail}>
                            <span className="sr-only">Correo </span>
                            {correo}
                        </Linea>
                    ) : null}
                </span>
            ) : null}
            {direccion}
            {servicio ? (
                <div className="rounded-xl border bg-card px-3 py-2.5" data-testid="servicio-externo">
                    <LineaServicio servicio={servicio} />
                </div>
            ) : null}
        </div>
    );
}

/** La dirección y la referencia leídas en vivo. */
export function DireccionEnVivo({ direccion, referencia }: { direccion: string | null; referencia: string | null }) {
    return (
        <span data-testid="direccion-externa">
            <Linea icono={MapPin}>
                <span className="sr-only">Dirección </span>
                {direccion ?? "Su servidor no tiene la dirección"}
                {referencia ? <span className="block">Referencia: {referencia}</span> : null}
            </Linea>
        </span>
    );
}

/** El cliente de otro servidor ya elegido en un formulario. */
export function ExternoElegido({ seleccion, alCambiar, alQuitar }: { seleccion: SeleccionExterna; alCambiar: () => void; alQuitar: () => void }) {
    const { ficha: f, servicio } = seleccion;
    return (
        <div className="grid gap-3">
            <DatosExternos
                nombre={f.nombre}
                servidor={f.servidorNombre}
                codigo={f.codigo}
                empresa={f.empresa.nombre}
                telefonos={[...partirTelefonos("movil", f.movil), ...partirTelefonos("telefono", f.telefono)]}
                correo={f.correo}
                direccion={<DireccionEnVivo direccion={f.direccion} referencia={f.referencia} />}
                servicio={servicio ? lineaExterna(servicio) : null}
                alQuitar={alQuitar}
            />
            <AvisoSoloAtencion />
            <Boton variante="secundario" className="justify-self-start" onClick={alCambiar}>
                <Search />
                Cambiar cliente
            </Boton>
        </div>
    );
}
