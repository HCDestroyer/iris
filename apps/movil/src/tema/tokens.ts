// Identidad de Iris (rediseño, nov. 2026) traducida a React Native desde `docs/marca/iris-tokens.css`.
// Es el único lugar con colores, espacios, radios, tipografía y duraciones de la app: las pantallas
// los leen de aquí o de `useTema()`, nunca un color crudo. Color principal índigo (#4F46E5; #818CF8
// en oscuro con texto #0B0F1A encima), estados con ícono + texto + color y ningún teal. La guía de
// la app está en `docs/ui/movil.md`.
import type { TonoEstado } from "@iris/sync/campo";

export interface Colores {
    primario: string;
    primarioPresionado: string;
    sobrePrimario: string;
    /** `--iris-primario-suave`: lo elegido (chip, botón de la isla) y el botón suave. Opaco. */
    primarioSuave: string;
    /** `--iris-primario-texto`: texto e ícono sobre `primarioSuave`. */
    primarioTexto: string;
    exito: string;
    info: string;
    advertencia: string;
    error: string;
    /** `--iris-tarjeta`: tarjetas, hojas y campos. */
    fondo: string;
    /** `--iris-fondo`: el lienzo de la app. */
    fondoSuave: string;
    /** `--iris-relleno`: relleno dentro de una tarjeta (botones redondos, campo deshabilitado). */
    fondoElevado: string;
    borde: string;
    /**
     * Borde de un campo de texto o de una opción sin elegir: 3:1 o más contra la tarjeta (WCAG
     * 1.4.11), que el `borde` de las tarjetas (1,2:1) no alcanza. Al enfocar pasa a `primario`.
     */
    bordeCampo: string;
    texto: string;
    textoSuave: string;
    textoTenue: string;
    tarjeta: string;
    vidrio: string;
    /** `--iris-telon`: el velo detrás de una hoja o un diálogo. */
    telon: string;
    /** Fondo de una insignia o aviso de cada tono: el `--iris-*-fondo` sobre la tarjeta (opaco). */
    fondoTono: Record<TonoEstado, string>;
    /** Borde de un aviso de cada tono: el tono al 30 % sobre la tarjeta. */
    bordeTono: Record<TonoEstado, string>;
    /** Texto e ícono de cada tono (título de un aviso, error de un campo): 4,5:1 sobre la tarjeta. */
    tono: Record<TonoEstado, string>;
    /** Texto de una insignia sobre su `fondoTono` (`--iris-*-insignia`: en oscuro, el tono 300). */
    insignia: Record<TonoEstado, string>;
}

/**
 * Colores de la app de campo, igual que `.campo-app` en `apps/web/app/campo/campo.css`: cada uno es
 * un `--iris-*` (o la mezcla de dos), sin colores nuevos. Todos opacos (`#rrggbb`).
 */
export interface ColoresCampo {
    /** Lienzo: `--iris-fondo` (#F4F6FB en claro, azul noche #0B0F1A en oscuro). */
    lienzo: string;
    /** Tarjetas y filas: `--iris-tarjeta`. */
    panel: string;
    /** Relleno de los botones redondos y del bloque de la hora: `--iris-relleno`. */
    panel2: string;
    /** Tarjeta de la siguiente orden: la tarjeta con borde índigo. */
    heroe: string;
    heroeBorde: string;
    /** Lo elegido (chip, botón de la isla, paso actual): índigo suave con texto índigo. */
    tinta: string;
    sobreTinta: string;
    /** Marca suave: pasos listos, «En sitio». */
    marcaSuave: string;
    marcaSuaveTexto: string;
    /** Aviso, info y error: el fondo del estado y un borde al 30 %. */
    avisoFondo: string;
    avisoBorde: string;
    infoFondo: string;
    infoBorde: string;
    errorFondo: string;
    errorBorde: string;
    /** Lo que falta del anillo de avance. */
    anillo: string;
    /** Isla de menú (sólida, como todo lo flotante). */
    isla: string;
    /** Color de la sombra de la isla y de los avisos. */
    sombra: string;
}

/**
 * Escala de espacios (múltiplos de 4). Entre bloques de una pantalla, `l` (16); dentro de una
 * tarjeta o una hoja, `m` (12); entre la etiqueta y su campo, 6. Un bloque nunca suma su margen al
 * de su contenedor: el aire lo pone el `gap` del que los contiene.
 */
export const ESPACIO = { xxs: 2, xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 } as const;

/**
 * Radios de Iris (`--iris-radio-*`): control (botón rectangular, campo, opción) 10 px; aviso
 * 14 px; tarjeta y hoja 22 px (la «isla grande» de la app de campo); píldora 999 px.
 */
export const RADIO = { control: 10, aviso: 14, tarjeta: 22, hoja: 22, isla: 22, pildora: 999 } as const;

/** Tipografía del sistema: tamaño, alto de línea y peso de cada uso (crece con la letra del teléfono). */
export const TIPO = {
    titulo: { fontSize: 24, lineHeight: 30, fontWeight: "700" },
    subtitulo: { fontSize: 18, lineHeight: 24, fontWeight: "600" },
    cuerpo: { fontSize: 15, lineHeight: 21, fontWeight: "400" },
    etiqueta: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
    pequeno: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
    seccion: { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 0.6 },
} as const;

/**
 * Duración de las animaciones (ms): solo donde ayudan (entrada de una vista, hoja, aviso, cambio de
 * la nube, pulsación) y siempre cortas. Con «Reducir movimiento» del teléfono no hay animación
 * (`useMovimiento()` de `tema.tsx`).
 */
export const MOVIMIENTO = { pulsacion: 120, rapido: 150, normal: 200, lento: 250 } as const;

/** Alto de un campo de texto y de un botón (dedo con guante). */
export const ALTO_CONTROL = 48;

export interface Tema {
    oscuro: boolean;
    colores: Colores;
    campo: ColoresCampo;
    /** Radio de un control (botón, campo, opción): `RADIO.control`. */
    radio: number;
    /** Radio de una tarjeta y de una hoja: `RADIO.tarjeta`. */
    radioTarjeta: number;
    fuenteMono: string;
}

/** `#rrggbb` → [r, g, b]. */
function rgb(hex: string): [number, number, number] {
    const n = Number.parseInt(hex.replace("#", ""), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `color-mix(in srgb, a pct%, b)` de dos colores `#rrggbb`. */
export function mezclar(a: string, b: string, pct: number): string {
    const [x, y] = [rgb(a), rgb(b)];
    const canal = (i: number) =>
        Math.round((x[i] ?? 0) * (pct / 100) + (y[i] ?? 0) * (1 - pct / 100))
            .toString(16)
            .padStart(2, "0");
    return `#${canal(0)}${canal(1)}${canal(2)}`;
}

/** Luminancia relativa (WCAG 2.2) de un `#rrggbb`. */
function luminancia(hex: string): number {
    const [r, g, b] = rgb(hex).map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contraste WCAG entre dos `#rrggbb` (1 a 21). */
export function contraste(a: string, b: string): number {
    const [x, y] = [luminancia(a), luminancia(b)].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
}

const TARJETA_CLARO = "#ffffff";
const TARJETA_OSCURO = "#121828";

/** Tonos de estado de un tema y sus fondos (`--iris-*` y `--iris-*-fondo`). */
function tonos(t: Record<TonoEstado, string>, fondos: Record<TonoEstado, string>, tarjeta: string) {
    const bordeTono = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, k === "neutral" ? mezclar(v, tarjeta, 22) : mezclar(v, tarjeta, 30)])) as Record<TonoEstado, string>;
    return { tono: t, fondoTono: fondos, bordeTono };
}

/** `--iris-*` del tema claro (tonos 600–800: 4,5:1 sobre la tarjeta y su fondo). */
export const CLARO: Colores = {
    primario: "#4f46e5",
    primarioPresionado: "#4338ca",
    sobrePrimario: "#ffffff",
    primarioSuave: "#eef2ff",
    primarioTexto: "#4338ca",
    exito: "#166534",
    info: "#0369a1",
    advertencia: "#92400e",
    error: "#b91c1c",
    fondo: TARJETA_CLARO,
    fondoSuave: "#f4f6fb",
    fondoElevado: "#f1f5f9",
    borde: "#e6e8f0",
    bordeCampo: "#8792a5",
    texto: "#0f172a",
    textoSuave: "#475569",
    textoTenue: "#5a6579",
    tarjeta: TARJETA_CLARO,
    vidrio: "#ffffff",
    telon: "rgba(15,23,42,0.45)",
    ...tonos(
        { neutral: "#334155", info: "#0369a1", success: "#166534", warning: "#92400e", error: "#b91c1c" },
        // `--iris-*-fondo` del claro.
        { neutral: "#f1f5f9", info: "#e0f2fe", success: "#dcfce7", warning: "#fef3c7", error: "#fee2e2" },
        TARJETA_CLARO,
    ),
    insignia: { neutral: "#334155", info: "#0369a1", success: "#166534", warning: "#92400e", error: "#b91c1c" },
};

/** `--iris-*` del tema oscuro: azul noche, nunca negro; índigo 400 con texto #0B0F1A encima. */
export const OSCURO: Colores = {
    primario: "#818cf8",
    primarioPresionado: "#a5b4fc",
    sobrePrimario: "#0b0f1a",
    // `rgb(129 140 248 / .14)` sobre la tarjeta, opaco.
    primarioSuave: mezclar("#818cf8", TARJETA_OSCURO, 14),
    primarioTexto: "#a5b4fc",
    exito: "#4ade80",
    info: "#38bdf8",
    advertencia: "#fbbf24",
    error: "#f87171",
    fondo: TARJETA_OSCURO,
    fondoSuave: "#0b0f1a",
    fondoElevado: "#1a2236",
    borde: "#222a40",
    bordeCampo: "#5b6782",
    texto: "#e2e8f0",
    textoSuave: "#a3b0c2",
    textoTenue: "#8a96aa",
    tarjeta: TARJETA_OSCURO,
    vidrio: "#18203a",
    telon: "rgba(0,0,0,0.62)",
    ...tonos(
        { neutral: "#cbd5e1", info: "#38bdf8", success: "#4ade80", warning: "#fbbf24", error: "#f87171" },
        // `--iris-*-fondo` del oscuro (el tono al 13–14 %) sobre la tarjeta, opacos.
        {
            neutral: "#1f2840",
            info: mezclar("#38bdf8", TARJETA_OSCURO, 14),
            success: mezclar("#4ade80", TARJETA_OSCURO, 13),
            warning: mezclar("#fbbf24", TARJETA_OSCURO, 13),
            error: mezclar("#f87171", TARJETA_OSCURO, 14),
        },
        TARJETA_OSCURO,
    ),
    insignia: { neutral: "#cbd5e1", info: "#7dd3fc", success: "#86efac", warning: "#fde68a", error: "#fca5a5" },
};

/** Los colores de la app de campo desde los tokens del tema, como `.campo-app` de la web. */
export function coloresCampo(c: Colores, oscuro: boolean): ColoresCampo {
    return {
        lienzo: c.fondoSuave,
        panel: c.tarjeta,
        panel2: c.fondoElevado,
        heroe: c.tarjeta,
        heroeBorde: c.primario,
        tinta: c.primarioSuave,
        sobreTinta: c.primarioTexto,
        marcaSuave: c.primarioSuave,
        marcaSuaveTexto: c.primarioTexto,
        avisoFondo: c.fondoTono.warning,
        avisoBorde: c.bordeTono.warning,
        infoFondo: c.fondoTono.info,
        infoBorde: c.bordeTono.info,
        errorFondo: c.fondoTono.error,
        errorBorde: c.bordeTono.error,
        anillo: c.fondoElevado,
        isla: c.tarjeta,
        sombra: oscuro ? "#000000" : c.texto,
    };
}

const CAMPO_CLARO = coloresCampo(CLARO, false);
const CAMPO_OSCURO = coloresCampo(OSCURO, true);
const TEMA_CLARO: Tema = { oscuro: false, colores: CLARO, campo: CAMPO_CLARO, radio: RADIO.control, radioTarjeta: RADIO.tarjeta, fuenteMono: "monospace" };
const TEMA_OSCURO: Tema = { ...TEMA_CLARO, oscuro: true, colores: OSCURO, campo: CAMPO_OSCURO };

export function crearTema(oscuro: boolean): Tema {
    return oscuro ? TEMA_OSCURO : TEMA_CLARO;
}

/**
 * Colores de lo que va encima del mapa («Mi ruta de hoy»). El fondo son calles claras también en
 * oscuro (solo se atenúan), así que las paradas llevan siempre los tonos del tema claro con borde
 * blanco; el recorrido sí cambia, y en oscuro lleva un borde claro para separarse de las calles.
 */
export interface ColoresMapa {
    /** Donde falta el dibujo de las calles (sin señal). */
    fondo: string;
    porHacer: string;
    bordePorHacer: string;
    hecho: string;
    parada: string;
    hecha: string;
    fallida: string;
    salida: string;
    yo: string;
    /** Tinta y borde de las marcas. */
    tinta: string;
    haloSiguiente: string;
    haloYo: string;
}

export function coloresMapa(oscuro: boolean): ColoresMapa {
    return {
        fondo: oscuro ? OSCURO.fondoElevado : CLARO.borde,
        porHacer: oscuro ? OSCURO.primario : CLARO.primario,
        bordePorHacer: oscuro ? OSCURO.texto : CLARO.tarjeta,
        hecho: CLARO.textoSuave,
        parada: CLARO.primario,
        hecha: CLARO.exito,
        fallida: CLARO.error,
        salida: CLARO.texto,
        yo: CLARO.info,
        tinta: CLARO.tarjeta,
        haloSiguiente: "rgba(79,70,229,0.28)",
        haloYo: "rgba(3,105,161,0.22)",
    };
}
