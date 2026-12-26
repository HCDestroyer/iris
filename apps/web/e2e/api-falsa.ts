import type { Schema } from "@iris/contratos";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { apiAgenda, type ApiAgenda } from "./api-agenda";
import { simularChatPanel, type ApiChatPanel } from "./api-chat-panel";
import { apiComercial, type ApiComercial } from "./api-comercial";
import { PERMISO_CONFIGURAR } from "./api-asistente";
import { recortarServicio } from "./recorte-servicio";
import { apiConversaciones, PERMISOS_CONVERSACIONES, type ApiConversaciones, type OpcionesConversaciones } from "./api-conversaciones";
import { apiCentralita, type ApiCentralita, type OpcionesCentralita } from "./api-centralita";
import { apiTelefono, type ApiTelefono, type OpcionesTelefono } from "./api-telefono";
import { apiServidorIa, PERMISO_SIA_ADMINISTRAR, PERMISO_SIA_VER, PERMISO_SIA_VER_USO, type ApiServidorIa, type OpcionesServidorIa } from "./api-servidor-ia";
import { apiVoz, PERMISO_LLAMAR, PERMISO_PEDIR, PERMISOS_LLAMADAS, PERMISOS_VOZ_ADMIN, type ApiVoz, type OpcionesVoz } from "./api-voz";
import { apiPagos, PERMISOS_ABRIR_ARGOS, PERMISOS_PAGOS, type ApiPagos, type OpcionesPagos } from "./api-pagos";
import { apiEncuestas, type ApiEncuestas } from "./api-encuestas";
import { apiMeta, type ApiMeta, type OpcionesMeta } from "./api-meta";
import { apiNumeros, type ApiNumeros, type OpcionesNumeros } from "./api-numeros";
import { apiReportes, type ApiReportes } from "./api-reportes";
import { apiSeguridad, type ApiSeguridad, type OpcionesSeguridad } from "./api-seguridad";
import { apiSSO, type ApiSSO } from "./api-sso";
import { apiCuenta, CONTRASENA_DEFECTO, type ApiCuenta } from "./api-cuenta";
import { apiEquipo, type ApiEquipo } from "./api-equipo";
import { apiOrdenes } from "./api-ordenes";
import { apiPlantillas, type ApiPlantillas } from "./api-plantillas";
import { apiPlantillasWA, PERMISOS_PLANTILLAS_WA, PERMISOS_PLANTILLAS_WA_SOPORTE, type ApiPlantillasWA, type OpcionesPlantillasWA } from "./api-plantillas-wa";
import { apiDirectorio, JUAN_PROPIO, SIN_DIRECTORIO, type ApiDirectorio, type OpcionesDirectorio } from "./api-directorio";
import { apiRutas, type ApiRutas } from "./api-rutas";
import { apiCorreo, type ApiCorreo, type OpcionesCorreo } from "./api-correo";
import { apiLegal, PERMISOS_LEGAL, type ApiLegal, type OpcionesLegal } from "./api-legal";
import { apiApariencia, PERMISOS_APARIENCIA, type ApiApariencia, type OpcionesApariencia } from "./api-apariencia";
import { apiSistema, PERMISOS_SISTEMA, type ApiSistema, type OpcionesSistema } from "./api-sistema";
import { PERMISO_CONFIGURAR_CORREO, PERMISO_VER_CORREO } from "../lib/correo/tipos";
import { buzonesIniciales, resultadoPrueba } from "./datos-buzones";
import type { EscenarioOrdenes } from "./datos-ordenes";
import { aplicarAccion, CATEGORIAS, CLIENTES, escenarioTickets, ficha, serviciosDe } from "./datos-tickets";

/*
 * API falsa para Playwright, con fixtures tipados con packages/contratos. Reproduce lo que
 * importa al panel: cookies iris_sesion / iris_csrf, CSRF por doble envío en métodos que cambian
 * estado (403 si falta), MFA, 401/429 y paginación por cursor.
 */

type Problema = Schema<"Problema">;
type Permiso = Schema<"Permiso">;

export const CSRF = "csrf-e2e";

export const CONTRASENA = CONTRASENA_DEFECTO;
export const CODIGO_OK = "123456";
export const CODIGO_BLOQUEA = "999999";

const ahora = "2026-10-28T15:00:00Z";

export function usuario(datos: Partial<Schema<"Usuario">> & Pick<Schema<"Usuario">, "id" | "nombre" | "correo">): Schema<"Usuario"> {
    return {
        tipo: "persona",
        activo: true,
        mfaActivo: false,
        roles: [{ rol: "lectura" }],
        empresas: [],
        version: 1,
        creadoEn: ahora,
        actualizadoEn: ahora,
        ...datos,
    };
}

export const ADMIN = usuario({ id: 1, nombre: "Ana López", correo: "ana@iris.test", roles: [{ rol: "admin" }] });
export const CON_MFA = usuario({ id: 2, nombre: "Mario Pérez", correo: "mario@iris.test", mfaActivo: true, roles: [{ rol: "supervisor" }] });
export const LECTOR = usuario({ id: 3, nombre: "Lucía Ramírez", correo: "lucia@iris.test", roles: [{ rol: "tecnico", zonaId: 4 }] });
export const SOPORTE = usuario({ id: 6, nombre: "Sofía Morales", correo: "sofia@iris.test", roles: [{ rol: "soporte" }] });
/** Rol lectura: ve tickets, pero no notas internas ni acciones. */
export const CONSULTA = usuario({ id: 7, nombre: "Carlos Ruiz", correo: "carlos@iris.test", roles: [{ rol: "lectura" }] });
/** Supervisor de zona: tiene `buzones.*`, pero con alcance de zona (las escrituras dan 403). */
export const SUPERVISOR_ZONA = usuario({ id: 8, nombre: "Zoe Hernández", correo: "zoe@iris.test", roles: [{ rol: "supervisor", zonaId: 2 }] });
/** Despacho: órdenes y pendientes en Argos, pero sin `integraciones.reintentar`. */
export const DESPACHO = usuario({ id: 9, nombre: "Diego Castro", correo: "diego@iris.test", roles: [{ rol: "despacho" }] });
/** Solo puede asignar órdenes (sin programar ni reprogramar): prueba de §10 en el despacho. */
export const ASIGNADOR = usuario({ id: 10, nombre: "Andrés Coj", correo: "andres@iris.test", roles: [{ rol: "despacho" }] });
/** Entra con una contraseña temporal (tras un reinicio de MFA): solo puede cambiarla. */
export const TEMPORAL = usuario({ id: 11, nombre: "Tomás Ajú", correo: "tomas@iris.test", cambioContrasenaRequerido: true, roles: [{ rol: "supervisor" }] });
/** Vendedora (rol ventas): todo lo comercial menos configurar umbrales; sin ver usuarios ni reintentar. */
export const VENDEDORA = usuario({ id: 13, nombre: "Valeria Cux", correo: "valeria@iris.test", roles: [{ rol: "ventas" }] });
/** Admin con MFA: prueba que «Reiniciar MFA» no se ofrece sobre uno mismo. */
export const ELENA = usuario({ id: 12, nombre: "Elena Toj", correo: "elena@iris.test", mfaActivo: true, roles: [{ rol: "admin" }] });
/** Agente de la bandeja (rol soporte): responde y asocia, pero no supervisa. */
export const AGENTE_CONV = usuario({ id: 14, nombre: "Rosa Pop", correo: "rosa@iris.test", roles: [{ rol: "soporte" }] });
/** Solo administra las credenciales de los números (`mensajeria.configurar`), sin ver la bandeja. */
export const CREDENCIALES_WA = usuario({ id: 17, nombre: "Iván Pac", correo: "ivan@iris.test", roles: [{ rol: "lectura" }] });
export const BLOQUEADO = "bloqueado@iris.test";

const PERMISOS_CHAT: Permiso[] = ["chat.ver", "chat.enviar", "chat.supervisar"];

const PERMISOS_CORREO: Permiso[] = [PERMISO_VER_CORREO, PERMISO_CONFIGURAR_CORREO];
const PERMISOS_BUZONES: Permiso[] = ["buzones.activar", "buzones.crear", "buzones.desactivar", "buzones.editar", "buzones.ver"];

const PERMISOS_TICKETS: Permiso[] = [
    "tickets.asignar",
    "tickets.cerrar",
    "tickets.crear",
    "tickets.escalar",
    "tickets.fusionar",
    "tickets.nota_interna",
    "tickets.poner_en_espera",
    "tickets.reabrir",
    "tickets.reanudar",
    "tickets.resolver",
    "tickets.responder",
    "tickets.ver",
    "tickets.ver_notas",
];

const PERMISOS_ORDENES: Permiso[] = [
    "ordenes.asignar",
    "ordenes.cancelar",
    "ordenes.cerrar",
    "ordenes.crear",
    "ordenes.fallar",
    "ordenes.iniciar_camino",
    "ordenes.llegar",
    "ordenes.programar",
    "ordenes.reabrir",
    "ordenes.registrar",
    "ordenes.reprogramar",
    "ordenes.ver",
    "tickets.crear_orden",
    "ordenes.igualar_asignacion",
];

/** Permisos comerciales del rol `ventas` (i2.md, «Seguimiento comercial»). */
export const PERMISOS_VENTAS: Permiso[] = [
    "servicios.ver_ubicacion",
    "adjuntos.ver",
    "agenda.ver",
    "contratos.crear",
    "contratos.firmar",
    "cotizaciones.aceptar",
    "cotizaciones.crear",
    "factibilidad.evaluar",
    "prospectos.asignar",
    "prospectos.contactar",
    "prospectos.crear",
    "prospectos.editar",
    "prospectos.ganar",
    "prospectos.perder",
    "prospectos.reabrir",
    "prospectos.registrar_actividad",
    "prospectos.ver",
];

/** Formularios y pausa (PR #29): los de despacho. */
const PERMISOS_FORMULARIOS: Permiso[] = ["plantillas.ver", "ordenes.asignar_formulario", "ordenes.pausar", "ordenes.reanudar"];

/** Fichas de técnicos, turnos, ausencias, cuadrillas y zonas (admin y supervisor). */
const PERMISOS_EQUIPO: Permiso[] = [
    "agenda.crear_tecnico",
    "agenda.editar_tecnico",
    "agenda.activar_tecnico",
    "agenda.desactivar_tecnico",
    "agenda.fijar_turnos",
    "agenda.fijar_capacidad",
    "agenda.registrar_ausencia",
    "agenda.anular_ausencia",
    "agenda.crear_cuadrilla",
    "agenda.editar_cuadrilla",
    "agenda.activar_cuadrilla",
    "agenda.desactivar_cuadrilla",
    "agenda.crear_zona",
    "agenda.editar_zona",
    "agenda.activar_zona",
    "agenda.desactivar_zona",
];

export const PERMISOS_ADMIN: Permiso[] = [
    ...PERMISOS_VENTAS.filter((p) => p !== "adjuntos.ver" && p !== "agenda.ver"),
    ...PERMISOS_EQUIPO,
    "factibilidad.configurar",
    "factibilidad.registrar_manual",
    ...PERMISOS_BUZONES,
    "adjuntos.ver",
    "agenda.ver",
    // Tareas propias de los técnicos desde un hueco de la Agenda (e2e/api-agenda.ts).
    "agenda.crear_tarea",
    "campo.ver_posiciones",
    "integraciones.activar",
    "integraciones.conectar",
    "integraciones.revisar_version",
    "integraciones.releer_empresas",
    "integraciones.sincronizar",
    "integraciones.desactivar",
    "integraciones.eliminar",
    "integraciones.reintentar",
    "integraciones.resolver_pendiente",
    "ordenes.aplicar_datos_argos",
    "ordenes.descartar_datos_argos",
    "ordenes.reemplazar_clave_equipo",
    "ordenes.reintentar_tv",
    "integraciones.ver",
    // Vínculo del técnico con Argos (contrato 0.5.0, #81).
    "agenda.vincular_argos",
    "agenda.desvincular_argos",
    "rutas.proponer",
    "rutas.publicar",
    "rutas.ver",
    "integraciones.ver_pendientes",
    ...PERMISOS_ORDENES,
    // Cambio de tipo de servicio (B36): admin y supervisor, nunca despacho ni el técnico.
    "ordenes.crear_cambio_tipo",
    ...PERMISOS_FORMULARIOS,
    "plantillas.crear",
    "plantillas.editar",
    "plantillas.activar",
    "plantillas.desactivar",
    "clientes.estado_cuenta",
    "clientes.ver",
    // Datos sensibles del servicio (contrato con Argos 0.8.0 §2.4).
    "servicios.ver_red",
    "servicios.ver_ubicacion",
    "empresas.adoptar",
    "empresas.todas",
    "encuestas.compartir",
    "encuestas.ver",
    "permisos.ver",
    "reportes.ver",
    "roles.ver",
    ...PERMISOS_TICKETS,
    "tokens.crear",
    "tokens.eliminar",
    "tokens.revocar",
    "tokens.ver",
    "usuarios.crear",
    "usuarios.desactivar",
    "usuarios.editar",
    "usuarios.reiniciar_mfa",
    "usuarios.restablecer_contrasena",
    "usuarios.ver",
    // Pedido 10: accesos, actividad de la app y roles propios (e2e/api-accesos.ts).
    "accesos.ver",
    "campo.ver_actividad",
    "roles.activar",
    "roles.crear",
    "roles.desactivar",
    "roles.editar",
    "usuarios.asignar_rol",
    "usuarios.cerrar_sesiones",
    "usuarios.quitar_rol",
    // Empresas del usuario (e2e/api-usuarios.ts).
    "usuarios.asignar_empresa",
    "usuarios.quitar_empresa",
    // Bandeja de conversaciones (e2e/api-conversaciones.ts).
    ...PERMISOS_CONVERSACIONES,
    // Credenciales y conexión de los números de WhatsApp (e2e/api-numeros.ts) y conexión con Meta (§15).
    "mensajeria.configurar",
    "mensajeria.conexion_meta",
    // Prestar números a otras empresas (§15.3): solo administración.
    "canales.prestar",
    "adjuntos.subir",
    PERMISO_CONFIGURAR,
];

const permisosPorCorreo: Record<string, Permiso[]> = {
    [ADMIN.correo]: PERMISOS_ADMIN,
    [ELENA.correo]: PERMISOS_ADMIN,
    [TEMPORAL.correo]: ["tickets.ver", "usuarios.ver"],
    [CON_MFA.correo]: ["usuarios.ver"],
    [LECTOR.correo]: [],
    [SOPORTE.correo]: ["clientes.ver", "clientes.estado_cuenta", "servicios.ver_red", "servicios.ver_ubicacion", "encuestas.compartir", "encuestas.ver", "usuarios.ver", ...PERMISOS_TICKETS],
    [CONSULTA.correo]: ["conversaciones.ver", "agenda.ver", "clientes.ver", "prospectos.ver", "reportes.ver", "rutas.ver", "tickets.ver", "usuarios.ver"],
    [VENDEDORA.correo]: PERMISOS_VENTAS,
    [AGENTE_CONV.correo]: [...PERMISOS_CONVERSACIONES.filter((p) => p !== "conversaciones.supervisar"), "servicios.ver_red", "servicios.ver_ubicacion"],
    [CREDENCIALES_WA.correo]: ["mensajeria.configurar"],
    // Con integraciones.conectar pero sin empresas.todas: no puede conectar (la API exige rol global).
    [SUPERVISOR_ZONA.correo]: [...PERMISOS_BUZONES, "integraciones.conectar", "integraciones.ver", "tickets.ver"],
    [ASIGNADOR.correo]: ["agenda.ver", "ordenes.asignar", "ordenes.ver"],
    [DESPACHO.correo]: ["adjuntos.ver", "agenda.ver", "agenda.fijar_turnos", "agenda.registrar_ausencia", "agenda.anular_ausencia", "campo.ver_posiciones", "clientes.ver", "servicios.ver_ubicacion", "rutas.proponer", "rutas.publicar", "rutas.ver", "integraciones.ver_pendientes", ...PERMISOS_ORDENES, ...PERMISOS_FORMULARIOS, "tickets.ver", "usuarios.ver"],
};
/** Usuarios cuyos permisos `buzones.*` tienen alcance de zona (no global). */
const alcanceDeZona = new Set([SUPERVISOR_ZONA.correo]);
const usuarios = [ADMIN, CON_MFA, LECTOR, SOPORTE, CONSULTA, SUPERVISOR_ZONA, DESPACHO, ASIGNADOR, TEMPORAL, ELENA, VENDEDORA, AGENTE_CONV, CREDENCIALES_WA];

export const PAGINA_1: Schema<"PaginaUsuario"> = {
    data: [ADMIN, CON_MFA, LECTOR, SOPORTE],
    nextCursor: "cursor-2",
};
export const PAGINA_2: Schema<"PaginaUsuario"> = {
    data: [
        usuario({ id: 4, nombre: "Integración Argos", correo: "argos@integraciones.iris", tipo: "integracion", roles: [{ rol: "integracion" }] }),
        usuario({ id: 5, nombre: "Pedro Gómez", correo: "pedro@iris.test", activo: false, roles: [] }),
        ELENA,
    ],
    nextCursor: null,
};

export const EMPRESAS: Schema<"EmpresaResumen">[] = [
    { id: 10, nombre: "Cable Norte" },
    { id: 20, nombre: "Fibra Sur" },
];

export type OpcionesApi = {
    /** Permisos que se le quitan al usuario con sesión (p. ej. un rol con solo `buzones.crear`). */
    sinPermisos?: Permiso[];
    /** Avisos de la campana (`GET /yo/avisos`, §16.9) del usuario con sesión; por defecto, ninguno. */
    avisosPanel?: Schema<"AvisoPanel">[];
    /** Empresas registradas en que opera el usuario. Vacío (por defecto): modo sin conector. */
    empresas?: Schema<"EmpresaResumen">[];
    /** Hay empresas registradas pero el usuario no tiene ninguna (403 `sin_empresa`). */
    sinEmpresa?: boolean;
    /** `GET /yo` trae `hayDatosSinEmpresa` (solo si el usuario tiene `empresas.adoptar`). */
    hayDatosSinEmpresa?: boolean;
    /** Ajustes de seguridad (e2e/api-seguridad.ts): Ana (sin MFA) y Elena (con MFA) reciben `seguridad.ver` y `seguridad.configurar`. */
    seguridad?: OpcionesSeguridad;
    /** Conector con Argos apagado: `/clientes*` responde 503 `conector_apagado`. */
    conectorApagado?: boolean;
    /** Respuesta de `GET /integraciones/enlaces` (por defecto, sin conectores activos). */
    enlaces?: Schema<"EnlacesExternos">;
    /** Buzones iniciales (por defecto, `buzonesIniciales`). */
    buzones?: Schema<"Buzon">[];
    /**
     * Escenario del despacho: coordenadas, la cita de Jorge con ventana (OT-000040), Rosa ausente,
     * los tres técnicos asignables y las reglas de la agenda al programar (422).
     */
    despacho?: boolean;
    /** Comercial con Argos conectado: planes de Argos, cobertura con routers y alta en Argos al ganar. */
    comercialConector?: boolean;
    /**
     * Datos de Argos 0.5.0 (#81) en las órdenes: «dato de Argos cambió» en la OT-000002, un cargo
     * esperando al consumo rechazado de la OT-000001 (resolver a mano pide la decisión del cargo) y,
     * en la OT-000008, un consumo corregible (técnico sin vincular) y otro hecho con sus cargos.
     */
    argos050?: boolean;
    /** Bandeja de conversaciones (e2e/api-conversaciones.ts). */
    conversaciones?: OpcionesConversaciones;
    /**
     * Pedido B3 (e2e/api-pagos.ts): boletas que se aprueban o rechazan desde la conversación 42 y
     * autologin Iris → Argos. El admin recibe `boletas.aprobar`, `boletas.rechazar` e
     * `integraciones.abrir_argos` (como `admin` y `caja` en el servidor); quien atiende la bandeja,
     * solo `integraciones.abrir_argos`. Sin esta opción nadie los tiene.
     */
    pagos?: OpcionesPagos;
    /**
     * Correo del sistema (e2e/api-correo.ts). Con la opción, ADMIN (sin límite de empresa) y
     * SUPERVISOR_ZONA (solo su empresa) lo ven y lo configuran; CONSULTA solo lo ve.
     */
    correo?: OpcionesCorreo;
    /**
     * Datos legales del titular (e2e/api-legal.ts, contratos/legal.md). ADMIN los ve y los configura;
     * CONSULTA y SUPERVISOR_ZONA solo los ven (y la segunda no opera en todas las empresas: 403).
     */
    legal?: OpcionesLegal;
    /**
     * Apariencia de la instalación (e2e/api-apariencia.ts). La pública (sin sesión) se sirve siempre,
     * con la de fábrica si no hay opción, y no cuenta en `peticiones` ni en `orden`. Con la opción, ADMIN
     * la ve y la cambia toda; CONSULTA solo la ve.
     */
    apariencia?: OpcionesApariencia;
    /**
     * Salud del sistema y almacenamiento (e2e/api-sistema.ts): ADMIN tiene `sistema.*`. Sin esta opción
     * nadie los tiene y el botón «Sistema» del encabezado no aparece.
     */
    sistema?: OpcionesSistema;
    /**
     * «Actividad reciente» del Inicio (`GET /api/v1/actividad`): ADMIN tiene `actividad.ver`. Sin esta
     * opción nadie lo tiene (la tarjeta no existe y no se pide). `falla` responde 500; `filas` es la lista.
     */
    actividad?: { filas?: Schema<"ActividadReciente">[]; falla?: boolean };
    /** Ajustes de la app de campo (e2e/api-ajustes-campo.ts): ADMIN recibe `campo.configurar`. */
    ajustesCampo?: boolean;
    /** Números de WhatsApp: alta, credenciales y conexión (e2e/api-numeros.ts). */
    numeros?: OpcionesNumeros;
    /** Conexión con Meta, QR y préstamos (e2e/api-meta.ts, contrato §15). */
    meta?: OpcionesMeta;
    /**
     * Chat del equipo (e2e/api-chat-panel.ts): Ana (admin) tiene `chat.ver`, `chat.enviar` y
     * `chat.supervisar`. Sin esta opción nadie tiene permisos del chat y el panel no lo arranca.
     */
    chat?: boolean;
    /**
     * Voz E1 (e2e/api-voz.ts): quien tiene la bandeja recibe los permisos de llamadas y Ana (admin),
     * además, `llamadas.configurar` y `voz.configurar`. Sin esta opción nadie los tiene y el panel no
     * arranca la voz.
     */
    voz?: OpcionesVoz;
    /**
     * Servidor de IA (e2e/api-servidor-ia.ts): Ana (admin, con `empresas.todas`) recibe
     * `servidor_ia.ver` y `.administrar`; Zoe (admin de una empresa), solo `servidor_ia.ver_uso`.
     * Sin esta opción nadie los tiene.
     */
    servidorIa?: OpcionesServidorIa;
    /** Centralita Issabel (E4a): conexión, extensiones y llamadas. Ana tiene centralita.configurar. */
    centralita?: OpcionesCentralita;
    /**
     * Plantillas de WhatsApp (e2e/api-plantillas-wa.ts): Ana (admin) tiene todos los permisos
     * `plantillas_whatsapp.*`; Sofía (soporte), ver y sincronizar. Sin esta opción nadie los tiene.
     */
    plantillasWA?: OpcionesPlantillasWA;
    /** Teléfono de Iris (E4c, con `centralita`): mi teléfono, abrir, llamar, transferir y su administración. */
    telefono?: OpcionesTelefono;
    /**
     * Clientes de otros servidores Argos (e2e/api-directorio.ts, contrato §16): Ana (admin) recibe
     * `clientes.directorio`. Sin esta opción nadie lo tiene y el panel no pregunta por el directorio.
     */
    directorio?: OpcionesDirectorio;
};

export type Peticion = { metodo: string; ruta: string; query: URLSearchParams; empresa: string | undefined; idempotencia: string | undefined; cuerpo: unknown };

export type ApiFalsa = {
    /** Avisos de la campana (`/yo/avisos`), con su `leido` al día. */
    avisosPanel: Schema<"AvisoPanel">[];
    /** Peticiones que cambiaron estado: método, ruta y X-CSRF-Token recibido. */
    mutaciones: { metodo: string; ruta: string; csrf: string | undefined }[];
    /** Todas las peticiones a la API (con `X-Iris-Empresa` e `Idempotency-Key`). */
    peticiones: Peticion[];
    /** Correo del sistema: lo guardado, las pruebas y los cambios de encendido. */
    correo: ApiCorreo;
    /** Datos legales: lo guardado y los cuerpos de `guardar`. */
    legal: ApiLegal;
    /** Apariencia: lo guardado, las subidas, lo quitado y los restablecimientos. */
    apariencia: ApiApariencia;
    /** Salud y almacenamiento: lecturas de la salud y pedidos de recalcular. */
    sistema: ApiSistema;
    /** «MÉTODO /api/v1/…» en el orden en que llegaron, incluido el chat del equipo (`/mensajeria/chat`). */
    orden: string[];
    /** Hace fallar `GET /yo` o `GET /usuarios` las próximas `n` veces con 500. */
    fallar: (ruta: "/api/v1/yo" | "/api/v1/usuarios", n: number) => void;
    /**
     * Responde `problema` en las próximas `n` peticiones cuya ruta empiece con `prefijo` (con
     * `exacta`, solo las de esa ruta: `/api/v1/tickets` no toca `/api/v1/tickets/resumen`).
     */
    responderProblema: (prefijo: string, p: Problema, n: number, opciones?: { exacta?: boolean }) => void;
    /** Quita lo que quede de `responderProblema` para ese prefijo. */
    dejarDeResponder: (prefijo: string) => void;
    /** Otra persona cambió el buzón: sube su versión (la próxima acción con la vieja da 409). */
    cambiarVersionBuzon: (buzonId: number) => void;
    /** Otra persona cambió el ticket: sube su versión (la próxima acción con la vieja da 409). */
    cambiarVersion: (ticketId: number) => void;
    /** Tickets del escenario (se pueden cambiar en la prueba). */
    tickets: Schema<"Ticket">[];
    /** Órdenes, adjuntos y pendientes del escenario (se pueden cambiar en la prueba). */
    ordenes: EscenarioOrdenes;
    /** Otra persona cambió la orden: sube su versión (la próxima acción con la vieja da 409). */
    cambiarVersionOrden: (ordenId: number) => void;
    /** El worker tocó el pendiente: sube su versión (el próximo reintento con la vieja da 409). */
    cambiarVersionPendiente: (pendienteId: number) => void;
    /** Agenda y posiciones del escenario (con `despacho`, además las reglas de la agenda). */
    agenda: ApiAgenda["escenario"];
    /** Técnicos, cuadrillas y zonas (se pueden cambiar en la prueba). */
    equipo: Pick<ApiEquipo, "tecnicos" | "cuadrillas" | "zonas" | "candidatos" | "cambiarVersionTecnico" | "argos">;
    /** Rutas del día (detalle completo, se pueden cambiar en la prueba). */
    rutas: ApiRutas["rutas"];
    /** Plantillas de formulario (se pueden cambiar en la prueba). */
    plantillas: Pick<ApiPlantillas, "plantillas" | "cambiarVersion" | "agregarRelleno">;
    /** Prospectos, cotizaciones y contratos del escenario comercial. */
    comercial: Pick<ApiComercial, "escenario" | "cambiarVersion">;
    /** Cuenta y reinicio de MFA: subir la versión de un usuario, sacarlo del alcance, cuerpos recibidos. */
    cuenta: Pick<ApiCuenta, "cambiarVersion" | "sacarDelAlcance" | "reinicios" | "restablecimientos" | "tokens" | "cortes">;
    /** Reportes: hacer que el próximo CSV responda 422 `exportacion_excedida`. */
    reportes: Pick<ApiReportes, "exportacionExcedida">;
    /** Pedido B3: boletas, decisiones recibidas y enlaces a Argos pedidos. */
    pagos: Pick<ApiPagos, "boletas" | "decisiones" | "aperturas" | "rechazadasPorSesion">;
    /** Bandeja de conversaciones: conversaciones, mensajes, lo enviado y mensajes del cliente. */
    conversaciones: Pick<ApiConversaciones, "conversaciones" | "emitirEvento" | "etiquetas" | "mensajes" | "enviados" | "mensajeDelCliente" | "horarios" | "manuales" | "canales" | "configurados" | "respuestas" | "colas" | "agentes" | "bandeja11" | "asistente" | "fase3" | "enviadosCuentas">;
    /** Chat del equipo (solo con `chat: true`). */
    chat: ApiChatPanel | null;
    /** Voz E1: llamadas, devoluciones y lo que recibió el servidor (solo con `voz`). */
    voz: ApiVoz;
    /** Servidor de IA: la tarjeta, el tablero y lo que recibió el servidor. */
    servidorIa: ApiServidorIa;
    plantillasWA: ApiPlantillasWA;
    /** Centralita (E4a): hacer sonar una extensión y lo que recibió el servidor. */
    centralita: ApiCentralita;
    telefono: ApiTelefono;
    /** Otros servidores Argos: retener respuestas, hacer que respondan y lo que se pidió. */
    directorio: ApiDirectorio;
    /** ¿Hay un flujo de eventos de conversaciones abierto ahora (esperando eventos)? */
    flujoAbierto: () => boolean;
    /** Números de WhatsApp: resultados de Meta, cuerpos recibidos y credenciales guardadas. */
    numeros: Pick<ApiNumeros, "resultados" | "cuerpos" | "secretos" | "ultimoCreado" | "marcarPorEnvio">;
    /** Conexión con Meta, QR y préstamos: cuerpos recibidos, préstamos y el resultado del QR. */
    meta: Pick<ApiMeta, "conexion" | "cuerpos" | "prestamos" | "resultadoQr">;
    /** Encuestas: lista, respuestas públicas y peticiones públicas que llevaron sesión. */
    encuestas: Pick<ApiEncuestas, "encuestas" | "publicasConSesion" | "respuestas" | "enlacesPedidos">;
    /** Autologin desde Argos, re-autenticación, vínculos y conectores. */
    /** Ajustes de seguridad (con `opciones.seguridad`). */
    seguridad: Pick<ApiSeguridad, "ediciones"> & { ajustes: () => ApiSeguridad["ajustes"] };
    sso: Pick<ApiSSO, "canjes" | "vinculaciones" | "vinculos" | "conectores" | "revisiones" | "eliminaciones" | "autorizaciones" | "completados" | "enProceso" | "sesionesSSO"> & { reautenticaciones: () => number; descartes: () => number };
};

const OPERATIVAS = [
    "/api/v1/tickets",
    "/api/v1/categorias",
    "/api/v1/slas",
    "/api/v1/clientes",
    "/api/v1/directorio",
    "/api/v1/buzones",
    "/api/v1/ordenes",
    "/api/v1/adjuntos",
    "/api/v1/integraciones/pendientes",
    "/api/v1/agenda",
    "/api/v1/tecnicos",
    "/api/v1/campo/posiciones",
    "/api/v1/rutas",
    "/api/v1/prospectos",
    "/api/v1/comercial",
    "/api/v1/cotizaciones",
    "/api/v1/contratos",
    "/api/v1/reportes",
    "/api/v1/encuestas",
    "/api/v1/mensajeria",
];

const DIA_GT = (ms: number) => new Date(ms - 6 * 3_600_000).toISOString().slice(0, 10);

/**
 * `GET /tickets/resumen` sobre los tickets visibles del escenario, con las mismas reglas que la
 * API: vivos = nuevo, abierto o en espera; el SLA en espera no cuenta; 7 días de Guatemala.
 */
export function resumenTickets(tickets: readonly Schema<"Ticket">[], actorId: number, ahora: number): Schema<"ResumenTickets"> {
    const vivos = tickets.filter((t) => t.estado === "nuevo" || t.estado === "abierto" || t.estado === "en_espera");
    const corriendo = vivos.filter((t) => t.estado !== "en_espera" && t.slaResolucion.venceEn);
    const vence = (t: Schema<"Ticket">) => Date.parse(t.slaResolucion.venceEn ?? "");
    const riesgo = (t: Schema<"Ticket">) => (t.slaResolucion.riesgoEn ? Date.parse(t.slaResolucion.riesgoEn) : Number.POSITIVE_INFINITY);
    const hoy = DIA_GT(ahora);
    const finHoy = Date.parse(`${hoy}T00:00:00Z`) + 30 * 3_600_000;
    const dias = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${hoy}T00:00:00Z`) - (6 - i) * 86_400_000).toISOString().slice(0, 10));
    const enDia = (iso: string | null | undefined, d: string) => (iso ? DIA_GT(Date.parse(iso)) === d : false);
    return {
        activos: vivos.length,
        mios: vivos.filter((t) => t.asignadoA === actorId).length,
        sinAsignar: vivos.filter((t) => t.asignadoA === null).length,
        enEspera: vivos.filter((t) => t.estado === "en_espera").length,
        slaEnRiesgo: corriendo.filter((t) => vence(t) > ahora && riesgo(t) <= ahora).length,
        slaVencidos: corriendo.filter((t) => vence(t) <= ahora).length,
        slaVenceHoy: corriendo.filter((t) => vence(t) > ahora && vence(t) < finHoy).length,
        urgentes: corriendo
            .filter((t) => t.estado !== "en_espera" && (vence(t) <= ahora || riesgo(t) <= ahora))
            .sort((a, b) => vence(a) - vence(b) || a.id - b.id)
            .slice(0, 5),
        dias: dias.map((d) => {
            const resueltos = tickets.filter((t) => t.fusionadoEnId === null && enDia(t.slaResolucion.cumplidoEn, d));
            const conSla = resueltos.filter((t) => t.slaResolucion.venceEn);
            return {
                dia: d,
                creados: tickets.filter((t) => enDia(t.creadoEn, d)).length,
                resueltos: resueltos.length,
                resueltosConSla: conSla.length,
                resueltosEnSla: conSla.filter((t) => Date.parse(t.slaResolucion.cumplidoEn ?? "") <= vence(t)).length,
                vencidos: tickets.filter(
                    (t) =>
                        t.estado !== "en_espera" &&
                        t.slaResolucion.venceEn &&
                        vence(t) <= ahora &&
                        enDia(t.slaResolucion.venceEn, d) &&
                        (!t.slaResolucion.cumplidoEn || Date.parse(t.slaResolucion.cumplidoEn) > vence(t)),
                ).length,
            };
        }),
        calculadoEn: new Date(ahora).toISOString(),
    };
}

function problema(route: Route, p: Problema, cabeceras: Record<string, string> = {}) {
    return route.fulfill({
        status: p.status,
        contentType: "application/problem+json",
        headers: cabeceras,
        body: JSON.stringify(p),
    });
}

const deExterno = (t: Schema<"Ticket">, q: URLSearchParams) =>
    t.clienteExterno?.servidorUid === q.get("servidorUid") && t.clienteExterno.empresaId === Number(q.get("clienteExternoEmpresaId")) && t.clienteExterno.clienteId === Number(q.get("clienteExternoId"));

const cookiesSesion = (valor: string) =>
    [`iris_sesion=${valor}; Path=/; HttpOnly; SameSite=Lax`, `iris_csrf=${CSRF}; Path=/; SameSite=Lax`].join("\n");

/** Con sesión ya iniciada (cookies como las deja la API). */
export async function conSesion(context: BrowserContext, baseURL: string, correo: string) {
    await context.addCookies([
        { name: "iris_sesion", value: `s:${correo}`, url: baseURL, httpOnly: true, sameSite: "Lax" },
        { name: "iris_csrf", value: CSRF, url: baseURL, sameSite: "Lax" },
    ]);
}

export async function simularApi(page: Page, opciones: OpcionesApi = {}): Promise<ApiFalsa> {
    const mutaciones: ApiFalsa["mutaciones"] = [];
    const avisosPanel = structuredClone(opciones.avisosPanel ?? []);
    const peticiones: Peticion[] = [];
    const orden: string[] = [];
    let busquedasFallidas = 0;
    const fallos = new Map<string, number>();
    const problemas: { prefijo: string; p: Problema; n: number; exacta: boolean }[] = [];
    const correo = apiCorreo(opciones.correo);
    const legal = apiLegal(opciones.legal);
    const apariencia = apiApariencia(opciones.apariencia);
    const sistema = apiSistema(opciones.sistema);
    const directorio = apiDirectorio(opciones.directorio);
    const seguridad = apiSeguridad(opciones.seguridad);
    const mfaPendiente = new Map<string, number>();
    const empresas = opciones.sinEmpresa ? [] : (opciones.empresas ?? []);
    const hayRegistradas = opciones.sinEmpresa === true || empresas.length > 0;
    let hayDatosSinEmpresa = opciones.hayDatosSinEmpresa ?? false;
    const esc = escenarioTickets(Date.now(), empresas.map((e) => e.id));
    let siguienteTicket = 1000;
    let buzones: Schema<"Buzon">[] | undefined = opciones.buzones;
    let siguienteBuzon = 100;
    // La agenda valida contra las órdenes: se crean juntas (solo con `despacho` se aplican sus reglas).
    const enlace: { agenda?: ApiAgenda } = {};
    const plantillas = apiPlantillas();
    const ordenes = apiOrdenes(empresas.map((e) => e.id), {
        plantilla: plantillas.buscar,
        argos050: opciones.argos050 === true,
        ...(opciones.despacho ? { tecnicos: [3, 11, 12], validarCita: (o, e, accion) => enlace.agenda?.validarCita(o, e, accion) } : {}),
    });
    const agenda = apiAgenda(Date.now(), ordenes.escenario, empresas[0]?.id ?? null, opciones.despacho === true);
    enlace.agenda = agenda;
    const equipo = apiEquipo(agenda.escenario, ordenes.escenario.ordenes);
    const rutas = apiRutas(Date.now(), ordenes.escenario, empresas[0]?.id ?? null, opciones.despacho === true);
    const comercial = apiComercial({ conector: opciones.comercialConector === true });
    const reportes = apiReportes();
    const encuestas = apiEncuestas();
    const enlaceActor = { id: 0 };
    const enlaceNombre = { nombre: "" };
    const conversaciones = apiConversaciones(() => enlaceActor.id, opciones.conversaciones);
    // `sso` se crea más abajo; para cuando llega una petición ya existe.
    const pagos = apiPagos(() => ({ id: enlaceActor.id, nombre: enlaceNombre.nombre }), opciones.pagos, () => sso.reautenticaciones > 0);
    const numeros = apiNumeros(conversaciones.canales, opciones.numeros);
    const meta = apiMeta(numeros.interno, conversaciones.conversaciones, opciones.meta);
    const servidorIa = apiServidorIa(opciones.servidorIa);
    const plantillasWA = apiPlantillasWA(opciones.plantillasWA);
    const centralita = apiCentralita(opciones.centralita ?? {}, conversaciones.emitirEvento);
    const telefono = apiTelefono(opciones.telefono ?? {}, centralita);
    const voz = apiVoz(
        {
            actor: () => ({ id: enlaceActor.id, nombre: enlaceNombre.nombre }),
            conversaciones: conversaciones.conversaciones,
            mensajes: conversaciones.mensajes,
            emitir: conversaciones.emitirEvento,
            tipoConexion: (id) => (numeros.interno.extra(id)?.tipoConexion === "qr" ? "qr" : "api"),
        },
        opciones.voz,
    );
    if (opciones.voz && !opciones.voz.ofrecerRecibir) {
        // El aviso de la primera vez que ofrece «Recibir llamadas» ya se dio (ver `OpcionesVoz.ofrecerRecibir`).
        await page.addInitScript((ids: number[]) => {
            try {
                for (const id of ids) window.localStorage.setItem(`iris-voz-ofrecer-recibir-${id}`, "1");
            } catch {
                // Sin almacenamiento: el aviso saldría como para cualquiera.
            }
        }, usuarios.map((u) => u.id));
    }
    const listables = [...(PAGINA_1.data ?? []), ...(PAGINA_2.data ?? [])];
    const cuenta = apiCuenta(() => [...usuarios, ...listables.filter((u) => !usuarios.some((x) => x.id === u.id))]);
    const sso = apiSSO({
        usuarios: () => [...usuarios, ...listables.filter((u) => !usuarios.some((x) => x.id === u.id))],
        ver: (u) => cuenta.ver(u),
        contrasenaValida: (u, c) => cuenta.contrasenaValida(u, c),
        marcarMfa: (correo) => mfaPendiente.set(correo, 0),
        cookiesSesion,
    });

    await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const ruta = url.pathname;
        const metodo = req.method();
        // La apariencia pública la pide cada pantalla al abrir: no cuenta como petición del panel.
        if (metodo === "GET" && (await apariencia.manejarPublica(route, ruta))) {
            return;
        }
        // Antes de cualquier espera: el orden de llegada queda tal cual.
        orden.push(`${metodo} ${ruta}`);
        const cabeceras = await req.allHeaders();
        const cookies = cabeceras.cookie ?? "";
        const sesion = /(?:^|;\s*)iris_sesion=([^;]+)/.exec(cookies)?.[1];
        const correoSesion = sesion?.startsWith("s:") ? decodeURIComponent(sesion.slice(2)) : undefined;
        const csrf = cabeceras["x-csrf-token"];

        if (metodo !== "GET") {
            mutaciones.push({ metodo, ruta, csrf });
        }
        let cuerpo: unknown = undefined;
        try {
            cuerpo = req.postDataJSON();
        } catch {
            cuerpo = undefined;
        }
        peticiones.push({ metodo, ruta, query: url.searchParams, empresa: cabeceras["x-iris-empresa"], idempotencia: cabeceras["idempotency-key"], cuerpo });
        const forzado = problemas.find((x) => x.n > 0 && (x.exacta ? ruta === x.prefijo : ruta.startsWith(x.prefijo)));
        if (forzado) {
            forzado.n--;
            return problema(route, forzado.p);
        }
        const pendientes = fallos.get(ruta) ?? 0;
        if (pendientes > 0) {
            fallos.set(ruta, pendientes - 1);
            return problema(route, { type: "urn:iris:problema:error_interno", title: "Error interno", status: 500 });
        }
        // Rutas públicas de la encuesta: no usan la sesión del panel (ni su CSRF).
        if (await encuestas.manejarPublica({ route, metodo, ruta, cabeceras, cuerpo })) {
            return;
        }
        // Canje del autologin desde Argos: público, sin CSRF (como el login).
        if (await sso.manejarPublica({ route, metodo, ruta, cabeceras, cuerpo, sesion })) {
            return;
        }
        // CSRF por doble envío (salvo el inicio de sesión), como identidad/middleware.go.
        if (metodo !== "GET" && sesion && !(metodo === "POST" && ruta === "/api/v1/sesion") && csrf !== CSRF) {
            return problema(route, { type: "urn:iris:problema:csrf_invalido", title: "CSRF inválido", status: 403 });
        }

        if (metodo === "POST" && ruta === "/api/v1/sesion") {
            const entrada = req.postDataJSON() as Schema<"EntradaIniciarSesion">;
            if (entrada.correo === BLOQUEADO) {
                return problema(
                    route,
                    {
                        type: "urn:iris:problema:demasiados_intentos",
                        title: "Demasiados intentos",
                        status: 429,
                        detail: "Demasiados intentos fallidos con este correo; espera antes de volver a intentar",
                    },
                    { "Retry-After": "540" },
                );
            }
            const leido = usuarios.find((x) => x.correo === entrada.correo);
            const u = leido ? cuenta.ver(leido) : undefined;
            if (!u || !cuenta.contrasenaValida(u, entrada.contrasena)) {
                return problema(route, {
                    type: "urn:iris:problema:credenciales_invalidas",
                    title: "Credenciales inválidas",
                    status: 401,
                    detail: "Correo o contraseña incorrectos",
                });
            }
            const respuesta: Schema<"SesionIniciada"> = u.mfaActivo
                ? { csrfToken: CSRF, mfaRequerido: true, expiraEn: "2026-10-28T23:00:00Z" }
                : { csrfToken: CSRF, mfaRequerido: false, expiraEn: "2026-10-28T23:00:00Z", usuario: u };
            if (u.mfaActivo) {
                mfaPendiente.set(u.correo, 0);
            }
            sso.sesionConContrasena(u.correo);
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "Set-Cookie": cookiesSesion(u.mfaActivo ? `p:${u.correo}` : `s:${u.correo}`) },
                body: JSON.stringify(respuesta),
            });
        }

        if (metodo === "POST" && ruta === "/api/v1/sesion/mfa") {
            const correo = sesion?.startsWith("p:") ? decodeURIComponent(sesion.slice(2)) : undefined;
            const fallidos = correo === undefined ? undefined : mfaPendiente.get(correo);
            if (correo === undefined || fallidos === undefined) {
                return problema(route, { type: "urn:iris:problema:no_autenticado", title: "No autenticado", status: 401 });
            }
            const { codigo } = req.postDataJSON() as Schema<"EntradaVerificarMFA">;
            if (codigo === CODIGO_BLOQUEA || fallidos >= 4) {
                mfaPendiente.delete(correo);
                return problema(route, {
                    type: "urn:iris:problema:mfa_bloqueado",
                    title: "Demasiados códigos inválidos",
                    status: 401,
                    detail: "La sesión se cerró; vuelve a iniciar sesión",
                });
            }
            if (codigo !== CODIGO_OK) {
                mfaPendiente.set(correo, fallidos + 1);
                return problema(route, {
                    type: "urn:iris:problema:codigo_invalido",
                    title: "Código inválido",
                    status: 401,
                    detail: "El código de verificación no es válido o ya se usó",
                });
            }
            mfaPendiente.delete(correo);
            const leido = usuarios.find((x) => x.correo === correo);
            const u = leido ? cuenta.ver(leido) : undefined;
            const respuesta: Schema<"SesionIniciada"> = { csrfToken: CSRF, mfaRequerido: false, expiraEn: "2026-10-28T23:00:00Z", ...(u ? { usuario: u } : {}) };
            return route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "Set-Cookie": cookiesSesion(`s:${correo}`) },
                body: JSON.stringify(respuesta),
            });
        }

        const leido = usuarios.find((x) => x.correo === correoSesion);
        if (!leido) {
            return problema(route, { type: "urn:iris:problema:no_autenticado", title: "No autenticado", status: 401 });
        }
        const actual = cuenta.ver(leido);
        // Contraseña temporal: todo salvo /yo, cambiarla y salir responde 403 (identidad/middleware.go).
        if (await cuenta.cortar(route, actual, metodo, ruta)) {
            return;
        }
        const permisos = [
            ...(permisosPorCorreo[actual.correo] ?? []),
            ...(opciones.chat && actual.correo === ADMIN.correo ? PERMISOS_CHAT : []),
            ...(opciones.pagos && actual.correo === ADMIN.correo ? PERMISOS_PAGOS.filter((p) => !pagos.sinPermisos.includes(p)) : []),
            ...(opciones.pagos && actual.correo === AGENTE_CONV.correo ? PERMISOS_ABRIR_ARGOS : []),
            ...(opciones.voz && (permisosPorCorreo[actual.correo] ?? []).includes("conversaciones.responder")
                ? PERMISOS_LLAMADAS.filter((p) => !(opciones.voz?.soloLlama && actual.correo === ADMIN.correo && p === "llamadas.contestar"))
                : []),
            // E1b: llamar es de quien supervisa (aquí, Ana); pedir el permiso, de cualquiera que atiende.
            ...(opciones.voz?.salientes && (permisosPorCorreo[actual.correo] ?? []).includes("conversaciones.responder") ? [PERMISO_PEDIR] : []),
            ...(opciones.voz?.salientes && actual.correo === ADMIN.correo ? [PERMISO_LLAMAR] : []),
            ...(opciones.voz && !opciones.voz.soloAtender && actual.correo === ADMIN.correo ? PERMISOS_VOZ_ADMIN : []),
            ...(opciones.voz?.soloAtender && opciones.voz.desbloquear && actual.correo === ADMIN.correo ? (["llamadas.desbloquear_numero"] satisfies Permiso[]) : []),
            ...(opciones.correo && (actual.correo === ADMIN.correo || actual.correo === SUPERVISOR_ZONA.correo) ? PERMISOS_CORREO : []),
            ...(opciones.correo && actual.correo === CONSULTA.correo ? PERMISOS_CORREO.slice(0, 1) : []),
            ...(opciones.legal && actual.correo === ADMIN.correo ? PERMISOS_LEGAL : []),
            ...(opciones.apariencia && actual.correo === ADMIN.correo ? PERMISOS_APARIENCIA : []),
            ...(opciones.apariencia && actual.correo === CONSULTA.correo ? (["apariencia.ver", "empresas.todas"] satisfies Permiso[]) : []),
            ...(opciones.sistema && actual.correo === ADMIN.correo ? PERMISOS_SISTEMA : []),
            ...(opciones.actividad && actual.correo === ADMIN.correo ? (["actividad.ver"] satisfies Permiso[]) : []),
            ...(opciones.ajustesCampo && actual.correo === ADMIN.correo ? (["campo.configurar"] satisfies Permiso[]) : []),
            // Zoe tiene el permiso de ver la salud, pero no opera en todas las empresas: la API le dice 403.
            ...(opciones.sistema && actual.correo === SUPERVISOR_ZONA.correo ? PERMISOS_SISTEMA.slice(0, 1) : []),
            ...(opciones.legal && (actual.correo === CONSULTA.correo || actual.correo === SUPERVISOR_ZONA.correo) ? PERMISOS_LEGAL.slice(0, 1) : []),
            ...(opciones.legal && actual.correo === CONSULTA.correo ? (["empresas.todas"] satisfies Permiso[]) : []),
            ...(opciones.servidorIa && actual.correo === ADMIN.correo ? [PERMISO_SIA_VER, PERMISO_SIA_ADMINISTRAR] : []),
            ...(opciones.plantillasWA && actual.correo === ADMIN.correo ? PERMISOS_PLANTILLAS_WA : []),
            ...(opciones.plantillasWA && actual.correo === SOPORTE.correo ? PERMISOS_PLANTILLAS_WA_SOPORTE : []),
            ...(opciones.centralita && actual.correo === ADMIN.correo
                ? (["centralita.configurar", "centralita.asignar_extension", "llamadas.ver", "llamadas.anotar"] satisfies Permiso[]).filter((p) => !(opciones.centralita?.sinConfigurar && p === "centralita.configurar"))
                : []),
            ...(opciones.telefono && actual.correo === ADMIN.correo ? (["centralita.llamar", "centralita.transferir"] satisfies Permiso[]) : []),
            ...(opciones.directorio && actual.correo === ADMIN.correo ? (["clientes.directorio", "integraciones.abrir_argos"] satisfies Permiso[]) : []),
            ...(opciones.seguridad && (actual.correo === ADMIN.correo || actual.correo === ELENA.correo) ? (["seguridad.ver", "seguridad.configurar"] satisfies Permiso[]) : []),
            ...(opciones.servidorIa?.soloUso && actual.correo === LECTOR.correo ? [PERMISO_SIA_VER_USO] : []),
            ...(opciones.servidorIa && actual.correo === SUPERVISOR_ZONA.correo ? (opciones.servidorIa.zonaAdministra ? [PERMISO_SIA_VER, PERMISO_SIA_ADMINISTRAR] : [PERMISO_SIA_VER_USO]) : []),
        ].filter((p) => !opciones.sinPermisos?.includes(p));
        // Administrador sin MFA con «exigir MFA a los administradores»: solo puede configurarlo.
        const mfaPorConfigurar = seguridad.limitada(actual, permisos.some((p) => p === "usuarios.crear" || p === "empresas.todas"));
        if (await seguridad.cortar(route, mfaPorConfigurar, metodo, ruta)) {
            return;
        }
        if (await sso.manejar({ route, metodo, ruta, actual, puede: (p) => permisos.includes(p), cuerpo, cookies, idempotencia: cabeceras["idempotency-key"] })) {
            return;
        }

        // Empresa activa, como identidad.MiddlewareEmpresa (i1.md).
        const cabeceraEmpresa = cabeceras["x-iris-empresa"];
        let activa: Schema<"EmpresaResumen"> | undefined;
        if (cabeceraEmpresa !== undefined) {
            activa = empresas.find((e) => String(e.id) === cabeceraEmpresa);
            if (!activa) {
                return problema(route, { type: "urn:iris:problema:empresa_no_permitida", title: "Empresa no permitida", status: 403, detail: "No operas en esa empresa" });
            }
        } else if (empresas.length === 1) {
            activa = empresas[0];
        }
        const modo: Schema<"Yo">["modoEmpresa"] = !hayRegistradas ? "sin_conector" : empresas.length === 0 ? "sin_empresa" : activa ? "activa" : "por_elegir";
        if (OPERATIVAS.some((r) => ruta.startsWith(r))) {
            if (modo === "sin_empresa") {
                return problema(route, { type: "urn:iris:problema:sin_empresa", title: "Sin empresa", status: 403, detail: "No tienes empresas asignadas" });
            }
            if (modo === "por_elegir") {
                return problema(route, { type: "urn:iris:problema:empresa_requerida", title: "Elige una empresa", status: 422, detail: "Indica la empresa con X-Iris-Empresa" });
            }
        }
        const empresaId = activa?.id ?? null;
        const visibles = esc.tickets.filter((t) => t.empresaId === empresaId);
        const puede = (p: Permiso) => permisos.includes(p);
        const prohibido = () => problema(route, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
        const noEncontrado = () => problema(route, { type: "urn:iris:problema:no_encontrado", title: "No encontrado", status: 404 });

        if (metodo === "DELETE" && ruta === "/api/v1/sesion") {
            return route.fulfill({
                status: 204,
                headers: {
                    "Set-Cookie": [
                        "iris_sesion=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
                        "iris_csrf=; Path=/; Max-Age=0; SameSite=Lax",
                    ].join("\n"),
                },
            });
        }
        // Campana del panel (§16.9): avisos personales de la empresa activa.
        if (metodo === "GET" && ruta === "/api/v1/yo/avisos") {
            const solo = url.searchParams.get("soloNoLeidos") === "true";
            const data = avisosPanel.filter((a) => !solo || !a.leido).sort((a, b) => b.id - a.id);
            return route.fulfill({ json: { data, nextCursor: null } satisfies Schema<"PaginaAvisoPanel"> });
        }
        if (metodo === "GET" && ruta === "/api/v1/yo/avisos/resumen") {
            return route.fulfill({ json: { noLeidos: avisosPanel.filter((a) => !a.leido).length } satisfies Schema<"ResumenAvisos"> });
        }
        if (metodo === "POST" && ruta === "/api/v1/yo/avisos/leer-todos") {
            const ahora = new Date().toISOString();
            let leidos = 0;
            for (const a of avisosPanel) {
                if (!a.leido) {
                    a.leido = true;
                    a.leidoEn = ahora;
                    leidos += 1;
                }
            }
            return route.fulfill({ json: { leidos } satisfies Schema<"AvisosLeidos"> });
        }
        const leerAviso = /^\/api\/v1\/yo\/avisos\/(\d+)\/leer$/.exec(ruta);
        if (metodo === "POST" && leerAviso) {
            const a = avisosPanel.find((x) => x.id === Number(leerAviso[1]));
            if (!a) return problema(route, { type: "urn:iris:problema:no_encontrado", title: "No encontrado", status: 404 });
            if (!a.leido) {
                a.leido = true;
                a.leidoEn = new Date().toISOString();
            }
            return route.fulfill({ json: a });
        }
        if (metodo === "GET" && ruta === "/api/v1/yo") {
            const yo: Schema<"Yo"> = {
                actor: "usuario",
                usuario: actual,
                permisos,
                empresas,
                ...(activa ? { empresaActiva: activa } : {}),
                modoEmpresa: modo,
                todasLasEmpresas: puede("empresas.todas"),
                hayDatosSinEmpresa: hayDatosSinEmpresa && puede("empresas.adoptar"),
                mfaPorConfigurar,
                // Como la API: solo con el permiso, y si la instalación tiene el directorio.
                ...(opciones.directorio && puede("clientes.directorio") && !SIN_DIRECTORIO.has(opciones.directorio.motivo ?? "") ? { directorio: true } : {}),
            };
            return route.fulfill({ json: yo });
        }
        if (metodo === "GET" && ruta === "/api/v1/usuarios") {
            if (!permisos.includes("usuarios.ver")) {
                return problema(route, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
            }
            const visible = (u: Schema<"Usuario">) => !cuenta.fueraDeAlcance(u.id);
            const q = url.searchParams.get("q")?.toLowerCase();
            if (q) {
                const data = listables.map(cuenta.ver).filter((u) => visible(u) && (u.correo.toLowerCase().includes(q) || u.nombre.toLowerCase().includes(q)));
                return route.fulfill({ json: { data, nextCursor: null } satisfies Schema<"PaginaUsuario"> });
            }
            const pagina = url.searchParams.get("cursor") === PAGINA_1.nextCursor ? PAGINA_2 : PAGINA_1;
            return route.fulfill({ json: { ...pagina, data: (pagina.data ?? []).map(cuenta.ver).filter(visible) } satisfies Schema<"PaginaUsuario"> });
        }
        if (await cuenta.manejar({ route, metodo, ruta, actual, puede: (p) => permisos.includes(p), cuerpo, idempotencia: cabeceras["idempotency-key"] })) {
            return;
        }
        if (await seguridad.manejar({ route, metodo, ruta, actual, puede, cuerpo, idempotencia: cabeceras["idempotency-key"] })) {
            return;
        }

        const adopcion = /^\/api\/v1\/empresas\/(\d+)\/adoptar-sin-empresa$/.exec(ruta);
        if (metodo === "POST" && adopcion) {
            if (!puede("empresas.adoptar")) return prohibido();
            hayDatosSinEmpresa = false;
            const datos: Schema<"DatosAdoptados"> = { empresaId: Number(adopcion[1]), filas: { "soporte.tickets": 12, "soporte.ticket_mensajes": 30, "soporte.ticket_eventos": 41 }, total: 83 };
            return route.fulfill({ json: datos });
        }

        if (metodo === "GET" && ruta === "/api/v1/categorias") {
            if (!puede("tickets.ver")) return prohibido();
            return route.fulfill({ json: { data: CATEGORIAS, nextCursor: null } satisfies Schema<"PaginaCategoria"> });
        }

        if (metodo === "GET" && ruta === "/api/v1/integraciones/enlaces") {
            if (!puede("clientes.ver") && !puede("integraciones.abrir_argos")) return prohibido();
            return route.fulfill({ json: opciones.enlaces ?? ({} satisfies Schema<"EnlacesExternos">) });
        }

        if (metodo === "GET" && ruta === "/api/v1/actividad") {
            if (!puede("actividad.ver")) return prohibido();
            if (opciones.actividad?.falla) return problema(route, { type: "urn:iris:problema:error_interno", title: "Error del servidor", status: 500 });
            return route.fulfill({ json: { data: opciones.actividad?.filas ?? [], nextCursor: null } satisfies Schema<"PaginaActividadReciente"> });
        }

        if (ruta.startsWith("/api/v1/sistema/") && (await sistema.manejar({ route, metodo, ruta, idempotencia: cabeceras["idempotency-key"], puede: (p) => permisos.includes(p as Permiso) && (permisos.includes("empresas.todas") || modo === "sin_conector") }))) {
            return;
        }

        if (
            ruta.startsWith("/api/v1/apariencia") &&
            (await apariencia.manejar({
                route,
                req,
                metodo,
                ruta,
                cuerpo,
                idempotencia: cabeceras["idempotency-key"],
                puede: (p) => puede(p as Permiso),
                sinLimiteDeEmpresa: puede("empresas.todas") || modo === "sin_conector",
            }))
        ) {
            return;
        }

        if (
            ruta.startsWith("/api/v1/datos-legales") &&
            (await legal.manejar({
                route,
                metodo,
                ruta,
                cuerpo: (cuerpo ?? {}) as Record<string, unknown>,
                idempotencia: cabeceras["idempotency-key"],
                puedeVer: puede(PERMISOS_LEGAL[0]),
                puedeConfigurar: puede(PERMISOS_LEGAL[1]),
                sinLimiteDeEmpresa: puede("empresas.todas") || modo === "sin_conector",
            }))
        ) {
            return;
        }

        if (
            ruta.startsWith("/api/v1/correo-sistema/") &&
            (await correo.manejar({
                route,
                metodo,
                ruta,
                cuerpo: (cuerpo ?? {}) as Record<string, unknown>,
                idempotencia: cabeceras["idempotency-key"],
                puedeVer: puede(PERMISO_VER_CORREO),
                puedeConfigurar: puede(PERMISO_CONFIGURAR_CORREO),
                // Como el servidor: el global lo ve quien opera en todas las empresas, o cualquiera en una instalación sin empresas.
                sinLimiteDeEmpresa: puede("empresas.todas") || modo === "sin_conector",
                empresaActiva: empresaId,
            }))
        ) {
            return;
        }

        if (ruta.startsWith("/api/v1/buzones")) {
            buzones ??= buzonesIniciales(empresaId);
            const lista = buzones;
            const m = /^\/api\/v1\/buzones(?:\/(\d+)(?:\/([a-z]+))?)?$/.exec(ruta);
            if (!m) return noEncontrado();
            const b = m[1] ? lista.find((x) => x.id === Number(m[1]) && x.empresaId === empresaId) : undefined;
            const sub = m[2];
            if (metodo === "GET") {
                if (!puede("buzones.ver")) return prohibido();
                if (!m[1]) return route.fulfill({ json: { data: lista.filter((x) => x.empresaId === empresaId), nextCursor: null } satisfies Schema<"PaginaBuzon"> });
                return b ? route.fulfill({ json: b }) : noEncontrado();
            }
            const permiso: Permiso = !m[1] ? "buzones.crear" : sub === "probar" ? "buzones.editar" : (`buzones.${sub ?? ""}` as Permiso);
            if (!puede(permiso)) return prohibido();
            if (alcanceDeZona.has(actual.correo)) {
                return problema(route, { type: "urn:iris:problema:prohibido", title: "Permiso insuficiente", status: 403, detail: `El permiso ${permiso} debe tener alcance global (sin zona ni cuadrilla)` });
            }
            if (!cabeceras["idempotency-key"]) {
                return problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
            }
            const contrasenaRequerida = (campo: string) =>
                problema(route, {
                    type: "urn:iris:problema:validacion",
                    title: "Datos inválidos",
                    status: 422,
                    errors: [{ field: campo, message: "Escribe la contraseña (es nueva o cambió el servidor o el usuario)" }],
                });
            const ahoraIso = new Date().toISOString();
            if (!m[1]) {
                const e = cuerpo as Schema<"EntradaCrearBuzon">;
                if (!e.imap.contrasena) return contrasenaRequerida("imap.contrasena");
                const nuevo: Schema<"Buzon"> = {
                    id: siguienteBuzon++,
                    empresaId,
                    nombre: e.nombre,
                    correo: e.correo,
                    imap: { host: e.imap.host, puerto: e.imap.puerto, tls: e.imap.tls, usuario: e.imap.usuario, carpeta: e.imap.carpeta ?? "INBOX", carpetaProcesados: e.imap.carpetaProcesados ?? null },
                    ...(e.smtp ? { smtp: { host: e.smtp.host, puerto: e.smtp.puerto, tls: e.smtp.tls, usuario: e.smtp.usuario ?? null } } : {}),
                    categoriaId: e.categoriaId ?? null,
                    prioridad: e.prioridad ?? "media",
                    authservId: e.authservId || null,
                    activo: false,
                    ultimaLecturaEn: null,
                    ultimoError: null,
                    version: 1,
                    creadoEn: ahoraIso,
                    actualizadoEn: ahoraIso,
                };
                lista.push(nuevo);
                return route.fulfill({ status: 201, json: nuevo });
            }
            if (!b) return noEncontrado();
            if (sub === "probar") {
                return route.fulfill({ json: resultadoPrueba(b) });
            }
            const version = (cuerpo as { version?: number } | undefined)?.version;
            if (version !== b.version) {
                return problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409, detail: "El buzón cambió desde que lo leíste" });
            }
            if (sub === "editar") {
                const e = cuerpo as Schema<"EntradaEditarBuzon">;
                const cambiaImap = e.imap.host !== b.imap.host || e.imap.puerto !== b.imap.puerto || e.imap.tls !== b.imap.tls || e.imap.usuario !== b.imap.usuario;
                if (cambiaImap && !e.imap.contrasena) return contrasenaRequerida("imap.contrasena");
                Object.assign(b, {
                    nombre: e.nombre,
                    correo: e.correo,
                    imap: { host: e.imap.host, puerto: e.imap.puerto, tls: e.imap.tls, usuario: e.imap.usuario, carpeta: e.imap.carpeta ?? "INBOX", carpetaProcesados: e.imap.carpetaProcesados ?? null },
                    smtp: e.smtp ? { host: e.smtp.host, puerto: e.smtp.puerto, tls: e.smtp.tls, usuario: e.smtp.usuario ?? null } : undefined,
                    categoriaId: e.categoriaId ?? null,
                    prioridad: e.prioridad ?? "media",
                    authservId: e.authservId || null,
                } satisfies Partial<Schema<"Buzon">>);
            } else if (sub === "activar" || sub === "desactivar") {
                b.activo = sub === "activar";
            } else {
                return noEncontrado();
            }
            b.version++;
            b.actualizadoEn = ahoraIso;
            return route.fulfill({ json: b });
        }

        if (await directorio.manejar({ route, metodo, ruta, cuerpo, puede, visibles })) {
            return;
        }
        if (ruta.startsWith("/api/v1/clientes")) {
            if (!puede("clientes.ver")) return prohibido();
            if (opciones.conectorApagado) {
                return problema(route, { type: "urn:iris:problema:conector_apagado", title: "Conector con Argos apagado", status: 503, detail: "No hay un conector de Argos activo" }, { "Retry-After": "60" });
            }
            if (ruta === "/api/v1/clientes") {
                const q = (url.searchParams.get("q") ?? "").toLowerCase();
                // «falla»: el primer intento responde 500 (el selector muestra «Reintentar»).
                if (q === "falla" && busquedasFallidas++ === 0) {
                    return problema(route, { type: "urn:iris:problema:interno", title: "Error del servidor", status: 500, detail: "Falló la búsqueda" });
                }
                const conServicios = url.searchParams.get("servicios") === "true";
                const data = [...CLIENTES, ...(opciones.directorio ? [JUAN_PROPIO] : [])].filter(
                    (c) => c.nombre.toLowerCase().includes(q) || c.codigo.toLowerCase().includes(q) || c.telefono.replace(/\s/g, "").includes(q.replace(/\s/g, "")),
                ).map((c) => (conServicios ? { ...c, servicios: serviciosDe(c.id).map((s) => recortarServicio(s, puede)) } : c));
                return route.fulfill({ json: { data, nextCursor: null, stale: false } satisfies Schema<"ResultadoBusqueda"> });
            }
            if (ruta === "/api/v1/clientes/resolver-ip") {
                // La IP es un dato de red (contrato con Argos 0.8.0 §2.4).
                if (!puede("servicios.ver_red")) return prohibido();
                const ip = url.searchParams.get("ip") ?? "";
                const s = CLIENTES.flatMap((c) => serviciosDe(c.id)).find((x) => x.ip === ip);
                if (!s) return noEncontrado();
                return route.fulfill({ json: { ip, clienteId: s.clienteId, servicioId: s.id, empresaId: s.empresaId, fuente: "argos", stale: false } satisfies Schema<"IPResuelta"> });
            }
            const id = Number(ruta.split("/").pop());
            if (opciones.directorio && id === JUAN_PROPIO.id) {
                const base = ficha(501, false);
                return base ? route.fulfill({ json: { ...base, cliente: JUAN_PROPIO, servicios: [] } satisfies Schema<"Ficha"> }) : noEncontrado();
            }
            // ?refrescar=true: Argos responde y la instantánea queda al día; con el 502, la cuota de
            // lecturas a pedido está agotada (refrescoOmitido) y vuelve la misma instantánea.
            const refrescar = url.searchParams.get("refrescar") === "true";
            const f = refrescar && id === 502 ? { ...ficha(id, false), refrescoOmitido: "cuota" as const } : refrescar ? ficha(id, false, new Date().toISOString()) : ficha(id, id === 502);
            return f ? route.fulfill({ json: { ...f, servicios: (f.servicios ?? []).map((s) => recortarServicio(s, puede)) } }) : noEncontrado();
        }

        if (await plantillas.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], puede, hayEmpresas: hayRegistradas, empresaId })) {
            return;
        }
        if (await comercial.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], actual, puede })) {
            return;
        }
        if (await encuestas.manejar({ route, metodo, ruta, query: url.searchParams, puede })) {
            return;
        }
        enlaceActor.id = actual.id;
        enlaceNombre.nombre = actual.nombre;
        if (await pagos.manejar({ route, metodo, ruta, cuerpo, idempotencia: cabeceras["idempotency-key"], puede })) {
            return;
        }
        if (await meta.manejar({ route, metodo, ruta, cuerpo, idempotencia: cabeceras["idempotency-key"], puede, empresaId })) {
            return;
        }
        // Teléfono de Iris (E4c): sin la opción, nadie lo tiene (el panel lo pregunta siempre).
        if (metodo === "GET" && ruta === "/api/v1/mensajeria/telefono" && !opciones.telefono) {
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ disponible: false, motivo: "sin_extension", extension: null, dispositivos: null, puede: { llamar: false, transferir: false, recibir: false }, limite: { porDia: 0, usadasHoy: 0 }, guardia: { activa: false, estado: null, motivo: null, venceEn: null } } satisfies Schema<"TelefonoMio">),
            });
            return;
        }
        if (opciones.telefono && (await telefono.manejar({ route, metodo, ruta, cuerpo }))) {
            return;
        }
        // Sin la opción, nadie tiene extensión (el panel lo pregunta siempre).
        if (metodo === "GET" && ruta === "/api/v1/mensajeria/centralita/mi-extension" && !opciones.centralita) {
            await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ extension: null, centralitaId: null, estado: null, tipo: null }) });
            return;
        }
        if (opciones.centralita && (await centralita.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, actor: actual.id, puede }))) {
            return;
        }
        if (opciones.plantillasWA && (await plantillasWA.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, puede }))) {
            return;
        }
        if (opciones.servidorIa && (await servidorIa.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], puede, empresas, empresaId }))) {
            return;
        }
        if (await voz.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], puede })) {
            return;
        }
        if (await numeros.manejar({ route, metodo, ruta, cuerpo, idempotencia: cabeceras["idempotency-key"], puede, empresaId })) {
            return;
        }
        if (await conversaciones.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], puede })) {
            return;
        }
        if (await reportes.manejar({ route, metodo, ruta, query: url.searchParams, puede })) {
            return;
        }
        if (await equipo.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, puede })) {
            return;
        }
        if (await agenda.manejar({ route, metodo, ruta, query: url.searchParams, puede, empresaId, cuerpo })) {
            return;
        }
        if (await rutas.manejar({ route, metodo, ruta, query: url.searchParams, cuerpo, idempotencia: cabeceras["idempotency-key"], puede, empresaId })) {
            return;
        }

        if (
            await ordenes.manejar({
                route,
                metodo,
                ruta,
                query: url.searchParams,
                cuerpo,
                idempotencia: cabeceras["idempotency-key"],
                actual,
                puede,
                empresaId,
                tickets: visibles,
            })
        ) {
            return;
        }

        if (ruta === "/api/v1/tickets/resumen" && metodo === "GET") {
            if (!puede("tickets.ver")) return prohibido();
            return route.fulfill({ json: resumenTickets(visibles, actual.id, Date.now()) });
        }

        if (ruta === "/api/v1/tickets") {
            if (metodo === "GET") {
                if (!puede("tickets.ver")) return prohibido();
                const q = url.searchParams;
                // El historial de un cliente externo va con el trío completo (contrato §16).
                const trio = ["servidorUid", "clienteExternoEmpresaId", "clienteExternoId"].filter((k) => q.get(k));
                if (trio.length > 0 && (trio.length < 3 || q.get("clienteId"))) {
                    return problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "servidorUid", message: "van los tres juntos" }] });
                }
                // La API lee los arreglos separados por coma (explode=false): `estado=nuevo,abierto`.
                if (q.getAll("estado").length > 1 || q.getAll("prioridad").length > 1) {
                    return problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, detail: "estado repetido" });
                }
                const estados = q.get("estado")?.split(",");
                const prioridades = q.get("prioridad")?.split(",");
                const texto = q.get("q")?.toLowerCase();
                let lista = visibles
                    .filter((t) => !estados || estados.includes(t.estado))
                    .filter((t) => !prioridades || prioridades.includes(t.prioridad))
                    .filter((t) => !q.get("categoriaId") || t.categoriaId === Number(q.get("categoriaId")))
                    .filter((t) => !q.get("asignadoA") || t.asignadoA === Number(q.get("asignadoA")))
                    .filter((t) => !q.get("clienteId") || t.clienteId === Number(q.get("clienteId")))
                    .filter((t) => !q.get("servidorUid") || deExterno(t, q))
                    .filter((t) => q.get("sinAsignar") !== "true" || t.asignadoA === null)
                    .filter((t) => !q.get("ticketPadreId") || t.ticketPadreId === Number(q.get("ticketPadreId")))
                    .filter((t) => !texto || t.numero.toLowerCase().includes(texto) || t.asunto.toLowerCase().includes(texto))
                    // El orden es cosa de la API (id desc); aquí ascendente para que los casos de SLA salgan en la primera página.
                    .sort((a, b) => a.id - b.id);
                const desde = Number(q.get("cursor")?.replace("c:", "") ?? 0);
                const limite = Number(q.get("limit") ?? 50);
                lista = lista.slice(desde, desde + limite + 1);
                const hayMas = lista.length > limite;
                const pagina: Schema<"PaginaTicket"> = { data: lista.slice(0, limite), nextCursor: hayMas ? `c:${desde + limite}` : null };
                return route.fulfill({ json: pagina });
            }
            if (metodo === "POST") {
                if (!puede("tickets.crear")) return prohibido();
                const entrada = cuerpo as Schema<"EntradaCrearTicket">;
                if (!entrada.asunto || entrada.asunto.length < 3) {
                    return problema(route, { type: "urn:iris:problema:validacion", title: "Datos inválidos", status: 422, errors: [{ field: "body.asunto", message: "mínimo 3 caracteres" }] });
                }
                const externo = entrada.clienteExterno ? directorio.copiaDe(entrada.clienteExterno) : undefined;
                const id = siguienteTicket++;
                const ahora = new Date().toISOString();
                const base = esc.tickets[4];
                if (!base) return noEncontrado();
                const nuevo: Schema<"Ticket"> = {
                    ...base,
                    id,
                    numero: `TK-${String(id).padStart(6, "0")}`,
                    empresaId,
                    asunto: entrada.asunto,
                    prioridad: entrada.prioridad ?? "media",
                    categoriaId: entrada.categoriaId ?? null,
                    clienteId: entrada.clienteId ?? null,
                    contacto: {
                        nombre: entrada.contacto?.nombre ?? externo?.nombre ?? null,
                        telefono: entrada.contacto?.telefono ?? externo?.telefono ?? null,
                        correo: entrada.contacto?.correo ?? externo?.correo ?? null,
                        verificado: true,
                    },
                    ...(externo ? { soloAtencion: true, clienteExterno: externo } : {}),
                    estado: "nuevo",
                    asignadoA: null,
                    version: 1,
                    creadoEn: ahora,
                    actualizadoEn: ahora,
                };
                esc.tickets.push(nuevo);
                esc.eventos.push({ id: 5000 + id, ticketId: id, tipo: "creado", de: null, a: "nuevo", motivo: null, datos: {}, actorTipo: "usuario", actorId: actual.id, actorNombre: actual.nombre, creadoEn: ahora });
                if (entrada.descripcion) {
                    esc.mensajes.push({ id: 5000 + id, ticketId: id, publico: true, autorTipo: "usuario", autorId: actual.id, autorNombre: actual.nombre, canal: "panel", cuerpo: entrada.descripcion, adjuntos: null, creadoEn: ahora });
                }
                return route.fulfill({ status: 201, json: nuevo });
            }
        }

        const deTicket = /^\/api\/v1\/tickets\/(\d+)(?:\/([a-z-]+))?$/.exec(ruta);
        if (deTicket) {
            if (!puede("tickets.ver")) return prohibido();
            const t = visibles.find((x) => x.id === Number(deTicket[1]));
            if (!t) return noEncontrado();
            const sub = deTicket[2];
            if (metodo === "GET" && !sub) {
                return route.fulfill({ json: t });
            }
            if (metodo === "GET" && sub === "mensajes") {
                const soloPublicos = url.searchParams.get("soloPublicos") === "true" || !puede("tickets.ver_notas");
                const data = esc.mensajes.filter((m) => m.ticketId === t.id && (m.publico || !soloPublicos));
                return route.fulfill({ json: { data, nextCursor: null } satisfies Schema<"PaginaMensaje"> });
            }
            if (metodo === "GET" && sub === "eventos") {
                const data = esc.eventos.filter((e) => e.ticketId === t.id);
                return route.fulfill({ json: { data, nextCursor: null } satisfies Schema<"PaginaEventoTicket"> });
            }
            if (metodo === "POST" && sub) {
                const permiso = `tickets.${sub.replaceAll("-", "_")}` as Permiso;
                if (!puede(permiso)) return prohibido();
                if (!cabeceras["idempotency-key"]) {
                    return problema(route, { type: "urn:iris:problema:validacion", title: "Falta Idempotency-Key", status: 422 });
                }
                const r = aplicarAccion(esc, t, sub, (cuerpo ?? {}) as Record<string, unknown>, actual);
                return route.fulfill({ status: r.estado, contentType: r.estado >= 400 ? "application/problem+json" : "application/json", body: JSON.stringify(r.cuerpo) });
            }
        }
        return noEncontrado();
    });
    // Después de la ruta general: atiende primero `/mensajeria/chat/*`.
    const chat = opciones.chat ? await simularChatPanel(page, (p) => orden.push(p)) : null;

    return {
        chat,
        numeros: { resultados: numeros.resultados, cuerpos: numeros.cuerpos, secretos: numeros.secretos, ultimoCreado: numeros.ultimoCreado, marcarPorEnvio: numeros.marcarPorEnvio },
        meta: { conexion: meta.conexion, cuerpos: meta.cuerpos, prestamos: meta.prestamos, resultadoQr: meta.resultadoQr },
        directorio,
        mutaciones,
        peticiones,
        correo,
        legal,
        apariencia,
        sistema: sistema.api,
        avisosPanel,
        orden,
        tickets: esc.tickets,
        dejarDeResponder: (prefijo) => {
            for (const x of problemas) if (x.prefijo === prefijo) x.n = 0;
        },
        responderProblema: (prefijo, p, n, opciones) => {
            problemas.push({ prefijo, p, n, exacta: opciones?.exacta === true });
        },
        cambiarVersionBuzon: (buzonId) => {
            const b = buzones?.find((x) => x.id === buzonId);
            if (b) b.version++;
        },
        cambiarVersion: (ticketId) => {
            const t = esc.tickets.find((x) => x.id === ticketId);
            if (t) {
                t.version++;
                t.prioridad = "alta";
            }
        },
        fallar: (ruta, n) => {
            fallos.set(ruta, n);
        },
        ordenes: ordenes.escenario,
        agenda: agenda.escenario,
        equipo: { tecnicos: equipo.tecnicos, cuadrillas: equipo.cuadrillas, zonas: equipo.zonas, candidatos: equipo.candidatos, cambiarVersionTecnico: equipo.cambiarVersionTecnico, argos: equipo.argos },
        rutas: rutas.rutas,
        plantillas: { plantillas: plantillas.plantillas, cambiarVersion: plantillas.cambiarVersion, agregarRelleno: plantillas.agregarRelleno },
        comercial: { escenario: comercial.escenario, cambiarVersion: comercial.cambiarVersion },
        reportes: { exportacionExcedida: reportes.exportacionExcedida },
        seguridad: { ediciones: seguridad.ediciones, ajustes: () => seguridad.ajustes },
        sso: {
            canjes: sso.canjes,
            vinculaciones: sso.vinculaciones,
            vinculos: sso.vinculos,
            conectores: sso.conectores,
            revisiones: sso.revisiones,
            eliminaciones: sso.eliminaciones,
            autorizaciones: sso.autorizaciones,
            completados: sso.completados,
            enProceso: sso.enProceso,
            sesionesSSO: sso.sesionesSSO,
            reautenticaciones: () => sso.reautenticaciones,
            descartes: () => sso.descartes,
        },
        conversaciones,
        voz,
        servidorIa,
        plantillasWA,
        centralita,
        telefono,
        flujoAbierto: conversaciones.flujoAbierto,
        pagos,
        encuestas: { encuestas: encuestas.encuestas, publicasConSesion: encuestas.publicasConSesion, respuestas: encuestas.respuestas, enlacesPedidos: encuestas.enlacesPedidos },
        cuenta: { cambiarVersion: cuenta.cambiarVersion, sacarDelAlcance: cuenta.sacarDelAlcance, reinicios: cuenta.reinicios, restablecimientos: cuenta.restablecimientos, tokens: cuenta.tokens, cortes: cuenta.cortes },
        cambiarVersionOrden: (ordenId) => {
            const o = ordenes.escenario.ordenes.find((x) => x.id === ordenId);
            if (o) o.version++;
        },
        cambiarVersionPendiente: (pendienteId) => {
            const p = ordenes.escenario.pendientes.find((x) => x.id === pendienteId);
            if (p) p.version++;
        },
    };
}
