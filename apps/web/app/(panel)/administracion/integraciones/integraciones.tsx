"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
    AccionMotivoModal,
    avisar,
    Aviso,
    Boton,
    Campo,
    CampoSelector,
    Casilla,
    ConfirmacionModal,
    DialogoCerrar,
    DialogoContenido,
    DialogoPie,
    DialogoProtegido,
    Desplegable,
    Esqueleto,
    EstadoVacio,
    InsigniaEstado,
    SecuenciaAvance,
    Tarjeta,
} from "@iris/ui";
import { CirclePower, LinkIcon, Unplug, Plug, PlugZap, Power, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { useRenovarClaveAlCambiar } from "@/lib/idempotencia";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { activoQueReemplaza, conectorArgos, cuerpoCambioConector, enlaceValido, estadoConector, panelDe, panelesDeArgos, PRESENTACION_CONECTOR, SISTEMAS, sistemasSinConectar, textoAccesoAnterior, textoMotivoOrigen, type Conector, type Previsualizacion, type Sistema } from "@/lib/integraciones/presentacion";
import { contarTecnicosPaginando, seccionesArgos, type ConteoTecnicos, type EstadoArgos } from "@/lib/integraciones/secuencia-argos";
import { useLectura, type EstadoLectura } from "@/lib/lectura";
import { textoFechaHora } from "@/lib/reportes/presentacion";
import { useSesion } from "@/lib/sesion";
import { TarjetaServidorIa } from "@/componentes/servidor-ia/tarjeta";
import { TarjetaCentralita } from "@/componentes/voz/tarjeta-centralita";
import { propsCompletar } from "@/lib/secuencias";
import { EnlaceEstadoArgos } from "./argos/estado-argos";
import { ConectarArgos } from "./conectar-argos";
import { DiagnosticoArgos } from "./diagnostico-argos";

/** Lleva a una parte de esta pantalla (el scroll va dentro del contenedor) y le pasa el foco. */
function irA(id: string) {
    const destino = document.getElementById(id);
    if (!destino) return;
    destino.scrollIntoView({ behavior: "smooth", block: "start" });
    destino.focus({ preventScroll: true });
}

/** Las fichas de técnicos activas, todas las páginas (para contar las vinculadas con Argos). */
function leerConteoTecnicos(signal: AbortSignal): Promise<ConteoTecnicos> {
    return contarTecnicosPaginando((cursor) => resolver(api().GET("/api/v1/tecnicos", { params: { query: { activo: "true", limit: 200, ...(cursor ? { cursor } : {}) } }, signal })));
}

/**
 * `/administracion/integraciones`: conectores con Argos y Horus. Arriba, «Argos listo · N de 5»
 * (fase 3 del rediseño: conectar → activar → primera sincronización → empresas → técnicos
 * vinculados), calculado con lo que devuelve la API. Con Argos, «Conectar con Argos» lleva a aprobar
 * la conexión en su panel (contrato 0.4.0 §1.4). Conectar con un enlace es una opción avanzada (en
 * «Avanzado», al pie): pega el enlace del otro sistema y, antes de canjearlo, muestra adónde irá el
 * token de Iris (`conexion/previsualizar`); activar avisa si reemplaza al conector activo del mismo
 * sistema.
 */
export function Integraciones() {
    const { yo, puede } = useSesion();
    // Como la API: conectar exige además `empresas.todas` sin alcance (rol global).
    const puedeConectar = puede(["integraciones.conectar"]) && yo.todasLasEmpresas;
    const lectura = useLectura(async (signal) => (await resolver(api().GET("/api/v1/integraciones/conectores", { params: { query: { limit: 50 } }, signal }))).data ?? []);
    const [aviso, setAviso] = useState<string | null>(null);
    const [lote, setLote] = useState(false);
    const puedeEliminar = puede(["integraciones.eliminar"]);
    // El número del lote sale del servidor (no de la página de la lista).
    const eliminables = useLectura(async (signal) =>
        puedeEliminar ? (await resolver(api().GET("/api/v1/integraciones/conectores/eliminables", { signal }))).cantidad : 0,
    );
    const apagados = eliminables.estado === "listo" ? eliminables.datos : 0;
    const verEstado = puede(["integraciones.ver"]);
    const verTecnicos = puede(["agenda.ver"]);
    const estadoArgos = useLectura(async (signal) => (verEstado ? resolver(api().GET("/api/v1/integraciones/argosisp/estado", { signal })) : null));
    const tecnicos = useLectura(async (signal) => (verTecnicos ? leerConteoTecnicos(signal) : null));
    const refrescarTodo = () => {
        void lectura.refrescar();
        void eliminables.refrescar();
        void estadoArgos.refrescar({ silencioso: true });
    };

    return (
        <>
            <EncabezadoPagina
                titulo="Integraciones"
                descripcion="Conectores con Argos y Horus Flow. A lo más uno activo por sistema."
            />
            <SecuenciaArgos
                puedeConectar={puedeConectar}
                conectores={lectura}
                estado={verEstado ? estadoArgos : null}
                tecnicos={verTecnicos ? tecnicos : null}
                alReintentar={() => {
                    if (lectura.estado === "error") lectura.reintentar();
                    if (estadoArgos.estado === "error") estadoArgos.reintentar();
                    if (tecnicos.estado === "error") tecnicos.reintentar();
                }}
            />
            {aviso ? (
                <Aviso tono="success" titulo="Conector creado" className="mb-4">
                    {aviso}
                </Aviso>
            ) : null}
            {puedeConectar && lectura.estado === "listo" ? (
                <div id="conectar-con-argos" tabIndex={-1} className="scroll-mt-4 outline-none">
                    <ConectarArgos panelSugerido={panelSugerido(lectura.datos)} panelesConocidos={panelesDeArgos(lectura.datos)} />
                </div>
            ) : null}
            {puedeEliminar && apagados > 0 ? (
                <div className="mb-3 flex justify-end">
                    <Boton variante="secundario" onClick={() => setLote(true)} data-testid="eliminar-apagados">
                        <Trash2 />
                        Eliminar apagados ({apagados})
                    </Boton>
                </div>
            ) : null}
            {lote ? (
                <DialogoEliminar
                    conector={null}
                    cantidad={apagados}
                    alCerrar={() => setLote(false)}
                    alHecho={() => {
                        setLote(false);
                        refrescarTodo();
                    }}
                />
            ) : null}
            {lectura.estado === "cargando" ? (
                <Esqueleto className="h-32" />
            ) : lectura.estado === "error" ? (
                <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="los conectores" />
            ) : lectura.datos.length === 0 ? (
                <Tarjeta>
                    <EstadoVacio icono={Plug} titulo="Sin conectores" descripcion="Iris funciona solo con sus datos. Conecta Argos con el botón, o Argos y Horus Flow con el enlace que generan esos sistemas." />
                </Tarjeta>
            ) : (
                <>
                    <SinConectar conectores={lectura.datos} />
                <ul className="grid gap-3" aria-label="Conectores">
                    {lectura.datos.map((c) => (
                        <FilaConector key={c.id} conector={c} todos={lectura.datos} alCambiar={refrescarTodo} />
                    ))}
                </ul>
                </>
            )}
            {puedeConectar ? (
                <Desplegable titulo="Avanzado" className="mt-4" claseTitulo="text-sm font-medium text-muted-foreground">
                    <div className="mt-2 grid justify-items-start gap-2 text-sm text-muted-foreground" data-testid="conectar-avanzado">
                        <p>Conectar con el enlace que genera Argos o Horus Flow. Con Argos es más simple «Conectar con Argos».</p>
                        <DialogoConectar
                            alConectar={(c) => {
                                setAviso(`Conectado con ${SISTEMAS[c.sistema]} (${c.apiUrl}). Queda apagado hasta que lo actives.`);
                                void lectura.refrescar();
                            }}
                        />
                    </div>
                </Desplegable>
            ) : null}
            <TarjetaServidorIa />
            <TarjetaCentralita />
        </>
    );
}

/**
 * «Argos listo · N de 5». Sin los conectores (o sin el estado o los técnicos, si se pueden ver) no
 * hay total: el error con «Reintentar».
 */
function SecuenciaArgos({
    puedeConectar,
    conectores,
    estado,
    tecnicos,
    alReintentar,
}: {
    /** Sin permiso para conectar (o sin todas las empresas) «Conectar con Argos» no está: esos pasos quedan como texto. */
    puedeConectar: boolean;
    conectores: EstadoLectura<Conector[]>;
    estado: EstadoLectura<EstadoArgos | null> | null;
    tecnicos: EstadoLectura<ConteoTecnicos | null> | null;
    alReintentar: () => void;
}) {
    const router = useRouter();
    const cargando = conectores.estado === "cargando" || estado?.estado === "cargando" || tecnicos?.estado === "cargando";
    if (conectores.estado !== "listo") {
        return (
            <SecuenciaAvance
                titulo="Argos listo"
                className="mb-4"
                cargando={cargando}
                {...(conectores.estado === "error" ? { error: { detalle: "No se pudieron leer los conectores." } } : {})}
                alReintentar={alReintentar}
            />
        );
    }
    const quitarNulo = <T,>(l: EstadoLectura<T | null> | null): EstadoLectura<T> | null =>
        l === null || l.estado !== "listo" ? (l as EstadoLectura<T> | null) : l.datos === null ? null : { estado: "listo", datos: l.datos };
    const argos = conectorArgos(conectores.datos);
    const secciones = seccionesArgos(conectores.datos, quitarNulo(estado), quitarNulo(tecnicos), {
        ...(puedeConectar ? { irAConectar: () => irA("conectar-con-argos") } : {}),
        ...(argos ? { irAConector: () => irA(`conector-${argos.id}`) } : {}),
    });
    // «Completar lo que falta» va a la primera pendiente que se puede hacer desde aquí; si no queda ninguna, no se muestra.
    return (
        <SecuenciaAvance
            titulo="Argos listo"
            className="mb-4"
            cargando={cargando}
            secciones={secciones}
            {...propsCompletar(secciones, (ruta) => router.push(ruta))}
            alReintentar={alReintentar}
        />
    );
}

/**
 * Los sistemas sin un conector activo (lo que decía el botón de conexiones del encabezado, que ahora
 * es «Sistema»): Iris sigue funcionando con sus datos para lo de ese sistema.
 */
function SinConectar({ conectores }: { conectores: readonly Conector[] }) {
    const faltan = sistemasSinConectar(conectores);
    if (faltan.length === 0) return null;
    const nombres = faltan.map((s) => SISTEMAS[s]).join(" ni ");
    return (
        <Aviso tono="neutral" icono={Unplug} titulo={faltan.length === 2 ? "Sin conectar con Argos ni Horus Flow" : `Sin conectar con ${nombres}`} className="mb-3" data-testid="sin-conectar">
            Iris trabaja con sus datos{faltan.length === 2 ? "" : ` para lo de ${nombres}`}. Activa un conector para usar {faltan.length === 2 ? "esos sistemas" : "ese sistema"}.
        </Aviso>
    );
}

/** Panel del conector de Argos activo (o del más reciente) para volver a autorizar. */
function panelSugerido(conectores: readonly Conector[]): string | null {
    const argos = conectores.filter((c) => c.sistema === "argosisp");
    const elegido = argos.find((c) => c.estado === "activo") ?? argos.at(-1);
    return elegido ? panelDe(elegido) : null;
}

/** Probada, Falla, Sin probar o Apagada (ícono + texto + color). */
function InsigniaConector({ conector }: { conector: Conector }) {
    const e = estadoConector(conector);
    const p = PRESENTACION_CONECTOR[e];
    return <InsigniaEstado tono={p.tono} icono={p.icono} texto={p.texto} data-estado-conector={e} />;
}

function FilaConector({ conector: c, todos, alCambiar }: { conector: Conector; todos: readonly Conector[]; alCambiar: () => void }) {
    const { puede } = useSesion();
    const [dialogo, setDialogo] = useState<"activar" | "desactivar" | "eliminar" | null>(null);
    const panel = panelDe(c);
    return (
        <li id={`conector-${c.id}`} tabIndex={-1} className="surface-card grid scroll-mt-4 gap-3 p-4 outline-none" data-conector={c.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{SISTEMAS[c.sistema]}</span>
                <InsigniaConector conector={c} />
            </div>
            <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]" data-testid="direcciones-conector">
                <dt className="text-muted-foreground">Panel de {SISTEMAS[c.sistema]}</dt>
                <dd className="break-all" data-testid="panel-conector">
                    {panel ?? <span className="text-muted-foreground">Sin informar (los enlaces abren la API)</span>}
                </dd>
                <dt className="text-muted-foreground">API de {SISTEMAS[c.sistema]}</dt>
                <dd className="font-mono break-all" data-testid="api-conector">
                    {c.apiUrl}
                </dd>
            </dl>
            <p className="text-xs text-muted-foreground tabular-nums">
                {textoOrigen(c.origen)} el {textoFechaHora(c.creadoEn)}
                {c.activadoEn ? ` · activo desde ${textoFechaHora(c.activadoEn)}` : ""}
                {c.ultimoWebhookEn ? ` · último aviso ${textoFechaHora(c.ultimoWebhookEn)}` : ""}
            </p>
            {c.sistema === "argosisp" && c.id === conectorArgos(todos)?.id ? <DiagnosticoArgos conector={c} alRevisar={alCambiar} /> : null}
            <div className="flex flex-wrap gap-2 empty:hidden">
                {c.sistema === "argosisp" && c.id === conectorArgos(todos)?.id ? <EnlaceEstadoArgos /> : null}
                {c.estado === "apagado" && puede(["integraciones.activar"]) ? (
                    <Boton tamano="sm" onClick={() => setDialogo("activar")}>
                        <Power />
                        Activar
                    </Boton>
                ) : null}
                {c.estado === "activo" && puede(["integraciones.desactivar"]) ? (
                    <Boton variante="secundario" tamano="sm" onClick={() => setDialogo("desactivar")}>
                        <CirclePower />
                        Desactivar
                    </Boton>
                ) : null}
                {c.estado === "apagado" && c.eliminable && puede(["integraciones.eliminar"]) ? (
                    <Boton variante="secundario" tamano="sm" onClick={() => setDialogo("eliminar")}>
                        <Trash2 />
                        Eliminar
                    </Boton>
                ) : null}
            </div>
            {c.estado === "apagado" && !c.eliminable && puede(["integraciones.eliminar"]) ? (
                <p className="text-xs text-muted-foreground" data-testid="conector-en-uso">
                    {SISTEMAS[c.sistema]} aún usa su acceso mientras se confirma la reconexión (24 h como máximo). Después se podrá eliminar.
                </p>
            ) : null}
            {dialogo === "eliminar" ? (
                <DialogoEliminar
                    conector={c}
                    cantidad={1}
                    alCerrar={() => setDialogo(null)}
                    alHecho={() => {
                        setDialogo(null);
                        alCambiar();
                    }}
                />
            ) : dialogo ? (
                <DialogoCambio
                    conector={c}
                    accion={dialogo}
                    reemplaza={dialogo === "activar" ? activoQueReemplaza(c, todos) : undefined}
                    alCerrar={() => setDialogo(null)}
                    alHecho={() => {
                        setDialogo(null);
                        alCambiar();
                    }}
                />
            ) : null}
        </li>
    );
}

/** Palabra que se escribe para eliminar conectores (nivel 3). */
const ESCRIBIR_ELIMINAR = "ELIMINAR";

/**
 * Eliminar un conector apagado (o todos los apagados) es nivel 3: sale de la lista, sus credenciales
 * se borran y el token que Iris le entregó se elimina con él; no se puede deshacer. Uno solo lleva
 * motivo (queda en la auditoría, `AccionMotivoModal`); el lote no lo recibe. Se escribe ELIMINAR y el
 * error queda dentro del modal.
 */
function DialogoEliminar({ conector: c, cantidad, alCerrar, alHecho }: { conector: Conector | null; cantidad: number; alCerrar: () => void; alHecho: () => void }) {
    const clave = useRef(nuevaClaveIdempotencia());
    const onOpenChange = (a: boolean) => (a ? undefined : alCerrar());

    if (c) {
        return (
            <AccionMotivoModal
                open
                onOpenChange={onOpenChange}
                icono={Trash2}
                titulo={`¿Eliminar el conector de ${SISTEMAS[c.sistema]}?`}
                resumen={[
                    { etiqueta: "Sistema", valor: SISTEMAS[c.sistema] },
                    { etiqueta: "Dirección", valor: <span className="break-all">{panelDe(c) ?? c.apiUrl}</span> },
                    { etiqueta: "Estado", valor: "Apagado" },
                ]}
                efecto="Sale de la lista y su token se elimina. Lo que hizo sigue en la auditoría. No se puede deshacer."
                placeholder="Por qué se elimina"
                maximo={500}
                escribir={ESCRIBIR_ELIMINAR}
                confirmar="Eliminar conector"
                textoOcupado="Eliminando…"
                ejecutar={async (motivo, claveIdem) => {
                    await resolver(api().POST("/api/v1/integraciones/conectores/{id}/eliminar", { params: { path: { id: c.id }, header: { "Idempotency-Key": claveIdem } }, body: { motivo } }));
                    avisar({ titulo: `Conector de ${SISTEMAS[c.sistema]} eliminado` });
                    alHecho();
                }}
            />
        );
    }

    async function eliminarApagados() {
        try {
            const r = await resolver(api().POST("/api/v1/integraciones/conectores/eliminar-apagados", { params: { header: { "Idempotency-Key": clave.current } } }));
            avisar({ titulo: r.eliminados === 1 ? "1 conector eliminado" : `${r.eliminados} conectores eliminados` });
            alHecho();
        } catch (e) {
            clave.current = claveTrasError(e, clave.current);
            throw e;
        }
    }

    return (
        <ConfirmacionModal
            open
            onOpenChange={onOpenChange}
            peligro
            icono={Trash2}
            titulo={cantidad === 1 ? "¿Eliminar 1 conector apagado?" : `¿Eliminar ${cantidad} conectores apagados?`}
            resumen={[{ etiqueta: "Conectores apagados", valor: String(cantidad) }]}
            efecto="Salen de la lista y sus tokens se eliminan. Lo que hicieron sigue en la auditoría. No se puede deshacer."
            escribir={ESCRIBIR_ELIMINAR}
            confirmar={cantidad === 1 ? "Eliminar 1 conector" : `Eliminar ${cantidad} conectores`}
            textoOcupado="Eliminando…"
            ejecutar={eliminarApagados}
        />
    );
}

function textoOrigen(origen: Conector["origen"]): string {
    switch (origen) {
        case "enlace_local":
            return "Conectado desde Iris con un enlace";
        case "autorizacion":
            return "Conectado con el botón «Conectar con Argos»";
        default:
            return "Conectado con un enlace del otro sistema";
    }
}

/** Palabra que se escribe para activar un conector que reemplaza al activo (nivel 3: rota la conexión). */
const ESCRIBIR_REEMPLAZAR = "REEMPLAZAR";

/**
 * Activar o desactivar un conector, por nivel (regla única de Argos):
 * - activar uno nuevo (sale del sistema): nivel 1, `ConfirmacionModal` con su resumen;
 * - activar uno que **reemplaza** al activo (rota la conexión): nivel 3, motivo y escribir REEMPLAZAR;
 * - desactivar (algo con historial): nivel 2, `AccionMotivoModal` con el motivo en la auditoría.
 * Un 409 (otra persona lo cambió) queda dentro del modal; al cerrarlo se relee la lista.
 */
function DialogoCambio({
    conector: c,
    accion,
    reemplaza,
    alCerrar,
    alHecho,
}: {
    conector: Conector;
    accion: "activar" | "desactivar";
    reemplaza: Conector | undefined;
    alCerrar: () => void;
    alHecho: () => void;
}) {
    const [clave, setClave] = useState(nuevaClaveIdempotencia);
    const [revocarAnterior, setRevocarAnterior] = useState(false);
    const conflicto = useRef(false);
    const sistema = SISTEMAS[c.sistema];
    const direccion = <span className="break-all">{panelDe(c) ?? c.apiUrl}</span>;
    const onOpenChange = (a: boolean) => {
        if (a) return;
        if (conflicto.current) alHecho();
        else alCerrar();
    };
    const describirError = (e: unknown) =>
        e instanceof ErrorApi && e.estado === 409
            ? { titulo: "El conector cambió", detalle: "Otra persona lo cambió. Vuelve y ábrelo otra vez con los datos nuevos." }
            : { titulo: "No se pudo completar", ...(mensajeDeError(e).detalle ? { detalle: mensajeDeError(e).detalle } : {}) };

    async function enviar(motivo: string, claveIdem: string) {
        const opciones = { params: { path: { id: c.id }, header: { "Idempotency-Key": claveIdem } }, body: cuerpoCambioConector(accion, c.version, { motivo, revocarAnterior }) };
        try {
            if (accion === "activar") await resolver(api().POST("/api/v1/integraciones/conectores/{id}/activar", opciones));
            else await resolver(api().POST("/api/v1/integraciones/conectores/{id}/desactivar", opciones));
        } catch (e) {
            if (e instanceof ErrorApi && e.estado === 409) conflicto.current = true;
            throw e;
        }
        avisar({ titulo: `Conector de ${sistema} ${accion === "activar" ? "activado" : "desactivado"}` });
        alHecho();
    }

    if (accion === "activar" && !reemplaza) {
        return (
            <ConfirmacionModal
                open
                onOpenChange={onOpenChange}
                icono={Power}
                titulo={`¿Activar el conector de ${sistema}?`}
                resumen={[
                    { etiqueta: "Sistema", valor: sistema },
                    { etiqueta: "Dirección", valor: direccion },
                ]}
                efecto={`Iris empieza a hablar con ${sistema}: recibe sus avisos y le manda las acciones pendientes.`}
                confirmar="Activar"
                textoOcupado="Activando…"
                describirError={describirError}
                ejecutar={async () => {
                    try {
                        await enviar("", clave);
                    } catch (e) {
                        setClave(claveTrasError(e, clave));
                        throw e;
                    }
                }}
            />
        );
    }

    if (accion === "activar" && reemplaza) {
        return (
            <AccionMotivoModal
                open
                onOpenChange={onOpenChange}
                icono={Power}
                peligro={false}
                titulo={`¿Activar el conector de ${sistema} y reemplazar al activo?`}
                resumen={[
                    { etiqueta: "Nuevo", valor: direccion },
                    { etiqueta: "Reemplaza a", valor: <span className="break-all">{panelDe(reemplaza) ?? reemplaza.apiUrl}</span> },
                ]}
                placeholder="Por qué se cambia la conexión"
                maximo={500}
                escribir={ESCRIBIR_REEMPLAZAR}
                confirmar="Activar y reemplazar"
                textoOcupado="Activando…"
                describirError={describirError}
                ejecutar={enviar}
            >
                <Aviso tono="warning" titulo={`Reemplazará al conector activo de ${sistema}`} data-testid="aviso-reemplazo">
                    El conector activo ({panelDe(reemplaza) ?? reemplaza.apiUrl}) quedará apagado. {textoAccesoAnterior(c.sistema, revocarAnterior)}
                </Aviso>
                {/* Solo Argos deja el acceso anterior vivo hasta 24 h; con Horus se corta siempre en el mismo paso. */}
                {c.sistema === "argosisp" ? (
                    <Casilla etiqueta="Cortar ya el acceso anterior (si crees que se filtró)" data-testid="revocar-anterior" checked={revocarAnterior} onChange={(e) => setRevocarAnterior(e.target.checked)} />
                ) : null}
            </AccionMotivoModal>
        );
    }

    return (
        <AccionMotivoModal
            open
            onOpenChange={onOpenChange}
            icono={CirclePower}
            titulo={`¿Desactivar el conector de ${sistema}?`}
            resumen={[
                { etiqueta: "Sistema", valor: sistema },
                { etiqueta: "Dirección", valor: direccion },
            ]}
            efecto="Iris deja de hablar con él: se dejan de recibir sus avisos y las acciones pendientes esperan hasta que haya un conector activo."
            placeholder="Por qué se desactiva"
            maximo={500}
            confirmar="Desactivar"
            textoOcupado="Desactivando…"
            describirError={describirError}
            ejecutar={enviar}
        />
    );
}

const esquemaEnlace = z.object({
    sistema: z.enum(["argosisp", "horus"]),
    enlace: z
        .string()
        .trim()
        .min(1, "Pega el enlace de conexión")
        .max(2000, "El enlace es demasiado largo")
        .refine(enlaceValido, "Debe ser el enlace completo: https://…/conectar#código"),
});
type DatosEnlace = z.infer<typeof esquemaEnlace>;

/**
 * Conectar: el enlace (`https://<sistema>/conectar#<código>`) se revisa primero
 * (`previsualizar`, no canjea nada) y solo con confirmación explícita se canjea. Un origen no
 * permitido no deja seguir.
 */
function DialogoConectar({ alConectar }: { alConectar: (c: Conector) => void }) {
    const [abierto, setAbierto] = useState(false);
    const [revision, setRevision] = useState<{ datos: DatosEnlace; previa: Previsualizacion } | null>(null);
    const [clave, setClave] = useState(nuevaClaveIdempotencia);
    // El diálogo sigue montado al cerrarse: al volver a abrirlo, clave nueva.
    useRenovarClaveAlCambiar(abierto, () => setClave(nuevaClaveIdempotencia()));
    const [error, setError] = useState<unknown>(null);
    const [conectando, setConectando] = useState(false);
    const form = useForm<DatosEnlace>({ resolver: zodResolver(esquemaEnlace), defaultValues: { sistema: "argosisp", enlace: "" } });
    const { isSubmitting, errors } = form.formState;

    function cerrar(a: boolean) {
        setAbierto(a);
        if (!a) {
            setRevision(null);
            setError(null);
            form.reset({ sistema: "argosisp", enlace: "" });
        }
    }

    async function revisar(d: DatosEnlace) {
        setError(null);
        try {
            const previa =
                d.sistema === "argosisp"
                    ? await resolver(api().POST("/api/v1/integraciones/argosisp/conexion/previsualizar", { body: { enlace: d.enlace } }))
                    : await resolver(api().POST("/api/v1/integraciones/horus/conexion/previsualizar", { body: { enlace: d.enlace } }));
            setRevision({ datos: d, previa });
        } catch (e) {
            setError(e);
        }
    }

    async function conectar() {
        if (!revision?.previa.permitido) return;
        setConectando(true);
        setError(null);
        const opciones = { body: { enlace: revision.datos.enlace }, params: { header: { "Idempotency-Key": clave } } };
        try {
            const c =
                revision.datos.sistema === "argosisp"
                    ? await resolver(api().POST("/api/v1/integraciones/argosisp/conectar", opciones))
                    : await resolver(api().POST("/api/v1/integraciones/horus/conectar", opciones));
            setClave(nuevaClaveIdempotencia());
            cerrar(false);
            alConectar(c);
        } catch (e) {
            setClave(claveTrasError(e, clave));
            setError(e);
        } finally {
            setConectando(false);
        }
    }

    const sistema = revision ? SISTEMAS[revision.datos.sistema as Sistema] : null;
    return (
        <>
            <Boton variante="secundario" onClick={() => setAbierto(true)}>
                <LinkIcon />
                Conectar con un enlace
            </Boton>
            <DialogoProtegido sucio={form.formState.isDirty} ocupado={isSubmitting || conectando} open={abierto} onOpenChange={cerrar}>
                <DialogoContenido
                    titulo="Conectar con otro sistema"
                    descripcion="Opción avanzada: pega el enlace de conexión que generó Argos o Horus Flow (vale 15 minutos y sirve una vez). Con Argos es más simple «Conectar con Argos»."
                >
                    {revision === null ? (
                        <form className="grid gap-4" noValidate onSubmit={(e) => void form.handleSubmit(revisar)(e)}>
                            <CampoSelector etiqueta="Sistema" {...form.register("sistema")}>
                                <option value="argosisp">Argos</option>
                                <option value="horus">Horus Flow</option>
                            </CampoSelector>
                            <Campo etiqueta="Enlace de conexión" autoComplete="off" placeholder="https://…/conectar#…" error={errors.enlace?.message} {...form.register("enlace")} />
                            {error ? (
                                <Aviso tono="error" titulo="No se pudo revisar el enlace">
                                    {mensajeDeError(error).detalle ?? mensajeDeError(error).titulo}
                                </Aviso>
                            ) : null}
                            <DialogoPie>
                                <DialogoCerrar asChild>
                                    <Boton type="button" variante="secundario">
                                        Cancelar
                                    </Boton>
                                </DialogoCerrar>
                                <Boton type="submit" disabled={isSubmitting}>
                                    {isSubmitting ? "Revisando…" : "Revisar enlace"}
                                </Boton>
                            </DialogoPie>
                        </form>
                    ) : (
                        <div className="grid gap-4">
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border p-3 text-sm" data-testid="previsualizacion">
                                <dt className="text-muted-foreground">Sistema</dt>
                                <dd>{sistema}</dd>
                                <dt className="text-muted-foreground">Origen</dt>
                                <dd className="font-mono break-all">{revision.previa.origen}</dd>
                            </dl>
                            {revision.previa.permitido ? (
                                <Aviso tono="info" icono={ShieldCheck} titulo={`El token de Iris irá a ${revision.previa.origen}`}>
                                    {revision.previa.conectorExistente
                                        ? `Es el origen del conector activo de ${sistema}.`
                                        : "Es un origen permitido. Conéctalo solo si generaste este enlace tú mismo en ese sistema."}
                                </Aviso>
                            ) : (
                                <Aviso tono="error" icono={ShieldAlert} titulo="Este origen no está permitido">
                                    {textoMotivoOrigen(revision.previa.motivo)}
                                </Aviso>
                            )}
                            {error ? (
                                <Aviso tono="error" titulo="No se pudo conectar">
                                    {mensajeDeError(error).detalle ?? mensajeDeError(error).titulo}
                                </Aviso>
                            ) : null}
                            <DialogoPie>
                                <Boton type="button" variante="secundario" onClick={() => setRevision(null)} disabled={conectando}>
                                    Volver
                                </Boton>
                                {revision.previa.permitido ? (
                                    <Boton onClick={() => void conectar()} disabled={conectando}>
                                        <PlugZap />
                                        {conectando ? "Conectando…" : `Conectar con ${revision.previa.origen}`}
                                    </Boton>
                                ) : null}
                            </DialogoPie>
                        </div>
                    )}
                </DialogoContenido>
            </DialogoProtegido>
        </>
    );
}
