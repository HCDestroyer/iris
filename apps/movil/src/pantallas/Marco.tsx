// Marco de la app con el diseño «combinada» (opción elegida por el PM, como la PWA): el encabezado va
// dentro del desplazamiento (se va al bajar y vuelve compacto al subir) con los indicadores de estado
// junto a buscar, la vista actual, el aviso que entra desde arriba con su acción y la isla de menú
// Hoy · Chat · «+» · Agenda · Yo, que se encoge al bajar. «Atrás» de Android vuelve a la vista anterior. Baja el
// paquete del día al abrir y al cambiar el día, con espera exponencial tras un error (como la PWA).
import { ErrorTransporte } from "@iris/sync";
import { DESPLAZAMIENTO_INICIAL, desplazar, hoyEnGuatemala, RegistroAccionPie, urlDeVista } from "@iris/sync/campo";
import { Building2, KeyRound, LocateFixed, LocateOff } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Aviso, AvisoEmergente, Boton } from "../componentes";
import { ProveedorAccionPie, useAccionPieDe } from "../campo/accion-pie";
import { ProveedorBorradores } from "../campo/borradores";
import { useAtrasAndroid } from "../campo/atras";
import { useCampo } from "../campo/contexto";
import { activarHuella, CODIGO_CAMBIO_CONTRASENA, debeOfrecerHuella } from "../sesion/sesion";
import { useMovimiento, useTema } from "../tema/tema";
import { ESPACIO } from "../tema/tokens";
import { OrdenesLibres } from "./OrdenesLibres";
import { NuevaTarea } from "./Tareas";
import { AgendaDia, AgendaSemana } from "./Agenda";
import { ConversacionChat, ListaChat, NuevoChat } from "./Chat";
import { BarraCompacta, Encabezado } from "./Encabezado";
import { IslaAccion, IslaMenu, IslaPasos } from "./Isla";
import { ListaOrdenes, type CargaPaquete } from "./ListaOrdenes";
import { MiBodega } from "./MiBodega";
import { MiRuta } from "./MiRuta";
import { DetalleOrden } from "./orden/DetalleOrden";
import { Pendientes } from "./Pendientes";
import { DetalleTraslado, PorRecibir } from "./PorRecibir";
import { Yo } from "./Yo";

const ESPERA_BASE_MS = 5_000;
const ESPERA_MAX_MS = 10 * 60_000;

export function Marco({
    empresa,
    cambiarEmpresa,
    alSesionVencida,
    alExigirContrasena,
}: {
    empresa: string | null;
    cambiarEmpresa?: () => void;
    alSesionVencida: () => void;
    /** Un admin le puso una contraseña temporal con la app abierta: «Crea tu contraseña». */
    alExigirContrasena?: () => void;
}) {
    const { motor, estado, vista, pedidoMapa, atras } = useCampo();
    useAtrasAndroid(atras);
    useAvisoDeRechazos();
    useOfertaHuella();
    const { campo } = useTema();
    const margen = useSafeAreaInsets();
    // Por vista: cada una empieza arriba, con el encabezado completo y la isla sin encoger.
    const url = urlDeVista(vista);
    const [porVista, setPorVista] = useState({ url, d: DESPLAZAMIENTO_INICIAL });
    const desplazamiento = porVista.url === url ? porVista.d : DESPLAZAMIENTO_INICIAL;
    const altoEncabezado = useRef(0);
    const alDesplazar = useCallback(
        (e: NativeSyntheticEvent<NativeScrollEvent>) => {
            const y = e.nativeEvent.contentOffset.y;
            setPorVista((p) => ({ url, d: desplazar(p.url === url ? p.d : DESPLAZAMIENTO_INICIAL, y, altoEncabezado.current) }));
        },
        [url],
    );
    // Las pantallas con firma («Firmar y cerrar orden», «Confirmar recepción») ponen su acción en una
    // isla fija abajo, en lugar de la de menú o la de pasos (sobre la isla no flota nada).
    const [registroPie] = useState(() => new RegistroAccionPie());
    const accionPie = useAccionPieDe(registroPie);
    // Mientras el dedo firma, el contenido no se desplaza (el trazo no mueve la pantalla).
    const [firmando, setFirmando] = useState(false);
    // Los pasos de la orden llevan su propia isla («Anterior» · «Siguiente» o «Guardar y seguir»); la
    // firma y el cierre, la de su acción.
    const paso = vista.tipo === "orden" ? vista.paso : undefined;
    // La conversación y el mapa ocupan la pantalla (con su propio encabezado y lo suyo abajo): sin isla.
    const conIsla = accionPie === null && paso === undefined && vista.tipo !== "conversacion" && vista.tipo !== "mapa";
    // El chat lleva su propio desplazamiento (deslizar para actualizar, el hilo).
    const pantallaChat = vista.tipo === "chat" || vista.tipo === "chat_nuevo" || vista.tipo === "conversacion";
    const conIslaPasos = accionPie === null && vista.tipo === "orden" && paso !== undefined && paso !== "cierre";
    const [carga, setCarga] = useState<CargaPaquete>({ estado: "inactiva" });
    const descargando = useRef(false);
    const espera = useRef({ fallos: 0, hasta: 0 });
    const ultimoDia = useRef<string | null>(null);

    const bajarPaquete = useCallback(
        async (manual = true) => {
            if (descargando.current || (!manual && Date.now() < espera.current.hasta)) {
                return;
            }
            descargando.current = true;
            const hoy = hoyEnGuatemala();
            ultimoDia.current = hoy;
            if (manual || motor.obtenerEstado().fecha === null) {
                setCarga({ estado: "cargando" });
            }
            try {
                await motor.cargarPaquete(hoy);
                espera.current = { fallos: 0, hasta: 0 };
                setCarga({ estado: "lista" });
            } catch (e) {
                if (e instanceof ErrorTransporte && e.codigo === CODIGO_CAMBIO_CONTRASENA) {
                    // Se cambia en la app («Crea tu contraseña»), no en el panel.
                    if (alExigirContrasena) {
                        alExigirContrasena();
                        return;
                    }
                    setCarga({ estado: "error", mensaje: "Tienes que cambiar tu contraseña antes de seguir." });
                    return;
                }
                if (e instanceof ErrorTransporte && e.esDeSesion) {
                    alSesionVencida();
                }
                const fallos = espera.current.fallos + 1;
                espera.current = { fallos, hasta: Date.now() + Math.min(ESPERA_BASE_MS * 2 ** (fallos - 1), ESPERA_MAX_MS) };
                const sinSenal = e instanceof ErrorTransporte && e.tipo === "red";
                setCarga({ estado: "error", mensaje: sinSenal ? "Sin señal: se usan las órdenes guardadas en el teléfono." : "No se pudieron bajar las órdenes del día." });
            } finally {
                descargando.current = false;
            }
        },
        [motor, alSesionVencida, alExigirContrasena],
    );

    useEffect(() => {
        const revisar = () => void bajarPaquete(false);
        revisar();
        // Con la app abierta al pasar la medianoche de Guatemala se baja el paquete del día nuevo.
        const t = setInterval(() => {
            if (ultimoDia.current !== hoyEnGuatemala()) {
                void bajarPaquete(false);
            }
        }, 60_000);
        return () => clearInterval(t);
    }, [bajarPaquete]);

    return (
        <ProveedorBorradores>
        <ProveedorAccionPie registro={registroPie} bloquearDesplazamiento={setFirmando}>
        <View className="flex-1 bg-background" style={[estilos.pantalla, { backgroundColor: campo.lienzo }]}>
            {vista.tipo === "mapa" ? (
                <MiRuta key={`${vista.parada ?? 0}-${pedidoMapa}`} inicial={vista.parada ?? null} />
            ) : pantallaChat ? (
                vista.tipo === "conversacion" ? (
                    <ConversacionChat id={vista.id} />
                ) : vista.tipo === "chat_nuevo" ? (
                    <NuevoChat />
                ) : (
                    <ListaChat />
                )
            ) : (
            /* Cada vista empieza arriba (como la PWA al navegar). */
            // Con el teclado abierto, el campo enfocado (checklist, materiales, cierre) sube por encima.
            <KeyboardAwareScrollView
                bottomOffset={24}
                key={url}
                contentContainerStyle={[estilos.contenido, { paddingTop: margen.top + 8, paddingBottom: margen.bottom + 180 }]}
                keyboardShouldPersistTaps="handled"
                onScroll={alDesplazar}
                scrollEnabled={!firmando}
                scrollEventThrottle={16}
                testID="desplazamiento"
            >
                <View
                    onLayout={(e) => {
                        altoEncabezado.current = e.nativeEvent.layout.height;
                    }}
                >
                    <Encabezado alEntrar={alSesionVencida} alElegirEmpresa={cambiarEmpresa} />
                </View>
                <ExplicacionUbicacion />
                {estado.conexion === "sin_sesion" ? (
                    <Aviso tono="error" icono={KeyRound} titulo="Tu sesión venció" accion={<Boton alPresionar={alSesionVencida}>Volver a entrar</Boton>}>
                        Lo pendiente sigue guardado y se envía al volver a entrar.
                    </Aviso>
                ) : null}
                {estado.conexion === "sin_empresa" ? (
                    <Aviso
                        tono="error"
                        icono={Building2}
                        titulo="Ya no puedes trabajar en esta empresa"
                        accion={cambiarEmpresa ? <Boton variante="secundario" alPresionar={cambiarEmpresa}>Elegir empresa</Boton> : undefined}
                    >
                        Lo pendiente sigue guardado en el teléfono.
                    </Aviso>
                ) : null}
                <EntradaVista>
                {vista.tipo === "orden" ? (
                    <DetalleOrden id={vista.id} paso={vista.paso} />
                ) : vista.tipo === "pendientes" ? (
                    <Pendientes />
                ) : vista.tipo === "recibir" ? (
                    <PorRecibir />
                ) : vista.tipo === "traslado" ? (
                    <DetalleTraslado id={vista.id} />
                ) : vista.tipo === "yo" ? (
                    <Yo empresa={empresa} cambiarEmpresa={cambiarEmpresa} bajarPaquete={() => bajarPaquete(true)} />
                ) : vista.tipo === "bodega" ? (
                    <MiBodega />
                ) : vista.tipo === "agenda" ? (
                    <AgendaDia dia={vista.dia} />
                ) : vista.tipo === "semana" ? (
                    <AgendaSemana />
                ) : vista.tipo === "nueva_tarea" ? (
                    <NuevaTarea />
                ) : vista.tipo === "libres" ? (
                    <OrdenesLibres />
                ) : (
                    <ListaOrdenes carga={carga} bajarPaquete={() => bajarPaquete(true)} />
                )}
                </EntradaVista>
            </KeyboardAwareScrollView>
            )}
            {/* La barra compacta va debajo de la franja (no la tapa). */}
            <BarraCompacta visible={desplazamiento.compacto} arriba={margen.top} alEntrar={alSesionVencida} alElegirEmpresa={cambiarEmpresa} />
            {/* Franja sólida bajo la barra de estado, siempre a la vista y encima de todo lo de arriba:
                el contenido que sube nunca se ve detrás de la hora. */}
            <View testID="franja-superior" pointerEvents="none" style={[estilos.franja, { height: margen.top, backgroundColor: campo.lienzo }]} />
            {conIsla ? <IslaMenu encogida={desplazamiento.islaEncogida} abajo={margen.bottom} /> : null}
            {conIslaPasos && vista.tipo === "orden" && paso ? <IslaPasos id={vista.id} paso={paso} encogida={desplazamiento.islaEncogida} abajo={margen.bottom} /> : null}
            {accionPie ? <IslaAccion registrada={accionPie} encogida={desplazamiento.islaEncogida} abajo={margen.bottom} /> : null}
            <AvisoDelMarco />
        </View>
        </ProveedorAccionPie>
        </ProveedorBorradores>
    );
}

/** El aviso que entra desde arriba (`notificacion` del contexto): el `Toast` de HeroUI Native. */
function AvisoDelMarco() {
    const { notificacion, cerrarNotificacion } = useCampo();
    return <AvisoEmergente aviso={notificacion} alCerrar={cerrarNotificacion} />;
}

/**
 * Tras entrar con la contraseña, el primer aviso ofrece la huella una sola vez: «no» queda guardado
 * al mostrarlo (si lo ignora o lo cierra, no vuelve a salir); «Usar huella» la enciende.
 */
function useOfertaHuella() {
    const { notificar } = useCampo();
    useEffect(() => {
        let vivo = true;
        void debeOfrecerHuella().then((ofrecer) => {
            if (!vivo || !ofrecer) {
                return;
            }
            activarHuella(false);
            notificar({
                tono: "info",
                texto: "¿Usar tu huella la próxima vez?",
                accion: {
                    texto: "Usar huella",
                    alPresionar: () => {
                        activarHuella(true);
                        notificar({ tono: "success", texto: "Listo: Iris te pedirá la huella al abrir. Puedes apagarlo en «Yo»." });
                    },
                },
            });
        });
        return () => {
            vivo = false;
        };
    }, [notificar]);
}

/**
 * Un rechazo nuevo del servidor entra desde arriba con «Revisar» (lleva a «Por enviar»): nunca pasa
 * en silencio. Solo cuando crece; los que ya estaban al abrir los muestra la píldora.
 */
function useAvisoDeRechazos() {
    const { estado, notificar, navegar } = useCampo();
    const rechazos = estado.rechazos.length + estado.subidas.rechazadas;
    const previos = useRef(rechazos);
    useEffect(() => {
        if (rechazos > previos.current) {
            const nuevos = rechazos - previos.current;
            notificar({
                tono: "error",
                texto: nuevos === 1 ? "El servidor rechazó una acción." : `El servidor rechazó ${nuevos} acciones.`,
                accion: { texto: "Revisar", alPresionar: () => navegar({ tipo: "pendientes" }) },
            });
        }
        previos.current = rechazos;
    }, [rechazos, notificar, navegar]);
}

/** Explicación antes de que el sistema pida el permiso (la primera vez, con una orden en curso). */
function ExplicacionUbicacion() {
    const { estadoRastreo, rastreo } = useCampo();
    if (!rastreo || estadoRastreo.tipo !== "explicar" || estadoRastreo.ahoraNo) {
        if (estadoRastreo.tipo === "sin_permiso") {
            return (
                <Aviso tono="warning" icono={LocateOff} titulo="Sin permiso de ubicación">
                    Todo funciona igual; despacho no verá dónde vas. Puedes activarlo en los ajustes del teléfono (Ubicación → Iris Campo → «Permitir todo el tiempo»).
                </Aviso>
            );
        }
        return null;
    }
    return (
        <Aviso
            tono="info"
            icono={LocateFixed}
            titulo="¿Compartir tu ubicación?"
            testID="explicacion-ubicacion"
            accion={
                <>
                    <Boton alPresionar={() => void rastreo.aceptarExplicacion()}>Permitir ubicación</Boton>
                    <Boton variante="fantasma" alPresionar={() => rastreo.ahoraNo()}>
                        Ahora no
                    </Boton>
                </>
            }
        >
            Mientras tengas una orden en curso (en camino o en sitio) Iris envía un punto por minuto a despacho, también con la app en segundo plano. Con la orden pausada, cerrada o sin
            órdenes en curso no se registra nada. Sin la ubicación todo funciona igual.
        </Aviso>
    );
}

/**
 * Entrada de una vista: se funde en 200 ms al llegar (la vista se monta de nuevo en cada cambio:
 * el desplazamiento lleva `key={url}`), para que se note el cambio sin que la pantalla salte. Con
 * «Reducir movimiento», sin animación ni envoltura.
 */
function EntradaVista({ children }: { children: ReactNode }) {
    const { reducido, d } = useMovimiento();
    if (reducido) {
        return <>{children}</>;
    }
    return <Animated.View entering={FadeIn.duration(d.normal)}>{children}</Animated.View>;
}

const estilos = StyleSheet.create({
    flex: { flex: 1 },
    pantalla: { flex: 1 },
    halo: { width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center" },
    punto: { width: 8, height: 8, borderRadius: 4 },
    filaBarra: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
    contenido: { paddingHorizontal: ESPACIO.l, gap: ESPACIO.l },
    // Encima de lo que se desplaza y de la barra compacta (que va debajo y nunca la cruza quieta).
    franja: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 },
});
