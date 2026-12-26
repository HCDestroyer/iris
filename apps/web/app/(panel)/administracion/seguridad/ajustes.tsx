"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, FormularioPagina, Interruptor, liberarProteccion, SeccionFormulario } from "@iris/ui";
import { CircleCheck, KeyRound, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { CargaRegistro } from "@/componentes/carga-registro";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import {
    type AjustesSeguridad,
    entradaSeguridad,
    esquemaAjustesSeguridad,
    guardarAjustesSeguridad,
    leerAjustesSeguridad,
    PERMISO_CONFIGURAR_SEGURIDAD,
    textoAdminsSinMfa,
    textoAvisoSeguridad,
    type ValoresSeguridad,
    valoresSeguridad,
} from "@/lib/seguridad/ajustes";
import { useSesion } from "@/lib/sesion";

/**
 * `/administracion/seguridad`: exigir la verificación en dos pasos a los administradores que entran
 * con contraseña. Es de toda la instalación: la ve y la cambia quien opera en todas las empresas.
 */
export function AjustesSeguridadPantalla() {
    const { yo } = useSesion();
    if (!yo.todasLasEmpresas) {
        return (
            <Aviso tono="warning" titulo="Sin permiso para ver la seguridad" data-testid="seguridad-sin-alcance">
                Es de toda la instalación: la configura quien opera en todas las empresas. Pídeselo a un administrador.
            </Aviso>
        );
    }
    return <Carga />;
}

function Carga() {
    const lectura = useLectura((signal) => leerAjustesSeguridad(signal));
    return (
        <CargaRegistro lectura={lectura} que="los ajustes de seguridad" noEncontrado="Los ajustes de seguridad no están disponibles">
            {(a) => <Formulario key={a.version} ajustes={a} alCambiar={lectura.reemplazar} />}
        </CargaRegistro>
    );
}

function Formulario({ ajustes, alCambiar }: { ajustes: AjustesSeguridad; alCambiar: (a: AjustesSeguridad) => void }) {
    const router = useRouter();
    const { puede, yo } = useSesion();
    const configura = puede([PERMISO_CONFIGURAR_SEGURIDAD]);
    const clave = useClaveIdempotencia();
    const [error, setError] = useState<unknown>(null);
    const form = useForm<ValoresSeguridad>({ resolver: zodResolver(esquemaAjustesSeguridad), defaultValues: valoresSeguridad(ajustes) });
    const conflicto = error instanceof ErrorApi && error.estado === 409;
    const sinMfaPropio = error instanceof ErrorApi && error.codigo === "mfa_propio_requerido";

    async function guardar(v: ValoresSeguridad) {
        setError(null);
        if (!form.formState.isDirty) {
            avisar({ titulo: "Los ajustes ya estaban así" });
            return;
        }
        try {
            const guardado = await guardarAjustesSeguridad(entradaSeguridad(ajustes, v), clave.actual());
            clave.renovar();
            avisar({ titulo: textoAvisoSeguridad(guardado) });
            await liberarProteccion();
            alCambiar(guardado);
        } catch (e) {
            clave.trasError(e);
            setError(e);
        }
    }

    return (
        <FormularioPagina
            tarjetaUnica
            titulo="Seguridad"
            descripcion="Cómo entran a Iris quienes la administran. Vale para todas las empresas."
            alEnviar={form.handleSubmit(guardar)}
            navegar={router.push}
            volverA="/administracion"
            alDescartar={() => form.reset(valoresSeguridad(ajustes))}
            sucio={form.formState.isDirty}
            barra={{
                enviando: form.formState.isSubmitting,
                ...(configura ? {} : { faltan: ["el permiso"], motivo: "Puedes verlos, pero no tienes permiso para cambiarlos." }),
                ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Alguien más cambió los ajustes: recarga para ver el cambio." } : {}),
            }}
            estado={
                !ajustes.mfaDisponible ? (
                    <Aviso tono="warning" icono={ShieldAlert} titulo="La verificación en dos pasos no está disponible en este servidor" data-testid="seguridad-sin-mfa">
                        Falta la clave de cifrado del servidor (IRIS_CLAVE_CIFRADO): nadie puede activarla y no se exige aunque el ajuste esté
                        encendido. Avisa a quien administra el servidor.
                    </Aviso>
                ) : ajustes.adminsSinMfa === 0 ? (
                    <Aviso tono="success" icono={CircleCheck} titulo={textoAdminsSinMfa(0)} data-testid="seguridad-admins" />
                ) : (
                    <Aviso tono="warning" icono={KeyRound} titulo={textoAdminsSinMfa(ajustes.adminsSinMfa)} data-testid="seguridad-admins">
                        {ajustes.mfaObligatorioAdmins
                            ? "La próxima vez que entren con su contraseña, Iris les pedirá activarla antes de dejarlos seguir."
                            : "Si exiges la verificación, la próxima vez que entren con su contraseña tendrán que activarla antes de seguir."}
                    </Aviso>
                )
            }
            error={
                error ? (
                    <Aviso
                        tono="error"
                        titulo={conflicto ? "Alguien más cambió los ajustes" : sinMfaPropio ? "Primero activa tu verificación en dos pasos" : "No se pudo guardar"}
                    >
                        {conflicto
                            ? "Recarga la página para ver el cambio."
                            : sinMfaPropio
                              ? "Si la exiges sin tenerla, tu propia sesión quedaría limitada a configurarla. Actívala en Mi cuenta › Verificación en dos pasos."
                              : mensajeDeError(error).detalle}
                    </Aviso>
                ) : null
            }
        >
            <SeccionFormulario titulo="Verificación en dos pasos">
                <Interruptor
                    etiqueta="Exigir la verificación en dos pasos a los administradores"
                    ayuda={`Quien tiene permisos de administración (usuarios, roles, tokens, integraciones…) y entra con contraseña sin la verificación en dos pasos solo podrá activarla; después sigue normal. No cambia a los demás usuarios ni a los tokens.${yo.usuario.mfaActivo ? "" : " Tú todavía no la tienes: actívala antes de exigirla."}`}
                    alFinal
                    disabled={!configura}
                    {...form.register("mfaObligatorioAdmins")}
                />
            </SeccionFormulario>
        </FormularioPagina>
    );
}
