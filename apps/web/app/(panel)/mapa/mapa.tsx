"use client";

import {
    avisar,
    Aviso,
    Boton,
    BotonEnviar,
    BotonManualPantalla,
    CampoSelector,
    cn,
    DialogoCerrar,
    DialogoContenido,
    DialogoPie,
    DialogoProtegido,
    Esqueleto,
    EstadoVacio,
    FilaLista,
    InsigniaEstado,
    ListaFilas,
    MenuAcciones,
    PestanasSegmentadas,
    useCambiosSinGuardar,
    VistaRapida,
    type TonoIconoFila,
} from "@iris/ui";
import { ClipboardList, Eye, MapPin, MapPinOff, Network, Route, SquareArrowOutUpRight, UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useAhora, usePosiciones } from "@/componentes/despacho/datos";
import { MapaDespacho, type Enfoque, type PuntoOrden, type PuntoTecnico } from "@/componentes/despacho/mapa";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { avisoOrden } from "@/lib/avisos";
import type { Calendario, Tecnico } from "@/lib/despacho/calendario";
import { diaDesdeIso, horaDe, hoyGuatemala, rangoUtc, textoAntiguedad } from "@/lib/despacho/fechas";
import { antiguedadAhora, frescura, iniciales, INTERVALO_POSICIONES_MS, textoPosicion } from "@/lib/despacho/posiciones";
import { equipoDeHoy, ESTADOS_TECNICO, type TecnicoHoy } from "@/lib/inicio/equipo";
import { useLectura, type Lectura } from "@/lib/lectura";
import { TIPOS_ORDEN, type Orden } from "@/lib/ordenes/presentacion";
import { useSesion } from "@/lib/sesion";

type Lista = "tecnicos" | "ordenes" | "red";

/** Órdenes sin técnico que se leen para el mapa. */
const LIMITE_SIN_TECNICO = 100;

/** Color del marcador de un técnico según su estado del día (en sitio, en camino, sin señal…). */
const TONO_MARCADOR = {
    en_sitio: "success",
    en_camino: "info",
    en_pausa: "warning",
    sin_senal: "neutral",
    ausente: "neutral",
    termino: "success",
    sin_iniciar: "neutral",
    sin_ordenes: "neutral",
} as const;

/** Tono de estado a ficha de color del ícono de la fila. */
const FICHA_TONO: Record<"success" | "info" | "warning" | "error" | "neutral", TonoIconoFila> = {
    success: "exito",
    info: "info",
    warning: "atencion",
    error: "peligro",
    neutral: "neutro",
};

/** La lista flota dentro de su tarjeta y se desplaza por dentro (nunca la página). */
const CLASE_LISTA = "max-h-[24rem] lg:max-h-[calc(100dvh-12rem)]";

/**
 * Mapa (nuevo diseño, estilo Argos): técnicos en vivo y órdenes sin asignar sobre MapLibre (teselas
 * OSM), con la lista al lado (Técnicos · Órdenes · Red, filas sin caja con su menú ⋯) y la leyenda.
 * Tocar un técnico abre su vista rápida: la orden actual, la siguiente y «Asignar orden». Usa lo
 * que ya existe: `GET /campo/posiciones/ultimas`, `GET /agenda` de hoy, `GET /tecnicos` y
 * `GET /ordenes?sinTecnico=true`.
 */
export function PantallaMapa() {
    const { puede } = useSesion();
    const router = useRouter();
    const veAgenda = puede(["agenda.ver"]);
    const vePosiciones = puede(["campo.ver_posiciones"]);
    const veOrdenes = puede(["ordenes.ver"]);
    const hoy = hoyGuatemala();
    const ahora = useAhora(5_000);
    const [lista, setLista] = useState<Lista>(vePosiciones || veAgenda ? "tecnicos" : "ordenes");
    const [elegido, setElegido] = useState<number | null>(null);
    const [enfoque, setEnfoque] = useState<Enfoque | null>(null);
    const [asignarA, setAsignarA] = useState<TecnicoHoy | null>(null);

    const agenda = useLectura<Calendario | null>((signal) =>
        veAgenda ? resolver(api().GET("/api/v1/agenda", { params: { query: rangoUtc(hoy, 1) }, signal })) : Promise.resolve(null),
    );
    const tecnicos = useLectura<Tecnico[] | null>(async (signal) =>
        veAgenda ? ((await resolver(api().GET("/api/v1/tecnicos", { params: { query: { activo: "true", limit: 200 } }, signal }))).data ?? []) : null,
    );
    const posiciones = usePosiciones({ cuadrillaId: null, zonaId: null }, vePosiciones, INTERVALO_POSICIONES_MS);
    const sinTecnico = useLectura<{ ordenes: Orden[]; cortada: boolean } | null>(async (signal) => {
        if (!veOrdenes) return null;
        const p = await resolver(
            api().GET("/api/v1/ordenes", { params: { query: { sinTecnico: true, estado: ["pendiente", "programada"], limit: LIMITE_SIN_TECNICO } }, signal }),
        );
        return { ordenes: p.data ?? [], cortada: p.nextCursor !== null };
    });

    const leidas = posiciones.estado === "listo" && posiciones.datos ? posiciones.datos : null;
    const vivas = useMemo(
        () => (leidas ? (leidas.respuesta.data ?? []).map((p) => ({ ...p, antiguedad: antiguedadAhora(p, leidas.leidaEn, ahora) })) : null),
        [leidas, ahora],
    );
    const equipo: TecnicoHoy[] = useMemo(() => {
        if (agenda.estado !== "listo" || tecnicos.estado !== "listo") return [];
        const base = tecnicos.datos ?? [];
        // Sin agenda.ver: los técnicos salen de sus posiciones (sin avance del día).
        if (!agenda.datos) {
            return (vivas ?? []).map((p) => ({
                usuarioId: p.tecnicoId,
                nombre: p.nombre,
                estado: frescura(p.antiguedad) === "sin_senal" ? ("sin_senal" as const) : ("sin_iniciar" as const),
                total: 0,
                terminadas: 0,
                actual: undefined,
                siguiente: undefined,
                antiguedadSeg: p.antiguedad,
            }));
        }
        return equipoDeHoy(base, agenda.datos.citas ?? [], agenda.datos.ausencias ?? [], vivas, hoy, ahora);
    }, [agenda, tecnicos, vivas, hoy, ahora]);

    const puntosTecnicos: PuntoTecnico[] = (vivas ?? []).map((p) => {
        const fila = equipo.find((f) => f.usuarioId === p.tecnicoId);
        const estado = fila ? ESTADOS_TECNICO[fila.estado] : null;
        const f = frescura(p.antiguedad);
        return {
            tecnicoId: p.tecnicoId,
            nombre: p.nombre,
            iniciales: iniciales(p.nombre),
            lat: p.lat,
            lon: p.lon,
            frescura: f,
            texto: estado ? `${estado.texto} · ${textoPosicion(p.antiguedad)}` : textoPosicion(p.antiguedad),
            ...(fila ? { tono: f === "sin_senal" ? "neutral" : TONO_MARCADOR[fila.estado] } : {}),
            etiqueta: `${p.nombre.split(" ")[0] ?? p.nombre} · ${(f === "sin_senal" ? "sin señal" : (estado?.texto ?? "en vivo")).toLowerCase()}`,
        };
    });
    const ordenesSinTecnico = sinTecnico.estado === "listo" && sinTecnico.datos ? sinTecnico.datos.ordenes : [];
    const puntosOrdenes: PuntoOrden[] = ordenesSinTecnico
        .filter((o): o is Orden & { lat: number; lon: number } => o.lat !== null && o.lon !== null)
        .map((o) => ({
            ordenId: o.id,
            numero: o.numero,
            estado: o.estado,
            lat: o.lat,
            lon: o.lon,
            detalle: `${TIPOS_ORDEN[o.tipo].texto} · ${o.direccion}`,
            sinAsignar: true,
        }));
    const sinCoordenadas = ordenesSinTecnico.length - puntosOrdenes.length;

    const filaElegida = elegido !== null ? equipo.find((f) => f.usuarioId === elegido) : undefined;
    const posElegida = elegido !== null ? vivas?.find((p) => p.tecnicoId === elegido) : undefined;
    const enfocar = (lat: number, lon: number) => setEnfoque({ lat, lon, n: Date.now() });
    const elegirTecnico = (id: number) => {
        setElegido(id);
        const p = vivas?.find((x) => x.tecnicoId === id);
        if (p) enfocar(p.lat, p.lon);
    };
    const puedeAsignar = puede(["ordenes.asignar"]) && veOrdenes;

    const nTecnicos = vePosiciones ? (vivas ? vivas.length : undefined) : equipo.length || undefined;
    // Con más órdenes de las que se leen, el contador es el de las leídas y el pie de la lista lo dice.
    const nOrdenes = veOrdenes && sinTecnico.estado === "listo" && sinTecnico.datos ? ordenesSinTecnico.length : undefined;

    const pestanas = (
        <PestanasSegmentadas<Lista>
            etiqueta="Qué mostrar"
            ancho
            className="w-full"
            seleccionada={lista}
            alCambiar={setLista}
            pestanas={[
                { id: "tecnicos", etiqueta: "Técnicos", ...(nTecnicos !== undefined ? { contador: nTecnicos } : {}) },
                { id: "ordenes", etiqueta: "Órdenes", ...(nOrdenes !== undefined ? { contador: nOrdenes } : {}) },
                { id: "red", etiqueta: "Red" },
            ]}
        />
    );

    return (
        <div className="grid gap-4 [&>*]:min-w-0">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="grid gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <h1 className="text-[1.375rem] font-semibold tracking-[-0.015em]">Mapa</h1>
                        <BotonManualPantalla />
                    </div>
                    <p className="text-sm text-muted-foreground">Técnicos en vivo y órdenes sin asignar.</p>
                </div>
                {veAgenda ? (
                    <Boton asChild variante="secundario" tamano="sm">
                        <Link href="/despacho">
                            <Route />
                            Rutas y despacho
                        </Link>
                    </Boton>
                ) : null}
            </div>

            <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-[22rem_minmax(0,1fr)]">
                {lista === "tecnicos" ? (
                    <ListaTecnicos
                        cabecera={pestanas}
                        equipo={equipo}
                        vivas={vivas}
                        cargando={agenda.estado === "cargando" || tecnicos.estado === "cargando" || (vePosiciones && posiciones.estado === "cargando")}
                        errores={[agenda, tecnicos, posiciones].flatMap((l) => (l.estado === "error" ? [{ error: l.error, reintentar: l.reintentar }] : []))}
                        vePosiciones={vePosiciones}
                        elegido={elegido}
                        puedeAsignar={puedeAsignar}
                        veRutas={veAgenda}
                        alElegir={elegirTecnico}
                        alEnfocar={enfocar}
                        alAsignar={setAsignarA}
                    />
                ) : lista === "ordenes" ? (
                    <ListaOrdenes
                        cabecera={pestanas}
                        lectura={sinTecnico}
                        veOrdenes={veOrdenes}
                        sinCoordenadas={sinCoordenadas}
                        alEnfocar={enfocar}
                        alAbrir={(id) => router.push(`/ordenes/${id}`)}
                    />
                ) : (
                    <ListaFilas
                        etiqueta="Red"
                        cabecera={pestanas}
                        className={CLASE_LISTA}
                        vacio={
                            <EstadoVacio
                                icono={Network}
                                titulo="Sin datos de red en el mapa"
                                descripcion="Iris todavía no recibe de Horus la ubicación de routers y nodos. Las caídas de red siguen llegando como tickets de incidente."
                            />
                        }
                    >
                        {[]}
                    </ListaFilas>
                )}

                <MapaDespacho
                    etiqueta="Mapa de técnicos y órdenes"
                    ordenes={puntosOrdenes}
                    tecnicos={puntosTecnicos}
                    lineas={[]}
                    enfoque={enfoque}
                    alElegirTecnico={(id) => setElegido((x) => (x === id ? null : id))}
                    tecnicoElegido={elegido}
                    className="h-[26rem] rounded-2xl sm:h-[32rem] lg:h-[calc(100dvh-12rem)] lg:min-h-[32rem]"
                >
                    <ul
                        aria-label="Leyenda"
                        className="pointer-events-none absolute bottom-8 left-2 flex max-w-[calc(100%-1rem)] flex-wrap gap-x-3 gap-y-1 rounded-xl border border-border bg-background px-3 py-1.5 shadow-sm"
                    >
                        {(
                            [
                                ["success", "rounded-full", "En sitio"],
                                ["info", "rounded-full", "En camino"],
                                ["neutral", "rounded-full", "Sin señal"],
                                ["warning", "rounded-[2px]", "Orden sin asignar"],
                            ] as const
                        ).map(([tono, forma, texto]) => (
                            <li key={texto} className="inline-flex items-center gap-1.5 text-[0.6875rem] font-medium">
                                <span
                                    aria-hidden
                                    className={cn(
                                        "size-2",
                                        forma,
                                        tono === "success" ? "bg-success" : tono === "info" ? "bg-info" : tono === "warning" ? "bg-warning" : "bg-muted-foreground",
                                    )}
                                />
                                {texto}
                            </li>
                        ))}
                    </ul>
                </MapaDespacho>
            </div>

            <VistaTecnico
                abierta={elegido !== null}
                nombre={filaElegida?.nombre ?? posElegida?.nombre ?? `Técnico ${elegido ?? ""}`}
                fila={filaElegida}
                antiguedad={posElegida?.antiguedad}
                puedeAsignar={puedeAsignar}
                alCerrar={() => setElegido(null)}
                alAsignar={() => filaElegida && setAsignarA(filaElegida)}
            />

            {asignarA ? (
                <DialogoAsignarOrden
                    tecnico={asignarA}
                    ordenes={ordenesSinTecnico}
                    alCerrar={() => setAsignarA(null)}
                    alHecho={() => {
                        setAsignarA(null);
                        void sinTecnico.refrescar();
                        void agenda.refrescar();
                    }}
                />
            ) : null}
        </div>
    );
}

function Cargando({ etiqueta }: { etiqueta: string }) {
    return (
        <div className="grid w-full gap-2" aria-busy="true" aria-label={etiqueta}>
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
            <Esqueleto className="h-12" />
        </div>
    );
}

function ListaTecnicos({
    cabecera,
    equipo,
    vivas,
    cargando,
    errores,
    vePosiciones,
    elegido,
    puedeAsignar,
    veRutas,
    alElegir,
    alEnfocar,
    alAsignar,
}: {
    cabecera: ReactNode;
    equipo: readonly TecnicoHoy[];
    vivas: readonly { tecnicoId: number; antiguedad: number; lat: number; lon: number }[] | null;
    cargando: boolean;
    errores: { error: unknown; reintentar: () => void }[];
    vePosiciones: boolean;
    elegido: number | null;
    puedeAsignar: boolean;
    veRutas: boolean;
    alElegir: (id: number) => void;
    alEnfocar: (lat: number, lon: number) => void;
    alAsignar: (t: TecnicoHoy) => void;
}) {
    const router = useRouter();
    const primero = errores[0];
    const vacio = primero ? (
        <ErrorLectura error={primero.error} reintentar={primero.reintentar} que="los técnicos" />
    ) : cargando ? (
        <Cargando etiqueta="Cargando técnicos" />
    ) : (
        <EstadoVacio icono={MapPin} titulo="No hay técnicos activos" />
    );
    const filas = primero || cargando ? [] : equipo;
    return (
        <ListaFilas etiqueta="Técnicos" cabecera={cabecera} className={CLASE_LISTA} vacio={vacio}>
            {filas.map((f) => {
                const e = ESTADOS_TECNICO[f.estado];
                const pos = vivas?.find((p) => p.tecnicoId === f.usuarioId);
                const donde = vePosiciones ? (pos ? textoAntiguedad(pos.antiguedad) : "sin posición") : f.total > 0 ? `${f.terminadas} de ${f.total}` : null;
                const orden = f.actual ? f.actual.numero : f.siguiente ? `Siguiente: ${f.siguiente.numero} · ${horaDe(f.siguiente.inicio)}` : null;
                const detalle = [donde, orden].filter(Boolean).join(" · ") || undefined;
                return (
                    <FilaLista
                        key={f.usuarioId}
                        data-tecnico-mapa={f.usuarioId}
                        icono={e.icono}
                        tonoIcono={FICHA_TONO[e.tono]}
                        titulo={f.nombre}
                        detalle={detalle}
                        etiqueta={`Ver a ${f.nombre}`}
                        activa={elegido === f.usuarioId}
                        alAbrir={() => alElegir(f.usuarioId)}
                        extremoTelefono="debajo"
                        extremo={<InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} />}
                        menu={
                            <MenuAcciones
                                etiqueta={`Acciones de ${f.nombre}`}
                                acciones={[
                                    { id: "vista", texto: "Vista rápida", icono: Eye, alElegir: () => alElegir(f.usuarioId) },
                                    { id: "mapa", texto: "Ver en el mapa", icono: MapPin, permitida: pos !== undefined, alElegir: () => pos && alEnfocar(pos.lat, pos.lon) },
                                    { id: "asignar", texto: "Asignar orden", icono: UserRoundPlus, permitida: puedeAsignar, alElegir: () => alAsignar(f) },
                                    { id: "ruta", texto: "Ver ruta y despacho", icono: Route, permitida: veRutas, alElegir: () => router.push("/despacho") },
                                ]}
                            />
                        }
                    />
                );
            })}
        </ListaFilas>
    );
}

function ListaOrdenes({
    cabecera,
    lectura,
    veOrdenes,
    sinCoordenadas,
    alEnfocar,
    alAbrir,
}: {
    cabecera: ReactNode;
    lectura: Lectura<{ ordenes: Orden[]; cortada: boolean } | null>;
    veOrdenes: boolean;
    sinCoordenadas: number;
    alEnfocar: (lat: number, lon: number) => void;
    alAbrir: (id: number) => void;
}) {
    const datos = lectura.estado === "listo" && veOrdenes ? lectura.datos : null;
    const vacio = !veOrdenes ? (
        <EstadoVacio icono={ClipboardList} titulo="Falta un permiso" descripcion="Hace falta el permiso «ordenes.ver» para ver las órdenes sin asignar." />
    ) : lectura.estado === "error" ? (
        <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="las órdenes sin técnico" />
    ) : lectura.estado === "cargando" || !lectura.datos ? (
        <Cargando etiqueta="Cargando órdenes" />
    ) : (
        <EstadoVacio icono={ClipboardList} titulo="Todas las órdenes tienen técnico" />
    );
    const ordenes = datos?.ordenes ?? [];
    const resumen =
        datos && ordenes.length > 0
            ? [datos.cortada ? `Se muestran las primeras ${ordenes.length}.` : null, sinCoordenadas > 0 ? `${sinCoordenadas} sin coordenadas (no están en el mapa).` : null]
                  .filter(Boolean)
                  .join(" ")
            : "";
    return (
        <ListaFilas etiqueta="Órdenes sin asignar" cabecera={cabecera} className={CLASE_LISTA} vacio={vacio} resumen={resumen || undefined}>
            {ordenes.map((o) => {
                const lat = o.lat;
                const lon = o.lon;
                const conMapa = lat !== null && lon !== null;
                return (
                    <FilaLista
                        key={o.id}
                        data-orden-mapa={o.numero}
                        icono={ClipboardList}
                        tonoIcono="atencion"
                        titulo={`${o.numero} · ${TIPOS_ORDEN[o.tipo].texto}`}
                        detalle={o.direccion}
                        {...(conMapa ? { alAbrir: () => alEnfocar(lat, lon), etiqueta: `Ver ${o.numero} en el mapa` } : {})}
                        extremoTelefono="debajo"
                        extremo={
                            <>
                                {conMapa ? null : <InsigniaEstado tono="neutral" icono={MapPinOff} texto="Sin ubicación" />}
                                <span className="text-xs text-muted-foreground">{o.programadaInicio ? horaDe(o.programadaInicio) : "sin hora"}</span>
                            </>
                        }
                        menu={
                            <MenuAcciones
                                etiqueta={`Acciones de ${o.numero}`}
                                acciones={[
                                    { id: "mapa", texto: "Ver en el mapa", icono: MapPin, permitida: conMapa, alElegir: () => conMapa && alEnfocar(lat, lon) },
                                    { id: "abrir", texto: "Abrir la orden", icono: SquareArrowOutUpRight, alElegir: () => alAbrir(o.id) },
                                ]}
                            />
                        }
                    />
                );
            })}
        </ListaFilas>
    );
}

/** Vista rápida de un técnico: su orden actual, la siguiente, el avance y la posición; «Asignar orden» al pie. */
function VistaTecnico({
    abierta,
    nombre,
    fila,
    antiguedad,
    puedeAsignar,
    alCerrar,
    alAsignar,
}: {
    abierta: boolean;
    nombre: string;
    fila: TecnicoHoy | undefined;
    antiguedad: number | undefined;
    puedeAsignar: boolean;
    alCerrar: () => void;
    alAsignar: () => void;
}) {
    const e = fila ? ESTADOS_TECNICO[fila.estado] : null;
    const datos: [string, string][] = [
        [
            "Ahora",
            fila?.actual
                ? `${fila.actual.numero} · ${fila.actual.direccion}${fila.actual.enSitioEn ? ` · desde ${horaDe(fila.actual.enSitioEn)}` : ""}`
                : "Sin orden en curso",
        ],
        ["Siguiente", fila?.siguiente ? `${fila.siguiente.numero} · ${horaDe(fila.siguiente.inicio)}` : "Nada más programado hoy"],
        ...(fila ? [["Avance", fila.total > 0 ? `${fila.terminadas} de ${fila.total}` : "sin órdenes hoy"] as [string, string]] : []),
        ["Posición", antiguedad !== undefined ? textoPosicion(antiguedad) : "sin posición"],
    ];
    return (
        <VistaRapida
            abierto={abierta}
            alCerrar={alCerrar}
            titulo={nombre}
            {...(e ? { insignias: <InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} /> } : {})}
            pie={
                <>
                    {puedeAsignar && fila ? (
                        <Boton onClick={alAsignar}>
                            <UserRoundPlus />
                            Asignar orden
                        </Boton>
                    ) : null}
                    <Boton asChild variante="secundario">
                        <Link href="/despacho">
                            <Route />
                            Ruta
                        </Link>
                    </Boton>
                </>
            }
        >
            <dl data-testid="tarjeta-tecnico" aria-label={`Técnico: ${nombre}`} className="divide-y divide-separador text-[0.8125rem]">
                {datos.map(([k, v]) => (
                    <div key={k} className="grid gap-0.5 py-2.5 first:pt-0">
                        <dt className="text-xs text-muted-foreground">{k}</dt>
                        <dd className="min-w-0 break-words">{v}</dd>
                    </div>
                ))}
            </dl>
        </VistaRapida>
    );
}

/** Diálogo corto (1 campo): una orden sin técnico para el técnico elegido (`POST /ordenes/{id}/asignar`). */
function DialogoAsignarOrden({
    tecnico,
    ordenes,
    alCerrar,
    alHecho,
}: {
    tecnico: TecnicoHoy;
    ordenes: readonly Orden[];
    alCerrar: () => void;
    alHecho: () => void;
}) {
    const form = useForm<{ ordenId: string }>({ defaultValues: { ordenId: "" } });
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);
    const [error, setError] = useState<unknown>(null);
    const [clave, setClave] = useState(nuevaClaveIdempotencia);
    const elegida = useWatch({ control: form.control, name: "ordenId" });
    const asignables = ordenes.filter((o) => o.estado === "pendiente" || o.estado === "programada");
    return (
        <DialogoProtegido open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido
                titulo={`Asignar a ${tecnico.nombre}`}
                descripcion="Elige una orden sin técnico. Si ya tenía hora, se le guarda esa misma hora en su agenda."
            >
                <form
                    noValidate
                    className="grid gap-4"
                    onSubmit={form.handleSubmit(async (d) => {
                        const o = asignables.find((x) => String(x.id) === d.ordenId);
                        if (!o) return;
                        setError(null);
                        try {
                            const nueva = await resolver(
                                api().POST("/api/v1/ordenes/{id}/asignar", {
                                    params: { path: { id: o.id }, header: { "Idempotency-Key": clave } },
                                    body: {
                                        version: o.version,
                                        tecnicoId: tecnico.usuarioId,
                                        ...(o.cuadrillaId !== null ? { cuadrillaId: o.cuadrillaId } : {}),
                                    },
                                }),
                            );
                            setClave(nuevaClaveIdempotencia());
                            avisar({ titulo: avisoOrden("asignar", nueva, [{ id: tecnico.usuarioId, nombre: tecnico.nombre }]) });
                            alHecho();
                        } catch (e) {
                            setClave(nuevaClaveIdempotencia());
                            setError(e);
                        }
                    })}
                >
                    <CampoSelector etiqueta="Orden" autoFocus {...form.register("ordenId")}>
                        <option value="">Elegir orden…</option>
                        {asignables.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.numero} · {TIPOS_ORDEN[o.tipo].texto} · {o.direccion}
                                {o.programadaInicio && diaDesdeIso(o.programadaInicio) ? ` · ${horaDe(o.programadaInicio)}` : ""}
                            </option>
                        ))}
                    </CampoSelector>
                    {asignables.length === 0 ? <p className="text-sm text-muted-foreground">No hay órdenes sin técnico para asignar.</p> : null}
                    {error ? (
                        <Aviso tono="error" titulo="No se pudo asignar">
                            {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                        </Aviso>
                    ) : null}
                    <DialogoPie>
                        <DialogoCerrar asChild>
                            <Boton variante="contorno" disabled={form.formState.isSubmitting}>
                                Cancelar
                            </Boton>
                        </DialogoCerrar>
                        <BotonEnviar enviando={form.formState.isSubmitting} textoEnviando="Asignando…" faltan={elegida === "" ? ["la orden"] : []}>
                            Asignar
                        </BotonEnviar>
                    </DialogoPie>
                </form>
            </DialogoContenido>
        </DialogoProtegido>
    );
}
