import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { AlmacenamientoPantalla } from "@/componentes/sistema/almacenamiento";
import { PERMISO_VER_ALMACENAMIENTO } from "@/lib/sistema/salud";

export const metadata: Metadata = { title: "Almacenamiento" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={[PERMISO_VER_ALMACENAMIENTO]}>
            <AlmacenamientoPantalla />
        </RequierePermiso>
    );
}
