"use client";

import { AccionMotivoModal, avisar, Aviso, Boton, type ParResumen } from "@iris/ui";
import { Power, PowerOff } from "lucide-react";
import { useState } from "react";
import { mensajeDeError } from "@/lib/api/errores";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { avisoEstado } from "@/lib/avisos";

/**
 * «Activar» / «Desactivar» de un técnico, una cuadrilla o una zona (acciones explícitas con
 * `version` e `Idempotency-Key`). Activar se deshace igual de fácil (nivel 0: actúa al momento).
 * Desactivar algo con historial es nivel 2: `AccionMotivoModal` con el resumen, lo que pasa y el
 * motivo obligatorio, que la API guarda en la auditoría; el error queda dentro del modal.
 */
export function CambiarEstado({
    activo,
    nombre,
    puede,
    consecuencia,
    resumen = [],
    ejecutar,
    alHecho,
}: {
    activo: boolean;
    nombre: string;
    /** ¿Tiene el permiso de la acción que toca (activar o desactivar)? */
    puede: boolean;
    /** Qué pasa al desactivar (se muestra en la confirmación). */
    consecuencia: string;
    /** Pares del resumen de la confirmación (además del nombre). */
    resumen?: readonly ParResumen[];
    /** `motivo` solo al desactivar (obligatorio; al activar va vacío). */
    ejecutar: (accion: "activar" | "desactivar", clave: string, motivo: string) => Promise<unknown>;
    alHecho: () => void | Promise<void>;
}) {
    const clave = useClaveIdempotencia();
    const [confirmando, setConfirmando] = useState(false);
    const [enviando, setEnviando] = useState(false);
    const [error, setError] = useState<unknown>(null);
    if (!puede) return null;

    async function activar() {
        setEnviando(true);
        setError(null);
        try {
            await ejecutar("activar", clave.actual(), "");
            clave.renovar();
            avisar({ titulo: avisoEstado(nombre, true) });
            await alHecho();
        } catch (e) {
            clave.trasError(e);
            setError(e);
        } finally {
            setEnviando(false);
        }
    }

    return (
        <>
            <Boton
                variante="contorno"
                tamano="sm"
                aria-label={`${activo ? "Desactivar" : "Activar"} ${nombre}`}
                disabled={enviando}
                onClick={() => (activo ? setConfirmando(true) : void activar())}
            >
                {activo ? <PowerOff /> : <Power />}
                {activo ? "Desactivar" : enviando ? "Activando…" : "Activar"}
            </Boton>
            {error ? (
                <Aviso tono="error" titulo="No se pudo activar" className="basis-full">
                    {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                </Aviso>
            ) : null}
            <AccionMotivoModal
                open={confirmando}
                onOpenChange={setConfirmando}
                icono={PowerOff}
                titulo={`¿Desactivar ${nombre}?`}
                resumen={[{ etiqueta: "Nombre", valor: nombre }, ...resumen]}
                efecto={consecuencia}
                placeholder="Por qué se desactiva"
                maximo={500}
                confirmar="Desactivar"
                textoOcupado="Desactivando…"
                ejecutar={async (motivo, claveIdem) => {
                    await ejecutar("desactivar", claveIdem, motivo);
                    avisar({ titulo: avisoEstado(nombre, false) });
                    await alHecho();
                }}
            />
        </>
    );
}
