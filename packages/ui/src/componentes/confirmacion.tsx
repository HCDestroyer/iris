"use client";

import { AlertDialog, Surface } from "@heroui/react";
import { TriangleAlert, type LucideIcon } from "lucide-react";
import { createContext, use, useId, useMemo, useState, type ReactNode } from "react";
import { claveIdempotencia } from "../idempotencia";
import { cn } from "../utilidades";
import { CampoArea } from "./area-texto";
import { Boton } from "./boton";
import { Campo } from "./campo";
import { clasesContenedor, clasesFondo, clasesPanel } from "./dialogo";
import { ErrorFormulario, type ErrorDeCampo } from "./error-formulario";

/*
 * Confirmaciones en niveles (regla única de Argos, PM 30 nov 2026). El problema es confirmar de
 * menos: eliminar algo con nombre sube a nivel 3.
 *
 * | Nivel | Cuándo                                                                 | Pieza                               |
 * | 0     | Se deshace igual de fácil (interruptores, filtros, quitar sin guardar) | sin modal: `avisar` con «Deshacer»  |
 * | 1     | Mueve dinero o el estado de muchos, sale del sistema, no se deshace    | `ConfirmacionModal`                 |
 * | 2     | Anular, retirar, revocar, desactivar algo con historial                 | `AccionMotivoModal` (motivo)        |
 * | 3     | Afecta la empresa entera o un periodo sin reverso simple (eliminar…)    | cualquiera de las dos + `escribir`  |
 *
 * Las dos son el `AlertDialog` de HeroUI (`role="alertdialog"`): no se cierran tocando fuera, el
 * foco empieza en «Volver» y el error del servidor (409, 422, 501…) se queda dentro del modal.
 */

// --- Resumen en pares -------------------------------------------------------------------------

export type ParResumen = { etiqueta: string; valor: ReactNode };

export type PropsResumenPares = {
    pares: readonly ParResumen[];
    /** Nombre accesible de la lista («Resumen de la sincronización»). */
    etiqueta?: string;
    className?: string;
};

/**
 * Pares etiqueta–valor en un panel gris sin borde (`Surface` terciaria de HeroUI): etiqueta tenue a
 * la izquierda y valor a la derecha (las cifras alineadas). Es el resumen de los modales de
 * confirmación y de los indicadores dentro de una tarjeta (un solo nivel de tarjeta).
 */
export function ResumenPares({ pares, etiqueta, className }: PropsResumenPares) {
    if (pares.length === 0) return null;
    return (
        <Surface variant="tertiary" data-slot="resumen-pares" className={cn("rounded-xl px-3.5 py-2.5", className)}>
            <dl aria-label={etiqueta} className="grid gap-1.5 text-sm">
                {pares.map((p) => (
                    <div key={p.etiqueta} className="flex min-w-0 items-baseline justify-between gap-3">
                        <dt className="shrink-0 text-muted-foreground">{p.etiqueta}</dt>
                        <dd className="min-w-0 text-right font-medium break-words tabular-nums">{p.valor}</dd>
                    </div>
                ))}
            </dl>
        </Surface>
    );
}

// --- Piezas comunes ---------------------------------------------------------------------------

/** Un error para mostrar dentro del modal. */
export type ErrorConfirmacion = { titulo: string; detalle?: ReactNode; errores?: readonly ErrorDeCampo[] };

/** Texto genérico cuando no se sabe qué pasó. */
export const TEXTO_ERROR_GENERICO = "No se pudo completar. Intenta otra vez.";

/**
 * Por omisión, un texto genérico: **nunca** el `message` del error (puede traer el `title` del
 * servidor, un mensaje crudo de JS o de la red). La app pasa el suyo con `ProveedorConfirmaciones`
 * o la prop `describirError` (en el panel, `describirErrorConfirmacion` de `lib/api/errores.ts`).
 */
export function errorPorOmision(): ErrorConfirmacion {
    return { titulo: TEXTO_ERROR_GENERICO };
}

/** Estado HTTP del error, si lo trae (`estado` del `ErrorApi` del panel, o `status`); 0 sin respuesta. */
function estadoHttp(error: unknown): number {
    if (typeof error !== "object" || error === null) return 0;
    const e = error as { estado?: unknown; status?: unknown };
    const valor = typeof e.estado === "number" ? e.estado : typeof e.status === "number" ? e.status : 0;
    return Number.isFinite(valor) ? valor : 0;
}

/**
 * Clave para reintentar tras un error. Solo una respuesta de error **definitiva** (4xx, salvo 408 y
 * 429) estrena clave: la API guardó ese error con la anterior. Sin respuesta (red, tiempo agotado),
 * con 408, 429 o 5xx (la API libera la clave) se reusa la misma, para no duplicar la acción si el
 * primer intento sí llegó.
 */
export function claveTrasErrorPorOmision(error: unknown, clave: string, crear: () => string = claveIdempotencia): string {
    const estado = estadoHttp(error);
    const definitivo = estado >= 400 && estado < 500 && estado !== 408 && estado !== 429;
    return definitivo ? crear() : clave;
}

/** Lo que la app fija una vez para todos los modales (`ProveedorConfirmaciones`). */
export type AjustesConfirmaciones = {
    /** Traduce el error a título, detalle y `errors[]` (el `problem+json` de la API). */
    describirError?: (error: unknown) => ErrorConfirmacion;
    /** Regla de la clave para reintentar (por omisión, `claveTrasErrorPorOmision`). */
    claveTrasError?: (error: unknown, clave: string) => string;
};

const ContextoConfirmaciones = createContext<AjustesConfirmaciones>({});

/** Fija `describirError` (y `claveTrasError`) para todos los modales de confirmación de adentro. */
export function ProveedorConfirmaciones({ children, ...ajustes }: AjustesConfirmaciones & { children: ReactNode }) {
    const { describirError, claveTrasError } = ajustes;
    const valor = useMemo<AjustesConfirmaciones>(() => ({ ...(describirError ? { describirError } : {}), ...(claveTrasError ? { claveTrasError } : {}) }), [describirError, claveTrasError]);
    return <ContextoConfirmaciones value={valor}>{children}</ContextoConfirmaciones>;
}

/** Siguiente clave tras un intento: la misma si salió bien no aplica (el modal se cierra). */
export function siguienteClave(error: unknown, clave: string, regla: ((error: unknown, clave: string) => string) | undefined, crear: () => string): string {
    return regla ? regla(error, clave) : claveTrasErrorPorOmision(error, clave, crear);
}

/** Nivel 3: ¿lo escrito coincide con la palabra pedida? Sin espacios a los lados; mayúsculas cuentan. */
export function coincideEscribir(escrito: string, pedido: string | undefined): boolean {
    return pedido === undefined || escrito.trim() === pedido.trim();
}

type PropsComunes = {
    open: boolean;
    onOpenChange: (abierto: boolean) => void;
    /** Pregunta con verbo: «¿Sincronizar con Argos?». */
    titulo: ReactNode;
    descripcion?: ReactNode;
    /** Una línea con la consecuencia: «Iris leerá 1 240 clientes y sus servicios.». */
    efecto?: ReactNode;
    /** Texto del botón: el mismo verbo del título y, si aplica, el número («Eliminar 3 tokens»). */
    confirmar: string;
    /** Texto mientras corre (por omisión, «Eliminar 3 tokens…»). */
    textoOcupado?: string;
    /** «Volver» por omisión. */
    textoVolver?: string;
    /** Ícono junto al título (por omisión, ninguno; con `peligro`, el triángulo). */
    icono?: LucideIcon;
    /** Destruye o quita: botón rojo sólido (nivel 2 y 3). */
    peligro?: boolean;
    /** Pares etiqueta–valor en un panel gris arriba de la consecuencia. */
    resumen?: readonly ParResumen[];
    /** Nivel 3: «Escriba ELIMINAR para confirmar»; el botón se habilita al coincidir. */
    escribir?: string;
    /** Más angosto (28 rem en lugar de 32). */
    compacta?: boolean;
    /**
     * Traduce el error a título, detalle y `errors[]`. Sin ella, la de `ProveedorConfirmaciones`; sin
     * proveedor, un texto genérico (nunca el `message` crudo).
     */
    describirError?: (error: unknown) => ErrorConfirmacion;
    /** Contenido extra bajo el resumen. */
    children?: ReactNode;
};

/** Encabezado del modal: ícono, título (`AlertDialog.Heading`) y descripción. */
function Encabezado({ titulo, descripcion, icono, peligro, idDescripcion }: Pick<PropsComunes, "titulo" | "descripcion" | "icono" | "peligro"> & { idDescripcion: string }) {
    const Icono = icono ?? (peligro ? TriangleAlert : undefined);
    return (
        <div className="flex gap-3">
            {Icono ? <Icono aria-hidden className={cn("mt-0.5 size-5 shrink-0", peligro ? "text-error" : "text-primary")} /> : null}
            <div className="grid gap-1">
                <AlertDialog.Heading className="text-lg font-semibold tracking-[-0.015em]">{titulo}</AlertDialog.Heading>
                {descripcion ? (
                    <p id={idDescripcion} className="text-sm text-muted-foreground">
                        {descripcion}
                    </p>
                ) : null}
            </div>
        </div>
    );
}

/** «Volver» a la izquierda y la acción a la derecha; en el teléfono, apilados con la acción arriba. */
function Pie({ volver, accion }: { volver: ReactNode; accion: ReactNode }) {
    return (
        <div data-slot="pie-confirmacion" className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            {volver}
            {accion}
        </div>
    );
}

/** Solo para las pruebas del servidor: `false` dibuja el contenido sin la capa (React Aria no la dibuja en el servidor). */
type ConCapa = { enCapa?: boolean };

/** Capa del modal: telón, contenedor y panel (`AlertDialog` de HeroUI). */
function Capa({ open, onOpenChange, ocupado, compacta, idDescripcion, conDescripcion, enCapa = true, children }: { open: boolean; onOpenChange: (a: boolean) => void; ocupado: boolean; compacta: boolean; idDescripcion: string; conDescripcion: boolean; children: ReactNode } & ConCapa) {
    if (!enCapa) {
        return (
            <div role="alertdialog" data-slot="confirmacion-modal" className={clasesPanel("")}>
                {children}
            </div>
        );
    }
    return (
        <AlertDialog.Backdrop isOpen={open} onOpenChange={(a) => !ocupado && onOpenChange(a)} isDismissable={false} isKeyboardDismissDisabled={ocupado} variant="opaque" className={clasesFondo}>
            <AlertDialog.Container placement="auto" className={clasesContenedor}>
                <AlertDialog.Dialog
                    data-slot="confirmacion-modal"
                    aria-describedby={conDescripcion ? idDescripcion : undefined}
                    className={clasesPanel(compacta ? "sm:w-[min(28rem,calc(100vw-2rem))]" : "sm:w-[min(32rem,calc(100vw-2rem))]")}
                >
                    {children}
                </AlertDialog.Dialog>
            </AlertDialog.Container>
        </AlertDialog.Backdrop>
    );
}

type Ejecucion = { ocupado: boolean; error: ErrorConfirmacion | null; correr: (accion: () => void | Promise<void>) => Promise<boolean> };

/** Corre la acción: mientras tanto el modal no se cierra; si falla, el error queda dentro. */
function useEjecucion(describir: (error: unknown) => ErrorConfirmacion): Ejecucion {
    const [ocupado, setOcupado] = useState(false);
    const [error, setError] = useState<ErrorConfirmacion | null>(null);
    const correr = async (accion: () => void | Promise<void>): Promise<boolean> => {
        setError(null);
        const r = accion();
        if (!(r instanceof Promise)) return true;
        setOcupado(true);
        try {
            await r;
            return true;
        } catch (e) {
            setError(describir(e));
            return false;
        } finally {
            setOcupado(false);
        }
    };
    return { ocupado, error, correr };
}

// --- ConfirmacionModal (niveles 1 y 3) --------------------------------------------------------

export type PropsConfirmacionModal = PropsComunes & {
    /** La acción. Si devuelve una promesa, el modal espera; al terminar bien se cierra solo. */
    ejecutar: () => void | Promise<void>;
    /**
     * `false`: no se cierra solo al terminar (quien lo abre lo cierra), como `DialogoConfirmar`. Si
     * la acción falla, el error queda dentro del modal igual (con `describirError`).
     */
    cerrarAlTerminar?: boolean;
};

/**
 * Confirmación de nivel 1 (y 3 con `escribir`): título como pregunta con verbo, el resumen en
 * pares (panel gris), una línea con la consecuencia y el botón con el mismo verbo y el número
 * (índigo; rojo sólido si destruye). «Volver» a la izquierda.
 */
export function ConfirmacionModal(props: PropsConfirmacionModal) {
    // El contenido se monta en cada apertura: lo escrito y el error empiezan de cero.
    return props.open ? <CuerpoConfirmacion {...props} /> : null;
}

/** Contenido de `ConfirmacionModal` (exportado para las pruebas del servidor). */
export function CuerpoConfirmacion({
    open,
    onOpenChange,
    titulo,
    descripcion,
    efecto,
    confirmar,
    textoOcupado,
    textoVolver = "Volver",
    icono,
    peligro = false,
    resumen = [],
    escribir,
    compacta = false,
    describirError,
    ejecutar,
    cerrarAlTerminar = true,
    enCapa,
    children,
}: PropsConfirmacionModal & ConCapa) {
    const idDescripcion = useId();
    const [escrito, setEscrito] = useState("");
    const ajustes = use(ContextoConfirmaciones);
    const { ocupado, error, correr } = useEjecucion(describirError ?? ajustes.describirError ?? errorPorOmision);
    const listo = coincideEscribir(escrito, escribir);
    return (
        <Capa open={open} onOpenChange={onOpenChange} ocupado={ocupado} compacta={compacta} idDescripcion={idDescripcion} conDescripcion={Boolean(descripcion)} {...(enCapa === undefined ? {} : { enCapa })}>
            <Encabezado titulo={titulo} descripcion={descripcion} icono={icono} peligro={peligro} idDescripcion={idDescripcion} />
            <ResumenPares pares={resumen} etiqueta="Resumen" />
            {children}
            {efecto ? (
                <p data-slot="efecto" className="text-sm">
                    {efecto}
                </p>
            ) : null}
            {escribir !== undefined ? (
                <Campo
                    etiqueta={
                        <>
                            Escriba <strong className="font-mono">{escribir}</strong> para confirmar
                        </>
                    }
                    value={escrito}
                    onChange={(e) => setEscrito(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={ocupado}
                    data-slot="escribir"
                />
            ) : null}
            {error ? <ErrorFormulario titulo={error.titulo} detalle={error.detalle} errores={error.errores ?? []} /> : null}
            <Pie
                volver={
                    <Boton variante="contorno" disabled={ocupado} autoFocus onClick={() => onOpenChange(false)}>
                        {textoVolver}
                    </Boton>
                }
                accion={
                    <Boton
                        variante={peligro ? "peligro" : "primario"}
                        disabled={ocupado || !listo}
                        onClick={async () => {
                            const bien = await correr(ejecutar);
                            if (bien && cerrarAlTerminar) onOpenChange(false);
                        }}
                    >
                        {ocupado ? (textoOcupado ?? `${confirmar}…`) : confirmar}
                    </Boton>
                }
            />
        </Capa>
    );
}

// --- AccionMotivoModal (nivel 2, o 3 con `escribir`) -----------------------------------------

export type PropsAccionMotivoModal = PropsComunes & {
    /**
     * La acción con el motivo (sin espacios a los lados) y la `Idempotency-Key` de este intento: una
     * nueva cada vez que el modal se abre. Al terminar bien se cierra solo; si falla, el error queda
     * dentro.
     */
    ejecutar: (motivo: string, claveIdempotencia: string) => Promise<void>;
    /** «Motivo» por omisión. */
    etiqueta?: string;
    placeholder?: string;
    /** Ayuda bajo el campo («Queda en la auditoría.» por omisión). */
    ayuda?: ReactNode;
    /** Mínimo de caracteres del motivo (1 por omisión: es obligatorio). */
    minimo?: number;
    /** Máximo de caracteres del motivo (el del validador del servidor); sin tope por omisión. */
    maximo?: number;
    /**
     * Clave para reintentar tras un error. Por omisión (`claveTrasErrorPorOmision`), una nueva solo
     * tras un error definitivo (4xx salvo 408 y 429); sin respuesta, 408, 429 o 5xx, la misma.
     */
    claveTrasError?: (error: unknown, clave: string) => string;
    /** Genera las claves (por omisión `crypto.randomUUID`). */
    crearClave?: () => string;
};

/**
 * Acción con motivo (nivel 2; nivel 3 con `escribir`): el resumen arriba, el motivo obligatorio
 * (queda en la auditoría) y el botón con el verbo, rojo sólido. Lleva su `Idempotency-Key`, nueva
 * al abrirse.
 */
export function AccionMotivoModal(props: PropsAccionMotivoModal) {
    return props.open ? <CuerpoAccionMotivo {...props} /> : null;
}

/** Contenido de `AccionMotivoModal` (exportado para las pruebas del servidor). */
export function CuerpoAccionMotivo({
    open,
    onOpenChange,
    titulo,
    descripcion,
    efecto,
    confirmar,
    textoOcupado,
    textoVolver = "Volver",
    icono,
    peligro = true,
    resumen = [],
    escribir,
    compacta = false,
    describirError,
    ejecutar,
    etiqueta = "Motivo",
    placeholder,
    ayuda = "Queda en la auditoría.",
    minimo = 1,
    maximo,
    claveTrasError,
    crearClave = claveIdempotencia,
    enCapa,
    children,
}: PropsAccionMotivoModal & ConCapa) {
    const idDescripcion = useId();
    // Se monta en cada apertura: la clave es nueva cada vez que se abre.
    const [clave, setClave] = useState(crearClave);
    const [motivo, setMotivo] = useState("");
    const [escrito, setEscrito] = useState("");
    const ajustes = use(ContextoConfirmaciones);
    const { ocupado, error, correr } = useEjecucion(describirError ?? ajustes.describirError ?? errorPorOmision);
    const limpio = motivo.trim();
    const faltaMotivo = limpio.length < minimo;
    const listo = !faltaMotivo && coincideEscribir(escrito, escribir);
    return (
        <Capa open={open} onOpenChange={onOpenChange} ocupado={ocupado} compacta={compacta} idDescripcion={idDescripcion} conDescripcion={Boolean(descripcion)} {...(enCapa === undefined ? {} : { enCapa })}>
            <Encabezado titulo={titulo} descripcion={descripcion} icono={icono} peligro={peligro} idDescripcion={idDescripcion} />
            <ResumenPares pares={resumen} etiqueta="Resumen" />
            {children}
            {efecto ? (
                <p data-slot="efecto" className="text-sm">
                    {efecto}
                </p>
            ) : null}
            <CampoArea
                etiqueta={etiqueta}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder={placeholder}
                ayuda={ayuda}
                rows={3}
                required
                {...(maximo !== undefined ? { maxLength: maximo } : {})}
                disabled={ocupado}
                data-slot="motivo"
            />
            {escribir !== undefined ? (
                <Campo
                    etiqueta={
                        <>
                            Escriba <strong className="font-mono">{escribir}</strong> para confirmar
                        </>
                    }
                    value={escrito}
                    onChange={(e) => setEscrito(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={ocupado}
                    data-slot="escribir"
                />
            ) : null}
            {error ? <ErrorFormulario titulo={error.titulo} detalle={error.detalle} errores={error.errores ?? []} /> : null}
            <Pie
                volver={
                    <Boton variante="contorno" disabled={ocupado} autoFocus onClick={() => onOpenChange(false)}>
                        {textoVolver}
                    </Boton>
                }
                accion={
                    <Boton
                        variante={peligro ? "peligro" : "primario"}
                        disabled={ocupado || !listo}
                        onClick={async () => {
                            let fallo: unknown = null;
                            const bien = await correr(async () => {
                                try {
                                    await ejecutar(limpio, clave);
                                } catch (e) {
                                    fallo = e;
                                    throw e;
                                }
                            });
                            if (bien) onOpenChange(false);
                            else setClave(siguienteClave(fallo, clave, claveTrasError ?? ajustes.claveTrasError, crearClave));
                        }}
                    >
                        {ocupado ? (textoOcupado ?? `${confirmar}…`) : confirmar}
                    </Boton>
                }
            />
        </Capa>
    );
}
