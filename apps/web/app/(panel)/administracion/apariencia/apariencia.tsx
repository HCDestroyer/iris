"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
    avisar,
    Aviso,
    Boton,
    Campo,
    cn,
    DialogoConfirmar,
    FormularioPagina,
    GrupoOpciones,
    GrupoSegmentado,
    InsigniaEstado,
    SeccionFormulario,
    SelectorArchivo,
    type OpcionGrupo,
    type OpcionSegmentada,
} from "@iris/ui";
import { CircleCheck, Eye, Factory, ImageUp, Monitor, Moon, RotateCw, Sun, Trash2, Undo2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Controller, useForm } from "react-hook-form";
import { estiloFondo, VistaMarca } from "@/componentes/apariencia/inicio-sesion";
import { useApariencia } from "@/componentes/apariencia/proveedor-apariencia";
import { CargaRegistro } from "@/componentes/carga-registro";
import {
    ACEPTA,
    CAMPOS_APARIENCIA,
    entradaApariencia,
    esquemaApariencia,
    guardarApariencia,
    leerApariencia,
    paletaDeTema,
    PERMISO_EDITAR_APARIENCIA,
    PERMISO_QUITAR_FONDO,
    PERMISO_QUITAR_LOGO,
    PERMISO_RESTABLECER_APARIENCIA,
    PERMISO_SUBIR_FONDO,
    PERMISO_SUBIR_LOGO,
    problemaArchivo,
    publicaDe,
    quitarArchivo,
    restablecerApariencia,
    subirArchivo,
    tamanoLegible,
    TEXTO_TIPOS,
    valoresApariencia,
    type Apariencia,
    type ArchivoApariencia,
    type ModoApariencia,
    type TemaApariencia,
    type UsoArchivo,
    type ValoresApariencia,
} from "@/lib/apariencia/datos";
import { variablesClaro, variablesOscuro } from "@/lib/apariencia/tema";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";

/**
 * `/administracion/apariencia` (`apariencia.ver` / `.editar` / `.subir_*` / `.quitar_*` /
 * `.restablecer`): el color principal de Iris (uno de 7 temas con contraste verificado), el modo
 * predeterminado, la marca, el eslogan y el logo y el fondo del inicio de sesión. Con la vista
 * previa del inicio de sesión en vivo, antes de guardar. Una sola apariencia para la instalación.
 */
export function AparienciaPantalla() {
    const { yo } = useSesion();
    if (!yo.todasLasEmpresas && yo.modoEmpresa !== "sin_conector") {
        return (
            <Aviso tono="warning" titulo="Sin permiso para ver la apariencia" data-testid="apariencia-sin-alcance">
                Es de toda la instalación: la configura quien opera en todas las empresas. Pídeselo a un administrador.
            </Aviso>
        );
    }
    return <Carga />;
}

function Carga() {
    const lectura = useLectura((signal) => leerApariencia(signal));
    return (
        <CargaRegistro lectura={lectura} que="la apariencia" noEncontrado="La apariencia no está disponible">
            {(datos) => <Formulario datos={datos} alCambiar={lectura.reemplazar} recargar={lectura.reintentar} />}
        </CargaRegistro>
    );
}

/** Un archivo elegido que todavía no se sube: se ve en la vista previa y sube al guardar. */
type Pendiente = { archivo: File; url: string };
type Pendientes = Record<UsoArchivo, Pendiente | null>;
const SIN_PENDIENTES: Pendientes = { logo: null, fondo: null };

const NOMBRE_USO: Record<UsoArchivo, { titulo: string; el: string }> = { logo: { titulo: "Logo", el: "el logo" }, fondo: { titulo: "Fondo", el: "el fondo" } };

const OPCIONES_MODO: readonly OpcionSegmentada<ModoApariencia>[] = [
    { valor: "sistema", etiqueta: "Sistema", icono: Monitor },
    { valor: "claro", etiqueta: "Claro", icono: Sun },
    { valor: "oscuro", etiqueta: "Oscuro", icono: Moon },
];

type ModoVista = "claro" | "oscuro";
const OPCIONES_VISTA: readonly OpcionSegmentada<ModoVista>[] = [
    { valor: "claro", etiqueta: "Claro", icono: Sun },
    { valor: "oscuro", etiqueta: "Oscuro", icono: Moon },
];

function Formulario({ datos, alCambiar, recargar }: { datos: Apariencia; alCambiar: (d: Apariencia) => void; recargar: () => void }) {
    const router = useRouter();
    const { puede } = useSesion();
    const { fijar } = useApariencia();
    const permisos = {
        editar: puede([PERMISO_EDITAR_APARIENCIA]),
        subir: { logo: puede([PERMISO_SUBIR_LOGO]), fondo: puede([PERMISO_SUBIR_FONDO]) } satisfies Record<UsoArchivo, boolean>,
        quitar: { logo: puede([PERMISO_QUITAR_LOGO]), fondo: puede([PERMISO_QUITAR_FONDO]) } satisfies Record<UsoArchivo, boolean>,
        restablecer: puede([PERMISO_RESTABLECER_APARIENCIA]),
    };
    const claveGuardar = useClaveIdempotencia();
    const claveQuitar = useClaveIdempotencia();
    const claveRestablecer = useClaveIdempotencia();
    const [error, setError] = useState<unknown>(null);
    const [pendientes, setPendientes] = useState<Pendientes>(SIN_PENDIENTES);
    const [errorArchivo, setErrorArchivo] = useState<Partial<Record<UsoArchivo, string>>>({});
    const [quitando, setQuitando] = useState<UsoArchivo | null>(null);
    const [restableciendo, setRestableciendo] = useState(false);
    const form = useForm<ValoresApariencia>({ resolver: zodResolver(esquemaApariencia), defaultValues: valoresApariencia(datos) });
    const errores = form.formState.errors;
    const valores = form.watch();
    const conflicto = error instanceof ErrorApi && error.estado === 409;
    const hayPendientes = pendientes.logo !== null || pendientes.fondo !== null;
    const sucio = form.formState.isDirty || hayPendientes;

    // Las URL locales de la vista previa se sueltan al cambiar el archivo o al salir.
    useEffect(() => () => {
        for (const p of Object.values(pendientes)) if (p) URL.revokeObjectURL(p.url);
    }, [pendientes]);

    function fijarDatos(d: Apariencia, reiniciarFormulario: boolean) {
        alCambiar(d);
        fijar(publicaDe(d));
        if (reiniciarFormulario) form.reset(valoresApariencia(d));
    }

    function elegir(uso: UsoArchivo, archivo: File) {
        const problema = problemaArchivo(uso, archivo);
        setErrorArchivo((e) => ({ ...e, [uso]: problema ?? undefined }));
        if (problema) return;
        setPendientes((p) => ({ ...p, [uso]: { archivo, url: URL.createObjectURL(archivo) } }));
    }

    function descartarArchivo(uso: UsoArchivo) {
        setPendientes((p) => ({ ...p, [uso]: null }));
        setErrorArchivo((e) => ({ ...e, [uso]: undefined }));
    }

    function descartar() {
        form.reset(valoresApariencia(datos));
        setPendientes(SIN_PENDIENTES);
        setErrorArchivo({});
        setError(null);
    }

    async function guardar(v: ValoresApariencia) {
        setError(null);
        let actual = datos;
        try {
            if (form.formState.isDirty) {
                actual = await guardarApariencia(entradaApariencia(actual.version, v), claveGuardar.actual());
                claveGuardar.renovar();
                fijarDatos(actual, true);
            }
            for (const uso of ["logo", "fondo"] as const) {
                const p = pendientes[uso];
                if (!p) continue;
                try {
                    actual = await subirArchivo(uso, p.archivo);
                } catch (e) {
                    setErrorArchivo((x) => ({ ...x, [uso]: `${mensajeDeError(e).titulo}${e instanceof ErrorApi && e.detalle ? `: ${e.detalle}` : ""}` }));
                    throw e;
                }
                setPendientes((x) => ({ ...x, [uso]: null }));
                fijarDatos(actual, false);
            }
            avisar({ titulo: "Apariencia guardada", descripcion: "El inicio de sesión y el panel ya la usan." });
        } catch (e) {
            claveGuardar.trasError(e);
            if (!erroresACampos(e, CAMPOS_APARIENCIA, form.setError)) setError(e);
        }
    }

    async function quitar(uso: UsoArchivo) {
        try {
            const r = await quitarArchivo(uso, datos.version, claveQuitar.actual());
            claveQuitar.renovar();
            // Solo cambia el archivo: lo que la persona esté editando se queda.
            alCambiar(r);
            fijar(publicaDe(r));
            setQuitando(null);
            avisar({ titulo: uso === "logo" ? "Logo quitado" : "Fondo quitado", descripcion: uso === "logo" ? "El inicio de sesión vuelve a mostrar el logo de Iris." : "El inicio de sesión queda sin imagen de fondo." });
        } catch (e) {
            claveQuitar.trasError(e);
            setQuitando(null);
            setError(e);
        }
    }

    async function restablecer() {
        try {
            const r = await restablecerApariencia(datos.version, claveRestablecer.actual());
            claveRestablecer.renovar();
            setPendientes(SIN_PENDIENTES);
            setErrorArchivo({});
            fijarDatos(r, true);
            setRestableciendo(false);
            avisar({ titulo: "Apariencia de fábrica", descripcion: "Índigo, modo del sistema y la marca Iris, sin logo ni fondo." });
        } catch (e) {
            claveRestablecer.trasError(e);
            setRestableciendo(false);
            setError(e);
        }
    }

    const puedeGuardar = permisos.editar || permisos.subir.logo || permisos.subir.fondo;
    const paleta = paletaDeTema(datos.temas, valores.tema);
    const vista = {
        marca: valores.marca?.trim() || datos.marca,
        eslogan: valores.eslogan?.trim() ?? "",
        logo: pendientes.logo?.url ?? datos.logoLogin?.url ?? null,
        fondo: pendientes.fondo?.url ?? datos.fondoLogin?.url ?? null,
    };

    return (
        <FormularioPagina
            titulo="Apariencia"
            descripcion="El color de Iris, el modo con que abre y la marca del inicio de sesión. Es la misma para toda la instalación."
            alEnviar={form.handleSubmit(guardar)}
            navegar={router.push}
            alDescartar={descartar}
            sucio={sucio}
            className="max-w-6xl"
            data-testid="apariencia"
            barra={{
                enviando: form.formState.isSubmitting,
                ...(puedeGuardar ? {} : { faltan: ["el permiso"], motivo: "Puedes verla, pero no tienes permiso para cambiarla." }),
                ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Alguien más cambió la apariencia: recarga para ver el cambio." } : {}),
            }}
            error={
                error ? (
                    <Aviso
                        tono="error"
                        titulo={conflicto ? "Alguien más cambió la apariencia" : "No se pudo guardar"}
                        data-testid="error-apariencia"
                        accion={
                            conflicto ? (
                                <Boton variante="secundario" tamano="sm" onClick={recargar}>
                                    <RotateCw />
                                    Recargar
                                </Boton>
                            ) : undefined
                        }
                    >
                        {conflicto
                            ? "Recarga para ver lo que quedó guardado; lo que cambiaste aquí se pierde."
                            : `${mensajeDeError(error).titulo}${error instanceof ErrorApi && error.detalle ? `: ${error.detalle}` : ""}. Vuelve a intentarlo.`}
                    </Aviso>
                ) : null
            }
            despues={
                <>
                    <DialogoConfirmar
                        open={quitando !== null}
                        onOpenChange={(abierto) => !abierto && setQuitando(null)}
                        titulo={quitando === "fondo" ? "¿Quitar el fondo del inicio de sesión?" : "¿Quitar el logo del inicio de sesión?"}
                        descripcion={quitando === "fondo" ? "El inicio de sesión queda sin imagen de fondo. El archivo se borra." : "El inicio de sesión vuelve a mostrar el logo de Iris. El archivo se borra."}
                        textoConfirmar={quitando === "fondo" ? "Quitar fondo" : "Quitar logo"}
                        textoOcupado="Quitando…"
                        peligro
                        alConfirmar={() => (quitando ? quitar(quitando) : undefined)}
                    />
                    <DialogoConfirmar
                        open={restableciendo}
                        onOpenChange={setRestableciendo}
                        titulo="¿Restablecer la apariencia de fábrica?"
                        descripcion="Vuelve el índigo, el modo del sistema y la marca Iris, y se borran el eslogan, el logo y el fondo del inicio de sesión."
                        textoConfirmar="Restablecer"
                        textoOcupado="Restableciendo…"
                        peligro
                        alConfirmar={restablecer}
                    />
                </>
            }
        >
            <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start [&>*]:min-w-0">
                <VistaPrevia paleta={paleta} {...vista} className="lg:sticky lg:top-0 lg:order-last" />
                <div className="grid min-w-0 gap-4 [&>*]:min-w-0">
                    <SeccionFormulario titulo="Color" descripcion="El color de los botones, lo elegido y el foco. Cada tema trae su versión clara y oscura, con buen contraste en las dos. El cian del logo no cambia.">
                        <Controller
                            control={form.control}
                            name="tema"
                            render={({ field }) => (
                                <GrupoOpciones
                                    leyenda="Tema"
                                    nombre="tema"
                                    opciones={opcionesTema(datos.temas ?? [])}
                                    valor={field.value}
                                    alCambiar={field.onChange}
                                    disabled={!permisos.editar}
                                    error={errores.tema?.message}
                                    className="[&>div]:max-sm:grid-cols-2"
                                />
                            )}
                        />
                    </SeccionFormulario>

                    <SeccionFormulario titulo="Modo predeterminado" descripcion="Con el que abre Iris quien todavía no eligió uno. Lo que cada persona elija en su cuenta o en su navegador manda.">
                        <Controller
                            control={form.control}
                            name="modoPredeterminado"
                            render={({ field }) => (
                                <GrupoSegmentado etiqueta="Modo predeterminado" opciones={OPCIONES_MODO} valor={field.value} alCambiar={field.onChange} deshabilitado={!permisos.editar} className="w-full sm:w-auto" />
                            )}
                        />
                    </SeccionFormulario>

                    <SeccionFormulario titulo="Marca" descripcion="Se ven en el inicio de sesión, arriba del formulario.">
                        <Campo
                            etiqueta="Nombre de la marca"
                            placeholder="Iris"
                            ayuda="De 1 a 60 caracteres."
                            maxLength={60}
                            autoComplete="organization"
                            disabled={!permisos.editar}
                            error={errores.marca?.message}
                            {...form.register("marca")}
                        />
                        <Campo
                            etiqueta="Eslogan (opcional)"
                            placeholder="Internet que llega a tu casa"
                            ayuda="Hasta 120 caracteres."
                            maxLength={120}
                            autoComplete="off"
                            disabled={!permisos.editar}
                            error={errores.eslogan?.message}
                            {...form.register("eslogan")}
                        />
                    </SeccionFormulario>

                    <SeccionFormulario titulo="Inicio de sesión" descripcion="El logo va arriba del formulario; el fondo cubre la pantalla. Suben al guardar.">
                        {(["logo", "fondo"] as const).map((uso) => (
                            <ArchivoLogin
                                key={uso}
                                uso={uso}
                                guardado={uso === "logo" ? (datos.logoLogin ?? null) : (datos.fondoLogin ?? null)}
                                pendiente={pendientes[uso]}
                                error={errorArchivo[uso]}
                                puedeSubir={permisos.subir[uso]}
                                puedeQuitar={permisos.quitar[uso]}
                                alElegir={(a) => elegir(uso, a)}
                                alDescartar={() => descartarArchivo(uso)}
                                alQuitar={() => setQuitando(uso)}
                            />
                        ))}
                    </SeccionFormulario>

                    {permisos.restablecer ? (
                        <SeccionFormulario titulo="Restablecer" descripcion="Vuelve todo a como viene de fábrica: índigo, modo del sistema, la marca Iris, sin eslogan, logo ni fondo.">
                            <div className="flex flex-wrap items-center gap-3">
                                {datos.fabrica ? <InsigniaEstado tono="success" icono={CircleCheck} texto="Ya está de fábrica" /> : null}
                                <Boton variante="peligro" onClick={() => setRestableciendo(true)} disabled={datos.fabrica}>
                                    <Factory />
                                    Restablecer de fábrica
                                </Boton>
                            </div>
                        </SeccionFormulario>
                    ) : null}
                </div>
            </div>
        </FormularioPagina>
    );
}

/** Cada tema con su muestra (claro y oscuro) y su nombre. */
function opcionesTema(temas: readonly TemaApariencia[]): OpcionGrupo<ValoresApariencia["tema"]>[] {
    return temas.map((t) => ({
        valor: t.codigo,
        etiqueta: t.nombre,
        contenido: (
            <span className="flex min-w-0 items-center gap-2.5" data-tema={t.codigo}>
                <span aria-hidden className="flex size-6 shrink-0 overflow-hidden rounded-full shadow-[0_0_0_1px_var(--iris-borde)]">
                    <span className="h-full w-1/2" style={{ background: t.claro }} />
                    <span className="h-full w-1/2" style={{ background: t.oscuro }} />
                </span>
                <span className="truncate">{t.nombre}</span>
                {t.codigo === "indigo" ? <span className="text-xs font-normal text-muted-foreground">De fábrica</span> : null}
            </span>
        ),
    }));
}

type PropsArchivoLogin = {
    uso: UsoArchivo;
    guardado: ArchivoApariencia | null;
    pendiente: Pendiente | null;
    error: string | undefined;
    puedeSubir: boolean;
    puedeQuitar: boolean;
    alElegir: (a: File) => void;
    alDescartar: () => void;
    alQuitar: () => void;
};

/** El logo o el fondo: lo guardado (o lo elegido sin subir), con Cambiar y Quitar. */
function ArchivoLogin({ uso, guardado, pendiente, error, puedeSubir, puedeQuitar, alElegir, alDescartar, alQuitar }: PropsArchivoLogin) {
    const { titulo, el } = NOMBRE_USO[uso];
    const url = pendiente?.url ?? guardado?.url ?? null;
    return (
        <div className="grid gap-3 border-t pt-4 first:border-t-0 first:pt-0" data-archivo={uso}>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
                <div
                    className={cn(
                        "grid size-16 shrink-0 place-items-center overflow-hidden rounded-[var(--iris-radio-control)] bg-elevated shadow-[0_0_0_1px_var(--iris-borde)]",
                        uso === "fondo" && "w-24",
                    )}
                >
                    {url ? (
                        // eslint-disable-next-line @next/next/no-img-element -- archivo de la API o blob: local de la vista previa.
                        <img src={url} alt={`${titulo} del inicio de sesión`} className={cn("size-full", uso === "logo" ? "object-contain p-1.5" : "object-cover")} />
                    ) : (
                        <ImageUp aria-hidden className="size-6 text-muted-foreground" />
                    )}
                </div>
                <div className="grid min-w-0 flex-1 gap-0.5">
                    <p className="text-sm font-medium">{titulo}</p>
                    <p className="text-sm break-words text-muted-foreground" data-testid={`estado-${uso}`}>
                        {pendiente
                            ? `${pendiente.archivo.name} · ${tamanoLegible(pendiente.archivo.size)} · sube al guardar`
                            : guardado
                              ? `${guardado.mime === "image/svg+xml" ? "SVG" : guardado.mime.replace("image/", "").toUpperCase()} · ${tamanoLegible(guardado.tamano)}`
                              : uso === "logo"
                                ? "Sin logo: se ve el de Iris."
                                : "Sin fondo."}
                    </p>
                    <p className="text-xs text-muted-foreground">{TEXTO_TIPOS[uso]}. El SVG se limpia al subir.</p>
                </div>
            </div>
            <div className="flex flex-wrap gap-2">
                {puedeSubir ? (
                    <SelectorArchivo etiqueta={guardado || pendiente ? `Cambiar ${el}` : `Subir ${el}`} accept={ACEPTA[uso]} alElegir={alElegir} variante="contorno" tamano="md" icono={ImageUp}>
                        {guardado || pendiente ? "Cambiar" : "Subir"}
                    </SelectorArchivo>
                ) : null}
                {pendiente ? (
                    <Boton variante="fantasma" onClick={alDescartar}>
                        <Undo2 />
                        No usar este archivo
                    </Boton>
                ) : guardado && puedeQuitar ? (
                    <Boton variante="peligro" onClick={alQuitar}>
                        <Trash2 />
                        Quitar
                    </Boton>
                ) : null}
            </div>
            {error ? (
                <Aviso tono="error" titulo={`No se pudo usar ${el}`} data-testid={`error-${uso}`}>
                    {error}
                </Aviso>
            ) : null}
        </div>
    );
}

/** Vista previa del inicio de sesión con los cambios sin guardar, en claro o en oscuro. */
function VistaPrevia({
    paleta,
    marca,
    eslogan,
    logo,
    fondo,
    className,
}: {
    paleta: ReturnType<typeof paletaDeTema>;
    marca: string;
    eslogan: string;
    logo: string | null;
    fondo: string | null;
    className?: string;
}) {
    const { resolvedTheme } = useTheme();
    const [elegido, setElegido] = useState<ModoVista | null>(null);
    const modo: ModoVista = elegido ?? (resolvedTheme === "dark" ? "oscuro" : "claro");
    // La vista previa es un `.light` o `.dark` propio: los tokens de ese modo, con el color del tema encima.
    const variables = useMemo(() => (modo === "oscuro" ? variablesOscuro(paleta) : variablesClaro(paleta)) as CSSProperties, [modo, paleta]);
    return (
        <section aria-labelledby="titulo-vista-previa" data-slot="vista-previa" className={cn("surface-card grid min-w-0 gap-3 p-4 sm:p-5", className)}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="grid gap-0.5">
                    <h2 id="titulo-vista-previa" className="text-base font-semibold tracking-[-0.015em]">
                        Vista previa
                    </h2>
                    <p className="text-sm text-muted-foreground">Así se ve el inicio de sesión.</p>
                </div>
                <GrupoSegmentado etiqueta="Modo de la vista previa" opciones={OPCIONES_VISTA} valor={modo} alCambiar={setElegido} />
            </div>
            <div
                className={cn(modo === "oscuro" ? "dark" : "light", "overflow-hidden rounded-[var(--iris-radio-control)] bg-background text-foreground shadow-[0_0_0_1px_var(--iris-borde)]")}
                style={{ ...variables, ...estiloFondo(fondo) }}
                data-testid="vista-previa"
                data-modo={modo}
                data-tema={paleta.color}
                aria-label={`Inicio de sesión de ${marca}, en modo ${modo}`}
                role="img"
            >
                <div className="grid min-h-[22rem] place-items-center p-5">
                    <div className="grid w-full max-w-[17rem] gap-4 rounded-[var(--iris-radio-tarjeta)] bg-[var(--iris-tarjeta)] p-5 shadow-[var(--iris-sombra-flotante)]">
                        <VistaMarca marca={marca} eslogan={eslogan} logo={logo} />
                        <div className="grid gap-2" aria-hidden>
                            <p className="text-sm font-semibold">Iniciar sesión</p>
                            <span className="h-9 rounded-[var(--iris-radio-control)] border border-[var(--iris-borde)] bg-[var(--iris-tarjeta)]" />
                            <span className="h-9 rounded-[var(--iris-radio-control)] border-2 border-[var(--iris-primario)] bg-[var(--iris-tarjeta)]" />
                            <span className="mt-1 grid h-9 place-items-center rounded-full bg-[var(--iris-primario)] text-sm font-semibold text-[var(--iris-sobre-primario)]" data-testid="boton-vista-previa">
                                Entrar
                            </span>
                        </div>
                    </div>
                </div>
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Eye aria-hidden className="size-3.5" />
                Lo que cambies se ve aquí antes de guardar.
            </p>
        </section>
    );
}
