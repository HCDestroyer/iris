import type { Metadata } from "next";
import { PuertaSistema } from "@/componentes/sistema/puerta";
import { AlmacenamientoPantalla } from "@/componentes/sistema/almacenamiento";
import { PERMISO_VER_ALMACENAMIENTO } from "@/lib/sistema/salud";

export const metadata: Metadata = { title: "Almacenamiento" };

export default function Pagina() {
    return (
        <PuertaSistema permiso={PERMISO_VER_ALMACENAMIENTO}>
            <AlmacenamientoPantalla />
        </PuertaSistema>
    );
}
