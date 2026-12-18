// TV del cliente (contrato con Argos 0.17.0 §12.2, B38), espejo de la PWA
// (`apps/web/app/campo/_componentes/tv.tsx`): en una instalación con TV, el técnico puede escribir el
// usuario y la contraseña de TV (opcionales: vacíos, se crean solos). La contraseña va en un campo
// secreto (oculto con «Mostrar la contraseña», sin autocompletar ni sugerencias), entra cifrada a la
// cola del teléfono y el formulario se vacía al guardar; con el formulario abierto, la pantalla no deja
// tomar capturas. «Servicio del cliente» muestra Internet y la TV, con «Reintentar TV» si falló.
import { zodResolver } from "@hookform/resolvers/zod";
import type { OrdenVista } from "@iris/sync";
import { avisoMensajeTV, CREDENCIALES_TV_DESCARTADAS, datosTV, entregaTV, ESTADOS_TV, esquemaTV, type DatosTV, type TonoEstado } from "@iris/sync/campo";
import { usePreventScreenCapture } from "expo-screen-capture";
import { CircleCheck, CircleDashed, Clock, Hand, Info, MessageCircle, RotateCw, Save, TriangleAlert, Tv, Wifi, type LucideIcon } from "lucide-react-native";
import { Controller, useForm, useWatch } from "react-hook-form";
import { StyleSheet, View } from "react-native";
import { Aviso, Boton, Campo, Insignia, Pila, Tarjeta, Texto } from "../../componentes";
import { useBorrador } from "../../campo/borradores";
import { useCampo } from "../../campo/contexto";
import { useTema } from "../../tema/tema";
import { ESPACIO } from "../../tema/tokens";

type TVOrden = NonNullable<OrdenVista["tv"]>;

const ICONO_TV: Record<TVOrden["estado"], LucideIcon> = {
    ninguna: CircleDashed,
    pendiente: Clock,
    en_proceso: Clock,
    lista: CircleCheck,
    fallida: TriangleAlert,
    descartada: CircleDashed,
};

const INTERNET: Record<TVOrden["internet"], { texto: string; tono: TonoEstado; icono: LucideIcon }> = {
    ninguna: { texto: "Se activa al cerrar", tono: "neutral", icono: CircleDashed },
    pendiente: { texto: "Por enviar", tono: "info", icono: Clock },
    en_proceso: { texto: "Activando", tono: "warning", icono: Clock },
    listo: { texto: "Activo", tono: "success", icono: CircleCheck },
    fallido: { texto: "No se activó", tono: "error", icono: TriangleAlert },
};

const VACIO: DatosTV = { usuario: "", contrasena: "" };

/** Lo que escribió el técnico no se usó: que no se lo dé al cliente. */
function AvisoDescartadas({ tv }: { tv: TVOrden }) {
    if (!tv.credencialesDescartadas) {
        return null;
    }
    return (
        <Aviso tono="warning" icono={TriangleAlert} titulo={CREDENCIALES_TV_DESCARTADAS.titulo} testID="tv-descartadas">
            {CREDENCIALES_TV_DESCARTADAS.texto}
        </Aviso>
    );
}

/** Texto de lo que anotó el técnico (sin la contraseña; «no se usó» si se generaron otras). */
function textoAnotado(tv: TVOrden): string {
    if (tv.credencialesDescartadas) {
        return "Usuario y contraseña: no se usaron";
    }
    return `Usuario: ${tv.usuario ?? "se crea solo"} · Contraseña: ${tv.conContrasena ? "guardada (no se muestra)" : "se crea sola"}`;
}

/** El paso «TV del cliente». */
export function PasoTV({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const tv = orden.tv;
    if (!tv?.disponible) {
        return null;
    }
    const e = entregaTV(tv.entrega, tv.conContrasena && !tv.credencialesDescartadas, tv.pedidaAlCerrar);
    return (
        <Pila espacio={ESPACIO.l}>
            <Tarjeta
                titulo="Usuario y contraseña de TV"
                descripcion={tv.puedeAnotar ? "Si el cliente quiere elegirlos, escríbelos. Vacíos, se crean solos al activar." : "La TV ya se pidió: lo que sigue se ve en el resumen."}
                testID="tv-paso"
            >
                {tv.anotadoEn ? (
                    <Texto suave testID="tv-anotada">
                        {textoAnotado(tv)}
                    </Texto>
                ) : null}
                <AvisoDescartadas tv={tv} />
                {editable && tv.puedeAnotar ? <FormularioTV orden={orden} /> : null}
            </Tarjeta>
            <Aviso tono={e.enPersona ? "neutral" : "info"} icono={e.enPersona ? Hand : MessageCircle} titulo={e.titulo} testID="tv-entrega">
                {e.texto}
            </Aviso>
        </Pila>
    );
}

function FormularioTV({ orden }: { orden: OrdenVista }) {
    usePreventScreenCapture("tv-cliente");
    const { motor, ejecutar } = useCampo();
    const form = useForm<DatosTV>({ resolver: zodResolver(esquemaTV), defaultValues: VACIO });
    const usuario = useWatch({ control: form.control, name: "usuario" });
    const contrasena = useWatch({ control: form.control, name: "contrasena" });
    const errores = form.formState.errors;
    const guardar = async (d: DatosTV, silencioso = false): Promise<boolean> => {
        const ok = await ejecutar(() => motor.registrar("orden.anotar_tv", orden.id, datosTV(d)), "TV guardada: se manda al activar", { silencioso });
        if (ok) {
            form.reset(VACIO);
        }
        return ok;
    };
    const enviar = form.handleSubmit((d) => guardar(d));
    useBorrador(
        "tv",
        {
            etiqueta: "TV del cliente",
            pendiente: () => form.getValues("usuario") !== "" || form.getValues("contrasena") !== "",
            guardar: async (opciones) => {
                if (!(await form.trigger())) {
                    return "Revisa el usuario o la contraseña de TV";
                }
                return (await guardar(form.getValues(), opciones?.silencioso)) ? true : "No se pudo guardar en el teléfono.";
            },
        },
        usuario !== "" || contrasena !== "",
    );
    return (
        <View style={estilos.formulario} accessibilityLabel="Usuario y contraseña de TV" testID="formulario-tv">
            <Controller
                control={form.control}
                name="usuario"
                render={({ field }) => (
                    <Campo
                        etiqueta="Usuario de TV (opcional)"
                        valor={field.value}
                        alCambiar={field.onChange}
                        onBlur={field.onBlur}
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        autoComplete="off"
                        importantForAutofill="no"
                        placeholder="p. ej. amorales"
                        ayuda="De 4 a 32: minúsculas, números, punto, guion y guion bajo."
                        error={errores.usuario?.message}
                        testID="tv-usuario"
                    />
                )}
            />
            <Controller
                control={form.control}
                name="contrasena"
                render={({ field }) => (
                    <Campo
                        etiqueta="Contraseña de TV (opcional)"
                        secreto
                        nombreSecreto="la contraseña"
                        valor={field.value}
                        alCambiar={field.onChange}
                        onBlur={field.onBlur}
                        autoComplete="off"
                        textContentType="none"
                        importantForAutofill="no"
                        ayuda="De 8 a 64 caracteres, sin espacios. Se guarda protegida y se borra al enviarse."
                        error={errores.contrasena?.message}
                        testID="tv-contrasena"
                    />
                )}
            />
            <Boton variante="secundario" icono={Save} cargando={form.formState.isSubmitting} alPresionar={() => void enviar()} testID="guardar-tv">
                Guardar TV
            </Boton>
        </View>
    );
}

/** Internet y TV en el resumen de la orden, con «Reintentar TV». */
export function ServicioTV({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const tv = orden.tv;
    const { colores } = useTema();
    if (!tv?.disponible) {
        return null;
    }
    const internet = INTERNET[tv.internet];
    const estado = ESTADOS_TV[tv.estado];
    const fallida = tv.estado === "fallida";
    return (
        <Pila espacio={ESPACIO.l}>
            <Tarjeta titulo="Servicio del cliente" descripcion="Internet y TV" testID="tv-servicio">
                <View style={estilos.fila}>
                    <Wifi size={16} color={colores.textoSuave} accessibilityElementsHidden />
                    <Texto negrita>Internet</Texto>
                    <View style={estilos.derecha}>
                        <Insignia tono={internet.tono} icono={internet.icono} texto={internet.texto} testID="tv-internet" />
                    </View>
                </View>
                <View style={estilos.fila}>
                    <Tv size={16} color={colores.textoSuave} accessibilityElementsHidden />
                    <Texto negrita>TV</Texto>
                    <View style={estilos.derecha}>
                        <Insignia tono={estado.tono} icono={ICONO_TV[tv.estado]} texto={estado.texto} testID="tv-estado" />
                    </View>
                </View>
                {tv.estado === "en_proceso" ? <Texto suave>Internet ya está activo. La TV suele quedar lista en unos minutos; no hace falta esperar aquí.</Texto> : null}
                {tv.estado === "lista" && tv.actual ? (
                    <Texto suave>{`Usuario: ${tv.actual.usuario ?? "—"} · Decodificadores: ${tv.actual.equipos ? String(tv.actual.equipos) : "ninguno todavía"}`}</Texto>
                ) : null}
                {fallida && tv.actual?.causaTexto ? <Texto estilo={{ color: colores.tono.error }}>{tv.actual.causaTexto}</Texto> : null}
                {fallida && tv.puedeReintentar && editable ? <ReintentarTV orden={orden} tv={tv} /> : null}
                <AvisoDescartadas tv={tv} />
                {tv.mensaje === "fallido" ? (
                    <Texto estilo={{ color: colores.tono.error }} testID="tv-mensaje-fallido">
                        No se le pudo mandar el mensaje con los datos de TV: entrégaselos en persona.
                    </Texto>
                ) : null}
                {tv.mensaje === "enviado" ? <Texto suave>Ya le llegaron por mensaje al cliente.</Texto> : null}
            </Tarjeta>
            {(fallida || tv.estado === "en_proceso") && orden.estado !== "cerrada" ? (
                <Aviso tono="neutral" icono={Info} titulo="Puedes cerrar la orden" testID="tv-puedes-cerrar">
                    Internet ya funciona. Si la TV sigue sin activarse, la oficina la reintenta después.
                </Aviso>
            ) : null}
        </Pila>
    );
}

function ReintentarTV({ orden, tv }: { orden: OrdenVista; tv: TVOrden }) {
    const { motor, ejecutar } = useCampo();
    const rechazo = tv.actual?.causa === "nodo_rechazo" || tv.actual?.causa === "iptv_usuario_ocupado";
    const form = useForm<DatosTV>({ resolver: zodResolver(esquemaTV), defaultValues: VACIO });
    const errores = form.formState.errors;
    const enviar = form.handleSubmit(async (d) => {
        const ok = await ejecutar(() => motor.registrar("orden.reintentar_tv", orden.id, datosTV(d)), "Reintento de la TV guardado");
        if (ok) {
            form.reset(VACIO);
        }
    });
    return (
        <View style={estilos.formulario} testID="reintentar-tv">
            {rechazo ? (
                <Controller
                    control={form.control}
                    name="usuario"
                    render={({ field }) => (
                        <Campo
                            etiqueta="Otro usuario de TV"
                            valor={field.value}
                            alCambiar={field.onChange}
                            onBlur={field.onBlur}
                            autoCapitalize="none"
                            autoCorrect={false}
                            spellCheck={false}
                            autoComplete="off"
                            error={errores.usuario?.message}
                            testID="tv-otro-usuario"
                        />
                    )}
                />
            ) : null}
            <Boton variante="secundario" icono={RotateCw} cargando={form.formState.isSubmitting} alPresionar={() => void enviar()} testID="boton-reintentar-tv">
                Reintentar TV
            </Boton>
        </View>
    );
}

/** En el cierre, antes de la firma: el mensaje con las credenciales no consta como enviado. */
export function AvisoTVAlCerrar({ orden }: { orden: OrdenVista }) {
    const tv = orden.tv;
    const aviso = tv?.disponible && orden.estado !== "cerrada" ? avisoMensajeTV(tv) : null;
    if (!aviso) {
        return null;
    }
    return (
        <Aviso tono="warning" icono={Hand} titulo={aviso.titulo} testID="tv-al-cerrar">
            {aviso.texto}
        </Aviso>
    );
}

const estilos = StyleSheet.create({
    formulario: { gap: ESPACIO.m },
    fila: { flexDirection: "row", alignItems: "center", gap: ESPACIO.s },
    derecha: { marginLeft: "auto" },
});
