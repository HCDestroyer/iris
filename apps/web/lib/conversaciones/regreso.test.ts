import { describe, expect, it, vi } from "vitest";
import { textoAvisoAjustes } from "../../app/(panel)/administracion/bandeja/ajustes";
import { crearRegreso, ESPERA_TRAS_FALLO_MS, RECIENTE_MS, vuelveAlRegresar } from "./regreso";

function reloj() {
    let t = 1_000_000;
    return { ahora: () => t, avanzar: (ms: number) => void (t += ms) };
}

const vaciar = () => new Promise((r) => setTimeout(r, 0));

const inactiva = (version = 4, volverAlRegresar = true) => ({ estado: "no_disponible" as const, origen: "inactividad" as const, version, volverAlRegresar });

describe("volver a disponible al regresar", () => {
    it("solo por inactividad y con el ajuste encendido", () => {
        expect(vuelveAlRegresar(inactiva())).toBe(true);
        expect(vuelveAlRegresar(inactiva(4, false))).toBe(false);
        for (const origen of ["manual", "horario", "cierre_sesion", "regreso"] as const) {
            expect(vuelveAlRegresar({ estado: "no_disponible", origen, volverAlRegresar: true })).toBe(false);
        }
        expect(vuelveAlRegresar({ estado: "disponible", origen: "inactividad", volverAlRegresar: true })).toBe(false);
        expect(vuelveAlRegresar(null)).toBe(false);
    });

    it("sin actividad no pide nada; con la primera actividad pide una vez con la versión que ve", async () => {
        const r = reloj();
        const enviar = vi.fn(() => Promise.resolve());
        const g = crearRegreso({ enviar, ahora: r.ahora });
        g.datos(inactiva(4));
        await vaciar();
        expect(enviar).not.toHaveBeenCalled();
        r.avanzar(60_000);
        g.actividad();
        g.actividad();
        await vaciar();
        g.actividad();
        expect(enviar).toHaveBeenCalledTimes(1);
        expect(enviar).toHaveBeenCalledWith(4);
    });

    it("una actividad reciente cuenta al enterarse de la inactividad (volver a la pestaña); una vieja, no", async () => {
        const r = reloj();
        const enviar = vi.fn(() => Promise.resolve());
        const g = crearRegreso({ enviar, ahora: r.ahora });
        g.datos({ estado: "disponible", origen: "manual", version: 3, volverAlRegresar: true });
        g.actividad();
        r.avanzar(RECIENTE_MS - 1);
        g.datos(inactiva(4));
        expect(enviar).toHaveBeenCalledWith(4);

        const enviar2 = vi.fn(() => Promise.resolve());
        const g2 = crearRegreso({ enviar: enviar2, ahora: r.ahora });
        g2.actividad();
        r.avanzar(RECIENTE_MS + 1);
        g2.datos(inactiva(4));
        expect(enviar2).not.toHaveBeenCalled();
    });

    it("manual, horario, cierre de sesión o el ajuste apagado: nunca pide", () => {
        const enviar = vi.fn(() => Promise.resolve());
        const g = crearRegreso({ enviar });
        for (const origen of ["manual", "horario", "cierre_sesion"] as const) {
            g.datos({ estado: "no_disponible", origen, version: 2, volverAlRegresar: true });
            g.actividad();
        }
        g.datos(inactiva(5, false));
        g.actividad();
        expect(enviar).not.toHaveBeenCalled();
    });

    it("si el servidor dice que no (409, 422), no insiste con esa versión; con otra, sí", async () => {
        const enviar = vi.fn(() => Promise.reject(new Error("409")));
        const g = crearRegreso({ enviar, trasFallo: () => "seguir" });
        g.datos(inactiva(4));
        g.actividad();
        await vaciar();
        g.actividad();
        await vaciar();
        expect(enviar).toHaveBeenCalledTimes(1);
        g.datos(inactiva(6));
        g.actividad();
        await vaciar();
        expect(enviar).toHaveBeenLastCalledWith(6);
    });

    it("tras un fallo de red espera antes de reintentar; un 401 lo detiene", async () => {
        const r = reloj();
        const enviar = vi.fn(() => Promise.reject(new Error("red")));
        const g = crearRegreso({ enviar, ahora: r.ahora, trasFallo: () => "esperar" });
        g.datos(inactiva(4));
        g.actividad();
        await vaciar();
        r.avanzar(ESPERA_TRAS_FALLO_MS - 1);
        g.actividad();
        await vaciar();
        expect(enviar).toHaveBeenCalledTimes(1);
        r.avanzar(2);
        g.actividad();
        await vaciar();
        expect(enviar).toHaveBeenCalledTimes(2);

        const enviar2 = vi.fn(() => Promise.reject(new Error("401")));
        const g2 = crearRegreso({ enviar: enviar2, trasFallo: () => "detener" });
        g2.datos(inactiva(4));
        g2.actividad();
        await vaciar();
        g2.datos(inactiva(8));
        g2.actividad();
        expect(enviar2).toHaveBeenCalledTimes(1);
    });

    it("detenido (al salir de la pantalla) no pide", () => {
        const enviar = vi.fn(() => Promise.resolve());
        const g = crearRegreso({ enviar });
        g.datos(inactiva(4));
        g.detener();
        g.actividad();
        expect(enviar).not.toHaveBeenCalled();
    });
});

describe("aviso de los ajustes de la bandeja", () => {
    it("dice los minutos y si vuelve sola", () => {
        expect(textoAvisoAjustes({ minutosInactividad: 15, volverAlRegresar: true })).toBe("Inactividad: 15 min para pasar a No disponible; vuelve sola a Disponible al regresar");
        expect(textoAvisoAjustes({ minutosInactividad: 20, volverAlRegresar: false })).toBe("Inactividad: 20 min para pasar a No disponible; vuelve a Disponible a mano");
    });
});
