"use client";

import { Label } from "@heroui/react";
import type { ComponentProps } from "react";
import { cn } from "../utilidades";

/**
 * Etiqueta de un campo (HeroUI `Label`, un `<label>` nativo de React Aria). Con `obligatorio`, el
 * asterisco rojo de HeroUI (`label--required`; el campo lleva `required`/`aria-required` para los
 * lectores de pantalla). Dentro de un campo de HeroUI con `isRequired` el asterisco sale solo.
 */
export function Etiqueta({ className, obligatorio = false, ...props }: ComponentProps<"label"> & { obligatorio?: boolean | undefined }) {
    return <Label data-slot="etiqueta" className={cn("text-sm font-medium text-foreground select-none", obligatorio && "label--required", className)} {...props} />;
}
