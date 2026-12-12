"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { normalizarMac, type OrdenVista } from "@iris/sync";
import { ESTADOS_CLAVE, MOTIVOS_SIN_CLAVES_TEXTO, ROLES_EQUIPO_CLIENTE, textoErrorClave } from "@iris/sync/campo";
import {
    Aviso,
    Boton,
    Campo,
    CampoArea,
    CampoSecreto,
    CampoSelector,
    DialogoPie,
    GrupoSegmentado,
    InsigniaEstado,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaTitulo,
    type Tono,
} from "@iris/ui";
import { CircleCheck, CircleSlash, Clock, KeyRound, SkipForward, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { esquemaClaveEquipo, esquemaOmitirClaves, MOTIVOS_SIN_CLAVES, type DatosClaveEquipo, type DatosOmitirClaves } from "@/lib/campo/esquemas";
import { useBorrador } from "./borradores";
import { useCampo } from "./contexto";
import { HojaCampo } from "./hoja";

/*
 * Paso «Claves de los equipos» (contrato con Argos 0.16.0 §14). El técnico anota el usuario y la clave
 * que dejó en cada equipo del cliente: la antena y el router en inalámbrico, el router y la ONU en
 * fibra. La clave se escribe en un `CampoSecreto`, entra a la cola cifrada (IndexedDB) y el formulario
 * se vacía en cuanto se guarda: nunca queda en la vista, en la lista ni en el DOM. Iris solo la escribe
 * en Argos y nunca la lee de vuelta.
 */

type Clave = NonNullable<NonNullable<OrdenVista["clavesEquipo"]>["equipos"]>[number];
type Estado = Clave["estado"];

const TONO_ESTADO: Record<Estado, { tono: Tono; icono: LucideIcon }> = {
    por_enviar: { tono: "info", icono: Clock },
    pendiente: { tono: "warning", icono: Clock },
    registrada: { tono: "success", icono: CircleCheck },
    error: { tono: "error", icono: TriangleAlert },
    descartada: { tono: "neutral", icono: CircleSlash },
};

const VACIO: DatosClaveEquipo = { rol: "", identificador: "serie", serie: "", mac: "", usuario: "", clave: "" };

/** Aviso cuando las claves no se pueden anotar en la app (Argos < 0.16.0); sin nombres de sistemas (docs/ui/guia.md). */
export function AvisoClavesNoDisponibles() {
    return (
        <Aviso tono="neutral" icono={KeyRound} titulo="Las claves no se anotan en la app" data-testid="claves-no-disponibles">
            Por ahora el usuario y la clave de los equipos del cliente no se anotan aquí: pásaselos a tu supervisor.
        </Aviso>
    );
}

export function ClavesEquipos({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const claves = orden.clavesEquipo;
    if (!claves?.disponible) {
        return <AvisoClavesNoDisponibles />;
    }
    const anotadas = (claves.equipos ?? []).filter((k) => k.estado !== "descartada");
    const abierta = editable && orden.estado !== "cerrada";
    return (
        <>
            <Tarjeta data-testid="claves-equipos">
                <TarjetaEncabezado>
                    <TarjetaTitulo>Claves de los equipos</TarjetaTitulo>
                    <TarjetaDescripcion>
                        {claves.exigidas
                            ? "La empresa pide anotar la clave de al menos un equipo del cliente."
                            : "Anota el usuario y la clave que dejaste en cada equipo del cliente, o salta el paso con su motivo."}{" "}
                        Se envía al cerrar la orden y no se vuelve a mostrar.
                    </TarjetaDescripcion>
                </TarjetaEncabezado>
                <TarjetaContenido className="grid gap-3">
                    {anotadas.length > 0 ? (
                        <ul className="grid gap-2 text-sm" aria-label="Claves anotadas">
                            {anotadas.map((k) => (
                                <FilaClave key={k.id} clave={k} />
                            ))}
                        </ul>
                    ) : null}
                    {claves.omision && anotadas.length === 0 ? (
                        <Aviso tono="neutral" icono={SkipForward} titulo="Paso saltado">
                            {MOTIVOS_SIN_CLAVES_TEXTO[claves.omision.motivo]}
                            {claves.omision.detalle ? `: ${claves.omision.detalle}` : "."}
                        </Aviso>
                    ) : null}
                    {abierta ? <FormularioClave orden={orden} /> : null}
                </TarjetaContenido>
            </Tarjeta>
            {abierta && !claves.exigidas && anotadas.length === 0 ? <SaltarClaves orden={orden} /> : null}
        </>
    );
}

function FilaClave({ clave: k }: { clave: Clave }) {
    const { tono, icono } = TONO_ESTADO[k.estado];
    return (
        <li className="grid gap-1" data-clave={k.rol} data-estado={k.estado}>
            <div className="flex flex-wrap items-center gap-2">
                <KeyRound aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">{ROLES_EQUIPO_CLIENTE[k.rol]}</span>
                <span className="font-mono break-all text-muted-foreground">{k.serie ?? k.mac}</span>
                {k.conUsuario ? <InsigniaEstado tono="neutral" icono={UserRound} texto="Con usuario" /> : null}
                <InsigniaEstado tono={tono} icono={icono} texto={ESTADOS_CLAVE[k.estado]} className="ml-auto" />
            </div>
            {k.estado === "error" ? <p className="text-xs text-error">{textoErrorClave(k.codigo)}</p> : null}
        </li>
    );
}

/** Equipos de la orden con serie o MAC, para precargar el identificador. */
function instalados(orden: OrdenVista) {
    return (orden.equipos ?? []).filter((e) => (e.accion === "instalar" || e.accion === "cambio") && (e.serie || e.mac));
}

function FormularioClave({ orden }: { orden: OrdenVista }) {
    const { motor, ejecutar } = useCampo();
    const form = useForm<DatosClaveEquipo>({ resolver: zodResolver(esquemaClaveEquipo), defaultValues: VACIO });
    const identificador = useWatch({ control: form.control, name: "identificador" });
    const clave = useWatch({ control: form.control, name: "clave" });
    const equipos = instalados(orden);

    /** Guarda en la cola cifrada y vacía el formulario (la clave no se queda en la pantalla). */
    const guardar = async (d: DatosClaveEquipo, silencioso = false): Promise<boolean> => {
        if (d.rol === "") {
            return false;
        }
        const datos = {
            rol: d.rol,
            ...(d.identificador === "serie" ? { serie: d.serie.toUpperCase() } : { mac: normalizarMac(d.mac) ?? d.mac }),
            ...(d.usuario ? { usuario: d.usuario } : {}),
            clave: d.clave,
        };
        const ok = await ejecutar(() => motor.registrar("equipo.anotar_clave", orden.id, datos), "Clave guardada: se envía al cerrar la orden", { silencioso });
        if (ok) {
            form.reset(VACIO);
        }
        return ok;
    };
    const enviar = form.handleSubmit((d) => guardar(d));
    // «Guardar y seguir» de la isla guarda la clave escrita (validada) antes de avanzar.
    useBorrador(
        "clave-equipo",
        {
            etiqueta: "Clave del equipo",
            pendiente: () => form.getValues("clave") !== "",
            guardar: async (opciones) => {
                if (!(await form.trigger())) {
                    return "Revisa los datos del equipo";
                }
                return (await guardar(form.getValues(), opciones?.silencioso)) ? true : "No se pudo guardar en el teléfono.";
            },
        },
        clave !== "",
    );

    const elegirEquipo = (valor: string) => {
        const e = equipos.find((x) => x.id === valor);
        if (!e) {
            return;
        }
        if (e.serie) {
            form.setValue("identificador", "serie");
            form.setValue("serie", e.serie, { shouldValidate: true, shouldDirty: true });
        } else if (e.mac) {
            form.setValue("identificador", "mac");
            form.setValue("mac", e.mac, { shouldValidate: true, shouldDirty: true });
        }
    };

    return (
        <form onSubmit={enviar} className="grid gap-3" noValidate aria-label="Anotar la clave de un equipo">
            <CampoSelector etiqueta="Equipo" error={form.formState.errors.rol?.message} {...form.register("rol")}>
                <option value="">Elige qué equipo es</option>
                {Object.entries(ROLES_EQUIPO_CLIENTE).map(([v, t]) => (
                    <option key={v} value={v}>
                        {t}
                    </option>
                ))}
            </CampoSelector>
            {equipos.length > 0 ? (
                <CampoSelector etiqueta="Equipo instalado (precarga la serie o la MAC)" defaultValue="" onChange={(e) => elegirEquipo(e.target.value)}>
                    <option value="">Otro (escribir)</option>
                    {equipos.map((e) => (
                        <option key={e.id} value={e.id}>
                            {[e.modelo, e.serie ?? e.mac].filter(Boolean).join(" · ")}
                        </option>
                    ))}
                </CampoSelector>
            ) : null}
            <GrupoSegmentado
                etiqueta="Identificar por"
                className="w-full"
                opciones={[
                    { valor: "serie", etiqueta: "Serie" },
                    { valor: "mac", etiqueta: "MAC" },
                ]}
                valor={identificador}
                alCambiar={(v) => form.setValue("identificador", v)}
            />
            {identificador === "serie" ? (
                <Campo etiqueta="Número de serie" autoComplete="off" autoCapitalize="characters" error={form.formState.errors.serie?.message} {...form.register("serie")} />
            ) : (
                <Campo
                    etiqueta="MAC"
                    autoComplete="off"
                    autoCapitalize="characters"
                    placeholder="AA:BB:CC:DD:EE:FF"
                    error={form.formState.errors.mac?.message}
                    {...form.register("mac")}
                />
            )}
            <Campo etiqueta="Usuario (opcional)" autoComplete="off" autoCapitalize="off" spellCheck={false} error={form.formState.errors.usuario?.message} {...form.register("usuario")} />
            <CampoSecreto etiqueta="Clave" nombre="la clave" required error={form.formState.errors.clave?.message} ayuda="Se guarda protegida en el teléfono y se borra al enviarse." {...form.register("clave")} />
            <Boton tamano="lg" type="submit" variante="secundario" disabled={form.formState.isSubmitting}>
                <KeyRound aria-hidden />
                Guardar clave
            </Boton>
        </form>
    );
}

function SaltarClaves({ orden }: { orden: OrdenVista }) {
    const { motor, ejecutar } = useCampo();
    const [abierto, setAbierto] = useState(false);
    const form = useForm<DatosOmitirClaves>({ resolver: zodResolver(esquemaOmitirClaves), defaultValues: { motivo: "", detalle: "" } });
    const motivo = useWatch({ control: form.control, name: "motivo" });
    const enviar = form.handleSubmit(async (d) => {
        const motivoElegido = d.motivo;
        if (motivoElegido === "") {
            return;
        }
        const ok = await ejecutar(
            () => motor.registrar("orden.omitir_claves", orden.id, { motivo: motivoElegido, ...(d.detalle ? { detalle: d.detalle } : {}) }),
            "Paso de las claves saltado",
        );
        if (ok) {
            setAbierto(false);
            form.reset();
        }
    });
    return (
        <>
            <Boton variante="secundario" tamano="lg" className="w-full" onClick={() => setAbierto(true)}>
                <SkipForward aria-hidden />
                Saltar este paso
            </Boton>
            <HojaCampo
                abierto={abierto}
                alCambiar={(a) => {
                    setAbierto(a);
                    if (!a) {
                        form.reset();
                    }
                }}
                cambios={form.formState.isDirty}
                titulo="Saltar las claves de los equipos"
                descripcion="Indica por qué no anotas las claves: queda en la orden."
            >
                <form onSubmit={enviar} className="grid gap-3" noValidate>
                    <CampoSelector etiqueta="Motivo" error={form.formState.errors.motivo?.message} {...form.register("motivo")}>
                        <option value="">Elige el motivo</option>
                        {MOTIVOS_SIN_CLAVES.map((m) => (
                            <option key={m} value={m}>
                                {MOTIVOS_SIN_CLAVES_TEXTO[m]}
                            </option>
                        ))}
                    </CampoSelector>
                    {motivo === "otro" ? <CampoArea etiqueta="Detalle" rows={3} error={form.formState.errors.detalle?.message} {...form.register("detalle")} /> : null}
                    <DialogoPie>
                        <Boton tamano="lg" type="submit" disabled={form.formState.isSubmitting}>
                            Saltar el paso
                        </Boton>
                    </DialogoPie>
                </form>
            </HojaCampo>
        </>
    );
}
