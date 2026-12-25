import type { Metadata } from "next";
import { Suspense } from "react";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { PedirCambioTipo } from "@/componentes/ordenes/cambio-tipo";

export const metadata: Metadata = { title: "Cambiar tipo de servicio" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={["ordenes.crear_cambio_tipo"]}>
            <Suspense>
                <PedirCambioTipo />
            </Suspense>
        </RequierePermiso>
    );
}
