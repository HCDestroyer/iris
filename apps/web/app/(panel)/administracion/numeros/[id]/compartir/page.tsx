import type { Metadata } from "next";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { CompartirNumero } from "./compartir";

export const metadata: Metadata = { title: "Compartir número" };

export default function Pagina() {
    return (
        // Los tres: GET /canales/{id} pide mensajeria.configurar, la lista de préstamos canales.configurar
        // y prestar, revocar y las opciones canales.prestar (solo administración, §15.3).
        // RequierePermiso acepta cualquiera de su lista, por eso van anidados.
        <RequierePermiso permisos={["mensajeria.configurar"]}>
            <RequierePermiso permisos={["canales.configurar"]}>
                <RequierePermiso permisos={["canales.prestar"]}>
                    <CompartirNumero />
                </RequierePermiso>
            </RequierePermiso>
        </RequierePermiso>
    );
}
