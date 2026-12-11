"use client";

import { Drawer } from "@heroui/react";
import { BookOpen, ChevronDown, CircleHelp, LogOut, X, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../utilidades";
import { AvatarUsuario } from "./avatar-usuario";
import { CLASE_EN_CAPSULA, CLASE_ISLA_ENCABEZADO, useEnCapsula } from "./encabezado-panel";
import { Boton } from "./boton";
import { MenuDesplegableElemento, MenuDesplegableSeparador, MenuEnLinea } from "./menu-desplegable";
import { PanelEmergente } from "./panel-emergente";

export type OpcionCuenta = {
    id: string;
    texto: string;
    icono?: LucideIcon;
    deshabilitada?: boolean;
    alElegir: () => void;
};

export type PropsMenuCuenta = {
    nombre: string;
    correo?: string;
    /** «Supervisora». */
    rol?: string;
    /** Empresa activa («Kns Telecom»); puede llegar envuelta (p. ej. con su `data-testid`). */
    empresa?: ReactNode;
    /** Punto de disponibilidad sobre el avatar: `true` disponible, `false` no; sin él, no hay punto. */
    disponible?: boolean | null;
    /** Controles bajo el nombre: empresa activa, disponibilidad en la bandeja y tema. */
    controles?: ReactNode;
    /** Opciones de la cuenta (Mi cuenta, Cambiar contraseña…), en orden. */
    opciones: readonly OpcionCuenta[];
    /** «Manual y atajos»: abre el manual de Iris. */
    alAbrirManual?: () => void;
    /** «Ayuda de esta pantalla»: abre el manual de la pantalla abierta. */
    alAbrirAyuda?: () => void;
    /**
     * Cajón del perfil (teléfono, Argos): el mismo contenido en un cajón que sube desde abajo, con
     * filas de 48 px, en vez del panel que cuelga del botón.
     */
    cajon?: boolean;
    alCerrarSesion: () => void;
    cerrando?: boolean;
    /** Nombre accesible del panel («Tu cuenta», «Tu cuenta y disponibilidad»). */
    titulo?: string;
    /** Abierto (controlado). */
    abierto?: boolean;
    alCambiar?: (abierto: boolean) => void;
    className?: string;
};


/**
 * La cuenta en el encabezado (rediseño): isla con el avatar (y su punto de disponibilidad), el
 * nombre y «rol · empresa». Abre un panel (`Popover` de HeroUI) con la identidad, los controles
 * (empresa, disponibilidad, tema) y el menú de la cuenta: sus opciones, «Manual y atajos» y, al
 * final y en rojo, «Cerrar sesión». En el teléfono, solo el avatar.
 */
export function MenuCuenta({
    nombre,
    correo,
    rol,
    empresa,
    disponible,
    controles,
    opciones,
    alAbrirManual,
    alAbrirAyuda,
    alCerrarSesion,
    cerrando = false,
    titulo = "Tu cuenta",
    abierto,
    alCambiar,
    cajon = false,
    className,
}: PropsMenuCuenta) {
    const [interno, setInterno] = useState(false);
    const enCapsula = useEnCapsula();
    const estaAbierto = abierto ?? interno;
    const cambiar = (a: boolean) => {
        setInterno(a);
        alCambiar?.(a);
    };
    // «Supervisora · Kns Telecom».
    const linea =
        rol || empresa ? (
            <>
                {rol}
                {rol && empresa ? " · " : null}
                {empresa}
            </>
        ) : null;
    const estado = disponible === undefined || disponible === null ? "" : disponible ? ", disponible" : ", no disponible";
    const elegir = (accion: () => void) => () => {
        cambiar(false);
        accion();
    };
    const avatar = (tamano: "sm" | "md") => <AvatarCuenta nombre={nombre} disponible={disponible} tamano={tamano} enCapsula={enCapsula} />;
    const disparador = (
        <Boton
            variante="contorno"
            aria-label={`Tu cuenta: ${nombre}${estado}`}
            title="Tu cuenta"
            data-slot="menu-cuenta"
            {...(cajon ? { "aria-haspopup": "dialog" as const, "aria-expanded": estaAbierto, onClick: () => cambiar(true) } : {})}
            className={cn(
                enCapsula ? cn(CLASE_EN_CAPSULA, "gap-2 p-0.5 pr-0.5 sm:pr-3 lg:p-0.5 lg:pr-3") : cn(CLASE_ISLA_ENCABEZADO, "h-11 gap-2.5 p-1 pr-1 sm:pr-3.5"),
                "hover:bg-[var(--iris-relleno)]",
                className,
            )}
        >
            {avatar("sm")}
            <span className="hidden min-w-0 text-left leading-tight md:grid">
                <span className="truncate text-[0.84375rem] font-bold" data-testid="usuario-nombre">
                    {nombre}
                </span>
                {linea ? <span className="truncate text-[0.6875rem] font-medium text-muted-foreground">{linea}</span> : null}
            </span>
            <ChevronDown aria-hidden className="hidden text-muted-foreground md:block" />
        </Boton>
    );
    const contenido = (
        <ContenidoCuenta
            nombre={nombre}
            correo={correo}
            rol={rol}
            linea={cajon ? linea : null}
            avatar={avatar("md")}
            controles={controles}
            opciones={opciones}
            alAbrirManual={alAbrirManual}
            alAbrirAyuda={alAbrirAyuda}
            alCerrarSesion={alCerrarSesion}
            cerrando={cerrando}
            elegir={elegir}
            cajon={cajon}
        />
    );
    if (cajon) {
        return (
            <>
                {disparador}
                <CajonPerfil titulo={titulo} abierto={estaAbierto} alCambiar={cambiar}>
                    {contenido}
                </CajonPerfil>
            </>
        );
    }
    return (
        <PanelEmergente titulo={titulo} lado="bottom end" abierto={estaAbierto} alCambiar={cambiar} className="w-[min(18.5rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)]" disparador={disparador}>
            {contenido}
        </PanelEmergente>
    );
}

/** Avatar de la cuenta con su punto de disponibilidad (en el encabezado, en el panel y en «Más»). */
export function AvatarCuenta({ nombre, disponible, tamano = "sm", enCapsula = false }: { nombre: string; disponible?: boolean | null | undefined; tamano?: "sm" | "md"; enCapsula?: boolean }) {
    return (
        <span className="relative inline-flex flex-none">
            <AvatarUsuario nombre={nombre} {...(tamano === "md" ? { className: "size-12 text-[0.9375rem]" } : enCapsula ? { className: "size-10 lg:size-9" } : {})} />
            {disponible === undefined || disponible === null ? null : (
                <span aria-hidden data-slot="punto-disponible" className={cn("absolute -right-px -bottom-px size-2.5 rounded-full ring-2 ring-[var(--iris-tarjeta)]", disponible ? "bg-[var(--iris-exito-punto)]" : "bg-[var(--iris-texto-apagado)]")} />
            )}
        </span>
    );
}

/** Filas de 48 px en el cajón (el dedo), de las de siempre en el panel. */
const FILA_CAJON = "min-h-12 text-[0.9375rem]";

function ContenidoCuenta({
    nombre,
    correo,
    rol,
    linea,
    avatar,
    controles,
    opciones,
    alAbrirManual,
    alAbrirAyuda,
    alCerrarSesion,
    cerrando,
    elegir,
    cajon,
}: {
    nombre: string;
    correo: string | undefined;
    rol: string | undefined;
    linea: ReactNode;
    avatar: ReactNode;
    controles: ReactNode;
    opciones: readonly OpcionCuenta[];
    alAbrirManual: (() => void) | undefined;
    alAbrirAyuda: (() => void) | undefined;
    alCerrarSesion: () => void;
    cerrando: boolean;
    elegir: (accion: () => void) => () => void;
    cajon: boolean;
}) {
    const fila = cajon ? FILA_CAJON : undefined;
    return (
        <>
            <div className="flex min-w-0 items-center gap-3" data-slot="identidad-cuenta">
                {avatar}
                <span className="grid min-w-0 leading-snug">
                    <span className="truncate text-sm font-bold">{nombre}</span>
                    {linea ? <span className="truncate text-xs text-muted-foreground">{linea}</span> : rol ? <span className="truncate text-xs text-muted-foreground">{rol}</span> : null}
                    {correo ? <span className="truncate text-xs text-muted-foreground">{correo}</span> : null}
                </span>
            </div>
            {controles ? <div className="grid gap-2">{controles}</div> : null}
            <div className="-mx-2 border-t border-border pt-1">
                <MenuEnLinea etiqueta="Tu cuenta">
                    {opciones.map((o) => (
                        <MenuDesplegableElemento key={o.id} {...(o.icono ? { icono: o.icono } : {})} onSelect={elegir(o.alElegir)} disabled={o.deshabilitada ?? false} className={fila}>
                            {o.texto}
                        </MenuDesplegableElemento>
                    ))}
                    {alAbrirAyuda ? (
                        <MenuDesplegableElemento key="ayuda" icono={CircleHelp} onSelect={elegir(alAbrirAyuda)} className={fila}>
                            Ayuda de esta pantalla
                        </MenuDesplegableElemento>
                    ) : null}
                    {alAbrirManual ? (
                        <MenuDesplegableElemento key="manual" icono={BookOpen} onSelect={elegir(alAbrirManual)} className={fila}>
                            Manual y atajos
                        </MenuDesplegableElemento>
                    ) : null}
                    <MenuDesplegableSeparador key="sep-salir" />
                    <MenuDesplegableElemento key="salir" icono={LogOut} onSelect={elegir(alCerrarSesion)} disabled={cerrando} className={cn("text-danger [&_svg]:text-danger", fila)}>
                        {cerrando ? "Cerrando sesión…" : "Cerrar sesión"}
                    </MenuDesplegableElemento>
                </MenuEnLinea>
            </div>
        </>
    );
}

export type PropsCajonPerfil = {
    titulo: string;
    abierto: boolean;
    alCambiar: (abierto: boolean) => void;
    children: ReactNode;
};

/**
 * Cajón del perfil (teléfono): el `Drawer` de HeroUI desde abajo, sobre su telón, con su asa, el
 * título, la «X» y su propio desplazamiento (hasta 88 % del alto). Se cierra con Escape, la «X»,
 * tocando fuera o arrastrándolo hacia abajo.
 */
export function CajonPerfil({ titulo, abierto, alCambiar, children }: PropsCajonPerfil) {
    return (
        <Drawer.Backdrop isOpen={abierto} onOpenChange={alCambiar} isDismissable variant="opaque" className="data-exiting:transition-none">
            <Drawer.Content placement="bottom">
                <Drawer.Dialog
                    data-slot="cajon-perfil"
                    className="flex max-h-[88dvh] min-h-0 w-full flex-col gap-3 overflow-y-auto rounded-t-[var(--iris-radio-isla)] rounded-b-none px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]"
                >
                    <span aria-hidden className="mx-auto h-1 w-10 flex-none rounded-full bg-[var(--iris-borde)]" />
                    <div className="flex items-center justify-between gap-2">
                        <Drawer.Heading className="text-base font-semibold">{titulo}</Drawer.Heading>
                        <Boton variante="fantasma" tamano="icono-sm" aria-label="Cerrar" title="Cerrar" onClick={() => alCambiar(false)}>
                            <X />
                        </Boton>
                    </div>
                    {children}
                </Drawer.Dialog>
            </Drawer.Content>
        </Drawer.Backdrop>
    );
}
