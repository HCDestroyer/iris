"use client";

import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { FormularioMfa } from "@/componentes/cuenta/formulario-mfa";
import { useSesion } from "@/lib/sesion";

/** «Mi cuenta › Verificación en dos pasos» dentro del panel (componentes/cuenta/formulario-mfa.tsx). */
export function ConfigurarMfa() {
    const { yo, refrescarSesion } = useSesion();
    return (
        <FormularioMfa
            mfaActivo={yo.usuario.mfaActivo}
            alCambiar={refrescarSesion}
            encabezado={<EncabezadoPagina titulo="Verificación en dos pasos" descripcion="Un código de tu teléfono, además de la contraseña, para entrar a Iris." />}
        />
    );
}
