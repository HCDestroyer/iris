import type { Schema } from "@iris/contratos";
import type { Route } from "@playwright/test";
import { ADJUNTOS_SUBIDOS } from "./api-adjuntos-conv";
import { agentesBandeja11, bandeja11, canalesBandeja11, colasBandeja11, PERMISOS_BANDEJA11, type ColaBase, type NumeroBase, type OpcionesBandeja11 } from "./api-bandeja11";
import { apiAsistente, PERMISO_SUGERENCIAS, type OpcionesAsistente } from "./api-asistente";
import { apiFase3 } from "./api-asistente3";
import { recortarServicio } from "./recorte-servicio";
import { ID_PAUSADA_AL_ENVIAR, ID_RECHAZA_META, PLANTILLAS_CONV } from "./plantillas-conv";
import { PERMISO_CATEGORIZAR } from "../lib/asistente/permisos";
import type { Contadores, Conversacion, Mensaje } from "../lib/conversaciones/tipos";
import type { CuentaBancaria } from "../lib/conversaciones/cuentas";
import { ANDREA, CANAL_AVISOS, CANAL_COBROS, CANAL_SOPORTE, CANAL_VENTAS, CONVERSACIONES, detalle, mensajesDe } from "./datos-conversaciones";

/*
 * Bandeja de conversaciones en la API falsa (e2e/api-falsa.ts), tipada con packages/contratos y
 * fiel a contratos/conversaciones.md: vistas y filtros, `version` (409 `conflicto_version`), tomar
 * (409 `ya_asignada`), ventana de 24 h (422 `fuera_de_ventana`), envío idempotente por `id` y el
 * feed (`/cambios` y `/eventos`, que entrega lo encolado y cierra: el panel reconecta).
 */

type Problema = Schema<"Problema">;
type Permiso = Schema<"Permiso">;
type Evento = Schema<"EventoConversacion">;

const json = (route: Route, cuerpo: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, contentType: "application/problem+json", body: JSON.stringify(p) });
const P = (codigo: string, status: number, title: string, extra: Partial<Problema> = {}): Problema => ({ type: `urn:iris:problema:${codigo}`, title, status, ...extra });

/*
 * Cuentas bancarias de Argos (contrato 0.8.0 §7.8) como las devuelve el servidor de Iris: ya
 * filtradas (activas, de la empresa de la conversación y en quetzales). La de BAM no tiene titular:
 * sirve para registrar una boleta, pero no va en «Enviar cuentas».
 */
export const CUENTAS_BANCARIAS: CuentaBancaria[] = [
    { id: 1, nombre: "Principal", banco: "Banco Industrial", alias: "Principal", numero: "000-123456-7", moneda: "GTQ", titular: "Internet del Norte, S.A.", tipo: "monetaria", seOfrece: true },
    { id: 2, nombre: "Cobros", banco: "Banrural", alias: "Cobros", numero: "3-445-00987-6", moneda: "GTQ", titular: "Internet del Norte, S.A.", tipo: "ahorro", seOfrece: true },
    { id: 3, nombre: "BAM …5678", banco: "BAM", alias: "", numero: "90-1234567-8", moneda: "GTQ", titular: null, tipo: null, seOfrece: false },
];

/** Hash del texto de las cuentas (el servidor usa SHA-256; aquí basta con que sea estable). */
export const hashCuentasFalso = (texto: string) => `h${texto.length}-${[...texto].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

/** El texto fijo de «Enviar cuentas», como lo arma el servidor (conv_enviar_cuentas.go). */
export function textoCuentasFalso(cuentas: readonly CuentaBancaria[]): string | null {
    const van = cuentas.filter((c) => c.seOfrece);
    if (van.length === 0) return null;
    const partes = van.map((c) => `\n• ${c.banco}${c.tipo ? ` · cuenta ${c.tipo}` : ""}\n  No. ${c.numero}\n  A nombre de: ${c.titular ?? ""}\n  Moneda: quetzales (GTQ)\n`);
    return `Cuentas para depositar o transferir:\n${partes.join("")}\nDespués de pagar, envíenos por aquí la foto de la boleta. Deposite solo a estas cuentas.`;
}

export const PERMISOS_CONVERSACIONES: Permiso[] = [
    "conversaciones.ver",
    "conversaciones.supervisar",
    "conversaciones.responder",
    "conversaciones.tomar",
    "conversaciones.asignar",
    "conversaciones.transferir",
    "conversaciones.etiquetar",
    "conversaciones.resolver",
    "conversaciones.asociar",
    "conversaciones.registrar_boleta",
    "conversaciones.registrar_promesa",
    "conversaciones.configurar",
    "canales.configurar",
    "manuales.ver",
    "manuales.editar",
    "manuales.revocar_enlace",
    ...PERMISOS_BANDEJA11,
    PERMISO_SUGERENCIAS,
    PERMISO_CATEGORIZAR,
    "conversaciones.pausar_asistente",
];

export type OpcionesConversaciones = OpcionesBandeja11 & {
    /** `/eventos` responde 503: el panel trabaja con el sondeo. */
    sinFlujo?: boolean;
    /**
     * `/eventos` espera hasta 15 s a que haya un evento antes de cerrar (como un flujo que sigue
     * abierto): lo que se emite llega al instante. Para lo que depende del SSE (las llamadas).
     */
    flujoLargo?: boolean;
    /** Asistente de IA (§16, e2e/api-asistente.ts). */
    asistente?: OpcionesAsistente;
    /** Las cuentas bancarias de Argos de la empresa (por defecto CUENTAS_BANCARIAS). */
    cuentasBancarias?: CuentaBancaria[];
    /**
     * La conversación 43 ubicada en un prospecto por uno de sus números (contrato con Argos §3.6,
     * P2); restringido: el número no es el principal.
     */
    prospecto43?: { restringido: boolean };
    /**
     * La conversación 44 (ventana cerrada) con el cliente confirmado: admite plantillas. Sin esto,
     * como el servidor, la lista trae `bloqueo: cliente_sin_confirmar` y el envío responde 422.
     */
    confirmar44?: boolean;
};

const BASE = "/api/v1/mensajeria";

export function apiConversaciones(actorId: () => number, opciones: OpcionesConversaciones = {}) {
    const conversaciones: Conversacion[] = CONVERSACIONES.map((c) => structuredClone(c));
    if (opciones.confirmar44) {
        const c = conversaciones.find((x) => x.id === 44);
        if (c) c.contacto = { ...c.contacto, verificado: true };
    }
    /** Como el servidor (`bloqueoPlantillas`): fuera de la ventana, un cliente sin confirmar no recibe plantillas. */
    const bloqueoPlantillas = (c: Conversacion) =>
        !c.ventana.abierta && c.contacto.tipo === "cliente" && !c.contacto.verificado
            ? { codigo: "cliente_sin_confirmar" as const, texto: "Pasaron más de 24 horas y el cliente de esta conversación no está confirmado: un supervisor debe confirmarlo para mandarle plantillas." }
            : undefined;
    if (opciones.prospecto43) {
        const c = conversaciones.find((x) => x.id === 43);
        if (c) c.contacto = { ...c.contacto, tipo: "prospecto", prospectoId: 912, prospectoRestringido: opciones.prospecto43.restringido };
    }
    const cuentasBancarias = opciones.cuentasBancarias ?? CUENTAS_BANCARIAS;
    /** Ids de los mensajes mandados con «Enviar cuentas». */
    const enviadosCuentas: string[] = [];
    const mensajes = new Map<number, Mensaje[]>(conversaciones.map((c) => [c.id, mensajesDe(c.id)]));
    const eventos: Evento[] = [];
    let cursor = 100;
    let seq = 1000;
    /**
     * `seq` del mensaje que entra: siempre después de lo que ya hay en la conversación. Los datos de
     * prueba numeran con un contador del proceso (`datos-conversaciones.ts`), que crece con cada
     * prueba del mismo worker: un número fijo acababa quedando por debajo y el mensaje nuevo salía
     * en medio del hilo.
     */
    const siguienteSeq = (id: number) => Math.max(seq, ...(mensajes.get(id) ?? []).map((m) => m.seq)) + 1;
    let flujosEnEspera = 0;
    const enviados: { ruta: string; cuerpo: unknown; idempotencia: string | undefined }[] = [];

    const colasBase: ColaBase[] = [
        { id: 2, empresaId: 1, nombre: "Soporte", descripcion: "", slaRespuestaMin: 10, slaPorVencerMin: null, horarioId: null, miembros: [ANDREA, { id: 9, nombre: "Rosa Sánchez" }], activa: true, version: 1 },
        { id: 3, empresaId: 1, nombre: "Caja", descripcion: "", slaRespuestaMin: 30, slaPorVencerMin: null, horarioId: null, miembros: [ANDREA], activa: true, version: 1 },
        { id: 4, empresaId: 1, nombre: "Ventas", descripcion: "", slaRespuestaMin: 60, slaPorVencerMin: null, horarioId: null, miembros: [], activa: true, version: 1 },
    ];
    const etiquetas: Schema<"EtiquetaConversacion">[] = [
        { id: 3, nombre: "Sin servicio", color: "peligro", activa: true, version: 1 },
        { id: 5, nombre: "Empresarial", color: "info", activa: true, version: 1 },
        { id: 6, nombre: "Falla masiva", color: "alerta", activa: true, version: 1 },
    ];
    // Fase 1.1: con disponibilidad, conversaciones abiertas y colas que supervisa (§14.1, §14.5).
    const agentes = agentesBandeja11();
    const colas = colasBandeja11(colasBase, agentes);
    const respuestas: Schema<"RespuestaRapida">[] = [
        { id: 1, colaId: null, atajo: "/visita", titulo: "Visita hoy 13:30–15:00", texto: "Hola {{nombre}}, te enviamos un técnico hoy entre 13:30 y 15:00.", activa: true, version: 1 },
        { id: 2, colaId: 2, atajo: "/reinicio", titulo: "Pedir reinicio del módem", texto: "¿Puedes apagar el módem 30 segundos y volver a encenderlo?", activa: true, version: 1 },
        { id: 3, colaId: 2, atajo: "/falla", titulo: "Falla en la zona", texto: "Hay una falla en tu zona y ya la estamos atendiendo.", activa: true, version: 1 },
    ];
    const horarios: Schema<"Horario">[] = [
        {
            id: 1,
            nombre: "Soporte · extendido",
            zona: "America/Guatemala",
            version: 3,
            franjas: [{ dias: [1, 2, 3, 4, 5, 6, 7], inicio: "06:00", fin: "22:00", perfil: null }],
            feriados: [{ fecha: "2026-12-25", nombre: "Navidad", franjas: [] }],
            empresaId: 1,
            activo: true,
        },
        {
            id: 2,
            nombre: "Caja",
            zona: "America/Guatemala",
            version: 1,
            franjas: [
                { dias: [1, 2, 3, 4, 5], inicio: "08:00", fin: "17:00", perfil: null },
                { dias: [6], inicio: "08:00", fin: "12:00", perfil: null },
            ],
            feriados: [],
            empresaId: 1,
            activo: true,
        },
    ];
    const canalesBase: NumeroBase[] = [CANAL_AVISOS, CANAL_SOPORTE, CANAL_COBROS, CANAL_VENTAS].map((c) => ({
        ...c,
        avisosEmpresa: c.id === 2,
        colaId: c.id === 4 ? 3 : c.id === 5 ? 4 : 2,
        activo: true,
        version: 1,
        horarioId: c.id === 4 ? 2 : 1,
        fueraDeHorario: {
            responder: true,
            mensaje: "Gracias por escribir. Atendemos de 6:00 a 22:00; te respondemos al abrir.",
            guardia: { activa: c.id === 3, usuarioId: c.id === 3 ? 12 : null, etiquetaIds: c.id === 3 ? [5] : [], fallaMasiva: c.id === 3 },
            asistente: { activo: false },
        },
    }));
    const canales = canalesBandeja11(canalesBase);
    const manuales: Schema<"Manual">[] = [
        {
            id: 1,
            titulo: "Sin servicio en fibra: diagnóstico",
            resumen: "Revisar luces de la ONU, falla en la zona, potencia y reinicio guiado antes de agendar visita.",
            cuerpo: "## Pasos\n\n1. Revisa si hay **falla en la zona**.\n2. Pide la luz PON y LOS.\n3. Si LOS está roja, agenda visita.\n\n<b>no es HTML</b>",
            etiquetas: ["sin servicio"],
            equipo: "",
            visibilidad: "interna",
            activo: true,
            version: 1,
            actualizadoEn: "2026-10-20T15:00:00Z",
        },
        {
            id: 2,
            titulo: "Reiniciar la ONU ZTE F670L",
            resumen: "Guía con fotos para el cliente: apagar 30 segundos, revisar la luz PON y volver a probar.",
            cuerpo: "Apaga el equipo **30 segundos** y vuelve a encenderlo. [Video](https://iris.test/video)",
            etiquetas: ["onu", "reinicio"],
            equipo: "ZTE F670L",
            visibilidad: "cliente",
            activo: true,
            version: 1,
            actualizadoEn: "2026-10-20T15:00:00Z",
        },
    ];
    const configurados: unknown[] = [];
    const consentimientos: unknown[] = [];
    const enlaces: Schema<"EnlaceManual">[] = [];
    /** Conversación de cada enlace enviado. */
    const enlaceDe = new Map<number, number>();
    /** Un manual como lo listan la búsqueda y las sugerencias (sin cuerpo). */
    const resumenManual = (m: Schema<"Manual">): Schema<"ManualResumen"> => ({
        id: m.id,
        titulo: m.titulo,
        resumen: m.resumen,
        etiquetas: m.etiquetas,
        equipo: m.equipo,
        visibilidad: m.visibilidad,
        activo: m.activo,
        rango: 1,
    });

    /** Como el servidor: `mensaje_*` trae el mensaje y luego `conversacion_actualizada` la conversación. */
    function emitir(tipo: Evento["tipo"], c: Conversacion, m?: Mensaje) {
        const base = { conversacionId: c.id, ocurridoEn: new Date().toISOString(), noLeidos: c.noLeidos };
        if (m) {
            cursor += 1;
            eventos.push({ id: String(cursor), tipo, ...base, mensaje: m });
        }
        cursor += 1;
        eventos.push({ id: String(cursor), tipo: "conversacion_actualizada", ...base, conversacion: structuredClone(c) });
    }

    /** Un evento cualquiera del feed (las llamadas de voz, e2e/api-voz.ts). */
    function emitirEvento(evento: Omit<Evento, "id" | "ocurridoEn" | "noLeidos">) {
        cursor += 1;
        const c = conversaciones.find((x) => x.id === evento.conversacionId);
        eventos.push({ id: String(cursor), ocurridoEn: new Date().toISOString(), noLeidos: c?.noLeidos ?? 0, ...evento });
    }

    const fase3 = apiFase3({ conversaciones, mensajes, enviados }, opciones.asistente?.fase3);
    const asistente = apiAsistente(
        {
            conversaciones,
            enviados,
            emitir: (sug) => {
                cursor += 1;
                const c = conversaciones.find((x) => x.id === sug.conversacionId);
                eventos.push({ id: String(cursor), tipo: "sugerencia", conversacionId: sug.conversacionId, ocurridoEn: new Date().toISOString(), noLeidos: c?.noLeidos ?? 0, sugerencia: sug });
            },
        },
        opciones.asistente,
        fase3,
    );
    const b11 = bandeja11({ actorId, conversaciones, mensajes, agentes, colas, canales, emitir, enviados }, opciones);

    function filtrar(q: URLSearchParams): Conversacion[] {
        const yo = actorId();
        const vista = q.get("vista") ?? "todas";
        const estado = q.get("estado") ?? "activas";
        const texto = (q.get("q") ?? "").toLowerCase();
        return conversaciones
            .filter((c) => (vista === "mias" ? c.asignado?.id === yo : vista === "sin_asignar" ? !c.asignado : true))
            .filter((c) => (estado === "activas" ? c.estado !== "resuelta" : c.estado === estado))
            .filter((c) => !q.get("canalId") || c.canal.id === Number(q.get("canalId")))
            .filter((c) => !q.get("colaId") || c.cola?.id === Number(q.get("colaId")))
            .filter((c) => !q.get("etiquetaId") || (c.etiquetas ?? []).some((e) => e.id === Number(q.get("etiquetaId"))))
            .filter((c) => !q.get("categoriaId") || c.categoria?.id === Number(q.get("categoriaId")))
            .filter((c) => !q.get("sla") || c.sla.estado === q.get("sla"))
            .filter((c) => !texto || c.titulo.toLowerCase().includes(texto) || c.numero.includes(texto.replace(/\D/g, "") || "x"))
            .sort((a, b) => Date.parse(b.ultimaActividad) - Date.parse(a.ultimaActividad));
    }

    function contadores(): Contadores {
        const yo = actorId();
        const activas = conversaciones.filter((c) => c.estado !== "resuelta");
        const grupo = (clave: (c: Conversacion) => number[]) => {
            const m = new Map<number, number>();
            for (const c of activas) for (const id of clave(c)) m.set(id, (m.get(id) ?? 0) + 1);
            return [...m].map(([id, total]) => ({ id, total }));
        };
        return {
            mias: activas.filter((c) => c.asignado?.id === yo).length,
            sinAsignar: activas.filter((c) => !c.asignado).length,
            todas: activas.length,
            noLeidosMias: activas.filter((c) => c.asignado?.id === yo).reduce((n, c) => n + c.noLeidos, 0),
            porVencer: activas.filter((c) => c.sla.estado === "por_vencer").length,
            vencidas: activas.filter((c) => c.sla.estado === "vencido").length,
            porEstado: { abierta: activas.filter((c) => c.estado === "abierta").length, esperando_cliente: activas.filter((c) => c.estado === "esperando_cliente").length },
            porCanal: grupo((c) => [c.canal.id]),
            porCola: grupo((c) => (c.cola ? [c.cola.id] : [])),
            porEtiqueta: grupo((c) => (c.etiquetas ?? []).map((e) => e.id)),
            porCategoria: fase3.porCategoria(activas),
        };
    }

    /** Agrega un mensaje del cliente (como el webhook de Meta) y lo publica en el feed. */
    function mensajeDelCliente(id: number, texto: string) {
        const c = conversaciones.find((x) => x.id === id);
        if (!c) return;
        seq = siguienteSeq(id);
        const m: Mensaje = {
            id: `0193b000-0000-7000-8000-${String(seq).padStart(12, "0")}`,
            conversacionId: id,
            seq,
            direccion: "entrante",
            tipo: "texto",
            texto,
            estadoEntrega: null,
            motivoFalla: null,
            menciones: [],
            creadoEn: new Date().toISOString(),
            enviadoEn: null,
            entregadoEn: null,
            leidoEn: null,
            automatico: null,
            autorTipo: "cliente",
        };
        mensajes.get(id)?.push(m);
        c.version += 1;
        c.noLeidos += 1;
        c.estado = "abierta";
        c.ultimoMensaje = { direccion: "entrante", tipo: "texto", texto, evento: null, creadoEn: m.creadoEn, automatico: null };
        c.ultimaActividad = m.creadoEn;
        emitir("mensaje_nuevo", c, m);
        asistente.alMensajeCliente(id);
    }

    async function manejar(x: { route: Route; metodo: string; ruta: string; query: URLSearchParams; cuerpo: unknown; idempotencia: string | undefined; puede: (p: Permiso) => boolean }): Promise<boolean> {
        const { route, metodo, ruta, query, idempotencia, puede } = x;
        const cuerpo = (x.cuerpo ?? {}) as Record<string, unknown>;
        const prohibido = () => problema(route, P("permiso_denegado", 403, "Sin permiso"));
        if (await b11.manejar({ ...x, cuerpo })) return true;
        if (await asistente.manejar({ ...x, cuerpo })) return true;
        if (await administrar(x.route, metodo, ruta, query, cuerpo, puede)) return true;
        if (!ruta.startsWith(`${BASE}/conversaciones`) && !ruta.startsWith(`${BASE}/contactos-iris/`) && ![`${BASE}/colas`, `${BASE}/etiquetas`, `${BASE}/respuestas-rapidas`].includes(ruta)) return false;
        if (!puede("conversaciones.ver")) return (await prohibido(), true);

        if (metodo === "GET") {
            if (ruta === `${BASE}/colas`) return (await json(route, { data: colas, nextCursor: null }), true);
            if (ruta === `${BASE}/etiquetas`) return (await json(route, { data: etiquetas, nextCursor: null }), true);
            if (ruta === `${BASE}/respuestas-rapidas`) return (await json(route, { data: query.get("incluirInactivas") ? respuestas : respuestas.filter((r) => r.activa), nextCursor: null }), true);
            if (ruta === `${BASE}/conversaciones/cuentas-bancarias`) return (await json(route, { data: cuentasBancarias, nextCursor: null, sincronizadoEn: new Date().toISOString() }), true);
            if (ruta === `${BASE}/conversaciones/bancos`) return (await json(route, { data: [{ id: 1, nombre: "Banrural" }], nextCursor: null }), true);
            if (ruta === `${BASE}/conversaciones`) return (await json(route, { data: filtrar(query), nextCursor: null }), true);
            if (ruta === `${BASE}/conversaciones/contadores`) return (await json(route, contadores()), true);
            if (ruta === `${BASE}/conversaciones/canales`) return (await json(route, { data: canales, nextCursor: null }), true);
            if (ruta === `${BASE}/conversaciones/agentes`) return (await json(route, { data: agentes, nextCursor: null }), true);
            if (ruta === `${BASE}/conversaciones/cambios`) {
                const desde = Number(query.get("cursor") ?? cursor);
                const data = query.get("cursor") ? eventos.filter((e) => Number(e.id) > desde) : [];
                return (await json(route, { data, nextCursor: String(data.at(-1)?.id ?? (query.get("cursor") ? desde : cursor)), hayMas: false }), true);
            }
            if (ruta === `${BASE}/conversaciones/eventos`) {
                if (opciones.sinFlujo) return (await problema(route, P("flujos_agotados", 503, "Sin flujos")), true);
                const desde = Number((await route.request().headerValue("last-event-id")) ?? cursor);
                let pendientes = eventos.filter((e) => Number(e.id) > desde);
                flujosEnEspera += 1;
                if (pendientes.length === 0) {
                    // Espera breve (como un latido) y cierra: el panel reconecta con su cursor.
                    const hasta = Date.now() + (opciones.flujoLargo ? 15_000 : 400);
                    while (pendientes.length === 0 && Date.now() < hasta) {
                        await new Promise((r) => setTimeout(r, opciones.flujoLargo ? 40 : 400));
                        pendientes = eventos.filter((e) => Number(e.id) > desde);
                    }
                }
                flujosEnEspera -= 1;
                const cuerpoSSE = pendientes.map((e) => `id: ${e.id}\nevent: ${e.tipo}\ndata: ${JSON.stringify(e)}\n\n`).join("") || ": latido\n\n";
                // La página pudo irse mientras se esperaba.
                await route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }, body: cuerpoSSE }).catch(() => undefined);
                return true;
            }
        }

        const cons = /^\/api\/v1\/mensajeria\/contactos-iris\/(\d+)\/consentimiento$/.exec(ruta);
        if (cons && metodo === "POST") {
            enviados.push({ ruta, cuerpo, idempotencia });
            if (cuerpo.estado === "acepta" && !puede("conversaciones.supervisar")) return (await problema(route, P("permiso_denegado", 403, "Sin permiso")), true);
            const motivo = typeof cuerpo.motivo === "string" ? cuerpo.motivo : "";
            // El contacto 77 se dio de baja él mismo: volver a permitirlo exige motivo.
            if (cuerpo.estado === "acepta" && Number(cons[1]) === 77 && motivo.length < 5) {
                return (await problema(route, P("baja_del_cliente", 422, "La baja la pidió el cliente")), true);
            }
            consentimientos.push(cuerpo);
            return (await json(route, { estado: cuerpo.estado, ocurridoEn: new Date().toISOString(), telefono: "+50255550077" }), true);
        }

        const m = /^\/api\/v1\/mensajeria\/conversaciones\/(\d+)(?:\/(.+))?$/.exec(ruta);
        if (!m) return false;
        const c = conversaciones.find((v) => v.id === Number(m[1]));
        if (!c) return (await problema(route, P("no_encontrado", 404, "No existe")), true);
        const accion = m[2];

        if (metodo === "GET") {
            if (!accion) {
                // Como el servidor (§2.4): los servicios del cliente sin lo que el rol no puede ver.
                const d = detalle(c);
                const r = d.clienteResumen;
                return (await json(route, r ? { ...d, clienteResumen: { ...r, servicios: r.servicios.map((s) => recortarServicio(s, puede)) } } : d), true);
            }
            if (accion === "mensajes") return (await json(route, { data: mensajes.get(c.id) ?? [], nextCursor: null }), true);
            if (accion === "texto-cuentas") {
                if (!puede("conversaciones.responder")) return (await prohibido(), true);
                const texto = textoCuentasFalso(cuentasBancarias);
                const t: Schema<"TextoCuentasConv"> = {
                    texto,
                    hash: texto ? hashCuentasFalso(texto) : null,
                    sinLugar: 0,
                    cuentas: cuentasBancarias.filter((k) => k.seOfrece).length,
                    sinTitular: cuentasBancarias.filter((k) => !k.seOfrece).length,
                    sincronizadoEn: new Date().toISOString(),
                };
                return (await json(route, t), true);
            }
            if (accion === "plantillas") {
                const bloqueo = bloqueoPlantillas(c);
                return (await json(route, { data: PLANTILLAS_CONV, nextCursor: null, ...(bloqueo ? { bloqueo } : {}) }), true);
            }
            if (accion === "manuales-sugeridos") {
                const sugerido = (m: Schema<"Manual">, tipo: string, detalle: string) => ({ ...resumenManual(m), motivos: [{ tipo, detalle }] });
                const [uno, dos] = manuales;
                return (await json(route, { data: uno && dos ? [sugerido(uno, "etiqueta", "sin servicio"), sugerido(dos, "equipo", "ZTE F670L")] : [], nextCursor: null }), true);
            }
            if (accion === "manual-enlaces") {
                return (await json(route, { data: enlaces.filter((e) => enlaceDe.get(e.id) === c.id), nextCursor: null }), true);
            }
            if (accion === "coincidencias") {
                return (
                    await json(route, {
                        clientes: [
                            { clienteId: 5101, nombre: "Luis Herrera", codigo: "C-5101", coincideEn: ["movil"], origen: "argos" },
                            { clienteId: 5102, nombre: "Lucía Herrera", codigo: "C-5102", coincideEn: ["contacto_servicio"], origen: "argos" },
                        ],
                        contactosIris: [],
                        // §3.6 (P2): el prospecto donde es el principal y otro donde es un número adicional.
                        prospectos: [
                            { prospectoId: 911, numero: "PR-000911", nombre: "Luis Herrera", estado: "nuevo", principal: true },
                            { prospectoId: 912, numero: "PR-000912", nombre: "Marta López", estado: "contactado", principal: false },
                        ],
                        argosConsultado: true,
                    }),
                    true
                );
            }
            return false;
        }

        if (metodo !== "POST") return false;
        enviados.push({ ruta, cuerpo, idempotencia });
        const version = cuerpo.version as number | undefined;
        const conflicto = () => problema(route, P("conflicto_version", 409, "Alguien más cambió la conversación"));
        const yo = actorId();
        const responder = async (cambio: () => void) => {
            if (version !== undefined && version !== c.version) return (await conflicto(), true);
            cambio();
            c.version += 1;
            emitir("conversacion_actualizada", c);
            return (await json(route, c), true);
        };
        switch (accion) {
            // §17.11: pausar y reanudar el asistente en esta conversación. Devuelven el detalle.
            case "asistente/pausar":
            case "asistente/reanudar": {
                if (!puede("conversaciones.pausar_asistente")) return (await prohibido(), true);
                if (c.estado === "resuelta") return (await problema(route, P("conversacion_resuelta", 422, "La conversación está resuelta")), true);
                return responder(() => {
                    const a = agentes.find((v) => v.id === yo);
                    c.atencionAsistente =
                        accion === "asistente/pausar"
                            ? { atiende: false, motivo: "pausado", reanudable: true, pausa: { en: new Date().toISOString(), motivo: (cuerpo.motivo as "manual" | undefined) ?? "manual", por: { id: yo, nombre: a?.nombre ?? "Yo" } } }
                            : // §17.11: con una persona asignada el asistente no vuelve a atender; se queda apartado.
                              c.asignado
                              ? { atiende: false, motivo: "persona_asignada", reanudable: false }
                              : { atiende: true, motivo: null, reanudable: false };
                    // Al pausar una persona, la bandeja deja de decir que el asistente contestó.
                    if (accion === "asistente/pausar") delete (c as { actividadAsistente?: unknown }).actividadAsistente;
                });
            }
            case "tomar":
                if (!puede("conversaciones.tomar")) return (await prohibido(), true);
                if (c.asignado && c.asignado.id !== yo) return (await problema(route, P("ya_asignada", 409, "Ya está asignada", { detail: `La tiene ${c.asignado.nombre}` })), true);
                return responder(() => {
                    const a = agentes.find((v) => v.id === yo);
                    c.asignado = { id: yo, nombre: a?.nombre ?? "Yo" };
                    // Fase 3: al tomarla una persona, el asistente se detiene.
                    if (c.asistente) c.asistente = { ...c.asistente, estado: "detenido" };
                });
            case "asignar": {
                if (!puede("conversaciones.asignar")) return (await prohibido(), true);
                const id = cuerpo.usuarioId as number | null;
                return responder(() => {
                    const a = agentes.find((v) => v.id === id);
                    if (id === null || !a) delete c.asignado;
                    else c.asignado = { id: a.id, nombre: a.nombre };
                    // §17.11: el asistente se aparta mientras la tiene una persona; al soltarla no
                    // vuelve solo (queda «nadie la atiende» hasta que alguien lo reanude).
                    if (c.atencionAsistente?.motivo === "persona_asignada" && !c.asignado) c.atencionAsistente = { atiende: false, motivo: "persona_presente", reanudable: true };
                    else if (c.atencionAsistente?.atiende && c.asignado) c.atencionAsistente = { atiende: false, motivo: "persona_asignada", reanudable: false };
                });
            }
            case "transferir": {
                const cola = colas.find((x) => x.id === cuerpo.colaId);
                return responder(() => {
                    if (cola) c.cola = { id: cola.id, nombre: cola.nombre };
                    else delete c.cola;
                    if (!cuerpo.conservarAsignacion) delete c.asignado;
                });
            }
            case "categorizar": {
                if (!puede(PERMISO_CATEGORIZAR)) return (await prohibido(), true);
                if (version !== undefined && version !== c.version) return (await conflicto(), true);
                const p = fase3.categorizar(c, cuerpo);
                if (p) return (await problema(route, p), true);
                c.version += 1;
                emitir("conversacion_actualizada", c);
                // Como el servidor (§17.3): devuelve el detalle.
                return (await json(route, detalle(c)), true);
            }
            case "etiquetar":
                return responder(() => (c.etiquetas = etiquetas.filter((e) => (cuerpo.etiquetaIds as number[]).includes(e.id)).map(({ id, nombre, color }) => ({ id, nombre, color }))));
            case "resolver":
                return responder(() => (c.estado = "resuelta"));
            case "reabrir":
                return responder(() => (c.estado = "abierta"));
            case "desasociar":
                return responder(() => (c.contacto = { tipo: "desconocido", clienteId: null, servicioId: null, contactoIrisId: null, prospectoId: null, asociacion: null, verificado: false }));
            case "asociar-cliente":
                return responder(() => {
                    c.contacto = { tipo: "cliente", clienteId: cuerpo.clienteId as number, servicioId: (cuerpo.servicioId as number | undefined) ?? null, contactoIrisId: null, prospectoId: null, asociacion: "manual", verificado: cuerpo.clienteId === 5101 };
                    c.titulo = cuerpo.clienteId === 5101 ? "Luis Herrera" : "Lucía Herrera";
                });
            case "contacto-iris":
                return responder(() => {
                    c.contacto = { tipo: "contacto_iris", clienteId: null, servicioId: null, contactoIrisId: 77, prospectoId: null, asociacion: "manual", verificado: false };
                    c.titulo = String(cuerpo.nombre);
                });
            case "confirmar-cliente":
                if (!puede("conversaciones.supervisar")) return (await prohibido(), true);
                // §17.8.2: sube a `fuerte` solo en una conversación abierta (resuelta: 200, sin `fuerte`).
                return responder(
                    () =>
                        (c.contacto = {
                            ...c.contacto,
                            verificado: true,
                            ...("verificacion" in c.contacto ? { verificacion: c.estado === "resuelta" ? (c.contacto.verificacion ?? "numero") : ("fuerte" as const) } : {}),
                        }),
                );
            case "leer":
                c.noLeidos = 0;
                return (await json(route, { conversacionId: c.id, noLeidos: 0 }), true);
            case "enviar-manual": {
                const manual = manuales.find((v) => v.id === cuerpo.manualId);
                if (manual?.visibilidad !== "cliente") return (await problema(route, P("manual_interno", 422, "Es un manual interno")), true);
                enlaceDe.set(enlaces.length + 1, c.id);
                enlaces.push({ id: enlaces.length + 1, manualId: manual.id, titulo: manual.titulo, enviadoPor: { id: yo, nombre: "Ana López" }, venceEn: "2026-11-27T16:45:00Z", revocadoEn: null, creadoEn: new Date().toISOString() });
                return (await json(route, { id: cuerpo.id }, 201), true);
            }
            case "crear-ticket":
                return (await json(route, { vinculo: { tipo: "ticket", id: "4900", referencia: "TK-004900", creadoEn: new Date().toISOString() }, conversacion: detalle(c) }, 201), true);
            case "crear-orden":
                return (await json(route, { vinculo: { tipo: "orden", id: "7300", referencia: "OT-007300", creadoEn: new Date().toISOString() }, conversacion: detalle(c) }, 201), true);
            case "mensajes":
            case "notas": {
                if (!puede("conversaciones.responder")) return (await prohibido(), true);
                const id = String(cuerpo.id);
                const previo = mensajes.get(c.id)?.find((x) => x.id === id);
                if (previo) return (await json(route, previo), true);
                if (accion === "mensajes" && !cuerpo.plantilla && !c.ventana.abierta) return (await problema(route, P("fuera_de_ventana", 422, "La ventana de 24 h está cerrada")), true);
                // Plantilla (como el servidor): de la lista, disponible y con cada dato escrito; si no, 422 con la causa.
                const pedida = cuerpo.plantilla as Schema<"PlantillaMensaje"> | undefined;
                const elegida = pedida ? PLANTILLAS_CONV.find((p) => (pedida.plantillaId ? p.plantillaId === pedida.plantillaId : p.codigo === pedida.codigo)) : undefined;
                if (pedida) {
                    if (!elegida) return (await problema(route, P("plantilla_no_aprobada", 422, "No se puede", { detail: "La plantilla no es de la cuenta de WhatsApp de este número" })), true);
                    const bloqueo = bloqueoPlantillas(c);
                    if (bloqueo) return (await problema(route, P(bloqueo.codigo, 422, "No se puede", { detail: "El número no coincide con un teléfono del cliente en Argos: un supervisor debe confirmar la asociación" })), true);
                    // Meta la pausó entre la lista y el envío: el servidor lo dice con la causa.
                    if (elegida.plantillaId === ID_PAUSADA_AL_ENVIAR) {
                        return (await problema(route, P("plantilla_no_disponible", 422, "No se puede usar esta plantilla", { detail: `«${elegida.etiqueta}»: Pausada por calidad: Meta la reactiva a las 15:00 (03/12)` })), true);
                    }
                    if (!elegida.disponible) return (await problema(route, P("plantilla_no_disponible", 422, "No se puede usar esta plantilla", { detail: `«${elegida.etiqueta}»: ${elegida.motivoTexto ?? ""}` })), true);
                    const faltan = elegida.variables.filter((v) => !v.automatica && !(pedida.variables[v.nombre] ?? "").trim());
                    if (faltan.length > 0) {
                        const errors = faltan.map((v) => ({ field: `plantilla.variables.${v.nombre}`, message: `Escribe «${v.etiqueta}»`, rule: "requerida" }));
                        return (await problema(route, P("validacion", 422, "Revisa los datos de la plantilla", { detail: errors.map((x) => x.message).join(". "), errors })), true);
                    }
                    cuerpo.texto = elegida.vistaPrevia.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, n: string) => pedida.variables[n] ?? "");
                }
                if (accion === "mensajes") {
                    const p = asistente.alResponder(c.id, cuerpo.sugerenciaId);
                    if (p) return (await problema(route, p), true);
                }
                // «Enviar cuentas» (§7.8): el texto lo arma el servidor; va solo.
                if (accion === "mensajes" && cuerpo.cuentas === true) {
                    if (cuerpo.texto || cuerpo.plantilla || cuerpo.adjuntoId) return (await problema(route, P("validacion", 422, "Datos inválidos", { errors: [{ field: "cuentas", message: "El texto de las cuentas va solo", rule: "exclusivo" }] })), true);
                    const texto = textoCuentasFalso(cuentasBancarias);
                    if (!texto) return (await problema(route, P("sin_cuentas_para_enviar", 422, "No se puede")), true);
                    if (cuerpo.cuentasHash !== hashCuentasFalso(texto)) return (await problema(route, P("cuentas_cambiaron", 409, "Las cuentas cambiaron")), true);
                    cuerpo.texto = texto;
                    enviadosCuentas.push(id);
                }
                // §8: el adjunto tiene que estar completo y ser de esta conversación (422 `adjunto_no_listo`).
                const subido = typeof cuerpo.adjuntoId === "string" ? ADJUNTOS_SUBIDOS.get(cuerpo.adjuntoId) : undefined;
                if (accion === "mensajes" && cuerpo.adjuntoId !== undefined && (!subido || subido.recibido !== subido.tamano || subido.entidadId !== String(c.id))) {
                    return (await problema(route, P("adjunto_no_listo", 422, "El adjunto no está listo")), true);
                }
                seq = siguienteSeq(c.id);
                const nuevo: Mensaje = {
                    id,
                    conversacionId: c.id,
                    seq,
                    direccion: accion === "notas" ? "nota" : "saliente",
                    ...(subido ? { adjunto: { id: String(cuerpo.adjuntoId), estado: "completo" as const, mime: subido.mime, tamano: subido.tamano, urlDescarga: `/api/v1/adjuntos/${String(cuerpo.adjuntoId)}` } } : {}),
                    tipo: cuerpo.plantilla ? "plantilla" : subido ? (subido.mime === "application/pdf" ? "documento" : "imagen") : "texto",
                    texto: (cuerpo.texto as string | undefined) ?? null,
                    autor: { id: yo, nombre: agentes.find((a) => a.id === yo)?.nombre ?? "Yo" },
                    estadoEntrega: accion === "notas" ? null : "en_cola",
                    motivoFalla: null,
                    menciones: ((cuerpo.menciones as number[] | undefined) ?? []).map((u) => ({ id: u, nombre: agentes.find((a) => a.id === u)?.nombre ?? "" })),
                    creadoEn: new Date().toISOString(),
                    enviadoEn: null,
                    entregadoEn: null,
                    leidoEn: null,
                    automatico: null,
                    autorTipo: "persona",
                    ...(pedida && elegida ? { plantilla: { ...pedida, codigo: elegida.plantillaId !== null ? elegida.nombre : elegida.codigo } } : {}),
                };
                mensajes.get(c.id)?.push(nuevo);
                if (elegida?.plantillaId === ID_RECHAZA_META) {
                    // Meta la rechaza después (132000): el mensaje queda fallido con la causa traducida.
                    setTimeout(() => {
                        nuevo.estadoEntrega = "fallido";
                        nuevo.motivoFalla = "rechazado_por_canal";
                        nuevo.causaFalla = {
                            texto: "Meta rechazó la plantilla: la cantidad de datos no coincide con la plantilla aprobada.",
                            accion: "Un administrador debe sincronizar las plantillas con Meta (Plantillas de WhatsApp); luego vuelve a enviarla.",
                            numero: false,
                        };
                        emitir("mensaje_actualizado", c, structuredClone(nuevo));
                    }, 300);
                }
                if (accion === "mensajes") {
                    c.estado = "esperando_cliente";
                    c.ultimoMensaje = { direccion: "saliente", tipo: nuevo.tipo, texto: nuevo.texto, evento: null, creadoEn: nuevo.creadoEn, automatico: null };
                    c.ultimaActividad = nuevo.creadoEn;
                    c.version += 1;
                }
                emitir("mensaje_nuevo", c, nuevo);
                return (await json(route, nuevo, 201), true);
            }
            default:
                return false;
        }
    }

    /** Administración: horarios, manuales, configurar números y respuestas rápidas. */
    async function administrar(route: Route, metodo: string, ruta: string, query: URLSearchParams, cuerpo: Record<string, unknown>, puede: (p: Permiso) => boolean): Promise<boolean> {
        const prohibido = async () => (await problema(route, P("permiso_denegado", 403, "Sin permiso")), true);
        const noExiste = async () => (await problema(route, P("no_encontrado", 404, "No existe")), true);
        const conflicto = async () => (await problema(route, P("conflicto_version", 409, "Cambió")), true);
        // Textos con números de cuenta escritos a mano (§10.3 del contrato con Argos, filas 12 a 14).
        if (metodo === "GET" && ruta === `${BASE}/revision-cuentas`) {
            if (!puede("canales.configurar")) return prohibido();
            const parece = (t: string) => /(cuenta|dep[oó]sit|banco)/i.test(t) && /\d[\d\- ]{5,}\d/.test(t);
            const data: Schema<"TextoConCuenta">[] = [
                ...respuestas.filter((r) => r.activa && parece(r.texto)).map((r) => ({ tipo: "respuesta_rapida" as const, id: r.id, titulo: r.atajo, motivo: "parece_cuenta" as const })),
                ...manuales.filter((m) => m.activo && parece(m.cuerpo)).map((m) => ({ tipo: "manual" as const, id: m.id, titulo: m.titulo, motivo: "parece_cuenta" as const })),
            ];
            return (await json(route, { data }), true);
        }
        if (ruta === `${BASE}/horarios` || ruta.startsWith(`${BASE}/horarios/`)) {
            const id = Number(ruta.split("/")[5]);
            if (metodo === "GET" && ruta === `${BASE}/horarios`) return (await json(route, { data: horarios, nextCursor: null }), true);
            const h = horarios.find((v) => v.id === id);
            if (metodo === "GET") return h ? (await json(route, h), true) : noExiste();
            if (!puede("canales.configurar")) return prohibido();
            if (ruta === `${BASE}/horarios`) {
                const nuevo = { ...(cuerpo as unknown as Schema<"Horario">), id: horarios.length + 10, version: 1 };
                horarios.push(nuevo);
                return (await json(route, nuevo, 201), true);
            }
            if (!h) return noExiste();
            if (cuerpo.version !== h.version) return conflicto();
            Object.assign(h, cuerpo, { version: h.version + 1 });
            return (await json(route, h), true);
        }
        if (ruta === `${BASE}/manuales` || ruta.startsWith(`${BASE}/manuales/`)) {
            if (!puede("manuales.ver")) return prohibido();
            const partes = ruta.split("/");
            const id = Number(partes[5]);
            if (metodo === "GET" && ruta === `${BASE}/manuales`) {
                const q = (query.get("q") ?? "").toLowerCase();
                const vis = query.get("visibilidad");
                const data = manuales.filter(
                    (m) => (!q || `${m.titulo} ${m.resumen} ${m.cuerpo} ${(m.etiquetas ?? []).join(" ")} ${m.equipo}`.toLowerCase().includes(q)) && (!vis || m.visibilidad === vis) && (m.activo || query.get("incluirInactivos")),
                );
                return (await json(route, { data: data.map(resumenManual), nextCursor: null }), true);
            }
            const m = manuales.find((v) => v.id === id);
            if (metodo === "GET") return m ? (await json(route, m), true) : noExiste();
            if (!puede("manuales.editar")) return prohibido();
            if (ruta === `${BASE}/manuales`) {
                const nuevo = { ...(cuerpo as unknown as Schema<"Manual">), id: manuales.length + 10, activo: true, version: 1 };
                manuales.push(nuevo);
                return (await json(route, nuevo, 201), true);
            }
            if (!m) return noExiste();
            if (cuerpo.version !== m.version) return conflicto();
            const accion = partes[6];
            if (accion === "activar") m.activo = true;
            else if (accion === "desactivar") m.activo = false;
            else Object.assign(m, cuerpo);
            m.version += 1;
            return (await json(route, m), true);
        }
        const rev = /^\/api\/v1\/mensajeria\/manual-enlaces\/(\d+)\/revocar$/.exec(ruta);
        if (rev && metodo === "POST") {
            if (!puede("manuales.revocar_enlace")) return prohibido();
            const e = enlaces.find((v) => v.id === Number(rev[1]));
            if (!e) return noExiste();
            e.revocadoEn ??= new Date().toISOString();
            return (await json(route, e), true);
        }
        const conf = /^\/api\/v1\/mensajeria\/canales\/(\d+)\/configurar$/.exec(ruta);
        if (conf && metodo === "POST") {
            if (!puede("canales.configurar")) return prohibido();
            const c = canales.find((v) => v.id === Number(conf[1]));
            if (!c) return noExiste();
            if (cuerpo.version !== c.version) return conflicto();
            configurados.push(cuerpo);
            if (cuerpo.avisosEmpresa) for (const otro of canales) otro.avisosEmpresa = false;
            Object.assign(c, cuerpo, { version: c.version + 1 });
            return (await json(route, c), true);
        }
        const rr = /^\/api\/v1\/mensajeria\/respuestas-rapidas(?:\/(\d+)\/(actualizar|activar|desactivar))?$/.exec(ruta);
        if (rr && metodo === "POST") {
            if (!puede("conversaciones.configurar")) return prohibido();
            if (!rr[1]) {
                if (respuestas.some((v) => v.atajo === cuerpo.atajo)) {
                    return (await problema(route, P("atajo_existente", 422, "Atajo repetido", { errors: [{ field: "body.atajo", message: "Ya hay una respuesta con ese atajo" }] })), true);
                }
                const nueva = { ...(cuerpo as unknown as Schema<"RespuestaRapida">), id: respuestas.length + 10, activa: true, version: 1 };
                respuestas.push(nueva);
                return (await json(route, nueva, 201), true);
            }
            const rq = respuestas.find((v) => v.id === Number(rr[1]));
            if (!rq) return noExiste();
            if (cuerpo.version !== rq.version) return conflicto();
            if (rr[2] === "activar") rq.activa = true;
            else if (rr[2] === "desactivar") rq.activa = false;
            else Object.assign(rq, cuerpo);
            rq.version += 1;
            return (await json(route, rq), true);
        }
        return false;
    }

    return { manejar, enviadosCuentas, emitirEvento, flujoAbierto: () => flujosEnEspera > 0, conversaciones, mensajes, enviados, etiquetas, mensajeDelCliente, horarios, manuales, canales, configurados, respuestas, enlaces, consentimientos, colas, agentes, bandeja11: b11, asistente, fase3 };
}

export type ApiConversaciones = ReturnType<typeof apiConversaciones>;
