"use client";

import type { OrdenVista } from "@iris/sync";
import { Aviso, Boton, GrupoOpciones, InsigniaEstado, Tarjeta, TarjetaContenido, TarjetaDescripcion, TarjetaEncabezado, TarjetaTitulo } from "@iris/ui";
import { ArrowRight, CircleCheck, CircleDashed, Router as IconoRouter } from "lucide-react";
import { useState } from "react";
import { textoTipoServicio, type TipoServicio } from "@/lib/datos/servicio";
import { MOTIVOS_CAMBIO } from "@/lib/ordenes/cambio-tipo";
import { useCampo } from "./contexto";

/*
 * Cambio de tipo de servicio en la app de campo (contrato con Argos 0.15.1 §13.4, B36). El técnico ve
 * qué cambia y, si el cambio agrega internet o IPTV, elige el router (también sin señal: encola
 * orden.fijar_router_cambio); si no elige, va el router actual del servicio. Sin precios ni nombres de
 * sistemas: el servidor no manda el precio al técnico. El cambio se manda al cerrar la orden.
 */

type Cambio = NonNullable<OrdenVista["cambioTipo"]>;

function tipo(t: Cambio["tipoActual"]): string {
    return textoTipoServicio((t || "internet") as TipoServicio);
}

export function CambioTipoCampo({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const c = orden.cambioTipo;
    if (!c) return null;
    const agregaCable = c.componentesDestino?.includes("cable") && !c.componentesActuales?.includes("cable");
    return (
        <Tarjeta data-testid="campo-cambio-tipo">
            <TarjetaEncabezado>
                <TarjetaTitulo>Cambio de tipo de servicio</TarjetaTitulo>
                <TarjetaDescripcion>Se aplica al cerrar la orden</TarjetaDescripcion>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 text-base font-medium">
                    <span>{tipo(c.tipoActual)}</span>
                    <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="sr-only">a </span>
                    <span>{tipo(c.tipoDestino)}</span>
                </p>
                <p className="break-words">
                    <span className="text-muted-foreground">Plan nuevo: </span>
                    {c.planNombre}
                </p>
                <p className="break-words text-muted-foreground">{MOTIVOS_CAMBIO[c.motivo]}{c.motivoTexto ? `: ${c.motivoTexto}` : ""}</p>
                {agregaCable ? <p className="text-muted-foreground">El cable se enciende a distancia; si no se puede, te llegará otra orden para hacerlo en sitio.</p> : null}
                {c.requiereRouter ? <RouterCambio orden={orden} cambio={c} editable={editable} /> : null}
            </TarjetaContenido>
        </Tarjeta>
    );
}

function RouterCambio({ orden, cambio, editable }: { orden: OrdenVista; cambio: Cambio; editable: boolean }) {
    const { motor, ejecutar } = useCampo();
    const routers = cambio.routers ?? [];
    const [elegido, setElegido] = useState<number | undefined>(cambio.routerId ?? undefined);
    const [guardando, setGuardando] = useState(false);
    const listo = cambio.routerId != null;
    // Sin elegir otro, va el router actual del servicio (no falta nada).
    const actual = !listo && cambio.routerActualId != null;
    const nombreActual = `${cambio.routerActualNombre || `Router ${cambio.routerActualId}`} (el actual)`;
    async function guardar() {
        if (elegido === undefined) return;
        setGuardando(true);
        await ejecutar(() => motor.registrar("orden.fijar_router_cambio", orden.id, { routerId: elegido }), "Router guardado: se envía al cerrar la orden");
        setGuardando(false);
    }
    return (
        <section aria-label="Router" className="grid gap-3 border-t border-separador pt-3">
            <div className="flex items-center gap-2">
                <IconoRouter aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">Router</span>
                <InsigniaEstado
                    tono={listo || actual ? "success" : "warning"}
                    icono={listo || actual ? CircleCheck : CircleDashed}
                    texto={listo ? cambio.routerNombre || `Router ${cambio.routerId}` : actual ? nombreActual : "Falta elegirlo"}
                    className="ml-auto"
                    data-testid="campo-cambio-router"
                />
            </div>
            {editable && routers.length > 0 ? (
                <>
                    <GrupoOpciones<number>
                        leyenda={actual ? "Cambia el router si hace falta" : "Elige el router"}
                        nombre={`router-cambio-${orden.id}`}
                        apiladas
                        valor={elegido}
                        alCambiar={setElegido}
                        opciones={routers.map((r) => ({ valor: r.id, etiqueta: r.nombre, ...(r.deZona ? { detalle: "De la zona del cliente" } : {}) }))}
                    />
                    <Boton tamano="lg" variante={listo ? "secundario" : "primario"} className="w-full" disabled={elegido === undefined || elegido === cambio.routerId || guardando} onClick={() => void guardar()}>
                        <IconoRouter aria-hidden />
                        {guardando ? "Guardando…" : "Guardar router"}
                    </Boton>
                </>
            ) : null}
            {editable && routers.length === 0 && !listo && !actual ? (
                <Aviso tono="warning" titulo="No hay routers para elegir">
                    Actualiza las órdenes con señal o pide a despacho que elija el router desde el panel.
                </Aviso>
            ) : null}
        </section>
    );
}
