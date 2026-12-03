"use client";

import { Boton, Esqueleto, EstadoVacio, FilaLista, InsigniaEstado, ListaFilas } from "@iris/ui";
import { CloudDownload, Map as IconoMapa, MapPinned, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { PantallaAjustesPanel } from "@/componentes/ajustes/marco";
import { CambiarEstado } from "@/componentes/equipo/cambiar-estado";
import { FormularioZona } from "@/componentes/equipo/formulario-catalogo";
import { InsigniaActivo } from "@/componentes/equipo/insignias";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import type { Zona } from "@/lib/despacho/calendario";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";

const ORIGEN: Record<Zona["origen"], { texto: string; icono: typeof IconoMapa }> = {
    argos: { texto: "De Argos", icono: CloudDownload },
    local: { texto: "Local", icono: MapPinned },
    migrada: { texto: "Migrada", icono: IconoMapa },
};

/** Ajustes › Equipo y accesos › Zonas (espejo de Argos y locales): alta de locales, renombrar, activar y desactivar. */
export function PantallaZonas() {
    const { puede } = useSesion();
    const zonas = useLectura<Zona[]>(async (signal) => (await resolver(api().GET("/api/v1/zonas", { params: { query: { todas: true } }, signal }))).data ?? []);
    const [formulario, setFormulario] = useState<{ zona?: Zona } | null>(null);

    let contenido;
    if (zonas.estado === "cargando") {
        contenido = (
            <div className="surface-card grid gap-3 p-4" aria-busy="true" aria-label="Cargando zonas">
                <Esqueleto className="h-14" />
                <Esqueleto className="h-14" />
            </div>
        );
    } else if (zonas.estado === "error") {
        contenido = <ErrorLectura error={zonas.error} que="las zonas" reintentar={zonas.reintentar} />;
    } else {
        contenido = (
            <ListaFilas
                etiqueta="Zonas"
                vacio={<EstadoVacio icono={IconoMapa} titulo="Aún no hay zonas" descripcion="Con Argos conectado, sus zonas llegan solas. Sin conector, crea las zonas locales aquí." />}
            >
                {zonas.datos.map((z) => {
                    const o = ORIGEN[z.origen];
                    return (
                        <FilaLista
                            key={z.id}
                            data-zona={z.id}
                            icono={o.icono}
                            tonoIcono={z.activa ? "marca" : "neutro"}
                            titulo={z.nombre}
                            extremoTelefono="debajo"
                            extremo={
                                <>
                                    <InsigniaEstado tono="neutral" icono={o.icono} texto={o.texto} />
                                    <InsigniaActivo activo={z.activa} femenino />
                                    {puede(["agenda.editar_zona"]) && z.origen !== "argos" ? (
                                        <Boton variante="contorno" tamano="sm" onClick={() => setFormulario({ zona: z })} aria-label={`Editar ${z.nombre}`}>
                                            <Pencil />
                                            Renombrar
                                        </Boton>
                                    ) : null}
                                    <CambiarEstado
                                        activo={z.activa}
                                        nombre={z.nombre}
                                        puede={puede([z.activa ? "agenda.desactivar_zona" : "agenda.activar_zona"])}
                                        consecuencia="Una zona inactiva no se puede usar en tickets ni órdenes nuevos."
                                        ejecutar={(accion, clave, motivo) =>
                                            resolver(
                                                api().POST(accion === "activar" ? "/api/v1/zonas/{id}/activar" : "/api/v1/zonas/{id}/desactivar", {
                                                    params: { path: { id: z.id }, header: { "Idempotency-Key": clave } },
                                                    body: { version: z.version, ...(motivo ? { motivo } : {}) },
                                                }),
                                            )
                                        }
                                        alHecho={zonas.refrescar}
                                    />
                                </>
                            }
                        />
                    );
                })}
            </ListaFilas>
        );
    }

    return (
        <PantallaAjustesPanel
            id="zonas"
            descripcion="Las zonas de Argos llegan solas de su catálogo y no se renombran en Iris. Las locales se crean aquí."
            acciones={
                puede(["agenda.crear_zona"]) ? (
                    <Boton onClick={() => setFormulario({})}>
                        <Plus />
                        Nueva zona
                    </Boton>
                ) : null
            }
            sinTarjeta
        >
            {contenido}
            {formulario ? (
                <FormularioZona
                    key={formulario.zona?.id ?? "nueva"}
                    zona={formulario.zona}
                    alCerrar={() => setFormulario(null)}
                    alGuardar={() => {
                        setFormulario(null);
                        void zonas.refrescar();
                    }}
                />
            ) : null}
        </PantallaAjustesPanel>
    );
}
