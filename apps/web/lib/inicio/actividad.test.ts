import { describe, expect, it } from "vitest";
import { describirAccion, filaDeActividad, type Actividad } from "./actividad";

const base: Actividad = {
    id: 1,
    actorTipo: "usuario",
    actorNombre: "Ana",
    canal: "panel",
    accion: "tickets.crear",
    entidad: "ticket",
    entidadId: "42",
    resultado: "ok",
    creadoEn: "2026-12-08T20:00:00Z",
};

describe("actividad reciente", () => {
    it("dice quién y qué en español", () => {
        expect(filaDeActividad(base).texto).toBe("Ana creó un ticket");
        expect(describirAccion("ordenes.cerrar")).toBe("cerró una orden");
    });

    it("lleva a la ficha del ticket o de la orden, solo con un id numérico", () => {
        expect(filaDeActividad(base).href).toBe("/tickets/42");
        expect(filaDeActividad({ ...base, entidad: "orden", entidadId: "7" }).href).toBe("/ordenes/7");
        expect(filaDeActividad({ ...base, entidadId: "../x" }).href).toBeNull();
        expect(filaDeActividad({ ...base, entidad: "usuario" }).href).toBeNull();
        expect(filaDeActividad({ ...base, entidadId: null }).href).toBeNull();
    });

    it("una falla lo dice y no pasa por éxito", () => {
        const f = filaDeActividad({ ...base, resultado: "error" });
        expect(f.falla).toBe(true);
        expect(f.texto).toBe("Ana creó un ticket"); // el «Falló» lo pone la etiqueta de la fila
    });

    it("sin nombre, nombra al tipo de actor", () => {
        expect(filaDeActividad({ ...base, actorNombre: "", actorTipo: "integracion" }).texto).toBe("Una integración creó un ticket");
    });

    it("una acción desconocida se muestra con su nombre, sin inventar", () => {
        expect(describirAccion("marciano.aterrizar")).toBe("hizo «marciano.aterrizar»");
    });
});
