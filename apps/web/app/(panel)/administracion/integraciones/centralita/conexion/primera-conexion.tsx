"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, Boton, Campo, CampoSecreto, Casilla, Desplegable, liberarProteccion, ResumenPares, type PasoAsistente } from "@iris/ui";
import { ArrowLeft, ArrowRight, Power, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { AsistentePasos } from "@/componentes/asistente-pasos";
import { nuevaClaveIdempotencia } from "@/lib/api/cliente";
import { mensajeDeError } from "@/lib/api/errores";
import { activarCentralita, crearCentralita, probarCentralita, probarDatosCentralita } from "@/lib/centralita/api";
import { esquemaConexion, huellaLegible, valoresConexion, type ValoresConexion } from "@/lib/centralita/presentacion";
import { RUTA_CENTRALITA } from "@/lib/centralita/secuencia";
import type { Centralita, PruebaCentralita } from "@/lib/centralita/tipos";
import { erroresACampos } from "@/lib/formularios";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { ResultadoPrueba } from "../centralita";

/** La prueba vale para estos mismos datos: cambiar uno obliga a probar otra vez. */
export function clavePrueba(v: Pick<ValoresConexion, "host" | "puerto" | "usuario" | "secreto" | "cambiarSecreto">): string {
    return [v.host.trim().toLowerCase(), v.puerto, v.usuario.trim(), v.cambiarSecreto ? v.secreto : ""].join("|");
}

/** Lo que hace en la Issabel quien la administra: el usuario AMI de solo lectura y el AMI cifrado. */
export function GuiaIssabel() {
    return (
        <Desplegable titulo="Para quien administra la centralita">
            <div className="mt-2 grid gap-2 text-sm text-muted-foreground">
                <p>
                    En <span className="font-mono">/etc/asterisk/manager_custom.conf</span>, un usuario solo para Iris, que entre solo desde la IP de Iris y solo pueda leer
                    llamadas:
                </p>
                <pre className="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-xs text-foreground">
                    {
                        "[iris_lectura]\nsecret = (una contraseña larga)\ndeny = 0.0.0.0/0.0.0.0\npermit = <IP de Iris>/255.255.255.255\nread = call,cdr\nwrite =\neventfilter = !Event: RTCP*"
                    }
                </pre>
                <p>
                    Y el AMI cifrado en <span className="font-mono">manager.conf</span>: <span className="font-mono">tlsenable=yes</span>,{" "}
                    <span className="font-mono">tlsbindaddr=0.0.0.0:5039</span>. Nunca abras el 5038 ni el 5039 a internet: usa una VPN. La guía completa está en «Centralita
                    Issabel» de los manuales de instalación.
                </p>
            </div>
        </Desplegable>
    );
}

type PasoConexion = "datos" | "probar" | "huella" | "encender";

export const PASOS_CONEXION: readonly PasoAsistente<PasoConexion>[] = [
    { id: "datos", titulo: "Conectar" },
    { id: "probar", titulo: "Probar" },
    { id: "huella", titulo: "Confirmar huella" },
    { id: "encender", titulo: "Encender" },
];

/**
 * La primera conexión de la centralita, por pasos (fase 3 del rediseño, informe §B.1): 1 los datos
 * de la Issabel y el usuario AMI, 2 la prueba (TLS, entrar y solo lectura), 3 comparar la huella del
 * certificado y 4 el resumen con «Guardar y encender». Cambiar un dato ya probado obliga a probar
 * otra vez (la prueba vigente es la de esos mismos datos).
 */
export function PrimeraConexion() {
    const router = useRouter();
    const clave = useClaveIdempotencia();
    const form = useForm<ValoresConexion>({
        resolver: zodResolver(esquemaConexion),
        defaultValues: valoresConexion(null),
    });
    const valores = useWatch({ control: form.control });
    const [paso, setPaso] = useState<PasoConexion>("datos");
    const [prueba, setPrueba] = useState<{
        clave: string;
        resultado: PruebaCentralita;
    } | null>(null);
    const [huellaOk, setHuellaOk] = useState(false);
    const [probando, setProbando] = useState(false);
    const [error, setError] = useState<unknown>(null);
    const errores = form.formState.errors;
    const v = {
        host: valores.host ?? "",
        puerto: valores.puerto ?? 5039,
        usuario: valores.usuario ?? "",
        secreto: valores.secreto ?? "",
        cambiarSecreto: true,
    };
    const vigente = prueba !== null && prueba.clave === clavePrueba(v) ? prueba.resultado : null;
    const probada = vigente?.estado === "ok" && !!vigente.huella;
    const confirmada = probada && huellaOk;

    async function siguienteDatos() {
        if (await form.trigger(["nombre", "host", "usuario", "secreto"])) setPaso("probar");
    }

    async function probar() {
        setProbando(true);
        setError(null);
        setHuellaOk(false);
        try {
            const r = await probarDatosCentralita({
                host: v.host.trim(),
                puerto: v.puerto,
                usuario: v.usuario.trim(),
                secreto: v.secreto,
            });
            setPrueba({ clave: clavePrueba(v), resultado: r });
        } catch (e) {
            if (erroresACampos(e, ["host", "puerto", "usuario", "secreto"], form.setError)) setPaso("datos");
            else setError(e);
        } finally {
            setProbando(false);
        }
    }

    const guardar = form.handleSubmit(async (d) => {
        if (!vigente?.huella || !confirmada) return;
        setError(null);
        let guardada: Centralita;
        try {
            guardada = await crearCentralita(
                {
                    nombre: d.nombre.trim(),
                    host: d.host.trim(),
                    puerto: d.puerto,
                    usuario: d.usuario.trim(),
                    huellaTls: vigente.huella,
                    secreto: d.secreto,
                },
                clave.actual(),
            );
            clave.renovar();
        } catch (e) {
            clave.trasError(e);
            if (erroresACampos(e, ["nombre", "host", "puerto", "usuario", "secreto"], form.setError)) setPaso("datos");
            else setError(e);
            return;
        }
        // Ya quedó guardada: desde aquí nunca se vuelve a crear. Se prueba (con su huella) y se
        // enciende; si eso falla, se va a la centralita con el error a la vista (ahí se prueba otra vez).
        let encendida = guardada.activa;
        let fallo: unknown = null;
        let sinProbar = false;
        if (!encendida) {
            try {
                const p = await probarCentralita(guardada.id);
                if (p.estado === "ok" && p.centralita) {
                    await activarCentralita(guardada.id, p.centralita.version, nuevaClaveIdempotencia());
                    encendida = true;
                } else {
                    sinProbar = true;
                }
            } catch (e) {
                fallo = e;
            }
        }
        if (fallo) {
            avisar({ tono: "error", titulo: "Centralita guardada, pero no se pudo encender", descripcion: `${mensajeDeError(fallo).titulo}. Pruébala otra vez desde aquí.` });
        } else if (sinProbar) {
            // La prueba sobre la guardada no salió bien: queda apagada y no es un éxito.
            avisar({ tono: "warning", titulo: "Guardada, falta probarla", descripcion: "La prueba no salió bien, así que sigue apagada. Pruébala otra vez desde aquí." });
        } else {
            avisar({ titulo: encendida ? "Centralita guardada y encendida" : "Centralita guardada" });
        }
        await liberarProteccion();
        router.replace(RUTA_CENTRALITA);
    });

    const indice = PASOS_CONEXION.findIndex((p) => p.id === paso);
    const previo = PASOS_CONEXION[indice - 1];
    const puedeSeguir = paso === "datos" || (paso === "probar" && probada) || (paso === "huella" && confirmada);

    return (
        <AsistentePasos
            titulo="Conectar la centralita"
            descripcion="Iris solo escucha la centralita: no marca, no graba y no cambia nada en ella."
            etiquetaPasos="Pasos para conectar la centralita"
            pasos={PASOS_CONEXION}
            actual={paso}
            alElegir={setPaso}
            resumen={[valores.nombre?.trim(), v.host.trim(), v.usuario.trim(), probada ? "Probada" : null, confirmada ? "Huella confirmada" : null]}
            sucio={form.formState.isDirty}
            navegar={router.push}
            alEnviar={(e) => {
                e.preventDefault();
                if (paso === "datos") void siguienteDatos();
                else if (paso === "probar" && probada) setPaso("huella");
                else if (paso === "huella" && confirmada) setPaso("encender");
                else if (paso === "encender") void guardar(e);
            }}
            error={
                error ? (
                    <Aviso tono="error" titulo="No se pudo" data-slot="error-guardar">
                        {mensajeDeError(error).titulo}
                    </Aviso>
                ) : null
            }
            botones={(salir) => (
                <>
                    <Boton variante="contorno" onClick={() => (previo ? setPaso(previo.id) : salir(RUTA_CENTRALITA))}>
                        <ArrowLeft aria-hidden />
                        {previo ? "Anterior" : "Cancelar"}
                    </Boton>
                    {paso === "encender" ? (
                        <Boton type="submit" disabled={form.formState.isSubmitting || !confirmada}>
                            <Power aria-hidden />
                            {form.formState.isSubmitting ? "Encendiendo…" : "Guardar y encender"}
                        </Boton>
                    ) : (
                        <Boton type="submit" disabled={!puedeSeguir}>
                            Siguiente
                            <ArrowRight aria-hidden />
                        </Boton>
                    )}
                </>
            )}
        >
            {paso === "datos" ? (
                <>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Campo etiqueta="Nombre" ayuda="Para reconocerla en Iris." error={errores.nombre?.message} {...form.register("nombre")} />
                        <Campo
                            etiqueta="Dirección"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="10.20.0.5"
                            ayuda="IP o nombre dentro de tu red o VPN."
                            error={errores.host?.message}
                            {...form.register("host")}
                        />
                        <Campo
                            etiqueta="Usuario"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="iris_lectura"
                            ayuda="El usuario AMI de solo lectura."
                            error={errores.usuario?.message}
                            {...form.register("usuario")}
                        />
                        <CampoSecreto etiqueta="Contraseña" ayuda="Se guarda cifrada y nadie la vuelve a ver." error={errores.secreto?.message} {...form.register("secreto")} />
                    </div>
                    <p className="text-sm text-muted-foreground">
                        Puerto <span className="font-mono">{v.puerto}</span>: el AMI cifrado (TLS). El 5038 sin cifrar no se acepta.
                    </p>
                    <GuiaIssabel />
                </>
            ) : paso === "probar" ? (
                <>
                    <p className="text-sm text-muted-foreground">Iris se conecta, entra con el usuario y comprueba que solo pueda leer. No guarda nada.</p>
                    <div>
                        <Boton variante="secundario" onClick={() => void probar()} disabled={probando}>
                            <RefreshCw aria-hidden />
                            {probando ? "Probando…" : vigente ? "Probar otra vez" : "Probar conexión"}
                        </Boton>
                    </div>
                    {vigente ? <ResultadoPrueba prueba={vigente} /> : null}
                </>
            ) : paso === "huella" ? (
                <div className="grid gap-3" data-slot="huella">
                    <p className="text-sm text-muted-foreground">Pide a quien administra la Issabel la huella de su certificado y compárala con esta.</p>
                    {/* Entera, nunca cortada: hay que compararla carácter por carácter. */}
                    <div className="grid gap-1 rounded-xl bg-relleno px-3.5 py-2.5">
                        <span className="text-xs text-muted-foreground">Huella del certificado</span>
                        <span className="font-mono text-xs font-semibold break-all">{huellaLegible(vigente?.huella)}</span>
                    </div>
                    <Casilla
                        etiqueta="Es la misma que muestra mi Issabel. Si un día cambia, Iris se detiene y me avisa."
                        checked={huellaOk}
                        onChange={(e) => setHuellaOk(e.target.checked)}
                    />
                </div>
            ) : (
                <div className="grid gap-3">
                    <p className="text-sm text-muted-foreground">
                        Al guardar, Iris la prueba otra vez con la huella confirmada y la enciende: desde ahí salen las ventanas de quién llama.
                    </p>
                    <ResumenPares
                        etiqueta="Resumen de la conexión"
                        pares={[
                            {
                                etiqueta: "Nombre",
                                valor: valores.nombre?.trim() ?? "",
                            },
                            {
                                etiqueta: "Dirección",
                                valor: `${v.host.trim()} · puerto ${v.puerto} (cifrado)`,
                            },
                            {
                                etiqueta: "Usuario AMI",
                                valor: v.usuario.trim(),
                            },
                            {
                                etiqueta: "Permisos",
                                valor: "Solo lectura, comprobado",
                            },
                        ]}
                    />
                </div>
            )}
        </AsistentePasos>
    );
}
