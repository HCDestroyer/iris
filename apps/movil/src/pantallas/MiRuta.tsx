// «Mi ruta de hoy» en el mapa, a pantalla completa: las paradas numeradas, el recorrido, dónde está
// el técnico y una hoja abajo con la siguiente parada, que se abre con todas. Todo sale de lo
// guardado en el teléfono (`rutaMapa` de `@iris/sync/campo`, la misma cuenta que la PWA), así que
// funciona sin señal; las calles que falten no tapan nada. Si el mapa nativo no abre, queda la lista.
//
// La ubicación propia se lee solo con esta pantalla a la vista y el permiso ya dado (`servicios.posicion`
// nunca pregunta): se dibuja y se olvida, no se guarda ni se envía. Compartirla con despacho sigue
// siendo cosa del rastreo (`src/campo/ubicacion.ts`).
import type { OrdenVista } from "@iris/sync";
import { cajaRuta, ESTADOS_TEXTO, horaCorta, nombreCliente, rutaMapa, textoDistancia, textoViaje, TIPOS_ORDEN, ventanaCita, yaNoEsSuya, type ParadaMapa, type PuntoMapa } from "@iris/sync/campo";
import { ArrowUp, CalendarX, Check, ChevronDown, ChevronLeft, CircleX, Clock, LocateFixed, MapPin, MapPinOff, Navigation, Route, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react-native";
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useAhora } from "../campo/ahora";
import { useAtrasAndroid } from "../campo/atras";
import { escucharPlano } from "../campo/plano";
import { useCampo } from "../campo/contexto";
import { ATRIBUCION, avisosMapa, contar, encuadre, margenesMapa, ZOOM_CERCA, type AvisoMapa, type Conteo } from "../campo/mapa";
import { Aviso, Boton, BotonIcono, BotonRedondo, Insignia, Texto, Tocable } from "../componentes";
import type { CamaraMapa, default as MapaRuta } from "../componentes/mapa";
import { useMovimiento, useTema } from "../tema/tema";
import { ESPACIO, MOVIMIENTO, RADIO, TIPO } from "../tema/tokens";
import { enlaceComoLlegar } from "./orden/DetalleOrden";

// `require` dentro de la función: si lo nativo no está, falla aquí (y queda la lista), no al abrir la
// app. Jest no resuelve `import()` y Metro empaqueta los dos igual.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MapaNativo = lazy(async () => require("../componentes/mapa") as { default: typeof MapaRuta });

type Parada = ParadaMapa<OrdenVista>;

/** Cada cuánto se vuelve a leer la ubicación con el mapa a la vista. */
const REFRESCO_POSICION_MS = 20_000;
/** Lo que hay que arrastrar la hoja (px) para abrirla o cerrarla. */
const UMBRAL_HOJA = 32;
const ICONO_AVISO: Record<AvisoMapa, LucideIcon> = {
    sin_senal: WifiOff,
    otro_dia: CalendarX,
    desactualizada: TriangleAlert,
    aproximada: Route,
    sin_recorrido: Route,
    sin_ruta: Clock,
    sin_puntos: MapPinOff,
};

/** `inicial`: la parada con que abre («Cómo llegar»); sin ella, la siguiente. */
export function MiRuta({ inicial: paradaInicial }: { inicial: number | null }) {
    const { estado, navegar, atras, servicios, notificar } = useCampo();
    const { campo, colores } = useTema();
    const { duracion, d } = useMovimiento();
    const margen = useSafeAreaInsets();
    const { height } = useWindowDimensions();
    const { ordenes, ruta: publicada } = estado;
    const ruta = useMemo(() => rutaMapa({ ordenes, ruta: publicada }), [ordenes, publicada]);
    const [elegidaId, setElegidaId] = useState<number | null>(paradaInicial);
    const [abierta, setAbierta] = useState(false);
    const [sinMapa, setSinMapa] = useState(false);
    const [centrado, setCentrado] = useState(false);
    // Lee solo: con la ubicación del teléfono apagada no saca el cuadro de Android para encenderla.
    const leerPosicion = useCallback(() => servicios.posicion(undefined, { sinDialogo: true }), [servicios]);
    const { yo, leer } = useMiPosicion(leerPosicion);
    const camara = useRef<CamaraMapa>(null);
    // La que tocó (si sigue siendo suya) o, si no, la siguiente.
    const enTarjeta = ruta.paradas.find((p) => p.orden.id === elegidaId) ?? ruta.siguiente;
    const ahora = useAhora(60_000);
    const avisos = avisosMapa(ruta, estado, ahora);

    const margenes = useMemo(() => margenesMapa(height, { top: margen.top, bottom: margen.bottom }, avisos.length), [height, margen.top, margen.bottom, avisos.length]);
    // Solo el encuadre con que abre: después lo mueve el técnico o los botones.
    const [inicial] = useState(() => ({ ...encuadre(cajaRuta(ruta)), padding: margenes }));

    const irA = (punto: PuntoMapa) => camara.current?.mover({ center: punto, zoom: ZOOM_CERCA }, margenes, duracion(d.lento * 2));
    const verTodo = () => {
        setCentrado(false);
        camara.current?.mover(encuadre(cajaRuta(ruta, yo)), margenes, duracion(d.lento * 2));
    };
    const elegir = (id: number) => {
        setElegidaId(id);
        setAbierta(false);
        setCentrado(false);
        const punto = ruta.paradas.find((p) => p.orden.id === id)?.punto;
        if (punto) {
            irA(punto);
        }
    };
    // Estable para las marcas (`memo`): una lectura de la ubicación no las vuelve a dibujar todas.
    const elegirActual = useRef(elegir);
    useEffect(() => {
        elegirActual.current = elegir;
    });
    const alTocarMarca = useCallback((id: number) => elegirActual.current(id), []);
    const centrar = async () => {
        if (centrado) {
            verTodo();
            return;
        }
        const punto = await leer();
        if (!punto) {
            verTodo();
            notificar({ tono: "info", texto: "No se pudo leer tu ubicación. Se muestra toda la ruta." });
            return;
        }
        setCentrado(true);
        irA(punto);
    };
    const volver = () => {
        if (!atras()) {
            navegar({ tipo: "lista" });
        }
    };
    const verOrden = (id: number) => navegar({ tipo: "orden", id });
    const fallar = useCallback(() => setSinMapa(true), []);

    const vacia = ruta.paradas.length === 0;
    const conteo = useMemo(() => contar(ruta, estado.ruta), [ruta, estado.ruta]);
    const resumen = vacia
        ? null
        : [`${conteo.hechas} de ${conteo.total} ${conteo.hechas === 1 ? "hecha" : "hechas"}`, ruta.faltanM !== null ? `faltan ${textoDistancia(ruta.faltanM)}` : null, ruta.terminaEn ? `termina ${horaCorta(ruta.terminaEn)}` : null]
              .filter(Boolean)
              .join(" · ");
    const conMapa = !sinMapa && !vacia;

    return (
        <View style={[estilos.pantalla, { backgroundColor: campo.lienzo }]} testID="mi-ruta">
            {conMapa ? (
                <LimiteMapa alFallar={fallar}>
                    <Suspense fallback={null}>
                        <MapaNativo ruta={ruta} elegida={enTarjeta?.orden.id ?? null} yo={yo} inicial={inicial} camara={camara} alElegir={alTocarMarca} alFallar={fallar} />
                    </Suspense>
                </LimiteMapa>
            ) : null}
            <View pointerEvents="box-none" style={[estilos.arriba, { paddingTop: margen.top + ESPACIO.s }]}>
                <View style={[estilos.cabeza, { backgroundColor: campo.panel, borderColor: colores.borde, shadowColor: campo.sombra }]}>
                    <BotonIcono variante="fantasma" icono={ChevronLeft} etiqueta="Volver" colorIcono={colores.texto} alPresionar={volver} testID="volver-mapa" />
                    <View style={estilos.flex}>
                        <Text accessibilityRole="header" style={[TIPO.subtitulo, { color: colores.texto }]}>
                            Mi ruta de hoy
                        </Text>
                        {resumen ? (
                            <Text testID="resumen-ruta" style={[TIPO.pequeno, { color: colores.textoSuave }]}>
                                {resumen}
                            </Text>
                        ) : null}
                    </View>
                </View>
                {avisos.map((a) => (
                    <Pildora key={a.tipo} icono={ICONO_AVISO[a.tipo]} texto={a.texto} testID={`aviso-${a.tipo}`} />
                ))}
                {!vacia && yaNoEsSuya(elegidaId, ruta.paradas, estado.ruta) ? <Pildora icono={CalendarX} texto="Esa orden ya no está en tu ruta" testID="aviso-no-esta" /> : null}
                {sinMapa ? <Pildora icono={MapPinOff} texto="El mapa no abrió: aquí están tus paradas" testID="aviso-sin-mapa" /> : null}
            </View>
            {vacia ? (
                <View style={estilos.sinMapa}>
                    <Aviso tono="neutral" icono={CalendarX} titulo={estado.fecha === null ? "Sin órdenes en el teléfono" : "No tienes órdenes para hoy"}>
                        {estado.fecha === null ? "Conéctate para bajar tus órdenes del día." : "Si despacho te asigna una, aparecerá aquí."}
                    </Aviso>
                </View>
            ) : sinMapa ? (
                <ScrollView contentContainerStyle={[estilos.sinMapa, { paddingBottom: margen.bottom + ESPACIO.xl }]} testID="lista-sin-mapa">
                    {enTarjeta ? (
                        <View style={[estilos.tarjeta, { backgroundColor: campo.panel, borderColor: colores.borde }]}>
                            <TarjetaParada parada={enTarjeta} conRuta={ruta.conRuta} aproximada={ruta.aproximada} alVerOrden={verOrden} />
                        </View>
                    ) : null}
                    <View style={[estilos.tarjeta, { backgroundColor: campo.panel, borderColor: colores.borde }]}>
                        <ListaParadas ruta={ruta} conteo={conteo} alElegir={verOrden} />
                    </View>
                </ScrollView>
            ) : (
                <View pointerEvents="box-none" style={estilos.abajo}>
                    {abierta ? null : (
                        <View pointerEvents="box-none" style={estilos.sobreHoja}>
                            <Tocable etiqueta="OpenStreetMap: de dónde son las calles del mapa" alPresionar={() => void Linking.openURL(ATRIBUCION.url)} estilo={estilos.atribucion} testID="atribucion">
                                <Atribucion />
                            </Tocable>
                            <BotonRedondo
                                icono={centrado ? Route : LocateFixed}
                                etiqueta={centrado ? "Ver toda la ruta" : "Centrar en mi ubicación"}
                                tamano={48}
                                fondo={campo.panel}
                                tinta={colores.texto}
                                borde={colores.borde}
                                alPresionar={() => void centrar()}
                                testID="centrar"
                            />
                        </View>
                    )}
                    {/* Con la hoja abierta el mapa sigue a la vista: la atribución también. */}
                    {abierta ? (
                        <View pointerEvents="none" style={estilos.atribucionAbierta}>
                            <Atribucion />
                        </View>
                    ) : null}
                    <HojaParadas abierta={abierta} alCambiar={setAbierta} total={conteo.total}>
                        {abierta ? (
                            <ListaParadas ruta={ruta} conteo={conteo} alElegir={elegir} />
                        ) : enTarjeta ? (
                            <TarjetaParada parada={enTarjeta} conRuta={ruta.conRuta} aproximada={ruta.aproximada} alVerOrden={verOrden} />
                        ) : (
                            <Aviso tono="success" titulo="Terminaste tus paradas de hoy" testID="ruta-terminada">
                                Si despacho te asigna otra, aparecerá aquí.
                            </Aviso>
                        )}
                    </HojaParadas>
                </View>
            )}
        </View>
    );
}

/** El mapa nativo que lanza al montarse no tumba la pantalla: queda la lista. */
class LimiteMapa extends Component<{ alFallar: () => void; children: ReactNode }, { fallo: boolean }> {
    override state = { fallo: false };

    static getDerivedStateFromError() {
        return { fallo: true };
    }

    override componentDidCatch() {
        this.props.alFallar();
    }

    override render() {
        return this.state.fallo ? null : this.props.children;
    }
}

/**
 * Dónde está el técnico, solo para dibujarlo: al abrir, cada 20 s y al centrar, siempre con la app
 * al frente. Al ir a otra app el punto se borra (la lectura que venía en camino también se descarta)
 * y al volver se lee de nuevo. Sin permiso o sin lectura, `null` (nunca un punto viejo).
 */
function useMiPosicion(posicion: () => Promise<{ lat: number; lon: number } | null>) {
    const [yo, setYo] = useState<PuntoMapa | null>(null);
    const alFrente = useRef(true);
    const leer = useCallback(async (): Promise<PuntoMapa | null> => {
        const p = await posicion().catch(() => null);
        const punto: PuntoMapa | null = p && alFrente.current ? [p.lon, p.lat] : null;
        setYo(punto);
        return punto;
    }, [posicion]);
    useEffect(() => {
        let reloj: ReturnType<typeof setInterval> | undefined;
        const empezar = () => {
            void leer();
            reloj = setInterval(() => void leer(), REFRESCO_POSICION_MS);
        };
        alFrente.current = true;
        const quitar = escucharPlano((v) => {
            alFrente.current = v;
            if (v) {
                empezar();
            } else {
                clearInterval(reloj);
                setYo(null);
            }
        });
        if (alFrente.current) {
            empezar();
        }
        return () => {
            quitar();
            clearInterval(reloj);
        };
    }, [leer]);
    return { yo, leer };
}

function Pildora({ icono: Icono, texto, testID }: { icono: LucideIcon; texto: string; testID: string }) {
    const { campo, colores } = useTema();
    return (
        <View accessible accessibilityLabel={texto} testID={testID} style={[estilos.pildora, { backgroundColor: campo.panel, borderColor: colores.bordeTono.warning }]}>
            <Icono size={16} color={colores.tono.warning} />
            <Text style={[TIPO.pequeno, estilos.textoPildora, { color: colores.tono.warning }]}>{texto}</Text>
        </View>
    );
}

function Atribucion() {
    const { campo, colores } = useTema();
    return (
        <View style={[estilos.placaAtribucion, { backgroundColor: campo.panel }]}>
            <Text style={[estilos.textoAtribucion, { color: colores.textoSuave }]}>{ATRIBUCION.texto}</Text>
        </View>
    );
}

/**
 * Hoja fija abajo: cerrada lleva la parada; abierta, todas. Se cambia deslizando el asa o con el
 * botón (quien no puede deslizar hace lo mismo), y «Atrás» de Android la cierra antes de salir.
 */
function HojaParadas({ abierta, alCambiar, total, children }: { abierta: boolean; alCambiar: (abierta: boolean) => void; total: number; children: ReactNode }) {
    const { campo, colores } = useTema();
    const { reducido, d } = useMovimiento();
    const margen = useSafeAreaInsets();
    const { height } = useWindowDimensions();
    const bajada = useSharedValue(0);
    const cambiar = (abrir: boolean) => {
        if (abrir === abierta) {
            return;
        }
        if (abrir && !reducido) {
            // Sube desde donde estaba la tarjeta hasta su alto.
            bajada.set(height * 0.25);
            bajada.set(withTiming(0, { duration: d.lento, easing: Easing.out(Easing.cubic) }));
        }
        alCambiar(abrir);
    };
    const gesto = Gesture.Pan()
        .withTestId("gesto-hoja")
        .activeOffsetY([-8, 8])
        .onEnd((e) => {
            "worklet";
            if (Math.abs(e.translationY) > UMBRAL_HOJA) {
                scheduleOnRN(cambiar, e.translationY < 0);
            }
        });
    const subida = useAnimatedStyle(() => ({ transform: [{ translateY: bajada.get() }] }));
    const texto = abierta ? "Volver a la parada" : total === 1 ? "Ver la parada en la lista" : `Ver las ${total} paradas`;
    const Icono = abierta ? ChevronDown : ArrowUp;
    return (
        <Animated.View
            testID="hoja-ruta"
            style={[
                estilos.hoja,
                { backgroundColor: campo.panel, borderColor: colores.borde, shadowColor: campo.sombra, paddingBottom: margen.bottom + ESPACIO.s, maxHeight: height * 0.7 },
                abierta ? { height: height * 0.62 } : null,
                subida,
            ]}
        >
            {abierta ? <AtrasCierraHoja alCerrar={() => cambiar(false)} /> : null}
            <GestureDetector gesture={gesto}>
                <View style={estilos.asaZona} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <View style={[estilos.asa, { backgroundColor: colores.bordeCampo }]} />
                </View>
            </GestureDetector>
            <ScrollView key={abierta ? "lista" : "parada"} style={abierta ? estilos.flex : estilos.encoger} contentContainerStyle={estilos.cuerpoHoja} testID="cuerpo-hoja">
                {reducido ? children : <Animated.View entering={FadeIn.duration(MOVIMIENTO.normal)}>{children}</Animated.View>}
            </ScrollView>
            <Tocable etiqueta={texto} alPresionar={() => cambiar(!abierta)} estilo={estilos.botonHoja} testID="alternar-lista">
                <Icono size={16} color={colores.textoSuave} />
                <Texto suave>{texto}</Texto>
            </Tocable>
        </Animated.View>
    );
}

/** Se registra al abrir la hoja, después del «Atrás» del marco: Android llama primero al último. */
function AtrasCierraHoja({ alCerrar }: { alCerrar: () => void }) {
    const cerrar = useRef(alCerrar);
    useEffect(() => {
        cerrar.current = alCerrar;
    }, [alCerrar]);
    useAtrasAndroid(
        useCallback(() => {
            cerrar.current();
            return true;
        }, []),
    );
    return null;
}

function insigniaDe(p: Parada): { tono: "info" | "success" | "error" | "neutral"; icono: LucideIcon; texto: string } {
    if (p.orden.estado === "fallida") {
        return { tono: "error", icono: CircleX, texto: `${ESTADOS_TEXTO.fallida.texto} · parada ${p.numero}` };
    }
    switch (p.estado) {
        case "hecha":
            return { tono: "success", icono: Check, texto: `Hecha · parada ${p.numero}` };
        case "siguiente":
            return { tono: "info", icono: Navigation, texto: `Siguiente · parada ${p.numero}` };
        case "pendiente":
            return { tono: "neutral", icono: MapPin, texto: `Parada ${p.numero}` };
    }
}

/** «Cita 10:00–12:00» o la hora programada si no se acordó una ventana. */
function citaDe(o: OrdenVista): string | null {
    const cita = ventanaCita(o.cita) ?? horaCorta(o.cita?.inicio ?? o.programadaInicio);
    return cita ? `Cita ${cita}` : null;
}

const lugar = (o: OrdenVista) => [TIPOS_ORDEN[o.tipo], o.direccion.trim()].filter(Boolean).join(" · ");

function TarjetaParada({ parada, conRuta, aproximada, alVerOrden }: { parada: Parada; conRuta: boolean; aproximada: boolean; alVerOrden: (id: number) => void }) {
    const { estado } = useCampo();
    const { colores } = useTema();
    const { orden } = parada;
    const insignia = insigniaDe(parada);
    const cita = citaDe(orden);
    const porHacer = parada.estado !== "hecha";
    const comoLlegar = enlaceComoLlegar(orden);
    const llegada = horaCorta(parada.llegadaEstimada);
    const tarde = porHacer && estado.ruta?.paradas?.find((p) => p.ordenId === orden.id)?.fueraDeVentana === true;
    const viaje = porHacer && parada.viajeSeg !== null ? `${aproximada ? "Unos " : ""}${textoViaje(parada.viajeSeg)}` : null;
    const detalles = porHacer ? [parada.distanciaM !== null ? textoDistancia(parada.distanciaM) : null, llegada ? `llegada estimada ${llegada}` : null].filter(Boolean).join(" · ") : "";
    return (
        <View style={estilos.parada} testID="tarjeta-parada">
            <View style={estilos.filaInsignias}>
                <Insignia tono={insignia.tono} icono={insignia.icono} texto={insignia.texto} testID="insignia-parada" />
                {cita && porHacer ? <Insignia tono="warning" icono={Clock} texto={cita} /> : null}
            </View>
            <View>
                <Text style={[estilos.nombre, { color: colores.texto }]}>{nombreCliente(orden)}</Text>
                <Texto suave>{lugar(orden)}</Texto>
            </View>
            {viaje || detalles ? (
                <View style={estilos.viaje}>
                    {viaje ? <Text style={[TIPO.subtitulo, { color: colores.texto }]}>{viaje}</Text> : null}
                    {detalles ? <Texto suave>{detalles}</Texto> : null}
                </View>
            ) : porHacer && conRuta ? (
                <Texto suave>Entró después de publicar la ruta: todavía sin hora de llegada.</Texto>
            ) : null}
            {tarde ? <Nota icono={TriangleAlert} texto="Llegarías fuera de la hora acordada" /> : null}
            {parada.punto ? null : <Nota icono={MapPinOff} texto="Sin ubicación: no sale en el mapa" />}
            <View style={estilos.botones}>
                {comoLlegar ? (
                    <View style={estilos.crecer}>
                        <Boton variante="tinta" icono={Navigation} alPresionar={() => void Linking.openURL(comoLlegar)} etiqueta="Cómo llegar con Google Maps" testID="google-maps">
                            Google Maps
                        </Boton>
                    </View>
                ) : null}
                <View style={estilos.flex}>
                    <Boton variante="secundario" alPresionar={() => alVerOrden(orden.id)} testID="ver-orden">
                        Ver orden
                    </Boton>
                </View>
            </View>
        </View>
    );
}

function Nota({ icono: Icono, texto }: { icono: LucideIcon; texto: string }) {
    const { colores } = useTema();
    return (
        <View style={estilos.nota}>
            <Icono size={14} color={colores.tono.warning} />
            <Text style={[TIPO.pequeno, estilos.encoger, { color: colores.tono.warning }]}>{texto}</Text>
        </View>
    );
}

function ListaParadas({ ruta, conteo, alElegir }: { conteo: Conteo; ruta: ReturnType<typeof rutaMapa<OrdenVista>>; alElegir: (id: number) => void }) {
    const { colores } = useTema();
    const { total, hechas, fuera, metros } = conteo;
    // Como en el mapa: por su número, también las hechas (el teléfono las guarda al final).
    const enOrden = [...ruta.paradas].sort((a, b) => a.numero - b.numero);
    return (
        <View testID="lista-paradas" accessibilityLabel="Todas las paradas">
            <View style={estilos.filaInsignias}>
                <Text accessibilityRole="header" style={[TIPO.subtitulo, estilos.encoger, { color: colores.texto }]}>
                    {[`${total} ${total === 1 ? "parada" : "paradas"}`, metros !== null ? textoDistancia(metros) : null].filter(Boolean).join(" · ")}
                </Text>
                {hechas > 0 ? <Insignia tono="success" icono={Check} texto={`${hechas} ${hechas === 1 ? "hecha" : "hechas"}`} /> : null}
            </View>
            {fuera > 0 ? <Texto suave>{fuera === 1 ? "Una ya hecha no está en el teléfono." : `${fuera} ya hechas no están en el teléfono.`}</Texto> : null}
            {enOrden.map((p, i) => (
                <FilaParada key={p.orden.id} parada={p} primera={i === 0} conRuta={ruta.conRuta} alElegir={alElegir} />
            ))}
        </View>
    );
}

function FilaParada({ parada, primera, conRuta, alElegir }: { parada: Parada; primera: boolean; conRuta: boolean; alElegir: (id: number) => void }) {
    const { colores } = useTema();
    const { orden } = parada;
    const { tono, texto } = insigniaDe(parada);
    const hecha = parada.estado === "hecha";
    const hora = hecha ? horaCorta(orden.finalizadaEn) : (horaCorta(parada.llegadaEstimada) ?? (conRuta ? undefined : horaCorta(orden.cita?.inicio ?? orden.programadaInicio)));
    const debajo = (hecha ? undefined : ventanaCita(orden.cita)) ?? (parada.distanciaM !== null ? textoDistancia(parada.distanciaM) : undefined);
    const nombre = nombreCliente(orden);
    const Icono = orden.estado === "fallida" ? CircleX : hecha ? Check : null;
    return (
        <Tocable
            etiqueta={[texto, nombre, lugar(orden), hora ? `${hecha ? "terminada" : conRuta ? "llegada estimada" : "cita"} ${hora}` : null, parada.punto ? null : "sin ubicación"].filter(Boolean).join(", ")}
            alPresionar={() => alElegir(orden.id)}
            estilo={[estilos.filaParada, primera ? null : { borderTopWidth: 1, borderTopColor: colores.borde }]}
            testID={`fila-${orden.id}`}
        >
            <View style={[estilos.numero, { backgroundColor: hecha ? colores.fondoTono[tono] : colores.primarioSuave }]}>
                {Icono ? <Icono size={16} color={colores.insignia[tono]} /> : <Text style={[TIPO.etiqueta, { color: colores.primarioTexto }]}>{parada.numero}</Text>}
            </View>
            <View style={estilos.flex}>
                <Texto negrita>{nombre}</Texto>
                <Text style={[TIPO.pequeno, { color: colores.textoSuave }]}>{lugar(orden)}</Text>
                {parada.punto ? null : <Nota icono={MapPinOff} texto="Sin ubicación en el mapa" />}
            </View>
            <View style={estilos.horas}>
                {hora ? <Texto negrita>{hora}</Texto> : null}
                {debajo ? <Text style={[TIPO.pequeno, { color: colores.textoSuave }]}>{debajo}</Text> : null}
            </View>
        </Tocable>
    );
}

const SOMBRA = { shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6 } as const;

const estilos = StyleSheet.create({
    pantalla: { flex: 1 },
    flex: { flex: 1 },
    crecer: { flex: 2 },
    encoger: { flexShrink: 1 },
    arriba: { gap: ESPACIO.s, paddingHorizontal: ESPACIO.m, zIndex: 1 },
    cabeza: { flexDirection: "row", alignItems: "center", gap: ESPACIO.xs, paddingVertical: ESPACIO.xs, paddingRight: ESPACIO.l, borderRadius: RADIO.tarjeta, borderWidth: 1, ...SOMBRA },
    pildora: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: ESPACIO.s, paddingHorizontal: ESPACIO.m, paddingVertical: 6, borderRadius: RADIO.aviso, borderWidth: 1, ...SOMBRA },
    textoPildora: { flexShrink: 1, fontWeight: "600" },
    sinMapa: { padding: ESPACIO.m, gap: ESPACIO.m },
    tarjeta: { padding: ESPACIO.l, borderRadius: RADIO.tarjeta, borderWidth: 1 },
    abajo: { position: "absolute", left: 0, right: 0, bottom: 0 },
    sobreHoja: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", paddingHorizontal: ESPACIO.m, paddingBottom: ESPACIO.m },
    atribucion: { justifyContent: "flex-end" },
    atribucionAbierta: { alignItems: "flex-start", paddingHorizontal: ESPACIO.m, paddingBottom: ESPACIO.s },
    placaAtribucion: { alignSelf: "flex-start", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
    textoAtribucion: { fontSize: 12, lineHeight: 16 },
    hoja: { borderTopLeftRadius: RADIO.hoja, borderTopRightRadius: RADIO.hoja, borderWidth: 1, borderBottomWidth: 0, ...SOMBRA },
    asaZona: { alignItems: "center", paddingTop: ESPACIO.s, paddingBottom: ESPACIO.m },
    asa: { width: 40, height: 4, borderRadius: 2 },
    cuerpoHoja: { paddingHorizontal: ESPACIO.l, paddingBottom: ESPACIO.xs },
    botonHoja: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: ESPACIO.s },
    parada: { gap: ESPACIO.m },
    filaInsignias: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: ESPACIO.s },
    nombre: { fontSize: 20, lineHeight: 26, fontWeight: "700" },
    viaje: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: ESPACIO.s },
    nota: { flexDirection: "row", alignItems: "center", gap: 6 },
    botones: { flexDirection: "row", gap: ESPACIO.s },
    filaParada: { flexDirection: "row", alignItems: "center", gap: ESPACIO.m, paddingVertical: ESPACIO.m },
    numero: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
    horas: { alignItems: "flex-end" },
});
