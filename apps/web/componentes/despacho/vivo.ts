"use client";

import { TiempoRealCampo, type EstadoVivo } from "@iris/sync";
import { useEffect, useRef, useState } from "react";
import { INTERVALO_POSICIONES_MS } from "@/lib/despacho/posiciones";
import { abrirVivoDespacho, crearRelectura } from "@/lib/despacho/vivo";

/** Relectura de las rutas mientras el flujo está abierto. */
const RELECTURA_LENTA_MS = 60_000;

type Opciones = {
    /** Ya se leyó la pantalla y la persona puede ver posiciones: se abre el flujo. */
    conFlujo: boolean;
    /** Con la sesión perdida no se lee nada más. */
    detenido: boolean;
    /** Relectura silenciosa de las posiciones. */
    alPosiciones: () => Promise<void>;
    /** Relectura silenciosa de las rutas (y de la agenda, de donde salen). */
    alRutas: () => Promise<void>;
    /** El flujo respondió 401 (sin sesión) o 403 (ya no puede ver ubicaciones): no se vuelve a abrir. */
    alRechazo: (estado: 401 | 403) => void;
};

/**
 * Mapa al día: el flujo en vivo del despacho y, mientras no esté abierto, un sondeo cada 30 s.
 * Solo con la pestaña a la vista (al volver se reabre y se relee). Un aviso que llega durante una
 * relectura no se pierde: se lee otra vez al terminar.
 */
export function useVivoDespacho(o: Opciones): EstadoVivo {
    const [estado, setEstado] = useState<EstadoVivo>("apagado");
    const opciones = useRef(o);
    useEffect(() => {
        opciones.current = o;
    });
    const relecturas = useRef<{ posiciones: () => Promise<void>; rutas: () => Promise<void> } | null>(null);
    useEffect(() => {
        relecturas.current = { posiciones: crearRelectura(() => opciones.current.alPosiciones()), rutas: crearRelectura(() => opciones.current.alRutas()) };
    }, []);

    const { conFlujo, detenido } = o;
    useEffect(() => {
        if (!conFlujo || detenido || typeof ReadableStream === "undefined") return;
        const abrir = abrirVivoDespacho({ alAviso: (que) => void relecturas.current?.[que]() });
        const vivo = new TiempoRealCampo({
            abrir: (oyentes) =>
                abrir({
                    ...oyentes,
                    alCerrar: (error) => {
                        oyentes.alCerrar(error);
                        if (error?.status === 401 || error?.status === 403) opciones.current.alRechazo(error.status);
                    },
                }),
            // Al abrir, el servidor manda un aviso de cada tipo: con eso basta.
            alAviso: () => undefined,
            alCambiarEstado: setEstado,
        });
        const alCambiarVista = () => (document.visibilityState === "hidden" ? vivo.aSegundoPlano() : vivo.alFrente());
        // Volvió la red: no se espera el plazo de la reconexión.
        const enLinea = () => {
            if (vivo.estado !== "esperando" || document.visibilityState === "hidden") return;
            vivo.aSegundoPlano();
            vivo.alFrente();
        };
        alCambiarVista();
        document.addEventListener("visibilitychange", alCambiarVista);
        window.addEventListener("online", enLinea);
        return () => {
            document.removeEventListener("visibilitychange", alCambiarVista);
            window.removeEventListener("online", enLinea);
            vivo.detener();
            setEstado("apagado");
        };
    }, [conFlujo, detenido]);

    // Con el flujo abierto queda una relectura lenta de las rutas: el flujo no avisa de las llegadas
    // ni de los cambios de una orden que no tocan su ruta.
    const enVivo = estado === "en_vivo";
    useEffect(() => {
        if (detenido) return;
        const leer = () => {
            if (document.visibilityState === "hidden") return;
            if (!enVivo) void relecturas.current?.posiciones();
            void relecturas.current?.rutas();
        };
        const t = setInterval(leer, enVivo ? RELECTURA_LENTA_MS : INTERVALO_POSICIONES_MS);
        document.addEventListener("visibilitychange", leer);
        return () => {
            clearInterval(t);
            document.removeEventListener("visibilitychange", leer);
        };
    }, [enVivo, detenido]);

    return estado;
}
