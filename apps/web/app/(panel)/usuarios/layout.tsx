import type { ReactNode } from "react";
import { MarcoAjustesPanel } from "@/componentes/ajustes/marco";

/** Usuarios vive en Ajustes («Equipo y accesos») aunque su ruta no cambie: va en el mismo marco. */
export default function LayoutUsuarios({ children }: { children: ReactNode }) {
    return <MarcoAjustesPanel>{children}</MarcoAjustesPanel>;
}
