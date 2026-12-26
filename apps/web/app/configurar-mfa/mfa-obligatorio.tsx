"use client";

import { Aviso, Boton, Esqueleto, Tarjeta } from "@iris/ui";
import { LogOut, ShieldAlert } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { FormularioMfa } from "@/componentes/cuenta/formulario-mfa";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { siguienteSeguro } from "@/lib/cuenta/sesion";
import { useLectura } from "@/lib/lectura";
import { rutaEntrar } from "@/lib/sesion";

/**
 * Pantalla obligatoria de un administrador sin MFA cuando la instalación lo exige
 * (`GET /yo` → `mfaPorConfigurar`). Solo deja configurarlo o cerrar sesión; al activarlo vuelve a
 * `siguiente`. Si ya no hace falta (lo activó en otra pestaña o se apagó el ajuste), sigue de largo.
 */
export function MfaObligatorio() {
    const router = useRouter();
    const params = useSearchParams();
    const siguiente = siguienteSeguro(params.get("siguiente"));
    const yo = useLectura((signal) => resolver(api().GET("/api/v1/yo", { signal })));
    const [saliendo, setSaliendo] = useState(false);
    const [errorSalir, setErrorSalir] = useState<unknown>(null);
    const sinSesion = yo.estado === "error" && yo.error instanceof ErrorApi && yo.error.estado === 401;
    const yaNoHaceFalta = yo.estado === "listo" && !yo.datos.mfaPorConfigurar && !yo.datos.usuario.mfaActivo;

    useEffect(() => {
        if (sinSesion) router.replace(rutaEntrar(siguiente, "expirada"));
        else if (yaNoHaceFalta) router.replace(siguiente);
    }, [sinSesion, yaNoHaceFalta, router, siguiente]);

    async function salir() {
        setSaliendo(true);
        setErrorSalir(null);
        try {
            await resolver(api().DELETE("/api/v1/sesion"));
        } catch (error) {
            if (!(error instanceof ErrorApi && error.estado === 401)) {
                setErrorSalir(error);
                setSaliendo(false);
                return;
            }
        }
        window.location.assign("/entrar");
    }

    if (yo.estado === "error" && !sinSesion) {
        return <ErrorLectura error={yo.error} reintentar={yo.reintentar} que="tu cuenta" />;
    }
    if (yo.estado !== "listo" || yaNoHaceFalta) {
        return (
            <Tarjeta className="grid gap-4 p-5 sm:p-6" aria-busy="true">
                <span className="sr-only" role="status">
                    Cargando tu cuenta…
                </span>
                <Esqueleto className="h-8 w-56" />
                <Esqueleto className="h-16" />
                <Esqueleto className="h-10 w-40" />
            </Tarjeta>
        );
    }

    const nombre = yo.datos.usuario.nombre.split(" ")[0] ?? yo.datos.usuario.nombre;
    return (
        <FormularioMfa
            obligatorio
            mfaActivo={yo.datos.usuario.mfaActivo}
            alCambiar={yo.reintentar}
            encabezado={
                <div className="grid gap-3">
                    <div className="grid gap-1.5">
                        <ShieldAlert aria-hidden className="size-6 text-warning" />
                        <h1 className="text-xl font-semibold tracking-[-0.015em]">Activa la verificación en dos pasos</h1>
                        <p className="text-sm text-muted-foreground">
                            Hola, {nombre}. Tu usuario administra Iris y esta instalación exige un código de tu teléfono, además de la
                            contraseña, para entrar. Actívala para continuar.
                        </p>
                    </div>
                    {errorSalir ? (
                        <Aviso tono="error" titulo="No se pudo cerrar la sesión">
                            {mensajeDeError(errorSalir).detalle}
                        </Aviso>
                    ) : null}
                </div>
            }
            alternativa={
                <Boton variante="fantasma" onClick={() => void salir()} disabled={saliendo}>
                    <LogOut />
                    {saliendo ? "Cerrando sesión…" : "Cerrar sesión"}
                </Boton>
            }
        />
    );
}
