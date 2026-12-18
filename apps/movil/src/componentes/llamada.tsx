// Componentes de la llamada por la empresa (E4c, maqueta aprobada: pantallas 25, 26 y 33), espejo de
// `PantallaCompleta`, `ControlesLlamada`, `ControlLlamada` y `TecladoTelefono` de `@iris/ui`:
//  - `PantallaLlamadaCompleta`: la llamada tapa toda la app (`Modal` de React Native, como `Dialogo`).
//    El «Atrás» de Android no la cierra ni cuelga: la llamada solo termina con «Colgar».
//  - `ControlLlamada`: botón redondo de 64 px con su texto debajo; `activo` (silenciado, altavoz,
//    teclado) con fondo índigo suave y `selected`; `peligro` (colgar) en rojo.
//  - `TecladoTelefono`: los 12 dígitos en cuadrícula de 3, de 64 px, con su nombre para el lector.
//  - `AnilloLlamando`: las iniciales con un anillo que late mientras suena; quieto con «Reducir movimiento».
// Como el resto de `src/componentes`: medidas táctiles en `style`, colores del tema, ícono + texto.
import type { LucideIcon } from "lucide-react-native";
import { useEffect, type ReactNode } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMovimiento, useTema } from "../tema/tema";
import { ESPACIO, TIPO } from "../tema/tokens";
import { Tocable } from "./index";

/** Lado de los botones de la llamada y del teclado (más que los 44 px mínimos: se usan sin mirar). */
export const LADO_CONTROL_LLAMADA = 64;

export function PantallaLlamadaCompleta({ etiqueta, children, testID }: { etiqueta: string; children: ReactNode; testID?: string }) {
    const { campo } = useTema();
    const margen = useSafeAreaInsets();
    return (
        // `onRequestClose` sin cerrar: con una llamada viva, «Atrás» no hace nada (colgar es explícito).
        <Modal visible transparent={false} animationType="none" statusBarTranslucent onRequestClose={() => undefined}>
            <View
                accessibilityViewIsModal
                accessibilityLabel={etiqueta}
                testID={testID}
                style={[estilos.pantalla, { backgroundColor: campo.lienzo, paddingTop: margen.top + ESPACIO.xl, paddingBottom: margen.bottom + ESPACIO.xl }]}
            >
                {children}
            </View>
        </Modal>
    );
}

export function ControlLlamada({
    icono: Icono,
    etiqueta,
    alPresionar,
    activo = false,
    peligro = false,
    exito = false,
    deshabilitado = false,
    testID,
}: {
    icono: LucideIcon;
    etiqueta: string;
    alPresionar: () => void;
    activo?: boolean;
    peligro?: boolean;
    /** «Contestar» de una entrante: verde (el color de contestar de todos los teléfonos). */
    exito?: boolean;
    deshabilitado?: boolean;
    testID?: string;
}) {
    const { colores, campo } = useTema();
    const fondo = peligro ? colores.error : exito ? colores.exito : activo ? colores.primarioSuave : campo.panel2;
    const tinta = peligro ? "#FFFFFF" : exito ? colores.sobrePrimario : deshabilitado ? colores.textoTenue : activo ? colores.primarioTexto : colores.texto;
    return (
        <View style={estilos.control}>
            <Tocable
                etiqueta={etiqueta}
                alPresionar={alPresionar}
                deshabilitado={deshabilitado}
                {...(peligro || exito ? {} : { seleccionado: activo })}
                {...(testID ? { testID } : {})}
                estilo={[estilos.redondo, { backgroundColor: fondo }]}
            >
                <Icono size={26} color={tinta} strokeWidth={activo ? 2.4 : 2} />
            </Tocable>
            <Text style={[estilos.textoControl, { color: deshabilitado ? colores.textoTenue : colores.textoSuave }]}>{etiqueta}</Text>
        </View>
    );
}

/** Fila de controles (silenciar, altavoz, teclado) repartidos a lo ancho. */
export function ControlesLlamada({ children }: { children: ReactNode }) {
    return <View style={estilos.controles}>{children}</View>;
}

const TECLAS: readonly { digito: string; letras: string }[] = [
    { digito: "1", letras: "" },
    { digito: "2", letras: "ABC" },
    { digito: "3", letras: "DEF" },
    { digito: "4", letras: "GHI" },
    { digito: "5", letras: "JKL" },
    { digito: "6", letras: "MNO" },
    { digito: "7", letras: "PQRS" },
    { digito: "8", letras: "TUV" },
    { digito: "9", letras: "WXYZ" },
    { digito: "*", letras: "" },
    { digito: "0", letras: "+" },
    { digito: "#", letras: "" },
];

const NOMBRE_TECLA: Record<string, string> = { "*": "Asterisco", "#": "Numeral" };

export function TecladoTelefono({ etiqueta, alTocar, deshabilitado = false, testID }: { etiqueta: string; alTocar: (digito: string) => void; deshabilitado?: boolean; testID?: string }) {
    const { colores, campo } = useTema();
    return (
        <View accessibilityLabel={etiqueta} testID={testID} style={estilos.teclado}>
            {TECLAS.map((t) => (
                <Tocable
                    key={t.digito}
                    etiqueta={NOMBRE_TECLA[t.digito] ?? t.digito}
                    alPresionar={() => alTocar(t.digito)}
                    deshabilitado={deshabilitado}
                    testID={`tecla-${t.digito}`}
                    estilo={[estilos.tecla, { backgroundColor: campo.panel2 }]}
                >
                    <Text style={[estilos.digito, { color: deshabilitado ? colores.textoTenue : colores.texto }]}>{t.digito}</Text>
                    {t.letras ? <Text style={[estilos.letras, { color: colores.textoSuave }]}>{t.letras}</Text> : null}
                </Tocable>
            ))}
        </View>
    );
}

export function AnilloLlamando({ iniciales, latiendo }: { iniciales: string; latiendo: boolean }) {
    const { colores } = useTema();
    const { reducido, d } = useMovimiento();
    const escala = useSharedValue(1);
    const anima = latiendo && !reducido;
    useEffect(() => {
        if (!anima) {
            cancelAnimation(escala);
            escala.value = 1;
            return;
        }
        escala.value = withRepeat(withTiming(1.12, { duration: d.lento * 4, easing: Easing.inOut(Easing.ease) }), -1, true);
        return () => cancelAnimation(escala);
    }, [anima, escala, d.lento]);
    const latido = useAnimatedStyle(() => ({ transform: [{ scale: escala.value }] }));
    return (
        <View importantForAccessibility="no-hide-descendants" style={estilos.anillo}>
            {latiendo ? <Animated.View testID="anillo-latido" style={[estilos.halo, { backgroundColor: colores.primarioSuave }, latido]} /> : null}
            <View style={[estilos.avatar, { backgroundColor: colores.primarioSuave }]}>
                <Text style={[estilos.iniciales, { color: colores.primarioTexto }]}>{iniciales}</Text>
            </View>
        </View>
    );
}

const estilos = StyleSheet.create({
    pantalla: { flex: 1, paddingHorizontal: ESPACIO.xl, gap: ESPACIO.l },
    control: { alignItems: "center", gap: ESPACIO.xs, minWidth: 80 },
    redondo: { width: LADO_CONTROL_LLAMADA, height: LADO_CONTROL_LLAMADA, minHeight: LADO_CONTROL_LLAMADA, borderRadius: LADO_CONTROL_LLAMADA / 2, alignItems: "center", justifyContent: "center" },
    textoControl: { fontSize: TIPO.pequeno.fontSize, fontWeight: "600", textAlign: "center" },
    controles: { flexDirection: "row", justifyContent: "space-evenly", alignItems: "flex-start" },
    teclado: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: ESPACIO.xl, rowGap: ESPACIO.m, alignSelf: "center", maxWidth: LADO_CONTROL_LLAMADA * 3 + ESPACIO.xl * 2 + 2 },
    tecla: { width: LADO_CONTROL_LLAMADA, height: LADO_CONTROL_LLAMADA, minHeight: LADO_CONTROL_LLAMADA, borderRadius: LADO_CONTROL_LLAMADA / 2, alignItems: "center", justifyContent: "center" },
    digito: { fontSize: 26, fontWeight: "600", lineHeight: 30 },
    letras: { fontSize: 10, fontWeight: "700", letterSpacing: 1 },
    anillo: { width: 112, height: 112, alignItems: "center", justifyContent: "center", alignSelf: "center" },
    halo: { position: "absolute", width: 112, height: 112, borderRadius: 56, opacity: 0.6 },
    avatar: { width: 80, height: 80, borderRadius: 40, alignItems: "center", justifyContent: "center" },
    iniciales: { fontSize: 26, fontWeight: "700" },
});
