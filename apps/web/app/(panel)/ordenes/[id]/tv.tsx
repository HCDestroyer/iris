"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { Schema } from "@iris/contratos";
import { datosTV, esquemaTV, type DatosTV } from "@iris/sync/campo";
import {
    avisar,
    Aviso,
    Boton,
    Campo,
    CampoSecreto,
    Dialogo,
    DialogoContenido,
    DialogoPie,
    Esqueleto,
    InsigniaEstado,
    ResumenPares,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaTitulo,
    type Tono,
} from "@iris/ui";
import { CircleCheck, CircleDashed, Clock, RotateCw, TriangleAlert, Tv, Wifi, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { formatearFecha } from "@/lib/fechas";
import { useLectura } from "@/lib/lectura";

/*
 * TV de la instalación en la ficha de la orden (contrato con Argos 0.17.0 §12.2, B38). El alta en el
 * sistema de TV (Nodo) la hace Argos después de activar Internet: aquí se ve cómo va cada pedido, el
 * usuario de TV (nunca la contraseña), quién entrega las credenciales y, si falló, la causa con su
 * código y «Reintentar TV» (solo el paso Nodo, también con la orden cerrada).
 */

type TV = Schema<"TVOrden">;
type Intento = Schema<"IntentoTV">;

const ESTADOS: Record<TV["estado"], { texto: string; tono: Tono; icono: LucideIcon }> = {
    ninguna: { texto: "Se pide al activar", tono: "neutral", icono: CircleDashed },
    pendiente: { texto: "Por enviar a Argos", tono: "info", icono: Clock },
    en_proceso: { texto: "Activando la TV", tono: "warning", icono: Clock },
    lista: { texto: "TV lista", tono: "success", icono: CircleCheck },
    fallida: { texto: "La TV no se activó", tono: "error", icono: TriangleAlert },
    descartada: { texto: "Se pide con la activación", tono: "neutral", icono: CircleDashed },
};

const INTERNET: Record<TV["internet"], { texto: string; tono: Tono; icono: LucideIcon }> = {
    ninguna: { texto: "Se activa al cerrar", tono: "neutral", icono: CircleDashed },
    pendiente: { texto: "Por enviar", tono: "info", icono: Clock },
    en_proceso: { texto: "Activando", tono: "warning", icono: Clock },
    listo: { texto: "Activo", tono: "success", icono: CircleCheck },
    fallido: { texto: "No se activó", tono: "error", icono: TriangleAlert },
};

const ENTREGA: Record<TV["entrega"], string> = {
    ninguno: "En persona (el técnico)",
    iris: "Por WhatsApp desde Iris, si las escribió el técnico; si no, Argos",
    argos: "Por mensaje de Argos",
};

const MENSAJE: Record<TV["mensaje"], string | null> = {
    no_aplica: null,
    por_enviar: "Por WhatsApp cuando la TV quede lista (enviado solo al confirmarse)",
    enviado: "Enviadas por WhatsApp",
    fallido: "No se pudo mandar el WhatsApp: el técnico las entrega en persona",
    en_persona: "La orden se cerró sin que saliera el WhatsApp: el técnico las entrega en persona",
};

/** Quién entrega las credenciales, con el modo «al cerrar» (el WhatsApp no alcanza a salir). */
function entrega(tv: TV): string {
    if (tv.entrega === "iris" && tv.pedidaAlCerrar) {
        return "En persona si las escribió el técnico (la TV se pide al cerrar); si no, Argos";
    }
    return ENTREGA[tv.entrega];
}

const ORIGEN: Record<Intento["origen"], string> = { activacion: "Activar servicio", cierre: "Al cerrar", reintento: "Reintentar TV" };

export function TVOrdenPanel({ ordenId }: { ordenId: number }) {
    const lectura = useLectura((signal) => resolver(api().GET("/api/v1/ordenes/{id}/tv", { params: { path: { id: ordenId } }, signal })));
    if (lectura.estado === "listo" && !lectura.datos.disponible) {
        return null;
    }
    return (
        <Tarjeta data-testid="tv-orden">
            <TarjetaEncabezado>
                <TarjetaTitulo>Internet y TV</TarjetaTitulo>
                <TarjetaDescripcion>El alta en el sistema de TV la hace Argos después de activar Internet. La contraseña nunca se muestra.</TarjetaDescripcion>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3 text-sm">
                {lectura.estado === "cargando" ? (
                    <Esqueleto className="h-16" />
                ) : lectura.estado === "error" ? (
                    <ErrorLectura error={lectura.error} que="la TV de la orden" reintentar={lectura.reintentar} />
                ) : (
                    <ContenidoTV ordenId={ordenId} tv={lectura.datos} recargar={() => lectura.refrescar()} />
                )}
            </TarjetaContenido>
        </Tarjeta>
    );
}

function ContenidoTV({ ordenId, tv, recargar }: { ordenId: number; tv: TV; recargar: () => Promise<void> }) {
    const [reintentando, setReintentando] = useState(false);
    const internet = INTERNET[tv.internet];
    const estado = ESTADOS[tv.estado];
    const a = tv.actual;
    // Lo que anotó el técnico y no se usó no se muestra como el usuario pedido.
    const usuario = a?.usuario ?? (tv.credencialesDescartadas ? null : tv.usuario);
    const pares = [
        ...(usuario ? [{ etiqueta: tv.estado === "lista" ? "Usuario" : "Usuario pedido", valor: <span className="font-mono">{usuario}</span> }] : []),
        ...(a?.abonadoEstado ? [{ etiqueta: "Abonado", valor: a.abonadoEstado }] : []),
        ...(tv.estado === "lista" ? [{ etiqueta: "Decodificadores", valor: a?.equipos ? String(a.equipos) : "Ninguno conectado todavía" }] : []),
        ...(a ? [{ etiqueta: "Intento", valor: `${a.intento} · ${ORIGEN[a.origen]} · ${formatearFecha(a.actualizadoEn)}` }] : []),
        { etiqueta: "Credenciales", valor: MENSAJE[tv.mensaje] ?? entrega(tv) },
    ];
    return (
        <>
            <div className="flex flex-wrap items-center gap-2">
                <Wifi aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">Internet</span>
                <InsigniaEstado tono={internet.tono} icono={internet.icono} texto={internet.texto} className="ml-auto" />
            </div>
            <div className="flex flex-wrap items-center gap-2" data-estado-tv={tv.estado}>
                <Tv aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">TV</span>
                <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} className="ml-auto" />
            </div>
            <ResumenPares etiqueta="Datos de la TV" pares={pares} />
            {tv.credencialesDescartadas ? (
                <Aviso tono="warning" icono={TriangleAlert} titulo="Las credenciales que escribió el técnico no se usaron" data-testid="tv-descartadas">
                    Se generaron otras{tv.descarteCodigo ? <span className="font-mono text-xs"> ({tv.descarteCodigo})</span> : null}: no se le deben dar al cliente las que
                    escribió.
                </Aviso>
            ) : null}
            {tv.estado === "fallida" && a ? (
                <Aviso
                    tono="error"
                    icono={TriangleAlert}
                    titulo={a.causa === "nodo_no_disponible" ? "Nodo no respondió" : a.causa === "nodo_rechazo" ? "Nodo rechazó el alta" : "Argos no aceptó el pedido de TV"}
                    data-testid="tv-error"
                    accion={
                        tv.puedeReintentar ? (
                            <Boton variante="secundario" tamano="sm" onClick={() => setReintentando(true)}>
                                <RotateCw aria-hidden />
                                Reintentar TV
                            </Boton>
                        ) : undefined
                    }
                >
                    <span className="font-mono text-xs">
                        {[a.causa, a.codigoNodo].filter(Boolean).join(" · ")}
                    </span>{" "}
                    · {a.detalle ?? a.causaTexto ?? "Sin detalle."} Internet sigue activo.
                </Aviso>
            ) : null}
            {reintentando ? (
                <DialogoReintentar
                    ordenId={ordenId}
                    pideUsuario={a?.causa === "nodo_rechazo" || a?.causa === "iptv_usuario_ocupado"}
                    cerrar={() => setReintentando(false)}
                    listo={async () => {
                        setReintentando(false);
                        avisar({ titulo: "Reintento de la TV enviado a Argos" });
                        await recargar();
                    }}
                />
            ) : null}
        </>
    );
}

function DialogoReintentar({ ordenId, pideUsuario, cerrar, listo }: { ordenId: number; pideUsuario: boolean; cerrar: () => void; listo: () => Promise<void> }) {
    const clave = useRef(nuevaClaveIdempotencia());
    const [error, setError] = useState<unknown>(null);
    const form = useForm<DatosTV>({ resolver: zodResolver(esquemaTV), defaultValues: { usuario: "", contrasena: "" } });
    async function alEnviar(d: DatosTV) {
        setError(null);
        try {
            await resolver(
                api().POST("/api/v1/ordenes/{id}/reintentar-tv", {
                    params: { path: { id: ordenId }, header: { "Idempotency-Key": clave.current } },
                    body: datosTV(d),
                }),
            );
            clave.current = nuevaClaveIdempotencia();
            await listo();
        } catch (e) {
            clave.current = claveTrasError(e, clave.current);
            setError(e);
        }
    }
    return (
        <Dialogo open onOpenChange={(abierto) => !abierto && !form.formState.isSubmitting && cerrar()}>
            <DialogoContenido titulo="Reintentar TV" descripcion="Solo se repite el alta en el sistema de TV: no se toca la ONU, el comodato ni la activación.">
                <form onSubmit={(e) => void form.handleSubmit(alEnviar)(e)} className="grid gap-3" noValidate>
                    <Campo
                        etiqueta={pideUsuario ? "Usuario de TV" : "Usuario de TV (opcional)"}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        ayuda="Vacío: se usa el que ya tiene el servicio."
                        error={form.formState.errors.usuario?.message}
                        {...form.register("usuario")}
                    />
                    <CampoSecreto
                        etiqueta="Contraseña de TV (opcional)"
                        nombre="la contraseña de TV"
                        ayuda="Vacía: se conserva la anterior."
                        error={form.formState.errors.contrasena?.message}
                        {...form.register("contrasena")}
                    />
                    {error ? (
                        <Aviso tono="error" titulo="No se pudo reintentar">
                            {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                        </Aviso>
                    ) : null}
                    <DialogoPie>
                        <Boton variante="secundario" type="button" onClick={cerrar} disabled={form.formState.isSubmitting}>
                            Cancelar
                        </Boton>
                        <Boton type="submit" disabled={form.formState.isSubmitting}>
                            <RotateCw aria-hidden />
                            {form.formState.isSubmitting ? "Reintentando…" : "Reintentar TV"}
                        </Boton>
                    </DialogoPie>
                </form>
            </DialogoContenido>
        </Dialogo>
    );
}
