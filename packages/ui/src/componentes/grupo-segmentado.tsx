"use client";

import { ToggleButton, ToggleButtonGroup } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import { useRef, type ComponentProps } from "react";
import { cn } from "../utilidades";

export type OpcionSegmentada<V extends string> = {
    valor: V;
    etiqueta: string;
    icono?: LucideIcon;
    /** Solo icono visible; la etiqueta queda para lectores de pantalla y como tooltip. */
    soloIcono?: boolean;
    /** Cifra discreta junto a la etiqueta («Mías 4»); se lee como parte del nombre. */
    contador?: number;
};

export type PropsGrupoSegmentado<V extends string> = {
    etiqueta: string;
    opciones: readonly OpcionSegmentada<V>[];
    valor: V | undefined;
    alCambiar: (valor: V) => void;
    /** Solo lectura (p. ej. una orden en pausa): se ve la elegida, nada se puede cambiar. */
    deshabilitado?: boolean;
    className?: string;
    /** Clases de cada opción sobre las de siempre (p. ej. más alta en la app de campo). */
    claseOpcion?: string;
    /**
     * `segmentado` (por omisión): el riel gris. `filtros`: pastillas sueltas con su cifra, la elegida
     * en índigo sólido (Argos, tablero NuevoClientes `.fc`): los contadores que filtran una lista.
     */
    variante?: "segmentado" | "filtros";
};

const FLECHAS = new Set(["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * Grupo de opciones excluyentes, como el selector de tema: el `ToggleButtonGroup` de HeroUI con
 * selección única (`role="radiogroup"`, cada opción `role="radio"`). Como un grupo de radios, las
 * flechas mueven y eligen; siempre queda una elegida.
 */
export function GrupoSegmentado<V extends string>({ etiqueta, opciones, valor, alCambiar, deshabilitado = false, className, claseOpcion, variante = "segmentado" }: PropsGrupoSegmentado<V>) {
    const filtros = variante === "filtros";
    // React Aria mueve el foco con las flechas; la opción que lo recibe así queda elegida.
    const conFlechas = useRef(false);
    return (
        <ToggleButtonGroup
            aria-label={etiqueta}
            data-slot="grupo-segmentado"
            selectionMode="single"
            disallowEmptySelection
            isDisabled={deshabilitado}
            selectedKeys={valor !== undefined ? [valor] : []}
            onSelectionChange={(claves) => {
                const [elegida] = [...claves];
                if (elegida !== undefined) alCambiar(String(elegida) as V);
            }}
            data-variante={variante}
            className={cn("inline-flex max-w-full flex-wrap items-center justify-start", filtros ? "gap-2" : "gap-0.5 rounded-md bg-elevated p-0.5", className)}
        >
            {opciones.map((opcion) => {
                const Icono = opcion.icono;
                return (
                    <ToggleButton
                        key={opcion.valor}
                        id={opcion.valor}
                        size="sm"
                        variant="ghost"
                        {...(opcion.soloIcono ? { "aria-label": opcion.etiqueta } : {})}
                        onKeyDown={(evento) => {
                            conFlechas.current = FLECHAS.has(evento.key);
                            evento.continuePropagation();
                        }}
                        onFocus={() => {
                            if (conFlechas.current && !deshabilitado && opcion.valor !== valor) alCambiar(opcion.valor);
                            conFlechas.current = false;
                        }}
                        render={(dom) => <button {...(dom as ComponentProps<"button">)} title={opcion.soloIcono ? opcion.etiqueta : undefined} />}
                        className={cn(
                            filtros
                                ? [
                                      "group/filtro inline-flex h-[2.125rem] min-w-0 items-center justify-center gap-1.5 rounded-full border border-border bg-[var(--iris-tarjeta)] px-3 text-[0.8125rem] font-semibold",
                                      "text-muted-foreground transition-colors duration-150 hover:text-foreground",
                                      "data-selected:border-primary data-selected:bg-primary data-selected:text-primary-foreground data-selected:hover:text-primary-foreground",
                                  ]
                                : [
                                      "inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-sm px-2 text-xs font-medium",
                                      "text-muted-foreground transition-colors duration-150 hover:text-foreground",
                                      // Opción elegida inconfundible en claro y oscuro: color de marca (selección) en texto y borde.
                                      "data-selected:bg-background data-selected:font-semibold data-selected:text-primary data-selected:shadow-[0_0_0_1px_var(--hx-primary)]",
                                  ],
                            "[&_svg]:size-4",
                            claseOpcion,
                        )}
                    >
                        {Icono ? <Icono aria-hidden /> : null}
                        {opcion.soloIcono ? null : opcion.contador === undefined ? opcion.etiqueta : <span className="truncate">{opcion.etiqueta}</span>}
                        {opcion.contador !== undefined && !opcion.soloIcono ? (
                            <span
                                className={cn(
                                    "tabular-nums",
                                    filtros
                                        ? // Elegida: sin velo, el texto sobre el índigo sólido (6,29:1 en claro, 6,41:1 en oscuro).
                                          "rounded-full bg-relleno px-1.5 text-[0.6875rem] leading-[1.125rem] text-muted-foreground group-data-selected/filtro:bg-transparent group-data-selected/filtro:font-bold group-data-selected/filtro:text-primary-foreground"
                                        : "font-normal text-muted-foreground",
                                )}
                                data-slot="contador"
                            >
                                {opcion.contador}
                            </span>
                        ) : null}
                    </ToggleButton>
                );
            })}
        </ToggleButtonGroup>
    );
}

export type PropsContadoresFiltro<V extends string> = Omit<PropsGrupoSegmentado<V>, "variante">;

/**
 * Contadores que filtran una lista (Argos, tablero NuevoClientes): «Todos 1 284 · Al día 1 102 ·
 * Suspendidos 47». Pastillas con su cifra; la elegida en índigo sólido. Es `GrupoSegmentado` con
 * `variante="filtros"` (selección única, flechas para moverse). Las cifras solo si se pudieron leer.
 */
export function ContadoresFiltro<V extends string>(props: PropsContadoresFiltro<V>) {
    return <GrupoSegmentado<V> {...props} variante="filtros" />;
}
