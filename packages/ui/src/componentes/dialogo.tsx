"use client";

import { Modal } from "@heroui/react";
import { X } from "lucide-react";
import { createContext, use, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton } from "./boton";
import { CLASES_ISLA_ACCION } from "./panel-barra-accion";
import { Ranura } from "./ranura";

/*
 * Diálogo modal: el `Modal` de HeroUI (`Modal.Backdrop` + `Modal.Container` + `Modal.Dialog` +
 * `Modal.Heading`, sobre React Aria): foco contenido, Escape y tocar fuera cierran, el resto de la
 * página queda inerte y el foco vuelve al disparador. Panel de color sólido (la capa flotante del
 * tema) con borde y sombra, sobre un telón que oscurece lo de atrás. En el teléfono ocupa el ancho
 * y sube desde abajo.
 */

type ContextoDialogo = { abierto: boolean; cambiar: (abierto: boolean) => void };

const ContextoDialogo = createContext<ContextoDialogo | null>(null);

/** Estado de apertura de un `Dialogo` o `Hoja` (controlado con `open` o interno). */
export function useEstadoApertura({ open, defaultOpen = false, onOpenChange }: PropsDialogo): ContextoDialogo {
    const [interno, setInterno] = useState(defaultOpen);
    const controlado = open !== undefined;
    const abierto = controlado ? open : interno;
    const cambiar = useCallback(
        (valor: boolean) => {
            if (!controlado) setInterno(valor);
            onOpenChange?.(valor);
        },
        [controlado, onOpenChange],
    );
    return useMemo(() => ({ abierto, cambiar }), [abierto, cambiar]);
}

export type PropsDialogo = {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (abierto: boolean) => void;
    children?: ReactNode;
};

export function Dialogo({ children, ...props }: PropsDialogo) {
    const estado = useEstadoApertura(props);
    return <ContextoDialogo value={estado}>{children}</ContextoDialogo>;
}

export function useDialogo(): ContextoDialogo {
    const contexto = use(ContextoDialogo);
    if (!contexto) throw new Error("DialogoContenido, DialogoDisparador y DialogoCerrar van dentro de <Dialogo>.");
    return contexto;
}

/** Abre o cierra el diálogo con un clic; con `asChild` usa al hijo (p. ej. un `Boton`). */
function Interruptor({ abrir, asChild, contexto, onClick, children, ...props }: ComponentProps<"button"> & { abrir: boolean; asChild?: boolean; contexto: ContextoDialogo }) {
    const alClic = (evento: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(evento);
        if (!evento.defaultPrevented) contexto.cambiar(abrir);
    };
    const extra = abrir ? { "aria-haspopup": "dialog" as const, "aria-expanded": contexto.abierto } : {};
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

export type PropsDisparador = ComponentProps<"button"> & { asChild?: boolean };

export function DialogoDisparador(props: PropsDisparador) {
    return <Interruptor abrir contexto={useDialogo()} {...props} />;
}

export function DialogoCerrar(props: PropsDisparador) {
    return <Interruptor abrir={false} contexto={useDialogo()} {...props} />;
}

/**
 * Emula `onOpenAutoFocus` (antes de Radix): al abrir, llama al manejador con un evento cuyo
 * `target` es el diálogo; si hace `preventDefault`, el foco queda donde el manejador lo puso.
 */
function FocoAlAbrir({ alAbrir }: { alAbrir: ((evento: Event) => void) | undefined }) {
    const ancla = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const dialogo = ancla.current?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]');
        if (!dialogo || !alAbrir) return;
        const evento = new Event("iris.foco-al-abrir", { cancelable: true });
        dialogo.addEventListener(evento.type, alAbrir, { once: true });
        dialogo.dispatchEvent(evento);
        // `alAbrir` cambia en cada render del padre: solo cuenta el de la apertura.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <span ref={ancla} hidden />;
}

/*
 * Solo hay animación de entrada. Al cerrar, la capa se desmonta en el acto (sin animación de
 * salida): con salida animada el foco seguiría ~100 ms dentro de la capa que se va y un Escape o
 * un clic inmediato le llegaría a ella y no a la de abajo.
 */

/** Telón de HeroUI (`modal__backdrop--opaque`): oscurece todo lo de la página. */
export const clasesFondo = "data-exiting:animate-none data-exiting:transition-none";

/**
 * Contenedor de HeroUI (`modal__container`): en el teléfono pegado abajo y a lo ancho; desde `sm`,
 * centrado. Sin animación de salida.
 */
export const clasesContenedor = "p-0 sm:p-10 data-exiting:animate-none motion-reduce:animate-none";

/**
 * Panel (`modal__dialog`, la capa flotante sólida): hoja inferior en el teléfono, tarjeta centrada
 * desde `sm`, con su propio desplazamiento si el contenido es largo.
 */
export function clasesPanel(ancho: string): string {
    return cn(
        "flex max-h-[92dvh] w-full max-w-none min-h-0 flex-col gap-4 overflow-y-auto p-5",
        "rounded-t-[var(--hx-radius-card)] rounded-b-none sm:rounded-[var(--hx-radius-card)]",
        ancho,
    );
}

export type PropsDialogoContenido = Omit<ComponentProps<"div">, "title" | "role"> & {
    titulo: ReactNode;
    descripcion?: ReactNode;
    etiquetaCerrar?: string;
    role?: "dialog" | "alertdialog";
    /** Al abrir: `preventDefault` deja el foco donde lo ponga el manejador (p. ej. en la búsqueda). */
    onOpenAutoFocus?: (evento: Event) => void;
    /**
     * `false`: ni Escape ni tocar fuera lo cierran y no hay «X» (p. ej. tras un 429 que cerró la
     * sesión). Solo se sale por las acciones del propio diálogo.
     */
    cerrable?: boolean;
    /** Tarjeta centrada también en el teléfono (confirmaciones cortas), no hoja pegada abajo. */
    centrado?: boolean;
};

export function DialogoContenido({ titulo, descripcion, etiquetaCerrar = "Cerrar", className, children, role, onOpenAutoFocus, cerrable = true, centrado = false, ...props }: PropsDialogoContenido) {
    const { abierto, cambiar } = useDialogo();
    const idDescripcion = useId();
    return (
        <Modal.Backdrop isOpen={abierto} onOpenChange={cambiar} isDismissable={cerrable} isKeyboardDismissDisabled={!cerrable} variant="opaque" className={clasesFondo}>
            <Modal.Container placement={centrado ? "center" : "auto"} scroll="inside" className={centrado ? cn(clasesContenedor, "p-4") : clasesContenedor}>
                <Modal.Dialog
                    role={role ?? "dialog"}
                    aria-describedby={descripcion ? idDescripcion : undefined}
                    className={clasesPanel(cn("sm:w-[min(36rem,calc(100vw-2rem))]", centrado && "w-[min(24rem,calc(100vw-2rem))] rounded-[var(--hx-radius-card)]", className))}
                    {...props}
                >
                    <SinPieFlotante>
                        <FocoAlAbrir alAbrir={onOpenAutoFocus} />
                        <div className="flex items-start justify-between gap-3">
                            <div className="grid gap-1">
                                <Modal.Heading className="text-lg font-semibold tracking-[-0.015em]">{titulo}</Modal.Heading>
                                {descripcion ? (
                                    <p id={idDescripcion} className="text-sm text-muted-foreground">
                                        {descripcion}
                                    </p>
                                ) : null}
                            </div>
                            {cerrable ? (
                                <Boton variante="fantasma" tamano="icono-sm" aria-label={etiquetaCerrar} title={etiquetaCerrar} onClick={() => cambiar(false)}>
                                    <X />
                                </Boton>
                            ) : null}
                        </div>
                        {children}
                    </SinPieFlotante>
                </Modal.Dialog>
            </Modal.Container>
        </Modal.Backdrop>
    );
}

/**
 * El pie de acciones como isla flotante dentro de lo que se desplaza (la hoja lateral): la isla de
 * acción de Iris (`CLASES_ISLA_ACCION`) pegada abajo (`sticky`) a 12 px de los bordes del panel y
 * sobre la zona segura. El contenido pasa por debajo al desplazarse y, al final, queda encima de
 * ella (la isla ocupa su lugar en el flujo: nunca tapa el último campo). Con contenido corto baja al
 * fondo (`mt-auto`). El margen lateral se mide desde `--hoja-px`, el del cuerpo de la hoja.
 */
export const CLASES_PIE_FLOTANTE = cn(
    "sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 mt-auto mb-3 mx-[calc(0.75rem-var(--hoja-px,1rem))] flex min-w-0 flex-wrap items-center justify-end gap-2 p-2",
    "[&_.button]:h-11 max-sm:[&_.button]:min-w-0 max-sm:[&_.button]:flex-1",
    CLASES_ISLA_ACCION,
);

/**
 * Dentro de una hoja lateral, `DialogoPie` es la isla flotante (`CLASES_PIE_FLOTANTE`). El
 * contexto cruza los portales, así que cada capa que pinta lo suyo encima (un modal, una
 * confirmación, un panel emergente) lo vuelve a apagar con `SinPieFlotante`.
 */
export const ContextoPieFlotante = createContext(false);

/** Corta el pie flotante de una hoja de atrás: un modal abierto desde ella pinta su fila de botones. */
export function SinPieFlotante({ children }: { children: ReactNode }) {
    return <ContextoPieFlotante value={false}>{children}</ContextoPieFlotante>;
}

/**
 * Botones al pie del diálogo: en el teléfono, apilados con la acción principal arriba. Dentro del
 * cuerpo de una `Hoja` (un `PanelProtegido`) es la isla flotante de acciones, pegada abajo y siempre
 * a la vista; sigue dentro del `<form>`, así que «Guardar» lo envía.
 */
export function DialogoPie({ className, ...props }: ComponentProps<"div">) {
    const flotante = use(ContextoPieFlotante);
    return (
        <div
            data-slot="dialogo-pie"
            data-flotante={flotante || undefined}
            className={cn(
                flotante
                    ? [
                          CLASES_PIE_FLOTANTE,
                          // «Falta…» arriba a lo ancho en el teléfono; a la izquierda de los botones desde `sm`.
                          "[&_[data-slot=falta]]:order-first [&_[data-slot=falta]]:basis-full [&_[data-slot=falta]]:px-2 [&_[data-slot=falta]]:pt-1 sm:[&_[data-slot=falta]]:mr-auto sm:[&_[data-slot=falta]]:basis-auto sm:[&_[data-slot=falta]]:flex-1 sm:[&_[data-slot=falta]]:pt-0",
                      ]
                    : "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
                className,
            )}
            {...props}
        />
    );
}
