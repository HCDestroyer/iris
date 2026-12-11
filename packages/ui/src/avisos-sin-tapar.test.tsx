import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccionFija } from "./componentes/accion-fija";
import { desplazamientoAvisos, type CajaAviso } from "./componentes/avisos-sin-tapar";
import { FranjaFicha } from "./componentes/franja-ficha";
import { PanelBarraAccion } from "./componentes/panel-barra-accion";
import { BarraNavegacion } from "./componentes/barra-navegacion";
import { BarraGuardar } from "./componentes/formulario-pagina";

const caja = (top: number, bottom: number, left = 0, right = 390): CajaAviso => ({ top, bottom, left, right });

describe("desplazamientoAvisos", () => {
    const telefono = { izquierda: 16, derecha: 374, altoVentana: 844, alto: 56 } as const;

    it("sin obstáculos se queda en su base", () => {
        expect(desplazamientoAvisos({ ...telefono, lado: "abajo", base: 16, obstaculos: [] })).toBe(16);
    });

    it("sube por encima de la barra de navegación y de la barra de acción del teléfono", () => {
        // Barra de navegación (772–832) y barra de acción encima (692–764).
        const obstaculos = [caja(772, 832), caja(692, 764)];
        const d = desplazamientoAvisos({ ...telefono, lado: "abajo", base: 16, obstaculos });
        expect(d).toBe(844 - 692 + 8);
        const abajoDelAviso = 844 - d;
        expect(abajoDelAviso).toBeLessThanOrEqual(692);
    });

    it("ignora lo que no está en su columna (la isla dinámica a la izquierda del aviso)", () => {
        const d = desplazamientoAvisos({ lado: "abajo", base: 16, alto: 64, izquierda: 908, derecha: 1264, altoVentana: 800, obstaculos: [caja(700, 776, 500, 900)] });
        expect(d).toBe(16);
    });

    it("los de arriba bajan por debajo de lo que tapan", () => {
        const d = desplazamientoAvisos({ ...telefono, lado: "arriba", base: 4, obstaculos: [caja(40, 120)] });
        expect(d).toBe(128);
    });

    it("si no cabe en la ventana vuelve a la base", () => {
        expect(desplazamientoAvisos({ ...telefono, lado: "abajo", base: 16, obstaculos: [caja(10, 840)] })).toBe(16);
    });
});

describe("piezas que el aviso no tapa", () => {
    it("llevan data-avisos-evitar", () => {
        const piezas = [
            <AccionFija key="a" etiqueta="Acciones">
                <span>Cerrar</span>
            </AccionFija>,
            <PanelBarraAccion key="b" etiqueta="Acciones del ajuste">
                <span>Guardar</span>
            </PanelBarraAccion>,
            <BarraNavegacion key="c" etiqueta="Accesos rápidos">
                <span>Inicio</span>
            </BarraNavegacion>,
            <BarraGuardar key="d" />,
            <FranjaFicha key="e" titulo="OT-000042" />,
        ];
        for (const pieza of piezas) {
            expect(renderToStaticMarkup(pieza)).toContain('data-avisos-evitar=""');
        }
    });
});
