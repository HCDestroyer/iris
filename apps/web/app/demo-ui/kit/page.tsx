import { notFound } from "next/navigation";
import { DemoKit } from "./kit";

/*
 * Piezas de la fase 1 del kit (dic. 2026, reglas de Argos) en una sola página, para su prueba en
 * escritorio y teléfono (e2e/kit-f1.spec.ts) y sus capturas. No existe en producción: responde 404
 * salvo con IRIS_DEMO_UI=1.
 */
export const dynamic = "force-dynamic";

export default function PaginaKit() {
    if (process.env.IRIS_DEMO_UI !== "1") notFound();
    return <DemoKit />;
}
