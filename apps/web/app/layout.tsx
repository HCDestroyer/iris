import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { ProveedorApariencia } from "@/componentes/apariencia/proveedor-apariencia";
import { ProveedorConfirmaciones } from "@/componentes/proveedor-confirmaciones";
import { ProveedorTema } from "@/componentes/proveedor-tema";
import { RastroHistorial } from "@/componentes/rastro-historial";
import { leerAparienciaPublica } from "@/lib/apariencia/leer";
import { cssTema, ID_ESTILO_TEMA, temaInicial } from "@/lib/apariencia/tema";
import "./globals.css";

export const metadata: Metadata = {
    title: { default: "Iris", template: "%s · Iris" },
    description: "Operación de campo y atención del ISP · familia Horus",
    applicationName: "Iris",
};

export const viewport: Viewport = {
    themeColor: [
        { media: "(prefers-color-scheme: light)", color: "#f8f9fa" },
        { media: "(prefers-color-scheme: dark)", color: "#0b0f1a" },
    ],
};

export default async function LayoutRaiz({ children }: { children: ReactNode }) {
    // La apariencia de la instalación (color, modo predeterminado y marca). Si la API no responde,
    // la de fábrica: el índigo de los tokens.
    const apariencia = await leerAparienciaPublica();
    // Nonce de la CSP de esta respuesta (middleware.ts): lo lleva el script en línea del tema. Leer
    // la cabecera hace dinámicas todas las páginas, como pide una CSP con nonce (un HTML generado en
    // el build no tendría el de cada petición).
    const nonce = (await headers()).get("x-nonce") ?? undefined;
    return (
        <html lang="es" suppressHydrationWarning>
            <head>
                {/* Solo colores #rrggbb validados (cssTema): sobrescribe los tokens del color principal. */}
                <style id={ID_ESTILO_TEMA}>{cssTema(apariencia.paleta)}</style>
            </head>
            <body className="bg-background font-sans text-foreground antialiased">
                <RastroHistorial />
                <ProveedorTema temaInicial={temaInicial(apariencia.modoPredeterminado)} nonce={nonce}>
                    <ProveedorApariencia inicial={apariencia}>
                        <div className="app-aura" aria-hidden="true" />
                        <ProveedorConfirmaciones>{children}</ProveedorConfirmaciones>
                    </ProveedorApariencia>
                </ProveedorTema>
            </body>
        </html>
    );
}
