import { describe, expect, it } from "vitest";
import { aplicarOperacion } from "./aplicar";
import { estadoPasos, faltanCambioTipo, faltantesCierre, OPERACIONES, TIPOS_ORDEN } from "./campo";

// B36 (contrato argosisp.md 0.15.1 §13.4): el cambio de tipo de servicio en el teléfono. El router se
// elige sin señal (orden.fijar_router_cambio) y, si el cambio agrega internet o IPTV y el servicio no
// tiene router, el cierre lo pide.

const cambio = {
    servicioId: 501,
    tipoActual: "cable" as const,
    componentesActuales: ["cable"],
    planActualNombre: "TV Básica",
    planId: 31,
    planNombre: "TV + Internet 50",
    // El paquete de campo nunca trae el precio.
    precio: null,
    moneda: null,
    tipoDestino: "mixto" as const,
    componentesDestino: ["internet", "cable"],
    motivo: "agregar_internet" as const,
    motivoTexto: null,
    requiereRouter: true,
    routerId: null,
    routerNombre: "",
    routerActualId: null,
    routerActualNombre: "",
    routers: [
        { id: 77, nombre: "Router Centro", deZona: true },
        { id: 79, nombre: "Router Norte", deZona: false },
    ],
    envio: { estado: "sin_enviar" as const, operacion: null, pendienteId: null, codigo: null, detalle: null },
    version: 1,
};

const orden = {
    id: 12,
    tipo: "cambio_tipo" as const,
    estado: "en_sitio" as const,
    enSitioEn: "2026-12-24T15:00:00Z",
    checklist: [],
    formularios: [],
    equipos: [],
    materiales: [],
    adjuntos: [],
    firma: null,
    requiereFirma: false,
    cambioTipo: cambio,
} as unknown as Parameters<typeof aplicarOperacion>[0];

describe("Cambio de tipo de servicio en el teléfono", () => {
    it("tiene su nombre y el de su operación", () => {
        expect(TIPOS_ORDEN.cambio_tipo).toBe("Cambio de tipo de servicio");
        expect(OPERACIONES["orden.fijar_router_cambio"]).toBe("Router del cambio de tipo");
    });

    it("sin router, el cierre lo pide; con él, ya no", () => {
        expect(faltanCambioTipo(orden as never)).toEqual(["Elige el router del cambio de tipo (agrega internet o IPTV)."]);
        expect(estadoPasos(orden as never).find((p) => p.paso === "cierre")?.faltan).toContain("Elige el router del cambio de tipo (agrega internet o IPTV).");
        expect(faltantesCierre(orden as never)).toContain("Elige el router del cambio de tipo (agrega internet o IPTV).");
        const elegido = aplicarOperacion(orden, {
            id: "op-1",
            tipo: "orden.fijar_router_cambio",
            ordenId: 12,
            datos: { routerId: 79 },
            ocurridoEn: "2026-12-24T15:10:00Z",
        } as never);
        expect(elegido.cambioTipo?.routerId).toBe(79);
        expect(elegido.cambioTipo?.routerNombre).toBe("Router Norte");
        expect(faltanCambioTipo(elegido as never)).toEqual([]);
    });

    it("un cambio que no agrega internet no pide router", () => {
        const quitar = { ...orden, cambioTipo: { ...cambio, requiereRouter: false, routers: [] } };
        expect(faltanCambioTipo(quitar as never)).toEqual([]);
        expect(faltanCambioTipo({ estado: "cerrada", cambioTipo: cambio } as never)).toEqual([]);
        expect(faltanCambioTipo({} as never)).toEqual([]);
    });

    it("con el router actual del servicio (p. ej. de internet a internet e IPTV) no lo pide", () => {
        const conActual = { ...orden, cambioTipo: { ...cambio, componentesActuales: ["internet"], componentesDestino: ["internet", "iptv"], routerActualId: 78, routerActualNombre: "Router Sur" } };
        expect(faltanCambioTipo(conActual as never)).toEqual([]);
        expect(faltantesCierre(conActual as never)).not.toContain("Elige el router del cambio de tipo (agrega internet o IPTV).");
    });
});
