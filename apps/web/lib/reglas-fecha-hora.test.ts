import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/*
 * Regla de ESLint del sistema visual (eslint.config.mjs): fecha y hora con `CampoFecha` y
 * `CampoHora`, nunca con un `Campo` de texto (`type="date|time"` ni un ejemplo «08:00» /
 * «AAAA-MM-DD» que pida escribir la forma).
 */
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function errores(codigo: string): Promise<string[]> {
    const eslint = new ESLint({ cwd: raiz });
    const [r] = await eslint.lintText(codigo, { filePath: path.join(raiz, "componentes/prueba-regla.tsx") });
    return (r?.messages ?? []).filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
}

describe("regla: fecha y hora con sus campos", () => {
    it("rechaza un Campo de fecha u hora y acepta los de HeroUI", { timeout: 60_000 }, async () => {
        const malos = await errores(
            `import * as UI from "@iris/ui";
import { Campo } from "@iris/ui";
export const A = () => (
    <>
        <Campo etiqueta="Día" type="date" />
        <Campo etiqueta="Hora" type={"time"} />
        <Campo etiqueta="Desde" placeholder="08:00" />
        <Campo etiqueta="Fecha" placeholder="AAAA-MM-DD" />
        <Campo etiqueta="Hora" placeholder="HH:MM" />
        <Campo etiqueta="Fecha" placeholder={"DD/MM/AAAA"} />
        <Campo etiqueta="Hora" type={\`time\`} />
        <UI.Campo etiqueta="Hora" placeholder={\`14:30\`} />
    </>
);
`,
        );
        expect(malos).toHaveLength(8);
        expect(malos.every((m) => /CampoFecha|CampoHora/.test(m))).toBe(true);
        const buenos = await errores(
            `import { Campo, CampoFecha, CampoHora } from "@iris/ui";
export const A = () => (
    <>
        <CampoFecha etiqueta="Día" />
        <CampoHora etiqueta="Hora" />
        <Campo etiqueta="Nombre" placeholder="Ana López" />
        <Campo etiqueta="Nota" placeholder={\`Hola \${"Ana"}\`} />
    </>
);
`,
        );
        expect(buenos).toEqual([]);
    });
});
