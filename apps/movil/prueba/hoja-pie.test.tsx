// Reporte del PM (dic. 2026): en los paneles, los botones quedaban al final del contenido y solo se
// veían bajando; y luego: «debe seguir el diseño, tipo isla»). La hoja (`Dialogo`) lleva las
// acciones en `pie`: una isla flotante fuera del desplazamiento, siempre a la vista, sobre el teclado
// y la zona segura; el contenido le deja su espacio al final.
import { render, screen, within } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { Boton, Dialogo } from "../src/componentes";
import { TemaDePrueba } from "./raiz";

const estadoTeclado = useKeyboardState as jest.Mock;

function conTeclado(abierto: boolean, alto = 320) {
    estadoTeclado.mockImplementation((selector?: (s: { isVisible: boolean; height: number }) => unknown) => {
        const s = { isVisible: abierto, height: abierto ? alto : 0 };
        return selector ? selector(s) : s;
    });
}

afterEach(() => {
    conTeclado(false);
});

function Hoja() {
    return (
        <Dialogo abierto alCerrar={jest.fn()} titulo="Pausar OT-000042" testID="hoja" pie={<Boton alPresionar={jest.fn()}>Pausar</Boton>}>
            {Array.from({ length: 30 }, (_, i) => (
                <Text key={i}>{`Motivo ${i + 1}`}</Text>
            ))}
        </Dialogo>
    );
}

describe.each(["light", "dark"] as const)("Dialogo con pie (%s)", (esquema) => {
    it("el pie va fuera de lo que se desplaza, después del cuerpo y dentro de EvitarTeclado", async () => {
        await render(
            <TemaDePrueba esquema={esquema}>
                <Hoja />
            </TemaDePrueba>,
        );
        const cuerpo = screen.getByTestId("hoja-cuerpo");
        const pie = screen.getByTestId("hoja-pie");
        expect(within(pie).getByText("Pausar")).toBeTruthy();
        expect(within(cuerpo).queryByText("Pausar")).toBeNull();
        expect(within(cuerpo).getByText("Motivo 30")).toBeTruthy();
        // El cuerpo es el ScrollView: el pie no está dentro de él.
        expect(within(cuerpo).queryByTestId("hoja-pie")).toBeNull();
        // Isla: sólida, con borde, esquinas redondeadas y sombra, flotando a 12 px de los bordes.
        const isla = StyleSheet.flatten(pie.props.style);
        expect(isla.backgroundColor).toEqual(expect.any(String));
        expect(isla.borderWidth).toBe(1);
        expect(isla.borderRadius).toBeGreaterThanOrEqual(22);
        expect(isla.elevation).toBeGreaterThan(0);
        expect(StyleSheet.flatten(pie.parent?.props.style)).toMatchObject({ position: "absolute", left: 12, right: 12 });
        expect(within(screen.getByTestId("hoja-teclado")).getByTestId("hoja-pie")).toBeTruthy();
    });

    it("con el teclado abierto la isla no suma la zona segura (queda a 12 px sobre el teclado)", async () => {
        await render(
            <TemaDePrueba esquema={esquema}>
                <Hoja />
            </TemaDePrueba>,
        );
        const abajo = () => StyleSheet.flatten(screen.getByTestId("hoja-pie").parent?.props.style).bottom as number;
        const sinTeclado = abajo();
        conTeclado(true);
        await render(
            <TemaDePrueba esquema={esquema}>
                <Hoja />
            </TemaDePrueba>,
        );
        expect(abajo()).toBeLessThanOrEqual(sinTeclado);
        expect(abajo()).toBe(12);
    });
});
