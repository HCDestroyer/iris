"use client";

import { createContext, use, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CoordinadorLlamadas, type AccionesOrigen, type Linea } from "@/lib/llamadas/coordinar";
import { useSesion } from "@/lib/sesion";

/*
 * Llamadas de WhatsApp y de la centralita a la vez (contratos/voz.md §3.13): el coordinador de la
 * pestaña (`lib/llamadas/coordinar.ts`) y la pila de avisos. Va en el layout, por encima de la voz
 * y del teléfono, para que los dos sistemas se vean entre sí.
 */

type Contexto = { coordinador: CoordinadorLlamadas; pila: HTMLElement | null };

// Sin proveedor (pruebas de un componente suelto) cada sistema se coordina solo consigo mismo.
const suelto: Contexto = { coordinador: new CoordinadorLlamadas(), pila: null };
const ContextoLlamadas = createContext<Contexto>(suelto);

/**
 * La pila de avisos de llamada: flotante bajo la barra superior (ancho completo en el teléfono). El
 * segundo aviso va **debajo** del primero, nunca encima, sea del sistema que sea; si no caben, la
 * pila se desplaza por dentro.
 */
export const PILA_AVISOS =
    "pointer-events-none fixed inset-x-2 top-[calc(env(safe-area-inset-top)+4rem)] z-50 mx-auto flex max-h-[calc(100dvh-env(safe-area-inset-top)-5rem)] max-w-sm flex-col gap-2 overflow-y-auto overscroll-contain pb-2 sm:inset-x-auto sm:right-4 sm:w-[22rem] sm:max-w-none";

export function ProveedorLlamadas({ children }: { children: ReactNode }) {
    const [coordinador] = useState(() => new CoordinadorLlamadas());
    const [pila, setPila] = useState<HTMLElement | null>(null);
    const usuarioId = useSesion().yo.usuario.id;
    // Las otras pestañas de esta persona en este navegador (§3.13): sus llamadas también ocupan.
    useEffect(() => {
        if (typeof BroadcastChannel === "undefined") return;
        const pestana = crypto.randomUUID();
        let soltar: (() => void) | null = null;
        const unir = () => {
            soltar ??= coordinador.conectar(new BroadcastChannel(`iris-llamadas-${usuarioId}`), pestana);
        };
        const irse = () => {
            soltar?.();
            soltar = null;
        };
        // Al cerrar la pestaña se despide (sus llamadas dejan de contar al instante); si vuelve del
        // historial (bfcache), se une otra vez.
        const volver = (e: PageTransitionEvent) => e.persisted && unir();
        unir();
        window.addEventListener("pagehide", irse);
        window.addEventListener("pageshow", volver);
        return () => {
            window.removeEventListener("pagehide", irse);
            window.removeEventListener("pageshow", volver);
            irse();
        };
    }, [coordinador, usuarioId]);
    return (
        <ContextoLlamadas value={{ coordinador, pila }}>
            {children}
            <div ref={setPila} data-slot="pila-avisos-llamada" className={PILA_AVISOS} />
        </ContextoLlamadas>
    );
}

export function useCoordinador(): CoordinadorLlamadas {
    return use(ContextoLlamadas).coordinador;
}

/** Las llamadas de los dos sistemas en esta pestaña. */
export function useLineas(): readonly Linea[] {
    const c = useCoordinador();
    return useSyncExternalStore(c.suscribir, c.lineas, c.lineas);
}

/** Un sistema publica sus llamadas (y las retira al desmontarse). */
export function usePublicarLineas(fuente: string, lineas: readonly Linea[], acciones: AccionesOrigen): void {
    const c = useCoordinador();
    const ref = useRef(acciones);
    useEffect(() => {
        ref.current = acciones;
    });
    const firma = JSON.stringify(lineas);
    useEffect(() => {
        c.publicar(fuente, JSON.parse(firma) as Linea[], { espera: (id, si) => ref.current.espera(id, si) });
    }, [c, fuente, firma]);
    useEffect(() => () => c.retirar(fuente), [c, fuente]);
}

/** Pone un aviso de llamada en la pila (sin proveedor, en una pila propia). */
export function EnPilaAvisos({ children }: { children: ReactNode }) {
    const { pila } = use(ContextoLlamadas);
    if (pila) return createPortal(children, pila);
    return <div className={PILA_AVISOS}>{children}</div>;
}
