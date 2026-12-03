import { readdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { claveManualDeRuta } from "@/lib/manual/claves";
import { menuVisible, type Permiso } from "@/lib/menu";
import {
    ajusteDeRuta,
    ajustesPermitidos,
    buscarAjustes,
    CATALOGO_AJUSTES,
    claveUltimaAjustes,
    esRutaAjustes,
    GRUPOS_AJUSTES,
    gruposPermitidos,
    pantallaInicial,
    PERMISOS_AJUSTES,
} from "./catalogo";

const raiz = (ruta: string) => fileURLToPath(new URL(ruta, import.meta.url));
const enumPermiso: string[] = JSON.parse(readFileSync(raiz("../../../../packages/contratos/openapi.json"), "utf8")).components.schemas.Permiso.enum;

/** Permisos que pide el `page.tsx` de una ruta (los literales y las constantes conocidas, resueltas por el catálogo). */
function paginaDe(href: string): string {
    return raiz(`../../app/(panel)${href}/page.tsx`);
}

describe("catálogo de Ajustes", () => {
    it("cada pantalla aparece una sola vez (id y ruta) y su ruta tiene página", () => {
        expect(new Set(CATALOGO_AJUSTES.map((p) => p.id)).size).toBe(CATALOGO_AJUSTES.length);
        expect(new Set(CATALOGO_AJUSTES.map((p) => p.href)).size).toBe(CATALOGO_AJUSTES.length);
        for (const p of CATALOGO_AJUSTES) expect(existsSync(paginaDe(p.href)), p.href).toBe(true);
    });

    it("toda pantalla de primer nivel de /administracion está en el catálogo (nada queda fuera de la lista)", () => {
        const carpetas = readdirSync(raiz("../../app/(panel)/administracion"), { withFileTypes: true })
            .filter((d) => d.isDirectory() && existsSync(raiz(`../../app/(panel)/administracion/${d.name}/page.tsx`)))
            .map((d) => `/administracion/${d.name}`);
        for (const href of carpetas) expect(ajusteDeRuta(href)?.href, href).toBe(href);
    });

    it("grupos de Iris en el orden de la auditoría; ningún grupo vacío", () => {
        expect(GRUPOS_AJUSTES.map((g) => g.titulo)).toEqual([
            "Equipo y accesos",
            "Atención y bandeja",
            "WhatsApp",
            "Teléfono y llamadas",
            "Correo",
            "Asistente de IA",
            "Órdenes y campo",
            "Conexiones y sistema",
        ]);
        for (const g of GRUPOS_AJUSTES) expect(CATALOGO_AJUSTES.some((p) => p.grupo === g.id), g.id).toBe(true);
        expect(ajusteDeRuta("/usuarios")?.grupo).toBe("equipo");
    });

    it("usa solo nombres del enum Permiso y los mismos permisos que pide la página", () => {
        for (const p of CATALOGO_AJUSTES) {
            expect(p.permisos.length).toBeGreaterThan(0);
            for (const permiso of p.permisos) expect(enumPermiso, `${p.id}: ${permiso}`).toContain(permiso);
            // Los permisos escritos como texto en el `page.tsx` deben estar en el catálogo.
            const fuente = readFileSync(paginaDe(p.href), "utf8");
            const literales = /RequierePermiso permisos=\{\[([^\]]*)\]/.exec(fuente)?.[1]?.match(/"([a-z_]+\.[a-z_]+)"/g)?.map((t) => t.slice(1, -1)) ?? [];
            for (const l of literales) expect(p.permisos, `${p.href} pide ${l}`).toContain(l);
        }
    });

    it("pastillas de empresa solo en las pantallas por empresa: Meta, Servidor de IA y Datos legales son de toda la instalación", () => {
        for (const id of ["conexion-meta", "servidor-ia", "datos-legales", "tokens", "usuarios", "roles", "integraciones"]) {
            expect(CATALOGO_AJUSTES.find((p) => p.id === id)?.porEmpresa, id).toBe(false);
        }
        for (const id of ["colas", "numeros", "asistente", "buzones", "plantillas"]) {
            expect(CATALOGO_AJUSTES.find((p) => p.id === id)?.porEmpresa, id).toBe(true);
        }
    });

    it("cada pantalla tiene su clave del manual", () => {
        for (const p of CATALOGO_AJUSTES) expect(claveManualDeRuta(p.href), p.href).not.toBeNull();
    });
});

describe("permisos de Ajustes", () => {
    it("sin permisos: ninguna pantalla, ningún grupo y sin «Ajustes» en el menú", () => {
        expect(ajustesPermitidos([])).toEqual([]);
        expect(gruposPermitidos(null)).toEqual([]);
        expect(menuVisible([]).map((e) => e.etiqueta)).not.toContain("Ajustes");
        expect(pantallaInicial([], "roles")).toBeUndefined();
    });

    it("una pantalla se lista solo si se puede abrir; un grupo sin pantallas no aparece", () => {
        const grupos = gruposPermitidos(["roles.ver", "tokens.ver"]);
        expect(grupos.map((g) => [g.titulo, g.pantallas.map((p) => p.titulo)])).toEqual([
            ["Equipo y accesos", ["Roles y permisos"]],
            ["Conexiones y sistema", ["Tokens de API"]],
        ]);
    });

    it("«Ajustes» aparece en el menú con cualquier permiso del catálogo (calculado, no a mano)", () => {
        for (const permiso of PERMISOS_AJUSTES) {
            expect(menuVisible([permiso]).map((e) => e.etiqueta), permiso).toContain("Ajustes");
            expect(ajustesPermitidos([permiso]).length, permiso).toBeGreaterThan(0);
        }
    });

    it("el buscador no encuentra lo no permitido; sin tildes ni mayúsculas; en nombre, frase, grupo y palabras clave", () => {
        const todos = PERMISOS_AJUSTES as readonly Permiso[];
        expect(buscarAjustes(todos, "ROLES").map((p) => p.id)).toEqual(["usuarios", "roles"]);
        expect(buscarAjustes(todos, "tókens dé API").map((p) => p.id)).toEqual(["tokens"]);
        expect(buscarAjustes(todos, "SERVICIO central").map((p) => p.id)).toEqual(["conexion-meta"]);
        expect(buscarAjustes(todos, "issabel").map((p) => p.id)).toEqual(["centralita"]);
        // Por grupo: «correo» trae el grupo entero (y lo que menciona el correo).
        expect(buscarAjustes(todos, "correo").map((p) => p.id)).toEqual(expect.arrayContaining(["buzones", "correo"]));
        expect(buscarAjustes(["roles.ver"], "issabel")).toEqual([]);
        expect(buscarAjustes(["roles.ver"], "")).toHaveLength(1);
    });
});

describe("pantalla con que abre Ajustes", () => {
    it("la última visitada si todavía se puede abrir; si no, la primera permitida", () => {
        const permisos: Permiso[] = ["roles.ver", "tokens.ver"];
        expect(pantallaInicial(permisos, "tokens")?.href).toBe("/administracion/tokens");
        expect(pantallaInicial(permisos, null)?.href).toBe("/administracion/roles");
        // Ya no la puede abrir (o no existe): la primera permitida.
        expect(pantallaInicial(permisos, "colas")?.href).toBe("/administracion/roles");
        expect(pantallaInicial(permisos, "no-existe")?.href).toBe("/administracion/roles");
        expect(claveUltimaAjustes(7)).toBe("iris:ajustes:ultima:7");
        expect(claveUltimaAjustes(undefined)).not.toBe(claveUltimaAjustes(7));
    });

    it("la ruta marca su pantalla (la más específica) y las subpantallas cuentan", () => {
        expect(ajusteDeRuta("/administracion/asistente/limites")?.id).toBe("asistente-limites");
        expect(ajusteDeRuta("/administracion/asistente/perfiles/nuevo")?.id).toBe("asistente-perfiles");
        expect(ajusteDeRuta("/administracion/asistente")?.id).toBe("asistente");
        expect(ajusteDeRuta("/administracion/integraciones/centralita/telefono")?.id).toBe("centralita");
        expect(ajusteDeRuta("/administracion/integraciones/argos")?.id).toBe("integraciones");
        expect(ajusteDeRuta("/usuarios/7/editar?x=1")?.id).toBe("usuarios");
        expect(ajusteDeRuta("/usuariosx")).toBeUndefined();
        expect(ajusteDeRuta("/administracion")).toBeUndefined();
        expect(esRutaAjustes("/administracion")).toBe(true);
        expect(esRutaAjustes("/tickets")).toBe(false);
    });
});
