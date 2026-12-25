import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { entradaCambioTipo, esquemaCambioTipo, precioCambio, type CambioTipoOrden, type OpcionesCambioTipo } from "@/lib/ordenes/cambio-tipo";
import { FormularioCambioTipo, TarjetaCambioTipo } from "./cambio-tipo";

const permisos = vi.hoisted(() => ({ lista: ["ordenes.registrar"] as string[] }));
vi.mock("@/lib/sesion", () => ({ useSesion: () => ({ puede: (ps: string[]) => ps.every((p) => permisos.lista.includes(p)) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

// B36 (contrato con Argos 0.15.1 §13.4): el pedido y la tarjeta del cambio de tipo en el panel.

const CAMBIO: CambioTipoOrden = {
    servicioId: 501,
    tipoActual: "cable",
    componentesActuales: ["cable"],
    planActualNombre: "TV Básica",
    planId: 31,
    planNombre: "TV + Internet 50",
    precio: "275.00",
    moneda: "GTQ",
    tipoDestino: "mixto",
    componentesDestino: ["internet", "cable"],
    motivo: "agregar_internet",
    motivoTexto: null,
    requiereRouter: true,
    routerId: null,
    routerNombre: "",
    routerActualId: null,
    routerActualNombre: "",
    routers: [{ id: 77, nombre: "Router Centro", deZona: true }],
    envio: { estado: "sin_enviar", operacion: null, pendienteId: null, codigo: null, detalle: null },
    version: 1,
};

describe("cambio de tipo de servicio en la orden", () => {
    it("antes → después, el plan con su precio y la nota de facturación, y elegir el router", () => {
        const html = renderToStaticMarkup(<TarjetaCambioTipo orden={{ id: 9, version: 3, estado: "programada", cambioTipo: CAMBIO }} recargar={() => undefined} />);
        for (const texto of ["Cambio de tipo de servicio", "Cable (TV)", "Internet y cable", "TV + Internet 50", "Q275.00 al mes", "TV Básica", "Agregar internet", "Sin elegir: lo elige el técnico en la visita.", "Sin enviar", "sin prorrateo", "Guardar router", "Router Centro (de su zona)"]) {
            expect(html).toContain(texto);
        }
    });

    it("rechazado: el motivo de Argos en palabras y que no se reintenta solo; cerrada, sin elegir router", () => {
        const rechazado: CambioTipoOrden = { ...CAMBIO, routerId: 77, routerNombre: "Router Centro", envio: { estado: "rechazado", operacion: "cambiar_tipo", pendienteId: 5, codigo: "servicio_no_activo", detalle: "HTTP 422" } };
        const html = renderToStaticMarkup(<TarjetaCambioTipo orden={{ id: 9, version: 4, estado: "cerrada", cambioTipo: rechazado }} recargar={() => undefined} />);
        expect(html).toContain("Argos lo rechazó");
        expect(html).toContain("El servicio no está activo en Argos");
        expect(html).toContain("No se reintenta solo");
        expect(html).not.toContain("Guardar router");
        expect(html).toContain("Router Centro");
    });

    it("409 conflicto_version: «Reintentar» lee la versión nueva", () => {
        const conflicto: CambioTipoOrden = { ...CAMBIO, envio: { estado: "rechazado", operacion: "cambiar_tipo", pendienteId: 5, codigo: "conflicto_version", detalle: "HTTP 409" } };
        const html = renderToStaticMarkup(<TarjetaCambioTipo orden={{ id: 9, version: 4, estado: "cerrada", cambioTipo: conflicto }} recargar={() => undefined} />);
        expect(html).toContain("lee la versión nueva");
        expect(html).toContain("Reintentar");
    });

    it("sin elegir, va el router actual del servicio", () => {
        const html = renderToStaticMarkup(
            <TarjetaCambioTipo orden={{ id: 9, version: 3, estado: "programada", cambioTipo: { ...CAMBIO, routerActualId: 78, routerActualNombre: "Router Sur" } }} recargar={() => undefined} />,
        );
        expect(html).toContain("Sin elegir va Router Sur (el actual del servicio).");
    });

    it("sin el permiso de registrar trabajo no se elige el router", () => {
        permisos.lista = [];
        const html = renderToStaticMarkup(<TarjetaCambioTipo orden={{ id: 9, version: 3, estado: "programada", cambioTipo: CAMBIO }} recargar={() => undefined} />);
        expect(html).not.toContain("Guardar router");
        expect(html).toContain("Sin elegir: lo elige el técnico");
        permisos.lista = ["ordenes.registrar"];
    });
});

describe("pedir el cambio", () => {
    const base: OpcionesCambioTipo = {
        disponible: false,
        motivo: "contrato_anterior",
        servicio: { id: 501, clienteId: 990, estado: "activo", tipoServicio: "cable", componentes: ["cable"], planId: 30, planNombre: "TV Básica", routerId: null, routerNombre: "" },
        planes: [],
        routers: [],
    };

    it("sin la versión de Argos lo dice y no ofrece el formulario", () => {
        const html = renderToStaticMarkup(<FormularioCambioTipo opciones={base} clienteId={990} servicioId={501} />);
        expect(html).toContain("Argos todavía no acepta el cambio desde Iris");
        expect(html).toContain("TV Básica");
        expect(html).not.toContain("Crear orden de cambio");
    });

    it("con una orden abierta, el enlace a ella", () => {
        const html = renderToStaticMarkup(<FormularioCambioTipo opciones={{ ...base, motivo: "cambio_abierto", ordenAbierta: { id: 44, numero: "OT-000044" } }} clienteId={990} servicioId={501} />);
        expect(html).toContain("Abrir OT-000044");
        expect(html).toContain('href="/ordenes/44"');
    });

    it("el cuerpo: el motivo sugerido no se manda, «otro» pide texto y el router es opcional", () => {
        expect(precioCambio("275.00", "GTQ")).toBe("Q275.00 al mes");
        expect(precioCambio(null, "GTQ")).toBe("");
        const d = esquemaCambioTipo.parse({ planId: "31", motivo: "", motivoTexto: "", routerId: "", descripcion: "" });
        expect(entradaCambioTipo(d, 990, 501)).toEqual({ clienteId: 990, servicioId: 501, planId: 31 });
        expect(esquemaCambioTipo.safeParse({ planId: "31", motivo: "otro", motivoTexto: "", routerId: "", descripcion: "" }).success).toBe(false);
        const otro = esquemaCambioTipo.parse({ planId: "31", motivo: "otro", motivoTexto: "Cambia a IPTV", routerId: "77", descripcion: "Llamar antes" });
        expect(entradaCambioTipo(otro, 990, 501)).toEqual({ clienteId: 990, servicioId: 501, planId: 31, motivo: "otro", motivoTexto: "Cambia a IPTV", routerId: 77, descripcion: "Llamar antes" });
        expect(esquemaCambioTipo.safeParse({ planId: "", motivo: "", motivoTexto: "", routerId: "", descripcion: "" }).success).toBe(false);
    });
});
