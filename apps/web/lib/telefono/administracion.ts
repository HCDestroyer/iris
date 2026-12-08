import { z } from "zod";
import { ErrorApi } from "@/lib/api/errores";
import type { ExtensionCentralita } from "@/lib/centralita/tipos";
import type { PruebaRegistro, PruebaTelefono, RelevoTelefono, TelefonoCentralita } from "@iris/telefono";

/*
 * Administración del teléfono de Iris (contratos/voz.md §3.12, E4c; runbook centralita-issabel §9):
 * el formulario del WSS y los límites (espejo del validador del servidor), los resultados de
 * «Probar» y «Probar registro» en llano, y el estado de cada extensión.
 */

export type Tono = "success" | "warning" | "error" | "info" | "neutral";

const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/** Un entero entre `min` y `max` escrito en un `CampoNumero` (texto). */
const entero = (min: number, max: number) =>
    z
        .string()
        .trim()
        .refine((v) => /^[0-9]{1,6}$/.test(v) && Number(v) >= min && Number(v) <= max, `De ${min} a ${max}`);

/** Una IP (v4 o v6) escrita sin puerto ni corchetes. El servidor decide cuáles se permiten. */
export function esIP(v: string): boolean {
    const t = v.trim();
    if (/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(t)) return true;
    return (t.match(/:/g) ?? []).length >= 2 && /^[0-9a-fA-F:.]{2,45}$/.test(t) && (t.match(/::/g) ?? []).length <= 1;
}

/**
 * IPs a las que el relevo nunca manda audio (espejo de `relevo.IPAudioValida` del servidor): loopback,
 * link-local (también la de metadatos de la nube), multicast, sin especificar y de difusión.
 */
export function ipAudioProhibida(v: string): boolean {
    const t = v.trim().toLowerCase();
    const o = t.split(".").map(Number);
    if (o.length === 4 && o.every((n) => Number.isInteger(n))) {
        const [a = 0, b = 0, , d = 0] = o;
        // También .0 y .255: sin saber la máscara pueden ser la red o la difusión dirigida de una subred.
        return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224 || d === 0 || d === 255;
    }
    return t === "::" || t === "::1" || t.startsWith("fe80:") || t.startsWith("ff");
}

const ipAudio = z
    .string()
    .trim()
    .refine((v) => v !== "", "Escribe la IP de la Issabel (la que ve Iris por la VPN o la red local)")
    .refine((v) => v === "" || esIP(v), "Escribe solo la IP (p. ej. 10.20.0.5), sin puerto")
    .refine((v) => !esIP(v) || !ipAudioProhibida(v), "Esa IP no se permite (loopback, link-local o multicast)");

export const esquemaTelefono = z.object({
    wssPuerto: entero(1, 65535),
    wssRuta: z.string().trim().regex(/^\/[A-Za-z0-9/_.-]{0,63}$/, "Empieza con / (p. ej. /ws)"),
    sipDominio: z
        .string()
        .trim()
        .max(253)
        .refine((v) => v === "" || HOST.test(v.toLowerCase().replace(/\.$/, "")), "Un nombre de dominio o una IP, sin sip: ni puerto"),
    prefijoSalida: z.string().trim().regex(/^[0-9]{0,6}$/, "Hasta 6 dígitos"),
    llamadasPorUsuarioDia: entero(1, 300),
    llamadasSimultaneas: entero(1, 100),
    confirmoRestricciones: z.boolean(),
    audioIp: ipAudio,
    // Desde 10000 (nunca RADIUS, CoA ni SIP) y de a lo más 20001 puertos (espejo del servidor).
    audioPuertoMin: entero(10000, 65535),
    audioPuertoMax: entero(10000, 65535),
    relevoMaxAsignaciones: entero(1, 200),
})
    .refine((v) => Number(v.audioPuertoMin) <= Number(v.audioPuertoMax), { path: ["audioPuertoMax"], message: "Tiene que ser mayor o igual que el primero" })
    .refine((v) => Number(v.audioPuertoMax) - Number(v.audioPuertoMin) + 1 <= 20001, { path: ["audioPuertoMax"], message: "A lo más 20001 puertos (el de fábrica es 10000 a 20000)" });

export type ValoresTelefono = z.infer<typeof esquemaTelefono>;

export function valoresTelefono(t: TelefonoCentralita | undefined | null): ValoresTelefono {
    return {
        wssPuerto: String(t?.wssPuerto ?? 8089),
        wssRuta: t?.wssRuta ?? "/ws",
        sipDominio: t?.sipDominio ?? "",
        prefijoSalida: t?.prefijoSalida ?? "",
        llamadasPorUsuarioDia: String(t?.llamadasPorUsuarioDia ?? 60),
        llamadasSimultaneas: String(t?.llamadasSimultaneas ?? 10),
        confirmoRestricciones: !!t?.restriccionesConfirmadasEn,
        audioIp: t?.audioIp ?? "",
        audioPuertoMin: String(t?.audioPuertoMin ?? 10000),
        audioPuertoMax: String(t?.audioPuertoMax ?? 20000),
        relevoMaxAsignaciones: String(t?.relevoMaxAsignaciones ?? 40),
    };
}

/** Cambiar puerto, ruta, huella o dominio apaga el teléfono y obliga a probar otra vez (servidor). */
export function cambiaConexionTelefono(v: Pick<ValoresTelefono, "wssPuerto" | "wssRuta" | "sipDominio">, t: TelefonoCentralita | undefined | null, huella: string | null): boolean {
    if (!t) return true;
    return Number(v.wssPuerto) !== t.wssPuerto || v.wssRuta.trim() !== t.wssRuta || (v.sipDominio.trim().toLowerCase() || null) !== (t.sipDominio ?? null) || (huella !== null && huella !== t.huellaWss);
}

export function textoPruebaTelefono(p: Pick<PruebaTelefono, "estado">): { tono: Tono; titulo: string; detalle: string } {
    switch (p.estado) {
        case "ok":
            return { tono: "success", titulo: "La Issabel respondió por WSS", detalle: "Iris se conectó al puerto y la centralita contestó en SIP. Compara la huella del certificado con la de tu Issabel." };
        case "huella_distinta":
            return { tono: "error", titulo: "El certificado cambió", detalle: "La huella no es la que guardaste. Si renovaste el certificado del 8089, abajo está la nueva: compárala con la de tu Issabel, confírmala y guarda para reemplazar la anterior. Si no lo renovaste, no la confirmes y avisa a quien administra la centralita." };
        case "no_es_sip":
            return { tono: "error", titulo: "Abrió, pero no habla SIP", detalle: "Revisa el transporte transport-wss de PJSIP (pjsip reload) y la ruta (de fábrica /ws)." };
        case "no_conecta":
            return { tono: "error", titulo: "No conecta", detalle: "Revisa que el 8089 esté encendido (tlsenable en http.conf), el firewall solo con la IP de Iris y la VPN." };
    }
}

export function textoPruebaRegistro(p: Pick<PruebaRegistro, "estado">, extension: string): { tono: Tono; titulo: string; detalle: string } {
    switch (p.estado) {
        case "ok":
            return { tono: "success", titulo: `La centralita aceptó la extensión ${extension}`, detalle: "Ya le puede sonar en Iris." };
        case "credenciales":
            return {
                tono: "error",
                titulo: `La centralita no aceptó la contraseña de la extensión ${extension}`,
                detalle: `Revisa en Issabel la contraseña (Secret) de la ${extension} y escríbela otra vez aquí con «Cambiar la contraseña». Iris no vuelve a probar la misma: la Issabel bloquearía a Iris después de varios intentos fallidos.`,
            };
        case "huella_distinta":
            return { tono: "error", titulo: "El certificado de la Issabel cambió", detalle: "Prueba el teléfono en «Teléfono en Iris» y compara la huella nueva." };
        case "no_conecta":
            return { tono: "error", titulo: "No conecta con la Issabel", detalle: "Revisa el 8089, el firewall y la VPN en «Teléfono en Iris»." };
        case "sin_credencial":
            return { tono: "warning", titulo: "Falta la contraseña", detalle: "Escribe la contraseña de la extensión y guarda." };
    }
}

const enLlano = (seg: number) => (seg > 90 ? `${Math.ceil(seg / 60)} min` : `${Math.max(1, Math.round(seg))} s`);

/**
 * Por qué «Probar registro» no se pudo hacer ahora (429 del servidor, con `Retry-After`), en llano. Null
 * si el error es otro.
 */
export function esperaPruebaRegistro(e: unknown): string | null {
    if (!(e instanceof ErrorApi) || e.estado !== 429) return null;
    const espera = enLlano(e.reintentarEn ?? 60);
    switch (e.codigo) {
        case "credencial_rechazada":
            return "La centralita ya rechazó esta contraseña: escríbela otra vez con «Cambiar la contraseña».";
        case "demasiados_rechazos":
            return `La centralita rechazó varias contraseñas seguidas; para que no bloquee a Iris, espera ${espera}.`;
        default:
            return `Espera ${espera}.`;
    }
}

/** Por qué la centralita quedó sin IP de audio (lo decide el servidor al cambiar el host o al probar el AMI). */
export function textoAudioMotivo(m: TelefonoCentralita["audioMotivo"] | undefined): { titulo: string; detalle: string } | null {
    switch (m) {
        case "pendiente_prueba":
            return { titulo: "Falta probar la centralita", detalle: "Cambió el host: la IP de audio se copia del host nuevo cuando pase la prueba de la conexión con la centralita." };
        case "conflicto":
            return { titulo: "La IP de audio es de otra empresa", detalle: "Esa IP ya es la Issabel de otra empresa, que la usaba desde antes. Revisa el host o escribe la IP correcta." };
        case "host_cambiado":
            return { titulo: "Cambió el host", detalle: "La IP de audio se quitó al cambiar el host. Escríbela otra vez." };
        default:
            return null;
    }
}

/** El teléfono de la empresa: un punto si está encendido; si no, lo que falta. */
export function estadoTelefonoCentralita(t: TelefonoCentralita | undefined | null): { tono: Tono; texto: string; falta: string | null } {
    if (!t) return { tono: "neutral", texto: "Sin configurar", falta: "Configura el WSS de la Issabel." };
    if (t.audioMotivo === "conflicto") return { tono: "warning", texto: "Sin audio", falta: textoAudioMotivo("conflicto")?.detalle ?? null };
    if (t.activo) return { tono: "success", texto: "Encendido", falta: null };
    if (!t.huellaWss) return { tono: "neutral", texto: "Sin configurar", falta: "Configura el WSS de la Issabel." };
    if (!t.restriccionesConfirmadasEn) return { tono: "warning", texto: "Apagado", falta: "Confirma que la Issabel está configurada como dice la guía." };
    if (!t.audioIp) return { tono: "warning", texto: "Apagado", falta: textoAudioMotivo(t.audioMotivo)?.detalle ?? "Escribe la IP de audio de la Issabel." };
    if (!t.probadoEn) return { tono: "warning", texto: "Apagado", falta: "Prueba el teléfono con los datos guardados." };
    return { tono: "neutral", texto: "Apagado", falta: null };
}

/**
 * La Issabel rechazó la contraseña guardada y no se escribió otra desde entonces: no se ofrece «Probar
 * registro» ni «Reintentar», solo «Cambiar la contraseña» (el servidor responde 429 `credencial_rechazada`).
 */
export function credencialRechazada(x: Pick<ExtensionCentralita, "sipGuardadoEn" | "sipRechazadoEn">): boolean {
    if (!x.sipRechazadoEn) return false;
    return !x.sipGuardadoEn || Date.parse(x.sipGuardadoEn) <= Date.parse(x.sipRechazadoEn);
}

/** Dónde contesta cada persona y si su credencial está probada. */
export function estadoExtension(x: Pick<ExtensionCentralita, "tipo" | "sipGuardadoEn" | "sipProbadoEn" | "sipRechazadoEn">): { donde: string; tono: Tono; texto: string } {
    if (x.tipo === "escritorio") return { donde: "Teléfono de escritorio", tono: "neutral", texto: "Solo ve quién llama (sin audio en Iris)" };
    if (!x.sipGuardadoEn) return { donde: "En Iris", tono: "warning", texto: "Falta la contraseña de la extensión" };
    if (credencialRechazada(x)) return { donde: "En Iris", tono: "error", texto: "La centralita no aceptó la contraseña: hay que escribirla otra vez" };
    if (!x.sipProbadoEn) return { donde: "En Iris", tono: "error", texto: "La centralita no aceptó la contraseña o falta probar el registro" };
    return { donde: "En Iris", tono: "success", texto: "Registro probado" };
}

export const esquemaExtension = z
    .object({
        tipo: z.enum(["navegador", "escritorio"]),
        sipUsuario: z.string().trim(),
        cambiarSecreto: z.boolean(),
        sipSecreto: z.string(),
    })
    .superRefine((v, ctx) => {
        if (v.tipo !== "navegador") return;
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(v.sipUsuario)) ctx.addIssue({ code: "custom", path: ["sipUsuario"], message: "Solo letras, números, punto, guion y guion bajo" });
        if (!v.cambiarSecreto) return;
        if (v.sipSecreto.length < 8 || v.sipSecreto.length > 128) ctx.addIssue({ code: "custom", path: ["sipSecreto"], message: "Entre 8 y 128 caracteres" });
        else if (/[\r\n\0"\\]/.test(v.sipSecreto)) ctx.addIssue({ code: "custom", path: ["sipSecreto"], message: "Sin saltos de línea, comillas ni \\" });
    });

export type ValoresExtension = z.infer<typeof esquemaExtension>;

// Relevo de audio (de toda la instalación) ---------------------------------------------------------

/** La IP de relevo: una IP de este servidor (nunca de difusión, multicast ni sin especificar). */
export const esquemaRelevo = z.object({
    relayIp: z
        .string()
        .trim()
        .refine((v) => esIP(v), "Escribe la IP de este servidor con que la Issabel lo ve (p. ej. 10.20.0.9)")
        .refine((v) => !esIP(v) || !ipAudioProhibida(v), "Esa IP no se permite (loopback, link-local o multicast)"),
    urls: z
        .string()
        .trim()
        .refine(
            (v) =>
                v === "" ||
                v
                    .split(/[\s,]+/)
                    .filter(Boolean)
                    .every((u) => /^turns?:[^\s/@"'<>\\?]+(\?transport=(udp|tcp))?$/.test(u)),
            "Cada una empieza con turn: o turns: (p. ej. turn:iris.ejemplo.com:3478?transport=udp)",
        )
        .refine((v) => v.split(/[\s,]+/).filter(Boolean).length <= 4, "Hasta 4"),
});

export type ValoresRelevo = z.infer<typeof esquemaRelevo>;

export function valoresRelevo(r: RelevoTelefono | null | undefined): ValoresRelevo {
    return { relayIp: r?.relayIp ?? "", urls: r?.urlsPropias ? (r.urls ?? []).join("\n") : "" };
}

/** Las URLs del formulario (una por línea o separadas por comas); vacías = las de fábrica. */
export function urlsDelFormulario(v: string): string[] {
    return v.split(/[\s,]+/).filter(Boolean);
}

/** El relevo en llano: si funciona y, si no, qué hacer. Cada estado lleva ícono, texto y color. */
export function estadoRelevo(r: Pick<RelevoTelefono, "servidor" | "apagadoEnServidor" | "relayIp" | "puertos">): { tono: Tono; texto: string; detalle: string } {
    if (r.apagadoEnServidor) {
        return { tono: "warning", texto: "Apagado en el servidor", detalle: "Quien administra el servidor lo apagó (IRIS_TELEFONO_APAGADO=true). Mientras tanto nadie puede usar el teléfono." };
    }
    if (!r.relayIp) return { tono: "warning", texto: "Falta la IP de relevo", detalle: "Escribe la IP de este servidor con que la Issabel lo ve (de la VPN o de la red local)." };
    const s = r.servidor;
    if (s.audioRechazado) {
        return { tono: "error", texto: "La IP de audio no se permite", detalle: "El relevo no la aceptó: es de este servidor o de la red de sus contenedores. Escribe la IP de la Issabel." };
    }
    switch (s.estado) {
        case "escuchando":
            return { tono: "success", texto: "Funcionando", detalle: `${s.asignaciones} ${s.asignaciones === 1 ? "llamada pasa" : "llamadas pasan"} por el relevo ahora.` };
        case "sin_configurar":
            return { tono: "neutral", texto: "En espera", detalle: "Se enciende solo cuando una empresa enciende el teléfono." };
        case "apagado":
            return { tono: "warning", texto: "Apagado en el servidor", detalle: "Quien administra el servidor lo apagó." };
        case "no_responde":
            return { tono: "error", texto: "El relevo no responde", detalle: "El servicio turn no está corriendo. En el servidor: irisctl status y irisctl logs turn." };
        case "error":
            switch (s.motivo) {
                case "relay_ip_no_local":
                    return { tono: "error", texto: "La IP de relevo no es de este servidor", detalle: "Revisa la IP: tiene que ser la de este servidor en la VPN o en la red local (ip addr)." };
                case "puerto_ocupado":
                    return {
                        tono: "error",
                        texto: `Otro programa usa el puerto ${r.puertos.puerto}`,
                        detalle: "¿Quedó corriendo un coturn viejo? En el servidor: irisctl logs turn.",
                    };
                default:
                    return { tono: "error", texto: "La configuración no se pudo aplicar", detalle: "Revisa la IP de relevo y la IP de audio de la Issabel." };
            }
    }
}

/** Lo que hay que abrir en el firewall del servidor de Iris (no se puede hacer desde el panel). */
export function puertosFirewall(p: RelevoTelefono["puertos"]): string {
    return `UDP y TCP ${p.puerto} · UDP ${p.puertoMin}–${p.puertoMax}`;
}
