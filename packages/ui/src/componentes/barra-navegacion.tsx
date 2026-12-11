"use client";

import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-aria-components";
import { cn } from "../utilidades";
import { Boton, type PropsBoton } from "./boton";
import { Globo } from "./globo";
import { FOCO, PUNTO_CONTADOR, type TonoContadorIsla } from "./menu-isla";
import { altoPublicado, EVENTO_ISLA } from "./panel-barra-accion";

/** Variable CSS con lo que la barra ocupa desde el borde de abajo mientras se ve (0 sin barra). */
export const VARIABLE_BARRA_NAVEGACION = "--iris-barra-navegacion";

export type PropsBarraNavegacion = {
    /** Nombre del grupo de navegación («Accesos rápidos»). */
    etiqueta: string;
    children: ReactNode;
    className?: string;
};

/**
 * Barra de navegación del teléfono (debajo de 1024 px; Argos `MarcoMovil` `.isla`): una cápsula de
 * vidrio flotante a 12 px de los bordes y sobre el área segura, sin barra de fondo a todo el ancho,
 * con desenfoque y sombra suave (`--iris-isla-*`). Lleva `Inicio · 2 accesos · Avisos · Más`. No es
 * la isla dinámica (`IslaDinamica`, lo pendiente), que va justo encima. Mientras se ve publica lo que
 * ocupa abajo en `--iris-barra-navegacion`: el contenido, la isla dinámica y la barra de acción
 * dejan ese espacio. Desde 1024 px no se muestra (manda el menú lateral).
 */
export function BarraNavegacion({ etiqueta, children, className }: PropsBarraNavegacion) {
    const ref = useRef<HTMLElement>(null);
    useEffect(() => {
        const elemento = ref.current;
        if (!elemento || typeof window === "undefined") return undefined;
        const raiz = document.documentElement;
        let anterior = -1;
        const publicar = () => {
            const alto = altoPublicado(elemento);
            if (alto === anterior) return;
            anterior = alto;
            raiz.style.setProperty(VARIABLE_BARRA_NAVEGACION, `${alto}px`);
            window.dispatchEvent(new Event(EVENTO_ISLA));
        };
        publicar();
        const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publicar);
        observador?.observe(elemento);
        window.addEventListener("resize", publicar);
        return () => {
            observador?.disconnect();
            window.removeEventListener("resize", publicar);
            raiz.style.setProperty(VARIABLE_BARRA_NAVEGACION, "0px");
            window.dispatchEvent(new Event(EVENTO_ISLA));
        };
    }, []);
    return (
        <nav
            ref={ref}
            aria-label={etiqueta}
            data-slot="barra-navegacion"
            data-avisos-evitar=""
            className={cn(
                "fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-[40rem] min-w-0 items-stretch gap-0.5 rounded-[var(--iris-isla-radio)] border border-[var(--iris-isla-borde)] bg-[var(--iris-isla-fondo)] p-1.5 shadow-[var(--iris-isla-sombra)] [backdrop-filter:var(--iris-isla-desenfoque)] lg:hidden",
                className,
            )}
        >
            {children}
        </nav>
    );
}

/** Clases de un destino o botón de la barra (ícono arriba y nombre abajo, 56 px de alto). */
function claseElemento(actual: boolean): string {
    return cn(
        "relative flex h-auto min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-1 py-1.5 text-[0.6875rem] leading-none font-semibold md:h-auto [&_svg]:size-5",
        actual
            ? "bg-primario-suave text-primario-texto [--button-fg:var(--iris-primario-texto)]"
            : "text-[var(--iris-texto-apagado)] [--button-fg:var(--iris-texto-apagado)] hover:bg-[var(--iris-relleno)] hover:text-foreground",
    );
}

/** Dónde va el punto sobre el ícono. */
export const LUGAR_PUNTO_BARRA = "top-1.5 right-[calc(50%-1rem)]";

/** Punto de pendientes sobre el ícono. */
function Punto({ tono }: { tono: TonoContadorIsla }) {
    return (
        <span
            aria-hidden
            data-slot="punto-barra"
            className={cn(
                "absolute size-[var(--iris-punto-tamano)] rounded-full ring-[length:var(--iris-punto-anillo)] ring-[var(--iris-punto-anillo-color)]",
                LUGAR_PUNTO_BARRA,
                PUNTO_CONTADOR[tono],
            )}
        />
    );
}

export type PropsDestinoBarra = {
    href: string;
    etiqueta: string;
    /** Nombre corto bajo el ícono («Órdenes»). */
    etiquetaCorta?: string | undefined;
    icono: LucideIcon;
    /** Pendientes (solo con datos leídos): un punto; el número va en el nombre accesible. */
    contador?: number | undefined;
    tonoContador?: TonoContadorIsla | undefined;
    /** Es la pantalla abierta (`aria-current="page"`). */
    actual?: boolean | undefined;
};

/** Un destino de la barra: ícono y nombre, con su globo y un punto si hay pendientes. */
export function DestinoBarra({ href, etiqueta, etiquetaCorta, icono: Icono, contador, tonoContador, actual = false }: PropsDestinoBarra) {
    const pendientes = contador !== undefined && contador > 0;
    return (
        <Globo texto={etiqueta} retraso={400}>
            <Link
                href={href}
                aria-current={actual ? "page" : undefined}
                aria-label={pendientes ? `${etiqueta}, ${contador}` : etiqueta}
                data-slot="destino-barra"
                className={cn(claseElemento(actual), FOCO)}
            >
                <Icono aria-hidden />
                <span className="max-w-full truncate">{etiquetaCorta ?? etiqueta}</span>
                {pendientes ? <Punto tono={tonoContador ?? "marca"} /> : null}
            </Link>
        </Globo>
    );
}

export type PropsBotonBarra = Omit<PropsBoton, "children" | "variante" | "tamano"> & {
    icono: LucideIcon;
    /** El nombre visible («Más», «Avisos»). El nombre accesible va en `aria-label` si dice más. */
    etiqueta: string;
    /** Lo elegido (p. ej. «Más» cuando la pantalla abierta está ahí). */
    actual?: boolean;
    /** Una marca sobre el ícono (el punto de los avisos, con sus `data-*`). */
    marca?: ReactNode;
};

/**
 * Un botón de la barra («Avisos», «Más»): el `Boton` de HeroUI con la forma de un destino. Se
 * conecta solo con los disparadores (popover, hoja) y lleva su globo (`title`).
 */
export function BotonBarra({ icono: Icono, etiqueta, actual = false, marca, className, ...props }: PropsBotonBarra) {
    return (
        <Boton variante="fantasma" title={etiqueta} data-slot="boton-barra" className={cn(claseElemento(actual), className)} {...props}>
            <Icono aria-hidden />
            <span className="max-w-full truncate">{etiqueta}</span>
            {marca}
        </Boton>
    );
}

// Es un `Boton` por dentro: los disparadores (menú, popover, globo) se conectan solos.
BotonBarra.esBotonAria = true;
