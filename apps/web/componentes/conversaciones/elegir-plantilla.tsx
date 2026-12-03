"use client";

import { Campo, CampoBusqueda, CampoSelector, cn, InsigniaEstado, ListaEleccion } from "@iris/ui";
import { Ban, Clock, ExternalLink, FileText, Languages, PauseCircle, Phone, Reply, Sparkles, UserRoundCheck } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { textoVistaPrevia, trozosVistaPrevia } from "@/lib/conversaciones/nueva";
import { agruparPlantillas, filtrarPlantillas, huecos, nombreIdioma, valoresVista, variablesAEscribir, type GrupoPlantilla } from "@/lib/conversaciones/plantillas";
import type { PlantillaDisponible } from "@/lib/conversaciones/tipos";

/*
 * Selector de plantillas de WhatsApp (regla de Argos para «selector con muchos elementos»):
 * buscador y lista, sugeridas arriba, una fila por plantilla (los idiomas se eligen dentro) y las
 * que no se pueden usar deshabilitadas con su motivo («En revisión en Meta», «Pausada por calidad»,
 * «Lleva datos del cliente…»). La vista previa es la del cliente en WhatsApp, con los datos puestos.
 */

const ICONO_MOTIVO: Record<string, typeof Ban> = { en_revision: Clock, pausada: PauseCircle, cliente_sin_confirmar: UserRoundCheck };

/** La lista con buscador. `motivoExtra`: deshabilitar con un motivo propio (p. ej. un contacto de Iris). */
export function ListaPlantillas({
    lista,
    elegida,
    alElegir,
    motivoExtra,
    className,
}: {
    lista: readonly PlantillaDisponible[];
    elegida: string | undefined;
    alElegir: (p: PlantillaDisponible) => void;
    motivoExtra?: (p: PlantillaDisponible) => string | null;
    className?: string;
}) {
    const [busqueda, setBusqueda] = useState("");
    const grupos = useMemo(() => agruparPlantillas(lista), [lista]);
    const filtrados = useMemo(() => filtrarPlantillas(grupos, busqueda), [grupos, busqueda]);
    const motivo = (p: PlantillaDisponible) => (!p.disponible ? (p.motivoTexto ?? "No se puede usar") : (motivoExtra?.(p) ?? null));
    const sugeridas = filtrados.filter((g) => motivo(g.principal) === null && g.principal.sugerida);
    const otras = filtrados.filter((g) => motivo(g.principal) === null && !g.principal.sugerida);
    const no = filtrados.filter((g) => motivo(g.principal) !== null);
    const elegirGrupo = (clave: string) => {
        const g = grupos.find((x) => x.clave === clave);
        if (g) alElegir(g.principal);
    };
    const valor = grupos.find((g) => g.variantes.some((p) => p.clave === elegida))?.clave;
    const seccion = (titulo: string, gs: GrupoPlantilla[], deshabilitadas = false) =>
        gs.length === 0 ? null : (
            <ListaEleccion
                leyenda={titulo}
                nombre={`plantilla-${titulo}`}
                pegadas
                valor={valor}
                alCambiar={elegirGrupo}
                opciones={gs.map((g) => ({
                    valor: g.clave,
                    texto: `${g.principal.etiqueta}${deshabilitadas ? `, no disponible: ${motivo(g.principal)}` : ""}`,
                    deshabilitada: deshabilitadas,
                    contenido: <FilaPlantilla g={g} motivo={motivo(g.principal)} />,
                }))}
            />
        );
    return (
        <div className={cn("grid min-h-0 content-start gap-3", className)} data-slot="lista-plantillas">
            {grupos.length > 5 ? <CampoBusqueda etiqueta="Buscar plantilla" etiquetaVisible={false} valor={busqueda} alCambiar={setBusqueda} placeholder="Buscar por nombre o texto" maxLength={80} /> : null}
            {filtrados.length === 0 ? <p className="text-sm text-muted-foreground">{busqueda ? `Ninguna plantilla coincide con «${busqueda.trim()}».` : "Este número no tiene plantillas en Meta."}</p> : null}
            {seccion("Sugeridas", sugeridas)}
            {seccion(sugeridas.length > 0 ? "Otras plantillas" : "Plantillas", otras)}
            {seccion("No disponibles", no, true)}
        </div>
    );
}

function FilaPlantilla({ g, motivo }: { g: GrupoPlantilla; motivo: string | null }) {
    const p = g.principal;
    const Icono = (!p.disponible && p.motivo ? ICONO_MOTIVO[p.motivo] : null) ?? Ban;
    return (
        <span className="grid min-w-0 gap-0.5" data-plantilla={p.nombre}>
            <span className="flex min-w-0 items-center gap-1.5">
                <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate font-semibold">{p.etiqueta}</span>
                {p.sugerida && !motivo ? <Sparkles aria-label="Sugerida" className="size-3.5 shrink-0 text-primary" /> : null}
                {g.variantes.length > 1 ? (
                    <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                        <Languages aria-hidden className="size-3.5" />
                        {g.variantes.length} idiomas
                    </span>
                ) : null}
            </span>
            <span className="line-clamp-2 text-xs text-muted-foreground">{textoVistaPrevia(p.vistaPrevia, { ...huecos(p), ...valoresVista(p, {}) })}</span>
            {motivo ? (
                <span className="flex min-w-0 items-start gap-1 text-xs text-warning" data-slot="motivo-plantilla">
                    <Icono aria-hidden className="mt-px size-3.5 shrink-0" />
                    <span>{motivo}</span>
                </span>
            ) : null}
        </span>
    );
}

/** Los datos que se escriben (los automáticos los muestra la vista previa) y, si hay, el idioma. */
export function DatosPlantilla({
    plantilla,
    variantes,
    alCambiarIdioma,
    registrar,
    errores,
}: {
    plantilla: PlantillaDisponible;
    variantes: readonly PlantillaDisponible[];
    alCambiarIdioma: (p: PlantillaDisponible) => void;
    /** El `register` del formulario de cada pantalla, ya con su prefijo («variables.»). */
    registrar: (nombre: string) => UseFormRegisterReturn;
    errores: Readonly<Record<string, string | undefined>>;
}) {
    const aEscribir = variablesAEscribir(plantilla);
    const automaticas = plantilla.variables.filter((v) => v.automatica);
    return (
        <div className="grid gap-3" data-slot="datos-plantilla">
            {variantes.length > 1 ? (
                <CampoSelector etiqueta="Idioma" value={plantilla.clave} onChange={(e) => alCambiarIdioma(variantes.find((x) => x.clave === e.target.value) ?? plantilla)}>
                    {variantes.map((x) => (
                        <option key={x.clave} value={x.clave} disabled={!x.disponible}>
                            {nombreIdioma(x.idioma)}
                            {x.disponible ? "" : ` · ${x.motivoTexto ?? "no disponible"}`}
                        </option>
                    ))}
                </CampoSelector>
            ) : null}
            {aEscribir.map((v) => (
                <Campo
                    key={`${plantilla.clave}-${v.nombre}`}
                    etiqueta={
                        <span className="flex items-center gap-1.5">
                            {v.etiqueta}
                            {v.obligatoria ? null : <span className="text-xs font-normal text-muted-foreground">(opcional)</span>}
                        </span>
                    }
                    ayuda={v.ejemplo ? `Ejemplo: ${v.ejemplo}` : undefined}
                    maxLength={v.maximo}
                    error={errores[v.nombre]}
                    {...registrar(v.nombre)}
                />
            ))}
            {aEscribir.length === 0 ? <p className="text-sm text-muted-foreground">Esta plantilla no lleva datos que escribir.</p> : null}
            {automaticas.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                    Iris pone {automaticas.map((v) => `«${v.etiqueta}»`).join(", ")}
                    {automaticas.some((v) => !v.valor) ? " al enviar (con el cliente elegido)." : "."}
                </p>
            ) : null}
        </div>
    );
}

/** Cómo lo verá el cliente en WhatsApp: encabezado, cuerpo con los datos resaltados, pie y botones. */
export function VistaPlantilla({ plantilla, valores, vacia }: { plantilla: PlantillaDisponible | undefined; valores: Readonly<Record<string, string>>; vacia?: ReactNode }) {
    const todos = useMemo(() => valoresVista(plantilla, valores), [plantilla, valores]);
    const sin = useMemo(() => huecos(plantilla), [plantilla]);
    if (!plantilla) return <p className="text-sm text-muted-foreground">{vacia ?? "Elige una plantilla para ver el mensaje."}</p>;
    const pintar = (texto: string) =>
        trozosVistaPrevia(texto, todos).map((t, i) =>
            t.tipo === "texto" ? (
                <span key={i}>{t.texto}</span>
            ) : (
                <mark key={i} data-variable={t.nombre} className={cn("rounded px-0.5", (todos[t.nombre] ?? "").trim() ? "bg-primary/15 text-foreground" : "bg-warning/15 text-warning")}>
                    {(todos[t.nombre] ?? "").trim() || sin[t.nombre] || t.valor}
                </mark>
            ),
        );
    return (
        <div className="grid max-w-[95%] gap-1 justify-self-end" data-slot="burbuja-plantilla">
            <div className="grid gap-1.5 rounded-[0.875rem] rounded-br-sm bg-primary/10 px-3 py-2 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                {plantilla.encabezado ? <p className="font-semibold">{pintar(plantilla.encabezado)}</p> : null}
                <p>{pintar(plantilla.vistaPrevia)}</p>
                {plantilla.pie ? <p className="text-xs text-muted-foreground">{plantilla.pie}</p> : null}
            </div>
            {plantilla.botones.map((b, i) => (
                <span key={i} className="flex items-center justify-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary">
                    {b.tipo === "url" ? <ExternalLink aria-hidden className="size-3.5" /> : b.tipo === "telefono" ? <Phone aria-hidden className="size-3.5" /> : <Reply aria-hidden className="size-3.5" />}
                    {b.texto}
                </span>
            ))}
        </div>
    );
}

/** La insignia de estado de la elegida: aprobada (con su categoría) o el motivo. */
export function EstadoPlantilla({ plantilla }: { plantilla: PlantillaDisponible }) {
    const categoria = { servicio: "Servicio", marketing: "Marketing", autenticacion: "Verificación" }[plantilla.categoria];
    return plantilla.disponible ? (
        <InsigniaEstado tono="success" texto={`Aprobada · ${categoria} · ${nombreIdioma(plantilla.idioma)}`} />
    ) : (
        <InsigniaEstado tono="warning" texto={plantilla.motivoTexto ?? "No disponible"} />
    );
}
