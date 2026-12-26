import {
    Activity,
    BookOpen,
    CalendarClock,
    ClipboardList,
    Cloud,
    Cpu,
    DatabaseZap,
    Gauge,
    HardDrive,
    History,
    Inbox,
    KeyRound,
    Mail,
    MailCheck,
    Map as IconoMapa,
    MessageSquareText,
    Palette,
    Phone,
    PhoneCall,
    Plug,
    Scale,
    Settings2,
    ShieldCheck,
    Smartphone,
    Sparkles,
    Tags,
    TimerReset,
    UserRound,
    Users,
    Wrench,
    Zap,
    CalendarCheck,
    CalendarRange,
    PlugZap,
    type LucideIcon,
} from "lucide-react";
import { coincideBusqueda } from "@iris/ui";
import { PERMISO_CONFIGURAR_ASISTENTE } from "@/lib/asistente/permisos";
import { PERMISOS_CUADRILLAS, PERMISOS_ZONAS } from "@/lib/agenda/permisos";
import { PERMISO_CONFIGURAR_CORREO, PERMISO_VER_CORREO } from "@/lib/correo/tipos";
import { PERMISO_CONEXION_META } from "@/lib/meta/tipos";
import type { Permiso } from "@/lib/menu";
import { PERMISO_VER as PERMISO_VER_PLANTILLAS_WA } from "@/lib/plantillas-whatsapp/tipos";
import { PERMISO_VER_ALMACENAMIENTO, PERMISO_VER_SALUD } from "@/lib/sistema/permisos";
import { PERMISO_VER as PERMISO_VER_SERVIDOR_IA, PERMISO_VER_USO as PERMISO_VER_USO_IA } from "@/lib/servidor-ia/tipos";

// Sin importar módulos que lean la sesión o la API (apariencia y legal): el menú lee este catálogo
// y esos módulos leen el menú. Sus permisos van escritos aquí; la prueba los compara con el enum del
// OpenAPI y con lo que pide cada `page.tsx`.
const PERMISO_VER_APARIENCIA = "apariencia.ver" satisfies Permiso;
const PERMISO_VER_LEGAL = "datos_legales.ver" satisfies Permiso;
const PERMISO_CONFIGURAR_LEGAL = "datos_legales.configurar" satisfies Permiso;

/*
 * Catálogo único de Ajustes (fase 2 del rediseño, reglas de Argos): cada pantalla aparece una sola
 * vez, con su grupo, sus palabras clave y sus permisos. Lo leen la lista lateral de Ajustes
 * (`MarcoAjustes` + `ListaAjustes`, también el índice del teléfono), su buscador, el buscador global
 * (Ctrl K), las migas («Ajustes › Grupo › Pantalla»), el manual y la entrada «Ajustes» del menú
 * (que se muestra si hay al menos una pantalla permitida). Las rutas no cambian.
 */

/** Grupos por tarea, en este orden (§A.4 de la auditoría de interfaz). */
export type GrupoAjustes = "equipo" | "atencion" | "whatsapp" | "telefono" | "correo" | "asistente" | "campo" | "sistema";

export const GRUPOS_AJUSTES: readonly { id: GrupoAjustes; titulo: string }[] = [
    { id: "equipo", titulo: "Equipo y accesos" },
    { id: "atencion", titulo: "Atención y bandeja" },
    { id: "whatsapp", titulo: "WhatsApp" },
    { id: "telefono", titulo: "Teléfono y llamadas" },
    { id: "correo", titulo: "Correo" },
    { id: "asistente", titulo: "Asistente de IA" },
    { id: "campo", titulo: "Órdenes y campo" },
    { id: "sistema", titulo: "Conexiones y sistema" },
];

export type PantallaAjustes = {
    /** Identificador estable (`roles`, `asistente-limites`): lo usan las pantallas y la última recordada. */
    id: string;
    href: string;
    titulo: string;
    /** Una frase: para qué sirve. Se muestra bajo el título y en el buscador. */
    descripcion: string;
    grupo: GrupoAjustes;
    icono: LucideIcon;
    /** Otras palabras con que alguien la buscaría (sin tildes ni mayúsculas no importa). */
    palabras: readonly string[];
    /** Basta uno (los mismos que pide su `page.tsx`). */
    permisos: readonly Permiso[];
    /**
     * Trabaja sobre la empresa activa: lleva las pastillas de empresa. Las de toda la instalación
     * (Conexión con Meta, Servidor de IA, Datos legales, Tokens…) no.
     */
    porEmpresa: boolean;
    /**
     * Permisos que solo valen operando en todas las empresas (como `useVeSistema` y
     * `PuertaServidorIa`): con ellos y sin alcance global, la pantalla no se lista. Con
     * `sinConector`, también vale la instalación sin empresas.
     */
    requiereGlobal?: { permisos: readonly Permiso[]; sinConector: boolean };
    /** Solo si el servidor manda ese bloque (`visitas`: el asistente que agenda, §17.10). */
    requiere?: "visitas";
};

/**
 * Con qué se decide qué pantallas se listan: los permisos y el alcance del usuario (`GET /yo`), y lo
 * que se sabe que trae el servidor (sin leerlo, `visitas` es `false`: no se inventa la pantalla).
 */
export type ContextoAjustes = {
    permisos: readonly Permiso[] | null | undefined;
    /** Opera en todas las empresas (`yo.todasLasEmpresas`). */
    todasLasEmpresas: boolean;
    /** La instalación no tiene empresas (`yo.modoEmpresa === "sin_conector"`). */
    sinConector: boolean;
    /** El servidor manda el bloque `visitas` de los ajustes del asistente. */
    visitas?: boolean;
};

/** El contexto de un `GET /yo`. */
export function contextoDe(
    yo: { permisos?: readonly Permiso[] | null | undefined; todasLasEmpresas?: boolean | undefined; modoEmpresa?: string | undefined },
    visitas = false,
): ContextoAjustes {
    return { permisos: yo.permisos, todasLasEmpresas: yo.todasLasEmpresas === true, sinConector: yo.modoEmpresa === "sin_conector", visitas };
}

export const CATALOGO_AJUSTES: readonly PantallaAjustes[] = [
    // 1 · Equipo y accesos
    {
        id: "usuarios",
        href: "/usuarios",
        titulo: "Usuarios",
        descripcion: "Quién entra a Iris: alta, roles, empresas, contraseña y verificación en dos pasos.",
        grupo: "equipo",
        icono: UserRound,
        palabras: ["personas", "cuentas", "contrasena", "mfa", "dos pasos", "empleados"],
        permisos: ["usuarios.ver"],
        porEmpresa: false,
    },
    {
        id: "roles",
        href: "/administracion/roles",
        titulo: "Roles y permisos",
        descripcion: "Qué puede hacer cada rol; crea, edita y desactiva roles propios.",
        grupo: "equipo",
        icono: ShieldCheck,
        palabras: ["acl", "accesos", "perfiles", "supervisor", "tecnico"],
        permisos: ["roles.ver"],
        porEmpresa: false,
    },
    {
        id: "cuadrillas",
        href: "/administracion/cuadrillas",
        titulo: "Cuadrillas",
        descripcion: "Equipos de técnicos y las zonas que atienden.",
        grupo: "equipo",
        icono: Users,
        palabras: ["tecnicos", "equipos", "jefe"],
        permisos: PERMISOS_CUADRILLAS,
        porEmpresa: true,
    },
    {
        id: "zonas",
        href: "/administracion/zonas",
        titulo: "Zonas",
        descripcion: "Zonas de Argos y locales: crear, renombrar, activar y desactivar.",
        grupo: "equipo",
        icono: IconoMapa,
        palabras: ["sectores", "territorio", "mapa"],
        permisos: PERMISOS_ZONAS,
        porEmpresa: true,
    },
    {
        id: "accesos",
        href: "/administracion/accesos",
        titulo: "Accesos",
        descripcion: "Quién entró, cuándo, por qué canal y con qué resultado; sesiones abiertas de cada usuario.",
        grupo: "equipo",
        icono: History,
        palabras: ["inicio de sesion", "login", "sesiones", "auditoria", "entradas"],
        permisos: ["accesos.ver"],
        porEmpresa: false,
    },
    {
        id: "seguridad",
        href: "/administracion/seguridad",
        titulo: "Seguridad",
        descripcion: "Exigir la verificación en dos pasos a los administradores y ver quién todavía no la tiene.",
        grupo: "equipo",
        icono: KeyRound,
        palabras: ["mfa", "verificacion en dos pasos", "doble factor", "2fa", "totp", "administradores", "contrasena"],
        permisos: ["seguridad.ver", "seguridad.configurar"],
        porEmpresa: false,
    },
    {
        id: "actividad-app",
        href: "/administracion/actividad-app",
        titulo: "Actividad de la app",
        descripcion: "Última conexión y sincronización de cada técnico, versión de la app y lo que tiene sin enviar.",
        grupo: "equipo",
        icono: Smartphone,
        palabras: ["tecnicos", "telefono", "sincronizacion", "sin enviar", "version"],
        permisos: ["campo.ver_actividad"],
        porEmpresa: false,
    },
    // 2 · Atención y bandeja
    {
        id: "colas",
        href: "/administracion/colas",
        titulo: "Colas",
        descripcion: "Miembros, supervisores y tiempos del bot de cada cola de la bandeja.",
        grupo: "atencion",
        icono: Inbox,
        palabras: ["bandeja", "conversaciones", "agentes", "bot"],
        permisos: ["canales.configurar"],
        porEmpresa: true,
    },
    {
        id: "bandeja",
        href: "/administracion/bandeja",
        titulo: "Ajustes de la bandeja",
        descripcion: "Minutos de inactividad para pasar a No disponible.",
        grupo: "atencion",
        icono: Settings2,
        palabras: ["inactividad", "disponible", "conversaciones"],
        permisos: ["canales.configurar"],
        porEmpresa: true,
    },
    {
        id: "horarios",
        href: "/administracion/horarios",
        titulo: "Horarios",
        descripcion: "Franjas por día y feriados de los números y las colas.",
        grupo: "atencion",
        icono: CalendarClock,
        palabras: ["feriados", "atencion", "fuera de horario", "guardia"],
        permisos: ["canales.configurar"],
        porEmpresa: true,
    },
    {
        id: "respuestas-rapidas",
        href: "/administracion/respuestas-rapidas",
        titulo: "Respuestas rápidas",
        descripcion: "Textos que los agentes mandan con un toque en la bandeja de conversaciones.",
        grupo: "atencion",
        icono: Zap,
        palabras: ["atajos", "plantillas", "textos", "mensajes"],
        permisos: ["conversaciones.configurar"],
        porEmpresa: true,
    },
    {
        id: "manuales",
        href: "/administracion/manuales",
        titulo: "Biblioteca de manuales",
        descripcion: "Guías para el equipo y para enviar al cliente desde la bandeja.",
        grupo: "atencion",
        icono: BookOpen,
        palabras: ["guias", "documentos", "ayuda", "cliente"],
        permisos: ["manuales.ver"],
        porEmpresa: true,
    },
    // 3 · WhatsApp
    {
        id: "numeros",
        href: "/administracion/numeros",
        titulo: "Números de WhatsApp",
        descripcion: "Agregar números, credenciales de Meta, conexión, uso, cola, horario y llamadas.",
        grupo: "whatsapp",
        icono: Phone,
        palabras: ["whatsapp", "canales", "meta", "qr", "webhook"],
        permisos: ["canales.configurar", "mensajeria.configurar"],
        porEmpresa: true,
    },
    {
        id: "plantillas-whatsapp",
        href: "/administracion/plantillas-whatsapp",
        titulo: "Plantillas de WhatsApp",
        descripcion: "Los mensajes que Meta aprueba para avisos y para escribirle primero a un cliente: crear, revisar y sincronizar.",
        grupo: "whatsapp",
        icono: MessageSquareText,
        palabras: ["meta", "mensajes", "avisos", "aprobacion"],
        permisos: [PERMISO_VER_PLANTILLAS_WA],
        porEmpresa: true,
    },
    {
        id: "conexion-meta",
        href: "/administracion/conexion-meta",
        titulo: "Conexión con Meta",
        descripcion: "La app de Meta (o el servicio central) con que se conectan los números por QR.",
        grupo: "whatsapp",
        icono: Cloud,
        palabras: ["facebook", "app", "webhook", "servicio central", "qr"],
        permisos: [PERMISO_CONEXION_META],
        porEmpresa: false,
    },
    {
        id: "datos-legales",
        href: "/administracion/datos-legales",
        titulo: "Datos legales",
        descripcion: "Quién opera el servicio y los enlaces de privacidad, términos y eliminación de datos que pide Meta.",
        grupo: "whatsapp",
        icono: Scale,
        palabras: ["privacidad", "terminos", "eliminacion de datos", "meta", "empresa"],
        permisos: [PERMISO_VER_LEGAL, PERMISO_CONFIGURAR_LEGAL],
        porEmpresa: false,
    },
    // 4 · Teléfono y llamadas
    {
        id: "centralita",
        href: "/administracion/integraciones/centralita",
        titulo: "Centralita Issabel",
        descripcion: "Quién llama a cada extensión, el teléfono en Iris y las extensiones del equipo.",
        grupo: "telefono",
        icono: PhoneCall,
        palabras: ["issabel", "asterisk", "pbx", "extensiones", "telefono", "sip"],
        permisos: ["centralita.configurar", "centralita.asignar_extension"],
        porEmpresa: true,
    },
    {
        id: "llamadas",
        href: "/administracion/llamadas",
        titulo: "Llamadas de WhatsApp",
        descripcion: "A quién le suena primero y cuánto puede durar una llamada de WhatsApp.",
        grupo: "telefono",
        icono: Phone,
        palabras: ["voz", "timbre", "duracion", "grabacion"],
        permisos: ["voz.configurar"],
        porEmpresa: true,
    },
    // 5 · Correo
    {
        id: "buzones",
        href: "/administracion/buzones",
        titulo: "Buzones que abren tickets",
        descripcion: "Correos que abren tickets y el servidor de salida de las respuestas.",
        grupo: "correo",
        icono: Mail,
        palabras: ["buzones de correo", "imap", "smtp", "tickets", "email"],
        permisos: ["buzones.ver"],
        porEmpresa: true,
    },
    {
        id: "correo",
        href: "/administracion/correo",
        titulo: "Correo de avisos del sistema",
        descripcion: "El correo con que Iris manda avisos a tu equipo. Con correo de prueba antes de guardar.",
        grupo: "correo",
        icono: MailCheck,
        palabras: ["smtp", "notificaciones", "email", "avisos"],
        permisos: [PERMISO_VER_CORREO, PERMISO_CONFIGURAR_CORREO],
        porEmpresa: false,
    },
    // 6 · Asistente de IA
    {
        id: "asistente",
        href: "/administracion/asistente",
        titulo: "Asistente de IA",
        descripcion: "Qué hace el asistente en la bandeja: sugerir, responder solo o pasar a una persona.",
        grupo: "asistente",
        icono: Sparkles,
        palabras: ["ia", "inteligencia artificial", "bot", "sugerencias"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-conexion",
        href: "/administracion/asistente/conexion",
        titulo: "Conexión con la IA",
        descripcion: "Proveedor, modelo, clave, fuentes y uso del asistente.",
        grupo: "asistente",
        icono: PlugZap,
        palabras: ["proveedor", "modelo", "clave", "openai", "anthropic", "fuentes"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-limites",
        href: "/administracion/asistente/limites",
        titulo: "Límites del asistente",
        descripcion: "Tope del mes, turnos por conversación y cuándo pasa a una persona.",
        grupo: "asistente",
        icono: Gauge,
        palabras: ["tope", "tokens", "turnos", "costo"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-perfiles",
        href: "/administracion/asistente/perfiles",
        titulo: "Perfiles por horario",
        descripcion: "Cómo trata y qué hace el asistente según la hora del día.",
        grupo: "asistente",
        icono: CalendarRange,
        palabras: ["personalidad", "trato", "horario", "noche"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-reconexion",
        href: "/administracion/asistente/reconexion",
        titulo: "Reconexión temporal",
        descripcion: "Cuándo el asistente puede reconectar a un cliente que mandó su boleta.",
        grupo: "asistente",
        icono: TimerReset,
        palabras: ["boleta", "promesa", "corte", "reconectar"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-visitas",
        requiere: "visitas",
        href: "/administracion/asistente/visitas",
        titulo: "Cómo agenda visitas",
        descripcion: "Qué visitas puede agendar el asistente y con cuánta anticipación.",
        grupo: "asistente",
        icono: CalendarCheck,
        palabras: ["agenda", "visitas", "ordenes", "citas"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "asistente-categorias",
        href: "/administracion/asistente/categorias",
        titulo: "Categorías de mensajes",
        descripcion: "De qué tratan las conversaciones y a qué cola va cada una.",
        grupo: "asistente",
        icono: Tags,
        palabras: ["colas", "clasificar", "temas", "tiempos de respuesta"],
        permisos: [PERMISO_CONFIGURAR_ASISTENTE],
        porEmpresa: true,
    },
    {
        id: "servidor-ia",
        // `ver` es de quien administra la instalación; `ver_uso`, del admin de una empresa (PuertaServidorIa).
        requiereGlobal: { permisos: [PERMISO_VER_SERVIDOR_IA], sinConector: false },
        href: "/administracion/servidor-ia",
        titulo: "Servidor de IA",
        descripcion: "La computadora con tarjeta gráfica donde trabaja el asistente: estado, uso y avisos.",
        grupo: "asistente",
        icono: Cpu,
        palabras: ["gpu", "tarjeta grafica", "modelos", "local", "voz"],
        permisos: [PERMISO_VER_SERVIDOR_IA, PERMISO_VER_USO_IA],
        porEmpresa: false,
    },
    // 7 · Órdenes y campo
    {
        id: "plantillas",
        href: "/administracion/plantillas",
        titulo: "Plantillas de formulario",
        descripcion: "Checklists de las órdenes: ítems, versiones y cuáles se ofrecen por tipo.",
        grupo: "campo",
        icono: ClipboardList,
        palabras: ["checklist", "formularios", "ordenes", "instalacion"],
        permisos: ["plantillas.ver"],
        porEmpresa: true,
    },
    {
        id: "app-campo",
        href: "/administracion/app-campo",
        titulo: "App de campo",
        descripcion: "Qué pide la app al técnico al cerrar (claves de los equipos, activación) y si toma órdenes libres.",
        grupo: "campo",
        icono: Wrench,
        palabras: ["tecnicos", "cierre", "claves de los equipos", "activacion", "bienvenida", "ordenes libres", "tomar"],
        permisos: ["campo.configurar"],
        porEmpresa: true,
    },
    // 8 · Conexiones y sistema
    {
        id: "integraciones",
        href: "/administracion/integraciones",
        titulo: "Argos y Horus",
        descripcion: "Conectores con Argos y Horus Flow: conectar, activar, sincronizar y desactivar.",
        grupo: "sistema",
        icono: Plug,
        palabras: ["integraciones", "conectores", "argos", "horus", "sincronizar", "webhook"],
        permisos: ["integraciones.ver"],
        porEmpresa: false,
    },
    {
        id: "tokens",
        href: "/administracion/tokens",
        titulo: "Tokens de API",
        descripcion: "Para integraciones y scripts: revocar y eliminar los que ya no se usan.",
        grupo: "sistema",
        icono: KeyRound,
        palabras: ["api", "claves", "integraciones", "scripts"],
        permisos: ["tokens.ver"],
        porEmpresa: false,
    },
    {
        id: "apariencia",
        href: "/administracion/apariencia",
        titulo: "Apariencia",
        descripcion: "El color de Iris, el modo con que abre y la marca, el logo y el fondo del inicio de sesión.",
        grupo: "sistema",
        icono: Palette,
        palabras: ["tema", "color", "logo", "marca", "oscuro"],
        permisos: [PERMISO_VER_APARIENCIA],
        porEmpresa: false,
    },
    {
        id: "salud",
        requiereGlobal: { permisos: [PERMISO_VER_SALUD], sinConector: true },
        href: "/administracion/salud",
        titulo: "Salud del sistema",
        descripcion: "Cómo están la API, la base, las colas, los procesos, los respaldos y el servidor.",
        grupo: "sistema",
        icono: Activity,
        palabras: ["estado", "servidor", "respaldos", "procesos"],
        permisos: [PERMISO_VER_SALUD],
        porEmpresa: false,
    },
    {
        id: "almacenamiento",
        requiereGlobal: { permisos: [PERMISO_VER_ALMACENAMIENTO], sinConector: true },
        href: "/administracion/almacenamiento",
        titulo: "Almacenamiento",
        descripcion: "Cuánto ocupan los discos, los adjuntos, la base de datos y Redis, y cuánto crecen.",
        grupo: "sistema",
        icono: HardDrive,
        palabras: ["disco", "espacio", "adjuntos", "base de datos"],
        permisos: [PERMISO_VER_ALMACENAMIENTO],
        porEmpresa: false,
    },
    {
        id: "datos-sin-empresa",
        href: "/administracion/datos-sin-empresa",
        titulo: "Datos sin empresa",
        descripcion: "Asigna a una empresa lo guardado antes de conectar Argos.",
        grupo: "sistema",
        icono: DatabaseZap,
        palabras: ["adoptar", "empresa", "migracion"],
        permisos: ["empresas.adoptar"],
        porEmpresa: false,
    },
];

/** Ruta de «Ajustes» (el menú, la miga y el índice del teléfono). */
export const RUTA_AJUSTES = "/administracion";

export function tituloGrupo(grupo: GrupoAjustes): string {
    return GRUPOS_AJUSTES.find((g) => g.id === grupo)?.titulo ?? grupo;
}

/** Todos los permisos que abren alguna pantalla de Ajustes (basta uno para ver «Ajustes»). */
// Sin importar `tieneAlguno` de lib/menu: el menú lee este catálogo (importación circular).
const alcanza = (propios: readonly Permiso[], requeridos: readonly Permiso[]) => requeridos.some((p) => propios.includes(p));

export const PERMISOS_AJUSTES: readonly Permiso[] = [...new Set(CATALOGO_AJUSTES.flatMap((p) => p.permisos))];

/** ¿El usuario puede abrir esta pantalla? Como su `page.tsx`: un permiso que valga con su alcance. */
export function puedeAbrir(pantalla: PantallaAjustes, ctx: ContextoAjustes): boolean {
    if (pantalla.requiere === "visitas" && ctx.visitas !== true) return false;
    const propios = ctx.permisos ?? [];
    const global = pantalla.requiereGlobal;
    if (!global) return alcanza(propios, pantalla.permisos);
    const conAlcance = ctx.todasLasEmpresas || (global.sinConector && ctx.sinConector);
    return pantalla.permisos.some((p) => propios.includes(p) && (conAlcance || !global.permisos.includes(p)));
}

/** Las pantallas que el usuario puede abrir, en el orden del catálogo. */
export function ajustesPermitidos(ctx: ContextoAjustes): PantallaAjustes[] {
    return CATALOGO_AJUSTES.filter((p) => puedeAbrir(p, ctx));
}

export type GrupoAjustesVisible = { id: GrupoAjustes; titulo: string; pantallas: PantallaAjustes[] };

/** Grupos con sus pantallas permitidas; un grupo sin pantallas no aparece. */
export function gruposPermitidos(ctx: ContextoAjustes): GrupoAjustesVisible[] {
    const permitidas = ajustesPermitidos(ctx);
    return GRUPOS_AJUSTES.map((g) => ({ ...g, pantallas: permitidas.filter((p) => p.grupo === g.id) })).filter((g) => g.pantallas.length > 0);
}

/** ¿Coincide lo escrito con la pantalla? Busca en el título, la frase, el grupo y las palabras clave. */
export function coincideAjuste(pantalla: PantallaAjustes, texto: string): boolean {
    return coincideBusqueda([pantalla.titulo, pantalla.descripcion, tituloGrupo(pantalla.grupo), ...pantalla.palabras], texto);
}

/** Búsqueda en Ajustes: solo lo permitido, en lista plana y en el orden del catálogo. */
export function buscarAjustes(ctx: ContextoAjustes, texto: string): PantallaAjustes[] {
    return ajustesPermitidos(ctx).filter((p) => coincideAjuste(p, texto));
}

const enRuta = (ruta: string, href: string) => ruta === href || ruta.startsWith(`${href}/`);

/** La pantalla del catálogo a que pertenece una ruta (la más específica: `asistente/limites` antes que `asistente`). */
export function ajusteDeRuta(ruta: string): PantallaAjustes | undefined {
    const limpia = (ruta.split(/[?#]/)[0] ?? "").replace(/(.)\/+$/, "$1");
    return [...CATALOGO_AJUSTES].sort((a, b) => b.href.length - a.href.length).find((p) => enRuta(limpia, p.href));
}

export function ajustePorId(id: string): PantallaAjustes | undefined {
    return CATALOGO_AJUSTES.find((p) => p.id === id);
}

/** ¿La ruta es de Ajustes (el índice o una pantalla del catálogo)? */
export function esRutaAjustes(ruta: string): boolean {
    const limpia = (ruta.split(/[?#]/)[0] ?? "").replace(/(.)\/+$/, "$1");
    return enRuta(limpia, RUTA_AJUSTES) || ajusteDeRuta(limpia) !== undefined;
}

/**
 * Pantalla con que abre «Ajustes»: la última visitada si todavía se puede abrir; si no, la primera
 * permitida. `undefined` si no hay ninguna.
 */
export function pantallaInicial(ctx: ContextoAjustes, ultimaId: string | null | undefined): PantallaAjustes | undefined {
    const permitidas = ajustesPermitidos(ctx);
    return permitidas.find((p) => p.id === ultimaId) ?? permitidas[0];
}

/** Clave del almacenamiento local con la última pantalla de Ajustes de cada usuario. */
export function claveUltimaAjustes(usuarioId: number | string | null | undefined): string {
    return `iris:ajustes:ultima:${usuarioId ?? "anonimo"}`;
}
