/*
 * Error de cliente del panel (la pantalla «Application error» de Next, sin más datos). Tras publicar
 * una versión nueva, una pestaña abierta (o una página que un proxy o el navegador guardó) pide
 * archivos del build anterior que ya no existen: es un error de carga (`ChunkLoadError`) que se
 * arregla recargando. Los demás errores se muestran con su texto, para poder reportarlos desde el
 * teléfono sin abrir la consola.
 */

type Almacen = Pick<Storage, "getItem" | "setItem">;

const CLAVE_RECARGA = "iris-error-recarga";
/** Una recarga automática por ventana de tiempo: si el error sigue, se muestra, no se encicla. */
export const VENTANA_RECARGA_MS = 60_000;

/** ¿Es un archivo del build que no se pudo bajar (versión nueva publicada) y no un fallo del código? */
export function esErrorDeCarga(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const texto = `${error.name} ${error.message}`;
    return error.name === "ChunkLoadError" || /Loading chunk [\w-]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(texto);
}

/** Registra que se va a recargar y dice si se puede: una vez por minuto, nunca en bucle. */
export function puedeRecargar(almacen: Almacen | null, ahora: number): boolean {
    if (!almacen) return false;
    try {
        const ultima = Number(almacen.getItem(CLAVE_RECARGA));
        if (Number.isFinite(ultima) && ultima > 0 && ahora - ultima < VENTANA_RECARGA_MS) return false;
        almacen.setItem(CLAVE_RECARGA, String(ahora));
        return true;
    } catch {
        return false;
    }
}

/** El texto del error para mostrarlo: nombre, mensaje y, si Next lo da, el resumen (`digest`) del servidor. */
export function detalleDeError(error: Error & { digest?: string }): string {
    const partes = [`${error.name}: ${error.message}`.slice(0, 300)];
    if (error.digest) partes.push(`Referencia: ${error.digest}`);
    return partes.join("\n");
}
