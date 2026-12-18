import { notFound } from "next/navigation";
import { DemoTvOrden } from "./tv-orden";
import "../../campo/campo.css";

/*
 * Maquetas de B38 (contrato con Argos 0.17.0, paso de TV en la orden): el paso «TV del cliente» en
 * /campo, el estado de la TV en la orden (campo, panel y app Android) y «Reintentar TV». No existe en
 * producción: responde 404 salvo con IRIS_DEMO_UI=1. La vista va en ?vista=.
 */
export const dynamic = "force-dynamic";

export default async function PaginaTvOrden({ searchParams }: { searchParams: Promise<{ vista?: string }> }) {
    if (process.env.IRIS_DEMO_UI !== "1") notFound();
    const { vista } = await searchParams;
    return <DemoTvOrden vista={vista ?? "campo-paso"} />;
}
