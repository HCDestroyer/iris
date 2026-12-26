"use client";

import { Boton, ErrorFormulario } from "@iris/ui";
import { RotateCw } from "lucide-react";
import { mensajeDeError } from "@/lib/api/errores";
import { errorDeCliente } from "@/lib/clientes/errores";
import { errorExterno, textoEspera } from "@/lib/directorio/directorio";

type PropsErrorAlta = {
    error: unknown;
    que: string;
    /** El cliente es de otro servidor Argos: vale el mensaje de la API. */
    externo?: boolean;
    /** Segundos que faltan para poder reintentar (429 del directorio, `useEspera`). */
    espera?: number;
};

/**
 * Error del servidor al crear un ticket u orden con cliente de Argos: los de la verificación del
 * cliente (otra empresa, Argos caído, cuota) en palabras claras y con «Reintentar» (vuelve a
 * enviar el formulario) cuando sirve; el resto, título y detalle del problem+json.
 */
export function ErrorAlta({ error, que, externo = false, espera = 0 }: PropsErrorAlta) {
    const cliente = externo ? null : errorDeCliente(error);
    if (cliente) {
        return (
            <ErrorFormulario
                titulo={cliente.titulo}
                detalle={cliente.detalle}
                accion={
                    cliente.reintentable ? (
                        <Boton type="submit" variante="secundario" tamano="sm">
                            <RotateCw />
                            Reintentar
                        </Boton>
                    ) : undefined
                }
            />
        );
    }
    const m = mensajeDeError(error);
    if (externo && errorExterno(error).reintentable) {
        return (
            <ErrorFormulario
                titulo={`No se pudo crear ${que}`}
                detalle={m.detalle ?? m.titulo}
                accion={
                    <Boton type="submit" variante="secundario" tamano="sm" disabled={espera > 0}>
                        <RotateCw />
                        {espera > 0 ? `Reintentar en ${textoEspera(espera)}` : "Reintentar"}
                    </Boton>
                }
            />
        );
    }
    return <ErrorFormulario titulo={`No se pudo crear ${que}`} detalle={[m.titulo, m.detalle].filter(Boolean).join(". ")} />;
}

/** Mensaje junto al selector de cliente cuando el error es del cliente elegido. */
export function errorEnCliente(error: unknown): string | undefined {
    return errorDeCliente(error)?.enCliente ? "Este cliente o servicio no es de la empresa activa: elige otro." : undefined;
}
