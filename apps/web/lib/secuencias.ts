import type { SeccionVerificacion } from "@iris/ui";

/*
 * «Completar lo que falta» de `SecuenciaAvance` lleva a la primera sección pendiente. Si esa no se
 * puede hacer desde aquí (p. ej. «Sin comprobar» por falta de permiso, sin enlace), el botón no
 * haría nada: esto lo lleva a la primera pendiente que sí tiene adónde ir.
 */

/** La primera sección que falta y tiene adónde llevar (enlace o acción). */
export function primeraAccionable(secciones: readonly SeccionVerificacion[]): SeccionVerificacion | null {
    return secciones.find((s) => s.estado !== "listo" && s.estado !== "recomendado" && (s.href !== undefined || s.alAbrir !== undefined)) ?? null;
}

/** El `alCompletar` de `SecuenciaAvance`: abre la primera pendiente que tiene adónde ir. */
export function completarAccionable(secciones: readonly SeccionVerificacion[], navegar: (ruta: string) => void): () => void {
    return () => {
        const s = primeraAccionable(secciones);
        if (s?.alAbrir) s.alAbrir();
        else if (s?.href) navegar(s.href);
    };
}
