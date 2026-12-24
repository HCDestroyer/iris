"use client";

import { Aviso, Boton, CampoSelector, Esqueleto, GrupoSegmentado, InsigniaEstado, cn } from "@iris/ui";
import { ArrowDown, ArrowUp, EyeOff, Flag, Lock, Pin, Route, Send, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import type { CitaAgenda, FilaTecnico } from "@/lib/despacho/calendario";
import { horaDe, hoyGuatemala, type Dia } from "@/lib/despacho/fechas";
import {
    MOTIVOS_SIN_RECORRIDO,
    TEXTO_POSICION_OCULTA,
    coordenadasDeGeometria,
    coordenadasReales,
    llegadasDeCitas,
    ordenTrasMover,
    presentacionDesvio,
    rutasDelDia,
    sePuedeProponer,
    sePuedeReordenar,
    type ParadaRuta,
    type Ruta,
    type RutaDetalle,
} from "@/lib/despacho/rutas";
import { useLectura } from "@/lib/lectura";
import { ESTADOS_ORDEN, TIPOS_ORDEN } from "@/lib/ordenes/presentacion";
import { useSesion } from "@/lib/sesion";
import { AvisoErrorRuta, AvisosRuta, useAccionesRuta, type PeticionRuta } from "./acciones-ruta";
import type { LineaRuta } from "./mapa";
import { SaleDe } from "./sale-de";

type Props = {
    filas: readonly FilaTecnico[];
    dia: Dia;
    citas: readonly CitaAgenda[];
    tecnicoId: number | null;
    alElegir: (id: number | null) => void;
    /** Líneas para el mapa: la propuesta (`geometria`) y el recorrido real; vacías si no hay. */
    alLineas: (lineas: LineaRuta[]) => void;
};

/**
 * Ruta del día del técnico elegido: la propuesta frente a la real (API de rutas). Proponer,
 * reordenar y publicar solo con `rutas.proponer` y `rutas.publicar`.
 */
export function RutaDelTecnico({ filas, dia, citas, tecnicoId, alElegir, alLineas }: Props) {
    const { puede } = useSesion();
    return (
        <div className="grid gap-3 [&>*]:min-w-0">
            <CampoSelector etiqueta="Técnico de la ruta" className="sm:max-w-xs" value={tecnicoId ?? ""} onChange={(e) => alElegir(e.target.value === "" ? null : Number(e.target.value))}>
                <option value="">Elige un técnico</option>
                {filas.map((f) => (
                    <option key={f.usuarioId} value={f.usuarioId}>
                        {f.nombre}
                    </option>
                ))}
            </CampoSelector>
            {tecnicoId === null ? null : !puede(["rutas.ver"]) ? (
                <Aviso tono="neutral" icono={Lock} titulo="Sin permiso para ver rutas">
                    Hace falta el permiso «rutas.ver».
                </Aviso>
            ) : (
                <RutasDelDia
                    key={`${tecnicoId}|${dia}`}
                    tecnicoId={tecnicoId}
                    nombre={filas.find((f) => f.usuarioId === tecnicoId)?.nombre ?? `Técnico ${tecnicoId}`}
                    dia={dia}
                    citas={citas}
                    alLineas={alLineas}
                />
            )}
        </div>
    );
}

type Vista = "borrador" | "publicada";

function RutasDelDia({ tecnicoId, nombre, dia, citas, alLineas }: { tecnicoId: number; nombre: string; dia: Dia; citas: readonly CitaAgenda[]; alLineas: (l: LineaRuta[]) => void }) {
    const { puede } = useSesion();
    const lista = useLectura<Ruta[]>(async (signal) => (await resolver(api().GET("/api/v1/rutas", { params: { query: { fecha: dia, tecnicoId } }, signal }))).data ?? []);
    const [vista, setVista] = useState<Vista | null>(null);
    const [hecho, setHecho] = useState<string | null>(null);
    const listo = lista.estado === "listo" ? lista.datos : null;
    const { borrador, publicada } = rutasDelDia(listo ?? []);
    const elegida = vista === "publicada" ? (publicada ?? borrador) : vista === "borrador" ? (borrador ?? publicada) : (borrador ?? publicada);
    // La vista es siempre la que se está viendo: si aparece un borrador mirando la publicada, no salta a él.
    if (elegida && elegida.estado !== "reemplazada" && elegida.estado !== vista) setVista(elegida.estado);
    const acciones = useAccionesRuta({
        tecnicoId,
        nombre,
        dia,
        alHecho: async (r, texto) => {
            // Mirando la publicada se queda ahí: «Publicar» no aparece de golpe donde estaba «Volver a proponer».
            const seQueda = r.estado === "borrador" && elegida?.estado === "publicada";
            setVista(r.estado === "publicada" || seQueda ? "publicada" : "borrador");
            setHecho(seQueda ? `${texto} Sigues viendo la publicada: la propuesta nueva está en «Borrador».` : texto);
            await lista.refrescar();
        },
        alRecargar: (suyas) => lista.reemplazar(suyas),
        alEncontrar: (suyas) => lista.reemplazar(suyas),
    });
    const { enviando } = acciones;
    const ejecutar = (p: PeticionRuta) => {
        setHecho(null);
        return acciones.ejecutar(p);
    };
    const sinRuta = listo !== null && elegida === null;

    useEffect(() => {
        if (sinRuta || lista.estado === "error") alLineas([]);
    }, [sinRuta, lista.estado, alLineas]);
    useEffect(() => () => alLineas([]), [alLineas]);

    if (lista.estado === "error") return <ErrorLectura error={lista.error} reintentar={lista.reintentar} que="las rutas del técnico" />;
    if (lista.estado === "cargando") return <Esqueleto className="h-24" />;

    const puedeProponer = puede(["rutas.proponer"]);

    return (
        <div className="grid gap-3 [&>*]:min-w-0" data-testid="ruta-tecnico">
            {hecho ? (
                <Aviso tono="success" titulo="Listo" data-testid="ruta-hecha">
                    {hecho}
                </Aviso>
            ) : null}
            {acciones.confirmacion}
            <AvisoErrorRuta error={acciones.error} ocupado={enviando} recargar={acciones.recargar} ejecutar={ejecutar} />
            {borrador && publicada ? (
                <GrupoSegmentado
                    etiqueta="Ruta que se muestra"
                    valor={elegida?.estado === "publicada" ? "publicada" : "borrador"}
                    alCambiar={setVista}
                    opciones={[
                        { valor: "borrador", etiqueta: "Borrador" },
                        { valor: "publicada", etiqueta: "Publicada" },
                    ]}
                />
            ) : null}
            {elegida ? (
                <DetalleRuta key={`${elegida.id}:${elegida.version}`} ruta={elegida} esHoy={dia === hoyGuatemala()} enviando={enviando} recienPropuesta={acciones.recienPropuesta} ejecutar={ejecutar} alLineas={alLineas} />
            ) : (
                <SinRuta nombre={nombre} citas={citas} tecnicoId={tecnicoId}>
                    {puedeProponer ? (
                        <Boton onClick={() => ejecutar({ accion: "proponer" })} disabled={enviando}>
                            <Sparkles />
                            {enviando ? "Proponiendo…" : "Proponer ruta"}
                        </Boton>
                    ) : null}
                </SinRuta>
            )}
        </div>
    );
}

function SinRuta({ nombre, citas, tecnicoId, children }: { nombre: string; citas: readonly CitaAgenda[]; tecnicoId: number; children: React.ReactNode }) {
    const llegadas = llegadasDeCitas(citas, tecnicoId);
    return (
        <div className="grid gap-2" data-testid="sin-ruta">
            <p className="text-sm text-muted-foreground">{nombre} no tiene ruta para este día.</p>
            {llegadas.length > 0 ? (
                <ol className="grid gap-1 text-sm" aria-label="Llegadas reales">
                    {llegadas.map((c, i) => (
                        <li key={c.ordenId} data-llegada={c.numero} className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground tabular-nums">{i + 1}.</span>
                            <span className="font-medium">{c.numero}</span>
                            <span className="text-xs text-muted-foreground tabular-nums">llegó {horaDe(c.enSitioEn)}</span>
                        </li>
                    ))}
                </ol>
            ) : null}
            <div>{children}</div>
        </div>
    );
}

const ESTADOS_RUTA: Record<Ruta["estado"], string> = { borrador: "Borrador", publicada: "Publicada", reemplazada: "Reemplazada" };

function DetalleRuta({
    ruta,
    esHoy,
    enviando,
    recienPropuesta,
    ejecutar,
    alLineas,
}: {
    ruta: Ruta;
    esHoy: boolean;
    enviando: boolean;
    recienPropuesta: boolean;
    ejecutar: (p: PeticionRuta) => Promise<void>;
    alLineas: (l: LineaRuta[]) => void;
}) {
    const { puede } = useSesion();
    const detalle = useLectura<RutaDetalle>((signal) => resolver(api().GET("/api/v1/rutas/{id}", { params: { path: { id: ruta.id } }, signal })));
    const d = detalle.estado === "listo" ? detalle.datos : null;

    useEffect(() => {
        if (!d) {
            alLineas([]);
            return;
        }
        alLineas([
            { id: "propuesta", coordenadas: coordenadasDeGeometria(d.geometria) ?? [] },
            { id: "real", coordenadas: coordenadasReales(d.real) ?? [] },
        ]);
    }, [d, alLineas]);

    if (detalle.estado === "error") return <ErrorLectura error={detalle.error} reintentar={detalle.reintentar} que="la ruta" />;
    if (!d) return <Esqueleto className="h-32" />;

    const paradas = d.paradas ?? [];
    const reordenable = sePuedeReordenar(d) && puede(["rutas.proponer"]);
    const puedePublicar = d.estado === "borrador" && puede(["rutas.publicar"]);
    const puedeProponer = puede(["rutas.proponer"]) && sePuedeProponer(d);
    const version = d.estado === "borrador" ? { version: d.version } : {};
    const ordenManual = d.modo === "manual" && !paradas.some((p) => p.oculta) ? { ordenIds: paradas.map((p) => p.ordenId), desde: d.id } : {};

    return (
        <div className="grid gap-3 [&>*]:min-w-0" data-ruta={d.id} data-estado-ruta={d.estado}>
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <InsigniaEstado tono={d.estado === "publicada" ? "success" : "neutral"} icono={d.estado === "publicada" ? Send : Route} texto={ESTADOS_RUTA[d.estado]} />
                <span className="text-muted-foreground tabular-nums">
                    {d.totalParadas} {d.totalParadas === 1 ? "parada" : "paradas"} · sale {horaDe(d.saleEn)}
                    {d.terminaEn ? ` · termina ${horaDe(d.terminaEn)}` : ""}
                    {d.posicionOculta ? "" : ` · ${(d.distanciaM / 1000).toFixed(1)} km`} · {d.modo === "manual" ? "orden manual" : "orden optimizado"}
                </span>
                <span className="ml-auto flex flex-wrap gap-2">
                    {puedeProponer ? (
                        <Boton variante="secundario" tamano="sm" disabled={enviando} onClick={() => ejecutar({ accion: "proponer", salida: d.salida, ...version })}>
                            <Sparkles />
                            Volver a proponer
                        </Boton>
                    ) : null}
                    {puedePublicar ? (
                        <Boton tamano="sm" disabled={enviando || recienPropuesta || d.desactualizada} onClick={() => ejecutar({ accion: "publicar", rutaId: d.id, version: d.version })}>
                            <Send />
                            Publicar
                        </Boton>
                    ) : null}
                </span>
            </div>
            <AvisosRuta ruta={d} />
            {puedeProponer ? (
                <div className="sm:max-w-md">
                    <SaleDe ruta={d} enviando={enviando} vePosiciones={puede(["campo.ver_posiciones"])} esHoy={esHoy} alCambiar={(salida) => void ejecutar({ accion: "proponer", salida, ...version, ...ordenManual })} />
                </div>
            ) : null}
            {d.posicionOculta ? <p className="text-xs text-muted-foreground">{TEXTO_POSICION_OCULTA}</p> : null}
            {paradas.some((p) => p.oculta) ? (
                <p className="text-xs text-muted-foreground">Hay paradas fuera de tu alcance: se muestra solo su lugar en la secuencia y el mapa no dibuja el trazo.</p>
            ) : null}
            <ol className="grid gap-1.5 [&>*]:min-w-0" aria-label="Paradas" data-testid="paradas">
                {paradas.map((p, i) => (
                    <FilaParada
                        key={`${p.posicion}:${p.ordenId}`}
                        p={p}
                        subir={reordenable ? ordenTrasMover(paradas, i, -1) : null}
                        bajar={reordenable ? ordenTrasMover(paradas, i, 1) : null}
                        enviando={enviando}
                        mover={(ordenIds) => ejecutar({ accion: "proponer", version: d.version, ordenIds, desde: d.id, salida: d.salida })}
                    />
                ))}
            </ol>
            {d.real.disponible ? (
                <p className="text-xs text-muted-foreground" data-testid="recorrido-real">
                    Recorrido real: {d.real.totalPuntos} posiciones, {(d.real.distanciaM / 1000).toFixed(1)} km
                    {d.real.primeraEn && d.real.ultimaEn ? ` (${horaDe(d.real.primeraEn)}–${horaDe(d.real.ultimaEn)})` : ""}.
                </p>
            ) : (
                <p className="text-xs text-muted-foreground" data-testid="recorrido-real">
                    {d.real.motivo ? MOTIVOS_SIN_RECORRIDO[d.real.motivo] : "El recorrido real no está disponible."}
                </p>
            )}
        </div>
    );
}

function FilaParada({ p, subir, bajar, enviando, mover }: { p: ParadaRuta; subir: number[] | null; bajar: number[] | null; enviando: boolean; mover: (ordenIds: number[]) => void }) {
    if (p.oculta) {
        return (
            <li data-parada="oculta" className="flex items-center gap-2 rounded-md bg-elevated px-2.5 py-2 text-sm text-muted-foreground">
                <Posicion n={p.posicion} />
                <EyeOff aria-hidden className="size-4" />
                Parada fuera de tu alcance
            </li>
        );
    }
    const desvio = presentacionDesvio(p.desvioSeg);
    const estado = p.estado === "" ? null : ESTADOS_ORDEN[p.estado];
    return (
        <li data-parada={p.numero} className={cn("grid gap-1 rounded-md bg-elevated px-2.5 py-2 text-sm", !p.vigente && "opacity-70")}>
            <div className="flex flex-wrap items-center gap-2">
                <Posicion n={p.posicion} />
                <Link href={`/ordenes/${p.ordenId}`} className="font-medium text-primary underline-offset-4 hover:underline">
                    {p.numero}
                </Link>
                {p.clienteNombre ? <span title={p.clienteNombre} className="min-w-0 truncate">{p.clienteNombre}</span> : null}
                {p.tipo !== "" ? <span className="text-xs text-muted-foreground">{TIPOS_ORDEN[p.tipo].texto}</span> : null}
                {estado ? <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} /> : null}
                {p.prioridad === "alta" ? <InsigniaEstado tono="warning" icono={Flag} texto="Prioridad alta" /> : null}
                {p.fija ? <InsigniaEstado tono="neutral" icono={Pin} texto="Fija" title="Ya en curso o terminada al proponer: va primero, en el orden real" /> : null}
                {!p.vigente ? <InsigniaEstado tono="warning" texto="Ya no está en esta ruta" /> : null}
                {p.fueraDeVentana ? <InsigniaEstado tono="warning" texto="Fuera de la ventana" /> : null}
                {subir || bajar ? (
                    <span className="ml-auto flex gap-1">
                        <Boton variante="fantasma" tamano="icono-sm" aria-label={`Subir ${p.numero}`} title="Subir" disabled={!subir || enviando} onClick={() => subir && mover(subir)}>
                            <ArrowUp />
                        </Boton>
                        <Boton variante="fantasma" tamano="icono-sm" aria-label={`Bajar ${p.numero}`} title="Bajar" disabled={!bajar || enviando} onClick={() => bajar && mover(bajar)}>
                            <ArrowDown />
                        </Boton>
                    </span>
                ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                <span>Estimada: {p.llegadaEstimada ? horaDe(p.llegadaEstimada) : "sin hora"}</span>
                {p.ventanaInicio && p.ventanaFin ? (
                    <span>
                        Ventana {horaDe(p.ventanaInicio)}–{horaDe(p.ventanaFin)}
                    </span>
                ) : null}
                <span>Real: {p.llegadaReal ? horaDe(p.llegadaReal) : "aún no llega"}</span>
                {desvio ? <InsigniaEstado tono={desvio.tono} icono={desvio.icono} texto={desvio.texto} data-desvio={p.desvioSeg} /> : null}
                {p.sinCoordenadas ? <span>sin coordenadas</span> : null}
            </div>
        </li>
    );
}

function Posicion({ n }: { n: number }) {
    return (
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-background text-xs font-semibold tabular-nums" aria-label={`Parada ${n}`}>
            {n}
        </span>
    );
}
