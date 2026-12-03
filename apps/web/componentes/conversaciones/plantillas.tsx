"use client";

import { Aviso, Boton, Cargando, Dialogo, DialogoContenido, DialogoDisparador } from "@iris/ui";
import { ArrowLeft, FileText, RotateCw, Send } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { EN_OTRA_EMPRESA, esEnOtraEmpresa } from "@/lib/conversaciones/atencion";
import { cabeceraIdem } from "@/lib/conversaciones/api";
import { useIdEnvio } from "@/lib/conversaciones/id-envio";
import { agruparPlantillas, cuerpoPlantilla, datosFaltantes, erroresPorDato, explicarErrorPlantilla, variablesAEscribir } from "@/lib/conversaciones/plantillas";
import { esSesionCambiada, verificarSesion, type Identidad } from "@/lib/conversaciones/sesion";
import type { Conversacion, Mensaje, PlantillaDisponible } from "@/lib/conversaciones/tipos";
import { useLectura } from "@/lib/lectura";
import { DatosPlantilla, EstadoPlantilla, ListaPlantillas, VistaPlantilla } from "./elegir-plantilla";

/** Un dato de WhatsApp no lleva saltos de línea, tabulaciones ni más de 4 espacios seguidos (Meta 132018). */
const FORMATO_META = /[\n\r\t]| {5,}/;

/**
 * Plantillas de la cuenta de WhatsApp del número (§7.2.1): elegir una, llenar sus datos y enviarla.
 * Es lo único que se puede mandar con la ventana de 24 h cerrada. Ventana amplia en escritorio
 * (lista a la izquierda, datos y vista previa a la derecha) y a pantalla completa en el teléfono.
 */
export function SelectorPlantilla({
    conv,
    identidad,
    alEnviado,
    alReenvio,
    principal = false,
}: {
    conv: Conversacion;
    identidad: Identidad;
    alEnviado: (m: Mensaje) => void;
    /** 200 sin cuerpo (reenvío): releer los mensajes. */
    alReenvio: () => void;
    alActualizar: (c: Conversacion) => void;
    principal?: boolean;
}) {
    const [abierto, setAbierto] = useState(false);
    return (
        <Dialogo open={abierto} onOpenChange={setAbierto}>
            <DialogoDisparador asChild>
                {principal ? (
                    <Boton variante="tinta" tamano="sm" className="justify-self-start">
                        <FileText />
                        Elegir plantilla
                    </Boton>
                ) : (
                    <Boton variante="fantasma" tamano="icono-sm" className="text-muted-foreground" aria-label="Plantillas" title="Plantillas aprobadas">
                        <FileText />
                    </Boton>
                )}
            </DialogoDisparador>
            {abierto ? (
                <DialogoContenido
                    titulo="Enviar una plantilla"
                    descripcion="Plantillas de la cuenta de WhatsApp de este número. Fuera de las 24 h es lo único que se puede mandar."
                    data-slot="dialogo-plantillas"
                    className="gap-3 max-sm:h-dvh max-sm:max-h-dvh max-sm:rounded-none sm:h-[min(46rem,90dvh)] sm:w-[min(64rem,calc(100vw-2rem))] overflow-hidden"
                >
                    <ContenidoPlantillas
                        conv={conv}
                        identidad={identidad}
                        alEnviado={(m) => {
                            if (m) alEnviado(m);
                            else alReenvio();
                            setAbierto(false);
                        }}
                    />
                </DialogoContenido>
            ) : null}
        </Dialogo>
    );
}

function ContenidoPlantillas({ conv, identidad, alEnviado }: { conv: Conversacion; identidad: Identidad; alEnviado: (m: Mensaje | undefined) => void }) {
    const lectura = useLectura(async (signal) => await resolver(api().GET("/api/v1/mensajeria/conversaciones/{id}/plantillas", { params: { path: { id: conv.id } }, signal })));
    const [elegidaAMano, setClave] = useState<string | null>(null);
    // En el escritorio (lista y datos lado a lado) se ve la primera disponible al abrir; en el teléfono, la lista.
    const [ancha] = useState(() => typeof window !== "undefined" && (window.matchMedia?.("(min-width: 1024px)").matches ?? false));
    const lista = useMemo(() => (lectura.estado === "listo" ? (lectura.datos.data ?? []) : []), [lectura]);
    // Por qué no se le puede mandar ninguna a este número ahora (lo mismo que diría el envío).
    const bloqueo = lectura.estado === "listo" ? (lectura.datos.bloqueo ?? null) : null;
    const grupos = useMemo(() => agruparPlantillas(lista), [lista]);
    const primera = grupos[0]?.principal;
    const clave = elegidaAMano ?? (ancha && primera?.disponible ? primera.clave : null);
    const elegida = lista.find((p) => p.clave === clave);
    const variantes = grupos.find((g) => g.variantes.some((p) => p.clave === clave))?.variantes ?? [];
    if (lectura.estado === "cargando") return <Cargando texto="Cargando plantillas…" />;
    if (lectura.estado === "error") {
        return (
            <Aviso
                tono="error"
                titulo="No se pudieron leer las plantillas"
                accion={
                    <Boton variante="secundario" tamano="sm" onClick={lectura.reintentar}>
                        <RotateCw />
                        Reintentar
                    </Boton>
                }
            >
                {mensajeDeError(lectura.error).detalle ?? mensajeDeError(lectura.error).titulo}
            </Aviso>
        );
    }
    if (lista.length === 0) return <p className="text-sm text-muted-foreground">La cuenta de WhatsApp de este número no tiene plantillas en Meta. Un administrador puede crearlas en Plantillas de WhatsApp.</p>;
    return (
        <>
        {bloqueo ? (
            <Aviso tono="warning" titulo="No se le puede mandar una plantilla ahora" data-slot="bloqueo-plantillas">
                {bloqueo.texto}
            </Aviso>
        ) : null}
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <ListaPlantillas lista={lista} elegida={clave ?? undefined} alElegir={(p) => setClave(p.clave)} className={elegida ? "max-lg:hidden lg:overflow-y-auto lg:pr-1" : "overflow-y-auto pr-1"} />
            {elegida ? (
                <FormPlantilla
                    key={elegida.clave}
                    conv={conv}
                    identidad={identidad}
                    plantilla={elegida}
                    variantes={variantes}
                    alCambiarIdioma={(p) => setClave(p.clave)}
                    volver={() => setClave(null)}
                    alEnviado={alEnviado}
                    bloqueada={bloqueo !== null}
                />
            ) : (
                <p className="hidden text-sm text-muted-foreground lg:block">Elige una plantilla para ver cómo la recibe el cliente.</p>
            )}
        </div>
        </>
    );
}

function FormPlantilla({
    conv,
    identidad,
    plantilla,
    variantes,
    alCambiarIdioma,
    volver,
    alEnviado,
    bloqueada,
}: {
    conv: Conversacion;
    identidad: Identidad;
    plantilla: PlantillaDisponible;
    variantes: readonly PlantillaDisponible[];
    alCambiarIdioma: (p: PlantillaDisponible) => void;
    volver: () => void;
    alEnviado: (m: Mensaje | undefined) => void;
    /** El número no admite plantillas ahora (el aviso de arriba dice por qué). */
    bloqueada: boolean;
}) {
    const form = useForm<{ variables: Record<string, string> }>({ defaultValues: { variables: Object.fromEntries(variablesAEscribir(plantilla).map((v) => [v.nombre, ""])) } });
    const envio = useIdEnvio();
    const [error, setError] = useState<unknown>(null);
    const [errores, setErrores] = useState<Record<string, string>>({});
    const valores = (useWatch({ control: form.control, name: "variables" }) ?? {}) as Record<string, string>;

    async function enviar(datos: { variables: Record<string, string> }) {
        setError(null);
        // Espejo del servidor: cada dato obligatorio, su largo y el formato que acepta Meta.
        const propios: Record<string, string> = {};
        for (const v of variablesAEscribir(plantilla)) {
            const x = (datos.variables[v.nombre] ?? "").trim();
            if (datosFaltantes(plantilla, datos.variables).includes(v.nombre)) propios[v.nombre] = `Escribe «${v.etiqueta}»`;
            else if (FORMATO_META.test(x)) propios[v.nombre] = "WhatsApp no acepta saltos de línea, tabulaciones ni más de 4 espacios seguidos";
            else if (x.length > v.maximo) propios[v.nombre] = `Hasta ${v.maximo} caracteres`;
        }
        setErrores(propios);
        if (Object.keys(propios).length > 0) return;
        const id = envio.actual();
        try {
            await verificarSesion(identidad);
            const m = await resolver(
                api().POST("/api/v1/mensajeria/conversaciones/{id}/mensajes", {
                    params: { path: { id: conv.id }, header: cabeceraIdem(id) },
                    body: { id, plantilla: cuerpoPlantilla(plantilla, datos.variables) },
                }),
            );
            envio.renovar();
            alEnviado(m);
        } catch (e) {
            envio.trasError(e);
            setErrores(erroresPorDato(e));
            setError(e);
        }
    }

    const textoError = (e: unknown) => {
        if (esSesionCambiada(e)) return { titulo: "No se envió", detalle: "La sesión de este navegador cambió: vuelve a entrar." };
        if (esEnOtraEmpresa(e)) return { titulo: "No se envió", detalle: EN_OTRA_EMPRESA.texto };
        if (e instanceof ErrorApi && e.codigo === "cliente_sin_confirmar") return { titulo: "Falta confirmar el cliente", detalle: e.detalle ?? "Confirma el cliente de la conversación o usa otra plantilla." };
        return explicarErrorPlantilla(e);
    };
    const explicado = error ? textoError(error) : null;

    return (
        <form noValidate className="grid min-h-0 content-start gap-3 overflow-y-auto px-1" aria-label={`Plantilla ${plantilla.etiqueta}`} onSubmit={form.handleSubmit(enviar)}>
            <Boton variante="enlace" className="justify-self-start text-xs lg:hidden" onClick={volver}>
                <ArrowLeft />
                Otras plantillas
            </Boton>
            <div className="grid gap-1">
                <h3 className="text-base font-semibold">{plantilla.etiqueta}</h3>
                <EstadoPlantilla plantilla={plantilla} />
            </div>
            <section aria-label="Vista previa" className="grid gap-2 rounded-xl border border-border bg-background-secondary p-3" data-slot="vista-previa">
                <VistaPlantilla plantilla={plantilla} valores={valores} />
            </section>
            {plantilla.disponible ? (
                <DatosPlantilla
                    plantilla={plantilla}
                    variantes={variantes}
                    alCambiarIdioma={alCambiarIdioma}
                    registrar={(n) =>
                        form.register(`variables.${n}`, {
                            // Al corregir un dato, su error se va (el de arriba se queda hasta volver a enviar).
                            onChange: () =>
                                setErrores((e) => {
                                    if (!e[n]) return e;
                                    const resto = { ...e };
                                    delete resto[n];
                                    return resto;
                                }),
                        })
                    }
                    errores={errores}
                />
            ) : (
                <Aviso tono="warning" titulo="No se puede usar esta plantilla">
                    {plantilla.motivoTexto}
                </Aviso>
            )}
            {explicado ? (
                <Aviso tono="error" titulo={explicado.titulo} data-slot="error-plantilla">
                    {explicado.detalle}
                </Aviso>
            ) : null}
            {plantilla.disponible ? (
                <Boton type="submit" variante="tinta" tamano="sm" className="justify-self-end max-sm:sticky max-sm:bottom-0 max-sm:w-full" disabled={form.formState.isSubmitting || bloqueada}>
                    {form.formState.isSubmitting ? "Enviando…" : "Enviar plantilla"}
                    <Send />
                </Boton>
            ) : null}
        </form>
    );
}
