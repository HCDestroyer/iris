import type { Metadata } from "next";
import { PantallaDirectorio } from "@/componentes/directorio/pantalla";
import { RequierePermiso } from "@/componentes/requiere-permiso";

export const metadata: Metadata = { title: "Directorio de clientes" };

export default function Pagina() {
    return (
        <RequierePermiso permisos={["clientes.directorio"]}>
            <PantallaDirectorio />
        </RequierePermiso>
    );
}
