import { describe, expect, it } from "vitest";
import { migasDeRuta } from "./migas";

describe("migas del panel", () => {
    it("una sección es una sola miga (la pantalla actual)", () => {
        expect(migasDeRuta("/")).toEqual([{ etiqueta: "Inicio" }]);
        expect(migasDeRuta("/tickets")).toEqual([{ etiqueta: "Tickets" }]);
    });

    it("las fichas muestran el nombre del registro cuando se conoce", () => {
        expect(migasDeRuta("/ordenes/42")).toEqual([{ etiqueta: "Órdenes", href: "/ordenes" }, { etiqueta: "Orden" }]);
        expect(migasDeRuta("/ordenes/42", "OT-000042")).toEqual([{ etiqueta: "Órdenes", href: "/ordenes" }, { etiqueta: "OT-000042" }]);
        expect(migasDeRuta("/administracion/roles/3", "Supervisor")).toEqual([
            { etiqueta: "Ajustes", href: "/administracion" },
            { etiqueta: "Equipo y accesos" },
            { etiqueta: "Roles y permisos", href: "/administracion/roles" },
            { etiqueta: "Supervisor" },
        ]);
    });

    it("las pantallas fijas ganan a las fichas y los tramos sin pantalla se saltan", () => {
        expect(migasDeRuta("/administracion/roles/nuevo", "x")).toEqual([
            { etiqueta: "Ajustes", href: "/administracion" },
            { etiqueta: "Equipo y accesos" },
            { etiqueta: "Roles y permisos", href: "/administracion/roles" },
            { etiqueta: "Nuevo rol" },
        ]);
        expect(migasDeRuta("/administracion/integraciones/argos/vuelta").map((m) => m.etiqueta)).toEqual(["Ajustes", "Conexiones y sistema", "Integraciones", "Argos", "Conectar con Argos"]);
        expect(migasDeRuta("/administracion/integraciones/argos").map((m) => m.etiqueta)).toEqual(["Ajustes", "Conexiones y sistema", "Integraciones", "Argos"]);
        expect(migasDeRuta("/cuenta/mfa/")).toEqual([{ etiqueta: "Mi perfil", href: "/cuenta" }, { etiqueta: "Verificación en dos pasos" }]);
    });
});

describe("migas de los formularios en pantalla propia", () => {
    it("altas: la lista y el formulario", () => {
        expect(migasDeRuta("/tickets/nuevo")).toEqual([{ etiqueta: "Tickets", href: "/tickets" }, { etiqueta: "Nuevo ticket" }]);
        expect(migasDeRuta("/ordenes/nueva")).toEqual([{ etiqueta: "Órdenes", href: "/ordenes" }, { etiqueta: "Nueva orden" }]);
        expect(migasDeRuta("/administracion/buzones/nuevo").at(-1)).toEqual({ etiqueta: "Nuevo buzón" });
    });

    it("editar: la ficha de arriba lleva el nombre del registro", () => {
        expect(migasDeRuta("/usuarios/7/editar", "Ana López")).toEqual([
            // Usuarios vive en Ajustes aunque su ruta no cambie.
            { etiqueta: "Ajustes", href: "/administracion" },
            { etiqueta: "Equipo y accesos" },
            { etiqueta: "Usuarios", href: "/usuarios" },
            { etiqueta: "Ana López", href: "/usuarios/7" },
            { etiqueta: "Editar" },
        ]);
        expect(migasDeRuta("/comercial/3/cotizacion")).toEqual([
            { etiqueta: "Comercial", href: "/comercial" },
            { etiqueta: "Prospecto", href: "/comercial/3" },
            { etiqueta: "Cotización" },
        ]);
        // El buzón no tiene ficha: «Buzones que abren tickets › Editar buzón».
        expect(migasDeRuta("/administracion/buzones/4/editar").map((m) => m.etiqueta)).toEqual(["Ajustes", "Correo", "Buzones que abren tickets", "Editar buzón"]);
    });

    it("números de WhatsApp: el nombre del número va entre la lista y la subpantalla", () => {
        expect(migasDeRuta("/administracion/numeros/7/credenciales", "Avisos")).toEqual([
            { etiqueta: "Ajustes", href: "/administracion" },
            { etiqueta: "WhatsApp" },
            { etiqueta: "Números de WhatsApp", href: "/administracion/numeros" },
            // Sin pantalla propia: no es enlace (en el teléfono, «‹» lleva a la lista).
            { etiqueta: "Avisos" },
            { etiqueta: "Credenciales" },
        ]);
        expect(migasDeRuta("/administracion/numeros/7/conectar", "Soporte técnico").map((m) => m.etiqueta)).toEqual(["Ajustes", "WhatsApp", "Números de WhatsApp", "Soporte técnico", "Conectar"]);
        expect(migasDeRuta("/administracion/numeros/nuevo", "x").map((m) => m.etiqueta)).toEqual(["Ajustes", "WhatsApp", "Números de WhatsApp", "Agregar número"]);
        expect(migasDeRuta("/administracion/numeros/guia").map((m) => m.etiqueta)).toEqual(["Ajustes", "WhatsApp", "Números de WhatsApp", "Cómo conectar WhatsApp"]);
    });
});

describe("migas de Ajustes", () => {
    it("«Ajustes › Grupo › Pantalla»: el grupo no es enlace y Ajustes es la miga de arriba", () => {
        expect(migasDeRuta("/administracion")).toEqual([{ etiqueta: "Ajustes" }]);
        expect(migasDeRuta("/administracion/tokens")).toEqual([{ etiqueta: "Ajustes", href: "/administracion" }, { etiqueta: "Conexiones y sistema" }, { etiqueta: "Tokens de API" }]);
        expect(migasDeRuta("/administracion/asistente/limites").map((m) => m.etiqueta)).toEqual(["Ajustes", "Asistente de IA", "Límites"]);
        expect(migasDeRuta("/usuarios")).toEqual([{ etiqueta: "Ajustes", href: "/administracion" }, { etiqueta: "Equipo y accesos" }, { etiqueta: "Usuarios" }]);
        // Fuera de Ajustes, nada cambia.
        expect(migasDeRuta("/tickets/nuevo")).toEqual([{ etiqueta: "Tickets", href: "/tickets" }, { etiqueta: "Nuevo ticket" }]);
    });
});
