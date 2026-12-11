import { notFound } from "next/navigation";
import { DemoAvisos } from "./avisos";

/*
 * Avisos emergentes que no tapan las acciones de la página (e2e/avisos-sin-tapar.spec.ts). No
 * existe en producción: responde 404 salvo con IRIS_DEMO_UI=1.
 */
export const dynamic = "force-dynamic";

export default async function PaginaAvisos({ searchParams }: { searchParams: Promise<{ ubicacion?: string }> }) {
    if (process.env.IRIS_DEMO_UI !== "1") notFound();
    const { ubicacion } = await searchParams;
    return <DemoAvisos ubicacion={ubicacion === "top" ? "top" : ubicacion === "bottom" ? "bottom" : "bottom end"} />;
}
