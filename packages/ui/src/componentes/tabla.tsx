"use client";

import { Table } from "@heroui/react";
import { tableVariants } from "@heroui/styles";
import type { ComponentProps } from "react";
import { cn } from "../utilidades";

/*
 * Tabla: el `Table` de HeroUI (`Table` y `Table.ScrollContainer`, variante `secondary`) con una
 * `<table>` semántica adentro (filas y celdas nativas, con las piezas `table__row`,
 * `table__cell`…). El contenido no es el `Table.Content` de React Aria (una rejilla con colección
 * y teclado propio, `role="grid"`): las filas de Iris llevan enlaces y botones libres y se arman
 * con condiciones; eso queda para cuando una pantalla necesite orden o selección.
 * Cifras tabulares; se desplaza en horizontal dentro de su contenedor.
 *
 * Estilo de Argos (tableros NuevoClientes, OperFacturas y RedRouters): la tabla va dentro de su
 * tarjeta **sin caja propia** (ni fondo, ni borde, ni radio: un solo nivel de tarjeta), con la
 * cabecera gris de borde a borde (11 px, versalitas), filas de 12 × 16 px separadas por una línea
 * tenue y el fondo al pasar solo en las filas que hacen algo (`onClick` o `data-clicable`). Las
 * cifras van a la derecha con `className="text-right"` en su celda y su título.
 */
const piezas = tableVariants({ variant: "secondary" });

export function Tabla({ className, ...props }: ComponentProps<"table">) {
    return (
        <Table variant="secondary" className="overflow-visible rounded-none border-0 bg-transparent p-0 shadow-none">
            <Table.ScrollContainer data-slot="tabla-contenedor" className="relative w-full overflow-x-auto">
                <table data-slot="tabla" className={piezas.content({ className: cn("w-full caption-bottom border-collapse text-sm tabular-nums", className) })} {...props} />
            </Table.ScrollContainer>
        </Table>
    );
}

export function TablaEncabezado({ className, ...props }: ComponentProps<"thead">) {
    return <thead className={piezas.header({ className: cn("border-0 bg-cabecera-tabla [&_tr]:border-0", className) })} {...props} />;
}

export function TablaCuerpo({ className, ...props }: ComponentProps<"tbody">) {
    return <tbody className={piezas.body({ className: cn("[&_tr:last-child]:border-0", className) })} {...props} />;
}

export function TablaFila({ className, ...props }: ComponentProps<"tr">) {
    // `data-clicable` vale presente o verdadero (`true`, `"true"` o `""`); solo `false`/`"false"` lo apaga.
    const marca = (props as Record<string, unknown>)["data-clicable"];
    const clicable = Boolean(props.onClick) || (marca !== undefined && marca !== null && marca !== false && marca !== "false");
    return (
        <tr
            className={piezas.row({ className: cn("border-t border-separador bg-transparent transition-colors first:border-t-0", clicable && "cursor-pointer hover:bg-fila-hover", className) })}
            {...props}
        />
    );
}

export function TablaCelda({ className, ...props }: ComponentProps<"td">) {
    return <td className={piezas.cell({ className: cn("h-auto border-0 bg-transparent px-4 py-3 align-middle", className) })} {...props} />;
}

export function TablaTitulo({ className, ...props }: ComponentProps<"th">) {
    return (
        <th
            className={piezas.column({
                className: cn("h-10 bg-cabecera-tabla px-4 py-0 text-left align-middle text-[0.6875rem] font-bold tracking-[0.05em] text-[var(--iris-texto-apagado)] uppercase", className),
            })}
            {...props}
        />
    );
}
