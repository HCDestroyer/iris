"use client";

import { AccionMotivoModal, avisar, Aviso, Boton, ConfirmacionModal, Esqueleto, EstadoVacio, InsigniaEstado, Tarjeta, TarjetaContenido, TarjetaEncabezado, TarjetaTitulo } from "@iris/ui";
import { CircleCheck, CirclePause, Lock, Power, PowerOff, SearchX, ShieldAlert } from "lucide-react";
import { useParams } from "next/navigation";
import { useRef, useState } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { FormularioRol, useCatalogoPermisos } from "@/componentes/roles/formulario-rol";
import { cuerpoEditarRol } from "@/lib/accesos/esquemas";
import { agruparPermisos, type Rol } from "@/lib/accesos/presentacion";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { useRenovarClaveAlCambiar } from "@/lib/idempotencia";
import { useNombreEnMigas } from "@/componentes/migas-panel";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";
import { avisoEstado } from "@/lib/avisos";

/** `/administracion/roles/[id]`: un rol base se ve; uno propio se edita, activa o desactiva. */
export function DetalleRol() {
    const { id: crudo } = useParams<{ id: string }>();
    const id = Number(crudo);
    const valido = Number.isSafeInteger(id) && id > 0;
    const { puede } = useSesion();
    const lectura = useLectura<Rol | null>(async (signal) => (valido ? resolver(api().GET("/api/v1/roles/{id}", { params: { path: { id } }, signal })) : null));
    useNombreEnMigas(lectura.estado === "listo" ? lectura.datos?.nombre : null);
    const clave = useRef(nuevaClaveIdempotencia());
    // Otro rol con la página montada: clave nueva.
    useRenovarClaveAlCambiar(id, () => {
        clave.current = nuevaClaveIdempotencia();
    });
    const [guardado, setGuardado] = useState(false);

    if (lectura.estado === "cargando") {
        return (
            <>
                <Esqueleto className="mb-4 h-10 w-64" />
                <Esqueleto className="h-64" />
            </>
        );
    }
    if (!valido || (lectura.estado === "error" && lectura.error instanceof ErrorApi && lectura.error.estado === 404) || (lectura.estado === "listo" && !lectura.datos)) {
        return (
            <>
                <Tarjeta>
                    <EstadoVacio icono={SearchX} titulo="Rol no encontrado" descripcion="No existe o ya no está disponible." />
                </Tarjeta>
            </>
        );
    }
    if (lectura.estado === "error") {
        return (
            <>
                <ErrorLectura error={lectura.error} que="el rol" reintentar={lectura.reintentar} />
            </>
        );
    }
    const rol = lectura.datos;
    if (!rol) return null;
    const editable = !rol.sistema && puede(["roles.editar"]);
    return (
        <>
            <EncabezadoPagina
                titulo={rol.nombre}
                descripcion={
                    <span className="inline-flex flex-wrap items-center gap-2">
                        <code>{rol.codigo}</code>
                        {rol.sistema ? (
                            <InsigniaEstado tono="neutral" icono={Lock} texto="Rol base" />
                        ) : rol.activo ? (
                            <InsigniaEstado tono="success" icono={CircleCheck} texto="Activo" />
                        ) : (
                            <InsigniaEstado tono="warning" icono={CirclePause} texto="Desactivado" />
                        )}
                        <span>{rol.usuarios === 1 ? "1 usuario lo tiene" : `${rol.usuarios} usuarios lo tienen`}</span>
                    </span>
                }
            />
            <div className="grid gap-4">
                {rol.sistema ? (
                    <Aviso tono="info" titulo="Rol base" icono={Lock}>
                        Lo mantiene Iris: sus permisos se actualizan con cada versión y no se edita ni se desactiva. Para otra combinación, crea un rol propio.
                    </Aviso>
                ) : null}
                {!rol.sistema && !rol.activo ? (
                    <Aviso tono="warning" titulo="Rol desactivado" icono={CirclePause}>
                        No da permisos a quienes lo tienen asignado ni se puede asignar. Al activarlo, sus permisos vuelven a valer.
                    </Aviso>
                ) : null}
                {guardado ? (
                    <Aviso tono="success" titulo="Rol guardado">
                        Los cambios valen desde la siguiente acción de cada usuario con este rol.
                    </Aviso>
                ) : null}
                {editable ? (
                    <FormularioRol
                        key={rol.version}
                        edicion
                        inicial={{ codigo: rol.codigo, nombre: rol.nombre, descripcion: rol.descripcion, permisos: [...(rol.permisos ?? [])] }}
                        textoGuardar="Guardar cambios"
                        alGuardar={async (d) => {
                            setGuardado(false);
                            try {
                                const r = await resolver(
                                    api().POST("/api/v1/roles/{id}/editar", {
                                        params: { path: { id: rol.id }, header: { "Idempotency-Key": clave.current } },
                                        body: cuerpoEditarRol(d, rol.version),
                                    }),
                                );
                                clave.current = nuevaClaveIdempotencia();
                                lectura.reemplazar(r);
                                setGuardado(true);
                            } catch (e) {
                                clave.current = claveTrasError(e, clave.current);
                                throw e;
                            }
                        }}
                    />
                ) : (
                    <PermisosDeRol rol={rol} />
                )}
                {!rol.sistema && (rol.activo ? puede(["roles.desactivar"]) : puede(["roles.activar"])) ? (
                    <CambiarActivo rol={rol} alCambiar={(r) => lectura.reemplazar(r)} recargar={() => void lectura.refrescar()} />
                ) : null}
            </div>
        </>
    );
}

function PermisosDeRol({ rol }: { rol: Rol }) {
    const catalogo = useCatalogoPermisos();
    if (catalogo.estado === "cargando") return <Esqueleto className="h-64" />;
    if (catalogo.estado === "error") return <ErrorLectura error={catalogo.error} que="el catálogo de permisos" reintentar={catalogo.reintentar} />;
    const propios = new Set<string>(rol.permisos ?? []);
    const grupos = agruparPermisos(catalogo.datos.filter((p) => propios.has(p.codigo)));
    return (
        <Tarjeta>
            <TarjetaEncabezado>
                <TarjetaTitulo>Permisos ({propios.size})</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-4">
                {grupos.map((g) => (
                    <section key={g.modulo} className="grid gap-1" aria-label={g.nombre}>
                        <h3 className="font-medium">{g.nombre}</h3>
                        <ul className="grid gap-1 text-sm">
                            {g.permisos.map((p) => (
                                <li key={p.codigo} className="flex flex-wrap items-center gap-2">
                                    <span>{p.descripcion}</span>
                                    <code className="text-xs text-muted-foreground">{p.codigo}</code>
                                    {p.sensible ? <InsigniaEstado tono="warning" icono={ShieldAlert} texto="Sensible" /> : null}
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </TarjetaContenido>
        </Tarjeta>
    );
}

/**
 * Activar o desactivar un rol propio: cambia los permisos de todos los que lo tienen. Activar es
 * nivel 1 (`ConfirmacionModal` con cuántos usuarios); desactivar es nivel 2 (`AccionMotivoModal`,
 * motivo en la auditoría). Un 409 queda dentro del modal y, al cerrarlo, se relee el rol.
 */
function CambiarActivo({ rol, alCambiar, recargar }: { rol: Rol; alCambiar: (r: Rol) => void; recargar: () => void }) {
    const [abierto, setAbierto] = useState(false);
    const clave = useRef(nuevaClaveIdempotencia());
    // La confirmación sigue montada al cerrarse: al volver a abrirla, clave nueva.
    useRenovarClaveAlCambiar(`${abierto}:${rol.id}`, () => {
        clave.current = nuevaClaveIdempotencia();
    });
    const conflicto = useRef(false);
    const desactivar = rol.activo;
    const usuarios = rol.usuarios === 1 ? "1 usuario" : `${rol.usuarios} usuarios`;
    const resumen = [
        { etiqueta: "Rol", valor: rol.nombre },
        { etiqueta: "Usuarios con el rol", valor: String(rol.usuarios) },
        { etiqueta: "Permisos", valor: String((rol.permisos ?? []).length) },
    ];
    const onOpenChange = (a: boolean) => {
        setAbierto(a);
        if (!a && conflicto.current) {
            conflicto.current = false;
            recargar();
        }
    };
    const describirError = (e: unknown) =>
        e instanceof ErrorApi && e.estado === 409
            ? { titulo: "Alguien más cambió el rol", detalle: "Vuelve: se lee otra vez y puedes intentarlo con los datos nuevos." }
            : { titulo: "No se pudo completar", ...(mensajeDeError(e).detalle ? { detalle: mensajeDeError(e).detalle } : {}) };

    async function cambiar(motivo: string, claveIdem: string) {
        try {
            const r = await resolver(
                api().POST(desactivar ? "/api/v1/roles/{id}/desactivar" : "/api/v1/roles/{id}/activar", {
                    params: { path: { id: rol.id }, header: { "Idempotency-Key": claveIdem } },
                    body: { version: rol.version, ...(motivo ? { motivo } : {}) },
                }),
            );
            avisar({ titulo: avisoEstado(r.nombre, !desactivar) });
            alCambiar(r);
        } catch (e) {
            if (e instanceof ErrorApi && e.estado === 409) conflicto.current = true;
            throw e;
        }
    }

    return (
        <Tarjeta>
            <TarjetaContenido className="flex flex-wrap items-center justify-between gap-3 pt-5">
                <p className="text-sm text-muted-foreground">
                    {desactivar
                        ? "Desactivar quita sus permisos a quienes lo tienen; las asignaciones se conservan."
                        : "Activar devuelve sus permisos a quienes lo tienen asignado."}
                </p>
                <Boton variante={desactivar ? "secundario" : "primario"} onClick={() => setAbierto(true)}>
                    {desactivar ? <PowerOff /> : <Power />}
                    {desactivar ? "Desactivar rol" : "Activar rol"}
                </Boton>
            </TarjetaContenido>
            {desactivar ? (
                <AccionMotivoModal
                    open={abierto}
                    onOpenChange={onOpenChange}
                    icono={PowerOff}
                    titulo={`¿Desactivar «${rol.nombre}»?`}
                    resumen={resumen}
                    efecto={`${usuarios} ${rol.usuarios === 1 ? "pierde" : "pierden"} los permisos de este rol en su siguiente acción. Las asignaciones se conservan.`}
                    placeholder="Por qué se desactiva"
                    maximo={200}
                    confirmar="Desactivar rol"
                    textoOcupado="Desactivando…"
                    describirError={describirError}
                    ejecutar={cambiar}
                />
            ) : (
                <ConfirmacionModal
                    open={abierto}
                    onOpenChange={onOpenChange}
                    icono={Power}
                    titulo={`¿Activar «${rol.nombre}»?`}
                    resumen={resumen}
                    efecto={`${usuarios} ${rol.usuarios === 1 ? "recupera" : "recuperan"} los permisos de este rol.`}
                    confirmar="Activar rol"
                    textoOcupado="Activando…"
                    describirError={describirError}
                    ejecutar={async () => {
                        try {
                            await cambiar("", clave.current);
                            clave.current = nuevaClaveIdempotencia();
                        } catch (e) {
                            clave.current = claveTrasError(e, clave.current);
                            throw e;
                        }
                    }}
                />
            )}
        </Tarjeta>
    );
}
