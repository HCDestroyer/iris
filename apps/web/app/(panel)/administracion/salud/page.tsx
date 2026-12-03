import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { SaludPantalla } from "@/componentes/sistema/salud";
import { PERMISO_VER_SALUD } from "@/lib/sistema/salud";

export const metadata: Metadata = { title: "Salud del sistema" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={[PERMISO_VER_SALUD]}>
            <SaludPantalla />
        </RequierePermiso>
    );
}
