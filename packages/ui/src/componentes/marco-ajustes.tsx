"use client";

import { CircleDot, SearchX, type LucideIcon } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-aria-components";
import { coincideBusqueda, cn, normalizarBusqueda } from "../utilidades";
import { BotonManualPantalla } from "./boton-manual";
import { Boton } from "./boton";
import { CampoBusqueda } from "./campo-busqueda";

/*
 * Ajustes con un solo catálogo y un marco (Argos `ConfiguracionMarco`, fase 2 del rediseño):
 *
 * - `ListaAjustes`: la lista agrupada de todas las pantallas de Ajustes con **un solo buscador**
 *   (sin tildes ni mayúsculas; busca en el nombre, la frase, el grupo y las palabras clave; flechas,
 *   Enter abre el primero y Esc borra). Es la isla de la izquierda en escritorio y el índice a
 *   pantalla completa en el teléfono: el mismo componente.
 * - `MarcoAjustes`: la lista a la izquierda (isla fija con su propio scroll) y la pantalla a la
 *   derecha. En el teléfono (menos de 1024 px) se ve una u otra: la lista en el índice y la pantalla
 *   en las demás (con «‹ Ajustes» en las migas).
 * - `PantallaAjustes`: la cabecera de cada pantalla (título con su «?», el grupo bajo el título en el
 *   teléfono, la frase, las pastillas de empresa cuando la pantalla es por empresa y sus acciones) y
 *   el contenido en una sola tarjeta.
 */

export type EntradaListaAjustes = {
    id: string;
    href: string;
    titulo: string;
    descripcion?: string;
    icono: LucideIcon;
    /** Otras palabras con que se busca. */
    palabras?: readonly string[];
    /**
     * Algo que pide atención (solo si se pudo leer de la API): un punto discreto junto al nombre y
     * este texto para lectores de pantalla y en el globo («Faltan datos legales»).
     */
    atencion?: string;
};

export type GrupoListaAjustes = { id: string; titulo: string; entradas: readonly EntradaListaAjustes[] };

export type PropsListaAjustes = {
    grupos: readonly GrupoListaAjustes[];
    /** `id` de la pantalla abierta (`aria-current="page"`). */
    actual?: string | undefined;
    /** Nombre del landmark de navegación. */
    etiqueta?: string;
    /** Al elegir una pantalla (p. ej. para cerrar algo). La navegación la hace el enlace. */
    alElegir?: (entrada: EntradaListaAjustes) => void;
    className?: string;
};

/** Grupos filtrados por lo escrito, en lista plana con su grupo. */
export function filtrarListaAjustes(grupos: readonly GrupoListaAjustes[], escrito: string): { entrada: EntradaListaAjustes; grupo: string }[] {
    return grupos.flatMap((g) =>
        g.entradas.filter((e) => coincideBusqueda([e.titulo, e.descripcion, g.titulo, ...(e.palabras ?? [])], escrito)).map((entrada) => ({ entrada, grupo: g.titulo })),
    );
}

function FilaAjuste({ entrada, grupo, actual, alElegir }: { entrada: EntradaListaAjustes; grupo?: string; actual: boolean; alElegir?: ((e: EntradaListaAjustes) => void) | undefined }) {
    const Icono = entrada.icono;
    return (
        <Link
            href={entrada.href}
            data-slot="entrada-ajustes"
            data-id={entrada.id}
            aria-current={actual ? "page" : undefined}
            onPress={() => alElegir?.(entrada)}
            className={cn(
                "flex min-h-11 min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm outline-none",
                "hover:bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
                actual ? "bg-primario-suave font-semibold text-primario-texto" : "text-foreground",
            )}
        >
            <Icono aria-hidden className={cn("size-[1.125rem] shrink-0", actual ? "text-primario-texto" : "text-[var(--iris-texto-apagado)]")} />
            <span className="grid min-w-0 flex-1">
                <span className="truncate">{entrada.titulo}</span>
                {grupo ? <span className="truncate text-xs font-normal text-[var(--iris-texto-apagado)]">{grupo}</span> : null}
            </span>
            {entrada.atencion ? (
                <span data-slot="atencion-ajustes" title={entrada.atencion} className="flex shrink-0 items-center">
                    <CircleDot aria-hidden className="size-3.5 text-warning" />
                    <span className="sr-only">{entrada.atencion}</span>
                </span>
            ) : null}
        </Link>
    );
}

/**
 * La lista de Ajustes: agrupada (título del grupo en versalitas) y con un solo buscador arriba. Al
 * escribir, la lista pasa a ser plana con el grupo de cada pantalla; sin resultados, «Nada coincide
 * con «…»» y «Borrar búsqueda». Enter abre el primero; ↓ y ↑ recorren los resultados; Esc borra.
 */
export function ListaAjustes({ grupos, actual, etiqueta = "Ajustes", alElegir, className }: PropsListaAjustes) {
    const [texto, setTexto] = useState("");
    const ref = useRef<HTMLDivElement>(null);
    const buscando = normalizarBusqueda(texto) !== "";
    const resultados = buscando ? filtrarListaAjustes(grupos, texto) : [];
    const idResultados = useId();

    const enlaces = () => Array.from(ref.current?.querySelectorAll<HTMLAnchorElement>('[data-slot="entrada-ajustes"]') ?? []);
    const alTeclaCampo = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Enter" && buscando) {
            e.preventDefault();
            enlaces()[0]?.click();
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            enlaces()[0]?.focus();
        }
    };
    const alTeclaLista = (e: KeyboardEvent<HTMLDivElement>) => {
        // Esc solo borra una búsqueda escrita; sin búsqueda sigue su camino (p. ej. cerrar lo de encima).
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && !(e.key === "Escape" && buscando)) return;
        const todos = enlaces();
        const i = todos.findIndex((a) => a === document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        if (e.key === "Escape") {
            setTexto("");
            ref.current?.querySelector<HTMLInputElement>("input")?.focus();
            return;
        }
        if (e.key === "ArrowUp" && i === 0) {
            ref.current?.querySelector<HTMLInputElement>("input")?.focus();
            return;
        }
        todos[e.key === "ArrowDown" ? Math.min(i + 1, todos.length - 1) : i - 1]?.focus();
    };

    return (
        <div ref={ref} data-slot="lista-ajustes" className={cn("grid min-w-0 content-start gap-3", className)}>
            {/* El campo controla los resultados (`aria-controls` en el `<input>`). */}
            <div onKeyDown={alTeclaCampo}>
                <CampoBusqueda
                    etiqueta="Buscar en Ajustes"
                    etiquetaVisible={false}
                    valor={texto}
                    alCambiar={setTexto}
                    placeholder="Buscar: roles, WhatsApp, correo…"
                    controla={idResultados}
                />
            </div>
            <nav aria-label={etiqueta} id={idResultados} onKeyDown={alTeclaLista} className="grid min-w-0 gap-2">
                {buscando ? (
                    resultados.length > 0 ? (
                        <ul aria-label="Resultados" className="grid gap-0.5">
                            {resultados.map(({ entrada, grupo }) => (
                                <li key={entrada.id}>
                                    <FilaAjuste entrada={entrada} grupo={grupo} actual={entrada.id === actual} alElegir={alElegir} />
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <div data-slot="sin-resultados-ajustes" className="grid justify-items-center gap-2 px-2 py-8 text-center">
                            <SearchX aria-hidden className="size-6 text-muted-foreground" />
                            <p className="text-sm break-words text-muted-foreground" role="status">
                                Nada coincide con «{texto.trim()}»
                            </p>
                            <Boton variante="contorno" tamano="sm" onClick={() => setTexto("")}>
                                Borrar búsqueda
                            </Boton>
                        </div>
                    )
                ) : (
                    grupos.map((g) => <GrupoAjustes key={g.id} grupo={g} actual={actual} alElegir={alElegir} />)
                )}
            </nav>
        </div>
    );
}

function GrupoAjustes({ grupo, actual, alElegir }: { grupo: GrupoListaAjustes; actual?: string | undefined; alElegir?: ((e: EntradaListaAjustes) => void) | undefined }) {
    const id = useId();
    return (
        <section aria-labelledby={id} data-slot="grupo-ajustes" className="grid gap-0.5">
            <h2 id={id} className="px-2.5 pt-1.5 pb-0.5 text-[0.6875rem] font-bold tracking-[0.06em] text-[var(--iris-texto-apagado)] uppercase">
                {grupo.titulo}
            </h2>
            <ul aria-labelledby={id} className="grid gap-0.5">
                {grupo.entradas.map((e) => (
                    <li key={e.id}>
                        <FilaAjuste entrada={e} actual={e.id === actual} alElegir={alElegir} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

export type PropsMarcoAjustes = {
    /** La `ListaAjustes`. */
    lista: ReactNode;
    /**
     * Es el índice de Ajustes: en el teléfono se ve la lista a pantalla completa, debajo de lo que
     * traiga la página (su título). En las demás rutas, en el teléfono se ve solo la pantalla.
     */
    indice?: boolean;
    children?: ReactNode;
    className?: string;
};

/**
 * Marco de Ajustes: la lista agrupada en su isla a la izquierda (fija, con su propio scroll) y la
 * pantalla a la derecha. Desde 1024 px se ven las dos; en el teléfono, la lista en el índice y la
 * pantalla en las demás.
 */
export function MarcoAjustes({ lista, indice = false, children, className }: PropsMarcoAjustes) {
    return (
        <div data-slot="marco-ajustes" data-indice={indice || undefined} className={cn("grid min-w-0 gap-4 lg:grid-cols-[16.5rem_minmax(0,1fr)] lg:items-start", className)}>
            <aside
                aria-label="Lista de ajustes"
                data-slot="isla-ajustes"
                className={cn(
                    "min-w-0 rounded-[var(--iris-radio-isla)] border border-border bg-[var(--iris-tarjeta)] p-2.5 shadow-[var(--iris-sombra-flotante)]",
                    "lg:sticky lg:top-0 lg:max-h-[calc(100dvh-7.5rem)] lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:thin]",
                    !indice && "max-lg:hidden",
                )}
            >
                {lista}
            </aside>
            <div data-slot="pantalla-marco-ajustes" className={cn("grid min-w-0 content-start gap-4 [&>*]:min-w-0", indice && "max-lg:order-first")}>
                {children}
            </div>
        </div>
    );
}

export type PropsPantallaAjustes = {
    titulo: string;
    /** Una frase: para qué sirve. */
    descripcion?: ReactNode;
    /** Grupo de la pantalla: en el teléfono va bajo el título (en escritorio está en las migas). */
    grupo?: string;
    /** Pastillas de empresa: solo en las pantallas por empresa. */
    empresas?: ReactNode;
    /** Acciones de la pantalla, a la derecha del título (la principal, una sola). */
    acciones?: ReactNode;
    /** Avisos entre la cabecera y la tarjeta (orden fijo: encabezado › avisos › contenido). */
    avisos?: ReactNode;
    /** Sin la tarjeta: la pantalla trae la suya (p. ej. `FormularioPagina` o una `ListaFilas`). */
    sinTarjeta?: boolean;
    // Sin pie «Descartar / Guardar» propio: cada pantalla usa el de su formulario (FormularioPagina),
    // que pasará a la isla dinámica de cambios sin guardar.
    children?: ReactNode;
    className?: string;
    "data-testid"?: string;
};

/**
 * Una pantalla dentro del marco de Ajustes: cabecera con el título y su «?», la frase, las pastillas
 * de empresa y la acción; debajo, el contenido en una sola tarjeta (un solo nivel de tarjeta: los
 * subgrupos van como `BloqueAjustes`).
 */
export function PantallaAjustes({ titulo, descripcion, grupo, empresas, acciones, avisos, sinTarjeta = false, children, className, "data-testid": testId }: PropsPantallaAjustes) {
    return (
        <section data-slot="pantalla-ajustes" data-testid={testId} aria-label={titulo} className={cn("grid min-w-0 content-start gap-4 [&>*]:min-w-0", className)}>
            <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
                <div className="grid min-w-0 gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <h1 className="min-w-0 text-[1.375rem] leading-tight font-bold tracking-[-0.015em] break-words sm:text-[1.625rem]">{titulo}</h1>
                        <BotonManualPantalla />
                    </div>
                    {grupo ? (
                        <p data-slot="grupo-pantalla-ajustes" className="text-xs font-semibold tracking-[0.06em] text-[var(--iris-texto-apagado)] uppercase lg:hidden">
                            {grupo}
                        </p>
                    ) : null}
                    {descripcion ? <p className="text-sm text-muted-foreground">{descripcion}</p> : null}
                    {empresas ? <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 empty:hidden">{empresas}</div> : null}
                </div>
                {acciones ? <div data-slot="acciones-pantalla-ajustes" className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{acciones}</div> : null}
            </header>
            {avisos}
            {sinTarjeta ? (
                children
            ) : (
                <div data-slot="tarjeta-ajustes" className="surface-card grid min-w-0 [&>*]:min-w-0">
                    <div className="grid min-w-0 gap-4 p-4 sm:p-5 [&>*]:min-w-0">{children}</div>
                </div>
            )}
        </section>
    );
}
