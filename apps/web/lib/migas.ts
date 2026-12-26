import type { Miga } from "@iris/ui";
import { ajusteDeRuta, RUTA_AJUSTES, tituloGrupo } from "./ajustes/catalogo";

/*
 * Migas del panel a partir de la ruta: cada pantalla con página tiene su etiqueta (la de su
 * título). Las fichas (`/ordenes/[id]`…) muestran el nombre del registro cuando la pantalla ya lo
 * leyó (`useNombreEnMigas`); mientras tanto, el tipo («Orden»).
 */

const ETIQUETAS: Readonly<Record<string, string>> = {
    "/": "Inicio",
    "/tickets": "Tickets",
    "/conversaciones": "Conversaciones",
    "/conversaciones/nueva": "Nueva conversación",
    "/directorio": "Directorio",
    "/equipo": "Equipo",
    "/ordenes": "Órdenes",
    "/agenda": "Agenda",
    "/despacho": "Despacho",
    "/mapa": "Mapa",
    "/tecnicos": "Técnicos",
    "/usuarios": "Usuarios",
    "/comercial": "Comercial",
    "/encuestas": "Encuestas",
    "/reportes": "Reportes",
    "/cuenta": "Mi perfil",
    "/cuenta/mfa": "Verificación en dos pasos",
    "/administracion": "Ajustes",
    "/administracion/accesos": "Accesos",
    "/administracion/actividad-app": "Actividad de la app",
    "/administracion/buzones": "Buzones que abren tickets",
    "/administracion/cuadrillas": "Cuadrillas",
    "/administracion/zonas": "Zonas",
    "/administracion/datos-sin-empresa": "Datos sin empresa",
    "/administracion/integraciones": "Integraciones",
    "/administracion/servidor-ia": "Servidor de IA",
    "/administracion/servidor-ia/enlazar": "Enlazar",
    "/administracion/servidor-ia/avisos": "Avisos",
    "/administracion/servidor-ia/mantenimiento": "Mantenimiento",
    "/administracion/integraciones/argos": "Argos",
    "/administracion/integraciones/argos/vuelta": "Conectar con Argos",
    "/administracion/integraciones/centralita": "Centralita",
    "/administracion/integraciones/centralita/conexion": "Conexión con Issabel",
    "/administracion/integraciones/centralita/telefono": "Teléfono en Iris",
    "/administracion/integraciones/centralita/llamadas": "Historial de llamadas",
    "/administracion/plantillas": "Plantillas de formulario",
    "/administracion/plantillas/nueva": "Nueva plantilla",
    "/administracion/roles": "Roles y permisos",
    "/administracion/tokens": "Tokens de API",
    "/administracion/roles/nuevo": "Nuevo rol",
    "/administracion/buzones/nuevo": "Nuevo buzón",
    "/administracion/numeros": "Números de WhatsApp",
    "/administracion/plantillas-whatsapp": "Plantillas de WhatsApp",
    "/administracion/plantillas-whatsapp/nueva": "Nueva plantilla",
    "/administracion/plantillas-whatsapp/sugeridas": "Sugeridas",
    "/administracion/numeros/nuevo": "Agregar número",
    "/administracion/numeros/nuevo/api": "Con datos de la API",
    "/administracion/numeros/nuevo/qr": "Con QR",
    "/administracion/conexion-meta": "Conexión con Meta",
    "/administracion/numeros/guia": "Cómo conectar WhatsApp",
    "/administracion/colas": "Colas",
    "/administracion/colas/nueva": "Nueva cola",
    "/administracion/bandeja": "Ajustes de la bandeja",
    "/administracion/llamadas": "Ajustes de llamadas",
    "/administracion/correo": "Correo de avisos del sistema",
    "/administracion/apariencia": "Apariencia",
    "/administracion/datos-legales": "Datos legales",
    "/administracion/salud": "Salud del sistema",
    "/administracion/almacenamiento": "Almacenamiento",
    "/administracion/asistente": "Asistente de IA",
    "/administracion/asistente/conexion": "Conexión con la IA",
    "/administracion/asistente/limites": "Límites",
    "/administracion/asistente/categorias": "Categorías",
    "/administracion/asistente/perfiles": "Perfiles por horario",
    "/administracion/asistente/visitas": "Cómo agenda visitas",
    "/administracion/asistente/reconexion": "Reconexión temporal",
    "/administracion/asistente/perfiles/nuevo": "Nuevo perfil",
    "/administracion/asistente/categorias/nueva": "Nueva categoría",
    "/administracion/horarios": "Horarios",
    "/administracion/horarios/nuevo": "Nuevo horario",
    "/administracion/manuales": "Biblioteca de manuales",
    "/administracion/manuales/nuevo": "Nuevo manual",
    "/administracion/respuestas-rapidas": "Respuestas rápidas",
    "/administracion/respuestas-rapidas/nueva": "Nueva respuesta",
    // Formularios en pantalla propia (fase 2).
    "/tickets/nuevo": "Nuevo ticket",
    "/ordenes/nueva": "Nueva orden",
    "/ordenes/cambio-tipo": "Cambiar tipo de servicio",
    "/usuarios/nuevo": "Nuevo usuario",
    "/tecnicos/nuevo": "Nuevo técnico",
    "/tecnicos/argos": "Técnicos de Argos sin ficha",
    "/comercial/nuevo": "Nuevo prospecto",
};

/** Pantallas dentro de una ficha (editar, cotización…): la ficha de arriba lleva el nombre del registro. */
const SUBPANTALLAS: readonly (readonly [RegExp, string])[] = [
    [/^\/usuarios\/[^/]+\/editar$/, "Editar"],
    [/^\/tecnicos\/[^/]+\/editar$/, "Editar"],
    [/^\/tecnicos\/[^/]+\/ausencias\/nueva$/, "Nueva ausencia"],
    [/^\/comercial\/[^/]+\/cotizacion$/, "Cotización"],
    [/^\/administracion\/buzones\/[^/]+\/editar$/, "Editar buzón"],
    [/^\/administracion\/respuestas-rapidas\/[^/]+\/editar$/, "Editar respuesta"],
    [/^\/conversaciones\/[^/]+\/prospecto$/, "Nuevo prospecto"],
    [/^\/conversaciones\/[^/]+\/orden$/, "Nueva orden"],
    [/^\/conversaciones\/[^/]+\/boleta$/, "Boleta de pago"],
    [/^\/administracion\/numeros\/[^/]+\/configurar$/, "Configurar número"],
    [/^\/administracion\/numeros\/[^/]+\/conectar$/, "Conectar"],
    [/^\/administracion\/numeros\/[^/]+\/credenciales$/, "Credenciales"],
    [/^\/administracion\/numeros\/[^/]+\/conectado$/, "Conectado"],
    [/^\/administracion\/numeros\/[^/]+\/compartir$/, "Compartir"],
    [/^\/administracion\/numeros\/[^/]+\/prestamo$/, "Préstamo"],
    [/^\/administracion\/numeros\/[^/]+\/llamadas$/, "Llamadas"],
    [/^\/administracion\/colas\/[^/]+\/editar$/, "Editar cola"],
    [/^\/administracion\/plantillas-whatsapp\/[^/]+\/editar$/, "Editar"],
    [/^\/administracion\/horarios\/[^/]+\/editar$/, "Editar horario"],
    [/^\/administracion\/manuales\/[^/]+\/editar$/, "Editar manual"],
    [/^\/administracion\/asistente\/categorias\/[^/]+\/editar$/, "Editar categoría"],
    [/^\/administracion\/asistente\/perfiles\/[^/]+\/editar$/, "Editar perfil"],
];

/** Fichas: la etiqueta mientras no se conoce el nombre del registro. */
const FICHAS: readonly (readonly [RegExp, string])[] = [
    [/^\/tickets\/[^/]+$/, "Ticket"],
    [/^\/administracion\/integraciones\/centralita\/extensiones\/[^/]+$/, "Extensión"],
    [/^\/ordenes\/[^/]+$/, "Orden"],
    [/^\/tecnicos\/[^/]+$/, "Técnico"],
    [/^\/usuarios\/[^/]+$/, "Usuario"],
    [/^\/comercial\/[^/]+$/, "Prospecto"],
    [/^\/administracion\/plantillas\/[^/]+$/, "Plantilla"],
    [/^\/administracion\/plantillas-whatsapp\/[^/]+$/, "Plantilla"],
    [/^\/administracion\/roles\/[^/]+$/, "Rol"],
    [/^\/administracion\/numeros\/[^/]+$/, "Número"],
];

/**
 * Fichas sin pantalla propia: su miga lleva el nombre del registro pero no es enlace (y «‹» en el
 * teléfono lleva a la lista). Un número de WhatsApp solo tiene sus subpantallas.
 */
const FICHAS_SIN_PAGINA: readonly RegExp[] = [/^\/administracion\/numeros\/[^/]+$/];

/** `conNombre`: este tramo es la ficha del registro cuyo nombre se conoce (la última ficha de la ruta). */
function etiqueta(ruta: string, nombre: string | null | undefined, conNombre: boolean): string | undefined {
    const fija = ETIQUETAS[ruta];
    if (fija) return fija;
    const sub = SUBPANTALLAS.find(([patron]) => patron.test(ruta));
    if (sub) return sub[1];
    const ficha = FICHAS.find(([patron]) => patron.test(ruta));
    if (!ficha) return undefined;
    return conNombre && nombre ? nombre : ficha[1];
}

/**
 * «Órdenes › ORD-1042», «Ajustes › Equipo y accesos › Roles y permisos › Supervisor». La última es la
 * pantalla actual (sin enlace). Los tramos sin pantalla propia (p. ej. `/integraciones/argos`) se
 * saltan.
 */
export function migasDeRuta(ruta: string, nombre?: string | null): Miga[] {
    const migas = migasDeTramos(ruta, nombre);
    // Ajustes: «Ajustes › Grupo › Pantalla» (el grupo no es una pantalla: sin enlace). Usuarios vive
    // en Ajustes aunque su ruta sea `/usuarios`.
    const ajuste = ajusteDeRuta(ruta);
    if (!ajuste) return migas;
    const deAjustes = migas[0]?.href === RUTA_AJUSTES;
    const resto = deAjustes ? migas.slice(1) : migas;
    // Si la pantalla se llama como su grupo («Asistente de IA»), el grupo no se repite.
    const titulo = tituloGrupo(ajuste.grupo);
    const grupo: Miga[] = resto[0]?.etiqueta === titulo ? [] : [{ etiqueta: titulo }];
    return [{ etiqueta: ETIQUETAS[RUTA_AJUSTES] ?? "Ajustes", href: RUTA_AJUSTES }, ...grupo, ...resto];
}

function migasDeTramos(ruta: string, nombre?: string | null): Miga[] {
    const limpia = ruta.length > 1 ? ruta.replace(/\/+$/, "") : ruta;
    if (limpia === "/") return [{ etiqueta: "Inicio" }];
    const tramos = limpia.split("/").filter(Boolean);
    const migas: Miga[] = [];
    const prefijos = tramos.map((_, i) => `/${tramos.slice(0, i + 1).join("/")}`);
    // El nombre va en la ficha más profunda («Usuarios › Ana López › Editar»).
    let ultimaFicha = -1;
    prefijos.forEach((p, i) => {
        if (!ETIQUETAS[p] && FICHAS.some(([patron]) => patron.test(p))) ultimaFicha = i;
    });
    prefijos.forEach((prefijo, i) => {
        const ultima = i === tramos.length - 1;
        const texto = etiqueta(prefijo, nombre, i === ultimaFicha);
        const sinPagina = !ETIQUETAS[prefijo] && FICHAS_SIN_PAGINA.some((patron) => patron.test(prefijo));
        if (texto) migas.push(ultima || sinPagina ? { etiqueta: texto } : { etiqueta: texto, href: prefijo });
    });
    return migas;
}
