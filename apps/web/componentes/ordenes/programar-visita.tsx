"use client";

import {
    avisar,
    Aviso,
    Boton,
    BotonEnviar,
    CampoArea,
    CampoFecha,
    CampoHora,
    CampoSelector,
    Cargando,
    Casilla,
    Desplegable,
    DialogoCerrar,
    DialogoConfirmar,
    DialogoPie,
    GrupoOpciones,
    InsigniaEstado,
    PanelProtegido,
    useCambiosSinGuardar,
} from "@iris/ui";
import { RotateCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useAsignables } from "@/componentes/despacho/datos";
import { tecnicosDe } from "@/componentes/ordenes/catalogos";
import { useUsuarios } from "@/componentes/tickets/catalogos";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { esDia, hoyGuatemala, type Dia } from "@/lib/despacho/fechas";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import {
    advertenciaHora,
    avisoProgramar,
    duracionCita,
    entradaAsignar,
    entradaProgramar,
    esquemaProgramar,
    franjasLibres,
    modoProgramar,
    opcionesTecnicos,
    PERMISO_PROGRAMAR,
    programableDeOrden,
    tecnicosDeEmpresa,
    SITUACIONES,
    valoresProgramar,
    type DatosProgramar,
    type DestinoProgramar,
    type OpcionTecnico,
    type Programable,
    type ValoresProgramar,
} from "@/lib/ordenes/programar";
import { TIPOS_ORDEN, type Orden } from "@/lib/ordenes/presentacion";
import { useSesion } from "@/lib/sesion";

/** Órdenes pendientes que se ofrecen cuando el panel se abre sin una (Mes, Mapa, hueco del calendario). */
const LIMITE_CANDIDATAS = 100;
const OTRA_HORA = "otra";

type Props = {
    /** La orden a programar; sin ella, el panel la pide (pendientes, las «Sin técnico» primero). */
    orden: Programable | null;
    /** Lo que ya viene puesto: destino del arrastre, día del Mes, técnico del Mapa. */
    destino?: DestinoProgramar;
    /** Nombres de técnicos que ya tiene la pantalla (para el aviso si la lista del día no lo trae). */
    nombres?: ReadonlyMap<number, string>;
    alCerrar: () => void;
    alHecho: (orden: Orden) => void;
    /** Relee la orden tras un 409 (la versión nueva llega por `orden`). */
    recargar?: () => Promise<void>;
};

/**
 * «Programar visita»: quién va y cuándo, en un panel lateral con telón (pregunta antes de salir con
 * cambios). Campos en este orden: (orden), día, técnico de `GET /tecnicos/asignables` de ese día,
 * hora (franjas libres u «Otra hora»), ventana con el cliente (plegada) y motivo al reprogramar.
 */
export function PanelProgramarVisita(props: Props) {
    const titulo = props.orden ? (modoProgramar(props.orden.estado) === "reprogramar" ? "Reprogramar visita" : "Programar visita") : "Programar visita";
    const descripcion = props.orden ? `${props.orden.numero} · ${props.orden.direccion || "Sin dirección"}` : "Elige la orden, el día, el técnico y la hora.";
    return (
        <PanelProtegido open onOpenChange={(a) => !a && props.alCerrar()} titulo={titulo} descripcion={descripcion}>
            <FormularioProgramar {...props} />
        </PanelProtegido>
    );
}

function useCandidatas(activo: boolean) {
    return useLectura<Orden[] | null>(async (signal) => {
        if (!activo) return null;
        const p = await resolver(api().GET("/api/v1/ordenes", { params: { query: { estado: ["pendiente"], limit: LIMITE_CANDIDATAS } }, signal }));
        // Las que no tienen técnico primero: son las que más falta les hace.
        return [...(p.data ?? [])].sort((a, b) => Number(a.tecnicoId !== null) - Number(b.tecnicoId !== null));
    });
}

function FormularioProgramar({ orden: fija, destino, nombres, alHecho, recargar }: Props) {
    const { puede, yo } = useSesion();
    const hoy = hoyGuatemala();
    const [error, setError] = useState<unknown>(null);
    const [recargando, setRecargando] = useState(false);
    const [otraHora, setOtraHora] = useState(false);
    const candidatas = useCandidatas(fija === null);

    const puedeProgramar = puede([PERMISO_PROGRAMAR.programar]);
    const puedeAsignar = puede([PERMISO_PROGRAMAR.asignar]);
    // Solo con `ordenes.asignar` (sin programar), una pendiente solo se puede dejar asignada.
    const soloAsignar = (fija === null || fija.estado === "pendiente") && !puedeProgramar && puedeAsignar;

    const form = useForm<ValoresProgramar>({
        defaultValues: valoresProgramar(fija, destino, hoy, soloAsignar),
        mode: "onTouched",
    });
    const [ordenTexto, fecha, tecnicoTexto, hora, sinFecha] = useWatch({ control: form.control, name: ["ordenId", "fecha", "tecnicoId", "hora", "sinFecha"] });
    const lista = candidatas.estado === "listo" ? (candidatas.datos ?? []) : [];
    const elegida = fija ?? (() => {
        const o = lista.find((x) => String(x.id) === ordenTexto);
        return o ? programableDeOrden(o) : null;
    })();
    const modo = (elegida ? modoProgramar(elegida.estado) : "programar") ?? "programar";
    const duracion = elegida ? (modo === "reprogramar" ? duracionCita(elegida) : null) : null;
    const esquema = esquemaProgramar({ modo, duracion });
    useCambiosSinGuardar(form.formState.isDirty, form.formState.isSubmitting);

    const dia: Dia = esDia(fecha) ? fecha : hoy;
    // La lista del día pide `agenda.ver`; sin él (o si falla), los usuarios con rol técnico, sin disponibilidad.
    const veAgenda = puede(["agenda.ver"]);
    const asignables = useAsignables(elegida && veAgenda ? { fecha: dia, tipo: elegida.tipo, zonaId: elegida.zonaId, ordenId: modo === "reprogramar" ? elegida.id : null } : null);
    const datosAsignables = asignables.estado === "listo" ? asignables.datos : null;
    const sinLista = !veAgenda || asignables.estado === "error";
    // Solo se pide cuando hace falta (sin lista del día), y solo con los de la empresa de la orden.
    const usuarios = useUsuarios(sinLista && elegida !== null);
    const empresa = elegida?.empresaId === undefined ? (yo.empresaActiva?.id ?? null) : elegida.empresaId;
    const respaldo = sinLista && usuarios.estado === "listo" && usuarios.datos ? tecnicosDeEmpresa(tecnicosDe(usuarios.datos), empresa) : null;
    const opciones: OpcionTecnico[] = datosAsignables
        ? opcionesTecnicos(datosAsignables.data ?? [])
        : (respaldo ?? []).map((u) => ({ usuarioId: u.id, nombre: u.nombre, disponible: true, texto: u.nombre }));
    const tecnicoId = /^\d+$/.test(tecnicoTexto) ? Number(tecnicoTexto) : null;
    const elegido = datosAsignables?.data?.find((a) => a.usuarioId === tecnicoId);
    const duracionVisita = duracion ?? datosAsignables?.duracionMin ?? 60;
    const franjas = elegido && elegido.disponible ? franjasLibres(elegido.libres ?? [], dia, duracionVisita) : [];
    const enFranja = franjas.includes(hora);
    const mostrarOtra = otraHora || (hora !== "" && !enFranja) || (elegido !== undefined && franjas.length === 0) || sinLista;
    const advertencia = !sinFecha && !enFranja ? advertenciaHora(elegido, dia, hora, duracionVisita) : null;

    const accionFinal = sinFecha ? "asignar" : modo;
    // Otra orden u otra acción es otro intento lógico: clave nueva (un 5xx la conserva para reintentar lo mismo).
    const clave = useClaveIdempotencia(`${ordenTexto}:${accionFinal}`);
    const permitido = puede([PERMISO_PROGRAMAR[accionFinal]]);
    const vivo = esquema.safeParse(form.getValues());
    const faltan = vivo.success
        ? []
        : [
              ...new Set(
                  vivo.error.issues.flatMap((i) => {
                      const campo = i.path[0];
                      return campo === "ordenId" ? ["la orden"] : campo === "tecnicoId" ? ["el técnico"] : campo === "fecha" ? ["el día"] : campo === "hora" && !form.getValues("hora") ? ["la hora"] : [];
                  }),
              ),
          ];
    const conflicto = error instanceof ErrorApi && error.estado === 409 && error.codigo !== "idempotencia_en_proceso";

    async function enviar(v: ValoresProgramar) {
        const r = esquema.safeParse(v);
        if (!r.success) {
            for (const i of r.error.issues) form.setError(i.path[0] as keyof ValoresProgramar, { type: "validacion", message: i.message });
            return;
        }
        const d: DatosProgramar = r.data;
        const version = elegida?.version;
        if (version === undefined) return;
        setError(null);
        try {
            const params = { path: { id: d.ordenId }, header: { "Idempotency-Key": clave.actual() } };
            let o: Orden;
            if (d.accion === "asignar") {
                o = await resolver(api().POST("/api/v1/ordenes/{id}/asignar", { params, body: entradaAsignar(version, d.tecnicoId) }));
            } else {
                const body = entradaProgramar(d, version);
                o =
                    d.accion === "programar"
                        ? await resolver(api().POST("/api/v1/ordenes/{id}/programar", { params, body }))
                        : await resolver(api().POST("/api/v1/ordenes/{id}/reprogramar", { params, body }));
            }
            clave.renovar();
            const nombre = datosAsignables?.data?.find((a) => a.usuarioId === o.tecnicoId)?.nombre ?? (o.tecnicoId !== null ? nombres?.get(o.tecnicoId) : undefined);
            avisar({ titulo: avisoProgramar(d.accion, o, nombre) });
            alHecho(o);
        } catch (e) {
            clave.trasError(e);
            if (e instanceof ErrorApi && e.estado === 422) {
                for (const x of e.errores) {
                    const campo = x.field.replace(/^body\./, "");
                    if (campo === "tecnicoId" || campo === "motivo") form.setError(campo, { type: "servidor", message: x.message });
                    else if (campo === "inicio" || campo === "fin") form.setError("hora", { type: "servidor", message: x.message });
                    else if (campo.startsWith("ventana")) form.setError("ventanaDesde", { type: "servidor", message: x.message });
                }
            }
            setError(e);
        }
    }

    async function recargarOrden() {
        if (!recargar) return;
        setRecargando(true);
        try {
            await recargar();
            setError(null);
        } finally {
            setRecargando(false);
        }
    }

    const errores = form.formState.errors;
    const enviando = form.formState.isSubmitting;
    const textoBoton = accionFinal === "asignar" ? "Asignar sin fecha" : modo === "reprogramar" ? "Reprogramar" : "Programar";
    const desconocido = tecnicoId !== null && !opciones.some((o) => o.usuarioId === tecnicoId);
    const fijar = (campo: keyof ValoresProgramar, valor: string | boolean) => form.setValue(campo, valor as never, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });

    return (
        <form noValidate className="flex flex-col gap-4" aria-label={textoBoton} onSubmit={form.handleSubmit(enviar)} data-testid="programar-visita">
            {fija === null ? (
                candidatas.estado === "error" ? (
                    <Aviso
                        tono="error"
                        titulo="No se pudieron leer las órdenes pendientes"
                        accion={
                            <Boton variante="secundario" tamano="sm" onClick={candidatas.reintentar}>
                                <RotateCw />
                                Reintentar
                            </Boton>
                        }
                    >
                        {mensajeDeError(candidatas.error).titulo}
                    </Aviso>
                ) : (
                    <CampoSelector
                        etiqueta="Orden"
                        disabled={candidatas.estado === "cargando"}
                        ayuda={candidatas.estado === "listo" && lista.length === 0 ? "No hay órdenes pendientes." : undefined}
                        error={errores.ordenId?.message}
                        {...form.register("ordenId")}
                    >
                        <option value="">{candidatas.estado === "cargando" ? "Cargando órdenes…" : "Elige la orden"}</option>
                        {lista.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.numero} · {TIPOS_ORDEN[o.tipo].texto} · {o.situacion ? SITUACIONES[o.situacion].texto : ""} · {o.direccion || "Sin dirección"}
                            </option>
                        ))}
                    </CampoSelector>
                )
            ) : null}

            {!sinFecha ? <CampoFecha etiqueta="Día" error={errores.fecha?.message} {...form.register("fecha")} /> : null}

            <div className="grid gap-1.5">
                <CampoSelector
                    etiqueta="Técnico"
                    disabled={elegida === null}
                    ayuda={
                        elegida === null
                            ? "Elige primero la orden."
                            : sinLista
                              ? "Técnicos de la empresa, sin su disponibilidad: Iris la valida al guardar."
                              : sinFecha
                                ? undefined
                                : "Los disponibles ese día primero, con el tiempo que les queda libre."
                    }
                    error={errores.tecnicoId?.message}
                    {...form.register("tecnicoId", { onChange: () => setOtraHora(false) })}
                >
                    <option value="">{asignables.estado === "cargando" && elegida ? "Cargando técnicos…" : "Elige el técnico"}</option>
                    {desconocido ? <option value={tecnicoId}>{nombres?.get(tecnicoId) ?? `Técnico ${tecnicoId}`} · no aparece como asignable</option> : null}
                    {opciones.map((o) => (
                        <option key={o.usuarioId} value={o.usuarioId}>
                            {sinFecha ? o.nombre : o.texto}
                        </option>
                    ))}
                </CampoSelector>
                {asignables.estado === "error" ? (
                    <Aviso
                        tono="warning"
                        titulo="No se pudo comprobar la disponibilidad"
                        accion={
                            <Boton variante="secundario" tamano="sm" onClick={asignables.reintentar}>
                                <RotateCw />
                                Reintentar
                            </Boton>
                        }
                    >
                        {respaldo
                            ? "Elige al técnico de la lista y guarda igual: Iris valida el turno, las ausencias y la capacidad."
                            : "Tampoco se pudo leer la lista de técnicos. Reintenta para poder elegir uno."}
                    </Aviso>
                ) : null}
                {!veAgenda && elegida !== null && !respaldo ? (
                    <Aviso tono="warning" titulo="No puedes ver la lista de técnicos">
                        {usuarios.estado === "cargando" ? "Cargando los técnicos…" : "Hace falta el permiso «agenda.ver» o «usuarios.ver» para elegir al técnico."}
                    </Aviso>
                ) : null}
            </div>

            {!sinFecha ? (
                <div className="grid gap-2" data-testid="hora-visita">
                    {asignables.estado === "cargando" && tecnicoId !== null ? <Cargando visible texto="Buscando sus horas libres…" /> : null}
                    {elegido && !elegido.disponible ? (
                        <InsigniaEstado tono="warning" icono={TriangleAlert} texto="No está disponible ese día: elige otro técnico u otro día" />
                    ) : null}
                    {franjas.length > 0 ? (
                        <GrupoOpciones
                            leyenda="Hora"
                            nombre="franja"
                            compactas
                            ayuda="Horas libres del técnico (hora de Guatemala)."
                            opciones={[...franjas.map((f) => ({ valor: f, etiqueta: f })), { valor: OTRA_HORA, etiqueta: "Otra hora" }]}
                            valor={mostrarOtra ? OTRA_HORA : enFranja ? hora : undefined}
                            error={mostrarOtra ? undefined : errores.hora?.message}
                            alCambiar={(v) => {
                                if (v === OTRA_HORA) {
                                    setOtraHora(true);
                                    return;
                                }
                                setOtraHora(false);
                                fijar("hora", v);
                            }}
                        />
                    ) : null}
                    {mostrarOtra || franjas.length === 0 ? (
                        <CampoHora etiqueta={franjas.length > 0 ? "Otra hora" : "Hora"} ayuda={franjas.length > 0 ? undefined : "Hora de Guatemala."} error={errores.hora?.message} {...form.register("hora")} />
                    ) : null}
                    {advertencia ? (
                        <Aviso tono="warning" titulo="Fuera de sus horas libres" data-testid="advertencia-hora">
                            {advertencia} Puedes guardar igual: Iris lo valida.
                        </Aviso>
                    ) : null}
                </div>
            ) : null}

            {!sinFecha ? (
                <Desplegable titulo="Ventana con el cliente (opcional)" abierto={Boolean(form.getValues("ventanaDesde"))} className="rounded-lg border border-border px-3 py-2">
                    <p className="mt-2 text-sm text-muted-foreground">Desde y hasta qué hora puede llegar el técnico, como se acordó con el cliente.</p>
                    <div className="mt-2 grid grid-cols-2 gap-3">
                        <CampoHora etiqueta="Desde" error={errores.ventanaDesde?.message} {...form.register("ventanaDesde")} />
                        <CampoHora etiqueta="Hasta" error={errores.ventanaHasta?.message} {...form.register("ventanaHasta")} />
                    </div>
                </Desplegable>
            ) : null}

            {modo === "reprogramar" && !sinFecha ? (
                <CampoArea etiqueta="Motivo" rows={2} maxLength={500} placeholder="Por qué se mueve la visita" error={errores.motivo?.message} {...form.register("motivo")} />
            ) : null}

            {(elegida === null || elegida.estado === "pendiente") && puedeAsignar && !soloAsignar ? (
                <Casilla
                    etiqueta="Dejar para el técnico, sin fecha todavía"
                    ayuda="Solo se asigna: la orden queda «Asignada sin fecha»."
                    {...form.register("sinFecha")}
                />
            ) : null}
            {soloAsignar ? <p className="text-sm text-muted-foreground">Puedes asignar el técnico; para darle día y hora hace falta el permiso «ordenes.programar».</p> : null}

            {!permitido ? (
                <Aviso tono="warning" titulo="No tienes permiso para esta acción">
                    Hace falta el permiso «{PERMISO_PROGRAMAR[accionFinal]}».
                </Aviso>
            ) : null}
            {conflicto ? (
                <Aviso
                    tono="warning"
                    titulo="Alguien más cambió esta orden"
                    accion={
                        recargar ? (
                            <Boton variante="secundario" tamano="sm" onClick={recargarOrden} disabled={recargando}>
                                <RotateCw />
                                {recargando ? "Recargando…" : "Recargar"}
                            </Boton>
                        ) : undefined
                    }
                >
                    Recarga para ver el cambio y vuelve a intentarlo; lo que elegiste se conserva.
                </Aviso>
            ) : error ? (
                <Aviso tono="error" titulo="No se pudo guardar">
                    {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                </Aviso>
            ) : null}
            <DialogoPie>
                <DialogoCerrar asChild>
                    <Boton variante="contorno" disabled={enviando}>
                        Volver
                    </Boton>
                </DialogoCerrar>
                <BotonEnviar enviando={enviando} textoEnviando="Guardando…" disabled={conflicto || !permitido} faltan={faltan}>
                    {textoBoton}
                </BotonEnviar>
            </DialogoPie>
        </form>
    );
}

/**
 * «Quitar técnico» (al final del «Más», en rojo): confirma y llama a `asignar` sin técnico. La
 * orden vuelve a «Sin técnico» y pierde su cita.
 */
export function DialogoQuitarTecnico({ orden, nombre, alCerrar, alHecho }: { orden: Pick<Orden, "id" | "numero" | "version" | "programadaInicio">; nombre: string | undefined; alCerrar: () => void; alHecho: (o: Orden) => void }) {
    const clave = useClaveIdempotencia();
    return (
        <DialogoConfirmar
            open
            onOpenChange={(a) => !a && alCerrar()}
            titulo={`¿Quitar a ${nombre ?? "el técnico"} de ${orden.numero}?`}
            descripcion={
                orden.programadaInicio
                    ? "La orden vuelve a «Sin técnico» y pierde su cita: hay que programarla de nuevo."
                    : "La orden vuelve a «Sin técnico»: hay que programarla de nuevo."
            }
            textoConfirmar="Quitar técnico"
            textoOcupado="Quitando…"
            peligro
            alConfirmar={async () => {
                try {
                    const o = await resolver(
                        api().POST("/api/v1/ordenes/{id}/asignar", {
                            params: { path: { id: orden.id }, header: { "Idempotency-Key": clave.actual() } },
                            body: entradaAsignar(orden.version),
                        }),
                    );
                    clave.renovar();
                    avisar({ titulo: avisoProgramar("quitar", o, undefined) });
                    alHecho(o);
                } catch (e) {
                    clave.trasError(e);
                    throw e;
                }
            }}
        />
    );
}
