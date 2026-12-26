import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { accesosIsla, alcanceDe, entradaActiva, GRUPOS, MENU, menuAgrupado, menuVisible, perfilIsla, type Permiso } from "./menu";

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

    it("Directorio: con clientes.directorio y si `GET /yo` dice que la instalación lo tiene, tras Conversaciones", () => {
        const con = { ...GLOBAL, directorio: true };
        expect(menuVisible(["clientes.directorio"], GLOBAL).map((e) => e.href)).not.toContain("/directorio");
        expect(menuVisible(["clientes.ver"], con).map((e) => e.href)).not.toContain("/directorio");
        const atencion = menuVisible(["clientes.directorio", "tickets.ver", "conversaciones.ver"], con).filter((e) => e.grupo === "atencion").map((e) => e.href);
        expect(atencion.slice(0, 3)).toEqual(["/tickets", "/conversaciones", "/directorio"]);
        expect([alcanceDe({ directorio: true }).directorio, alcanceDe({}).directorio]).toEqual([true, false]);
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

    it("agrupa por tarea (fase 4): Inicio sin título, Atención y Campo de todos los días, Negocio y «Ajustes» al pie", () => {
        expect(GRUPOS.map((g) => g.etiqueta)).toEqual(["Inicio", "Atención", "Campo", "Negocio", "Ajustes"]);
        // Sin título ni acordeón: solo la entrada.
        expect(GRUPOS.find((g) => g.id === "ajustes")?.tituloOculto).toBe(true);
        expect(GRUPOS.find((g) => g.id === "inicio")?.tituloOculto).toBe(true);
        // Los de todos los días van a la vista en la isla compacta.
        expect(GRUPOS.filter((g) => g.diario).map((g) => g.id)).toEqual(["atencion", "campo"]);
        const todos = [...new Set(MENU.flatMap((e) => e.permisos ?? []))];
        const grupos = menuAgrupado(todos, GLOBAL).map((g) => [g.etiqueta, g.entradas.map((e) => e.etiqueta)]);
        expect(grupos).toEqual([
            ["Inicio", ["Inicio"]],
            ["Atención", ["Tickets", "Conversaciones"]],
            ["Campo", ["Órdenes y tareas", "Agenda", "Mapa", "Técnicos"]],
            ["Negocio", ["Comercial", "Encuestas", "Reportes"]],
            ["Ajustes", ["Ajustes"]],
        ]);
        // Sin permisos de un grupo, el grupo no aparece.
        expect(menuAgrupado(["tickets.ver"], GLOBAL).map((g) => g.etiqueta)).toEqual(["Inicio", "Atención"]);
        // Cada pantalla, una sola vez.
        const hrefs = menuAgrupado(todos, GLOBAL).flatMap((g) => g.entradas.map((e) => e.href));
        expect(new Set(hrefs).size).toBe(hrefs.length);
    });

    it("«Equipo» (el chat interno) no está en el menú: tiene su botón en el encabezado; el buscador lo encuentra", () => {
        expect(menuAgrupado(["chat.ver"], GLOBAL).flatMap((g) => g.entradas.map((e) => e.href))).not.toContain("/equipo");
        expect(menuVisible(["chat.ver"], GLOBAL).map((e) => e.href)).toContain("/equipo");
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

    it("«Bandeja» es el nombre corto de Conversaciones (isla del teléfono y menú compacto)", () => {
        expect(MENU.find((e) => e.href === "/conversaciones")?.etiquetaCorta).toBe("Bandeja");
    });
});

/*
 * Permisos de los roles base que deciden los accesos (lo que importa de `RolesBase` en
 * apps/api/internal/nucleo/permisos.go): con esto la isla elige igual que con el rol completo.
 */
const ROLES: Record<string, Permiso[]> = {
    admin: [...new Set(MENU.flatMap((e) => e.permisos ?? []))].concat(["tickets.responder", "ordenes.asignar", "ordenes.registrar", "conversaciones.responder"]),
    supervisor: ["tickets.ver", "tickets.responder", "ordenes.ver", "ordenes.asignar", "agenda.ver", "prospectos.ver", "conversaciones.ver", "conversaciones.responder", "reportes.ver"],
    despacho: ["tickets.ver", "tickets.crear", "tickets.asignar", "ordenes.ver", "ordenes.asignar", "ordenes.programar", "agenda.ver", "campo.ver_posiciones", "conversaciones.ver", "conversaciones.responder"],
    tecnico: ["ordenes.ver_propias", "ordenes.registrar", "ordenes.cerrar", "chat.ver"],
    soporte: ["tickets.ver", "tickets.responder", "tickets.crear", "conversaciones.ver", "conversaciones.responder", "encuestas.ver", "chat.ver"],
    ventas: ["prospectos.ver", "prospectos.crear", "agenda.ver", "conversaciones.ver", "conversaciones.responder"],
    lectura: ["tickets.ver", "ordenes.ver", "agenda.ver", "prospectos.ver", "conversaciones.ver", "reportes.ver"],
    caja: ["conversaciones.ver", "boletas.aprobar"],
};

const accesos = (rol: string) => accesosIsla(ROLES[rol], GLOBAL).map((e) => e.etiquetaCorta ?? e.etiqueta);

describe("isla del teléfono: dos accesos según el rol (por sus permisos)", () => {
    it("soporte o agente: Tickets · Bandeja", () => {
        expect(perfilIsla(ROLES.soporte)).toBe("soporte");
        expect(accesos("soporte")).toEqual(["Tickets", "Bandeja"]);
        // Un agente solo de conversaciones (rol propio): la bandeja, y lo que pueda ver después.
        expect(perfilIsla(["conversaciones.ver", "conversaciones.responder"])).toBe("atencion");
        expect(accesosIsla(["conversaciones.ver", "conversaciones.responder", "agenda.ver"], GLOBAL).map((e) => e.etiquetaCorta ?? e.etiqueta)).toEqual(["Bandeja", "Agenda"]);
    });

    it("técnico o despacho: Órdenes · Agenda", () => {
        expect(perfilIsla(ROLES.despacho)).toBe("campo");
        expect(accesos("despacho")).toEqual(["Órdenes", "Agenda"]);
        // El técnico no ve la agenda del panel: solo Órdenes (nunca un acceso sin permiso).
        expect(perfilIsla(ROLES.tecnico)).toBe("campo");
        expect(accesos("tecnico")).toEqual(["Órdenes"]);
    });

    it("ventas: Comercial · Agenda", () => {
        expect(perfilIsla(ROLES.ventas)).toBe("ventas");
        expect(accesos("ventas")).toEqual(["Comercial", "Agenda"]);
    });

    it("supervisor o admin: Tickets · Órdenes", () => {
        expect(perfilIsla(ROLES.supervisor)).toBe("supervision");
        expect(accesos("supervisor")).toEqual(["Tickets", "Órdenes"]);
        expect(perfilIsla(ROLES.admin)).toBe("supervision");
        expect(accesos("admin")).toEqual(["Tickets", "Órdenes"]);
    });

    it("el resto (lectura, caja): los dos primeros que puede ver; nunca repite ni inventa", () => {
        expect(perfilIsla(ROLES.lectura)).toBe("consulta");
        expect(accesos("lectura")).toEqual(["Tickets", "Órdenes"]);
        expect(accesos("caja")).toEqual(["Bandeja"]);
        expect(accesosIsla([], GLOBAL)).toEqual([]);
        expect(accesosIsla(null, GLOBAL)).toEqual([]);
    });

    it("nunca lleva Inicio (va fijo) ni una pantalla fuera del menú", () => {
        for (const rol of Object.keys(ROLES)) {
            const hrefs = accesosIsla(ROLES[rol], GLOBAL).map((e) => e.href);
            expect(hrefs).not.toContain("/");
            expect(hrefs).not.toContain("/despacho");
            expect(new Set(hrefs).size).toBe(hrefs.length);
        }
    });
});
