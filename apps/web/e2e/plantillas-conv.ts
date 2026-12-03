import type { PlantillaDisponible } from "../lib/conversaciones/tipos";

/*
 * Plantillas de la bandeja en la API falsa, con la forma real de `GET …/plantillas`
 * (contratos/plantillas-whatsapp.md §2.1): las de la cuenta del número van por `plantillaId`; las del
 * mapa propio de un número, por `codigo`. Las que no se pueden mandar llegan con su motivo.
 */

type Variable = PlantillaDisponible["variables"][number];

export const dato = (nombre: string, etiqueta: string, ejemplo = "", extra: Partial<Variable> = {}): Variable => ({
    nombre,
    etiqueta,
    ejemplo,
    formato: "texto",
    maximo: 1024,
    automatica: false,
    valor: null,
    obligatoria: true,
    ...extra,
});

export function plantillaConv(x: Partial<PlantillaDisponible> & Pick<PlantillaDisponible, "nombre" | "etiqueta" | "vistaPrevia">): PlantillaDisponible {
    const id = x.plantillaId === undefined ? 500 + (x.nombre.length % 90) : x.plantillaId;
    return {
        clave: id !== null ? `wa:${id}` : `codigo:${x.codigo ?? x.nombre}`,
        plantillaId: id,
        codigo: id !== null ? "" : (x.codigo ?? x.nombre),
        idioma: "es",
        categoria: "servicio",
        variables: [],
        encabezado: null,
        pie: null,
        botones: [],
        disponible: true,
        motivo: null,
        motivoTexto: null,
        sugerida: false,
        requiereCliente: false,
        ...x,
    };
}

/** La que Meta pausa entre la lista y el envío (422 `plantilla_no_disponible`). */
export const ID_PAUSADA_AL_ENVIAR = 515;

/** La que Meta rechaza después de aceptarla en Iris (falla asíncrona, `conversacion.mensaje_fallido`). */
export const ID_RECHAZA_META = 516;

/** Una conversación con la ventana de 24 h cerrada: muchas plantillas, en varios idiomas y estados. */
export const PLANTILLAS_CONV: PlantillaDisponible[] = [
    plantillaConv({ plantillaId: null, codigo: "seguimiento", nombre: "seguimiento", etiqueta: "Seguimiento de soporte", sugerida: true, variables: [dato("nombre", "Nombre", "Ana")], vistaPrevia: "Hola {{nombre}}, ¿pudiste volver a conectarte?" }),
    plantillaConv({
        plantillaId: 511,
        nombre: "seguimiento_reporte",
        etiqueta: "Seguimiento del reporte",
        idioma: "es_MX",
        sugerida: true,
        variables: [dato("1", "Dato 1", "Kingnet"), dato("2", "Dato 2", "TK-1001")],
        vistaPrevia: "Hola, te escribimos de {{1}} por tu reporte {{2}}. ¿Sigues con el problema?",
        botones: [{ tipo: "respuesta", texto: "Ya está bien" }],
    }),
    plantillaConv({ plantillaId: 512, nombre: "seguimiento_reporte", etiqueta: "Seguimiento del reporte", idioma: "en_US", sugerida: true, variables: [dato("1", "Dato 1", "Kingnet"), dato("2", "Dato 2", "TK-1001")], vistaPrevia: "Hi, this is {{1}} about your ticket {{2}}." }),
    plantillaConv({
        plantillaId: 513,
        nombre: "aviso_visita",
        etiqueta: "Aviso de visita",
        encabezado: "Visita {{encabezado_1}}",
        pie: "Responde si no estás",
        variables: [dato("encabezado_1", "Dato 1 (encabezado)", "OT-1", { maximo: 60 }), dato("1", "Dato 1", "Carlos")],
        vistaPrevia: "Mañana te visita {{1}}.",
    }),
    plantillaConv({ plantillaId: 514, nombre: "encuesta_servicio", etiqueta: "Encuesta de servicio", vistaPrevia: "¿Cómo calificas nuestro servicio?", botones: [{ tipo: "respuesta", texto: "Bueno" }, { tipo: "respuesta", texto: "Malo" }] }),
    plantillaConv({ plantillaId: 515, nombre: "cambio_horario", etiqueta: "Cambio de horario de atención", vistaPrevia: "Nuestro horario cambió: ahora atendemos de 8:00 a 18:00." }),
    plantillaConv({ plantillaId: ID_RECHAZA_META, nombre: "aviso_factura_v1", etiqueta: "Aviso de factura (versión vieja)", variables: [dato("1", "Dato 1", "Q250.00")], vistaPrevia: "Tu factura es de {{1}}." }),
    plantillaConv({
        plantillaId: 517,
        nombre: "recordatorio_pago",
        etiqueta: "Recordatorio de pago",
        requiereCliente: true,
        variables: [dato("cliente_nombre", "Nombre del cliente", "Ana", { automatica: true }), dato("monto_con_moneda", "Monto con moneda", "Q250.00")],
        vistaPrevia: "Hola {{cliente_nombre}}, tu factura de {{monto_con_moneda}} vence pronto.",
        disponible: false,
        motivo: "cliente_sin_confirmar",
        motivoTexto: "Lleva datos del cliente (Nombre del cliente): confirma primero el cliente de la conversación",
    }),
    plantillaConv({ plantillaId: 518, nombre: "aviso_pausado", etiqueta: "Aviso de mantenimiento", vistaPrevia: "Haremos mantenimiento.", disponible: false, motivo: "pausada", motivoTexto: "Pausada por calidad: Meta la reactiva a las 15:00 (03/12)" }),
    plantillaConv({ plantillaId: 519, nombre: "nueva_promo", etiqueta: "Promoción de fibra", categoria: "marketing", vistaPrevia: "Sube a 300 Mbps.", disponible: false, motivo: "en_revision", motivoTexto: "En revisión en Meta: se podrá usar cuando la aprueben" }),
];

/** Las de «Nueva conversación» (bandeja 1.1). */
export const PLANTILLAS_NUEVA: PlantillaDisponible[] = [
    plantillaConv({
        plantillaId: 501,
        nombre: "confirmar_visita",
        etiqueta: "Confirmar visita técnica",
        sugerida: true,
        variables: [dato("1", "Dato 1", "Ana"), dato("2", "Dato 2", "mañana entre 8:00 y 12:00")],
        vistaPrevia: "Hola {{1}}, te escribimos de Soporte. Queremos confirmar tu visita técnica de {{2}}. ¿Te queda bien?",
        botones: [{ tipo: "respuesta", texto: "Sí, confirmo" }],
    }),
    plantillaConv({ plantillaId: null, codigo: "seguimiento", nombre: "seguimiento", etiqueta: "Seguimiento de soporte", variables: [dato("nombre", "Nombre", "Ana")], vistaPrevia: "Hola {{nombre}}, ¿pudiste volver a conectarte?" }),
    plantillaConv({
        plantillaId: 503,
        nombre: "recordatorio_pago",
        etiqueta: "Recordatorio de pago",
        requiereCliente: true,
        variables: [dato("cliente_nombre", "Nombre del cliente", "Ana", { automatica: true }), dato("monto_con_moneda", "Monto con moneda", "Q250.00")],
        vistaPrevia: "Hola {{cliente_nombre}}, tu factura de {{monto_con_moneda}} vence pronto.",
    }),
    plantillaConv({
        plantillaId: 504,
        nombre: "aviso_pausado",
        etiqueta: "Aviso de mantenimiento",
        vistaPrevia: "Haremos mantenimiento en tu zona.",
        disponible: false,
        motivo: "pausada",
        motivoTexto: "Pausada por calidad: Meta la reactiva a las 15:00 (03/12)",
    }),
];
