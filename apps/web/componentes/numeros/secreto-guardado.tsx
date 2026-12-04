"use client";

import { Boton } from "@iris/ui";
import { Lock } from "lucide-react";
import { useId, type ReactNode } from "react";
import { fechaCorta } from "@/lib/numeros/conexion";

/**
 * Una credencial guardada, sin su valor: «•••• guardado el 3 nov. 2026» con su acción («Cambiar»,
 * «Generar otro»). Iris nunca devuelve el valor (contrato §1.1).
 */
export function SecretoGuardado({
    etiqueta,
    guardadoEn,
    accion,
    alAccion,
    ocupado = false,
    femenino = false,
}: {
    etiqueta: string;
    guardadoEn: string | null;
    accion: string;
    alAccion: () => void;
    ocupado?: boolean;
    /** «guardada» (la clave) en vez de «guardado» (el token). */
    femenino?: boolean;
}) {
    const id = useId();
    return (
        <div className="grid gap-1.5">
            <p id={id} className="text-sm font-medium">
                {etiqueta}
            </p>
            <div
                role="group"
                aria-labelledby={id}
                className="flex min-h-10 min-w-0 items-center gap-2 rounded-[var(--iris-radio-control)] border border-dashed border-border px-3 py-1 text-sm text-muted-foreground"
            >
                <Lock aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                    <span aria-hidden>•••• </span>
                    {`${femenino ? "guardada" : "guardado"}${guardadoEn ? ` el ${fechaCorta(guardadoEn)}` : ""}`}
                </span>
                <Boton variante="enlace" tamano="sm" className="h-auto shrink-0 px-0" onClick={alAccion} disabled={ocupado} aria-label={`${accion}: ${etiqueta.toLowerCase()}`}>
                    {ocupado ? `${accion}…` : accion}
                </Boton>
            </div>
        </div>
    );
}

/**
 * Un secreto guardado que se puede cambiar: «•••• guardado el …» con «Cambiar», o el campo con
 * «Vacío: se queda el guardado… No cambiar». Sin nada guardado (`guardadoEn` null y `abierto`),
 * solo el campo.
 */
export function SecretoCambiable({
    etiqueta,
    guardadoEn,
    abierto,
    abrir,
    cerrar,
    campo,
    femenino = false,
}: {
    etiqueta: string;
    guardadoEn: string | null;
    abierto: boolean;
    abrir: () => void;
    cerrar: () => void;
    campo: ReactNode;
    femenino?: boolean;
}) {
    if (!abierto) return <SecretoGuardado etiqueta={etiqueta} guardadoEn={guardadoEn} accion="Cambiar" alAccion={abrir} femenino={femenino} />;
    if (!guardadoEn) return <>{campo}</>;
    return (
        <div className="grid gap-1">
            {campo}
            <p className="text-sm text-muted-foreground">
                Vacío: se queda {femenino ? "la guardada" : "el guardado"} el {fechaCorta(guardadoEn)}.{" "}
                <Boton variante="enlace" tamano="sm" className="h-auto px-0 align-baseline" onClick={cerrar} aria-label={`No cambiar ${etiqueta.toLowerCase()}`}>
                    No cambiar
                </Boton>
            </p>
        </div>
    );
}
