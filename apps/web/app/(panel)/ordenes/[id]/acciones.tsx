"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
    AccionFija,
    avisar,
    Aviso,
    Boton,
    BotonEnviar,
    CampoArea,
    CampoSelector,
    DialogoCerrar,
    DialogoPie,
    MenuAcciones,
    PanelProtegido,
    useCambiosSinGuardar,
    type AccionMenu,
} from "@iris/ui";
import { Ban, CalendarClock, CalendarSync, ChevronDown, CirclePause, CirclePlay, RotateCcw, RotateCw, UserRoundMinus, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useForm, useWatch, type FieldValues, type Path, type UseFormSetError } from "react-hook-form";
import { DialogoQuitarTecnico, PanelProgramarVisita } from "@/componentes/ordenes/programar-visita";
import type { Usuario } from "@/componentes/tickets/catalogos";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { erroresACampos } from "@/lib/formularios";
import type { Permiso } from "@/lib/menu";
import { entradaPausar, esquemaMotivoOrden, esquemaPausar, type DatosPausar } from "@/lib/ordenes/esquemas";
import { MOTIVOS_PAUSA, type EstadoOrden, type MotivoPausa, type Orden, type OrdenDetalle } from "@/lib/ordenes/presentacion";
import { modoProgramar, programableDeOrden, puedeProgramarVisita, puedeQuitarTecnico, textoAccionProgramar } from "@/lib/ordenes/programar";
import { useSesion } from "@/lib/sesion";
import { avisoOrden } from "@/lib/avisos";

/** Acciones de la ficha que no son «Programar visita» (esa va en su propio panel). */
export type AccionOrden = "pausar" | "reanudar" | "cancelar" | "reabrir";

type DefAccion = { etiqueta: string; icono: LucideIcon; permiso: Permiso; estados: readonly EstadoOrden[]; titulo: string };

/**
 * Acciones del panel (nunca PATCH de estado): permiso del mismo nombre y estados en que la API
 * las acepta (README de campo). Salir, llegar, cerrar y fallar son del técnico en la app de campo
 * (con la orden pausada la API los rechaza: 422 `orden_pausada`). Quién va y cuándo es «Programar
 * visita» (`PanelProgramarVisita`); quitar el técnico, «Quitar técnico» al final del «Más».
 */
export const ACCIONES_ORDEN: Record<AccionOrden, DefAccion> = {
    pausar: { etiqueta: "Pausar", icono: CirclePause, permiso: "ordenes.pausar", estados: ["en_camino", "en_sitio"], titulo: "Pausar la orden" },
    reanudar: { etiqueta: "Reanudar", icono: CirclePlay, permiso: "ordenes.reanudar", estados: ["pausada"], titulo: "Reanudar la orden" },
    reabrir: { etiqueta: "Reabrir", icono: RotateCcw, permiso: "ordenes.reabrir", estados: ["fallida", "cancelada"], titulo: "Reabrir orden" },
    cancelar: { etiqueta: "Cancelar orden", icono: Ban, permiso: "ordenes.cancelar", estados: ["pendiente", "programada", "en_camino", "en_sitio", "pausada"], titulo: "Cancelar orden" },
};

const ORDEN: readonly AccionOrden[] = ["reanudar", "pausar", "reabrir", "cancelar"];

export function accionesOrdenDisponibles(orden: Pick<Orden, "estado">, puede: (p: readonly Permiso[]) => boolean): AccionOrden[] {
    return ORDEN.filter((a) => puede([ACCIONES_ORDEN[a].permiso]) && ACCIONES_ORDEN[a].estados.includes(orden.estado));
}

type Abierta = AccionOrden | "programar" | "quitar";

type Props = {
    orden: OrdenDetalle;
    usuarios: readonly Usuario[] | null | undefined;
    /** Nombre del técnico asignado (para «Quitar técnico»). */
    tecnico: string | undefined;
    alHecho: (orden: Orden) => void;
    recargar: () => Promise<void>;
};

/**
 * Acciones de la ficha (regla de fichas): una sola acción principal y «Más». La principal es
 * «Reanudar» en una pausada y, si no, «Programar visita» (o «Reprogramar» con cita). El resto va en
 * «Más»; «Cancelar orden» y «Quitar técnico» al final, separadas y en rojo. En el teléfono la
 * principal queda fija abajo (`AccionFija`).
 */
export function useAccionesOrden({ orden, usuarios, tecnico, alHecho, recargar }: Props): { accion: ReactNode; mas: ReactNode; fija: ReactNode; dialogos: ReactNode } {
    const { puede } = useSesion();
    const [abierta, setAbierta] = useState<Abierta | null>(null);
    const disponibles = accionesOrdenDisponibles(orden, puede);
    const conProgramar = puedeProgramarVisita(orden.estado, puede);
    const quitar = puedeQuitarTecnico(orden, puede);
    const reprogramar = modoProgramar(orden.estado) === "reprogramar";
    const principal: Abierta | null = disponibles.includes("reanudar") ? "reanudar" : conProgramar ? "programar" : (disponibles.find((a) => a !== "cancelar") ?? null);
    const def = (a: Abierta): { etiqueta: string; icono: LucideIcon } =>
        a === "programar"
            ? { etiqueta: textoAccionProgramar(orden.estado), icono: reprogramar ? CalendarSync : CalendarClock }
            : a === "quitar"
              ? { etiqueta: "Quitar técnico", icono: UserRoundMinus }
              : ACCIONES_ORDEN[a];
    const botonPrincipal = (clase?: string) => {
        if (principal === null) return null;
        const d = def(principal);
        const Icono = d.icono;
        return (
            <Boton className={clase} onClick={() => setAbierta(principal)} data-accion-principal={principal}>
                <Icono />
                {d.etiqueta}
            </Boton>
        );
    };
    const resto: AccionMenu[] = [
        ...(conProgramar && principal !== "programar" ? [{ id: "programar", ...def("programar"), texto: def("programar").etiqueta, alElegir: () => setAbierta("programar") }] : []),
        ...disponibles
            .filter((a) => a !== principal)
            .map((a) => ({ id: a, texto: ACCIONES_ORDEN[a].etiqueta, icono: ACCIONES_ORDEN[a].icono, peligro: a === "cancelar", alElegir: () => setAbierta(a) })),
        ...(quitar ? [{ id: "quitar", texto: "Quitar técnico", icono: UserRoundMinus, peligro: true, alElegir: () => setAbierta("quitar") }] : []),
    ];
    const mas =
        resto.length > 0 ? (
            <MenuAcciones
                etiqueta="Más acciones de la orden"
                acciones={resto}
                alineacion="end"
                disparador={
                    <Boton variante="secundario">
                        Más
                        <ChevronDown />
                    </Boton>
                }
            />
        ) : null;
    const hecho = (o: Orden) => {
        setAbierta(null);
        alHecho(o);
    };
    const dialogos =
        abierta === "programar" ? (
            <PanelProgramarVisita orden={programableDeOrden(orden)} nombres={new Map((usuarios ?? []).map((u) => [u.id, u.nombre]))} alCerrar={() => setAbierta(null)} alHecho={hecho} recargar={recargar} />
        ) : abierta === "quitar" ? (
            <DialogoQuitarTecnico orden={orden} nombre={tecnico} alCerrar={() => setAbierta(null)} alHecho={hecho} />
        ) : abierta ? (
            <DialogoAccionOrden key={abierta} accion={abierta} orden={orden} usuarios={usuarios} alCerrar={() => setAbierta(null)} alHecho={hecho} recargar={recargar} />
        ) : null;
    return {
        accion: botonPrincipal("hidden lg:inline-flex"),
        mas,
        fija: principal !== null ? <AccionFija etiqueta="Acciones de la orden" className="lg:hidden">{botonPrincipal("flex-1")}</AccionFija> : null,
        dialogos,
    };
}

type Envio = <T extends FieldValues>(peticion: (clave: string) => Promise<Orden>, campos: readonly Path<T>[], setError: UseFormSetError<T>) => Promise<void>;
type PropsFormulario = { orden: Orden; enviar: Envio; pie: (etiqueta: string, enviando: boolean, faltan?: readonly string[]) => ReactNode };

function DialogoAccionOrden({
    accion,
    orden,
    usuarios,
    alCerrar,
    alHecho,
    recargar,
}: {
    accion: AccionOrden;
    orden: Orden;
    usuarios: readonly Usuario[] | null | undefined;
    alCerrar: () => void;
    alHecho: (o: Orden) => void;
    recargar: () => Promise<void>;
}) {
    const clave = useRef(nuevaClaveIdempotencia());
    const [error, setError] = useState<unknown>(null);
    const [recargando, setRecargando] = useState(false);
    const def = ACCIONES_ORDEN[accion];

    const enviar: Envio = async (peticion, campos, setErrorCampo) => {
        setError(null);
        try {
            const o = await peticion(clave.current);
            clave.current = nuevaClaveIdempotencia();
            avisar({ titulo: avisoOrden(accion, o, usuarios) });
            alHecho(o);
        } catch (e) {
            clave.current = claveTrasError(e, clave.current);
            if (!erroresACampos(e, campos, setErrorCampo)) {
                setError(e);
            }
        }
    };

    const conflicto = error instanceof ErrorApi && error.estado === 409 && error.codigo !== "idempotencia_en_proceso";

    async function recargarOrden() {
        setRecargando(true);
        try {
            await recargar();
            setError(null);
        } finally {
            setRecargando(false);
        }
    }

    const pie = (etiqueta: string, enviando: boolean, faltan: readonly string[] = []) => (
        <>
            {conflicto ? (
                <Aviso
                    tono="warning"
                    titulo="Alguien más cambió esta orden"
                    accion={
                        <Boton variante="secundario" tamano="sm" onClick={recargarOrden} disabled={recargando}>
                            <RotateCw />
                            {recargando ? "Recargando…" : "Recargar"}
                        </Boton>
                    }
                >
                    Recarga para ver el cambio y vuelve a intentarlo; lo que escribiste se conserva.
                </Aviso>
            ) : error ? (
                <Aviso tono="error" titulo={`No se pudo ${def.etiqueta.toLowerCase()}`}>
                    {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                </Aviso>
            ) : null}
            <DialogoPie>
                <DialogoCerrar asChild>
                    <Boton variante="contorno" disabled={enviando}>
                        Volver
                    </Boton>
                </DialogoCerrar>
                <BotonEnviar enviando={enviando} textoEnviando="Enviando…" disabled={conflicto} faltan={faltan}>
                    {etiqueta}
                </BotonEnviar>
            </DialogoPie>
        </>
    );

    const props: PropsFormulario = { orden, enviar, pie };
    return (
        <PanelProtegido open onOpenChange={(a) => !a && alCerrar()} titulo={def.titulo} descripcion={`${orden.numero} · ${orden.direccion || "Sin dirección"}`}>
            {accion === "cancelar" ? <FormMotivo {...props} accion="cancelar" /> : null}
            {accion === "reabrir" ? <FormMotivo {...props} accion="reabrir" /> : null}
            {accion === "pausar" ? <FormPausar {...props} /> : null}
            {accion === "reanudar" ? <FormReanudar {...props} /> : null}
        </PanelProtegido>
    );
}

const ruta = (o: Orden, clave: string) => ({ path: { id: o.id }, header: { "Idempotency-Key": clave } });

function FormMotivo({ orden, enviar, pie, accion }: PropsFormulario & { accion: "cancelar" | "reabrir" }) {
    const form = useForm({ resolver: zodResolver(esquemaMotivoOrden), defaultValues: { motivo: "" } });
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);
    return (
        <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={form.handleSubmit((d) =>
                enviar(
                    (clave) => {
                        const opciones = { params: ruta(orden, clave), body: { version: orden.version, motivo: d.motivo } };
                        return accion === "cancelar"
                            ? resolver(api().POST("/api/v1/ordenes/{id}/cancelar", opciones))
                            : resolver(api().POST("/api/v1/ordenes/{id}/reabrir", opciones));
                    },
                    ["motivo"],
                    form.setError,
                ),
            )}
        >
            {accion === "cancelar" ? (
                <Aviso tono="warning" titulo="La orden deja de estar en la ruta del técnico">
                    Si viene de un ticket, el ticket recibe una nota interna. Se puede reabrir después.
                </Aviso>
            ) : (
                <p className="text-sm text-muted-foreground">La orden vuelve a pendiente para asignarla y programarla de nuevo.</p>
            )}
            <CampoArea etiqueta={accion === "cancelar" ? "Por qué se cancela" : "Por qué se reabre"} rows={3} maxLength={500} autoFocus error={form.formState.errors.motivo?.message} {...form.register("motivo")} />
            {pie(accion === "cancelar" ? "Cancelar orden" : "Reabrir", form.formState.isSubmitting)}
        </form>
    );
}

function FormPausar({ orden, enviar, pie }: PropsFormulario) {
    const form = useForm<DatosPausar>({ resolver: zodResolver(esquemaPausar), defaultValues: { motivo: "esperando_material", nota: "" } });
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);
    const motivo = useWatch({ control: form.control, name: "motivo" });
    return (
        <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={form.handleSubmit((d) =>
                enviar((clave) => resolver(api().POST("/api/v1/ordenes/{id}/pausar", { params: ruta(orden, clave), body: entradaPausar(d, orden.version) })), ["motivo", "nota"], form.setError),
            )}
        >
            <p className="text-sm text-muted-foreground">La cita sigue en la agenda y en la ruta. Para seguir, reanúdala; también se puede reprogramar o cancelar.</p>
            <CampoSelector etiqueta="Motivo" error={form.formState.errors.motivo?.message} {...form.register("motivo")}>
                {(Object.keys(MOTIVOS_PAUSA) as MotivoPausa[]).map((m) => (
                    <option key={m} value={m}>
                        {MOTIVOS_PAUSA[m]}
                    </option>
                ))}
            </CampoSelector>
            <CampoArea
                etiqueta={motivo === "otro" ? "Nota" : "Nota (opcional)"}
                rows={3}
                maxLength={2000}
                error={form.formState.errors.nota?.message}
                {...form.register("nota")}
            />
            {pie("Pausar", form.formState.isSubmitting)}
        </form>
    );
}

function FormReanudar({ orden, enviar, pie }: PropsFormulario) {
    const form = useForm();
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);
    return (
        <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={form.handleSubmit(() => enviar((clave) => resolver(api().POST("/api/v1/ordenes/{id}/reanudar", { params: ruta(orden, clave), body: { version: orden.version } })), [], form.setError))}
        >
            <p className="text-sm text-muted-foreground">
                La orden vuelve a {orden.pausadaDesde === "en_sitio" ? "«En sitio»" : "«En camino»"} y el tiempo de esta pausa se suma al total.
            </p>
            {pie("Reanudar", form.formState.isSubmitting)}
        </form>
    );
}
