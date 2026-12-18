// Llamar al cliente desde la orden (E4c fase 3, maqueta aprobada: pantallas 23 a 36), lo que dibuja
// la app de Android. La lógica es la de `src/campo/telefono.tsx` y los textos los de
// `@iris/sync/campo` (`telefono.ts`): los mismos que la app del navegador.
//  - `BotonLlamarOrden`: abre la hoja «Llamar a…» (o, sin permiso para anotar, el `tel:` de siempre).
//  - `CapaTelefono`: la hoja, la explicación del micrófono, la llamada entrante («Llamada de la
//    empresa», E4c fase 4) y la llamada a pantalla completa.
//  - `AvisoLlamadaOrden`: el aviso de la orden después de intentar llamar por la empresa.
//  - `IndicadorTelefono`: el teléfono del encabezado (verde: se puede llamar por la empresa).
//  - `TarjetaLlamadas`: las llamadas de la orden (del servidor con señal y las directas en la cola).
import type { OrdenVista } from "@iris/sync";
import {
    AVISOS_LLAMADA,
    enlaceTelefono,
    filasLlamadas,
    formaEmpresa,
    inicialesLlamada,
    numerosDeOrden,
    relojLlamada,
    TEXTOS_LLAMADA as T,
    textoIndicadorTelefono,
    textoPieLlamada,
    textoSinEmpresa,
    type AvisoLlamada,
    type FilaLlamada,
    type Llamada,
    type NumeroOrden,
} from "@iris/sync/campo";
import {
    ClipboardList,
    CloudUpload,
    Grid3x3,
    Mic,
    MicOff,
    Phone,
    PhoneMissed,
    BellOff,
    PhoneIncoming,
    PhoneOff,
    PhoneOutgoing,
    RotateCw,
    Settings,
    Signal,
    Smartphone,
    TriangleAlert,
    Volume2,
    VolumeX,
    X,
    type LucideIcon,
} from "lucide-react-native";
import { useEffect, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Aviso, Boton, BotonRedondo, Dialogo, Opciones, Seccion, Tarjeta, Texto } from "../componentes";
import { AnilloLlamando, ControlesLlamada, ControlLlamada, PantallaLlamadaCompleta, TecladoTelefono } from "../componentes/llamada";
import { useCampo } from "../campo/contexto";
import { TEXTOS_ENTRANTE as E } from "../campo/entrantes";
import { useTelefonoCampo, type LlamadaActiva } from "../campo/telefono";
import { useTema } from "../tema/tema";
import { ESPACIO, TIPO } from "../tema/tokens";

const ICONOS_AVISO: Record<AvisoLlamada, LucideIcon> = { iris: PhoneOff, senal: Signal, microfono: MicOff, no_contesto: PhoneMissed, ocupado: PhoneOff, limite: PhoneOff };

/** El botón «Llamar» de la orden: abre la hoja (o, sin permiso para anotar, el `tel:` de siempre). */
export function BotonLlamarOrden({ orden, etiqueta = "Llamar", tamano, fondo, tinta, borde, testID }: { orden: OrdenVista; etiqueta?: string; tamano?: number; fondo: string; tinta: string; borde?: string; testID?: string }) {
    const t = useTelefonoCampo();
    const numeros = numerosDeOrden(orden);
    const primero = numeros[0];
    if (!primero) return null;
    const comunes = { icono: Phone, fondo, tinta, ...(tamano ? { tamano } : {}), ...(borde ? { borde } : {}), ...(testID ? { testID } : {}) };
    if (!t?.puede) {
        return <BotonRedondo {...comunes} etiqueta={etiqueta} alPresionar={() => void Linking.openURL(enlaceTelefono(primero.telefono)).catch(() => undefined)} />;
    }
    return <BotonRedondo {...comunes} etiqueta="Llamar al cliente" alPresionar={() => t.abrirHoja(orden)} />;
}

/** La hoja, la explicación del micrófono y la llamada a pantalla completa (una a la vez). */
export function CapaTelefono() {
    const t = useTelefonoCampo();
    if (!t) return null;
    return (
        <>
            {t.hoja ? <HojaLlamar orden={t.hoja} /> : null}
            <HojaPermiso />
            {t.activa ? <PantallaLlamada activa={t.activa} /> : t.entrante ? <PantallaEntrante /> : null}
        </>
    );
}

/** «Llamar a …» (pantallas 24, 24b y 31): el número, por la empresa o desde mi celular. */
function HojaLlamar({ orden }: { orden: OrdenVista }) {
    const t = useTelefonoCampo();
    const { estado } = useCampo();
    const { colores } = useTema();
    const numeros = numerosDeOrden(orden);
    const [elegido, setElegido] = useState<NumeroOrden["clave"] | undefined>(numeros[0]?.clave);
    if (!t) return null;
    const numero = numeros.find((n) => n.clave === elegido) ?? numeros[0];
    const forma = formaEmpresa(estado.conexion, t.mio);
    const sinEmpresa = forma.ofrecer ? null : textoSinEmpresa(forma.motivo);
    const sinSenal = !forma.ofrecer && forma.motivo === "sin_senal";
    const nombre = orden.cliente?.nombre ?? orden.contacto.nombre ?? "el cliente";
    return (
        <Dialogo abierto alCerrar={t.cerrarHoja} titulo={`Llamar a ${nombre}`} testID="hoja-llamar">
            <View style={estilos.pila}>
                {numeros.length > 1 ? (
                    <Opciones
                        etiqueta="Número"
                        ocultarEtiqueta
                        columna
                        valor={numero?.clave}
                        alCambiar={(v) => setElegido(v)}
                        opciones={numeros.map((n) => ({ valor: n.clave, etiqueta: n.etiqueta, detalle: n.telefono.mostrar, icono: n.telefono.tipo === "movil" || n.clave === "movil" ? Smartphone : Phone }))}
                    />
                ) : numero ? (
                    <View style={estilos.numeroUnico} testID="numero-llamar">
                        {numero.telefono.tipo === "movil" || numero.clave === "movil" ? <Smartphone size={20} color={colores.textoSuave} /> : <Phone size={20} color={colores.textoSuave} />}
                        <View style={estilos.flex}>
                            <Texto negrita>{numero.etiqueta}</Texto>
                            <Texto suave>{numero.telefono.mostrar}</Texto>
                        </View>
                    </View>
                ) : null}
                {sinEmpresa ? (
                    <Aviso tono="warning" titulo={sinEmpresa.titulo} icono={sinSenal ? Signal : PhoneOff} testID="sin-empresa">
                        {sinEmpresa.detalle}
                    </Aviso>
                ) : null}
                {numero && forma.ofrecer ? (
                    <View style={estilos.pilaCorta}>
                        <Boton variante="tinta" icono={Phone} alPresionar={() => void t.llamarEmpresa(orden, numero)} testID="llamar-empresa">
                            {T.empresa}
                        </Boton>
                        <Texto suave estilo={estilos.centro}>
                            {T.empresaDetalle}
                        </Texto>
                    </View>
                ) : null}
                {numero ? (
                    <Boton variante={forma.ofrecer ? "secundario" : "tinta"} icono={Smartphone} alPresionar={() => void t.llamarCelular(orden, numero)} testID="llamar-celular">
                        {T.celular}
                    </Boton>
                ) : null}
                <View style={estilos.nota}>
                    <TriangleAlert size={16} color={colores.tono.warning} />
                    <Text style={[estilos.textoNota, { color: colores.textoSuave }]}>
                        {T.celularVera} <Text style={{ color: colores.texto, fontWeight: "700" }}>{T.celularAviso}</Text>. {sinSenal ? T.celularSinSenal : T.celularConSenal}
                    </Text>
                </View>
            </View>
        </Dialogo>
    );
}

/** El micrófono se pide al usarlo, con esta explicación antes del permiso del sistema (pantalla 32). */
function HojaPermiso() {
    const t = useTelefonoCampo();
    const { colores } = useTema();
    if (!t) return null;
    const p = t.permiso;
    return (
        <Dialogo abierto={p !== null} alCerrar={t.cerrarPermiso} titulo={T.permisoTitulo} testID="hoja-permiso">
            <View style={estilos.pila}>
                <View style={[estilos.iconoPermiso, { backgroundColor: colores.primarioSuave }]}>
                    <Mic size={26} color={colores.primarioTexto} />
                </View>
                <Text style={[estilos.textoCentro, { color: colores.textoSuave }]}>
                    {T.permisoDetalle} <Text style={{ color: colores.texto, fontWeight: "700" }}>{T.permisoBoton}</Text>.
                </Text>
                <Boton variante="tinta" icono={Mic} alPresionar={() => void t.permitirMicrofono()} testID="permitir-microfono">
                    {T.permisoPermitir}
                </Boton>
                <Boton variante="secundario" icono={Smartphone} alPresionar={() => (p ? void t.llamarCelular(p.orden, p.numero) : undefined)} testID="mejor-celular">
                    {T.permisoCelular}
                </Boton>
            </View>
        </Dialogo>
    );
}

/** El aviso de la orden después de intentar llamar por la empresa (pantallas 28–30 y 36). */
export function AvisoLlamadaOrden({ orden }: { orden: OrdenVista }) {
    const t = useTelefonoCampo();
    if (!t?.aviso || t.aviso.ordenId !== orden.id) return null;
    const { tipo, numero } = t.aviso;
    const a = AVISOS_LLAMADA[tipo];
    const otraVez = tipo === "no_contesto" || tipo === "ocupado";
    return (
        <Aviso
            tono={a.tono}
            titulo={a.titulo}
            icono={ICONOS_AVISO[tipo]}
            testID={`aviso-llamada-${tipo}`}
            accion={
                <View style={estilos.pilaCorta}>
                    {tipo === "microfono" ? (
                        <Boton variante="secundario" icono={Settings} alPresionar={t.abrirAjustes} testID="abrir-ajustes">
                            Abrir ajustes
                        </Boton>
                    ) : null}
                    {a.reintentar ? (
                        <Boton icono={otraVez ? Phone : RotateCw} alPresionar={() => void t.llamarEmpresa(orden, numero)} testID="reintentar-llamada">
                            {a.reintentar}
                        </Boton>
                    ) : null}
                    <Boton variante="secundario" icono={Smartphone} alPresionar={() => void t.llamarCelular(orden, numero)} testID="aviso-celular">
                        {T.celularCorto}
                    </Boton>
                </View>
            }
        >
            {a.detalleNativo ?? a.detalle}
        </Aviso>
    );
}

function useSegundos(desde: number | null): number {
    const [ahora, setAhora] = useState(() => Date.now());
    useEffect(() => {
        if (desde === null) return;
        const intervalo = setInterval(() => setAhora(Date.now()), 1000);
        return () => clearInterval(intervalo);
    }, [desde]);
    return desde === null ? 0 : Math.max(0, Math.floor((ahora - desde) / 1000));
}

/** La llamada por la empresa, a pantalla completa (pantallas 25, 26 y 33). */
function PantallaLlamada({ activa }: { activa: LlamadaActiva }) {
    const t = useTelefonoCampo();
    const { colores, campo, fuenteMono } = useTema();
    const [teclado, setTeclado] = useState(false);
    const [marcado, setMarcado] = useState("");
    const local = t && activa.id ? (t.estado.llamadas.find((l) => l.id === activa.id) ?? null) : null;
    const segundos = useSegundos(local?.desde ?? null);
    if (!t) return null;
    const nombre = activa.entrante ? activa.entrante.titulo : (activa.orden.cliente?.nombre ?? activa.orden.contacto.nombre ?? activa.numero.telefono.mostrar);
    const fase = local?.fase ?? "conectando";
    const enCurso = fase === "en_curso";
    const tipo = !activa.entrante && activa.numero.telefono.tipo === "movil" ? " · móvil" : "";
    const numeroVisible = activa.entrante ? (activa.entrante.numero !== nombre ? activa.entrante.numero : "") : activa.numero.telefono.mostrar;
    const silenciada = local?.silenciada ?? false;
    return (
        <PantallaLlamadaCompleta etiqueta={`Llamada con ${nombre}`} testID="pantalla-llamada">
            {teclado ? (
                <View style={estilos.cabezaTeclado}>
                    <Text style={[TIPO.subtitulo, { color: colores.texto }]}>{nombre}</Text>
                    <Text style={[estilos.reloj, { color: colores.textoSuave, fontFamily: fuenteMono }]}>{relojLlamada(segundos)}</Text>
                </View>
            ) : (
                <View style={estilos.cabeza}>
                    <AnilloLlamando iniciales={inicialesLlamada(nombre)} latiendo={!enCurso} />
                    <Text style={[estilos.nombre, { color: colores.texto }]} accessibilityRole="header">
                        {nombre}
                    </Text>
                    {numeroVisible ? (
                        <Text style={[TIPO.cuerpo, { color: colores.textoSuave }]}>
                            {numeroVisible}
                            {tipo}
                        </Text>
                    ) : null}
                    {enCurso ? (
                        <Text style={[estilos.reloj, { color: colores.textoSuave, fontFamily: fuenteMono }]} testID="reloj-llamada">
                            {relojLlamada(segundos)}
                        </Text>
                    ) : (
                        <View style={estilos.estadoLlamada} accessibilityLiveRegion="polite" testID="estado-llamada">
                            {activa.entrante ? <PhoneIncoming size={16} color={colores.textoSuave} /> : <PhoneOutgoing size={16} color={colores.textoSuave} />}
                            <Text style={[TIPO.cuerpo, { color: colores.textoSuave }]}>{activa.entrante ? E.conectando : fase === "llamando" ? T.sonando : T.llamando}</Text>
                        </View>
                    )}
                    {activa.entrante ? (
                        <View style={[estilos.pildora, { backgroundColor: colores.fondoTono.info }]}>
                            <PhoneIncoming size={14} color={colores.tono.info} />
                            <Text style={[estilos.textoPildora, { color: colores.tono.info }]}>{E.recibida}</Text>
                        </View>
                    ) : (
                        <View style={[estilos.pildora, { backgroundColor: campo.panel2 }]}>
                            <ClipboardList size={14} color={colores.textoSuave} />
                            <Text style={[estilos.textoPildora, { color: colores.textoSuave, fontFamily: fuenteMono }]}>{activa.orden.numero}</Text>
                        </View>
                    )}
                </View>
            )}
            {teclado ? (
                <View style={estilos.pilaCorta}>
                    <Texto suave estilo={estilos.centro}>
                        {T.teclado}
                    </Texto>
                    <Text style={[estilos.marcado, { color: colores.texto, fontFamily: fuenteMono }]} accessibilityLiveRegion="polite" testID="marcado">
                        {marcado.split("").join(" · ")}
                    </Text>
                    <TecladoTelefono
                        etiqueta="Teclado de la llamada"
                        deshabilitado={!enCurso || !local}
                        alTocar={(d) => {
                            setMarcado((m) => (m + d).slice(-16));
                            t.tono(d);
                        }}
                    />
                </View>
            ) : null}
            {local?.sinAudio && enCurso ? (
                <Aviso tono="warning" titulo="Sin audio del otro lado" icono={VolumeX} testID="sin-audio">
                    No llega sonido desde hace unos segundos. Si sigue así, cuelga y vuelve a llamar.
                </Aviso>
            ) : null}
            <View style={estilos.flex} />
            <ControlesLlamada>
                <ControlLlamada icono={silenciada ? MicOff : Mic} etiqueta={silenciada ? "Activar micrófono" : "Silenciar"} activo={silenciada} deshabilitado={!local} alPresionar={t.silenciar} testID="silenciar" />
                <ControlLlamada icono={Volume2} etiqueta="Altavoz" activo={t.altavoz} alPresionar={t.cambiarAltavoz} testID="altavoz" />
                <ControlLlamada icono={teclado ? X : Grid3x3} etiqueta={teclado ? "Ocultar" : "Teclado"} activo={teclado} deshabilitado={!enCurso} alPresionar={() => setTeclado((v) => !v)} testID="teclado" />
            </ControlesLlamada>
            <View style={estilos.colgar}>
                <ControlLlamada icono={PhoneOff} etiqueta="Colgar" peligro alPresionar={t.colgar} testID="colgar" />
            </View>
            <Text style={[estilos.textoCentro, { color: colores.textoSuave }]}>
                {textoPieLlamada(t.mio?.extension ?? null)}
                {"\n"}
                {T.pie}
            </Text>
        </PantallaLlamadaCompleta>
    );
}

/**
 * «Llamada de la empresa» (E4c fase 4, maqueta del 17 dic 2026): una llamada de la centralita que
 * suena en la app, a pantalla completa (también sobre la pantalla bloqueada). Quién llama, a qué
 * extensión, «Silenciar timbre», «Rechazar» (rojo) y «Contestar» (verde). El «Atrás» de Android no
 * la rechaza: solo los botones.
 */
function PantallaEntrante() {
    const t = useTelefonoCampo();
    const { colores } = useTema();
    const e = t?.entrante;
    if (!t || !e) return null;
    const numero = e.numero && e.numero !== e.titulo ? e.numero : "";
    return (
        <PantallaLlamadaCompleta etiqueta={`Llamada de ${e.titulo}`} testID="pantalla-entrante">
            <View style={estilos.cabeza}>
                <View style={[estilos.pildora, { backgroundColor: colores.fondoTono.info }]}>
                    <PhoneIncoming size={14} color={colores.tono.info} />
                    <Text style={[estilos.textoPildora, { color: colores.tono.info }]}>{E.etiqueta}</Text>
                </View>
                <AnilloLlamando iniciales={inicialesLlamada(e.titulo)} latiendo={!e.silenciado} />
                <Text style={[estilos.nombre, { color: colores.texto }]} accessibilityRole="header">
                    {e.titulo}
                </Text>
                {numero ? <Text style={[TIPO.cuerpo, { color: colores.textoSuave }]}>{numero}</Text> : null}
                <Text style={[TIPO.cuerpo, { color: colores.textoSuave }]}>{E.aTuExtension(t.mio?.extension ?? null)}</Text>
            </View>
            <View style={estilos.flex} />
            <View style={estilos.silenciar}>
                <ControlLlamada
                    icono={BellOff}
                    etiqueta={e.silenciado ? E.silenciado : E.silenciar}
                    activo={e.silenciado}
                    deshabilitado={e.silenciado}
                    alPresionar={t.silenciarEntrante}
                    testID="silenciar-timbre"
                />
            </View>
            <View style={estilos.accionesEntrante}>
                <ControlLlamada icono={PhoneOff} etiqueta={E.rechazar} peligro alPresionar={() => void t.rechazarEntrante()} testID="rechazar-entrante" />
                <ControlLlamada icono={Phone} etiqueta={E.contestar} exito alPresionar={() => void t.contestarEntrante()} testID="contestar-entrante" />
            </View>
        </PantallaLlamadaCompleta>
    );
}

/**
 * El teléfono en el encabezado (pantallas 23 y 27): un punto discreto (verde: se puede llamar por la
 * empresa; gris: no) que abre su hoja de estado. Solo si la persona puede llamar con su extensión.
 */
export function IndicadorTelefono() {
    const t = useTelefonoCampo();
    const { estado } = useCampo();
    const { colores, campo } = useTema();
    const [abierta, setAbierta] = useState(false);
    if (!t?.puede) return null;
    const forma = formaEmpresa(estado.conexion, t.mio);
    const listo = forma.ofrecer;
    const sin = forma.ofrecer ? null : textoSinEmpresa(forma.motivo);
    return (
        <>
            <BotonRedondo icono={Phone} etiqueta={textoIndicadorTelefono(forma)} fondo={campo.panel} tinta={colores.texto} borde={colores.borde} alPresionar={() => setAbierta(true)} testID="indicador-telefono">
                <View testID={listo ? "telefono-listo" : "telefono-no-listo"} style={[estilos.punto, { backgroundColor: listo ? colores.exito : colores.textoTenue, borderColor: campo.panel }]} />
            </BotonRedondo>
            <Dialogo abierto={abierta} alCerrar={() => setAbierta(false)} titulo="Teléfono" testID="hoja-telefono">
                <Seccion primera>
                    <View style={estilos.filaHoja}>
                        <Phone size={20} color={listo ? colores.exito : colores.textoSuave} />
                        <View style={estilos.flex}>
                            <Texto negrita>{listo ? "Teléfono listo para llamar" : (sin?.titulo ?? "Revisando el teléfono…")}</Texto>
                            <Texto suave>{listo ? `Extensión ${t.mio?.extension ?? ""}, por Iris. El cliente ve el número de la empresa.` : (sin?.detalle ?? "")}</Texto>
                            <Texto suave testID="recibir-en-hoja">{`${t.estadoRecibir.texto}. ${t.estadoRecibir.detalle}`}</Texto>
                        </View>
                    </View>
                </Seccion>
                <Seccion>
                    <View style={estilos.filaHoja}>
                        <Signal size={20} color={colores.textoSuave} />
                        <View style={estilos.flex}>
                            <Texto negrita>{T.datosTitulo}</Texto>
                            <Texto suave>{T.datos}</Texto>
                        </View>
                    </View>
                </Seccion>
            </Dialogo>
        </>
    );
}

/** Las llamadas de la orden (pantallas 34 y 35): del servidor (con señal) y las directas que siguen en la cola. */
export function TarjetaLlamadas({ orden }: { orden: OrdenVista }) {
    const t = useTelefonoCampo();
    const { estado } = useCampo();
    const { colores, campo } = useTema();
    const [servidor, setServidor] = useState<{ ordenId: number; lista: Llamada[] } | "error" | null>(null);
    const [reintento, setReintento] = useState(0);
    const enLinea = estado.conexion === "en_linea";
    const pendientes = estado.cola.filter((op) => op.tipo === "llamada.directa" && op.ordenId === orden.id).map((op) => ({ id: op.id, ocurridoEn: op.ocurridoEn }));
    const nPendientes = pendientes.length;
    const version = t?.version ?? 0;
    const api = t?.puede ? t.api : null;
    useEffect(() => {
        if (!enLinea || !api) return;
        let vigente = true;
        api.llamadasDeOrden(orden.id).then(
            (lista) => vigente && setServidor({ ordenId: orden.id, lista }),
            () => vigente && setServidor("error"),
        );
        return () => {
            vigente = false;
        };
    }, [enLinea, api, orden.id, nPendientes, version, reintento]);
    if (!t?.puede) return null;
    const lista = servidor && servidor !== "error" && servidor.ordenId === orden.id ? servidor.lista : [];
    const filas = filasLlamadas(lista, pendientes, t.mio?.extension ?? null);
    if (servidor === "error" && filas.length === 0) {
        return (
            <Aviso
                tono="warning"
                titulo="No se pudieron leer las llamadas de la orden"
                testID="llamadas-error"
                accion={
                    <Boton variante="secundario" icono={RotateCw} alPresionar={() => setReintento((n) => n + 1)}>
                        Reintentar
                    </Boton>
                }
            />
        );
    }
    if (filas.length === 0) return null;
    return (
        <Tarjeta titulo="Llamadas" testID="llamadas-orden">
            {filas.map((f, i) => (
                <FilaDeLlamada key={f.id} fila={f} primera={i === 0} colores={colores} fondo={campo.panel2} />
            ))}
            {servidor === "error" ? <Texto suave>No se pudieron leer las de la oficina; se muestran las de este teléfono.</Texto> : null}
        </Tarjeta>
    );
}

function FilaDeLlamada({ fila, primera, colores, fondo }: { fila: FilaLlamada; primera: boolean; colores: ReturnType<typeof useTema>["colores"]; fondo: string }) {
    const Icono = fila.tipo === "directa" ? Smartphone : fila.tono === "warning" ? PhoneMissed : PhoneOutgoing;
    const tinta = fila.tono === "success" ? colores.tono.success : fila.tono === "warning" ? colores.tono.warning : colores.textoSuave;
    return (
        <Seccion primera={primera} testID={`fila-llamada-${fila.tipo}`}>
            <View style={estilos.filaHoja}>
                <View style={[estilos.iconoFila, { backgroundColor: fondo }]}>
                    <Icono size={18} color={tinta} />
                </View>
                <View style={estilos.flex}>
                    <Texto negrita>{fila.titulo}</Texto>
                    <Texto suave>{fila.detalle}</Texto>
                    {fila.pendiente ? (
                        <View style={estilos.pendiente}>
                            <CloudUpload size={14} color={colores.tono.warning} />
                            <Text style={[TIPO.pequeno, { color: colores.tono.warning }]}>Se anota al volver la señal</Text>
                        </View>
                    ) : null}
                </View>
            </View>
        </Seccion>
    );
}

const estilos = StyleSheet.create({
    silenciar: { alignItems: "center", marginBottom: ESPACIO.xl },
    accionesEntrante: { flexDirection: "row", justifyContent: "space-around", marginBottom: ESPACIO.l },
    flex: { flex: 1 },
    pila: { gap: ESPACIO.m },
    pilaCorta: { gap: ESPACIO.s },
    centro: { textAlign: "center" },
    textoCentro: { ...TIPO.cuerpo, textAlign: "center" },
    numeroUnico: { flexDirection: "row", alignItems: "center", gap: ESPACIO.m, minHeight: 48 },
    nota: { flexDirection: "row", gap: ESPACIO.s, alignItems: "flex-start" },
    textoNota: { ...TIPO.pequeno, flexShrink: 1 },
    iconoPermiso: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", alignSelf: "center" },
    cabeza: { alignItems: "center", gap: ESPACIO.xs, paddingTop: ESPACIO.l },
    cabezaTeclado: { alignItems: "center", gap: ESPACIO.xs },
    nombre: { fontSize: 22, lineHeight: 28, fontWeight: "700", textAlign: "center", marginTop: ESPACIO.m },
    reloj: { fontSize: 16, fontVariant: ["tabular-nums"] },
    estadoLlamada: { flexDirection: "row", alignItems: "center", gap: ESPACIO.xs },
    pildora: { flexDirection: "row", alignItems: "center", gap: ESPACIO.xs, borderRadius: 999, paddingHorizontal: ESPACIO.s + 2, paddingVertical: ESPACIO.xxs, marginTop: ESPACIO.xs },
    textoPildora: { fontSize: 12, fontWeight: "600" },
    marcado: { minHeight: 32, fontSize: 24, fontWeight: "700", letterSpacing: 4, textAlign: "center" },
    colgar: { alignItems: "center" },
    punto: { position: "absolute", top: 4, right: 4, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
    filaHoja: { flexDirection: "row", gap: ESPACIO.m, alignItems: "flex-start" },
    iconoFila: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
    pendiente: { flexDirection: "row", alignItems: "center", gap: ESPACIO.xs },
});
