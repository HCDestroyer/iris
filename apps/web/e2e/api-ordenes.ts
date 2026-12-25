import type { Schema } from "@iris/contratos";
import type { Route } from "@playwright/test";
import { escenarioOrdenes, opcionesCambioDePrueba, PNG, situacionDe, soloOrden, TIPOS_ORDEN, type EscenarioOrdenes } from "./datos-ordenes";

/*
 * Órdenes, adjuntos y pendientes hacia Argos en la API falsa (e2e/api-falsa.ts). Reproduce las
 * reglas que importan al panel: alcance (`ordenes.ver` / `ordenes.ver_propias`), transiciones
 * del README de campo (422 `transicion_invalida`), `version` (409), `Idempotency-Key`
 * obligatoria, descarga autenticada de adjuntos y reintento de pendientes.
 */

type Problema = Schema<"Problema">;
type Permiso = Schema<"Permiso">;
type Orden = Schema<"OrdenDetalle">;

export type ContextoOrdenes = {
    route: Route;
    metodo: string;
    ruta: string;
    query: URLSearchParams;
    cuerpo: unknown;
    idempotencia: string | undefined;
    actual: Schema<"Usuario">;
    puede: (p: Permiso) => boolean;
    empresaId: number | null;
    /** Tickets visibles (para crear desde un ticket). */
    tickets: readonly Schema<"Ticket">[];
};

export type ApiOrdenes = {
    escenario: EscenarioOrdenes;
    /** ¿Atendió la petición? */
    manejar: (c: ContextoOrdenes) => Promise<boolean>;
};

const json = (route: Route, cuerpo: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, contentType: "application/problem+json", body: JSON.stringify(p) });
const prohibido = (route: Route) => problema(route, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
const noEncontrado = (route: Route) => problema(route, { type: "urn:iris:problema:no_encontrado", title: "No encontrado", status: 404 });

function pagina<T>(lista: readonly T[], q: URLSearchParams, porDefecto = 50): { data: T[]; nextCursor: string | null } {
    const desde = Number(q.get("cursor")?.replace("c:", "") ?? 0);
    const limite = Number(q.get("limit") ?? porDefecto);
    const corte = lista.slice(desde, desde + limite + 1);
    return { data: corte.slice(0, limite), nextCursor: corte.length > limite ? `c:${desde + limite}` : null };
}

const TRANSICIONES: Record<string, readonly Orden["estado"][]> = {
    asignar: ["pendiente", "programada", "en_camino"],
    programar: ["pendiente"],
    reprogramar: ["programada", "en_camino", "pausada", "fallida"],
    cancelar: ["pendiente", "programada", "en_camino", "en_sitio", "pausada"],
    reabrir: ["fallida", "cancelada"],
};

export type OpcionesOrdenes = {
    /** Casos de Argos 0.5.0 (ver `OpcionesApi.argos050`). */
    argos050?: boolean;
    /** Usuarios técnicos que la API acepta al asignar o programar (por defecto, solo Lucía). */
    tecnicos?: readonly number[];
    /** Reglas de la agenda al programar, reprogramar o asignar (422 legibles). */
    validarCita?: (o: Orden, e: { tecnicoId?: number; inicio?: string; fin?: string }, accion: string) => Problema | undefined;
    /** Plantillas de formulario (para agregar un formulario a una orden). */
    plantilla?: (id: number) => { p: Schema<"PlantillaFormulario">; versiones: { id: number; numero: number; nombre: string; requiereFirma: boolean; formularios: number; items: Schema<"ItemPlantilla">[] }[] } | undefined;
};

const FINALES: readonly Orden["estado"][] = ["cerrada", "fallida", "cancelada"];

/** Espejo de campo.descripcionCambio (apps/api/internal/campo/cambio_tipo.go): lo que lee el técnico, sin precio. */
const NOMBRES_COMPONENTE: Record<string, string> = { internet: "internet", cable: "cable (TV)", iptv: "IPTV" };
function textoComponentes(cs: readonly string[]): string {
    const partes = cs.map((c) => NOMBRES_COMPONENTE[c]).filter((n): n is string => n !== undefined);
    if (partes.length === 0) return "internet";
    if (partes.length === 1) return partes[0] ?? "";
    const ultimo = partes[partes.length - 1] ?? "";
    return `${partes.slice(0, -1).join(", ")}${ultimo.toLowerCase().startsWith("i") ? " e " : " y "}${ultimo}`;
}
export function descripcionCambio(actual: readonly string[], destino: readonly string[], plan: string, requiere: boolean): string {
    const texto = `Cambiar el servicio de ${textoComponentes(actual)} a ${textoComponentes(destino)}: plan «${plan}».`;
    return requiere ? `${texto} Configura el equipo y revisa el router en la orden antes de cerrar.` : texto;
}

/** Cierra la pausa abierta (reanudar, reprogramar o cancelar) y suma su duración. */
function cerrarPausa(o: Orden, cierre: NonNullable<Schema<"PausaOrden">["cierre"]>, actorId: number, ahora: string) {
    const abierta = (o.pausas ?? []).find((p) => p.fin === null);
    if (!abierta) return;
    const dur = Math.max(0, Math.round((Date.parse(ahora) - Date.parse(abierta.inicio)) / 1000));
    Object.assign(abierta, { fin: ahora, duracionSeg: dur, cierre, cerradaPor: actorId });
    o.tiempoPausadoSeg = (o.tiempoPausadoSeg ?? 0) + dur;
    delete o.pausadaEn;
    delete o.pausadaDesde;
}

export function apiOrdenes(empresas: readonly number[], opciones: OpcionesOrdenes = {}): ApiOrdenes {
    const esc = escenarioOrdenes(Date.now(), empresas, { argos050: opciones.argos050 === true });
    const tecnicos = opciones.tecnicos ?? [3];
    let siguiente = 1000;
    let siguienteEvento = 5000;
    const porClave = new Map<string, Orden>();

    async function manejar(c: ContextoOrdenes): Promise<boolean> {
        const { route, metodo, ruta, query, cuerpo, actual, puede, empresaId } = c;
        const veTodas = puede("ordenes.ver");
        const visibles = esc.ordenes.filter((o) => o.empresaId === empresaId && (veTodas || (puede("ordenes.ver_propias") && o.tecnicoId === actual.id)));

        if (metodo === "GET" && ruta === "/api/v1/tipos-orden") {
            await json(route, { data: TIPOS_ORDEN, nextCursor: null } satisfies Schema<"PaginaTipoOrden">);
            return true;
        }

        if (ruta === "/api/v1/ordenes" && metodo === "GET") {
            if (!veTodas && !puede("ordenes.ver_propias")) return prohibido(route).then(() => true);
            if (query.getAll("estado").length > 1 || query.getAll("tipo").length > 1) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, detail: "estado repetido" });
                return true;
            }
            const estados = query.get("estado")?.split(",");
            const tipos = query.get("tipo")?.split(",");
            const texto = query.get("q")?.toLowerCase();
            const desde = query.get("desde");
            const hasta = query.get("hasta");
            const lista = visibles
                .filter((o) => !estados || estados.includes(o.estado))
                .filter((o) => !tipos || tipos.includes(o.tipo))
                .filter((o) => !query.get("tecnicoId") || o.tecnicoId === Number(query.get("tecnicoId")))
                .filter((o) => query.get("sinTecnico") !== "true" || o.tecnicoId === null)
                .filter((o) => !query.get("situacion") || situacionDe(o) === query.get("situacion"))
                .filter((o) => !query.get("ticketId") || o.ticketId === Number(query.get("ticketId")))
                .filter((o) => !query.get("zonaId") || o.zonaId === Number(query.get("zonaId")))
                .filter((o) => !desde || (o.programadaInicio !== null && o.programadaInicio >= desde))
                .filter((o) => !hasta || (o.programadaInicio !== null && o.programadaInicio < hasta))
                .filter((o) => !texto || o.numero.toLowerCase().includes(texto) || o.direccion.toLowerCase().includes(texto))
                // La API ordena por id desc; aquí ascendente para que los casos salgan en la primera página.
                .sort((a, b) => a.id - b.id)
                .map((o) => ({ ...soloOrden(o), ...(esc.datosArgos.get(o.id) ? { datosArgosCambiados: esc.datosArgos.get(o.id) } : {}) }));
            await json(route, pagina(lista, query) satisfies Schema<"PaginaOrden">);
            return true;
        }

        if (ruta === "/api/v1/ordenes" && metodo === "POST") {
            if (!puede("ordenes.crear")) return prohibido(route).then(() => true);
            if (!c.idempotencia) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
                return true;
            }
            const e = cuerpo as Schema<"EntradaCrearOrden">;
            const ticket = e.ticketId !== undefined ? c.tickets.find((t) => t.id === e.ticketId) : undefined;
            if (e.ticketId !== undefined && !ticket) {
                await problema(route, { type: "urn:iris:problema:ticket_invalido", title: "Ticket inválido", status: 422, detail: "El ticket no existe o no lo puedes ver" });
                return true;
            }
            if (!ticket && e.clienteId === undefined && !e.direccion) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.direccion", message: "Obligatoria sin instantánea de Argos" }] });
                return true;
            }
            const id = siguiente++;
            const ahora = new Date().toISOString();
            const base = esc.ordenes[1];
            if (!base) return noEncontrado(route).then(() => true);
            const nueva: Orden = {
                ...base,
                id,
                numero: `OT-${String(id).padStart(6, "0")}`,
                tipo: e.tipo,
                tipoId: TIPOS_ORDEN.find((t) => t.codigo === e.tipo)?.id ?? 1,
                plantillaId: e.plantillaId ?? null,
                estado: "pendiente",
                empresaId,
                ticketId: ticket?.id ?? null,
                clienteId: ticket?.clienteId ?? e.clienteId ?? null,
                servicioId: ticket?.servicioId ?? e.servicioId ?? null,
                zonaId: ticket?.zonaId ?? e.zonaId ?? null,
                tecnicoId: null,
                direccion: e.direccion ?? (ticket ? "Dirección del servicio en Argos" : ""),
                lat: e.lat ?? null,
                lon: e.lon ?? null,
                contacto: ticket ? { nombre: ticket.contacto.nombre, telefono: ticket.contacto.telefono } : { nombre: e.contacto?.nombre ?? null, telefono: e.contacto?.telefono ?? null },
                descripcion: e.descripcion ?? "",
                programadaInicio: null,
                programadaFin: null,
                version: 1,
                creadoEn: ahora,
                actualizadoEn: ahora,
                checklist: [],
                notas: [],
                materiales: [],
                equipos: [],
                adjuntos: [],
                requiereFirma: false,
            };
            delete nueva.firma;
            esc.ordenes.push(nueva);
            esc.eventos.push({ id: siguienteEvento++, ordenId: id, tipo: "creada", de: null, a: "pendiente", motivo: null, datos: {}, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, canal: "panel", ocurridoEn: ahora, creadoEn: ahora });
            await json(route, soloOrden(nueva), 201);
            return true;
        }

        // Ticket y orden de la mano: crear la orden del ticket ya asignada (y programada).
        const crearDeTicket = /^\/api\/v1\/tickets\/(\d+)\/crear-orden$/.exec(ruta);
        if (crearDeTicket && metodo === "POST") {
            if (!puede("tickets.crear_orden")) return prohibido(route).then(() => true);
            if (!c.idempotencia) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
                return true;
            }
            const ticket = c.tickets.find((t) => t.id === Number(crearDeTicket[1]));
            if (!ticket) return noEncontrado(route).then(() => true);
            const repetida = porClave.get(c.idempotencia);
            if (repetida) {
                await json(route, soloOrden(repetida), 201);
                return true;
            }
            const e = cuerpo as Schema<"EntradaCrearOrdenDeTicket">;
            if (e.tecnicoId === undefined && e.cuadrillaId === undefined) {
                const error = { message: "Elige un técnico o una cuadrilla", rule: "asignacion_requerida" };
                await problema(route, {
                    type: "urn:iris:problema:validacion",
                    title: "Datos inválidos",
                    status: 422,
                    detail: "Los datos enviados no son válidos",
                    errors: [
                        { ...error, field: "tecnicoId" },
                        { ...error, field: "cuadrillaId" },
                    ],
                });
                return true;
            }
            if (e.tecnicoId !== undefined && !tecnicos.includes(e.tecnicoId)) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "tecnicoId", message: "El usuario no puede ver esta orden" }] });
                return true;
            }
            const base = esc.ordenes[1];
            if (!base) return noEncontrado(route).then(() => true);
            const id = siguiente++;
            const ahora = new Date().toISOString();
            const tipo = e.tipo ?? "visita";
            const dur = TIPOS_ORDEN.find((t) => t.codigo === tipo)?.duracionMin ?? 60;
            const nueva: Orden = {
                ...base,
                id,
                numero: `OT-${String(id).padStart(6, "0")}`,
                tipo,
                tipoId: TIPOS_ORDEN.find((t) => t.codigo === tipo)?.id ?? 1,
                plantillaId: e.plantillaId ?? null,
                estado: e.inicio ? "programada" : "pendiente",
                empresaId,
                ticketId: ticket.id,
                clienteId: ticket.clienteId,
                servicioId: ticket.servicioId,
                zonaId: ticket.zonaId,
                tecnicoId: e.tecnicoId ?? null,
                cuadrillaId: e.cuadrillaId ?? null,
                direccion: e.direccion ?? "Dirección del servicio en Argos",
                contacto: { nombre: ticket.contacto.nombre, telefono: ticket.contacto.telefono },
                descripcion: e.descripcion ?? ticket.asunto,
                programadaInicio: e.inicio ?? null,
                programadaFin: e.inicio ? new Date(Date.parse(e.inicio) + dur * 60_000).toISOString() : null,
                version: e.inicio ? 3 : 2,
                creadoEn: ahora,
                actualizadoEn: ahora,
                checklist: [],
                notas: [],
                materiales: [],
                equipos: [],
                adjuntos: [],
                requiereFirma: false,
            };
            delete nueva.firma;
            esc.ordenes.push(nueva);
            porClave.set(c.idempotencia, nueva);
            esc.eventos.push({ id: siguienteEvento++, ordenId: id, tipo: "creada", de: null, a: "pendiente", motivo: null, datos: {}, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, canal: "panel", ocurridoEn: ahora, creadoEn: ahora });
            await json(route, soloOrden(nueva), 201);
            return true;
        }

        const claves = /^\/api\/v1\/ordenes\/(\d+)\/claves-equipo$/.exec(ruta);
        if (claves && metodo === "GET") {
            const o = visibles.find((x) => x.id === Number(claves[1]));
            if (!o) return noEncontrado(route).then(() => true);
            await json(route, esc.claves.get(o.id) ?? ({ disponible: false, exigidas: false, equipos: [] } satisfies Schema<"ClavesEquipoOrden">));
            return true;
        }
        const reemplazo = /^\/api\/v1\/ordenes\/(\d+)\/claves-equipo\/(\d+)\/reemplazar$/.exec(ruta);
        if (reemplazo && metodo === "POST") {
            if (!puede("ordenes.reemplazar_clave_equipo")) return prohibido(route).then(() => true);
            const ordenId = Number(reemplazo[1]);
            const k = esc.claves.get(ordenId)?.equipos?.find((x) => x.pendienteId === Number(reemplazo[2]));
            if (!visibles.some((x) => x.id === ordenId) || !k) return noEncontrado(route).then(() => true);
            esc.reemplazos.push({ ordenId, pendienteId: k.pendienteId, cuerpo, idempotencia: c.idempotencia });
            const b = (cuerpo ?? {}) as Partial<Schema<"CuerpoReemplazarClave">>;
            if (!c.idempotencia || (b.motivo ?? "").trim().length < 3) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.motivo", message: "Obligatorio" }] });
                return true;
            }
            if (b.version !== k.version) {
                await problema(route, { type: "urn:iris:problema:version", title: "Conflicto de versión", status: 409, detail: "La clave cambió mientras la veías; vuelve a cargar la orden" });
                return true;
            }
            if (!k.reemplazable || !k.actual) {
                await problema(route, { type: "urn:iris:problema:reemplazo_no_disponible", title: "Regla de negocio", status: 422, detail: "Solo se reemplaza el equipo de una clave que Argos rechazó porque tiene otro aparato en ese rol" });
                return true;
            }
            const reemplaza = k.actual.serie ? { serie: k.actual.serie } : { mac: k.actual.mac };
            Object.assign(k, { estado: "pendiente", reemplazable: false, version: k.version + 1, reemplaza });
            delete k.codigo;
            delete k.detalle;
            delete k.actual;
            await json(route, k);
            return true;
        }

        // Cambio de tipo de servicio (0.15.1 §13.4, B36).
        if (metodo === "GET" && ruta === "/api/v1/ordenes/cambio-tipo/opciones") {
            if (!puede("ordenes.crear_cambio_tipo")) return prohibido(route).then(() => true);
            const base = opcionesCambioDePrueba();
            const abierta = esc.ordenes.find((o) => o.tipo === "cambio_tipo" && o.servicioId === Number(query.get("servicioId")) && !FINALES.includes(o.estado));
            if (query.get("servicioId") === "999") {
                await json(route, { ...base, disponible: false, motivo: "contrato_anterior" } satisfies Schema<"OpcionesCambioTipo">);
            } else if (abierta) {
                await json(route, { ...base, disponible: false, motivo: "cambio_abierto", ordenAbierta: { id: abierta.id, numero: abierta.numero } } satisfies Schema<"OpcionesCambioTipo">);
            } else {
                await json(route, base);
            }
            return true;
        }
        if (metodo === "POST" && ruta === "/api/v1/ordenes/cambio-tipo") {
            if (!puede("ordenes.crear_cambio_tipo")) return prohibido(route).then(() => true);
            esc.pedidosCambio.push({ cuerpo, idempotencia: c.idempotencia });
            const e = cuerpo as Schema<"EntradaCrearCambioTipo">;
            const plan = opcionesCambioDePrueba().planes?.find((p) => p.id === e.planId);
            const base = esc.ordenes[1];
            if (!c.idempotencia || !plan || !base) {
                await problema(route, { type: "urn:iris:problema:plan_no_permitido", title: "Plan no disponible", status: 422, errors: [{ field: "planId", message: "Plan no disponible" }] });
                return true;
            }
            const repetida = porClave.get(c.idempotencia);
            if (repetida) {
                await json(route, soloOrden(repetida), 201);
                return true;
            }
            const id = siguiente++;
            const ahora = new Date().toISOString();
            const router = opcionesCambioDePrueba().routers?.find((r) => r.id === e.routerId);
            const nueva: Orden = {
                ...base,
                id,
                numero: `OT-${String(id).padStart(6, "0")}`,
                tipo: "cambio_tipo",
                tipoId: 8,
                estado: "pendiente",
                empresaId,
                clienteId: e.clienteId,
                servicioId: e.servicioId,
                tecnicoId: null,
                programadaInicio: null,
                programadaFin: null,
                // El texto de campo.descripcionCambio (sin precio: lo lee el técnico).
                descripcion: descripcionCambio(["cable"], plan.componentes ?? [], plan.nombre, plan.requiereRouter),
                version: 1,
                creadoEn: ahora,
                actualizadoEn: ahora,
                checklist: [],
                notas: [],
                materiales: [],
                equipos: [],
                adjuntos: [],
                requiereFirma: false,
                cambioTipo: {
                    servicioId: e.servicioId,
                    tipoActual: "cable",
                    componentesActuales: ["cable"],
                    planActualNombre: "TV Básica",
                    planId: plan.id,
                    planNombre: plan.nombre,
                    precio: plan.precio,
                    moneda: plan.moneda,
                    tipoDestino: plan.tipoServicio,
                    componentesDestino: plan.componentes,
                    motivo: (e.motivo ?? plan.motivos?.[0] ?? "otro") as Schema<"CambioTipoOrden">["motivo"],
                    motivoTexto: e.motivoTexto ?? null,
                    requiereRouter: plan.requiereRouter,
                    routerId: router?.id ?? null,
                    routerNombre: router?.nombre ?? "",
                    routerActualId: null,
                    routerActualNombre: "",
                    routers: opcionesCambioDePrueba().routers,
                    envio: { estado: "sin_enviar", operacion: null, pendienteId: null, codigo: null, detalle: null },
                    version: 1,
                },
            };
            delete nueva.firma;
            delete nueva.corteManual;
            esc.ordenes.push(nueva);
            porClave.set(c.idempotencia, nueva);
            await json(route, soloOrden(nueva), 201);
            return true;
        }
        const routerCambio = /^\/api\/v1\/ordenes\/(\d+)\/cambio-tipo\/router$/.exec(ruta);
        if (routerCambio && metodo === "POST") {
            if (!puede("ordenes.registrar")) return prohibido(route).then(() => true);
            const o = visibles.find((x) => x.id === Number(routerCambio[1]));
            if (!o?.cambioTipo) return noEncontrado(route).then(() => true);
            esc.routersCambio.push({ ordenId: o.id, cuerpo, idempotencia: c.idempotencia });
            const b = cuerpo as Schema<"EntradaFijarRouterCambio">;
            if (b.version !== undefined && b.version !== o.version) {
                await problema(route, { type: "urn:iris:problema:version", title: "Conflicto de versión", status: 409 });
                return true;
            }
            const r = (o.cambioTipo.routers ?? []).find((x) => x.id === b.routerId);
            o.cambioTipo = { ...o.cambioTipo, routerId: r?.id ?? b.routerId, routerNombre: r?.nombre ?? "", version: o.cambioTipo.version + 1 };
            o.version += 1;
            await json(route, soloOrden(o));
            return true;
        }

        const tv = /^\/api\/v1\/ordenes\/(\d+)\/tv$/.exec(ruta);
        if (tv && metodo === "GET") {
            const o = visibles.find((x) => x.id === Number(tv[1]));
            if (!o) return noEncontrado(route).then(() => true);
            const sinTV: Schema<"TVOrden"> = {
                disponible: false,
                noDisponible: "sin_iptv",
                entrega: "ninguno",
                usuario: null,
                conContrasena: false,
                anotadoEn: null,
                mensaje: "no_aplica",
                estado: "ninguna",
                internet: "ninguna",
                intentos: [],
                puedeAnotar: false,
                puedeReintentar: false,
                pedidaAlCerrar: false,
                credencialesDescartadas: false,
                descarteCodigo: null,
            };
            await json(route, esc.tv.get(o.id) ?? sinTV);
            return true;
        }
        const reintentarTV = /^\/api\/v1\/ordenes\/(\d+)\/reintentar-tv$/.exec(ruta);
        if (reintentarTV && metodo === "POST") {
            if (!puede("ordenes.reintentar_tv")) return prohibido(route).then(() => true);
            const ordenId = Number(reintentarTV[1]);
            const o = visibles.find((x) => x.id === ordenId);
            const t = esc.tv.get(ordenId);
            if (!o || !t) return noEncontrado(route).then(() => true);
            esc.reintentosTV.push({ ordenId, cuerpo, idempotencia: c.idempotencia });
            const b = (cuerpo ?? {}) as Partial<Schema<"EntradaReintentarTV">>;
            const nuevo: Schema<"IntentoTV"> = {
                ...(t.actual as Schema<"IntentoTV">),
                id: "0190f000-0000-7000-8000-00000000b382",
                intento: (t.actual?.intento ?? 0) + 1,
                origen: "reintento",
                estado: "en_proceso",
                usuario: b.usuario ?? t.actual?.usuario ?? null,
                conContrasena: Boolean(b.contrasena),
                causa: null,
                causaTexto: null,
                codigoNodo: null,
                detalle: null,
                resueltoEn: null,
            };
            esc.tv.set(ordenId, { ...t, estado: "en_proceso", actual: nuevo, intentos: [nuevo, ...(t.intentos ?? [])], puedeReintentar: false });
            await json(route, soloOrden(o));
            return true;
        }

        const deOrden = /^\/api\/v1\/ordenes\/(\d+)(?:\/([a-z-]+)(?:\/[^/]+\/quitar)?)?$/.exec(ruta);
        if (deOrden) {
            if (!veTodas && !puede("ordenes.ver_propias")) return prohibido(route).then(() => true);
            const o = visibles.find((x) => x.id === Number(deOrden[1]));
            if (!o) return noEncontrado(route).then(() => true);
            const sub = deOrden[2];
            if (metodo === "GET" && !sub) {
                const aviso = esc.datosArgos.get(o.id);
                const situacion = situacionDe(o);
                await json(route, { ...o, ...(aviso ? { datosArgosCambiados: aviso } : {}), ...(situacion ? { situacion } : {}) });
                return true;
            }
            if (metodo === "GET" && sub === "eventos") {
                const data: Schema<"EventoOrden">[] = esc.eventos
                    .filter((e) => e.ordenId === o.id)
                    .map((e) => {
                        const copia: Partial<typeof e> = { ...e };
                        delete copia.ordenId;
                        return copia as Schema<"EventoOrden">;
                    });
                await json(route, { data, nextCursor: null } satisfies Schema<"PaginaEventoOrden">);
                return true;
            }
            const evento = (tipo: Schema<"EventoOrden">["tipo"], datos: Record<string, unknown>, de: string | null = null, a: string | null = null, motivo: string | null = null) => {
                const ahora = new Date().toISOString();
                esc.eventos.push({ id: siguienteEvento++, ordenId: o.id, tipo, de, a, motivo, datos, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, canal: "panel", ocurridoEn: ahora, creadoEn: ahora });
            };
            const conflicto = (detail = "La orden cambió desde que la leíste") => problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409, detail }).then(() => true);
            const regla = (codigo: string, detail: string, status = 422) => problema(route, { type: `urn:iris:problema:${codigo}`, title: "Regla de negocio", status, detail }).then(() => true);
            const listo = async () => {
                o.version++;
                o.actualizadoEn = new Date().toISOString();
                await json(route, soloOrden(o));
                return true;
            };
            if (metodo === "POST" && (sub === "aplicar-datos-argos" || sub === "descartar-datos-argos")) {
                const aplicar = sub === "aplicar-datos-argos";
                if (!puede(aplicar ? "ordenes.aplicar_datos_argos" : "ordenes.descartar_datos_argos")) return prohibido(route).then(() => true);
                if (!c.idempotencia) return regla("validacion", "Falta Idempotency-Key");
                const e = cuerpo as Schema<"EntradaAplicarDatosArgos"> & { motivo?: string };
                (esc.accionesDatosArgos ??= []).push({ accion: aplicar ? "aplicar" : "descartar", cuerpo: e });
                const aviso = esc.datosArgos.get(o.id);
                if (!aviso) return regla("sin_aviso_argos", "La orden no tiene aviso de Argos");
                if (e.version !== o.version) return conflicto();
                if (e.avisoEn !== aviso.en) return regla("aviso_argos_cambiado", "Argos avisó otro cambio después", 409);
                if (esc.fallaDatosArgos) {
                    const p = esc.fallaDatosArgos;
                    esc.fallaDatosArgos = null;
                    await problema(route, p);
                    return true;
                }
                if (aplicar) {
                    const campos = e.campos ?? ["direccion", "coordenadas", "referencia", "contacto"];
                    if (campos.includes("direccion")) o.direccion = "Colonia El Maestro, lote 12, zona 7";
                    if (campos.includes("contacto")) o.contacto = { nombre: o.contacto.nombre, telefono: "+502 5599 0011" };
                }
                esc.datosArgos.delete(o.id);
                return listo();
            }
            if (metodo === "POST" && sub === "igualar-asignacion") {
                if (!puede("ordenes.igualar_asignacion")) return prohibido(route).then(() => true);
                if (!c.idempotencia) return regla("validacion", "Falta Idempotency-Key");
                const e = cuerpo as Schema<"EntradaIgualarAsignacion">;
                const ticket = c.tickets.find((t) => t.id === o.ticketId);
                if (!ticket) return regla("sin_ticket", "La orden no viene de un ticket");
                if (e.version !== o.version) return conflicto();
                if (e.versionTicket !== ticket.version) return conflicto("El ticket cambió desde que lo leíste");
                if (ticket.asignadoA === o.tecnicoId && ticket.cuadrillaId === o.cuadrillaId) return regla("sin_cambios", "La orden y el ticket ya tienen la misma asignación");
                if (e.desde === "ticket") {
                    if (!puede("ordenes.asignar")) return prohibido(route).then(() => true);
                    if (ticket.asignadoA !== null && !tecnicos.includes(ticket.asignadoA)) {
                        await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "tecnicoId", message: "El usuario no puede ver esta orden" }] });
                        return true;
                    }
                    o.tecnicoId = ticket.asignadoA;
                    o.cuadrillaId = ticket.cuadrillaId;
                    o.version++;
                    evento("asignada", { tecnico_id: o.tecnicoId, cuadrilla_id: o.cuadrillaId });
                } else {
                    if (!puede("tickets.asignar")) return prohibido(route).then(() => true);
                    ticket.asignadoA = o.tecnicoId;
                    ticket.cuadrillaId = o.cuadrillaId;
                    if (ticket.estado === "nuevo") ticket.estado = "abierto";
                    ticket.version++;
                }
                await json(route, { orden: soloOrden(o), ticket } satisfies Schema<"AsignacionTicketOrden">);
                return true;
            }
            if (metodo === "POST" && (sub === "pausar" || sub === "reanudar")) {
                if (!puede(`ordenes.${sub}` as Permiso)) return prohibido(route).then(() => true);
                if (!c.idempotencia) return regla("validacion", "Falta Idempotency-Key");
                const e = (cuerpo ?? {}) as Schema<"EntradaPausar">;
                if (e.version !== o.version) return conflicto();
                const ahora = new Date().toISOString();
                if (sub === "pausar") {
                    if (o.estado === "pausada") return regla("orden_ya_pausada", "La orden ya está pausada", 409);
                    if (o.estado !== "en_camino" && o.estado !== "en_sitio") return regla("transicion_invalida", `No se puede pausar una orden ${o.estado}`);
                    if (e.motivo === "otro" && !e.nota) {
                        await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "nota", message: "Con motivo otro, la nota es obligatoria" }] });
                        return true;
                    }
                    const desde = o.estado;
                    o.pausas = [...(o.pausas ?? []), { id: 9000 + (o.pausas?.length ?? 0), motivo: e.motivo, nota: e.nota ?? null, desdeEstado: desde, inicio: ahora, fin: null, duracionSeg: null, cierre: null, pausadaPor: actual.id, cerradaPor: null }];
                    o.estado = "pausada";
                    o.pausadaDesde = desde;
                    o.pausadaEn = ahora;
                    evento("estado", { motivo: e.motivo, nota: e.nota ?? null }, desde, "pausada", e.nota ?? null);
                } else {
                    if (o.estado !== "pausada") return regla("orden_no_pausada", "La orden no está pausada", 409);
                    const a = o.pausadaDesde ?? "en_camino";
                    cerrarPausa(o, "reanudada", actual.id, ahora);
                    o.estado = a;
                    evento("estado", {}, "pausada", a);
                }
                return listo();
            }
            const fm = /^\/api\/v1\/ordenes\/\d+\/formularios(?:\/([^/]+)\/quitar)?$/.exec(ruta);
            if (metodo === "POST" && fm) {
                if (!puede("ordenes.asignar_formulario")) return prohibido(route).then(() => true);
                if (!c.idempotencia) return regla("validacion", "Falta Idempotency-Key");
                if ((cuerpo as { version?: number }).version !== o.version) return conflicto();
                if (FINALES.includes(o.estado)) return regla("transicion_invalida", `No se pueden cambiar los formularios de una orden ${o.estado}`);
                const formularios = o.formularios ?? [];
                if (fm[1]) {
                    const f = formularios.find((x) => x.id === decodeURIComponent(fm[1] ?? ""));
                    if (!f) return regla("formulario_ya_quitado", "El formulario ya no está en la orden", 409);
                    if (f.origen === "tipo") return regla("formulario_del_tipo", "El formulario del tipo de orden no se quita");
                    if (f.conRespuestas) return regla("formulario_con_respuestas", "El formulario ya tiene respuestas: no se puede quitar");
                    o.formularios = formularios.filter((x) => x.id !== f.id);
                    o.checklist = (o.checklist ?? []).filter((i) => i.formularioId !== f.id);
                    evento("formulario", { accion: "quitado", nombre: f.nombre });
                    return listo();
                }
                const plantillaId = (cuerpo as Schema<"EntradaAgregarFormulario">).plantillaId;
                const pl = opciones.plantilla?.(plantillaId);
                if (!pl) {
                    await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "plantillaId", message: "No existe la plantilla" }] });
                    return true;
                }
                if (!pl.p.activa) return regla("plantilla_inactiva", `La plantilla «${pl.p.nombre}» está desactivada: no se puede agregar`);
                const ya = formularios.find((x) => x.plantillaId === plantillaId);
                if (ya) return regla("formulario_duplicado", `La orden ya tiene «${pl.p.nombre}» (formulario ${ya.id})`, 409);
                const v = pl.versiones.at(-1);
                const id = `f-${o.id}-${plantillaId}`;
                o.formularios = [...formularios, { id, plantillaId, codigo: pl.p.codigo, nombre: pl.p.nombre, versionId: v?.id ?? 0, numeroVersion: v?.numero ?? 1, requiereFirma: pl.p.requiereFirma, origen: "despacho", agregadoPor: actual.id, agregadoEn: new Date().toISOString(), conRespuestas: false }];
                o.checklist = [
                    ...(o.checklist ?? []),
                    ...(v?.items ?? []).map((i) => ({ itemId: i.id, formularioId: id, codigo: i.codigo, etiqueta: i.etiqueta, tipo: i.tipo, obligatorio: i.obligatorio, unidad: i.unidad, posicion: i.posicion, ...(i.opciones ? { opciones: i.opciones } : {}), valor: null, marcadoPor: null, ocurridoEn: null })),
                ];
                if (v) v.formularios++;
                evento("formulario", { accion: "agregado", nombre: pl.p.nombre });
                return listo();
            }
            if (metodo === "POST" && sub && sub in TRANSICIONES) {
                if (!puede(`ordenes.${sub}` as Permiso)) return prohibido(route).then(() => true);
                if (!c.idempotencia) {
                    await problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
                    return true;
                }
                const e = (cuerpo ?? {}) as { version?: number; tecnicoId?: number; cuadrillaId?: number | null; inicio?: string; fin?: string; motivo?: string };
                // El panel nunca manda la cuadrilla: la pone la API (la del técnico destino o la que tenía).
                if ("cuadrillaId" in e) {
                    await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, detail: "El panel no manda cuadrillaId", errors: [{ field: "body.cuadrillaId", message: "No se manda" }] });
                    return true;
                }
                if (e.version !== o.version) {
                    await problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409, detail: "La orden cambió desde que la leíste" });
                    return true;
                }
                if (!TRANSICIONES[sub]?.includes(o.estado)) {
                    await problema(route, { type: "urn:iris:problema:transicion_invalida", title: "Transición inválida", status: 422, detail: `No se puede ${sub} una orden ${o.estado}` });
                    return true;
                }
                if ((sub === "cancelar" || sub === "reabrir" || sub === "reprogramar") && (!e.motivo || e.motivo.length < 3)) {
                    await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.motivo", message: "Obligatorio" }] });
                    return true;
                }
                if (e.tecnicoId !== undefined && !tecnicos.includes(e.tecnicoId)) {
                    await problema(route, { type: "urn:iris:problema:tecnico_fuera_de_empresa", title: "Técnico fuera de la empresa", status: 422, errors: [{ field: "body.tecnicoId", message: "El técnico no opera en esta empresa" }] });
                    return true;
                }
                const rechazo = opciones.validarCita?.(o, e, sub);
                if (rechazo) {
                    await problema(route, rechazo);
                    return true;
                }
                const ahora = new Date().toISOString();
                const antes = o.estado;
                if (sub === "asignar") {
                    o.tecnicoId = e.tecnicoId ?? null;
                    // Sin técnico no queda cita ni hora (PR 1: sin horas fantasma).
                    if (o.tecnicoId === null) {
                        o.estado = "pendiente";
                        o.programadaInicio = null;
                        o.programadaFin = null;
                        delete o.cita;
                    }
                } else if (sub === "programar" || sub === "reprogramar") {
                    if (e.tecnicoId === undefined && o.tecnicoId === null) {
                        await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.tecnicoId", message: "Obligatorio" }] });
                        return true;
                    }
                    if (sub === "reprogramar") cerrarPausa(o, "reprogramada", actual.id, ahora);
                    o.tecnicoId = e.tecnicoId ?? o.tecnicoId;
                    o.programadaInicio = e.inicio ?? null;
                    const dur = TIPOS_ORDEN.find((t) => t.codigo === o.tipo)?.duracionMin ?? 60;
                    o.programadaFin = e.fin ?? (e.inicio ? new Date(Date.parse(e.inicio) + dur * 60_000).toISOString() : null);
                    o.estado = "programada";
                    o.resultado = null;
                    o.motivoFalla = null;
                    if (sub === "reprogramar") o.motivo = e.motivo ?? null;
                    esc.eventos.push({ id: siguienteEvento++, ordenId: o.id, tipo: "programada", de: null, a: null, motivo: e.motivo ?? null, datos: { tecnico_id: o.tecnicoId, inicio: o.programadaInicio, fin: o.programadaFin, reprogramada: sub === "reprogramar" }, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, canal: "panel", ocurridoEn: ahora, creadoEn: ahora });
                } else if (sub === "cancelar") {
                    cerrarPausa(o, "cancelada", actual.id, ahora);
                    o.estado = "cancelada";
                    o.programadaInicio = null;
                    o.programadaFin = null;
                    o.resultado = "cancelada";
                    o.motivo = e.motivo ?? null;
                    o.finalizadaEn = ahora;
                } else if (sub === "reabrir") {
                    o.estado = "pendiente";
                    o.programadaInicio = null;
                    o.programadaFin = null;
                    o.resultado = null;
                    o.motivo = e.motivo ?? null;
                    o.finalizadaEn = null;
                }
                if (antes !== o.estado) {
                    esc.eventos.push({ id: siguienteEvento++, ordenId: o.id, tipo: "estado", de: antes, a: o.estado, motivo: e.motivo ?? null, datos: {}, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, canal: "panel", ocurridoEn: ahora, creadoEn: ahora });
                }
                o.version++;
                o.actualizadoEn = ahora;
                await json(route, soloOrden(o));
                return true;
            }
            return noEncontrado(route).then(() => true);
        }

        if (ruta === "/api/v1/adjuntos" && metodo === "GET") {
            if (!puede("adjuntos.ver")) return prohibido(route).then(() => true);
            const ordenId = Number(query.get("entidadId"));
            if (query.get("entidad") !== "orden" || !visibles.some((o) => o.id === ordenId)) return noEncontrado(route).then(() => true);
            await json(route, { data: esc.adjuntos.filter((a) => a.entidadId === String(ordenId)), nextCursor: null } satisfies Schema<"PaginaAdjunto">);
            return true;
        }
        const deAdjunto = /^\/api\/v1\/adjuntos\/([0-9a-f-]{36})$/.exec(ruta);
        if (deAdjunto && metodo === "GET") {
            if (!puede("adjuntos.ver")) return prohibido(route).then(() => true);
            const a = esc.adjuntos.find((x) => x.id === deAdjunto[1] && visibles.some((o) => String(o.id) === x.entidadId));
            if (!a) return noEncontrado(route).then(() => true);
            if (a.estado !== "completo") {
                await problema(route, { type: "urn:iris:problema:adjunto_incompleto", title: "Adjunto incompleto", status: 409 });
                return true;
            }
            const datos = a.tipo === "firma" ? PNG.firma : a.id.endsWith("1") ? PNG.fotoA : PNG.fotoB;
            await route.fulfill({
                status: 200,
                contentType: a.mime,
                headers: { "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" },
                body: Buffer.from(datos, "base64"),
            });
            return true;
        }

        if (ruta === "/api/v1/integraciones/pendientes" && metodo === "GET") {
            if (!puede("integraciones.ver_pendientes")) return prohibido(route).then(() => true);
            const lista = esc.pendientes
                .filter((p) => esc.ordenes.some((o) => String(o.id) === p.entidadId && o.empresaId === empresaId))
                .filter((p) => !query.get("entidad") || p.entidad === query.get("entidad"))
                .filter((p) => !query.get("entidadId") || p.entidadId === query.get("entidadId"))
                .filter((p) => !query.get("estado") || p.estado === query.get("estado"))
                .filter((p) => query.get("conflicto") !== "true" || p.conflicto !== null)
                .sort((a, b) => b.id - a.id);
            await json(route, pagina(lista, query) satisfies Schema<"PaginaPendiente">);
            return true;
        }
        const reintento = /^\/api\/v1\/integraciones\/pendientes\/(\d+)\/reintentar$/.exec(ruta);
        if (reintento && metodo === "POST") {
            if (!puede("integraciones.reintentar")) return prohibido(route).then(() => true);
            const p = esc.pendientes.find((x) => x.id === Number(reintento[1]));
            if (!p) return noEncontrado(route).then(() => true);
            if (!c.idempotencia) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
                return true;
            }
            if ((cuerpo as { version?: number } | undefined)?.version !== p.version) {
                await problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409, detail: "El pendiente cambió" });
                return true;
            }
            if (!(p.estado === "fallido_negocio" || p.estado === "agotado" || p.estado === "pendiente")) {
                await problema(route, { type: "urn:iris:problema:pendiente_no_reintentable", title: "No se puede reintentar", status: 422, detail: "Está hecho, en curso o bloqueado" });
                return true;
            }
            Object.assign(p, { estado: "pendiente", intentos: 0, proximoIntento: new Date().toISOString(), version: p.version + 1 } satisfies Partial<Schema<"Pendiente">>);
            await json(route, p);
            return true;
        }
        const aMano = /^\/api\/v1\/integraciones\/pendientes\/(\d+)\/resolver-manual$/.exec(ruta);
        if (aMano && metodo === "POST") {
            if (!puede("integraciones.resolver_pendiente")) return prohibido(route).then(() => true);
            const p = esc.pendientes.find((x) => x.id === Number(aMano[1]));
            if (!p) return noEncontrado(route).then(() => true);
            const b = (cuerpo ?? {}) as Partial<Schema<"EntradaResolverManualHTTPBody">>;
            if (!c.idempotencia || !b.motivo?.trim()) {
                await problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.motivo", message: "Obligatorio" }] });
                return true;
            }
            if (b.version !== p.version) {
                await problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409, detail: "El pendiente cambió" });
                return true;
            }
            if (p.estado !== "fallido_negocio") {
                await problema(route, { type: "urn:iris:problema:pendiente_no_resoluble", title: "No se puede resolver a mano", status: 422, detail: "Solo lo rechazado por Argos" });
                return true;
            }
            // Un cargo de un producto del consumo lo espera: hay que decidir qué hacer con él.
            const cargos = esc.pendientes.filter((x) => x.operacion === "cargo" && (x.dependeDe ?? []).includes(p.id) && x.estado !== "hecho" && x.estado !== "resuelto_manual");
            if (p.operacion === "consumo" && cargos.length > 0 && !b.cargo) {
                await problema(route, { type: "urn:iris:problema:decision_cargo_requerida", title: "Falta decidir el cargo", status: 422, detail: "Un cargo de un producto del consumo espera su respuesta: manda cargo = liberar o resolver_tambien" });
                return true;
            }
            const ahora = new Date().toISOString();
            Object.assign(p, { estado: "resuelto_manual", resueltoMotivo: b.motivo.trim(), resueltoPor: c.actual.id, resueltoEn: ahora, version: p.version + 1 } satisfies Partial<Schema<"Pendiente">>);
            for (const cargo of cargos) {
                if (b.cargo === "resolver_tambien") Object.assign(cargo, { estado: "resuelto_manual", resueltoMotivo: b.motivo.trim(), resueltoPor: c.actual.id, resueltoEn: ahora, ultimoError: null, version: cargo.version + 1 });
                else Object.assign(cargo, { estado: "pendiente", ultimoError: null, proximoIntento: ahora, version: cargo.version + 1 });
            }
            // Los demás que esperaban su respuesta quedan rechazados e incompletos.
            for (const d of esc.pendientes.filter((x) => x.operacion !== "cargo" && (x.dependeDe ?? []).includes(p.id) && x.estado === "bloqueado")) {
                Object.assign(d, { estado: "fallido_negocio", datosIncompletos: true, codigoError: "dependencia_resuelta_a_mano", ultimoError: "La acción de la que dependía se resolvió a mano", version: d.version + 1 });
            }
            await json(route, p);
            return true;
        }
        return false;
    }

    return { escenario: esc, manejar };
}
