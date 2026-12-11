import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { AjustesAppCampo } from "./ajustes";

export const metadata: Metadata = { title: "App de campo" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={["campo.configurar"]}>
            <AjustesAppCampo />
        </RequierePermiso>
    );
}
