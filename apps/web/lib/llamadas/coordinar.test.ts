import { afterEach, describe, expect, it, vi } from "vitest";
import { aPausar, claveLinea, CONFIRMAR_ESPERA_MS, CoordinadorLlamadas, lineaActiva, lineasEnEspera, modoEntrante, ocupaEnOtraPestana, VENCE_PESTANA_MS, type CanalPestanas, type Linea } from "./coordinar";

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
    it("pausarOtras y cambiarA llaman a la espera del sistema de cada llamada: nunca dos audios", async () => {
        const c = new CoordinadorLlamadas();
        const esperaWa = vi.fn();
        const esperaTel = vi.fn();
        c.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso")], { espera: esperaWa });
        c.publicar("telefono", [linea("centralita", "t1", "sonando")], { espera: esperaTel });
        // Contestar la de la centralita: la de WhatsApp queda en espera.
        expect(await c.pausarOtras(claveLinea("centralita", "t1"))).toBe(true);
        expect(esperaWa).toHaveBeenCalledWith("w1", true);
        expect(esperaTel).not.toHaveBeenCalled();
        c.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso", { enEspera: true })], { espera: esperaWa });
        c.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaTel });
        // Volver con la de WhatsApp: la de la centralita entra en espera y la de WhatsApp sale.
        esperaWa.mockClear();
        expect(await c.cambiarA(claveLinea("whatsapp", "w1"))).toBe(true);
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

/** Un `BroadcastChannel` falso y síncrono: lo que manda uno lo reciben los demás de la misma red. */
function redPestanas() {
    const canales: CanalPestanas[] = [];
    return () => {
        const c: CanalPestanas = {
            onmessage: null,
            postMessage: (m: unknown) => {
                for (const otro of canales) if (otro !== c) otro.onmessage?.call(otro as BroadcastChannel, { data: structuredClone(m) } as MessageEvent);
            },
            close: () => void canales.splice(canales.indexOf(c), 1),
        };
        canales.push(c);
        return c;
    };
}

describe("entre pestañas", () => {
    it("la llamada de la centralita en otra pestaña ocupa aquí y, al contestar WhatsApp, esa pestaña la pone en espera", () => {
        const canal = redPestanas();
        let ahora = 1_000;
        const a = new CoordinadorLlamadas();
        const b = new CoordinadorLlamadas();
        const soltarA = a.conectar(canal(), "A", () => ahora);
        b.conectar(canal(), "B", () => ahora);
        const esperaTelB = vi.fn();
        b.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaTelB });
        a.publicar("whatsapp", [linea("whatsapp", "w1", "sonando")], { espera: vi.fn() });
        const clave = claveLinea("whatsapp", "w1");
        // En A: ocupa (en otra pestaña), pero no va en la barra de A.
        expect(modoEntrante(a.lineas(), clave)).toBe("pausar");
        expect(ocupaEnOtraPestana(a.lineas(), clave)).toBe(true);
        expect(lineaActiva(a.lineas())).toBeNull();
        // Contestar en A: B pone su llamada en espera.
        a.pausarOtras(clave);
        expect(esperaTelB).toHaveBeenCalledWith("t1", true);
        // Una pestaña que llega después pide y recibe lo que ya hay.
        const c = new CoordinadorLlamadas();
        c.conectar(canal(), "C", () => ahora);
        expect(c.lineas().map((l) => l.clave)).toEqual(expect.arrayContaining(["B/centralita:t1"]));
        // A se despide: sus llamadas dejan de contar en B al instante.
        a.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso")], { espera: vi.fn() });
        expect(b.lineas().some((l) => l.remota === "A")).toBe(true);
        soltarA();
        expect(b.lineas().some((l) => l.remota === "A")).toBe(false);
        // Una pestaña que calló (sin despedirse) deja de contar al vencer.
        ahora += VENCE_PESTANA_MS + 1;
        c.purgar();
        expect(c.lineas()).toEqual([]);
    });

    it("las de otra pestaña que solo suenan no ocupan, y una orden de espera para otra pestaña no hace nada aquí", () => {
        const canal = redPestanas();
        const a = new CoordinadorLlamadas();
        const b = new CoordinadorLlamadas();
        a.conectar(canal(), "A");
        b.conectar(canal(), "B");
        const esperaB = vi.fn();
        b.publicar("whatsapp", [linea("whatsapp", "w9", "sonando")], { espera: esperaB });
        a.publicar("telefono", [linea("centralita", "t1", "sonando")], { espera: vi.fn() });
        expect(modoEntrante(a.lineas(), claveLinea("centralita", "t1"))).toBe("libre");
        a.pausarOtras(claveLinea("centralita", "t1"));
        expect(esperaB).not.toHaveBeenCalled();
    });
});

describe("entre pestañas: confirmar la espera", () => {
    afterEach(() => vi.useRealTimers());

    it("contestar espera a que la otra pestaña confirme la espera; si no confirma en 2 s, no se contesta", async () => {
        vi.useFakeTimers();
        const canal = redPestanas();
        const a = new CoordinadorLlamadas();
        const b = new CoordinadorLlamadas();
        a.conectar(canal(), "A");
        b.conectar(canal(), "B");
        // B confirma: su sistema publica la llamada en espera al pedírselo.
        const esperaB = vi.fn((id: string, si: boolean) => b.publicar("telefono", [linea("centralita", id, "en_curso", { enEspera: si })], { espera: esperaB }));
        b.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaB });
        a.publicar("whatsapp", [linea("whatsapp", "w1", "sonando")], { espera: vi.fn() });
        expect(await a.pausarOtras(claveLinea("whatsapp", "w1"))).toBe(true);
        expect(esperaB).toHaveBeenCalledWith("t1", true);

        // C está congelada: cuenta una llamada activa pero no responde a la orden de espera.
        const congelada = canal();
        congelada.postMessage({ tipo: "lineas", pestana: "C", lineas: [{ ...linea("centralita", "t9", "en_curso"), activaDesde: 1 }] });
        a.publicar("whatsapp", [linea("whatsapp", "w2", "sonando")], { espera: vi.fn() });
        const r = a.pausarOtras(claveLinea("whatsapp", "w2"));
        await vi.advanceTimersByTimeAsync(CONFIRMAR_ESPERA_MS + 10);
        expect(await r).toBe(false);
    });

    it("respaldo: si las dos pestañas quedan con una llamada activa, la que se activó antes se pone en espera", () => {
        let ahora = 1_000;
        const canal = redPestanas();
        const a = new CoordinadorLlamadas();
        const b = new CoordinadorLlamadas();
        a.conectar(canal(), "A", () => ahora);
        b.conectar(canal(), "B", () => ahora);
        const esperaA = vi.fn();
        const esperaB = vi.fn();
        a.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaA });
        ahora = 2_000;
        // Casi a la vez, B contesta WhatsApp sin pasar por pausarOtras (carrera): A, la más vieja, se pone en espera.
        b.publicar("whatsapp", [linea("whatsapp", "w1", "en_curso")], { espera: esperaB });
        expect(esperaA).toHaveBeenCalledWith("t1", true);
        expect(esperaB).not.toHaveBeenCalled();
    });

    it("lo que llega de otra pestaña se valida: líneas sin forma se descartan y una orden que no es «en espera» se ignora", () => {
        const canal = redPestanas();
        const a = new CoordinadorLlamadas();
        a.conectar(canal(), "A");
        const esperaA = vi.fn();
        a.publicar("telefono", [linea("centralita", "t1", "en_curso")], { espera: esperaA });
        const otra = canal();
        otra.postMessage({ tipo: "lineas", pestana: "X", lineas: [{ clave: 3 }, null, "x", { ...linea("whatsapp", "w1", "en_curso"), fase: "rara" }, { ...linea("whatsapp", "w2", "en_curso"), activaDesde: 5 }] });
        expect(a.lineas().filter((l) => l.remota === "X").map((l) => l.id)).toEqual(["w2"]);
        otra.postMessage({ tipo: "espera", pestana: "X", para: "A", clave: claveLinea("centralita", "t1"), si: false });
        otra.postMessage({ tipo: "espera", pestana: "X", para: "A", clave: claveLinea("centralita", "t1") });
        // (La de X es más vieja que la de A: el respaldo tampoco toca la de A.)
        expect(esperaA).not.toHaveBeenCalled();
    });
});
