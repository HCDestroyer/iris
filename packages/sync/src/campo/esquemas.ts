// Formularios de la app de campo (react-hook-form + zod), espejo de las entradas de la API
// (apps/api/internal/campo: EntradaAgregarNota, EntradaUsarMaterial, EntradaEquipo,
// EntradaCapturarFirma, EntradaFallarOrden).
import { MOTIVOS_FALLA, MOTIVOS_PAUSA } from "../index";
import { z } from "zod";

const sinNul = (s: string) => !s.includes("\u0000");
const texto = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).refine(sinNul, "Texto no válido");

export const esquemaNota = z.object({
    texto: texto(4000).min(1, "Escribe la nota"),
});
export type DatosNota = z.infer<typeof esquemaNota>;

/** Cantidad con hasta 3 decimales, > 0 y ≤ 1 000 000 (metros de cable, unidades…). */
const cantidad = z
    .string()
    .trim()
    .min(1, "Indica la cantidad")
    .transform((s) => Number(s.replace(",", ".")))
    .pipe(
        z
            .number({ message: "Cantidad no válida" })
            .gt(0, "Debe ser mayor que 0")
            .max(1_000_000, "Cantidad demasiado grande")
            .refine((n) => Math.round(n * 1000) === n * 1000, "Hasta 3 decimales"),
    );

/**
 * Botones − / + junto a «Cantidad» (diseño «combinada»): suma o resta 1 a lo escrito, sin bajar de
 * 0 (vacío) ni pasar el tope; conserva los decimales y la coma si el técnico la usó. Lo que no es
 * número se toma como 0.
 */
export function pasoCantidad(actual: string, delta: number): string {
    const coma = actual.includes(",");
    const n = Number(actual.trim().replace(",", "."));
    const base = Number.isFinite(n) && actual.trim() !== "" ? n : 0;
    const r = Math.min(1_000_000, Math.max(0, Math.round((base + delta) * 1000) / 1000));
    if (r === 0) {
        return "";
    }
    const texto = String(r);
    return coma ? texto.replace(".", ",") : texto;
}

export const esquemaMaterial = z.object({
    productoId: z.string().min(1, "Elige el material").transform(Number).pipe(z.number().int().positive("Elige el material")),
    cantidad,
});
export type EntradaMaterial = z.input<typeof esquemaMaterial>;
export type DatosMaterial = z.output<typeof esquemaMaterial>;

const RE_MAC = /^([0-9A-Fa-f]{2}[:.-]?){5}[0-9A-Fa-f]{2}$/;

export const esquemaEquipo = z
    .object({
        accion: z.enum(["instalar", "retirar"]),
        serie: texto(100),
        mac: texto(30).refine((m) => m === "" || RE_MAC.test(m), "MAC no válida (12 dígitos hexadecimales)"),
        modelo: texto(100),
        unidadId: z.string(),
        condicion: z.enum(["", "buena", "danada", "perdido"]),
    })
    .superRefine((d, ctx) => {
        if (d.serie === "" && d.unidadId === "") {
            ctx.addIssue({ code: "custom", path: ["serie"], message: "Escribe o escanea la serie" });
        }
        if (d.accion === "retirar" && d.condicion === "") {
            ctx.addIssue({ code: "custom", path: ["condicion"], message: "Indica en qué condición se retira" });
        }
    });
export type DatosEquipo = z.infer<typeof esquemaEquipo>;

export const esquemaFirma = z.object({
    nombre: texto(120).min(2, "Escribe el nombre de quien firma"),
    documento: texto(40),
});
export type DatosFirma = z.infer<typeof esquemaFirma>;

export const esquemaFallar = z
    .object({
        motivoFalla: z.enum(MOTIVOS_FALLA, { message: "Elige el motivo" }),
        detalle: texto(2000),
    })
    .superRefine((d, ctx) => {
        if (d.motivoFalla === "otro" && d.detalle === "") {
            ctx.addIssue({ code: "custom", path: ["detalle"], message: "Explica el motivo" });
        }
    });
export type DatosFallar = z.infer<typeof esquemaFallar>;

export const esquemaPausar = z
    .object({
        motivo: z.enum(MOTIVOS_PAUSA, { message: "Elige el motivo" }),
        nota: texto(2000),
    })
    .superRefine((d, ctx) => {
        if (d.motivo === "otro" && d.nota === "") {
            ctx.addIssue({ code: "custom", path: ["nota"], message: "Con «Otro motivo» explica qué pasa" });
        }
    });
export type DatosPausar = z.infer<typeof esquemaPausar>;

export const esquemaCerrar = z.object({ resultado: z.enum(["exitosa", "parcial"]) });
export type DatosCerrar = z.infer<typeof esquemaCerrar>;

/** Valor numérico de un ítem `numero` o `medicion` (acepta coma decimal; puede ser negativo, p. ej. dBm). */
export const esquemaNumeroItem = z
    .string()
    .trim()
    .min(1, "Escribe el valor")
    .transform((s) => Number(s.replace(",", ".")))
    .pipe(z.number({ message: "Número no válido" }).finite("Número no válido"));

/**
 * `datos` de `traslado.recibir` (contrato Iris ↔ ArgosISP 0.5.0 §3.3), espejo de
 * `inventario.EntradaRecibirTraslado` en la API: traslado de Argos, firma (adjunto PNG de la entidad
 * «traslado», puede no haber terminado de subir), hora del teléfono y, solo si faltó algo, lo recibido
 * por línea (sin repetir líneas).
 */
export const esquemaRecibirTraslado = z
    .object({
        trasladoId: z.number().int().positive("Traslado inválido"),
        firmaAdjuntoId: z.uuid("La firma no es válida"),
        recibidoEn: z.iso.datetime({ offset: true, message: "Hora no válida" }),
        lineas: z
            .array(
                z.object({
                    lineaId: z.number().int().positive(),
                    cantidadRecibida: z.number().min(0, "No puede ser negativa").max(1_000_000),
                    seriesFaltantes: z.array(texto(100).min(1)).max(500).optional(),
                }),
            )
            .max(200)
            .optional(),
    })
    .superRefine((d, ctx) => {
        const vistas = new Set<number>();
        d.lineas?.forEach((l, i) => {
            if (vistas.has(l.lineaId)) {
                ctx.addIssue({ code: "custom", path: ["lineas", i, "lineaId"], message: "Línea repetida" });
            }
            vistas.add(l.lineaId);
        });
    });
export type DatosRecibirTraslado = z.infer<typeof esquemaRecibirTraslado>;

/** Caracteres de control (salto de línea, tabulador…): Argos los rechaza en la clave y el usuario. */
const RE_CONTROL = /\p{Cc}/u;
const largo = (s: string) => [...s].length;

/**
 * «Claves de los equipos» (contrato con Argos 0.16.0 §14), espejo de EntradaAnotarClaveEquipo: rol,
 * la serie **o** la MAC (exactamente una), usuario opcional (1 a 64) y la clave (1 a 128). La clave no
 * se recorta: va tal cual la dejó el técnico en el equipo.
 */
export const esquemaClaveEquipo = z
    .object({
        rol: z.enum(["", "antena_cliente", "router_cliente", "onu"]),
        identificador: z.enum(["serie", "mac"]),
        serie: texto(64),
        mac: texto(17).refine((m) => m === "" || RE_MAC.test(m), "MAC no válida (12 dígitos hexadecimales)"),
        usuario: z
            .string()
            .refine((u) => largo(u) <= 64, "Máximo 64 caracteres")
            .refine((u) => !RE_CONTROL.test(u), "Sin saltos de línea ni tabuladores"),
        clave: z
            .string()
            .refine((c) => largo(c) >= 1, "Escribe la clave que dejaste en el equipo")
            .refine((c) => largo(c) <= 128, "Máximo 128 caracteres")
            .refine((c) => !RE_CONTROL.test(c), "Sin saltos de línea ni tabuladores"),
    })
    .superRefine((d, ctx) => {
        if (d.rol === "") {
            ctx.addIssue({ code: "custom", path: ["rol"], message: "Elige qué equipo es" });
        }
        if (d.identificador === "serie" && d.serie === "") {
            ctx.addIssue({ code: "custom", path: ["serie"], message: "Escribe o escanea la serie" });
        }
        if (d.identificador === "mac" && d.mac === "") {
            ctx.addIssue({ code: "custom", path: ["mac"], message: "Escribe o escanea la MAC" });
        }
    });
export type DatosClaveEquipo = z.infer<typeof esquemaClaveEquipo>;

export const MOTIVOS_SIN_CLAVES = ["cliente_no_la_dio", "sin_acceso_al_equipo", "equipo_sin_clave", "otro"] as const;

/** Saltar «Claves de los equipos» con su motivo (espejo de EntradaOmitirClaves). */
export const esquemaOmitirClaves = z
    .object({
        motivo: z.enum(["", ...MOTIVOS_SIN_CLAVES]),
        detalle: texto(200),
    })
    .superRefine((d, ctx) => {
        if (d.motivo === "") {
            ctx.addIssue({ code: "custom", path: ["motivo"], message: "Elige el motivo" });
        }
        if (d.motivo === "otro" && d.detalle === "") {
            ctx.addIssue({ code: "custom", path: ["detalle"], message: "Cuenta el motivo" });
        }
    });
export type DatosOmitirClaves = z.infer<typeof esquemaOmitirClaves>;

/**
 * El usuario y la contraseña de TV (espejo de EntradaAnotarTV y EntradaReintentarTV, contrato 0.17.0
 * §12.2). Los dos opcionales: vacíos, se generan solos. El formato es el de Nodo y el mensaje nunca
 * repite el valor.
 */
export const esquemaTV = z.object({
    usuario: z
        .string()
        .trim()
        .refine((u) => u === "" || /^[a-z0-9._-]{4,32}$/.test(u), "De 4 a 32: minúsculas, números, punto, guion y guion bajo"),
    contrasena: z.string().refine((c) => c === "" || /^[!-~]{8,64}$/.test(c), "De 8 a 64 caracteres, sin espacios"),
});

export type DatosTV = z.infer<typeof esquemaTV>;

/** Los datos de orden.anotar_tv / orden.reintentar_tv: sin los campos vacíos. */
export function datosTV(d: DatosTV): { usuario?: string; contrasena?: string } {
    return { ...(d.usuario.trim() ? { usuario: d.usuario.trim() } : {}), ...(d.contrasena ? { contrasena: d.contrasena } : {}) };
}
