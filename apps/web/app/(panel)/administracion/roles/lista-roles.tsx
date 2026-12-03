"use client";

import { Boton, Esqueleto, EstadoVacio, FilaLista, InsigniaEstado, ListaFilas } from "@iris/ui";
import { CircleCheck, CirclePause, Lock, Plus, ShieldCheck, UserRound } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { PantallaAjustesPanel } from "@/componentes/ajustes/marco";
import { ErrorLectura } from "@/componentes/error-lectura";
import { ErrorCargarMas } from "@/componentes/pie-lista";
import type { Rol } from "@/lib/accesos/presentacion";
import { api, resolver } from "@/lib/api/cliente";
import { usePaginado } from "@/lib/paginado";
import { useSesion } from "@/lib/sesion";

/** Ajustes › Equipo y accesos › Roles y permisos: los base (no se editan) y los propios (activos o no). */
export function ListaRoles() {
    const { puede } = useSesion();
    const paginado = usePaginado<Rol>((cursor, signal) =>
        resolver(api().GET("/api/v1/roles", { params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } }, ...(signal ? { signal } : {}) })),
    );
    const acciones = puede(["roles.crear"]) ? (
        <Boton asChild>
            <Link href="/administracion/roles/nuevo">
                <Plus />
                Nuevo rol
            </Link>
        </Boton>
    ) : null;
    const pantalla = (contenido: ReactNode) => (
        <PantallaAjustesPanel
            id="roles"
            descripcion="Qué puede hacer cada rol. Los roles base los mantiene Iris; los propios se crean, editan y desactivan aquí (nunca se borran)."
            acciones={acciones}
            sinTarjeta
        >
            {contenido}
        </PantallaAjustesPanel>
    );
    const { primera } = paginado;
    if (primera.estado === "cargando") {
        return pantalla(
            <div className="surface-card grid gap-3 p-4" aria-busy="true">
                <span className="sr-only" role="status">
                    Cargando roles…
                </span>
                <Esqueleto className="h-14" />
                <Esqueleto className="h-14" />
            </div>,
        );
    }
    if (primera.estado === "error") {
        return pantalla(<ErrorLectura error={primera.error} que="los roles" reintentar={primera.reintentar} />);
    }
    const roles = [...paginado.items].sort((a, b) => Number(b.sistema) - Number(a.sistema) || a.nombre.localeCompare(b.nombre, "es"));
    return pantalla(
        <ListaFilas
            etiqueta="Roles"
            vacio={<EstadoVacio icono={ShieldCheck} titulo="Sin roles" descripcion="Aún no hay roles registrados." />}
            {...(paginado.siguiente ? { alCargarMas: paginado.cargarMas, cargandoMas: paginado.cargandoMas } : {})}
            {...(paginado.errorMas ? { errorMas: <ErrorCargarMas error={paginado.errorMas} que="roles" reintentar={paginado.cargarMas} /> } : {})}
        >
            {roles.map((r) => (
                <FilaLista
                    key={r.id}
                    data-rol={r.codigo}
                    href={`/administracion/roles/${r.id}`}
                    icono={r.sistema ? Lock : ShieldCheck}
                    tonoIcono={r.sistema ? "neutro" : "marca"}
                    titulo={r.nombre}
                    detalle={
                        <>
                            <code>{r.codigo}</code>
                            {r.descripcion ? ` · ${r.descripcion}` : ""}
                        </>
                    }
                    extremoTelefono="debajo"
                    extremo={
                        <>
                            {r.sistema ? (
                                <InsigniaEstado tono="neutral" icono={Lock} texto="Rol base" />
                            ) : r.activo ? (
                                <InsigniaEstado tono="success" icono={CircleCheck} texto="Activo" />
                            ) : (
                                <InsigniaEstado tono="warning" icono={CirclePause} texto="Desactivado" />
                            )}
                            <span className="text-xs text-muted-foreground">
                                {r.permisos?.length ?? 0} permisos · <UserRound aria-hidden className="inline size-3.5 align-[-2px]" /> {r.usuarios === 1 ? "1 usuario" : `${r.usuarios} usuarios`}
                            </span>
                        </>
                    }
                />
            ))}
        </ListaFilas>,
    );
}
