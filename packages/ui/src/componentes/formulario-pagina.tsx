"use client";

import { CircleDot } from "lucide-react";
import { createContext, use, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEventHandler, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { cn } from "../utilidades";
import { BotonManualPantalla } from "./boton-manual";
import { Boton } from "./boton";
import { BotonEnviar, DialogoConfirmar, ProveedorCambios, useRegistroCambios } from "./formulario-modal";
import { InsigniaEstado } from "./insignia-estado";
import { DURACION_DESCARTADO_MS, useCambiosPendientes, useHayIslaDinamica, useIslaDinamica, type CambiosIsla } from "./isla-dinamica";
import { Migas, type Miga } from "./migas";
import { avisar } from "./aviso-emergente";
import { aplicarValores, avisosSinRestaurar, leerValores } from "./valores-formulario";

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

/** ¿Se soltó la protección (se guardó y se va a navegar)? */
export function proteccionLiberada(): boolean {
    return liberada;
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
    /** Sale a `ruta` sin preguntar (se descartaron los cambios a propósito). */
    salirSinPreguntar: (ruta: string) => void;
};

/**
 * Protege una pantalla con cambios sin guardar: enlaces de la app, «Atrás» del navegador (con una
 * entrada propia en el historial mientras haya cambios) y recargar o cerrar (`beforeunload`).
 * `navegar` es la navegación del cliente (`router.push`); sin ella, `location.assign`. Con
 * `alBloquear` no pregunta: no sale y avisa (la isla dinámica se sacude); sin él, deja el destino en
 * `pendiente` para un diálogo de confirmación.
 */
export function useProteccionSalida(activa: boolean, navegar?: (ruta: string) => void, alBloquear?: () => void): ProteccionSalida {
    const bloquearRef = useRef(alBloquear);
    useEffect(() => {
        bloquearRef.current = alBloquear;
    }, [alBloquear]);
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
            if (bloquearRef.current) bloquearRef.current();
            else setPendiente(ruta);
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
            if (!activaRef.current || liberada) return;
            if (bloquearRef.current) {
                // No sale: vuelve a poner la entrada propia y avisa.
                window.history.pushState({ ...(window.history.state as object | null), [MARCA_HISTORIAL]: true }, "", window.location.href);
                bloquearRef.current();
            } else setPendiente(ATRAS);
        };
        window.addEventListener("popstate", alVolver);
        return () => window.removeEventListener("popstate", alVolver);
    }, [activa]);

    const salir = useCallback(
        (ruta: string) => {
            const segura = rutaInterna(ruta, window.location.href) ?? "/";
            if (!activaRef.current) ir(segura);
            else if (bloquearRef.current) bloquearRef.current();
            else setPendiente(segura);
        },
        [ir],
    );
    const salirSinPreguntar = useCallback(
        (ruta: string) => {
            activaRef.current = false;
            saliendoRef.current = true;
            ir(rutaInterna(ruta, window.location.href) ?? "/");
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
    return { pendiente, salir, confirmar, seguir, salirSinPreguntar };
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
            data-avisos-evitar=""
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
    /**
     * Error general del envío (p. ej. `ErrorFormulario`), arriba de las secciones. Solo errores: la
     * isla dinámica lee de aquí su mensaje, así que lo informativo va en `estado`.
     */
    error?: ReactNode;
    /**
     * Lo informativo de la pantalla (un resumen de estado, un aviso que no es un error), entre el
     * título y el formulario. No lo lee la isla dinámica.
     */
    estado?: ReactNode;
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

/** Teclas que no cambian nada (moverse, salir): no cuentan como tocar el formulario. */
const TECLAS_NEUTRAS = new Set(["Tab", "Shift", "Control", "Alt", "Meta", "Escape", "CapsLock", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/** Controles que, al tocarlos con el puntero, pueden cambiar algo. */
const CONTROLES = 'input, textarea, select, button, label, [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="option"], [role="spinbutton"], [role="slider"], [role="gridcell"]';

/**
 * ¿La persona tocó el formulario? Solo cuenta lo que ella hace (escribir, elegir, marcar): lo que la
 * pantalla ajusta sola al cargar (valores por defecto, `reset` tras leer) no. Abrir y salir sin
 * tocar nada nunca cuenta como cambios.
 */
export function esToque(evento: { type: string; target: EventTarget | null; key?: string }): boolean {
    if (evento.type === "input" || evento.type === "change") return true;
    if (evento.type === "keydown") return !TECLAS_NEUTRAS.has(evento.key ?? "");
    if (evento.type === "pointerdown") return Boolean((evento.target as Element | null)?.closest?.(CONTROLES));
    return false;
}

/** El mensaje del error del envío que la pantalla muestra arriba (el `detail` de la API). */
function useTextoError(ref: RefObject<HTMLDivElement | null>): string {
    const suscribir = useCallback(
        (avisar: () => void) => {
            const nodo = ref.current;
            if (!nodo || typeof MutationObserver === "undefined") return () => undefined;
            const observador = new MutationObserver(avisar);
            observador.observe(nodo, { childList: true, subtree: true, characterData: true });
            return () => observador.disconnect();
        },
        [ref],
    );
    return useSyncExternalStore(
        suscribir,
        () => {
            const nodo = ref.current;
            if (!nodo) return "";
            // El `detail` de un `ErrorFormulario`; si no, el título del aviso de error de la pantalla. Los
            // avisos que no son de error (p. ej. «Hoy los correos salen por…») no cuentan como error.
            // Si el título es el genérico («No se pudo guardar»), dice más el texto (el `detail` de la API).
            const limpio = (n: Element | null) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
            const aviso = nodo.querySelector('[data-tono="error"]') ?? nodo.querySelector('[role="alert"]');
            const titulo = limpio(aviso?.querySelector(".alert__title") ?? null);
            const detalle = limpio(aviso?.querySelector('[data-slot="alert-description"]') ?? null);
            const formulario = nodo.querySelector('[data-slot="error-formulario"] p');
            const texto = formulario
                ? limpio(formulario)
                : aviso
                  ? /^No se pudo/.test(titulo) && detalle
                      ? detalle
                      : titulo || detalle
                  : nodo.querySelector('[data-slot="aviso"]')
                    ? ""
                    : limpio(nodo);
            return texto.length > 160 ? `${texto.slice(0, 157)}…` : texto;
        },
        () => "",
    );
}

/**
 * Pantalla de formulario: migas, título y secciones. Nunca se abre encima de otro formulario: tiene
 * su propia URL y «Atrás» vuelve a donde estabas.
 *
 * **En el panel (con `ProveedorIslaDinamica`)** no hay barra fija al pie: cuando la persona cambia
 * algo, la isla dinámica muestra «Cambios sin guardar» con «Descartar» y «Guardar» (o el texto de
 * `barra.textoGuardar`); al enviar, «Guardando…»; al terminar, «Guardado» 2 s; si falla, el mensaje
 * del error con «Reintentar» y los cambios se conservan. Salir con cambios no sale: la isla se sacude
 * y dice «Tienes cambios sin guardar». **Fuera del panel**, la barra fija al pie y, al salir con
 * cambios, la pregunta de siempre.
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
    estado,
    despues,
    ancho,
    tarjetaUnica = false,
    tituloOculto = false,
    children,
    className,
    "data-testid": testId,
}: PropsFormularioPagina) {
    const registro = useRegistroCambios();
    const conIsla = useHayIslaDinamica();
    const isla = useIslaDinamica();
    // Solo cuenta lo que la persona tocó (lo que la pantalla ajusta sola al cargar, no).
    const [tocado, setTocado] = useState(false);
    const marcarToque = (evento: SyntheticEvent) => {
        if (!tocado && esToque({ type: evento.type, target: evento.target, ...("key" in evento && typeof evento.key === "string" ? { key: evento.key } : {}) })) setTocado(true);
    };
    // También mientras se envía: si el envío falla (validación o servidor) los cambios siguen ahí, y
    // soltar la protección a medio envío movía el historial («Atrás» propio) y luego preguntaba solo.
    const hayCambios = (sucio || registro.sucio) && tocado;
    const enviando = barra?.enviando ?? false;
    const proteccion = useProteccionSalida(hayCambios, navegar, conIsla ? isla.sacudir : undefined);
    const destinoCancelar = volverA ?? migas?.at(-2)?.href;
    const idTitulo = useId();
    const idDescripcion = useId();
    const idFormulario = useId();

    // El error del envío: lo que la pantalla muestra arriba, también en la isla (hasta cerrarlo).
    const refError = useRef<HTMLDivElement>(null);
    const textoError = useTextoError(refError);
    const [errorCerrado, setErrorCerrado] = useState<string | null>(null);
    const errorIsla = error && textoError && errorCerrado !== textoError ? textoError : null;

    // «Guardado»: al terminar de enviar sin cambios pendientes, o al irse tras guardar (solo si se
    // soltó la protección: irse a medio envío no es haber guardado).
    const enviandoAntes = useRef(false);
    const cambiosRef = useRef(hayCambios);
    useEffect(() => {
        cambiosRef.current = hayCambios;
    }, [hayCambios]);
    useEffect(() => {
        if (enviandoAntes.current && !enviando && !cambiosRef.current && conIsla) isla.mostrarGuardado();
        enviandoAntes.current = enviando;
    }, [enviando, conIsla, isla]);
    useEffect(
        () => () => {
            if (conIsla && proteccionLiberada()) isla.mostrarGuardado();
        },
        [conIsla, isla],
    );

    const { olvidar } = registro;
    const { salirSinPreguntar } = proteccion;
    // «Descartar» tiene vuelta atrás: «Descartado · Deshacer» 5 s, con lo escrito en memoria. Al
    // deshacer se vuelve al formulario (si se salió) y se ponen los valores otra vez.
    const descartar = useCallback(() => {
        setErrorCerrado(null);
        const form = document.getElementById(idFormulario);
        const valores = conIsla && form instanceof HTMLFormElement ? leerValores(form) : [];
        const sinVolver = conIsla && form instanceof HTMLFormElement ? avisosSinRestaurar(form) : [];
        const avisarSinVolver = () => {
            for (const titulo of sinVolver) avisar({ tono: "warning", titulo });
        };
        const ruta = `${window.location.pathname}${window.location.search}`;
        const aviso = (deshacer: () => void) => {
            if (valores.length > 0) isla.mostrarGuardado({ texto: "Descartado", icono: "descartado", duracion: DURACION_DESCARTADO_MS, deshacer });
        };
        if (alDescartar) {
            alDescartar();
            aviso(() => {
                if (form instanceof HTMLFormElement && form.isConnected) {
                    aplicarValores(form, valores);
                    avisarSinVolver();
                } else if (navegar) {
                    // Se guarda solo si de verdad se va al formulario.
                    isla.pedirRestauracion({ ruta, valores });
                    navegar(ruta);
                    avisarSinVolver();
                }
            });
            return;
        }
        olvidar();
        if (navegar)
            aviso(() => {
                isla.pedirRestauracion({ ruta, valores });
                navegar(ruta);
                avisarSinVolver();
            });
        if (destinoCancelar) salirSinPreguntar(destinoCancelar);
        else window.history.back();
    }, [alDescartar, olvidar, destinoCancelar, salirSinPreguntar, idFormulario, conIsla, isla, navegar]);

    // Al volver con «Deshacer», los valores descartados vuelven al formulario (cuenta como tocado).
    const { tomarRestauracion } = isla;
    useEffect(() => {
        if (!conIsla) return undefined;
        const r = tomarRestauracion(`${window.location.pathname}${window.location.search}`);
        if (!r) return undefined;
        let vueltas = 0;
        let espera = 0;
        // Algunos controles llegan después (listas que se leen): se reintenta unas veces.
        const poner = () => {
            const form = document.getElementById(idFormulario);
            if (form instanceof HTMLFormElement) aplicarValores(form, r.valores);
            vueltas += 1;
            if (vueltas < 4) espera = window.setTimeout(poner, 250);
        };
        espera = window.setTimeout(poner, 0);
        return () => window.clearTimeout(espera);
    }, [conIsla, tomarRestauracion, idFormulario]);
    const cerrarError = useCallback(() => setErrorCerrado(textoError), [textoError]);

    const textoGuardar = barra?.textoGuardar;
    const textoEnviando = barra?.textoEnviando;
    const faltan = barra?.faltan;
    const motivo = barra?.motivo;
    const valorIsla = useMemo<CambiosIsla | null>(
        () =>
            conIsla && (hayCambios || (tocado && enviando))
                ? { enviando, formulario: idFormulario, alDescartar: descartar, textoGuardar, textoEnviando, faltan, motivo, error: errorIsla, alCerrarError: cerrarError }
                : null,
        [conIsla, hayCambios, tocado, enviando, idFormulario, descartar, textoGuardar, textoEnviando, faltan, motivo, errorIsla, cerrarError],
    );
    useCambiosPendientes(valorIsla);

    return (
        <ProveedorCambios valor={registro.contexto}>
            <div
                data-slot="formulario-pagina"
                data-isla={conIsla || undefined}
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
                                    {/* Fuera del panel (sin isla), la marca «Cambios sin guardar» junto al título mientras los hay. */}
                                    {tarjetaUnica && hayCambios && !conIsla ? <InsigniaEstado tono="warning" texto="Cambios sin guardar" icono={CircleDot} className="sm:ml-1.5" /> : null}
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
                {estado}
                {/* El formulario se nombra con el título: `getByRole("form", { name: "Nueva orden" })`. */}
                <form
                    id={idFormulario}
                    noValidate
                    onSubmit={(evento) => {
                        // Un error que se repite vuelve a verse en la isla aunque se hubiera cerrado.
                        setErrorCerrado(null);
                        alEnviar(evento);
                    }}
                    onInputCapture={marcarToque}
                    onChangeCapture={marcarToque}
                    onKeyDownCapture={marcarToque}
                    onPointerDownCapture={marcarToque}
                    aria-labelledby={idTitulo}
                    aria-describedby={descripcion && !tituloOculto ? idDescripcion : undefined}
                    className="grid min-w-0 gap-4 [&>*]:min-w-0"
                >
                    {/* Siempre montado (vacío sin error): la isla lee de aquí el mensaje del error. */}
                    <div ref={refError} className="contents">
                        {error}
                    </div>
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
                    {conIsla ? (
                        <>
                            {/* Por qué no se puede guardar (p. ej. sin permiso): sin cambios no hay isla que lo diga. */}
                            {barra?.motivo && (barra.faltan?.length ?? 0) > 0 && !hayCambios ? (
                                <p data-slot="motivo-barra" className="min-w-0 text-sm text-muted-foreground">
                                    {barra.motivo}
                                </p>
                            ) : null}
                            {barra?.nota ? (
                                <p data-slot="nota-barra" className="min-w-0 text-sm text-muted-foreground">
                                    {barra.nota}
                                </p>
                            ) : null}
                        </>
                    ) : (
                        <BarraGuardar
                            {...barra}
                            {...(alDescartar
                                ? { alCancelar: alDescartar, textoCancelar: "Descartar", cancelarDeshabilitado: !hayCambios }
                                : destinoCancelar
                                  ? { alCancelar: () => proteccion.salir(destinoCancelar) }
                                  : {})}
                        />
                    )}
                </form>
                {despues}
            </div>
            {conIsla ? null : (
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
            )}
        </ProveedorCambios>
    );
}
