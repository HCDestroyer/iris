"use client";

import {
    Aviso,
    Boton,
    Campo,
    CampoSecreto,
    Dialogo,
    DialogoContenido,
    DialogoPie,
    FranjaFicha,
    InsigniaEstado,
    Migas,
    ResumenPares,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaTitulo,
    type Tono,
} from "@iris/ui";
import {
    ArrowLeft,
    BatteryFull,
    Check,
    CircleCheck,
    Clock,
    Hand,
    Info,
    MessageCircle,
    RotateCw,
    Router,
    Signal,
    TriangleAlert,
    Tv,
    UserRound,
    Wifi,
    type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

/*
 * Maquetas de B38 (diseño antes que código, teléfono primero). Nada de esto habla con la API: los datos
 * son de ejemplo. Lo que se decide aquí:
 * - El paso «TV del cliente» en la orden de instalación (solo si el servicio tiene TV y Argos manda
 *   capacidades.iptv): usuario y contraseña opcionales; vacíos, se crean solos.
 * - Debajo, quién le entrega las credenciales al cliente (capacidades.iptv[].entrega_credenciales).
 * - El estado de la TV en la orden: «Activando la TV», «TV lista» o «La TV no se activó», con
 *   «Reintentar TV» (sin repetir la ONU ni el comodato). Internet ya quedó activo en los tres.
 */

type Entrega = "iris" | "argos" | "ninguno";
type EstadoTv = "pendiente" | "lista" | "fallo" | "rechazo";

const ENTREGA: Record<Entrega, { icono: LucideIcon; titulo: string; texto: string; tono: Tono }> = {
    iris: { icono: MessageCircle, tono: "info", titulo: "Le llegan al cliente por WhatsApp", texto: "Si escribes el usuario y la contraseña, se le mandan al terminar. Si los dejas vacíos, entrégaselos tú cuando se creen." },
    argos: { icono: MessageCircle, tono: "info", titulo: "La empresa se los manda al cliente", texto: "Le llegan por mensaje cuando la TV quede lista." },
    ninguno: { icono: Hand, tono: "neutral", titulo: "Entrégaselos al cliente en persona", texto: "No se le mandan por mensaje: anótaselos antes de irte." },
};

const ESTADO_TV: Record<EstadoTv, { tono: Tono; icono: LucideIcon; texto: string }> = {
    pendiente: { tono: "warning", icono: Clock, texto: "Activando la TV" },
    lista: { tono: "success", icono: CircleCheck, texto: "TV lista" },
    fallo: { tono: "error", icono: TriangleAlert, texto: "La TV no se activó" },
    rechazo: { tono: "error", icono: TriangleAlert, texto: "La TV no se activó" },
};

export function DemoTvOrden({ vista }: { vista: string }) {
    switch (vista) {
        case "campo-paso":
            return <PantallaCampo><PasoTv entrega="iris" /></PantallaCampo>;
        case "campo-paso-escrito":
            return <PantallaCampo><PasoTv entrega="ninguno" escrito /></PantallaCampo>;
        case "campo-tv-pendiente":
            return <PantallaCampo><ResumenCampo estado="pendiente" /></PantallaCampo>;
        case "campo-tv-lista":
            return <PantallaCampo><ResumenCampo estado="lista" /></PantallaCampo>;
        case "campo-tv-fallo":
            return <PantallaCampo><ResumenCampo estado="fallo" /></PantallaCampo>;
        case "campo-tv-rechazo":
            return <PantallaCampo><ResumenCampo estado="rechazo" /></PantallaCampo>;
        case "panel-tv-fallo":
            return <PantallaPanel estado="rechazo" />;
        case "panel-tv-lista":
            return <PantallaPanel estado="lista" />;
        case "panel-reintentar":
            return <PantallaPanel estado="rechazo" dialogo />;
        case "movil-paso":
            return <PantallaMovil titulo="TV del cliente" pie="Guardar y seguir"><PasoTvMovil /></PantallaMovil>;
        case "movil-tv-fallo":
            return <PantallaMovil titulo="OT-001042"><ResumenMovil estado="fallo" /></PantallaMovil>;
        case "movil-tv-lista":
            return <PantallaMovil titulo="OT-001042"><ResumenMovil estado="lista" /></PantallaMovil>;
        default:
            return <p className="p-6">Vista desconocida: {vista}</p>;
    }
}

// --- App de campo (PWA) ------------------------------------------------------------------------

function PantallaCampo({ children }: { children: ReactNode }) {
    return (
        <div className="campo-app relative mx-auto flex min-h-dvh w-full max-w-[30rem] flex-col px-5 pt-6 pb-[11rem]" data-slot="maqueta-campo">
            {children}
        </div>
    );
}

function BotonVolver({ etiqueta }: { etiqueta: string }) {
    return (
        <Boton variante="secundario" aria-label={etiqueta} title={etiqueta} className="size-12 shrink-0 rounded-full bg-[var(--campo-panel)] p-0 [&_svg]:size-5">
            <ArrowLeft aria-hidden />
        </Boton>
    );
}

/** El paso «TV del cliente» (entre «Claves» y el cierre). */
function PasoTv({ entrega, escrito = false }: { entrega: Entrega; escrito?: boolean }) {
    const e = ENTREGA[entrega];
    return (
        <article aria-labelledby="titulo-paso" className="grid gap-4">
            <header className="flex items-center gap-3">
                <BotonVolver etiqueta="Resumen de OT-001042" />
                <div className="grid min-w-0 gap-0.5">
                    <p className="text-xs text-muted-foreground">
                        <span className="font-mono">OT-001042</span> · Paso 6 de 7
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        <h1 id="titulo-paso" className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
                            TV del cliente
                        </h1>
                        <InsigniaEstado tono={escrito ? "success" : "neutral"} icono={escrito ? CircleCheck : Info} texto={escrito ? "Listo" : "Opcional"} />
                    </div>
                </div>
            </header>
            <Tarjeta>
                <TarjetaEncabezado>
                    <TarjetaTitulo>Usuario y contraseña de TV</TarjetaTitulo>
                    <TarjetaDescripcion>Si el cliente quiere elegirlos, escríbelos aquí. Si los dejas vacíos, se crean solos al activar.</TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3">
                    <Campo
                        etiqueta="Usuario de TV (opcional)"
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        placeholder="p. ej. amorales"
                        defaultValue={escrito ? "A.Morales" : ""}
                        error={escrito ? "Solo minúsculas, números, punto, guion y guion bajo (4 a 32)" : undefined}
                        ayuda={escrito ? undefined : "De 4 a 32: minúsculas, números, punto, guion y guion bajo."}
                    />
                    <CampoSecreto
                        etiqueta="Contraseña de TV (opcional)"
                        nombre="la contraseña de TV"
                        defaultValue={escrito ? "Tv-Morales-2026" : ""}
                        ayuda="De 8 a 64 caracteres, sin espacios. Se guarda protegida en el teléfono y se borra al enviarse."
                    />
                </TarjetaContenido>
            </Tarjeta>
            <Aviso tono={e.tono} icono={e.icono} titulo={e.titulo}>
                {e.texto}
            </Aviso>
            <IslaPasosMaqueta texto="Guardar y seguir" />
        </article>
    );
}

/** La isla de pasos de /campo (anterior + acción principal), fija abajo. */
function IslaPasosMaqueta({ texto }: { texto: string }) {
    return (
        <nav
            aria-label="Pasos"
            className="campo-suave fixed bottom-7 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-[var(--campo-isla)] p-1.5 shadow-[var(--campo-sombra-isla)]"
        >
            <Boton variante="secundario" aria-label="Paso anterior" className="size-[3.375rem] rounded-full bg-[var(--campo-panel-2)] p-0 text-foreground shadow-none [&_svg]:size-6">
                <ArrowLeft aria-hidden />
            </Boton>
            <Boton tamano="lg" className="h-[3.375rem] min-w-[9.5rem] rounded-full px-6 text-base shadow-none">
                <Check aria-hidden />
                {texto}
            </Boton>
        </nav>
    );
}

/** El resumen de la orden con el bloque de activación: Internet y, debajo, la TV. */
function ResumenCampo({ estado }: { estado: EstadoTv }) {
    return (
        <article aria-labelledby="titulo-orden" className="grid gap-4">
            <header className="flex items-center gap-3">
                <BotonVolver etiqueta="Mis órdenes" />
                <div className="grid min-w-0 gap-0.5">
                    <h1 id="titulo-orden" className="font-mono text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
                        OT-001042
                    </h1>
                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <InsigniaEstado tono="info" icono={Clock} texto="En sitio" /> Instalación · Fibra + TV
                    </p>
                </div>
            </header>
            <Tarjeta>
                <TarjetaEncabezado>
                    <TarjetaTitulo>Servicio del cliente</TarjetaTitulo>
                    <TarjetaDescripcion>Andrea Morales · Plan Hogar 100 + TV</TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3 text-sm">
                    <FilaEstado icono={Wifi} titulo="Internet">
                        <InsigniaEstado tono="success" icono={CircleCheck} texto="Activo" />
                    </FilaEstado>
                    <BloqueTv estado={estado} />
                </TarjetaContenido>
            </Tarjeta>
            {estado === "fallo" || estado === "rechazo" ? (
                <Aviso tono="neutral" icono={Info} titulo="Puedes cerrar la orden">
                    Internet ya funciona. Si la TV sigue sin activarse, la oficina la reintenta después.
                </Aviso>
            ) : null}
        </article>
    );
}

function FilaEstado({ icono: Icono, titulo, children }: { icono: LucideIcon; titulo: string; children: ReactNode }) {
    return (
        <div className="flex items-center gap-2">
            <Icono aria-hidden className="size-4 text-muted-foreground" />
            <span className="font-medium">{titulo}</span>
            <span className="ml-auto">{children}</span>
        </div>
    );
}

function BloqueTv({ estado }: { estado: EstadoTv }) {
    const e = ESTADO_TV[estado];
    return (
        <section aria-label="TV" className="grid gap-2 border-t border-separador pt-3" data-estado-tv={estado}>
            <FilaEstado icono={Tv} titulo="TV">
                <InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} />
            </FilaEstado>
            {estado === "pendiente" ? <p className="text-muted-foreground">Internet ya está activo. La TV suele quedar lista en unos minutos; no hace falta esperar aquí.</p> : null}
            {estado === "lista" ? (
                <ResumenPares
                    etiqueta="Datos de la TV"
                    pares={[
                        { etiqueta: "Usuario", valor: <span className="font-mono">amorales</span> },
                        { etiqueta: "Decodificadores", valor: "Ninguno conectado todavía" },
                        { etiqueta: "Credenciales", valor: "Enviadas por WhatsApp" },
                    ]}
                />
            ) : null}
            {estado === "fallo" ? (
                <>
                    <p className="text-error">El sistema de TV no respondió. Internet sigue activo.</p>
                    <Boton variante="secundario" tamano="lg" className="w-full">
                        <RotateCw aria-hidden />
                        Reintentar TV
                    </Boton>
                </>
            ) : null}
            {estado === "rechazo" ? (
                <>
                    <p className="text-error">
                        Ese usuario de TV ya lo tiene otro cliente (<span className="font-mono">amorales</span>). Escribe otro y reintenta.
                    </p>
                    <Campo etiqueta="Otro usuario de TV" autoComplete="off" autoCapitalize="off" spellCheck={false} defaultValue="amorales2" />
                    <Boton variante="secundario" tamano="lg" className="w-full">
                        <RotateCw aria-hidden />
                        Reintentar TV
                    </Boton>
                </>
            ) : null}
        </section>
    );
}

// --- Panel -------------------------------------------------------------------------------------

function PantallaPanel({ estado, dialogo = false }: { estado: EstadoTv; dialogo?: boolean }) {
    const e = ESTADO_TV[estado];
    return (
        <main className="mx-auto grid w-full max-w-5xl gap-4 px-4 py-4" data-slot="maqueta-panel">
            <Migas migas={[{ etiqueta: "Órdenes", href: "/demo-ui/destino" }, { etiqueta: "OT-001042" }]} />
            <FranjaFicha
                titulo="OT-001042"
                detalle="Instalación · Andrea Morales · Fibra + TV"
                icono={Router}
                insignias={<InsigniaEstado tono="success" icono={CircleCheck} texto="Cerrada" />}
            />
            <Tarjeta data-testid="tv-orden">
                <TarjetaEncabezado>
                    <TarjetaTitulo>TV (IPTV)</TarjetaTitulo>
                    <TarjetaDescripcion>El alta en el sistema de TV la hace Argos después de activar Internet. La contraseña nunca se muestra.</TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                        <Tv aria-hidden className="size-4 text-muted-foreground" />
                        <span className="font-medium">Estado</span>
                        <InsigniaEstado tono={e.tono} icono={e.icono} texto={e.texto} className="ml-auto" />
                    </div>
                    <ResumenPares
                        etiqueta="Datos de la TV"
                        pares={
                            estado === "lista"
                                ? [
                                      { etiqueta: "Usuario", valor: <span className="font-mono">amorales</span> },
                                      { etiqueta: "Abonado", valor: "Activo" },
                                      { etiqueta: "Decodificadores", valor: "1 (STB · serie STB-0099)" },
                                      { etiqueta: "Credenciales", valor: "Por WhatsApp (las escribió el técnico)" },
                                  ]
                                : [
                                      { etiqueta: "Usuario pedido", valor: <span className="font-mono">amorales</span> },
                                      { etiqueta: "Intento", valor: "1 · 18 dic, 10:42" },
                                      { etiqueta: "Credenciales", valor: "Por WhatsApp (las escribió el técnico)" },
                                  ]
                        }
                    />
                    {estado === "rechazo" ? (
                        <Aviso
                            tono="error"
                            icono={TriangleAlert}
                            titulo="Nodo rechazó el alta"
                            accion={
                                <Boton variante="secundario" tamano="sm">
                                    <RotateCw aria-hidden />
                                    Reintentar TV
                                </Boton>
                            }
                        >
                            <span className="font-mono text-xs">nodo_rechazo · iptv_usuario_ocupado</span> · El usuario de TV ya lo usa otro servicio. Internet sigue activo.
                        </Aviso>
                    ) : null}
                </TarjetaContenido>
            </Tarjeta>
            {dialogo ? (
                <Dialogo open>
                    <DialogoContenido titulo="Reintentar TV" descripcion="Solo se repite el alta en el sistema de TV: no se toca la ONU, el comodato ni la activación.">
                        <div className="grid gap-3">
                            <Campo etiqueta="Usuario de TV" autoComplete="off" autoCapitalize="off" spellCheck={false} defaultValue="amorales2" ayuda="Vacío: se usa el que ya tiene el servicio." />
                            <CampoSecreto etiqueta="Contraseña de TV (opcional)" nombre="la contraseña de TV" ayuda="Vacía: se conserva la anterior." />
                            <DialogoPie>
                                <Boton variante="secundario">Cancelar</Boton>
                                <Boton>
                                    <RotateCw aria-hidden />
                                    Reintentar TV
                                </Boton>
                            </DialogoPie>
                        </div>
                    </DialogoContenido>
                </Dialogo>
            ) : null}
        </main>
    );
}

// --- App Android (Expo): aproximación con los mismos tokens de /campo ---------------------------

function PantallaMovil({ titulo, pie, children }: { titulo: string; pie?: string; children: ReactNode }) {
    return (
        <div className="campo-app relative mx-auto flex min-h-dvh w-full max-w-[30rem] flex-col" data-slot="maqueta-movil">
            <div className="flex items-center justify-between px-5 pt-2 pb-1 text-xs font-semibold" aria-hidden>
                <span>10:42</span>
                <span className="flex items-center gap-1">
                    <Signal className="size-3.5" />
                    <Wifi className="size-3.5" />
                    <BatteryFull className="size-4" />
                </span>
            </div>
            <header className="flex items-center gap-3 px-4 py-2">
                <Boton variante="fantasma" aria-label="Atrás" className="size-11 rounded-full p-0 [&_svg]:size-6">
                    <ArrowLeft aria-hidden />
                </Boton>
                <h1 className="text-lg font-bold tracking-[-0.01em]">{titulo}</h1>
            </header>
            <div className="grid gap-4 px-4 pb-32">{children}</div>
            {pie ? (
                <div className="fixed inset-x-0 bottom-0 mx-auto w-full max-w-[30rem] border-t border-border bg-[var(--campo-isla)] px-4 pt-3 pb-6">
                    <Boton tamano="lg" className="h-12 w-full text-base">
                        <Check aria-hidden />
                        {pie}
                    </Boton>
                </div>
            ) : null}
        </div>
    );
}

function PasoTvMovil() {
    return (
        <>
            <p className="text-sm text-muted-foreground">
                <span className="font-mono">OT-001042</span> · Paso 6 de 7 · Opcional
            </p>
            <Tarjeta>
                <TarjetaEncabezado>
                    <TarjetaTitulo>Usuario y contraseña de TV</TarjetaTitulo>
                    <TarjetaDescripcion>Si el cliente quiere elegirlos, escríbelos. Vacíos, se crean solos.</TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3">
                    <Campo etiqueta="Usuario de TV (opcional)" autoComplete="off" autoCapitalize="off" spellCheck={false} defaultValue="amorales" />
                    <CampoSecreto etiqueta="Contraseña de TV (opcional)" nombre="la contraseña de TV" defaultValue="Tv-Morales-2026" ayuda="Se guarda protegida. La pantalla no deja tomar capturas mientras escribes." />
                </TarjetaContenido>
            </Tarjeta>
            <Aviso tono="info" icono={MessageCircle} titulo={ENTREGA.iris.titulo}>
                Se le mandan al terminar, porque los escribiste tú.
            </Aviso>
        </>
    );
}

function ResumenMovil({ estado }: { estado: EstadoTv }) {
    return (
        <>
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <InsigniaEstado tono="info" icono={Clock} texto="En sitio" /> Instalación · Fibra + TV
            </p>
            <Tarjeta>
                <TarjetaEncabezado>
                    <TarjetaTitulo>Servicio del cliente</TarjetaTitulo>
                    <TarjetaDescripcion>
                        <UserRound aria-hidden className="mr-1 inline size-3.5" />
                        Andrea Morales · Plan Hogar 100 + TV
                    </TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3 text-sm">
                    <FilaEstado icono={Wifi} titulo="Internet">
                        <InsigniaEstado tono="success" icono={CircleCheck} texto="Activo" />
                    </FilaEstado>
                    <BloqueTv estado={estado} />
                </TarjetaContenido>
            </Tarjeta>
        </>
    );
}
