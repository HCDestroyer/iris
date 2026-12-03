import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { PERMISO_VER_APARIENCIA } from "@/lib/apariencia/datos";
import { AparienciaPantalla } from "./apariencia";

export const metadata: Metadata = { title: "Apariencia" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={[PERMISO_VER_APARIENCIA]}>
            <AparienciaPantalla />
        </RequierePermiso>
    );
}
