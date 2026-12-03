import type { ReactNode } from "react";
import { RefrescoApariencia } from "@/componentes/apariencia/proveedor-apariencia";
import { Panel } from "@/componentes/panel";

export default function LayoutPanel({ children }: { children: ReactNode }) {
    return (
        <>
            <RefrescoApariencia />
            <Panel>{children}</Panel>
        </>
    );
}
