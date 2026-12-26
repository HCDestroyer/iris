"use client";

import { BotonManualPantalla, FranjaFicha, PestanasSegmentadas } from "@iris/ui";
import { MessageCircle } from "lucide-react";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { EstadoConexion } from "@/componentes/numeros/estado-conexion";
import { formatearNumero } from "@/lib/conversaciones/presentacion";
import { useLectura } from "@/lib/lectura";
import { leerCanal } from "@/lib/numeros/api";
import { pestanasNumero, PESTANA_DE_RUTA } from "@/lib/numeros/ficha";
import { ProveedorFichaNumero } from "@/lib/numeros/ficha-contexto";
import { useSesion } from "@/lib/sesion";

/** Pantallas que, dentro de la ficha, no repiten su título: la franja lleva su «?». */
const TITULO_EN_FRANJA = new Set(["credenciales", "configurar"]);

/**
 * Ficha del número (fase 3 del rediseño, informe §B.1): la franja con el nombre, el número y el
 * estado de la conexión, y las pestañas «Conexión · Uso y horario · Llamadas · Compartir»
 * en lugar de los botones por fila de la lista. Cada pestaña es su pantalla de siempre (con su URL).
 * Si el número no se pudo leer (o la persona no tiene `mensajeria.configurar`), la pantalla se
 * muestra sola, sin la franja.
 */
export default function LayoutNumero({ children }: { children: ReactNode }) {
    const params = useParams<{ id: string }>();
    const ruta = usePathname();
    const { puede } = useSesion();
    const permisos = {
        credenciales: puede(["mensajeria.configurar"]),
        configurar: puede(["canales.configurar"]),
        llamadas: puede(["llamadas.configurar"]),
        // Prestar el número a otra empresa: solo administración (§15.3).
        compartir: puede(["canales.prestar"]),
    };
    const id = Number(params.id);

    const seleccionada = PESTANA_DE_RUTA[ruta.split("/").at(-1) ?? ""];
    const leer = permisos.credenciales && Number.isSafeInteger(id) && id > 0;
    const lectura = useLectura((signal) => (leer ? leerCanal(id, signal) : Promise.resolve(null)));
    const canal = lectura.estado === "listo" ? lectura.datos : null;
    const conFicha = seleccionada !== undefined && canal !== null && !canal.prestadoPor;
    const pestanas = conFicha ? pestanasNumero(canal, permisos) : [];
    // La pantalla de la pestaña va siempre en el mismo lugar del árbol: así no se vuelve a montar
    // (ni pierde lo escrito) cuando llega la franja.
    return (
        <div className="grid min-w-0 gap-4" data-slot="ficha-numero" {...(conFicha ? { "data-ficha-numero": canal.id } : {})}>
            {conFicha ? (
                <FranjaFicha
                    icono={MessageCircle}
                    titulo={canal.nombre}
                    detalle={<span className="font-mono">{formatearNumero(canal.numero)}</span>}
                    insignias={<EstadoConexion conexion={canal.conexion} />}
                    // Credenciales y Configurar no repiten su título (tituloOculto): su «?» va aquí.
                    {...(TITULO_EN_FRANJA.has(ruta.split("/").at(-1) ?? "") ? { manual: <BotonManualPantalla /> } : {})}
                />
            ) : null}
            {conFicha && pestanas.length > 1 ? (
                // En el teléfono la tira se desliza de lado (a propósito).
                <div data-desborde-permitido className="min-w-0">
                    <PestanasSegmentadas etiqueta={`Partes de ${canal.nombre}`} pestanas={pestanas} seleccionada={seleccionada} />
                </div>
            ) : null}
            <div className="min-w-0">
                <ProveedorFichaNumero actualizar={lectura.reemplazar}>{children}</ProveedorFichaNumero>
            </div>
        </div>
    );
}
