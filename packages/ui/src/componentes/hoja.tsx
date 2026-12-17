"use client";

import { Drawer } from "@heroui/react";
import { X } from "lucide-react";
import { createContext, use, useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton } from "./boton";
import { useEstadoApertura, type PropsDialogo } from "./dialogo";
import { Ranura } from "./ranura";

/*
 * Panel lateral: el `Drawer` de HeroUI (`Drawer.Backdrop` + `Drawer.Content` + `Drawer.Dialog` +
 * `Drawer.Heading`, sobre React Aria). Panel de color sólido (la capa flotante del tema) con borde
 * y sombra, siempre sobre un telón que oscurece lo de atrás. Para el menú «Más» del teléfono y las
 * acciones de una ficha (`PanelProtegido`). Se puede cerrar arrastrándolo hacia su lado.
 *
 * Tres franjas (pedido del PM, dic. 2026: los botones quedaban al final del contenido y solo se
 * veían bajando): el encabezado fijo arriba, el cuerpo con su propio desplazamiento y el pie de
 * acciones fijo abajo, siempre a la vista. El pie es la ranura `pie`; un `DialogoPie` dentro del
 * cuerpo (los botones de un `<form>`, que tienen que quedar dentro del formulario para enviarlo)
 * también se pega abajo (`estilos.css`, `[data-slot="hoja-cuerpo"]`). El pie respeta la zona
 * segura del teléfono, y con el teclado abierto la ventana se encoge (`interactiveWidget`) y el pie
 * queda encima de él.
 */

type ContextoHoja = ReturnType<typeof useEstadoApertura>;

const ContextoHoja = createContext<ContextoHoja | null>(null);

function useHoja(): ContextoHoja {
    const contexto = use(ContextoHoja);
    if (!contexto) throw new Error("HojaContenido, HojaDisparador y HojaCerrar van dentro de <Hoja>.");
    return contexto;
}

export function Hoja({ children, ...props }: PropsDialogo) {
    const estado = useEstadoApertura(props);
    return <ContextoHoja value={estado}>{children}</ContextoHoja>;
}

type PropsBotonHoja = ComponentProps<"button"> & { asChild?: boolean };

function Interruptor({ abrir, asChild, onClick, children, ...props }: PropsBotonHoja & { abrir: boolean }) {
    const { abierto, cambiar } = useHoja();
    const alClic = (evento: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(evento);
        if (!evento.defaultPrevented) cambiar(abrir);
    };
    const extra = abrir ? { "aria-haspopup": "dialog" as const, "aria-expanded": abierto } : {};
    if (asChild) {
        return (
            <Ranura {...extra} {...(props as ComponentProps<typeof Ranura>)} onClick={alClic as ComponentProps<typeof Ranura>["onClick"]}>
                {children}
            </Ranura>
        );
    }
    return (
        <button type="button" {...extra} {...props} onClick={alClic}>
            {children}
        </button>
    );
}

export function HojaDisparador(props: PropsBotonHoja) {
    return <Interruptor abrir {...props} />;
}

export function HojaCerrar(props: PropsBotonHoja) {
    return <Interruptor abrir={false} {...props} />;
}

export type PropsHojaContenido = Omit<ComponentProps<"div">, "title" | "role"> & {
    titulo: ReactNode;
    /** Bajo el título (p. ej. «TK-000101 · Sin internet»); describe el panel. */
    descripcion?: ReactNode;
    /** Texto del botón de cerrar para lectores de pantalla. */
    etiquetaCerrar?: string;
    lado?: "izquierda" | "derecha";
    /**
     * Se acepta por compatibilidad y ya no cambia nada: toda hoja lleva su telón oscurecido (sin
     * telón, el panel se confundía con la página de atrás).
     */
    fondo?: "opaco" | "transparente";
    /** Acciones fijas al pie, fuera de lo que se desplaza (guardar, cancelar, la acción principal). */
    pie?: ReactNode;
    /** Clases del cuerpo que se desplaza (p. ej. `px-0` si el contenido trae su propio margen). */
    claseCuerpo?: string;
};

export function HojaContenido({ titulo, descripcion, etiquetaCerrar = "Cerrar", lado = "izquierda", fondo, pie, claseCuerpo, className, children, ...props }: PropsHojaContenido) {
    void fondo; // ya no cambia nada: ver `PropsHojaContenido.fondo`.
    const { abierto, cambiar } = useHoja();
    const idDescripcion = useId();
    const izquierda = lado === "izquierda";
    return (
        // Sin animación de salida (como `Dialogo`): la capa se desmonta en el acto al cerrar.
        <Drawer.Backdrop isOpen={abierto} onOpenChange={cambiar} isDismissable variant="opaque" className="data-exiting:transition-none">
            <Drawer.Content placement={izquierda ? "left" : "right"}>
                <Drawer.Dialog
                    data-slot="hoja"
                    className={cn(
                        // El diálogo no se desplaza: lo hace solo el cuerpo (encabezado y pie quedan fijos).
                        "flex h-full max-h-dvh min-h-0 w-[min(20rem,85vw)] flex-col overflow-hidden p-0 sm:w-[min(20rem,85vw)]",
                        "rounded-[var(--hx-radius-card)]",
                        izquierda ? "rounded-l-none" : "rounded-r-none",
                        className,
                    )}
                    // El arrastre para cerrar es horizontal: el contenido sigue desplazándose en vertical.
                    style={{ touchAction: "pan-y" }}
                    {...(descripcion ? { "aria-describedby": idDescripcion } : {})}
                    {...props}
                >
                    <div data-slot="hoja-encabezado" className="flex flex-none items-start justify-between gap-2 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-2">
                        <div className="grid min-w-0 gap-0.5">
                            <Drawer.Heading className="text-base font-semibold">{titulo}</Drawer.Heading>
                            {descripcion ? (
                                <p id={idDescripcion} className="text-sm break-words text-muted-foreground">
                                    {descripcion}
                                </p>
                            ) : null}
                        </div>
                        <Boton variante="fantasma" tamano="icono-sm" aria-label={etiquetaCerrar} title={etiquetaCerrar} onClick={() => cambiar(false)}>
                            <X />
                        </Boton>
                    </div>
                    <div data-slot="hoja-cuerpo" className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-4", pie ? "pb-4" : "pb-[max(1rem,env(safe-area-inset-bottom))]", claseCuerpo)}>
                        {children}
                    </div>
                    {pie ? (
                        <footer data-slot="hoja-pie" className="flex flex-none flex-col-reverse gap-2 border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end">
                            {pie}
                        </footer>
                    ) : null}
                </Drawer.Dialog>
            </Drawer.Content>
        </Drawer.Backdrop>
    );
}
