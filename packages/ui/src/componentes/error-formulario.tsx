import type { ReactNode } from "react";
import { Aviso } from "./aviso";

/** Un error de campo de un `problem+json` (`errors[]`). */
export type ErrorDeCampo = { field: string; message: string };

/** `body.lineas[0].precio` (API) → `lineas.0.precio` (nombre del campo en el formulario). */
export function campoDelFormulario(field: string): string {
    return field.replace(/^body\./, "").replace(/\[(\d+)\]/g, ".$1");
}

/**
 * Asigna los `errors[]` a los campos conocidos (`setError` de react-hook-form u otro) y devuelve
 * los que no se pudieron asignar, para mostrarlos en el aviso general del modal.
 */
export function asignarErrores<C extends string>(
    errores: readonly ErrorDeCampo[],
    campos: readonly C[],
    setError: (campo: C, error: { type: string; message: string }) => void,
): ErrorDeCampo[] {
    const restantes: ErrorDeCampo[] = [];
    for (const e of errores) {
        const campo = campoDelFormulario(e.field);
        if ((campos as readonly string[]).includes(campo)) {
            setError(campo as C, { type: "servidor", message: e.message });
        } else {
            restantes.push(e);
        }
    }
    return restantes;
}

export type PropsErrorFormulario = {
    titulo: ReactNode;
    detalle?: ReactNode;
    /** Errores de campo que no corresponden a ningún campo visible. */
    errores?: readonly ErrorDeCampo[];
    accion?: ReactNode;
    className?: string;
};

/** Aviso de error del servidor dentro del modal, con los `errors[]` sin campo en una lista. */
export function ErrorFormulario({ titulo, detalle, errores = [], accion, className }: PropsErrorFormulario) {
    return (
        <Aviso tono="error" titulo={titulo} accion={accion} className={className} data-slot="error-formulario">
            {detalle ? <p>{detalle}</p> : null}
            {errores.length > 0 ? (
                <ul className="mt-1 grid list-disc gap-0.5 pl-4">
                    {errores.map((e) => (
                        <li key={`${e.field}:${e.message}`}>{e.message}</li>
                    ))}
                </ul>
            ) : null}
        </Aviso>
    );
}
