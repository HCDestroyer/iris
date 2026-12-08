"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Aviso, BloqueAjustes, Boton, Campo, CampoSecreto, CampoSelector, Casilla, Interruptor, liberarProteccion, ResumenPares, avisar, type PasoAsistente } from "@iris/ui";
import { ArrowLeft, ArrowRight, Plug } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { AsistentePasos } from "@/componentes/asistente-pasos";
import { CargaRegistro } from "@/componentes/carga-registro";
import { ChecklistMeta, EnlaceGuia } from "@/componentes/numeros/checklist-meta";
import { WebhookMeta } from "@/componentes/numeros/webhook-meta";
import { api, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { formatearNumero, nombreUso } from "@/lib/conversaciones/presentacion";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import { crearCanal, leerCanales, probarCanal } from "@/lib/numeros/api";
import { esquemaNuevoNumero, USOS, type EntradaNuevoNumero, type ValoresNuevoNumero } from "@/lib/numeros/esquemas";
import { dejarRecienCreado, olvidarRecienCreado } from "@/lib/numeros/recien-creado";
import type { Canal, PruebaCanal } from "@/lib/numeros/tipos";
import { errorDeWaba } from "@/lib/numeros/errores-waba";
import type { Schema } from "@iris/contratos";
import { useSesion } from "@/lib/sesion";

const CAMPOS = ["nombre", "numero", "phoneNumberId", "wabaId", "token", "appSecret", "usos", "avisosEmpresa", "colaId"] as const;

/** «Agregar número» por pasos (fase 3 del rediseño, informe §B.1). «Modo» ya se eligió en `/nuevo`. */
type PasoNumero = "modo" | "meta" | "datos" | "webhook" | "probar";
const PASOS_NUMERO: readonly PasoAsistente<PasoNumero>[] = [
    { id: "modo", titulo: "Elegir modo" },
    { id: "meta", titulo: "En Meta" },
    { id: "datos", titulo: "Datos" },
    { id: "webhook", titulo: "Webhook" },
    { id: "probar", titulo: "Probar" },
];
const SIGUIENTE: Record<Exclude<PasoNumero, "probar">, PasoNumero> = { modo: "meta", meta: "datos", datos: "webhook", webhook: "probar" };
const ANTERIOR: Record<Exclude<PasoNumero, "modo">, PasoNumero> = { meta: "modo", datos: "meta", webhook: "datos", probar: "webhook" };

/**
 * `/administracion/numeros/nuevo/api`: agregar un número por la API de Meta, por pasos (`Pasos` del
 * kit): 1 Elegir modo (en `/nuevo`) · 2 En Meta · 3 Datos · 4 Webhook · 5 Probar, con el resumen
 * de lo escrito junto a «Anterior / Siguiente». «Guardar y probar» crea el número (Iris genera el
 * verify token), prueba la conexión con Meta y abre «Conectar», que muestra el resultado y el token
 * una sola vez.
 */
export function NuevoNumero() {
    const { puede } = useSesion();
    // Las colas se leen con `conversaciones.ver`; sin él, el número queda sin cola (se elige luego en «Configurar»).
    const verColas = puede(["conversaciones.ver"]);
    const lectura = useLectura(async (signal) => {
        const [canales, colas] = await Promise.all([
            leerCanales(signal),
            verColas ? resolver(api().GET("/api/v1/mensajeria/colas", { signal })).then((r) => r.data ?? []) : Promise.resolve(null),
        ]);
        return { canales, colas: colas ? colas.filter((c) => c.activa) : null };
    });
    return (
        <CargaRegistro lectura={lectura} que="los datos para agregar el número" noEncontrado="No se pudo abrir">
            {(d) => <Formulario {...d} />}
        </CargaRegistro>
    );
}

function Formulario({ canales, colas }: { canales: Canal[]; colas: Schema<"ColaConversaciones">[] | null }) {
    const router = useRouter();
    const { yo } = useSesion();
    const clave = useClaveIdempotencia();
    const [error, setError] = useState<unknown>(null);
    // Lo que quedara de un alta anterior que no llegó a «Conectar» se olvida al abrir esta pantalla;
    // y, aunque nadie vuelva, vence solo al minuto (`VIDA_RECIEN_CREADO_MS`).
    useEffect(() => {
        olvidarRecienCreado();
    }, []);
    const form = useForm<EntradaNuevoNumero, unknown, ValoresNuevoNumero>({
        resolver: zodResolver(esquemaNuevoNumero),
        defaultValues: {
            nombre: "",
            numero: "",
            phoneNumberId: "",
            wabaId: "",
            token: "",
            appSecret: "",
            usos: ["soporte"],
            avisosEmpresa: false,
            colaId: colas?.[0] ? String(colas[0].id) : "",
        },
    });
    const usos = useWatch({ control: form.control, name: "usos" }) ?? [];
    const [paso, setPaso] = useState<PasoNumero>("meta");
    const v = useWatch({ control: form.control });
    const errores = form.formState.errors;
    const avisosHoy = canales.find((c) => c.activo && c.avisosEmpresa);
    const empresa = yo.empresaActiva;

    async function guardar(d: ValoresNuevoNumero) {
        setError(null);
        let canal: Canal;
        let verifyToken: string | null;
        try {
            ({ canal, verifyToken } = await crearCanal(
                {
                    empresaId: empresa?.id ?? null,
                    nombre: d.nombre,
                    numero: d.numero,
                    phoneNumberId: d.phoneNumberId,
                    wabaId: d.wabaId,
                    token: d.token,
                    appSecret: d.appSecret,
                    usos: d.usos,
                    // Sin marcar, el servidor decide (lo marca si la empresa no tiene número de avisos).
                    ...(d.avisosEmpresa ? { avisosEmpresa: true } : {}),
                    colaId: d.colaId ? Number(d.colaId) : null,
                },
                clave.actual(),
            ));
            clave.renovar();
        } catch (e) {
            clave.trasError(e);
            if (e instanceof ErrorApi && e.estado === 409 && e.codigo === "canal_existente") {
                form.setError("phoneNumberId", { message: "Ya hay un número activo con ese Phone number ID" });
                return;
            }
            const deWaba = errorDeWaba(e);
            if (deWaba) {
                form.setError("wabaId", { message: deWaba }, { shouldFocus: true });
                return;
            }
            if (!erroresACampos(e, CAMPOS, form.setError)) setError(e);
            return;
        }
        avisar({ titulo: `Número «${canal.nombre}» guardado` });
        let prueba: PruebaCanal | null = null;
        let errorPrueba: unknown = null;
        try {
            prueba = await probarCanal(canal.id, nuevaClaveIdempotencia());
        } catch (e) {
            errorPrueba = e;
        }
        // El token de verificación generado pasa a «Conectar» solo en memoria (nunca en la URL).
        dejarRecienCreado({ canal, verifyToken, prueba, errorPrueba });
        await liberarProteccion();
        router.replace(`/administracion/numeros/${canal.id}/conectar`);
    }

    const yaCreado = error instanceof ErrorApi && error.codigo === "idempotencia_no_repetible";
    const colaElegida = colas?.find((c) => String(c.id) === v.colaId);

    async function siguiente() {
        if (paso === "probar") return;
        if (paso === "modo") {
            router.push("/administracion/numeros/nuevo");
            return;
        }
        if (paso === "datos" && !(await form.trigger([...CAMPOS]))) return;
        setPaso(SIGUIENTE[paso]);
    }

    return (
        <AsistentePasos
            titulo="Agregar número"
            descripcion={
                <>
                    Conecta un número de WhatsApp Cloud API. <EnlaceGuia>Ver la guía</EnlaceGuia>
                </>
            }
            etiquetaPasos="Pasos para agregar el número"
            pasos={PASOS_NUMERO}
            actual={paso}
            alElegir={setPaso}
            salirA={{ modo: "/administracion/numeros/nuevo" }}
            resumen={["API de Meta", (v.nombre ?? "").trim(), (v.numero ?? "").trim(), usos.map(nombreUso).join(", "), colaElegida ? `Cola ${colaElegida.nombre}` : null]}
            sucio={form.formState.isDirty}
            navegar={router.push}
            alEnviar={(e) => {
                e.preventDefault();
                if (paso === "probar")
                    void form
                        .handleSubmit(guardar, () => setPaso("datos"))(e)
                        .then(() => {
                            // Un error del servidor en un campo (Phone number ID repetido, WABA…) vuelve a «Datos».
                            if (Object.keys(form.formState.errors).length > 0) setPaso("datos");
                        });
                else void siguiente();
            }}
            error={
                yaCreado ? (
                    <Aviso tono="warning" titulo="El número ya quedó guardado">
                        Se guardó, pero la respuesta no llegó a esta pantalla. Ábrelo desde la{" "}
                        <Link href="/administracion/numeros" className="font-medium text-primary underline-offset-2 hover:underline">
                            lista de números
                        </Link>{" "}
                        y genera otro token de verificación en «Credenciales».
                    </Aviso>
                ) : error ? (
                    <Aviso tono="error" titulo="No se pudo guardar el número">
                        {mensajeDeError(error).titulo}
                    </Aviso>
                ) : null
            }
            botones={(salir) => (
                <>
                    <Boton variante="contorno" onClick={() => (paso === "modo" || paso === "meta" ? salir("/administracion/numeros/nuevo") : setPaso(ANTERIOR[paso]))}>
                        <ArrowLeft aria-hidden />
                        Anterior
                    </Boton>
                    {paso === "probar" ? (
                        <Boton type="submit" disabled={form.formState.isSubmitting}>
                            <Plug aria-hidden />
                            {form.formState.isSubmitting ? "Guardando y probando…" : "Guardar y probar"}
                        </Boton>
                    ) : (
                        <Boton type="submit">
                            Siguiente
                            <ArrowRight aria-hidden />
                        </Boton>
                    )}
                </>
            )}
        >
            {paso === "meta" || paso === "modo" ? (
                <BloqueAjustes titulo="En Meta" descripcion="Prepara esto en Meta antes de seguir. Lo marcas solo para ti; no se guarda.">
                    <ChecklistMeta />
                </BloqueAjustes>
            ) : paso === "datos" ? (
                <BloqueAjustes titulo="Datos del número" descripcion={empresa ? `Se agrega a ${empresa.nombre}, la empresa activa.` : undefined}>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Campo etiqueta="Nombre" ayuda="Así se ve el número en la bandeja." maxLength={120} error={errores.nombre?.message} {...form.register("nombre")} />
                        <Campo
                            etiqueta="Número"
                            ayuda="Con código de país y sin espacios (E.164)."
                            inputMode="tel"
                            autoComplete="off"
                            placeholder="+50222000040"
                            className="[&_input]:font-mono"
                            error={errores.numero?.message}
                            {...form.register("numero")}
                        />
                        <Campo
                            etiqueta="Phone number ID"
                            inputMode="numeric"
                            autoComplete="off"
                            className="[&_input]:font-mono"
                            error={errores.phoneNumberId?.message}
                            {...form.register("phoneNumberId")}
                        />
                        <Campo
                            etiqueta={
                                <>
                                    WABA ID <span className="font-normal text-muted-foreground">(opcional)</span>
                                </>
                            }
                            inputMode="numeric"
                            autoComplete="off"
                            className="[&_input]:font-mono"
                            error={errores.wabaId?.message}
                            {...form.register("wabaId")}
                        />
                    </div>
                    <CampoSecreto
                        etiqueta="Token de acceso"
                        ayuda="Del usuario del sistema, sin vencimiento. Iris lo guarda cifrado y no lo vuelve a mostrar."
                        error={errores.token?.message}
                        {...form.register("token")}
                    />
                    <CampoSecreto
                        etiqueta="App secret"
                        ayuda="Iris lo guarda cifrado y no lo vuelve a mostrar."
                        error={errores.appSecret?.message}
                        {...form.register("appSecret")}
                    />
                    <fieldset className="grid gap-2">
                        <legend className="mb-1 text-sm font-medium">Usos</legend>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {USOS.map((u) => (
                                <Casilla
                                    key={u}
                                    etiqueta={nombreUso(u)}
                                    checked={usos.includes(u)}
                                    onChange={(e) =>
                                        form.setValue("usos", e.target.checked ? [...usos, u] : usos.filter((x) => x !== u), {
                                            shouldDirty: true,
                                            shouldValidate: form.formState.isSubmitted,
                                        })
                                    }
                                />
                            ))}
                        </div>
                        <p className="text-sm text-muted-foreground">Da color al número en la bandeja y sirve para filtrar; no limita lo que se puede contestar.</p>
                        {errores.usos?.message ? (
                            <p role="alert" className="text-sm text-error">
                                {errores.usos.message}
                            </p>
                        ) : null}
                    </fieldset>
                    <Interruptor
                        etiqueta="Número de avisos de la empresa"
                        ayuda={`Los avisos de Argos salen por aquí. Pide el uso «Avisos».${avisosHoy ? ` Hoy salen por ${avisosHoy.nombre} (${formatearNumero(avisosHoy.numero)}); marcarlo lo quita de ese.` : ""}`}
                        error={errores.avisosEmpresa?.message}
                        {...form.register("avisosEmpresa")}
                    />
                    {colas ? (
                        <CampoSelector etiqueta="Cola de las conversaciones nuevas" error={errores.colaId?.message} {...form.register("colaId")}>
                            <option value="">Sin cola</option>
                            {colas.map((c) => (
                                <option key={c.id} value={String(c.id)}>
                                    {c.nombre}
                                </option>
                            ))}
                        </CampoSelector>
                    ) : null}
                </BloqueAjustes>
            ) : paso === "webhook" ? (
                <BloqueAjustes titulo="Conectar el webhook" descripcion="Así Meta le entrega a Iris los mensajes de este número.">
                    <WebhookMeta url={null} verifyToken={null} />
                </BloqueAjustes>
            ) : (
                <div className="grid gap-3">
                    <p className="text-sm text-muted-foreground">Al guardar, Iris crea el número, genera su token de verificación y prueba la conexión con Meta.</p>
                    <ResumenPares
                        etiqueta="Resumen del número"
                        pares={[
                            { etiqueta: "Nombre", valor: (v.nombre ?? "").trim() },
                            { etiqueta: "Número", valor: (v.numero ?? "").trim() },
                            { etiqueta: "Phone number ID", valor: (v.phoneNumberId ?? "").trim() },
                            { etiqueta: "Usos", valor: usos.map(nombreUso).join(", ") || "—" },
                            ...(colas ? [{ etiqueta: "Cola", valor: colaElegida?.nombre ?? "Sin cola" }] : []),
                        ]}
                    />
                </div>
            )}
        </AsistentePasos>
    );
}
