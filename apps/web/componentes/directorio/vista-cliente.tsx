"use client";

import { Aviso, Boton, Cargando, GrupoOpciones, InsigniaEstado, VistaRapida } from "@iris/ui";
import { MapPin, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { DireccionEnVivo, ErrorDirectorio, InsigniaServidor, InsigniaSoloAtencion } from "@/componentes/clientes/directorio";
import { TicketsDelExterno } from "@/componentes/clientes/ficha-externa";
import { LineaServicio } from "@/componentes/clientes/linea-servicio";
import { etiquetaServicio } from "@/lib/datos/servicio";
import { telefonos as partirTelefonos } from "@/lib/datos/telefono";
import {
    anotarEnlace,
    AVISO_SOLO_ATENCION,
    enlaceNuevoTicket,
    errorExterno,
    lineaExterna,
    lugarDe,
    ordenarServiciosExternos,
    presentacionGeneral,
    refDeFila,
    textoServicios,
    type ClienteDirectorio,
} from "@/lib/directorio/directorio";
import { useSesion } from "@/lib/sesion";
import { useFichaExterna } from "./proveedor";

const SIN_SERVICIO = "sin-servicio";

/**
 * Vista rápida de un resultado del Directorio: lee la ficha en su servidor y deja abrirle un ticket. Se
 * monta con `key` = `claveExterno`. `soloResultado`: el alcance de la persona en ese servidor no pasa de la
 * fila, así que ni se pide la ficha.
 */
export function VistaCliente({ cliente: c, soloResultado, alCerrar }: { cliente: ClienteDirectorio; soloResultado: boolean; alCerrar: () => void }) {
    const { yo, puede } = useSesion();
    const router = useRouter();
    const ref = refDeFila(c);
    const { lectura, espera, reintentar } = useFichaExterna(soloResultado ? null : ref);
    const [servicio, setServicio] = useState<string | undefined>();
    const [verDireccion, setVerDireccion] = useState(false);

    const sinNivel = soloResultado || (lectura.tipo === "error" && errorExterno(lectura.error).sinNivel);
    const ficha = !soloResultado && lectura.tipo === "listo" ? lectura.ficha : null;
    const servicios = ordenarServiciosExternos(ficha?.servicios ?? []);
    const estado = presentacionGeneral(ficha?.estadoGeneral ?? c.estadoGeneral);
    const unico = servicios.length === 1 ? servicios[0] : undefined;
    const elegido = unico ? unico.id : servicio && servicio !== SIN_SERVICIO ? Number(servicio) : null;
    const faltaServicio = servicios.length > 1 && servicio === undefined;
    const tels = ficha ? [...partirTelefonos("movil", ficha.movil), ...partirTelefonos("telefono", ficha.telefono)] : [];
    const crear = puede(["tickets.crear"]) && !sinNivel;

    return (
        <VistaRapida
            abierto
            alCerrar={alCerrar}
            titulo={c.nombre}
            codigo={c.codigo}
            insignias={
                <>
                    <InsigniaServidor nombre={c.servidorNombre} />
                    <InsigniaSoloAtencion />
                    {estado ? <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} /> : null}
                </>
            }
            {...(crear
                ? {
                      pie: (
                          <Boton
                              className="w-full"
                              disabled={!ficha || faltaServicio}
                              onClick={() => {
                                  anotarEnlace(ref, yo.empresaActiva?.id ?? null);
                                  router.push(enlaceNuevoTicket(ref, elegido));
                              }}
                          >
                              <Plus />
                              {faltaServicio ? "Elige el servicio para crear el ticket" : "Crear ticket"}
                          </Boton>
                      ),
                  }
                : {})}
        >
            <div className="grid gap-4 text-sm" data-testid="vista-externo">
                <dl className="grid divide-y divide-separador">
                    <Dato etiqueta="Empresa">{c.empresa.nombre}</Dato>
                    <Dato etiqueta="Lugar">{lugarDe(c) ?? "Sin municipio ni zona"}</Dato>
                    <Dato etiqueta="Teléfono">
                        {tels.length > 0 ? (
                            tels.map((t) => (
                                <span key={`${t.tipo}:${t.original}`} className="block tabular-nums">
                                    {t.mostrar}
                                </span>
                            ))
                        ) : ficha ? (
                            "Sin teléfono"
                        ) : c.telefonoFinal ? (
                            <TelefonoOculto final={c.telefonoFinal} />
                        ) : (
                            "Sin teléfono"
                        )}
                    </Dato>
                    {ficha?.correo ? <Dato etiqueta="Correo">{ficha.correo}</Dato> : null}
                    {ficha ? (
                        <Dato etiqueta="Dirección">
                            {verDireccion ? (
                                <DireccionEnVivo direccion={ficha.direccion} referencia={ficha.referencia} />
                            ) : (
                                <Boton variante="enlace" tamano="sm" onClick={() => setVerDireccion(true)}>
                                    <MapPin />
                                    Ver dirección
                                </Boton>
                            )}
                        </Dato>
                    ) : null}
                    {servicios.length === 0 ? <Dato etiqueta="Servicios">{textoServicios(c)}</Dato> : null}
                </dl>
                {sinNivel ? (
                    <Aviso tono="info" titulo="En este servidor solo puedes ver el resultado" data-testid="solo-resultado">
                        Para leer su ficha o abrirle un ticket, pide a un administrador de Argos un nivel mayor en {c.servidorNombre}.
                    </Aviso>
                ) : lectura.tipo === "leyendo" ? (
                    <Cargando texto={`Leyendo la ficha en ${c.servidorNombre}…`} visible />
                ) : lectura.tipo === "error" ? (
                    <ErrorDirectorio error={lectura.error} titulo="No se pudo leer la ficha del cliente" espera={espera} reintentar={reintentar} />
                ) : lectura.ficha.servicios === null ? (
                    <p className="text-muted-foreground">Tu alcance en este servidor no muestra sus servicios: el ticket se crea sin servicio.</p>
                ) : unico ? (
                    <div className="grid gap-1.5">
                        <span className="text-sm font-medium">Servicio</span>
                        <div className="rounded-xl border bg-card px-3 py-2.5" data-testid="servicio-externo">
                            <LineaServicio servicio={lineaExterna(unico)} sinDireccion />
                        </div>
                    </div>
                ) : servicios.length > 1 ? (
                    <GrupoOpciones
                        leyenda="¿A cuál servicio se refiere?"
                        nombre="servicio-externo"
                        apiladas
                        valor={servicio}
                        alCambiar={setServicio}
                        opciones={[
                            ...servicios.map((s) => ({
                                valor: String(s.id),
                                etiqueta: `${etiquetaServicio(lineaExterna(s))}, ${s.codigo}`,
                                contenido: <LineaServicio servicio={lineaExterna(s)} sinDireccion />,
                            })),
                            { valor: SIN_SERVICIO, etiqueta: "Sin un servicio específico" },
                        ]}
                    />
                ) : null}
                <TicketsDelExterno externo={ref} />
                {sinNivel ? null : <p className="text-[0.8125rem] text-muted-foreground">{AVISO_SOLO_ATENCION}</p>}
            </div>
        </VistaRapida>
    );
}

export function TelefonoOculto({ final }: { final: string }) {
    return (
        <span className="tabular-nums">
            <span aria-hidden>•••• {final}</span>
            <span className="sr-only">Termina en {final}</span>
        </span>
    );
}

function Dato({ etiqueta, children }: { etiqueta: string; children: ReactNode }) {
    return (
        <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-3 py-2">
            <dt className="text-muted-foreground">{etiqueta}</dt>
            <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{children}</dd>
        </div>
    );
}
