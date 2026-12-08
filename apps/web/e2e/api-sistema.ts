import type { Schema } from "@iris/contratos";
import type { Route } from "@playwright/test";
import { PERMISO_RECALCULAR_ALMACENAMIENTO, PERMISO_VER_ALMACENAMIENTO, PERMISO_VER_SALUD } from "../lib/sistema/permisos";

/*
 * Salud del sistema y almacenamiento en la API falsa (`internal/nucleo/sistema`), tipados con
 * `packages/contratos`. ADMIN tiene los tres permisos; nadie más. Sin la opción, nadie los tiene y el
 * botón «Sistema» no aparece (las demás pruebas no lo ven).
 */

type Salud = Schema<"Salud">;
type Componente = Schema<"ComponenteSalud">;
type Almacenamiento = Schema<"Almacenamiento">;
type Problema = Schema<"Problema">;

export const PERMISOS_SISTEMA = [PERMISO_VER_SALUD, PERMISO_VER_ALMACENAMIENTO, PERMISO_RECALCULAR_ALMACENAMIENTO] as const;

export type OpcionesSistema = {
    /** Estado general de la salud (decide qué componentes fallan). */
    estado?: Salud["estado"];
    /** Las lecturas de la salud fallan con 500. */
    fallaSalud?: boolean;
    /** Sin cálculos de almacenamiento todavía. */
    sinCalculo?: boolean;
    /** El próximo «Recalcular» responde 409 (otro en curso). */
    enCurso?: boolean;
    /** El próximo «Recalcular» queda parcial. */
    parcial?: boolean;
    /** El próximo «Recalcular» responde 429: faltan esos segundos para poder volver a calcular. */
    pronto?: number;
};

const hace = (seg: number) => new Date(Date.now() - seg * 1000).toISOString();
const c = (clave: string, nombre: string, estado: Componente["estado"], detalle: string, latenciaMs: number | null, desdeSeg: number | null, metricas: Record<string, number> = {}): Componente => ({
    clave,
    nombre,
    estado,
    detalle,
    latenciaMs,
    desde: desdeSeg === null ? null : hace(desdeSeg),
    metricas,
});

function salud(estado: Salud["estado"]): Salud {
    const degradado = estado !== "ok";
    const caido = estado === "caido";
    const nucleo = [
        c("api", "API", "ok", "Versión 0.42.0 (a1b2c3d), encendida hace 3 días", null, 3 * 86400),
        c("postgres", "Base de datos", "ok", "Responde en 3 ms; usa 18 de 100 conexiones", 3, null),
        caido ? c("redis", "Caché (Redis)", "caido", "Redis no responde", null, null) : c("redis", "Caché (Redis)", "ok", "Responde en 1 ms", 1, null),
    ];
    const colas = [
        degradado ? c("cola:default", "Cola general", "degradado", "3 fallidos en la última hora", 4, null, { esperando: 0, fallidos_hora: 3 }) : c("cola:default", "Cola general", "ok", "Al día", 4, null),
        c("cola:integracion", "Cola de integraciones", "ok", "Al día", 4, null),
        c("cola:mensajeria", "Cola de mensajería", "ok", "Al día", 4, null),
        c("cola:relay", "Cola de eventos", "ok", "Al día", 4, null),
        c("outbox", "Eventos por publicar", "ok", "Al día", 2, null),
    ];
    const servicios = [
        c("worker", "Trabajos de fondo (worker)", "ok", "Último latido hace 4 s", 3, 4),
        c("mensajeria", "Mensajería", "ok", "Responde en 6 ms (versión 0.42.0)", 6, null),
        c("turn", "Relevo de audio del teléfono", "ok", "Escuchando", null, null),
    ];
    const procesos = [
        c("cron:soporte.revisar_sla", "Vencimientos del SLA", "ok", "Última corrida correcta hace 32 s", 5, 32),
        c("cron:mensajeria.mantenimiento", "Mantenimiento de la bandeja", "ok", "Última corrida correcta hace 41 s", 5, 41),
        c("cron:nucleo.idempotencia_purga", "Limpieza de claves de idempotencia", "ok", "Última corrida correcta hace 22 min", 5, 1320),
        c("cron:nucleo.almacenamiento_calcular", "Cálculo del almacenamiento", "ok", "Última corrida correcta hace 5 h", 5, 18000),
        degradado ? c("respaldos", "Respaldos", "degradado", "Último respaldo hace 31 h (1,2 GB)", 2, 31 * 3600) : c("respaldos", "Respaldos", "ok", "Último respaldo hace 3 h (1,2 GB)", 2, 3 * 3600),
    ];
    const host = [
        c("cpu", "Procesador", "ok", "Carga de 5 min: 1,2 con 8 núcleos (0,2 por núcleo)", null, null, { carga5: 1.2, nucleos: 8, por_nucleo: 0.15 }),
        c("memoria", "Memoria", "ok", "Usa 9,8 GB de 31 GB (31,4 %)", null, null, { porcentaje: 31.4 }),
        degradado ? c("disco", "Disco de datos", "degradado", "Usa 412 GB de 468 GB (88,1 %); quedan 56 GB", null, null, { porcentaje: 88.1 }) : c("disco", "Disco de datos", "ok", "Usa 210 GB de 468 GB (44,9 %); quedan 258 GB", null, null, { porcentaje: 44.9 }),
    ];
    const grupo = (clave: Schema<"GrupoSalud">["clave"], nombre: string, componentes: Componente[]): Schema<"GrupoSalud"> => ({
        clave,
        nombre,
        estado: componentes.some((x) => x.estado === "caido") ? "caido" : componentes.some((x) => x.estado === "degradado") ? "degradado" : "ok",
        componentes,
    });
    return {
        estado,
        version: "0.42.0",
        commit: "a1b2c3d4e5f60718",
        revisadoEn: new Date().toISOString(),
        grupos: [grupo("nucleo", "Núcleo", nucleo), grupo("colas", "Colas y eventos", colas), grupo("servicios", "Servicios", servicios), grupo("procesos", "Procesos", procesos), grupo("host", "Servidor", host)],
    };
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function calculo(id: number, origen: "boton" | "cron", estado: "completo" | "parcial", haceSeg: number): Schema<"CalculoAlmacenamiento"> {
    return {
        id,
        origen,
        estado,
        usuarioId: origen === "boton" ? 1 : null,
        usuarioNombre: origen === "boton" ? "Ana López" : null,
        iniciadoEn: hace(haceSeg + 3),
        terminadoEn: hace(haceSeg),
        duracionMs: estado === "parcial" ? 15000 : 2840,
        limiteSeg: origen === "boton" ? 15 : 300,
        faltaron: estado === "parcial" ? ["almacen"] : [],
    };
}

function resultado(parcial: boolean): Schema<"ResultadoAlmacenamiento"> {
    return {
        volumenes: [{ clave: "datos", nombre: "Datos y base", totalBytes: 468 * GB, usadoBytes: 412 * GB, libreBytes: 56 * GB, porcentaje: 88.1, estado: "degradado", compartido: true }],
        adjuntos: {
            almacen: "s3",
            numero: 18432,
            bytes: 38 * GB,
            bytes30Dias: 2.4 * GB,
            categorias: [
                { entidad: "orden", tipo: "foto", numero: 15210, bytes: 31 * GB, numero30Dias: 980, bytes30Dias: 2 * GB, masGrande: { bytes: 24 * MB, mime: "image/jpeg", completadoEn: hace(86400 * 12) } },
                { entidad: "orden", tipo: "firma", numero: 2950, bytes: 410 * MB, numero30Dias: 190, bytes30Dias: 26 * MB, masGrande: { bytes: 310 * 1024, mime: "image/png", completadoEn: hace(86400 * 40) } },
                { entidad: "ticket", tipo: "documento", numero: 272, bytes: 6.5 * GB, numero30Dias: 14, bytes30Dias: 380 * MB, masGrande: { bytes: 25 * MB, mime: "application/pdf", completadoEn: hace(86400 * 3) } },
            ],
            recorrido: { objetos: parcial ? 9100 : 18440, bytes: parcial ? 19 * GB : 38 * GB, completo: !parcial },
        },
        base: {
            bytes: 6.1 * GB,
            porSchema: [
                { schema: "river", bytes: 2.2 * GB },
                { schema: "mensajeria", bytes: 1.9 * GB },
                { schema: "auditoria", bytes: 1.1 * GB },
                { schema: "integracion", bytes: 520 * MB },
                { schema: "soporte", bytes: 260 * MB },
                { schema: "campo", bytes: 150 * MB },
            ],
            tablasMayores: [
                ["river", "river_job", 2.1 * GB, 1820000],
                ["mensajeria", "mensajes", 1.2 * GB, 2400000],
                ["auditoria", "acciones", 820 * MB, 3100000],
                ["integracion", "outbox", 410 * MB, 980000],
                ["mensajeria", "avisos", 380 * MB, 620000],
                ["auditoria", "cambios", 260 * MB, 1400000],
                ["integracion", "entrantes", 120 * MB, 210000],
                ["soporte", "ticket_mensajes", 98 * MB, 130000],
                ["campo", "posiciones_2026_12", 64 * MB, 410000],
                ["nucleo", "accesos", 41 * MB, 150000],
            ].map(([schema, tabla, bytes, filas]) => ({ schema: String(schema), tabla: String(tabla), bytes: Number(bytes), filasEstimadas: Number(filas) })),
        },
        redis: { usadaBytes: 24 * MB, picoBytes: 61 * MB, maximoBytes: 512 * MB },
    };
}

const json = (route: Route, cuerpo: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(cuerpo) });
const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, headers: { "Content-Type": "application/problem+json" }, body: JSON.stringify(p) });

export type ApiSistema = { lecturasSalud: number; recalculos: { idempotencia: string | undefined }[] };

export function apiSistema(opciones: OpcionesSistema | undefined) {
    const estado = opciones?.estado ?? "degradado";
    let enCurso = opciones?.enCurso ?? false;
    let parcial = opciones?.parcial ?? false;
    let pronto = opciones?.pronto ?? 0;
    let alm: Almacenamiento = opciones?.sinCalculo
        ? { enCurso: false, historial: [] }
        : { enCurso: false, calculo: calculo(3, "cron", "completo", 5 * 3600), resultado: resultado(false), historial: [calculo(3, "cron", "completo", 5 * 3600), calculo(2, "boton", "completo", 86400 + 600), calculo(1, "cron", "completo", 2 * 86400)] };
    const api: ApiSistema = { lecturasSalud: 0, recalculos: [] };

    async function manejar(x: { route: Route; metodo: string; ruta: string; idempotencia: string | undefined; puede: (p: string) => boolean }): Promise<boolean> {
        const { route, metodo, ruta } = x;
        const prohibido = () => problema(route, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
        if (metodo === "GET" && ruta === "/api/v1/sistema/salud") {
            if (!x.puede(PERMISO_VER_SALUD)) return (await prohibido(), true);
            api.lecturasSalud += 1;
            if (opciones?.fallaSalud) return (await problema(route, { type: "urn:iris:problema:error_interno", title: "Error del servidor", status: 500 }), true);
            return (await json(route, salud(estado)), true);
        }
        if (metodo === "GET" && ruta === "/api/v1/sistema/almacenamiento") {
            if (!x.puede(PERMISO_VER_ALMACENAMIENTO)) return (await prohibido(), true);
            return (await json(route, alm), true);
        }
        if (metodo === "POST" && ruta === "/api/v1/sistema/almacenamiento/recalcular") {
            if (!x.puede(PERMISO_RECALCULAR_ALMACENAMIENTO)) return (await prohibido(), true);
            api.recalculos.push({ idempotencia: x.idempotencia });
            if (enCurso) {
                enCurso = false;
                return (await problema(route, { type: "urn:iris:problema:calculo_en_curso", title: "Conflicto", status: 409, detail: "Ya se está calculando el almacenamiento; espera a que termine" }), true);
            }
            if (pronto > 0) {
                const s = pronto;
                pronto = 0;
                await route.fulfill({
                    status: 429,
                    headers: { "Content-Type": "application/problem+json", "Retry-After": String(s) },
                    body: JSON.stringify({ type: "urn:iris:problema:recalculo_reciente", title: "Demasiado pronto", status: 429, detail: `Se acaba de calcular. Espera ${s} s para volver a calcular` } satisfies Problema),
                });
                return true;
            }
            const id = (alm.historial?.[0]?.id ?? 0) + 1;
            const nuevo = calculo(id, "boton", parcial ? "parcial" : "completo", 0);
            alm = { enCurso: false, calculo: nuevo, resultado: resultado(parcial), historial: [nuevo, ...(alm.historial ?? [])].slice(0, 10) };
            parcial = false;
            return (await json(route, alm), true);
        }
        return false;
    }
    return { api, manejar };
}
