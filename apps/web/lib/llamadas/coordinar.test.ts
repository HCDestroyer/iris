import { describe, expect, it, vi } from "vitest";
import { aPausar, claveLinea, CoordinadorLlamadas, lineaActiva, lineasEnEspera, modoEntrante, type Linea } from "./coordinar";

/*
 * Llamadas de WhatsApp y de la centralita a la vez (contratos/voz.md §3.13): un solo «ocupado»,
 * nunca dos audios abiertos, una sola barra con las que esperan.
 */

const linea = (origen: Linea["origen"], id: string, fase: Linea["fase"], extra: Partial<Linea> = {}): Linea => ({
    clave: claveLinea(origen, id),
    origen,
    id,
    fase,
    enEspera: false,
    pausable: true,
    nombre: `${origen} ${id}`,
    desde: null,
    ...extra,
});

describe("un solo ocupado", () => {
    it("una entrante con otra llamada de cualquier sistema: «Pausar y contestar»", () => {
        const wa = linea("whatsapp", "w1", "sonando");
        expect(modoEntrante([wa], wa.clave)).toBe("libre");
        expect(modoEntrante([wa, linea("centralita", "t1", "en_curso")], wa.clave)).toBe("pausar");
        const tel = linea("centralita", "t2", "sonando");
        expect(modoEntrante([tel, linea("whatsapp", "w2", "en_curso")], tel.clave)).toBe("pausar");
        // Marcando o conectando también ocupa; otra que solo suena, no.
        expect(modoEntrante([tel, linea("whatsapp", "w3", "llamando")], tel.clave)).toBe("pausar");
        expect(modoEntrante([tel, linea("whatsapp", "w4", "conectando")], tel.clave)).toBe("pausar");
        expect(modoEntrante([tel, linea("whatsapp", "w5", "sonando")], tel.clave)).toBe("libre");
    });

    it("la del teléfono de escritorio ocupa pero no se pausa desde Iris", () => {
        const wa = linea("whatsapp", "w1", "sonando");
        const escritorio = linea("centralita", "e1", "en_curso", { pausable: false });
        expect(modoEntrante([wa, escritorio], wa.clave)).toBe("fuera");
        expect(aPausar([wa, escritorio], wa.clave)).toEqual([]);
    });

    it("antes de atender: en espera todas las demás con audio aquí, de cualquier sistema", () => {
        const lineas = [
            linea("centralita", "t1", "en_curso"),
            linea("centralita", "t2", "en_curso", { enEspera: true }),
            linea("centralita", "t3", "llamando"),
            linea("whatsapp", "w1", "sonando"),
        ];
        expect(aPausar(lineas, claveLinea("whatsapp", "w1")).map((l) => l.id)).toEqual(["t1", "t3"]);
    });
});

describe("una sola barra", () => {
    it("muestra la que se habla y cuenta las que esperan", () => {
        const wa = linea("whatsapp", "w1", "en_curso", { enEspera: true });
        const tel = linea("centralita", "t1", "en_curso");
        const suena = linea("centralita", "t2", "sonando");
        expect(lineaActiva([wa, tel, suena])?.clave).toBe(tel.clave);
        expect(lineasEnEspera([wa, tel, suena], tel).map((l) => l.clave)).toEqual([wa.clave]);
    });

    it("si todas esperan, la primera (para «Volver»); la que conecta gana a una en espera", () => {
        const a = linea("whatsapp", "w1", "en_curso", { enEspera: true });
        const b = linea("centralita", "t1", "en_curso", { enEspera: true });
        expect(lineaActiva([a, b])?.clave).toBe(a.clave);
        const c = linea("centralita", "t2", "conectando");
        expect(lineaActiva([a, b, c])?.clave).toBe(c.clave);
        expect(lineaActiva([linea("whatsapp", "w9", "sonando")])).toBeNull();
        expect(lineaActiva([linea("centralita", "e1", "en_curso", { pausable: false })])).toBeNull();
    });
});

describe("coordinador", () => {
    it("pausarOtras y cambiarA llaman a la espera del sistema de cada llamada: nunca dos audios", () => {
        const c = new CoordinadorLlamadas();
        const esperaWa = vi.fn();
        const esperaTel = vi.fn();
        c.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso")], { espera: esperaWa });
        c.publicar("telefono", [linea("centralita", "t1", "sonando")], { espera: esperaTel });
        // Contestar la de la centralita: la de WhatsApp queda en espera.
        c.pausarOtras(claveLinea("centralita", "t1"));
        expect(esperaWa).toHaveBeenCalledWith("w1", true);
        expect(esperaTel).not.toHaveBeenCalled();
        c.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso", { enEspera: true })], { espera: esperaWa });
        c.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaTel });
        // Volver con la de WhatsApp: la de la centralita entra en espera y la de WhatsApp sale.
        esperaWa.mockClear();
        c.cambiarA(claveLinea("whatsapp", "w1"));
        expect(esperaTel).toHaveBeenCalledWith("t1", true);
        expect(esperaWa).toHaveBeenCalledWith("w1", false);
    });

    it("avisa solo si cambian las llamadas y mantiene la misma foto", () => {
        const c = new CoordinadorLlamadas();
        const oyente = vi.fn();
        c.suscribir(oyente);
        const l = [linea("whatsapp", "w1", "sonando")];
        c.publicar("whatsapp", l, { espera: () => undefined });
        const foto = c.lineas();
        c.publicar("whatsapp", [...l], { espera: () => undefined });
        expect(oyente).toHaveBeenCalledTimes(1);
        expect(c.lineas()).toBe(foto);
        c.retirar("whatsapp");
        expect(c.lineas()).toEqual([]);
        expect(oyente).toHaveBeenCalledTimes(2);
    });
});
