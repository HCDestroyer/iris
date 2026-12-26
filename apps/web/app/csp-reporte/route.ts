import { LimiteReportes, leerReportes, lineaDeLog, TAMANO_MAXIMO } from "@/lib/seguridad/reporte-csp";

// Reportes de violaciones de la CSP (report-uri y report-to de middleware.ts). Sin sesión: el
// navegador los manda sin cookies. Solo se registran en el log, reducidos y con límite de tasa
// (lib/seguridad/reporte-csp.ts); la respuesta es siempre 204 y no dice nada.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const limite = new LimiteReportes();

const vacia = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

export async function POST(peticion: Request): Promise<Response> {
    const largo = Number(peticion.headers.get("content-length") ?? "0");
    if (largo > TAMANO_MAXIMO || !peticion.body) {
        return vacia();
    }
    // Lee con tope aunque no venga Content-Length (chunked).
    const lector = peticion.body.getReader();
    const trozos: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await lector.read();
        if (done) break;
        total += value.byteLength;
        if (total > TAMANO_MAXIMO) {
            await lector.cancel();
            return vacia();
        }
        trozos.push(value);
    }
    const crudo = new TextDecoder().decode(Buffer.concat(trozos));
    for (const violacion of leerReportes(crudo)) {
        const { registrar, omitidosAntes } = limite.tomar(Date.now());
        if (!registrar) continue;
        console.warn(lineaDeLog(violacion, omitidosAntes));
    }
    return vacia();
}
