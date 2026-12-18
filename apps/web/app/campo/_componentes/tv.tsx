"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { OrdenVista } from "@iris/sync";
import { avisoMensajeTV, CREDENCIALES_TV_DESCARTADAS, datosTV, entregaTV, ESTADOS_TV, esquemaTV, type DatosTV } from "@iris/sync/campo";
import {
    Aviso,
    Boton,
    Campo,
    CampoSecreto,
    InsigniaEstado,
    ResumenPares,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaTitulo,
    type Tono,
} from "@iris/ui";
import { CircleCheck, CircleDashed, Clock, Hand, Info, MessageCircle, RotateCw, Save, TriangleAlert, Tv, Wifi, type LucideIcon } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { useBorrador } from "./borradores";
import { useCampo } from "./contexto";

/*
 * TV del cliente (contrato con Argos 0.17.0 §12.2, B38). En una instalación con TV, el técnico puede
 * escribir el usuario y la contraseña de TV (opcionales: vacíos, se crean solos). La contraseña se
 * escribe en un `CampoSecreto`, entra cifrada a la cola del teléfono y el formulario se vacía al
 * guardar: nunca queda en la vista. El bloque «Servicio del cliente» muestra Internet y la TV, y
 * «Reintentar TV» cuando la TV falló (sin repetir la activación). Textos sin nombres de sistemas.
 */

type TVOrden = NonNullable<OrdenVista["tv"]>;
type EstadoTV = TVOrden["estado"];

const ICONO_TV: Record<EstadoTV, LucideIcon> = {
    ninguna: CircleDashed,
    pendiente: Clock,
    en_proceso: Clock,
    lista: CircleCheck,
    fallida: TriangleAlert,
    descartada: CircleDashed,
};

const INTERNET: Record<TVOrden["internet"], { texto: string; tono: Tono; icono: LucideIcon }> = {
    ninguna: { texto: "Se activa al cerrar", tono: "neutral", icono: CircleDashed },
    pendiente: { texto: "Por enviar", tono: "info", icono: Clock },
    en_proceso: { texto: "Activando", tono: "warning", icono: Clock },
    listo: { texto: "Activo", tono: "success", icono: CircleCheck },
    fallido: { texto: "No se activó", tono: "error", icono: TriangleAlert },
};

const VACIO: DatosTV = { usuario: "", contrasena: "" };

/** Aviso de quién le entrega las credenciales al cliente (las generadas, si las escritas no se usaron). */
function AvisoEntrega({ tv, conContrasena }: { tv: TVOrden; conContrasena: boolean }) {
    const e = entregaTV(tv.entrega, conContrasena && !tv.credencialesDescartadas, tv.pedidaAlCerrar);
    return (
        <Aviso tono={e.enPersona ? "neutral" : "info"} icono={e.enPersona ? Hand : MessageCircle} titulo={e.titulo} data-testid="tv-entrega">
            {e.texto}
        </Aviso>
    );
}

/** Lo que escribió el técnico no se usó: que no se lo dé al cliente. */
function AvisoDescartadas({ tv }: { tv: TVOrden }) {
    if (!tv.credencialesDescartadas) {
        return null;
    }
    return (
        <Aviso tono="warning" icono={TriangleAlert} titulo={CREDENCIALES_TV_DESCARTADAS.titulo} data-testid="tv-descartadas">
            {CREDENCIALES_TV_DESCARTADAS.texto}
        </Aviso>
    );
}

/** El paso «TV del cliente» (entre las claves y el cierre). */
export function PasoTV({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const tv = orden.tv;
    if (!tv?.disponible) {
        return null;
    }
    return (
        <>
            <Tarjeta data-testid="tv-paso">
                <TarjetaEncabezado>
                    <TarjetaTitulo>Usuario y contraseña de TV</TarjetaTitulo>
                    <TarjetaDescripcion>
                        {tv.puedeAnotar
                            ? "Si el cliente quiere elegirlos, escríbelos aquí. Si los dejas vacíos, se crean solos al activar."
                            : "La TV ya se pidió: lo que sigue se ve en el resumen de la orden."}
                    </TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3">
                    {tv.anotadoEn ? (
                        <ResumenPares
                            etiqueta="Lo que anotaste"
                            pares={[
                                {
                                    etiqueta: "Usuario",
                                    valor: tv.credencialesDescartadas && tv.usuario ? "No se usó" : tv.usuario ? <span className="font-mono">{tv.usuario}</span> : "Se crea solo",
                                },
                                {
                                    etiqueta: "Contraseña",
                                    valor: tv.credencialesDescartadas && tv.conContrasena ? "No se usó" : tv.conContrasena ? "Guardada (no se muestra)" : "Se crea sola",
                                },
                            ]}
                        />
                    ) : null}
                    <AvisoDescartadas tv={tv} />
                    {editable && tv.puedeAnotar ? <FormularioTV orden={orden} /> : null}
                </TarjetaContenido>
            </Tarjeta>
            <AvisoEntrega tv={tv} conContrasena={tv.conContrasena} />
        </>
    );
}

function FormularioTV({ orden }: { orden: OrdenVista }) {
    const { motor, ejecutar } = useCampo();
    const form = useForm<DatosTV>({ resolver: zodResolver(esquemaTV), defaultValues: VACIO });
    const usuario = useWatch({ control: form.control, name: "usuario" });
    const contrasena = useWatch({ control: form.control, name: "contrasena" });

    /** Guarda en la cola cifrada y vacía el formulario (la contraseña no se queda en la pantalla). */
    const guardar = async (d: DatosTV, silencioso = false): Promise<boolean> => {
        const ok = await ejecutar(() => motor.registrar("orden.anotar_tv", orden.id, datosTV(d)), "TV guardada: se manda al activar", { silencioso });
        if (ok) {
            form.reset(VACIO);
        }
        return ok;
    };
    // «Guardar y seguir» de la isla guarda lo escrito (validado) antes de avanzar.
    useBorrador(
        "tv",
        {
            etiqueta: "TV del cliente",
            pendiente: () => form.getValues("usuario") !== "" || form.getValues("contrasena") !== "",
            guardar: async (opciones) => {
                if (!(await form.trigger())) {
                    return "Revisa el usuario o la contraseña de TV";
                }
                return (await guardar(form.getValues(), opciones?.silencioso)) ? true : "No se pudo guardar en el teléfono.";
            },
        },
        usuario !== "" || contrasena !== "",
    );
    return (
        <form onSubmit={form.handleSubmit((d) => guardar(d))} className="grid gap-3" noValidate aria-label="Usuario y contraseña de TV">
            <Campo
                etiqueta="Usuario de TV (opcional)"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="p. ej. amorales"
                error={form.formState.errors.usuario?.message}
                ayuda="De 4 a 32: minúsculas, números, punto, guion y guion bajo."
                {...form.register("usuario")}
            />
            <CampoSecreto
                etiqueta="Contraseña de TV (opcional)"
                nombre="la contraseña de TV"
                error={form.formState.errors.contrasena?.message}
                ayuda="De 8 a 64 caracteres, sin espacios. Se guarda protegida en el teléfono y se borra al enviarse."
                {...form.register("contrasena")}
            />
            <Boton tamano="lg" type="submit" variante="secundario" disabled={form.formState.isSubmitting}>
                <Save aria-hidden />
                Guardar TV
            </Boton>
        </form>
    );
}

/** Internet y TV en el resumen de la orden, con «Reintentar TV». */
export function ServicioTV({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const tv = orden.tv;
    if (!tv?.disponible) {
        return null;
    }
    const internet = INTERNET[tv.internet];
    const estado = ESTADOS_TV[tv.estado];
    const fallida = tv.estado === "fallida";
    return (
        <>
            <Tarjeta data-testid="tv-servicio">
                <TarjetaEncabezado>
                    <TarjetaTitulo>Servicio del cliente</TarjetaTitulo>
                    <TarjetaDescripcion>Internet y TV</TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3 text-sm">
                    <div className="flex items-center gap-2">
                        <Wifi aria-hidden className="size-4 text-muted-foreground" />
                        <span className="font-medium">Internet</span>
                        <InsigniaEstado tono={internet.tono} icono={internet.icono} texto={internet.texto} className="ml-auto" />
                    </div>
                    <section aria-label="TV" className="grid gap-2 border-t border-separador pt-3" data-estado-tv={tv.estado}>
                        <div className="flex items-center gap-2">
                            <Tv aria-hidden className="size-4 text-muted-foreground" />
                            <span className="font-medium">TV</span>
                            <InsigniaEstado tono={estado.tono} icono={ICONO_TV[tv.estado]} texto={estado.texto} className="ml-auto" />
                        </div>
                        {tv.estado === "en_proceso" ? <p className="text-muted-foreground">Internet ya está activo. La TV suele quedar lista en unos minutos; no hace falta esperar aquí.</p> : null}
                        {tv.estado === "lista" && tv.actual ? (
                            <ResumenPares
                                etiqueta="Datos de la TV"
                                pares={[
                                    { etiqueta: "Usuario", valor: tv.actual.usuario ? <span className="font-mono">{tv.actual.usuario}</span> : "—" },
                                    { etiqueta: "Decodificadores", valor: tv.actual.equipos ? String(tv.actual.equipos) : "Ninguno conectado todavía" },
                                ]}
                            />
                        ) : null}
                        {fallida && tv.actual?.causaTexto ? <p className="text-error">{tv.actual.causaTexto}</p> : null}
                        {fallida && tv.puedeReintentar && editable ? <ReintentarTV orden={orden} tv={tv} /> : null}
                        <AvisoDescartadas tv={tv} />
                        {tv.mensaje === "fallido" ? (
                            <p className="text-error" data-testid="tv-mensaje-fallido">
                                No se le pudo mandar el mensaje con los datos de TV: entrégaselos en persona.
                            </p>
                        ) : null}
                        {tv.mensaje === "enviado" ? <p className="text-muted-foreground">Ya le llegaron por mensaje al cliente.</p> : null}
                    </section>
                </TarjetaContenido>
            </Tarjeta>
            {(fallida || tv.estado === "en_proceso") && orden.estado !== "cerrada" ? (
                <Aviso tono="neutral" icono={Info} titulo="Puedes cerrar la orden" data-testid="tv-puedes-cerrar">
                    Internet ya funciona. Si la TV sigue sin activarse, la oficina la reintenta después.
                </Aviso>
            ) : null}
        </>
    );
}

/** «Reintentar TV»: con un rechazo del usuario, pide otro (y opcionalmente otra contraseña). */
function ReintentarTV({ orden, tv }: { orden: OrdenVista; tv: TVOrden }) {
    const { motor, ejecutar } = useCampo();
    // Con un rechazo del usuario (en el alta o porque ya lo tiene otro cliente), pide otro.
    const rechazo = tv.actual?.causa === "nodo_rechazo" || tv.actual?.causa === "iptv_usuario_ocupado";
    const form = useForm<DatosTV>({ resolver: zodResolver(esquemaTV), defaultValues: VACIO });
    const enviar = form.handleSubmit(async (d) => {
        const ok = await ejecutar(() => motor.registrar("orden.reintentar_tv", orden.id, datosTV(d)), "Reintento de la TV guardado");
        if (ok) {
            form.reset(VACIO);
        }
    });
    return (
        <form onSubmit={enviar} className="grid gap-3" noValidate aria-label="Reintentar TV">
            {rechazo ? (
                <>
                    <Campo
                        etiqueta="Otro usuario de TV"
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        error={form.formState.errors.usuario?.message}
                        {...form.register("usuario")}
                    />
                    <CampoSecreto etiqueta="Contraseña de TV (opcional)" nombre="la contraseña de TV" error={form.formState.errors.contrasena?.message} {...form.register("contrasena")} />
                </>
            ) : null}
            <Boton variante="secundario" tamano="lg" type="submit" className="w-full" disabled={form.formState.isSubmitting}>
                <RotateCw aria-hidden />
                Reintentar TV
            </Boton>
        </form>
    );
}

/**
 * En el cierre, antes de la firma: el mensaje con las credenciales no consta como enviado (la TV no
 * está lista, el envío no se confirmó o falló): al cerrar ya no sale, el técnico las entrega en persona.
 */
export function AvisoTVAlCerrar({ orden }: { orden: OrdenVista }) {
    const tv = orden.tv;
    const aviso = tv?.disponible && orden.estado !== "cerrada" ? avisoMensajeTV(tv) : null;
    if (!aviso) {
        return null;
    }
    return (
        <Aviso tono="warning" icono={Hand} titulo={aviso.titulo} data-testid="tv-al-cerrar">
            {aviso.texto}
        </Aviso>
    );
}
