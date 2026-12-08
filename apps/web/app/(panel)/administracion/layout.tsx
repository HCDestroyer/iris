import type { ReactNode } from "react";
import { MarcoAjustesPanel } from "@/componentes/ajustes/marco";

/** Todas las pantallas de Ajustes van en su marco: la lista a la izquierda y la pantalla a la derecha. */
export default function LayoutAjustes({ children }: { children: ReactNode }) {
    return <MarcoAjustesPanel>{children}</MarcoAjustesPanel>;
}
