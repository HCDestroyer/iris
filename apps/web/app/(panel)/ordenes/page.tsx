import type { Metadata } from "next";
import { Suspense } from "react";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { Tablero } from "./tablero";

export const metadata: Metadata = { title: "Órdenes" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={["ordenes.ver", "ordenes.ver_propias"]}>
            {/* `?situacion=` (contadores de Inicio, Mapa y Agenda) se lee con useSearchParams. */}
            <Suspense>
                <Tablero />
            </Suspense>
        </RequierePermiso>
    );
}
