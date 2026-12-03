import { z } from "zod";
import type { Schema } from "@iris/contratos";
import type { PerfilAsistente } from "./fase3";

/*
 * Personalidad y trato del asistente, por perfil (contratos/conversaciones.md §17.12). Los tipos vienen
 * de `packages/contratos`; el esquema zod es el espejo del validador del servidor y la vista previa
 * arma el saludo igual que el servidor (`Presentacion`), sin gastar IA.
 */

export type PersonalidadAsistente = Schema<"PersonalidadAsistente">;
export type TratoAsistente = Schema<"TratoAsistente">;
export type TonoAsistente = PersonalidadAsistente["tono"];
export type Tratamiento = PersonalidadAsistente["tratamiento"];
export type Emojis = PersonalidadAsistente["emojis"];
export type Largo = PersonalidadAsistente["largo"];
export type PoliticaTrato = TratoAsistente["politica"];
export type Quejas = TratoAsistente["quejas"];

export const MAX_NOMBRE = 30;
export const MAX_SALUDO = 200;
export const MAX_DESPEDIDA = 200;
export const MAX_INSTRUCCIONES = 600;
export const MAX_MENSAJE_TRATO = 300;

export const PERSONALIDAD_DE_FABRICA: PersonalidadAsistente = { tono: "cercano", tratamiento: "tu", emojis: "no", largo: "corto" };
export const TRATO_DE_FABRICA: TratoAsistente = { politica: "pasar", quejas: "pasar" };

export const OPCIONES_TONO: readonly { valor: TonoAsistente; etiqueta: string; detalle: string }[] = [
    { valor: "cercano", etiqueta: "Cercano", detalle: "Cálido y amable" },
    { valor: "neutral", etiqueta: "Neutral", detalle: "Profesional" },
    { valor: "formal", etiqueta: "Formal", detalle: "Respetuoso" },
];
export const OPCIONES_TRATAMIENTO: readonly { valor: Tratamiento; etiqueta: string; detalle: string }[] = [
    { valor: "usted", etiqueta: "Usted", detalle: "¿Qué necesita?" },
    { valor: "tu", etiqueta: "Tú", detalle: "¿Qué necesitas?" },
    { valor: "vos", etiqueta: "Vos", detalle: "¿Qué necesitás?" },
];
export const OPCIONES_EMOJIS: readonly { valor: Emojis; texto: string }[] = [
    { valor: "no", texto: "Sin emojis" },
    { valor: "pocos", texto: "Pocos (uno, si encaja)" },
    { valor: "normal", texto: "Algunos, con moderación" },
];
export const OPCIONES_LARGO: readonly { valor: Largo; texto: string }[] = [
    { valor: "corto", texto: "Cortas (1 a 3 oraciones)" },
    { valor: "normal", texto: "Normales (hasta 5 oraciones)" },
];

/** La política de trato, con su explicación en llano (la pantalla la muestra junto a cada opción). */
export const OPCIONES_POLITICA: readonly { valor: PoliticaTrato; etiqueta: string; detalle: string }[] = [
    { valor: "pasar", etiqueta: "Pasar a una persona", detalle: "Apenas el cliente falta el respeto, el asistente deja de contestar y la conversación pasa a la cola." },
    {
        valor: "limite_y_pasar",
        etiqueta: "Pedir respeto y, si sigue, pasar",
        detalle: "Contesta con calma y pide respeto una vez con tu mensaje. Si vuelve a faltar el respeto, pasa a una persona.",
    },
    {
        valor: "limite_y_cerrar",
        etiqueta: "Pedir respeto y, si sigue, cerrar",
        detalle: "Igual, pero si se repite cierra la conversación con tu mensaje y el asistente queda en pausa con ese cliente. Útil fuera de horario.",
    },
];

export const OPCIONES_QUEJAS: readonly { valor: Quejas; etiqueta: string; detalle: string }[] = [
    { valor: "pasar", etiqueta: "Pasar a una persona", detalle: "Si el cliente está molesto, aunque no insulte, lo atiende una persona." },
    { valor: "empatia", etiqueta: "Atender con empatía", detalle: "Reconoce la molestia y ayuda con lo que puede. Pasa si el cliente lo pide." },
];

/** Los mensajes de fábrica, según el tratamiento (los mismos que el servidor). */
export function mensajeLimiteDeFabrica(t: Tratamiento): string {
    if (t === "usted") return "Con gusto le ayudo, pero le pido que mantengamos el respeto.";
    if (t === "vos") return "Con gusto te ayudo, pero te pido que mantengamos el respeto, ¿va?";
    return "Con gusto te ayudo, pero te pido que mantengamos el respeto.";
}

export function mensajeCierreDeFabrica(t: Tratamiento): string {
    if (t === "usted") return "Voy a cerrar esta conversación. Si necesita ayuda, escríbanos de nuevo y con gusto le atendemos.";
    if (t === "vos") return "Voy a cerrar esta conversación. Si necesitás ayuda, escribinos de nuevo y con gusto te atendemos.";
    return "Voy a cerrar esta conversación. Si necesitas ayuda, escríbenos de nuevo y con gusto te atendemos.";
}

// --- Validación (espejo del servidor) -------------------------------------------------------------

const URL = /\bhttps?:\/\//i;
const DOMINIO = /\b(?:www\.|[a-z0-9-]+\.(?:com|net|org|gt|io|app|me|ly|info|biz|co)\b)/i;
const VARIABLE = /\{[^{}]*\}/g;
export const VARIABLES = ["{nombre_cliente}", "{empresa}", "{asistente}"] as const;
const ROL_HUMANO = /(?:^|[^\p{L}])(?:personas?|human[oa]s?|asesor(?:a|es)?|agentes?|operador(?:a|es)?|ejecutiv[oa]s?|representantes?|t[eé]cnic[oa]s?|supervisor(?:a|es)?|encargad[oa]|real)(?:[^\p{L}]|$)/iu;
const NOMBRE = /^\p{L}[\p{L} '-]{1,29}$/u;

const SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const EMOJI = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}]/u;

/** Formato invisible (\p{Cf}, dirección, etiquetas) o un selector suelto; solo ZWJ y selectores dentro de un emoji. */
export function invisibleNoPermitido(t: string): boolean {
    const rs = Array.from(t);
    const parteEmoji = (i: number) => i >= 0 && i < rs.length && (EMOJI.test(rs[i] ?? "") || SELECTOR.test(rs[i] ?? ""));
    for (let i = 0; i < rs.length; i++) {
        const r = rs[i] ?? "";
        if (r === "\u200D") {
            if (!parteEmoji(i - 1) || !EMOJI.test(rs[i + 1] ?? "")) return true;
        } else if (SELECTOR.test(r)) {
            if (!EMOJI.test(rs[i - 1] ?? "")) return true;
        } else if (/[\p{Cf}\u{E0000}-\u{E007F}]/u.test(r)) return true;
    }
    return false;
}

const QUIEN = /(?:^|[^\p{L}])(soy|me\s+llamo|mi\s+nombre\s+es|(?:te|le|les)\s+(?:habla|saluda|escribe|atiende|atender[aá])|est[aá]n?\s+hablando\s+con|est[aá]s\s+hablando\s+con|hablas?\s+con|te\s+escribo\s+como|aqu[ií]|como)\s+/giu;
const NOMBRE_ANTES = /(?:^|[^\p{L}])(\p{Lu}\p{Ll}+)\s+(?:te|le|les)\s+(?:saluda|atiende|escribe|habla)(?:[^\p{L}]|$)/gu;
const AREAS = new Set(["soporte", "atención", "atencion", "servicio", "servicios", "ventas", "equipo", "cobros", "cobranza", "técnico", "tecnico", "técnica", "tecnica",
    "facturación", "facturacion", "cliente", "clientes", "comercial", "administración", "administracion", "departamento", "área", "area", "mesa", "centro", "asistente",
    "asistencia", "caja", "instalaciones", "oficina"]);
const TITULOS = new Set(["licenciado", "licenciada", "lic", "ingeniero", "ingeniera", "ing", "don", "doña", "señor", "señora", "señorita", "sr", "sra", "srta", "doctor", "doctora", "dr", "dra"]);
const SALUDOS = new Set(["hola", "buenas", "buenos", "buen", "bienvenido", "bienvenida", "gracias", "saludos", "hoy", "aquí", "aqui", "también", "tambien"]);

/** Una palabra con mayúscula que no es un área ni el nombre del asistente. */
function esNombreDePersona(palabra: string, propio: string): boolean {
    const w = palabra.replace(/^[.,;:!?¡¿'"()]+|[.,;:!?¡¿'"()]+$/gu, "");
    return w.length >= 2 && /^\p{Lu}/u.test(w) && !AREAS.has(w.toLowerCase()) && w.toLowerCase() !== propio;
}

/** La idea empieza (después de «el/la» y de un tratamiento) con un nombre de persona. */
function nombreAlInicio(resto: string, propio: string): boolean {
    const ws = resto.split(/\s+/u).filter(Boolean);
    let i = 0;
    if (/^(?:el|la)$/iu.test(ws[i] ?? "")) i++;
    while (i < ws.length && TITULOS.has((ws[i] ?? "").toLowerCase().replace(/\.$/u, ""))) i++;
    return i < ws.length && esNombreDePersona(ws[i] ?? "", propio);
}
const NIEGA_BOT = /(?:^|[^\p{L}])no\s[^.,;:!?\n]{0,30}(?:^|[^\p{L}])(?:bot|robot|asistente|m[aá]quina|ia|inteligencia\s+artificial|programa|autom[aá]tic[oa])(?:[^\p{L}]|$)/iu;
const FIN_IDEA = /[.,;:!?\n]|\s+(?:y|pero|que|para)\s+/iu;
const ROL_POSESIVO = /(?:^|[^\p{L}])(?:tu|su|t[uú])\s+(?:asesor(?:a|es)?|agentes?|operador(?:a|es)?|ejecutiv[oa]s?|representantes?|encargad[oa])(?:[^\p{L}]|$)/iu;
const NO_ANTES = /(?:^|[^\p{L}])(?:no|ni|nunca)\s+(?:\p{L}+\s+){0,2}$/iu;

/**
 * Espejo de `presentaComoPersona` del servidor: el texto presenta al asistente con otro nombre propio,
 * con un rol de persona o niega ser un asistente. «como» solo cuenta con un rol; «te atiende» solo toma
 * un nombre si la idea es solo un nombre; un rol posesivo («tu asesora») cuenta en toda la oración.
 */
export function presentaComoPersona(t: string, nombre: string, empresa = ""): boolean {
    let x = t.normalize("NFKC").replaceAll("{nombre_cliente}", "cliente").replaceAll("{empresa}", "la empresa").replaceAll("{asistente}", nombre || "el asistente virtual");
    // El nombre real de la empresa activa, escrito tal cual, vale como {empresa}.
    const e = empresa.normalize("NFKC").trim();
    if (e) x = x.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "giu"), "$1la empresa$2");
    if (NIEGA_BOT.test(x)) return true;
    const propio = nombre.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    // «Carlos te saluda»: un nombre propio justo antes de «te saluda / te atiende / te escribe».
    for (const g of x.matchAll(NOMBRE_ANTES)) if (esNombreDePersona(g[1] ?? "", propio) && !SALUDOS.has((g[1] ?? "").toLowerCase())) return true;
    for (const m of x.matchAll(QUIEN)) {
        const disparador = (m[1] ?? "").toLowerCase().replace(/\s+/g, " ");
        const despues = x.slice((m.index ?? 0) + m[0].length);
        const oracion = despues.split(/[.!?\n]/u)[0] ?? "";
        const fin = FIN_IDEA.exec(despues);
        const resto = fin ? despues.slice(0, fin.index) : despues;
        const negado = NO_ANTES.test(x.slice(Math.max(0, (m.index ?? 0) - 12), (m.index ?? 0) + m[0].length));
        const como = disparador === "como" || disparador === "te escribo como";
        if (!como && nombreAlInicio(resto, propio)) return true;
        // «Soporte Técnico», «equipo técnico»: después de una palabra de área no es un rol de persona.
        for (const r of resto.matchAll(new RegExp(ROL_HUMANO.source, "giu"))) {
            const previa = resto.slice(0, (r.index ?? 0) + 1).split(/\s+/u).filter(Boolean).at(-1) ?? "";
            if (AREAS.has(previa.replace(/^[.,;:!?¡¿'"()]+|[.,;:!?¡¿'"()]+$/gu, "").toLowerCase())) continue;
            if (!negado) return true;
        }
        if (!como && !negado && ROL_POSESIVO.test(oracion)) return true;
    }
    return false;
}

const COMO_PERSONA = "No lo presentes como una persona: sin otros nombres propios ni roles como asesor o agente. Si es el nombre de la empresa, usa {empresa}";

function textoEstilo(max: number, conVariables: boolean) {
    return z
        .string()
        .max(max, `Hasta ${max} caracteres`)
        .superRefine((s, ctx) => {
            if (URL.test(s) || DOMINIO.test(s)) ctx.addIssue({ code: "custom", message: "Sin enlaces ni direcciones web" });
            if (invisibleNoPermitido(s)) ctx.addIssue({ code: "custom", message: "Sin caracteres invisibles" });
            if (s.includes("{{") || s.includes("}}")) ctx.addIssue({ code: "custom", message: "Sin marcas internas ({{…}})" });
            const variables = s.match(VARIABLE) ?? [];
            if (!conVariables && variables.length > 0) ctx.addIssue({ code: "custom", message: "Aquí no van variables entre llaves" });
            else if (variables.some((v) => !(VARIABLES as readonly string[]).includes(v))) ctx.addIssue({ code: "custom", message: "Solo {nombre_cliente}, {empresa} y {asistente}" });
        });
}

/** El esquema de la personalidad y el trato; empresa: el nombre de la empresa activa (vale como {empresa}). */
export const esquemaEstiloPara = (empresa: string) => z.object({
    personalidad: z.object({
        nombre: z
            .string()
            .trim()
            .refine((s) => s === "" || (NOMBRE.test(s) && !ROL_HUMANO.test(s)), "Un nombre de 2 a 30 letras, que no sea un rol de persona"),
        tono: z.enum(["cercano", "neutral", "formal"]),
        tratamiento: z.enum(["usted", "tu", "vos"]),
        emojis: z.enum(["no", "pocos", "normal"]),
        largo: z.enum(["corto", "normal"]),
        saludo: textoEstilo(MAX_SALUDO, true),
        despedida: textoEstilo(MAX_DESPEDIDA, true),
        instrucciones: textoEstilo(MAX_INSTRUCCIONES, false),
    }),
    trato: z.object({
        politica: z.enum(["pasar", "limite_y_pasar", "limite_y_cerrar"]),
        mensajeLimite: textoEstilo(MAX_MENSAJE_TRATO, true),
        mensajeCierre: textoEstilo(MAX_MENSAJE_TRATO, true),
        quejas: z.enum(["pasar", "empatia"]),
    }),
}).superRefine((v, ctx) => {
    // Saludo, despedida y mensajes: el asistente nunca se presenta como una persona (espejo del servidor).
    const nombre = v.personalidad.nombre.trim();
    for (const [grupo, campo, texto] of [
        ["personalidad", "saludo", v.personalidad.saludo],
        ["personalidad", "despedida", v.personalidad.despedida],
        ["trato", "mensajeLimite", v.trato.mensajeLimite],
        ["trato", "mensajeCierre", v.trato.mensajeCierre],
    ] as const) {
        if (texto.trim() && presentaComoPersona(texto, nombre, empresa)) ctx.addIssue({ code: "custom", path: [grupo, campo], message: COMO_PERSONA });
    }
});
export const esquemaEstilo = esquemaEstiloPara("");
export type ValoresEstilo = z.infer<typeof esquemaEstilo>;

export function valoresEstilo(p?: Pick<PerfilAsistente, "personalidad" | "trato">): ValoresEstilo {
    const per = { ...PERSONALIDAD_DE_FABRICA, ...p?.personalidad };
    const tr = { ...TRATO_DE_FABRICA, ...p?.trato };
    return {
        personalidad: {
            nombre: per.nombre ?? "",
            tono: per.tono,
            tratamiento: per.tratamiento,
            emojis: per.emojis,
            largo: per.largo,
            saludo: per.saludo ?? "",
            despedida: per.despedida ?? "",
            instrucciones: per.instrucciones ?? "",
        },
        trato: { politica: tr.politica, mensajeLimite: tr.mensajeLimite ?? "", mensajeCierre: tr.mensajeCierre ?? "", quejas: tr.quejas },
    };
}

const opcional = (s: string): string | undefined => (s.trim() === "" ? undefined : s.trim());

/** Lo que va al servidor: sin los textos vacíos (ausente = de fábrica). */
export function estiloDeValores(v: ValoresEstilo): { personalidad: PersonalidadAsistente; trato: TratoAsistente } {
    const p = v.personalidad;
    const personalidad: PersonalidadAsistente = { tono: p.tono, tratamiento: p.tratamiento, emojis: p.emojis, largo: p.largo };
    const nombre = opcional(p.nombre);
    const saludo = opcional(p.saludo);
    const despedida = opcional(p.despedida);
    const instrucciones = opcional(p.instrucciones);
    if (nombre) personalidad.nombre = nombre;
    if (saludo) personalidad.saludo = saludo;
    if (despedida) personalidad.despedida = despedida;
    if (instrucciones) personalidad.instrucciones = instrucciones;
    const trato: TratoAsistente = { politica: v.trato.politica, quejas: v.trato.quejas };
    const limite = opcional(v.trato.mensajeLimite);
    const cierre = opcional(v.trato.mensajeCierre);
    if (limite) trato.mensajeLimite = limite;
    if (cierre) trato.mensajeCierre = cierre;
    return { personalidad, trato };
}

// --- Vista previa (sin IA) --------------------------------------------------------------------------

export type DatosVistaPrevia = { nombreCliente: string; empresa: string };

/** Reemplaza las variables y limpia la puntuación de una variable vacía (igual que el servidor). */
export function conVariables(s: string, d: { nombreCliente: string; empresa: string; asistente: string }): string {
    return s
        .replaceAll("{nombre_cliente}", d.nombreCliente)
        .replaceAll("{empresa}", d.empresa)
        .replaceAll("{asistente}", d.asistente || "el asistente virtual")
        .replace(/\s+/g, " ")
        .replace(/\s+([,.;:!?])/g, "$1")
        .replace(/([¡¿])\s+/g, "$1")
        .replace(/,\s*([,.!?])/g, "$1")
        .trim();
}

/** La presentación del primer mensaje, como la arma el servidor: el saludo y siempre «asistente virtual». */
export function presentacion(p: ValoresEstilo["personalidad"], d: DatosVistaPrevia): string {
    const nombre = p.nombre.trim();
    let quien = nombre ? `${nombre}, el asistente virtual` : "el asistente virtual";
    if (d.empresa) quien += ` de ${d.empresa}`;
    const saludo = p.saludo.trim();
    if (!saludo) return `Hola, soy ${quien}.`;
    let s = conVariables(saludo, { ...d, asistente: nombre });
    if (s && !/[.!?]$/.test(s)) s += ".";
    return `${s} Soy ${quien}.`.trim();
}

/** Las frases de la vista previa: cómo saluda, cómo pide respeto y, si cierra, cómo cierra. */
export function vistaPrevia(v: ValoresEstilo, d: DatosVistaPrevia): { saludo: string; limite: string | null; cierre: string | null; despedida: string | null } {
    const asistente = v.personalidad.nombre.trim();
    const pregunta = v.personalidad.tratamiento === "usted" ? "¿En qué le puedo ayudar?" : "¿En qué te puedo ayudar?";
    const limite = v.trato.politica === "pasar" ? null : conVariables(v.trato.mensajeLimite.trim() || mensajeLimiteDeFabrica(v.personalidad.tratamiento), { ...d, asistente });
    const cierre = v.trato.politica === "limite_y_cerrar" ? conVariables(v.trato.mensajeCierre.trim() || mensajeCierreDeFabrica(v.personalidad.tratamiento), { ...d, asistente }) : null;
    const despedida = v.personalidad.despedida.trim() ? conVariables(v.personalidad.despedida, { ...d, asistente }) : null;
    return { saludo: `${presentacion(v.personalidad, d)} ${pregunta}`, limite, cierre, despedida };
}

export type TratoProbado = Schema<"TratoProbado">;

/** Qué haría «Pruébalo» con una falta de respeto, en llano. */
export function textoTratoProbado(t: TratoProbado): string {
    let s = t.accion === "pone_limite" ? "Pediría respeto" : "Pasaría a una persona";
    if (t.accion === "pone_limite" && t.siSeRepite) s += t.siSeRepite === "cierra" ? " y, si se repite, cerraría la conversación" : " y, si se repite, pasaría a una persona";
    if (t.falta === "grave") s += " y marcaría la conversación (amenaza o acoso)";
    return s;
}
