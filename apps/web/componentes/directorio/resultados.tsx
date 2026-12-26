"use client";

import { Aviso, Boton, Cargando, EstadoVacio, InsigniaEstado, ListaOpciones } from "@iris/ui";
import { Clock3, Copy, RotateCw, SearchX, Server } from "lucide-react";
import type { ReactNode } from "react";
import { ErrorDirectorio } from "@/componentes/clientes/directorio";
import {
    claveExterno,
    cuantosClientes,
    enOtraEmpresa,
    errorExterno,
    lugarDe,
    nombresServidores,
    personasDistintas,
    porConfirmar,
    presentacionGeneral,
    refDeFila,
    textoEspera,
    textoFallo,
    textoServicios,
    type ClienteDirectorio,
    type GrupoServidor,
} from "@/lib/directorio/directorio";
import type { BusquedaDirectorio } from "./busqueda";
import { TelefonoOculto } from "./vista-cliente";

/** Con la lista ancha, en columnas; angosta (teléfono), apilado. */
const COLUMNAS = "@3xl/directorio:grid-cols-[minmax(0,1.5fr)_10rem_minmax(0,1.1fr)_minmax(0,1fr)]";

/** Los resultados de una búsqueda, agrupados por servidor. El que falla lo dice y se reintenta solo él. */
export function Resultados({
    busqueda,
    consultados,
    soloResultado,
    abierto,
    alElegir,
}: {
    busqueda: BusquedaDirectorio;
    /** Nombres de los servidores que se están consultando. */
    consultados: readonly string[];
    /** `servidorUid` donde la persona no pasa del resultado. */
    soloResultado: ReadonlySet<string>;
    /** Clave del cliente con la vista rápida abierta. */
    abierto: string | null;
    alElegir: (c: ClienteDirectorio) => void;
}) {
    const { estado, espera } = busqueda;
    if (!estado) return null;
    if (estado.fase === "buscando") {
        return (
            <div className="grid min-h-60 place-items-center border-t border-separador p-6" data-busqueda="buscando">
                <Cargando texto={`Buscando en ${nombresServidores(consultados, "y")}…`} visible />
            </div>
        );
    }
    if (estado.fase === "error") {
        return (
            <div className="border-t border-separador p-4" data-busqueda="error">
                <ErrorDirectorio error={estado.error} titulo="No se pudo buscar" espera={espera} reintentar={busqueda.repetir} />
            </div>
        );
    }
    const { grupos, q } = estado;
    const llegaron = grupos.reduce((n, g) => n + personasDistintas(g.clientes), 0);
    const completa = grupos.length > 0 && grupos.every((g) => g.confirmado);
    const faltan = grupos.filter((g) => g.servidor.estado !== "ok").map((g) => g.servidor.nombre);
    const dudosos = porConfirmar(grupos).map((g) => g.servidor.nombre);
    const truncado = grupos.some((g) => g.servidor.truncado);
    const nombres = grupos.map((g) => g.servidor.nombre);
    // Nadie coincide solo se dice con la respuesta completa de todos.
    if (completa && llegaron === 0) {
        return (
            <div className="border-t border-separador" data-busqueda="vacia" role="status">
                <EstadoVacio
                    icono={SearchX}
                    titulo={`Ningún cliente coincide con «${q}»`}
                    descripcion={`${grupos.length === 1 ? "Respondió" : "Respondieron"} ${nombresServidores(nombres, "y")}. Prueba con el nombre más corto, el teléfono completo o el código. Nunca por NIT ni DPI.`}
                />
            </div>
        );
    }
    const resumen = [
        llegaron > 0 ? `${cuantosClientes(llegaron, !completa || truncado)} con «${q}».` : `No llegaron clientes con «${q}».`,
        faltan.length > 0 ? `Falta ${nombresServidores(faltan, "y")}: el cliente puede estar ahí.` : "",
    ]
        .join(" ")
        .trim();
    return (
        <div className="@container/directorio" data-busqueda="lista" data-testid="resultados-directorio">
            <p role="status" className="border-t border-separador px-4 py-3 text-sm text-muted-foreground">
                {resumen}
            </p>
            {dudosos.length > 0 ? (
                <div className="px-4 pb-3">
                    <Aviso
                        tono="warning"
                        titulo="Puede faltar algún cliente"
                        accion={
                            <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={busqueda.repetir}>
                                <RotateCw />
                                Buscar otra vez
                            </Boton>
                        }
                    >
                        {`La respuesta de ${nombresServidores(dudosos, "y")} puede no estar completa.`}
                    </Aviso>
                </div>
            ) : null}
            <div aria-hidden className={`hidden gap-4 border-t border-separador px-4 py-2 text-xs font-medium text-muted-foreground @3xl/directorio:grid ${COLUMNAS}`}>
                <span>Cliente</span>
                <span>Estado</span>
                <span>Empresa y servicios</span>
                <span>Municipio o zona</span>
            </div>
            {grupos.map((g) => (
                <GrupoDeServidor
                    key={g.servidor.servidorUid}
                    grupo={g}
                    espera={espera}
                    soloResultado={soloResultado.has(g.servidor.servidorUid)}
                    abierto={abierto}
                    alElegir={alElegir}
                    alReintentar={() => busqueda.reintentar(g)}
                />
            ))}
        </div>
    );
}

function GrupoDeServidor({
    grupo: g,
    espera,
    soloResultado,
    abierto,
    alElegir,
    alReintentar,
}: {
    grupo: GrupoServidor;
    espera: number;
    soloResultado: boolean;
    abierto: string | null;
    alElegir: (c: ClienteDirectorio) => void;
    alReintentar: () => void;
}) {
    const s = g.servidor;
    const ok = s.estado === "ok";
    const fallo = g.error ? errorExterno(g.error) : null;
    return (
        <section aria-label={s.nombre} data-grupo={s.servidorUid} data-estado-servidor={s.estado} className="border-t border-separador">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 bg-elevated px-4 py-2.5 text-sm">
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                    <Server aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <h2 className="min-w-0 break-words">{s.nombre}</h2>
                </span>
                {ok ? null : <InsigniaEstado tono="warning" icono={Clock3} texto={textoFallo(s)} />}
                {ok && g.clientes.length > 0 ? <span className="text-muted-foreground">{cuantosClientes(personasDistintas(g.clientes), s.truncado || !g.confirmado)}</span> : null}
                {soloResultado ? <span className="ml-auto text-xs text-muted-foreground">Solo ves el resultado</span> : null}
            </div>
            {!ok ? (
                <Nota>
                    {g.reintentando ? (
                        <Cargando texto={`Buscando en ${s.nombre}…`} visible />
                    ) : (
                        <>
                            <span className="min-w-0 flex-1">{fallo ? (fallo.detalle ?? fallo.titulo) : "Sus clientes pueden estar ahí."}</span>
                            <Boton variante="secundario" tamano="sm" disabled={espera > 0} onClick={alReintentar}>
                                <RotateCw />
                                {espera > 0 ? `Reintentar en ${textoEspera(espera)}` : "Reintentar"}
                                <span className="sr-only"> · {s.nombre}</span>
                            </Boton>
                        </>
                    )}
                </Nota>
            ) : g.clientes.length === 0 ? (
                <Nota>{g.confirmado ? "Ningún cliente coincide en este servidor." : "No llegaron clientes de este servidor."}</Nota>
            ) : (
                <>
                    <ListaOpciones
                        variante="filas"
                        etiqueta={`Clientes de ${s.nombre}`}
                        activa={abierto}
                        opciones={g.clientes.map((c) => ({ valor: claveExterno(refDeFila(c)), texto: `${c.nombre}, ${c.codigo}, ${c.empresa.nombre}`, contenido: <Fila cliente={c} repetido={enOtraEmpresa(c, g.clientes)} /> }))}
                        alElegir={(clave) => {
                            const c = g.clientes.find((x) => claveExterno(refDeFila(x)) === clave);
                            if (c) alElegir(c);
                        }}
                    />
                    {s.truncado ? <Nota>Hay más en este servidor: escribe el nombre más completo, el teléfono o el código.</Nota> : null}
                </>
            )}
        </section>
    );
}

function Nota({ children }: { children: ReactNode }) {
    return <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm text-muted-foreground">{children}</div>;
}

function Fila({ cliente: c, repetido }: { cliente: ClienteDirectorio; repetido: boolean }) {
    const estado = presentacionGeneral(c.estadoGeneral);
    const lugar = lugarDe(c);
    return (
        <span className={`grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 @3xl/directorio:items-center ${COLUMNAS}`} data-externo={claveExterno(refDeFila(c))}>
            <span className="grid min-w-0 gap-0.5">
                <span className="font-semibold break-words">{c.nombre}</span>
                <span className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted-foreground">
                    <span className="font-mono text-xs">{c.codigo}</span>
                    {c.telefonoFinal ? <TelefonoOculto final={c.telefonoFinal} /> : null}
                </span>
                {repetido ? (
                    <span className="inline-flex items-center gap-1.5 text-[0.8125rem] text-info">
                        <Copy aria-hidden className="size-3.5 shrink-0" />
                        Mismo cliente en otra empresa
                    </span>
                ) : null}
            </span>
            <span>{estado ? <InsigniaEstado tono={estado.tono} icono={estado.icono} texto={estado.texto} /> : null}</span>
            <span className="col-span-2 grid min-w-0 text-[0.8125rem] @3xl/directorio:col-span-1">
                <span className="font-medium break-words">{c.empresa.nombre}</span>
                <span className="text-muted-foreground">{textoServicios(c)}</span>
            </span>
            <span className="col-span-2 min-w-0 text-[0.8125rem] break-words text-muted-foreground @3xl/directorio:col-span-1">{lugar ?? "Sin municipio ni zona"}</span>
        </span>
    );
}
