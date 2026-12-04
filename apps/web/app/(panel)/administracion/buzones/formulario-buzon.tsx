"use client";

import {
    avisar,
    Aviso,
    BloqueAjustes,
    Boton,
    Campo,
    CampoSelector,
    FormularioPagina,
    Interruptor,
    liberarProteccion,
    ResumenPares,
    SeccionFormulario,
    type PasoAsistente,
} from "@iris/ui";
import { ArrowLeft, ArrowRight, KeyRound, Plug, Power, RotateCw, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ChangeEvent, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import { AsistentePasos } from "@/componentes/asistente-pasos";
import { useCategorias } from "@/componentes/tickets/catalogos";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi } from "@/lib/api/errores";
import {
    aEntrada,
    campoDeError,
    exigeContrasenaImap,
    exigeContrasenaSmtp,
    PRIORIDADES_BUZON,
    PUERTOS,
    resolverBuzon,
    valoresIniciales,
    type Buzon,
    type Tls,
    type ValoresBuzon,
} from "@/lib/buzones/esquemas";
import { CAMPOS_ENVIAR, pasoConError, type Paso } from "@/lib/buzones/pasos";
import { NOMBRES_TLS } from "@/lib/buzones/presentacion";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useSesion } from "@/lib/sesion";
import { PRIORIDADES } from "@/lib/tickets/presentacion";
import { esConflicto, textoErrorBuzon } from "./acciones-buzon";
import { ResultadoDePrueba, type ResultadoPrueba } from "./lista-buzones";

type Props = {
    /** Buzón que se edita; sin él, alta. */
    buzon?: Buzon | undefined;
};

type PropsSeccion = { titulo: string; descripcion?: ReactNode; children: ReactNode };

/** Al editar: cada parte es una sección de la tarjeta única de `FormularioPagina`. */
function Seccion({ titulo, children, descripcion }: PropsSeccion) {
    return (
        <SeccionFormulario titulo={titulo} descripcion={descripcion}>
            {children}
        </SeccionFormulario>
    );
}

/** En el asistente: un bloque dentro de la tarjeta del paso (un solo nivel de tarjeta). */
function Bloque({ titulo, children, descripcion }: PropsSeccion) {
    return (
        <BloqueAjustes titulo={titulo} descripcion={descripcion}>
            {children}
        </BloqueAjustes>
    );
}

/** El buzón nuevo, por pasos: Recibir → Enviar → Probar. */
type PasoNuevo = Paso | "probar";
const PASOS_NUEVO: readonly PasoAsistente<PasoNuevo>[] = [
    { id: "recibir", titulo: "Recibir" },
    { id: "enviar", titulo: "Enviar" },
    { id: "probar", titulo: "Probar" },
];
const CAMPOS_RECIBIR = [
    "nombre",
    "correo",
    "imapHost",
    "imapPuerto",
    "imapTls",
    "imapUsuario",
    "imapContrasena",
    "imapCarpeta",
    "imapCarpetaProcesados",
    "authservId",
    "categoriaId",
    "prioridad",
] as const;
const RUTA_LISTA = "/administracion/buzones";

const AYUDA_AUTHSERV = (
    <>
        Nombre que tu servidor de correo pone en la cabecera <span className="font-mono">Authentication-Results</span> (p. ej. <span className="font-mono">mx.isp.gt</span>). Con él
        Iris comprueba DMARC/DKIM y sabe si un correo viene de verdad del cliente.
    </>
);

/**
 * Alta o edición de un buzón en pantalla propia (`/administracion/buzones/nuevo` y
 * `/[id]/editar`). El buzón nuevo es un asistente por pasos (fase 3 del rediseño): «Recibir»
 * (IMAP, verificación y tickets nuevos), «Enviar» (SMTP) y «Probar» (el resumen, «Crear y probar»
 * y, si la prueba pasa, «Activar»). Editar es una sola tarjeta con las dos partes. Si al guardar hay
 * un error en otro paso, se vuelve a él. Las contraseñas nunca se muestran: solo se escriben.
 */
export function FormularioBuzon({ buzon }: Props) {
    const router = useRouter();
    const { puede } = useSesion();
    // Probar un buzón guardado es `buzones.editar` y activarlo, `buzones.activar`: sin ellos, ese paso es texto.
    const puedeProbar = puede(["buzones.editar"]);
    const puedeActivar = puede(["buzones.activar"]);
    const [paso, setPaso] = useState<PasoNuevo>("recibir");
    const [creado, setCreado] = useState<Buzon | null>(null);
    const [prueba, setPrueba] = useState<ResultadoPrueba | null>(null);
    const [activando, setActivando] = useState(false);
    const [probando, setProbando] = useState(false);
    const claveProbar = useClaveIdempotencia();
    const claveActivar = useClaveIdempotencia();
    const [antes, setAntes] = useState<Buzon | undefined>(buzon);
    const editando = antes !== undefined;
    const categorias = useCategorias();
    const clave = useClaveIdempotencia();
    const [error, setError] = useState<unknown>(null);
    const [recargando, setRecargando] = useState(false);
    // El esquema depende del buzón leído (cambia al recargar tras un 409); useForm toma las opciones de cada render.
    const form = useForm<ValoresBuzon>({ resolver: resolverBuzon(antes), defaultValues: valoresIniciales(buzon) });
    const { errors, isSubmitting } = form.formState;
    const v = useWatch({ control: form.control });
    const conSmtp = v.conSmtp ?? false;
    const pideImap = exigeContrasenaImap({ imapHost: v.imapHost ?? "", imapPuerto: v.imapPuerto ?? "", imapTls: v.imapTls ?? "tls", imapUsuario: v.imapUsuario ?? "" }, antes);
    const pideSmtp = exigeContrasenaSmtp(
        { conSmtp, smtpHost: v.smtpHost ?? "", smtpPuerto: v.smtpPuerto ?? "", smtpTls: v.smtpTls ?? "starttls", smtpUsuario: v.smtpUsuario ?? "" },
        antes,
    );
    const sinAuthserv = (v.authservId ?? "").trim() === "";

    async function guardar(valores: ValoresBuzon) {
        setError(null);
        const entrada = aEntrada(valores);
        try {
            const b = antes
                ? await resolver(
                      api().POST("/api/v1/buzones/{id}/editar", {
                          params: { path: { id: antes.id }, header: { "Idempotency-Key": clave.actual() } },
                          body: { ...entrada, version: antes.version },
                      }),
                  )
                : await resolver(api().POST("/api/v1/buzones", { params: { header: { "Idempotency-Key": clave.actual() } }, body: entrada }));
            clave.renovar();
            if (antes) {
                avisar({ titulo: `Buzón «${b.nombre}» guardado` });
                await liberarProteccion();
                router.replace(RUTA_LISTA);
                return;
            }
            // Nuevo: queda creado (inactivo) y se prueba en el mismo paso.
            avisar({ titulo: `Buzón «${b.nombre}» creado` });
            await liberarProteccion();
            setCreado(b);
            if (puedeProbar) await probar(b);
        } catch (e) {
            clave.trasError(e);
            let alguno = false;
            if (e instanceof ErrorApi && e.estado === 422) {
                for (const err of e.errores) {
                    const campo = campoDeError(err.field);
                    if (campo) {
                        form.setError(campo, { type: "servidor", message: err.message });
                        alguno = true;
                    }
                }
                const conError = pasoConError(form.formState.errors);
                if (conError) setPaso(conError);
            }
            if (!alguno) {
                setError(e);
            }
        }
    }

    async function probar(b: Buzon) {
        setError(null);
        setPrueba(null);
        setProbando(true);
        try {
            setPrueba(await resolver(api().POST("/api/v1/buzones/{id}/probar", { params: { path: { id: b.id }, header: { "Idempotency-Key": claveProbar.actual() } } })));
        } catch (e) {
            setError(e);
        } finally {
            // Cada prueba es un intento nuevo (la API guarda la respuesta por clave).
            claveProbar.renovar();
            setProbando(false);
        }
    }

    async function activar(b: Buzon) {
        setActivando(true);
        setError(null);
        try {
            await resolver(
                api().POST("/api/v1/buzones/{id}/activar", { params: { path: { id: b.id }, header: { "Idempotency-Key": claveActivar.actual() } }, body: { version: b.version } }),
            );
            claveActivar.renovar();
            avisar({ titulo: `Buzón «${b.nombre}» activo: Iris lo lee cada minuto` });
            router.replace(RUTA_LISTA);
        } catch (e) {
            claveActivar.trasError(e);
            setError(e);
        } finally {
            setActivando(false);
        }
    }

    async function recargar() {
        if (!antes) return;
        setRecargando(true);
        try {
            const b = await resolver(api().GET("/api/v1/buzones/{id}", { params: { path: { id: antes.id } } }));
            setAntes(b);
            setError(null);
        } catch (e) {
            setError(e);
        } finally {
            setRecargando(false);
        }
    }

    /** Al cambiar el modo TLS, si el puerto era el habitual del otro modo, pasa al habitual del nuevo. */
    function alCambiarTls(servidor: "imap" | "smtp", tls: Tls) {
        const campo = servidor === "imap" ? "imapPuerto" : "smtpPuerto";
        const otro: Tls = tls === "tls" ? "starttls" : "tls";
        if (form.getValues(campo) === String(PUERTOS[servidor][otro])) {
            form.setValue(campo, String(PUERTOS[servidor][tls]), { shouldDirty: true });
        }
    }

    const registroTls = (servidor: "imap" | "smtp") => {
        const r = form.register(servidor === "imap" ? "imapTls" : "smtpTls");
        return {
            ...r,
            onChange: async (e: ChangeEvent<HTMLSelectElement>) => {
                await r.onChange(e);
                alCambiarTls(servidor, e.target.value as Tls);
            },
        };
    };

    const ayudaContrasena = (pide: boolean, servidor: string) =>
        editando
            ? pide
                ? `Cambiaste el servidor, el puerto, el TLS o el usuario: escribe la contraseña ${servidor} de nuevo.`
                : "Déjala vacía para conservar la guardada. Nunca se muestra."
            : "Se guarda cifrada y nunca se muestra.";

    const listaCategorias = categorias.estado === "listo" ? categorias.datos : [];
    const categoriaActual = v.categoriaId ?? "";

    const conflicto = esConflicto(error);
    const avisoError = error ? (
        conflicto ? (
            <Aviso
                tono="warning"
                titulo="Alguien más cambió este buzón"
                accion={
                    <Boton variante="secundario" tamano="sm" onClick={recargar} disabled={recargando}>
                        <RotateCw />
                        {recargando ? "Recargando…" : "Recargar"}
                    </Boton>
                }
            >
                Recarga para tomar la versión nueva; lo que escribiste se conserva.
            </Aviso>
        ) : (
            <Aviso tono="error" titulo={textoErrorBuzon(error).titulo}>
                {textoErrorBuzon(error).detalle}
            </Aviso>
        )
    ) : null;
    const S = editando ? Seccion : Bloque;
    const partes = (cual: Paso) =>
        cual === "recibir" ? (
            <>
                <S titulo="Buzón">
                    <div className="grid items-start gap-3 sm:grid-cols-2">
                        <Campo etiqueta="Nombre" autoComplete="off" maxLength={120} error={errors.nombre?.message} {...form.register("nombre")} />
                        <Campo
                            etiqueta="Dirección"
                            type="email"
                            autoComplete="off"
                            ayuda="Remitente de las respuestas."
                            error={errors.correo?.message}
                            {...form.register("correo")}
                        />
                    </div>
                </S>

                <S titulo="Entrada (IMAP)" descripcion="Solo conexiones cifradas: TLS directo o STARTTLS obligatorio, con certificado verificado.">
                    <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
                        <Campo
                            etiqueta="Servidor IMAP"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="imap.isp.gt"
                            error={errors.imapHost?.message}
                            {...form.register("imapHost")}
                        />
                        <Campo etiqueta="Puerto" inputMode="numeric" autoComplete="off" error={errors.imapPuerto?.message} {...form.register("imapPuerto")} />
                        <CampoSelector etiqueta="Cifrado" error={errors.imapTls?.message} {...registroTls("imap")}>
                            <option value="tls">{NOMBRES_TLS.tls} (993)</option>
                            <option value="starttls">{NOMBRES_TLS.starttls} (143)</option>
                        </CampoSelector>
                    </div>
                    <div className="grid items-start gap-3 sm:grid-cols-2">
                        <Campo etiqueta="Usuario IMAP" autoComplete="off" spellCheck={false} error={errors.imapUsuario?.message} {...form.register("imapUsuario")} />
                        <Campo
                            etiqueta="Contraseña IMAP"
                            type="password"
                            autoComplete="new-password"
                            maxLength={512}
                            placeholder={editando && !pideImap ? "•••••• (se conserva)" : ""}
                            aria-required={pideImap}
                            ayuda={errors.imapContrasena ? undefined : ayudaContrasena(pideImap, "IMAP")}
                            error={errors.imapContrasena?.message}
                            {...form.register("imapContrasena")}
                        />
                        <Campo etiqueta="Carpeta" autoComplete="off" placeholder="INBOX" error={errors.imapCarpeta?.message} {...form.register("imapCarpeta")} />
                        <Campo
                            etiqueta="Carpeta de procesados (opcional)"
                            autoComplete="off"
                            ayuda="Si la indicas, cada correo ya guardado se mueve ahí; si no, solo se marca como leído."
                            error={errors.imapCarpetaProcesados?.message}
                            {...form.register("imapCarpetaProcesados")}
                        />
                    </div>
                </S>

                <S titulo="Verificación del remitente">
                    <Campo
                        etiqueta="authserv-id del servidor de correo"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="mx.isp.gt"
                        ayuda={AYUDA_AUTHSERV}
                        error={errors.authservId?.message}
                        {...form.register("authservId")}
                    />
                    {sinAuthserv ? (
                        <Aviso tono="warning" titulo="Sin authserv-id no se verifica a nadie" icono={ShieldAlert}>
                            Ningún remitente queda verificado: las respuestas de los clientes por correo entran como <strong>notas internas</strong> (no reabren ni reanudan el
                            ticket) y los tickets nuevos quedan con el contacto «sin verificar».
                        </Aviso>
                    ) : null}
                </S>

                <S titulo="Tickets nuevos" descripcion="Categoría y prioridad de los tickets que abre un correo nuevo.">
                    <div className="grid items-start gap-3 sm:grid-cols-2">
                        <CampoSelector etiqueta="Categoría por defecto" error={errors.categoriaId?.message} {...form.register("categoriaId")}>
                            <option value="">Sin categoría</option>
                            {listaCategorias.map((c) => (
                                <option key={c.id} value={String(c.id)}>
                                    {c.nombre}
                                </option>
                            ))}
                            {categoriaActual !== "" && !listaCategorias.some((c) => String(c.id) === categoriaActual) ? (
                                <option value={categoriaActual}>Categoría {categoriaActual}</option>
                            ) : null}
                        </CampoSelector>
                        <CampoSelector etiqueta="Prioridad por defecto" error={errors.prioridad?.message} {...form.register("prioridad")}>
                            {PRIORIDADES_BUZON.map((p) => (
                                <option key={p} value={p}>
                                    {PRIORIDADES[p].texto}
                                </option>
                            ))}
                        </CampoSelector>
                    </div>
                </S>
            </>
        ) : (
            <>
                <S titulo="Salida (SMTP)">
                    <Interruptor
                        etiqueta="Enviar las respuestas por correo"
                        ayuda="Sin SMTP, las respuestas de los agentes quedan en el ticket y no salen por correo."
                        {...form.register("conSmtp")}
                    />
                    {conSmtp ? (
                        <>
                            <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
                                <Campo
                                    etiqueta="Servidor SMTP"
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder="smtp.isp.gt"
                                    error={errors.smtpHost?.message}
                                    {...form.register("smtpHost")}
                                />
                                <Campo etiqueta="Puerto SMTP" inputMode="numeric" autoComplete="off" error={errors.smtpPuerto?.message} {...form.register("smtpPuerto")} />
                                <CampoSelector etiqueta="Cifrado SMTP" error={errors.smtpTls?.message} {...registroTls("smtp")}>
                                    <option value="starttls">{NOMBRES_TLS.starttls} (587)</option>
                                    <option value="tls">{NOMBRES_TLS.tls} (465)</option>
                                </CampoSelector>
                            </div>
                            <div className="grid items-start gap-3 sm:grid-cols-2">
                                <Campo
                                    etiqueta="Usuario SMTP"
                                    autoComplete="off"
                                    spellCheck={false}
                                    ayuda="Vacío = el servidor no pide autenticación."
                                    error={errors.smtpUsuario?.message}
                                    {...form.register("smtpUsuario")}
                                />
                                <Campo
                                    etiqueta="Contraseña SMTP"
                                    type="password"
                                    autoComplete="new-password"
                                    maxLength={512}
                                    placeholder={editando && !pideSmtp && (v.smtpUsuario ?? "").trim() !== "" ? "•••••• (se conserva)" : ""}
                                    aria-required={pideSmtp}
                                    ayuda={
                                        errors.smtpContrasena
                                            ? undefined
                                            : (v.smtpUsuario ?? "").trim() === ""
                                              ? "Sin usuario no se usa contraseña."
                                              : ayudaContrasena(pideSmtp, "SMTP")
                                    }
                                    error={errors.smtpContrasena?.message}
                                    {...form.register("smtpContrasena")}
                                />
                            </div>
                        </>
                    ) : null}
                </S>
            </>
        );

    const pasoLaPrueba = prueba !== null && [prueba.imap, prueba.smtp].every((x) => !x || x.ok);
    if (!editando) {
        const indice = PASOS_NUEVO.findIndex((p) => p.id === paso);
        const previo = PASOS_NUEVO[indice - 1];
        const smtp = conSmtp
            ? `${(v.smtpHost ?? "").trim().toLowerCase()}:${v.smtpPuerto ?? ""} · ${NOMBRES_TLS[v.smtpTls ?? "starttls"]}`
            : "Sin salida: las respuestas no se envían por correo";
        const siguiente = async () => {
            const campos = paso === "recibir" ? CAMPOS_RECIBIR : CAMPOS_ENVIAR;
            if (await form.trigger([...campos])) setPaso(paso === "recibir" ? "enviar" : "probar");
        };
        return (
            <AsistentePasos
                titulo="Nuevo buzón"
                descripcion="Nace inactivo: pruébalo y actívalo cuando esté listo."
                etiquetaPasos="Pasos para agregar el buzón"
                pasos={PASOS_NUEVO}
                actual={paso}
                {...(creado ? {} : { alElegir: setPaso })}
                resumen={[(v.correo ?? "").trim(), (v.imapHost ?? "").trim().toLowerCase(), conSmtp ? "Con SMTP" : "Sin SMTP", creado ? "Creado" : null]}
                sucio={form.formState.isDirty && !creado}
                navegar={router.push}
                data-testid="formulario-buzon"
                alEnviar={(e) => {
                    e.preventDefault();
                    if (creado) return;
                    if (paso !== "probar") void siguiente();
                    else
                        void form.handleSubmit(guardar, (errores) => {
                            const conError = pasoConError(errores);
                            if (conError) setPaso(conError);
                        })(e);
                }}
                error={avisoError}
                botones={(salir) =>
                    creado && (!puedeProbar || (pasoLaPrueba && !puedeActivar)) ? (
                        <Boton onClick={() => router.replace(RUTA_LISTA)}>Terminar</Boton>
                    ) : creado ? (
                        <>
                            <Boton variante="contorno" onClick={() => router.replace(RUTA_LISTA)}>
                                {prueba?.imap.ok ? "Terminar sin activar" : "Terminar"}
                            </Boton>
                            {pasoLaPrueba ? (
                                <Boton onClick={() => void activar(creado)} disabled={activando}>
                                    <Power aria-hidden />
                                    {activando ? "Activando…" : "Activar"}
                                </Boton>
                            ) : (
                                <Boton variante="secundario" disabled={probando} onClick={() => void probar(creado)}>
                                    <Plug aria-hidden />
                                    {probando ? "Probando… (hasta 20 s)" : "Probar otra vez"}
                                </Boton>
                            )}
                        </>
                    ) : (
                        <>
                            <Boton variante="contorno" onClick={() => (previo ? setPaso(previo.id) : salir(RUTA_LISTA))}>
                                <ArrowLeft aria-hidden />
                                {previo ? "Anterior" : "Cancelar"}
                            </Boton>
                            {paso === "probar" ? (
                                <Boton type="submit" disabled={isSubmitting}>
                                    <Plug aria-hidden />
                                    {puedeProbar ? (isSubmitting ? "Creando y probando…" : "Crear y probar") : isSubmitting ? "Creando…" : "Crear"}
                                </Boton>
                            ) : (
                                <Boton type="submit">
                                    Siguiente
                                    <ArrowRight aria-hidden />
                                </Boton>
                            )}
                        </>
                    )
                }
            >
                {paso === "probar" ? (
                    <div className="grid gap-3">
                        <p className="text-sm text-muted-foreground">
                            {creado
                                ? "El buzón quedó creado e inactivo."
                                : puedeProbar
                                  ? "Al crearlo, Iris prueba la conexión: entra al IMAP y, si hay salida, al SMTP. Nace inactivo."
                                  : "Nace inactivo."}
                        </p>
                        <ResumenPares
                            etiqueta="Resumen del buzón"
                            pares={[
                                { etiqueta: "Dirección", valor: (v.correo ?? "").trim() },
                                { etiqueta: "Entrada (IMAP)", valor: `${(v.imapHost ?? "").trim().toLowerCase()}:${v.imapPuerto ?? ""} · ${NOMBRES_TLS[v.imapTls ?? "tls"]}` },
                                { etiqueta: "Salida (SMTP)", valor: smtp },
                                { etiqueta: "Verifica remitentes", valor: sinAuthserv ? "No (sin authserv-id)" : "Sí" },
                            ]}
                        />
                        {creado && !prueba && !error ? (
                            <p className="text-sm text-muted-foreground" role="status">
                                Probando… (hasta 20 s)
                            </p>
                        ) : null}
                        {prueba ? <ResultadoDePrueba prueba={prueba} /> : null}
                        {!puedeProbar ? (
                            <p className="text-sm text-muted-foreground" data-slot="nota-permiso">
                                Probarlo pide el permiso de editar buzones y activarlo, el de activar buzones: pídeselo a un administrador.
                            </p>
                        ) : creado && pasoLaPrueba && !puedeActivar ? (
                            <p className="text-sm text-muted-foreground" data-slot="nota-permiso">
                                La prueba salió bien. Activarlo pide el permiso de activar buzones: pídeselo a un administrador.
                            </p>
                        ) : null}
                        {creado && prueba && !prueba.imap.ok ? (
                            <p className="text-sm text-muted-foreground">Corrige los datos en «Editar» desde la lista de buzones y vuelve a probar.</p>
                        ) : null}
                    </div>
                ) : (
                    partes(paso)
                )}
            </AsistentePasos>
        );
    }

    return (
        <FormularioPagina
            titulo={`Editar ${antes.nombre}`}
            descripcion={antes.correo}
            data-testid="formulario-buzon"
            tarjetaUnica
            alEnviar={form.handleSubmit(guardar)}
            navegar={router.push}
            volverA={RUTA_LISTA}
            sucio={form.formState.isDirty}
            barra={{
                textoGuardar: "Guardar cambios",
                enviando: isSubmitting,
                ...(conflicto ? { faltan: ["la versión nueva"], motivo: "Recarga el buzón para guardar." } : {}),
            }}
            error={avisoError}
        >
            {partes("recibir")}
            {partes("enviar")}
            {editando && (pideImap || pideSmtp) ? (
                <p className="flex items-start gap-2 text-sm text-muted-foreground">
                    <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
                    La contraseña guardada no viaja a otro servidor ni a otro usuario: por eso hay que escribirla de nuevo.
                </p>
            ) : null}
        </FormularioPagina>
    );
}
