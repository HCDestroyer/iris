import { z } from "zod";
import { formatearFecha, haceCuanto } from "@/lib/fechas";
import { duracionCorta } from "@/lib/voz/presentacion";
import type { Llamada } from "@/lib/voz/tipos";
import { PUERTO_AMI, type Centralita, type PruebaCentralita } from "./tipos";

/* Textos y reglas de la centralita (E4a). Todo en llano: el PM no es técnico. */

export type Tono = "success" | "warning" | "error" | "info" | "neutral";

/** El estado de la conexión como lo dice la pantalla (y si pide actuar). */
export function estadoConexion(c: Pick<Centralita, "estado" | "errorCodigo" | "activa" | "desconectadaDesde">, ahora: number): { tono: Tono; texto: string; detalle?: string; actuar: boolean } {
    if (!c.activa || c.estado === "desactivada") return { tono: "neutral", texto: "Apagada", detalle: "Iris no escucha la centralita.", actuar: false };
    if (c.estado === "conectada") return { tono: "success", texto: "Conectada", actuar: false };
    if (c.estado === "desconectada") {
        const desde = c.desconectadaDesde ? ` desde las ${horaCorta(c.desconectadaDesde)}` : "";
        return {
            tono: "warning",
            texto: "Sin conexión",
            detalle: `Sin conexión${desde}. Iris vuelve a intentar sola. Mientras tanto no salen las ventanas y las llamadas de ese rato no quedan en Iris.`,
            actuar: ahora - Date.parse(c.desconectadaDesde ?? "") > 5 * 60_000,
        };
    }
    switch (c.errorCodigo) {
        case "huella_cambiada":
            return {
                tono: "error",
                texto: "Detenida",
                detalle: "El certificado de la centralita cambió. Por seguridad Iris dejó de conectarse. Si tú lo cambiaste en Issabel, compáralo y confírmalo; si no, avisa a quien administra la centralita.",
                actuar: true,
            };
        case "permisos_de_mas":
            return { tono: "error", texto: "Detenida", detalle: "El usuario de la centralita puede hacer cambios. Iris solo acepta un usuario de solo lectura (write vacío).", actuar: true };
        case "credenciales":
            return { tono: "error", texto: "No entra", detalle: "La centralita rechazó el usuario o la contraseña. Revísalos en «Editar».", actuar: true };
        default:
            return { tono: "error", texto: "Con error", detalle: "No se pudo conectar. Revisa la conexión en «Editar».", actuar: true };
    }
}

function horaCorta(iso: string): string {
    return formatearFecha(iso)?.slice(-5) ?? "";
}

/** «hace 1 min», o nada si nunca hubo señal. */
export function ultimaSenal(c: Pick<Centralita, "ultimoEventoEn" | "conectadaEn">, ahora: number): string | undefined {
    const iso = c.ultimoEventoEn ?? c.conectadaEn;
    return iso ? haceCuanto(iso, ahora) : undefined;
}

/** La huella SHA-256 como la muestra `openssl` (AB:CD:…), en mayúsculas. */
export function huellaLegible(hex: string | null | undefined): string {
    if (!hex) return "";
    return (hex.toUpperCase().match(/.{1,2}/g) ?? []).join(":");
}

/** Qué decir después de «Probar conexión». */
export function textoPrueba(p: PruebaCentralita): { tono: Tono; titulo: string; detalle: string; listo: boolean } {
    switch (p.estado) {
        case "ok":
            return { tono: "success", titulo: "Conecta bien", detalle: "La conexión va cifrada, el usuario y la contraseña son correctos y solo puede leer.", listo: true };
        case "permisos_de_mas":
            return {
                tono: "error",
                titulo: "Este usuario puede hacer cambios en la centralita",
                detalle: `Iris solo necesita leer. Usa un usuario con «write» vacío y vuelve a probar${(p.accionesDeMas ?? []).length ? ` (hoy puede: ${(p.accionesDeMas ?? []).slice(0, 4).join(", ")})` : ""}.`,
                listo: false,
            };
        case "huella_distinta":
            return {
                tono: "error",
                titulo: "El certificado no es el guardado",
                detalle: "La centralita presentó otro certificado. Abajo está la huella nueva: compárala con la de Issabel y, si es la misma, confírmala para reemplazar la guardada.",
                listo: false,
            };
        case "sin_comprobar":
            return {
                tono: "error",
                titulo: "No se pudieron revisar los permisos",
                detalle: "Iris entró a la centralita, pero no le dejó ver qué puede hacer el usuario. Revisa que sea un usuario AMI normal con «write» vacío y vuelve a probar.",
                listo: false,
            };
        default:
            return {
                tono: "error",
                titulo: "No se pudo conectar",
                detalle: "Revisa, en este orden: que Iris llegue a esa dirección (VPN o túnel), que el AMI cifrado esté encendido en el puerto 5039, y el usuario y la contraseña.",
                listo: false,
            };
    }
}

/** Formulario de la conexión (espejo del validador del servidor). */
export const esquemaConexion = z
    .object({
        nombre: z.string().trim().min(1, "Ponle un nombre").max(80),
        host: z
            .string()
            .trim()
            .min(1, "Escribe la dirección")
            .max(253)
            .refine((v) => !/^[a-z]+:\/\//i.test(v) && !v.includes("/") && !v.includes(":"), "Solo la IP o el nombre, sin http:// ni puerto"),
        puerto: z.number().int().min(1).max(65535),
        usuario: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,64}$/, "Solo letras, números, punto, guion y guion bajo"),
        cambiarSecreto: z.boolean(),
        secreto: z.string(),
    })
    .superRefine((v, ctx) => {
        if (!v.cambiarSecreto) return;
        if (v.secreto.length < 8 || v.secreto.length > 128) ctx.addIssue({ code: "custom", path: ["secreto"], message: "Entre 8 y 128 caracteres" });
        else if (/[\r\n\0]/.test(v.secreto)) ctx.addIssue({ code: "custom", path: ["secreto"], message: "Sin saltos de línea" });
    });

export type ValoresConexion = z.infer<typeof esquemaConexion>;

export function valoresConexion(c: Centralita | null): ValoresConexion {
    return { nombre: c?.nombre ?? "", host: c?.host ?? "", puerto: c?.puerto ?? PUERTO_AMI, usuario: c?.usuario ?? "", cambiarSecreto: c === null, secreto: "" };
}

/** La contraseña guardada no viaja a otro servidor: con otro host, puerto o usuario hay que escribirla. */
export function cambiaDestino(v: Pick<ValoresConexion, "host" | "puerto" | "usuario">, c: Centralita | null): boolean {
    return c !== null && (v.host.trim().toLowerCase() !== c.host || v.puerto !== c.puerto || v.usuario.trim() !== c.usuario);
}

/**
 * «Motivo cuando no suena»: lo que se le explica a quien ve la señal de una llamada perdida. Iris no
 * interpreta: «ocupado» no es «No molestar».
 */
export const AYUDA_SENAL = "Iris solo ve lo que informa la centralita. «Ocupado» puede ser otra llamada, No molestar o un rechazo del teléfono; Iris no puede distinguirlos.";

/** Una línea de una llamada de la centralita para la ficha y el historial. `conSenal`: alguna extensión trae lo que informó la centralita. */
export function lineaLlamada(l: Llamada): { tipo: "entrante" | "saliente" | "perdida"; titulo: string; detalle: string; conSenal: boolean } {
    const persona = l.usuario?.nombre;
    const ext = l.centralita?.extension ?? l.centralita?.tuExtension;
    const cuando = formatearFecha(l.sonoEn) ?? "";
    const partes = [cuando];
    if (ext) partes.push(`ext. ${ext}`);
    if (l.ticketId) partes.push(`ticket #${l.ticketId}`);
    if (l.resultado) partes.push(TEXTO_RESULTADO[l.resultado] ?? l.resultado);
    if (l.estado === "perdida") {
        const receptores = l.centralita?.receptores ?? [];
        // Con lo que informó la centralita de cada extensión («201: ocupado (causa 17)»); sin señal, solo la extensión.
        const a = receptores.map((r) => (r.senalTexto ? `${r.extension}: ${r.senalTexto}` : r.extension));
        const conSenal = receptores.some((r) => !!r.senalTexto);
        return { tipo: "perdida", titulo: "Sin respuesta", detalle: [cuando, a.length ? `sonó en ${a.join(" y ")}` : ""].filter(Boolean).join(" · "), conSenal };
    }
    const dur = l.duracionSeg != null ? ` · ${duracionCorta(l.duracionSeg)}` : "";
    if (l.direccion === "saliente") return { tipo: "saliente", titulo: `${persona ?? "Alguien"} llamó${dur}`, detalle: partes.join(" · "), conSenal: false };
    if (l.estado === "sonando") return { tipo: "entrante", titulo: "Sonando", detalle: partes.join(" · "), conSenal: false };
    return { tipo: "entrante", titulo: `${persona ? `Contestó ${persona}` : "Contestada"}${dur}`, detalle: partes.join(" · "), conSenal: false };
}

const TEXTO_RESULTADO: Record<string, string> = { resuelto: "Resuelto", devolver: "Devolver la llamada", equivocado: "Equivocado", otro: "Otro", ticket_creado: "Ticket creado" };

/** Resultados que se eligen al anotar una llamada de la centralita (el ticket va aparte). */
export const RESULTADOS_CENTRALITA = [
    { valor: "resuelto", texto: "Resuelto" },
    { valor: "devolver", texto: "Devolver la llamada" },
    { valor: "equivocado", texto: "Equivocado" },
    { valor: "otro", texto: "Otro" },
] as const;

/** Quién llama en la ventana de la centralita: nunca un nombre inventado (el CallerIDName no se usa). */
export function quienCentralita(l: Pick<Llamada, "titulo" | "numero" | "contacto" | "centralita">): { nombre: string; conocido: boolean; varios: boolean } {
    if (l.contacto.tipo === "cliente" && l.titulo && l.titulo !== l.numero) return { nombre: l.titulo, conocido: true, varios: false };
    const varios = (l.centralita?.coincidencias ?? 0) > 1;
    if (l.numero === "") return { nombre: "Número oculto", conocido: false, varios: false };
    return { nombre: varios ? l.numero : "Número desconocido", conocido: false, varios };
}

/* Empresa a la que pertenece la centralita (la activa del selector): varias empresas pueden compartir la misma Issabel. */

/** «Centralita · {empresa}»: el título de la pantalla dice en qué empresa se trabaja. */
export function tituloCentralita(empresa: string | null | undefined): string {
    return empresa ? `Centralita · ${empresa}` : "Centralita";
}

/** «Asignar extensión en {empresa}». */
export function tituloAsignarExtension(empresa: string | null | undefined): string {
    return empresa ? `Asignar extensión en ${empresa}` : "Asignar extensión";
}

/** Personas a las que se les puede asignar: las de la empresa activa y quien no tiene empresas propias (rol global). */
export function personasDeEmpresa<T extends { empresas: readonly number[] }>(usuarios: readonly T[], empresa: number | null | undefined): T[] {
    if (empresa == null) return [...usuarios];
    return usuarios.filter((u) => u.empresas.length === 0 || u.empresas.includes(empresa));
}

/** Una centralita de otra empresa, como se ofrece para copiar su conexión (sin la contraseña). */
export type OrigenCopia = { empresaId: number; empresaNombre: string; nombre: string; host: string; puerto: number; usuario: string };

/** La línea de una opción de «Copiar la conexión»: empresa y a qué Issabel apunta. */
export function etiquetaOrigenCopia(o: Pick<OrigenCopia, "empresaNombre" | "host" | "puerto">): string {
    return `${o.empresaNombre} · ${o.host}:${o.puerto}`;
}

/** El texto del estado vacío (el título ya dice qué empresa es): cada empresa tiene su centralita. */
export function textoSinCentralita(hayOrigenes: boolean): string {
    return hayOrigenes
        ? "Cada empresa tiene la suya, aunque varias usen la misma Issabel: créala o copia la conexión de otra empresa tuya."
        : "Cada empresa tiene la suya, aunque varias usen la misma Issabel. Sin ella, a su equipo no le sale la ventana de quién llama ni puede llamar desde Iris.";
}
