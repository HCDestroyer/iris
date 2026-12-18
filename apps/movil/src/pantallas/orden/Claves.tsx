// Paso «Claves de los equipos» (contrato con Argos 0.16.0 §14), espejo del de la PWA
// (`apps/web/app/campo/_componentes/claves.tsx`): el técnico anota el usuario y la clave que dejó en
// cada equipo del cliente (la antena y el router en inalámbrico, el router y la ONU en fibra) o salta
// el paso con su motivo si la empresa no lo exige. La clave se escribe en un campo secreto (oculto con
// «Mostrar la clave», sin autocompletar ni sugerencias del teclado), entra a la cola cifrada del
// teléfono (`AlmacenSqlite` con el cifrador de `campo/cifrador.ts`) y el formulario se vacía en cuanto
// se guarda: nunca queda en la vista, en la lista ni en una captura (la pantalla bloquea las capturas
// mientras el formulario está abierto). Iris solo la escribe en Argos y nunca la lee de vuelta.
import { zodResolver } from "@hookform/resolvers/zod";
import { normalizarMac, type OrdenVista } from "@iris/sync";
import {
    ESTADOS_CLAVE,
    esquemaClaveEquipo,
    esquemaOmitirClaves,
    MOTIVOS_SIN_CLAVES,
    MOTIVOS_SIN_CLAVES_TEXTO,
    ROLES_EQUIPO_CLIENTE,
    textoErrorClave,
    type DatosClaveEquipo,
    type DatosOmitirClaves,
    type TonoEstado,
} from "@iris/sync/campo";
import { usePreventScreenCapture } from "expo-screen-capture";
import { CircleCheck, CircleSlash, Clock, KeyRound, SkipForward, TriangleAlert, UserRound, type LucideIcon } from "lucide-react-native";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { StyleSheet, View } from "react-native";
import { Aviso, Boton, Campo, Dialogo, Insignia, Opciones, Pila, Seccion, Tarjeta, Texto } from "../../componentes";
import { useBorrador } from "../../campo/borradores";
import { useCampo } from "../../campo/contexto";
import { useTema } from "../../tema/tema";
import { ESPACIO } from "../../tema/tokens";

type Clave = NonNullable<NonNullable<OrdenVista["clavesEquipo"]>["equipos"]>[number];
type Estado = Clave["estado"];
type Rol = keyof typeof ROLES_EQUIPO_CLIENTE;
type Motivo = (typeof MOTIVOS_SIN_CLAVES)[number];

const TONO_ESTADO: Record<Estado, { tono: TonoEstado; icono: LucideIcon }> = {
    por_enviar: { tono: "info", icono: Clock },
    pendiente: { tono: "warning", icono: Clock },
    registrada: { tono: "success", icono: CircleCheck },
    error: { tono: "error", icono: TriangleAlert },
    descartada: { tono: "neutral", icono: CircleSlash },
};

const VACIO: DatosClaveEquipo = { rol: "", identificador: "serie", serie: "", mac: "", usuario: "", clave: "" };

/** Aviso cuando las claves no se pueden anotar en la app (Argos < 0.16.0); sin nombres de sistemas (docs/ui/guia.md). */
export function AvisoClavesNoDisponibles() {
    return (
        <Aviso tono="neutral" icono={KeyRound} titulo="Las claves no se anotan en la app" testID="claves-no-disponibles">
            Por ahora el usuario y la clave de los equipos del cliente no se anotan aquí: pásaselos a tu supervisor.
        </Aviso>
    );
}

export function ClavesEquipos({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const claves = orden.clavesEquipo;
    if (!claves?.disponible) {
        return <AvisoClavesNoDisponibles />;
    }
    const anotadas = (claves.equipos ?? []).filter((k) => k.estado !== "descartada");
    const abierta = editable && orden.estado !== "cerrada";
    return (
        <Pila espacio={ESPACIO.l}>
            <Tarjeta
                titulo="Claves de los equipos"
                descripcion={`${
                    claves.exigidas
                        ? "La empresa pide anotar la clave de al menos un equipo del cliente."
                        : "Anota el usuario y la clave que dejaste en cada equipo del cliente, o salta el paso con su motivo."
                } Se envía al cerrar la orden y no se vuelve a mostrar.`}
                testID="claves-equipos"
            >
                {anotadas.length > 0 ? (
                    <View accessibilityLabel="Claves anotadas" style={estilos.lista}>
                        {/* Filas sin caja, separadas por una línea (docs/ui/movil.md). */}
                        {anotadas.map((k, i) => (
                            <Seccion key={k.id} primera={i === 0}>
                                <FilaClave clave={k} />
                            </Seccion>
                        ))}
                    </View>
                ) : null}
                {claves.omision && anotadas.length === 0 ? (
                    <Aviso tono="neutral" icono={SkipForward} titulo="Paso saltado" testID="claves-saltadas">
                        {`${MOTIVOS_SIN_CLAVES_TEXTO[claves.omision.motivo]}${claves.omision.detalle ? `: ${claves.omision.detalle}` : "."}`}
                    </Aviso>
                ) : null}
                {abierta ? (
                    <Seccion primera={anotadas.length === 0 && !claves.omision}>
                        <FormularioClave orden={orden} />
                    </Seccion>
                ) : null}
            </Tarjeta>
            {abierta && !claves.exigidas && anotadas.length === 0 ? <SaltarClaves orden={orden} /> : null}
        </Pila>
    );
}

function FilaClave({ clave: k }: { clave: Clave }) {
    const { tono, icono } = TONO_ESTADO[k.estado];
    const { colores } = useTema();
    return (
        <View style={estilos.fila} testID={`clave-${k.rol}`}>
            <View style={estilos.cabezaFila}>
                <KeyRound size={16} color={colores.textoSuave} accessibilityElementsHidden />
                <Texto negrita>{ROLES_EQUIPO_CLIENTE[k.rol]}</Texto>
                <Texto mono suave>
                    {k.serie ?? k.mac ?? ""}
                </Texto>
            </View>
            <View style={estilos.cabezaFila}>
                {k.conUsuario ? <Insignia tono="neutral" icono={UserRound} texto="Con usuario" /> : null}
                <Insignia tono={tono} icono={icono} texto={ESTADOS_CLAVE[k.estado]} testID={`estado-clave-${k.rol}`} />
            </View>
            {k.estado === "error" ? <Texto suave>{textoErrorClave(k.codigo)}</Texto> : null}
        </View>
    );
}

/** Equipos de la orden con serie o MAC, para precargar el identificador. */
function instalados(orden: OrdenVista) {
    return (orden.equipos ?? []).filter((e) => (e.accion === "instalar" || e.accion === "cambio") && (e.serie || e.mac));
}

function FormularioClave({ orden }: { orden: OrdenVista }) {
    // Con el formulario abierto, Android no deja tomar capturas ni grabar la pantalla (FLAG_SECURE) y
    // la vista previa de «Recientes» sale en blanco.
    usePreventScreenCapture("claves-equipos");
    const { motor, ejecutar } = useCampo();
    const form = useForm<DatosClaveEquipo>({ resolver: zodResolver(esquemaClaveEquipo), defaultValues: VACIO });
    const identificador = useWatch({ control: form.control, name: "identificador" });
    const clave = useWatch({ control: form.control, name: "clave" });
    const [equipo, setEquipo] = useState("");
    const equipos = instalados(orden);
    const errores = form.formState.errors;

    /** Guarda en la cola cifrada y vacía el formulario (la clave no se queda en la pantalla). */
    const guardar = async (d: DatosClaveEquipo, silencioso = false): Promise<boolean> => {
        if (d.rol === "") {
            return false;
        }
        const datos = {
            rol: d.rol,
            ...(d.identificador === "serie" ? { serie: d.serie.toUpperCase() } : { mac: normalizarMac(d.mac) ?? d.mac }),
            ...(d.usuario ? { usuario: d.usuario } : {}),
            clave: d.clave,
        };
        const ok = await ejecutar(() => motor.registrar("equipo.anotar_clave", orden.id, datos), "Clave guardada: se envía al cerrar la orden", { silencioso });
        if (ok) {
            form.reset(VACIO);
            setEquipo("");
        }
        return ok;
    };
    const enviar = form.handleSubmit((d) => guardar(d));
    // «Guardar y seguir» de la isla guarda la clave escrita (validada) antes de avanzar.
    useBorrador(
        "clave-equipo",
        {
            etiqueta: "Clave del equipo",
            pendiente: () => form.getValues("clave") !== "",
            guardar: async (opciones) => {
                if (!(await form.trigger())) {
                    return "Revisa los datos del equipo";
                }
                return (await guardar(form.getValues(), opciones?.silencioso)) ? true : "No se pudo guardar en el teléfono.";
            },
        },
        clave !== "",
    );

    const elegirEquipo = (valor: string) => {
        setEquipo(valor);
        const e = equipos.find((x) => x.id === valor);
        if (!e) {
            return;
        }
        if (e.serie) {
            form.setValue("identificador", "serie");
            form.setValue("serie", e.serie, { shouldValidate: true, shouldDirty: true });
        } else if (e.mac) {
            form.setValue("identificador", "mac");
            form.setValue("mac", e.mac, { shouldValidate: true, shouldDirty: true });
        }
    };

    return (
        <View style={estilos.formulario} accessibilityLabel="Anotar la clave de un equipo" testID="formulario-clave">
            <Controller
                control={form.control}
                name="rol"
                render={({ field }) => (
                    <Opciones<Rol>
                        etiqueta="Equipo"
                        columna
                        opciones={(Object.entries(ROLES_EQUIPO_CLIENTE) as [Rol, string][]).map(([valor, etiqueta]) => ({ valor, etiqueta }))}
                        valor={field.value === "" ? null : field.value}
                        alCambiar={field.onChange}
                        error={errores.rol?.message}
                    />
                )}
            />
            {equipos.length > 0 ? (
                <Opciones
                    etiqueta="Equipo instalado (precarga la serie o la MAC)"
                    columna
                    opciones={[{ valor: "", etiqueta: "Otro (escribir)" }, ...equipos.map((e) => ({ valor: e.id, etiqueta: [e.modelo, e.serie ?? e.mac].filter(Boolean).join(" · ") }))]}
                    valor={equipo}
                    alCambiar={elegirEquipo}
                />
            ) : null}
            <Opciones<"serie" | "mac">
                etiqueta="Identificar por"
                opciones={[
                    { valor: "serie", etiqueta: "Serie" },
                    { valor: "mac", etiqueta: "MAC" },
                ]}
                valor={identificador}
                alCambiar={(v) => form.setValue("identificador", v)}
            />
            {identificador === "serie" ? (
                <Controller
                    control={form.control}
                    name="serie"
                    render={({ field }) => (
                        <Campo
                            etiqueta="Número de serie"
                            valor={field.value}
                            alCambiar={field.onChange}
                            onBlur={field.onBlur}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            autoComplete="off"
                            error={errores.serie?.message}
                            testID="clave-serie"
                        />
                    )}
                />
            ) : (
                <Controller
                    control={form.control}
                    name="mac"
                    render={({ field }) => (
                        <Campo
                            etiqueta="MAC"
                            valor={field.value}
                            alCambiar={field.onChange}
                            onBlur={field.onBlur}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            autoComplete="off"
                            placeholder="AA:BB:CC:DD:EE:FF"
                            error={errores.mac?.message}
                            testID="clave-mac"
                        />
                    )}
                />
            )}
            <Controller
                control={form.control}
                name="usuario"
                render={({ field }) => (
                    <Campo
                        etiqueta="Usuario (opcional)"
                        valor={field.value}
                        alCambiar={field.onChange}
                        onBlur={field.onBlur}
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        autoComplete="off"
                        importantForAutofill="no"
                        error={errores.usuario?.message}
                        testID="clave-usuario"
                    />
                )}
            />
            <Controller
                control={form.control}
                name="clave"
                render={({ field }) => (
                    // Secreto: oculto por defecto con «Mostrar la clave»; sin autocompletar, sin
                    // corrector ni sugerencias del teclado y fuera del autollenado del sistema.
                    <Campo
                        etiqueta="Clave"
                        secreto
                        nombreSecreto="la clave"
                        valor={field.value}
                        alCambiar={field.onChange}
                        onBlur={field.onBlur}
                        autoComplete="off"
                        textContentType="none"
                        importantForAutofill="no"
                        ayuda="Se guarda protegida en el teléfono y se borra al enviarse."
                        error={errores.clave?.message}
                        testID="clave-clave"
                    />
                )}
            />
            <Boton variante="secundario" icono={KeyRound} cargando={form.formState.isSubmitting} alPresionar={() => void enviar()} testID="guardar-clave">
                Guardar clave
            </Boton>
        </View>
    );
}

function SaltarClaves({ orden }: { orden: OrdenVista }) {
    const { motor, ejecutar } = useCampo();
    const [abierto, setAbierto] = useState(false);
    const form = useForm<DatosOmitirClaves>({ resolver: zodResolver(esquemaOmitirClaves), defaultValues: { motivo: "", detalle: "" } });
    const motivo = useWatch({ control: form.control, name: "motivo" });
    const errores = form.formState.errors;
    const cerrar = () => {
        setAbierto(false);
        form.reset();
    };
    const enviar = form.handleSubmit(async (d) => {
        const motivoElegido = d.motivo;
        if (motivoElegido === "") {
            return;
        }
        const ok = await ejecutar(
            () => motor.registrar("orden.omitir_claves", orden.id, { motivo: motivoElegido, ...(d.detalle ? { detalle: d.detalle } : {}) }),
            "Paso de las claves saltado",
        );
        if (ok) {
            cerrar();
        }
    });
    return (
        <>
            <Boton variante="secundario" icono={SkipForward} alPresionar={() => setAbierto(true)} testID="saltar-claves">
                Saltar este paso
            </Boton>
            <Dialogo
                abierto={abierto}
                alCerrar={cerrar}
                cambios={form.formState.isDirty}
                titulo="Saltar las claves de los equipos"
                descripcion="Indica por qué no anotas las claves: queda en la orden."
                testID="dialogo-saltar-claves"
                pie={
                    <Boton cargando={form.formState.isSubmitting} alPresionar={() => void enviar()} testID="confirmar-saltar-claves">
                        Saltar el paso
                    </Boton>
                }
            >
                <Pila>
                    <Controller
                        control={form.control}
                        name="motivo"
                        render={({ field }) => (
                            <Opciones<Motivo>
                                etiqueta="Motivo"
                                columna
                                opciones={MOTIVOS_SIN_CLAVES.map((m) => ({ valor: m, etiqueta: MOTIVOS_SIN_CLAVES_TEXTO[m] }))}
                                valor={field.value === "" ? null : field.value}
                                alCambiar={(v) => form.setValue("motivo", v, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
                                error={errores.motivo?.message}
                            />
                        )}
                    />
                    {motivo === "otro" ? (
                        <Controller
                            control={form.control}
                            name="detalle"
                            render={({ field }) => (
                                <Campo etiqueta="Detalle" valor={field.value} alCambiar={field.onChange} onBlur={field.onBlur} multiline numberOfLines={3} error={errores.detalle?.message} testID="detalle-saltar" />
                            )}
                        />
                    ) : null}
                </Pila>
            </Dialogo>
        </>
    );
}

const estilos = StyleSheet.create({
    lista: { gap: ESPACIO.m },
    fila: { gap: ESPACIO.s },
    cabezaFila: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: ESPACIO.s },
    formulario: { gap: ESPACIO.m },
});
