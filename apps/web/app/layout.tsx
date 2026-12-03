import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ProveedorConfirmaciones } from "@/componentes/proveedor-confirmaciones";
import { ProveedorTema } from "@/componentes/proveedor-tema";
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

export default function LayoutRaiz({ children }: { children: ReactNode }) {
    return (
        <html lang="es" suppressHydrationWarning>
            <body className="bg-background font-sans text-foreground antialiased">
                <ProveedorTema>
                    <div className="app-aura" aria-hidden="true" />
                    <ProveedorConfirmaciones>{children}</ProveedorConfirmaciones>
                </ProveedorTema>
            </body>
        </html>
    );
}
