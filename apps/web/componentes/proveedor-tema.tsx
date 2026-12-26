"use client";

import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

/**
 * Tema claro/oscuro/sistema con la clase `.dark` en <html> (la que usan los tokens Horus).
 * `temaInicial` es el modo predeterminado de la apariencia de la instalación: lo que la persona
 * elija en su cuenta o en su navegador (guardado en `iris-tema`) manda sobre él. `nonce` es el de la
 * CSP de la respuesta: el script en línea que pone el tema antes de pintar lo necesita.
 */
export function ProveedorTema({ children, temaInicial = "system", nonce }: { children: ReactNode; temaInicial?: "system" | "light" | "dark"; nonce?: string }) {
    return (
        <ThemeProvider nonce={nonce} attribute="class" defaultTheme={temaInicial} enableSystem disableTransitionOnChange storageKey="iris-tema">
            {children}
        </ThemeProvider>
    );
}
