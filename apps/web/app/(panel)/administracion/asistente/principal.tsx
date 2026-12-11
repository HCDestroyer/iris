"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, AreaTexto, Boton, Cargando, cn, FormularioPagina, Interruptor, liberarProteccion, ListaEleccion, SeccionFormulario, SecuenciaAvance, Selector } from "@iris/ui";
import {
    ChevronRight,
    Hand,
    Info,
    Moon,
    Sparkles,
    UserRound,
    Zap,
    type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { AccionesAsistente } from "@/componentes/asistente/acciones";
import { ChipCategoria } from "@/componentes/asistente/chip-categoria";
import { CargaRegistro } from "@/componentes/carga-registro";
import { ErrorAsistente } from "@/componentes/conversaciones/error-asistente";
import { ErrorLectura } from "@/componentes/error-lectura";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { guardarAjustesAsistente, leerAjustesAsistente, leerUso } from "@/lib/asistente/api";
import { actualizarCategoria, leerCategorias, leerEfecto, probarMensaje } from "@/lib/asistente/api-fase3";
import {
    ajustesDePrueba,
    cambianAjustes,
    completar,
    duracionLegible,
    entradaDeCategoria,
    entradaPrincipal,
    ESPERAS_MIN,
    esquemaPrincipal,
    modoDe,
    NOMBRE_MODO,
    porcentajeSinPersona,
    proveedorConectado,
    TEXTO_PRUEBA_MAX,
    textoHaria,
    textoMotivo,
    valoresPrincipal,
    type Categoria,
    type ModoAutonomo,
    type ModoCategoria,
    type PruebaMensaje,
    type ValoresPrincipal,
} from "@/lib/asistente/fase3";
import type { AjustesAsistente } from "@/lib/asistente/tipos";
import { seccionesAsistente } from "@/lib/asistente/secuencia";
import { conVentas, resumenVentas, type Ventas } from "@/lib/asistente/ventas";
import { conVisitas, resumenVisitas, type Visitas } from "@/lib/asistente/visitas";
import { explicarErrorDeApi, nombreMes, type ExplicacionError } from "@/lib/asistente/presentacion";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";

const BASE = "/administracion/asistente";

const MODOS: readonly { valor: ModoAutonomo; titulo: string; detalle: string; icono: LucideIcon; recomendado?: boolean }[] = [
    { valor: "nunca", titulo: "Nunca", detalle: "Solo le sugiere respuestas a tus agentes.", icono: Hand },
    { valor: "sin_nadie", titulo: "Cuando no hay nadie", detalle: "Fuera de horario, o si ningún agente responde a tiempo.", icono: Moon, recomendado: true },
    { valor: "siempre_primero", titulo: "Siempre primero", detalle: "Responde al instante y pasa a una persona cuando hace falta.", icono: Zap },
];

type Datos = { ajustes: AjustesAsistente; categorias: Categoria[] };

/**
 * `/administracion/asistente` (`mensajeria.asistente_configurar`): el asistente en tres preguntas
 * (diseño «más amigable y práctico» del PM; contratos/conversaciones.md §17): cuándo atiende solo,
 * qué puede hacer solo y qué hace con cada tipo de mensaje, con «Pruébalo antes de guardar». Lo
 * avanzado (conexión, límites y categorías) va en sus propias rutas.
 */
export function AsistentePrincipal() {
    const lectura = useLectura<Datos>(async (signal) => {
        const [ajustes, categorias] = await Promise.all([leerAjustesAsistente(signal), leerCategorias(false, signal)]);
        return { ajustes, categorias };
    });
    return (
        <CargaRegistro lectura={lectura} que="el asistente" noEncontrado="Sin ajustes">
            {(d) => <Formulario key={`${d.ajustes.version}:${d.categorias.map((c) => `${c.id}.${c.version}`).join(",")}`} datos={d} alGuardar={lectura.reemplazar} />}
        </CargaRegistro>
    );
}

function Formulario({ datos, alGuardar }: { datos: Datos; alGuardar: (d: Datos) => void }) {
    const router = useRouter();
    const [error, setError] = useState<unknown>(null);
    // Lo ya guardado de un intento que falló a medias (los ajustes sí, una categoría no).
    const [guardado, setGuardado] = useState<Datos>(datos);
    const claveAjustes = useClaveIdempotencia();
    // Las categorías se guardan de una en una y se para en la primera que falla: una clave basta.
    const claveCategoria = useClaveIdempotencia();
    const ajustes = completar(datos.ajustes);
    const { categorias } = datos;
    const form = useForm<ValoresPrincipal>({ resolver: zodResolver(esquemaPrincipal), defaultValues: valoresPrincipal(ajustes, datos.categorias) });
    const [activo, modoAutonomo, esperaMin, saldoConNumero, daSaldo, agenda, vende] = useWatch({
        control: form.control,
        name: ["activo", "modoAutonomo", "esperaMin", "saldoConNumero", "acciones.dar_saldo", "acciones.agendar_visita", "acciones.vender"],
    });
    const conectado = proveedorConectado(ajustes);
    const conflicto = error instanceof ErrorApi && error.estado === 409;

    async function guardar(d: ValoresPrincipal) {
        setError(null);
        let paso: "ajustes" | "categoria" = "ajustes";
        let actual = guardado;
        try {
            if (cambianAjustes(actual.ajustes, d)) {
                const r = await guardarAjustesAsistente(entradaPrincipal(actual.ajustes, d), claveAjustes.actual());
                claveAjustes.renovar();
                actual = { ...actual, ajustes: r };
                setGuardado(actual);
            }
            paso = "categoria";
            for (const c of actual.categorias) {
                const modo = d.modos[String(c.id)];
                if (!modo || modo === modoDe(c)) continue;
                const r = await actualizarCategoria(c.id, { ...entradaDeCategoria(c), modo, condicion: modo === "responde_solo" ? c.condicion : null, version: c.version }, claveCategoria.actual());
                claveCategoria.renovar();
                actual = { ...actual, categorias: actual.categorias.map((x) => (x.id === r.id ? r : x)) };
                setGuardado(actual);
            }
            // El primer guardado siembra los tipos de mensaje de fábrica (§17.2): se leen para mostrarlos.
            if (actual.categorias.length === 0) {
                try {
                    actual = { ...actual, categorias: await leerCategorias(false) };
                } catch {
                    // Se verán al volver a abrir la pantalla.
                }
            }
            avisar({ titulo: actual.ajustes.activo ? "Asistente guardado y encendido" : "Asistente guardado (apagado)" });
            await liberarProteccion();
            alGuardar(actual);
        } catch (e) {
            (paso === "ajustes" ? claveAjustes : claveCategoria).trasError(e);
            setError(e);
        }
    }

    const bloqueado = !conectado;
    return (
        <FormularioPagina
            titulo="Asistente"
            descripcion="Tres preguntas y listo. Puedes cambiarlo cuando quieras."
            accionTitulo={
                <Interruptor
                    etiqueta={
                        <>
                            <span className="sr-only">Asistente encendido</span>
                            <span aria-hidden className="hidden text-muted-foreground sm:inline">
                                {activo ? "Encendido" : "Apagado"}
                            </span>
                        </>
                    }
                    disabled={bloqueado}
                    {...form.register("activo")}
                />
            }
            alEnviar={form.handleSubmit(guardar)}
            navegar={router.push}
            volverA="/administracion"
            // Se edita en su lugar: «Descartar» devuelve lo guardado aquí mismo (en escritorio «Ajustes» reabre esta pantalla).
            alDescartar={() => form.reset(valoresPrincipal(ajustes, datos.categorias))}
            sucio={form.formState.isDirty}
            barra={{
                enviando: form.formState.isSubmitting,
                ...(bloqueado ? { faltan: ["conectar la IA"], motivo: "Conecta la IA para poder guardar." } : {}),
                ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Alguien más cambió los ajustes: recarga la página." } : {}),
            }}
            estado={<SecuenciaAsistente ajustes={guardado.ajustes} categorias={guardado.categorias} />}
            error={
                <>
                    {error ? (
                        <Aviso tono="error" titulo={conflicto ? "Alguien más cambió los ajustes" : "No se pudo guardar"}>
                            {conflicto
                                ? "Recarga la página para ver el cambio."
                                : error instanceof ErrorApi && error.codigo === "autonomo_no_disponible"
                                  ? "El asistente todavía no puede atender solo: deja la pregunta 1 en «Nunca»."
                                  : `${mensajeDeError(error).titulo}${error instanceof ErrorApi && error.detalle ? `: ${error.detalle}` : ""}. Vuelve a tocar «Guardar».`}
                        </Aviso>
                    ) : null}
                </>
            }
        >
            <SeccionFormulario titulo="1 · ¿Cuándo atiende solo?">
                <ListaEleccion
                    leyenda="¿Cuándo atiende solo?"
                    leyendaOculta
                    nombre="modoAutonomo"
                    valor={modoAutonomo}
                    alCambiar={(v) => form.setValue("modoAutonomo", v as ModoAutonomo, { shouldDirty: true })}
                    opciones={MODOS.map((m) => {
                        const proximamente = m.valor !== "nunca" && !ajustes.autonomoDisponible;
                        return {
                            valor: m.valor,
                            texto: `${m.titulo}${proximamente ? " (próximamente)" : ""}`,
                            deshabilitada: bloqueado || proximamente,
                            contenido: (
                                <span className="grid min-w-0 gap-0.5">
                                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                                        <m.icono aria-hidden className="size-4 shrink-0" />
                                        {m.titulo}
                                        {proximamente ? (
                                            <Pildora className="bg-elevated text-muted-foreground">Próximamente</Pildora>
                                        ) : m.recomendado ? (
                                            <Pildora className="bg-success/10 text-success">Recomendado</Pildora>
                                        ) : null}
                                    </span>
                                    <span className="text-sm text-muted-foreground">{m.detalle}</span>
                                </span>
                            ),
                        };
                    })}
                />
                {modoAutonomo === "sin_nadie" ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-primary/5 px-3 py-2.5" data-slot="espera-agente">
                        <span id="etiqueta-espera" className="text-sm font-medium">
                            Esperar a un agente
                        </span>
                        <Selector
                            aria-labelledby="etiqueta-espera"
                            tamano="sm"
                            className="w-28"
                            disabled={bloqueado || !ajustes.autonomoDisponible}
                            value={String(esperaMin)}
                            onChange={(e) => form.setValue("esperaMin", Number(e.target.value), { shouldDirty: true })}
                        >
                            {[...new Set([...ESPERAS_MIN, esperaMin])]
                                .sort((a, b) => a - b)
                                .map((n) => (
                                    <option key={n} value={String(n)}>
                                        {n} min
                                    </option>
                                ))}
                        </Selector>
                    </div>
                ) : null}
            </SeccionFormulario>

            <SeccionFormulario titulo="2 · ¿Qué puede hacer solo?">
                {ajustes.autonomoDisponible ? null : (
                    <p className="flex items-start gap-1.5 text-sm text-muted-foreground" data-slot="nota-autonomo">
                        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
                        Se aplicará cuando el asistente atienda solo.
                    </p>
                )}
                <AccionesAsistente
                    registrar={(clave) => form.register(`acciones.${clave}`)}
                    registrarSaldoConNumero={() => form.register("saldoConNumero")}
                    alApagarSaldo={() => form.setValue("saldoConNumero", false, { shouldDirty: true })}
                    saldoConNumero={saldoConNumero}
                    daSaldo={daSaldo}
                    deshabilitado={bloqueado}
                    bajoVisitas={agenda && conVisitas(ajustes) ? <ComoAgenda ajustes={ajustes} visitas={ajustes.visitas} /> : null}
                    bajoVender={vende && conVentas(ajustes) ? <ComoVende ventas={ajustes.ventas} /> : null}
                />
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <EnlaceSeguir href={`${BASE}/limites`}>Ajustar límites</EnlaceSeguir>
                    <EnlaceSeguir href={`${BASE}/perfiles`}>Distinto según el horario</EnlaceSeguir>
                    <EnlaceSeguir href={`${BASE}/reconexion`}>Reconexión sin nadie de caja</EnlaceSeguir>
                </p>
                <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
                    <UserRound aria-hidden className="mt-0.5 size-4 shrink-0" />
                    Siempre pasa a una persona si el cliente lo pide, se enoja o no sabe la respuesta.
                </p>
            </SeccionFormulario>

            <SeccionFormulario titulo="3 · ¿Qué hace con cada tipo de mensaje?">
                {categorias.length === 0 ? <p className="text-sm text-muted-foreground">Todavía no hay tipos de mensaje. Al guardar por primera vez se crean los de fábrica (planes y precios, sin internet, pagos…); después puedes cambiarlos.</p> : null}
                <ul aria-label="Tipos de mensaje" className="grid gap-2.5">
                    {categorias.map((c) => (
                        <FilaCategoria key={c.id} categoria={c} form={form} deshabilitado={bloqueado} />
                    ))}
                </ul>
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
                    <Link href={`${BASE}/categorias/nueva`} className="font-medium text-primary underline-offset-2 hover:underline">
                        Agregar tipo
                    </Link>
                    <span aria-hidden className="text-muted-foreground">
                        ·
                    </span>
                    <EnlaceSeguir href={`${BASE}/categorias`}>Colas y tiempos de respuesta</EnlaceSeguir>
                </p>
            </SeccionFormulario>

            <Pruebalo form={form} ajustes={ajustes} categorias={categorias} deshabilitado={bloqueado} />
            <Efecto />

            <nav aria-label="Ajustes avanzados" className="flex flex-wrap gap-x-5 gap-y-2 px-1 text-sm">
                <EnlaceSeguir href={`${BASE}/conexion`}>Conexión con la IA, fuentes y uso</EnlaceSeguir>
                <EnlaceSeguir href={`${BASE}/limites`}>Límites</EnlaceSeguir>
                <EnlaceSeguir href={`${BASE}/perfiles`}>Perfiles por horario</EnlaceSeguir>
                {conVisitas(ajustes) ? <EnlaceSeguir href={`${BASE}/visitas`}>Cómo agenda visitas</EnlaceSeguir> : null}
                <EnlaceSeguir href={`${BASE}/reconexion`}>Reconexión temporal</EnlaceSeguir>
                <EnlaceSeguir href={`${BASE}/categorias`}>Categorías</EnlaceSeguir>
            </nav>
        </FormularioPagina>
    );
}

/** Lleva a la primera pregunta (el scroll va dentro del contenedor) y le pasa el foco. */
function irAPreguntas() {
    const primera = document.querySelector<HTMLInputElement>('input[name="modoAutonomo"]:not(:disabled)');
    primera?.scrollIntoView({ behavior: "smooth", block: "center" });
    primera?.focus({ preventScroll: true });
}

/**
 * «Asistente listo · N de 4» (fase 3 del rediseño): IA conectada → las tres preguntas → tipos de
 * mensaje → límites y tope del mes, con lo guardado (no con lo que se está escribiendo) y el uso del
 * mes. Sin conectar la IA, «Completar lo que falta» dice «Conectar la IA».
 */
function SecuenciaAsistente({ ajustes, categorias }: { ajustes: AjustesAsistente; categorias: readonly Categoria[] }) {
    const uso = useLectura((signal) => leerUso(undefined, signal));
    const secciones = seccionesAsistente(ajustes, categorias, uso, { irAPreguntas });
    const conectada = secciones[0]?.estado === "listo";
    return (
        <SecuenciaAvance
            titulo="Asistente listo"
            secciones={secciones}
            alReintentar={uso.reintentar}
            {...(conectada ? {} : { textoCompletar: "Conectar la IA" })}
        />
    );
}

function Pildora({ className, children }: { className: string; children: string }) {
    return <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", className)}>{children}</span>;
}

function EnlaceSeguir({ href, children }: { href: string; children: string }) {
    return (
        <Link href={href} className="inline-flex items-center gap-0.5 font-medium text-primary underline-offset-2 hover:underline">
            {children}
            <ChevronRight aria-hidden className="size-4" />
        </Link>
    );
}

/**
 * «Cómo agenda» (§17.10): con «Agendar visitas» encendido, lo guardado en llano y el enlace a su
 * pantalla. Si el servidor no manda el bloque `visitas`, no se muestra nada (no se inventa).
 */
function ComoAgenda({ ajustes, visitas }: { ajustes: AjustesAsistente; visitas: Visitas }) {
    return (
        <div data-slot="como-agenda" className="ml-[1.875rem] grid min-w-0 gap-1.5 rounded-lg bg-primary/5 px-3 py-2.5">
            <h3 className="text-sm font-semibold">Cómo agenda</h3>
            <ul className="grid gap-0.5 text-sm text-muted-foreground">
                {resumenVisitas(ajustes, visitas).map((linea) => (
                    <li key={linea} className="[overflow-wrap:anywhere]">
                        {linea}
                    </li>
                ))}
            </ul>
            <EnlaceSeguir href={`${BASE}/visitas`}>Cambiar cómo agenda</EnlaceSeguir>
        </div>
    );
}

/**
 * «Cómo vende» (.claude/integration/asistente-ventas.md): con «Vender» encendido, lo que hace y sus
 * topes en llano, y el enlace a Límites donde se cambian. Sin el bloque `ventas`, nada.
 */
function ComoVende({ ventas }: { ventas: Ventas }) {
    return (
        <div data-slot="como-vende" className="ml-[1.875rem] grid min-w-0 gap-1.5 rounded-lg bg-primary/5 px-3 py-2.5">
            <h3 className="text-sm font-semibold">Cómo vende</h3>
            <ul className="grid gap-0.5 text-sm text-muted-foreground">
                {resumenVentas(ventas).map((linea) => (
                    <li key={linea} className="[overflow-wrap:anywhere]">
                        {linea}
                    </li>
                ))}
            </ul>
            <p className="text-sm text-muted-foreground">Solo vende en los tipos de mensaje que dejes en «Responde solo» (como «Planes y precios»).</p>
            <EnlaceSeguir href={`${BASE}/limites`}>Cambiar los topes</EnlaceSeguir>
        </div>
    );
}

function FilaCategoria({ categoria, form, deshabilitado }: { categoria: Categoria; form: UseFormReturn<ValoresPrincipal>; deshabilitado: boolean }) {
    const modo = useWatch({ control: form.control, name: `modos.${categoria.id}` }) ?? modoDe(categoria);
    return (
        <li className="flex min-w-0 items-center justify-between gap-3" data-categoria={categoria.id}>
            <ChipCategoria categoria={categoria} />
            <Selector
                aria-label={`Qué hace con «${categoria.nombre}»`}
                className="w-[11.5rem] shrink-0"
                disabled={deshabilitado}
                value={modo}
                onChange={(e) => form.setValue(`modos.${categoria.id}`, e.target.value as ModoCategoria, { shouldDirty: true })}
            >
                <option value="responde_solo">{NOMBRE_MODO.responde_solo}</option>
                <option value="sugiere">{NOMBRE_MODO.sugiere}</option>
            </Selector>
        </li>
    );
}

type EstadoPrueba = { tipo: "nada" } | { tipo: "probando" } | { tipo: "hecho"; prueba: PruebaMensaje } | { tipo: "error"; explicacion: ExplicacionError };

/**
 * «Pruébalo antes de guardar»: `POST /asistente/probar-mensaje` con lo que hay en el formulario,
 * **sin guardar**. Muestra la categoría, qué haría, la respuesta y las acciones que tomaría. No
 * envía nada a nadie.
 */
function Pruebalo({ form, ajustes, categorias, deshabilitado }: { form: UseFormReturn<ValoresPrincipal>; ajustes: AjustesAsistente; categorias: readonly Categoria[]; deshabilitado: boolean }) {
    const [texto, setTexto] = useState("");
    const [estado, setEstado] = useState<EstadoPrueba>({ tipo: "nada" });
    const limpio = texto.trim();

    async function probar() {
        if (!limpio || estado.tipo === "probando") return;
        setEstado({ tipo: "probando" });
        try {
            setEstado({ tipo: "hecho", prueba: await probarMensaje(limpio, ajustesDePrueba(form.getValues(), ajustes, categorias)) });
        } catch (e) {
            const api = e instanceof ErrorApi ? e : new ErrorApi({ estado: 0, codigo: "sin_conexion", titulo: "Sin conexión" });
            setEstado({ tipo: "error", explicacion: explicarErrorDeApi(api, "prueba", Date.now()) });
        }
    }

    return (
        <section aria-labelledby="titulo-pruebalo" data-slot="pruebalo" className="grid min-w-0 gap-3 rounded-[var(--iris-radio-tarjeta)] border border-primary/30 bg-primary/[0.06] p-4 sm:p-5 [&>*]:min-w-0">
            <h2 id="titulo-pruebalo" className="flex items-center gap-2 text-base font-semibold tracking-[-0.015em]">
                <Sparkles aria-hidden className="size-[1.125rem] text-primary" />
                Pruébalo antes de guardar
            </h2>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start">
                <AreaTexto
                    aria-label="Mensaje de prueba"
                    rows={2}
                    maxLength={TEXTO_PRUEBA_MAX}
                    placeholder="Escribe lo que diría un cliente: ¿Cuánto cuesta el plan de 100 megas?"
                    className="min-h-11 flex-1 bg-card"
                    value={texto}
                    disabled={deshabilitado}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                        // Enter prueba (no guarda el formulario); Mayús + Enter baja de línea.
                        if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void probar();
                        }
                    }}
                />
                <Boton onClick={() => void probar()} disabled={deshabilitado || !limpio || estado.tipo === "probando"} className="shrink-0">
                    {estado.tipo === "probando" ? <Cargando texto="Probando…" /> : "Probar"}
                </Boton>
            </div>
            {estado.tipo === "probando" ? (
                <p role="status" className="text-sm text-muted-foreground">
                    El asistente está leyendo el mensaje…
                </p>
            ) : estado.tipo === "error" ? (
                <ErrorAsistente explicacion={estado.explicacion} alReintentar={() => void probar()} />
            ) : estado.tipo === "hecho" ? (
                <ResultadoPrueba prueba={estado.prueba} />
            ) : (
                <p className="text-sm text-muted-foreground">Usa los ajustes de arriba aunque no los hayas guardado. No se envía nada a ningún cliente.</p>
            )}
        </section>
    );
}

function ResultadoPrueba({ prueba }: { prueba: PruebaMensaje }) {
    const motivo = textoMotivo(prueba);
    const acciones = prueba.acciones ?? [];
    return (
        <div role="status" aria-label="Resultado de la prueba" data-haria={prueba.haria} className="grid min-w-0 gap-2.5">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
                <ChipCategoria categoria={prueba.categoria} />
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{textoHaria(prueba)}</span>
            </p>
            {motivo ? (
                <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-motivo={prueba.motivo}>
                    {motivo}
                </p>
            ) : null}
            {prueba.respuesta ? (
                <p data-slot="respuesta-prueba" className="rounded-[0.875rem] rounded-bl-sm border border-border bg-card px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {prueba.respuesta}
                </p>
            ) : null}
            {acciones.length > 0 ? (
                <ul aria-label="Lo que haría" className="grid gap-1 text-sm">
                    {acciones.map((a, i) => (
                        <li key={`${a.tipo}-${i}`} className="flex items-start gap-1.5" data-accion-prueba={a.tipo}>
                            <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
                            <span className="min-w-0 [overflow-wrap:anywhere]">{a.descripcion}</span>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

/** Con el uso en pausa por el tope, se dice aquí (el aviso de la campana trae a esta pantalla). */
/** «Efecto en el SLA (este mes)» (`GET /asistente/efecto`). Si no se pudo leer: «Reintentar», sin cifras. */
function Efecto() {
    const lectura = useLectura((signal) => leerEfecto(undefined, signal));
    const e = lectura.estado === "listo" ? lectura.datos : null;
    const sinPersona = e ? porcentajeSinPersona(e) : null;
    return (
        <SeccionFormulario titulo="Efecto en el SLA (este mes)">
            {lectura.estado === "cargando" ? (
                <p className="text-sm text-muted-foreground">Leyendo el efecto del mes…</p>
            ) : lectura.estado === "error" ? (
                <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="el efecto del mes" />
            ) : e ? (
                <div className="grid gap-4 sm:grid-cols-2" data-slot="efecto-asistente">
                    <div>
                        <p className="text-2xl font-semibold tabular-nums">{e.primeraRespuestaPromedioSeg === null ? "—" : duracionLegible(e.primeraRespuestaPromedioSeg)}</p>
                        <p className="text-sm text-muted-foreground">
                            {e.primeraRespuestaPromedioSeg === null
                                ? `Todavía no hay conversaciones clasificadas en ${nombreMes(e.mes)}`
                                : `primera respuesta promedio${e.primeraRespuestaPromedioAntesSeg !== null ? ` (antes ${duracionLegible(e.primeraRespuestaPromedioAntesSeg)})` : ""}`}
                        </p>
                    </div>
                    <div>
                        <p className="text-2xl font-semibold tabular-nums">{sinPersona === null ? "—" : `${sinPersona} %`}</p>
                        <p className="text-sm text-muted-foreground">
                            {sinPersona === null ? "resueltas por el asistente sin pasar a una persona" : `resueltas por el asistente sin pasar a una persona (${e.resueltasSinPersona} de ${e.totalAtendidas})`}
                        </p>
                    </div>
                </div>
            ) : null}
        </SeccionFormulario>
    );
}
