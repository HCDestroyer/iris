"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { APARIENCIA_FABRICA, aplicarTema, normalizarApariencia, type AparienciaPublica } from "@/lib/apariencia/tema";

type ValorApariencia = {
    apariencia: AparienciaPublica;
    /** Fija la apariencia (tras guardar o al releerla) y cambia ya el color de la página. */
    fijar: (a: AparienciaPublica) => void;
};

const Contexto = createContext<ValorApariencia>({ apariencia: APARIENCIA_FABRICA, fijar: () => undefined });

/**
 * La apariencia de la instalación para todo el panel. `inicial` es la que leyó el servidor web al
 * armar la página (el `<style>` del tema ya viene en el HTML); en el navegador se puede releer
 * (`RefrescoApariencia`) o fijar al guardar.
 */
export function ProveedorApariencia({ inicial, children }: { inicial: AparienciaPublica; children: ReactNode }) {
    const [apariencia, setApariencia] = useState(inicial);
    const fijar = useCallback((a: AparienciaPublica) => {
        aplicarTema(a.paleta);
        setApariencia((previa) => (JSON.stringify(previa) === JSON.stringify(a) ? previa : a));
    }, []);
    const valor = useMemo(() => ({ apariencia, fijar }), [apariencia, fijar]);
    return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export function useApariencia(): ValorApariencia {
    return useContext(Contexto);
}

/**
 * Relee la apariencia pública desde el navegador al abrir el panel o el inicio de sesión (`no-cache`:
 * el navegador la revalida con su ETag y la API responde 304 si no cambió). Si falla, se queda la que
 * hay (la del servidor o el índigo de fábrica).
 */
export function RefrescoApariencia() {
    const { fijar } = useApariencia();
    useEffect(() => {
        const control = new AbortController();
        void (async () => {
            try {
                const r = await fetch("/api/v1/apariencia/publica", { cache: "no-cache", credentials: "same-origin", signal: control.signal, headers: { Accept: "application/json" } });
                if (!r.ok) return;
                fijar(normalizarApariencia(await r.json()));
            } catch {
                // Sin API: se queda la apariencia que ya hay.
            }
        })();
        return () => control.abort();
    }, [fijar]);
    return null;
}
