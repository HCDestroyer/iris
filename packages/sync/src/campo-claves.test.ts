// Paso «Claves de los equipos» (contrato argosisp.md 0.16.0 §14): qué falta, la vista optimista sin
// la clave y los vecinos del paso.
import { describe, expect, it } from "vitest";
import { aplicarOperacion, normalizarMac } from "./aplicar";
import { estadoIslaPasos, estadoPasos, faltanClaves, faltantesAntesDeFirmar, pasosDe, PASOS_BASE, vecinosPaso, volverDelCierre } from "./campo";
import type { OrdenCampo } from "./contrato";
import type { OperacionLocal } from "./modelo";
import { ordenDePrueba } from "./pruebas";

type Claves = NonNullable<OrdenCampo["clavesEquipo"]>;

function conClaves(claves: Partial<Claves> = {}): OrdenCampo {
    return ordenDePrueba(7, {
        tipo: "instalacion",
        estado: "en_sitio",
        enSitioEn: "2026-12-09T15:00:00.000Z",
        checklist: [],
        equipos: [{ id: "e1", accion: "instalar", serie: "HWTC1234", mac: "", modelo: "", condicion: null, unidadId: null } as unknown as NonNullable<OrdenCampo["equipos"]>[number]],
        clavesEquipo: { disponible: true, exigidas: false, equipos: [], ...claves },
    });
}

function anotar(id: string, datos: Record<string, unknown>): OperacionLocal {
    return {
        id,
        tipo: "equipo.anotar_clave",
        ordenId: 7,
        versionBase: 1,
        ocurridoEn: "2026-12-09T15:10:00.000Z",
        datos,
        secuencia: 1,
        estado: "pendiente",
        error: null,
        intentos: 0,
    } as OperacionLocal;
}

describe("Claves de los equipos", () => {
    it("aparece solo con Argos en 0.16.0, antes de la firma", () => {
        expect(pasosDe(ordenDePrueba(1, {}))).toEqual(PASOS_BASE);
        expect(pasosDe(conClaves())).toEqual(["llegada", "checklist", "materiales", "fotos", "claves", "cierre"]);
        expect(estadoPasos(conClaves({ disponible: false })).some((p) => p.paso === "claves")).toBe(false);
        expect(vecinosPaso("fotos", pasosDe(conClaves()))).toEqual({ anterior: "materiales", siguiente: "claves" });
        expect(vecinosPaso("fotos")).toEqual({ anterior: "materiales", siguiente: "cierre" });
        expect(volverDelCierre(7, pasosDe(conClaves()))).toEqual({ texto: "Anterior", destino: { tipo: "orden", id: 7, paso: "claves" } });
        expect(estadoIslaPasos({ paso: "claves", pendientes: 0, enPausa: false, recienGuardado: false, pasos: pasosDe(conClaves()) }).primario).toMatchObject({
            texto: "Ir a firma",
            destino: "cierre",
        });
    });

    it("falta anotar o saltar con motivo; exigidas, al menos una clave", () => {
        expect(faltanClaves(conClaves())).toEqual(["Anota las claves de los equipos o salta el paso con su motivo."]);
        expect(faltantesAntesDeFirmar(conClaves())).toContain("Anota las claves de los equipos o salta el paso con su motivo.");
        expect(faltanClaves(conClaves({ omision: { motivo: "cliente_no_la_dio", usuarioId: 1, ocurridoEn: "2026-12-09T15:00:00Z" } }))).toEqual([]);
        expect(faltanClaves(conClaves({ exigidas: true, omision: { motivo: "otro", detalle: "x", usuarioId: 1, ocurridoEn: "2026-12-09T15:00:00Z" } }))).toEqual([
            "Anota la clave de al menos un equipo del cliente.",
        ]);
        const paso = estadoPasos(conClaves({ exigidas: true })).find((p) => p.paso === "claves");
        expect(paso).toMatchObject({ completo: false, opcional: false });
        expect(faltanClaves(conClaves({ disponible: false }))).toEqual([]);
    });

    it("anotar la deja «por enviar» en la vista sin la clave ni el usuario, y reemplaza la del mismo rol", () => {
        let o = aplicarOperacion(conClaves(), anotar("op-1", { rol: "router_cliente", serie: " hwtc1234 ", usuario: "admin-cliente", clave: "Secreta-1" }));
        o = aplicarOperacion(o, anotar("op-2", { rol: "antena_cliente", mac: "aa-bb-cc-dd-ee-ff", clave: "Secreta-2" }));
        o = aplicarOperacion(o, anotar("op-3", { rol: "router_cliente", serie: "HWTC1234", clave: "Secreta-3" }));
        const equipos = o.clavesEquipo?.equipos ?? [];
        expect(equipos.map((k) => [k.id, k.rol, k.serie ?? k.mac, k.conUsuario, k.estado])).toEqual([
            ["op-2", "antena_cliente", "AA:BB:CC:DD:EE:FF", false, "por_enviar"],
            ["op-3", "router_cliente", "HWTC1234", false, "por_enviar"],
        ]);
        const json = JSON.stringify(o);
        expect(json).not.toContain("Secreta");
        expect(json).not.toContain("admin-cliente");
        expect(faltanClaves(o)).toEqual([]);
    });

    it("saltar guarda el motivo; anotar después lo quita", () => {
        const omitir = { ...anotar("op-4", {}), tipo: "orden.omitir_claves", datos: { motivo: "sin_acceso_al_equipo" } } as OperacionLocal;
        let o = aplicarOperacion(conClaves(), omitir);
        expect(o.clavesEquipo?.omision?.motivo).toBe("sin_acceso_al_equipo");
        o = aplicarOperacion(o, anotar("op-5", { rol: "onu", serie: "ONU1", clave: "x" }));
        expect(o.clavesEquipo?.omision).toBeUndefined();
    });

    it("normaliza la MAC como Argos", () => {
        expect(normalizarMac("a4-5e-60-11-22-33")).toBe("A4:5E:60:11:22:33");
        expect(normalizarMac("A45E.6011.2233")).toBe("A4:5E:60:11:22:33");
        expect(normalizarMac("zz")).toBeNull();
    });
});
