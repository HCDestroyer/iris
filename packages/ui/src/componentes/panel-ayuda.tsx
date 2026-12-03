"use client";

import { Drawer } from "@heroui/react";
import { X } from "lucide-react";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { cn } from "../utilidades";
import { Boton } from "./boton";
import { PanelLateral } from "./panel-lateral";

/*
 * Ayuda en contexto (pedido del PM, dic. 2026): el «?» del manual (`BotonManual`) ya no saca de la
 * pantalla. Abre la sección del manual de esa pantalla encima de lo que se estaba haciendo:
 *
 * - Escritorio (desde `sm`): `PanelLateral` sin telón a la derecha (no es un formulario: la
 *   pantalla sigue a la vista y usable).
 * - Teléfono: hoja que sube desde abajo, a pantalla casi completa (el `Drawer` de HeroUI con
 *   `placement="bottom"`), con su asa y «Cerrar».
 *
 * Se cierra con Escape, con «Cerrar» y al cambiar de ruta (`ProveedorAyuda ruta`), y el foco vuelve
 * al «?» que la abrió. `@iris/ui` no conoce el manual: el contenido lo pone la app
 * (`ProveedorAyuda renderizar`), que arma la sección con `PanelAyuda`.
 */

const CONSULTA_ESCRITORIO = "(min-width: 640px)";

function suscribirEscritorio(avisar: () => void): () => void {
    const consulta = window.matchMedia(CONSULTA_ESCRITORIO);
    consulta.addEventListener("change", avisar);
    return () => consulta.removeEventListener("change", avisar);
}

/** ¿Pantalla de escritorio (desde `sm`)? En el servidor, no (el panel se abre solo en el cliente). */
function useEsEscritorio(): boolean {
    return useSyncExternalStore(
        suscribirEscritorio,
        () => window.matchMedia(CONSULTA_ESCRITORIO).matches,
        () => false,
    );
}

export type PropsPanelAyuda = {
    abierto: boolean;
    alCerrar: () => void;
    /** Título de la sección («Bandeja de tickets»); también nombra el panel. */
    titulo: string;
    /** Bajo la cabecera, fijo (el buscador del manual). */
    encabezado?: ReactNode;
    /** Al pie, fijo (el enlace «Abrir el manual completo»). */
    pie?: ReactNode;
    children: ReactNode;
    className?: string;
};

/**
 * El contenedor de la ayuda: cabecera «Ayuda» con el título y «Cerrar», el buscador fijo, la
 * sección que se desplaza por dentro y el pie. Panel lateral sin telón en escritorio; hoja inferior
 * a pantalla casi completa en el teléfono.
 */
export function PanelAyuda({ abierto, alCerrar, titulo, encabezado, pie, children, className }: PropsPanelAyuda) {
    const escritorio = useEsEscritorio();
    const etiqueta = `Ayuda: ${titulo}`;
    const cuerpo = (
        <>
            {encabezado ? <div className="flex-none px-4 pb-3">{encabezado}</div> : null}
            <div data-slot="ayuda-cuerpo" className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain px-4 pb-4">
                {children}
            </div>
            {pie ? <footer className="flex flex-none items-center gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{pie}</footer> : null}
        </>
    );
    const cabecera = (titular: ReactNode) => (
        <header className="flex flex-none items-start gap-3 px-4 pt-4 pb-3">
            <div className="grid min-w-0 flex-1 gap-1">
                <p className="text-[0.6875rem] font-bold tracking-[0.06em] text-[var(--iris-texto-apagado)] uppercase">Ayuda</p>
                {titular}
            </div>
            <Boton variante="fantasma" tamano="icono-sm" aria-label="Cerrar la ayuda" title="Cerrar" onClick={alCerrar} data-foco-inicial>
                <X />
            </Boton>
        </header>
    );
    const claseTitulo = "text-lg leading-tight font-semibold tracking-[-0.015em] break-words";

    if (escritorio) {
        return (
            <PanelLateral abierto={abierto} alCerrar={alCerrar} etiqueta={etiqueta} data-slot="panel-ayuda" className={className}>
                {cabecera(<h2 className={claseTitulo}>{titulo}</h2>)}
                {cuerpo}
            </PanelLateral>
        );
    }
    return (
        <Drawer.Backdrop isOpen={abierto} onOpenChange={(a) => (a ? undefined : alCerrar())} isDismissable variant="opaque" className="data-exiting:transition-none">
            <Drawer.Content placement="bottom">
                <Drawer.Dialog
                    aria-label={etiqueta}
                    data-slot="panel-ayuda"
                    data-hoja="inferior"
                    className={cn(
                        "flex h-[92dvh] max-h-[92dvh] w-full min-w-0 flex-col overflow-hidden p-0",
                        "rounded-t-[var(--iris-radio-isla)] border-t border-border bg-[var(--overlay)] text-[var(--overlay-foreground)]",
                        className,
                    )}
                >
                    <Drawer.Handle className="mx-auto mt-2 flex-none" />
                    {cabecera(<Drawer.Heading className={claseTitulo}>{titulo}</Drawer.Heading>)}
                    {cuerpo}
                </Drawer.Dialog>
            </Drawer.Content>
        </Drawer.Backdrop>
    );
}

/** Lo que el «?» pide abrir: la clave de la pantalla y la base de su manual. */
export type PedidoAyuda = { clave: string; base: string };

export type PropsRenderAyuda = PedidoAyuda & { abierto: boolean; alCerrar: () => void };

type ContextoAyuda = { abrir: (pedido: PedidoAyuda, disparador: HTMLElement | null) => void; abierta: PedidoAyuda | null };

const ContextoAyuda = createContext<ContextoAyuda | null>(null);

/** La ayuda de la app, si hay un `ProveedorAyuda` arriba (sin él, el «?» es un enlace al manual). */
export function useAyuda(): ContextoAyuda | null {
    return use(ContextoAyuda);
}

export type PropsProveedorAyuda = {
    /** La ruta abierta: al cambiar, la ayuda se cierra. */
    ruta: string;
    /** Arma la ayuda de una clave (con `PanelAyuda`). Se llama desde el primer «?». */
    renderizar: (props: PropsRenderAyuda) => ReactNode;
    children: ReactNode;
};

function PintarAyuda({ renderizar, ...props }: PropsRenderAyuda & Pick<PropsProveedorAyuda, "renderizar">) {
    return renderizar(props);
}

/**
 * Lleva la ayuda abierta de la app: el «?» (`BotonManual`) la abre y el proveedor pinta lo que
 * devuelve `renderizar`. Una sola ayuda a la vez; al cerrarla el foco vuelve al «?».
 */
export function ProveedorAyuda({ ruta, renderizar, children }: PropsProveedorAyuda) {
    const [pedido, setPedido] = useState<PedidoAyuda | null>(null);
    const [abierto, setAbierto] = useState(false);
    const disparador = useRef<HTMLElement | null>(null);
    const rutaAbierta = useRef(ruta);

    const abrir = useCallback((nuevo: PedidoAyuda, origen: HTMLElement | null) => {
        disparador.current = origen;
        setPedido(nuevo);
        setAbierto(true);
    }, []);

    const alCerrar = useCallback(() => {
        setAbierto(false);
        const volver = disparador.current;
        disparador.current = null;
        // Después del commit (el panel sin telón y la hoja también devuelven el foco: aquí se asegura).
        if (volver) requestAnimationFrame(() => (volver.isConnected ? volver.focus({ preventScroll: true }) : undefined));
    }, []);

    useEffect(() => {
        if (rutaAbierta.current === ruta) return;
        rutaAbierta.current = ruta;
        // Otra pantalla: la ayuda era de la anterior. El foco no se mueve (el «?» ya no es el mismo).
        disparador.current = null;
        setAbierto(false);
    }, [ruta]);

    const valor = useMemo<ContextoAyuda>(() => ({ abrir, abierta: abierto ? pedido : null }), [abrir, abierto, pedido]);

    return (
        <ContextoAyuda value={valor}>
            {children}
            {pedido ? <PintarAyuda renderizar={renderizar} {...pedido} abierto={abierto} alCerrar={alCerrar} /> : null}
        </ContextoAyuda>
    );
}
