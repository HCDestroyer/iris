"use client";

import { Boton, Esqueleto, EstadoVacio, FilaLista, ListaFilas } from "@iris/ui";
import { Pencil, Plus, Users } from "lucide-react";
import { useState } from "react";
import { PantallaAjustesPanel } from "@/componentes/ajustes/marco";
import { CambiarEstado } from "@/componentes/equipo/cambiar-estado";
import { FormularioCuadrilla } from "@/componentes/equipo/formulario-catalogo";
import { textoZonas } from "@/componentes/equipo/formulario-tecnico";
import { InsigniaActivo } from "@/componentes/equipo/insignias";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, resolver } from "@/lib/api/cliente";
import type { Cuadrilla, Zona } from "@/lib/despacho/calendario";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";

/** Ajustes › Equipo y accesos › Cuadrillas (activas e inactivas): alta, nombre y zonas, activar y desactivar. */
export function PantallaCuadrillas() {
    const { puede } = useSesion();
    const datos = useLectura<{ cuadrillas: Cuadrilla[]; zonas: Zona[] }>(async (signal) => {
        const [c, z] = await Promise.all([
            resolver(api().GET("/api/v1/cuadrillas", { params: { query: { todas: true } }, signal })),
            resolver(api().GET("/api/v1/zonas", { params: { query: { todas: true } }, signal })),
        ]);
        return { cuadrillas: c.data ?? [], zonas: z.data ?? [] };
    });
    const [formulario, setFormulario] = useState<{ cuadrilla?: Cuadrilla } | null>(null);

    let contenido;
    if (datos.estado === "cargando") {
        contenido = (
            <div className="surface-card grid gap-3 p-4" aria-busy="true" aria-label="Cargando cuadrillas">
                <Esqueleto className="h-14" />
                <Esqueleto className="h-14" />
            </div>
        );
    } else if (datos.estado === "error") {
        contenido = <ErrorLectura error={datos.error} que="las cuadrillas" reintentar={datos.reintentar} />;
    } else {
        const { cuadrillas, zonas } = datos.datos;
        contenido = (
            <ListaFilas
                etiqueta="Cuadrillas"
                vacio={<EstadoVacio icono={Users} titulo="Aún no hay cuadrillas" descripcion="Crea una cuadrilla para agrupar a los técnicos y decir qué zonas atienden." />}
            >
                {cuadrillas.map((c) => (
                    <FilaLista
                        key={c.id}
                        data-cuadrilla={c.id}
                        icono={Users}
                        tonoIcono={c.activa ? "marca" : "neutro"}
                        titulo={c.nombre}
                        detalle={textoZonas(c, zonas)}
                        extremoTelefono="debajo"
                        extremo={
                            <>
                                <InsigniaActivo activo={c.activa} femenino />
                                {puede(["agenda.editar_cuadrilla"]) ? (
                                    <Boton variante="contorno" tamano="sm" onClick={() => setFormulario({ cuadrilla: c })} aria-label={`Editar ${c.nombre}`}>
                                        <Pencil />
                                        Editar
                                    </Boton>
                                ) : null}
                                <CambiarEstado
                                    activo={c.activa}
                                    nombre={c.nombre}
                                    puede={puede([c.activa ? "agenda.desactivar_cuadrilla" : "agenda.activar_cuadrilla"])}
                                    consecuencia="Una cuadrilla inactiva no se puede usar en tickets ni órdenes nuevos. Sus técnicos conservan la ficha."
                                    ejecutar={(accion, clave, motivo) =>
                                        resolver(
                                            api().POST(accion === "activar" ? "/api/v1/cuadrillas/{id}/activar" : "/api/v1/cuadrillas/{id}/desactivar", {
                                                params: { path: { id: c.id }, header: { "Idempotency-Key": clave } },
                                                body: { version: c.version, ...(motivo ? { motivo } : {}) },
                                            }),
                                        )
                                    }
                                    alHecho={datos.refrescar}
                                />
                            </>
                        }
                    />
                ))}
            </ListaFilas>
        );
    }

    return (
        <PantallaAjustesPanel
            id="cuadrillas"
            descripcion="Equipos de técnicos. Las zonas de la cuadrilla son las que atienden sus técnicos en la agenda y el despacho."
            acciones={
                puede(["agenda.crear_cuadrilla"]) ? (
                    <Boton onClick={() => setFormulario({})} disabled={datos.estado !== "listo"}>
                        <Plus />
                        Nueva cuadrilla
                    </Boton>
                ) : null
            }
            sinTarjeta
        >
            {contenido}
            {formulario && datos.estado === "listo" ? (
                <FormularioCuadrilla
                    key={formulario.cuadrilla?.id ?? "nueva"}
                    cuadrilla={formulario.cuadrilla}
                    zonas={datos.datos.zonas}
                    alCerrar={() => setFormulario(null)}
                    alGuardar={() => {
                        setFormulario(null);
                        void datos.refrescar();
                    }}
                />
            ) : null}
        </PantallaAjustesPanel>
    );
}
