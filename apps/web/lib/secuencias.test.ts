import type { SeccionVerificacion } from "@iris/ui";
import { describe, expect, it, vi } from "vitest";
import { completarAccionable, primeraAccionable } from "./secuencias";

const secciones: SeccionVerificacion[] = [
    { id: "a", titulo: "A", estado: "listo", href: "/a" },
    { id: "b", titulo: "B", estado: "sin_comprobar", detalle: "Sin permiso" },
    { id: "c", titulo: "C", estado: "recomendado", href: "/c" },
    { id: "d", titulo: "D", estado: "falta", href: "/d" },
];

describe("«Completar lo que falta» lleva a algo que se puede hacer", () => {
    it("salta lo listo, lo recomendado y lo que no tiene adónde ir", () => {
        expect(primeraAccionable(secciones)?.id).toBe("d");
        expect(primeraAccionable([{ id: "x", titulo: "X", estado: "sin_comprobar" }])).toBeNull();
    });

    it("navega al enlace o usa la acción", () => {
        const navegar = vi.fn();
        completarAccionable(secciones, navegar)();
        expect(navegar).toHaveBeenCalledWith("/d");
        const abrir = vi.fn();
        completarAccionable([{ id: "e", titulo: "E", estado: "falta", alAbrir: abrir, href: "/e" }], navegar)();
        expect(abrir).toHaveBeenCalledOnce();
        expect(navegar).toHaveBeenCalledOnce();
    });
});
