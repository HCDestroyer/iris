import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { entradaActiva, GRUPOS, MENU, menuAgrupado, menuVisible, repartoTelefono } from "./menu";

/** Quien opera en todas las empresas (el alcance de siempre en estas pruebas). */
const GLOBAL = { todasLasEmpresas: true, sinConector: false };

const enumPermiso: string[] = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../packages/contratos/openapi.json", import.meta.url)), "utf8"),
).components.schemas.Permiso.enum;

describe("menú por permisos", () => {
    it("usa solo nombres del enum Permiso del OpenAPI", () => {
        for (const e of MENU) {
            for (const p of e.permisos ?? []) {
                expect(enumPermiso).toContain(p);
            }
        }
    });

    it("sin permisos: solo Inicio", () => {
        const visibles = menuVisible([], GLOBAL).map((e) => e.etiqueta);
        expect(visibles).toEqual(["Inicio"]);
        expect(menuVisible(null, GLOBAL)).toEqual(menuVisible([], GLOBAL));
    });

    it("prospectos.ver muestra Comercial, con pantalla", () => {
        const comercial = menuVisible(["prospectos.ver"], GLOBAL).find((e) => e.href === "/comercial");
        expect(comercial).toBeDefined();
        expect(comercial?.proximamente).toBeUndefined();
        expect(menuVisible(["tickets.ver"], GLOBAL).map((e) => e.href)).not.toContain("/comercial");
    });

    it("ordenes.ver u ordenes.ver_propias muestran Órdenes (con tablero)", () => {
        for (const p of ["ordenes.ver", "ordenes.ver_propias"] as const) {
            const ordenes = menuVisible([p], GLOBAL).find((e) => e.href === "/ordenes");
            expect(ordenes).toBeDefined();
            expect(ordenes?.proximamente).toBeUndefined();
        }
        expect(menuVisible(["tickets.ver"], GLOBAL).map((e) => e.href)).not.toContain("/ordenes");
    });

    it("agenda.ver muestra Agenda y Despacho, con pantalla (sin «Próximamente»)", () => {
        for (const href of ["/agenda", "/despacho"]) {
            const entrada = menuVisible(["agenda.ver"], GLOBAL).find((e) => e.href === href);
            expect(entrada).toBeDefined();
            expect(entrada?.proximamente).toBeUndefined();
            expect(menuVisible(["tickets.ver"], GLOBAL).map((e) => e.href)).not.toContain(href);
        }
    });

    it("tickets.ver muestra Tickets", () => {
        expect(menuVisible(["tickets.ver"], GLOBAL).map((e) => e.href)).toContain("/tickets");
    });

    it("«Ajustes» (una sola entrada) con cualquier permiso de una pantalla del catálogo; Usuarios está adentro", () => {
        // Usuarios ya no es una entrada del menú: con usuarios.ver se ve «Ajustes».
        expect(menuVisible(["usuarios.ver"], GLOBAL).map((e) => e.href)).not.toContain("/usuarios");
        for (const p of ["usuarios.ver", "buzones.ver", "integraciones.ver", "tokens.ver", "roles.ver", "accesos.ver", "campo.ver_actividad", "voz.configurar", "mensajeria.configurar"] as const) {
            expect(menuVisible([p], GLOBAL).map((e) => e.etiqueta)).toContain("Ajustes");
        }
        expect(menuVisible(["tickets.ver", "ordenes.ver"], GLOBAL).map((e) => e.href)).not.toContain("/administracion");
    });

    it("«Ajustes» nunca con la lista vacía: con solo `sistema.ver_salud` en una empresa no aparece", () => {
        const deUnaEmpresa = { todasLasEmpresas: false, sinConector: false };
        expect(menuVisible(["sistema.ver_salud"], deUnaEmpresa).map((e) => e.etiqueta)).not.toContain("Ajustes");
        expect(menuAgrupado(["sistema.ver_salud"], deUnaEmpresa).map((g) => g.id)).not.toContain("ajustes");
        expect(repartoTelefono(["sistema.ver_salud"], deUnaEmpresa).resto.flatMap((g) => g.entradas.map((e) => e.etiqueta))).not.toContain("Ajustes");
        // Operando en todas las empresas (o sin empresas en la instalación), sí: Salud se puede abrir.
        expect(menuVisible(["sistema.ver_salud"], GLOBAL).map((e) => e.etiqueta)).toContain("Ajustes");
        expect(menuVisible(["sistema.ver_salud"], { todasLasEmpresas: false, sinConector: true }).map((e) => e.etiqueta)).toContain("Ajustes");
        // Con otra pantalla permitida, Ajustes sale aunque Salud no.
        expect(menuVisible(["sistema.ver_salud", "roles.ver"], deUnaEmpresa).map((e) => e.etiqueta)).toContain("Ajustes");
    });

    it("reportes.ver muestra Reportes, con pantalla; sin él no aparece", () => {
        const reportes = menuVisible(["reportes.ver"], GLOBAL).find((e) => e.href === "/reportes");
        expect(reportes?.etiqueta).toBe("Reportes");
        expect(reportes?.proximamente).toBeUndefined();
        expect(menuVisible(["tickets.ver", "agenda.ver", "ordenes.ver"], GLOBAL).map((e) => e.href)).not.toContain("/reportes");
    });

    it("encuestas.ver muestra Encuestas; reportes.ver solo, no", () => {
        expect(menuVisible(["encuestas.ver"], GLOBAL).map((e) => e.href)).toContain("/encuestas");
        expect(menuVisible(["reportes.ver", "tickets.ver"], GLOBAL).map((e) => e.href)).not.toContain("/encuestas");
    });

    it("marca la entrada activa por prefijo", () => {
        expect(entradaActiva("/")?.href).toBe("/");
        // Usuarios vive en Ajustes: su ruta marca «Ajustes».
        expect(entradaActiva("/usuarios/7")?.href).toBe("/administracion");
        expect(entradaActiva("/administracion/roles")?.href).toBe("/administracion");
        expect(entradaActiva("/usuariosx")).toBeUndefined();
    });

    it("agrupa como el nuevo diseño: la operación arriba (sin título visible), Negocio y «Ajustes» al pie", () => {
        expect(GRUPOS.map((g) => g.etiqueta)).toEqual(["Operación", "Negocio", "Ajustes"]);
        // Sin título ni acordeón: solo la entrada.
        expect(GRUPOS.find((g) => g.id === "ajustes")?.tituloOculto).toBe(true);
        expect(GRUPOS.find((g) => g.id === "operacion")?.tituloOculto).toBe(true);
        const todos = [...new Set(MENU.flatMap((e) => e.permisos ?? []))];
        const grupos = menuAgrupado(todos, GLOBAL).map((g) => [g.etiqueta, g.entradas.map((e) => e.etiqueta)]);
        expect(grupos).toEqual([
            ["Operación", ["Inicio", "Tickets", "Conversaciones", "Equipo", "Órdenes y tareas", "Agenda", "Mapa", "Técnicos"]],
            ["Negocio", ["Comercial", "Encuestas", "Reportes"]],
            ["Ajustes", ["Ajustes"]],
        ]);
        // Sin permisos de un grupo, el grupo no aparece.
        expect(menuAgrupado(["tickets.ver"], GLOBAL).map((g) => g.etiqueta)).toEqual(["Operación"]);
    });

    it("Despacho no tiene entrada en la barra lateral, pero el buscador lo encuentra (menuVisible)", () => {
        const todos = [...new Set(MENU.flatMap((e) => e.permisos ?? []))];
        expect(menuAgrupado(todos, GLOBAL).flatMap((g) => g.entradas.map((e) => e.href))).not.toContain("/despacho");
        expect(menuVisible(["agenda.ver"], GLOBAL).map((e) => e.href)).toContain("/despacho");
    });

    it("el Mapa se ve con agenda.ver o con campo.ver_posiciones", () => {
        expect(menuVisible(["agenda.ver"], GLOBAL).map((e) => e.href)).toContain("/mapa");
        expect(menuVisible(["campo.ver_posiciones"], GLOBAL).map((e) => e.href)).toContain("/mapa");
        expect(menuVisible(["tickets.ver"], GLOBAL).map((e) => e.href)).not.toContain("/mapa");
    });

    it("teléfono: barra inferior con lo principal que se puede ver; el resto va en «Más»", () => {
        const todos = [...new Set(MENU.flatMap((e) => e.permisos ?? []))];
        const { barra, resto } = repartoTelefono(todos, GLOBAL);
        expect(barra.map((e) => e.etiquetaCorta ?? e.etiqueta)).toEqual(["Inicio", "Tickets", "Órdenes", "Agenda"]);
        expect(resto.flatMap((g) => g.entradas.map((e) => e.etiqueta))).toEqual(["Conversaciones", "Equipo", "Mapa", "Técnicos", "Comercial", "Encuestas", "Reportes", "Ajustes"]);
        const soloTickets = repartoTelefono(["tickets.ver"], GLOBAL);
        expect(soloTickets.barra.map((e) => e.etiqueta)).toEqual(["Inicio", "Tickets"]);
        expect(soloTickets.resto).toEqual([]);
    });
});
