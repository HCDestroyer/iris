"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, Boton, Campo, CampoArea, ConfirmacionModal, Desplegable, Dialogo, DialogoContenido, DialogoPie, Esqueleto, InsigniaEstado, SeccionFormulario } from "@iris/ui";
import { KeyRound, Pencil, RadioTower, RefreshCw } from "lucide-react";
import { useForm } from "react-hook-form";
import { ErrorLectura } from "@/componentes/error-lectura";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { formatearFecha } from "@/lib/fechas";
import { erroresACampos } from "@/lib/formularios";
import { conClave, useClaveIdempotencia } from "@/lib/idempotencia";
import type { Lectura } from "@/lib/lectura";
import { esquemaRelevo, estadoRelevo, puertosFirewall, urlsDelFormulario, valoresRelevo, type ValoresRelevo } from "@/lib/telefono/administracion";
import { guardarRelevo, rotarRelevo } from "@/lib/telefono/api";
import type { RelevoTelefono } from "@iris/telefono";

/*
 * El relevo de audio del teléfono (contratos/voz.md §3.12, «El relevo de audio»; runbook
 * centralita-issabel §9.5). Es de toda la instalación: cambiarlo pide operar en todas las empresas.
 * Por aquí pasa el audio entre el navegador y la Issabel; el servidor lo aplica sin reiniciar. Lo único
 * que queda en el servidor: abrir sus puertos en el firewall.
 */

export type LecturaRelevo = Lectura<RelevoTelefono>;

/** La sección del relevo dentro de «Teléfono en Iris». Sus diálogos van fuera del formulario (`DialogosRelevo`). */
export function SeccionRelevo({ lectura, alEditar, alRotar }: { lectura: LecturaRelevo; alEditar: () => void; alRotar: () => void }) {
    return (
        <SeccionFormulario
            titulo="Relevo de audio"
            descripcion="Por aquí pasa el audio entre el navegador y la Issabel. Es de todo el servidor de Iris: lo comparten todas las empresas."
        >
            {lectura.estado === "cargando" ? (
                <Esqueleto className="h-24" />
            ) : lectura.estado === "error" ? (
                <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="el relevo de audio" />
            ) : (
                <ContenidoRelevo relevo={lectura.datos} alEditar={alEditar} alRotar={alRotar} alRevisar={() => void lectura.refrescar({ silencioso: true })} />
            )}
        </SeccionFormulario>
    );
}

function ContenidoRelevo({ relevo: r, alEditar, alRotar, alRevisar }: { relevo: RelevoTelefono; alEditar: () => void; alRotar: () => void; alRevisar: () => void }) {
    const e = estadoRelevo(r);
    return (
        <div className="grid gap-3" data-slot="relevo-telefono" data-estado={r.servidor.estado}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <RadioTower aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span data-slot="estado-relevo">
                    <InsigniaEstado tono={e.tono} texto={e.texto} />
                </span>
                <Boton variante="fantasma" tamano="icono-sm" aria-label="Revisar el relevo otra vez" title="Revisar otra vez" onClick={alRevisar}>
                    <RefreshCw />
                </Boton>
            </div>
            <p className="text-sm text-muted-foreground" data-slot="detalle-relevo">
                {e.detalle}
            </p>
            <dl className="grid gap-2 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
                <dt className="text-muted-foreground">IP de relevo</dt>
                <dd className="min-w-0 font-mono break-all" data-slot="relay-ip">
                    {r.relayIp ?? "Falta"}
                </dd>
                <dt className="text-muted-foreground">Clave de las llamadas</dt>
                <dd className="min-w-0" data-slot="secreto-relevo">
                    {r.secretoGuardado ? `La genera Iris${r.secretoRotadoEn ? ` · cambiada el ${formatearFecha(r.secretoRotadoEn)}` : ""}` : "Se genera al guardar"}
                </dd>
                <dt className="text-muted-foreground">Abrir en el firewall del servidor</dt>
                <dd className="min-w-0" data-slot="puertos-relevo">
                    {puertosFirewall(r.puertos)}
                </dd>
            </dl>
            {r.secretoDelEntorno ? (
                <Aviso tono="warning" titulo="La clave vino del archivo .env" data-slot="secreto-del-entorno">
                    También está escrita en el servidor. {r.puedeEditar ? "Cámbiala con «Cambiar la clave» y" : "Pide a quien administra toda la instalación que la cambie y que"} borre IRIS_TURN_SECRETO del .env.
                </Aviso>
            ) : null}
            {r.origen === "entorno" && r.importadoEn ? (
                <p className="text-xs text-muted-foreground" data-slot="relevo-importado">
                    Se trajo del archivo .env del servidor el {formatearFecha(r.importadoEn)}. Desde ahora se cambia aquí.
                </p>
            ) : null}
            {r.puedeEditar ? (
                <div className="flex flex-wrap gap-2">
                    <Boton variante="secundario" onClick={alEditar}>
                        <Pencil />
                        {r.relayIp ? "Cambiar la IP de relevo" : "Escribir la IP de relevo"}
                    </Boton>
                    {r.secretoGuardado ? (
                        <Boton variante="fantasma" onClick={alRotar}>
                            <KeyRound />
                            Cambiar la clave
                        </Boton>
                    ) : null}
                </div>
            ) : (
                <p className="text-sm text-muted-foreground" data-slot="relevo-solo-lectura">
                    Lo cambia quien administra toda la instalación.
                </p>
            )}
        </div>
    );
}

/** La IP de relevo y, en «Avanzado», otras URLs: 2 campos, en un diálogo. */
export function DialogoRelevo({ relevo: r, alCerrar, alGuardar }: { relevo: RelevoTelefono; alCerrar: () => void; alGuardar: (r: RelevoTelefono) => void }) {
    const clave = useClaveIdempotencia();
    const form = useForm<ValoresRelevo>({ resolver: zodResolver(esquemaRelevo), defaultValues: valoresRelevo(r) });
    const errores = form.formState.errors;
    const enviar = form.handleSubmit(async (d) => {
        try {
            const nuevo = await guardarRelevo({ version: r.version, relayIp: d.relayIp.trim(), urls: urlsDelFormulario(d.urls) }, clave.actual());
            clave.renovar();
            avisar({ titulo: "Relevo guardado", descripcion: "Se aplica en el momento, sin reiniciar." });
            alGuardar(nuevo);
        } catch (e) {
            clave.trasError(e);
            if (!erroresACampos(e, ["relayIp", "urls"], form.setError)) form.setError("root", { message: e instanceof ErrorApi && e.estado === 409 ? "Alguien más cambió el relevo: cierra y vuelve a abrir." : mensajeDeError(e).titulo });
        }
    });
    return (
        <Dialogo open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido titulo="IP de relevo">
                <form id="form-relevo" noValidate onSubmit={enviar} className="grid gap-3" data-slot="dialogo-relevo">
                    <Campo
                        etiqueta="IP de relevo"
                        autoComplete="off"
                        spellCheck={false}
                        inputMode="decimal"
                        placeholder="10.20.0.9"
                        ayuda="La IP de este servidor con que la Issabel lo ve (en la VPN o en la red local)."
                        error={errores.relayIp?.message}
                        {...form.register("relayIp")}
                    />
                    <Desplegable titulo="Avanzado: URLs del relevo">
                        <div className="grid gap-2 pt-2">
                            <CampoArea
                                etiqueta="URLs del relevo"
                                rows={3}
                                spellCheck={false}
                                placeholder={(r.urlsDeFabrica ?? []).join("\n")}
                                ayuda={`Vacío: las de fábrica (${r.urlsDeFabrica?.[0] ?? "el dominio de Iris"} y por TCP). Una por línea.`}
                                error={errores.urls?.message}
                                {...form.register("urls")}
                            />
                        </div>
                    </Desplegable>
                    {errores.root?.message ? (
                        <Aviso tono="error" titulo="No se pudo guardar">
                            {errores.root.message}
                        </Aviso>
                    ) : null}
                </form>
                <DialogoPie>
                    <Boton variante="fantasma" onClick={alCerrar}>
                        Cancelar
                    </Boton>
                    <Boton type="submit" form="form-relevo" disabled={form.formState.isSubmitting}>
                        {form.formState.isSubmitting ? "Guardando…" : "Guardar"}
                    </Boton>
                </DialogoPie>
            </DialogoContenido>
        </Dialogo>
    );
}

/** Palabra que se escribe para cambiar la clave del relevo (nivel 3: afecta a toda la instalación). */
const ESCRIBIR_ROTAR = "CAMBIAR";

/**
 * «Cambiar la clave» es nivel 3 (rotar una conexión de toda la instalación): la anterior vale 20 min
 * y las llamadas más largas se cortan. Se escribe CAMBIAR; si falla, el error queda dentro del modal.
 */
export function ConfirmarRotarRelevo({ relevo: r, abierto, alCerrar, alRotar }: { relevo: RelevoTelefono; abierto: boolean; alCerrar: () => void; alRotar: (r: RelevoTelefono) => void }) {
    // El modal sigue montado al cerrarse: al abrirlo de nuevo, clave nueva.
    const clave = useClaveIdempotencia(abierto);
    return (
        <ConfirmacionModal
            open={abierto}
            onOpenChange={(a) => !a && alCerrar()}
            peligro
            icono={KeyRound}
            titulo="¿Cambiar la clave del relevo?"
            resumen={[
                { etiqueta: "Alcance", valor: "Toda la instalación (todas las empresas)" },
                { etiqueta: "Clave actual", valor: r.secretoRotadoEn ? `Desde el ${formatearFecha(r.secretoRotadoEn)?.slice(0, 10)}` : "La de la instalación" },
                { etiqueta: "La anterior vale", valor: "20 minutos más" },
            ]}
            efecto="Hazlo fuera de horario de llamadas: las que sigan después de 20 minutos se cortan y hay que volver a llamar. Hazlo si crees que alguien pudo verla."
            escribir={ESCRIBIR_ROTAR}
            confirmar="Cambiar la clave"
            textoOcupado="Cambiando…"
            ejecutar={async () => {
                const nuevo = await conClave(clave, (k) => rotarRelevo(r.version, k));
                avisar({ titulo: "Clave del relevo cambiada" });
                alRotar(nuevo);
            }}
        />
    );
}
