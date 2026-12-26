import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Schema } from "@iris/contratos";
import { describe, expect, it } from "vitest";
import { ErrorApi } from "../api/errores";
import { consultaExterna } from "../tickets/filtros";
import { entradaCrearTicket } from "../tickets/esquemas";
import {
    type FichaDirectorio,
    anotarEnlace,
    claveExterno,
    contactoConServidor,
    contactoPropio,
    copiaVencida,
    directorioVisible,
    enOtraEmpresa,
    enlaceDeOtraEmpresa,
    enlaceHistorialExterno,
    enlaceNuevoTicket,
    errorExterno,
    externoDeParametros,
    lugarDe,
    MemoriaFichas,
    MemoriaRefresco,
    motivoNoFusionar,
    nombreClienteTicket,
    nombresServidores,
    pedidoDeParametros,
    personasDistintas,
    porConfirmar,
    reducirBusqueda,
    refDeFila,
    respuestaRecortada,
    textoFallo,
    textoServicios,
    ticketTrasRefresco,
    type ClienteDirectorio,
    type ClienteExterno,
    type EstadoBusqueda,
    type ResultadoDirectorio,
    type ServidorConsultado,
} from "./directorio";

const SUR = "0193f5a2-7c41-7b9e-9d3a-5e2f1c8b4a17";
const ESTE = "0193f5a3-4e08-7f61-a2c9-3d6b8e1f0a95";

const fila = (servidorUid: string, empresa: number, clienteId: number, nombre: string): ClienteDirectorio => ({
    servidorId: servidorUid === SUR ? 2 : 3,
    servidorUid,
    servidorNombre: "S",
    empresa: { id: empresa, nombre: `Empresa ${empresa}` },
    clienteId,
    codigo: `C-${clienteId}`,
    nombre,
    tipo: "persona",
    estadoGeneral: "activo",
    serviciosTotal: 1,
    serviciosTotalCliente: 1,
    zona: null,
    municipio: null,
    telefonoFinal: null,
    coincidencia: "nombre",
    grupo: null,
    grupoTipo: null,
});
const servidor = (uid: string, estado: ServidorConsultado["estado"] = "ok", resultados = 0): ServidorConsultado => ({
    id: uid === SUR ? 2 : 3,
    servidorUid: uid,
    nombre: uid === SUR ? "Servidor Sur" : "Servidor Este",
    estado,
    motivo: estado === "ok" ? null : "timeout",
    resultados: estado === "ok" ? resultados : null,
    truncado: false,
});
const listo = (e: EstadoBusqueda | null) => {
    if (e?.fase !== "listo") throw new Error("no está lista");
    return e;
};

describe("identidad del cliente externo", () => {
    it("el mismo número en dos servidores, o en dos empresas del mismo servidor, son claves distintas", () => {
        const claves = [fila(SUR, 1, 877, "a"), fila(ESTE, 1, 877, "b"), fila(SUR, 2, 877, "c")].map((c) => claveExterno(refDeFila(c)));
        expect(new Set(claves).size).toBe(3);
        expect(claveExterno({ servidorUid: SUR.toUpperCase(), empresaId: 1, clienteId: 877 })).toBe(claves[0]);
    });

    it("el mismo cliente en dos empresas de su servidor cuenta una vez; en otro servidor es otra persona", () => {
        const a = fila(SUR, 1, 877, "a");
        const todas = [a, fila(SUR, 2, 877, "a"), fila(ESTE, 2, 877, "b"), fila(SUR, 1, 5, "c")];
        expect(personasDistintas(todas)).toBe(3);
        expect(todas.map((x) => enOtraEmpresa(x, todas))).toEqual([true, true, false, false]);
        expect(enOtraEmpresa(a, [a])).toBe(false);
    });

    it("la bandeja solo acepta el trío completo en la URL", () => {
        const r = { servidorUid: SUR, empresaId: 1, clienteId: 877 };
        expect(externoDeParametros(new URL(enlaceHistorialExterno(r), "http://x").searchParams)).toEqual(r);
        for (const q of [`clienteExternoId=877`, `servidorUid=${SUR}&clienteExternoId=877`, `servidorUid=no&clienteExternoEmpresaId=1&clienteExternoId=877`, `servidorUid=${SUR}&clienteExternoEmpresaId=1&clienteExternoId=8e2`]) {
            expect(externoDeParametros(new URLSearchParams(q))).toBeNull();
        }
        expect(consultaExterna(r)).toEqual({ servidorUid: SUR, clienteExternoEmpresaId: 1, clienteExternoId: 877 });
    });

    it("al crear, van solo los ids del externo: ni clienteId, ni servicioId, ni contacto", () => {
        const externo = { servidorUid: SUR, empresaId: 1, clienteId: 877, servicioId: 8771 };
        const cuerpo = entradaCrearTicket(
            { asunto: "Sin internet", prioridad: "media", categoriaId: undefined, descripcion: undefined, clienteId: 877, servicioId: 5, contacto: { nombre: "Otro", telefono: undefined, correo: undefined } },
            externo,
        );
        expect(cuerpo).toEqual({ asunto: "Sin internet", prioridad: "media", clienteExterno: externo });
    });
});

describe("búsqueda en otros servidores", () => {
    const primera: ResultadoDirectorio = { data: [fila(SUR, 1, 877, "Juan")], servidores: [servidor(SUR, "ok", 1), servidor(ESTE, "sin_respuesta")], completa: false };

    it("una respuesta atrasada (de otra búsqueda o ya limpiada) se descarta", () => {
        const e = reducirBusqueda(null, { tipo: "iniciar", n: 2, q: "ana" });
        expect(reducirBusqueda(e, { tipo: "llego", n: 1, r: primera })).toBe(e);
        expect(reducirBusqueda(e, { tipo: "fallo", n: 1, error: new Error("x") })).toBe(e);
        expect(reducirBusqueda(null, { tipo: "llego", n: 2, r: primera })).toBeNull();
        expect(reducirBusqueda(e, { tipo: "limpiar" })).toBeNull();
    });

    it("agrupa por servidor y el reintento cambia solo al que falló", () => {
        let e = reducirBusqueda(null, { tipo: "iniciar", n: 1, q: "juan" });
        e = reducirBusqueda(e, { tipo: "llego", n: 1, r: primera });
        const sur = listo(e).grupos[0];
        expect(sur?.clientes).toHaveLength(1);
        e = reducirBusqueda(e, { tipo: "reintentar", n: 1, servidorUid: ESTE });
        expect(listo(e).grupos.map((g) => g.reintentando)).toEqual([false, true]);
        // La respuesta trae de más una fila de otro servidor: no se mezcla.
        e = reducirBusqueda(e, { tipo: "reintento_llego", n: 1, servidorUid: ESTE, r: { data: [fila(ESTE, 1, 877, "Juana"), fila(SUR, 9, 1, "Intruso")], servidores: [servidor(ESTE, "ok", 1)], completa: true } });
        expect(listo(e).grupos[0]).toBe(sur);
        expect(listo(e).grupos[1]).toMatchObject({ reintentando: false, confirmado: true });
        expect(listo(e).grupos[1]?.clientes.map((c) => c.nombre)).toEqual(["Juana"]);
    });

    it("sin `completa` no confirma ausencias, aunque el servidor diga ok", () => {
        const e = listo(reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: { data: [], servidores: [servidor(SUR), servidor(ESTE, "sin_respuesta")], completa: false } }));
        expect(e.grupos.map((g) => g.confirmado)).toEqual([false, false]);
        expect(e.grupos.map((g) => g.incompleto)).toEqual([false, false]);
        const ilegible = listo(reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: { data: null, servidores: [servidor(SUR)], completa: false } }));
        expect(ilegible).toMatchObject({ grupos: [{ confirmado: false, incompleto: true }] });
        const completa = listo(reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: { data: [], servidores: [servidor(SUR)], completa: true } }));
        expect(completa.grupos[0]?.confirmado).toBe(true);
    });

    it("un reintento con filas pero sin `completa` queda incompleto; otro completo lo arregla", () => {
        const respuesta = (completa: boolean): ResultadoDirectorio => ({ data: [fila(ESTE, 1, 5, "Juana")], servidores: [servidor(ESTE, "ok", 1)], completa });
        let e = reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: primera });
        e = reducirBusqueda(e, { tipo: "reintento_llego", n: 1, servidorUid: ESTE, r: respuesta(false) });
        expect(listo(e).grupos.map((g) => g.incompleto)).toEqual([false, true]);
        expect(listo(e).grupos[1]?.clientes).toHaveLength(1);
        e = reducirBusqueda(e, { tipo: "reintento_llego", n: 1, servidorUid: ESTE, r: respuesta(true) });
        expect(listo(e).grupos.some((g) => g.incompleto)).toBe(false);
    });

    it("lo que llegó junto a un servidor caído queda por confirmar; el confirmado, nunca", () => {
        let e = reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: primera });
        // Con uno sin responder, primero toca reintentarlo.
        expect(porConfirmar(listo(e).grupos)).toEqual([]);
        e = reducirBusqueda(e, { tipo: "reintento_llego", n: 1, servidorUid: ESTE, r: { data: [], servidores: [servidor(ESTE)], completa: true } });
        expect(porConfirmar(listo(e).grupos).map((g) => g.servidor.nombre)).toEqual(["Servidor Sur"]);
        e = reducirBusqueda({ n: 2, q: "x", fase: "buscando" }, { tipo: "llego", n: 2, r: { ...primera, servidores: [servidor(SUR, "ok", 1), servidor(ESTE)], completa: true } });
        expect(porConfirmar(listo(e).grupos)).toEqual([]);
    });

    it("el reintento que falla conserva lo demás y deja decir el error", () => {
        let e = reducirBusqueda({ n: 1, q: "x", fase: "buscando" }, { tipo: "llego", n: 1, r: primera });
        const error = new Error("x");
        e = reducirBusqueda(reducirBusqueda(e, { tipo: "reintentar", n: 1, servidorUid: ESTE }), { tipo: "reintento_fallo", n: 1, servidorUid: ESTE, error });
        expect(listo(e).grupos[1]).toMatchObject({ reintentando: false, error, servidor: { estado: "sin_respuesta" } });
        expect(listo(e).grupos[0]?.clientes).toHaveLength(1);
    });
});

describe("textos y errores", () => {
    it("oculta la opción solo si la instalación no la tiene", () => {
        const d = (motivo: Schema<"DisponibilidadDirectorio">["motivo"]) => directorioVisible({ disponible: motivo === null, motivo, detalle: null, servidores: [] });
        expect((["sin_conector", "contrato", "capacidad_apagada"] as const).map(d)).toEqual([false, false, false]);
        expect(([null, "sin_vinculo", "sin_alcance", "argos_no_disponible"] as const).map(d)).toEqual([true, true, true, true]);
    });

    it("servidores, lugar y fallos en palabras", () => {
        expect(nombresServidores(["Sur"])).toBe("Sur");
        expect(nombresServidores(["Sur", "Este"])).toBe("Sur o Este");
        expect(nombresServidores(["A", "B", "C", "D"], "y")).toBe("A, B y 2 más");
        expect(lugarDe({ municipio: "Escuintla", zona: "4" })).toBe("Escuintla");
        expect(lugarDe({ municipio: null, zona: "Centro" })).toBe("Zona: Centro");
        expect(textoFallo({ estado: "sin_respuesta", motivo: "timeout" })).toBe("No respondió");
        expect(textoFallo({ estado: "sin_acceso", motivo: "credencial_revocada" })).toBe("Ya no deja consultarlo");
    });

    it("429 espera lo que diga Retry-After; 404 es del cliente y no se reintenta; 502 sí", () => {
        const e = (estado: number, codigo: string, reintentarEn?: number) => errorExterno(new ErrorApi({ estado, codigo, titulo: "t", detalle: "d", reintentarEn }));
        expect(e(429, "limite_busquedas", 20)).toMatchObject({ espera: 20, reintentable: true });
        expect(e(429, "limite_busquedas").espera).toBe(30);
        for (const c of ["cliente_externo_no_encontrado", "cliente_externo_fuera_de_empresa"]) expect(e(404, c)).toMatchObject({ enCliente: true, reintentable: false, detalle: "d" });
        expect(e(409, "argos_sin_vinculo")).toMatchObject({ sinVinculo: true, reintentable: false });
        expect(e(502, "argos_no_disponible")).toMatchObject({ reintentable: true, enCliente: false, sinNivel: false });
        expect(e(403, "directorio_nivel_no_permitido")).toMatchObject({ sinNivel: true, reintentable: false });
    });
});

describe("ticket de un cliente externo", () => {
    const AHORA = Date.parse("2026-12-26T16:00:00Z");
    const copia: ClienteExterno = {
        servidorUid: SUR,
        servidorNombre: "Servidor Sur",
        empresaId: 1,
        empresaNombre: "Fibra Sur",
        clienteId: 877,
        codigo: "CL-0877",
        nombre: "Juan",
        tipo: "persona",
        zona: null,
        municipio: null,
        telefono: "5512 3321",
        correo: null,
        soloAtencion: true,
        leidoEn: "2026-12-26T15:40:00Z",
        anonimizado: false,
    };
    const contacto = { nombre: "Juan", telefono: "5512 3321", correo: null, verificado: true };

    it("solo se pide refrescar con la copia vencida y sin borrar", () => {
        expect(copiaVencida(copia, AHORA)).toBe(true);
        expect(copiaVencida({ ...copia, leidoEn: "2026-12-26T15:50:00Z" }, AHORA)).toBe(false);
        expect(copiaVencida({ ...copia, anonimizado: true }, AHORA)).toBe(false);
    });

    it("un rechazo por permiso no se repite en ningún ticket de ese servidor; un fallo, en ese ticket", () => {
        const m = new MemoriaRefresco();
        m.anotar("1:10", copia, 50, { resultado: "sin_permiso", detalle: "Vincula" }, AHORA);
        expect(m.vigente("1:10", copia, 51, AHORA)?.detalle).toBe("Vincula");
        expect(m.vigente("2:10", copia, 50, AHORA)).toBeNull();
        expect(m.vigente("1:10", { ...copia, servidorUid: ESTE }, 50, AHORA)).toBeNull();
        expect(m.vigente("1:10", copia, 50, AHORA + 16 * 60_000)).toBeNull();
        m.anotar("1:10", copia, 50, { resultado: "actualizado", detalle: null }, AHORA);
        expect(m.vigente("1:10", copia, 51, AHORA)).toBeNull();
        m.anotar("1:10", copia, 50, { resultado: "no_disponible", detalle: null }, AHORA);
        expect(m.vigente("1:10", copia, 50, AHORA + 60_000)).not.toBeNull();
        expect(m.vigente("1:10", copia, 51, AHORA)).toBeNull();
        // Ya no está en esa empresa: vale para todos sus tickets, no para otro cliente, y dura lo de una copia.
        m.anotar("1:10", copia, 50, { resultado: "fuera_de_empresa", detalle: "Ya no está" }, AHORA);
        expect(m.vigente("1:10", copia, 51, AHORA + 14 * 60_000)?.detalle).toBe("Ya no está");
        expect(m.vigente("1:10", { ...copia, clienteId: 5 }, 50, AHORA)).toBeNull();
        expect(m.vigente("1:10", copia, 51, AHORA + 16 * 60_000)).toBeNull();
    });

    it("el contacto dice de qué servidor es y separa lo escrito a mano", () => {
        expect(contactoConServidor({ soloAtencion: true, clienteExterno: copia, contacto })).toBe("Juan (Servidor Sur)");
        expect(contactoConServidor({ contacto })).toBe("Juan");
        // Quien llamó no es el cliente: manda el nombre de la ficha.
        expect(contactoConServidor({ soloAtencion: true, clienteExterno: copia, contacto: { ...contacto, nombre: "Vecina" } })).toBe("Juan (Servidor Sur)");
        expect(nombreClienteTicket({ soloAtencion: true, clienteExterno: { ...copia, nombre: null }, contacto: { ...contacto, nombre: "Vecina" } })).toBe("Vecina");
        expect(contactoConServidor({ soloAtencion: true, clienteExterno: { ...copia, nombre: null, anonimizado: true }, contacto: { ...contacto, nombre: null } })).toBe("Cliente de Servidor Sur");
        expect(contactoPropio({ clienteExterno: copia, contacto })).toBeNull();
        expect(contactoPropio({ clienteExterno: { ...copia, telefono: null }, contacto: { ...contacto, telefono: "", correo: "" } })).toBeNull();
        expect([{ soloAtencion: true }, { soloAtencion: true, clienteExterno: copia }, {}].map(respuestaRecortada)).toEqual([true, false, false]);
        expect(contactoPropio({ clienteExterno: copia, contacto: { ...contacto, telefono: "4444 5555" } })).toMatchObject({ nombre: null, telefono: "4444 5555" });
    });

    it("un ticket externo solo se fusiona con otro del mismo cliente", () => {
        const externo = { soloAtencion: true, clienteExterno: copia };
        expect(motivoNoFusionar(externo, { clienteId: 877 })).toContain("otro servidor Argos");
        expect(motivoNoFusionar(externo, { clienteId: null })).toContain("otro servidor Argos");
        expect(motivoNoFusionar(externo, { ...externo, clienteId: null, clienteExterno: { ...copia, empresaId: 2 } })).toContain("otro cliente");
        expect(motivoNoFusionar(externo, { ...externo, clienteId: null })).toBeNull();
        expect(motivoNoFusionar({}, { clienteId: 1 })).toBeNull();
    });

    it("un refresco viejo no pisa una acción más nueva", () => {
        const t = (version: number, asunto: string, x: ClienteExterno) => ({ id: 1, version, asunto, clienteExterno: x }) as Partial<Schema<"Ticket">> as Schema<"Ticket">;
        const nueva = { ...copia, telefono: "1" };
        expect(ticketTrasRefresco(t(3, "resuelto", copia), t(2, "viejo", nueva))).toMatchObject({ version: 3, asunto: "resuelto", clienteExterno: { telefono: "1" } });
        expect(ticketTrasRefresco(t(3, "a", copia), t(4, "b", nueva))).toMatchObject({ version: 4, asunto: "b" });
    });
});

describe("de «Directorio» a «Nuevo ticket»", () => {
    const r = { servidorUid: SUR, empresaId: 1, clienteId: 877 };
    const leer = (url: string) => pedidoDeParametros(new URL(url, "http://x").searchParams);

    it("la URL lleva solo ids, y se lee entera o no vale", () => {
        expect(enlaceNuevoTicket(r, 8771)).toBe(`/tickets/nuevo?servidorUid=${SUR}&empresaId=1&clienteId=877&servicioId=8771`);
        expect(leer(enlaceNuevoTicket(r, 8771))).toEqual({ tipo: "cliente", ref: r, servicioId: 8771 });
        expect(leer(enlaceNuevoTicket(r, null))).toEqual({ tipo: "cliente", ref: r, servicioId: null });
        // Sin servidor no se habla de un cliente externo (p. ej. `?llamada=`).
        expect(leer("/tickets/nuevo?llamada=x&clienteId=877")).toBeNull();
        for (const q of [`servidorUid=no&empresaId=1&clienteId=877`, `servidorUid=${SUR}&clienteId=877`, `servidorUid=${SUR}&empresaId=0&clienteId=877`, `servidorUid=${SUR}&empresaId=1&clienteId=877&servicioId=x`]) {
            expect(leer(`/tickets/nuevo?${q}`), q).toEqual({ tipo: "invalido" });
        }
    });

    it("el enlace vale para la empresa con la que se eligió; una URL abierta de cero la decide la API", () => {
        anotarEnlace(r, 10);
        expect(enlaceDeOtraEmpresa(r, 10)).toBe(false);
        expect(enlaceDeOtraEmpresa(r, 20)).toBe(true);
        expect(enlaceDeOtraEmpresa({ ...r, clienteId: 1 }, 20)).toBe(false);
    });

    it("servicios de esa empresa y el total solo si es distinto", () => {
        const c = { estadoGeneral: "activo", serviciosTotal: 1, serviciosTotalCliente: 1 } as const;
        expect(textoServicios(c)).toBe("1 servicio");
        expect(textoServicios({ ...c, serviciosTotalCliente: 3 })).toBe("1 servicio · 3 en total");
        expect(textoServicios({ estadoGeneral: "sin_servicios", serviciosTotal: 0, serviciosTotalCliente: 0 })).toBe("Sin servicios vigentes");
    });

    it("una ficha leída se reutiliza 5 minutos y después no queda en memoria", () => {
        const ficha = (clienteId: number) => ({ servidorUid: r.servidorUid, empresa: { id: r.empresaId, nombre: "Sur" }, clienteId }) as unknown as FichaDirectorio;
        const m = new MemoriaFichas();
        m.guardar(ficha(877), 0);
        expect(m.obtener({ ...r, clienteId: 877 }, 299_999)?.clienteId).toBe(877);
        expect(m.obtener({ ...r, clienteId: 5 }, 299_999)).toBeNull();
        // Al pedirla vencida se borra.
        expect([m.obtener({ ...r, clienteId: 877 }, 300_000), m.cuantas]).toEqual([null, 0]);
        // Al guardar otra, se barren las vencidas.
        m.guardar(ficha(877), 0);
        m.guardar(ficha(5), 300_000);
        expect(m.cuantas).toBe(1);
        m.vaciar();
        expect(m.cuantas).toBe(0);
    });
});

/** El directorio es solo del panel (decisión del PM): ni la app de campo, ni la nativa, ni el portal. */
describe("el directorio solo está en el panel", () => {
    const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
    const usos = (carpeta: string, patron: RegExp): string[] =>
        readdirSync(carpeta).flatMap((nombre) => {
            const completo = path.join(carpeta, nombre);
            if (statSync(completo).isDirectory()) return nombre === "node_modules" ? [] : usos(completo, patron);
            if (!/\.(ts|tsx|js)$/.test(nombre) || nombre.includes(".test.")) return [];
            return patron.test(readFileSync(completo, "utf8")) ? [path.relative(raiz, completo)] : [];
        });

    it.each(["apps/web/app/campo", "apps/web/lib/campo", "apps/web/app/soporte", "apps/web/componentes/portal", "apps/web/lib/portal", "apps/movil/src", "packages/sync/src"])("%s no lo usa", (carpeta) => {
        const completa = path.join(raiz, carpeta);
        expect(existsSync(completa)).toBe(true);
        expect(usos(completa, /clientes\.directorio|\/directorio\b|clientes\/ficha-externa/)).toEqual([]);
    });

    it("en el panel, solo su pantalla busca: ni el selector de cliente ni otra", () => {
        const buscan = ["apps/web/app", "apps/web/componentes", "apps/web/lib"].flatMap((c) => usos(path.join(raiz, c), /\/api\/v1\/directorio\/buscar/));
        expect(buscan).toEqual(["apps/web/componentes/directorio/busqueda.ts"]);
    });
});
