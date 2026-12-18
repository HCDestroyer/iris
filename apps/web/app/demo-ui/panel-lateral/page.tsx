import { notFound } from "next/navigation";
import { DemoPanelLateral } from "./panel-lateral";

/*
 * Panel lateral con un formulario largo (e2e/panel-lateral-pie.spec.ts): el pie de acciones queda
 * fijo abajo y solo el cuerpo se desplaza. No existe en producción: responde 404 salvo con
 * IRIS_DEMO_UI=1.
 */
export const dynamic = "force-dynamic";

export default function PaginaPanelLateral() {
    if (process.env.IRIS_DEMO_UI !== "1") notFound();
    return <DemoPanelLateral />;
}
