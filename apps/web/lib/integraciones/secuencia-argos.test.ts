import { calcularAvance } from "@iris/ui";
import { describe, expect, it, vi } from "vitest";
import type { Conector } from "./presentacion";
import { contarTecnicos, contarTecnicosPaginando, RUTA_ESTADO_ARGOS, seccionesArgos, type ConteoTecnicos, type EstadoArgos } from "./secuencia-argos";

const conector = (extra: Partial<Conector> = {}): Conector => ({
    id: 1, sistema: "argosisp", estado: "activo", origen: "enlace_remoto", baseUrl: "https://argos.test", apiUrl: "https://argos.test", panelUrl: "https://panel.argos.test",
    remotoId: "c-1", empresas: [10], activadoEn: "2026-10-01T15:00:00Z", ultimoWebhookEn: null, creadoEn: "2026-10-01T14:00:00Z", actualizadoEn: "2026-10-01T15:00:00Z",
    urlPublica: "https://panel.argos.test", webhookUrl: "https://iris.test/api/v1/integraciones/argosisp/webhooks", version: 3, eliminable: false, ...extra,
}) as Conector;

const estado = (sinc: "completa" | "en_curso" | "con_errores" | null, empresas = [{ id: 10, nombre: "Cable Norte", nit: "1" }]): EstadoArgos =>
    ({
        contratoIris: "0.15.1", contratoArgos: "0.15.1", versionArgos: null, funcionesApagadas: [], instantaneas: [], empresas, empresasRetiradas: [], empresasReleidasEn: null, alcanceGlobal: false,
        fallos: { webhooksConError: 0, ultimoWebhookErrorEn: null, webhooksRechazados: 0, pendientes: [] },
        capacidades: { portal_argos: false, solicitudes_servicio: false, adjuntos_ticket: false, tipo_servicio: false, corte_manual: false, corte_manual_causas_acs: false, firma_v2: true },
        ...(sinc ? { sincronizacion: { id: "s", conectorId: 1, estado: sinc, origen: "activacion", excluirRetirados: true, contratoArgos: null, iniciadaEn: "", actualizadaEn: "", terminadaEn: null, informeEstado: "informado", informadoEn: null, informeDetalle: null, etapas: [] } } : {}),
    }) as EstadoArgos;

const listo = <T,>(datos: T) => ({ estado: "listo" as const, datos });
const tecnicos = (total: number, vinculados: number): ConteoTecnicos => ({ total, vinculados, primeroSinVincular: total > vinculados ? { id: 21, nombre: "Lucía Ramírez" } : null });
const por = (s: ReturnType<typeof seccionesArgos>, id: string) => s.find((x) => x.id === id);

describe("Argos listo · N de 5", () => {
    it("sin conector: todo falta y conectar lleva a «Conectar con Argos»", () => {
        const ir = vi.fn();
        const s = seccionesArgos([], listo(estado(null, [])), listo(tecnicos(0, 0)), { irAConectar: ir });
        expect(s.map((x) => x.id)).toEqual(["conectar", "activar", "sincronizacion", "empresas", "tecnicos"]);
        expect(por(s, "conectar")?.estado).toBe("falta");
        por(s, "conectar")?.alAbrir?.();
        expect(ir).toHaveBeenCalledOnce();
        // Sin técnicos todavía: recomendado (no cuenta).
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 0, total: 4 });
    });

    it("sin permiso para conectar (sin irAConectar): «Conectar» y «Empresas» que faltan quedan como texto", () => {
        const sinConector = seccionesArgos([], listo(estado(null, [])), listo(tecnicos(0, 0)));
        expect(por(sinConector, "conectar")).toMatchObject({ estado: "falta" });
        expect(por(sinConector, "conectar")?.alAbrir).toBeUndefined();
        expect(por(sinConector, "conectar")?.href).toBeUndefined();
        const sinEmpresas = seccionesArgos([conector({ empresas: [] })], listo(estado("completa", [])), listo(tecnicos(1, 1)));
        expect(por(sinEmpresas, "empresas")).toMatchObject({ estado: "falta" });
        expect(por(sinEmpresas, "empresas")?.alAbrir).toBeUndefined();
        expect(por(sinEmpresas, "empresas")?.href).toBeUndefined();
    });

    it("todo listo: 5 de 5", () => {
        const s = seccionesArgos([conector()], listo(estado("completa")), listo(tecnicos(3, 3)));
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 5, total: 5 });
        expect(por(s, "empresas")?.detalle).toBe("Cable Norte");
    });

    it("conector apagado: activar lleva a su fila; la sincronización empieza al activarlo", () => {
        const ir = vi.fn();
        const s = seccionesArgos([conector({ estado: "apagado" })], listo(estado(null)), listo(tecnicos(3, 3)), { irAConector: ir });
        expect(por(s, "activar")?.estado).toBe("falta");
        por(s, "activar")?.alAbrir?.();
        expect(ir).toHaveBeenCalledOnce();
        expect(por(s, "sincronizacion")).toMatchObject({ estado: "falta", detalle: "Empieza sola al activar el conector." });
    });

    it("la sincronización en curso o con errores falta y lleva al estado de Argos", () => {
        expect(por(seccionesArgos([conector()], listo(estado("en_curso")), listo(tecnicos(1, 1))), "sincronizacion")).toMatchObject({ estado: "falta", href: RUTA_ESTADO_ARGOS });
        expect(por(seccionesArgos([conector()], listo(estado("con_errores")), listo(tecnicos(1, 1))), "sincronizacion")?.detalle).toContain("errores");
    });

    it("sin empresas informadas: volver a autorizar", () => {
        const s = seccionesArgos([conector({ empresas: [] })], listo(estado("completa", [])), listo(tecnicos(1, 1)), { irAConectar: () => undefined });
        expect(por(s, "empresas")).toMatchObject({ estado: "falta", detalle: expect.stringContaining("vuelve a autorizarla") });
    });

    it("técnicos sin vincular: dice cuántos y lleva al primero", () => {
        const s = seccionesArgos([conector()], listo(estado("completa")), listo(tecnicos(3, 1)));
        expect(por(s, "tecnicos")).toMatchObject({ estado: "falta", detalle: "1 de 3 vinculados · falta Lucía Ramírez y 1 más", href: "/tecnicos/21" });
    });

    it("sin poder leer el estado o los técnicos no hay total; sin permiso, «Sin comprobar»", () => {
        const fallo = seccionesArgos([conector()], { estado: "error", error: new Error("500") }, listo(tecnicos(1, 1)));
        expect(calcularAvance(fallo)).toEqual({ tipo: "incompleto", sinLeer: 1 });
        const sinPermiso = seccionesArgos([conector()], listo(estado("completa")), null);
        expect(por(sinPermiso, "tecnicos")?.estado).toBe("sin_comprobar");
    });

    it("pagina hasta el final; si queda más después del tope, falla en vez de contar a medias", async () => {
        const pagina = (n: number, siguiente: string | null) => ({ data: [{ id: n, nombre: `T${n}`, activo: true }], nextCursor: siguiente });
        await expect(contarTecnicosPaginando(async (c) => (c ? pagina(2, null) : pagina(1, "c2")))).resolves.toMatchObject({ total: 2, vinculados: 0 });
        await expect(contarTecnicosPaginando(async () => pagina(1, "otra"), 3)).rejects.toThrow();
    });

    it("cuenta solo las fichas activas", () => {
        const c = contarTecnicos([
            { id: 1, nombre: "A", activo: true, argos: { idExterno: "1" } as never },
            { id: 2, nombre: "B", activo: true },
            { id: 3, nombre: "C", activo: false },
        ]);
        expect(c).toEqual({ total: 2, vinculados: 1, primeroSinVincular: { id: 2, nombre: "B" } });
    });
});
