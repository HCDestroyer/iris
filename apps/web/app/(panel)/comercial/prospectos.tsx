"use client";

import { Boton, Esqueleto, EstadoVacio, FilaLista, ListaFilas, MenuAcciones, VistaRapida, type AccionMenu } from "@iris/ui";
import { Eye, FilePlus, Handshake, PhoneCall, SearchX, SquareArrowOutUpRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { InsigniaProspecto, nombreZona, type Zona } from "@/componentes/comercial/comun";
import { ErrorLectura } from "@/componentes/error-lectura";
import { piePaginado } from "@/componentes/pie-lista";
import { nombreUsuario, type Usuario } from "@/componentes/tickets/catalogos";
import { api, resolver } from "@/lib/api/cliente";
import { queryDe, textoConteo, type Filtros } from "@/lib/comercial/filtros";
import { ESTADOS_PROSPECTO, ORDEN_ESTADOS, ORIGENES, type EstadoProspecto, type Prospecto } from "@/lib/comercial/presentacion";
import { formatearFecha } from "@/lib/fechas";
import { usePaginado } from "@/lib/paginado";
import { useSesion } from "@/lib/sesion";

export type Catalogos = { zonas: readonly Zona[] | null; usuarios: readonly Usuario[] | null };

function usePagina(filtros: Filtros, limite: number, estado?: EstadoProspecto) {
    const { yo } = useSesion();
    const query = queryDe(filtros, yo.usuario.id, estado ? { estado } : {});
    return usePaginado<Prospecto>((cursor, signal) =>
        resolver(api().GET("/api/v1/prospectos", { params: { query: { ...query, limit: limite, ...(cursor ? { cursor } : {}) } }, ...(signal ? { signal } : {}) })),
    );
}

/** Nombre del vendedor de una fila («Sin vendedor» si no tiene). */
function useVendedor(catalogos: Catalogos) {
    const { yo } = useSesion();
    return (id: number | null) => nombreUsuario(catalogos.usuarios, id, { id: yo.usuario.id, nombre: yo.usuario.nombre }) ?? "Sin vendedor";
}

/**
 * Menú `⋯` de un prospecto, filtrado por permisos: lo frecuente primero (vista rápida, abrir la
 * ficha), luego llamar y cotizar, que solo aparecen cuando el dato, el estado y el permiso lo
 * permiten.
 */
function MenuProspecto({ p, abrirVista }: { p: Prospecto; abrirVista: (p: Prospecto) => void }) {
    const router = useRouter();
    const { puede } = useSesion();
    const cotizable = p.estado === "factibilidad" || p.estado === "cotizado";
    const acciones: AccionMenu[] = [
        { id: "vista", texto: "Vista rápida", icono: Eye, alElegir: () => abrirVista(p) },
        { id: "abrir", texto: "Abrir ficha", icono: SquareArrowOutUpRight, alElegir: () => router.push(`/comercial/${p.id}`) },
        { id: "llamar", texto: "Llamar", icono: PhoneCall, permitida: Boolean(p.telefono), alElegir: () => window.location.assign(`tel:${p.telefono ?? ""}`) },
        {
            id: "cotizar",
            texto: p.estado === "cotizado" ? "Nueva revisión de la cotización" : "Cotizar",
            icono: FilePlus,
            permitida: cotizable && puede(["cotizaciones.crear"]),
            alElegir: () => router.push(`/comercial/${p.id}/cotizacion`),
        },
    ];
    return <MenuAcciones etiqueta={`Acciones de ${p.numero}`} acciones={acciones} />;
}

/** La vista rápida que comparten el embudo y la lista: una sola abierta a la vez. */
function useVistaProspecto(catalogos: Catalogos) {
    const [enVista, setEnVista] = useState<Prospecto | null>(null);
    const vendedor = useVendedor(catalogos);
    const vista = enVista ? (
        <VistaProspecto
            p={enVista}
            datos={[
                ["Dirección", enVista.direccion],
                ["Teléfono", enVista.telefono ?? "—"],
                ["Vendedor", vendedor(enVista.vendedorId)],
                ["Zona", nombreZona(catalogos.zonas, enVista.zonaId) ?? "—"],
                ["Origen", ORIGENES[enVista.origen]],
                ["Creado", formatearFecha(enVista.creadoEn) ?? "—"],
            ]}
            alCerrar={() => setEnVista(null)}
        />
    ) : null;
    return { vistaId: enVista?.id ?? null, abrirVista: setEnVista, vista };
}

const LIMITE_COLUMNA = 20;
/** Filas visibles por columna antes de «Cargar más»: las columnas del embudo quedan parejas. */
const VISIBLES_COLUMNA = 5;

/**
 * Embudo: una tarjeta por estado (filas sin caja, separadas por una línea), cada una con su cursor
 * y su conteo («20+» si hay más). Las columnas pasan a la fila siguiente cuando no caben (sin
 * scroll horizontal) y cada una crece con sus filas: la página es lo único que se desplaza.
 */
export function Embudo({ filtros, catalogos }: { filtros: Filtros; catalogos: Catalogos }) {
    const { vistaId, abrirVista, vista } = useVistaProspecto(catalogos);
    return (
        <div role="region" aria-label="Embudo comercial">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] items-start gap-3">
                {ORDEN_ESTADOS.map((e) => (
                    <Columna key={e} estado={e} filtros={filtros} catalogos={catalogos} vistaId={vistaId} abrirVista={abrirVista} />
                ))}
            </div>
            {vista}
        </div>
    );
}

function Columna({
    estado,
    filtros,
    catalogos,
    vistaId,
    abrirVista,
}: {
    estado: EstadoProspecto;
    filtros: Filtros;
    catalogos: Catalogos;
    vistaId: number | null;
    abrirVista: (p: Prospecto) => void;
}) {
    const paginado = usePagina(filtros, LIMITE_COLUMNA, estado);
    const { primera, items } = paginado;
    const vendedor = useVendedor(catalogos);
    const p = ESTADOS_PROSPECTO[estado];
    const [expandida, setExpandida] = useState(false);
    const ocultas = expandida ? 0 : Math.max(0, items.length - VISIBLES_COLUMNA);
    const visibles = ocultas > 0 ? items.slice(0, VISIBLES_COLUMNA) : items;
    const pie =
        primera.estado !== "listo"
            ? null
            : ocultas > 0
              ? { resumen: `Mostrando ${visibles.length} de ${items.length}`, alCargarMas: () => setExpandida(true), cargandoMas: false }
              : piePaginado(paginado, "prospectos");
    return (
        <div data-columna={estado}>
            <ListaFilas
                etiqueta={`Prospectos en ${p.texto}`}
                cabecera={
                    <>
                        <InsigniaProspecto estado={estado} />
                        <span
                            className="ml-auto text-sm font-medium text-muted-foreground tabular-nums"
                            data-testid="conteo"
                            aria-label={primera.estado === "listo" ? `${textoConteo(items.length, paginado.siguiente !== null)} prospectos` : undefined}
                        >
                            {primera.estado === "listo" ? textoConteo(items.length, paginado.siguiente !== null) : "—"}
                        </span>
                    </>
                }
                {...(pie ?? {})}
                vacio={
                    primera.estado === "cargando" ? (
                        <div className="grid w-full gap-2" aria-busy="true">
                            <Esqueleto className="h-10" />
                            <Esqueleto className="h-10" />
                        </div>
                    ) : primera.estado === "error" ? (
                        <ErrorLectura error={primera.error} que={`«${p.texto}»`} reintentar={primera.reintentar} />
                    ) : (
                        <p className="text-center text-xs text-muted-foreground">Nada aquí</p>
                    )
                }
            >
                {primera.estado === "listo"
                    ? visibles.map((x) => (
                          <FilaLista
                              key={x.id}
                              data-prospecto={x.numero}
                              titulo={x.nombre}
                              detalle={
                                  <>
                                      <span className="font-mono tabular-nums">{x.numero}</span> · {vendedor(x.vendedorId)}
                                  </>
                              }
                              href={`/comercial/${x.id}`}
                              activa={vistaId === x.id}
                              menu={<MenuProspecto p={x} abrirVista={abrirVista} />}
                          />
                      ))
                    : []}
            </ListaFilas>
        </div>
    );
}

/** Lista con cursor (`ListaFilas`): cada fila abre la ficha; el menú `⋯` tiene la vista rápida. */
export function ListaProspectos({ filtros, catalogos }: { filtros: Filtros; catalogos: Catalogos }) {
    const paginado = usePagina(filtros, 25);
    const { primera, items } = paginado;
    const vendedor = useVendedor(catalogos);
    const { vistaId, abrirVista, vista } = useVistaProspecto(catalogos);
    if (primera.estado === "cargando") {
        return (
            <ListaFilas
                etiqueta="Prospectos"
                vacio={
                    <div className="grid w-full gap-3" aria-busy="true">
                        <span className="sr-only" role="status">
                            Cargando prospectos…
                        </span>
                        {Array.from({ length: 4 }, (_, i) => (
                            <Esqueleto key={i} className="h-12" />
                        ))}
                    </div>
                }
            >
                {[]}
            </ListaFilas>
        );
    }
    if (primera.estado === "error") {
        return <ErrorLectura error={primera.error} que="los prospectos" reintentar={primera.reintentar} />;
    }
    return (
        <>
            <ListaFilas
                etiqueta="Prospectos"
                {...piePaginado(paginado, "prospectos")}
                vacio={<EstadoVacio icono={SearchX} titulo="No hay prospectos con estos filtros" descripcion="Cambia los filtros o registra un prospecto nuevo." />}
            >
                {items.map((p) => {
                    const zona = nombreZona(catalogos.zonas, p.zonaId);
                    return (
                        <FilaLista
                            key={p.id}
                            data-prospecto={p.numero}
                            icono={Handshake}
                            tonoIcono="marca"
                            titulo={p.nombre}
                            detalle={
                                <>
                                    <span className="font-mono tabular-nums">{p.numero}</span>
                                    {[p.direccion, vendedor(p.vendedorId), zona].filter(Boolean).map((parte) => ` · ${parte}`).join("")}
                                </>
                            }
                            href={`/comercial/${p.id}`}
                            activa={vistaId === p.id}
                            extremo={
                                <>
                                    <InsigniaProspecto estado={p.estado} />
                                    <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatearFecha(p.creadoEn)}</span>
                                </>
                            }
                            extremoTelefono="debajo"
                            menu={<MenuProspecto p={p} abrirVista={abrirVista} />}
                        />
                    );
                })}
            </ListaFilas>
            {vista}
        </>
    );
}

/** Vista rápida de un prospecto. */
function VistaProspecto({ p, datos, alCerrar }: { p: Prospecto; datos: [string, ReactNode][]; alCerrar: () => void }) {
    return (
        <VistaRapida
            abierto
            alCerrar={alCerrar}
            titulo={p.nombre}
            codigo={p.numero}
            insignias={<InsigniaProspecto estado={p.estado} />}
            pie={
                <Boton asChild>
                    <Link href={`/comercial/${p.id}`}>
                        <SquareArrowOutUpRight />
                        Abrir ficha
                    </Link>
                </Boton>
            }
        >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {datos.map(([etiqueta, valor]) => (
                    <div key={etiqueta} className="contents">
                        <dt className="text-muted-foreground">{etiqueta}</dt>
                        <dd className="min-w-0">{valor}</dd>
                    </div>
                ))}
            </dl>
        </VistaRapida>
    );
}
