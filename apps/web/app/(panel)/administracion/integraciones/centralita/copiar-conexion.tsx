"use client";

import { avisar, Aviso, Boton, CampoSelector, Dialogo, DialogoContenido, DialogoPie } from "@iris/ui";
import { useState } from "react";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { copiarCentralita } from "@/lib/centralita/api";
import { etiquetaOrigenCopia, type OrigenCopia } from "@/lib/centralita/presentacion";
import { useClaveIdempotencia } from "@/lib/idempotencia";

/**
 * «Copiar la conexión de otra empresa»: varias empresas pueden usar la misma Issabel y cada una tiene su
 * centralita. Se elige la empresa de origen (una en la que la persona también opera) y el servidor crea
 * la centralita de la empresa activa con el mismo host, puerto, usuario y huella. La contraseña del AMI
 * se copia dentro del servidor: no viaja al navegador ni se muestra. Queda apagada, como cualquier alta.
 */
export function CopiarConexion({ empresa, origenes, alCerrar, alCopiar }: { empresa: string | null; origenes: readonly OrigenCopia[]; alCerrar: () => void; alCopiar: () => void }) {
    const [elegida, setElegida] = useState(origenes.length === 1 ? String(origenes[0]?.empresaId) : "");
    const [error, setError] = useState<unknown>(null);
    const [enviando, setEnviando] = useState(false);
    const clave = useClaveIdempotencia();
    const origen = origenes.find((o) => String(o.empresaId) === elegida);
    return (
        <Dialogo open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido
                titulo={empresa ? `Copiar la conexión a ${empresa}` : "Copiar la conexión"}
                descripcion="Varias empresas pueden usar la misma Issabel. La contraseña del AMI se copia en el servidor: no pasa por tu navegador ni se muestra."
            >
                <div className="grid gap-3">
                    <CampoSelector
                        etiqueta="Copiar de la empresa"
                        value={elegida}
                        onChange={(e) => {
                            setElegida(e.target.value);
                            setError(null);
                        }}
                    >
                        <option value="">Elegir…</option>
                        {origenes.map((o) => (
                            <option key={o.empresaId} value={String(o.empresaId)}>
                                {etiquetaOrigenCopia(o)}
                            </option>
                        ))}
                    </CampoSelector>
                    {origen ? (
                        <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 text-sm" data-slot="origen-copia">
                            <dt className="text-muted-foreground">Dirección</dt>
                            <dd className="font-mono text-[0.8125rem] break-all">
                                {origen.host} · puerto {origen.puerto} (cifrado)
                            </dd>
                            <dt className="text-muted-foreground">Usuario AMI</dt>
                            <dd className="font-mono text-[0.8125rem] break-all">{origen.usuario}</dd>
                            <dt className="text-muted-foreground">Contraseña</dt>
                            <dd>Se copia en el servidor</dd>
                        </dl>
                    ) : null}
                    <Aviso tono="info" titulo="Queda apagada">
                        {empresa ?? "La empresa"} tendrá su propia centralita: pruébala y enciéndela, y asigna sus extensiones. La de {origen?.empresaNombre ?? "la otra empresa"} no cambia.
                    </Aviso>
                    {error ? (
                        <Aviso tono="error" titulo={error instanceof ErrorApi && error.estado === 409 ? "Ya tiene centralita" : "No se pudo copiar"}>
                            {mensajeDeError(error).titulo}
                        </Aviso>
                    ) : null}
                </div>
                <DialogoPie>
                    <Boton variante="fantasma" onClick={alCerrar}>
                        Cancelar
                    </Boton>
                    <Boton
                        disabled={!origen || enviando}
                        onClick={async () => {
                            if (!origen) return;
                            setEnviando(true);
                            setError(null);
                            try {
                                await copiarCentralita(origen.empresaId, clave.actual());
                                clave.renovar();
                                avisar({ titulo: `Centralita creada con la conexión de ${origen.empresaNombre}`, descripcion: "Pruébala y enciéndela." });
                                alCopiar();
                            } catch (e) {
                                clave.trasError(e);
                                setError(e);
                            } finally {
                                setEnviando(false);
                            }
                        }}
                    >
                        Copiar y crear
                    </Boton>
                </DialogoPie>
            </DialogoContenido>
        </Dialogo>
    );
}
