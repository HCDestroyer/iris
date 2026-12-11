"use client";

import { ErrorAplicacion } from "@/componentes/error-aplicacion";

/** Un error de cliente en cualquier pantalla: se explica y se puede reintentar (nunca «Application error»). */
export default function ErrorPantalla({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
    return <ErrorAplicacion error={error} reintentar={reset} />;
}
