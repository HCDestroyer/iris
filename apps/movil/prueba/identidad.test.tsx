// Identidad de la app (pedido del PM, dic 2026: «colores de alertas, inputs, modales, espacios,
// drawers mejor animados, animaciones necesarias e indicadores»). Componentes base con los tokens
// de `src/tema/tokens.ts` (guía: `docs/ui/movil.md`), en claro y oscuro.
import type { Indicador } from "@iris/sync/campo";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Route } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { Aviso, Boton, Campo, Dialogo, EsqueletoFilas, Insignia, InsigniaDemo, LogoIris, Opciones, Seccion, Texto, UMBRAL_CERRAR_HOJA } from "../src/componentes";
import { tonoVisible } from "../src/pantallas/Estado";
import { fijarMovimientoReducido } from "../src/tema/movimiento";
import { CLARO, crearTema, MOVIMIENTO, OSCURO, RADIO } from "../src/tema/tokens";
import { sesionDesdeYo } from "../src/sesion/sesion";
import { yo } from "./api-falsa";
import { TemaDePrueba } from "./raiz";

const plano = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style) as Record<string, unknown>;

describe.each(["light", "dark"] as const)("identidad de la app (%s)", (esquema) => {
    const c = esquema === "dark" ? OSCURO : CLARO;
    const montar = (ui: React.ReactElement) => render(<TemaDePrueba esquema={esquema}>{ui}</TemaDePrueba>);

    it.each(["success", "warning", "error", "info", "neutral"] as const)("Aviso %s: fondo y borde del estado, ícono + título en el tono, aunque no se pase ícono", async (tono) => {
        await montar(
            <Aviso tono={tono} titulo="Título" testID="aviso">
                Detalle
            </Aviso>,
        );
        expect(plano("aviso")).toMatchObject({ backgroundColor: c.fondoTono[tono], borderColor: c.bordeTono[tono], borderRadius: RADIO.aviso });
        expect(StyleSheet.flatten(screen.getByText("Título").props.style)).toMatchObject({ color: c.tono[tono] });
        // El detalle va en el color del texto (4,5:1), no en el tono deslavado.
        expect(StyleSheet.flatten(screen.getByText("Detalle").props.style)).toMatchObject({ color: c.texto });
    });

    it("Insignia: fondo del estado y texto de insignia (en oscuro, el tono 300)", async () => {
        await montar(<Insignia tono="success" icono={Route} texto="En sitio" testID="ins" />);
        expect(plano("ins")).toMatchObject({ backgroundColor: c.fondoTono.success, borderRadius: RADIO.pildora });
        expect(StyleSheet.flatten(screen.getByText("En sitio").props.style)).toMatchObject({ color: c.insignia.success });
    });

    it("InsigniaDemo: «Demo» con el fondo y el texto de atención, y nombre accesible con lo que significa", async () => {
        await montar(<InsigniaDemo />);
        expect(plano("insignia-demo-chip")).toMatchObject({ backgroundColor: c.fondoTono.warning });
        expect(StyleSheet.flatten(screen.getByText("Demo").props.style)).toMatchObject({ color: c.insignia.warning });
        expect(screen.getByLabelText(/Instalación de demostración/)).toBeTruthy();
    });

    it("Campo: borde 3:1, foco índigo de 2 px, error debajo con ícono y deshabilitado legible (sin opacidad)", async () => {
        await montar(
            <>
                <Campo etiqueta="Serie" valor="" alCambiar={jest.fn()} testID="serie" />
                <Campo etiqueta="Potencia" valor="abc" alCambiar={jest.fn()} error="Escribe un número." testID="potencia" />
                <Campo etiqueta="Bodega" valor="Bodega de Ana" alCambiar={jest.fn()} editable={false} testID="bodega" />
            </>,
        );
        expect(plano("serie")).toMatchObject({ borderWidth: 1, borderColor: c.bordeCampo, minHeight: 48, borderRadius: RADIO.control });
        await fireEvent(screen.getByTestId("serie"), "focus");
        expect(plano("serie")).toMatchObject({ borderWidth: 2, borderColor: c.primario });
        await fireEvent(screen.getByTestId("serie"), "blur");
        expect(plano("serie")).toMatchObject({ borderWidth: 1, borderColor: c.bordeCampo });

        expect(plano("potencia")).toMatchObject({ borderWidth: 2, borderColor: c.error });
        expect(screen.getByRole("alert")).toHaveTextContent("Escribe un número.");

        const deshabilitado = plano("bodega");
        expect(deshabilitado).toMatchObject({ backgroundColor: c.fondoElevado, color: c.textoSuave });
        expect(deshabilitado.opacity).toBeUndefined();
        expect(screen.getByTestId("bodega").props.accessibilityState).toMatchObject({ disabled: true });
    });

    it("Campo y Opciones con la etiqueta ya visible arriba: el dato una sola vez, el nombre accesible se queda", async () => {
        await montar(
            <>
                <Texto>Señal verificada</Texto>
                <Opciones etiqueta="Señal verificada" ocultarEtiqueta opciones={[{ valor: "si", etiqueta: "Sí" }, { valor: "no", etiqueta: "No" }]} valor="si" alCambiar={jest.fn()} />
                <Texto>Potencia óptica</Texto>
                <Campo etiqueta="Potencia óptica" ocultarEtiqueta valor="" alCambiar={jest.fn()} />
            </>,
        );
        expect(screen.getAllByText("Señal verificada")).toHaveLength(1);
        expect(screen.getAllByText("Potencia óptica")).toHaveLength(1);
        expect(screen.getByLabelText("Señal verificada")).toHaveProp("accessibilityRole", "radiogroup");
        expect(screen.getByLabelText("Potencia óptica")).toBeTruthy();
        // La elegida: borde índigo de 2 px y fondo índigo suave (con el punto del radio y `selected`).
        const si = StyleSheet.flatten(screen.getByRole("radio", { name: "Sí" }).props.style) as Record<string, unknown>;
        expect(si).toMatchObject({ borderColor: c.primario, borderWidth: 2, backgroundColor: c.primarioSuave });
    });

    it("Boton «tinta» (acción principal de campo): índigo con su texto encima, como el panel", async () => {
        await montar(
            <Boton variante="tinta" alPresionar={jest.fn()} testID="principal">
                Empezar trabajo
            </Boton>,
        );
        expect(plano("principal")).toMatchObject({ backgroundColor: c.primario, borderRadius: RADIO.control, minHeight: 48 });
        expect(StyleSheet.flatten(screen.getByText("Empezar trabajo").props.style)).toMatchObject({ color: c.sobrePrimario });
    });

    it("EsqueletoFilas: la forma de la lista mientras carga, con un solo nombre para el lector", async () => {
        await montar(<EsqueletoFilas etiqueta="Bajando órdenes" filas={3} />);
        const grupo = screen.getByRole("progressbar", { name: "Bajando órdenes" });
        expect(grupo.props.accessibilityState).toMatchObject({ busy: true });
        expect(StyleSheet.flatten(grupo.props.style)).toMatchObject({ gap: 12 });
    });

    it("Seccion: separa con una línea, no con otra caja", async () => {
        await montar(
            <>
                <Seccion primera testID="s1">
                    <Texto>Uno</Texto>
                </Seccion>
                <Seccion testID="s2">
                    <Texto>Dos</Texto>
                </Seccion>
            </>,
        );
        expect(plano("s1").borderTopWidth).toBeUndefined();
        expect(plano("s2")).toMatchObject({ borderTopColor: c.borde });
        expect(plano("s2").backgroundColor).toBeUndefined();
        expect(plano("s2").borderWidth).toBeUndefined();
    });

    it("tema: tarjetas de 22 px, controles de 10 px y el lienzo `--iris-fondo`", () => {
        const t = crearTema(esquema === "dark");
        expect([t.radioTarjeta, t.radio]).toEqual([22, 10]);
        expect(t.campo.lienzo).toBe(c.fondoSuave);
    });
});

describe("hoja (drawer)", () => {
    function Hoja({ cambios = false, alCerrar }: { cambios?: boolean; alCerrar: () => void }) {
        const [abierta, setAbierta] = useState(true);
        return (
            <Dialogo
                abierto={abierta}
                cambios={cambios}
                alCerrar={() => {
                    alCerrar();
                    setAbierta(false);
                }}
                titulo="Agregar nota"
                testID="hoja"
            >
                <Texto>Contenido</Texto>
            </Dialogo>
        );
    }

    it("asa y título se arrastran; el telón tapa lo de atrás con el color de Iris y cierra al tocarlo", async () => {
        const cerrar = jest.fn();
        await render(
            <TemaDePrueba esquema="light">
                <Hoja alCerrar={cerrar} />
            </TemaDePrueba>,
        );
        expect(screen.getByTestId("hoja-arrastre")).toBeTruthy();
        expect(screen.getByRole("header", { name: "Agregar nota" })).toBeTruthy();
        await fireEvent.press(screen.getByTestId("hoja-telon", { includeHiddenElements: true }));
        expect(cerrar).toHaveBeenCalledTimes(1);
    });

    it("con cambios sin guardar, el telón y la «X» preguntan antes de cerrar", async () => {
        const cerrar = jest.fn();
        await render(
            <TemaDePrueba esquema="dark">
                <Hoja cambios alCerrar={cerrar} />
            </TemaDePrueba>,
        );
        await fireEvent.press(screen.getByTestId("hoja-telon", { includeHiddenElements: true }));
        expect(cerrar).not.toHaveBeenCalled();
        expect(screen.getByTestId("hoja-confirmar")).toHaveTextContent(/¿Descartar los cambios\?/);
        await fireEvent.press(screen.getByRole("button", { name: "Descartar" }));
        expect(cerrar).toHaveBeenCalledTimes(1);
    });

    it("el umbral para cerrar arrastrando es corto y natural (96 px o soltando rápido)", () => {
        expect(UMBRAL_CERRAR_HOJA).toEqual({ distancia: 96, velocidad: 900 });
    });

    describe("con movimiento (sin «Reducir movimiento»)", () => {
        beforeAll(() => fijarMovimientoReducido(false));
        afterAll(() => fijarMovimientoReducido(true));

        it("la «X» baja la hoja en 150 ms y luego la cierra", async () => {
            const cerrar = jest.fn();
            await render(
                <TemaDePrueba esquema="light">
                    <Hoja alCerrar={cerrar} />
                </TemaDePrueba>,
            );
            await fireEvent.press(screen.getByRole("button", { name: "Cerrar" }));
            // No se corta de golpe: espera a que termine de bajar.
            expect(cerrar).not.toHaveBeenCalled();
            await waitFor(() => expect(cerrar).toHaveBeenCalledTimes(1), { timeout: 2000 });
        });

        it("las animaciones son cortas (150–250 ms)", () => {
            expect(MOVIMIENTO.rapido).toBe(150);
            expect(MOVIMIENTO.normal).toBe(200);
            expect(MOVIMIENTO.lento).toBe(250);
        });
    });

    it("con «Reducir movimiento» la «X» cierra al instante", async () => {
        const cerrar = jest.fn();
        await render(
            <TemaDePrueba esquema="light">
                <Hoja alCerrar={cerrar} />
            </TemaDePrueba>,
        );
        await act(async () => {
            fireEvent.press(screen.getByRole("button", { name: "Cerrar" }));
        });
        expect(cerrar).toHaveBeenCalledTimes(1);
    });
});

describe("indicadores", () => {
    const indicador = (forma: Indicador["forma"], tono: Indicador["tono"]): Indicador => ({ id: "sincronizacion", forma, tono, marca: null, actuar: true, texto: "", etiqueta: "" });

    it("sin señal y nada por enviar es «sin conexión» (gris); con algo por enviar, ámbar; el resto, su tono", () => {
        expect(tonoVisible(indicador("sin_senal", "warning"))).toBe("neutral");
        expect(tonoVisible(indicador("sin_senal_pendientes", "warning"))).toBe("warning");
        expect(tonoVisible(indicador("pendientes", "error"))).toBe("error");
        expect(tonoVisible(indicador("al_dia", "success"))).toBe("success");
        expect(tonoVisible(undefined)).toBe("success");
    });
});

it("el logo lleva el degradado índigo → cian de la marca (con texto blanco encima), sin teal", async () => {
    await render(
        <TemaDePrueba esquema="dark">
            <LogoIris />
        </TemaDePrueba>,
    );
    const dibujo = JSON.stringify(screen.toJSON());
    // react-native-svg guarda cada parada como ARGB con signo (0xFF4F46E5 → -11581723).
    const argb = (hex: string) => (0xff000000 | Number.parseInt(hex.slice(1), 16)) | 0;
    const degradado = JSON.stringify([0, argb("#4f46e5"), 0.55, argb("#4338ca"), 1, argb("#0e7490")]);
    expect(dibujo).toContain(`"gradient":${degradado}`);
    expect(dibujo).toContain('"brushRef":"iris-degradado"');
});


describe("empresa de prueba", () => {
    it("sesionDesdeYo marca demo solo si la empresa activa es de prueba", () => {
        expect(sesionDesdeYo(yo(5, [{ id: 7, nombre: "Fibra Demo", demo: true }])).demo).toBe(true);
        expect(sesionDesdeYo(yo()).demo).toBeUndefined();
    });
});
