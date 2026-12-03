import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Un solo nombre de color en las pantallas (fase 5 del rediseño, §D de la auditoría): los alias
 * `--hx-*` de la identidad Horus siguen en `@iris/ui` para el kit, pero las pantallas del panel y de
 * `/campo` leen solo los `--iris-*`. La única excepción es `app/campo/campo.css`, que redefine el
 * alias del radio para que el kit dibuje las tarjetas de la app de campo con 22 px.
 */
const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXCEPCIONES = new Set(["app/campo/campo.css"]);

function archivos(carpeta: string): string[] {
    return readdirSync(carpeta).flatMap((nombre) => {
        const ruta = path.join(carpeta, nombre);
        if (statSync(ruta).isDirectory()) return archivos(ruta);
        return /\.(tsx?|css)$/.test(nombre) && !/\.test\.tsx?$/.test(nombre) ? [ruta] : [];
    });
}

describe("tokens en las pantallas", () => {
    it("ninguna pantalla usa var(--hx-*): solo los --iris-*", () => {
        const conAlias = ["app", "componentes", "lib"]
            .flatMap((c) => archivos(path.join(web, c)))
            .map((ruta) => path.relative(web, ruta).split(path.sep).join("/"))
            .filter((rel) => !EXCEPCIONES.has(rel) && readFileSync(path.join(web, rel), "utf8").includes("var(--hx-"));
        expect(conAlias).toEqual([]);
    });
});
