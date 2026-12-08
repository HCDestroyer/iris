"use client";

import { CircleDot } from "lucide-react";
import { createContext, use, useCallback, useEffect, useId, useRef, useState, type FormEventHandler, type ReactNode } from "react";
import { cn } from "../utilidades";
import { BotonManualPantalla } from "./boton-manual";
import { Boton } from "./boton";
import { BotonEnviar, DialogoConfirmar, ProveedorCambios, useRegistroCambios } from "./formulario-modal";
import { InsigniaEstado } from "./insignia-estado";
import { Migas, type Miga } from "./migas";

/*
 * Formularios en pantalla propia (regla del panel: más de 3 campos = pantalla con su URL).
 *
 *   <FormularioPagina titulo="Nueva orden" migas={[{ etiqueta: "Órdenes", href: "/ordenes" }, { etiqueta: "Nueva orden" }]}
 *       alEnviar={form.handleSubmit(guardar)} navegar={router.push} volverA="/ordenes"
 *       barra={{ textoGuardar: "Crear orden", enviando: isSubmitting, faltan }}>
 *       <SeccionFormulario titulo="1. Cliente y servicio">…</SeccionFormulario>
 *   </FormularioPagina>
 *
 * Dentro, el formulario llama `useCambiosSinGuardar(form.formState.isDirty, isSubmitting)` (el
 * mismo hook que en los diálogos). Con cambios sin guardar, salir por un enlace, por «Cancelar»,
 * con «Atrás» del navegador o recargando pregunta antes de descartar.
 */

// --- Protección al salir ----------------------------------------------------------------------

/** Lo mínimo de un clic para decidir si sale de la pantalla. */
export type ClicEnlace = {
    button: number;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    defaultPrevented: boolean;
    target: EventTarget | null;
};

// Caracteres de control: el navegador quita \t y \n de las URL (`/\t/otro.sitio` → `//otro.sitio`).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Resuelve `href` contra `base` y devuelve la ruta interna (`/ruta?consulta#ancla`) solo si queda
 * en el mismo origen y no puede leerse como «//otro.sitio»: `/.//evil.com`, `/..//evil.com` o
 * `https://<origen>//evil.com` resuelven a un `pathname` que empieza con `//`, y `router.push` o
 * `location.assign` lo tratarían como una URL sin protocolo. Si no es segura, `null`.
 */
export function rutaInterna(href: string, base: string): string | null {
    if (href.includes("\\") || CONTROL.test(href)) return null;
    let url: URL;
    let origenBase: string;
    try {
        url = new URL(href, base);
        origenBase = new URL(base).origin;
    } catch {
        return null;
    }
    if (url.origin !== origenBase) return null;
    if (url.pathname.startsWith("//") || url.pathname.includes("\\")) return null;
    return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Si el clic es en un enlace que lleva a otra pantalla de la misma app (sin pestaña nueva, sin
 * descarga, sin teclas modificadoras), devuelve la ruta destino (`/ruta?consulta#ancla`); si no,
 * `null`. Los enlaces a la misma pantalla (solo cambia el `#`) no cuentan como salir, y los que no
 * pasan `rutaInterna` tampoco se interceptan (quedan como navegación normal del navegador, que nunca
 * los manda a otro sitio).
 */
export function rutaQueSale(clic: ClicEnlace, ubicacion: Pick<Location, "origin" | "pathname" | "search">): string | null {
    if (clic.defaultPrevented || clic.button !== 0 || clic.metaKey || clic.ctrlKey || clic.shiftKey || clic.altKey) return null;
    const nodo = clic.target as { closest?: (selector: string) => Element | null } | null;
    const enlace = nodo?.closest?.("a[href]") as HTMLAnchorElement | null | undefined;
    if (!enlace) return null;
    const destinoVentana = enlace.getAttribute("target");
    if ((destinoVentana && destinoVentana !== "_self") || enlace.hasAttribute("download")) return null;
    const ruta = rutaInterna(enlace.getAttribute("href") ?? "", `${ubicacion.origin}${ubicacion.pathname}${ubicacion.search}`);
    if (!ruta) return null;
    const url = new URL(ruta, ubicacion.origin);
    if (url.pathname === ubicacion.pathname && url.search === ubicacion.search) return null;
    return ruta;
}

const MARCA_HISTORIAL = "__irisCambiosSinGuardar";

/** Se guardó: la protección de la pantalla ya no pregunta (hasta que se monte otro formulario). */
let liberada = false;

/** Copia de `history.state` sin las marcas indicadas (por defecto, la de cambios sin guardar). */
export function estadoSinMarcas(estado: unknown, marcas: readonly string[] = [MARCA_HISTORIAL]): Record<string, unknown> {
    const original = (estado as Record<string, unknown> | null) ?? {};
    return Object.fromEntries(Object.entries(original).filter(([clave]) => !marcas.includes(clave)));
}

const ESPERA_HISTORIAL_MS = 500;

/**
 * Sale de una entrada propia del historial (la de `marca`, en la misma URL) y espera a que el
 * `popstate` llegue. Si no llega a tiempo y la entrada sigue marcada, no vuelve a moverse: le
 * quita la marca con `replaceState`, para que nada la tome por una entrada propia.
 */
export function salirDeEntradaMarcada(marca: string): Promise<void> {
    if (typeof window === "undefined" || !(window.history.state as Record<string, unknown> | null)?.[marca]) return Promise.resolve();
    return new Promise((resolver) => {
        let limite = 0;
        const listo = (porTiempo: boolean) => {
            window.removeEventListener("popstate", alVolver);
            window.clearTimeout(limite);
            if (porTiempo && (window.history.state as Record<string, unknown> | null)?.[marca]) {
                window.history.replaceState(estadoSinMarcas(window.history.state, [marca]), "", window.location.href);
            }
            resolver();
        };
        const alVolver = () => listo(false);
        limite = window.setTimeout(() => listo(true), ESPERA_HISTORIAL_MS);
        window.addEventListener("popstate", alVolver);
        window.history.back();
    });
}

/**
 * Suelta la protección tras guardar, antes de navegar: deja de preguntar y quita la entrada propia
 * del historial («Atrás» desde lo que se abra después no vuelve a un formulario vacío). Resuelve
 * cuando el historial ya está en su lugar; luego se navega con `router.replace`.
 */
export function liberarProteccion(): Promise<void> {
    liberada = true;
    return salirDeEntradaMarcada(MARCA_HISTORIAL);
}

export type ProteccionSalida = {
    /** Destino pendiente de confirmar (`null` si no hay pregunta abierta). */
    pendiente: string | null;
    /** Sale a `ruta` preguntando antes si hay cambios (para «Cancelar» y navegación por código). */
    salir: (ruta: string) => void;
    confirmar: () => void;
    seguir: () => void;
};

/**
 * Protege una pantalla con cambios sin guardar: enlaces de la app, «Atrás» del navegador (con una
 * entrada propia en el historial mientras haya cambios) y recargar o cerrar (`beforeunload`).
 * `navegar` es la navegación del cliente (`router.push`); sin ella, `location.assign`.
 */
export function useProteccionSalida(activa: boolean, navegar?: (ruta: string) => void): ProteccionSalida {
    const [pendiente, setPendiente] = useState<string | null>(null);
    const activaRef = useRef(activa);
    /** Ya se confirmó salir: la entrada propia del historial se deja (la navegación está en curso). */
    const saliendoRef = useRef(false);
    useEffect(() => {
        activaRef.current = activa;
    }, [activa]);
    // Un formulario nuevo vuelve a proteger.
    useEffect(() => {
        liberada = false;
    }, []);
    // Solo rutas internas: lo que no pasa `rutaInterna` va al inicio, nunca a otro sitio.
    const ir = useCallback(
        (ruta: string) => {
            const segura = rutaInterna(ruta, window.location.href) ?? "/";
            if (navegar) navegar(segura);
            else window.location.assign(segura);
        },
        [navegar],
    );

    // Recargar, cerrar la pestaña o salir a otro sitio.
    useEffect(() => {
        if (!activa) return undefined;
        const antesDeSalir = (evento: BeforeUnloadEvent) => {
            if (liberada) return;
            evento.preventDefault();
            evento.returnValue = "";
        };
        window.addEventListener("beforeunload", antesDeSalir);
        return () => window.removeEventListener("beforeunload", antesDeSalir);
    }, [activa]);

    // Enlaces de la app: se capturan antes que el `onClick` de `<Link>`.
    useEffect(() => {
        if (!activa) return undefined;
        const alClic = (evento: MouseEvent) => {
            if (liberada) return;
            const ruta = rutaQueSale(evento, window.location);
            if (!ruta) return;
            evento.preventDefault();
            evento.stopPropagation();
            setPendiente(ruta);
        };
        window.addEventListener("click", alClic, true);
        return () => window.removeEventListener("click", alClic, true);
    }, [activa]);

    // «Atrás» del navegador: una entrada propia en el historial que se consume al volver.
    useEffect(() => {
        const marcada = Boolean((window.history.state as Record<string, unknown> | null)?.[MARCA_HISTORIAL]);
        if (!activa || liberada) {
            // Sin cambios, la entrada propia sobra (misma URL): se quita para que «Atrás» funcione a la primera.
            if (marcada && !saliendoRef.current && !liberada) window.history.back();
            return undefined;
        }
        if (!marcada) window.history.pushState({ ...(window.history.state as object | null), [MARCA_HISTORIAL]: true }, "", window.location.href);
        const alVolver = () => {
            if (activaRef.current && !liberada) setPendiente(ATRAS);
        };
        window.addEventListener("popstate", alVolver);
        return () => window.removeEventListener("popstate", alVolver);
    }, [activa]);

    const salir = useCallback(
        (ruta: string) => {
            const segura = rutaInterna(ruta, window.location.href) ?? "/";
            if (activaRef.current) setPendiente(segura);
            else ir(segura);
        },
        [ir],
    );
    const seguir = useCallback(() => {
        if (pendiente === ATRAS) window.history.pushState({ ...(window.history.state as object | null), [MARCA_HISTORIAL]: true }, "", window.location.href);
        setPendiente(null);
    }, [pendiente]);
    const confirmar = useCallback(() => {
        const destino = pendiente;
        setPendiente(null);
        activaRef.current = false;
        saliendoRef.current = true;
        if (destino === ATRAS) window.history.back();
        else if (destino) ir(destino);
    }, [pendiente, ir]);
    return { pendiente, salir, confirmar, seguir };
}

const ATRAS = "\u0000atras";

// --- Barra de guardar -------------------------------------------------------------------------

export type PropsBarraGuardar = {
    textoGuardar?: string;
    textoEnviando?: string;
    textoCancelar?: string;
    enviando?: boolean;
    /** Selecciones obligatorias que faltan: deshabilitan «Guardar» y se explican al lado. */
    faltan?: readonly string[];
    motivo?: string;
    alCancelar?: () => void;
    /** «Cancelar» (o «Descartar») deshabilitado, p. ej. sin cambios que descartar. */
    cancelarDeshabilitado?: boolean;
    /** `id` del `<form>` si la barra queda fuera de él. */
    form?: string;
    /** Línea a la izquierda de los botones («Al guardar, Iris prueba la conexión con Meta.»). */
    nota?: ReactNode;
    className?: string;
};

/**
 * Barra fija al pie del formulario con «Cancelar» y «Guardar», siempre visible al desplazarse.
 * En vidrio (capa funcional) y con el margen del área segura del teléfono.
 */
export function BarraGuardar({
    textoGuardar = "Guardar",
    textoEnviando = "Guardando…",
    textoCancelar = "Cancelar",
    enviando = false,
    faltan = [],
    motivo,
    alCancelar,
    cancelarDeshabilitado = false,
    form,
    nota,
    className,
}: PropsBarraGuardar) {
    return (
        <div
            data-slot="barra-guardar"
            className={cn(
                "glass-material sticky bottom-0 z-20 mt-2 flex min-w-0 flex-col-reverse gap-2 rounded-t-[var(--hx-radius-card)] border-t px-4 pt-3",
                "pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-end",
                className,
            )}
        >
            {alCancelar ? (
                <Boton variante="contorno" onClick={alCancelar} disabled={enviando || cancelarDeshabilitado}>
                    {textoCancelar}
                </Boton>
            ) : null}
            <BotonEnviar enviando={enviando} textoEnviando={textoEnviando} faltan={faltan} {...(motivo ? { motivo } : {})} {...(form ? { form } : {})}>
                {textoGuardar}
            </BotonEnviar>
            {/* Arriba de los botones en el teléfono (columna invertida); a la izquierda en escritorio. */}
            {nota ? (
                <p data-slot="nota-barra" className="min-w-0 text-sm text-muted-foreground sm:order-first sm:mr-auto">
                    {nota}
                </p>
            ) : null}
        </div>
    );
}

// --- Página de formulario ---------------------------------------------------------------------

// --- Ancho del contenido ---------------------------------------------------------------------

/**
 * Ancho del contenido de una pantalla (Argos): `formulario` (formularios y asistentes, angostos y
 * centrados, ~720 px), `lectura` (texto y ajustes, ~960 px) o `completo` (listas, tablas, mapas,
 * bandeja y tableros, a lo ancho).
 */
export type AnchoContenido = "formulario" | "lectura" | "completo";

/** Clases del ancho del contenido (centrado salvo `completo`). */
export function clasesAncho(ancho: AnchoContenido): string {
    if (ancho === "formulario") return "mx-auto w-full max-w-[var(--iris-ancho-formulario)]";
    if (ancho === "lectura") return "mx-auto w-full max-w-[var(--iris-ancho-lectura)]";
    return "w-full";
}

export type PropsContenidoPagina = {
    /** `completo` por omisión (como hasta ahora: el contenido ocupa el área de trabajo). */
    ancho?: AnchoContenido;
    children: ReactNode;
    className?: string;
};

/** Contenedor del área de trabajo con su ancho (`ancho="formulario" | "lectura" | "completo"`). */
export function ContenidoPagina({ ancho = "completo", children, className }: PropsContenidoPagina) {
    return (
        <div data-slot="contenido-pagina" data-ancho={ancho} className={cn("grid min-w-0 gap-4 [&>*]:min-w-0", clasesAncho(ancho), className)}>
            {children}
        </div>
    );
}

/** Dentro de `FormularioPagina` las secciones comparten una tarjeta, separadas por una línea. */
const ContextoSeccionesEnTarjeta = createContext(false);

export type PropsSeccionFormulario = {
    titulo: ReactNode;
    descripcion?: ReactNode;
    children: ReactNode;
    className?: string;
};

/**
 * Sección del formulario: título y una frase de ayuda («Plan y precio: lo que se cobra cada mes»)
 * y sus campos (Argos, tablero Formularios). Dentro de `FormularioPagina` las secciones van en una
 * sola tarjeta, separadas por una línea (un solo nivel de tarjeta); suelta, es su propia tarjeta.
 */
export function SeccionFormulario({ titulo, descripcion, children, className }: PropsSeccionFormulario) {
    const enTarjeta = use(ContextoSeccionesEnTarjeta);
    return (
        <section
            data-slot="seccion-formulario"
            className={cn("grid min-w-0 gap-4 [&>*]:min-w-0", enTarjeta ? "px-4 py-5 sm:px-6" : "surface-card p-4 sm:p-5", className)}
        >
            <div className="grid gap-1">
                <h2 className="text-[0.9375rem] font-semibold tracking-[-0.01em]">{titulo}</h2>
                {descripcion ? <p className="text-sm text-muted-foreground">{descripcion}</p> : null}
            </div>
            {children}
        </section>
    );
}

export type PropsFormularioPagina = {
    titulo: ReactNode;
    descripcion?: ReactNode;
    /** A la derecha del título (p. ej. el interruptor que enciende lo que la pantalla configura). */
    accionTitulo?: ReactNode;
    /** Migas propias; sin ellas, las pone el layout (p. ej. las del panel, que salen de la ruta). */
    migas?: readonly Miga[];
    /** `onSubmit` del `<form>` (p. ej. `form.handleSubmit(guardar)`). */
    alEnviar: FormEventHandler<HTMLFormElement>;
    /** Props de la barra de guardar; «Cancelar» vuelve a `volverA` (preguntando si hay cambios). */
    barra?: Omit<PropsBarraGuardar, "alCancelar" | "form">;
    /** A dónde lleva «Cancelar» (normalmente la miga anterior). */
    volverA?: string;
    /**
     * Pie «Descartar / Guardar» (ajustes que se editan en su lugar): «Descartar» vuelve el formulario
     * a lo guardado sin salir de la pantalla, en vez de «Cancelar» que sale. Sin cambios, deshabilitado.
     */
    alDescartar?: () => void;
    /** Navegación del cliente (`router.push`). */
    navegar?: (ruta: string) => void;
    /** Cambios sin guardar conocidos por la página (se suman a los de `useCambiosSinGuardar`). */
    sucio?: boolean;
    /** Error general del envío (p. ej. `ErrorFormulario`), arriba de las secciones. */
    error?: ReactNode;
    /** Lo que va después del formulario y fuera de él (p. ej. un diálogo con su propio envío). */
    despues?: ReactNode;
    /**
     * Ancho de la pantalla. Sin él, el de siempre (768 px); `formulario` es el de Argos (~720 px).
     * Las pantallas se pasan en la fase 2.
     */
    ancho?: AnchoContenido;
    /**
     * Estilo de Argos (tablero Formularios): las `SeccionFormulario` en una sola tarjeta separadas por
     * una línea y la marca «Cambios sin guardar» junto al título. Por omisión `false`: la pantalla se
     * ve como siempre (cada sección es su propia tarjeta). Solo en pantallas ya migradas y revisadas
     * (fase 2), cuyos hijos sean todos `SeccionFormulario`.
     */
    tarjetaUnica?: boolean;
    /**
     * La pantalla va dentro de una ficha que ya dice qué es (franja con nombre, número y estado): el
     * título queda solo para los lectores de pantalla (un `h1` oculto que sigue nombrando al
     * formulario) y no se renderiza nada más del encabezado: ni el «?» (va en la franja), ni la marca
     * de cambios, ni la descripción ni `accionTitulo`. Por omisión `false`: nada cambia.
     */
    tituloOculto?: boolean;
    "data-testid"?: string;
    children: ReactNode;
    className?: string;
};

/**
 * Pantalla de formulario: migas, título, secciones y la barra de guardar fija al pie. Nunca se
 * abre encima de otro formulario: tiene su propia URL y «Atrás» vuelve a donde estabas. Si sales
 * con cambios sin guardar, pregunta antes de descartarlos.
 */
export function FormularioPagina({
    titulo,
    descripcion,
    accionTitulo,
    migas,
    alEnviar,
    barra,
    volverA,
    alDescartar,
    navegar,
    sucio = false,
    error,
    despues,
    ancho,
    tarjetaUnica = false,
    tituloOculto = false,
    children,
    className,
    "data-testid": testId,
}: PropsFormularioPagina) {
    const registro = useRegistroCambios();
    // También mientras se envía: si el envío falla (validación o servidor) los cambios siguen ahí, y
    // soltar la protección a medio envío movía el historial («Atrás» propio) y luego preguntaba solo.
    const hayCambios = sucio || registro.sucio;
    const proteccion = useProteccionSalida(hayCambios, navegar);
    const destinoCancelar = volverA ?? migas?.at(-2)?.href;
    const idTitulo = useId();
    const idDescripcion = useId();
    return (
        <ProveedorCambios valor={registro.contexto}>
            <div
                data-slot="formulario-pagina"
                data-testid={testId}
                data-ancho={ancho}
                className={cn("grid min-w-0 gap-4 [&>*]:min-w-0", ancho ? clasesAncho(ancho) : "mx-auto w-full max-w-3xl", className)}
            >
                <header className="grid gap-2">
                    {migas ? <Migas migas={migas} /> : null}
                    {tituloOculto ? (
                        // Solo el h1, para lectores (nombra al formulario): ni el «?», ni la marca, ni la descripción ni la acción.
                        <h1 id={idTitulo} className="sr-only">
                            {titulo}
                        </h1>
                    ) : (
                        <div className="flex min-w-0 items-center gap-3">
                            <div className="grid min-w-0 flex-1 gap-1">
                                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                                    <h1 id={idTitulo} className="min-w-0 max-w-full text-xl break-words font-semibold tracking-[-0.015em] sm:text-2xl">
                                        {titulo}
                                    </h1>
                                    <BotonManualPantalla />
                                    {/* Argos: la marca «Cambios sin guardar» junto al título mientras los hay. */}
                                    {tarjetaUnica && hayCambios ? <InsigniaEstado tono="warning" texto="Cambios sin guardar" icono={CircleDot} className="sm:ml-1.5" /> : null}
                                </div>
                                {descripcion ? (
                                    <p id={idDescripcion} className="text-sm text-muted-foreground">
                                        {descripcion}
                                    </p>
                                ) : null}
                            </div>
                            {accionTitulo ? <div className="shrink-0">{accionTitulo}</div> : null}
                        </div>
                    )}
                </header>
                {/* El formulario se nombra con el título: `getByRole("form", { name: "Nueva orden" })`. */}
                <form
                    noValidate
                    onSubmit={alEnviar}
                    aria-labelledby={idTitulo}
                    aria-describedby={descripcion && !tituloOculto ? idDescripcion : undefined}
                    className="grid min-w-0 gap-4 [&>*]:min-w-0"
                >
                    {error}
                    {tarjetaUnica ? (
                        // Las secciones, en una sola tarjeta y separadas por una línea (Argos, tablero Formularios).
                        <ContextoSeccionesEnTarjeta value>
                            <div data-slot="secciones-formulario" className="surface-card grid min-w-0 divide-y divide-separador [&>*]:min-w-0">
                                {children}
                            </div>
                        </ContextoSeccionesEnTarjeta>
                    ) : (
                        children
                    )}
                    <BarraGuardar
                        {...barra}
                        {...(alDescartar
                            ? { alCancelar: alDescartar, textoCancelar: "Descartar", cancelarDeshabilitado: !hayCambios }
                            : destinoCancelar
                              ? { alCancelar: () => proteccion.salir(destinoCancelar) }
                              : {})}
                    />
                </form>
                {despues}
            </div>
            <DialogoConfirmar
                open={proteccion.pendiente !== null}
                onOpenChange={(abierto) => !abierto && proteccion.seguir()}
                titulo="¿Descartar los cambios?"
                descripcion="Hay cambios sin guardar en este formulario. Si sales ahora, se pierden."
                textoCancelar="Seguir editando"
                textoConfirmar="Descartar cambios"
                peligro
                alConfirmar={() => {
                    registro.olvidar();
                    proteccion.confirmar();
                }}
            />
        </ProveedorCambios>
    );
}
