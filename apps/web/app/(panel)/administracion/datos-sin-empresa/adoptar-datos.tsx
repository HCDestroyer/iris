"use client";

import type { Schema } from "@iris/contratos";
import {
    Boton,
    CampoSelector,
    ConfirmacionModal,
    EstadoVacio,
    Tarjeta,
    TarjetaContenido,
    TarjetaDescripcion,
    TarjetaEncabezado,
    TarjetaTitulo,
} from "@iris/ui";
import { Building2, CircleCheck, DatabaseZap } from "lucide-react";
import { useRef, useState } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { api, claveTrasError, nuevaClaveIdempotencia, resolver } from "@/lib/api/cliente";
import { useSesion } from "@/lib/sesion";

/** Palabra que se escribe para asignar los datos (nivel 3: toca a la empresa entera, sin reverso). */
const ESCRIBIR_ASIGNAR = "ASIGNAR";

/**
 * Pantalla mínima de adopción (i1.md, «Transición sin conector → con conector»): asigna a una
 * empresa los datos operativos guardados con `empresa_id` null. Solo admin global.
 */
export function AdoptarDatos() {
    const { yo, empresas, refrescarSesion } = useSesion();
    const [empresaId, setEmpresaId] = useState<string>("");
    const [confirmar, setConfirmar] = useState(false);
    const [resultado, setResultado] = useState<Schema<"DatosAdoptados"> | null>(null);
    const clave = useRef(nuevaClaveIdempotencia());
    const elegida = empresas.find((e) => String(e.id) === empresaId);

    /** Si falla, el error queda dentro del modal (con la misma clave si no hubo respuesta). */
    async function adoptar() {
        if (!elegida) {
            return;
        }
        try {
            const datos = await resolver(
                api().POST("/api/v1/empresas/{id}/adoptar-sin-empresa", {
                    params: { path: { id: elegida.id }, header: { "Idempotency-Key": clave.current } },
                }),
            );
            clave.current = nuevaClaveIdempotencia();
            setResultado(datos);
            setConfirmar(false);
            refrescarSesion();
        } catch (e) {
            clave.current = claveTrasError(e, clave.current);
            throw e;
        }
    }

    const encabezado = (
        <EncabezadoPagina
            titulo="Datos sin empresa"
            descripcion="Lo guardado antes de conectar Argos no tiene empresa y nadie lo ve. Asígnalo a la empresa a la que pertenece."
        />
    );

    if (resultado) {
        const nombre = empresas.find((e) => e.id === resultado.empresaId)?.nombre ?? `Empresa ${resultado.empresaId}`;
        return (
            <>
                {encabezado}
                <Tarjeta>
                    <TarjetaEncabezado>
                        <TarjetaTitulo>
                            <span className="inline-flex items-center gap-2">
                                <CircleCheck aria-hidden className="size-5 text-success" />
                                Datos asignados a {nombre}
                            </span>
                        </TarjetaTitulo>
                        <TarjetaDescripcion>
                            {resultado.total === 1 ? "Se asignó 1 registro." : `Se asignaron ${resultado.total.toLocaleString("es-GT")} registros.`}
                        </TarjetaDescripcion>
                    </TarjetaEncabezado>
                    <TarjetaContenido>
                        <dl className="grid gap-1 text-sm tabular-nums">
                            {Object.entries(resultado.filas).map(([tabla, n]) => (
                                <div key={tabla} className="flex justify-between gap-4 border-b py-1.5 last:border-0">
                                    <dt className="font-mono text-muted-foreground">{tabla}</dt>
                                    <dd>{n.toLocaleString("es-GT")}</dd>
                                </div>
                            ))}
                        </dl>
                    </TarjetaContenido>
                </Tarjeta>
            </>
        );
    }

    if (!yo.hayDatosSinEmpresa || empresas.length === 0) {
        return (
            <>
                {encabezado}
                <Tarjeta>
                    <EstadoVacio icono={CircleCheck} titulo="No hay datos sin empresa" descripcion="Todo lo guardado ya pertenece a una empresa." />
                </Tarjeta>
            </>
        );
    }

    return (
        <>
            {encabezado}
            <Tarjeta className="max-w-xl">
                <TarjetaContenido className="grid gap-4 pt-5">
                    <CampoSelector etiqueta="Empresa que recibe los datos" value={empresaId} onChange={(e) => setEmpresaId(e.target.value)}>
                        <option value="">Elige una empresa…</option>
                        {empresas.map((e) => (
                            <option key={e.id} value={e.id}>
                                {e.nombre}
                            </option>
                        ))}
                    </CampoSelector>
                    <Boton className="justify-self-start" disabled={!elegida} onClick={() => setConfirmar(true)}>
                        <DatabaseZap />
                        Asignar datos…
                    </Boton>
                </TarjetaContenido>
            </Tarjeta>
            <ConfirmacionModal
                open={confirmar}
                onOpenChange={setConfirmar}
                icono={Building2}
                titulo="¿Asignar los datos sin empresa?"
                resumen={[
                    { etiqueta: "Empresa que los recibe", valor: elegida?.nombre ?? "—" },
                    { etiqueta: "Qué pasa", valor: "Tickets, mensajes e historial sin empresa" },
                ]}
                efecto={`Pasan a ${elegida?.nombre ?? "la empresa"} y los verán solo quienes operan en ella. No se puede deshacer desde el panel.`}
                escribir={ESCRIBIR_ASIGNAR}
                confirmar={`Asignar a ${elegida?.nombre ?? "la empresa"}`}
                textoOcupado="Asignando…"
                ejecutar={adoptar}
            />
        </>
    );
}
