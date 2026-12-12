// «Textos del técnico: sin nombres de sistemas internos» (docs/ui/movil.md). En lo que ve el técnico
// en la app de Android (pantallas, avisos, ayudas, errores, toasts y notificaciones) no aparecen
// Argos, Horus ni cómo se conectan los sistemas: solo qué le pasa a su trabajo y qué hacer. Es la
// misma prueba que la de la app del navegador (apps/web/lib/campo/textos-tecnico.test.ts).
//
// Se revisan los textos que pueden llegar a la pantalla: literales de texto y texto de JSX. No cuentan
// los comentarios, los módulos importados, las claves y los tipos, las comparaciones
// (`=== "rechazado_argos"`) ni los códigos sin espacios (`claves-no-disponibles`, `gt.horus.iris.campo`).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const SRC = join(__dirname, "..", "src");

const SISTEMAS = /\b(argos(isp)?|horus|smartolt|conector(es)?|aprovisionamiento)\b/i;
/** «Iris» como sistema que recibe o manda (sí vale «Iris» como nombre de la app: «Abriendo Iris»). */
const IRIS_SISTEMA = /\b(llega|llegó|llegar|manda|envía|enviar)\s+a\s+Iris\b|\bdesde\s+Iris\b|\ben\s+Iris\b/i;

/** Excepciones justificadas: `ruta relativa: texto exacto` → motivo. Hoy ninguna. */
const EXCEPCIONES: Record<string, string> = {};

function archivos(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
            return archivos(p);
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

function textosConSistemas(archivo: string): string[] {
    const fuente = ts.createSourceFile(archivo, readFileSync(archivo, "utf8"), ts.ScriptTarget.Latest, true, archivo.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const hallados: string[] = [];
    const visitar = (n: ts.Node) => {
        const esTexto = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n);
        if (esTexto && !ignorado(n)) {
            const texto = n.text.trim();
            // Un código sin espacios (testID, ruta, código de error) no se lee en pantalla.
            if (/\s/.test(texto) && (SISTEMAS.test(texto) || IRIS_SISTEMA.test(texto))) {
                hallados.push(`${relative(SRC, archivo)}: ${texto}`);
            }
        }
        ts.forEachChild(n, visitar);
    };
    visitar(fuente);
    return hallados.filter((h) => !(h in EXCEPCIONES));
}

describe("textos del técnico sin nombres de sistemas internos", () => {
    it("ninguna pantalla, aviso ni notificación de la app nombra Argos, Horus ni el conector", () => {
        expect(archivos(SRC).flatMap(textosConSistemas)).toEqual([]);
    });

    it("detecta un texto con un sistema y deja pasar los códigos", () => {
        expect(SISTEMAS.test("Argos no respondió")).toBe(true);
        expect(IRIS_SISTEMA.test("El traslado todavía no llega a Iris")).toBe(true);
        expect(IRIS_SISTEMA.test("Abriendo Iris")).toBe(false);
    });
});
