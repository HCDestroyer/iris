"use client";

import { avisar, ConfirmacionModal } from "@iris/ui";
import { KeyRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatearNumero } from "@/lib/conversaciones/presentacion";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { actualizarCanal, cuerpoActualizar } from "@/lib/numeros/api";
import type { Canal } from "@/lib/numeros/tipos";

export type GenerarVerifyToken = {
    /** Abre la confirmación. */
    pedir: () => void;
    generando: boolean;
    /** Diálogo de confirmación: va una vez en la pantalla. */
    dialogo: ReactNode;
};

/** Palabra que se escribe para confirmar (nivel 3: deja el webhook sin verificar). */
export const ESCRIBIR_GENERAR = "GENERAR";

/**
 * «Generar otro» token de verificación (`POST /canales/{id}/actualizar` con `generarVerifyToken`):
 * Iris lo devuelve una sola vez en `verifyTokenGenerado`. Cambiarlo deja el webhook sin verificar
 * hasta que se pegue el nuevo en Meta, así que confirma en nivel 3 (escribir GENERAR). Si falla, el
 * error queda dentro del modal y el token de antes sigue valiendo. `alGenerado` recibe el número
 * actualizado (nueva `version`) y el token, que la pantalla muestra y no guarda en ningún otro lado.
 */
export function useGenerarVerifyToken(canal: Canal, alGenerado: (canal: Canal, token: string) => void): GenerarVerifyToken {
    const [abierto, setAbierto] = useState(false);
    // Clave nueva al volver a abrir la confirmación o con otro número (el hook sigue montado).
    const clave = useClaveIdempotencia(`${abierto}:${canal.id}`);
    const [generando, setGenerando] = useState(false);

    async function generar() {
        setGenerando(true);
        try {
            // El número llega ya sin `verifyTokenGenerado` (`separarToken`): el token va aparte.
            const { canal: nuevo, verifyToken } = await actualizarCanal(canal.id, cuerpoActualizar(canal, { generarVerifyToken: true }), clave.actual());
            clave.renovar();
            alGenerado(nuevo, verifyToken ?? "");
            if (verifyToken) avisar({ titulo: "Token de verificación nuevo: pégalo en Meta" });
        } catch (e) {
            clave.trasError(e);
            throw e;
        } finally {
            setGenerando(false);
        }
    }

    return {
        pedir: () => setAbierto(true),
        generando,
        dialogo: (
            <ConfirmacionModal
                open={abierto}
                onOpenChange={setAbierto}
                icono={KeyRound}
                titulo="¿Generar otro token de verificación?"
                resumen={[
                    { etiqueta: "Número", valor: canal.nombre },
                    { etiqueta: "Teléfono", valor: formatearNumero(canal.numero) },
                ]}
                efecto="El de ahora deja de valer y el webhook queda sin verificar hasta que pegues el nuevo en Meta y pulses «Verificar y guardar». Si no se puede generar, el de antes sigue valiendo."
                escribir={ESCRIBIR_GENERAR}
                confirmar="Generar otro"
                textoOcupado="Generando…"
                ejecutar={generar}
            />
        ),
    };
}
