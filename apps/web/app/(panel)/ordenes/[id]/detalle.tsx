"use client";

import type { Schema } from "@iris/contratos";
import { Aviso, Boton, BotonManualPantalla, cn, Esqueleto, EstadoVacio, FranjaFicha, PestanasSegmentadas, Tarjeta, TarjetaContenido, TarjetaEncabezado, TarjetaTitulo } from "@iris/ui";
import { ClipboardList, LifeBuoy, MessageCircle, SearchX } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Contacto, FichaArgos } from "@/componentes/clientes/ficha-cliente";
import { useEnlacesExternos } from "@/componentes/enlaces-externos";
import { TarjetaEncuesta } from "@/componentes/encuestas/tarjeta-encuesta";
import { ErrorLectura } from "@/componentes/error-lectura";
import { IgualarAsignacion } from "@/componentes/ordenes/asignacion-ticket-orden";
import { TarjetaCambioTipo } from "@/componentes/ordenes/cambio-tipo";
import { CorteManualOrden, InsigniaPrioridad } from "@/componentes/ordenes/corte-manual";
import { AvisoDatosArgos, MarcaDatosArgos } from "@/componentes/ordenes/datos-argos";
import { InsigniaEstadoOrden, InsigniaOrigenOrden, InsigniaTipoOrden, MarcaPendienteArgos } from "@/componentes/ordenes/insignias";
import { PieLista } from "@/componentes/pie-lista";
import { nombreUsuario, useUsuarios, type Usuario } from "@/componentes/tickets/catalogos";
import { InsigniaEstadoTicket, useAhora } from "@/componentes/tickets/insignias";
import { api, resolver } from "@/lib/api/cliente";
import { useCatalogosAgenda } from "@/componentes/despacho/datos";
import { nombreDe } from "@/lib/despacho/calendario";
import { useNombreEnMigas } from "@/componentes/migas-panel";
import { useChatEquipo } from "@/componentes/chat/proveedor";
import { ChatDeOrden, useNoLeidosOrden } from "@/componentes/chat/pestana-orden";
import { ErrorApi } from "@/lib/api/errores";
import { enlaceArgosCliente } from "@/lib/enlaces";
import { formatearFecha, haceCuanto } from "@/lib/fechas";
import { useLectura } from "@/lib/lectura";
import { cambiosDeArgos } from "@/lib/ordenes/datos-argos";
import type { Adjunto } from "@/lib/ordenes/adjuntos";
import { describirEventoOrden, type EventoOrden } from "@/lib/ordenes/historial";
import { RESULTADOS, resumirPendientes, textoMotivoFalla, type OrdenDetalle, type Pendiente } from "@/lib/ordenes/presentacion";
import { usePaginado, type Paginado } from "@/lib/paginado";
import { usePestanaUrl } from "@/lib/pestanas";
import { useSesion } from "@/lib/sesion";
import { useAccionesOrden } from "./acciones";
import { ClavesEquipoOrden } from "./claves-equipo";
import { TVOrdenPanel } from "./tv";
import { Firma, Fotos, Gps, MaterialesYEquipos, Notas } from "./evidencias";
import { Formularios, Pausas } from "./formularios";
import { PendientesArgos } from "./pendientes-argos";


export function DetalleOrden() {
    const params = useParams<{ id: string }>();
    const id = Number(params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return <NoEncontrada />;
    }
    return <Detalle key={id} id={id} />;
}

function NoEncontrada() {
    return (
        <>
            <Tarjeta>
                <EstadoVacio
                    icono={SearchX}
                    titulo="No encontramos esta orden"
                    descripcion="Puede que no exista, que sea de otra empresa o que esté fuera de tu alcance."
                    accion={
                        <Boton asChild variante="secundario">
                            <Link href="/ordenes">Ir al tablero</Link>
                        </Boton>
                    }
                />
            </Tarjeta>
        </>
    );
}

/** Pestañas de la ficha de la orden (`?pestana=`). */
/** Relectura de fondo de la orden mientras se ve (60 s). */
const RELECTURA_ORDEN_MS = 60_000;
const PESTANAS_ORDEN = ["resumen", "evidencias", "formularios", "argos", "chat"] as const;
type PestanaOrden = (typeof PESTANAS_ORDEN)[number];

function Detalle({ id }: { id: number }) {
    const { yo, puede } = useSesion();
    const ahora = useAhora();
    const verAdjuntos = puede(["adjuntos.ver"]);
    const verPendientes = puede(["integraciones.ver_pendientes"]);
    const orden = useLectura<OrdenDetalle>((signal) => resolver(api().GET("/api/v1/ordenes/{id}", { params: { path: { id } }, signal })));
    useNombreEnMigas(orden.estado === "listo" ? orden.datos?.numero : null);
    const eventos = usePaginado<EventoOrden>((cursor, signal) =>
        resolver(
            api().GET("/api/v1/ordenes/{id}/eventos", {
                params: { path: { id }, query: { limit: 100, ...(cursor ? { cursor } : {}) } },
                ...(signal ? { signal } : {}),
            }),
        ),
    );
    const adjuntos = useLectura<Adjunto[] | null>(async (signal) => {
        if (!verAdjuntos) return null;
        const pagina = await resolver(api().GET("/api/v1/adjuntos", { params: { query: { entidad: "orden", entidadId: String(id), limit: 200 } }, signal }));
        return pagina.data ?? [];
    });
    // Marca de la cabecera: los pendientes no hechos de esta orden (la lista completa va en su tarjeta).
    const pendientes = useLectura<Pendiente[] | null>(async (signal) => {
        if (!verPendientes) return null;
        const pagina = await resolver(api().GET("/api/v1/integraciones/pendientes", { params: { query: { entidad: "orden", entidadId: String(id), limit: 200 } }, signal }));
        return pagina.data ?? [];
    });
    const usuarios = useUsuarios();
    const catalogos = useCatalogosAgenda();
    const enlaces = useEnlacesExternos();
    const [pestana, setPestana] = usePestanaUrl(PESTANAS_ORDEN, "resumen");
    // «Chat del equipo» (con `chat.ver` y el chat ya arrancado): el mismo hilo que el panel lateral.
    const conChat = useChatEquipo() !== null;
    const noLeidosChat = useNoLeidosOrden(id);
    const enChat = pestana === "chat" && conChat;
    // La orden al día sin recargar (datos de Argos, el técnico, la marca «Dato de Argos cambió»): se
    // relee de fondo al volver a la pestaña y cada minuto mientras se ve; si falla, queda lo que hay.
    const refrescarOrden = orden.refrescar;
    useEffect(() => {
        const releer = () => {
            if (document.visibilityState === "visible") void refrescarOrden({ silencioso: true });
        };
        const cada = window.setInterval(releer, RELECTURA_ORDEN_MS);
        document.addEventListener("visibilitychange", releer);
        return () => {
            window.clearInterval(cada);
            document.removeEventListener("visibilitychange", releer);
        };
    }, [refrescarOrden]);

    if (orden.estado === "cargando") {
        return (
            <div aria-busy="true">
                <span className="sr-only" role="status">
                    Cargando la orden…
                </span>
                <Esqueleto className="mb-3 h-8 w-2/3" />
                <Esqueleto className="mb-4 h-32" />
                <Esqueleto className="h-64" />
            </div>
        );
    }
    if (orden.estado === "error") {
        if (orden.error instanceof ErrorApi && orden.error.estado === 404) {
            return <NoEncontrada />;
        }
        return (
            <>
                <ErrorLectura error={orden.error} que="la orden" reintentar={orden.reintentar} />
            </>
        );
    }

    const o = orden.datos;
    const listaUsuarios = usuarios.estado === "listo" ? usuarios.datos : undefined;
    const yoCorto = { id: yo.usuario.id, nombre: yo.usuario.nombre };
    const tecnico = nombreUsuario(listaUsuarios, o.tecnicoId, yoCorto);
    const resumen = pendientes.estado === "listo" && pendientes.datos ? resumirPendientes(pendientes.datos) : undefined;
    const datosArgos = cambiosDeArgos(o);
    const recargar = async () => {
        await Promise.all([orden.refrescar(), eventos.refrescar(), adjuntos.refrescar(), pendientes.refrescar()]);
    };

    return (
        <>
            <header className="mb-4 grid gap-3">
                <FranjaOrden orden={o} usuarios={listaUsuarios} tecnico={tecnico} recargar={recargar}>
                    <>
                        <InsigniaEstadoOrden estado={o.estado} situacion={o.situacion} />
                        <InsigniaTipoOrden tipo={o.tipo} />
                        <InsigniaPrioridad prioridad={o.prioridad} />
                        <InsigniaOrigenOrden origen={o.origen} />
                        {resumen ? <MarcaPendienteArgos resumen={resumen} /> : null}
                        {datosArgos ? <MarcaDatosArgos cambios={datosArgos} /> : null}
                    </>
                </FranjaOrden>
                {o.estado === "fallida" ? (
                    <Aviso tono="error" titulo={`Fallida: ${textoMotivoFalla(o.motivoFalla) ?? "sin motivo"}`}>
                        {o.motivo ?? "El técnico no dejó detalle."}
                    </Aviso>
                ) : o.estado === "cancelada" && o.motivo ? (
                    <Aviso tono="neutral" titulo="Cancelada">
                        {o.motivo}
                    </Aviso>
                ) : null}
            </header>

            {/* En «Chat del equipo» el hilo usa todo el ancho (su propia columna «En este chat»). */}
            <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-4", enChat ? "" : "lg:grid-cols-[minmax(0,1fr)_22rem]")}>
                <div className="grid min-w-0 content-start gap-4">
                    <PestanasSegmentadas<PestanaOrden>
                        etiqueta="Secciones de la orden"
                        seleccionada={pestana === "chat" && !conChat ? "resumen" : pestana}
                        alCambiar={setPestana}
                        pestanas={[
                            {
                                id: "resumen",
                                etiqueta: "Resumen",
                                contenido: (
                                    <div className="grid gap-4">
                                        {o.corteManual ? <CorteManualOrden corte={o.corteManual} /> : null}
                                        {o.cambioTipo ? <TarjetaCambioTipo orden={o} recargar={recargar} /> : null}
                                        <Tarjeta>
                                            <TarjetaContenido className="grid gap-4 pt-5">
                                                {o.descripcion ? <p className="text-sm break-words whitespace-pre-wrap">{o.descripcion}</p> : null}
                                                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm" data-testid="datos-orden">
                                                    {/* «Sin técnico» y «Asignada sin fecha» ya los dice la insignia de la franja. */}
                                                    {o.tecnicoId !== null ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Técnico</dt>
                                                            <dd data-testid="tecnico">{tecnico ?? `Técnico ${o.tecnicoId}`}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.programadaInicio || !o.situacion ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Cita</dt>
                                                            <dd className="tabular-nums" data-testid="cita">
                                                                {o.programadaInicio
                                                                    ? `${formatearFecha(o.programadaInicio)}${o.programadaFin ? ` – ${formatearFecha(o.programadaFin)?.slice(-5) ?? ""}` : ""}`
                                                                    : "Sin programar"}
                                                            </dd>
                                                        </>
                                                    ) : null}
                                                    {o.cuadrillaId !== null ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Cuadrilla</dt>
                                                            <dd>{nombreDe(catalogos.cuadrillas.estado === "listo" ? catalogos.cuadrillas.datos : undefined, o.cuadrillaId, "Cuadrilla")}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.zonaId !== null ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Zona</dt>
                                                            <dd>{nombreDe(catalogos.zonas.estado === "listo" ? catalogos.zonas.datos : undefined, o.zonaId, "Zona")}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.resultado ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Resultado</dt>
                                                            <dd>{RESULTADOS[o.resultado]}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.enCaminoEn ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Salió</dt>
                                                            <dd className="tabular-nums">{formatearFecha(o.enCaminoEn)}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.enSitioEn ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Llegó</dt>
                                                            <dd className="tabular-nums">{formatearFecha(o.enSitioEn)}</dd>
                                                        </>
                                                    ) : null}
                                                    {o.finalizadaEn ? (
                                                        <>
                                                            <dt className="text-muted-foreground">Finalizada</dt>
                                                            <dd className="tabular-nums">{formatearFecha(o.finalizadaEn)}</dd>
                                                        </>
                                                    ) : null}
                                                    <dt className="text-muted-foreground">Creada</dt>
                                                    <dd className="tabular-nums">{formatearFecha(o.creadoEn)}</dd>
                                                </dl>
                                            </TarjetaContenido>
                                        </Tarjeta>
                                        <Pausas orden={o} ahora={ahora} />
                                        <MaterialesYEquipos orden={o} />
                                        <Notas orden={o} />
                                        <Historial paginado={eventos} ahora={ahora} />
                                    </div>
                                ),
                            },
                            {
                                id: "evidencias",
                                etiqueta: "Evidencias",
                                contenido: (
                                    <div className="grid gap-4">
                                        <Fotos orden={o} adjuntos={adjuntos} />
                                        <Firma orden={o} verAdjuntos={verAdjuntos} />
                                    </div>
                                ),
                            },
                            { id: "formularios", etiqueta: "Formularios", contenido: <Formularios orden={o} usuarios={listaUsuarios} yo={yoCorto} recargar={recargar} /> },
                            {
                                id: "argos",
                                etiqueta: "Argos",
                                ...(resumen && resumen.cuantos > 0 ? { contador: resumen.cuantos } : {}),
                                contenido: (
                                    <div className="grid gap-4">
                                        <AvisoDatosArgos orden={o} recargar={recargar} />
                                        {o.tipo === "instalacion" ? <TVOrdenPanel ordenId={o.id} /> : null}
                                        {o.tipo === "instalacion" || o.tipo === "visita" ? <ClavesEquipoOrden ordenId={o.id} /> : null}
                                        {verPendientes ? (
                                            <PendientesArgos ordenId={o.id} alCambiar={() => void pendientes.refrescar()} />
                                        ) : (
                                            <p className="text-sm text-muted-foreground">No tienes permiso para ver lo pendiente con Argos de esta orden.</p>
                                        )}
                                    </div>
                                ),
                            },
                            ...(conChat
                                ? [
                                      {
                                          id: "chat" as const,
                                          etiqueta: "Chat del equipo",
                                          icono: MessageCircle,
                                          ...(noLeidosChat > 0 ? { contador: noLeidosChat } : {}),
                                          contenido: <ChatDeOrden ordenId={o.id} numero={o.numero} />,
                                      },
                                  ]
                                : []),
                        ]}
                    />
                </div>
                <aside className={cn("grid content-start gap-4", enChat && "hidden")} aria-label="Cliente y Argos">
                    {o.ticketId !== null ? <TicketVinculado ticketId={o.ticketId} orden={o} usuarios={listaUsuarios} recargarOrden={recargar} /> : null}
                    {o.clienteId !== null && puede(["clientes.ver"]) ? (
                        <FichaArgos
                            clienteId={o.clienteId}
                            servicioId={o.servicioId}
                            copia={o.datosArgos ?? null}
                            contacto={o.contacto}
                            verArgos={enlaceArgosCliente(enlaces, o.clienteId)}
                            origen="orden"
                        />
                    ) : (
                        <Tarjeta>
                            <TarjetaEncabezado>
                                <TarjetaTitulo>{o.clienteId !== null ? `Cliente ${o.clienteId} de Argos` : "Contacto"}</TarjetaTitulo>
                            </TarjetaEncabezado>
                            <TarjetaContenido>
                                <Contacto contacto={o.contacto} vacio={o.clienteId !== null ? "No tienes permiso para ver la ficha del cliente." : "Sin datos de contacto."} />
                            </TarjetaContenido>
                        </Tarjeta>
                    )}
                    <Gps orden={o} eventos={eventos} />
                    {puede(["encuestas.ver"]) ? <TarjetaEncuesta key={o.estado} filtro={{ ordenId: o.id }} /> : null}
                </aside>
            </div>
        </>
    );
}

/**
 * Franja de la orden: identidad (dirección, número y contacto; el técnico va una sola vez, en el
 * resumen), estado y una sola acción principal con «Más» (`useAccionesOrden`).
 */
function FranjaOrden({
    orden: o,
    usuarios,
    tecnico,
    recargar,
    children,
}: {
    orden: OrdenDetalle;
    usuarios: readonly Usuario[] | null | undefined;
    tecnico: string | undefined;
    recargar: () => Promise<void>;
    children: ReactNode;
}) {
    const acciones = useAccionesOrden({ orden: o, usuarios, tecnico, alHecho: () => void recargar(), recargar });
    return (
        <>
            <FranjaFicha
                icono={ClipboardList}
                titulo={o.direccion || "Orden sin dirección"}
                detalle={[o.numero, o.contacto.nombre].filter(Boolean).join(" · ")}
                manual={<BotonManualPantalla />}
                insignias={children}
                accion={acciones.accion}
                mas={acciones.mas}
            />
            {acciones.dialogos}
        </>
    );
}

function TicketVinculado({
    ticketId,
    orden,
    usuarios,
    recargarOrden,
}: {
    ticketId: number;
    orden: OrdenDetalle;
    usuarios: readonly Usuario[] | null | undefined;
    recargarOrden: () => Promise<void>;
}) {
    const { puede } = useSesion();
    const ve = puede(["tickets.ver"]);
    const ticket = useLectura<Schema<"Ticket"> | null>(async (signal) => (ve ? resolver(api().GET("/api/v1/tickets/{id}", { params: { path: { id: ticketId } }, signal })) : null));
    return (
        <Tarjeta data-testid="ticket-vinculado">
            <TarjetaEncabezado>
                <TarjetaTitulo>Ticket de origen</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-2 text-sm">
                {ticket.estado === "cargando" ? (
                    <Esqueleto className="h-10" />
                ) : ticket.estado === "error" ? (
                    ticket.error instanceof ErrorApi && ticket.error.estado === 404 ? (
                        <p className="text-muted-foreground">Ticket {ticketId}: no está visible para ti.</p>
                    ) : (
                        <ErrorLectura error={ticket.error} que="el ticket" reintentar={ticket.reintentar} />
                    )
                ) : ticket.datos === null ? (
                    <p className="flex items-center gap-1.5">
                        <LifeBuoy aria-hidden className="size-4 text-muted-foreground" />
                        Ticket {ticketId}
                    </p>
                ) : (
                    <>
                        <Link className="flex items-center gap-1.5 font-mono text-primary underline-offset-4 hover:underline" href={`/tickets/${ticketId}`}>
                            <LifeBuoy aria-hidden className="size-4" />
                            {ticket.datos.numero}
                        </Link>
                        <span className="break-words">{ticket.datos.asunto}</span>
                        <InsigniaEstadoTicket estado={ticket.datos.estado} />
                        <p className="text-xs text-muted-foreground" data-testid="ticket-asignado">
                            Responsable del ticket:{" "}
                            {[
                                ticket.datos.asignadoA !== null ? (usuarios?.find((u) => u.id === ticket.datos?.asignadoA)?.nombre ?? `Usuario ${ticket.datos.asignadoA}`) : null,
                                ticket.datos.cuadrillaId !== null ? `Cuadrilla ${ticket.datos.cuadrillaId}` : null,
                            ]
                                .filter(Boolean)
                                .join(" · ") || "sin asignar"}
                        </p>
                        <IgualarAsignacion
                            ticket={ticket.datos}
                            orden={orden}
                            usuarios={usuarios}
                            alHecho={(r) => {
                                ticket.reemplazar(r.ticket);
                                void recargarOrden();
                            }}
                            recargar={() => {
                                ticket.reintentar();
                                void recargarOrden();
                            }}
                        />
                    </>
                )}
            </TarjetaContenido>
        </Tarjeta>
    );
}

function Historial({ paginado, ahora }: { paginado: Paginado<EventoOrden>; ahora: number }) {
    const { primera, items } = paginado;
    return (
        <Tarjeta>
            <TarjetaEncabezado>
                <TarjetaTitulo>Historial</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3">
                {primera.estado === "cargando" ? (
                    <Esqueleto className="h-20" />
                ) : primera.estado === "error" ? (
                    <ErrorLectura error={primera.error} que="el historial" reintentar={primera.reintentar} />
                ) : items.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Sin eventos.</p>
                ) : (
                    <ol className="grid gap-2 border-l pl-4" aria-label="Historial">
                        {items.map((e) => (
                            <li key={e.id} className="relative grid gap-0.5 text-sm" data-evento={e.tipo}>
                                <span aria-hidden className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-border" />
                                <span>
                                    {describirEventoOrden(e)}
                                    {e.motivo ? <span className="text-muted-foreground"> · {e.motivo}</span> : null}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {e.actorNombre || "Sistema"}
                                    {e.canal === "campo" ? " · desde el teléfono" : ""} ·{" "}
                                    <time dateTime={e.ocurridoEn} title={formatearFecha(e.ocurridoEn)}>
                                        {haceCuanto(e.ocurridoEn, ahora)}
                                    </time>
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
                <PieLista paginado={paginado} que="eventos" />
            </TarjetaContenido>
        </Tarjeta>
    );
}
