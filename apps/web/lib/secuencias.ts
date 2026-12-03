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

/**
 * Un paso recomendado (el horario de WhatsApp, el teléfono en Iris cuando nadie contesta en el panel):
 * nunca cuenta para «N de M», ni cuando falta ni cuando está listo. Si falta, se ve «Recomendado».
 */
export function comoRecomendado(s: SeccionVerificacion): SeccionVerificacion {
    return { ...s, estado: s.estado === "falta" ? "recomendado" : s.estado, opcional: true };
}

/**
 * Las props de «Completar lo que falta» para `SecuenciaAvance`: va a la primera pendiente que tiene
 * adónde ir; si ninguna lo tiene (p. ej. todo lo que falta es «Sin comprobar»), el botón no se muestra.
 */
export function propsCompletar(secciones: readonly SeccionVerificacion[], navegar: (ruta: string) => void): { alCompletar: () => void } | { ocultarCompletar: true } {
    return primeraAccionable(secciones) ? { alCompletar: completarAccionable(secciones, navegar) } : { ocultarCompletar: true };
}
