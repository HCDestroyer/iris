"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, Campo, FormularioPagina, Interruptor, liberarProteccion, SeccionFormulario } from "@iris/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { CargaRegistro } from "@/componentes/carga-registro";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { guardarAjustes, leerAjustes } from "@/lib/conversaciones/api-equipo";
import type { AjustesBandeja } from "@/lib/conversaciones/tipos";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";

/** Espejo de `POST /conversaciones/ajustes` (§14.5): 1 a 480 minutos y volver a disponible al regresar. */
export const esquemaAjustes = z.object({
    minutosInactividad: z
        .string()
        .trim()
        .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 480, "Entre 1 y 480 minutos"),
    volverAlRegresar: z.boolean(),
});

/** Aviso tras guardar: los minutos y si vuelve sola a Disponible. */
export function textoAvisoAjustes(a: Pick<AjustesBandeja, "minutosInactividad" | "volverAlRegresar">): string {
    return `Inactividad: ${a.minutosInactividad} min para pasar a No disponible; ${a.volverAlRegresar ? "vuelve sola a Disponible al regresar" : "vuelve a Disponible a mano"}`;
}

/** `/administracion/bandeja`: ajustes de la bandeja de la empresa (la inactividad y el regreso). */
export function AjustesDeBandeja() {
    const lectura = useLectura((signal) => leerAjustes(signal));
    return (
        <CargaRegistro lectura={lectura} que="los ajustes" noEncontrado="Sin ajustes">
            {(a) => <Formulario ajustes={a} />}
        </CargaRegistro>
    );
}

function Formulario({ ajustes }: { ajustes: AjustesBandeja }) {
    const router = useRouter();
    const clave = useClaveIdempotencia();
    const [error, setError] = useState<unknown>(null);
    const form = useForm({ resolver: zodResolver(esquemaAjustes), defaultValues: { minutosInactividad: String(ajustes.minutosInactividad), volverAlRegresar: ajustes.volverAlRegresar } });
    const conflicto = error instanceof ErrorApi && error.estado === 409;
    return (
        <FormularioPagina
            titulo="Ajustes de la bandeja"
            descripcion="Valen para todas las personas que atienden conversaciones en la empresa."
            alEnviar={form.handleSubmit(async (d) => {
                setError(null);
                try {
                    const r = await guardarAjustes({ version: ajustes.version, minutosInactividad: Number(d.minutosInactividad), volverAlRegresar: d.volverAlRegresar }, clave.actual());
                    clave.renovar();
                    avisar({ titulo: textoAvisoAjustes(r) });
                    await liberarProteccion();
                    router.replace("/administracion/colas");
                } catch (e) {
                    clave.trasError(e);
                    if (!erroresACampos(e, ["minutosInactividad"], form.setError)) setError(e);
                }
            })}
            navegar={router.push}
            volverA="/administracion/colas"
            sucio={form.formState.isDirty}
            tarjetaUnica
            barra={{ enviando: form.formState.isSubmitting, ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Alguien más cambió los ajustes: vuelve a abrirlos." } : {}) }}
            error={
                error ? (
                    <Aviso tono="error" titulo={conflicto ? "Alguien más cambió los ajustes" : "No se pudo guardar"}>
                        {conflicto ? "Recarga la página para ver el cambio." : mensajeDeError(error).titulo}
                    </Aviso>
                ) : null
            }
        >
            <SeccionFormulario titulo="Disponibilidad">
                <Campo
                    etiqueta="Minutos de inactividad para pasar a No disponible"
                    inputMode="numeric"
                    ayuda="Sin teclado, ratón ni la pestaña a la vista durante este tiempo, la persona pasa a No disponible. También al cerrar sesión o fuera de su horario."
                    error={form.formState.errors.minutosInactividad?.message}
                    {...form.register("minutosInactividad")}
                />
                <Interruptor
                    etiqueta="Volver a disponible al regresar"
                    ayuda="Si pasó a No disponible por inactividad, vuelve sola a Disponible en cuanto use el panel otra vez (teclado, ratón, toque o la pestaña a la vista). Nunca si se puso No disponible ella misma, al cerrar sesión ni fuera de su horario."
                    {...form.register("volverAlRegresar")}
                />
            </SeccionFormulario>
        </FormularioPagina>
    );
}
