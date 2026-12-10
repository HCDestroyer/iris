"use client";

import {
    avisar,
    Aviso,
    Boton,
    Campo,
    CampoSelector,
    Casilla,
    ConfirmacionModal,
    Dialogo,
    DialogoContenido,
    DialogoPie,
    Esqueleto,
    EstadoVacio,
    FilaLista,
    InsigniaEstado,
    ListaFilas,
    MenuAcciones,
    SecuenciaAvance,
    Tarjeta,
    TarjetaContenido,
    TarjetaEncabezado,
    TarjetaTitulo,
} from "@iris/ui";
import { CircleAlert, CircleCheck, CircleDashed, CircleX, Copy, Headset, History, Info, Monitor, Pencil, Plug, Plus, Power, PowerOff, RefreshCw, Settings2, ShieldCheck, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { rutaExtension, TarjetaGrupos, TarjetaTelefono } from "@/componentes/telefono/administracion";
import { ErrorLectura } from "@/componentes/error-lectura";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { activarCentralita, asignarExtension, confirmarHuella, desactivarCentralita, leerCentralita, leerCopiables, leerExtensiones, personasParaExtension, probarCentralita, quitarExtension } from "@/lib/centralita/api";
import { estadoConexion, huellaLegible, personasDeEmpresa, textoPrueba, textoSinCentralita, tituloAsignarExtension, tituloCentralita, ultimaSenal } from "@/lib/centralita/presentacion";
import { RUTA_CONEXION_CENTRALITA, seccionesCentralita } from "@/lib/centralita/secuencia";
import { propsCompletar } from "@/lib/secuencias";
import { PERMISO_ASIGNAR_EXTENSION, PERMISO_CONFIGURAR_CENTRALITA, type Centralita, type ExtensionCentralita, type PruebaCentralita } from "@/lib/centralita/tipos";
import { formatearFecha } from "@/lib/fechas";
import { estadoExtension } from "@/lib/telefono/administracion";
import { conClave, useClaveIdempotencia } from "@/lib/idempotencia";
import { useLectura, type Lectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";
import { PERMISO_VER_LLAMADAS } from "@/lib/voz/tipos";
import { CopiarConexion } from "./copiar-conexion";

const RUTA_CONEXION = RUTA_CONEXION_CENTRALITA;
const RUTA_HISTORIAL_LLAMADAS = "/administracion/integraciones/centralita/llamadas";

/** Lleva a una tarjeta de esta pantalla (el scroll va dentro del contenedor) y le pasa el foco. */
function irA(id: string) {
    const destino = document.getElementById(id);
    if (!destino) return;
    destino.scrollIntoView({ behavior: "smooth", block: "start" });
    destino.focus({ preventScroll: true });
}

/**
 * `/administracion/integraciones/centralita` (E4a, contratos/voz.md §3.12): la centralita Issabel de
 * la empresa. Arriba, «Centralita lista · N de 5» (fase 3 del rediseño: conectar → probar → encender
 * → teléfono en Iris → extensiones), calculado con lo que devuelve la API. Debajo, el estado de la
 * conexión (un punto si todo va bien; crece solo si hay que actuar), «Probar conexión», encender o
 * apagar, el teléfono y la lista de extensiones con su `⋯`. Editar la conexión va en su propia
 * pantalla (más de 3 campos); la primera vez es un asistente por pasos.
 */
export function PaginaCentralita() {
    const { puede, yo } = useSesion();
    const configura = puede([PERMISO_CONFIGURAR_CENTRALITA]);
    // La centralita es de la empresa activa del selector: la pantalla dice cuál es.
    const empresa = yo.empresaActiva?.nombre ?? null;
    const lectura = useLectura((signal) => leerCentralita(signal));
    if (lectura.estado === "cargando") return <Esqueleto className="h-48" />;
    if (lectura.estado === "error") return <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="la centralita" />;
    const c = lectura.datos;
    if (!c) {
        return (
            <>
                <EncabezadoPagina titulo={tituloCentralita(empresa)} descripcion="Cuando suene la extensión de alguien de tu equipo, Iris le muestra quién llama." />
                <div className="grid gap-4">
                    <SinCentralita empresa={empresa} configura={configura} alCambiar={() => void lectura.refrescar({ silencioso: true })} />
                    <SecuenciaAvance
                        titulo="Centralita lista"
                        secciones={seccionesCentralita(null, null, { configura })}
                        ocultarCompletar
                    />
                    {configura ? null : (
                        <p className="text-sm text-muted-foreground" data-slot="nota-sin-permiso">
                            Pide a un administrador que conecte la centralita.
                        </p>
                    )}
                    <Aviso tono="info" titulo="Iris solo escucha la centralita">
                        No marca por ella, no graba y no cambia nada en tu Issabel. Necesitas un usuario AMI de solo lectura: el primer paso trae la guía para quien la administra.
                    </Aviso>
                </div>
            </>
        );
    }
    return <ConCentralita centralita={c} empresa={empresa} configura={configura} asigna={puede([PERMISO_ASIGNAR_EXTENSION])} alCambiar={() => void lectura.refrescar({ silencioso: true })} />;
}

/**
 * La empresa activa no tiene centralita (cada empresa tiene la suya aunque compartan la Issabel): lo dice
 * con su nombre y ofrece crearla o, si la persona opera en otra empresa que sí tiene, copiar su conexión
 * (la contraseña se copia en el servidor, nunca pasa por el navegador).
 */
function SinCentralita({ empresa, configura, alCambiar }: { empresa: string | null; configura: boolean; alCambiar: () => void }) {
    const copiables = useLectura((signal) => (configura ? leerCopiables(signal) : Promise.resolve([])));
    const [copiar, setCopiar] = useState(false);
    const origenes = copiables.estado === "listo" ? copiables.datos : [];
    return (
        <Tarjeta data-slot="sin-centralita">
            <EstadoVacio
                icono={Headset}
                titulo={empresa ? `${empresa} no tiene centralita` : "Esta empresa no tiene centralita"}
                descripcion={textoSinCentralita(configura && origenes.length > 0)}
                accion={
                    configura ? (
                        <div className="flex flex-wrap justify-center gap-2">
                            <Boton asChild>
                                <Link href={RUTA_CONEXION}>
                                    <Plus />
                                    {empresa ? `Crear la centralita de ${empresa}` : "Crear la centralita"}
                                </Link>
                            </Boton>
                            {origenes.length > 0 ? (
                                <Boton variante="secundario" onClick={() => setCopiar(true)}>
                                    <Copy />
                                    Copiar la conexión de otra empresa
                                </Boton>
                            ) : null}
                        </div>
                    ) : null
                }
            />
            {copiar ? (
                <CopiarConexion
                    empresa={empresa}
                    origenes={origenes}
                    alCerrar={() => setCopiar(false)}
                    alCopiar={() => {
                        setCopiar(false);
                        alCambiar();
                    }}
                />
            ) : null}
        </Tarjeta>
    );
}

function ConCentralita({ centralita: c, empresa, configura, asigna, alCambiar }: { centralita: Centralita; empresa: string | null; configura: boolean; asigna: boolean; alCambiar: () => void }) {
    const { puede } = useSesion();
    const extensiones = useLectura((signal) => (asigna ? leerExtensiones(c.id, signal).then((d) => d ?? []) : Promise.resolve<ExtensionCentralita[]>([])));
    const router = useRouter();
    const secciones = seccionesCentralita(c, asigna ? extensiones : null, {
        configura,
        irAConexion: () => irA("conexion-centralita"),
        ...(asigna ? { irAExtensiones: () => irA("extensiones-centralita") } : {}),
    });
    return (
        <>
            <EncabezadoPagina
                titulo={tituloCentralita(empresa)}
                descripcion={`${c.nombre} · Issabel · ventana de quién llama y teléfono en el panel`}
                acciones={
                    <>
                        {puede([PERMISO_VER_LLAMADAS]) ? (
                            <Boton variante="contorno" asChild>
                                <Link href={RUTA_HISTORIAL_LLAMADAS}>
                                    <History />
                                    Historial de llamadas
                                </Link>
                            </Boton>
                        ) : null}
                        {configura ? (
                            <Boton variante="contorno" asChild>
                                <Link href={RUTA_CONEXION}>
                                    <Pencil />
                                    Editar
                                </Link>
                            </Boton>
                        ) : null}
                    </>
                }
            />
            <div className="grid gap-4">
                <SecuenciaAvance
                    titulo="Centralita lista"
                    secciones={secciones}
                    cargando={asigna && extensiones.estado === "cargando"}
                    {...propsCompletar(secciones, router.push)}
                    alReintentar={() => {
                        alCambiar();
                        if (asigna) extensiones.reintentar();
                    }}
                />
                <Conexion centralita={c} configura={configura} alCambiar={alCambiar} />
                <TarjetaTelefono centralita={c} configura={configura} alCambiar={alCambiar} />
                {asigna ? <Extensiones centralita={c} empresa={empresa} lectura={extensiones} /> : null}
                {configura ? <TarjetaGrupos centralita={c} /> : null}
            </div>
        </>
    );
}

function Conexion({ centralita: c, configura, alCambiar }: { centralita: Centralita; configura: boolean; alCambiar: () => void }) {
    const [ahora, setAhora] = useState(() => Date.now());
    useEffect(() => {
        const t = window.setInterval(() => setAhora(Date.now()), 30_000);
        return () => window.clearInterval(t);
    }, []);
    const e = estadoConexion(c, ahora);
    const [prueba, setPrueba] = useState<PruebaCentralita | null>(null);
    const [ocupado, setOcupado] = useState(false);
    const [apagar, setApagar] = useState(false);
    // Encender empieza a escuchar la Issabel (sale del sistema): nivel 1, con su resumen.
    const [encender, setEncender] = useState(false);
    const claveEncender = useClaveIdempotencia();
    const claveApagar = useClaveIdempotencia();
    const [huella, setHuella] = useState(false);
    const [error, setError] = useState<unknown>(null);
    const senal = ultimaSenal(c, ahora);
    return (
        <Tarjeta id="conexion-centralita" tabIndex={-1} data-slot="conexion-centralita" className="scroll-mt-4 outline-none">
            <TarjetaEncabezado className="flex flex-row flex-wrap items-center gap-2">
                <TarjetaTitulo className="flex items-center gap-2">
                    <Plug aria-hidden className="size-4 text-muted-foreground" />
                    Conexión
                </TarjetaTitulo>
                <span className="ml-auto" data-slot="estado-centralita" data-estado={c.estado}>
                    {e.tono === "success" ? (
                        <span className="flex items-center gap-1.5 text-sm font-medium text-success">
                            <span aria-hidden className="size-2 rounded-full bg-current" />
                            {e.texto}
                        </span>
                    ) : (
                        <InsigniaEstado tono={e.tono} texto={e.texto} />
                    )}
                </span>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-4">
                {e.detalle && (e.tono === "warning" || e.tono === "error") ? (
                    <Aviso tono={e.tono} titulo={e.texto} data-slot="aviso-centralita-estado">
                        {e.detalle}
                        {configura && c.errorCodigo === "huella_cambiada" && c.huellaVista ? (
                            <div className="mt-2">
                                <Boton tamano="sm" variante="secundario" onClick={() => setHuella(true)}>
                                    Comparar y confirmar
                                </Boton>
                            </div>
                        ) : null}
                    </Aviso>
                ) : null}
                <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
                    {senal ? (
                        <>
                            <dt className="text-muted-foreground">Última señal</dt>
                            <dd>{senal}</dd>
                        </>
                    ) : null}
                    <dt className="text-muted-foreground">Dirección</dt>
                    <dd className="font-mono text-[0.8125rem] break-all">
                        {c.host} · puerto {c.puerto} (cifrado)
                    </dd>
                    <dt className="text-muted-foreground">Usuario AMI</dt>
                    <dd className="font-mono text-[0.8125rem] break-all">{c.usuario}</dd>
                    <dt className="text-muted-foreground">Contraseña</dt>
                    <dd>{c.secretoGuardadoEn ? `Guardada el ${formatearFecha(c.secretoGuardadoEn)?.slice(0, 10)}` : "Sin guardar"}</dd>
                    <dt className="text-muted-foreground">Permisos</dt>
                    <dd>
                        {c.probadaEn ? (
                            <span className="flex items-center gap-1.5 text-success">
                                <ShieldCheck aria-hidden className="size-4" />
                                Solo lectura, comprobado
                            </span>
                        ) : (
                            <span className="flex items-center gap-1.5 text-muted-foreground" data-slot="permisos-sin-probar">
                                <CircleDashed aria-hidden className="size-4" />
                                Sin probar
                            </span>
                        )}
                    </dd>
                </dl>
                {prueba ? <ResultadoPrueba prueba={prueba} /> : null}
                {error ? (
                    <Aviso tono="error" titulo="No se pudo">
                        {mensajeDeError(error).titulo}
                    </Aviso>
                ) : null}
                {configura ? (
                    <div className="flex flex-wrap gap-2">
                        <Boton
                            variante="secundario"
                            disabled={ocupado}
                            onClick={async () => {
                                setOcupado(true);
                                setError(null);
                                try {
                                    setPrueba(await probarCentralita(c.id));
                                    alCambiar();
                                } catch (err) {
                                    setError(err);
                                } finally {
                                    setOcupado(false);
                                }
                            }}
                        >
                            <RefreshCw />
                            Probar conexión
                        </Boton>
                        {c.activa ? (
                            <Boton variante="fantasma" disabled={ocupado} onClick={() => setApagar(true)}>
                                Apagar
                            </Boton>
                        ) : (
                            <Boton disabled={ocupado || !c.probadaEn} onClick={() => setEncender(true)}>
                                Encender
                            </Boton>
                        )}
                    </div>
                ) : null}
                {configura && !c.activa && !c.probadaEn ? <p className="text-sm text-muted-foreground">Prueba la conexión para poder encenderla.</p> : null}
            </TarjetaContenido>
            <ConfirmacionModal
                open={encender}
                onOpenChange={setEncender}
                icono={Power}
                titulo={`¿Encender ${c.nombre} en Iris?`}
                resumen={[
                    { etiqueta: "Dirección", valor: <span className="font-mono">{`${c.host}:${c.puerto}`}</span> },
                    { etiqueta: "Usuario AMI", valor: <span className="font-mono">{c.usuario}</span> },
                    { etiqueta: "Permisos", valor: "Solo lectura, comprobado" },
                ]}
                efecto="Iris empieza a escuchar las llamadas de la Issabel y a las personas con extensión les sale la ventana de quién llama."
                confirmar="Encender"
                textoOcupado="Encendiendo…"
                ejecutar={async () => {
                    await conClave(claveEncender, (k) => activarCentralita(c.id, c.version, k));
                    avisar({ titulo: "Centralita encendida" });
                    alCambiar();
                }}
            />
            <ConfirmacionModal
                open={apagar}
                onOpenChange={setApagar}
                peligro
                icono={PowerOff}
                titulo={`¿Apagar ${c.nombre} en Iris?`}
                resumen={[
                    { etiqueta: "Dirección", valor: <span className="font-mono">{`${c.host}:${c.puerto}`}</span> },
                    { etiqueta: "Estado", valor: e.texto },
                ]}
                efecto="Iris deja de escuchar: no salen ventanas ni se guardan llamadas. Issabel sigue funcionando igual."
                confirmar="Apagar"
                textoOcupado="Apagando…"
                ejecutar={async () => {
                    await conClave(claveApagar, (k) => desactivarCentralita(c.id, c.version, k));
                    avisar({ titulo: "Centralita apagada" });
                    alCambiar();
                }}
            />
            {huella && c.huellaVista ? <ConfirmarHuella centralita={c} alCerrar={() => setHuella(false)} alConfirmar={alCambiar} /> : null}
        </Tarjeta>
    );
}

export function ResultadoPrueba({ prueba }: { prueba: PruebaCentralita }) {
    const t = textoPrueba(prueba);
    return (
        <Aviso tono={t.tono === "success" ? "success" : "error"} titulo={t.titulo} data-slot="resultado-prueba" data-estado={prueba.estado}>
            {t.detalle}
        </Aviso>
    );
}

/** El certificado cambió: el admin compara la huella nueva con la de Issabel (1 casilla). */
function ConfirmarHuella({ centralita: c, alCerrar, alConfirmar }: { centralita: Centralita; alCerrar: () => void; alConfirmar: () => void }) {
    const [es, setEs] = useState(false);
    const [error, setError] = useState<unknown>(null);
    return (
        <Dialogo open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido titulo="Comparar el certificado" descripcion="Pide a quien administra Issabel la huella de su certificado y compárala.">
                <dl className="grid gap-1 text-sm">
                    <dt className="text-muted-foreground">Antes</dt>
                    <dd className="font-mono text-xs break-all">{huellaLegible(c.huellaTls)}</dd>
                    <dt className="mt-2 text-muted-foreground">Ahora</dt>
                    <dd className="font-mono text-xs break-all" data-slot="huella-nueva">
                        {huellaLegible(c.huellaVista)}
                    </dd>
                </dl>
                <Casilla etiqueta="Es la nueva huella de mi Issabel" checked={es} onChange={(e) => setEs(e.target.checked)} />
                {error ? (
                    <Aviso tono="error" titulo="No se pudo confirmar">
                        {mensajeDeError(error).titulo}
                    </Aviso>
                ) : null}
                <DialogoPie>
                    <Boton variante="fantasma" onClick={alCerrar}>
                        Cancelar
                    </Boton>
                    <Boton
                        disabled={!es}
                        onClick={async () => {
                            try {
                                await confirmarHuella(c.id, c.version, c.huellaVista ?? "");
                                avisar({ titulo: "Certificado confirmado: Iris vuelve a conectarse" });
                                alConfirmar();
                                alCerrar();
                            } catch (e) {
                                setError(e);
                            }
                        }}
                    >
                        Confirmar y conectar
                    </Boton>
                </DialogoPie>
            </DialogoContenido>
        </Dialogo>
    );
}

/** Ícono y tono de la fila según el estado de la extensión (ícono + texto + color). */
const ICONO_EXTENSION = { success: CircleCheck, warning: CircleAlert, error: CircleX, info: Info, neutral: Monitor } as const;
const TONO_FILA = { success: "exito", warning: "atencion", error: "peligro", info: "info", neutral: "neutro" } as const;

/**
 * Las extensiones como lista (`ListaFilas`): cada fila abre su configuración (dónde contesta y la
 * credencial) y su `⋯` lleva «Configurar» y, al final y en rojo, «Quitar extensión».
 */
function Extensiones({ centralita: c, empresa, lectura }: { centralita: Centralita; empresa: string | null; lectura: Lectura<ExtensionCentralita[]> }) {
    const router = useRouter();
    const [asignar, setAsignar] = useState(false);
    const [quitar, setQuitar] = useState<ExtensionCentralita | null>(null);
    const claveQuitar = useClaveIdempotencia();
    // La clave es de una extensión: al abrir el modal con otra, se estrena (con la misma, el reintento la repite).
    const ultimaQuitar = useRef<number | null>(null);
    const pedirQuitar = (x: ExtensionCentralita) => {
        if (ultimaQuitar.current !== x.id) claveQuitar.renovar();
        ultimaQuitar.current = x.id;
        setQuitar(x);
    };
    const lista = lectura.estado === "listo" ? lectura.datos : [];
    const cabecera = (
        <div className="flex w-full min-w-0 flex-wrap items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-0.5">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                    <Users aria-hidden className="size-4 text-muted-foreground" />
                    Extensiones
                </h2>
                <p className="text-sm text-muted-foreground">Solo a estas personas les sale la ventana. «En Iris»: contestan y llaman desde el panel.</p>
            </div>
            <Boton tamano="sm" variante="secundario" onClick={() => setAsignar(true)}>
                <Plus />
                Asignar extensión
            </Boton>
        </div>
    );
    return (
        <div id="extensiones-centralita" tabIndex={-1} data-slot="extensiones-centralita" className="scroll-mt-4 outline-none">
            <ListaFilas
                etiqueta="Extensiones"
                cabecera={cabecera}
                vacio={
                    lectura.estado === "cargando" ? (
                        <Esqueleto className="h-24 w-full" />
                    ) : lectura.estado === "error" ? (
                        <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="las extensiones" />
                    ) : (
                        <EstadoVacio icono={Users} titulo="Nadie tiene extensión todavía" descripcion="Asigna la extensión de cada persona para que le salga la ventana de quién llama." />
                    )
                }
            >
                {lista.map((x) => {
                    const e = estadoExtension(x);
                    return (
                        <FilaLista
                            key={x.id}
                            data-slot="extension"
                            data-tipo={x.tipo}
                            titulo={x.usuarioNombre}
                            detalle={`Extensión ${x.extension} · ${e.donde}`}
                            icono={x.tipo === "escritorio" ? Monitor : Headset}
                            tonoIcono={TONO_FILA[e.tono]}
                            href={rutaExtension(x.id)}
                            extremo={<InsigniaEstado tono={e.tono} texto={e.texto} icono={ICONO_EXTENSION[e.tono]} className="max-w-full whitespace-normal sm:max-w-80" />}
                            extremoTelefono="debajo"
                            menu={
                                <MenuAcciones
                                    etiqueta={`Acciones de la extensión ${x.extension} de ${x.usuarioNombre}`}
                                    acciones={[
                                        { id: "configurar", texto: "Configurar", icono: Settings2, alElegir: () => router.push(rutaExtension(x.id)) },
                                        { id: "quitar", texto: "Quitar extensión", icono: Trash2, peligro: true, alElegir: () => pedirQuitar(x) },
                                    ]}
                                />
                            }
                        />
                    );
                })}
            </ListaFilas>
            {asignar ? (
                <AsignarExtension
                    centralita={c}
                    empresa={empresa}
                    alCerrar={() => setAsignar(false)}
                    alAsignar={() => {
                        setAsignar(false);
                        void lectura.refrescar({ silencioso: true });
                    }}
                />
            ) : null}
            <ConfirmacionModal
                open={quitar !== null}
                onOpenChange={(a) => !a && setQuitar(null)}
                peligro
                icono={Trash2}
                titulo={quitar ? `¿Quitar la extensión ${quitar.extension} de ${quitar.usuarioNombre}?` : ""}
                resumen={
                    quitar
                        ? [
                              { etiqueta: "Persona", valor: quitar.usuarioNombre },
                              { etiqueta: "Extensión", valor: quitar.extension },
                              { etiqueta: "Dónde contesta", valor: estadoExtension(quitar).donde },
                          ]
                        : []
                }
                efecto="Ya no le saldrá la ventana ni podrá contestar desde Iris. Sus llamadas anteriores se quedan."
                confirmar="Quitar extensión"
                textoOcupado="Quitando…"
                ejecutar={async () => {
                    if (!quitar) return;
                    await conClave(claveQuitar, (k) => quitarExtension(c.id, quitar.id, k));
                    avisar({ titulo: `Extensión ${quitar.extension} quitada` });
                    void lectura.refrescar({ silencioso: true });
                }}
            />
        </div>
    );
}

/** Persona y extensión: 2 campos, en un diálogo. */
function AsignarExtension({ centralita: c, empresa, alCerrar, alAsignar }: { centralita: Centralita; empresa: string | null; alCerrar: () => void; alAsignar: () => void }) {
    const { yo } = useSesion();
    const personas = useLectura((signal) => personasParaExtension(signal));
    const [usuario, setUsuario] = useState("");
    const [extension, setExtension] = useState("");
    const [error, setError] = useState<unknown>(null);
    const [enviando, setEnviando] = useState(false);
    const clave = useClaveIdempotencia();
    const extValida = /^[0-9]{2,8}$/.test(extension);
    // La lista del servidor trae a las personas de todas tus empresas; la extensión es de la empresa activa.
    const lista = personas.estado === "listo" ? personasDeEmpresa(personas.datos, yo.empresaActiva?.id) : [];
    return (
        <Dialogo open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido titulo={tituloAsignarExtension(empresa)}>
                <div className="grid gap-3">
                    <CampoSelector
                        etiqueta="Persona"
                        value={usuario}
                        onChange={(e) => setUsuario(e.target.value)}
                        disabled={personas.estado !== "listo"}
                        {...(empresa ? { ayuda: `Solo aparecen las personas de ${empresa}.` } : {})}
                    >
                        <option value="">{personas.estado === "cargando" ? "Cargando…" : "Elegir…"}</option>
                        {lista.map((p) => (
                            <option key={p.id} value={String(p.id)}>
                                {p.nombre}
                            </option>
                        ))}
                    </CampoSelector>
                    <Campo
                        etiqueta="Extensión"
                        inputMode="numeric"
                        value={extension}
                        onChange={(e) => setExtension(e.target.value.replace(/\D/g, "").slice(0, 8))}
                        ayuda="De 2 a 8 dígitos, como aparece en Issabel."
                        error={extension !== "" && !extValida ? "De 2 a 8 dígitos" : undefined}
                    />
                    {error ? (
                        <Aviso tono="error" titulo={error instanceof ErrorApi && error.estado === 409 ? "Ya está ocupada" : "No se pudo asignar"}>
                            {mensajeDeError(error).titulo}
                        </Aviso>
                    ) : null}
                </div>
                <DialogoPie>
                    <Boton variante="fantasma" onClick={alCerrar}>
                        Cancelar
                    </Boton>
                    <Boton
                        disabled={!usuario || !extValida || enviando}
                        onClick={async () => {
                            setEnviando(true);
                            setError(null);
                            try {
                                const x = await asignarExtension(c.id, Number(usuario), extension, clave.actual());
                                clave.renovar();
                                avisar({ titulo: `Extensión ${x.extension} asignada a ${x.usuarioNombre}` });
                                alAsignar();
                            } catch (e) {
                                clave.trasError(e);
                                setError(e);
                            } finally {
                                setEnviando(false);
                            }
                        }}
                    >
                        Asignar
                    </Boton>
                </DialogoPie>
            </DialogoContenido>
        </Dialogo>
    );
}
