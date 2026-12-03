"use client";

import { cn, LogoIris } from "@iris/ui";
import type { ReactNode } from "react";
import type { AparienciaPublica } from "@/lib/apariencia/tema";
import { useApariencia } from "./proveedor-apariencia";

/*
 * La marca de la instalación en el inicio de sesión: el logo (o el de Iris), el nombre, el eslogan
 * y el fondo. Lo mismo pinta la vista previa de Administración › Apariencia (`VistaMarca`), así lo
 * que se ve antes de guardar es lo que verá la gente al entrar.
 */

/** Logo, marca y eslogan, arriba de la tarjeta de entrar. */
export function VistaMarca({ marca, eslogan, logo, className }: { marca: string; eslogan: string; logo: string | null; className?: string }) {
    return (
        <div data-slot="marca-inicio" className={cn("grid justify-items-center gap-2 text-center", className)}>
            {logo ? (
                // eslint-disable-next-line @next/next/no-img-element -- archivo de la API (o un blob: de la vista previa); next/image no aplica.
                <img src={logo} alt={`Logo de ${marca}`} className="h-12 w-auto max-w-[12rem] object-contain" data-testid="logo-inicio" />
            ) : (
                <LogoIris className="size-11" />
            )}
            <p className="text-lg leading-tight font-bold tracking-[-0.015em] break-words" data-testid="marca-inicio">
                {marca}
            </p>
            {eslogan ? (
                <p className="max-w-xs text-sm text-muted-foreground break-words" data-testid="eslogan-inicio">
                    {eslogan}
                </p>
            ) : null}
        </div>
    );
}

/** Estilo del fondo: la imagen cubre la pantalla (solo rutas de la API o un blob: local). */
export function estiloFondo(fondo: string | null): React.CSSProperties | undefined {
    return fondo ? { backgroundImage: `url("${fondo}")`, backgroundSize: "cover", backgroundPosition: "center" } : undefined;
}

/** Marco del inicio de sesión con el fondo de la instalación. */
export function FondoInicio({ children, apariencia }: { children: ReactNode; apariencia?: AparienciaPublica }) {
    const { apariencia: actual } = useApariencia();
    const a = apariencia ?? actual;
    return (
        <div className="flex min-h-dvh flex-col" style={estiloFondo(a.fondoLogin)} data-con-fondo={a.fondoLogin ? "true" : "false"} data-testid="fondo-inicio">
            {children}
        </div>
    );
}

/** La marca de la instalación, para el inicio de sesión. */
export function MarcaInicio({ className }: { className?: string }) {
    const { apariencia } = useApariencia();
    return <VistaMarca marca={apariencia.marca} eslogan={apariencia.eslogan} logo={apariencia.logoLogin} {...(className ? { className } : {})} />;
}

/** Pie con fondo propio cuando hay imagen de fondo (el texto nunca queda sobre la foto). */
export function PieInicio({ children }: { children: ReactNode }) {
    const { apariencia } = useApariencia();
    return (
        <footer className="grid justify-items-center px-4 pb-6">
            <div className={cn("grid justify-items-center gap-2 text-center text-xs text-muted-foreground", apariencia.fondoLogin && "rounded-[var(--iris-radio-tarjeta)] bg-[var(--iris-tarjeta)] px-4 py-2.5 shadow-[var(--iris-sombra-tarjeta)]")}>
                {children}
            </div>
        </footer>
    );
}
