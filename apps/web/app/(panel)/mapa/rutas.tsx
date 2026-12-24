"use client";

import { avisar, Aviso, Boton, cn, Esqueleto, EstadoVacio, FilaLista, GrupoSegmentado, InsigniaEstado, ListaFilas, MenuAcciones, type TonoIconoFila } from "@iris/ui";
import { ArrowDown, ArrowUp, ArrowUpDown, Bot, ChevronLeft, Clock, EyeOff, Flag, Leaf, ListOrdered, MapPin, Route as IconoRuta, Send, Sparkles, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { textoDistancia } from "@iris/sync/campo";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AvisoErrorRuta, BOTONES_DEBAJO, AvisosRuta, ESPERA_PUBLICAR_MS, useAccionesRuta, type PeticionRuta } from "@/componentes/despacho/acciones-ruta";
import { SaleDe } from "@/componentes/despacho/sale-de";
import type { Encuadre, LineaRuta, PuntoParada, PuntoSalida } from "@/componentes/despacho/mapa";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import { horaDe, type Dia } from "@/lib/despacho/fechas";
import { crearRelectura } from "@/lib/despacho/vivo";
import {
    ahorroDeRuta,
    coordenadasDeGeometria,
    coordenadasReales,
    detalleSinUbicacion,
    ordenTrasMover,
    presentacionRuta,
    rutaPorTecnico,
    rutasDelDia,
    sePuedeProponer,
    sePuedeReordenar,
    TEXTO_POSICION_OCULTA,
    textoParadas,
    textoSalida,
    type ParadaRuta,
    type Ruta,
    type RutaDetalle,
} from "@/lib/despacho/rutas";
import { useLectura, type Lectura } from "@/lib/lectura";
import { ESTADOS_ORDEN, TIPOS_ORDEN } from "@/lib/ordenes/presentacion";
import { useSesion } from "@/lib/sesion";

/** Lo que el mapa dibuja de la ruta elegida. */
export type DibujoRuta = { estado: Ruta["estado"]; lineas: LineaRuta[]; paradas: PuntoParada[]; salida: PuntoSalida | null; encuadre: Encuadre };

export type TecnicoConOrdenes = { tecnicoId: number; nombre: string; pendientes: number; total: number };

const TONO_FICHA: Record<"warning" | "success" | "neutral", TonoIconoFila> = { warning: "atencion", success: "exito", neutral: "neutro" };

/** La lista es angosta también en escritorio: los estados van bajo el nombre, alineados con él, para no recortarlo. */
const ESTADOS_DEBAJO = "flex-wrap sm:flex-wrap [&>[data-slot=extremo-fila]]:order-last [&>[data-slot=extremo-fila]]:-mt-1.5 [&>[data-slot=extremo-fila]]:w-full [&>[data-slot=extremo-fila]]:pl-[3.125rem]";

function InsigniaRuta({ ruta }: { ruta: Pick<Ruta, "estado" | "desactualizada"> }) {
    const e = presentacionRuta(ruta);
    return <InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} />;
}

function InsigniaAutomatica() {
    return <InsigniaEstado tono="info" icono={Bot} texto="Recalculada por Iris" title="Iris la volvió a calcular porque cambió una orden. Falta que alguien la publique." />;
}

/** Las rutas de hoy, una por técnico, y al final quienes tienen órdenes y todavía no tienen ruta. */
export function ListaRutas({
    cabecera,
    lectura,
    agenda,
    conOrdenes,
    veRutas,
    alElegir,
    enfocar,
    className,
}: {
    cabecera: ReactNode;
    lectura: Lectura<Ruta[] | null>;
    /** Lectura de las órdenes de hoy: sin ella no se sabe quién falta, y se dice. */
    agenda: { estado: "sin_permiso" | "cargando" | "listo" } | { estado: "error"; error: unknown; reintentar: () => void };
    conOrdenes: readonly TecnicoConOrdenes[];
    veRutas: boolean;
    alElegir: (tecnicoId: number) => void;
    /** Al volver de una ruta, el foco regresa a su fila. */
    enfocar: number | null;
    className?: string;
}) {
    const todas = lectura.estado === "listo" ? (lectura.datos ?? []) : [];
    const rutas = rutaPorTecnico(todas);
    const caja = useRef<HTMLDivElement>(null);
    const [alVolverA] = useState(enfocar);
    useEffect(() => {
        if (alVolverA !== null) caja.current?.querySelector<HTMLElement>(`[data-ruta-tecnico="${alVolverA}"] button, [data-sin-ruta="${alVolverA}"] button`)?.focus();
    }, [alVolverA]);
    const sinRuta = lectura.estado === "listo" && lectura.datos ? conOrdenes.filter((t) => !rutas.some((r) => r.tecnicoId === t.tecnicoId)) : [];
    const vacio = !veRutas ? (
        <EstadoVacio icono={IconoRuta} titulo="Falta un permiso" descripcion="Hace falta el permiso «rutas.ver» para ver las rutas de los técnicos." />
    ) : lectura.estado === "error" ? (
        <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="las rutas de hoy" />
    ) : agenda.estado === "error" ? (
        <ErrorLectura error={agenda.error} reintentar={agenda.reintentar} que="las órdenes de hoy" />
    ) : lectura.estado === "cargando" || agenda.estado === "cargando" ? (
        <div className="grid w-full gap-2" aria-busy="true" aria-label="Cargando rutas">
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
        </div>
    ) : agenda.estado === "sin_permiso" ? (
        <EstadoVacio icono={IconoRuta} titulo="Todavía no hay rutas para hoy" descripcion="Para ver quién tiene órdenes y le falta la ruta hace falta el permiso «agenda.ver»." />
    ) : (
        <EstadoVacio icono={IconoRuta} titulo="Nadie tiene órdenes hoy" descripcion="Cuando programes órdenes para hoy, aquí se arma la ruta de cada técnico." />
    );
    // Con rutas a la vista, lo que falte de la agenda se dice arriba (no se da por hecho que no falta nadie).
    const falta =
        rutas.length === 0 ? null : agenda.estado === "error" ? (
            <ErrorLectura error={agenda.error} reintentar={agenda.reintentar} que="las órdenes de hoy" />
        ) : agenda.estado === "sin_permiso" ? (
            <p className="text-xs text-muted-foreground">Sin el permiso «agenda.ver» no se ve a quién le falta la ruta.</p>
        ) : null;
    return (
        <div ref={caja} className="flex min-h-0 flex-1 flex-col lg:h-full">
            <ListaFilas etiqueta="Rutas de hoy" cabecera={cabecera || falta ? <>{cabecera}{falta}</> : undefined} className={className} vacio={vacio}>
                {[
                    ...rutas.map((r) => {
                        const e = presentacionRuta(r);
                        const otra = r.estado === "borrador" && rutasDelDia(todas.filter((x) => x.tecnicoId === r.tecnicoId)).publicada !== null;
                        return (
                            <FilaLista
                                key={r.tecnicoId}
                                data-ruta-tecnico={r.tecnicoId}
                                icono={IconoRuta}
                                tonoIcono={TONO_FICHA[e.tono as keyof typeof TONO_FICHA] ?? "neutro"}
                                titulo={r.tecnicoNombre}
                                detalle={[textoParadas(r.totalParadas), r.posicionOculta ? null : textoDistancia(r.distanciaM), otra ? "sigue con la publicada" : `sale ${horaDe(r.saleEn)}`].filter(Boolean).join(" · ")}
                                etiqueta={`Ver la ruta de ${r.tecnicoNombre}`}
                                alAbrir={() => alElegir(r.tecnicoId)}
                                className={ESTADOS_DEBAJO}
                                extremoTelefono="debajo"
                                extremo={
                                    <span className="flex flex-wrap items-center gap-1.5">
                                        <InsigniaRuta ruta={r} />
                                        {r.automatica && r.estado === "borrador" ? <InsigniaAutomatica /> : null}
                                    </span>
                                }
                            />
                        );
                    }),
                    ...sinRuta.map((t) => (
                        <FilaLista
                            key={t.tecnicoId}
                            data-sin-ruta={t.tecnicoId}
                            icono={IconoRuta}
                            tonoIcono="neutro"
                            titulo={t.nombre}
                            detalle={`${t.total} ${t.total === 1 ? "orden" : "órdenes"} hoy`}
                            etiqueta={`Ver a ${t.nombre}, sin ruta`}
                            alAbrir={() => alElegir(t.tecnicoId)}
                            className={ESTADOS_DEBAJO}
                            extremoTelefono="debajo"
                            extremo={<InsigniaEstado tono="neutral" icono={Clock} texto="Sin ruta" />}
                        />
                    )),
                ]}
            </ListaFilas>
        </div>
    );
}

type PropsRutaElegida = {
    cabecera?: ReactNode;
    tecnicoId: number;
    nombre: string;
    dia: Dia;
    /** Las rutas del día (de todos): de aquí salen el borrador y la publicada de este técnico. */
    rutas: readonly Ruta[];
    /** Sube cuando hay que releer el detalle en silencio (aviso en vivo o sondeo). */
    pulso: number;
    /** Teléfono con la hoja reducida: las paradas esperan detrás de «Paradas». */
    compacta: boolean;
    alAmpliar: () => void;
    alVolver: () => void;
    /** Lo que devolvió una acción entra a la lista al momento. */
    alRuta: (r: RutaDetalle) => void;
    /** Lo leído al pulsar «Recargar»: reemplaza las de este técnico en la lista. */
    alRecargar: (suyas: Ruta[]) => void;
    /** Ve ubicaciones ahora mismo (puede perderlo con la pantalla abierta). */
    vePosiciones: boolean;
    /** Estable (`useState`): recibe el dibujo de la ruta, o `null` al salir. */
    alDibujo: (d: DibujoRuta | null) => void;
    /** Abre «Poner la bodega»; sin él, la persona no puede editar fichas. */
    ponerBase?: (() => void) | undefined;
};

/** La ruta de hoy de un técnico: resumen, ahorro, de dónde sale, paradas y publicar. */
export function RutaElegida(p: PropsRutaElegida) {
    const { tecnicoId, nombre, dia, rutas, alRuta, alDibujo } = p;
    const { puede } = useSesion();
    const { borrador, publicada } = rutasDelDia(rutas.filter((r) => r.tecnicoId === tecnicoId));
    const [vista, setVista] = useState<"borrador" | "publicada">("borrador");
    const [reciente, setReciente] = useState<RutaDetalle | null>(null);
    const elegida = vista === "publicada" ? (publicada ?? borrador) : (borrador ?? publicada);
    // La vista es siempre la que se está viendo: si llega un borrador (de Iris o de otra persona) mirando la
    // publicada, la pantalla no salta a él y «Publicar» no aparece bajo el dedo.
    if (elegida && elegida.estado !== "reemplazada" && elegida.estado !== vista) setVista(elegida.estado);
    // La última propuesta que se tuvo a la vista; otra (o rehecha) mirando la publicada es «nueva».
    const propuesta = borrador ? `${borrador.id}:${borrador.propuestaEn}` : null;
    const [propuestaVista, setPropuestaVista] = useState<string | null>(null);
    if (propuesta && elegida?.estado === "borrador" && propuestaVista !== propuesta) setPropuestaVista(propuesta);
    const propuestaNueva = propuesta !== null && elegida?.estado === "publicada" && propuestaVista !== propuesta;
    const acciones = useAccionesRuta({
        tecnicoId,
        nombre,
        dia,
        alHecho: (r, texto) => {
            setReciente(r);
            alRuta(r);
            avisar({ titulo: texto });
        },
        alRecargar: (suyas, detalle) => {
            setReciente(detalle);
            p.alRecargar(suyas);
        },
        alEncontrar: p.alRecargar,
    });
    useEffect(() => () => alDibujo(null), [alDibujo]);
    // Al abrir una ruta el foco entra a ella; el contenedor no cambia mientras carga.
    const seccion = useRef<HTMLElement>(null);
    useEffect(() => seccion.current?.focus({ preventScroll: true }), []);

    const error = (
        <>
            {propuestaNueva ? (
                <Aviso
                    tono="info"
                    titulo="Hay una propuesta nueva"
                    data-testid="propuesta-nueva"
                    className={BOTONES_DEBAJO}
                    accion={
                        <Boton variante="secundario" tamano="sm" onClick={() => setVista("borrador")}>
                            Verla
                        </Boton>
                    }
                >
                    Sigues viendo la publicada, que es la que tiene el técnico.
                </Aviso>
            ) : null}
            <AvisoErrorRuta error={acciones.error} ocupado={acciones.enviando} recargar={acciones.recargar} ejecutar={acciones.ejecutar} ponerBase={p.ponerBase} />
        </>
    );

    return (
        <section ref={seccion} tabIndex={-1} aria-label={`Ruta de ${nombre}`} data-testid="ruta-elegida" className="surface-card outline-none flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden max-lg:rounded-none! max-lg:border-0! max-lg:bg-transparent! max-lg:shadow-none!">
            {acciones.confirmacion}
            {p.cabecera ? <div className="flex-none border-b border-separador px-3.5 py-3">{p.cabecera}</div> : null}
            {elegida ? (
                <Detalle
                    key={elegida.id}
                    {...p}
                    ruta={elegida}
                    reciente={reciente}
                    enviando={acciones.enviando}
                    recienPropuesta={acciones.recienPropuesta}
                    ejecutar={acciones.ejecutar}
                    error={error}
                    versiones={
                        borrador && publicada ? (
                            <GrupoSegmentado
                                etiqueta="Ruta que se muestra"
                                valor={elegida.estado === "publicada" ? "publicada" : "borrador"}
                                alCambiar={setVista}
                                opciones={[
                                    { valor: "borrador", etiqueta: "Propuesta" },
                                    { valor: "publicada", etiqueta: "Publicada" },
                                ]}
                            />
                        ) : null
                    }
                />
            ) : (
                <div className="grid gap-3 p-4">
                    <Encabezado nombre={nombre} detalle="Todavía no tiene ruta para hoy" alVolver={p.alVolver} />
                    {error}
                    {puede(["rutas.proponer"]) ? (
                        <Boton disabled={acciones.enviando} onClick={() => void acciones.ejecutar({ accion: "proponer" })}>
                            <Sparkles />
                            {acciones.enviando ? "Proponiendo…" : "Proponer ruta"}
                        </Boton>
                    ) : (
                        <p className="text-sm text-muted-foreground">Para proponerla hace falta el permiso «rutas.proponer».</p>
                    )}
                </div>
            )}
        </section>
    );
}

function Encabezado({ nombre, detalle, alVolver, estado, children, menu }: { nombre: string; detalle: string; alVolver: () => void; estado?: ReactNode; children?: ReactNode; menu?: ReactNode }) {
    return (
        <div className="flex min-w-0 items-start gap-1.5">
            <Boton variante="fantasma" tamano="icono" className="-ml-2 flex-none" aria-label="Volver a las rutas" title="Volver a las rutas" onClick={alVolver}>
                <ChevronLeft />
            </Boton>
            <div className="grid min-w-0 flex-1 gap-1">
                <h2 className="truncate text-base leading-tight font-bold">{nombre}</h2>
                <p className="text-xs text-muted-foreground tabular-nums" data-testid="resumen-ruta">
                    {detalle}
                </p>
                {children ? <div className="flex flex-wrap items-center gap-1.5 pt-0.5 empty:hidden">{children}</div> : null}
            </div>
            {estado}
            {menu}
        </div>
    );
}

function Detalle({
    ruta,
    reciente,
    enviando,
    recienPropuesta,
    ejecutar,
    error,
    versiones,
    nombre,
    pulso,
    vePosiciones,
    compacta,
    alAmpliar,
    alVolver,
    alDibujo,
    ponerBase,
}: PropsRutaElegida & { ruta: Ruta; reciente: RutaDetalle | null; enviando: boolean; recienPropuesta: boolean; ejecutar: (p: PeticionRuta) => Promise<void>; error: ReactNode; versiones: ReactNode }) {
    const { puede } = useSesion();
    const router = useRouter();
    const [ordenando, setOrdenando] = useState(false);
    // Recién aparecida (al cambiar de vista o porque llegó sola), «Publicar» espera: no recibe un toque que iba a otra cosa.
    const [asentada, setAsentada] = useState(false);
    useEffect(() => {
        const t = setTimeout(() => setAsentada(true), ESPERA_PUBLICAR_MS);
        return () => clearTimeout(t);
    }, []);
    const lectura = useLectura<RutaDetalle>((signal) => resolver(api().GET("/api/v1/rutas/{id}", { params: { path: { id: ruta.id } }, signal })));
    const { refrescar, reemplazar } = lectura;
    const leido = lectura.estado === "listo";
    // Un aviso durante una lectura no se pierde: se lee otra vez al terminar (también durante la primera).
    const releer = useRef<(() => Promise<void>) | null>(null);
    useEffect(() => {
        releer.current = crearRelectura(() => refrescar({ silencioso: true }));
    }, [refrescar]);
    const atendido = useRef({ pulso, version: ruta.version });
    useEffect(() => {
        if (!leido || (atendido.current.pulso === pulso && atendido.current.version === ruta.version)) return;
        atendido.current = { pulso, version: ruta.version };
        void releer.current?.();
    }, [pulso, ruta.version, leido]);

    // Lo que devolvió una acción (o «Recargar») se ve al momento; una lectura más nueva lo reemplaza.
    const suya = reciente?.id === ruta.id ? reciente : null;
    useEffect(() => {
        if (suya) reemplazar(suya);
    }, [suya, reemplazar]);
    const leida = lectura.estado === "listo" ? lectura.datos : null;
    const entera = suya && (!leida || suya.version > leida.version) ? suya : leida;
    const d = useMemo(() => (entera && !vePosiciones ? detalleSinUbicacion(entera) : entera), [entera, vePosiciones]);

    const listaParadas = useRef<HTMLOListElement>(null);
    /** «Paradas» desaparece al ampliar: el foco pasa a la lista. */
    const irAParadas = useRef(false);
    useEffect(() => {
        if (!irAParadas.current || compacta) return;
        irAParadas.current = false;
        listaParadas.current?.focus({ preventScroll: true });
    }, [compacta]);

    const dibujo = useMemo(() => (d ? dibujoDeRuta(d) : null), [d]);
    useEffect(() => alDibujo(dibujo), [dibujo, alDibujo]);

    if (!d) {
        return (
            <div className="grid gap-3 p-4">
                <Encabezado nombre={nombre} detalle={textoParadas(ruta.totalParadas)} alVolver={alVolver} />
                {lectura.estado === "error" ? <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="la ruta" /> : <Esqueleto className="h-32" />}
            </div>
        );
    }

    const paradas = d.paradas ?? [];
    const puedeProponer = puede(["rutas.proponer"]) && sePuedeProponer(d);
    const reordenable = puedeProponer && sePuedeReordenar(d);
    const publicable = d.estado === "borrador" && puede(["rutas.publicar"]);
    // La versión del borrador que se ve; mirando la publicada, `useAccionesRuta` pone la del borrador que haya.
    const version = d.estado === "borrador" ? { version: d.version } : {};
    const proponer = () => void ejecutar({ accion: "proponer", salida: d.salida, ...version });
    const textoProponer = d.modo === "manual" ? "Que la ordene Iris" : "Volver a proponer";
    const ordenManual = d.modo === "manual" && !paradas.some((x) => x.oculta) ? paradas.map((x) => x.ordenId) : undefined;
    const conParadas = !compacta;

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-ruta={d.id} data-estado-ruta={d.estado}>
            {/* `relative`: los textos solo para lector (absolutos) se recortan aquí y no estiran la página. */}
            <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
                <div className="grid gap-3 px-4 pt-3 pb-3 max-lg:pt-1 [&>*]:min-w-0">
                    <Encabezado
                        nombre={nombre}
                        detalle={`${textoParadas(d.totalParadas)} · ${textoSalida(d, puedeProponer).replace(/^./, (c) => c.toLowerCase())}`}
                        alVolver={alVolver}
                        estado={<span className="flex-none pt-1.5"><InsigniaRuta ruta={d} /></span>}
                        menu={
                            <MenuAcciones
                                etiqueta={`Acciones de la ruta de ${nombre}`}
                                acciones={[
                                    { id: "proponer", texto: textoProponer, icono: Sparkles, permitida: puedeProponer, deshabilitada: enviando, alElegir: proponer },
                                    { id: "despacho", texto: "Abrir en Despacho", icono: IconoRuta, permitida: puede(["agenda.ver"]), alElegir: () => router.push("/despacho") },
                                ]}
                            />
                        }
                    >
                        {d.automatica && d.estado === "borrador" ? <InsigniaAutomatica /> : null}
                        {d.modo === "manual" ? <InsigniaEstado tono="neutral" icono={ArrowUpDown} texto="Orden a mano" /> : null}
                    </Encabezado>
                    {versiones}
                    {error}
                    <AvisosRuta
                        ruta={d}
                        proponer={
                            puedeProponer ? (
                                <Boton variante="secundario" tamano="sm" disabled={enviando} onClick={proponer}>
                                    <Sparkles />
                                    {textoProponer}
                                </Boton>
                            ) : null
                        }
                    />
                    <Ahorro ruta={d} />
                    {puedeProponer ? (
                        <SaleDe
                            ruta={d}
                            enviando={enviando}
                            vePosiciones={vePosiciones}
                            esHoy
                            alCambiar={(salida) => void ejecutar({ accion: "proponer", salida, ...version, ...(ordenManual ? { ordenIds: ordenManual, desde: d.id } : {}) })}
                            ponerBase={ponerBase}
                        />
                    ) : null}
                </div>
                {conParadas ? (
                    <>
                        {paradas.some((x) => x.oculta) ? <p className="px-4 pb-2 text-xs text-muted-foreground">Hay paradas fuera de tu alcance: se ve solo su lugar y el mapa no dibuja el trazo.</p> : null}
                        <ol ref={listaParadas} tabIndex={-1} aria-label="Paradas" className="outline-none divide-y divide-separador border-t border-separador">
                            {paradas.map((x, i) => (
                                <FilaParada
                                    key={`${x.posicion}:${x.ordenId}`}
                                    p={x}
                                    ordenando={ordenando && reordenable}
                                    subir={reordenable ? ordenTrasMover(paradas, i, -1) : null}
                                    bajar={reordenable ? ordenTrasMover(paradas, i, 1) : null}
                                    enviando={enviando}
                                    mover={(ordenIds) => void ejecutar({ accion: "proponer", version: d.version, ordenIds, desde: d.id, salida: d.salida })}
                                />
                            ))}
                        </ol>
                    </>
                ) : null}
            </div>
            <div className="flex flex-none gap-2.5 border-t border-separador p-3.5 max-lg:border-0 max-lg:px-4 max-lg:py-2">
                {publicable ? (
                    <Boton className="flex-1 max-lg:h-12" disabled={enviando || recienPropuesta || !asentada || d.desactualizada} onClick={() => void ejecutar({ accion: "publicar", rutaId: d.id, version: d.version })}>
                        <Send />
                        Publicar al técnico
                    </Boton>
                ) : puedeProponer && !d.desactualizada && !reordenable ? (
                    <Boton className="flex-1 max-lg:h-12" variante="secundario" disabled={enviando} onClick={proponer}>
                        <Sparkles />
                        {textoProponer}
                    </Boton>
                ) : null}
                {compacta ? (
                    <Boton variante="contorno" className={cn("max-lg:h-12", !puedeProponer && !publicable && "flex-1")}
                        onClick={() => {
                            irAParadas.current = true;
                            alAmpliar();
                        }}
                    >
                        <ListOrdered />
                        Paradas
                    </Boton>
                ) : reordenable ? (
                    <Boton variante="contorno" className="max-lg:h-12" aria-pressed={ordenando} onClick={() => setOrdenando((x) => !x)}>
                        <ArrowUpDown />
                        {ordenando ? "Listo" : "Cambiar orden"}
                    </Boton>
                ) : null}
            </div>
        </div>
    );
}

const FRANJAS: Record<"ahorra" | "mas" | "igual", { icono: LucideIcon; clase: string }> = {
    ahorra: { icono: Leaf, clase: "bg-exito-fondo text-success" },
    mas: { icono: Clock, clase: "bg-atencion-fondo text-warning" },
    igual: { icono: IconoRuta, clase: "bg-relleno text-muted-foreground" },
};

/** Franja del ahorro frente al orden de las citas. Sin con qué comparar no aparece. */
function Ahorro({ ruta }: { ruta: RutaDetalle }) {
    if (ruta.posicionOculta) {
        return (
            <Aviso tono="neutral" icono={EyeOff} titulo="Sin tiempos ni distancias" data-testid="posicion-oculta">
                {TEXTO_POSICION_OCULTA}
            </Aviso>
        );
    }
    const a = ahorroDeRuta(ruta);
    if (!a) return null;
    const { icono: Icono, clase } = FRANJAS[a.tipo];
    return (
        <div data-testid="ahorro" data-ahorro={a.tipo} className={cn("flex items-center gap-3 rounded-xl px-3.5 py-2.5", clase)}>
            <Icono aria-hidden className="size-5 flex-none" />
            <div className="min-w-0">
                <p className="text-sm font-bold">{a.titulo}</p>
                <p className="text-xs">{a.detalle}</p>
            </div>
        </div>
    );
}

function FilaParada({ p, ordenando, subir, bajar, enviando, mover }: { p: ParadaRuta; ordenando: boolean; subir: number[] | null; bajar: number[] | null; enviando: boolean; mover: (ids: number[]) => void }) {
    if (p.oculta) {
        return (
            <li data-parada="oculta" className="flex items-center gap-3 px-4 py-3 text-sm text-muted-foreground">
                <Numero n={p.posicion} hecha={false} />
                <EyeOff aria-hidden className="size-4" />
                Parada fuera de tu alcance
            </li>
        );
    }
    const estado = p.estado === "" || p.estado === "programada" ? null : ESTADOS_ORDEN[p.estado];
    const hecha = p.finalizadaEn !== null;
    const orden = p.tipo === "" ? p.numero : `${p.numero} · ${TIPOS_ORDEN[p.tipo].texto}`;
    const ventana = p.ventanaInicio && p.ventanaFin ? `${horaDe(p.ventanaInicio)}–${horaDe(p.ventanaFin)}` : null;
    return (
        <li data-parada={p.numero} className={cn("flex items-start gap-3 px-4 py-3 text-sm", !p.vigente && "opacity-70")}>
            <Numero n={p.posicion} hecha={hecha} />
            <div className="grid min-w-0 flex-1 gap-1">
                <Link href={`/ordenes/${p.ordenId}`} title={p.clienteNombre ?? undefined} className="truncate font-semibold underline-offset-4 hover:underline">
                    {p.clienteNombre ?? orden}
                </Link>
                <span className="line-clamp-2 text-xs text-muted-foreground">{[p.clienteNombre ? orden : null, p.direccion].filter(Boolean).join(" · ")}</span>
                <span className="flex flex-wrap gap-1.5 empty:hidden">
                    {p.prioridad === "alta" ? <InsigniaEstado tono="warning" icono={Flag} texto="Prioridad alta" /> : null}
                    {estado ? <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} /> : null}
                    {p.fueraDeVentana && !p.llegadaReal ? <InsigniaEstado tono="warning" icono={Clock} texto="Llega tarde a la ventana" /> : null}
                    {p.vigente ? null : <InsigniaEstado tono="warning" texto="Ya no está en esta ruta" />}
                    {p.sinCoordenadas ? <InsigniaEstado tono="neutral" icono={MapPin} texto="Sin ubicación" /> : null}
                </span>
            </div>
            {ordenando ? (
                <span className="flex flex-none gap-1">
                    <Boton variante="contorno" tamano="icono" aria-label={`Subir ${p.numero}`} title="Subir" disabled={!subir || enviando} onClick={() => subir && mover(subir)}>
                        <ArrowUp />
                    </Boton>
                    <Boton variante="contorno" tamano="icono" aria-label={`Bajar ${p.numero}`} title="Bajar" disabled={!bajar || enviando} onClick={() => bajar && mover(bajar)}>
                        <ArrowDown />
                    </Boton>
                </span>
            ) : (
                <span className="grid flex-none justify-items-end gap-0.5 text-right tabular-nums">
                    <span className="font-semibold">
                        <span className="sr-only">{p.llegadaReal ? "Llegó" : "Llegada estimada"} </span>
                        {p.llegadaReal ? horaDe(p.llegadaReal) : p.llegadaEstimada ? horaDe(p.llegadaEstimada) : "sin hora"}
                    </span>
                    {p.llegadaReal ? <span className="text-xs text-muted-foreground">llegó</span> : null}
                    {ventana ? (
                        <span className="text-xs text-muted-foreground">
                            <span className="sr-only">Ventana acordada </span>
                            {ventana}
                        </span>
                    ) : p.distanciaM > 0 ? (
                        <span className="text-xs text-muted-foreground">{textoDistancia(p.distanciaM)}</span>
                    ) : null}
                </span>
            )}
        </li>
    );
}

function Numero({ n, hecha }: { n: number; hecha: boolean }) {
    return (
        <span
            aria-label={`Parada ${n}`}
            className={cn("grid size-7 flex-none place-items-center rounded-full text-xs font-bold tabular-nums", hecha ? "bg-exito-fondo text-success" : "bg-primario-suave text-primario-texto")}
        >
            {n}
        </span>
    );
}

/** Lo que el mapa dibuja: el trazo (y el recorrido real, si lo hay), las paradas numeradas y la salida. */
export function dibujoDeRuta(d: RutaDetalle): DibujoRuta {
    const lineas: LineaRuta[] = [
        { id: "propuesta", coordenadas: coordenadasDeGeometria(d.geometria) ?? [] },
        { id: "real", coordenadas: coordenadasReales(d.real) ?? [] },
    ];
    const paradas = (d.paradas ?? []).flatMap((p): PuntoParada[] => {
        if (p.oculta || p.lat === null || p.lon === null) return [];
        const partes = [
            `Parada ${p.posicion}`,
            p.clienteNombre,
            p.numero,
            p.llegadaReal ? `llegó ${horaDe(p.llegadaReal)}` : p.llegadaEstimada ? `llega ${horaDe(p.llegadaEstimada)}` : null,
            p.prioridad === "alta" ? "prioridad alta" : null,
        ];
        return [{ numero: p.posicion, lat: p.lat, lon: p.lon, texto: partes.filter(Boolean).join(" · "), alta: p.prioridad === "alta", hecha: p.finalizadaEn !== null }];
    });
    const salida: PuntoSalida | null =
        d.salidaLat !== null && d.salidaLon !== null && (d.origenSalida === "base" || d.origenSalida === "posicion")
            ? { lat: d.salidaLat, lon: d.salidaLon, deBase: d.origenSalida === "base", texto: d.origenSalida === "base" ? "Sale de la bodega" : "Sale de donde estaba" }
            : null;
    const puntos: [number, number][] = [...(lineas[0]?.coordenadas ?? []), ...paradas.map((p): [number, number] => [p.lon, p.lat]), ...(salida ? [[salida.lon, salida.lat] as [number, number]] : [])];
    return { estado: d.estado, lineas, paradas, salida, encuadre: { clave: `ruta-${d.tecnicoId}-${d.id}`, puntos } };
}
