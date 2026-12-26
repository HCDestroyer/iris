"use client";

import { Aviso, Boton } from "@iris/ui";
import { LockKeyhole } from "lucide-react";
import { useState } from "react";
import { solicitarReautenticacion } from "@/lib/api/reautenticacion";

/**
 * «Confirma tu contraseña» en lugar de un error: en una sesión abierta desde Argos, una lectura
 * sensible (p. ej. las opciones del préstamo de un número) responde 403 `reautenticacion_requerida`.
 * «Confirmar contraseña» abre el diálogo del panel y, si se confirma, vuelve a leer.
 */
export function AvisoReautenticar({ que, alConfirmar }: { que: string; alConfirmar: () => void }) {
    const [ocupado, setOcupado] = useState(false);
    async function confirmar() {
        setOcupado(true);
        try {
            if (await solicitarReautenticacion()) alConfirmar();
        } finally {
            setOcupado(false);
        }
    }
    return (
        <Aviso
            tono="warning"
            titulo="Confirma tu contraseña"
            icono={LockKeyhole}
            accion={
                <Boton variante="secundario" tamano="sm" onClick={() => void confirmar()} disabled={ocupado}>
                    <LockKeyhole />
                    Confirmar contraseña
                </Boton>
            }
        >
            Entraste desde Argos: para ver {que} confirma tu contraseña.
        </Aviso>
    );
}
