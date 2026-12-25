import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { VistaDatos } from "./datos-cliente-servicio";

const permisos = vi.hoisted(() => ({ lista: [] as string[] }));
vi.mock("@/lib/sesion", () => ({ useSesion: () => ({ puede: (ps: string[]) => ps.every((p) => permisos.lista.includes(p)) }) }));

// B36 (M5): «Cambiar tipo de servicio» solo con el permiso propio ordenes.crear_cambio_tipo (admin y
// supervisor); ordenes.crear (despacho) no basta.

const cliente = { id: 990, nombre: "Titular", estado: "activo", direccion: "Zona 10", telefonos: [] };
const servicio = { id: 501, estado: "activo", planNombre: "TV Básica", routerNombre: "" };

function html() {
    return renderToStaticMarkup(<VistaDatos cliente={cliente as never} servicios={[servicio] as never} tituloServicio="Servicios" conCambioTipo />);
}

describe("enlace al cambio de tipo de servicio", () => {
    it("con ordenes.crear_cambio_tipo aparece", () => {
        permisos.lista = ["ordenes.crear_cambio_tipo"];
        expect(html()).toContain('href="/ordenes/cambio-tipo?cliente=990&amp;servicio=501"');
    });

    it("solo con ordenes.crear no aparece", () => {
        permisos.lista = ["ordenes.crear", "clientes.ver"];
        expect(html()).not.toContain("Cambiar tipo de servicio");
    });
});
