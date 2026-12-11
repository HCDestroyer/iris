"use client";

import { avisar, BarraGuardar, BarraNavegacion, Boton, DestinoBarra, FranjaFicha, PanelBarraAccion, ProveedorAvisosEmergentes, Tarjeta } from "@iris/ui";
import { ClipboardList, House, Wrench } from "lucide-react";

/**
 * Una ficha con su franja, una lista larga, la barra de guardar al pie, y en el teléfono la barra
 * de acción y la de navegación: los avisos emergentes no tapan ninguna.
 */
export function DemoAvisos({ ubicacion }: { ubicacion: "bottom end" | "bottom" | "top" }) {
    const avisarUno = () => avisar({ titulo: "Orden OT-000042 asignada a Luis", descripcion: "Se avisó al técnico." });
    return (
        <main className="mx-auto grid max-w-5xl gap-4 p-4 pb-48 sm:p-6 lg:pb-6">
            <FranjaFicha
                titulo="OT-000042"
                detalle="Instalación · José López"
                icono={Wrench}
                accion={
                    <Boton onClick={avisarUno} data-testid="avisar-franja">
                        Asignar
                    </Boton>
                }
            />
            <Tarjeta className="grid gap-2 p-4">
                {Array.from({ length: 24 }, (_, i) => (
                    <p key={i} className="text-sm">
                        Fila {i + 1} de la lista
                    </p>
                ))}
            </Tarjeta>
            <BarraGuardar textoGuardar="Guardar cambios" />
            <PanelBarraAccion etiqueta="Acciones de la orden">
                <Boton className="flex-1" onClick={avisarUno} data-testid="avisar-barra">
                    Cerrar orden
                </Boton>
            </PanelBarraAccion>
            <BarraNavegacion etiqueta="Accesos rápidos">
                <DestinoBarra href="/demo-ui/avisos" etiqueta="Inicio" icono={House} actual />
                <DestinoBarra href="/demo-ui/avisos" etiqueta="Órdenes" icono={ClipboardList} />
            </BarraNavegacion>
            <ProveedorAvisosEmergentes ubicacion={ubicacion} />
        </main>
    );
}
