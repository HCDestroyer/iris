"use client";

import type { LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Link } from "react-aria-components";
import { cn } from "../utilidades";
import { Boton, type PropsBoton } from "./boton";
import { Globo } from "./globo";
import { FOCO, PUNTO_CONTADOR, type TonoContadorIsla } from "./menu-isla";
import { altoPublicado, EVENTO_ISLA } from "./panel-barra-accion";

/** Variables CSS que la isla publica en `<html>` mientras se ve (0 sin isla). */
export const VARIABLE_ISLA_INFERIOR = "--iris-isla-inferior";
export const VARIABLE_ISLA_RESERVA = "--iris-isla-reserva";

/**
 * Forma de la isla. `telefono`: a 12 px de los bordes, a todo lo ancho, con los destinos en
 * columnas (ícono arriba y nombre abajo). `escritorio`: centrada sobre el área de trabajo, del ancho
 * de lo que lleva, con los botones en fila (ícono y nombre al lado).
 */
export type FormaIsla = "telefono" | "escritorio";

type ContextoIsla = { forma: FormaIsla; compacta: boolean };

const Contexto = createContext<ContextoIsla>({ forma: "telefono", compacta: false });

/** Estado del desplazamiento: compacta o no, y desde dónde se mide el próximo cambio. */
export type EstadoDesplazamiento = { compacta: boolean; ancla: number };

/** Por debajo de esta altura (px) la isla siempre está a tamaño completo. */
export const ARRIBA_DEL_TODO = 24;
/** Lo que hay que desplazar (px) en un sentido para que la isla cambie: evita el parpadeo. */
export const UMBRAL_DESPLAZAMIENTO = 12;

/**
 * Siguiente estado de la isla al desplazar hasta `y`: se compacta al bajar más de 12 px y vuelve a
 * su tamaño al subir más de 12 px (medidos desde donde cambió de sentido) o al llegar arriba.
 */
export function siguienteEstadoIsla(estado: EstadoDesplazamiento, y: number): EstadoDesplazamiento {
    if (y <= ARRIBA_DEL_TODO) return { compacta: false, ancla: y };
    if (!estado.compacta) {
        if (y < estado.ancla) return { compacta: false, ancla: y };
        return y - estado.ancla > UMBRAL_DESPLAZAMIENTO ? { compacta: true, ancla: y } : estado;
    }
    if (y > estado.ancla) return { compacta: true, ancla: y };
    return estado.ancla - y > UMBRAL_DESPLAZAMIENTO ? { compacta: false, ancla: y } : estado;
}

/**
 * ¿Se compacta la isla? Escucha el desplazamiento de la página (teléfono) y del contenedor que
 * coincide con `selector` (escritorio: el área de trabajo, `#contenido`); los desplazamientos
 * de otras listas no cuentan. Con `prefers-reduced-motion: reduce` nunca se compacta (la isla no
 * cambia de tamaño mientras se lee). `reiniciar` (p. ej. la ruta) la vuelve a tamaño completo.
 */
export function useIslaCompacta(selector = "#contenido", reiniciar?: unknown): boolean {
    const [compacta, setCompacta] = useState(false);
    // Al cambiar de pantalla vuelve a tamaño completo (y el efecto empieza a medir de nuevo).
    const [clave, setClave] = useState(reiniciar);
    if (clave !== reiniciar) {
        setClave(reiniciar);
        setCompacta(false);
    }
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
        const quieto = window.matchMedia("(prefers-reduced-motion: reduce)");
        let estado: EstadoDesplazamiento = { compacta: false, ancla: 0 };
        const alDesplazar = (evento: Event) => {
            const origen = evento.target;
            const y = origen === document || origen === document.documentElement ? window.scrollY : origen instanceof HTMLElement && origen.matches(selector) ? origen.scrollTop : null;
            if (y === null) return;
            const siguiente = quieto.matches ? { compacta: false, ancla: y } : siguienteEstadoIsla(estado, y);
            if (siguiente.compacta !== estado.compacta) setCompacta(siguiente.compacta);
            estado = siguiente;
        };
        document.addEventListener("scroll", alDesplazar, { capture: true, passive: true });
        return () => document.removeEventListener("scroll", alDesplazar, { capture: true });
    }, [selector, reiniciar]);
    return compacta;
}

export type PropsIslaDinamica = {
    /** Nombre del grupo de navegación («Accesos rápidos»). */
    etiqueta: string;
    forma: FormaIsla;
    /** Compacta (al desplazar hacia abajo): solo íconos y menos alto. Con el foco adentro, no. */
    compacta?: boolean;
    children: ReactNode;
    className?: string;
};

/**
 * Isla dinámica (decisión del PM, dic. 2026; Argos `MarcoMovil` `.isla`): una cápsula de vidrio
 * flotante a 12 px del borde de abajo, sin barra de fondo a todo el ancho, con desenfoque y sombra
 * suave (`--iris-isla-*`). Al desplazar hacia abajo se compacta (solo íconos, más angosta y más
 * baja) y al subir vuelve a su tamaño; con el foco del teclado adentro siempre está completa.
 * Mientras se ve publica lo que ocupa abajo en `--iris-isla-inferior` (la barra de acción va
 * encima) y `--iris-isla-reserva` (el espacio que deja el contenido para no quedar tapado).
 */
export function IslaDinamica({ etiqueta, forma, compacta = false, children, className }: PropsIslaDinamica) {
    const ref = useRef<HTMLElement>(null);
    const [conFoco, setConFoco] = useState(false);
    const reducida = compacta && !conFoco;
    const reducidaRef = useRef(reducida);
    // Antes de pintar (y antes de que el `ResizeObserver` mida el tamaño nuevo).
    useLayoutEffect(() => {
        reducidaRef.current = reducida;
    }, [reducida]);

    useEffect(() => {
        const elemento = ref.current;
        if (!elemento || typeof window === "undefined") return undefined;
        const raiz = document.documentElement;
        let reserva = -1;
        const publicar = () => {
            const alto = altoPublicado(elemento);
            raiz.style.setProperty(VARIABLE_ISLA_INFERIOR, `${alto}px`);
            // La reserva es la del tamaño completo: no cambia mientras se desplaza (ni baja mientras la
            // isla vuelve a crecer); vuelve a 0 si la isla se va.
            if (alto === 0 ? reserva !== 0 : !reducidaRef.current && alto > reserva) {
                reserva = alto;
                raiz.style.setProperty(VARIABLE_ISLA_RESERVA, `${alto}px`);
                window.dispatchEvent(new Event(EVENTO_ISLA));
            }
        };
        publicar();
        const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publicar);
        observador?.observe(elemento);
        // Con otro tamaño de ventana se mide de nuevo desde cero.
        const alCambiarVentana = () => {
            reserva = -1;
            publicar();
        };
        window.addEventListener("resize", alCambiarVentana);
        return () => {
            observador?.disconnect();
            window.removeEventListener("resize", alCambiarVentana);
            raiz.style.setProperty(VARIABLE_ISLA_INFERIOR, "0px");
            raiz.style.setProperty(VARIABLE_ISLA_RESERVA, "0px");
            window.dispatchEvent(new Event(EVENTO_ISLA));
        };
    }, []);

    const salir = (evento: FocusEvent<HTMLElement>) => {
        if (!evento.currentTarget.contains(evento.relatedTarget as Node | null)) setConFoco(false);
    };

    return (
        <Contexto.Provider value={{ forma, compacta: reducida }}>
            <nav
                ref={ref}
                aria-label={etiqueta}
                data-slot="isla-dinamica"
                data-forma={forma}
                data-compacta={reducida ? "true" : undefined}
                // Solo el foco del teclado la abre (tras un clic, el desplazamiento la sigue compactando).
                onFocus={(evento) => setConFoco(evento.target instanceof Element && evento.target.matches(":focus-visible"))}
                onBlur={salir}
                className={cn(
                    "group/isla fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex min-w-0 items-stretch gap-0.5 rounded-[var(--iris-isla-radio)] border border-[var(--iris-isla-borde)] bg-[var(--iris-isla-fondo)] p-1.5 shadow-[var(--iris-isla-sombra)] [backdrop-filter:var(--iris-isla-desenfoque)]",
                    "transition-[max-width,padding] duration-200 ease-out motion-reduce:transition-none",
                    forma === "telefono"
                        ? // A 12 px de los bordes; compacta, más angosta y centrada.
                          cn("inset-x-3 mx-auto", reducida ? "max-w-[17.5rem] p-1" : "max-w-[40rem]")
                        : // Centrada sobre el área de trabajo (entre el menú y el borde derecho).
                          cn("left-[calc((var(--iris-marco-izquierda,1rem)+100vw-1rem)/2)] max-w-[calc(100vw-var(--iris-marco-izquierda,1rem)-2rem)] -translate-x-1/2", reducida && "p-1"),
                    className,
                )}
            >
                {children}
            </nav>
        </Contexto.Provider>
    );
}

/** Clases de un destino o botón de la isla según su forma (y si está compacta). */
function claseElemento(forma: FormaIsla, tono: "actual" | "normal" | "principal"): string {
    return cn(
        "relative min-w-0 font-semibold transition-[min-height,height,padding] duration-200 ease-out motion-reduce:transition-none",
        forma === "telefono"
            ? "flex h-auto min-h-14 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-1 py-1.5 text-[0.6875rem] leading-none md:h-auto group-data-[compacta=true]/isla:min-h-10 [&_svg]:size-5"
            : "flex h-10 items-center gap-2 rounded-full px-3.5 text-[0.8125rem] md:h-10 group-data-[compacta=true]/isla:h-9 group-data-[compacta=true]/isla:px-2.5 [&_svg]:size-[1.125rem]",
        tono === "actual" && "bg-primario-suave text-primario-texto [--button-fg:var(--iris-primario-texto)]",
        tono === "normal" && "text-[var(--iris-texto-apagado)] [--button-fg:var(--iris-texto-apagado)] hover:bg-[var(--iris-relleno)] hover:text-foreground",
    );
}

/** El nombre visible: se esconde (queda para lectores) mientras la isla está compacta. */
function Nombre({ children }: { children: ReactNode }) {
    return <span className="max-w-full truncate group-data-[compacta=true]/isla:sr-only">{children}</span>;
}

/** Punto sobre el ícono (pendientes): el tono del contador o el que se pida. */
function Punto({ tono, clase }: { tono: TonoContadorIsla; clase?: string | undefined }) {
    return (
        <span
            aria-hidden
            data-slot="punto-isla"
            className={cn(
                "absolute size-[var(--iris-punto-tamano)] rounded-full ring-[length:var(--iris-punto-anillo)] ring-[var(--iris-punto-anillo-color)]",
                PUNTO_CONTADOR[tono],
                clase,
            )}
        />
    );
}

const LUGAR_PUNTO: Record<FormaIsla, string> = {
    telefono: "top-1.5 right-[calc(50%-1rem)] group-data-[compacta=true]/isla:top-1",
    escritorio: "top-1.5 left-6",
};

export type PropsDestinoIsla = {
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

/** Un destino de la isla: ícono y nombre, con su globo y un punto si hay pendientes. */
export function DestinoIsla({ href, etiqueta, etiquetaCorta, icono: Icono, contador, tonoContador, actual = false }: PropsDestinoIsla) {
    const { forma } = useContext(Contexto);
    const pendientes = contador !== undefined && contador > 0;
    const nombre = pendientes ? `${etiqueta}, ${contador}` : etiqueta;
    return (
        <Globo texto={etiqueta} retraso={400}>
            <Link href={href} aria-current={actual ? "page" : undefined} aria-label={nombre} data-slot="destino-isla" className={cn(claseElemento(forma, actual ? "actual" : "normal"), FOCO)}>
                <Icono aria-hidden />
                <Nombre>{etiquetaCorta ?? etiqueta}</Nombre>
                {pendientes ? <Punto tono={tonoContador ?? "marca"} clase={LUGAR_PUNTO[forma]} /> : null}
            </Link>
        </Globo>
    );
}

export type PropsBotonIsla = Omit<PropsBoton, "children" | "variante" | "tamano"> & {
    icono: LucideIcon;
    /** El nombre visible («Más», «Avisos»). El nombre accesible va en `aria-label` si dice más. */
    etiqueta: string;
    /** Punto sobre el ícono (avisos sin leer, tickets por vencer). */
    punto?: TonoContadorIsla | undefined;
    /** Lo elegido (p. ej. «Más» cuando la pantalla abierta está ahí). */
    actual?: boolean;
    /** La acción principal de la pantalla (escritorio): índigo sólido. */
    principal?: boolean;
};

/**
 * Un botón de la isla («Más», «Avisos», «Recientes»): el `Boton` de HeroUI con la forma de un
 * destino. Se conecta solo con los disparadores (menú, popover) y lleva su globo.
 */
export function BotonIsla({ icono: Icono, etiqueta, punto, actual = false, principal = false, className, ...props }: PropsBotonIsla) {
    const { forma } = useContext(Contexto);
    return (
        <Boton
            variante={principal ? "primario" : "fantasma"}
            title={etiqueta}
            data-slot="boton-isla"
            className={cn(claseElemento(forma, principal ? "principal" : actual ? "actual" : "normal"), className)}
            {...props}
        >
            <Icono aria-hidden />
            <Nombre>{etiqueta}</Nombre>
            {punto ? <Punto tono={punto} clase={LUGAR_PUNTO[forma]} /> : null}
        </Boton>
    );
}

// Es un `Boton` por dentro: los disparadores (menú, popover, globo) se conectan solos.
BotonIsla.esBotonAria = true;
