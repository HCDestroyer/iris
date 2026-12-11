"use client";

import { Check, CircleAlert, RotateCcw, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "../utilidades";
import { BarraProgreso } from "./barra-progreso";
import { Boton, type PropsBoton } from "./boton";
import { AccionMotivoModal, type PropsAccionMotivoModal } from "./confirmacion";
import { Cargando } from "./cargando";
import { textoFaltan } from "./formulario-modal";
import { Globo } from "./globo";
import { altoPublicado, EVENTO_ISLA } from "./panel-barra-accion";
import { crearAlmacenRestauracion } from "./restauracion-isla";

/*
 * Isla dinámica (decisión del PM, dic. 2026; Argos, tableros IslaDinamica): una cápsula oscura,
 * abajo y al centro, que **solo existe cuando hay algo pendiente** (como la del iPhone). No es la
 * navegación. Sus estados, por prioridad: lo que pide acción (cambios sin guardar con su guardado y
 * su error; una selección en una lista) y, si no, el aviso «Guardado» o un proceso largo. Con algo
 * que pide acción, el proceso se reduce a un punto con su avance.
 *
 *   <ProveedorIslaDinamica>          (en el layout del panel)
 *   useCambiosPendientes({ … })      (formularios: FormularioPagina ya lo usa)
 *   useSeleccionIsla({ … })          (listas con casillas y acciones masivas)
 *   useProcesoIsla().iniciar(…)      (procesos largos; sigue al cambiar de pantalla)
 */

/** Variable CSS con lo que la isla ocupa abajo mientras se ve (0 sin isla). */
export const VARIABLE_ISLA_DINAMICA = "--iris-isla-dinamica-reserva";

/** Cuánto se ve el aviso al guardar: con «Deshacer», 4 s; sin él, 2 s. */
export const DURACION_GUARDADO_DESHACER_MS = 4000;
export const DURACION_GUARDADO_MS = 2000;
/** «Descartado · Deshacer» se ve 5 s. */
export const DURACION_DESCARTADO_MS = 5000;

export type CambiosIsla = {
    /** Cuántos cambios hay («3 cambios sin guardar»); sin número, «Cambios sin guardar». */
    cantidad?: number | undefined;
    /** «Guardar» (o «Crear orden»…). */
    textoGuardar?: string | undefined;
    textoEnviando?: string | undefined;
    textoDescartar?: string | undefined;
    /** Se está guardando: «Guardando…» con el indicador. */
    enviando: boolean;
    /** `id` del `<form>`: «Guardar» lo envía (`type="submit"`). Sin él, `alGuardar`. */
    formulario?: string | undefined;
    alGuardar?: (() => void) | undefined;
    alDescartar: () => void;
    /** Lo obligatorio que falta: deshabilita «Guardar» y se explica en su globo. */
    faltan?: readonly string[] | undefined;
    motivo?: string | undefined;
    /** No se pudo guardar: el mensaje (el `detail` de la API). Se conservan los cambios. */
    error?: string | null | undefined;
    /** Cierra el error (vuelve a «N cambios sin guardar»). */
    alCerrarError?: (() => void) | undefined;
};

export type SeleccionIsla = {
    cantidad: number;
    /** «1 ticket seleccionado» / «5 tickets seleccionados»; sin él, «N seleccionados». */
    texto?: string | undefined;
    /** Una línea al lado («Q 450.00 en mora»). */
    resumen?: ReactNode;
    /** Las acciones masivas de la lista (`BotonIsla`); las destructivas abren su confirmación. */
    acciones: ReactNode;
    alQuitar: () => void;
};

export type ProcesoIsla = {
    /** «Generando 120 de 412», «Recalculando el almacenamiento…». */
    texto: string;
    /** Avance (con `total`); sin él, indeterminado. */
    hecho?: number | undefined;
    total?: number | undefined;
    /** Terminó: «Listo» con el check y, si hay, «Ver…». */
    listo?: boolean | undefined;
    ver?: { texto: string; alPresionar: () => void } | undefined;
};

export type GuardadoIsla = {
    texto?: string | undefined;
    deshacer?: (() => void) | undefined;
    /** Cuánto se ve (por omisión, 4 s con «Deshacer» y 2 s sin él). */
    duracion?: number | undefined;
    /** `descartado`: la flecha de volver en lugar del check. */
    icono?: "guardado" | "descartado" | undefined;
};

/** Un control del formulario: su `name`, cuál de los que lo comparten y su valor. */
export type ValorCampo = { nombre: string; indice: number; tipo: "texto" | "marca"; valor: string; marcado: boolean };

/** Valores de un formulario descartado, para «Deshacer» (solo en memoria; nunca secretos). */
export type RestauracionIsla = { ruta: string; valores: readonly ValorCampo[] };

type EstadoIsla = {
    cambios: Map<string, CambiosIsla>;
    seleccion: Map<string, SeleccionIsla>;
    procesos: Map<string, ProcesoIsla>;
    /** `ambito`: la empresa (o sesión) en que se mostró; en otra no se ve. */
    guardado: (GuardadoIsla & { clave: number; ambito?: string | undefined }) | null;
    sacude: number;
};

type ContextoIsla = {
    ponerCambios: (id: string, valor: CambiosIsla | null) => void;
    ponerSeleccion: (id: string, valor: SeleccionIsla | null) => void;
    ponerProceso: (id: string, valor: ProcesoIsla | null) => void;
    mostrarGuardado: (valor?: GuardadoIsla) => void;
    /** Se intentó salir con cambios sin guardar: la isla se sacude y lo dice. */
    sacudir: () => void;
    /** ¿Hay cambios sin guardar ahora mismo? (sin volver a pintar a quien pregunta). */
    haySinGuardar: () => boolean;
    pedirRestauracion: (valor: RestauracionIsla) => void;
    tomarRestauracion: (ruta: string) => RestauracionIsla | null;
};

const Contexto = createContext<ContextoIsla | null>(null);
const ContextoHay = createContext(false);

function conValor<T>(mapa: Map<string, T>, id: string, valor: T | null): Map<string, T> {
    if (valor === null && !mapa.has(id)) return mapa;
    const nuevo = new Map(mapa);
    if (valor === null) nuevo.delete(id);
    else nuevo.set(id, valor);
    return nuevo;
}

/** ¿Hay una isla dinámica en el layout? (Fuera del panel, `FormularioPagina` usa su barra fija.) */
export function useHayIslaDinamica(): boolean {
    return useContext(Contexto) !== null;
}

/** Acciones sobre la isla (sin proveedor, no hacen nada). */
export function useIslaDinamica(): Pick<ContextoIsla, "mostrarGuardado" | "sacudir" | "pedirRestauracion" | "tomarRestauracion"> {
    const contexto = useContext(Contexto);
    return useMemo(
        () => ({
            mostrarGuardado: contexto?.mostrarGuardado ?? (() => undefined),
            sacudir: contexto?.sacudir ?? (() => undefined),
            pedirRestauracion: contexto?.pedirRestauracion ?? (() => undefined),
            tomarRestauracion: contexto?.tomarRestauracion ?? (() => null),
        }),
        [contexto],
    );
}

/** ¿Hay cambios sin guardar en la pantalla? (`false` fuera del panel.) */
export function useHaySinGuardar(): boolean {
    return useContext(ContextoHay);
}

/**
 * Para salidas por código (buscador, menús, cambiar de empresa, cerrar sesión): con cambios sin
 * guardar no sale y la isla se sacude; sin ellos, hace la acción.
 */
export function useAntesDeSalir(): (accion: () => void) => void {
    const contexto = useContext(Contexto);
    return useCallback(
        (accion: () => void) => {
            if (contexto?.haySinGuardar()) contexto.sacudir();
            else accion();
        },
        [contexto],
    );
}

/**
 * Registra los cambios sin guardar de un formulario mientras `valor` no sea `null`. Quien lo usa
 * decide cuándo hay cambios: **solo cuando la persona escribió o tocó algo** (lo que la pantalla
 * ajusta sola al cargar no cuenta; abrir y salir sin tocar nada nunca muestra la isla).
 */
export function useCambiosPendientes(valor: CambiosIsla | null): void {
    const contexto = useContext(Contexto);
    const id = useId();
    const poner = contexto?.ponerCambios;
    useEffect(() => {
        poner?.(id, valor);
    }, [poner, id, valor]);
    useEffect(() => () => poner?.(id, null), [poner, id]);
}

/** Registra la selección de una lista (con algo elegido; `null` o 0 la quita). */
export function useSeleccionIsla(valor: SeleccionIsla | null): void {
    const contexto = useContext(Contexto);
    const id = useId();
    const poner = contexto?.ponerSeleccion;
    useEffect(() => {
        poner?.(id, valor && valor.cantidad > 0 ? valor : null);
    }, [poner, id, valor]);
    useEffect(() => () => poner?.(id, null), [poner, id]);
}

/**
 * Procesos largos: viven en el proveedor (el layout), así que siguen visibles al cambiar de pantalla.
 * `id` es del proceso (p. ej. `"almacenamiento"`): iniciarlo otra vez lo reemplaza.
 */
export function useProcesoIsla(): { poner: (id: string, valor: ProcesoIsla) => void; quitar: (id: string) => void } {
    const contexto = useContext(Contexto);
    return useMemo(
        () => ({
            poner: (id: string, valor: ProcesoIsla) => contexto?.ponerProceso(id, valor),
            quitar: (id: string) => contexto?.ponerProceso(id, null),
        }),
        [contexto],
    );
}

/** «1 cambio sin guardar», «3 cambios sin guardar» o «Cambios sin guardar». */
export function textoCambios(cantidad: number | undefined): string {
    if (cantidad === undefined || cantidad <= 0) return "Cambios sin guardar";
    return cantidad === 1 ? "1 cambio sin guardar" : `${cantidad} cambios sin guardar`;
}

/** «1 seleccionado», «5 seleccionados». */
export function textoSeleccion(cantidad: number): string {
    return cantidad === 1 ? "1 seleccionado" : `${cantidad} seleccionados`;
}

/** «Generando 120 de 412» si hay avance; si no, el texto tal cual. */
export function porcentajeProceso(p: Pick<ProcesoIsla, "hecho" | "total">): number | null {
    if (p.hecho === undefined || p.total === undefined || p.total <= 0) return null;
    return Math.max(0, Math.min(100, Math.round((p.hecho / p.total) * 100)));
}

/** Lo que la isla muestra, por prioridad. */
export type VistaIsla =
    | { tipo: "cambios"; cambios: CambiosIsla }
    | { tipo: "seleccion"; seleccion: SeleccionIsla }
    | { tipo: "guardado"; guardado: GuardadoIsla }
    | { tipo: "proceso"; proceso: ProcesoIsla }
    | null;

/**
 * Prioridad: lo que pide acción (cambios, luego selección) manda; después el aviso «Guardado» y al
 * final un proceso. Sin nada, `null`: la isla no existe.
 */
export function vistaIsla(estado: Pick<EstadoIsla, "cambios" | "seleccion" | "procesos" | "guardado">): VistaIsla {
    const cambios = [...estado.cambios.values()].at(-1);
    if (cambios) return { tipo: "cambios", cambios };
    const seleccion = [...estado.seleccion.values()].at(-1);
    if (seleccion) return { tipo: "seleccion", seleccion };
    if (estado.guardado) return { tipo: "guardado", guardado: estado.guardado };
    const proceso = [...estado.procesos.values()].at(-1);
    if (proceso) return { tipo: "proceso", proceso };
    return null;
}

/**
 * Proveedor de la isla (en el layout del panel): guarda lo pendiente y pinta la isla. En escritorio
 * la isla se centra sobre el área de trabajo: entre `--iris-marco-izquierda` (el borde del menú
 * lateral, que pone el marco) y el borde derecho.
 */
export function ProveedorIslaDinamica({ children, ambito = "", ruta }: { children: ReactNode; ambito?: string | undefined; ruta?: string | undefined }) {
    const [estado, setEstado] = useState<EstadoIsla>(() => ({ cambios: new Map(), seleccion: new Map(), procesos: new Map(), guardado: null, sacude: 0 }));
    const ponerCambios = useCallback((id: string, valor: CambiosIsla | null) => setEstado((e) => ({ ...e, cambios: conValor(e.cambios, id, valor) })), []);
    const ponerSeleccion = useCallback((id: string, valor: SeleccionIsla | null) => setEstado((e) => ({ ...e, seleccion: conValor(e.seleccion, id, valor) })), []);
    const ponerProceso = useCallback((id: string, valor: ProcesoIsla | null) => setEstado((e) => ({ ...e, procesos: conValor(e.procesos, id, valor) })), []);
    // El ámbito (empresa activa o sesión) en que se muestra cada aviso y se guarda lo descartado.
    // Al cambiar de empresa (o de sesión), «Descartado · Deshacer» y «Guardado» se borran (no solo se
    // esconden): volver a la empresa anterior no los trae.
    const [ambitoVisto, setAmbitoVisto] = useState(ambito);
    if (ambitoVisto !== ambito) {
        setAmbitoVisto(ambito);
        setEstado((e) => (e.guardado ? { ...e, guardado: null } : e));
    }
    // Se usa directo (no desde un efecto): al cambiar de empresa, el formulario que se monta pide lo
    // pendiente antes que corran los efectos del proveedor, y debe hacerlo ya con el ámbito nuevo.
    const mostrarGuardado = useCallback((valor: GuardadoIsla = {}) => setEstado((e) => ({ ...e, guardado: { ...valor, clave: (e.guardado?.clave ?? 0) + 1, ambito } })), [ambito]);
    const sacudir = useCallback(() => setEstado((e) => ({ ...e, sacude: e.sacude + 1 })), []);
    const hay = estado.cambios.size > 0;
    const hayRef = useRef(hay);
    useEffect(() => {
        hayRef.current = hay;
    }, [hay]);
    const haySinGuardar = useCallback(() => hayRef.current, []);
    // Lo descartado que espera a su formulario tras «Deshacer»: caduca a los 10 s, al ir a otra ruta
    // y al cambiar de empresa o de sesión (nunca sale de la memoria).
    const [almacen] = useState(() => crearAlmacenRestauracion());
    const pedirRestauracion = useCallback((valor: RestauracionIsla) => almacen.pedir(valor, ambito), [almacen, ambito]);
    const tomarRestauracion = useCallback((destino: string) => almacen.tomar(destino, ambito), [almacen, ambito]);
    useEffect(() => {
        if (ruta !== undefined) almacen.alCambiarRuta(ruta);
    }, [ruta, almacen]);
    useEffect(() => () => almacen.olvidar(), [ambito, almacen]);
    const contexto = useMemo<ContextoIsla>(
        () => ({ ponerCambios, ponerSeleccion, ponerProceso, mostrarGuardado, sacudir, haySinGuardar, pedirRestauracion, tomarRestauracion }),
        [ponerCambios, ponerSeleccion, ponerProceso, mostrarGuardado, sacudir, haySinGuardar, pedirRestauracion, tomarRestauracion],
    );

    // «Guardado» se va solo: 4 s con «Deshacer», 2 s sin él (o lo que pida: «Descartado», 5 s).
    const guardado = estado.guardado;
    useEffect(() => {
        if (!guardado) return undefined;
        const espera = window.setTimeout(
            () => setEstado((e) => (e.guardado?.clave === guardado.clave ? { ...e, guardado: null } : e)),
            guardado.duracion ?? (guardado.deshacer ? DURACION_GUARDADO_DESHACER_MS : DURACION_GUARDADO_MS),
        );
        return () => window.clearTimeout(espera);
    }, [guardado]);

    const cerrarGuardado = useCallback(() => setEstado((e) => ({ ...e, guardado: null })), []);
    return (
        <Contexto.Provider value={contexto}>
            <ContextoHay.Provider value={hay}>
                {children}
                {/* «Descartado · Deshacer» y «Guardado» son de la empresa en que se mostraron. */}
                <IslaDinamica estado={estado.guardado && estado.guardado.ambito !== ambito ? { ...estado, guardado: null } : estado} alCerrarGuardado={cerrarGuardado} />
            </ContextoHay.Provider>
        </Contexto.Provider>
    );
}

type BaseBotonIsla = Omit<PropsBoton, "variante" | "tamano">;

/** La confirmación de nivel 2 (con motivo) de una acción destructiva: obligatoria con `tono="peligro"`. */
export type ConfirmacionBotonIsla = Omit<PropsAccionMotivoModal, "open" | "onOpenChange">;

export type PropsBotonIsla =
    | (BaseBotonIsla & {
          /** `principal`: índigo («Guardar», «Reintentar»); `contorno`: «Descartar»; `normal`: gris. */
          tono?: "principal" | "contorno" | "normal";
          confirmacion?: never;
      })
    | PropsBotonIslaPeligro;

/** Solo los `aria-*` del botón. */
type AriaBotonIsla = { [K in keyof BaseBotonIsla as K extends `aria-${string}` ? K : never]?: BaseBotonIsla[K] };

/**
 * Texto rojo: una acción en lote destructiva. **Siempre** abre su confirmación de nivel 2 con motivo
 * (`AccionMotivoModal`); no hay forma de saltársela. Por eso acepta una lista cerrada: el texto,
 * `className`, `isDisabled`, los `aria-*` y la confirmación (ni `onClick`, `onPress*`, `type` ni `form`).
 */
export type PropsBotonIslaPeligro = AriaBotonIsla & {
    tono: "peligro";
    confirmacion: ConfirmacionBotonIsla;
    children?: ReactNode;
    className?: string | undefined;
    isDisabled?: boolean | undefined;
};

/**
 * Botón de la isla: el `Boton` de HeroUI sobre la cápsula oscura, de 44 px en el teléfono y 36 px
 * en escritorio. Las acciones masivas de una lista lo usan.
 */
export function BotonIsla(props: PropsBotonIsla) {
    if (props.tono === "peligro") return <BotonIslaPeligro {...props} />;
    const { tono = "normal", ...resto } = props;
    return <BotonIslaBase {...resto} tono={tono} />;
}

function BotonIslaPeligro({ confirmacion, children, className, isDisabled, ...resto }: PropsBotonIslaPeligro) {
    const [abierto, setAbierto] = useState(false);
    // Aunque llegue algo más (con un `as`), solo pasan los `aria-*`.
    const aria = Object.fromEntries(Object.entries(resto).filter(([k]) => k.startsWith("aria-")));
    return (
        <>
            <BotonIslaBase aria-haspopup="dialog" {...aria} className={className} disabled={isDisabled ?? false} tono="peligro" onClick={() => setAbierto(true)}>
                {children}
            </BotonIslaBase>
            <AccionMotivoModal peligro {...confirmacion} open={abierto} onOpenChange={setAbierto} />
        </>
    );
}

function BotonIslaBase({ tono, className, ...props }: BaseBotonIsla & { tono: "principal" | "contorno" | "peligro" | "normal" }) {
    return (
        <Boton
            variante="fantasma"
            data-slot="boton-isla"
            data-tono={tono}
            className={cn(
                "h-11 min-w-11 shrink-0 rounded-full px-4 text-sm font-medium md:h-11 lg:h-9 lg:min-w-9 lg:px-3.5",
                "data-[focus-visible=true]:outline-2 data-[focus-visible=true]:outline-offset-2 data-[focus-visible=true]:outline-[var(--iris-isla-dinamica-foco)]",
                tono === "principal" &&
                    "bg-[var(--iris-isla-dinamica-primario)] px-5 font-semibold text-[var(--iris-isla-dinamica-primario-texto)] [--button-fg:var(--iris-isla-dinamica-primario-texto)] hover:bg-[var(--iris-isla-dinamica-primario-hover)] lg:px-4",
                tono === "contorno" &&
                    "border border-[var(--iris-isla-dinamica-borde)] bg-transparent text-[var(--iris-isla-dinamica-secundario-texto)] [--button-fg:var(--iris-isla-dinamica-secundario-texto)] hover:bg-[var(--iris-isla-dinamica-secundario)]",
                tono === "normal" &&
                    "bg-[var(--iris-isla-dinamica-secundario)] text-[var(--iris-isla-dinamica-secundario-texto)] [--button-fg:var(--iris-isla-dinamica-secundario-texto)] hover:bg-[var(--iris-isla-dinamica-borde)]",
                tono === "peligro" &&
                    "bg-[var(--iris-isla-dinamica-secundario)] text-[var(--iris-isla-dinamica-peligro-texto)] [--button-fg:var(--iris-isla-dinamica-peligro-texto)] hover:bg-[var(--iris-isla-dinamica-borde)]",
                "[&_svg]:size-4",
                className,
            )}
            {...props}
        />
    );
}

// Es un `Boton` por dentro: los disparadores (menú, popover, globo) se conectan solos.
BotonIsla.esBotonAria = true;

/** ✕ redondo de la isla (quitar la selección, cerrar un error o un proceso terminado). */
function BotonCerrar({ etiqueta, alPresionar }: { etiqueta: string; alPresionar: () => void }) {
    return (
        <Globo texto={etiqueta}>
            <BotonIsla tono="contorno" aria-label={etiqueta} onClick={alPresionar} className="w-11 px-0 lg:w-9 lg:px-0">
                <X aria-hidden />
            </BotonIsla>
        </Globo>
    );
}

const TEXTO = "text-sm font-medium whitespace-nowrap";

function PuntoProceso({ proceso }: { proceso: ProcesoIsla }) {
    const pct = porcentajeProceso(proceso);
    return (
        <span data-slot="punto-proceso" className="flex shrink-0 items-center gap-1.5 text-xs text-[var(--iris-isla-dinamica-tenue)] tabular-nums" title={proceso.texto}>
            <span aria-hidden className={cn("size-2 rounded-full bg-[var(--iris-isla-dinamica-avance)]", !proceso.listo && "motion-safe:animate-pulse")} />
            <span className="sr-only">{proceso.texto}</span>
            {proceso.listo ? null : pct === null ? null : <span aria-hidden>{pct} %</span>}
        </span>
    );
}

/** Lo que va adentro de la cápsula según la vista. */
function Contenido({ vista, sacudiendo, proceso, alCerrarGuardado }: { vista: NonNullable<VistaIsla>; sacudiendo: boolean; proceso: ProcesoIsla | undefined; alCerrarGuardado: () => void }) {
    const punto = proceso && (vista.tipo === "cambios" || vista.tipo === "seleccion") ? <PuntoProceso proceso={proceso} /> : null;
    if (vista.tipo === "cambios") {
        const c = vista.cambios;
        if (c.enviando) {
            return (
                <>
                    {punto}
                    <Cargando decorativo className="text-[var(--iris-isla-dinamica-foco)]" />
                    <span className={cn(TEXTO, "pr-3")}>{c.textoEnviando ?? "Guardando…"}</span>
                </>
            );
        }
        const faltan = c.faltan ?? [];
        const bloqueado = faltan.length > 0;
        const motivo = bloqueado ? (c.motivo ?? textoFaltan(faltan)) : undefined;
        const guardar = (
            <BotonIsla
                tono="principal"
                {...(c.formulario ? { type: "submit" as const, form: c.formulario } : { onClick: c.alGuardar })}
                disabled={bloqueado}
                {...(motivo ? { title: motivo } : {})}
            >
                {c.error ? "Reintentar" : (c.textoGuardar ?? "Guardar")}
            </BotonIsla>
        );
        if (c.error) {
            return (
                <>
                    {punto}
                    <CircleAlert aria-hidden className="size-4 shrink-0 text-[var(--iris-isla-dinamica-peligro)]" />
                    <span data-slot="error-isla" className="min-w-0 text-sm font-medium">
                        {c.error}
                    </span>
                    {guardar}
                    {c.alCerrarError ? <BotonCerrar etiqueta="Cerrar el error" alPresionar={c.alCerrarError} /> : null}
                </>
            );
        }
        return (
            <>
                {punto}
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--iris-isla-dinamica-atencion)]" />
                <span
                    // En el teléfono el texto cede primero y pasa a dos líneas; los botones solo bajan a
                    // otra fila si ni ellos caben (un «Guardar» largo).
                    className={cn(TEXTO, "min-w-[6rem] grow basis-0 leading-snug whitespace-normal sm:min-w-0 sm:basis-auto", !motivo && "sm:truncate")}
                    data-slot="texto-cambios"
                >
                    {sacudiendo ? "Tienes cambios sin guardar" : (motivo ?? textoCambios(c.cantidad))}
                </span>
                <BotonIsla tono="contorno" onClick={c.alDescartar}>
                    {c.textoDescartar ?? "Descartar"}
                </BotonIsla>
                {guardar}
            </>
        );
    }
    if (vista.tipo === "seleccion") {
        const s = vista.seleccion;
        return (
            <>
                {punto}
                <div role="toolbar" aria-label="Acciones con la selección" className="flex min-w-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-2 lg:gap-3">
                    <span className={cn(TEXTO, "font-semibold tabular-nums")}>{s.texto ?? textoSeleccion(s.cantidad)}</span>
                    {s.resumen ? <span className="text-[0.8125rem] whitespace-nowrap text-[var(--iris-isla-dinamica-tenue)]">{s.resumen}</span> : null}
                    {s.acciones}
                    <BotonCerrar etiqueta="Quitar selección" alPresionar={s.alQuitar} />
                </div>
            </>
        );
    }
    if (vista.tipo === "guardado") {
        const g = vista.guardado;
        const deshacer = g.deshacer;
        return (
            <>
                {g.icono === "descartado" ? (
                    <RotateCcw aria-hidden className="size-4 shrink-0 text-[var(--iris-isla-dinamica-tenue)]" />
                ) : (
                    <Check aria-hidden className="size-4 shrink-0 text-[var(--iris-isla-dinamica-exito)]" strokeWidth={3} />
                )}
                <span className={cn(TEXTO, !deshacer && "pr-3")}>{g.texto ?? "Guardado"}</span>
                {deshacer ? (
                    <BotonIsla
                        onClick={() => {
                            alCerrarGuardado();
                            deshacer();
                        }}
                    >
                        Deshacer
                    </BotonIsla>
                ) : null}
            </>
        );
    }
    const p = vista.proceso;
    const pct = porcentajeProceso(p);
    if (p.listo) {
        return (
            <>
                <Check aria-hidden className="size-4 shrink-0 text-[var(--iris-isla-dinamica-exito)]" strokeWidth={3} />
                <span className={TEXTO}>{p.texto}</span>
                {p.ver ? (
                    <BotonIsla tono="principal" onClick={p.ver.alPresionar}>
                        {p.ver.texto}
                    </BotonIsla>
                ) : null}
            </>
        );
    }
    return (
        <>
            {pct === null ? <Cargando decorativo className="text-[var(--iris-isla-dinamica-foco)]" /> : null}
            <span className={cn(TEXTO, "tabular-nums", pct === null && "pr-3")}>{p.texto}</span>
            {pct === null ? null : (
                <BarraProgreso
                    valor={pct}
                    etiqueta={p.texto}
                    className="w-32 shrink-0 pr-3 lg:w-40"
                    claseRiel="bg-[var(--iris-isla-dinamica-borde)]"
                    claseRelleno="bg-[var(--iris-isla-dinamica-avance)]"
                />
            )}
        </>
    );
}

/** El ✕ de un proceso terminado (quita el proceso). */
function useCerrarProceso(estado: EstadoIsla): (() => void) | null {
    const contexto = useContext(Contexto);
    const vista = vistaIsla(estado);
    if (vista?.tipo !== "proceso" || !vista.proceso.listo) return null;
    const id = [...estado.procesos.entries()].find(([, p]) => p === vista.proceso)?.[0];
    return id && contexto ? () => contexto.ponerProceso(id, null) : null;
}

/**
 * La cápsula. Escritorio: abajo, centrada sobre el área de trabajo (`--iris-marco-izquierda`).
 * Teléfono: justo encima de la barra de navegación (o de la barra de acción). Por encima del
 * contenido y de los paneles laterales (sin telón); debajo de los modales. `role="status"` con
 * `aria-live="polite"`. Mientras se ve publica lo que ocupa en `--iris-isla-dinamica-reserva`.
 */
function IslaDinamica({ estado, alCerrarGuardado }: { estado: EstadoIsla; alCerrarGuardado: () => void }) {
    const vista = vistaIsla(estado);
    const proceso = [...estado.procesos.values()].at(-1);
    const cerrarProceso = useCerrarProceso(estado);
    const ref = useRef<HTMLDivElement>(null);

    // Se sacude un momento (y dice «Tienes cambios sin guardar») al intentar salir.
    const [sacudiendo, setSacudiendo] = useState(false);
    const vistoSacude = useRef(estado.sacude);
    useEffect(() => {
        if (estado.sacude === vistoSacude.current) return undefined;
        vistoSacude.current = estado.sacude;
        setSacudiendo(true);
        const espera = window.setTimeout(() => setSacudiendo(false), 2500);
        return () => window.clearTimeout(espera);
    }, [estado.sacude]);

    const visible = vista !== null;
    const tipo = vista?.tipo;

    // Foco: al cambiar de estado no se pierde (si estaba en la isla, queda en ella); con un error, va
    // a «Reintentar».
    const focoDentro = useRef(false);
    const refCapsula = useRef<HTMLDivElement>(null);
    const conError = vista?.tipo === "cambios" && Boolean(vista.cambios.error);
    const enviandoIsla = vista?.tipo === "cambios" && vista.cambios.enviando;
    useEffect(() => {
        const capsula = refCapsula.current;
        if (!capsula) return;
        const principal = capsula.querySelector<HTMLElement>('[data-slot="boton-isla"][data-tono="principal"]:not([disabled])');
        if (conError && principal) {
            principal.focus();
            focoDentro.current = true;
            return;
        }
        const activo = document.activeElement;
        if (!focoDentro.current || (activo && activo !== document.body && activo.isConnected)) return;
        (principal ?? capsula.querySelector<HTMLElement>('[data-slot="boton-isla"]:not([disabled])') ?? capsula).focus();
    }, [tipo, conError, enviandoIsla]);
    useEffect(() => {
        const raiz = document.documentElement;
        const elemento = ref.current;
        if (!visible || !elemento) {
            raiz.style.setProperty(VARIABLE_ISLA_DINAMICA, "0px");
            return undefined;
        }
        const publicar = () => raiz.style.setProperty(VARIABLE_ISLA_DINAMICA, `${altoPublicado(elemento)}px`);
        publicar();
        const observador = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publicar);
        observador?.observe(elemento);
        window.addEventListener("resize", publicar);
        window.addEventListener(EVENTO_ISLA, publicar);
        return () => {
            observador?.disconnect();
            window.removeEventListener("resize", publicar);
            window.removeEventListener(EVENTO_ISLA, publicar);
            raiz.style.setProperty(VARIABLE_ISLA_DINAMICA, "0px");
        };
    }, [visible, tipo]);

    return (
        <>
        {/* Lo que se anuncia: solo el texto (no la barra de botones), siempre montado para que se lea. */}
        <span role="status" aria-live="polite" data-slot="anuncio-isla" className="sr-only">
            {vista ? anuncioIsla(vista, sacudiendo) : ""}
        </span>
        <div
            ref={ref}
            data-slot="isla-dinamica"
            data-vista={vista?.tipo}
            onFocus={() => {
                focoDentro.current = true;
            }}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget !== null) focoDentro.current = false;
            }}
            className={cn(
                "pointer-events-none fixed inset-x-3 z-[45] flex justify-center",
                // Teléfono: encima de la barra de navegación (o de la barra de acción, si la hay).
                "bottom-[max(max(0.75rem,env(safe-area-inset-bottom)),calc(max(var(--iris-barra-navegacion,0px),var(--iris-barra-accion,0px))+0.5rem))]",
                // Escritorio: centrada sobre el área de trabajo, a 24 px del borde de abajo.
                "lg:right-4 lg:bottom-6 lg:left-[var(--iris-marco-izquierda,1rem)]",
                !visible && "hidden",
            )}
        >
            {vista ? (
                <div
                    key={vista.tipo}
                    ref={refCapsula}
                    tabIndex={-1}
                    data-slot="isla-dinamica-capsula"
                    data-avisos-evitar=""
                    data-sacude={sacudiendo && vista.tipo === "cambios" ? "" : undefined}
                    className="pointer-events-auto flex max-w-full min-w-0 flex-wrap outline-none items-center justify-end gap-x-2.5 gap-y-2 rounded-[1.75rem] bg-[var(--iris-isla-dinamica-fondo)] py-2 pr-2 pl-5 text-[var(--iris-isla-dinamica-texto)] shadow-[var(--iris-isla-dinamica-sombra)] lg:gap-3"
                >
                    <Contenido vista={vista} sacudiendo={sacudiendo} proceso={proceso} alCerrarGuardado={alCerrarGuardado} />
                    {cerrarProceso ? <BotonCerrar etiqueta="Cerrar" alPresionar={cerrarProceso} /> : null}
                </div>
            ) : null}
        </div>
        </>
    );
}

/** Lo que lee el lector de pantalla para cada estado. */
function anuncioIsla(vista: NonNullable<VistaIsla>, sacudiendo: boolean): string {
    if (vista.tipo === "cambios") {
        const c = vista.cambios;
        if (c.enviando) return c.textoEnviando ?? "Guardando…";
        if (c.error) return `No se pudo guardar: ${c.error}`;
        if (sacudiendo) return "Tienes cambios sin guardar";
        const faltan = c.faltan ?? [];
        return faltan.length > 0 ? (c.motivo ?? textoFaltan(faltan)) : textoCambios(c.cantidad);
    }
    if (vista.tipo === "seleccion") return vista.seleccion.texto ?? textoSeleccion(vista.seleccion.cantidad);
    if (vista.tipo === "guardado") return vista.guardado.texto ?? "Guardado";
    return vista.proceso.texto;
}
