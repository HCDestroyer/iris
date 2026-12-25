import { calcularAvance } from "@iris/ui";
import { describe, expect, it } from "vitest";
import { pestanasNumero } from "./ficha";
import { RUTAS_WHATSAPP, seccionesWhatsapp, type DatosSecuenciaWhatsapp } from "./secuencia";

const listo = <T,>(datos: T) => ({ estado: "listo" as const, datos });
const numero = (extra: Partial<NonNullable<Extract<DatosSecuenciaWhatsapp["numeros"], { estado: "listo" }>>["datos"][number]> = {}) => ({
    id: 1, nombre: "Soporte", activo: true, conexion: "conectado" as const, colaId: 3, horarioId: null, usos: ["soporte"], prestadoPor: undefined, tipoConexion: "api" as const, ...extra,
});

const todoListo = (): DatosSecuenciaWhatsapp => ({
    legales: listo({ completo: true, faltan: [] }),
    meta: listo({ estado: "lista" as const, modo: "propia" as const }),
    numeros: listo([numero()]),
    plantillasAprobadas: listo(4),
    horarios: listo([{ id: 1, activo: true }]),
    colas: listo([{ id: 3, activa: true }]),
});
const por = (s: ReturnType<typeof seccionesWhatsapp>, id: string) => s.find((x) => x.id === id);

describe("Lista para atender por WhatsApp · N de 6", () => {
    it("todo listo, con horario: el horario es recomendado y no cuenta ni listo (6 de 6)", () => {
        const s = seccionesWhatsapp(todoListo());
        expect(s.map((x) => x.id)).toEqual(["legales", "meta", "numero", "plantillas", "horario", "cola", "configurar"]);
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 6, total: 6 });
        expect(por(s, "horario")).toMatchObject({ estado: "listo", opcional: true });
    });

    it("sin horario: «Recomendado» y no cuenta, 6 de 6", () => {
        const s = seccionesWhatsapp({ ...todoListo(), horarios: listo([]) });
        expect(por(s, "horario")).toMatchObject({ estado: "recomendado", href: RUTAS_WHATSAPP.horarios });
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 6, total: 6, primeraPendiente: null });
    });

    it("sin nada: lo primero son los datos legales y cada paso lleva a hacerlo", () => {
        const s = seccionesWhatsapp({
            legales: listo({ completo: false, faltan: ["razonSocial", "pais"] }),
            meta: listo({ estado: "sin_configurar" as const, modo: "sin_configurar" as const }),
            numeros: listo([]),
            plantillasAprobadas: listo(0),
            horarios: listo([]),
            colas: listo([]),
        });
        expect(calcularAvance(s)).toMatchObject({ tipo: "contado", hechas: 0, total: 6, primeraPendiente: { id: "legales", href: RUTAS_WHATSAPP.legales } });
        // Sin horario: «Recomendado», no cuenta para el total pero lleva a crearlo.
        expect(por(s, "horario")).toMatchObject({ estado: "recomendado", href: RUTAS_WHATSAPP.horarios });
        expect(por(s, "legales")?.detalle).toBe("Faltan 2 datos.");
        expect(por(s, "numero")?.href).toBe(RUTAS_WHATSAPP.nuevo);
        expect(s.filter((x) => x.id !== "configurar").every((x) => x.href)).toBe(true);
    });

    it("un número QR sin conectar lleva a su pantalla de conexión, no a credenciales", () => {
        const s = seccionesWhatsapp({ ...todoListo(), numeros: listo([numero({ conexion: "desconectado", tipoConexion: "qr" })]) });
        expect(por(s, "numero")?.href).toBe("/administracion/numeros/1/conectado");
    });

    it("un número sin conectar lleva a su conexión; sin cola, a configurarlo", () => {
        const s = seccionesWhatsapp({ ...todoListo(), numeros: listo([numero({ conexion: "token_invalido", colaId: null })]) });
        expect(por(s, "numero")).toMatchObject({ estado: "falta", href: "/administracion/numeros/1/credenciales" });
        expect(por(s, "configurar")).toMatchObject({ estado: "falta", href: "/administracion/numeros/1/configurar" });
    });

    it("los prestados y los desactivados no cuentan como propios", () => {
        const s = seccionesWhatsapp({ ...todoListo(), numeros: listo([numero({ prestadoPor: { empresaId: 9, nombre: "Otra" } }), numero({ id: 2, activo: false })]) });
        expect(por(s, "numero")?.href).toBe(RUTAS_WHATSAPP.nuevo);
    });

    it("sin permiso, «Sin comprobar»; si una lectura falla, no hay total", () => {
        const sinPermiso = seccionesWhatsapp({ ...todoListo(), meta: null });
        expect(por(sinPermiso, "meta")?.estado).toBe("sin_comprobar");
        const fallo = seccionesWhatsapp({ ...todoListo(), plantillasAprobadas: { estado: "error", error: new Error("500") } });
        expect(calcularAvance(fallo)).toEqual({ tipo: "incompleto", sinLeer: 1 });
    });
});

describe("pestañas de la ficha del número", () => {
    const todos = { credenciales: true, configurar: true, llamadas: true, compartir: true };
    it("API: Conexión, Uso, Llamadas y Compartir; QR sin llamadas y con su conexión", () => {
        expect(pestanasNumero({ id: 1, tipoConexion: "api", activo: true, prestadoPor: undefined }, todos).map((p) => [p.id, p.href])).toEqual([
            ["conexion", "/administracion/numeros/1/credenciales"],
            ["uso", "/administracion/numeros/1/configurar"],
            ["llamadas", "/administracion/numeros/1/llamadas"],
            ["compartir", "/administracion/numeros/1/compartir"],
        ]);
        expect(pestanasNumero({ id: 2, tipoConexion: "qr", activo: true, prestadoPor: undefined }, todos).map((p) => p.id)).toEqual(["conexion", "uso", "compartir"]);
    });

    it("desactivado: solo la conexión; sin permisos, ninguna", () => {
        expect(pestanasNumero({ id: 1, tipoConexion: "api", activo: false, prestadoPor: undefined }, todos).map((p) => p.id)).toEqual(["conexion"]);
        expect(pestanasNumero({ id: 1, tipoConexion: "api", activo: true, prestadoPor: undefined }, { credenciales: false, configurar: false, llamadas: false, compartir: false })).toEqual([]);
    });
    it("sin canales.prestar (un supervisor), sin «Compartir»: prestar el número es solo de administración", () => {
        expect(pestanasNumero({ id: 1, tipoConexion: "api", activo: true, prestadoPor: undefined }, { ...todos, compartir: false }).map((p) => p.id)).toEqual([
            "conexion",
            "uso",
            "llamadas",
        ]);
    });
    it("sin canales.configurar, horario, cola y número configurado quedan como texto (sin enlace)", () => {
        const s = seccionesWhatsapp({ ...todoListo(), horarios: listo([]), colas: listo([]) }, { configura: false });
        for (const id of ["horario", "cola", "configurar"]) {
            const x = s.find((y) => y.id === id);
            expect(x?.href).toBeUndefined();
            expect(x?.alAbrir).toBeUndefined();
        }
        // Los demás siguen llevando a su pantalla.
        expect(s.find((y) => y.id === "plantillas")?.href).toBe(RUTAS_WHATSAPP.plantillas);
        // Con el permiso, sí llevan.
        const con = seccionesWhatsapp({ ...todoListo(), horarios: listo([]), colas: listo([]) });
        expect(con.find((y) => y.id === "cola")?.href).toBe(RUTAS_WHATSAPP.colas);
    });
});
