"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { Schema } from "@iris/contratos";
import {
    avisar,
    Aviso,
    Boton,
    Campo,
    CampoArea,
    CampoSelector,
    FormularioPagina,
    GrupoOpciones,
    InsigniaEstado,
    liberarProteccion,
    SeccionFormulario,
    Tarjeta,
    TarjetaContenido,
    TarjetaEncabezado,
    TarjetaTitulo,
} from "@iris/ui";
import { ArrowLeftRight, ArrowRight, Info, Router as IconoRouter } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { LineaServicio } from "@/componentes/clientes/linea-servicio";
import { ErrorAlta } from "@/componentes/clientes/error-alta";
import { CargandoRegistro } from "@/componentes/carga-registro";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { textoTipoServicio, type TipoServicio } from "@/lib/datos/servicio";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import {
    entradaCambioTipo,
    esquemaCambioTipo,
    ESTADOS_ENVIO,
    MOTIVOS_CAMBIO,
    NO_DISPONIBLE,
    precioCambio,
    RECHAZOS_CAMBIO,
    type CambioTipoOrden,
    type DatosCambioTipo,
    type OpcionesCambioTipo,
} from "@/lib/ordenes/cambio-tipo";
import { idDeParametro } from "@/lib/parametros";
import { useSesion } from "@/lib/sesion";

/*
 * Cambio de tipo de servicio (contrato con Argos 0.15.1 §13.4, B36; diseño en docs/ui/cambio-tipo.md).
 * «Cambiar tipo de servicio» abre una orden cambio_tipo con el plan destino y su precio (el de Argos;
 * se factura desde el siguiente periodo, sin prorrateo). Si el cambio agrega internet o IPTV, el router
 * se elige aquí o en la visita. Al cerrar con éxito, la cola manda el cambio a Argos.
 */

const CAMPOS = ["planId", "motivo", "motivoTexto", "routerId", "descripcion"] as const;

/** `/ordenes/cambio-tipo?cliente=&servicio=`: la página propia del pedido. */
export function PedirCambioTipo() {
    const params = useSearchParams();
    const cliente = idDeParametro(params.get("cliente"));
    const servicio = idDeParametro(params.get("servicio"));
    if (cliente === null || servicio === null) {
        return (
            <Aviso tono="warning" titulo="Falta el servicio">
                Abre «Cambiar tipo de servicio» desde el servicio del cliente (en un ticket, una orden o un prospecto).
            </Aviso>
        );
    }
    return <ConOpciones key={`${cliente}:${servicio}`} clienteId={cliente} servicioId={servicio} />;
}

function ConOpciones({ clienteId, servicioId }: { clienteId: number; servicioId: number }) {
    const opciones = useLectura((signal) => resolver(api().GET("/api/v1/ordenes/cambio-tipo/opciones", { params: { query: { clienteId, servicioId } }, signal })));
    if (opciones.estado === "cargando") {
        return <CargandoRegistro que="los planes" />;
    }
    if (opciones.estado === "error") {
        return <ErrorLectura error={opciones.error} que="las opciones del cambio" reintentar={opciones.reintentar} />;
    }
    return <FormularioCambioTipo opciones={opciones.datos} clienteId={clienteId} servicioId={servicioId} reintentar={opciones.reintentar} />;
}

/** El servicio de hoy como línea de servicio. */
function lineaActual(s: NonNullable<OpcionesCambioTipo["servicio"]>) {
    return { id: s.id, estado: s.estado, planNombre: s.planNombre, routerNombre: s.routerNombre, ...(s.tipoServicio ? { tipoServicio: s.tipoServicio } : {}) };
}

export function FormularioCambioTipo({ opciones, clienteId, servicioId, reintentar }: { opciones: OpcionesCambioTipo; clienteId: number; servicioId: number; reintentar?: () => void }) {
    const router = useRouter();
    const clave = useClaveIdempotencia();
    const [errorGeneral, setErrorGeneral] = useState<unknown>(null);
    const form = useForm<DatosCambioTipo>({
        resolver: zodResolver(esquemaCambioTipo),
        defaultValues: { planId: "", motivo: "", motivoTexto: "", routerId: "", descripcion: "" },
    });
    const planId = useWatch({ control: form.control, name: "planId" });
    const motivo = useWatch({ control: form.control, name: "motivo" });
    const planes = opciones.planes ?? [];
    const routers = opciones.routers ?? [];
    const plan = planes.find((p) => String(p.id) === planId);
    const motivosPlan = plan?.motivos ?? [];
    const errores = form.formState.errors;
    const s = opciones.servicio;

    async function crear(d: DatosCambioTipo) {
        setErrorGeneral(null);
        try {
            const orden = await resolver(
                api().POST("/api/v1/ordenes/cambio-tipo", { body: entradaCambioTipo(d, clienteId, servicioId), params: { header: { "Idempotency-Key": clave.actual() } } }),
            );
            avisar({ titulo: `Orden ${orden.numero} creada`, descripcion: "El cambio se manda a Argos al cerrar la orden." });
            await liberarProteccion();
            router.replace(`/ordenes/${orden.id}`);
        } catch (error) {
            clave.trasError(error);
            if (!erroresACampos(error, CAMPOS, form.setError)) {
                setErrorGeneral(error);
            }
        }
    }

    if (!opciones.disponible) {
        const m = opciones.motivo ? NO_DISPONIBLE[opciones.motivo] : NO_DISPONIBLE.servicio_desconocido;
        return (
            <div className="grid gap-4" data-testid="cambio-tipo-no-disponible">
                {s ? <LineaServicio servicio={lineaActual(s)} /> : null}
                <Aviso
                    tono={m.tono}
                    titulo={m.titulo}
                    accion={
                        opciones.ordenAbierta ? (
                            <Boton asChild variante="secundario" tamano="sm">
                                <Link href={`/ordenes/${opciones.ordenAbierta.id}`}>Abrir {opciones.ordenAbierta.numero}</Link>
                            </Boton>
                        ) : opciones.motivo === "argos_no_disponible" && reintentar ? (
                            <Boton variante="secundario" tamano="sm" onClick={reintentar}>
                                Reintentar
                            </Boton>
                        ) : undefined
                    }
                >
                    {m.texto}
                </Aviso>
            </div>
        );
    }

    return (
        <FormularioPagina
            titulo="Cambiar tipo de servicio"
            descripcion="Se crea una orden; el cambio se manda a Argos al cerrarla con éxito."
            alEnviar={(e) => void form.handleSubmit(crear)(e)}
            navegar={router.push}
            volverA="/ordenes"
            sucio={form.formState.isDirty}
            barra={{
                textoGuardar: "Crear orden de cambio",
                textoEnviando: "Creando…",
                enviando: form.formState.isSubmitting,
                faltan: planId ? [] : ["el plan nuevo"],
                motivo: "Elige el plan nuevo para crear la orden.",
            }}
            error={errorGeneral ? <ErrorAlta error={errorGeneral} que="la orden de cambio" /> : null}
        >
            <SeccionFormulario titulo="1. Servicio actual">{s ? <LineaServicio servicio={lineaActual(s)} /> : null}</SeccionFormulario>
            <SeccionFormulario titulo="2. Plan nuevo">
                {planes.length === 0 ? (
                    <Aviso tono="neutral" titulo="No hay planes de otro tipo">
                        Argos no tiene planes activos de otro tipo de servicio.
                    </Aviso>
                ) : (
                    <GrupoOpciones<string>
                        leyenda="Elige el plan"
                        nombre="planId"
                        valor={planId || undefined}
                        error={errores.planId?.message}
                        alCambiar={(v) => {
                            form.setValue("planId", v, { shouldDirty: true, shouldValidate: true });
                            form.setValue("motivo", "", { shouldDirty: true });
                            form.setValue("routerId", "", { shouldDirty: true });
                        }}
                        opciones={planes.map((p) => {
                            const precio = precioCambio(p.precio, p.moneda);
                            const tipo = textoTipoServicio((p.tipoServicio || undefined) as TipoServicio | undefined);
                            return {
                                valor: String(p.id),
                                etiqueta: p.nombre,
                                contenido: (
                                    <span className="grid gap-0.5" data-testid="cambio-tipo-plan">
                                        <span className="font-medium break-words">{p.nombre}</span>
                                        <span className="text-xs text-muted-foreground">{[tipo, precio].filter(Boolean).join(" · ")}</span>
                                        {p.requiereRouter ? <span className="text-xs text-muted-foreground">Agrega internet: el técnico elige el router en la visita</span> : null}
                                    </span>
                                ),
                            };
                        })}
                    />
                )}
                <Aviso tono="info" icono={Info} titulo="Lo factura Argos">
                    El precio nuevo se cobra desde el siguiente periodo, sin prorrateo. Iris no calcula montos.
                </Aviso>
            </SeccionFormulario>
            {plan ? (
                <SeccionFormulario titulo="3. Motivo y router">
                    <CampoSelector etiqueta="Motivo" error={errores.motivo?.message} {...form.register("motivo")}>
                        <option value="">{textoMotivo(motivosPlan[0] ?? "otro")} (sugerido)</option>
                        {motivosPlan.map((m) => (
                            <option key={m} value={m}>
                                {textoMotivo(m)}
                            </option>
                        ))}
                    </CampoSelector>
                    {motivo === "otro" || (motivo === "" && motivosPlan[0] === "otro") ? (
                        <Campo etiqueta="¿Qué cambia?" maxLength={500} autoComplete="off" error={errores.motivoTexto?.message} {...form.register("motivoTexto")} />
                    ) : null}
                    {plan.requiereRouter ? (
                        <CampoSelector etiqueta="Router (opcional)" ayuda="Si lo dejas para la visita, el técnico lo elige en la orden." error={errores.routerId?.message} {...form.register("routerId")}>
                            <option value="">Lo elige el técnico en la visita</option>
                            {routers.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.nombre}
                                    {r.deZona ? " (de su zona)" : ""}
                                </option>
                            ))}
                        </CampoSelector>
                    ) : null}
                    <CampoArea etiqueta="Notas para el técnico (opcional)" rows={3} maxLength={2000} error={errores.descripcion?.message} {...form.register("descripcion")} />
                </SeccionFormulario>
            ) : null}
        </FormularioPagina>
    );
}

/** El motivo en palabras (uno que la API agregue después, tal cual). */
function textoMotivo(m: string): string {
    return m in MOTIVOS_CAMBIO ? MOTIVOS_CAMBIO[m as keyof typeof MOTIVOS_CAMBIO] : m;
}

/** «Cable (TV)», o «Internet» si Argos no informó el tipo (cuenta como internet). */
function tipo(t: CambioTipoOrden["tipoActual"]): string {
    return textoTipoServicio((t || "internet") as TipoServicio);
}

/** El cambio en la ficha de la orden: antes → después, el precio, el router y el envío a Argos. */
export function TarjetaCambioTipo({ orden, recargar }: { orden: Pick<Schema<"OrdenDetalle">, "id" | "version" | "estado" | "cambioTipo">; recargar: () => void | Promise<void> }) {
    const c = orden.cambioTipo;
    const { puede } = useSesion();
    if (!c) return null;
    const envio = ESTADOS_ENVIO[c.envio.estado];
    const precio = precioCambio(c.precio, c.moneda);
    const abierta = !["cerrada", "fallida", "cancelada"].includes(orden.estado);
    const rechazo = c.envio.codigo ? RECHAZOS_CAMBIO[c.envio.codigo] : undefined;
    // El router se ve una sola vez: en el selector mientras se puede elegir; si no, en la lista.
    const editarRouter = c.requiereRouter && abierta && puede(["ordenes.registrar"]) && (c.routers ?? []).length > 0;
    return (
        <Tarjeta data-testid="cambio-tipo">
            <TarjetaEncabezado className="flex flex-row flex-wrap items-center justify-between gap-2">
                <TarjetaTitulo className="inline-flex items-center gap-2">
                    <ArrowLeftRight aria-hidden className="size-4 shrink-0" />
                    Cambio de tipo de servicio
                </TarjetaTitulo>
                <InsigniaEstado tono={envio.tono} icono={envio.icono} texto={envio.texto} data-testid="cambio-tipo-envio" />
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium" data-testid="cambio-tipo-de-a">
                    <span>{tipo(c.tipoActual)}</span>
                    <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="sr-only">a </span>
                    <span>{tipo(c.tipoDestino)}</span>
                </p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                    <dt className="text-muted-foreground">Plan nuevo</dt>
                    <dd className="break-words">
                        {c.planNombre}
                        {precio ? <span className="tabular-nums"> · {precio}</span> : null}
                    </dd>
                    {c.planActualNombre ? (
                        <>
                            <dt className="text-muted-foreground">Plan de antes</dt>
                            <dd className="break-words">{c.planActualNombre}</dd>
                        </>
                    ) : null}
                    <dt className="text-muted-foreground">Motivo</dt>
                    <dd className="break-words">
                        {MOTIVOS_CAMBIO[c.motivo]}
                        {c.motivoTexto ? `: ${c.motivoTexto}` : ""}
                    </dd>
                    {c.requiereRouter && !editarRouter ? (
                        <>
                            <dt className="text-muted-foreground">Router</dt>
                            <dd data-testid="cambio-tipo-router">{textoRouter(c)}</dd>
                        </>
                    ) : null}
                </dl>
                <p className="text-xs text-muted-foreground">El precio nuevo lo factura Argos desde el siguiente periodo, sin prorrateo. Si Argos no puede encender o cortar el cable a distancia, pide una orden de corte manual aparte.</p>
                {c.envio.estado === "rechazado" ? (
                    <Aviso tono="error" titulo="Argos rechazó el cambio" data-testid="cambio-tipo-rechazo">
                        {rechazo ?? c.envio.detalle ?? "Sin detalle de Argos."} No se reintenta solo: corrígelo y usa «Reintentar» en la pestaña «Argos» de esta orden (vuelve a leer la versión del servicio en Argos y lo manda otra vez) o resuélvelo a mano.
                    </Aviso>
                ) : null}
                {editarRouter ? <ElegirRouter orden={orden} cambio={c} recargar={recargar} /> : null}
            </TarjetaContenido>
        </Tarjeta>
    );
}

/** El router que se mandará: el elegido o, sin elegir, el actual del servicio (§13.4). */
function textoRouter(c: CambioTipoOrden): string {
    if (c.routerId != null) return c.routerNombre || `Router ${c.routerId}`;
    if (c.routerActualId != null) return `${c.routerActualNombre || `Router ${c.routerActualId}`} (el actual del servicio)`;
    return "Sin elegir: lo elige el técnico";
}

function ElegirRouter({ orden, cambio, recargar }: { orden: Pick<Schema<"OrdenDetalle">, "id" | "version">; cambio: CambioTipoOrden; recargar: () => void | Promise<void> }) {
    const [routerId, setRouterId] = useState(cambio.routerId ? String(cambio.routerId) : "");
    const [estado, setEstado] = useState<{ guardando: boolean; error: string | null }>({ guardando: false, error: null });
    const clave = useClaveIdempotencia(routerId);
    async function guardar() {
        if (!routerId) return;
        setEstado({ guardando: true, error: null });
        try {
            await resolver(
                api().POST("/api/v1/ordenes/{id}/cambio-tipo/router", {
                    params: { path: { id: orden.id }, header: { "Idempotency-Key": clave.actual() } },
                    body: { routerId: Number(routerId), version: orden.version },
                }),
            );
            avisar({ titulo: "Router guardado" });
            setEstado({ guardando: false, error: null });
            await recargar();
        } catch (e) {
            clave.trasError(e);
            const m = mensajeDeError(e);
            setEstado({ guardando: false, error: m.detalle ?? m.titulo });
        }
    }
    return (
        <div className="grid gap-2 border-t border-separador pt-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <CampoSelector
                etiqueta="Router"
                ayuda={cambio.routerId ? undefined : cambio.routerActualId != null ? `Sin elegir va ${textoRouter(cambio)}.` : "Sin elegir: lo elige el técnico en la visita."}
                value={routerId}
                onChange={(e) => setRouterId(e.target.value)}
                error={estado.error ?? undefined}
            >
                <option value="">Sin elegir</option>
                {(cambio.routers ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                        {r.nombre}
                        {r.deZona ? " (de su zona)" : ""}
                    </option>
                ))}
            </CampoSelector>
            <Boton variante="secundario" onClick={() => void guardar()} disabled={!routerId || estado.guardando || String(cambio.routerId ?? "") === routerId}>
                <IconoRouter aria-hidden />
                {estado.guardando ? "Guardando…" : "Guardar router"}
            </Boton>
        </div>
    );
}
