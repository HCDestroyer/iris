import { urlApi } from "@/lib/proxy";
import { APARIENCIA_FABRICA, normalizarApariencia, type AparienciaPublica } from "./tema";

/** Segundos que el servidor web guarda la apariencia: la pide cada página que arma. */
export const CACHE_SEGUNDOS = 30;

/**
 * Lee la apariencia pública desde el servidor web (para pintar el primer HTML ya con el color, sin
 * parpadeo). Si la API no responde, la de fábrica: el panel abre igual, en índigo.
 */
export async function leerAparienciaPublica(): Promise<AparienciaPublica> {
    try {
        const r = await fetch(`${urlApi()}/api/v1/apariencia/publica`, {
            headers: { Accept: "application/json" },
            next: { revalidate: CACHE_SEGUNDOS },
            signal: AbortSignal.timeout(2500),
        });
        if (!r.ok) return APARIENCIA_FABRICA;
        return normalizarApariencia(await r.json());
    } catch {
        return APARIENCIA_FABRICA;
    }
}
