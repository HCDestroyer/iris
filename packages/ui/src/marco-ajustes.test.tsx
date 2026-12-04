// Marco de Ajustes (fase 2 del rediseño): la lista con un solo buscador, el marco y la pantalla. En
// el servidor no hay ancho: «escritorio» y «teléfono» se comprueban por las clases (`lg:` 1024 px);
// en 1280 y 390 px lo prueba `apps/web/e2e/ajustes.spec.ts`.
import { Inbox, KeyRound, ShieldCheck } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { filtrarListaAjustes, ListaAjustes, MarcoAjustes, PantallaAjustes, type GrupoListaAjustes } from "./componentes/marco-ajustes";
import { coincideBusqueda, normalizarBusqueda } from "./utilidades";

const GRUPOS: GrupoListaAjustes[] = [
    {
        id: "equipo",
        titulo: "Equipo y accesos",
        entradas: [{ id: "roles", href: "/administracion/roles", titulo: "Roles y permisos", descripcion: "Qué puede hacer cada rol.", icono: ShieldCheck, palabras: ["acl"] }],
    },
    {
        id: "atencion",
        titulo: "Atención y bandeja",
        entradas: [{ id: "colas", href: "/administracion/colas", titulo: "Colas", icono: Inbox, atencion: "Una cola sin miembros" }],
    },
    { id: "sistema", titulo: "Conexiones y sistema", entradas: [{ id: "tokens", href: "/administracion/tokens", titulo: "Tokens de API", icono: KeyRound }] },
];

describe("búsqueda sin tildes ni mayúsculas", () => {
    it("cada palabra escrita debe aparecer en alguno de los textos", () => {
        expect(normalizarBusqueda("  Órdenes ")).toBe("ordenes");
        expect(coincideBusqueda(["Roles y permisos", "Equipo y accesos"], "ROLES equipo")).toBe(true);
        expect(coincideBusqueda(["Roles y permisos"], "roles tokens")).toBe(false);
        expect(coincideBusqueda(["Roles"], "   ")).toBe(true);
    });

    it("lista plana con su grupo; busca en nombre, frase, grupo y palabras clave", () => {
        expect(filtrarListaAjustes(GRUPOS, "acl").map((r) => [r.entrada.id, r.grupo])).toEqual([["roles", "Equipo y accesos"]]);
        expect(filtrarListaAjustes(GRUPOS, "bandeja").map((r) => r.entrada.id)).toEqual(["colas"]);
        expect(filtrarListaAjustes(GRUPOS, "que puede")).toHaveLength(1);
        expect(filtrarListaAjustes(GRUPOS, "nada")).toEqual([]);
    });
});

describe("ListaAjustes", () => {
    it("un solo buscador y los grupos con título en versalitas; la abierta con aria-current", () => {
        const html = renderToStaticMarkup(<ListaAjustes grupos={GRUPOS} actual="colas" />);
        expect(html.match(/type="search"/g)).toHaveLength(1);
        expect(html).toContain("Buscar en Ajustes");
        expect(html).toMatch(/<nav aria-label="Ajustes"/);
        expect(html.match(/data-slot="grupo-ajustes"/g)).toHaveLength(3);
        expect(html).toContain("uppercase");
        expect(html).toMatch(/aria-current="page"[^>]*data-id="colas"|data-id="colas"[^>]*aria-current="page"/);
        expect(html).not.toMatch(/data-id="roles"[^>]*aria-current/);
    });

    it("el buscador controla la lista: `aria-controls` va en el `<input>`, con el id de la navegación", () => {
        const html = renderToStaticMarkup(<ListaAjustes grupos={GRUPOS} />);
        const id = /<nav aria-label="Ajustes" id="([^"]+)"/.exec(html)?.[1];
        expect(id).toBeTruthy();
        expect(html).toMatch(new RegExp(`<input[^>]*aria-controls="${id}"`));
        // Solo el input lo lleva (no un div envolvente).
        expect(html.match(/aria-controls=/g)).toHaveLength(1);
    });

    it("lo que pide atención: punto discreto con su texto para lectores, nunca solo color", () => {
        const html = renderToStaticMarkup(<ListaAjustes grupos={GRUPOS} />);
        expect(html).toContain('data-slot="atencion-ajustes"');
        expect(html).toContain('<span class="sr-only">Una cola sin miembros</span>');
    });
});

describe("MarcoAjustes", () => {
    it("escritorio: lista a la izquierda en su isla fija con scroll propio; teléfono: solo la pantalla", () => {
        const html = renderToStaticMarkup(
            <MarcoAjustes lista={<p>lista</p>}>
                <p>pantalla</p>
            </MarcoAjustes>,
        );
        expect(html).toContain("lg:grid-cols-[16.5rem_minmax(0,1fr)]");
        expect(html).toMatch(/data-slot="isla-ajustes" class="[^"]*lg:sticky[^"]*lg:overflow-y-auto[^"]*max-lg:hidden/);
    });

    it("índice (teléfono): la lista a pantalla completa, con el título de la página arriba", () => {
        const html = renderToStaticMarkup(
            <MarcoAjustes indice lista={<p>lista</p>}>
                <h1>Ajustes</h1>
            </MarcoAjustes>,
        );
        expect(html).toContain('data-indice="true"');
        expect(html).not.toMatch(/data-slot="isla-ajustes" class="[^"]*max-lg:hidden/);
        expect(html).toMatch(/data-slot="pantalla-marco-ajustes" class="[^"]*max-lg:order-first/);
    });
});

describe("PantallaAjustes", () => {
    it("título, grupo bajo el título solo en el teléfono, frase, pastillas y una sola tarjeta", () => {
        const html = renderToStaticMarkup(
            <PantallaAjustes titulo="Colas" grupo="Atención y bandeja" descripcion="Miembros y tiempos." empresas={<span>Cable Norte</span>} acciones={<button type="button">Nueva cola</button>}>
                <p>contenido</p>
            </PantallaAjustes>,
        );
        expect(html).toMatch(/<h1[^>]*>Colas<\/h1>/);
        expect(html).toMatch(/data-slot="grupo-pantalla-ajustes" class="[^"]*lg:hidden[^"]*">Atención y bandeja/);
        expect(html).toContain("Miembros y tiempos.");
        expect(html).toContain("Cable Norte");
        expect(html.match(/data-slot="tarjeta-ajustes"/g)).toHaveLength(1);
    });

    it("sin pastillas en las de toda la instalación y sin tarjeta propia si la pantalla trae la suya", () => {
        const html = renderToStaticMarkup(
            <PantallaAjustes titulo="Conexión con Meta" sinTarjeta>
                <p>formulario</p>
            </PantallaAjustes>,
        );
        expect(html).not.toContain("tarjeta-ajustes");
        expect(html).not.toContain("empty:hidden");
    });
});
