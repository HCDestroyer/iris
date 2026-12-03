import { describe, expect, it } from "vitest";
import { nombreCategoria, textoFaltaron } from "./almacenamiento";
import { bytes, desdeHace, porcentaje, tonoDisco } from "./formato";
import { conProblemas, puntoSistema, textoSistema, type ComponenteSalud, type Salud } from "./salud";
import { estadoConector, sistemasSinConectar } from "../integraciones/presentacion";

const componente = (clave: string, estado: ComponenteSalud["estado"]): ComponenteSalud => ({
    clave,
    nombre: clave,
    estado,
    detalle: "",
    latenciaMs: null,
    desde: null,
    metricas: {},
});

describe("botón «Sistema»", () => {
    it("punto ámbar si está degradado y rojo si está caído; ninguno si está bien o si la lectura falló", () => {
        expect(puntoSistema("degradado")).toBe("atencion");
        expect(puntoSistema("caido")).toBe("peligro");
        expect(puntoSistema("ok")).toBe("ninguno");
        expect(puntoSistema(null)).toBe("ninguno");
    });

    it("el globo y el nombre accesible dicen «Sistema: …» sin inventar un estado", () => {
        expect(textoSistema("degradado", false)).toBe("Sistema: con problemas");
        expect(textoSistema("caido", false)).toBe("Sistema: caído");
        expect(textoSistema("ok", false)).toBe("Sistema: todo bien");
        expect(textoSistema(null, true)).toBe("Sistema: no se pudo leer el estado");
        expect(textoSistema(null, false)).toBe("Sistema: leyendo el estado…");
    });
});

describe("tarjeta de Inicio", () => {
    it("solo lo que no está bien, primero lo caído; «sin datos» no cuenta", () => {
        const s: Salud = {
            estado: "caido",
            version: "1.0.0",
            commit: "",
            revisadoEn: "2026-12-03T00:00:00Z",
            grupos: [
                { clave: "nucleo", nombre: "Núcleo", estado: "degradado", componentes: [componente("api", "ok"), componente("redis", "desconocido"), componente("postgres", "degradado")] },
                { clave: "host", nombre: "Servidor", estado: "caido", componentes: [componente("disco", "caido")] },
            ],
        };
        expect(conProblemas(s).map((p) => p.componente.clave)).toEqual(["disco", "postgres"]);
    });
});

describe("formato", () => {
    it("bytes, porcentajes y tiempos en español", () => {
        expect(bytes(512)).toBe("512 B");
        expect(bytes(1536)).toBe("1,5 KB");
        expect(bytes(120 * 1024 ** 3)).toBe("120 GB");
        expect(porcentaje(48)).toBe("48 %");
        expect(porcentaje(79.94)).toBe("79,9 %");
        const ahora = Date.parse("2026-12-03T12:00:00Z");
        expect(desdeHace("2026-12-03T11:59:52Z", ahora)).toBe("8 s");
        expect(desdeHace("2026-12-03T09:00:00Z", ahora)).toBe("3 h");
        expect(desdeHace("2026-11-30T12:00:00Z", ahora)).toBe("3 días");
    });

    it("disco: 80 % ámbar y 95 % rojo", () => {
        expect(tonoDisco(79.9)).toBe("normal");
        expect(tonoDisco(80)).toBe("aviso");
        expect(tonoDisco(95)).toBe("error");
    });

    it("almacenamiento: partes que faltaron y nombres de categoría", () => {
        expect(textoFaltaron(["almacen"])).toBe("el recorrido del almacén de adjuntos");
        expect(textoFaltaron(["base", "redis", "almacen"])).toBe("la base de datos, Redis y el recorrido del almacén de adjuntos");
        expect(nombreCategoria("orden", "foto")).toBe("Órdenes: fotos");
        expect(nombreCategoria("caja_nueva", "documento")).toBe("Caja nueva: documentos");
    });
});

describe("estado de los conectores (Integraciones)", () => {
    it("Probada, Falla, Sin probar o Apagada", () => {
        expect(estadoConector({ estado: "apagado", versionEstado: "ok", ultimoWebhookEn: null })).toBe("apagada");
        expect(estadoConector({ estado: "activo", versionEstado: "ok", ultimoWebhookEn: null })).toBe("probada");
        expect(estadoConector({ estado: "activo", versionEstado: "no_responde", ultimoWebhookEn: "2026-12-03T00:00:00Z" })).toBe("falla");
        expect(estadoConector({ estado: "activo", versionEstado: null, ultimoWebhookEn: "2026-12-03T00:00:00Z" })).toBe("probada");
        expect(estadoConector({ estado: "activo", versionEstado: null, ultimoWebhookEn: null })).toBe("sin_probar");
    });

    it("los sistemas sin conector activo (lo que decía el botón del encabezado)", () => {
        expect(sistemasSinConectar([])).toEqual(["argosisp", "horus"]);
        expect(sistemasSinConectar([{ sistema: "argosisp", estado: "activo" }, { sistema: "horus", estado: "apagado" }])).toEqual(["horus"]);
    });
});
