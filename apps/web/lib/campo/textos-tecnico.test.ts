import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * «Textos del técnico: sin nombres de sistemas internos» (docs/ui/guia.md). En lo que ve el técnico
 * (la app de campo del navegador, sus textos compartidos de `@iris/sync/campo` y el manual de campo)
 * no aparecen Argos, Horus ni cómo se conectan los sistemas: solo qué le pasa a su trabajo y qué
 * hacer. La app de Android tiene la misma prueba (apps/movil/prueba/textos-tecnico.test.ts).
 *
 * Se revisan los textos que pueden llegar a la pantalla: literales de texto y texto de JSX. No
 * cuentan los comentarios, los módulos importados, las claves y los tipos, las comparaciones
 * (`=== "rechazado_argos"`) ni los códigos sin espacios (`claves-no-disponibles`, `sin_conector`).
 */
const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url));

const SISTEMAS = /\b(argos(isp)?|horus|smartolt|conector(es)?|aprovisionamiento)\b/i;
/** «Iris» como sistema que recibe o manda (sí vale «Iris» como nombre de la app: «Abrir Iris Campo»). */
const IRIS_SISTEMA = /\b(llega|llegó|llegar|manda|envía|enviar)\s+a\s+Iris\b|\bdesde\s+Iris\b|\ben\s+Iris\b/i;

/** Excepciones justificadas: `ruta relativa: texto exacto` → motivo. Hoy ninguna. */
const EXCEPCIONES: Record<string, string> = {};

function archivos(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            return e.name === "node_modules" || e.name === "__tests__" ? [] : archivos(p);
        }
        return /\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts") ? [p] : [];
    });
}

function ignorado(n: ts.Node): boolean {
    const padre = n.parent;
    if (!padre) {
        return false;
    }
    if (ts.isImportDeclaration(padre) || ts.isExportDeclaration(padre) || ts.isExternalModuleReference(padre) || ts.isLiteralTypeNode(padre)) {
        return true;
    }
    if ((ts.isPropertyAssignment(padre) || ts.isPropertySignature(padre) || ts.isPropertyDeclaration(padre)) && padre.name === n) {
        return true;
    }
    if (ts.isCaseClause(padre) || ts.isElementAccessExpression(padre)) {
        return true;
    }
    if (ts.isBinaryExpression(padre)) {
        const k = padre.operatorToken.kind;
        return k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsEqualsToken || k === ts.SyntaxKind.EqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsToken;
    }
    if (ts.isCallExpression(padre)) {
        const f = padre.expression.getText();
        return f === "require" || f.startsWith("console.") || padre.expression.kind === ts.SyntaxKind.ImportKeyword;
    }
    return false;
}

/** Textos visibles de un archivo que nombran sistemas internos, como `ruta: texto`. */
function textosConSistemas(archivo: string): string[] {
    const fuente = ts.createSourceFile(archivo, readFileSync(archivo, "utf8"), ts.ScriptTarget.Latest, true, archivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const hallados: string[] = [];
    const visitar = (n: ts.Node) => {
        const esTexto = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n);
        if (esTexto && !ignorado(n)) {
            const texto = n.text.trim();
            // Un código sin espacios (testID, ruta, código de error) no se lee en pantalla.
            if (/\s/.test(texto) && (SISTEMAS.test(texto) || IRIS_SISTEMA.test(texto))) {
                hallados.push(`${path.relative(RAIZ, archivo)}: ${texto}`);
            }
        }
        ts.forEachChild(n, visitar);
    };
    visitar(fuente);
    return hallados.filter((h) => !(h in EXCEPCIONES));
}

describe("textos del técnico sin nombres de sistemas internos", () => {
    it("la app de campo del navegador y los textos compartidos de @iris/sync/campo", () => {
        const carpetas = ["apps/web/app/campo", "apps/web/lib/campo", "packages/sync/src/campo"];
        const hallados = carpetas.flatMap((c) => archivos(path.join(RAIZ, c))).flatMap(textosConSistemas);
        expect(hallados).toEqual([]);
    });

    it("el manual de campo", () => {
        const dir = path.join(RAIZ, "docs/manual/campo");
        const hallados = readdirSync(dir)
            .filter((f) => f.endsWith(".md"))
            .flatMap((f) =>
                readFileSync(path.join(dir, f), "utf8")
                    .split("\n")
                    // Los permisos (`integraciones.reintentar`) son nombres técnicos, no texto para leer.
                    .filter((l) => SISTEMAS.test(l.replace(/`[^`]*`/g, "")) || IRIS_SISTEMA.test(l))
                    .map((l) => `docs/manual/campo/${f}: ${l}`),
            );
        expect(hallados).toEqual([]);
    });

    it("detecta un texto con un sistema y deja pasar los códigos", () => {
        expect(SISTEMAS.test("Argos no respondió")).toBe(true);
        expect(IRIS_SISTEMA.test("El traslado todavía no llega a Iris")).toBe(true);
        expect(IRIS_SISTEMA.test("Abriendo Iris Campo…")).toBe(false);
    });
});
