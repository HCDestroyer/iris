"use client";

import { Kbd, Tooltip } from "@heroui/react";
import { Search } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton, type PropsBoton } from "./boton";

/** Clases de una isla del encabezado: 44 px de alto, píldora, tarjeta con borde y sombra flotante. */
export const CLASE_ISLA_ENCABEZADO =
    "h-11 rounded-full border border-border bg-[var(--iris-tarjeta)] text-[0.84375rem] font-semibold text-foreground shadow-[var(--iris-sombra-flotante)] md:h-11";

/**
 * Dentro de una cápsula del encabezado los botones no son islas sueltas: van sin borde, sin fondo y
 * sin sombra (la cápsula es la isla), de 38 px en el teléfono y 40 px desde 1024 px.
 */
export const CLASE_EN_CAPSULA =
    "h-[2.375rem] rounded-full border border-transparent bg-transparent text-[0.84375rem] font-semibold text-foreground shadow-none md:h-[2.375rem] lg:h-10";

const EnCapsula = createContext(false);

/** ¿Está dentro de una `CapsulaEncabezado`? Los botones del encabezado se adaptan solos. */
export function useEnCapsula(): boolean {
    return useContext(EnCapsula);
}

export type PropsBotonFlotante = PropsBoton & {
    /** Solo ícono (redondo de 44 px); entonces `aria-label` es obligatorio. */
    redondo?: boolean;
    /** Relleno índigo tenue (el acceso rápido principal). */
    acento?: boolean;
};

/**
 * Botón suelto del encabezado (cada uno es una isla): el `Boton` de HeroUI en píldora de 44 px con
 * la tarjeta, el borde y la sombra flotante. Redondo para los de solo ícono (avisos, estado).
 */
export function BotonFlotante({ redondo = false, acento = false, className, variante, ...props }: PropsBotonFlotante) {
    const enCapsula = useEnCapsula();
    return (
        <Boton
            variante={variante ?? "contorno"}
            data-isla-encabezado=""
            className={cn(
                enCapsula ? CLASE_EN_CAPSULA : CLASE_ISLA_ENCABEZADO,
                "relative gap-2 px-4 hover:bg-[var(--iris-relleno)] [&_svg]:size-[1.125rem]",
                redondo && (enCapsula ? "size-[2.375rem] min-w-[2.375rem] p-0 text-muted-foreground md:size-[2.375rem] lg:size-10 lg:min-w-10" : "size-11 min-w-11 p-0 text-muted-foreground md:size-11"),
                acento && "border-transparent bg-primario-suave text-primario-texto [--button-bg:var(--iris-primario-suave)] hover:bg-[color-mix(in_oklab,var(--iris-primario)_20%,transparent)]",
                className,
            )}
            {...props}
        />
    );
}

// Es un `Boton` por dentro: los disparadores (menú, popover, globo) se conectan solos.
BotonFlotante.esBotonAria = true;

export type PropsBotonBuscar = {
    alAbrir: () => void;
    /** «Buscar…» */
    texto?: string;
    /** Atajo que se muestra («Ctrl K»; «⌘ K» en Mac). */
    atajo?: string;
    /** Nombre accesible (el que usan las pruebas y los lectores). */
    etiqueta?: string;
    className?: string;
};

/**
 * «Buscar… Ctrl K» del encabezado: isla de 250 px con la lupa y el atajo. En el teléfono, redonda
 * (solo la lupa). Abre el buscador global (`PaletaBusqueda`).
 */
export function BotonBuscar({ alAbrir, texto = "Buscar…", atajo = "Ctrl K", etiqueta = "Buscador global", className }: PropsBotonBuscar) {
    const enCapsula = useEnCapsula();
    return (
        <BotonFlotante
            aria-label={etiqueta}
            aria-keyshortcuts="Control+K Meta+K"
            title={`${texto.replace("…", "")} (${atajo})`}
            data-slot="boton-buscar"
            onClick={alAbrir}
            className={cn(
                enCapsula
                    ? // En la cápsula: redonda en el teléfono, 250 px desde `sm` (la cápsula le da el borde).
                      "w-[2.375rem] min-w-[2.375rem] justify-center p-0 font-medium text-[var(--iris-texto-apagado)] sm:w-[15.625rem] sm:justify-start sm:px-3.5"
                    : "size-11 min-w-11 justify-center p-0 font-medium text-[var(--iris-texto-apagado)] sm:w-[15.625rem] sm:justify-start sm:px-4 md:size-11 md:sm:w-[15.625rem]",
                className,
            )}
        >
            <Search aria-hidden />
            <span className="hidden sm:inline">{texto}</span>
            <Kbd className="ml-auto hidden rounded-md border border-border bg-transparent px-1.5 text-[0.6875rem] font-semibold text-[var(--iris-texto-apagado)] sm:inline-flex">{atajo}</Kbd>
        </BotonFlotante>
    );
}

/** `ninguno`: sin punto (el botón neutro: todo bien, o no se sabe y no se inventa un estado). */
export type TonoIndicador = "bien" | "atencion" | "peligro" | "apagado" | "ninguno";

const COLOR_PUNTO: Record<Exclude<TonoIndicador, "ninguno">, string> = {
    bien: "bg-[var(--iris-exito-punto)]",
    atencion: "bg-[var(--iris-atencion-punto)]",
    peligro: "bg-[var(--iris-peligro-punto)]",
    apagado: "bg-[var(--iris-texto-apagado)]",
};

export type PropsIndicadorEstado = {
    /** Ícono del indicador (p. ej. `Plug` para la conexión con Argos y Horus). */
    icono: ReactNode;
    tono: TonoIndicador;
    /** Lo que dice el globo y el nombre accesible («Argos y Horus conectados»). */
    texto: string;
    /** Cuando hay que actuar: el indicador crece y muestra este texto («Argos sin conexión»). */
    accion?: string;
    alPresionar?: () => void;
    className?: string;
};

/**
 * Indicador de estado discreto (regla 6): un botón redondo con un punto de color; si todo está bien
 * solo el punto lo dice. Crece y explica (texto visible, tono de atención o peligro) solo cuando
 * hay que actuar. El estado siempre está en el nombre accesible y en el globo.
 */
export function IndicadorEstado({ icono, tono, texto, accion, alPresionar, className }: PropsIndicadorEstado) {
    const crece = Boolean(accion);
    return (
        <Tooltip delay={300} closeDelay={150}>
            <BotonFlotante
                redondo={!crece}
                aria-label={accion ? `${texto}: ${accion}` : texto}
                data-slot="indicador-estado"
                data-tono={tono}
                {...(alPresionar ? { onClick: alPresionar } : {})}
                className={cn(crece && (tono === "peligro" ? "border-transparent bg-peligro-fondo text-danger" : "border-transparent bg-atencion-fondo text-warning"), className)}
            >
                {icono}
                {crece ? <span>{accion}</span> : null}
                {tono === "ninguno" ? null : (
                    <span aria-hidden data-slot="punto-estado" className={cn("absolute top-[0.5625rem] right-[0.5625rem] size-[var(--iris-punto-tamano)] rounded-full ring-[length:var(--iris-punto-anillo)] ring-[var(--iris-punto-anillo-color)]", COLOR_PUNTO[tono], crece && "hidden")} />
                )}
            </BotonFlotante>
            <Tooltip.Content offset={8} placement="bottom" data-slot="globo" className="max-w-64 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground">
                {texto}
            </Tooltip.Content>
        </Tooltip>
    );
}

export type PropsCapsulaEncabezado = {
    /** Nombre del grupo para lectores («Lo que haces», «Lo que vigilas»). */
    etiqueta: string;
    children: ReactNode;
    className?: string;
};

/**
 * Cápsula de vidrio del encabezado (Argos IslasA2, decisión del PM, dic. 2026): agrupa botones en
 * una sola isla flotante (`--iris-isla-*`) de 48 px en el teléfono y 52 px desde 1024 px. Los
 * botones de adentro (`BotonFlotante`, `BotonBuscar`, `MenuCuenta`) van sin borde ni sombra.
 */
export function CapsulaEncabezado({ etiqueta, children, className }: PropsCapsulaEncabezado) {
    return (
        <div
            role="group"
            aria-label={etiqueta}
            data-slot="capsula-encabezado"
            className={cn(
                "flex h-12 min-w-0 items-center gap-1 rounded-[var(--iris-isla-radio-pastilla)] border border-[var(--iris-isla-borde)] bg-[var(--iris-isla-fondo)] p-1 shadow-[var(--iris-isla-sombra)] [backdrop-filter:var(--iris-isla-desenfoque)] lg:h-[3.25rem] lg:p-[5px]",
                className,
            )}
        >
            <EnCapsula.Provider value={true}>{children}</EnCapsula.Provider>
        </div>
    );
}

export type PropsEncabezadoPanel = {
    /** Antes de las cápsulas, suelto (el logo en el teléfono). */
    inicio?: ReactNode;
    /** Cápsula izquierda, lo que haces: Buscar (Ctrl K), 2 accesos rápidos y «Más». */
    izquierda: ReactNode;
    /** Cápsula derecha, lo que vigilas: salud del sistema, chat, avisos y la cuenta. */
    derecha: ReactNode;
    className?: string;
};

/**
 * Encabezado del panel sin barra (rediseño, dic. 2026; Argos IslasA2): sin fondo a todo el ancho,
 * con los botones agrupados en dos cápsulas flotantes de vidrio a 16 px del borde de arriba (8 px en
 * el teléfono). A la izquierda lo que haces y a la derecha lo que vigilas; en medio, el lienzo.
 */
export function EncabezadoPanel({ inicio, izquierda, derecha, className }: PropsEncabezadoPanel) {
    return (
        <header data-slot="encabezado-panel" className={cn("pointer-events-none flex h-12 min-w-0 items-center gap-2 lg:h-[3.25rem] lg:gap-2.5 [&>*]:pointer-events-auto", className)}>
            {inicio}
            <CapsulaEncabezado etiqueta="Lo que haces">{izquierda}</CapsulaEncabezado>
            <CapsulaEncabezado etiqueta="Lo que vigilas" className="ml-auto justify-end">
                {derecha}
            </CapsulaEncabezado>
        </header>
    );
}
