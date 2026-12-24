"use client";

import { avisar, Aviso, Boton, BotonEnviar, DialogoCerrar, DialogoContenido, DialogoPie, DialogoProtegido } from "@iris/ui";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { ElegirPunto } from "@/componentes/mapa/elegir-punto";
import { entradaPuntoPartida, type Tecnico, type TecnicoDetalle } from "@/lib/agenda/esquemas";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { useClaveIdempotencia } from "@/lib/idempotencia";

/**
 * Punto de partida del técnico (la bodega o su base: `baseLat`/`baseLon` de la ficha), elegido en el
 * mapa. De ahí sale su ruta con «Sale de: Bodega». Se abre desde su ficha y desde el Mapa cuando la
 * ruta no se puede armar porque falta.
 */
export function DialogoPuntoPartida({ tecnico: abierta, alCerrar, alGuardar }: { tecnico: Tecnico; alCerrar: () => void; alGuardar: (t: TecnicoDetalle) => void }) {
    const [tecnico, setTecnico] = useState(abierta);
    const inicial = tecnico.baseLat !== null && tecnico.baseLon !== null ? { lat: tecnico.baseLat, lon: tecnico.baseLon } : null;
    const [punto, setPunto] = useState<{ lat: number; lon: number } | null>(null);
    const [enviando, setEnviando] = useState(false);
    const [error, setError] = useState<unknown>(null);
    // Guardar y quitar son acciones distintas: cada una con su clave (la misma con otro cuerpo daría 422).
    const claveGuardar = useClaveIdempotencia(punto ? `${tecnico.version}:${punto.lat},${punto.lon}` : "");
    const claveQuitar = useClaveIdempotencia(tecnico.version);

    async function guardar(base: { lat: number; lon: number } | null) {
        const clave = base ? claveGuardar : claveQuitar;
        setError(null);
        setEnviando(true);
        try {
            const nueva = await resolver(
                api().POST("/api/v1/tecnicos/{id}/editar", { params: { path: { id: tecnico.id }, header: { "Idempotency-Key": clave.actual() } }, body: entradaPuntoPartida(tecnico, base) }),
            );
            clave.renovar();
            avisar({ titulo: base ? `Punto de partida de ${tecnico.nombre} guardado` : `${tecnico.nombre} quedó sin punto de partida` });
            alGuardar(nueva);
        } catch (e) {
            clave.trasError(e);
            setError(e);
        } finally {
            setEnviando(false);
        }
    }

    const conflicto = error instanceof ErrorApi && error.estado === 409 && error.codigo !== "idempotencia_en_proceso";
    /** Otra persona cambió la ficha: se toma la nueva; el punto elegido se conserva. */
    async function recargar() {
        try {
            setTecnico(await resolver(api().GET("/api/v1/tecnicos/{id}", { params: { path: { id: tecnico.id } } })));
            setError(null);
        } catch (e) {
            setError(e);
        }
    }

    return (
        <DialogoProtegido open onOpenChange={(a) => !a && alCerrar()} sucio={punto !== null} ocupado={enviando}>
            <DialogoContenido titulo={`De dónde sale ${tecnico.nombre}`} descripcion="Mueve el mapa hasta que la casita quede sobre la bodega, o toca el lugar.">
                <form
                    noValidate
                    className="grid gap-3 [&>*]:min-w-0"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (punto) void guardar(punto);
                    }}
                >
                    <ElegirPunto inicial={inicial} alMover={setPunto} className="h-72 sm:h-80" />
                    {conflicto ? (
                        <Aviso
                            tono="warning"
                            titulo="Alguien más cambió esta ficha"
                            accion={
                                <Boton variante="secundario" tamano="sm" onClick={() => void recargar()}>
                                    <RotateCw />
                                    Recargar
                                </Boton>
                            }
                        >
                            Recarga para tomar la versión nueva; el lugar que elegiste se conserva.
                        </Aviso>
                    ) : error ? (
                        <Aviso tono="error" titulo="No se pudo guardar el punto de partida">
                            {[mensajeDeError(error).titulo, mensajeDeError(error).detalle].filter(Boolean).join(". ")}
                        </Aviso>
                    ) : null}
                    {inicial === null ? null : (
                        <Aviso tono="neutral" titulo="Ya tiene uno puesto">
                            Las rutas ya propuestas no cambian: vuelve a proponerlas para usar el nuevo.
                        </Aviso>
                    )}
                <DialogoPie>
                    {inicial ? (
                        <Boton variante="contorno" disabled={enviando} onClick={() => void guardar(null)}>
                            Quitarlo
                        </Boton>
                    ) : null}
                    <DialogoCerrar asChild>
                        <Boton variante="contorno" disabled={enviando}>
                            Cancelar
                        </Boton>
                    </DialogoCerrar>
                    <BotonEnviar enviando={enviando} textoEnviando="Guardando…" faltan={punto ? [] : ["el lugar"]} motivo="Mueve el mapa para elegir el lugar">
                        Guardar aquí
                    </BotonEnviar>
                </DialogoPie>
                </form>
            </DialogoContenido>
        </DialogoProtegido>
    );
}
