import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { PERMISO_CONFIGURAR_SEGURIDAD, PERMISO_VER_SEGURIDAD } from "@/lib/seguridad/ajustes";
import { AjustesSeguridadPantalla } from "./ajustes";

export const metadata: Metadata = { title: "Seguridad" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={[PERMISO_VER_SEGURIDAD, PERMISO_CONFIGURAR_SEGURIDAD]}>
            <AjustesSeguridadPantalla />
        </RequierePermiso>
    );
}
