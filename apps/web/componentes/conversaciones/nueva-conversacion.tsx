"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { AvatarUsuario, avisar, Aviso, Boton, BotonManualPantalla, CampoBusqueda, CampoSelector, cn, Esqueleto, FormularioPagina, liberarProteccion, ListaEleccion, SeccionFormulario } from "@iris/ui";
import { Ban, CircleCheck, Info, MessageSquareText, Repeat, RotateCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { ErrorApi } from "@/lib/api/errores";
import { buscarDestinatarios, iniciarConversacion, leerNumeros, leerColas, leerPlantillasNumero } from "@/lib/conversaciones/api-equipo";
import { textoMotivoDestinatario } from "@/lib/conversaciones/atencion";
import type { Destinatario, Numero, PlantillaDisponible } from "@/lib/conversaciones/tipos";
import { useIdEnvio } from "@/lib/conversaciones/id-envio";
import { esquemaNuevaConversacion, primerNombre, valoresIniciales, variablesFaltantes, type ValoresNueva } from "@/lib/conversaciones/nueva";
import { agruparPlantillas, cuerpoPlantilla, erroresPorDato, explicarErrorPlantilla, variablesAEscribir } from "@/lib/conversaciones/plantillas";
import { DatosPlantilla, EstadoPlantilla, ListaPlantillas, VistaPlantilla } from "./elegir-plantilla";
import { CLASE_PILDORA_USO, CLASE_PUNTO, formatearNumero, nombreUso, tonoDeCanal, usoPrincipal } from "@/lib/conversaciones/presentacion";
import { useDiferido } from "@/lib/diferido";
import { erroresACampos } from "@/lib/formularios";
import { useLectura } from "@/lib/lectura";
import { ErrorLectura } from "@/componentes/error-lectura";

/** Clave de un destinatario en el formulario («cliente:4101», «contacto_iris:12»). */
const claveDe = (d: Pick<Destinatario, "tipo" | "id">) => `${d.tipo}:${d.id}`;

type Busqueda = { clave: string; estado: "cargando" } | { clave: string; estado: "error"; error: unknown } | { clave: string; estado: "listo"; datos: Destinatario[] };

/**
 * `/conversaciones/nueva` (fase 1.1, contrato §14.3): escribirle primero a un cliente de Argos o a
 * un contacto de Iris que aceptó mensajes, con una plantilla aprobada por Meta. El número de salida
 * es uno de mis colas; el número del cliente lo pone Iris. «Enviar y abrir conversación» manda la
 * plantilla con un id generado aquí: tocar dos veces o reintentar tras un corte no la duplica.
 */
export function NuevaConversacion() {
    const canales = useLectura(async (signal) => {
        const [todos, colas] = await Promise.all([leerNumeros(signal), leerColas(signal)]);
        return { canales: todos.filter((c) => c.activo && c.iniciar === true), colas };
    });
    if (canales.estado === "cargando") {
        return (
            <div className="mx-auto grid w-full max-w-6xl gap-4" aria-busy="true">
                <span className="sr-only" role="status">
                    Cargando…
                </span>
                <Esqueleto className="h-8 w-64" />
                <Esqueleto className="h-48" />
            </div>
        );
    }
    if (canales.estado === "error") {
        return (
            <div className="mx-auto w-full max-w-3xl">
                <ErrorLectura error={canales.error} reintentar={canales.reintentar} que="tus números de WhatsApp" />
            </div>
        );
    }
    if (canales.datos.canales.length === 0) {
        return (
            <div className="mx-auto grid w-full max-w-3xl gap-4">
                <div className="flex min-w-0 items-center gap-1.5">
                    <h1 className="text-xl font-semibold sm:text-2xl">Nueva conversación</h1>
                    <BotonManualPantalla />
                </div>
                <Aviso tono="warning" titulo="No tienes números de salida">
                    Para escribirle primero a un cliente necesitas ser miembro o supervisor de una cola con un número de WhatsApp activo.
                </Aviso>
            </div>
        );
    }
    return <Formulario canales={canales.datos.canales} colas={canales.datos.colas} />;
}

function Formulario({ canales, colas }: { canales: Numero[]; colas: { id: number; nombre: string }[] }) {
    const router = useRouter();
    const envio = useIdEnvio();
    const [error, setError] = useState<unknown>(null);
    const form = useForm<ValoresNueva>({
        resolver: zodResolver(esquemaNuevaConversacion),
        defaultValues: { contacto: "", canalId: String(canales[0]?.id ?? ""), plantilla: "", variables: {} },
    });
    const v = useWatch({ control: form.control });
    const canalId = Number(v.canalId) || null;
    const canal = canales.find((c) => c.id === canalId);

    // Búsqueda de destinatarios (clientes de Argos y contactos de Iris juntos), con el número de salida.
    const [texto, setTexto] = useState("");
    const q = useDiferido(texto.trim(), 300);
    const claveBusqueda = `${canalId ?? 0}|${q}`;
    const [busqueda, setBusqueda] = useState<Busqueda>({ clave: "", estado: "cargando" });
    const [intento, setIntento] = useState(0);
    useEffect(() => {
        if (q.length < 2) return;
        const control = new AbortController();
        const clave = `${claveBusqueda}`;
        buscarDestinatarios(q, canalId, control.signal).then(
            (datos) => !control.signal.aborted && setBusqueda({ clave, estado: "listo", datos }),
            (e: unknown) => !control.signal.aborted && setBusqueda({ clave, estado: "error", error: e }),
        );
        return () => control.abort();
    }, [q, canalId, claveBusqueda, intento]);
    const resultados: Busqueda = busqueda.clave === claveBusqueda ? busqueda : { clave: claveBusqueda, estado: "cargando" };

    // El elegido se guarda entero: sigue a la vista aunque cambie la búsqueda.
    const [elegido, setElegido] = useState<Destinatario | null>(null);
    // Con otro número de salida, el permiso y la conversación existente se vuelven a evaluar.
    const elegidoAlDia = resultados.estado === "listo" ? (resultados.datos.find((d) => elegido && claveDe(d) === claveDe(elegido)) ?? elegido) : elegido;

    // Plantillas aprobadas del número.
    const plantillas = useLectura<PlantillaDisponible[]>((signal) => (canalId ? leerPlantillasNumero(canalId, signal) : Promise.resolve([])));
    const refrescarPlantillas = plantillas.reintentar;
    useEffect(() => refrescarPlantillas(), [canalId, refrescarPlantillas]);
    const lista = useMemo(() => (plantillas.estado === "listo" ? plantillas.datos : []), [plantillas]);
    const plantilla = lista.find((p) => p.clave === v.plantilla);
    const variantes = useMemo(() => agruparPlantillas(lista).find((g) => g.variantes.some((p) => p.clave === v.plantilla))?.variantes ?? [], [lista, v.plantilla]);
    const valores = (v.variables ?? {}) as Record<string, string>;
    // Una plantilla con datos del cliente de Argos no sirve para un contacto de Iris.
    const motivoContacto = (p: PlantillaDisponible) => (p.requiereCliente && elegidoAlDia?.tipo === "contacto_iris" ? "Lleva datos del cliente de Argos: elige un cliente o usa otra plantilla" : null);

    function elegirContacto(clave: string) {
        const d = resultados.estado === "listo" ? resultados.datos.find((x) => claveDe(x) === clave) : undefined;
        if (!d) return;
        setElegido(d);
        form.setValue("contacto", clave, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
        // La variable de nombre se llena con el primer nombre si estaba vacía.
        if (plantilla) {
            const iniciales = valoresIniciales(plantilla, d.nombre);
            for (const [nombre, valor] of Object.entries(iniciales)) {
                if (valor && !(valores[nombre] ?? "").trim()) form.setValue(`variables.${nombre}`, valor, { shouldDirty: true });
            }
        }
    }

    function elegirPlantilla(clave: string) {
        const p = lista.find((x) => x.clave === clave);
        form.setValue("plantilla", clave, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
        form.setValue("variables", valoresIniciales(p, elegidoAlDia?.nombre), { shouldDirty: true });
    }

    const faltanVariables = variablesFaltantes(plantilla, valores);
    const etiquetaDe = (n: string) => plantilla?.variables.find((x) => x.nombre === n)?.etiqueta ?? n;
    const bloqueada = plantilla ? (plantilla.disponible ? motivoContacto(plantilla) : (plantilla.motivoTexto ?? "No disponible")) : null;
    const faltan = [
        ...(!elegidoAlDia ? ["a quién escribirle"] : !elegidoAlDia.puede ? ["un contacto que acepte mensajes"] : []),
        ...(!plantilla ? ["la plantilla"] : bloqueada ? ["una plantilla que se pueda usar"] : []),
        ...(faltanVariables.length ? [`los datos ${faltanVariables.map((n) => `«${etiquetaDe(n)}»`).join(", ")}`] : []),
    ];

    async function enviar(d: ValoresNueva) {
        if (!elegidoAlDia || !elegidoAlDia.puede || !plantilla || bloqueada || !canalId) return;
        setError(null);
        const id = envio.actual();
        try {
            const r = await iniciarConversacion({
                id,
                canalId,
                ...(elegidoAlDia.tipo === "cliente" ? { clienteId: elegidoAlDia.id } : { contactoIrisId: elegidoAlDia.id }),
                plantilla: cuerpoPlantilla(plantilla, d.variables),
            });
            envio.renovar();
            avisar({ titulo: r.nueva ? `Conversación con ${elegidoAlDia.nombre} abierta` : `Plantilla enviada en la conversación con ${elegidoAlDia.nombre}` });
            await liberarProteccion();
            router.replace(`/conversaciones?c=${r.conversacion.id}`);
        } catch (e) {
            // Sin respuesta o 5xx: el mismo id (el servidor no duplica). Un 4xx: id nuevo.
            envio.trasError(e);
            // Cada dato rechazado va junto a su campo; la causa, además, arriba.
            for (const [nombre, mensaje] of Object.entries(erroresPorDato(e))) form.setError(`variables.${nombre}`, { message: mensaje });
            if (!erroresACampos(e, ["canalId", "plantilla"], form.setError)) setError(e);
        }
    }

    const nombreCola = colas.find((c) => c.id === canal?.colaId)?.nombre;
    const colaDelCanal = nombreCola ? `la cola ${nombreCola}` : "la bandeja";
    const nombreVista = elegidoAlDia ? primerNombre(elegidoAlDia.nombre) || elegidoAlDia.nombre : "el cliente";
    return (
        <FormularioPagina
            titulo="Nueva conversación"
            descripcion="Escríbele primero a un cliente o contacto que aceptó mensajes. Se envía con una plantilla aprobada por Meta."
            alEnviar={form.handleSubmit(enviar)}
            navegar={router.push}
            volverA="/conversaciones"
            sucio={form.formState.isDirty || texto.trim() !== ""}
            className="max-w-6xl"
            barra={{ textoGuardar: "Enviar y abrir conversación", textoEnviando: "Enviando…", enviando: form.formState.isSubmitting, faltan }}
            error={error ? <ErrorEnvio error={error} /> : null}
        >
            <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)]">
                <div className="grid min-w-0 gap-4">
                    <SeccionFormulario titulo="Para">
                        <CampoBusqueda etiqueta="Contacto" valor={texto} alCambiar={setTexto} placeholder="Nombre, código o número (clientes de Argos y contactos de Iris)" maxLength={80} />
                        {q.length < 2 ? (
                            elegidoAlDia ? null : <p className="text-sm text-muted-foreground">Escribe al menos 2 letras para buscar.</p>
                        ) : resultados.estado === "cargando" ? (
                            <p className="text-sm text-muted-foreground" role="status">
                                Buscando…
                            </p>
                        ) : resultados.estado === "error" ? (
                            <ErrorLectura error={resultados.error} reintentar={() => setIntento((n) => n + 1)} que="los contactos" />
                        ) : resultados.datos.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Nadie coincide con «{q}».</p>
                        ) : (
                            <ListaEleccion
                                leyenda="Resultados"
                                leyendaOculta
                                nombre="contacto"
                                pegadas
                                valor={v.contacto || undefined}
                                alCambiar={elegirContacto}
                                error={form.formState.errors.contacto?.message}
                                opciones={resultados.datos.map((d) => ({
                                    valor: claveDe(d),
                                    texto: `${d.nombre}, ${d.puede ? "acepta mensajes" : textoMotivoDestinatario(d.motivo)}`,
                                    deshabilitada: !d.puede,
                                    contenido: <FilaDestinatario d={d} />,
                                }))}
                            />
                        )}
                        {elegidoAlDia && (q.length < 2 || (resultados.estado === "listo" && !resultados.datos.some((d) => claveDe(d) === claveDe(elegidoAlDia)))) ? (
                            <div className="flex min-w-0 items-center gap-3 rounded-lg border border-primary bg-primary/5 px-3 py-2.5 text-sm" data-slot="elegido">
                                <FilaDestinatario d={elegidoAlDia} />
                            </div>
                        ) : null}
                        {elegidoAlDia?.conversacionId && elegidoAlDia.puede ? (
                            <Aviso
                                tono="info"
                                titulo={`Ya hay una conversación con ${elegidoAlDia.nombre} en este número`}
                                accion={
                                    <Boton asChild variante="secundario" tamano="sm">
                                        <Link href={`/conversaciones?c=${elegidoAlDia.conversacionId}`}>
                                            <MessageSquareText />
                                            Abrir conversación
                                        </Link>
                                    </Boton>
                                }
                            >
                                Si envías la plantilla, va en esa misma conversación.
                            </Aviso>
                        ) : null}
                    </SeccionFormulario>
                    <SeccionFormulario titulo="Mensaje">
                        <CampoSelector
                            etiqueta="Número de WhatsApp de salida"
                            ayuda="Solo los números de tus colas."
                            error={form.formState.errors.canalId?.message}
                            {...form.register("canalId", { onChange: () => form.setValue("plantilla", "") })}
                        >
                            {canales.map((c) => (
                                <option key={c.id} value={String(c.id)}>
                                    {`${c.nombre} · ${formatearNumero(c.numero)}`}
                                </option>
                            ))}
                        </CampoSelector>
                        <div className="grid content-start gap-2" data-slot="plantilla-nueva">
                            <span className="text-sm font-medium">Plantilla</span>
                            {plantillas.estado === "error" ? (
                                <ErrorLectura error={plantillas.error} reintentar={plantillas.reintentar} que="las plantillas" />
                            ) : plantillas.estado === "cargando" ? (
                                <p className="text-sm text-muted-foreground" role="status">
                                    Cargando plantillas…
                                </p>
                            ) : plantilla ? (
                                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-primary bg-primary/5 px-3 py-2.5">
                                    <span className="grid min-w-0 gap-1">
                                        <span className="truncate font-semibold">{plantilla.etiqueta}</span>
                                        <EstadoPlantilla plantilla={plantilla} />
                                    </span>
                                    <Boton variante="secundario" tamano="sm" onClick={() => form.setValue("plantilla", "", { shouldDirty: true })}>
                                        <Repeat />
                                        Cambiar plantilla
                                    </Boton>
                                </div>
                            ) : (
                                <div className="max-h-[26rem] overflow-y-auto rounded-lg">
                                    <ListaPlantillas lista={lista} elegida={undefined} alElegir={(p) => elegirPlantilla(p.clave)} motivoExtra={motivoContacto} />
                                </div>
                            )}
                            {form.formState.errors.plantilla?.message && !plantilla ? <p className="text-sm text-error">{form.formState.errors.plantilla.message}</p> : null}
                        </div>
                        {plantilla && bloqueada ? (
                            <Aviso tono="warning" titulo="No se puede usar esta plantilla">
                                {bloqueada}
                            </Aviso>
                        ) : null}
                        {plantilla && !bloqueada ? (
                            <fieldset className="grid gap-3">
                                <legend className="mb-1 text-sm font-medium">Datos de la plantilla</legend>
                                <DatosPlantilla
                                    plantilla={plantilla}
                                    variantes={variantes}
                                    alCambiarIdioma={(p) => elegirPlantilla(p.clave)}
                                    registrar={(n) => form.register(`variables.${n}`)}
                                    errores={Object.fromEntries(
                                        variablesAEscribir(plantilla).map((x) => [
                                            x.nombre,
                                            form.formState.errors.variables?.[x.nombre]?.message ?? (faltanVariables.includes(x.nombre) && form.formState.isSubmitted ? `Escribe «${x.etiqueta}»` : undefined),
                                        ]),
                                    )}
                                />
                            </fieldset>
                        ) : null}
                    </SeccionFormulario>
                </div>
                <VistaPrevia plantilla={plantilla} valores={valores} nombre={nombreVista} canal={canal} cola={colaDelCanal} />
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Info aria-hidden className="size-3.5 shrink-0" />
                Se envía una sola vez aunque toques dos veces.
            </p>
        </FormularioPagina>
    );
}

/** Fila de un destinatario: iniciales, nombre, de dónde es y si acepta mensajes. */
function FilaDestinatario({ d }: { d: Destinatario }) {
    const origen = d.tipo === "cliente" ? ["Cliente de Argos", d.codigo] : ["Contacto de Iris", d.detalle];
    const linea = [...origen, d.numero ? formatearNumero(d.numero) : null].filter(Boolean).join(" · ");
    return (
        <>
            <AvatarUsuario nombre={d.nombre} />
            <span className="grid min-w-0">
                <span className="truncate font-semibold">{d.nombre}</span>
                <span className="truncate text-xs text-muted-foreground">{linea}</span>
                <span className={cn("flex min-w-0 items-center gap-1 text-xs", d.puede ? "text-success" : "text-muted-foreground")}>
                    {d.puede ? <CircleCheck aria-hidden className="size-3.5 shrink-0" /> : <Ban aria-hidden className="size-3.5 shrink-0" />}
                    <span className="truncate">{textoMotivoDestinatario(d.motivo)}</span>
                </span>
            </span>
        </>
    );
}

/** Cómo lo verá el cliente en WhatsApp: la plantilla con las variables resaltadas. Texto plano. */
function VistaPrevia({ plantilla, valores, nombre, canal, cola }: { plantilla: PlantillaDisponible | undefined; valores: Record<string, string>; nombre: string; canal: Numero | undefined; cola: string }) {
    const uso = canal ? usoPrincipal(canal.usos ?? []) : undefined;
    const tono = canal ? tonoDeCanal(canal) : "neutro";
    return (
        <section aria-label="Vista previa" className="surface-card grid min-w-0 gap-3 p-4 sm:p-5 lg:sticky lg:top-20">
            <div className="grid gap-1">
                <h2 className="text-base font-semibold">Vista previa</h2>
                <p className="text-sm text-muted-foreground">Así lo verá {nombre} en WhatsApp.</p>
            </div>
            <div className="grid min-h-40 content-start gap-2 rounded-xl border border-border bg-background-secondary p-3" data-slot="vista-previa">
                {canal ? (
                    <span className={cn("inline-flex h-5 w-fit items-center gap-1 rounded-full px-2 text-[0.6875rem] font-semibold", CLASE_PILDORA_USO)}>
                        <span aria-hidden className={cn("size-1.5 rounded-full", CLASE_PUNTO[tono])} />
                        {uso ? nombreUso(uso) : canal.nombre}
                    </span>
                ) : null}
                <VistaPlantilla plantilla={plantilla} valores={valores} />
            </div>
            <p className="flex gap-1.5 text-xs text-muted-foreground">
                <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <span>
                    La conversación se abre a tu nombre en {cola}. Si {nombre} responde, tienes 24 h para escribir libre.
                </span>
            </p>
        </section>
    );
}

/** Error del envío con lo que se puede hacer. */
function ErrorEnvio({ error }: { error: unknown }) {
    const e = error instanceof ErrorApi ? error : null;
    if (e?.codigo === "conversacion_en_otra_empresa") {
        return (
            <Aviso tono="warning" titulo="La atiende otra empresa que usa este número">
                Ese teléfono tiene una conversación abierta en otra empresa que comparte este número. No se puede iniciar otra hasta que la resuelvan.
            </Aviso>
        );
    }
    if (e?.codigo === "conversacion_de_otra_cola") {
        return (
            <Aviso tono="warning" titulo="La atiende otra cola">
                {e.detalle ?? "Ese contacto ya tiene una conversación en este número que atiende otra cola. Pídele a su supervisor que te la pase."}
            </Aviso>
        );
    }
    // Cambiar a quién está asociada la conversación existente exige `conversaciones.asociar` (403
    // `asociacion_requiere_permiso`). Cualquier otro 403 va con el mensaje genérico.
    if (e?.codigo === "asociacion_requiere_permiso") {
        return (
            <Aviso tono="error" titulo="No puedes cambiar el contacto de esa conversación">
                Ya hay una conversación con este número asociada a otro cliente o contacto, y cambiarla exige el permiso para asociar contactos. Pídeselo a un supervisor.
            </Aviso>
        );
    }
    if (e?.codigo === "conversacion_de_otro") {
        return (
            <Aviso tono="warning" titulo="Ese contacto ya tiene una conversación con otra persona">
                {e.detalle ?? "Pídele que te la pase, o ábrela desde Conversaciones."}
            </Aviso>
        );
    }
    const titulos: Record<string, string> = {
        baja: "Ese contacto se dio de baja: no se le pueden mandar mensajes",
        sin_permiso: "Ese contacto no aceptó mensajes",
        sin_contacto: "El cliente no tiene número de WhatsApp en Argos",
        numero_no_permitido: "Ese número de salida no es de tus colas",
    };
    const reintentable = !e || e.estado === 0 || e.estado >= 500;
    // La causa del servidor en llano («Escribe «Dato 2»», «Pausada por calidad…»): nunca solo «Datos inválidos».
    const explicado = explicarErrorPlantilla(error);
    return (
        <Aviso tono="error" titulo={(e?.codigo && titulos[e.codigo]) || (e?.estado === 422 ? explicado.titulo : "No se pudo enviar")} data-slot="error-envio">
            {reintentable ? (
                <span className="inline-flex items-center gap-1">
                    <RotateCw aria-hidden className="size-3.5" />
                    Vuelve a tocar «Enviar y abrir conversación»: se envía una sola vez.
                </span>
            ) : (
                (explicado.detalle ?? explicado.titulo)
            )}
        </Aviso>
    );
}
