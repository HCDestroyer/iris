"use client";

import { BarraProgreso, Boton, cn } from "@iris/ui";
import { CircleCheck, CircleSlash, RotateCw, Sparkles, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { ErrorApi } from "@/lib/api/errores";
import type { Dia } from "@/lib/despacho/fechas";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { decisionArmar, entradaProponer, errorDeRuta, esRechazoDeSalida, MOTIVOS_OMITIDA, textoParadas, type RutaDetalle } from "@/lib/despacho/rutas";

export type TecnicoPorArmar = { tecnicoId: number; nombre: string; pendientes: number };
export type ResultadoArmar = { tecnicoId: number; nombre: string; tipo: "lista" | "omitida" | "error"; texto: string };
export type EstadoArmar = { total: number; hechas: number; actual: string | null; resultados: ResultadoArmar[]; terminado: boolean; detenido: boolean };

/**
 * «Armar las rutas de hoy»: propone la ruta de cada técnico con órdenes, de una en una y con el avance
 * a la vista. Antes de cada una vuelve a leer las suyas: nunca pisa un orden puesto a mano ni rehace
 * una publicada al día, y nunca publica nada. Si ya no se puede salir de donde se pidió, decide Iris (como
 * el recálculo automático). Salir de la pantalla, cambiar de empresa o «Detener» la paran antes de la siguiente propuesta.
 */
export function useArmarRutas({ dia, alRuta }: { dia: Dia; alRuta: (r: RutaDetalle) => void }) {
    const [estado, setEstado] = useState<EstadoArmar | null>(null);
    const parar = useRef(false);
    const enCurso = useRef(false);
    const empresa = useEmpresaPantalla();
    useEffect(() => {
        parar.current = false;
        return () => {
            parar.current = true;
        };
    }, []);

    /** `null`: se detuvo antes de proponer nada. */
    async function una(t: TecnicoPorArmar, detenida: () => boolean): Promise<{ resultado: ResultadoArmar; seguir: boolean } | null> {
        const con = (tipo: ResultadoArmar["tipo"], texto: string, seguir = true) => ({ resultado: { tecnicoId: t.tecnicoId, nombre: t.nombre, tipo, texto }, seguir });
        let salida: RutaDetalle["salida"] = "auto";
        try {
            const suyas = (await resolver(api().GET("/api/v1/rutas", { params: { query: { fecha: dia, tecnicoId: t.tecnicoId } } }))).data ?? [];
            const decision = decisionArmar(suyas, t.pendientes);
            if (!decision.proponer) return con("omitida", MOTIVOS_OMITIDA[decision.motivo]);
            // Se pudo detener, salir o cambiar de empresa mientras se leía: ya no se propone.
            if (detenida()) return null;
            salida = decision.salida;
            const proponer = (de: RutaDetalle["salida"]) =>
                resolver(
                    api().POST("/api/v1/rutas/proponer", {
                        params: { header: { "Idempotency-Key": nuevaClaveIdempotencia() } },
                        body: entradaProponer({ tecnicoId: t.tecnicoId, fecha: dia, version: decision.version, salida: de }),
                        headers: empresa.cabeceras,
                    }),
                );
            let decidio = false;
            const r = await proponer(salida).catch((e: unknown) => {
                if (!esRechazoDeSalida(e, salida) || detenida()) throw e;
                decidio = true;
                return proponer("auto");
            });
            alRuta(r);
            return con("lista", `${textoParadas(r.totalParadas)}, lista para revisar${decidio ? ". Iris decidió de dónde sale" : ""}`);
        } catch (e) {
            const m = errorDeRuta(e, salida);
            // Sin sesión no hay nada más que intentar.
            return con("error", m.tono === "warning" ? m.titulo : m.detalle || m.titulo, !(e instanceof ErrorApi && e.estado === 401));
        }
    }

    async function armar(tecnicos: readonly TecnicoPorArmar[]) {
        if (enCurso.current || tecnicos.length === 0) return;
        enCurso.current = true;
        parar.current = false;
        const resultados: ResultadoArmar[] = [];
        let seguir = true;
        const detenida = () => parar.current || !empresa.vigente();
        for (const t of tecnicos) {
            if (detenida() || !seguir) break;
            setEstado({ total: tecnicos.length, hechas: resultados.length, actual: t.nombre, resultados: [...resultados], terminado: false, detenido: false });
            const r = await una(t, detenida);
            if (!r) break;
            resultados.push(r.resultado);
            seguir = r.seguir;
        }
        enCurso.current = false;
        setEstado({ total: tecnicos.length, hechas: resultados.length, actual: null, resultados, terminado: true, detenido: resultados.length < tecnicos.length });
    }

    return {
        estado,
        armando: estado !== null && !estado.terminado,
        armar,
        detener: () => {
            parar.current = true;
        },
        cerrar: () => setEstado(null),
    };
}

const ICONOS = { lista: CircleCheck, omitida: CircleSlash, error: TriangleAlert } as const;
const COLOR = { lista: "text-success", omitida: "text-muted-foreground", error: "text-warning" } as const;

function resumen(e: EstadoArmar): string {
    const listas = e.resultados.filter((r) => r.tipo === "lista").length;
    const partes = [listas === 0 ? "No se armó ninguna ruta" : listas === 1 ? "1 ruta lista para revisar" : `${listas} rutas listas para revisar`];
    if (e.detenido) partes.push(`se detuvo en ${e.hechas} de ${e.total}`);
    return `${partes.join(", ")}. Ninguna se publicó.`;
}

/** Avance de «Armar las rutas de hoy» y, al terminar, qué pasó con cada técnico. */
export function AvanceArmar({ estado, alDetener, alCerrar, alReintentar }: { estado: EstadoArmar; alDetener: () => void; alCerrar: () => void; alReintentar: (ids: readonly number[]) => void }) {
    const fallidas = estado.resultados.filter((r) => r.tipo === "error").map((r) => r.tecnicoId);
    // Al terminar solo se detalla lo que no quedó listo: lo listo ya está en la lista.
    const porDecir = estado.resultados.filter((r) => r.tipo !== "lista");
    return (
        <div className="grid w-full gap-2 rounded-xl bg-primario-suave p-3 text-sm" data-testid="avance-armar">
            <div className="flex items-start gap-2">
                {estado.terminado ? null : <Sparkles aria-hidden className="mt-0.5 size-4 flex-none text-primario-texto" />}
                <p role="status" className="min-w-0 flex-1 font-semibold">
                    {estado.terminado ? resumen(estado) : `Armando la ruta de ${estado.actual ?? ""}…`}
                </p>
                {estado.terminado ? (
                    <Boton variante="fantasma" tamano="icono-sm" aria-label="Cerrar el resumen" title="Cerrar" onClick={alCerrar}>
                        <X />
                    </Boton>
                ) : (
                    <Boton variante="secundario" tamano="sm" onClick={alDetener}>
                        Detener
                    </Boton>
                )}
            </div>
            {estado.terminado ? null : (
                <div className="flex items-center gap-2">
                    <BarraProgreso className="flex-1" valor={estado.hechas} maximo={estado.total} etiqueta="Rutas armadas" textoValor={`${estado.hechas} de ${estado.total}`} />
                    <span className="text-xs text-muted-foreground tabular-nums">
                        {estado.hechas} de {estado.total}
                    </span>
                </div>
            )}
            {estado.terminado && porDecir.length > 0 ? (
                <ul aria-label="Técnicos sin ruta nueva" className="grid max-h-32 gap-1.5 overflow-y-auto overscroll-contain">
                    {porDecir.map((r) => {
                        const Icono = ICONOS[r.tipo];
                        return (
                            <li key={r.tecnicoId} className="flex min-w-0 items-start gap-2 text-xs" data-resultado={r.tipo}>
                                <Icono aria-hidden className={cn("mt-px size-3.5 flex-none", COLOR[r.tipo])} />
                                <span className="min-w-0">
                                    <span className="font-semibold">{r.nombre}:</span> {r.texto}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            {estado.terminado && fallidas.length > 0 ? (
                <Boton variante="secundario" tamano="sm" className="justify-self-start" onClick={() => alReintentar(fallidas)}>
                    <RotateCw />
                    Reintentar {fallidas.length === 1 ? "la que falló" : `las ${fallidas.length} que fallaron`}
                </Boton>
            ) : null}
        </div>
    );
}
