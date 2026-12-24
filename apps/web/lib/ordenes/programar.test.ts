import { describe, expect, it } from "vitest";
import type { Permiso } from "@/lib/menu";
import {
    advertenciaHora,
    avisoProgramar,
    entradaAsignar,
    entradaProgramar,
    esquemaProgramar,
    franjasLibres,
    modoProgramar,
    opcionesTecnicos,
    puedeProgramarVisita,
    puedeQuitarTecnico,
    textoAccionProgramar,
    textoContadorSituacion,
    tecnicosDeEmpresa,
    textoLibre,
    valoresProgramar,
    type Asignable,
    type Programable,
    type ValoresProgramar,
} from "./programar";

/** Día y hora de Guatemala (UTC−6) → ISO UTC. */
const utc = (dia: string, hora: string) => new Date(Date.parse(`${dia}T${hora}:00Z`) + 6 * 3_600_000).toISOString().replace(".000Z", "Z");

const con =
    (...permisos: Permiso[]) =>
    (p: readonly Permiso[]) =>
        p.every((x) => permisos.includes(x));

const orden = (p: Partial<Programable> = {}): Programable => ({
    id: 12,
    numero: "OT-000012",
    tipo: "visita",
    estado: "pendiente",
    version: 3,
    tecnicoId: null,
    zonaId: 4,
    direccion: "Zona 10",
    inicio: null,
    fin: null,
    ventanaInicio: null,
    ventanaFin: null,
    ...p,
});

const base: ValoresProgramar = { ordenId: "12", fecha: "2026-10-28", tecnicoId: "7", hora: "10:00", ventanaDesde: "", ventanaHasta: "", motivo: "", sinFecha: false };

const asignable = (p: Partial<Asignable>): Asignable =>
    ({ usuarioId: 1, tecnicoId: 1, nombre: "Ana", disponible: true, motivo: null, minutosLibres: 180, libres: [], cuadrillaId: null, ...p }) as Asignable;

describe("programar visita: un solo acto", () => {
    it("pendiente se programa; con cita (o fallida) se reprograma; en sitio y finales, nada", () => {
        expect(modoProgramar("pendiente")).toBe("programar");
        for (const e of ["programada", "en_camino", "pausada", "fallida"] as const) expect(modoProgramar(e)).toBe("reprogramar");
        for (const e of ["en_sitio", "cerrada", "cancelada"] as const) expect(modoProgramar(e)).toBeNull();
        expect(textoAccionProgramar("pendiente")).toBe("Programar visita");
        expect(textoAccionProgramar("programada")).toBe("Reprogramar");
    });

    it("permisos: con programar o, en una pendiente, solo con asignar; quitar el técnico pide asignar", () => {
        expect(puedeProgramarVisita("pendiente", con("ordenes.programar"))).toBe(true);
        expect(puedeProgramarVisita("pendiente", con("ordenes.asignar"))).toBe(true);
        expect(puedeProgramarVisita("programada", con("ordenes.asignar"))).toBe(false);
        expect(puedeProgramarVisita("programada", con("ordenes.reprogramar"))).toBe(true);
        expect(puedeProgramarVisita("en_sitio", con("ordenes.programar", "ordenes.reprogramar"))).toBe(false);
        expect(puedeQuitarTecnico({ estado: "programada", tecnicoId: 7 }, con("ordenes.asignar"))).toBe(true);
        expect(puedeQuitarTecnico({ estado: "programada", tecnicoId: null }, con("ordenes.asignar"))).toBe(false);
        expect(puedeQuitarTecnico({ estado: "pausada", tecnicoId: 7 }, con("ordenes.asignar"))).toBe(false);
    });

    it("técnicos: los disponibles primero con lo libre; los demás al final con su motivo", () => {
        const o = opcionesTecnicos([
            asignable({ usuarioId: 1, nombre: "Luis", disponible: false, motivo: "ausente", minutosLibres: 0 }),
            asignable({ usuarioId: 2, nombre: "Ana", minutosLibres: 180 }),
            asignable({ usuarioId: 3, nombre: "Rosa", minutosLibres: 150 }),
        ]);
        expect(o.map((x) => x.texto)).toEqual(["Ana · libre 3 h", "Rosa · libre 2 h 30 min", "Luis · Está ausente ese día"]);
        expect(textoLibre(45)).toBe("libre 45 min");
    });

    it("franjas: cada 30 min dentro de los huecos libres, con la duración de la visita", () => {
        const libres = [
            { inicio: utc("2026-10-28", "13:00"), fin: utc("2026-10-28", "15:00") },
            { inicio: utc("2026-10-28", "08:10"), fin: utc("2026-10-28", "10:00") },
        ];
        expect(franjasLibres(libres, "2026-10-28", 60)).toEqual(["08:15", "08:45", "13:00", "13:30", "14:00"]);
        expect(franjasLibres([], "2026-10-28", 60)).toEqual([]);
    });

    it("«Otra hora» fuera de sus tramos libres: advierte con los tramos (no bloquea)", () => {
        const ana = asignable({
            nombre: "Ana",
            libres: [
                { inicio: utc("2026-10-28", "07:00"), fin: utc("2026-10-28", "08:00") },
                { inicio: utc("2026-10-28", "09:00"), fin: utc("2026-10-28", "14:00") },
            ],
        });
        expect(advertenciaHora(ana, "2026-10-28", "10:00", 60)).toBeNull();
        expect(advertenciaHora(ana, "2026-10-28", "13:30", 60)).toBe("Esa hora no está libre para Ana (60 min). Libre: 07:00–08:00 y 09:00–14:00.");
        expect(advertenciaHora({ ...ana, libres: [] }, "2026-10-28", "10:00", 60)).toBe("Ana no tiene tiempo libre ese día.");
        // No disponible (lo dice su motivo) o sin hora: nada.
        expect(advertenciaHora({ ...ana, disponible: false }, "2026-10-28", "13:30", 60)).toBeNull();
        expect(advertenciaHora(ana, "2026-10-28", "", 60)).toBeNull();
    });

    it("valida como la API: técnico, día y hora; ventana con las dos horas y la visita dentro", () => {
        const e = esquemaProgramar({ modo: "programar", duracion: null });
        const errores = (v: Partial<ValoresProgramar>) => {
            const r = e.safeParse({ ...base, ...v });
            return r.success ? {} : Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message]));
        };
        expect(errores({ tecnicoId: "" }).tecnicoId).toBe("Elige el técnico");
        expect(errores({ ordenId: "" }).ordenId).toBe("Elige la orden");
        expect(errores({ fecha: "" }).fecha).toBe("Elige el día");
        expect(errores({ hora: "" }).hora).toBe("Elige la hora");
        expect(errores({ ventanaDesde: "09:00" }).ventanaHasta).toBe("La ventana lleva las dos horas");
        expect(errores({ ventanaDesde: "11:00", ventanaHasta: "12:00" }).hora).toMatch(/dentro de la ventana/);
        expect(errores({ ventanaDesde: "12:00", ventanaHasta: "11:00" }).ventanaHasta).toMatch(/posterior/);
        // Sin fecha: solo pide la orden y el técnico.
        expect(errores({ sinFecha: true, fecha: "", hora: "" })).toEqual({});
    });

    it("programar: sin fin (lo pone la API) y sin cuadrilla; con ventana, sus dos instantes", () => {
        const d = esquemaProgramar({ modo: "programar", duracion: null }).parse({ ...base, ventanaDesde: "09:00", ventanaHasta: "12:00" });
        expect(d).toEqual({
            accion: "programar",
            ordenId: 12,
            tecnicoId: 7,
            inicio: utc("2026-10-28", "10:00"),
            ventanaInicio: utc("2026-10-28", "09:00"),
            ventanaFin: utc("2026-10-28", "12:00"),
        });
        if (d.accion === "asignar") throw new Error("esperaba programar");
        const cuerpo = entradaProgramar(d, 3);
        expect(cuerpo).toEqual({ version: 3, tecnicoId: 7, inicio: utc("2026-10-28", "10:00"), ventanaInicio: utc("2026-10-28", "09:00"), ventanaFin: utc("2026-10-28", "12:00") });
        expect("cuadrillaId" in cuerpo).toBe(false);
    });

    it("reprogramar: exige motivo y conserva la duración de la cita", () => {
        const e = esquemaProgramar({ modo: "reprogramar", duracion: 90 });
        expect(e.safeParse(base).success).toBe(false);
        const d = e.parse({ ...base, motivo: " Lluvia " });
        expect(d).toMatchObject({ accion: "reprogramar", fin: utc("2026-10-28", "11:30"), motivo: "Lluvia" });
    });

    it("«Dejar para el técnico, sin fecha todavía» solo asigna, sin cuadrilla", () => {
        const d = esquemaProgramar({ modo: "programar", duracion: null }).parse({ ...base, sinFecha: true, fecha: "", hora: "" });
        expect(d).toEqual({ accion: "asignar", ordenId: 12, tecnicoId: 7 });
        expect(entradaAsignar(3, 7)).toEqual({ version: 3, tecnicoId: 7 });
        expect(entradaAsignar(3)).toEqual({ version: 3 });
    });

    it("valores iniciales: del destino (arrastre, día del mes, técnico del mapa) o de la cita actual", () => {
        expect(valoresProgramar(null, { dia: "2026-11-05" }, "2026-10-28")).toMatchObject({ ordenId: "", fecha: "2026-11-05", tecnicoId: "", hora: "" });
        expect(valoresProgramar(orden(), { tecnicoId: 9, dia: "2026-10-29", minutos: 630 }, "2026-10-28")).toMatchObject({ ordenId: "12", tecnicoId: "9", fecha: "2026-10-29", hora: "10:30" });
        const conCita = orden({ estado: "programada", tecnicoId: 7, inicio: utc("2026-10-30", "15:00"), fin: utc("2026-10-30", "16:00"), ventanaInicio: utc("2026-10-30", "14:00"), ventanaFin: utc("2026-10-30", "17:00") });
        expect(valoresProgramar(conCita, undefined, "2026-10-28")).toMatchObject({ fecha: "2026-10-30", hora: "15:00", tecnicoId: "7", ventanaDesde: "14:00", ventanaHasta: "17:00", sinFecha: false });
        // Soltar una pendiente en el nombre del técnico: «sin fecha»; una con cita, a la misma hora.
        expect(valoresProgramar(orden(), { tecnicoId: 9, sinFecha: true }, "2026-10-28").sinFecha).toBe(true);
        expect(valoresProgramar(conCita, { tecnicoId: 9, sinFecha: true }, "2026-10-28")).toMatchObject({ sinFecha: false, hora: "15:00", tecnicoId: "9" });
    });

    it("el aviso es el mismo en todas partes", () => {
        const o = { numero: "OT-000012", programadaInicio: utc("2026-10-26", "10:00") };
        expect(avisoProgramar("programar", o, "Ana López")).toBe("Orden OT-000012 programada: Ana López, lun 26/10 10:00");
        expect(avisoProgramar("reprogramar", o, "Ana López")).toBe("Orden OT-000012 reprogramada: Ana López, lun 26/10 10:00");
        expect(avisoProgramar("asignar", { numero: "OT-000012", programadaInicio: null }, "Ana López")).toBe("Orden OT-000012 asignada: Ana López, sin fecha");
        expect(avisoProgramar("quitar", o, undefined)).toBe("Orden OT-000012 sin técnico");
    });

    it("lista de respaldo: solo los técnicos que operan en la empresa de la orden", () => {
        const tecnicos = [
            { id: 1, empresas: [10] },
            { id: 2, empresas: [20] },
            { id: 3, empresas: null },
        ];
        expect(tecnicosDeEmpresa(tecnicos, 10).map((t) => t.id)).toEqual([1]);
        expect(tecnicosDeEmpresa(tecnicos, null).map((t) => t.id)).toEqual([1, 2, 3]);
    });

    it("contadores con sus nombres de siempre", () => {
        expect(textoContadorSituacion("sin_tecnico", 3, false)).toBe("3 sin técnico");
        expect(textoContadorSituacion("asignada_sin_fecha", 1, false)).toBe("1 asignada sin fecha");
        expect(textoContadorSituacion("asignada_sin_fecha", 100, true)).toBe("100 o más asignadas sin fecha");
    });
});
