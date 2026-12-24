import { FlaskConical } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../utilidades";
import { AlertaAviso } from "./aviso-alerta";
import { fondoAvisoPorTono, textoPorTono } from "./tonos";

const TEXTO = "Datos ficticios: no sale ningún mensaje, correo ni aviso.";

export type PropsFranjaDemo = Omit<ComponentProps<"div">, "title" | "children"> & {
    /**
     * `franja`: a todo lo ancho, con el texto (arriba de una pantalla). `chip`: solo «Demo», en una
     * cápsula para el encabezado del panel y de `/campo` (cabe a 390 px); el texto va en su nombre accesible.
     */
    forma?: "franja" | "chip";
};

/**
 * Franja «Demo» cuando la empresa activa es de prueba (`empresaActiva.demo` de `GET /yo`): ícono +
 * texto + color de atención, a todo lo ancho y sin cerrar, para que nadie confunda el demo con la
 * operación real. Es el `Alert` de HeroUI (vía `AlertaAviso`) en una sola línea, con
 * `role="status"`. Va arriba del marco del panel y de `/campo`; la app nativa tiene la suya.
 */
export function FranjaDemo({ forma = "franja", className, ...props }: PropsFranjaDemo) {
    const chip = forma === "chip";
    return (
        <AlertaAviso
            data-slot="franja-demo"
            role="status"
            aria-label={chip ? `Instalación de demostración. ${TEXTO}` : "Instalación de demostración"}
            data-forma={forma}
            {...props}
            status="warning"
            indicador={<FlaskConical aria-hidden className="size-4" />}
            titulo={
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <strong className="font-semibold">Demo</strong>
                    {chip ? null : <span className="min-w-0 truncate font-normal text-foreground">{TEXTO}</span>}
                </span>
            }
            claseTitulo={textoPorTono.warning}
            className={cn(
                "shrink-0 items-center border-0 text-sm",
                chip ? "w-auto gap-1.5 rounded-full px-2.5 py-1" : "w-full rounded-none px-4 py-1.5",
                fondoAvisoPorTono.warning,
                className,
            )}
        />
    );
}
