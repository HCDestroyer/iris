import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { PERMISOS_AJUSTES } from "@/lib/ajustes/catalogo";
import { IndiceAjustes } from "./indice";

export const metadata: Metadata = { title: "Ajustes" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={PERMISOS_AJUSTES}>
            <IndiceAjustes />
        </RequierePermiso>
    );
}
