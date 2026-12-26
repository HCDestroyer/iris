"use client";

import { ListBox } from "@heroui/react";
import type { Key, ReactNode } from "react";
import { cn } from "../utilidades";

export type OpcionLista = {
    valor: string;
    /** Texto de la opción para el teclado (búsqueda por letra) y el lector de pantalla. */
    texto: string;
    /** Lo que se ve: puede llevar varias líneas, insignias… */
    contenido: ReactNode;
    deshabilitada?: boolean;
};

export type PropsListaOpciones = {
    /** Nombre de la lista (`aria-label`). */
    etiqueta: string;
    opciones: readonly OpcionLista[];
    /** Al elegir una opción (clic, Enter o espacio). */
    alElegir: (valor: string) => void;
    /** El foco entra en la primera opción al aparecer. */
    autoFocus?: boolean;
    /** `filas`: sin caja por opción, separadas con una línea (dentro de una caja que ya tiene borde). */
    variante?: "tarjetas" | "filas";
    /** `valor` de la que está abierta al lado (vista rápida): queda resaltada. */
    activa?: string | null;
    className?: string;
};

const CLASE_OPCION = {
    tarjetas: "rounded-md border border-border bg-background p-3 data-[hovered=true]:border-primary/60 data-[focused=true]:border-primary data-[focused=true]:bg-primary/10",
    filas: "w-full grid-cols-[minmax(0,1fr)] rounded-none px-4 py-3 data-[hovered=true]:bg-primary/5 data-[focused=true]:bg-primary/10",
};

/**
 * Lista de opciones grandes para elegir una (HeroUI `ListBox`, React Aria): flechas, Inicio/Fin,
 * búsqueda por letra, Enter o clic eligen. Para escoger entre pocas tarjetas con detalle (el
 * servicio de un cliente); para un campo de formulario, `Selector`.
 */
export function ListaOpciones({ etiqueta, opciones, alElegir, autoFocus, variante = "tarjetas", activa = null, className }: PropsListaOpciones) {
    return (
        <ListBox
            data-slot="lista-opciones"
            aria-label={etiqueta}
            items={opciones.map((o) => ({ ...o, id: o.valor }))}
            disabledKeys={opciones.filter((o) => o.deshabilitada).map((o) => o.valor)}
            onAction={(clave: Key) => alElegir(String(clave))}
            {...(autoFocus ? { autoFocus: "first" as const } : {})}
            className={cn("grid p-0", variante === "filas" ? "gap-0 divide-y divide-separador" : "gap-2", className)}
        >
            {(o) => (
                <ListBox.Item
                    id={o.valor}
                    textValue={o.texto}
                    className={cn("grid cursor-pointer gap-1 text-sm", CLASE_OPCION[variante], o.valor === activa && "bg-primario-suave")}
                    data-activa={o.valor === activa || undefined}
                >
                    {o.contenido}
                </ListBox.Item>
            )}
        </ListBox>
    );
}
