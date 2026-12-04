// @vitest-environment jsdom
// «Descartado · Deshacer» de la isla: lo que se guarda en memoria nunca incluye secretos.
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CampoConIcono } from "./componentes/campo-acceso";
import { Campo } from "./componentes/campo";
import { CampoSecreto } from "./componentes/campo-secreto";
import { ProveedorIslaDinamica, useIslaDinamica } from "./componentes/isla-dinamica";
import { CADUCIDAD_RESTAURACION_MS, crearAlmacenRestauracion } from "./componentes/restauracion-isla";
import { avisosSinRestaurar, leerValores } from "./componentes/valores-formulario";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let contenedor: HTMLDivElement;
let raiz: Root;

beforeEach(() => {
    contenedor = document.createElement("div");
    document.body.appendChild(contenedor);
    raiz = createRoot(contenedor);
});

afterEach(() => {
    act(() => raiz.unmount());
    contenedor.remove();
});

function formulario(): HTMLFormElement {
    const form = contenedor.querySelector("form");
    if (!form) throw new Error("sin formulario");
    return form;
}

function escribir(nombre: string, valor: string) {
    const control = contenedor.querySelector<HTMLInputElement>(`input[name="${nombre}"]`);
    if (!control) throw new Error(`sin ${nombre}`);
    control.value = valor;
}

describe("leerValores", () => {
    it("salta CampoSecreto (oculto y a la vista) y guarda lo demás", () => {
        act(() =>
            raiz.render(
                <form>
                    <Campo etiqueta="Nombre" name="nombre" />
                    <CampoSecreto etiqueta="Token de acceso" name="token" />
                </form>,
            ),
        );
        escribir("nombre", "Ventas");
        escribir("token", "EAAG-secreto-123");
        expect(leerValores(formulario()).map((v) => v.nombre)).toEqual(["nombre"]);
        // Con el ojo abierto el control es `type=text`: sigue sin guardarse.
        const ojo = contenedor.querySelector<HTMLButtonElement>('button[aria-label^="Mostrar"]');
        act(() => ojo?.click());
        expect(contenedor.querySelector('input[name="token"]')?.getAttribute("type")).toBe("text");
        expect(leerValores(formulario()).map((v) => v.nombre)).toEqual(["nombre"]);
    });

    it("salta CampoConIcono secreto con el ojo abierto y un Campo marcado con data-secreto", () => {
        act(() =>
            raiz.render(
                <form>
                    <CampoConIcono etiqueta="Contraseña" name="contrasena" secreto />
                    <Campo etiqueta="Contraseña temporal" name="temporal" type="text" data-secreto="" />
                    <Campo etiqueta="Correo" name="correo" />
                </form>,
            ),
        );
        act(() => contenedor.querySelector<HTMLButtonElement>('button[aria-label="Mostrar contraseña"]')?.click());
        expect(contenedor.querySelector('input[name="contrasena"]')?.getAttribute("type")).toBe("text");
        escribir("contrasena", "una-clave-larga");
        escribir("temporal", "otra-clave-larga");
        escribir("correo", "ana@iris.test");
        const valores = leerValores(formulario());
        expect(valores.map((v) => v.nombre)).toEqual(["correo"]);
        expect(JSON.stringify(valores)).not.toContain("clave");
    });

    it("salta lo que el navegador trata como contraseña o código (autocomplete)", () => {
        act(() =>
            raiz.render(
                <form>
                    <Campo etiqueta="Nueva" name="nueva" autoComplete="new-password" />
                    <Campo etiqueta="Actual" name="actual" autoComplete="current-password" />
                    <Campo etiqueta="Código" name="codigo" autoComplete="one-time-code" />
                    <Campo etiqueta="Correo" name="correo" autoComplete="email" />
                </form>,
            ),
        );
        for (const n of ["nueva", "actual", "codigo"]) escribir(n, "secreto-123");
        escribir("correo", "ana@iris.test");
        expect(leerValores(formulario()).map((v) => v.nombre)).toEqual(["correo"]);
    });

    it("lo que no vive en un control (el cliente elegido) se avisa", () => {
        act(() =>
            raiz.render(
                <form>
                    <div data-sin-restaurar="Vuelve a elegir el cliente">María Castillo</div>
                </form>,
            ),
        );
        expect(avisosSinRestaurar(formulario())).toEqual(["Vuelve a elegir el cliente"]);
    });
});

describe("lo descartado que espera a su formulario", () => {
    it("se entrega una vez, en su ruta y su empresa", () => {
        const a = crearAlmacenRestauracion(() => 0);
        a.pedir({ ruta: "/tickets/nuevo", valores: [] }, "10");
        expect(a.tomar("/tickets", "10")).toBeNull();
        expect(a.tomar("/tickets/nuevo", "20")).toBeNull();
        // Al pedirlo desde otra empresa se olvidó.
        expect(a.tomar("/tickets/nuevo", "10")).toBeNull();
        a.pedir({ ruta: "/tickets/nuevo", valores: [] }, "10");
        expect(a.tomar("/tickets/nuevo", "10")).not.toBeNull();
        expect(a.tomar("/tickets/nuevo", "10")).toBeNull();
    });

    it("caduca a los 10 s y al ir a otra ruta", () => {
        let ahora = 0;
        const a = crearAlmacenRestauracion(() => ahora);
        a.pedir({ ruta: "/tickets/nuevo?x=1", valores: [] }, "10");
        ahora = CADUCIDAD_RESTAURACION_MS + 1;
        expect(a.tomar("/tickets/nuevo?x=1", "10")).toBeNull();
        ahora = 0;
        a.pedir({ ruta: "/tickets/nuevo?x=1", valores: [] }, "10");
        a.alCambiarRuta("/tickets/nuevo");
        expect(a.tomar("/tickets/nuevo?x=1", "10")).not.toBeNull();
        a.pedir({ ruta: "/tickets/nuevo", valores: [] }, "10");
        a.alCambiarRuta("/ordenes");
        expect(a.tomar("/tickets/nuevo", "10")).toBeNull();
    });
});

describe("ProveedorIslaDinamica: lo descartado no cruza de empresa", () => {
    type Acciones = ReturnType<typeof useIslaDinamica>;
    let acciones: Acciones | null = null;
    let tomado: unknown = "sin pedir";
    function Pide() {
        acciones = useIslaDinamica();
        return null;
    }
    // Como el formulario al montarse: pide lo pendiente en su efecto (antes que los del proveedor).
    function Toma() {
        const isla = useIslaDinamica();
        useEffect(() => {
            tomado = isla.tomarRestauracion("/tickets/nuevo");
        }, [isla]);
        return null;
    }

    it("al cambiar de empresa, el formulario que se monta no recibe lo de la otra", () => {
        act(() =>
            raiz.render(
                <ProveedorIslaDinamica ambito="ana-10">
                    <Pide />
                </ProveedorIslaDinamica>,
            ),
        );
        act(() => acciones?.pedirRestauracion({ ruta: "/tickets/nuevo", valores: [{ nombre: "asunto", indice: 0, tipo: "texto", valor: "De Cable Norte", marcado: false }] }));
        // La pantalla se remonta con la empresa nueva (como `key={clave}` en el panel).
        act(() =>
            raiz.render(
                <ProveedorIslaDinamica ambito="ana-20">
                    <Toma key="20" />
                </ProveedorIslaDinamica>,
            ),
        );
        expect(tomado).toBeNull();
    });

    it("en la misma empresa sí lo recibe", () => {
        act(() =>
            raiz.render(
                <ProveedorIslaDinamica ambito="ana-10">
                    <Pide />
                </ProveedorIslaDinamica>,
            ),
        );
        act(() => acciones?.pedirRestauracion({ ruta: "/tickets/nuevo", valores: [] }));
        act(() =>
            raiz.render(
                <ProveedorIslaDinamica ambito="ana-10">
                    <Toma key="10" />
                </ProveedorIslaDinamica>,
            ),
        );
        expect(tomado).toEqual({ ruta: "/tickets/nuevo", valores: [] });
    });
});
