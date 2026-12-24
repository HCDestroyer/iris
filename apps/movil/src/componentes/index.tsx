// Componentes de la app nativa con la identidad Horus: el equivalente de `@iris/ui` en React Native.
// Por dentro son HeroUI Native (Uniwind) con el tema de `src/global.css`; los nombres y las props
// no cambiaron, así que las pantallas siguen igual. Las pantallas no usan `Pressable`, `TextInput`
// ni `Modal` crudos ni importan de `heroui-native`: pasan por aquí (regla 10 del repo, en RN).
//
// - Las medidas táctiles (44 px los botones y las opciones, 48 px los campos) van en `style`, no solo
//   en clases: son la regla que se prueba y no dependen del compilador de Uniwind.
// - Los íconos son de Lucide y toman el color de `useTema()` (los mismos `--hx-*`).
// - `accent` es la marca (índigo) y nunca un estado; «info» es el celeste de Iris (`bg-suave-info`).
// - Colores, espacios, radios, tipografía y duraciones salen de `src/tema/tokens.ts` (guía: `docs/ui/movil.md`).
import type { TonoEstado } from "@iris/sync/campo";
// Importes por componente (no desde la raíz de `heroui-native`): el bundle solo lleva lo que se usa.
import { Alert } from "heroui-native/alert";
import { Button } from "heroui-native/button";
import { Card } from "heroui-native/card";
import { Chip } from "heroui-native/chip";
import { Description } from "heroui-native/description";
import { FieldError } from "heroui-native/field-error";
import { Input } from "heroui-native/input";
import { InputGroup } from "heroui-native/input-group";
import { InputOTP } from "heroui-native/input-otp";
import { Label } from "heroui-native/label";
import { PressableFeedback } from "heroui-native/pressable-feedback";
import { Radio } from "heroui-native/radio";
import { Skeleton } from "heroui-native/skeleton";
import { RadioGroup } from "heroui-native/radio-group";
import { Spinner } from "heroui-native/spinner";
import { Switch } from "heroui-native/switch";
import { TextField } from "heroui-native/text-field";
import { Toast, useToast } from "heroui-native/toast";
import { CircleAlert, CircleCheck, Eye, EyeOff, FlaskConical, Info, TriangleAlert, X, type LucideIcon } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { useMovimiento, useTema } from "../tema/tema";
import { ALTO_CONTROL, ESPACIO, RADIO, TIPO } from "../tema/tokens";

/** Alto mínimo de cualquier zona táctil (WCAG 2.5.8 y guía de Iris: 44 px; con guante, más). */
export const ZONA_TACTIL = 44;
/** Alto de todo campo de texto de la app (login, contraseña, búsqueda, notas): 48 px. */
export const ALTO_CAMPO = ALTO_CONTROL;
/** Tamaño de los iconos dentro de un campo (sobre, candado, lupa, ojo). */
export const TAMANO_ICONO_CAMPO = 20;

export type Variante = "primario" | "tinta" | "secundario" | "fantasma" | "peligro";

const VARIANTE_HEROUI = { primario: "primary", tinta: "primary", secundario: "outline", fantasma: "ghost", peligro: "danger" } as const;

export interface PropsBoton {
    children: ReactNode;
    alPresionar: () => void;
    variante?: Variante;
    icono?: LucideIcon;
    deshabilitado?: boolean;
    cargando?: boolean;
    /** Texto para lectores de pantalla (y para las pruebas) si el visible no basta. */
    etiqueta?: string;
    estilo?: StyleProp<ViewStyle>;
    testID?: string;
}

/**
 * HeroUI `Button` con la esquina de Iris (10 px; las pantallas lo hacen píldora en la acción
 * principal) y 48 px de alto (dedo con guante). El texto puede ocupar dos líneas: el alto crece,
 * nunca se corta. `tinta` es la acción principal de la app de campo: índigo, como en el panel.
 */
export function Boton({ children, alPresionar, variante = "primario", icono: Icono, deshabilitado, cargando, etiqueta, estilo, testID }: PropsBoton) {
    const { colores } = useTema();
    const texto =
        variante === "primario"
            ? colores.sobrePrimario
            : variante === "tinta"
              ? colores.sobrePrimario
              : variante === "peligro"
                ? colores.fondo
                : variante === "secundario"
                  ? colores.texto
                  : colores.primario;
    const inactivo = deshabilitado === true || cargando === true;
    return (
        <Button
            variant={VARIANTE_HEROUI[variante]}
            isDisabled={inactivo}
            onPress={alPresionar}
            accessibilityLabel={etiqueta}
            accessibilityState={{ disabled: inactivo, busy: cargando === true }}
            testID={testID}
            className="h-auto rounded-lg px-4 py-2"
            // «Tinta» (acción principal de la app de campo): el índigo de la marca, como en el panel.
            style={[estilos.boton, variante === "tinta" ? { backgroundColor: colores.primario } : null, variante === "secundario" ? { borderColor: colores.bordeCampo } : null, estilo]}
        >
            {cargando ? <Spinner size="sm" color={texto} /> : Icono ? <Icono color={texto} size={18} /> : null}
            <Button.Label className={variante === "fantasma" ? "shrink text-center font-semibold text-accent" : "shrink text-center font-semibold"} style={{ color: texto }}>
                {children}
            </Button.Label>
        </Button>
    );
}

/**
 * Botón solo con icono (escanear junto a un campo, linterna): 48 × 48 px y nombre accesible
 * obligatorio, porque no hay texto visible. `seleccionado` lo marca encendido (linterna).
 */
export function BotonIcono({
    icono: Icono,
    etiqueta,
    alPresionar,
    variante = "secundario",
    seleccionado,
    colorIcono,
    testID,
}: {
    icono: LucideIcon;
    etiqueta: string;
    alPresionar: () => void;
    variante?: Variante;
    /** Para un interruptor (linterna): `selected` accesible. */
    seleccionado?: boolean;
    /** Color del icono si va sobre un fondo propio (el visor de la cámara). */
    colorIcono?: string;
    testID?: string;
}) {
    const { colores } = useTema();
    const color = colorIcono ?? (variante === "primario" ? colores.sobrePrimario : variante === "fantasma" ? colores.primario : colores.texto);
    return (
        <Button
            variant={VARIANTE_HEROUI[variante]}
            isIconOnly
            onPress={alPresionar}
            accessibilityLabel={etiqueta}
            accessibilityState={seleccionado === undefined ? undefined : { selected: seleccionado }}
            testID={testID}
            className="rounded-lg"
            style={estilos.botonIcono}
        >
            <Icono color={color} size={22} />
        </Button>
    );
}

export interface PropsCampo extends Omit<TextInputProps, "style" | "onChangeText" | "value"> {
    etiqueta: string;
    valor: string;
    alCambiar: (texto: string) => void;
    error?: string | undefined;
    ayuda?: string;
    /** Unidad que se ve a la derecha (dBm, m…). */
    sufijo?: string | null | undefined;
    /** Icono a la izquierda (Lucide), p. ej. el candado de la contraseña. */
    icono?: LucideIcon;
    /** Contraseña: oculta lo escrito y lleva el ojo para mostrarlo u ocultarlo (48 px). */
    secreto?: boolean;
    /** Qué se oculta, para el nombre del ojo («Mostrar la clave»); por defecto «contraseña». */
    nombreSecreto?: string;
    /** La etiqueta ya se ve encima (el encabezado de un punto del checklist): solo queda como nombre accesible. */
    ocultarEtiqueta?: boolean;
    testID?: string;
}

/**
 * Estilo de la caja de un campo según su estado (una sola regla para todos los campos): borde de
 * 1 px con 3:1 contra la tarjeta; enfocado, 2 px índigo (el único campo destacado); con error, 2 px
 * rojo; deshabilitado, relleno gris con el texto tenue (sin la opacidad que lo hacía ilegible).
 */
export function estiloCaja(c: ReturnType<typeof useTema>["colores"], estado: { enfocado: boolean; invalido: boolean; deshabilitado: boolean }): ViewStyle & { color: string } {
    if (estado.deshabilitado) {
        return { borderWidth: 1, borderColor: c.borde, backgroundColor: c.fondoElevado, color: c.textoSuave };
    }
    return {
        borderWidth: estado.enfocado || estado.invalido ? 2 : 1,
        borderColor: estado.invalido ? c.error : estado.enfocado ? c.primario : c.bordeCampo,
        backgroundColor: c.tarjeta,
        color: c.texto,
    };
}

/**
 * HeroUI `TextField`: etiqueta visible encima, ayuda y error debajo del campo (icono + texto + color,
 * nunca solo color), foco visible y deshabilitado legible (`estiloCaja`). Con `secreto`, el ojo para
 * mostrar u ocultar la contraseña.
 */
export function Campo({ etiqueta, valor, alCambiar, error, ayuda, sufijo, icono: Icono, secreto = false, nombreSecreto = "contraseña", editable, ocultarEtiqueta = false, testID, onFocus, onBlur, ...resto }: PropsCampo) {
    const { colores } = useTema();
    const invalido = Boolean(error);
    const deshabilitado = editable === false;
    const [visible, setVisible] = useState(false);
    const [enfocado, setEnfocado] = useState(false);
    const caja = estiloCaja(colores, { enfocado, invalido, deshabilitado });
    return (
        <TextField isInvalid={invalido} className="gap-1.5" style={estilos.campo}>
            {ocultarEtiqueta ? null : (
                <Label>
                    <Label.Text className="text-sm font-semibold text-foreground" style={[TIPO.etiqueta, { color: colores.texto }]}>
                        {etiqueta}
                    </Label.Text>
                </Label>
            )}
            {/*
              * `InputGroup` de HeroUI Native: el icono (adorno inicial) y la unidad o el ojo (adorno
              * final) van dentro de la caja, centrados, y la caja ocupa todo el ancho. HeroUI mide los
              * adornos y le da ese relleno al texto (nunca se monta encima).
              */}
            <InputGroup testID={testID ? `${testID}-caja` : undefined}>
                {Icono ? (
                    <InputGroup.Prefix isDecorative style={estilos.adornoInicio} testID={testID ? `${testID}-icono` : undefined}>
                        <Icono size={TAMANO_ICONO_CAMPO} color={invalido ? colores.error : colores.textoSuave} />
                    </InputGroup.Prefix>
                ) : null}
                <InputGroup.Input
                    accessibilityLabel={etiqueta}
                    accessibilityState={deshabilitado ? { disabled: true } : undefined}
                    value={valor}
                    onChangeText={alCambiar}
                    editable={editable}
                    onFocus={(e) => {
                        setEnfocado(true);
                        onFocus?.(e);
                    }}
                    onBlur={(e) => {
                        setEnfocado(false);
                        onBlur?.(e);
                    }}
                    placeholderTextColor={colores.textoTenue}
                    secureTextEntry={secreto && !visible}
                    testID={testID}
                    className="text-base"
                    style={[estilos.entrada, caja]}
                    // Una contraseña nunca pasa por el corrector ni el diccionario del teclado.
                    {...(secreto ? { autoCorrect: false, spellCheck: false, autoCapitalize: "none" as const } : {})}
                    {...resto}
                />
                {sufijo || secreto ? (
                    <InputGroup.Suffix style={secreto ? estilos.adornoFinBoton : estilos.adornoFin} testID={testID ? `${testID}-fin` : undefined}>
                        {sufijo ? <Text className="text-sm text-muted">{sufijo}</Text> : null}
                        {secreto ? (
                            <Tocable
                                etiqueta={visible ? `Ocultar ${nombreSecreto}` : `Mostrar ${nombreSecreto}`}
                                seleccionado={visible}
                                deshabilitado={deshabilitado}
                                alPresionar={() => setVisible((v) => !v)}
                                estilo={estilos.ojo}
                            >
                                {visible ? <EyeOff size={TAMANO_ICONO_CAMPO} color={colores.textoSuave} /> : <Eye size={TAMANO_ICONO_CAMPO} color={colores.textoSuave} />}
                            </Tocable>
                        ) : null}
                    </InputGroup.Suffix>
                ) : null}
            </InputGroup>
            {ayuda && !invalido ? (
                <Description className="text-[13px] text-muted" style={[TIPO.pequeno, { color: colores.textoSuave }]}>
                    {ayuda}
                </Description>
            ) : null}
            {invalido ? (
                <View style={estilos.filaError}>
                    <CircleAlert size={16} color={colores.error} />
                    <FieldError accessible accessibilityRole="alert" className="text-[13px] font-medium" style={estilos.encoger}>
                        {error}
                    </FieldError>
                </View>
            ) : null}
        </TextField>
    );
}

/**
 * Código de verificación de 6 dígitos: el `InputOTP` de HeroUI Native (una casilla por dígito, pegar
 * el código completo y autocompletar `one-time-code`). Error en línea con icono + texto + color.
 */
export function CampoCodigo({
    etiqueta,
    valor,
    alCambiar,
    alCompletar,
    error,
    largo = 6,
    ocultarEtiqueta = false,
}: {
    etiqueta: string;
    valor: string;
    alCambiar: (texto: string) => void;
    alCompletar?: (codigo: string) => void;
    error?: string | undefined;
    largo?: number;
    /** La etiqueta ya se ve como título junto al campo: solo queda como nombre accesible. */
    ocultarEtiqueta?: boolean;
}) {
    const { colores } = useTema();
    return (
        <View style={estilos.campo}>
            {ocultarEtiqueta ? null : (
                <Text className="text-sm font-semibold text-foreground" style={{ color: colores.texto }}>
                    {etiqueta}
                </Text>
            )}
            <InputOTP
                maxLength={largo}
                value={valor}
                onChange={(t) => alCambiar(t.replace(/\D/g, ""))}
                {...(alCompletar ? { onComplete: alCompletar } : {})}
                isInvalid={Boolean(error)}
                inputMode="numeric"
                pasteTransformer={(t) => t.replace(/\D/g, "").slice(0, largo)}
                textInputProps={{ accessibilityLabel: etiqueta, autoComplete: "one-time-code", textContentType: "oneTimeCode", autoFocus: true, testID: "campo-codigo" }}
            >
                <InputOTP.Group style={estilos.casillas}>
                    {Array.from({ length: largo }, (_, i) => (
                        <InputOTP.Slot key={i} index={i} style={[estilos.casilla, { borderColor: error ? colores.error : colores.bordeCampo }]} />
                    ))}
                </InputOTP.Group>
            </InputOTP>
            {error ? (
                <View style={estilos.filaError}>
                    <CircleAlert size={16} color={colores.error} />
                    <Text accessibilityRole="alert" style={[estilos.textoError, { color: colores.error }]}>
                        {error}
                    </Text>
                </View>
            ) : null}
        </View>
    );
}

/**
 * HeroUI `Card` (sólida, borde de 1 px): título, descripción y cuerpo. Radio de 22 px
 * (`RADIO.tarjeta`, como `.campo-app` del panel), sobre el panel del tema. Nunca una tarjeta dentro
 * de otra: lo de adentro se separa con una línea (`Seccion`), no con otra caja.
 */
export function Tarjeta({ titulo, descripcion, children, accion, testID }: { titulo?: string; descripcion?: string; children?: ReactNode; accion?: ReactNode; testID?: string }) {
    const { campo, colores, radioTarjeta } = useTema();
    return (
        <Card
            testID={testID}
            className="gap-3 rounded-card border border-border bg-surface p-4"
            style={{ borderRadius: radioTarjeta, backgroundColor: campo.panel, borderColor: colores.borde }}
        >
            {titulo || accion ? (
                <Card.Header className="flex-row items-start justify-between gap-2">
                    <View style={estilos.flex}>
                        {titulo ? (
                            <Card.Title accessibilityRole="header" className="text-lg font-semibold text-foreground">
                                {titulo}
                            </Card.Title>
                        ) : null}
                        {descripcion ? <Card.Description className="text-[13px] text-muted">{descripcion}</Card.Description> : null}
                    </View>
                    {accion}
                </Card.Header>
            ) : null}
            {children ? <Card.Body className="gap-3">{children}</Card.Body> : null}
        </Card>
    );
}

/** Color de HeroUI de cada tono (HeroUI no tiene «info»: va con el azul de Horus por clase). */
const CHIP_COLOR = { neutral: "default", info: "default", success: "success", warning: "warning", error: "danger" } as const;
const CHIP_CLASE: Record<TonoEstado, string> = {
    neutral: "self-start bg-default",
    info: "self-start bg-suave-info",
    success: "self-start bg-suave-success",
    warning: "self-start bg-suave-warning",
    error: "self-start bg-suave-danger",
};

/**
 * HeroUI `Chip` suave: estado con icono + texto + color (nunca solo color). Fondo `--iris-*-fondo`
 * y texto `--iris-*-insignia` (en oscuro, el tono 300: 7:1 o más sobre su fondo).
 */
export function Insignia({ tono, icono: Icono, texto, testID }: { tono: TonoEstado; icono: LucideIcon; texto: string; testID?: string }) {
    const { colores } = useTema();
    return (
        <Chip testID={testID} variant="soft" color={CHIP_COLOR[tono]} size="sm" className={CHIP_CLASE[tono]} style={[estilos.insignia, { backgroundColor: colores.fondoTono[tono] }]}>
            <Icono color={colores.insignia[tono]} size={14} />
            <Chip.Label className="text-[13px] font-semibold" style={{ color: colores.insignia[tono] }}>
                {texto}
            </Chip.Label>
        </Chip>
    );
}

/**
 * «Demo» cuando la empresa activa es de prueba (`empresaActiva.demo` de `GET /yo`): la insignia de
 * atención con su ícono, en el encabezado, para que nadie la confunda con la operación real. Su
 * nombre accesible dice que los datos son ficticios y que no sale nada.
 */
export function InsigniaDemo() {
    return (
        <View accessible accessibilityRole="text" accessibilityLabel="Instalación de demostración. Datos ficticios: no sale ningún mensaje, correo ni aviso." testID="insignia-demo">
            <Insignia tono="warning" icono={FlaskConical} texto="Demo" testID="insignia-demo-chip" />
        </View>
    );
}

const ALERTA_ESTADO = { neutral: "default", info: "default", success: "success", warning: "warning", error: "danger" } as const;
const ALERTA_CLASE: Record<TonoEstado, string> = {
    neutral: "rounded-lg border border-border bg-default",
    info: "rounded-lg border border-info bg-suave-info",
    success: "rounded-lg border border-success bg-suave-success",
    warning: "rounded-lg border border-warning bg-suave-warning",
    error: "rounded-lg border border-danger bg-suave-danger",
};

/**
 * HeroUI `Alert` con los colores de estado de Iris: fondo `--iris-*-fondo` (opaco, el mismo en
 * cualquier lienzo), borde del tono al 30 %, ícono y título en el tono y el detalle en el color del
 * texto (4,5:1 en claro y oscuro). Siempre ícono + texto + color; si no se pasa ícono, va el del tono.
 */
export function Aviso({
    tono,
    titulo,
    children,
    icono: Icono,
    accion,
    testID,
}: {
    tono: TonoEstado;
    titulo: string;
    children?: ReactNode;
    icono?: LucideIcon;
    accion?: ReactNode;
    testID?: string;
}) {
    const { colores } = useTema();
    const IconoTono = Icono ?? ICONO_AVISO[tono];
    return (
        <Alert
            testID={testID}
            status={ALERTA_ESTADO[tono]}
            role={tono === "error" ? "alert" : "summary"}
            className={ALERTA_CLASE[tono]}
            style={[estilos.aviso, { backgroundColor: colores.fondoTono[tono], borderColor: colores.bordeTono[tono] }]}
        >
            <Alert.Indicator>
                <IconoTono color={colores.tono[tono]} size={18} />
            </Alert.Indicator>
            <Alert.Content className="gap-1.5">
                <Alert.Title className="text-[15px] font-semibold" style={{ color: colores.tono[tono] }}>
                    {titulo}
                </Alert.Title>
                {typeof children === "string" ? <Texto>{children}</Texto> : children}
                {accion ? <View style={estilos.accionAviso}>{accion}</View> : null}
            </Alert.Content>
        </Alert>
    );
}

export function Texto({ children, suave, mono, negrita, estilo, testID }: { children: ReactNode; suave?: boolean; mono?: boolean; negrita?: boolean; estilo?: StyleProp<TextStyle>; testID?: string }) {
    const { colores, fuenteMono } = useTema();
    return (
        <Text
            testID={testID}
            className={suave ? "text-[15px] leading-[21px] text-muted" : "text-[15px] leading-[21px] text-foreground"}
            style={[{ color: suave ? colores.textoSuave : colores.texto }, mono ? { fontFamily: fuenteMono } : null, negrita ? estilos.negrita : null, estilo]}
        >
            {children}
        </Text>
    );
}

export function Titulo({ children }: { children: ReactNode }) {
    const { colores } = useTema();
    return (
        <Text accessibilityRole="header" className="text-2xl font-semibold tracking-tight text-foreground" style={[estilos.titulo, { color: colores.texto }]}>
            {children}
        </Text>
    );
}

export interface Opcion<T extends string> {
    valor: T;
    etiqueta: string;
    detalle?: string;
    icono?: LucideIcon;
}

/**
 * HeroUI `RadioGroup`: botones en fila (pocas) o en columna (muchas). Reemplaza al `<select>` de la
 * PWA; la elegida se marca con borde índigo de 2 px, fondo índigo suave, el punto del `Radio` y
 * `selected` accesible (nunca solo color). Deshabilitada: relleno gris y texto tenue, sin opacidad.
 */
export function Opciones<T extends string>({
    etiqueta,
    opciones,
    valor,
    alCambiar,
    error,
    deshabilitado,
    columna,
    ocultarEtiqueta = false,
}: {
    etiqueta: string;
    opciones: readonly Opcion<T>[];
    valor: T | undefined | null;
    alCambiar: (v: T) => void;
    error?: string | undefined;
    deshabilitado?: boolean;
    columna?: boolean;
    /** La etiqueta ya se ve encima (un punto del checklist): solo queda como nombre accesible. */
    ocultarEtiqueta?: boolean;
}) {
    const { colores } = useTema();
    const enColumna = columna ?? opciones.length > 3;
    const porValor = new Map(opciones.map((o) => [o.valor as string, o.valor]));
    return (
        <View style={estilos.campo}>
            {ocultarEtiqueta ? null : (
                <Text className="text-sm font-semibold text-foreground" style={[TIPO.etiqueta, { color: colores.texto }]}>
                    {etiqueta}
                </Text>
            )}
            <RadioGroup
                value={valor ?? undefined}
                onValueChange={(v) => {
                    const elegido = porValor.get(v);
                    if (elegido !== undefined) {
                        alCambiar(elegido);
                    }
                }}
                isDisabled={deshabilitado}
                isInvalid={Boolean(error)}
                accessibilityRole="radiogroup"
                accessibilityLabel={etiqueta}
                style={enColumna ? estilos.columna : estilos.filaOpciones}
            >
                {opciones.map((o) => {
                    const elegida = o.valor === valor;
                    const Icono = o.icono;
                    const tinta = deshabilitado ? colores.textoSuave : elegida ? colores.primarioTexto : colores.texto;
                    return (
                        <RadioGroup.Item
                            key={o.valor}
                            value={o.valor}
                            accessibilityLabel={o.etiqueta}
                            accessibilityState={{ selected: elegida, checked: elegida, disabled: deshabilitado === true }}
                            className={elegida ? "rounded-lg border border-accent bg-suave-accent" : "rounded-lg border border-border bg-background"}
                            style={[
                                estilos.opcion,
                                enColumna ? null : estilos.flex,
                                deshabilitado
                                    ? { borderColor: colores.borde, backgroundColor: colores.fondoElevado, borderWidth: elegida ? 2 : 1 }
                                    : { borderColor: elegida ? colores.primario : colores.bordeCampo, backgroundColor: elegida ? colores.primarioSuave : colores.tarjeta, borderWidth: elegida ? 2 : 1 },
                            ]}
                        >
                            {Icono ? <Icono size={16} color={elegida ? colores.primarioTexto : colores.textoSuave} /> : null}
                            <View style={enColumna ? estilos.flex : null}>
                                <Text className="text-[15px] font-semibold" style={{ color: tinta }}>
                                    {o.etiqueta}
                                </Text>
                                {o.detalle ? (
                                    <Text className="text-[13px] text-muted" style={{ color: colores.textoSuave }}>
                                        {o.detalle}
                                    </Text>
                                ) : null}
                            </View>
                            <Radio />
                        </RadioGroup.Item>
                    );
                })}
            </RadioGroup>
            {error ? (
                <View style={estilos.filaError}>
                    <CircleAlert size={16} color={colores.error} />
                    <Text accessibilityRole="alert" className="text-[13px] text-danger" style={[estilos.textoError, { color: colores.error }]}>
                        {error}
                    </Text>
                </View>
            ) : null}
        </View>
    );
}

/** El alto del teclado si está abierto (0 si no): el selector es estable para no re-suscribirse. */
const altoSiAbierto = (s: { isVisible: boolean; height: number }) => (s.isVisible ? s.height : 0);

/**
 * Alto del teclado del teléfono mientras está abierto (0 cerrado), de `react-native-keyboard-controller`.
 * Con edge-to-edge (Expo 54+, obligatorio en Android 16) `adjustResize` ya no encoge la ventana, y los
 * eventos `Keyboard` de React Native no sirven: en Android restan la barra de navegación (el campo
 * queda tapado ese alto) y dentro de un `Modal` (otra ventana) ni llegan. Esta medida es la del
 * teclado sobre la pantalla entera, también dentro de un `Modal`.
 */
export function useAltoTeclado(): number {
    return useKeyboardState(altoSiAbierto);
}

/**
 * Contenedor que deja el contenido encima del teclado: el `KeyboardAvoidingView` de
 * `react-native-keyboard-controller` con `behavior="padding"` en Android **y** iOS (el de React
 * Native en Android, sin `behavior`, no hace nada con edge-to-edge). Funciona también dentro de un
 * `Modal`: la librería sigue el teclado de esa ventana.
 */
export function EvitarTeclado({ children, estilo, testID }: { children: ReactNode; estilo?: StyleProp<ViewStyle>; testID?: string }) {
    return (
        <KeyboardAvoidingView behavior="padding" style={[estilos.flex, estilo]} testID={testID}>
            {children}
        </KeyboardAvoidingView>
    );
}

export interface PropsDialogo {
    abierto: boolean;
    alCerrar: () => void;
    titulo: string;
    descripcion?: string;
    children: ReactNode;
    /** Hay algo escrito o elegido sin guardar: cerrar (X, «Atrás») pregunta antes. */
    cambios?: boolean;
    /** Algo fijo arriba del desplazamiento (el campo de búsqueda): nunca se va con la lista. */
    fijo?: ReactNode;
    /**
     * Acciones al pie (guardar, cancelar, la principal) en una isla flotante (la de la acción al pie,
     * `IslaAccion`): fuera del desplazamiento, siempre a la vista, sobre el teclado y la zona segura.
     */
    pie?: ReactNode;
    testID?: string;
}

/** Separación de la isla de acciones de una hoja con los bordes (px). */
const MARGEN_ISLA_HOJA = 12;

/** Lo que hay que arrastrar la hoja hacia abajo (px), o la velocidad (px/s), para cerrarla. */
export const UMBRAL_CERRAR_HOJA = { distancia: 96, velocidad: 900 } as const;

/**
 * Hoja modal desde abajo (drawer), con asa, título, «X» para cerrar, descripción y su propio
 * desplazamiento. Solo para acciones cortas (1 a 3 campos) o para mirar algo sin dejar la vista;
 * nunca una encima de otra. Es el `Modal` de React Native (no el `Dialog` de HeroUI) para que el
 * «Atrás» de Android la cierre en vez de cambiar de vista debajo.
 *
 * - **Animación:** el telón se funde (200 ms) y la hoja sube con una curva suave (250 ms); al
 *   cerrar baja en 150 ms. Con «Reducir movimiento» aparece y se va sin moverse.
 * - **Gesto:** se arrastra hacia abajo desde el asa o el título y sigue al dedo; pasando 96 px (o
 *   soltando rápido) se cierra, y si no vuelve a su lugar con un resorte. Tocar el telón también la
 *   cierra. El asa es decorativa: «X» y «Atrás» siguen ahí para quien no puede arrastrar.
 * - **Teclado:** la hoja sube por encima de él (`EvitarTeclado`), con el campo y la lista dentro.
 * - **Isla de acciones:** las acciones van en `pie`, una isla flotante a 12 px de los bordes (sólida,
 *   con borde, radio y sombra, como `IslaAccion`): con un contenido largo no quedan al final
 *   (pedido del PM, dic. 2026). El contenido pasa por debajo y deja su espacio al final.
 * - **Cambios sin guardar:** con `cambios`, la «X», «Atrás», el telón y el gesto preguntan
 *   «¿Descartar los cambios?» antes de cerrar (y un segundo «Atrás» sigue editando).
 * - HeroUI Native trae `BottomSheet`, pero pide `@gorhom/bottom-sheet` (otra dependencia) y no
 *   maneja el «Atrás» de Android como el `Modal`; el motivo está en `docs/ui/guia.md`.
 */
export function Dialogo({ abierto, alCerrar, titulo, descripcion, children, cambios = false, fijo, pie, testID = "dialogo" }: PropsDialogo) {
    const { colores, campo, radioTarjeta } = useTema();
    const { reducido, d } = useMovimiento();
    const [altoPie, setAltoPie] = useState(0);
    const teclado = useAltoTeclado();
    const { height } = useWindowDimensions();
    const margen = useSafeAreaInsets();
    const [confirmando, setConfirmando] = useState(false);
    // Desplazamiento de la hoja hacia abajo (0 = en su lugar) y opacidad del telón.
    const bajada = useSharedValue(reducido ? 0 : height);
    const velo = useSharedValue(reducido ? 1 : 0);
    useEffect(() => {
        if (!abierto) {
            return;
        }
        if (reducido) {
            bajada.set(0);
            velo.set(1);
            return;
        }
        bajada.set(height);
        velo.set(0);
        bajada.set(withTiming(0, { duration: d.lento, easing: Easing.out(Easing.cubic) }));
        velo.set(withTiming(1, { duration: d.normal }));
        // Solo al abrir: un cambio de alto (girar el teléfono, el teclado) no la vuelve a subir.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [abierto, reducido]);
    /** Baja la hoja y la cierra (sin animación con «Reducir movimiento»). */
    const salir = useCallback(() => {
        setConfirmando(false);
        if (reducido) {
            alCerrar();
            return;
        }
        velo.set(withTiming(0, { duration: d.rapido }));
        bajada.set(
            withTiming(height, { duration: d.rapido, easing: Easing.in(Easing.cubic) }, (terminado) => {
                "worklet";
                if (terminado) {
                    scheduleOnRN(alCerrar);
                }
            }),
        );
    }, [alCerrar, bajada, velo, height, reducido, d.rapido]);
    const intentarCerrar = () => {
        if (confirmando) {
            // Segundo «Atrás» con la pregunta abierta: sigue editando.
            setConfirmando(false);
        } else if (cambios) {
            setConfirmando(true);
        } else {
            salir();
        }
    };
    const volverASuLugar = () => {
        bajada.set(reducido ? 0 : withSpring(0, { damping: 22, stiffness: 260, mass: 0.8 }));
    };
    // Arrastrar hacia abajo desde el asa o el título: sigue al dedo (nunca hacia arriba).
    const arrastre = Gesture.Pan()
        .activeOffsetY(8)
        .onUpdate((e) => {
            "worklet";
            bajada.set(Math.max(0, e.translationY));
        })
        .onEnd((e) => {
            "worklet";
            if (e.translationY > UMBRAL_CERRAR_HOJA.distancia || e.velocityY > UMBRAL_CERRAR_HOJA.velocidad) {
                scheduleOnRN(intentarCerrar);
                if (cambios) {
                    scheduleOnRN(volverASuLugar);
                }
            } else {
                scheduleOnRN(volverASuLugar);
            }
        });
    const estiloHoja = useAnimatedStyle(() => ({ transform: [{ translateY: bajada.get() }] }));
    const estiloVelo = useAnimatedStyle(() => ({ opacity: velo.get() }));
    // Sobre el teclado (si está abierto) y nunca debajo de la barra de estado.
    const altoMaximo = Math.max(240, (height - teclado - margen.top - 12) * (teclado > 0 ? 1 : 0.9));
    return (
        <Modal visible={abierto} transparent animationType="none" onRequestClose={intentarCerrar} testID={testID}>
            <GestureHandlerRootView style={estilos.flex}>
                <EvitarTeclado testID={`${testID}-teclado`}>
                    <View className="flex-1 justify-end" style={estilos.velo} testID={`${testID}-velo`}>
                        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colores.telon }, estiloVelo]}>
                            <Pressable accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={estilos.flex} onPress={intentarCerrar} testID={`${testID}-telon`} />
                        </Animated.View>
                        <Animated.View
                            accessibilityViewIsModal
                            className="border border-border bg-overlay"
                            style={[
                                estilos.hoja,
                                { maxHeight: altoMaximo, backgroundColor: colores.tarjeta, borderColor: colores.borde, borderTopLeftRadius: radioTarjeta, borderTopRightRadius: radioTarjeta },
                                estiloHoja,
                            ]}
                        >
                            <GestureDetector gesture={arrastre}>
                                <View testID={`${testID}-arrastre`}>
                                    <View style={estilos.asaZona} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                                        <View style={[estilos.asa, { backgroundColor: colores.bordeCampo }]} />
                                    </View>
                                    <View style={estilos.cabezaHoja}>
                                        <View style={estilos.flex}>
                                            <Text accessibilityRole="header" className="text-lg font-semibold text-foreground" style={[TIPO.subtitulo, estilos.tituloHoja, { color: colores.texto }]}>
                                                {titulo}
                                            </Text>
                                            {descripcion ? (
                                                <Text className="text-[13px] text-muted" style={[TIPO.pequeno, { color: colores.textoSuave }]}>
                                                    {descripcion}
                                                </Text>
                                            ) : null}
                                        </View>
                                        <BotonIcono variante="fantasma" icono={X} etiqueta="Cerrar" colorIcono={colores.textoSuave} alPresionar={intentarCerrar} testID={`${testID}-cerrar`} />
                                    </View>
                                </View>
                            </GestureDetector>
                            {confirmando ? (
                                <View style={estilos.confirmar}>
                                    <Aviso
                                        tono="warning"
                                        titulo="¿Descartar los cambios?"
                                        testID={`${testID}-confirmar`}
                                        accion={
                                            <>
                                                <Boton variante="peligro" alPresionar={salir}>
                                                    Descartar
                                                </Boton>
                                                <Boton variante="secundario" alPresionar={() => setConfirmando(false)}>
                                                    Seguir editando
                                                </Boton>
                                            </>
                                        }
                                    >
                                        Lo que escribiste aquí no se guardó.
                                    </Aviso>
                                </View>
                            ) : null}
                            {fijo ? <View style={estilos.fijoHoja}>{fijo}</View> : null}
                            <ScrollView
                                contentContainerStyle={[estilos.contenidoHoja, { paddingBottom: ESPACIO.l + (pie ? altoPie + MARGEN_ISLA_HOJA : 0) + (teclado > 0 ? 0 : margen.bottom) }]}
                                keyboardShouldPersistTaps="handled"
                                testID={`${testID}-cuerpo`}
                            >
                                {children}
                            </ScrollView>
                            {pie ? (
                                // La isla flota sobre el final del contenido; el contenido le deja su alto (`altoPie`).
                                <View pointerEvents="box-none" style={[estilos.contenedorPieHoja, { bottom: MARGEN_ISLA_HOJA + (teclado > 0 ? 0 : margen.bottom) }]}>
                                    <View
                                        onLayout={(e) => setAltoPie(Math.ceil(e.nativeEvent.layout.height))}
                                        style={[estilos.pieHoja, { backgroundColor: campo.isla, borderColor: colores.borde, shadowColor: campo.sombra }]}
                                        testID={`${testID}-pie`}
                                    >
                                        {pie}
                                    </View>
                                </View>
                            ) : null}
                        </Animated.View>
                    </View>
                </EvitarTeclado>
            </GestureHandlerRootView>
        </Modal>
    );
}

/** Un aviso emergente: tono, texto y, si la tiene, una acción («Deshacer», «Revisar»). */
export type ContenidoAvisoEmergente = { tono: TonoEstado; texto: string; accion?: { texto: string; alPresionar: () => void } };

const ICONO_AVISO: Record<TonoEstado, LucideIcon> = { error: TriangleAlert, warning: TriangleAlert, success: CircleCheck, info: Info, neutral: Info };

/** Variante del `Toast` de HeroUI Native para cada tono (HeroUI no tiene «info»: va en «default»). */
const VARIANTE_TOAST = { error: "danger", warning: "warning", success: "success", info: "default", neutral: "default" } as const;

/**
 * Aviso emergente: el `Toast` de HeroUI Native, que entra y sale desde arriba con su animación (y se
 * desliza para cerrarlo), con la acción si la tiene o «Cerrar aviso». Uno a la vez: uno nuevo
 * reemplaza al anterior; `aviso` en `null` lo cierra (el tiempo lo lleva quien avisa).
 */
export function AvisoEmergente({ aviso, alCerrar }: { aviso: ContenidoAvisoEmergente | null; alCerrar: () => void }) {
    const { toast } = useToast();
    const tema = useTema();
    const actual = useRef<{ id: string; aviso: ContenidoAvisoEmergente } | null>(null);
    const cuenta = useRef(0);
    useEffect(() => {
        const previo = actual.current;
        if (previo && previo.aviso !== aviso) {
            actual.current = null;
            // «all» y no su id: el `hide` de un render anterior puede no conocerlo todavía. Solo hay
            // avisos de este componente (uno a la vez).
            toast.hide("all");
        }
        if (!aviso || actual.current) {
            return;
        }
        cuenta.current += 1;
        const id = `aviso-${cuenta.current}`;
        actual.current = { id, aviso };
        toast.show({
            id,
            duration: "persistent",
            // Deslizado fuera: quien avisó también lo olvida.
            onHide: () => {
                if (actual.current?.id === id) {
                    actual.current = null;
                    alCerrar();
                }
            },
            component: ({ id: _id, ...props }) => (
                <Toast
                    {...props}
                    id={_id}
                    variant={VARIANTE_TOAST[aviso.tono]}
                    placement="top"
                    accessibilityLiveRegion="polite"
                    style={[estilos.aviso, estilos.avisoEmergente, { backgroundColor: tema.campo.panel, borderColor: bordeAviso(aviso.tono, tema), shadowColor: tema.campo.sombra }]}
                >
                    <ContenidoToast aviso={aviso} alCerrar={alCerrar} />
                </Toast>
            ),
        });
    }, [aviso, toast, tema, alCerrar]);
    // Al desmontarse (cerrar sesión, cambiar de empresa) no queda un aviso huérfano.
    const ocultar = useRef(toast.hide);
    useEffect(() => {
        ocultar.current = toast.hide;
    });
    useEffect(
        () => () => {
            if (actual.current) {
                actual.current = null;
                ocultar.current("all");
            }
        },
        [],
    );
    return null;
}

function bordeAviso(t: TonoEstado, { colores }: ReturnType<typeof useTema>): string {
    return t === "neutral" ? colores.borde : colores.bordeTono[t];
}

function ContenidoToast({ aviso, alCerrar }: { aviso: ContenidoAvisoEmergente; alCerrar: () => void }) {
    const { colores } = useTema();
    const t = aviso.tono;
    const Icono = ICONO_AVISO[t];
    // El ícono va en el color del estado sobre su fondo (éxito en verde, no en índigo).
    const fondoIcono = colores.fondoTono[t];
    const tintaIcono = colores.tono[t];
    return (
        <View testID="notificacion" style={estilos.filaAviso}>
            <View style={[estilos.iconoAviso, { backgroundColor: fondoIcono }]}>
                <Icono size={20} color={tintaIcono} />
            </View>
            <Toast.Title accessibilityRole={t === "error" ? "alert" : "text"} className="flex-1 text-sm font-medium" style={[estilos.textoAviso, { color: t === "error" ? colores.error : colores.texto }]}>
                {aviso.texto}
            </Toast.Title>
            {aviso.accion ? (
                <Tocable
                    etiqueta={aviso.accion.texto}
                    alPresionar={() => {
                        aviso.accion?.alPresionar();
                        alCerrar();
                    }}
                    estilo={[estilos.accionToast, { backgroundColor: colores.primarioSuave }]}
                >
                    <Text style={[estilos.textoAccionToast, { color: colores.primarioTexto }]}>{aviso.accion.texto}</Text>
                </Tocable>
            ) : (
                <BotonRedondo icono={X} etiqueta="Cerrar aviso" tamano={ZONA_TACTIL} fondo="transparent" tinta={colores.textoSuave} alPresionar={alCerrar} />
            )}
        </View>
    );
}

/** HeroUI `PressableFeedback` (tarjeta de orden, paso, pestaña): rol, etiqueta y realce al tocar. */
export function Tocable({
    children,
    alPresionar,
    etiqueta,
    estilo,
    seleccionado,
    deshabilitado,
    rol = "button",
    testID,
}: {
    children: ReactNode;
    alPresionar: () => void;
    etiqueta: string;
    estilo: StyleProp<ViewStyle>;
    /** La vista o la pestaña actual (`selected` accesible). */
    seleccionado?: boolean;
    /** No se puede tocar (p. ej. un código que no es una MAC): `disabled` accesible. */
    deshabilitado?: boolean;
    rol?: "button" | "tab";
    testID?: string;
}) {
    const estado = seleccionado === undefined && deshabilitado === undefined ? undefined : { ...(seleccionado === undefined ? {} : { selected: seleccionado }), ...(deshabilitado === undefined ? {} : { disabled: deshabilitado }) };
    return (
        <PressableFeedback
            accessibilityRole={rol}
            accessibilityLabel={etiqueta}
            accessibilityState={estado}
            isDisabled={deshabilitado}
            onPress={alPresionar}
            testID={testID}
            animation={{ scale: { value: 0.99 } }}
            style={[estilos.tocable, estilo]}
        >
            <PressableFeedback.Highlight />
            {children}
        </PressableFeedback>
    );
}

/**
 * Botón redondo (diseño «combinada»): la isla, buscar, la cuenta, − / +, «Cómo llegar». Solo icono
 * (o un texto corto como las iniciales) con nombre accesible obligatorio; `tamano` en px y nunca
 * menos de 44. `fondo` y `tinta` vienen del tema (`useTema().campo`).
 */
export function BotonRedondo({
    icono: Icono,
    texto,
    etiqueta,
    alPresionar,
    tamano = 48,
    tamanoIcono,
    fondo,
    tinta,
    borde,
    seleccionado,
    rol = "button",
    testID,
    children,
}: {
    icono?: LucideIcon;
    texto?: string;
    etiqueta: string;
    alPresionar: () => void;
    tamano?: number;
    /** Lado del icono (por defecto, el 42 % del botón). */
    tamanoIcono?: number;
    fondo: string;
    tinta: string;
    borde?: string;
    seleccionado?: boolean;
    rol?: "button" | "tab";
    testID?: string;
    /** Algo encima del icono (el contador de «Por recibir»). */
    children?: ReactNode;
}) {
    const lado = Math.max(ZONA_TACTIL, tamano);
    return (
        <Tocable
            etiqueta={etiqueta}
            alPresionar={alPresionar}
            rol={rol}
            {...(seleccionado === undefined ? {} : { seleccionado })}
            {...(testID ? { testID } : {})}
            estilo={[
                estilos.redondo,
                { width: lado, height: lado, minHeight: lado, borderRadius: lado / 2, backgroundColor: fondo },
                borde ? { borderWidth: 1, borderColor: borde } : null,
            ]}
        >
            {Icono ? <Icono size={tamanoIcono ?? Math.round(lado * 0.42)} color={tinta} strokeWidth={seleccionado ? 2.4 : 2} /> : null}
            {texto ? <Text style={[estilos.textoRedondo, { color: tinta }]}>{texto}</Text> : null}
            {children}
        </Tocable>
    );
}

/**
 * HeroUI `PressableFeedback` que además responde a mantener presionado (el menú de un mensaje del
 * chat). Con lector de pantalla, la acción «Más opciones» hace lo mismo.
 */
export function TocableLargo({
    children,
    alMantener,
    etiqueta,
    estilo,
    testID,
}: {
    children: ReactNode;
    alMantener: () => void;
    etiqueta: string;
    estilo?: StyleProp<ViewStyle>;
    testID?: string;
}) {
    return (
        <PressableFeedback
            accessibilityRole="button"
            accessibilityLabel={etiqueta}
            accessibilityHint="Mantén presionado para más opciones"
            accessibilityActions={[{ name: "longpress", label: "Más opciones" }]}
            onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && alMantener()}
            onLongPress={alMantener}
            delayLongPress={450}
            testID={testID}
            animation={{ scale: { value: 0.98 } }}
            style={estilo}
        >
            <PressableFeedback.Highlight />
            {children}
        </PressableFeedback>
    );
}

/**
 * Texto de varias líneas del compositor del chat: HeroUI `TextField` + `Input` multilínea, 48 px de
 * alto mínimo y hasta ~5 líneas; la etiqueta va solo para lectores de pantalla.
 */
export function CampoMensaje({ etiqueta, valor, alCambiar, placeholder, testID }: { etiqueta: string; valor: string; alCambiar: (texto: string) => void; placeholder?: string; testID?: string }) {
    const { colores, campo } = useTema();
    return (
        <TextField className="flex-1">
            <Input
                accessibilityLabel={etiqueta}
                value={valor}
                onChangeText={alCambiar}
                multiline
                maxLength={4100}
                placeholder={placeholder}
                placeholderTextColor={colores.textoTenue}
                testID={testID}
                className="px-4 text-base"
                style={[estilos.mensaje, { backgroundColor: campo.panel2, borderColor: colores.borde, color: colores.texto }]}
            />
        </TextField>
    );
}

/**
 * Grupo de botones unidos (como `GrupoBotones` de `@iris/ui`): acciones hermanas de igual peso bajo
 * la acción principal («Pausar | No se pudo»). Cada uno de 48 px, con un separador fino.
 */
export function GrupoBotones({ etiqueta, botones, testID }: { etiqueta: string; testID?: string; botones: { texto: string; icono: LucideIcon; alPresionar: () => void; peligro?: boolean; deshabilitado?: boolean; testID?: string }[] }) {
    const { colores, campo } = useTema();
    return (
        <View accessibilityLabel={etiqueta} testID={testID} style={[estilos.grupo, { borderColor: colores.borde, backgroundColor: campo.panel }]}>
            {botones.map((b, i) => {
                const color = b.peligro ? colores.tono.error : colores.texto;
                const Icono = b.icono;
                return (
                    <Tocable
                        key={b.texto}
                        etiqueta={b.texto}
                        alPresionar={b.alPresionar}
                        {...(b.deshabilitado === undefined ? {} : { deshabilitado: b.deshabilitado })}
                        {...(b.testID ? { testID: b.testID } : {})}
                        estilo={[estilos.botonGrupo, i > 0 ? { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colores.borde } : null]}
                    >
                        <Icono size={18} color={color} />
                        <Text style={[estilos.textoGrupo, { color }]}>{b.texto}</Text>
                    </Tocable>
                );
            })}
        </View>
    );
}

export function Fila({ children, entre }: { children: ReactNode; entre?: boolean }) {
    return <View style={entre ? estilos.filaEntre : estilos.filaEnvuelta}>{children}</View>;
}

export function Pila({ children, espacio = 12 }: { children: ReactNode; espacio?: number }) {
    return <View style={{ gap: espacio }}>{children}</View>;
}

/**
 * Interruptor (HeroUI `Switch`) con su etiqueta y descripción en una fila de 48 px o más: toda la
 * fila lo cambia; `switch` accesible con su estado.
 */
export function Interruptor({ etiqueta, descripcion, valor, alCambiar, testID }: { etiqueta: string; descripcion?: string; valor: boolean; alCambiar: (v: boolean) => void; testID?: string }) {
    const { colores } = useTema();
    return (
        <View style={estilos.interruptor}>
            <View style={estilos.flex}>
                <Text style={[estilos.etiquetaInterruptor, { color: colores.texto }]}>{etiqueta}</Text>
                {descripcion ? <Text style={{ color: colores.textoSuave, fontSize: 13 }}>{descripcion}</Text> : null}
            </View>
            <Switch isSelected={valor} onSelectedChange={alCambiar} accessibilityLabel={etiqueta} accessibilityState={{ checked: valor }} testID={testID} style={estilos.zonaInterruptor} />
        </View>
    );
}

/**
 * Logo de Iris (`docs/marca/logo-mark.svg`): los arcos blancos sobre el degradado de la marca con
 * texto encima (`--iris-gradiente-texto`: #4F46E5 → #4338CA → #0E7490, 4,5:1 con el blanco en todo
 * el recorrido); igual en claro y oscuro. `tamano` en px.
 */
export function LogoIris({ tamano = 48 }: { tamano?: number }) {
    return (
        <Svg width={tamano} height={tamano} viewBox="0 0 32 32" accessibilityRole="image" accessibilityLabel="Iris" testID="logo-iris">
            <Defs>
                <LinearGradient id="iris-degradado" x1="0" y1="0" x2="1" y2="1">
                    <Stop offset="0" stopColor="#4f46e5" />
                    <Stop offset="0.55" stopColor="#4338ca" />
                    <Stop offset="1" stopColor="#0e7490" />
                </LinearGradient>
            </Defs>
            <Rect width={32} height={32} rx={7} fill="url(#iris-degradado)" />
            <Path d="M6 22a10 10 0 0 1 20 0" stroke="#fff" strokeWidth={2.6} strokeLinecap="round" fill="none" />
            <Path d="M9.5 22a6.5 6.5 0 0 1 13 0" stroke="#fff" strokeOpacity={0.7} strokeWidth={2.6} strokeLinecap="round" fill="none" />
            <Path d="M13 22a3 3 0 0 1 6 0" stroke="#fff" strokeOpacity={0.45} strokeWidth={2.6} strokeLinecap="round" fill="none" />
        </Svg>
    );
}

/**
 * Indicador de carga de HeroUI (índigo) con un nombre para lectores de pantalla. Solo para lo que no
 * tiene forma conocida (abrir la app, una acción en curso); una lista o una ficha que se está
 * leyendo va con `Esqueleto`.
 */
export function Cargando({ etiqueta }: { etiqueta: string }) {
    const { colores } = useTema();
    return (
        <View accessible accessibilityRole="progressbar" accessibilityLabel={etiqueta}>
            <Spinner color={colores.primario} />
        </View>
    );
}

/**
 * Esqueleto de carga (HeroUI `Skeleton`): la forma de lo que viene, latiendo suave mientras se lee.
 * Con «Reducir movimiento», quieto. Un solo nombre para lectores de pantalla en el grupo
 * (`EsqueletoFilas`); cada bloque es decorativo.
 */
export function Esqueleto({ alto = 16, ancho = "100%", redondo = RADIO.control, testID }: { alto?: number; ancho?: number | `${number}%`; redondo?: number; testID?: string }) {
    const { colores } = useTema();
    const { reducido } = useMovimiento();
    return (
        <Skeleton
            variant={reducido ? "none" : "pulse"}
            testID={testID}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ height: alto, width: ancho, borderRadius: redondo, backgroundColor: colores.fondoElevado }}
        />
    );
}

/**
 * Filas de esqueleto (lista de órdenes, ficha): `filas` tarjetas con la forma de una fila de orden
 * (hora, nombre, detalle), en vez de una rueda girando. `etiqueta` es lo que oye el lector.
 */
export function EsqueletoFilas({ etiqueta, filas = 3, testID = "esqueleto" }: { etiqueta: string; filas?: number; testID?: string }) {
    const { campo, colores, radioTarjeta } = useTema();
    return (
        <View accessible accessibilityRole="progressbar" accessibilityLabel={etiqueta} accessibilityState={{ busy: true }} testID={testID} style={estilos.esqueletos}>
            {Array.from({ length: filas }, (_, i) => (
                <View key={i} style={[estilos.filaEsqueleto, { backgroundColor: campo.panel, borderColor: colores.borde, borderRadius: radioTarjeta }]}>
                    <Esqueleto alto={48} ancho={56} redondo={14} />
                    <View style={[estilos.flex, estilos.esqueletoTextos]}>
                        <Esqueleto alto={16} ancho="60%" />
                        <Esqueleto alto={12} ancho="85%" />
                    </View>
                </View>
            ))}
        </View>
    );
}

/**
 * Bloque dentro de una tarjeta o una hoja, separado del anterior por una línea (no por otra caja):
 * así no se anidan contenedores ni se suman márgenes.
 */
export function Seccion({ children, primera = false, testID }: { children: ReactNode; primera?: boolean; testID?: string }) {
    const { colores } = useTema();
    return <View testID={testID} style={[estilos.seccion, primera ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colores.borde, paddingTop: ESPACIO.m }]}>{children}</View>;
}

const estilos = StyleSheet.create({
    mensaje: { minHeight: 48, maxHeight: 132, borderRadius: 24, borderWidth: 1, paddingTop: 12, paddingBottom: 12, textAlignVertical: "top" },
    flex: { flex: 1 },
    filaEnvuelta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
    filaEntre: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
    columna: { gap: 8 },
    filaOpciones: { flexDirection: "row", gap: 8 },
    boton: { minHeight: ALTO_CONTROL, minWidth: ZONA_TACTIL, borderRadius: RADIO.control },
    botonIcono: { minHeight: ALTO_CONTROL, minWidth: ALTO_CONTROL, borderRadius: RADIO.control },
    campo: { gap: 6 },
    entrada: { minHeight: ALTO_CAMPO, borderRadius: RADIO.control },
    adornoInicio: { paddingStart: 14, paddingEnd: 2 },
    adornoFin: { paddingStart: 2, paddingEnd: 14 },
    adornoFinBoton: { paddingStart: 0, paddingEnd: 0, flexDirection: "row", gap: 4 },
    ojo: { width: ALTO_CAMPO, height: ALTO_CAMPO, minHeight: ALTO_CAMPO, alignItems: "center", justifyContent: "center", borderRadius: RADIO.control },
    encoger: { flexShrink: 1 },
    interruptor: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12 },
    etiquetaInterruptor: { fontSize: 15, fontWeight: "600" },
    zonaInterruptor: { minHeight: ZONA_TACTIL, minWidth: ZONA_TACTIL, justifyContent: "center" },
    filaError: { flexDirection: "row", alignItems: "center", gap: 6 },
    textoError: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
    casillas: { flexDirection: "row", gap: 8, justifyContent: "space-between" },
    casilla: { flex: 1, minHeight: 56, minWidth: 44, borderWidth: 1, borderRadius: RADIO.control },
    insignia: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: ESPACIO.xs, borderRadius: RADIO.pildora },
    aviso: { borderWidth: 1, borderRadius: RADIO.aviso },
    accionAviso: { marginTop: 4, flexDirection: "row", flexWrap: "wrap", gap: 8 },
    negrita: { fontWeight: "600" },
    titulo: { fontSize: 24, fontWeight: "600", letterSpacing: -0.36 },
    opcion: { minHeight: ALTO_CONTROL, borderWidth: 1, borderRadius: RADIO.control, paddingHorizontal: ESPACIO.m, paddingVertical: ESPACIO.s, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: ESPACIO.s },
    velo: { flex: 1, justifyContent: "flex-end" },
    hoja: { maxHeight: "90%", borderWidth: 1, borderBottomWidth: 0 },
    asaZona: { alignItems: "center", paddingTop: ESPACIO.s, paddingBottom: ESPACIO.xxs },
    asa: { width: 40, height: 4, borderRadius: 2 },
    contenidoHoja: { paddingHorizontal: ESPACIO.l, paddingTop: ESPACIO.xs, gap: ESPACIO.m },
    cabezaHoja: { flexDirection: "row", alignItems: "center", gap: ESPACIO.s, paddingLeft: ESPACIO.l, paddingRight: ESPACIO.s, paddingBottom: ESPACIO.xs },
    tituloHoja: {},
    esqueletos: { gap: ESPACIO.m },
    filaEsqueleto: { flexDirection: "row", alignItems: "center", gap: ESPACIO.m, padding: ESPACIO.m, borderWidth: 1 },
    esqueletoTextos: { gap: ESPACIO.s },
    seccion: { gap: ESPACIO.s },
    confirmar: { paddingHorizontal: 16, paddingBottom: 8 },
    fijoHoja: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
    contenedorPieHoja: { position: "absolute", left: MARGEN_ISLA_HOJA, right: MARGEN_ISLA_HOJA },
    // La isla de la acción al pie (`IslaAccion`): sólida, con borde, radio y sombra.
    pieHoja: {
        padding: 6,
        gap: 6,
        borderRadius: 28,
        borderWidth: 1,
        shadowOpacity: 0.16,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 8 },
        elevation: 8,
    },
    tocable: { minHeight: ZONA_TACTIL },
    avisoEmergente: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 12,
        borderRadius: 22,
        shadowOpacity: 0.14,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 10 },
        elevation: 10,
    },
    filaAviso: { flexDirection: "row", alignItems: "center", gap: 12 },
    iconoAviso: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
    textoAviso: { flex: 1, fontSize: 14, fontWeight: "500" },
    accionToast: { minHeight: ZONA_TACTIL, borderRadius: 999, paddingHorizontal: 14, justifyContent: "center" },
    textoAccionToast: { fontWeight: "600", fontSize: 13 },
    cerrarToast: { minWidth: ZONA_TACTIL, minHeight: ZONA_TACTIL, borderRadius: 22 },
    redondo: { alignItems: "center", justifyContent: "center" },
    grupo: { flexDirection: "row", borderWidth: 1, borderRadius: 999, overflow: "hidden" },
    botonGrupo: { flex: 1, minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 12 },
    textoGrupo: { fontSize: 16, fontWeight: "600" },
    textoRedondo: { fontSize: 15, fontWeight: "600" },
});
