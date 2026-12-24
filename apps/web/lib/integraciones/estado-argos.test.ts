import { describe, expect, it } from "vitest";
import {
    avisoRelectura,
    textoRetiroPendiente,
    tituloRetiro,
    idsConfirmarRetiro,
    planDelProblema,
    corteEnCurso,
    detalleEtapa,
    huellaLegible,
    porRevisar,
    textoBotonSincronizar,
    textoInforme,
    type EtapaSincronizacion,
    type RelecturaEmpresas,
    type SincronizacionArgos,
} from "./estado-argos";

const etapa = (e: Partial<EtapaSincronizacion> & Pick<EtapaSincronizacion, "recurso" | "estado">): EtapaSincronizacion => ({
    procesados: 0,
    omitidos: 0,
    total: null,
    iniciadaEn: null,
    terminadaEn: null,
    error: null,
    ...e,
});

const sinc = (s: Partial<SincronizacionArgos>): SincronizacionArgos => ({
    id: "x",
    conectorId: 1,
    estado: "en_curso",
    origen: "activacion",
    excluirRetirados: true,
    contratoArgos: "0.8.0",
    iniciadaEn: "2026-11-19T20:00:00Z",
    actualizadaEn: "2026-11-19T20:00:00Z",
    terminadaEn: null,
    informeEstado: "pendiente",
    informadoEn: null,
    informeDetalle: null,
    etapas: [],
    ...s,
});

describe("estado de la conexión con Argos", () => {
    it("nunca inventa un total: sin total dice cuántos lleva", () => {
        expect(detalleEtapa(etapa({ recurso: "clientes", estado: "en_curso", procesados: 1200 }), undefined)).toBe("1,200 clientes leídos hasta ahora");
        expect(detalleEtapa(etapa({ recurso: "empresas", estado: "en_curso", procesados: 1, total: 2 }), undefined)).toBe("1 de 2 empresas");
        expect(detalleEtapa(etapa({ recurso: "servicios", estado: "completa", procesados: 3, omitidos: 1 }), undefined)).toContain("1 sin guardar");
        expect(detalleEtapa(etapa({ recurso: "cuentas_bancarias", estado: "con_errores" }), undefined)).toBe("No se cargó");
    });

    it("los servicios esperan a los clientes", () => {
        const clientes = etapa({ recurso: "clientes", estado: "en_curso" });
        expect(detalleEtapa(etapa({ recurso: "servicios", estado: "pendiente" }), clientes)).toBe("Espera a los clientes");
        expect(detalleEtapa(etapa({ recurso: "zonas", estado: "pendiente" }), undefined)).toBe("Todavía no empieza");
    });

    it("el botón y el informe según el estado", () => {
        expect(textoBotonSincronizar(undefined)).toBe("Sincronizar");
        expect(textoBotonSincronizar(sinc({ estado: "completa" }))).toBe("Sincronizar de nuevo");
        expect(textoBotonSincronizar(sinc({ estado: "con_errores" }))).toBe("Reanudar");
        expect(textoInforme(sinc({ informeEstado: "descartado" }), (f) => f)).toContain("más nuevo");
        expect(textoInforme(sinc({ informeEstado: "pendiente", excluirRetirados: false }), (f) => f)).toContain("no recibe");
        expect(textoInforme(sinc({ informeEstado: "informado", informadoEn: "AYER" }), (f) => f)).toBe("Avance informado a Argos el AYER.");
    });

    it("el corte solo cuenta con una etapa en curso con error", () => {
        const conCorte = sinc({ etapas: [etapa({ recurso: "clientes", estado: "en_curso", error: "Argos no respondió" })] });
        expect(corteEnCurso(conCorte)?.recurso).toBe("clientes");
        expect(corteEnCurso({ ...conCorte, estado: "con_errores" })).toBeUndefined();
    });

    it("cuenta lo que hay por revisar y formatea la huella", () => {
        expect(porRevisar({ webhooksConError: 1, ultimoWebhookErrorEn: null, webhooksRechazados: 2, pendientes: [{ estado: "agotado", cuantos: 3 }] })).toBe(6);
        expect(porRevisar({ webhooksConError: 0, ultimoWebhookErrorEn: null, webhooksRechazados: 0, pendientes: null })).toBe(0);
        expect(huellaLegible("5f2a9c")).toBe("5F:2A:9C");
    });
});

describe("releer empresas (contrato 0.18.0 §2.5)", () => {
    const base: RelecturaEmpresas = {
        conectorId: 1,
        origen: "boton",
        sinRuta: false,
        leidas: 2,
        activas: [10, 11],
        nuevas: [],
        actualizadas: [],
        retiradas: [],
        fueraDeAlcance: [],
        reactivadas: [],
        demo: [],
        listaVacia: false,
        sinActivas: false,
        paginada: false,
        porConfirmar: [],
        retiroPendiente: [],
    };

    it("sin la ruta en Argos dice que sigue con las del enlace", () => {
        expect(avisoRelectura({ ...base, sinRuta: true, activas: [] })).toEqual({
            titulo: "Argos todavía no tiene la lectura de empresas",
            descripcion: "Iris sigue con las empresas que trajo el enlace. No cambió nada.",
        });
    });

    it("sin cambios cuenta las activas", () => {
        expect(avisoRelectura(base)).toEqual({ titulo: "Empresas al día", descripcion: "Sin cambios: 2 empresas activas." });
    });

    it("resume lo que cambió", () => {
        expect(avisoRelectura({ ...base, nuevas: [12], retiradas: [13, 14], demo: [12], activas: [10, 11, 12] })).toEqual({
            titulo: "Empresas releídas",
            descripcion: "1 nueva · 2 retiradas · 1 marcada como demo. Quedan 3 empresas activas.",
        });
    });

    it("con la lista vacía avisa que no retiró ninguna", () => {
        expect(avisoRelectura({ ...base, leidas: 0, activas: [], listaVacia: true, sinActivas: true }).descripcion).toBe(
            "Argos no devolvió empresas; por seguridad Iris no cambió nada.",
        );
    });

    it("sin ninguna activa no retira ni cambia la conexión", () => {
        expect(avisoRelectura({ ...base, activas: [], sinActivas: true })).toEqual({
            titulo: "Argos no trajo empresas activas",
            descripcion: "Por seguridad Iris no retiró ninguna ni cambió la conexión.",
        });
    });

    it("con una lectura paginada no retira", () => {
        expect(avisoRelectura({ ...base, paginada: true }).titulo).toBe("Lectura incompleta");
    });

    it("pide confirmar lo que retiraría", () => {
        const r = avisoRelectura({ ...base, porConfirmar: [{ id: 13, nombre: "Cable Sur", motivo: "inactiva_en_argos" }, { id: 14, nombre: "Cable Este", motivo: "fuera_de_alcance" }] });
        expect(r).toEqual({ titulo: "Confirma el retiro", descripcion: "2 empresas saldrían de la conexión: Iris no saca ninguna sin que lo confirmes." });
    });

    it("cuenta aparte las manuales que solo salieron de la conexión", () => {
        expect(avisoRelectura({ ...base, retiradas: [13], fueraDeAlcance: [13, 14] }).descripcion).toBe("1 retirada · 1 fuera de la conexión. Quedan 2 empresas activas.");
    });

    it("confirma con los ids que se mostraron y lee el plan nuevo de plan_cambiado", () => {
        expect(idsConfirmarRetiro([{ id: 1, nombre: "A", motivo: "fuera_de_alcance" }, { id: 4, nombre: "B", motivo: "inactiva_en_argos" }])).toBe("1,4");
        const problema = {
            type: "urn:iris:problema:plan_cambiado",
            title: "Conflicto",
            status: 409,
            porConfirmar: [{ id: 2, nombre: "Cable Sur", motivo: "fuera_de_alcance" }, { id: "x", nombre: "Mala", motivo: "fuera_de_alcance" }, { id: 3, nombre: "Otra", motivo: "borrada" }],
        };
        expect(planDelProblema(problema)).toEqual([{ id: 2, nombre: "Cable Sur", motivo: "fuera_de_alcance" }]);
        expect(planDelProblema(null)).toEqual([]);
        expect(planDelProblema({ porConfirmar: "1,2" })).toEqual([]);
    });

    it("título del modal de retiro y aviso del pendiente", () => {
        expect(tituloRetiro(1)).toBe("¿Retirar 1 empresa?");
        expect(tituloRetiro(3)).toBe("¿Retirar 3 empresas?");
        expect(textoRetiroPendiente(1)).toContain("1 empresa");
        expect(textoRetiroPendiente(1)).toContain("no la saca ni la retira sola");
        expect(textoRetiroPendiente(2)).toContain("2 empresas");
    });
});
