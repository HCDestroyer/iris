"use client";

import { CircleAlert } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Boton, type PropsBoton } from "./boton";
import { ConfirmacionModal, type ErrorConfirmacion } from "./confirmacion";
import { Dialogo, type PropsDialogo } from "./dialogo";
import { Hoja, HojaContenido } from "./hoja";

/*
 * Patrón de formularios en modales (pedido del PM: «los modales deben alertar si no hay selección
 * o impedir guardar»). Sin dependencia de react-hook-form: la app le pasa `isDirty`, lo que falta
 * y `setError`.
 *
 *   <DialogoProtegido open={abierto} onOpenChange={setAbierto}>      // pide confirmar al cerrar con cambios
 *       <DialogoContenido titulo="…">
 *           <MiFormulario />                                      // useCambiosSinGuardar(form.formState.isDirty)
 *       </DialogoContenido>
 *   </DialogoProtegido>
 *
 *   <BotonEnviar faltan={cliente ? [] : ["el cliente"]} enviando={isSubmitting}>Crear</BotonEnviar>
 *   <DialogoConfirmar peligro titulo="¿Desactivar el buzón?" … alConfirmar={desactivar} />
 *
 * El mismo registro de cambios lo usa `FormularioPagina` (formularios en pantalla propia).
 */

// --- Cambios sin guardar --------------------------------------------------------------------

type ContextoProtegido = { reportar: (id: string, sucio: boolean, ocupado: boolean) => void };

const Contexto = createContext<ContextoProtegido | null>(null);

/**
 * Avisa al `DialogoProtegido` o `FormularioPagina` más cercano si el formulario tiene cambios sin
 * guardar (`form.formState.isDirty`) y si se está enviando (`isSubmitting`: mientras tanto no se
 * puede cerrar ni descartar). Fuera de ellos no hace nada.
 */
export function useCambiosSinGuardar(sucio: boolean, ocupado = false) {
    const contexto = useContext(Contexto);
    const id = useId();
    useEffect(() => {
        if (!contexto) return undefined;
        contexto.reportar(id, sucio, ocupado);
        return () => contexto.reportar(id, false, false);
    }, [contexto, id, sucio, ocupado]);
}

function conValor(antes: ReadonlySet<string>, id: string, valor: boolean): ReadonlySet<string> {
    if (antes.has(id) === valor) return antes;
    const despues = new Set(antes);
    if (valor) despues.add(id);
    else despues.delete(id);
    return despues;
}

/**
 * Registro de cambios sin guardar de los formularios hijos (los que llaman
 * `useCambiosSinGuardar`). Lo comparten `DialogoProtegido` y `FormularioPagina`.
 */
export function useRegistroCambios() {
    const [sucios, setSucios] = useState<ReadonlySet<string>>(() => new Set());
    const [ocupados, setOcupados] = useState<ReadonlySet<string>>(() => new Set());
    const reportar = useCallback((id: string, valorSucio: boolean, valorOcupado: boolean) => {
        setSucios((antes) => conValor(antes, id, valorSucio));
        setOcupados((antes) => conValor(antes, id, valorOcupado));
    }, []);
    const contexto = useMemo<ContextoProtegido>(() => ({ reportar }), [reportar]);
    const olvidar = useCallback(() => setSucios(new Set()), []);
    return { contexto, sucio: sucios.size > 0, ocupado: ocupados.size > 0, olvidar };
}

/** Proveedor del registro: los `useCambiosSinGuardar` de adentro le reportan. */
export function ProveedorCambios({ valor, children }: { valor: ContextoProtegido; children: ReactNode }) {
    return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export type PropsDialogoProtegido = Omit<PropsDialogo, "open" | "onOpenChange"> & {
    open: boolean;
    onOpenChange: (abierto: boolean) => void;
    /** Cambios sin guardar conocidos por quien abre el diálogo (se suman a los que reportan los formularios). */
    sucio?: boolean;
    /** Mientras se guarda no se puede cerrar (ni con Escape ni tocando fuera). */
    ocupado?: boolean;
    tituloDescartar?: string;
    descripcionDescartar?: string;
};

/**
 * `Dialogo` controlado que, si hay cambios sin guardar, pide confirmación antes de cerrarse
 * (Escape, tocar fuera, la X o «Cancelar»). Cerrar por código (`open = false` tras guardar) no
 * pregunta.
 */
export function DialogoProtegido({
    open,
    onOpenChange,
    sucio = false,
    ocupado = false,
    tituloDescartar = "¿Descartar los cambios?",
    descripcionDescartar = "Lo que escribiste en este formulario se perderá.",
    children,
    ...props
}: PropsDialogoProtegido) {
    const registro = useRegistroCambios();
    const [confirmando, setConfirmando] = useState(false);
    const hayCambios = sucio || registro.sucio;
    const enviando = ocupado || registro.ocupado;

    return (
        <ProveedorCambios valor={registro.contexto}>
            <Dialogo
                open={open}
                onOpenChange={(abierto) => {
                    if (abierto) {
                        onOpenChange(true);
                        return;
                    }
                    if (enviando) return;
                    if (hayCambios) {
                        setConfirmando(true);
                        return;
                    }
                    onOpenChange(false);
                }}
                {...props}
            >
                {children}
            </Dialogo>
            <DialogoConfirmar
                open={open && confirmando && !enviando}
                onOpenChange={setConfirmando}
                titulo={tituloDescartar}
                descripcion={descripcionDescartar}
                textoCancelar="Seguir editando"
                textoConfirmar="Descartar cambios"
                peligro
                alConfirmar={() => {
                    setConfirmando(false);
                    registro.olvidar();
                    onOpenChange(false);
                }}
            />
        </ProveedorCambios>
    );
}

// --- Panel lateral protegido ------------------------------------------------------------------

export type PropsPanelProtegido = {
    open: boolean;
    onOpenChange: (abierto: boolean) => void;
    titulo: ReactNode;
    descripcion?: ReactNode;
    /** Mientras se guarda no se puede cerrar. */
    ocupado?: boolean;
    /**
     * Acciones al pie, en la isla flotante. Un formulario deja su `DialogoPie` dentro del `<form>`
     * (para enviarlo) y también es la isla flotante.
     */
    pie?: ReactNode;
    children: ReactNode;
};

/**
 * Acción en un panel lateral a la derecha (una `Hoja`: panel sólido sobre un telón que oscurece la
 * ficha): para las acciones de 4 o más campos sobre un registro (responder un ticket, programar
 * una orden…).
 * Igual que `DialogoProtegido`: con cambios sin guardar, cerrar (Escape, tocar fuera, la X o
 * «Cancelar» con `DialogoCerrar`) pregunta antes. Por dentro se usan `DialogoPie` y `DialogoCerrar`:
 * el encabezado queda fijo, solo el cuerpo se desplaza y las acciones van en la isla flotante.
 */
export function PanelProtegido({ open, onOpenChange, titulo, descripcion, ocupado = false, pie, children }: PropsPanelProtegido) {
    const registro = useRegistroCambios();
    const [confirmando, setConfirmando] = useState(false);
    const hayCambios = registro.sucio;
    const enviando = ocupado || registro.ocupado;
    const pedirCierre = (abierto: boolean) => {
        if (abierto) {
            onOpenChange(true);
            return;
        }
        if (enviando) return;
        if (hayCambios) {
            setConfirmando(true);
            return;
        }
        onOpenChange(false);
    };
    return (
        <ProveedorCambios valor={registro.contexto}>
            {/* Contexto de diálogo para `DialogoCerrar` («Cancelar») dentro del panel. */}
            <Dialogo open={open} onOpenChange={pedirCierre}>
                <Hoja open={open} onOpenChange={pedirCierre}>
                    <HojaContenido titulo={titulo} descripcion={descripcion} lado="derecha" pie={pie} className="w-screen max-w-full sm:w-[min(30rem,100vw)]" data-slot="panel-accion">
                        {children}
                    </HojaContenido>
                </Hoja>
            </Dialogo>
            <DialogoConfirmar
                open={open && confirmando && !enviando}
                onOpenChange={setConfirmando}
                titulo="¿Descartar los cambios?"
                descripcion="Lo que escribiste en este formulario se perderá."
                textoCancelar="Seguir editando"
                textoConfirmar="Descartar cambios"
                peligro
                alConfirmar={() => {
                    setConfirmando(false);
                    registro.olvidar();
                    onOpenChange(false);
                }}
            />
        </ProveedorCambios>
    );
}

// --- Confirmación -----------------------------------------------------------------------------

export type PropsDialogoConfirmar = {
    open: boolean;
    onOpenChange: (abierto: boolean) => void;
    titulo: ReactNode;
    descripcion?: ReactNode;
    textoConfirmar: string;
    textoCancelar?: string;
    /** Texto del botón mientras corre `alConfirmar`. */
    textoOcupado?: string;
    /** Acción destructiva: botón en tono de error e icono de advertencia. */
    peligro?: boolean;
    /**
     * Si devuelve una promesa, el diálogo espera (botones deshabilitados) y no se cierra solo. Si la
     * promesa falla, el error queda dentro del diálogo (con `describirError`).
     */
    alConfirmar: () => void | Promise<void>;
    /** Traduce el error; sin ella, la de `ProveedorConfirmaciones` o un texto genérico. */
    describirError?: (error: unknown) => ErrorConfirmacion;
    /** Contenido extra bajo la descripción, p. ej. el aviso de error del servidor. */
    children?: ReactNode;
};

/**
 * Confirmación simple (para descartar cambios y los usos de siempre). Desde dic. 2026 es
 * `ConfirmacionModal` (nivel 1) con su comportamiento de antes: no se cierra sola al terminar (quien
 * la abre la cierra). Si la acción falla, el error queda dentro con `describirError` (el del
 * `ProveedorConfirmaciones` de la app), nunca el mensaje crudo. «Cancelar» a la izquierda, con el
 * foco. Para lo nuevo, `ConfirmacionModal` (resumen, consecuencia, «escribir») o
 * `AccionMotivoModal` (motivo).
 */
export function DialogoConfirmar({
    open,
    onOpenChange,
    titulo,
    descripcion,
    textoConfirmar,
    textoCancelar = "Cancelar",
    textoOcupado,
    peligro = false,
    alConfirmar,
    describirError,
    children,
}: PropsDialogoConfirmar) {
    return (
        <ConfirmacionModal
            open={open}
            onOpenChange={onOpenChange}
            titulo={titulo}
            descripcion={descripcion}
            confirmar={textoConfirmar}
            textoVolver={textoCancelar}
            {...(textoOcupado !== undefined ? { textoOcupado } : {})}
            peligro={peligro}
            compacta
            ejecutar={alConfirmar}
            {...(describirError ? { describirError } : {})}
            cerrarAlTerminar={false}
        >
            {children}
        </ConfirmacionModal>
    );
}

// --- Errores del servidor (en `error-formulario.tsx`) ----------------------------------------

export { asignarErrores, campoDelFormulario, ErrorFormulario, type ErrorDeCampo, type PropsErrorFormulario } from "./error-formulario";

// --- Guardar --------------------------------------------------------------------------------

/** «Falta elegir el cliente» / «Falta elegir el cliente y el servicio». */
export function textoFaltan(faltan: readonly string[]): string {
    if (faltan.length === 0) return "";
    const lista = faltan.length === 1 ? faltan[0] : `${faltan.slice(0, -1).join(", ")} y ${faltan[faltan.length - 1]}`;
    return `Falta elegir ${lista} para guardar.`;
}

export type PropsBotonEnviar = Omit<PropsBoton, "type"> & {
    /** Selecciones obligatorias que faltan («el cliente», «el técnico»…): deshabilitan el botón. */
    faltan?: readonly string[];
    enviando?: boolean;
    /** Texto mientras se envía («Guardando…»). */
    textoEnviando?: ReactNode;
    /** Explicación propia en lugar de «Falta elegir …» (p. ej. «Elige el cliente o escribe la dirección»). */
    motivo?: string;
};

/**
 * Botón de enviar del formulario: deshabilitado mientras se envía o mientras falte una selección
 * obligatoria, con el motivo visible a su lado y enlazado (`aria-describedby`). El mensaje del
 * propio campo lo pone el formulario (`ayuda`/`error` del campo).
 */
export function BotonEnviar({ faltan = [], enviando = false, textoEnviando, motivo: propio, disabled, children, id, className, ...props }: PropsBotonEnviar) {
    const generado = useId();
    const idMotivo = `${id ?? generado}-falta`;
    const motivo = faltan.length > 0 ? (propio ?? textoFaltan(faltan)) : "";
    return (
        <span className="contents">
            {motivo ? (
                <p id={idMotivo} className="flex items-center gap-1.5 self-center text-sm text-muted-foreground sm:order-first sm:mr-auto" data-slot="falta">
                    <CircleAlert aria-hidden className="size-4 shrink-0 text-warning" />
                    {motivo}
                </p>
            ) : null}
            <Boton
                type="submit"
                id={id}
                className={className}
                disabled={disabled || enviando || faltan.length > 0}
                aria-describedby={motivo ? idMotivo : undefined}
                {...props}
            >
                {enviando && textoEnviando ? textoEnviando : children}
            </Boton>
        </span>
    );
}

