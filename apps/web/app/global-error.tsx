"use client";

import { ErrorAplicacion } from "@/componentes/error-aplicacion";
import "./globals.css";

/** El error está en el propio marco de la aplicación (reemplaza el layout raíz, por eso lleva su html y body). */
export default function ErrorGlobal({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
    return (
        <html lang="es">
            <body className="bg-background font-sans text-foreground antialiased">
                <ErrorAplicacion error={error} reintentar={reset} />
            </body>
        </html>
    );
}
