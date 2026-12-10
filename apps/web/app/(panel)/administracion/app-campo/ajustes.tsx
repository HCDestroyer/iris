"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, FormularioPagina, GrupoOpciones, Interruptor, SeccionFormulario } from "@iris/ui";
import { CircleCheck, Hourglass, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { PastillasEmpresa } from "@/componentes/ajustes/marco";
import { CargaRegistro } from "@/componentes/carga-registro";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import {
    type AjustesCampo,
    entradaDe,
    esquemaAjustesCampo,
    guardarAjustesCampo,
    leerAjustesCampo,
    type ModoActivacion,
    MODOS_ACTIVACION,
    textoAvisoAjustesCampo,
    TEXTO_MODO,
    valoresDe,
} from "@/lib/campo/ajustes";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";

const ICONO_MODO = { al_cerrar: Zap, exigir_lista: CircleCheck, pendiente_agente: Hourglass } as const;

/** `/administracion/app-campo`: lo que la app de campo pide o permite al técnico en la empresa activa. */
export function AjustesAppCampo() {
    const lectura = useLectura((signal) => leerAjustesCampo(signal));
    return (
        <CargaRegistro lectura={lectura} que="los ajustes de campo" noEncontrado="Sin ajustes">
            {(a) => <Formulario inicial={a} />}
        </CargaRegistro>
    );
}

function Formulario({ inicial }: { inicial: AjustesCampo }) {
    const router = useRouter();
    const clave = useClaveIdempotencia();
    // La versión que se manda: la del último guardado (sin volver a leer).
    const [ajustes, setAjustes] = useState(inicial);
    const [error, setError] = useState<unknown>(null);
    const form = useForm({ resolver: zodResolver(esquemaAjustesCampo), defaultValues: valoresDe(inicial) });
    const modo = useWatch({ control: form.control, name: "activacionModo" });
    const conflicto = error instanceof ErrorApi && error.estado === 409;
    const sinCambios = error instanceof ErrorApi && error.codigo === "sin_cambios";
    return (
        <FormularioPagina
            titulo="App de campo"
            descripcion="Lo que la app pide o permite a los técnicos de esta empresa al trabajar y al cerrar una orden."
            accionTitulo={<PastillasEmpresa />}
            alEnviar={form.handleSubmit(async (d) => {
                setError(null);
                // Nada cambió: no se manda (la API respondería 422 sin_cambios).
                if (!form.formState.isDirty) {
                    avisar({ titulo: "Los ajustes ya estaban así" });
                    return;
                }
                try {
                    const r = await guardarAjustesCampo(entradaDe(ajustes.version, d), clave.actual());
                    clave.renovar();
                    setAjustes(r);
                    form.reset(valoresDe(r));
                    avisar({ titulo: textoAvisoAjustesCampo(r) });
                } catch (e) {
                    clave.trasError(e);
                    setError(e);
                }
            })}
            navegar={router.push}
            volverA="/administracion"
            sucio={form.formState.isDirty}
            tarjetaUnica
            estado={
                sinCambios ? (
                    <Aviso tono="info" titulo="No había nada que guardar">
                        Los ajustes ya estaban así.
                    </Aviso>
                ) : ajustes.porDefecto ? (
                    <Aviso tono="info" titulo="Son los de fábrica">
                        La empresa todavía no los ha cambiado: todo apagado y la activación al cerrar.
                    </Aviso>
                ) : null
            }
            barra={{
                enviando: form.formState.isSubmitting,
                ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Alguien más cambió los ajustes: vuelve a abrirlos." } : {}),
            }}
            error={
                error && !sinCambios ? (
                    <Aviso tono="error" titulo={conflicto ? "Alguien más cambió los ajustes" : "No se pudo guardar"}>
                        {conflicto ? "Recarga la página para ver el cambio." : mensajeDeError(error).titulo}
                    </Aviso>
                ) : null
            }
        >
            <SeccionFormulario titulo="Al cerrar una orden" descripcion="Qué tiene que estar listo antes de que el técnico cierre.">
                <Interruptor
                    etiqueta="Exigir las claves de los equipos"
                    ayuda="En una instalación o una visita, el técnico no puede saltar el paso «Claves de los equipos»: anota al menos una. Solo aplica con Argos en el contrato 0.16.0 o más nuevo."
                    alFinal
                    {...form.register("cierreExigeClaves")}
                />
                <GrupoOpciones<ModoActivacion>
                    leyenda="Activación del servicio en una instalación"
                    nombre="activacionModo"
                    apiladas
                    ayuda="Solo aplica si Argos puede activar servicios en la empresa. Una plantilla de formulario puede cambiarlo."
                    valor={modo}
                    alCambiar={(v) => form.setValue("activacionModo", v, { shouldDirty: true })}
                    opciones={MODOS_ACTIVACION.map((m) => ({ valor: m, etiqueta: TEXTO_MODO[m].etiqueta, detalle: TEXTO_MODO[m].detalle, icono: ICONO_MODO[m] }))}
                />
                {modo === "exigir_lista" ? (
                    <Interruptor
                        etiqueta="Exigir también la bienvenida"
                        ayuda="Además del servicio activo, el cierre espera que la bienvenida al cliente haya salido (o que no salga porque el cliente no acepta avisos)."
                        alFinal
                        {...form.register("cierreExigeBienvenida")}
                    />
                ) : null}
            </SeccionFormulario>
            <SeccionFormulario titulo="Órdenes libres">
                <Interruptor
                    etiqueta="Los técnicos toman órdenes libres"
                    ayuda="El técnico ve las órdenes pendientes y sin técnico de su cuadrilla o de las zonas que atiende, y puede tomar una desde la app. Necesita conexión."
                    alFinal
                    {...form.register("tecnicosTomanLibres")}
                />
            </SeccionFormulario>
        </FormularioPagina>
    );
}
