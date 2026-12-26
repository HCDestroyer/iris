"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi } from "@/lib/api/errores";
import { claveExterno, errorExterno, MemoriaFichas, refDeFicha, type Disponibilidad, type FichaDirectorio, type RefExterna } from "@/lib/directorio/directorio";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { useSesion } from "@/lib/sesion";
import { useEspera } from "@/componentes/clientes/directorio";
import { useBusquedaDirectorio, type BusquedaDirectorio } from "./busqueda";

/*
 * Lo del Directorio que sigue al cambiar de pantalla: lo escrito, los servidores elegidos, los resultados y
 * las fichas leídas. Así «Atrás» desde «Nuevo ticket» vuelve a los resultados sin buscar otra vez. Vive
 * SOLO en memoria (nunca en el almacenamiento del navegador): se pierde al recargar y, como el panel lo
 * monta por empresa, al cambiar de empresa. Si cambian los permisos se vacía, sin volver a montar: los
 * hijos son el panel entero, y montarlos otra vez borraría lo escrito en cualquier pantalla.
 */

export type EstadoDirectorio = { tipo: "leyendo" } | { tipo: "error"; error: unknown } | { tipo: "listo"; datos: Disponibilidad };

type ContextoDirectorio = {
    texto: string;
    setTexto: (t: string) => void;
    /** `servidorUid` de los elegidos; null = todos. */
    elegidos: readonly string[] | null;
    setElegidos: (e: readonly string[] | null) => void;
    directorio: EstadoDirectorio;
    /** `GET /directorio/servidores`: se pide al abrir la pantalla, nunca al cargar el panel. */
    leerDirectorio: () => () => void;
    busqueda: BusquedaDirectorio;
    fichaEnMemoria: (r: RefExterna) => FichaDirectorio | null;
    guardarFicha: (f: FichaDirectorio) => void;
};

const Contexto = createContext<ContextoDirectorio | null>(null);

export function ProveedorDirectorio({ children }: { children: ReactNode }) {
    const empresa = useEmpresaPantalla();
    const [texto, setTexto] = useState("");
    const [elegidos, setElegidos] = useState<readonly string[] | null>(null);
    const [directorio, setDirectorio] = useState<EstadoDirectorio>({ tipo: "leyendo" });
    const [fichas] = useState(() => new MemoriaFichas());

    const leerDirectorio = useCallback(() => {
        const control = new AbortController();
        const vale = () => !control.signal.aborted && empresa.vigente();
        resolver(api().GET("/api/v1/directorio/servidores", { signal: control.signal, headers: empresa.cabeceras })).then(
            (datos) => {
                if (vale()) setDirectorio({ tipo: "listo", datos });
            },
            (error: unknown) => {
                if (vale()) setDirectorio({ tipo: "error", error });
            },
        );
        return () => control.abort();
    }, [empresa]);

    const busqueda = useBusquedaDirectorio(() => {
        setElegidos(null);
        leerDirectorio();
    });
    const fichaEnMemoria = useCallback((r: RefExterna) => fichas.obtener(r, Date.now()), [fichas]);
    const guardarFicha = useCallback((f: FichaDirectorio) => fichas.guardar(f, Date.now()), [fichas]);

    const { yo, permisos } = useSesion();
    const acceso = `${yo.directorio === true}|${[...permisos].sort().join()}`;
    const { limpiar } = busqueda;
    const accesoAntes = useRef(acceso);
    useEffect(() => {
        if (accesoAntes.current === acceso) return;
        accesoAntes.current = acceso;
        fichas.vaciar();
        limpiar();
        setTexto("");
        setElegidos(null);
        setDirectorio({ tipo: "leyendo" });
    }, [acceso, fichas, limpiar]);

    const valor = useMemo<ContextoDirectorio>(
        () => ({ texto, setTexto, elegidos, setElegidos, directorio, leerDirectorio, busqueda, fichaEnMemoria, guardarFicha }),
        [texto, elegidos, directorio, leerDirectorio, busqueda, fichaEnMemoria, guardarFicha],
    );
    return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export function useDirectorio(): ContextoDirectorio {
    const c = useContext(Contexto);
    if (!c) throw new Error("useDirectorio fuera de ProveedorDirectorio");
    return c;
}

export type LecturaFicha = { tipo: "leyendo" } | { tipo: "error"; error: unknown } | { tipo: "listo"; ficha: FichaDirectorio };

/**
 * La ficha de un cliente de otro servidor, leída en vivo (`POST /directorio/clientes/leer`) o, si se acaba
 * de leer, la de la memoria. Quien la usa se monta con `key` = `claveExterno`. Con `ref` null no se lee.
 */
export function useFichaExterna(ref: RefExterna | null): { lectura: LecturaFicha; espera: number; reintentar: () => void } {
    const empresa = useEmpresaPantalla();
    const { fichaEnMemoria, guardarFicha } = useDirectorio();
    const { segundos, esperar } = useEspera();
    const [lectura, setLectura] = useState<LecturaFicha>(() => {
        const f = ref ? fichaEnMemoria(ref) : null;
        return f ? { tipo: "listo", ficha: f } : { tipo: "leyendo" };
    });
    const [intento, setIntento] = useState(0);
    const servidorUid = ref?.servidorUid;
    const empresaId = ref?.empresaId;
    const clienteId = ref?.clienteId;
    const hacerFalta = lectura.tipo === "leyendo";
    useEffect(() => {
        if (!hacerFalta || servidorUid === undefined || empresaId === undefined || clienteId === undefined) return undefined;
        const control = new AbortController();
        const pedido = { servidorUid, empresaId, clienteId };
        resolver(api().POST("/api/v1/directorio/clientes/leer", { body: pedido, headers: empresa.cabeceras, signal: control.signal })).then(
            (ficha) => {
                // Otra empresa activa: la pantalla se va a montar de nuevo y no se usa ni un dato.
                if (control.signal.aborted || !empresa.vigente()) return;
                if (claveExterno(refDeFicha(ficha)) !== claveExterno(pedido)) {
                    setLectura({ tipo: "error", error: new ErrorApi({ estado: 502, codigo: "ficha_distinta", titulo: "Argos respondió con otro cliente", detalle: "La ficha que llegó no es la del cliente que elegiste. Vuelve a intentarlo." }) });
                    return;
                }
                guardarFicha(ficha);
                setLectura({ tipo: "listo", ficha });
            },
            (error: unknown) => {
                if (control.signal.aborted || !empresa.vigente()) return;
                const s = errorExterno(error).espera;
                if (s) esperar(s);
                setLectura({ tipo: "error", error });
            },
        );
        return () => control.abort();
    }, [hacerFalta, servidorUid, empresaId, clienteId, empresa, esperar, guardarFicha, intento]);
    const reintentar = useCallback(() => {
        setLectura({ tipo: "leyendo" });
        setIntento((n) => n + 1);
    }, []);
    return { lectura, espera: segundos, reintentar };
}
