"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, Boton, Campo, CampoNumero, Casilla, ConfirmacionModal, Esqueleto, FormularioPagina, liberarProteccion, rutaManual, SeccionFormulario, Desplegable } from "@iris/ui";
import { Power, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { ErrorLectura } from "@/componentes/error-lectura";
import { nuevaClaveIdempotencia } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { leerCentralita } from "@/lib/centralita/api";
import { huellaLegible } from "@/lib/centralita/presentacion";
import type { Centralita } from "@/lib/centralita/tipos";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura } from "@/lib/lectura";
import { esIP, esquemaTelefono, textoAudioMotivo, textoPruebaTelefono, valoresTelefono, type ValoresTelefono } from "@/lib/telefono/administracion";
import { activarTelefono, guardarTelefonoCentralita, leerRelevo, probarTelefonoCentralita } from "@/lib/telefono/api";
import { ConfirmarRotarRelevo, DialogoRelevo, SeccionRelevo } from "@/componentes/telefono/relevo";
import type { PruebaTelefono } from "@iris/telefono";

const VOLVER = "/administracion/integraciones/centralita";
const CAMPOS = ["wssPuerto", "wssRuta", "sipDominio", "prefijoSalida", "llamadasPorUsuarioDia", "llamadasSimultaneas", "audioIp", "audioPuertoMin", "audioPuertoMax", "relevoMaxAsignaciones"] as const;

/**
 * `/administracion/integraciones/centralita/telefono` (`centralita.configurar`): el teléfono de
 * Iris (E4c, contratos/voz.md §3.12; runbook centralita-issabel §9). Iris llega a la Issabel por WSS
 * (8089) con el certificado fijado por su huella; el administrador prueba, compara la huella, pone
 * el prefijo y los límites y confirma que la Issabel tiene las restricciones de la guía (§9.3.1).
 * Aquí también va el audio: la IP de audio de la Issabel (la única a la que el relevo manda audio de la
 * empresa) y el relevo de audio de la instalación (IP de relevo y su clave; §3.12, «El relevo de
 * audio»). Todo se aplica sin reiniciar el servidor. Al guardar, Iris prueba con lo guardado y lo enciende.
 */
export function TelefonoCentralita() {
    const lectura = useLectura((signal) => leerCentralita(signal));
    if (lectura.estado === "cargando") return <Esqueleto className="h-64" />;
    if (lectura.estado === "error") return <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="la centralita" />;
    if (!lectura.datos) {
        return (
            <Aviso tono="warning" titulo="Primero conecta la centralita">
                El teléfono de Iris usa la misma Issabel que la conexión de solo lectura. Conéctala en Ajustes › Centralita Issabel.
            </Aviso>
        );
    }
    return <Formulario centralita={lectura.datos} />;
}

const clavePrueba = (v: Pick<ValoresTelefono, "wssPuerto" | "wssRuta">) => `${v.wssPuerto}|${v.wssRuta.trim()}`;

function Formulario({ centralita: c }: { centralita: Centralita }) {
    const router = useRouter();
    const clave = useClaveIdempotencia();
    const t = c.telefono;
    const form = useForm<ValoresTelefono>({ resolver: zodResolver(esquemaTelefono), defaultValues: valoresTelefono(t) });
    const valores = useWatch({ control: form.control });
    const [prueba, setPrueba] = useState<{ clave: string; resultado: PruebaTelefono } | null>(null);
    const [huellaOk, setHuellaOk] = useState(false);
    const [probando, setProbando] = useState(false);
    const [error, setError] = useState<unknown>(null);
    const [porEncender, setPorEncender] = useState<ValoresTelefono | null>(null);
    const relevo = useLectura((signal) => leerRelevo(signal));
    const [dialogoRelevo, setDialogoRelevo] = useState<"editar" | "rotar" | null>(null);
    const errores = form.formState.errors;
    const hostEsIP = esIP(c.host);
    const motivoAudio = textoAudioMotivo(t?.audioMotivo);
    const v = { wssPuerto: valores.wssPuerto ?? "8089", wssRuta: valores.wssRuta ?? "/ws" };
    const vigente = prueba !== null && prueba.clave === clavePrueba(v) ? prueba.resultado : null;
    // Sin cambiar el WSS se guarda con la huella confirmada antes; si cambió, hay que probar y confirmar.
    const mismoWss = !!t?.huellaWss && Number(v.wssPuerto) === t.wssPuerto && v.wssRuta.trim() === t.wssRuta;
    // Si el certificado cambió, la prueba trae la huella nueva: se confirma y reemplaza la guardada.
    const huellaNueva = vigente?.estado === "huella_distinta" && !!vigente.huella;
    const confirmable = vigente?.estado === "ok" || huellaNueva;
    const huella = confirmable && huellaOk ? vigente.huella : mismoWss && !huellaNueva ? (t?.huellaWss ?? null) : null;
    const confirmo = valores.confirmoRestricciones ?? false;
    const faltan = [...(huella ? [] : confirmable ? ["confirmar la huella"] : ["probar el WSS"]), ...(confirmo ? [] : ["confirmar la guía de la Issabel"])];

    async function probar() {
        if (!(await form.trigger(["wssPuerto", "wssRuta"]))) return;
        setProbando(true);
        setError(null);
        setHuellaOk(false);
        try {
            const r = await probarTelefonoCentralita(c.id, { wssPuerto: Number(v.wssPuerto), wssRuta: v.wssRuta.trim() });
            setPrueba({ clave: clavePrueba(v), resultado: r });
        } catch (e) {
            if (!erroresACampos(e, ["wssPuerto", "wssRuta"], form.setError)) setError(e);
        } finally {
            setProbando(false);
        }
    }

    /** Guarda y, si estaba apagado y se confirmó la guía, lo prueba con lo guardado y lo enciende. */
    async function guardar(d: ValoresTelefono) {
        if (!huella) return;
        setError(null);
        try {
            const guardada = await guardarTelefonoCentralita(
                c.id,
                {
                    version: c.version,
                    wssPuerto: Number(d.wssPuerto),
                    wssRuta: d.wssRuta.trim(),
                    huellaWss: huella,
                    ...(d.sipDominio.trim() ? { sipDominio: d.sipDominio.trim().toLowerCase() } : {}),
                    prefijoSalida: d.prefijoSalida.trim(),
                    llamadasPorUsuarioDia: Number(d.llamadasPorUsuarioDia),
                    llamadasSimultaneas: Number(d.llamadasSimultaneas),
                    ...(d.confirmoRestricciones ? { confirmoRestricciones: true } : {}),
                    audioIp: d.audioIp.trim(),
                    audioPuertoMin: Number(d.audioPuertoMin),
                    audioPuertoMax: Number(d.audioPuertoMax),
                    relevoMaxAsignaciones: Number(d.relevoMaxAsignaciones),
                },
                clave.actual(),
            );
            clave.renovar();
            // Probar lo guardado y encender: un paso menos para quien configura.
            let titulo = "Teléfono guardado";
            let detalle: string | undefined;
            if (!guardada.telefono?.activo && d.confirmoRestricciones) {
                const p = await probarTelefonoCentralita(c.id);
                if (p.estado === "ok" && p.centralita) {
                    try {
                        await activarTelefono(c.id, p.centralita.version, nuevaClaveIdempotencia());
                        titulo = "Teléfono guardado y encendido";
                    } catch (e) {
                        detalle = mensajeDeError(e).titulo;
                    }
                } else {
                    detalle = textoPruebaTelefono(p).titulo;
                }
            }
            avisar({ titulo, ...(detalle ? { tono: "warning" as const, descripcion: `No se encendió: ${detalle}` } : {}) });
            await liberarProteccion();
            router.replace(VOLVER);
        } catch (e) {
            clave.trasError(e);
            if (!erroresACampos(e, [...CAMPOS], form.setError)) setError(e);
        }
    }

    return (
        <FormularioPagina
            titulo="Teléfono en Iris"
            descripcion="Contestar y llamar desde el panel con la extensión de cada persona. Iris hace de puente: la Issabel no se abre a internet."
            alEnviar={form.handleSubmit(async (d) => {
                if (!huella) return;
                // Encenderlo deja contestar y llamar a la calle desde el panel: nivel 1, con su resumen.
                if (!t?.activo && d.confirmoRestricciones) setPorEncender(d);
                else await guardar(d);
            })}
            navegar={router.push}
            volverA={VOLVER}
            sucio={form.formState.isDirty || huellaOk}
            barra={{
                enviando: form.formState.isSubmitting,
                faltan,
                ...(faltan.length === 0 && !t?.activo ? { textoGuardar: "Guardar y encender" } : {}),
                nota: faltan.length === 0 && !t?.activo ? "Al guardar, Iris lo prueba con lo guardado y lo enciende." : undefined,
            }}
            despues={
                relevo.estado === "listo" ? (
                    <>
                        {dialogoRelevo === "editar" ? (
                            <DialogoRelevo
                                relevo={relevo.datos}
                                alCerrar={() => setDialogoRelevo(null)}
                                alGuardar={(r) => {
                                    relevo.reemplazar(r);
                                    setDialogoRelevo(null);
                                    // El relevo aplica la configuración en un momento: se vuelve a mirar su estado.
                                    window.setTimeout(() => void relevo.refrescar({ silencioso: true }), 1500);
                                }}
                            />
                        ) : null}
                        <ConfirmarRotarRelevo
                            relevo={relevo.datos}
                            abierto={dialogoRelevo === "rotar"}
                            alCerrar={() => setDialogoRelevo(null)}
                            alRotar={(r) => {
                                relevo.reemplazar(r);
                                setDialogoRelevo(null);
                            }}
                        />
                    </>
                ) : null
            }
            error={
                error ? (
                    <Aviso tono="error" titulo={error instanceof ErrorApi && error.estado === 409 ? "Alguien más cambió la centralita" : "No se pudo guardar"} data-slot="error-guardar">
                        {mensajeDeError(error).titulo}
                    </Aviso>
                ) : null
            }
        >
            <SeccionFormulario titulo="WSS de la Issabel" descripcion={`Iris llega a wss://${c.host}:${v.wssPuerto}${v.wssRuta} por la VPN, con el certificado fijado por su huella.`}>
                <div className="grid gap-3 sm:grid-cols-2">
                    <CampoNumero etiqueta="Puerto" minimo={1} maximo={65535} ayuda="De fábrica 8089 (http.conf, tlsbindaddr)." error={errores.wssPuerto?.message} {...form.register("wssPuerto")} />
                    <Campo etiqueta="Ruta" autoComplete="off" spellCheck={false} ayuda="De fábrica /ws." error={errores.wssRuta?.message} {...form.register("wssRuta")} />
                </div>
                <div>
                    <Boton variante="secundario" onClick={() => void probar()} disabled={probando}>
                        <RefreshCw />
                        {probando ? "Probando…" : "Probar"}
                    </Boton>
                </div>
                {vigente ? <ResultadoPruebaTelefono prueba={vigente} /> : null}
                {confirmable && vigente?.huella ? (
                    <div className="grid gap-2 rounded-lg border border-border p-3" data-slot="huella-wss">
                        <p className="text-sm font-semibold">{huellaNueva ? "Huella nueva del certificado del WSS" : "Huella del certificado del WSS"}</p>
                        {huellaNueva && t?.huellaWss ? (
                            <p className="text-xs text-muted-foreground">
                                Guardada ahora: <span className="font-mono break-all">{huellaLegible(t.huellaWss)}</span>
                            </p>
                        ) : null}
                        <p className="font-mono text-xs break-all">{huellaLegible(vigente.huella)}</p>
                        <Casilla etiqueta={huellaNueva ? "Es la nueva huella de mi Issabel (openssl x509 -fingerprint -sha256): reemplazar la guardada" : "Es la misma que muestra mi Issabel (openssl x509 -fingerprint -sha256)."} checked={huellaOk} onChange={(e) => setHuellaOk(e.target.checked)} />
                    </div>
                ) : mismoWss ? (
                    <p className="text-sm text-muted-foreground" data-slot="huella-guardada">
                        Huella confirmada: <span className="font-mono text-xs break-all">{huellaLegible(t?.huellaWss)}</span>
                    </p>
                ) : null}
            </SeccionFormulario>
            <SeccionFormulario
                titulo="Audio de la Issabel"
                descripcion="El audio de las llamadas va del relevo de Iris a esta IP de la Issabel, y a ninguna otra. Es la que ve Iris por la VPN o la red local."
            >
                <Campo
                    etiqueta="IP de audio de la Issabel"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="decimal"
                    placeholder={hostEsIP ? c.host : "10.20.0.5"}
                    ayuda={hostEsIP ? `Casi siempre la misma de la centralita (${c.host}).` : "La IP de la Issabel (no su nombre)."}
                    error={errores.audioIp?.message}
                    {...form.register("audioIp")}
                />
                {motivoAudio ? (
                    <Aviso tono="warning" titulo={motivoAudio.titulo} data-slot="audio-motivo">
                        {motivoAudio.detalle}
                    </Aviso>
                ) : null}
                {hostEsIP && !valores.audioIp ? (
                    <div>
                        <Boton variante="fantasma" tamano="sm" onClick={() => form.setValue("audioIp", c.host, { shouldDirty: true, shouldValidate: true })}>
                            Usar {c.host}
                        </Boton>
                    </div>
                ) : null}
                <Desplegable titulo="Avanzado: puertos de audio y límite">
                    <div className="grid gap-3 pt-2 sm:grid-cols-3">
                        <CampoNumero etiqueta="Audio desde el puerto" minimo={1024} maximo={65535} ayuda="rtp.conf (rtpstart), de fábrica 10000." error={errores.audioPuertoMin?.message} {...form.register("audioPuertoMin")} />
                        <CampoNumero etiqueta="Hasta el puerto" minimo={1024} maximo={65535} ayuda="rtp.conf (rtpend), de fábrica 20000." error={errores.audioPuertoMax?.message} {...form.register("audioPuertoMax")} />
                        <CampoNumero etiqueta="Llamadas por el relevo a la vez" minimo={1} maximo={200} ayuda="En la empresa, de fábrica 40." error={errores.relevoMaxAsignaciones?.message} {...form.register("relevoMaxAsignaciones")} />
                    </div>
                </Desplegable>
            </SeccionFormulario>
            <SeccionRelevo lectura={relevo} alEditar={() => setDialogoRelevo("editar")} alRotar={() => setDialogoRelevo("rotar")} />
            <SeccionFormulario titulo="Salir a la calle">
                <div className="grid gap-3 sm:grid-cols-2">
                    <Campo
                        etiqueta="Dominio SIP"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={c.host}
                        ayuda="Vacío: la dirección de la Issabel."
                        error={errores.sipDominio?.message}
                        {...form.register("sipDominio")}
                    />
                    <Campo etiqueta="Prefijo de salida" inputMode="numeric" autoComplete="off" placeholder="9" ayuda="Lo que marca la Issabel antes de los 8 números (p. ej. 9)." error={errores.prefijoSalida?.message} {...form.register("prefijoSalida")} />
                    <CampoNumero etiqueta="Llamadas a la calle por persona al día" minimo={1} maximo={300} error={errores.llamadasPorUsuarioDia?.message} {...form.register("llamadasPorUsuarioDia")} />
                    <CampoNumero etiqueta="Llamadas a la vez en la empresa" minimo={1} maximo={100} error={errores.llamadasSimultaneas?.message} {...form.register("llamadasSimultaneas")} />
                </div>
                <p className="text-sm text-muted-foreground">Solo números de Guatemala (8 dígitos que empiezan por 2 a 7) y extensiones del equipo. Nunca internacionales ni números especiales.</p>
            </SeccionFormulario>
            <SeccionFormulario titulo="Antes de encender" descripcion="Iris no ve lo que pasa dentro del audio ni dentro de la Issabel. Por eso la Issabel tiene que tener esto (runbook de la centralita, §9.3.1):">
                <ol className="grid list-decimal gap-1.5 pl-5 text-sm" data-slot="restricciones">
                    <li>
                        Un <b>contexto propio</b> (<span className="font-mono">from-iris</span>) para las extensiones del teléfono de Iris, que solo sale a Guatemala (prefijo + 8 números que empiezan por 2 a 7) y a
                        números internos de 2 a 6 cifras. En cada extensión, <span className="font-mono">Context = from-iris</span>.
                    </li>
                    <li>
                        <span className="font-mono">TRANSFER_CONTEXT=from-iris</span>: una transferencia solo llega a lo que permite ese contexto.
                    </li>
                    <li>
                        <b>Sin transferencias por teclado</b>: «Asterisk Dial Options» y «Asterisk Outbound Trunk Dial Options» sin <span className="font-mono">T</span> ni <span className="font-mono">t</span>.
                    </li>
                    <li>
                        <b>Sin desvíos</b>: la opción <span className="font-mono">i</span> de Dial.
                    </li>
                    <li>
                        <b>Ruta de salida sin internacionales ni números especiales</b>: solo <span className="font-mono">9|[2-7]XXXXXXX</span>. Nada de <span className="font-mono">00.</span>,{" "}
                        <span className="font-mono">+.</span>, <span className="font-mono">1XXX</span> ni <span className="font-mono">_X.</span>
                    </li>
                </ol>
                <Desplegable titulo="Cómo comprobarlo desde la consola de la Issabel">
                    <pre data-desborde-permitido className="mt-2 overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs text-foreground">
                        {'asterisk -rx "dialplan show 0019005551234@from-iris"   # sin coincidencia\nasterisk -rx "dialplan show 955551234@from-iris"       # sale por from-internal\nasterisk -rx "pjsip show endpoint 201" | grep context  # from-iris\nasterisk -rx "database show" | grep -i dial_options     # sin T ni t'}
                    </pre>
                </Desplegable>
                <Casilla etiqueta="Confirmo que la Issabel está configurada como dice la guía" checked={confirmo} onChange={(e) => form.setValue("confirmoRestricciones", e.target.checked, { shouldDirty: true })} />
                {!confirmo && t?.activo ? <p className="text-sm text-warning">Sin esta confirmación el teléfono se apaga al guardar.</p> : null}
            </SeccionFormulario>
            <SeccionFormulario titulo="Qué configurar en Issabel (una vez)" descripcion="En este orden; cada paso se comprueba antes de seguir (runbook de la centralita, §9.0).">
                <ol className="grid gap-3 text-sm" data-slot="preparar-issabel">
                    <li className="grid gap-1.5" data-slot="paso-wss">
                        <span>
                            <b>1.</b> Encender WSS en el 8089 (solo lo usa Iris; puede ser el mismo certificado del AMI):
                        </span>
                        <pre data-desborde-permitido className="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs">
                            {"; /etc/asterisk/http_custom.conf\ntlsenable=yes\ntlsbindaddr=0.0.0.0:8089\ntlscertfile=/etc/asterisk/keys/ami.crt\ntlsprivatekey=/etc/asterisk/keys/ami.key"}
                        </pre>
                    </li>
                    <li className="grid gap-1.5" data-slot="paso-reinicio">
                        <span>
                            <b>2.</b> Transporte WSS de PJSIP, WebSocket apagado en <span className="font-mono">chan_sip</span> y <b>reinicio completo de Asterisk</b> (fuera de horario: corta las llamadas). Recargar no
                            basta, y nunca <span className="font-mono">module load</span> con Asterisk encendido:
                        </span>
                        <pre data-desborde-permitido className="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs">
                            {
                                '; /etc/asterisk/pjsip_custom.conf\n[transport-wss]\ntype=transport\nprotocol=wss\nbind=0.0.0.0\n\necho "websocket_enabled=no" >> /etc/asterisk/sip_general_custom.conf\nasterisk -rx "core restart when convenient"\nasterisk -rx "module show like websocket"   # res_pjsip_transport_websocket: Running'
                            }
                        </pre>
                    </li>
                    <li className="grid gap-1.5" data-slot="paso-extension">
                        <span>
                            <b>3.</b> Cada persona que conteste en Iris: una extensión <b>PJSIP</b> propia en <b>PBX › Extensiones</b>, con <b>Context = from-iris</b>. Después, en{" "}
                            <span className="font-mono break-all">/etc/asterisk/pjsip_custom_post.conf</span>, sus <b>dos bloques</b> (con su número en lugar de 201):
                        </span>
                        <pre data-desborde-permitido className="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs">
                            {
                                "[201](+type=endpoint)\nwebrtc=yes\nallow=!all,opus,ulaw\ndirect_media=no\nrewrite_contact=yes\nforce_rport=yes\nrtp_symmetric=yes\ncontext=from-iris\n\n[201](+type=aor)\nmax_contacts=1\nremove_existing=yes"
                            }
                        </pre>
                        <span>
                            Siempre con <span className="font-mono">(+type=endpoint)</span> y <span className="font-mono">(+type=aor)</span>, nunca <span className="font-mono">(+)</span> a secas: una opción en el bloque
                            equivocado hace que Asterisk descarte la extensión entera.
                        </span>
                        <span data-slot="paso-dtls">
                            Certificado DTLS: si <span className="font-mono">grep -rn dtls_cert_file /etc/asterisk/pjsip*.conf</span> muestra uno para la extensión, <b>no agregues</b>{" "}
                            <span className="font-mono">dtls_auto_generate_cert</span> (las dos juntas también la descartan). Solo si no tiene, agrega{" "}
                            <span className="font-mono">dtls_auto_generate_cert=yes</span> al bloque <span className="font-mono">(+type=endpoint)</span>.
                        </span>
                    </li>
                    <li>
                        <b>4.</b> Firewall: abrir <b>TCP 8089</b> y el audio <b>UDP 10000–20000</b> <b>solo a la IP de Iris</b>. Nada a internet: los celulares entran por Iris.
                    </li>
                    <li className="grid gap-1.5" data-slot="paso-comprobar">
                        <span>
                            <b>5.</b> Recargar y comprobar cada extensión:
                        </span>
                        <pre data-desborde-permitido className="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs">
                            {
                                'asterisk -rx "pjsip reload"\ngrep -n -B3 "Could not create an object of type \'endpoint\'" /var/log/asterisk/full | tail\nasterisk -rx "pjsip show endpoint 201" | grep -E "webrtc|media_use_received_transport|media_encryption|context"\n#   webrtc: yes · media_use_received_transport: true · media_encryption: dtls · context: from-iris'
                            }
                        </pre>
                    </li>
                </ol>
                <p className="text-sm">
                    Paso a paso, la red del relevo de audio y qué hacer si algo falla:{" "}
                    <Link href={rutaManual("administracion/centralita")} prefetch={false} className="font-medium text-primary underline underline-offset-2" data-slot="enlace-manual-issabel">
                        manual de la centralita
                    </Link>
                    .
                </p>
            </SeccionFormulario>
            <ConfirmacionModal
                open={porEncender !== null}
                onOpenChange={(a) => !a && setPorEncender(null)}
                icono={Power}
                titulo="¿Guardar y encender el teléfono de Iris?"
                resumen={
                    porEncender
                        ? [
                              { etiqueta: "Iris llega a", valor: <span className="font-mono break-all">{`wss://${c.host}:${porEncender.wssPuerto}${porEncender.wssRuta.trim()}`}</span> },
                              { etiqueta: "Prefijo de salida", valor: porEncender.prefijoSalida.trim() || "Sin prefijo" },
                              { etiqueta: "Límites", valor: `${porEncender.llamadasPorUsuarioDia} por persona al día · ${porEncender.llamadasSimultaneas} a la vez` },
                          ]
                        : []
                }
                efecto="Iris lo prueba con lo guardado y, si todo está en orden, las personas con extensión «En Iris» contestan y llaman a la calle desde el panel."
                confirmar="Guardar y encender"
                textoOcupado="Guardando…"
                ejecutar={() => (porEncender ? guardar(porEncender) : undefined)}
            />
        </FormularioPagina>
    );
}

export function ResultadoPruebaTelefono({ prueba }: { prueba: Pick<PruebaTelefono, "estado"> }) {
    const r = textoPruebaTelefono(prueba);
    return (
        <Aviso tono={r.tono === "success" ? "success" : "error"} titulo={r.titulo} data-slot="resultado-prueba-telefono" data-estado={prueba.estado}>
            {r.detalle}
        </Aviso>
    );
}
