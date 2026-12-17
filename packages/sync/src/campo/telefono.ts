// Llamar al cliente desde la orden (E4c fase 3, contratos/voz.md §3.12; maqueta aprobada: pantallas
// 23 a 36). Lo comparten la app del navegador (`apps/web/app/campo`) y la de Android (`apps/movil`)
// para que las dos ofrezcan lo mismo y digan lo mismo. Dos formas:
//  - «Llamar por la empresa»: la extensión del técnico por el puente de Iris (el cliente ve el número
//    de la empresa y queda en la orden). Solo con señal y con el teléfono disponible para la app.
//  - «Llamar desde mi celular»: `tel:` con el número de la orden guardada (también sin señal); se
//    anota en la orden con `llamada.directa` del lote (`contratos/sync.md` §2).
// Aquí, lo que no depende de React ni de la plataforma: qué números ofrece la orden, qué forma se
// ofrece, cómo terminó la llamada y los textos. Cada app pone sus íconos.
import type { Schema } from "@iris/contratos";
import type { TelefonoOrden } from "../contrato";
import type { Conexion, OrdenVista } from "../motor";
import type { TonoEstado } from "./textos";

export type Telefono = Schema<"Telefono">;
export type TipoTelefono = Telefono["tipo"];
export type TelefonoMio = Schema<"TelefonoMio">;
export type Llamada = Schema<"Llamada">;

// Números ------------------------------------------------------------------------------------------
// Espejo de apps/api/internal/integracion/argos/formato (Go): mismo resultado para los mismos casos
// (testdata/telefonos.json, que prueban los dos lados). Los datos de Argos ya llegan normalizados
// desde la API (`telefonos`); esto es para lo que se captura en Iris (contacto de un ticket u orden,
// prospectos) y así todo se muestra igual.

// Solo espacio y tabulador ASCII (y salto de línea como separador), igual que en Go: `\s` de JS
// incluye espacios Unicode y daría otro resultado que la API.
const SEPARADORES = /[ \t]*(?:[/,;|\r\n]|[ \t]+y[ \t]+|[ \t]+o[ \t]+)[ \t]*/;
const PERMITIDOS = /^[0-9 +\-().]+$/;
const ESPACIOS = /[ \t]+/g;

function recortar(s: string): string {
    return s.replace(/^[ \t]+|[ \t]+$/g, "");
}

/** Parte un campo de texto libre en sus números (puede traer varios) y normaliza cada uno. */
export function telefonos(tipo: TipoTelefono, texto: string | null | undefined): Telefono[] {
    return recortar(texto ?? "")
        .split(SEPARADORES)
        .map((parte) => recortar(parte).replace(ESPACIOS, " "))
        .filter((parte) => parte !== "")
        .map((original) => {
            const n = normalizarTelefono(original);
            return { tipo, original, e164: n?.e164 ?? null, mostrar: n?.mostrar ?? original };
        });
}

/**
 * Guatemala (+502): 8 dígitos que empiezan en 2–7, con o sin 502, +502 o 00502 delante; se muestra
 * «+502 5512 3344». Otro país: solo con + o 00 y de 8 a 15 dígitos; se muestra como vino.
 * Cualquier otra cosa: null.
 */
export function normalizarTelefono(texto: string): { e164: string; mostrar: string } | null {
    const t = recortar(texto);
    if (t === "" || !PERMITIDOS.test(t)) return null;
    let internacional = t.startsWith("+");
    let digitos = t.replace(/[^0-9]/g, "");
    if (!internacional && digitos.startsWith("00")) {
        internacional = true;
        digitos = digitos.slice(2);
    }
    const mas = (t.match(/\+/g) ?? []).length;
    if (mas > 1 || (mas === 1 && !internacional)) return null;
    let local: string;
    if (digitos.length === 8 && !internacional) {
        local = digitos;
    } else if (digitos.length === 11 && digitos.startsWith("502")) {
        local = digitos.slice(3);
    } else if (internacional && !digitos.startsWith("502") && digitos.length >= 8 && digitos.length <= 15 && !digitos.startsWith("0")) {
        return { e164: `+${digitos}`, mostrar: t.replace(ESPACIOS, " ") };
    } else {
        return null;
    }
    const primero = local.charAt(0);
    if (primero < "2" || primero > "7") return null;
    return { e164: `+502${local}`, mostrar: `+502 ${local.slice(0, 4)} ${local.slice(4)}` };
}

/** El número para contactar: el primer móvil interpretable, si no el primer teléfono interpretable y, si ninguno, el primero. */
export function principal(lista: readonly Telefono[]): Telefono | null {
    for (const tipo of ["movil", "telefono"] as const) {
        const t = lista.find((x) => x.tipo === tipo && x.e164 !== null);
        if (t) return t;
    }
    return lista[0] ?? null;
}

// Los números de la orden -------------------------------------------------------------------------

/** Un número de la orden que se puede elegir: su clave para el servidor y cómo se ve. */
export type NumeroOrden = { clave: TelefonoOrden; etiqueta: string; telefono: Telefono };

const ETIQUETA: Record<TelefonoOrden, string> = { contacto: "Contacto en sitio", movil: "Móvil", principal: "Principal" };

/**
 * Los números de la orden, en el orden en que el servidor los prefiere (contacto en sitio, móvil,
 * principal), uno por clave y solo los que se pueden marcar. El servidor pone el número con la misma
 * clave (de la orden o de la instantánea del cliente): nunca viaja el que tiene el teléfono.
 */
export function numerosDeOrden(orden: Pick<OrdenVista, "contacto" | "cliente">): NumeroOrden[] {
    const delCliente = orden.cliente ? (orden.cliente.telefonos ?? telefonos("telefono", orden.cliente.telefono)) : [];
    const candidatos: [TelefonoOrden, Telefono | null][] = [
        ["contacto", telefonos("telefono", orden.contacto.telefono).find((t) => t.e164 !== null) ?? null],
        ["movil", delCliente.find((t) => t.tipo === "movil" && t.e164 !== null) ?? null],
        ["principal", delCliente.find((t) => t.tipo !== "movil" && t.e164 !== null) ?? null],
    ];
    const vistos = new Set<string>();
    const salida: NumeroOrden[] = [];
    for (const [clave, t] of candidatos) {
        if (!t?.e164 || vistos.has(t.e164)) continue;
        vistos.add(t.e164);
        const tipo = clave === "contacto" && t.tipo === "movil" ? " · móvil" : "";
        salida.push({ clave, etiqueta: ETIQUETA[clave] + tipo, telefono: t });
    }
    // Sin ninguno interpretable, el primero que haya (para «Desde mi celular»; el servidor dirá sin_contacto).
    if (salida.length === 0) {
        const primero = principal([...telefonos("telefono", orden.contacto.telefono), ...delCliente]);
        if (primero) salida.push({ clave: orden.contacto.telefono ? "contacto" : "principal", etiqueta: ETIQUETA[orden.contacto.telefono ? "contacto" : "principal"], telefono: primero });
    }
    return salida;
}

/** `tel:` con el número en E.164 (o como vino si no se pudo interpretar). */
export function enlaceTelefono(t: Telefono): string {
    return `tel:${(t.e164 ?? t.original).replace(/[^\d+]/g, "")}`;
}

// Qué forma se ofrece ------------------------------------------------------------------------------

/**
 * Por qué no se ofrece «Llamar por la empresa»: sin señal, revisando o el motivo de `GET /telefono`
 * (uno por caso, para decirle al técnico qué hacer). `sin_permiso`: el teléfono está bien pero su rol no
 * llama; `no_disponible`: lo que el técnico no puede arreglar ni nombrar (el audio de la instalación).
 */
export type SinEmpresa =
    | "sin_senal"
    | "revisando"
    | "sin_centralita"
    | "sin_extension"
    | "extension_escritorio"
    | "sin_credencial"
    | "registro_sin_probar"
    | "telefono_apagado"
    | "sin_permiso"
    | "no_disponible";

/**
 * ¿Se ofrece «Llamar por la empresa»? Solo con señal y con el teléfono disponible para la app
 * (`GET /telefono`: `disponible` y `dispositivos` con `app`, y permiso de llamar). Tener el teléfono
 * abierto en el panel (otra pestaña u otro equipo) no lo quita: la app lo abre solo para llamar.
 */
export function formaEmpresa(conexion: Conexion, mio: TelefonoMio | null): { ofrecer: true } | { ofrecer: false; motivo: SinEmpresa } {
    if (conexion === "sin_conexion") return { ofrecer: false, motivo: "sin_senal" };
    if (!mio) return { ofrecer: false, motivo: "revisando" };
    if (mio.disponible && (mio.dispositivos ?? []).includes("app") && mio.puede.llamar) return { ofrecer: true };
    if (mio.disponible) return { ofrecer: false, motivo: mio.puede.llamar ? "no_disponible" : "sin_permiso" };
    return { ofrecer: false, motivo: motivoCampo(mio.motivo) };
}

function motivoCampo(m: TelefonoMio["motivo"] | undefined): SinEmpresa {
    switch (m) {
        case "sin_centralita":
        case "sin_extension":
        case "extension_escritorio":
        case "sin_credencial":
        case "registro_sin_probar":
        case "telefono_apagado":
            return m;
        default:
            return "no_disponible";
    }
}

const CELULAR = "Mientras tanto puedes llamar desde tu celular.";

/** El aviso de la hoja cuando no se ofrece por la empresa (pantallas 24b y 31): qué pasa y qué hacer. */
export function textoSinEmpresa(motivo: SinEmpresa): { titulo: string; detalle: string } | null {
    switch (motivo) {
        case "sin_senal":
            return { titulo: "Sin señal", detalle: "«Llamar por la empresa» vuelve cuando haya señal. Desde tu celular sí puedes llamar ahora." };
        case "sin_centralita":
            return { titulo: "Tu empresa todavía no tiene el teléfono de la oficina conectado", detalle: `Pídele a un administrador que lo conecte. ${CELULAR}` };
        case "sin_extension":
            return { titulo: "Todavía no tienes extensión de la empresa", detalle: `Pídesela a tu supervisor. ${CELULAR}` };
        case "extension_escritorio":
            return {
                titulo: "Tu extensión está puesta en un teléfono de escritorio",
                detalle: `Para llamar desde aquí, pídele a un administrador que la cambie en Ajustes › Centralita › Extensiones. ${CELULAR}`,
            };
        case "sin_credencial":
            return { titulo: "Falta la contraseña de tu extensión", detalle: `Pídele a un administrador que la escriba en Ajustes › Centralita › Extensiones. ${CELULAR}` };
        case "registro_sin_probar":
            return {
                titulo: "La contraseña de tu extensión no está comprobada",
                detalle: `Pídele a un administrador que la revise y toque «Probar registro» en Ajustes › Centralita › Extensiones. ${CELULAR}`,
            };
        case "telefono_apagado":
            return { titulo: "El teléfono de la empresa está apagado", detalle: `Pídele a un administrador que lo encienda en Ajustes › Centralita › Teléfono. ${CELULAR}` };
        case "sin_permiso":
            return { titulo: "Tu usuario no tiene permiso para llamar por la empresa", detalle: `Pídeselo a tu supervisor. ${CELULAR}` };
        case "no_disponible":
            return { titulo: "Llamar por la empresa no está disponible por ahora", detalle: `Avísale a tu supervisor si sigue así. ${CELULAR}` };
        case "revisando":
            return null;
    }
}

/** El nombre accesible del indicador del encabezado (pantallas 23 y 27). */
export function textoIndicadorTelefono(forma: ReturnType<typeof formaEmpresa>): string {
    if (forma.ofrecer) return "Teléfono listo para llamar";
    if (forma.motivo === "sin_senal") return "Teléfono: sin señal";
    if (forma.motivo === "revisando") return "Teléfono: revisando";
    return "Teléfono: solo desde tu celular";
}

/**
 * ¿La señal alcanza para el audio? Con la Network Information API (Chrome de Android): en 2G o con
 * más de 1,5 s de ida y vuelta, no (el cliente no te oiría bien). Sin el dato, sí (no se sabe).
 */
export function senalDebil(red: { effectiveType?: string; rtt?: number } | undefined): boolean {
    if (!red) return false;
    if (red.effectiveType === "slow-2g" || red.effectiveType === "2g") return true;
    return typeof red.rtt === "number" && red.rtt > 1500;
}

// Cómo terminó -------------------------------------------------------------------------------------

/** Cómo terminó la llamada por la empresa, para el aviso de la orden (pantallas 34 y 36). */
export type FinLlamada = "terminada" | "no_contesto" | "ocupado" | "fallo";

/** La causa de JsSIP (https://jssip.net/documentation/3.x/api/causes/) en lo que ve el técnico. */
export function finDeLlamada(causa: string | undefined, contestada: boolean): FinLlamada {
    if (contestada) return "terminada";
    switch (causa) {
        case "Busy":
            return "ocupado";
        case "No Answer":
        case "Unavailable":
        case "Rejected":
        case "Canceled":
        case "Not Found":
            return "no_contesto";
        default:
            return "fallo";
    }
}

/** Duración en llano: «3 min 12 s», «45 s». */
export function duracionLlana(segundos: number): string {
    const s = Math.max(0, Math.round(segundos));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r === 0 ? `${m} min` : `${m} min ${r} s`;
}

/** El reloj de la llamada en curso: «03:07». */
export function relojLlamada(segundos: number): string {
    const s = Math.max(0, Math.floor(segundos));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Las iniciales del cliente en la pantalla de la llamada. */
export function inicialesLlamada(nombre: string): string {
    return nombre
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p.charAt(0).toUpperCase())
        .join("");
}

/** Lo que ve el técnico en la orden después de intentar llamar por la empresa (pantallas 28–30 y 36). */
export type AvisoLlamada = "iris" | "senal" | "microfono" | "no_contesto" | "ocupado" | "limite";

/**
 * Los textos de cada aviso. `microfono` depende de la plataforma (dónde se da el permiso): el
 * navegador lo da junto a la dirección; Android, en los ajustes de la app (`detalleNativo`).
 */
export const AVISOS_LLAMADA: Record<AvisoLlamada, { tono: Extract<TonoEstado, "error" | "warning">; titulo: string; detalle: string; detalleNativo?: string; reintentar: string | null }> = {
    iris: {
        tono: "error",
        titulo: "No se pudo llamar",
        detalle: "No se pudo conectar con la centralita de la oficina en este momento. Vuelve a intentarlo en un rato. Si es urgente, puedes llamar desde tu celular: el cliente verá tu número.",
        reintentar: "Reintentar",
    },
    senal: {
        tono: "warning",
        titulo: "La señal está muy débil para llamar por la empresa",
        detalle: "Con esta señal el cliente no te oiría bien. Busca mejor señal o llama desde tu celular.",
        reintentar: "Reintentar",
    },
    microfono: {
        tono: "error",
        titulo: "La app no tiene permiso para usar el micrófono",
        detalle:
            "Toca el candado junto a la dirección, arriba › Micrófono › Permitir. Si ya dice «Permitir»: en Android, Ajustes del teléfono › Apps › Chrome › Permisos › Micrófono; en iPhone, Ajustes › Safari › Micrófono. Luego toca «Reintentar».",
        detalleNativo: "Toca «Abrir ajustes» › Permisos › Micrófono › Permitir. Luego vuelve y toca «Reintentar».",
        reintentar: "Reintentar",
    },
    no_contesto: { tono: "warning", titulo: "No contestó", detalle: "La llamada quedó en la orden como «No contestó».", reintentar: "Llamar otra vez" },
    ocupado: { tono: "warning", titulo: "El número está ocupado", detalle: "Intenta de nuevo en unos minutos.", reintentar: "Llamar otra vez" },
    limite: { tono: "error", titulo: "Llegaste al límite de llamadas de hoy", detalle: "Lo pone la empresa. Si es urgente, llama desde tu celular.", reintentar: null },
};

/** Los textos fijos de la hoja, la explicación del micrófono y la pantalla de la llamada. */
export const TEXTOS_LLAMADA = {
    empresa: "Llamar por la empresa",
    empresaDetalle: "El cliente ve el número de la empresa · queda en la orden",
    celular: "Llamar desde mi celular",
    celularCorto: "Desde mi celular",
    /** «El cliente verá **tu número personal**.» */
    celularVera: "El cliente verá",
    celularAviso: "tu número personal",
    celularSinSenal: "La llamada directa se anota en la orden en cuanto vuelva la señal.",
    celularConSenal: "No pasa por Iris: en la orden queda solo «llamada directa», sin duración ni audio.",
    permisoTitulo: "Iris Campo necesita el micrófono para esta llamada",
    /** Seguido de «Permitir» en negrita y un punto. */
    permisoDetalle: "Solo lo usa mientras hablas con el cliente. Tu teléfono te va a preguntar: toca",
    permisoBoton: "Permitir",
    permisoPermitir: "Permitir el micrófono",
    permisoCelular: "Mejor desde mi celular",
    llamando: "Llamando…",
    sonando: "Sonando…",
    teclado: "Marca lo que te pida la grabación del otro lado.",
    pie: "Queda en la orden y en la ficha del cliente",
    soloSalientes: "Por ahora solo llamas tú: las llamadas a tu extensión no suenan en la app.",
    datosTitulo: "Datos móviles",
    datos: "Una llamada usa cerca de 0,5 MB por minuto (unos 5 MB en 10 minutos).",
    directaGuardada: "Llamada directa guardada en el teléfono: se anota en la orden al volver la señal",
} as const;

/** «Por Iris con tu extensión 311 · el cliente ve el número de la empresa». */
export function textoPieLlamada(extension: string | null): string {
    return `Por Iris${extension ? ` con tu extensión ${extension}` : ""} · el cliente ve el número de la empresa`;
}

/** «Llamada terminada · 3 min 12 s · quedó en la orden». */
export function textoLlamadaTerminada(segundos: number | null): string {
    return `Llamada terminada${segundos === null ? "" : ` · ${duracionLlana(segundos)}`} · quedó en la orden`;
}

/** «Llamada directa anotada en la orden (14:05)». */
export function textoDirectaAnotada(hora: string): string {
    return `Llamada directa anotada en la orden (${hora})`;
}

// Las llamadas de la orden -------------------------------------------------------------------------

/** Una fila de la tarjeta «Llamadas» de la orden (pantallas 34 y 35). */
export type FilaLlamada = { id: string; tipo: "empresa" | "directa"; titulo: string; detalle: string; tono: "success" | "warning" | "neutral"; pendiente: boolean };

const hora = (iso: string) => new Intl.DateTimeFormat("es-GT", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Guatemala" }).format(Date.parse(iso));

/** Las llamadas de la orden (del servidor y las directas que siguen en la cola), de la más nueva a la más vieja. */
export function filasLlamadas(servidor: readonly Llamada[], pendientes: readonly { id: string; ocurridoEn: string }[], extension: string | null): FilaLlamada[] {
    const filas: (FilaLlamada & { en: string })[] = [];
    const ids = new Set(servidor.map((l) => l.id));
    for (const l of servidor) {
        const en = l.sonoEn ?? l.terminadaEn ?? new Date(0).toISOString();
        if (l.origen === "celular") {
            filas.push({ id: l.id, tipo: "directa", titulo: "Llamada directa desde tu celular", detalle: `${hora(en)} · sin duración`, tono: "neutral", pendiente: false, en });
            continue;
        }
        const quien = extension ? `Por la empresa · tú (ext. ${extension})` : "Por la empresa";
        const contesto = l.contestadaEn !== null && l.contestadaEn !== undefined;
        const resultado = contesto ? `${duracionLlana(l.duracionSeg ?? 0)} · Contestó` : l.estado === "en_curso" || l.estado === "marcando" || l.estado === "conectando" ? "En curso" : "No contestó";
        filas.push({ id: l.id, tipo: "empresa", titulo: quien, detalle: `${hora(en)} · ${resultado}`, tono: contesto ? "success" : "warning", pendiente: false, en });
    }
    for (const p of pendientes) {
        if (ids.has(p.id)) continue;
        filas.push({ id: p.id, tipo: "directa", titulo: "Llamada directa desde tu celular", detalle: hora(p.ocurridoEn), tono: "neutral", pendiente: true, en: p.ocurridoEn });
    }
    return filas.sort((a, b) => Date.parse(b.en) - Date.parse(a.en)).map((f) => ({ id: f.id, tipo: f.tipo, titulo: f.titulo, detalle: f.detalle, tono: f.tono, pendiente: f.pendiente }));
}

export { hora as horaLlamada };
