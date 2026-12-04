"use client";

import { AreaTexto, Aviso, Boton, Campo, CampoArea, CampoSelector, Cargando, GrupoOpciones, SeccionFormulario } from "@iris/ui";
import { MessageCircleHeart, ShieldAlert, Sparkles } from "lucide-react";
import { useState } from "react";
import { useWatch, type FieldErrors, type UseFormReturn } from "react-hook-form";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { probarMensaje } from "@/lib/asistente/api-fase3";
import { textoHaria, textoMotivo, type PruebaMensaje } from "@/lib/asistente/fase3";
import {
    MAX_DESPEDIDA,
    MAX_INSTRUCCIONES,
    MAX_MENSAJE_TRATO,
    MAX_NOMBRE,
    MAX_SALUDO,
    mensajeCierreDeFabrica,
    mensajeLimiteDeFabrica,
    OPCIONES_EMOJIS,
    OPCIONES_LARGO,
    OPCIONES_POLITICA,
    OPCIONES_QUEJAS,
    OPCIONES_TONO,
    OPCIONES_TRATAMIENTO,
    textoTratoProbado,
    vistaPrevia,
    type ValoresEstilo,
} from "@/lib/asistente/personalidad";
import type { AjustesDePrueba } from "@/lib/asistente/fase3";

/** Lo que este bloque necesita del formulario del perfil: los valores de `estilo`. */
type ConEstilo = { estilo: ValoresEstilo };

const AYUDA_VARIABLES = "Puedes usar {nombre_cliente}, {empresa} y {asistente}.";

/**
 * «Personalidad y trato» de un perfil del asistente (contratos/conversaciones.md §17.12): cómo se
 * presenta y escribe, qué hace si el cliente falta el respeto y una vista previa armada con lo
 * elegido, sin gastar IA. Al final, «Pruébalo» manda un mensaje de ejemplo con lo del formulario.
 */
export function PersonalidadTrato<T extends ConEstilo>({
    form,
    empresa,
    ajustesDePrueba,
}: {
    form: UseFormReturn<T>;
    empresa: string;
    /** Los ajustes del formulario para «Pruébalo» (acciones, límites, personalidad y trato). */
    ajustesDePrueba: () => AjustesDePrueba;
}) {
    // El formulario es genérico: este bloque solo toca `estilo.*`.
    const f = form as unknown as UseFormReturn<ConEstilo>;
    const estilo = useWatch({ control: f.control, name: "estilo" });
    const errores: FieldErrors<ValoresEstilo> = (f.formState.errors as FieldErrors<ConEstilo>).estilo ?? {};
    const fijar = <K extends keyof ValoresEstilo["personalidad"]>(campo: K, valor: ValoresEstilo["personalidad"][K]) =>
        f.setValue(`estilo.personalidad.${campo}`, valor as never, { shouldDirty: true, shouldValidate: true });
    const fijarTrato = <K extends keyof ValoresEstilo["trato"]>(campo: K, valor: ValoresEstilo["trato"][K]) =>
        f.setValue(`estilo.trato.${campo}`, valor as never, { shouldDirty: true, shouldValidate: true });
    const tratamiento = estilo.personalidad.tratamiento;
    const previa = vistaPrevia(estilo, { nombreCliente: "Ana", empresa });

    return (
        <>
            <SeccionFormulario titulo="Personalidad y trato" descripcion="Cómo se presenta y escribe el asistente en las franjas de este perfil.">
                <div data-slot="personalidad" className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] [&>*]:min-w-0">
                    <div className="grid min-w-0 gap-4">
                        <Campo
                            etiqueta="Cómo se llama el asistente (opcional)"
                            ayuda="Siempre dice que es un asistente virtual."
                            maxLength={MAX_NOMBRE}
                            placeholder="Iri"
                            autoComplete="off"
                            error={errores.personalidad?.nombre?.message}
                            {...f.register("estilo.personalidad.nombre")}
                        />
                        <GrupoOpciones
                            leyenda="Tono"
                            nombre="tono"
                            opciones={OPCIONES_TONO}
                            valor={estilo.personalidad.tono}
                            alCambiar={(v) => fijar("tono", v)}
                        />
                        <GrupoOpciones
                            leyenda="¿Cómo trata al cliente?"
                            nombre="tratamiento"
                            opciones={OPCIONES_TRATAMIENTO}
                            valor={tratamiento}
                            alCambiar={(v) => fijar("tratamiento", v)}
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                            <CampoSelector etiqueta="Emojis" {...f.register("estilo.personalidad.emojis")}>
                                {OPCIONES_EMOJIS.map((o) => (
                                    <option key={o.valor} value={o.valor}>
                                        {o.texto}
                                    </option>
                                ))}
                            </CampoSelector>
                            <CampoSelector etiqueta="Largo de las respuestas" {...f.register("estilo.personalidad.largo")}>
                                {OPCIONES_LARGO.map((o) => (
                                    <option key={o.valor} value={o.valor}>
                                        {o.texto}
                                    </option>
                                ))}
                            </CampoSelector>
                        </div>
                        <Campo
                            etiqueta="Saludo propio (opcional)"
                            ayuda={`Va antes de la presentación en el primer mensaje. ${AYUDA_VARIABLES}`}
                            maxLength={MAX_SALUDO}
                            placeholder="¡Hola {nombre_cliente}! Gracias por escribir a {empresa}."
                            autoComplete="off"
                            error={errores.personalidad?.saludo?.message}
                            {...f.register("estilo.personalidad.saludo")}
                        />
                        <Campo
                            etiqueta="Despedida propia (opcional)"
                            ayuda={`Cuando el cliente ya no necesita nada. ${AYUDA_VARIABLES}`}
                            maxLength={MAX_DESPEDIDA}
                            placeholder="Que tengas un buen día."
                            autoComplete="off"
                            error={errores.personalidad?.despedida?.message}
                            {...f.register("estilo.personalidad.despedida")}
                        />
                        <CampoArea
                            etiqueta="Instrucciones adicionales (opcional)"
                            ayuda={`${estilo.personalidad.instrucciones.length} de ${MAX_INSTRUCCIONES}. Preferencias de estilo y contenido: nunca saltan las reglas de seguridad (verificar al cliente, no inventar montos, pasar a una persona si lo pide).`}
                            rows={3}
                            maxLength={MAX_INSTRUCCIONES}
                            placeholder="Antes de abrir un ticket por lentitud, sugiere reiniciar el router."
                            error={errores.personalidad?.instrucciones?.message}
                            {...f.register("estilo.personalidad.instrucciones")}
                        />
                    </div>
                    <VistaPrevia saludo={previa.saludo} limite={previa.limite} cierre={previa.cierre} despedida={previa.despedida} />
                </div>
            </SeccionFormulario>
            <SeccionFormulario titulo="Si el cliente falta el respeto" descripcion="Insultos, groserías, amenazas o acoso.">
                <div data-slot="trato" className="grid min-w-0 gap-4">
                    <GrupoOpciones
                        leyenda="¿Qué hace el asistente?"
                        nombre="politica"
                        apiladas
                        opciones={OPCIONES_POLITICA}
                        valor={estilo.trato.politica}
                        alCambiar={(v) => fijarTrato("politica", v)}
                    />
                    {estilo.trato.politica !== "pasar" ? (
                        <Campo
                            etiqueta="Mensaje para pedir respeto"
                            ayuda={`Vacío: «${mensajeLimiteDeFabrica(tratamiento)}» ${AYUDA_VARIABLES}`}
                            maxLength={MAX_MENSAJE_TRATO}
                            placeholder={mensajeLimiteDeFabrica(tratamiento)}
                            autoComplete="off"
                            error={errores.trato?.mensajeLimite?.message}
                            {...f.register("estilo.trato.mensajeLimite")}
                        />
                    ) : null}
                    {estilo.trato.politica === "limite_y_cerrar" ? (
                        <Campo
                            etiqueta="Mensaje al cerrar"
                            ayuda={`Vacío: «${mensajeCierreDeFabrica(tratamiento)}»`}
                            maxLength={MAX_MENSAJE_TRATO}
                            placeholder={mensajeCierreDeFabrica(tratamiento)}
                            autoComplete="off"
                            error={errores.trato?.mensajeCierre?.message}
                            {...f.register("estilo.trato.mensajeCierre")}
                        />
                    ) : null}
                    <Aviso tono="warning" titulo="Amenazas y acoso: siempre a una persona">
                        Con cualquier opción, si el cliente amenaza o acosa, la conversación pasa a una persona con la etiqueta «Amenaza o acoso» y una nota interna.
                    </Aviso>
                    <GrupoOpciones
                        leyenda="Quejas y enojo, sin insultos"
                        nombre="quejas"
                        apiladas
                        opciones={OPCIONES_QUEJAS}
                        valor={estilo.trato.quejas}
                        alCambiar={(v) => fijarTrato("quejas", v)}
                    />
                </div>
            </SeccionFormulario>
            <ProbarEstilo ajustesDePrueba={ajustesDePrueba} hayErrores={Boolean(f.formState.errors.estilo)} />
        </>
    );
}

/** La vista previa: burbujas de WhatsApp armadas con lo elegido (sin IA). */
function VistaPrevia({ saludo, limite, cierre, despedida }: { saludo: string; limite: string | null; cierre: string | null; despedida: string | null }) {
    return (
        <aside aria-labelledby="titulo-vista-previa" data-slot="vista-previa" className="grid h-fit min-w-0 gap-2.5 rounded-[var(--iris-radio-tarjeta)] border border-primary/25 bg-primary/[0.05] p-4 lg:sticky lg:top-0">
            <h3 id="titulo-vista-previa" className="flex items-center gap-2 text-sm font-semibold">
                <MessageCircleHeart aria-hidden className="size-4 text-primary" />
                Así saluda
            </h3>
            <Burbuja data-previa="saludo">{saludo}</Burbuja>
            {despedida ? (
                <>
                    <p className="text-xs text-muted-foreground">Al despedirse</p>
                    <Burbuja data-previa="despedida">{despedida}</Burbuja>
                </>
            ) : null}
            {limite ? (
                <>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <ShieldAlert aria-hidden className="size-3.5" />
                        Si falta el respeto
                    </p>
                    <Burbuja data-previa="limite">{limite}</Burbuja>
                </>
            ) : null}
            {cierre ? (
                <>
                    <p className="text-xs text-muted-foreground">Si vuelve a faltar el respeto</p>
                    <Burbuja data-previa="cierre">{cierre}</Burbuja>
                </>
            ) : null}
            <p className="text-xs text-muted-foreground">Con «Ana» como cliente de ejemplo. El resto lo escribe la IA con este estilo.</p>
        </aside>
    );
}

function Burbuja({ children, ...props }: { children: string; "data-previa": string }) {
    return (
        <p {...props} className="max-w-full rounded-[0.875rem] rounded-tl-sm border border-border bg-card px-3 py-2 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
            {children}
        </p>
    );
}

type EstadoPrueba = { tipo: "nada" } | { tipo: "probando" } | { tipo: "hecho"; prueba: PruebaMensaje } | { tipo: "error"; titulo: string };

/** «Pruébalo»: un mensaje de ejemplo con la personalidad y el trato del formulario, sin guardar. */
function ProbarEstilo({ ajustesDePrueba, hayErrores }: { ajustesDePrueba: () => AjustesDePrueba; hayErrores: boolean }) {
    const [texto, setTexto] = useState("");
    const [estado, setEstado] = useState<EstadoPrueba>({ tipo: "nada" });
    const limpio = texto.trim();

    async function probar() {
        if (!limpio || estado.tipo === "probando") return;
        setEstado({ tipo: "probando" });
        try {
            setEstado({ tipo: "hecho", prueba: await probarMensaje(limpio, ajustesDePrueba()) });
        } catch (e) {
            const m = mensajeDeError(e);
            setEstado({ tipo: "error", titulo: `${m.titulo}${e instanceof ErrorApi && e.detalle ? `: ${e.detalle}` : ""}` });
        }
    }

    const prueba = estado.tipo === "hecho" ? estado.prueba : null;
    return (
        <section aria-labelledby="titulo-probar-estilo" data-slot="probar-estilo" className="grid min-w-0 gap-3 rounded-[var(--iris-radio-tarjeta)] border border-primary/30 bg-primary/[0.06] p-4 sm:p-5 [&>*]:min-w-0">
            <h2 id="titulo-probar-estilo" className="flex items-center gap-2 text-base font-semibold tracking-[-0.015em]">
                <Sparkles aria-hidden className="size-[1.125rem] text-primary" />
                Pruébalo antes de guardar
            </h2>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start">
                <AreaTexto
                    aria-label="Mensaje de prueba"
                    rows={2}
                    maxLength={1000}
                    placeholder="Escribe lo que diría un cliente: ¡Son unos inútiles, no tengo internet!"
                    className="min-h-11 flex-1 bg-card"
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void probar();
                        }
                    }}
                />
                <Boton onClick={() => void probar()} disabled={!limpio || hayErrores || estado.tipo === "probando"} className="shrink-0">
                    {estado.tipo === "probando" ? <Cargando texto="Probando…" /> : "Probar"}
                </Boton>
            </div>
            {estado.tipo === "probando" ? (
                <p role="status" className="text-sm text-muted-foreground">
                    El asistente está leyendo el mensaje…
                </p>
            ) : estado.tipo === "error" ? (
                <Aviso
                    tono="error"
                    titulo="No se pudo probar"
                    accion={
                        <Boton variante="secundario" tamano="sm" onClick={() => void probar()}>
                            Reintentar
                        </Boton>
                    }
                >
                    {estado.titulo}
                </Aviso>
            ) : prueba ? (
                <div role="status" aria-label="Resultado de la prueba" data-haria={prueba.haria} data-trato={prueba.trato?.accion} className="grid min-w-0 gap-2 text-sm">
                    <p className="font-medium [overflow-wrap:anywhere]">
                        {prueba.trato ? textoTratoProbado(prueba.trato) : textoHaria(prueba)}
                    </p>
                    {!prueba.trato && textoMotivo(prueba) ? <p className="text-muted-foreground">{textoMotivo(prueba)}</p> : null}
                    {prueba.respuesta ? <Burbuja data-previa="prueba">{prueba.respuesta}</Burbuja> : null}
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">Usa la personalidad y el trato de arriba aunque no los hayas guardado. No se envía nada a ningún cliente.</p>
            )}
        </section>
    );
}
