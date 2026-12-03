import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Arranque = { estado: "cargando" } | { estado: "error"; error: unknown; reintentar: () => void } | { estado: "sin_empresa" };

const estado: { chat: null; arranque: Arranque | null } = { chat: null, arranque: null };

vi.mock("./proveedor", () => ({
    useChatEquipo: () => estado.chat,
    useArranqueChat: () => estado.arranque,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/sesion", () => ({ useSesion: () => ({ empresas: [], elegirEmpresa: () => undefined }) }));
vi.mock("../selector-empresa", () => ({ useCambiarEmpresa: () => async () => undefined }));

const { BotonChatEquipo } = await import("./panel-chat");

const boton = () => renderToStaticMarkup(<BotonChatEquipo />);

describe("ícono del chat del equipo cuando el chat no está listo", () => {
    beforeEach(() => {
        estado.chat = null;
        estado.arranque = null;
    });

    it("sin `chat.ver` no se muestra", () => {
        expect(boton()).toBe("");
    });

    it("sin empresa activa se ve apagado y dice por qué", () => {
        estado.arranque = { estado: "sin_empresa" };
        const html = boton();
        expect(html).toContain('data-slot="boton-chat-equipo"');
        expect(html).toContain('data-estado="sin_empresa"');
        expect(html).toContain('aria-label="Chat del equipo: elige una empresa para usarlo"');
        expect(html).toContain('aria-haspopup="dialog"');
    });

    it("si no pudo arrancar se ve con el punto de aviso", () => {
        estado.arranque = { estado: "error", error: new Error("x"), reintentar: () => undefined };
        const html = boton();
        expect(html).toContain('data-estado="error"');
        expect(html).toContain('aria-label="Chat del equipo: no se pudo abrir"');
    });

    it("mientras arranca ocupa su lugar (sin saltos en el encabezado)", () => {
        estado.arranque = { estado: "cargando" };
        const html = boton();
        expect(html).toContain('data-estado="cargando"');
        expect(html).toContain('aria-busy="true"');
    });
});
