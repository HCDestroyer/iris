// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESDE_IRIS, hayPantallaDetras, instalarRastroHistorial, volverOIr } from "./historial";

/*
 * «Volver» (chat de campo, manual, mapa): regresa solo si detrás hay una pantalla de Iris. Por un
 * enlace directo (correo, WhatsApp, marcador) `history.length` es mayor que 1 igual —cuenta la
 * página de antes, de otro sitio— y `history.back()` sacaría de Iris.
 */

let deshacer: () => void = () => undefined;

beforeEach(() => {
    // Entrada inicial del documento: lo que deja el router de Next al cargar (sin la marca).
    window.history.replaceState({ __NA: true }, "", "/campo?conversacion=40");
});

afterEach(() => {
    deshacer();
    deshacer = () => undefined;
});

describe("hayPantallaDetras", () => {
    it("un enlace directo no tiene pantalla de Iris detrás, aunque el historial tenga otras páginas", () => {
        window.history.pushState(null, "", "/otra-pagina");
        window.history.replaceState({ __NA: true }, "", "/campo?conversacion=40");
        expect(window.history.length).toBeGreaterThan(1);
        expect(hayPantallaDetras()).toBe(false);
    });

    it("una entrada que abrió Iris lleva la marca", () => {
        window.history.pushState({ [DESDE_IRIS]: true }, "", "/campo?vista=chat");
        expect(hayPantallaDetras()).toBe(true);
    });

    it("la primera entrada cuenta si el documento se abrió desde otra pantalla de Iris (enlace normal)", () => {
        const origen = window.location.origin;
        const detras = { state: null, length: 2 };
        expect(hayPantallaDetras(detras, { referrer: `${origen}/manual/tickets/detalle` }, origen)).toBe(true);
        expect(hayPantallaDetras(detras, { referrer: "https://correo.example.com/bandeja" }, origen)).toBe(false);
        expect(hayPantallaDetras(detras, { referrer: `${origen}/entrar?siguiente=%2Fmanual` }, origen)).toBe(false);
        expect(hayPantallaDetras(detras, { referrer: "no es una url" }, origen)).toBe(false);
        expect(hayPantallaDetras(detras, { referrer: "" }, origen)).toBe(false);
    });

    it("una pestaña nueva (Ctrl+clic) trae referrer de Iris pero nada detrás: no cuenta", () => {
        const origen = window.location.origin;
        expect(hayPantallaDetras({ state: null, length: 1 }, { referrer: `${origen}/manual/tickets/detalle` }, origen)).toBe(false);
    });

    it("las pantallas de entrada (autologin, contraseña, encuesta, entrar a campo) no cuentan", () => {
        const origen = window.location.origin;
        const detras = { state: null, length: 3 };
        for (const ruta of ["/sso/entrar", "/soporte/entrar", "/cambiar-contrasena", "/encuesta/abc", "/campo?entrar=1"]) {
            expect(hayPantallaDetras(detras, { referrer: `${origen}${ruta}` }, origen)).toBe(false);
        }
        expect(hayPantallaDetras(detras, { referrer: `${origen}/campo` }, origen)).toBe(true);
    });

    it("estados raros (null, texto) no rompen ni cuentan", () => {
        expect(hayPantallaDetras({ state: null })).toBe(false);
        expect(hayPantallaDetras({ state: "x" })).toBe(false);
        expect(hayPantallaDetras({ state: { [DESDE_IRIS]: false } })).toBe(false);
    });
});

describe("instalarRastroHistorial", () => {
    it("marca cada entrada nueva (router de Next, navegar de campo) sin perder lo que ya llevaba", () => {
        deshacer = instalarRastroHistorial();
        expect(hayPantallaDetras()).toBe(false);
        window.history.pushState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["arbol"] }, "", "/manual/tickets/lista");
        expect(hayPantallaDetras()).toBe(true);
        expect(window.history.state).toMatchObject({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["arbol"] });
        window.history.pushState(null, "", "/manual/tickets/detalle");
        expect(hayPantallaDetras()).toBe(true);
    });

    it("reemplazar la entrada (refrescar la ruta) conserva la marca; la primera entrada sigue sin ella", () => {
        deshacer = instalarRastroHistorial();
        window.history.replaceState({ __NA: true }, "", "/campo");
        expect(hayPantallaDetras()).toBe(false);
        window.history.pushState({ __NA: true }, "", "/tickets/1");
        window.history.replaceState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["nuevo"] }, "", "/tickets/1?pestana=historial");
        expect(hayPantallaDetras()).toBe(true);
    });

    it("se instala una sola vez y se puede deshacer", () => {
        const pushOriginal = window.history.pushState;
        deshacer = instalarRastroHistorial();
        const instalado = window.history.pushState;
        expect(instalado).not.toBe(pushOriginal);
        const otra = instalarRastroHistorial();
        expect(window.history.pushState).toBe(instalado);
        otra();
        expect(window.history.pushState).toBe(instalado);
        deshacer();
        deshacer = () => undefined;
        expect(window.history.pushState).toBe(pushOriginal);
    });
});

describe("volverOIr", () => {
    it("con una pantalla de Iris detrás, regresa", () => {
        const atras = vi.fn();
        const irAlOrigen = vi.fn();
        volverOIr(atras, irAlOrigen, { state: { [DESDE_IRIS]: true } });
        expect(atras).toHaveBeenCalledOnce();
        expect(irAlOrigen).not.toHaveBeenCalled();
    });

    it("por un enlace directo va a la pantalla de origen (no sale de Iris)", () => {
        const atras = vi.fn();
        const irAlOrigen = vi.fn();
        window.history.pushState(null, "", "/afuera");
        window.history.replaceState({ __NA: true }, "", "/campo?conversacion=40");
        volverOIr(atras, irAlOrigen);
        expect(atras).not.toHaveBeenCalled();
        expect(irAlOrigen).toHaveBeenCalledOnce();
    });
});
