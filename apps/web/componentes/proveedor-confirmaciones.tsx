"use client";

import { ProveedorConfirmaciones as ProveedorKit } from "@iris/ui";
import type { ReactNode } from "react";
import { describirErrorConfirmacion } from "@/lib/api/errores";

/**
 * Cómo se ve un error dentro de los modales de confirmación del kit (`ConfirmacionModal`,
 * `AccionMotivoModal`, `DialogoConfirmar`) en toda la app: el `detail` del `problem+json` y sus
 * `errors[]`, nunca el `title` ni mensajes crudos. La clave para reintentar sigue la regla del kit
 * (nueva solo tras un 4xx definitivo).
 */
export function ProveedorConfirmaciones({ children }: { children: ReactNode }) {
    return <ProveedorKit describirError={describirErrorConfirmacion}>{children}</ProveedorKit>;
}
