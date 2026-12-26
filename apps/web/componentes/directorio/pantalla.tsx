"use client";

import { AccionFija, Boton, CampoBusqueda, Cargando, Casilla, cn, EstadoVacio, PanelEmergente, Tarjeta } from "@iris/ui";
import { BookUser, ChevronDown, Globe, RotateCw, Search, Server, UserX } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { BotonVincularArgos } from "@/componentes/integraciones/abrir-argos";
import { PERMISO_ABRIR_ARGOS } from "@/lib/asistente/permisos";
import { claveExterno, directorioVisible, errorExterno, nombresServidores, refDeFila, textoEspera, type ClienteDirectorio } from "@/lib/directorio/directorio";
import { useSesion } from "@/lib/sesion";
import { useDirectorio } from "./proveedor";
import { Resultados } from "./resultados";
import { VistaCliente } from "./vista-cliente";

const MIN = 3;

/** «Directorio de clientes» (`/directorio`): buscar en los otros servidores Argos y abrirles un ticket. */
export function PantallaDirectorio() {
    const { yo } = useSesion();
    return (
        <div className="grid [&>*]:min-w-0">
            <EncabezadoPagina titulo="Directorio de clientes" descripcion="Busca clientes de los otros servidores Argos para atenderlos." />
            {yo.directorio === true ? <Contenido /> : <NoInstalado />}
        </div>
    );
}

function NoInstalado() {
    return (
        <Tarjeta>
            <EstadoVacio icono={BookUser} titulo="Esta instalación no tiene el Directorio de clientes" descripcion="Hace falta que Iris y Argos lo tengan encendido. Pide a un administrador que lo revise en Integraciones." />
        </Tarjeta>
    );
}

function Contenido() {
    const d = useDirectorio();
    const { leerDirectorio, directorio, busqueda, texto } = d;
    const [abierto, setAbierto] = useState<ClienteDirectorio | null>(null);
    const [corto, setCorto] = useState(false);
    const listo = directorio.tipo === "listo" && directorio.datos.disponible;
    // Al abrir la pantalla; al volver con la lista ya leída no se pregunta otra vez.
    useEffect(() => (listo ? undefined : leerDirectorio()), [listo, leerDirectorio]);

    if (directorio.tipo === "leyendo") {
        return (
            <Tarjeta className="grid min-h-60 place-items-center p-6">
                <Cargando texto="Leyendo los servidores…" visible />
            </Tarjeta>
        );
    }
    if (directorio.tipo === "listo" && !directorioVisible(directorio.datos)) return <NoInstalado />;
    if (!listo) return <NoSePuede alReintentar={leerDirectorio} />;

    const servidores = directorio.datos.servidores ?? [];
    const elegidos = d.elegidos === null ? servidores : servidores.filter((s) => d.elegidos?.includes(s.servidorUid));
    const soloResultado = new Set(servidores.filter((s) => s.nivelMaximo === "resultado").map((s) => s.servidorUid));
    const { estado, espera } = busqueda;

    function buscar(e: FormEvent) {
        e.preventDefault();
        const q = texto.trim();
        setCorto([...q].length < MIN);
        if ([...q].length < MIN || espera > 0 || elegidos.length === 0) return;
        setAbierto(null);
        busqueda.buscar(q, elegidos.length === servidores.length ? undefined : elegidos.map((s) => s.id));
    }

    const claveAbierta = abierto ? claveExterno(refDeFila(abierto)) : null;
    return (
        <>
            <div className="surface-card min-w-0">
                <form role="search" aria-label="Directorio de clientes" noValidate onSubmit={buscar} className="flex flex-wrap items-start gap-2.5 p-4">
                    <div className="min-w-0 flex-[1_1_11rem] max-sm:basis-full">
                        <CampoBusqueda
                            etiqueta="Nombre, teléfono o código"
                            etiquetaVisible={false}
                            placeholder="Nombre, teléfono o código"
                            maxLength={100}
                            autoFocus={estado === null}
                            valor={texto}
                            alCambiar={(t) => {
                                d.setTexto(t);
                                setCorto(false);
                            }}
                        />
                    </div>
                    <p className={cn("order-last w-full text-[0.8125rem] max-sm:order-none", corto ? "text-error" : "text-muted-foreground")} role={corto ? "alert" : undefined}>
                        {corto ? `Escribe al menos ${MIN} caracteres.` : "Nunca por NIT ni DPI."}
                    </p>
                    {servidores.length > 1 ? (
                        <PanelEmergente
                            titulo="Dónde buscar"
                            tituloVisible
                            lado="bottom end"
                            disparador={
                                <Boton variante="secundario" className="max-sm:w-full">
                                    <Server />
                                    {elegidos.length === servidores.length ? "Todos los servidores" : elegidos.length === 0 ? "Elige un servidor" : elegidos.length === 1 ? elegidos[0]?.nombre : `${elegidos.length} de ${servidores.length} servidores`}
                                    <ChevronDown />
                                </Boton>
                            }
                        >
                            <div className="grid gap-2.5" role="group" aria-label="Servidores">
                                {servidores.map((s) => (
                                    <Casilla
                                        key={s.servidorUid}
                                        etiqueta={s.nombre}
                                        checked={elegidos.some((x) => x.servidorUid === s.servidorUid)}
                                        onChange={(e) => {
                                            const nuevos = servidores.filter((x) => (x.servidorUid === s.servidorUid ? e.target.checked : elegidos.some((y) => y.servidorUid === x.servidorUid)));
                                            d.setElegidos(nuevos.length === servidores.length ? null : nuevos.map((x) => x.servidorUid));
                                        }}
                                    />
                                ))}
                            </div>
                        </PanelEmergente>
                    ) : null}
                    <AccionFija etiqueta="Buscar en el Directorio">
                        <Boton type="submit" className="flex-1" disabled={espera > 0 || elegidos.length === 0}>
                            <Search />
                            {espera > 0 ? `Podrás buscar en ${textoEspera(espera)}` : "Buscar"}
                        </Boton>
                    </AccionFija>
                </form>
                {estado === null ? (
                    <div className="border-t border-separador">
                        <EstadoVacio
                            icono={Globe}
                            titulo={`Busca en ${nombresServidores(elegidos.length > 0 ? elegidos.map((s) => s.nombre) : servidores.map((s) => s.nombre), "y")}${elegidos.length > 1 ? " a la vez" : ""}`}
                            descripcion="Escribe al menos 3 letras del nombre, el teléfono completo o el código y pulsa «Buscar». Cada servidor manda sus resultados; Iris no los guarda."
                        />
                    </div>
                ) : (
                    <div className="overflow-hidden rounded-b-card">
                        <Resultados busqueda={busqueda} consultados={elegidos.map((s) => s.nombre)} soloResultado={soloResultado} abierto={claveAbierta} alElegir={setAbierto} />
                    </div>
                )}
            </div>
            {abierto && claveAbierta ? <VistaCliente key={claveAbierta} cliente={abierto} soloResultado={soloResultado.has(abierto.servidorUid)} alCerrar={() => setAbierto(null)} /> : null}
        </>
    );
}

/** Motivos que se arreglan esperando o tras hacer algo: se puede volver a preguntar. */
const REINTENTABLES: ReadonlySet<string> = new Set(["argos_no_disponible", "argos_rechazo", "iris_apagado", "sin_vinculo"]);

/** Sin vínculo, sin permiso o alcance en Argos, o Argos no responde: qué hacer, con el texto de la API. */
function NoSePuede({ alReintentar }: { alReintentar: () => void }) {
    const { puede } = useSesion();
    const { directorio } = useDirectorio();
    if (directorio.tipo === "leyendo") return null;
    const motivo = directorio.tipo === "listo" ? directorio.datos.motivo : null;
    const error = directorio.tipo === "error" ? errorExterno(directorio.error) : null;
    const detalle = directorio.tipo === "listo" ? directorio.datos.detalle : (error?.detalle ?? error?.titulo);
    const vincular = motivo === "sin_vinculo" && puede([PERMISO_ABRIR_ARGOS]);
    return (
        <Tarjeta data-testid="directorio-no-disponible">
            <EstadoVacio
                icono={UserX}
                titulo={motivo === "sin_vinculo" ? "Falta vincular tu usuario de Argos" : "Todavía no puedes buscar en otros servidores"}
                descripcion={detalle ?? "Intenta más tarde."}
                accion={
                    <div className="flex flex-wrap items-start justify-center gap-2">
                        {vincular ? <BotonVincularArgos tamano="md" variante="primario" /> : null}
                        {error?.reintentable || (motivo && REINTENTABLES.has(motivo)) ? (
                            <Boton variante="secundario" onClick={alReintentar}>
                                <RotateCw />
                                Reintentar
                            </Boton>
                        ) : null}
                    </div>
                }
            />
        </Tarjeta>
    );
}
