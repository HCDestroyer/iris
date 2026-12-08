// Fase 1 del kit (dic. 2026, reglas de Argos): pasos, secuencia con avance, confirmaciones por
// nivel, resumen en pares, bloques de ajustes, barra de acción del teléfono y ajustes de estilo.
// En el servidor no hay ancho de pantalla: «escritorio» y «390 px» se comprueban por las clases que
// muestran u ocultan cada parte (`sm:` 640 px, `lg:` 1024 px); el comportamiento real en 1280 y
// 390 px lo prueba `apps/web/e2e/kit-f1.spec.ts`.
import { Plug } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Aviso } from "./componentes/aviso";
import { BloqueAjustes } from "./componentes/bloque-ajustes";
import { Boton, variantesBoton } from "./componentes/boton";
import { claveTrasErrorPorOmision, coincideEscribir, CuerpoAccionMotivo, CuerpoConfirmacion, errorPorOmision, ResumenPares, siguienteClave, TEXTO_ERROR_GENERICO } from "./componentes/confirmacion";
import { InsigniaEstado } from "./componentes/insignia-estado";
import { SANGRAR_AL_BORDE, TarjetaContenido } from "./componentes/tarjeta";
import { altoPublicado, PanelBarraAccion } from "./componentes/panel-barra-accion";
import { estadosPasos, Pasos, ResumenPaso, textoResumen } from "./componentes/pasos";
import { Pestanas } from "./componentes/pestanas";
import { calcularAvance, ListaVerificacion, SecuenciaAvance, type SeccionVerificacion } from "./componentes/secuencia-avance";
import { claveIdempotencia, uuidDesdeBytes } from "./idempotencia";

const nada = () => undefined;

const PASOS = [
    { id: "modo", titulo: "Elegir modo" },
    { id: "meta", titulo: "En Meta" },
    { id: "datos", titulo: "Datos" },
    { id: "probar", titulo: "Probar" },
] as const;

describe("Pasos y ResumenPaso", () => {
    it("estado de cada paso según el actual", () => {
        expect(estadosPasos(PASOS, "datos")).toEqual(["hecho", "hecho", "actual", "despues"]);
        expect(estadosPasos(PASOS, "modo")).toEqual(["actual", "despues", "despues", "despues"]);
    });

    it("escritorio: la fila con ✓, el actual con aria-current y solo los hechos se pueden volver a abrir", () => {
        const html = renderToStaticMarkup(<Pasos etiqueta="Pasos para agregar el número" pasos={PASOS} actual="datos" alElegir={nada} />);
        expect(html).toMatch(/<nav aria-label="Pasos para agregar el número" data-slot="pasos"/);
        // La fila completa solo desde 640 px.
        expect(html).toMatch(/<ol class="hidden[^"]*sm:flex/);
        expect(html).toMatch(/<li data-estado="actual" aria-current="step"/);
        // Dos pasos hechos: dos botones «Volver a …»; los de después no son botones.
        expect(html.match(/title="Volver a «/g)).toHaveLength(2);
        expect(html).not.toContain("Volver a «Probar»");
        expect(html).toContain("(por hacer)");
    });

    it("390 px: una línea «Paso 3 de 4 · Datos» con su barra por pasos", () => {
        const html = renderToStaticMarkup(<Pasos etiqueta="Pasos" pasos={PASOS} actual="datos" />);
        expect(html).toMatch(/data-slot="pasos-compacto" class="grid gap-1.5 sm:hidden"|class="grid gap-1.5 sm:hidden" data-slot="pasos-compacto"/);
        expect(html).toContain("Paso 3 de 4</span>");
        expect(html).toMatch(/role="progressbar"[^>]*aria-valuetext="Paso 3 de 4: Datos"|aria-valuetext="Paso 3 de 4: Datos"[^>]*role="progressbar"/);
    });

    it("solo ver: ningún paso es un botón", () => {
        const html = renderToStaticMarkup(<Pasos etiqueta="Embudo" pasos={PASOS} actual="probar" alElegir={nada} soloVer />);
        expect(html).not.toContain("<button");
    });

    it("ResumenPaso: una línea con lo elegido junto a los botones; en el teléfono va en la barra fija", () => {
        expect(textoResumen(["Plan Hogar 20", null, "", "Q250.00", false])).toBe("Plan Hogar 20 · Q250.00");
        const html = renderToStaticMarkup(
            <ResumenPaso resumen={["Plan Hogar 20", "Q250.00"]}>
                <Boton variante="contorno">Anterior</Boton>
                <Boton>Siguiente</Boton>
            </ResumenPaso>,
        );
        expect(html).toMatch(/data-slot="panel-barra-accion" data-escritorio="en-linea"/);
        expect(html).toMatch(/data-slot="resumen-paso" aria-live="polite" title="Plan Hogar 20 · Q250.00"/);
        // Desde 1024 px, en su lugar (no fija).
        expect(html).toContain("lg:static");
    });
});

describe("PanelBarraAccion", () => {
    it("isla fija abajo en el teléfono, botones de 48 px y oculta desde 1024 px", () => {
        const html = renderToStaticMarkup(
            <PanelBarraAccion etiqueta="Acciones del ajuste">
                <Boton>Guardar</Boton>
            </PanelBarraAccion>,
        );
        expect(html).toMatch(/role="group" aria-label="Acciones del ajuste" data-slot="panel-barra-accion" data-escritorio="oculta"/);
        expect(html).toContain("fixed");
        expect(html).toContain("[&amp;_.button]:h-12");
        expect(html).toContain("lg:hidden");
        // Isla de vidrio de Argos (tableros IslasA2 y MarcoMovil): sus tokens `--iris-isla-*`.
        for (const t of ["rounded-[var(--iris-isla-radio)]", "bg-[var(--iris-isla-fondo)]", "border-[var(--iris-isla-borde)]", "shadow-[var(--iris-isla-sombra)]", "[backdrop-filter:var(--iris-isla-desenfoque)]"]) {
            expect(html).toContain(t);
        }
    });

    it("publica su alto solo cuando está fija y a la vista", () => {
        const g = globalThis as unknown as { getComputedStyle: unknown; window: unknown };
        const antes = { getComputedStyle: g.getComputedStyle, window: g.window };
        g.window = { innerHeight: 844 };
        const caja = { getBoundingClientRect: () => ({ top: 760 }) } as unknown as HTMLElement;
        try {
            g.getComputedStyle = () => ({ display: "flex", position: "fixed" });
            expect(altoPublicado(caja)).toBe(84);
            g.getComputedStyle = () => ({ display: "none", position: "fixed" });
            expect(altoPublicado(caja)).toBe(0);
            g.getComputedStyle = () => ({ display: "flex", position: "static" });
            expect(altoPublicado(caja)).toBe(0);
        } finally {
            g.getComputedStyle = antes.getComputedStyle;
            g.window = antes.window;
        }
    });
});

const SECCIONES: SeccionVerificacion[] = [
    { id: "legal", titulo: "Datos legales", estado: "listo", href: "/legal" },
    { id: "meta", titulo: "Conexión con Meta", estado: "listo" },
    { id: "numero", titulo: "Número", estado: "falta", detalle: "Sin verificar", href: "/numeros" },
    { id: "horario", titulo: "Horario", estado: "recomendado" },
    { id: "cola", titulo: "Cola", estado: "sin_comprobar", href: "/colas" },
];

describe("SecuenciaAvance y ListaVerificacion", () => {
    it("lo opcional no cuenta aunque esté listo, y «Completar» se puede ocultar", () => {
        const secciones: SeccionVerificacion[] = [
            { id: "a", titulo: "Conectar", estado: "listo" },
            { id: "b", titulo: "Horario", estado: "listo", opcional: true },
            { id: "c", titulo: "Cola", estado: "falta" },
        ];
        expect(calcularAvance(secciones)).toMatchObject({ tipo: "contado", hechas: 1, total: 2, primeraPendiente: { id: "c" } });
        const con = renderToStaticMarkup(<SecuenciaAvance titulo="Lista" secciones={secciones} alCompletar={() => undefined} />);
        expect(con).toContain("Completar lo que falta");
        const sin = renderToStaticMarkup(<SecuenciaAvance titulo="Lista" secciones={secciones} ocultarCompletar />);
        expect(sin).not.toContain("Completar lo que falta");
        expect(sin).toContain("1 de 2");
    });

    it("cuenta N de M sin lo recomendado y encuentra la primera pendiente", () => {
        const avance = calcularAvance(SECCIONES);
        expect(avance).toMatchObject({ tipo: "contado", hechas: 2, total: 4 });
        expect(avance.tipo === "contado" && avance.primeraPendiente?.id).toBe("numero");
    });

    it("con una sección sin leer no hay total", () => {
        expect(calcularAvance([...SECCIONES, { id: "x", titulo: "Plantillas", estado: "no_leido" }])).toEqual({ tipo: "incompleto", sinLeer: 1 });
    });

    it("«Lista para … · N de M», barra y «Completar lo que falta» que lleva a la primera pendiente", () => {
        const html = renderToStaticMarkup(<SecuenciaAvance titulo="Lista para atender por WhatsApp" secciones={SECCIONES} />);
        expect(html).toContain("Lista para atender por WhatsApp");
        expect(html).toContain("· 2 de 4</span>");
        expect(html).toMatch(/role="progressbar"/);
        expect(html).toMatch(/<a[^>]*data-slot="completar"[^>]*href="\/numeros"|<a[^>]*href="\/numeros"[^>]*data-slot="completar"/);
        // Cada sección: ícono + texto + color.
        expect(html).toContain("Listo");
        expect(html).toContain("Falta");
        expect(html).toContain("Recomendado");
        expect(html).toContain("Sin comprobar");
        expect(html).toMatch(/data-tono="warning"/);
    });

    it("todo listo: «Todo listo» en verde y sin botón", () => {
        const html = renderToStaticMarkup(<SecuenciaAvance titulo="Centralita lista" secciones={[{ id: "a", titulo: "Conectar", estado: "listo" }]} />);
        expect(html).toContain("Todo listo");
        expect(html).not.toContain('data-slot="completar"');
    });

    it("sin datos: el error con «Reintentar» y ningún total", () => {
        const html = renderToStaticMarkup(<SecuenciaAvance titulo="Argos listo" error={{ detalle: "La API no respondió." }} alReintentar={nada} />);
        expect(html).toContain('role="alert"');
        expect(html).toContain("Reintentar");
        expect(html).not.toMatch(/\d+ de \d+/);
        expect(html).not.toContain("progressbar");
    });

    it("una sección sin leer: la lista sí, el total no, y «Reintentar»", () => {
        const html = renderToStaticMarkup(<SecuenciaAvance titulo="Asistente listo" secciones={[...SECCIONES, { id: "x", titulo: "Límites", estado: "no_leido" }]} alReintentar={nada} />);
        expect(html).toContain("Una sección no se pudo leer");
        expect(html).toContain("No se pudo leer");
        expect(html).toContain("Reintentar");
        expect(html).not.toMatch(/\d+ de \d+/);
        expect(html).not.toContain('data-slot="completar"');
    });

    it("cargando: esqueletos, nunca ceros", () => {
        const html = renderToStaticMarkup(<SecuenciaAvance titulo="Argos listo" cargando />);
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain("skeleton");
        expect(html).not.toMatch(/0 de/);
    });

    it("ListaVerificacion: en el teléfono el estado baja a su línea (no se oculta)", () => {
        const html = renderToStaticMarkup(<ListaVerificacion etiqueta="Requisitos" secciones={SECCIONES} />);
        expect(html).toMatch(/<ul aria-label="Requisitos" data-slot="lista-verificacion"/);
        expect(html).toContain("order-last flex w-full");
        expect(html).toMatch(/<a[^>]*href="\/colas"/);
    });
});

describe("ConfirmacionModal y AccionMotivoModal", () => {
    it("escribir para confirmar: coincide sin espacios a los lados, con mayúsculas", () => {
        expect(coincideEscribir("", undefined)).toBe(true);
        expect(coincideEscribir(" ELIMINAR ", "ELIMINAR")).toBe(true);
        expect(coincideEscribir("eliminar", "ELIMINAR")).toBe(false);
    });

    it("error por omisión: texto genérico en español, nunca el mensaje crudo del error", () => {
        expect(TEXTO_ERROR_GENERICO).toBe("No se pudo completar. Intenta otra vez.");
        // Ni siquiera recibe el error: no hay forma de que muestre su `message`.
        expect(errorPorOmision.length).toBe(0);
        expect(errorPorOmision()).toEqual({ titulo: TEXTO_ERROR_GENERICO });
    });

    it("clave tras un error: nueva solo con un 4xx definitivo (no 408 ni 429); sin respuesta o 5xx, la misma", () => {
        let n = 0;
        const crear = () => `nueva-${++n}`;
        expect(claveTrasErrorPorOmision({ estado: 409 }, "k", crear)).toBe("nueva-1");
        expect(claveTrasErrorPorOmision({ status: 422 }, "k", crear)).toBe("nueva-2");
        expect(claveTrasErrorPorOmision({ estado: 400 }, "k", crear)).toBe("nueva-3");
        // 409 `idempotencia_en_proceso`: el primer intento sigue corriendo; una clave nueva lo duplicaría.
        for (const sinCambio of [{ estado: 0 }, { estado: 408 }, { estado: 429 }, { estado: 500 }, { status: 503 }, { estado: 409, codigo: "idempotencia_en_proceso" }, { estado: 409, codigo: "idempotencia_no_repetible" }, { estado: 409, codigo: "idempotencia_resultado_incierto" }, new TypeError("Failed to fetch"), null, "x"]) {
            expect(claveTrasErrorPorOmision(sinCambio, "k", crear)).toBe("k");
        }
        // La regla de la app manda sobre la del kit.
        expect(siguienteClave({ estado: 409 }, "k", () => "de-la-app", crear)).toBe("de-la-app");
        expect(siguienteClave({ estado: 0 }, "k", undefined, crear)).toBe("k");
    });

    it("Idempotency-Key: una nueva cada vez, siempre con el generador criptográfico", () => {
        const a = claveIdempotencia();
        expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(claveIdempotencia()).not.toBe(a);
        // Sin `randomUUID` (fuera de un contexto seguro): `getRandomValues`, nunca `Math.random`.
        const original = crypto.randomUUID;
        const azar = Math.random;
        Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
        Math.random = () => {
            throw new Error("no se usa Math.random");
        };
        try {
            expect(claveIdempotencia()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        } finally {
            Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
            Math.random = azar;
        }
        expect(uuidDesdeBytes(new Uint8Array(16).fill(255))).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    });

    it("nivel 1: pregunta, resumen en pares, consecuencia, «Volver» a la izquierda y el verbo con el número", () => {
        const html = renderToStaticMarkup(
            <CuerpoConfirmacion
                enCapa={false}
                open
                onOpenChange={nada}
                titulo="¿Sincronizar con Argos?"
                resumen={[
                    { etiqueta: "Clientes", valor: "1 240" },
                    { etiqueta: "Servicios", valor: "1 302" },
                ]}
                efecto="Iris leerá los datos de Argos; tarda unos minutos."
                confirmar="Sincronizar 1 240 clientes"
                ejecutar={nada}
            />,
        );
        expect(html).toContain("¿Sincronizar con Argos?");
        expect(html).toMatch(/class="surface surface--tertiary[^"]*" data-slot="resumen-pares"/);
        expect(html).toMatch(/<dt[^>]*>Clientes<\/dt><dd[^>]*>1 240<\/dd>/);
        expect(html).toContain('data-slot="efecto"');
        // «Volver» primero (a la izquierda desde 640 px) y la acción en índigo.
        expect(html).toMatch(/data-slot="pie-confirmacion"[^>]*>[\s\S]*Volver[\s\S]*Sincronizar 1 240 clientes/);
        expect(html).toMatch(/button--primary[^>]*>Sincronizar 1 240 clientes/);
        expect(html).not.toContain('data-slot="escribir"');
    });

    it("nivel 3: «Escriba X para confirmar» y el botón rojo deshabilitado hasta que coincida", () => {
        const html = renderToStaticMarkup(<CuerpoConfirmacion enCapa={false} open onOpenChange={nada} titulo="¿Eliminar el conector?" confirmar="Eliminar" peligro escribir="ELIMINAR" ejecutar={nada} />);
        expect(html).toContain("ELIMINAR</strong> para confirmar");
        expect(html).toMatch(/<button[^>]*button--danger[^>]*disabled=""[^>]*>Eliminar<\/button>|<button[^>]*disabled=""[^>]*button--danger[^>]*>Eliminar<\/button>/);
    });

    it("nivel 2: motivo obligatorio (queda en la auditoría), botón rojo deshabilitado sin motivo y su clave", () => {
        const html = renderToStaticMarkup(
            <CuerpoAccionMotivo enCapa={false} open onOpenChange={nada} titulo="¿Revocar el token?" confirmar="Revocar" crearClave={() => "clave-1"} ejecutar={async () => undefined} />,
        );
        expect(html).toContain("Motivo");
        expect(html).toContain("Queda en la auditoría.");
        expect(html).toMatch(/<textarea[^>]*required=""/);
        const boton = /<button[^>]*button--danger[^>]*>Revocar<\/button>/.exec(html)?.[0] ?? "";
        expect(boton).toContain('disabled=""');
        // La clave no queda en el DOM.
        expect(html).not.toContain("clave-1");
        expect(html).not.toContain("data-clave");
    });

    it("nivel 2: `maximo` pone el tope del validador del servidor en el motivo", () => {
        const con = renderToStaticMarkup(<CuerpoAccionMotivo enCapa={false} open onOpenChange={nada} titulo="¿Dejar de compartir?" confirmar="Dejar de compartir" maximo={300} ejecutar={async () => undefined} />);
        expect(con).toMatch(/<textarea[^>]*maxLength="300"|<textarea[^>]*maxlength="300"/);
        const sin = renderToStaticMarkup(<CuerpoAccionMotivo enCapa={false} open onOpenChange={nada} titulo="¿Revocar?" confirmar="Revocar" ejecutar={async () => undefined} />);
        expect(sin).not.toMatch(/maxlength=/i);
    });

    it("ResumenPares sin pares no dibuja nada", () => {
        expect(renderToStaticMarkup(<ResumenPares pares={[]} />)).toBe("");
    });
});

describe("BloqueAjustes", () => {
    it("sección con nombre, título en versalitas con ícono y la acción en la misma fila", () => {
        const html = renderToStaticMarkup(
            <BloqueAjustes titulo="Conexión" icono={Plug} descripcion="Cómo llega Iris a Meta." accion={<Boton variante="enlace">Probar</Boton>}>
                <p>Contenido</p>
            </BloqueAjustes>,
        );
        expect(html).toMatch(/<section aria-labelledby="([^"]+)" data-slot="bloque-ajustes" data-tono="normal"/);
        expect(html).toMatch(/<h3 id="[^"]+" class="[^"]*uppercase[^"]*text-xs|<h3 id="[^"]+" class="[^"]*text-xs[^"]*uppercase/);
        expect(html).toContain("[&amp;+&amp;]:border-t");
        expect(html).toContain("Probar");
    });

    it("tono aviso: panel ámbar sin borde", () => {
        const html = renderToStaticMarkup(<BloqueAjustes titulo="Falta conectar la IA" tono="aviso" />);
        expect(html).toContain('data-tono="aviso"');
        expect(html).toContain("bg-atencion-fondo");
        expect(html).toContain("border-0");
    });
});

describe("estilo: avisos, estados y pestañas", () => {
    it("contornoPeligro (temporal): contorno y texto rojos; peligro: rojo sólido solo para los modales", () => {
        const contorno = variantesBoton({ variante: "contornoPeligro" });
        expect(contorno).toContain("button--outline");
        expect(contorno).toContain("text-error");
        expect(contorno).not.toContain("button--danger");
        expect(variantesBoton({ variante: "peligro" })).toContain("button--danger");
    });

    it("Aviso con barra de color a la izquierda en cada tono", () => {
        for (const [tono, punto] of [
            ["success", "exito"],
            ["warning", "atencion"],
            ["error", "peligro"],
            ["info", "info"],
            ["neutral", "neutro"],
        ] as const) {
            expect(renderToStaticMarkup(<Aviso tono={tono} titulo="x" />)).toContain(`shadow-[inset_4px_0_0_var(--iris-${punto}-punto)]`);
        }
    });

    it("paleta viva en InsigniaEstado: verde, ámbar, rojo, celeste y gris, cada uno con su ícono", () => {
        const fondos = { success: "bg-exito-fondo", warning: "bg-atencion-fondo", error: "bg-peligro-fondo", info: "bg-info-fondo", neutral: "bg-neutro-fondo" } as const;
        const iconos = new Set<string>();
        for (const [tono, fondo] of Object.entries(fondos) as [keyof typeof fondos, string][]) {
            const html = renderToStaticMarkup(<InsigniaEstado tono={tono} texto="Estado" />);
            expect(html).toContain(fondo);
            expect(html).toContain("Estado");
            iconos.add(/lucide-([a-z-]+)/.exec(html)?.[1] ?? "");
        }
        // El gris («Sin comprobar») ya no comparte ícono con la información.
        expect(iconos.size).toBe(5);
    });

    it("un solo estilo de pestañas: `Pestanas` es la segmentada (barra gris, la activa en blanco)", () => {
        const html = renderToStaticMarkup(<Pestanas etiqueta="Secciones" pestanas={[{ id: "a", etiqueta: "Uno", contenido: <p>1</p> }]} />);
        expect(html).toContain("rounded-[14px]");
        expect(html).toContain("bg-relleno");
        expect(html).toContain("bg-[var(--iris-tarjeta)]");
    });
});

describe("TarjetaContenido: relleno expuesto y «sangrar al borde»", () => {
    it("el relleno lateral sale de --tarjeta-relleno y el bloque sangrado usa la misma variable", () => {
        const html = renderToStaticMarkup(<TarjetaContenido>x</TarjetaContenido>);
        expect(html).toContain("[--tarjeta-relleno:1.25rem]");
        expect(html).toContain("px-[var(--tarjeta-relleno)]");
        expect(SANGRAR_AL_BORDE).toBe("-mx-[var(--tarjeta-relleno)]");
    });

    it("otro relleno se pide cambiando la variable: gana la de quien llama", () => {
        const html = renderToStaticMarkup(<TarjetaContenido className="[--tarjeta-relleno:1rem]">x</TarjetaContenido>);
        expect(html).toContain("[--tarjeta-relleno:1rem]");
        expect(html).not.toContain("[--tarjeta-relleno:1.25rem]");
    });
});
