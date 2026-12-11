"use client";

import { avisar, Boton, MenuAcciones } from "@iris/ui";
import { Pause, Play } from "lucide-react";
import { Suspense } from "react";
import { lineaActiva, lineasEnEspera, SIN_ESPERA_OTRA_PESTANA, type Linea } from "@/lib/llamadas/coordinar";
import { BarraTelefono } from "../telefono/llamada";
import { BarraLlamada } from "../voz/llamada";
import { useCoordinador, useLineas } from "./coordinador";

/*
 * Una sola barra de llamada (contratos/voz.md §3.13): la llamada que se habla, sea de WhatsApp o de
 * la centralita, y cuántas esperan, con «Volver con …» para cambiar entre ellas.
 */

const ORIGEN: Record<Linea["origen"], string> = { whatsapp: "WhatsApp", centralita: "Centralita" };

export function BarraLlamadas() {
    const lineas = useLineas();
    const coordinador = useCoordinador();
    const activa = lineaActiva(lineas);
    if (!activa) return null;
    const esperan = lineasEnEspera(lineas, activa);
    const volver = (clave: string) =>
        void coordinador.cambiarA(clave).then((ok) => ok || avisar({ tono: "error", titulo: SIN_ESPERA_OTRA_PESTANA.titulo, descripcion: SIN_ESPERA_OTRA_PESTANA.detalle }));
    const extra = esperan.length > 0 ? <MenuEnEspera lineas={esperan} alVolver={volver} /> : null;
    if (activa.origen === "whatsapp") {
        return (
            <Suspense>
                <BarraLlamada extra={extra} />
            </Suspense>
        );
    }
    return <BarraTelefono id={activa.id} extra={extra} />;
}

/** «N en espera»: el menú con las llamadas que esperan; elegir una vuelve con ella. */
function MenuEnEspera({ lineas, alVolver }: { lineas: readonly Linea[]; alVolver: (clave: string) => void }) {
    const n = lineas.length;
    const texto = `${n} en espera`;
    return (
        <MenuAcciones
            etiqueta={`Llamadas en espera: ${n}`}
            acciones={lineas.map((l) => ({ id: l.clave, texto: `Volver con ${l.nombre || "la llamada"} · ${ORIGEN[l.origen]}`, icono: Play, alElegir: () => alVolver(l.clave) }))}
            disparador={
                <Boton variante="fantasma" tamano="sm" className="shrink-0 px-2 text-warning sm:px-3" data-slot="llamadas-en-espera" aria-label={`${texto}: cambiar de llamada`}>
                    <Pause />
                    <span className="tabular-nums">
                        {n}
                        <span className="hidden sm:inline"> en espera</span>
                    </span>
                </Boton>
            }
        />
    );
}
