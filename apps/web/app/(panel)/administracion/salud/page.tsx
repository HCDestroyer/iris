import type { Metadata } from "next";
import { PuertaSistema } from "@/componentes/sistema/puerta";
import { SaludPantalla } from "@/componentes/sistema/salud";
import { PERMISO_VER_SALUD } from "@/lib/sistema/salud";

export const metadata: Metadata = { title: "Salud del sistema" };

export default function Pagina() {
    return (
        <PuertaSistema permiso={PERMISO_VER_SALUD}>
            <SaludPantalla />
        </PuertaSistema>
    );
}
