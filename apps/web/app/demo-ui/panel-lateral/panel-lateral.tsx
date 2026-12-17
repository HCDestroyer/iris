"use client";

import { Boton, BotonEnviar, Campo, DialogoCerrar, DialogoPie, PanelProtegido } from "@iris/ui";
import { useState } from "react";

const CAMPOS = ["Cliente", "Servicio", "Dirección", "Referencia", "Contacto en sitio", "Teléfono", "Zona", "Cuadrilla", "Técnico", "Equipo", "Serie", "Notas"];

/** Un `PanelProtegido` con un formulario largo y sus botones en el `DialogoPie` del `<form>`. */
export function DemoPanelLateral() {
    const [abierto, setAbierto] = useState(false);
    const [enviado, setEnviado] = useState(false);
    return (
        <main className="mx-auto grid max-w-3xl gap-4 p-4 sm:p-6">
            <h1 className="text-xl font-semibold">Panel lateral con formulario largo</h1>
            <div>
                <Boton variante="contorno" onClick={() => setAbierto(true)}>
                    Abrir panel lateral
                </Boton>
            </div>
            {enviado ? <p role="status">Formulario enviado</p> : null}
            <PanelProtegido open={abierto} onOpenChange={setAbierto} titulo="Registrar visita" descripcion="OT-000042 · Instalación">
                <form
                    noValidate
                    className="grid gap-4"
                    onSubmit={(evento) => {
                        evento.preventDefault();
                        setEnviado(true);
                        setAbierto(false);
                    }}
                >
                    {CAMPOS.map((nombre) => (
                        <Campo key={nombre} etiqueta={nombre} name={nombre} />
                    ))}
                    <DialogoPie>
                        <DialogoCerrar asChild>
                            <Boton variante="contorno">Volver</Boton>
                        </DialogoCerrar>
                        <BotonEnviar>Guardar</BotonEnviar>
                    </DialogoPie>
                </form>
            </PanelProtegido>
        </main>
    );
}
