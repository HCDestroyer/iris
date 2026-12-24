import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CambioTipoCampo } from "@/app/campo/_componentes/cambio-tipo";

vi.mock("@/app/campo/_componentes/contexto", () => ({ useCampo: () => ({ motor: { registrar: vi.fn() }, ejecutar: vi.fn() }) }));

// B36 (contrato con Argos 0.15.1 §13.4): el técnico ve qué cambia y elige el router; sin precios.

const cambio = {
    servicioId: 501,
    tipoActual: "cable" as const,
    componentesActuales: ["cable"],
    planActualNombre: "TV Básica",
    planId: 31,
    planNombre: "TV + Internet 50",
    precio: "275.00",
    moneda: "GTQ",
    tipoDestino: "mixto" as const,
    componentesDestino: ["internet", "cable"],
    motivo: "agregar_internet" as const,
    motivoTexto: null,
    requiereRouter: true,
    routerId: null,
    routerNombre: "",
    routers: [{ id: 77, nombre: "Router Centro", deZona: true }],
    envio: { estado: "sin_enviar" as const, operacion: null, pendienteId: null, codigo: null, detalle: null },
    version: 1,
};

describe("cambio de tipo en la app de campo", () => {
    it("muestra el destino y los routers, sin el precio ni nombres de sistemas", () => {
        const html = renderToStaticMarkup(<CambioTipoCampo orden={{ id: 12, cambioTipo: cambio } as never} editable />);
        for (const texto of ["Cambio de tipo de servicio", "Cable (TV)", "Internet y cable", "TV + Internet 50", "Falta elegirlo", "Router Centro", "De la zona del cliente", "Guardar router"]) {
            expect(html).toContain(texto);
        }
        expect(html).not.toContain("275");
        expect(html).not.toMatch(/Argos|SmartOLT/);
    });

    it("con el router elegido lo dice; sin editar, sin elegir; sin cambio, nada", () => {
        const html = renderToStaticMarkup(<CambioTipoCampo orden={{ id: 12, cambioTipo: { ...cambio, routerId: 77, routerNombre: "Router Centro" } } as never} editable={false} />);
        expect(html).toContain("Router Centro");
        expect(html).not.toContain("Guardar router");
        expect(renderToStaticMarkup(<CambioTipoCampo orden={{ id: 12 } as never} editable />)).toBe("");
    });
});
