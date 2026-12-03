import { describe, expect, it } from "vitest";
import { agregarReciente, fichaDeRuta, guardarRecientes, leerRecientes, limpiarRecientes, MAX_RECIENTES, type Reciente } from "./recientes";

/** Un almacenamiento en memoria con la forma de `localStorage`. */
function memoria(inicial: Record<string, string> = {}) {
    const datos = new Map(Object.entries(inicial));
    return {
        getItem: (k: string) => datos.get(k) ?? null,
        setItem: (k: string, v: string) => void datos.set(k, v),
        removeItem: (k: string) => void datos.delete(k),
        key: (i: number) => [...datos.keys()][i] ?? null,
        get length() {
            return datos.size;
        },
        datos,
    };
}

const ticket = (n: number): Reciente => ({ href: `/tickets/${n}`, nombre: `TK-${String(n).padStart(6, "0")}`, tipo: "ticket" });

describe("fichas recientes (isla de escritorio)", () => {
    it("reconoce solo las fichas (no las listas, los formularios ni las subpantallas)", () => {
        expect(fichaDeRuta("/tickets/12")).toBe("ticket");
        expect(fichaDeRuta("/ordenes/3")).toBe("orden");
        expect(fichaDeRuta("/comercial/9")).toBe("prospecto");
        expect(fichaDeRuta("/tecnicos/4")).toBe("tecnico");
        expect(fichaDeRuta("/usuarios/7")).toBe("usuario");
        for (const ruta of ["/tickets", "/tickets/nuevo", "/ordenes/3/editar", "/", "/conversaciones/5"]) expect(fichaDeRuta(ruta)).toBeNull();
    });

    it("la última primero, sin repetir y con un tope", () => {
        let lista: Reciente[] = [];
        for (let n = 1; n <= MAX_RECIENTES + 2; n += 1) lista = agregarReciente(lista, ticket(n));
        expect(lista).toHaveLength(MAX_RECIENTES);
        expect(lista[0]?.href).toBe(`/tickets/${MAX_RECIENTES + 2}`);
        lista = agregarReciente(lista, ticket(5));
        expect(lista[0]?.href).toBe("/tickets/5");
        expect(lista.filter((r) => r.href === "/tickets/5")).toHaveLength(1);
    });

    it("se guardan por usuario y empresa, se descarta lo que no sirve y se borran al cerrar sesión", () => {
        const almacen = memoria({ "iris-isla-recientes-1-2": JSON.stringify([ticket(1), { href: "https://otro.sitio", nombre: "x", tipo: "ticket" }, { nada: 1 }]), otra: "x" });
        expect(leerRecientes(1, 2, almacen)).toEqual([ticket(1)]);
        expect(leerRecientes(1, 3, almacen)).toEqual([]);
        guardarRecientes(9, 2, [ticket(4)], almacen);
        expect(leerRecientes(9, 2, almacen)).toEqual([ticket(4)]);
        limpiarRecientes(almacen);
        expect([...almacen.datos.keys()]).toEqual(["otra"]);
    });

    it("sin almacenamiento (o si falla) no rompe nada", () => {
        const roto = { ...memoria(), getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("lleno"); } };
        expect(leerRecientes(1, 1, roto)).toEqual([]);
        expect(() => guardarRecientes(1, 1, [ticket(1)], roto)).not.toThrow();
        expect(leerRecientes(1, 1, undefined)).toEqual([]);
    });
});
