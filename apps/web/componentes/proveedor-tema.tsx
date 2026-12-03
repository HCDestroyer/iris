"use client";

import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

/**
 * Tema claro/oscuro/sistema con la clase `.dark` en <html> (la que usan los tokens Horus).
 * `temaInicial` es el modo predeterminado de la apariencia de la instalación: lo que la persona
 * elija en su cuenta o en su navegador (guardado en `iris-tema`) manda sobre él.
 */
export function ProveedorTema({ children, temaInicial = "system" }: { children: ReactNode; temaInicial?: "system" | "light" | "dark" }) {
    return (
        <ThemeProvider attribute="class" defaultTheme={temaInicial} enableSystem disableTransitionOnChange storageKey="iris-tema">
            {children}
        </ThemeProvider>
    );
}
