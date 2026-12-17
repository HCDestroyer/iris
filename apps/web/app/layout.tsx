import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ProveedorApariencia } from "@/componentes/apariencia/proveedor-apariencia";
import { ProveedorConfirmaciones } from "@/componentes/proveedor-confirmaciones";
import { ProveedorTema } from "@/componentes/proveedor-tema";
import { leerAparienciaPublica } from "@/lib/apariencia/leer";
import { cssTema, ID_ESTILO_TEMA, temaInicial } from "@/lib/apariencia/tema";
import "./globals.css";

export const metadata: Metadata = {
    title: { default: "Iris", template: "%s · Iris" },
    description: "Operación de campo y atención del ISP · familia Horus",
    applicationName: "Iris",
};

export const viewport: Viewport = {
    // Con el teclado abierto la ventana se encoge (Chrome): lo fijo abajo (el pie de un panel
    // lateral, la acción fija) queda encima del teclado y no tapado por él.
    interactiveWidget: "resizes-content",
    themeColor: [
        { media: "(prefers-color-scheme: light)", color: "#f8f9fa" },
        { media: "(prefers-color-scheme: dark)", color: "#0b0f1a" },
    ],
};

export default async function LayoutRaiz({ children }: { children: ReactNode }) {
    // La apariencia de la instalación (color, modo predeterminado y marca). Si la API no responde,
    // la de fábrica: el índigo de los tokens.
    const apariencia = await leerAparienciaPublica();
    return (
        <html lang="es" suppressHydrationWarning>
            <head>
                {/* Solo colores #rrggbb validados (cssTema): sobrescribe los tokens del color principal. */}
                <style id={ID_ESTILO_TEMA}>{cssTema(apariencia.paleta)}</style>
            </head>
            <body className="bg-background font-sans text-foreground antialiased">
                <ProveedorTema temaInicial={temaInicial(apariencia.modoPredeterminado)}>
                    <ProveedorApariencia inicial={apariencia}>
                        <div className="app-aura" aria-hidden="true" />
                        <ProveedorConfirmaciones>{children}</ProveedorConfirmaciones>
                    </ProveedorApariencia>
                </ProveedorTema>
            </body>
        </html>
    );
}
