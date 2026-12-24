"use client";

import { avisar, Aviso, Boton, BotonEnviar, Campo, CampoHora, CampoSelector, DialogoCerrar, DialogoPie } from "@iris/ui";
import { crearGeneradorUuid7 } from "@iris/sync";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { DialogoFormulario } from "@/componentes/cierre-seguro";
import { api, resolver } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { etiquetaDia, isoDesdeDia, minutosDeTexto, textoMinutos, type Dia } from "@/lib/despacho/fechas";

/** La tarea es idempotente por su id (UUID v7 del cliente): un reintento no la duplica. */
const nuevoIdTarea = crearGeneradorUuid7();

const DURACIONES = [15, 30, 60, 120] as const;

type Valores = { que: string; hora: string; duracion: string };

/**
 * «Agendar tarea para el técnico» (modal corto: qué, hora y duración), desde un hueco de la Agenda.
 * `POST /agenda/tareas` con `tecnicoId` (hace falta `agenda.crear_tarea` y alcance sobre su
 * cuadrilla). Se ve en la Agenda como un bloque gris «Tarea del técnico».
 */
export function DialogoAgendarTarea({
    tecnico,
    dia,
    minutos,
    alCerrar,
    alHecho,
}: {
    tecnico: { usuarioId: number; nombre: string };
    dia: Dia;
    minutos: number | null;
    alCerrar: () => void;
    alHecho: () => void;
}) {
    const [id] = useState(() => nuevoIdTarea());
    const [error, setError] = useState<unknown>(null);
    const form = useForm<Valores>({ defaultValues: { que: "", hora: minutos === null ? "" : textoMinutos(minutos), duracion: "30" } });
    const [que, hora] = useWatch({ control: form.control, name: ["que", "hora"] });
    const faltan = [...(que.trim() === "" ? ["qué hará"] : []), ...(minutosDeTexto(hora) === undefined ? ["la hora"] : [])];
    const errores = form.formState.errors;

    async function enviar(v: Valores) {
        const m = minutosDeTexto(v.hora);
        const texto = v.que.trim();
        if (m === undefined || texto === "") return;
        if (texto.length > 200) {
            form.setError("que", { message: "Admite hasta 200 caracteres" });
            return;
        }
        setError(null);
        try {
            await resolver(
                api().POST("/api/v1/agenda/tareas", {
                    body: { id, tecnicoId: tecnico.usuarioId, que: texto, inicio: isoDesdeDia(dia, m), duracionMin: Number(v.duracion) },
                }),
            );
            avisar({ titulo: `Tarea agendada: ${tecnico.nombre}, ${etiquetaDia(dia)} ${v.hora}` });
            alHecho();
        } catch (e) {
            setError(e);
        }
    }

    return (
        <DialogoFormulario titulo={`Tarea para ${tecnico.nombre}`} descripcion={`${etiquetaDia(dia)} · hora de Guatemala. No es una orden: solo aparta su tiempo.`} sucio={form.formState.isDirty} alCerrar={alCerrar} data-testid="agendar-tarea">
            <form noValidate className="grid gap-4" aria-label="Agendar tarea" onSubmit={form.handleSubmit(enviar)}>
                <Campo etiqueta="Qué hará" maxLength={200} autoFocus error={errores.que?.message} {...form.register("que")} />
                <div className="grid grid-cols-2 gap-3">
                    <CampoHora etiqueta="Hora" error={errores.hora?.message} {...form.register("hora")} />
                    <CampoSelector etiqueta="Duración" {...form.register("duracion")}>
                        {DURACIONES.map((d) => (
                            <option key={d} value={d}>
                                {d < 60 ? `${d} min` : `${d / 60} h`}
                            </option>
                        ))}
                    </CampoSelector>
                </div>
                {error ? (
                    <Aviso tono="error" titulo="No se pudo agendar la tarea">
                        {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                    </Aviso>
                ) : null}
                <DialogoPie>
                    <DialogoCerrar asChild>
                        <Boton variante="contorno" disabled={form.formState.isSubmitting}>
                            Volver
                        </Boton>
                    </DialogoCerrar>
                    <BotonEnviar enviando={form.formState.isSubmitting} textoEnviando="Agendando…" faltan={faltan}>
                        Agendar tarea
                    </BotonEnviar>
                </DialogoPie>
            </form>
        </DialogoFormulario>
    );
}
