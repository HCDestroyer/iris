"use client";

import { Boton, CampoBusqueda, CampoSelector, EstadoVacio, Esqueleto, FilaLista, InsigniaEstado, ListaFilas, MenuAcciones, SelectorRangoFechas, Tarjeta, VistaRapida } from "@iris/ui";
import { Eye, LifeBuoy, Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, SquareArrowOutUpRight } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { pieListaFilas } from "@/componentes/pie-lista";
import { leerCentralita, leerExtensiones, listarLlamadasCentralita } from "@/lib/centralita/api";
import {
    consultaHistorial,
    cuandoLlamada,
    DIRECCIONES_HISTORIAL,
    duracionLlamada,
    errorBusqueda,
    ESTADOS_HISTORIAL,
    FILTROS_HISTORIAL_INICIALES,
    hayFiltrosHistorial,
    numeroLegible,
    personasDeLlamada,
    quienLlamo,
    resultadoLlamada,
    type FiltrosHistorial,
    type ResultadoHistorial,
} from "@/lib/centralita/historial";
import { PERMISO_ASIGNAR_EXTENSION, PERMISO_CONFIGURAR_CENTRALITA } from "@/lib/centralita/tipos";
import { useDiferido } from "@/lib/diferido";
import { useLectura } from "@/lib/lectura";
import { usePaginado } from "@/lib/paginado";
import { useSesion } from "@/lib/sesion";
import { formatearFecha } from "@/lib/fechas";
import { RESULTADOS } from "@/lib/voz/presentacion";
import type { Llamada } from "@/lib/voz/tipos";

const TAMANO_PAGINA = 30;

const ICONO_RESULTADO: Record<ResultadoHistorial["clave"], LucideIcon> = {
    contestada: PhoneCall,
    perdida: PhoneMissed,
    en_curso: PhoneCall,
    sonando: Phone,
    marcando: Phone,
    rechazada: PhoneOff,
    fallida: PhoneOff,
    fuera_de_horario: PhoneOff,
};

const TONO_ICONO = { success: "exito", warning: "atencion", error: "peligro", info: "info", neutral: "neutro" } as const;

/** `/administracion/integraciones/centralita/llamadas`: el historial de llamadas de la centralita de la empresa. */
export function PaginaHistorialLlamadas() {
    return (
        <RequierePermiso permisos={[PERMISO_CONFIGURAR_CENTRALITA, PERMISO_ASIGNAR_EXTENSION]}>
            <Historial />
        </RequierePermiso>
    );
}

function Historial() {
    const { puede } = useSesion();
    const asigna = puede([PERMISO_ASIGNAR_EXTENSION]);
    const [filtros, setFiltros] = useState<FiltrosHistorial>(FILTROS_HISTORIAL_INICIALES);
    const buscar = useDiferido(filtros.buscar, 350);
    const efectivos: FiltrosHistorial = { ...filtros, buscar };
    const cambiar = (parcial: Partial<FiltrosHistorial>) => setFiltros((f) => ({ ...f, ...parcial }));
    const errorDeBusqueda = errorBusqueda(filtros.buscar);
    const consulta = consultaHistorial(efectivos);
    // Las extensiones para el filtro: si no se pueden leer, el resto de los filtros sigue sirviendo.
    const extensiones = useLectura(async (signal) => {
        const c = await leerCentralita(signal);
        return c && asigna ? ((await leerExtensiones(c.id, signal)) ?? []) : [];
    });
    return (
        <>
            <EncabezadoPagina titulo="Historial de llamadas" descripcion="Todas las llamadas que pasaron por la centralita: quién llamó, a quién y cómo terminó." />
            <ListaHistorial
                key={JSON.stringify(consulta)}
                consulta={consulta}
                hayFiltros={hayFiltrosHistorial(efectivos)}
                cabecera={
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-slot="filtros-historial">
                        <CampoBusqueda
                            etiqueta="Buscar"
                            className="col-span-2 lg:col-span-1"
                            placeholder="Número o nombre del cliente"
                            maxLength={60}
                            valor={filtros.buscar}
                            alCambiar={(valor) => cambiar({ buscar: valor })}
                        />
                        <CampoSelector etiqueta="Dirección" value={filtros.direccion} onChange={(e) => cambiar({ direccion: e.target.value as FiltrosHistorial["direccion"] })}>
                            {DIRECCIONES_HISTORIAL.map((d) => (
                                <option key={d.valor} value={d.valor}>
                                    {d.texto}
                                </option>
                            ))}
                        </CampoSelector>
                        <CampoSelector etiqueta="Resultado" value={filtros.estado} onChange={(e) => cambiar({ estado: e.target.value as FiltrosHistorial["estado"] })}>
                            {ESTADOS_HISTORIAL.map((d) => (
                                <option key={d.valor} value={d.valor}>
                                    {d.texto}
                                </option>
                            ))}
                        </CampoSelector>
                        {asigna ? (
                            <CampoSelector
                                etiqueta="Extensión"
                                value={filtros.extension}
                                disabled={extensiones.estado === "cargando"}
                                ayuda={extensiones.estado === "error" ? "No se pudieron leer las extensiones." : undefined}
                                onChange={(e) => cambiar({ extension: e.target.value })}
                            >
                                <option value="">Todas</option>
                                {extensiones.estado === "listo"
                                    ? extensiones.datos.map((x) => (
                                          <option key={x.id} value={x.extension}>
                                              {x.extension} · {x.usuarioNombre}
                                          </option>
                                      ))
                                    : null}
                            </CampoSelector>
                        ) : null}
                        <SelectorRangoFechas
                            etiqueta="Fechas"
                            className="col-span-2"
                            valor={filtros.rango}
                            alCambiar={(rango) => cambiar({ rango })}
                        />
                        {errorDeBusqueda ? (
                            <p role="alert" className="col-span-2 -mt-1 text-sm text-danger lg:col-span-full" data-slot="error-busqueda">
                                {errorDeBusqueda}
                            </p>
                        ) : null}
                        {hayFiltrosHistorial(filtros) ? (
                            <div className="col-span-2 lg:col-span-full">
                                <Boton variante="fantasma" tamano="sm" onClick={() => setFiltros(FILTROS_HISTORIAL_INICIALES)}>
                                    Quitar filtros
                                </Boton>
                            </div>
                        ) : null}
                    </div>
                }
            />
        </>
    );
}

function ListaHistorial({ consulta, hayFiltros, cabecera }: { consulta: ReturnType<typeof consultaHistorial>; hayFiltros: boolean; cabecera: React.ReactNode }) {
    const { puede } = useSesion();
    const veTickets = puede(["tickets.ver"]);
    const paginado = usePaginado<Llamada>(async (cursor, signal) => {
        const p = await listarLlamadasCentralita({ ...consulta, limit: TAMANO_PAGINA, ...(cursor ? { cursor } : {}) }, signal);
        return { data: p.data ?? [], nextCursor: p.nextCursor };
    });
    const [vistaId, setVistaId] = useState<string | null>(null);
    const { primera, items } = paginado;
    const enVista = items.find((l) => l.id === vistaId) ?? null;
    // Los filtros se quedan a la vista aunque la lista cargue, falle o esté vacía.
    const filtros = <Tarjeta className="mb-4 p-4">{cabecera}</Tarjeta>;
    if (primera.estado === "cargando") {
        return (
            <>
                {filtros}
                <Tarjeta className="grid gap-3 p-5" aria-busy="true">
                    <span className="sr-only" role="status">
                        Cargando llamadas…
                    </span>
                    {Array.from({ length: 5 }, (_, i) => (
                        <Esqueleto key={i} className="h-12" />
                    ))}
                </Tarjeta>
            </>
        );
    }
    if (primera.estado === "error") {
        return (
            <>
                {filtros}
                <ErrorLectura error={primera.error} que="las llamadas" reintentar={primera.reintentar} />
            </>
        );
    }
    return (
        <>
            {filtros}
            {items.length === 0 ? (
                <Tarjeta>
                    <EstadoVacio
                        icono={Phone}
                        titulo={hayFiltros ? "Ninguna llamada coincide con los filtros" : "Todavía no hay llamadas"}
                        descripcion={hayFiltros ? "Prueba quitando algún filtro." : "Cuando suene o se marque una extensión de la centralita, la llamada aparecerá aquí."}
                    />
                </Tarjeta>
            ) : (
                <ListaFilas etiqueta="Llamadas de la centralita" {...pieListaFilas({ cuantos: items.length, siguiente: paginado.siguiente, cargarMas: paginado.cargarMas, cargandoMas: paginado.cargandoMas, errorMas: paginado.errorMas }, "llamadas")}>
                    {items.map((l) => (
                        <FilaHistorial key={l.id} llamada={l} activa={vistaId === l.id} alAbrir={() => setVistaId(l.id)} veTickets={veTickets} />
                    ))}
                </ListaFilas>
            )}
            {enVista ? <VistaLlamada llamada={enVista} veTickets={veTickets} alCerrar={() => setVistaId(null)} /> : null}
        </>
    );
}

function iconoDireccion(l: Llamada, r: ResultadoHistorial): LucideIcon {
    if (r.clave === "perdida") return PhoneMissed;
    return l.direccion === "saliente" ? PhoneOutgoing : PhoneIncoming;
}

function FilaHistorial({ llamada: l, activa, alAbrir, veTickets }: { llamada: Llamada; activa: boolean; alAbrir: () => void; veTickets: boolean }) {
    const router = useRouter();
    const r = resultadoLlamada(l);
    const quien = quienLlamo(l);
    const personas = personasDeLlamada(l);
    const duracion = duracionLlamada(l);
    const direccion = l.direccion === "saliente" ? "Saliente" : "Entrante";
    return (
        <FilaLista
            data-llamada={l.id}
            icono={iconoDireccion(l, r)}
            tonoIcono={TONO_ICONO[r.tono]}
            titulo={quien.nombre}
            detalle={[direccion, personas ? (l.direccion === "saliente" ? `de ${personas}` : `a ${personas}`) : "", quien.conocido ? numeroLegible(l.numero) : ""].filter(Boolean).join(" · ")}
            alAbrir={alAbrir}
            etiqueta={`Ver la llamada de ${quien.nombre}`}
            activa={activa}
            extremo={
                <>
                    <InsigniaEstado tono={r.tono} texto={r.texto} icono={ICONO_RESULTADO[r.clave]} />
                    {duracion ? <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{duracion}</span> : null}
                    <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{cuandoLlamada(l)}</span>
                </>
            }
            extremoTelefono="debajo"
            menu={
                <MenuAcciones
                    etiqueta={`Acciones de la llamada de ${quien.nombre}`}
                    acciones={[
                        { id: "vista", texto: "Vista rápida", icono: Eye, alElegir: alAbrir },
                        {
                            id: "ticket",
                            texto: "Abrir el ticket",
                            icono: LifeBuoy,
                            permitida: l.ticketId != null && veTickets,
                            alElegir: () => router.push(`/tickets/${l.ticketId}`),
                        },
                    ]}
                />
            }
        />
    );
}

/** Vista rápida de una llamada: todo lo que se sabe, sin salir de la lista. */
function VistaLlamada({ llamada: l, veTickets, alCerrar }: { llamada: Llamada; veTickets: boolean; alCerrar: () => void }) {
    const r = resultadoLlamada(l);
    const quien = quienLlamo(l);
    const resultado = l.resultado ? RESULTADOS.find((x) => x.valor === l.resultado)?.texto : undefined;
    const recibieron = (l.centralita?.receptores ?? []).map((x) => `${x.nombre} (${x.extension})`).join(", ");
    const contesto = l.usuario ? `${l.usuario.nombre}${l.centralita?.extension ? ` (${l.centralita.extension})` : ""}` : "";
    const datos: [string, string | undefined][] = [
        ["Número", l.numero ? numeroLegible(l.numero) : "Número oculto"],
        [l.direccion === "saliente" ? "Extensión que marcó" : "Contestó", l.usuario ? `${l.usuario.nombre}${l.centralita?.extension ? ` (${l.centralita.extension})` : ""}` : undefined],
        // A quiénes les sonó solo se dice si no es lo mismo que quién contestó (el estado ya está en la insignia).
        ["Le sonó a", l.direccion === "entrante" && recibieron !== contesto ? recibieron || undefined : undefined],
        ["Empezó", formatearFecha(l.sonoEn)],
        ["Contestada", formatearFecha(l.contestadaEn)],
        ["Terminó", formatearFecha(l.terminadaEn)],
        ["Duración", duracionLlamada(l)],
        ["Motivo", r.detalle],
        ["Resultado anotado", resultado],
    ];
    return (
        <VistaRapida
            abierto
            alCerrar={alCerrar}
            titulo={quien.nombre}
            insignias={<InsigniaEstado tono={r.tono} texto={r.texto} icono={ICONO_RESULTADO[r.clave]} />}
            pie={
                l.ticketId != null && veTickets ? (
                    <Boton asChild>
                        <Link href={`/tickets/${l.ticketId}`}>
                            <SquareArrowOutUpRight />
                            Abrir el ticket
                        </Link>
                    </Boton>
                ) : undefined
            }
        >
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm" data-slot="datos-llamada">
                {datos
                    .filter(([etiqueta, valor]) => etiqueta !== "" && valor)
                    .map(([etiqueta, valor]) => (
                        <div key={etiqueta} className="contents">
                            <dt className="text-muted-foreground">{etiqueta}</dt>
                            <dd className="min-w-0 break-words">{valor}</dd>
                        </div>
                    ))}
            </dl>
            {l.nota ? (
                <div className="grid gap-1">
                    <h3 className="text-sm font-medium">Nota</h3>
                    <p className="text-sm whitespace-pre-line">{l.nota}</p>
                </div>
            ) : null}
        </VistaRapida>
    );
}
