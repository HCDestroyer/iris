// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as manual from "@/lib/manual/contenido";
import { AyudaManual, type CargarManual } from "./ayuda";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
    default: ({ href, prefetch, ...props }: { href: string; prefetch?: boolean } & Record<string, unknown>) => {
        void prefetch;
        return <a href={href} {...props} />;
    },
}));

let contenedor: HTMLDivElement;
let raiz: Root;

beforeEach(() => {
    // Escritorio: el panel lateral sin telón (se pinta en el mismo árbol).
    vi.stubGlobal(
        "matchMedia",
        vi.fn((consulta: string) => ({ matches: true, media: consulta, addEventListener: () => undefined, removeEventListener: () => undefined })),
    );
    contenedor = document.createElement("div");
    document.body.append(contenedor);
    raiz = createRoot(contenedor);
});

afterEach(() => {
    act(() => raiz.unmount());
    contenedor.remove();
    vi.unstubAllGlobals();
});

const panel = () => document.querySelector<HTMLElement>('[data-slot="panel-ayuda"]');
const listo: CargarManual = () => Promise.resolve(manual);

async function abrir(clave: string, base: string, cargar: CargarManual) {
    await act(async () => {
        raiz.render(<AyudaManual clave={clave} base={base} abierto alCerrar={() => undefined} cargar={cargar} />);
    });
}

function boton(texto: string): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes(texto));
}

describe("AyudaManual (el «?» en contexto)", () => {
    it("muestra la sección de la pantalla con su título una sola vez, el buscador y el enlace al manual completo", async () => {
        await abrir("tickets/lista", "/manual", listo);
        const p = panel();
        expect(p?.getAttribute("aria-label")).toBe("Ayuda: Bandeja de tickets");
        expect(p?.querySelector("h2")?.textContent).toBe("Bandeja de tickets");
        // El título va en la cabecera: la sección no repite su h1.
        expect(p?.querySelector("article[data-manual='pagina'] h1")).toBeNull();
        expect(p?.querySelector("article[data-manual='pagina'] h2")?.textContent).toBe("Para qué sirve");
        expect(p?.querySelector("input[type='search']")).not.toBeNull();
        const completo = [...(p?.querySelectorAll("a") ?? [])].find((a) => a.textContent?.includes("Abrir el manual completo"));
        expect(completo?.getAttribute("href")).toBe("/manual/tickets/lista");
    });

    it("un enlace del manual se abre dentro del panel, con «Volver a la ayuda de esta pantalla»", async () => {
        await abrir("tickets/detalle", "/manual", listo);
        const enlace = panel()?.querySelector<HTMLAnchorElement>("article a[href='/manual/tickets/lista']");
        expect(enlace).toBeTruthy();
        act(() => enlace?.click());
        expect(panel()?.getAttribute("aria-label")).toBe("Ayuda: Bandeja de tickets");
        expect(window.location.pathname).toBe("/");
        act(() => boton("Volver a la ayuda de esta pantalla")?.click());
        expect(panel()?.getAttribute("aria-label")).toBe("Ayuda: Ficha del ticket");
    });

    it("en /campo el enlace al manual completo es el que abre sin señal", async () => {
        await abrir("campo/hoy", "/campo/manual", listo);
        expect(panel()?.getAttribute("aria-label")).toBe("Ayuda: Hoy");
        const completo = [...(panel()?.querySelectorAll("a") ?? [])].find((a) => a.textContent?.includes("Abrir el manual completo"));
        expect(completo?.getAttribute("href")).toBe("/campo/manual/hoy");
    });

    it("si la sección no carga: error visible con «Reintentar», que vuelve a pedirla", async () => {
        let falla = true;
        const cargar: CargarManual = vi.fn(() => (falla ? Promise.reject(new Error("ChunkLoadError")) : Promise.resolve(manual)));
        await abrir("tickets/lista", "/manual", cargar);
        const aviso = panel()?.querySelector("[role='alert']");
        expect(aviso?.textContent).toContain("No se pudo cargar la ayuda");
        // El enlace al manual completo sigue a mano.
        expect([...(panel()?.querySelectorAll("a") ?? [])].some((a) => a.getAttribute("href") === "/manual/tickets/lista")).toBe(true);
        falla = false;
        await act(async () => boton("Reintentar")?.click());
        expect(cargar).toHaveBeenCalledTimes(2);
        expect(panel()?.querySelector("[role='alert']")).toBeNull();
        expect(panel()?.getAttribute("aria-label")).toBe("Ayuda: Bandeja de tickets");
    });

    it("una clave sin página lo dice (nunca un panel en blanco)", async () => {
        await abrir("tickets/no-existe", "/manual", listo);
        expect(panel()?.textContent).toContain("Esta pantalla todavía no tiene manual");
    });
});

describe("claveDeRuta", () => {
    it("lee la clave de las rutas del manual", () => {
        expect(manual.claveDeRuta("/manual/tickets/lista")).toBe("tickets/lista");
        expect(manual.claveDeRuta("/manual/administracion/integraciones/argos")).toBe("administracion/integraciones/argos");
        expect(manual.claveDeRuta("/campo/manual/hoy")).toBe("campo/hoy");
        expect(manual.claveDeRuta("/manual/tickets/lista/?x=1#y")).toBe("tickets/lista");
        expect(manual.claveDeRuta("/manual")).toBeNull();
        expect(manual.claveDeRuta("/tickets")).toBeNull();
    });
});
