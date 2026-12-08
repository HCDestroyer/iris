import { calcularAvance } from "@iris/ui";
import { describe, expect, it, vi } from "vitest";
import { extensionesPendientes, RUTA_CONEXION_CENTRALITA, RUTA_TELEFONO_CENTRALITA, rutaExtensionCentralita, seccionesCentralita, type LecturaExtensiones } from "./secuencia";
import type { Centralita, ExtensionCentralita } from "./tipos";

const telefono: Centralita["telefono"] = {
    activo: false, wssPuerto: 8089, wssRuta: "/ws", huellaWss: null, sipDominio: null, prefijoSalida: "", llamadasPorUsuarioDia: 60, llamadasSimultaneas: 10, probadoEn: null,
    restriccionesConfirmadasEn: null, audioIp: "10.20.0.5", audioMotivo: null, audioPuertoMin: 10000, audioPuertoMax: 20000, relevoMaxAsignaciones: 40,
};

const centralita = (extra: Partial<Centralita> = {}): Centralita => ({
    id: 1, nombre: "Oficina", tipo: "issabel", host: "10.20.0.5", puerto: 5039, usuario: "iris_lectura", secretoGuardadoEn: "2026-11-19T10:00:00Z",
    huellaTls: "4f9a", huellaVista: null, modo: "lectura", estado: "conectada", errorCodigo: null, probadaEn: "2026-11-19T10:00:00Z", conectadaEn: "2026-11-19T10:00:00Z",
    desconectadaDesde: null, ultimoEventoEn: null, activa: true, telefono, version: 3, ...extra,
});

const extension = (extra: Partial<ExtensionCentralita> = {}): ExtensionCentralita => ({
    id: 7, extension: "205", usuarioId: 14, usuarioNombre: "Rosa Pop", tipo: "navegador", sipUsuario: "205", sipGuardadoEn: "2026-11-19T10:00:00Z",
    sipProbadoEn: "2026-11-19T10:01:00Z", sipRechazadoEn: null, ...extra,
});

const listas = (datos: ExtensionCentralita[]): LecturaExtensiones => ({ estado: "listo", datos });
const estados = (s: ReturnType<typeof seccionesCentralita>) => Object.fromEntries(s.map((x) => [x.id, x.estado]));
const AHORA = Date.parse("2026-11-19T12:00:00Z");

describe("Centralita lista · N de 5", () => {
    it("sin centralita: los 5 faltan y el primero lleva a conectarla", () => {
        const s = seccionesCentralita(null, null);
        expect(s.map((x) => x.id)).toEqual(["conectar", "probar", "encender", "telefono", "extensiones"]);
        expect(s.every((x) => x.estado === "falta")).toBe(true);
        expect(s[0]?.href).toBe(RUTA_CONEXION_CENTRALITA);
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 0, total: 5 });
    });

    it("todo listo: 5 de 5", () => {
        const c = centralita({ telefono: { ...telefono, activo: true } });
        const s = seccionesCentralita(c, listas([extension()]), {}, AHORA);
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 5, total: 5, primeraPendiente: null });
    });

    it("sin probar ni encender: la prueba y el encendido llevan a la tarjeta de la conexión", () => {
        const ir = vi.fn();
        const s = seccionesCentralita(centralita({ probadaEn: null, activa: false, estado: "desactivada" }), listas([extension()]), { irAConexion: ir }, AHORA);
        expect(estados(s)).toMatchObject({ conectar: "listo", probar: "falta", encender: "falta" });
        expect(s.find((x) => x.id === "encender")?.detalle).toBe("Se enciende después de probarla.");
        s.find((x) => x.id === "probar")?.alAbrir?.();
        expect(ir).toHaveBeenCalledOnce();
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 2, primeraPendiente: { id: "probar" } });
    });

    it("sin `centralita.configurar`, probar, encender y el teléfono son solo texto", () => {
        const s = seccionesCentralita(centralita({ probadaEn: null, activa: false, estado: "desactivada" }), listas([extension()]), { configura: false, irAConexion: () => undefined }, AHORA);
        for (const id of ["conectar", "probar", "encender", "telefono"]) {
            const x = s.find((y) => y.id === id);
            expect(x?.href).toBeUndefined();
            expect(x?.alAbrir).toBeUndefined();
        }
    });

    it("«Conectar» no repite el nombre ni la dirección", () => {
        const s = seccionesCentralita(centralita(), listas([extension()]), {}, AHORA);
        expect(s[0]?.detalle).not.toContain("Oficina");
        expect(s[0]?.detalle).not.toContain("10.20.0.5");
    });

    it("el certificado cambió: la prueba vuelve a faltar y dice por qué", () => {
        const s = seccionesCentralita(centralita({ estado: "error", errorCodigo: "huella_cambiada" }), listas([extension()]), {}, AHORA);
        const probar = s.find((x) => x.id === "probar");
        expect(probar?.estado).toBe("falta");
        expect(probar?.detalle).toContain("El certificado de la centralita cambió");
        expect(probar?.href).toBe(RUTA_CONEXION_CENTRALITA);
    });

    it("encendida pero sin conexión: no está lista", () => {
        const s = seccionesCentralita(centralita({ estado: "desconectada", desconectadaDesde: "2026-11-19T11:50:00Z" }), listas([extension()]), {}, AHORA);
        expect(s.find((x) => x.id === "encender")).toMatchObject({ estado: "falta", detalle: expect.stringContaining("Sin conexión") });
    });

    it("el teléfono dice lo que le falta; si todos contestan en el escritorio, solo se recomienda", () => {
        const c = centralita({ telefono: { ...telefono, huellaWss: "ab" } });
        const t = seccionesCentralita(c, listas([extension()]), {}, AHORA).find((x) => x.id === "telefono");
        expect(t).toMatchObject({ estado: "falta", href: RUTA_TELEFONO_CENTRALITA, detalle: "Confirma que la Issabel está configurada como dice la guía." });
        const s = seccionesCentralita(c, listas([extension({ tipo: "escritorio", sipGuardadoEn: null, sipProbadoEn: null })]), {}, AHORA);
        expect(s.find((x) => x.id === "telefono")?.estado).toBe("recomendado");
        // Lo recomendado no cuenta: 4 de 4.
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 4, total: 4 });
        // Tampoco cuando ya está encendido: sigue siendo 4 de 4.
        const encendido = seccionesCentralita(centralita({ telefono: { ...telefono, activo: true } }), listas([extension({ tipo: "escritorio", sipGuardadoEn: null, sipProbadoEn: null })]), {}, AHORA);
        expect(encendido.find((x) => x.id === "telefono")).toMatchObject({ estado: "listo", opcional: true });
        expect(calcularAvance(encendido)).toMatchObject({ tipo: "contado", hechas: 4, total: 4 });
    });

    it("extensiones: ninguna, una sin contraseña, una rechazada y una sin probar", () => {
        const ir = vi.fn();
        const c = centralita({ telefono: { ...telefono, activo: true } });
        const ninguna = seccionesCentralita(c, listas([]), { irAExtensiones: ir }, AHORA).find((x) => x.id === "extensiones");
        expect(ninguna).toMatchObject({ estado: "falta", detalle: "Nadie tiene extensión todavía." });
        ninguna?.alAbrir?.();
        expect(ir).toHaveBeenCalledOnce();
        const sinClave = seccionesCentralita(c, listas([extension({ sipGuardadoEn: null, sipProbadoEn: null }), extension({ id: 8, sipProbadoEn: null })]), {}, AHORA).find((x) => x.id === "extensiones");
        expect(sinClave).toMatchObject({ estado: "falta", detalle: "Falta la contraseña de la 205 de Rosa Pop (y 1 más).", href: rutaExtensionCentralita(7) });
        const rechazada = extensionesPendientes([extension({ sipRechazadoEn: "2026-11-19T11:00:00Z" })]);
        expect(rechazada).toHaveLength(1);
        const texto = seccionesCentralita(c, listas([extension({ sipRechazadoEn: "2026-11-19T11:00:00Z" })]), {}, AHORA).find((x) => x.id === "extensiones")?.detalle;
        expect(texto).toBe("La centralita no aceptó la contraseña de la 205 de Rosa Pop.");
    });

    it("sin poder leer las extensiones no hay total; sin permiso, «Sin comprobar»", () => {
        const c = centralita({ telefono: { ...telefono, activo: true } });
        const fallo = seccionesCentralita(c, { estado: "error", error: new Error("500") }, {}, AHORA);
        expect(calcularAvance(fallo)).toEqual({ tipo: "incompleto", sinLeer: 1 });
        const sinPermiso = seccionesCentralita(c, null, {}, AHORA);
        expect(sinPermiso.find((x) => x.id === "extensiones")?.estado).toBe("sin_comprobar");
        expect(calcularAvance(sinPermiso)).toMatchObject({ tipo: "contado", hechas: 4, total: 5 });
    });
});
