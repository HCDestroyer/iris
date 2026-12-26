"use client";

import type { Schema } from "@iris/contratos";
import { avisar, Aviso, Boton, Esqueleto, EstadoVacio, FilaLista, ListaFilas, ConfirmacionModal, MenuAcciones, SecuenciaAvance, type AccionMenu } from "@iris/ui";
import { BookOpen, Building2, Code, Eye, History, KeyRound, MessageCircle, Phone, Plus, Power, QrCode, Share2, SlidersHorizontal, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { EncabezadoPagina } from "@/componentes/encabezado-pagina";
import { ErrorLectura } from "@/componentes/error-lectura";
import { EstadoConexion } from "@/componentes/numeros/estado-conexion";
import { api, resolver } from "@/lib/api/cliente";
import { avisoEstado } from "@/lib/avisos";
import { formatearNumero, nombreUso } from "@/lib/conversaciones/presentacion";
import { resumirFranjas } from "@/lib/horarios/franjas";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { PERMISO_VER_LEGAL, leerDatosLegales } from "@/lib/legal/datos";
import { useLectura, type EstadoLectura } from "@/lib/lectura";
import { leerConexionMeta } from "@/lib/meta/api";
import { diasSinTelefono, etiquetaTipoConexion, plazoRestante, textoDesconexion } from "@/lib/meta/presentacion";
import { PERMISO_CONEXION_META } from "@/lib/meta/tipos";
import { activarCanal, leerCanales } from "@/lib/numeros/api";
import { presentarConexion } from "@/lib/numeros/conexion";
import { enlaceGuia } from "@/lib/numeros/guia";
import { deLaEmpresa, listaUsos, textoCompartido } from "@/lib/numeros/lista";
import { seccionesWhatsapp, type Leida } from "@/lib/numeros/secuencia";
import { propsCompletar } from "@/lib/secuencias";
import type { Canal } from "@/lib/numeros/tipos";
import { leerLista as leerPlantillas } from "@/lib/plantillas-whatsapp/api";
import { PERMISO_VER as PERMISO_VER_PLANTILLAS_WA } from "@/lib/plantillas-whatsapp/tipos";
import { useSesion } from "@/lib/sesion";

/**
 * Lo que muestra una fila. Con `mensajeria.configurar` viene de `GET /canales` (conexión, tipo,
 * préstamos); sin él, de `GET /conversaciones/canales` (sin datos de Meta).
 */
type Fila = Pick<Schema<"NumeroConversaciones">, "id" | "nombre" | "numero" | "usos" | "avisosEmpresa" | "colaId" | "horarioId" | "activo" | "prestadoPor"> & {
    meta: Pick<Canal, "conexion" | "tipoConexion" | "ultimoEcoEn" | "conectadoEn" | "desconectadoMotivo" | "compartidoCon" | "sincronizacion"> | null;
};

type Datos = { numeros: Fila[]; colas: Schema<"ColaConversaciones">[] | null; horarios: Schema<"Horario">[] | null };

/** Lo mínimo entre dos relecturas de fondo de la lista (al volver a la pestaña). */
const RELECTURA_MIN_MS = 20_000;

/** Una lectura que se hace solo con permiso (sin él, `null`: el paso queda «Sin comprobar»). */
function conPermiso<T>(permitido: boolean, lectura: EstadoLectura<T | null>): Leida<T> {
    if (!permitido) return null;
    if (lectura.estado !== "listo") return lectura as EstadoLectura<T>;
    return lectura.datos === null ? null : { estado: "listo", datos: lectura.datos };
}

/** De la lectura de la lista, una parte (los números, las colas o los horarios). */
function parte<T>(lectura: EstadoLectura<Datos>, elegir: (d: Datos) => T | null): Leida<T> {
    if (lectura.estado !== "listo") return lectura as EstadoLectura<T>;
    const v = elegir(lectura.datos);
    return v === null ? null : { estado: "listo", datos: v };
}

/**
 * «Números de WhatsApp» (Administración). Arriba, «Lista para atender por WhatsApp · N de 6»
 * (fase 3 del rediseño: datos legales → conexión con Meta → número → plantillas → horario → cola →
 * número configurado), calculado con lo que devuelve la API. Debajo, los números como lista: cada
 * fila abre la ficha del número (pestañas Conexión · Uso y horario · Llamadas · Compartir)
 * y su `⋯` lleva las mismas acciones, ya sin botones sueltos por fila. Un número prestado por otra
 * empresa dice de quién es y solo se ve su detalle (contrato §15.3).
 */
export function ListaNumeros() {
    const { yo, puede } = useSesion();
    const router = useRouter();
    const credenciales = puede(["mensajeria.configurar"]);
    const configurar = puede(["canales.configurar"]);
    // Prestar el número a otra empresa: solo administración (§15.3).
    const compartir = puede(["canales.prestar"]);
    // Voz E1: llamadas de WhatsApp por número (solo los conectados por la API).
    const llamadas = puede(["llamadas.configurar"]);
    const verPlantillas = puede([PERMISO_VER_PLANTILLAS_WA]);
    const conexionMeta = puede([PERMISO_CONEXION_META]);
    const verLegales = puede([PERMISO_VER_LEGAL]);
    // Colas y horarios se leen con `conversaciones.ver`; sin él, esos datos dicen «—».
    const verBandeja = puede(["conversaciones.ver"]);
    const empresaActiva = yo.empresaActiva?.id ?? null;
    const clave = useClaveIdempotencia();
    // «Activar» sale a Meta (vuelve a suscribir el número): nivel 1, con su resumen.
    const [porActivar, setPorActivar] = useState<Fila | null>(null);
    // La clave es de un número: al pedir activar otro, se estrena (con el mismo, el reintento la repite).
    const ultimoActivar = useRef<number | null>(null);
    const pedirActivar = (f: Fila) => {
        if (ultimoActivar.current !== f.id) clave.renovar();
        ultimoActivar.current = f.id;
        setPorActivar(f);
    };
    const leer = useCallback(
        async (signal?: AbortSignal): Promise<Datos> => {
            const [numeros, colas, horarios] = await Promise.all([
                credenciales
                    ? leerCanales(signal).then((cs) =>
                          deLaEmpresa(cs, empresaActiva).map(
                              (c): Fila => ({
                                  ...c,
                                  prestadoPor: c.prestadoPor,
                                  // El préstamo trae sus usos y su cola (§15.3).
                                  usos: c.prestamo?.usos ?? c.usos,
                                  colaId: c.prestamo ? c.prestamo.colaId : c.colaId,
                                  meta: {
                                      conexion: c.conexion,
                                      tipoConexion: c.tipoConexion,
                                      ultimoEcoEn: c.ultimoEcoEn,
                                      conectadoEn: c.conectadoEn,
                                      desconectadoMotivo: c.desconectadoMotivo,
                                      compartidoCon: c.compartidoCon,
                                      sincronizacion: c.sincronizacion,
                                  },
                              }),
                          ),
                      )
                    : resolver(api().GET("/api/v1/mensajeria/conversaciones/canales", { signal })).then((r) => (r.data ?? []).map((c): Fila => ({ ...c, meta: null }))),
                verBandeja ? resolver(api().GET("/api/v1/mensajeria/colas", { signal })).then((r) => r.data ?? []) : Promise.resolve(null),
                verBandeja ? resolver(api().GET("/api/v1/mensajeria/horarios", { signal })).then((r) => r.data ?? []) : Promise.resolve(null),
            ]);
            return { numeros, colas, horarios };
        },
        [credenciales, empresaActiva, verBandeja],
    );
    const lectura = useLectura(leer);
    const legales = useLectura((signal) => (verLegales ? leerDatosLegales(signal) : Promise.resolve(null)));
    const meta = useLectura((signal) => (conexionMeta ? leerConexionMeta(signal) : Promise.resolve(null)));
    const plantillas = useLectura((signal) => (verPlantillas ? leerPlantillas({}, signal).then((r) => r.conteos.activas) : Promise.resolve(null)));

    // Un envío rechazado marca el número («Token vencido», «Sin permiso en Meta») y el primero que
    // Meta acepta lo devuelve a «Conectado», sin pulsar «Probar» (§1.1): al volver a esta pestaña se
    // relee la lista, para no quedarse con un estado viejo. En silencio: si falla, queda lo que había.
    const { refrescar } = lectura;
    const ultimaRelectura = useRef(0);
    useEffect(() => {
        const alVerse = () => {
            // Como mucho una cada `RELECTURA_MIN_MS`, y nunca dos a la vez (lo cuida `refrescar`).
            if (document.visibilityState !== "visible" || Date.now() - ultimaRelectura.current < RELECTURA_MIN_MS) return;
            ultimaRelectura.current = Date.now();
            void refrescar({ silencioso: true });
        };
        document.addEventListener("visibilitychange", alVerse);
        return () => document.removeEventListener("visibilitychange", alVerse);
    }, [refrescar]);

    /** Si falla, el error queda dentro del modal (con «Volver» o reintentar con la misma clave). */
    async function activar(f: Fila) {
        try {
            await activarCanal(f.id, clave.actual());
            clave.renovar();
        } catch (e) {
            clave.trasError(e);
            throw e;
        }
        avisar({ titulo: avisoEstado(f.nombre, true) });
        lectura.reintentar();
    }

    const agregar = credenciales ? (
        <Boton asChild>
            <Link href="/administracion/numeros/nuevo">
                <Plus aria-hidden />
                Agregar número
            </Link>
        </Boton>
    ) : null;

    // «Lista para atender por WhatsApp»: los números de la secuencia son los propios de la empresa.
    const secciones = seccionesWhatsapp({
        legales: conPermiso(verLegales, legales),
        meta: conPermiso(conexionMeta, meta),
        numeros: credenciales
            ? parte(lectura, (d) => d.numeros.map((n) => ({ ...n, conexion: n.meta?.conexion ?? "sin_probar", usos: n.usos ?? [], tipoConexion: n.meta?.tipoConexion ?? "api" })))
            : null,
        plantillasAprobadas: conPermiso(verPlantillas, plantillas),
        horarios: parte(lectura, (d) => d.horarios),
        colas: parte(lectura, (d) => d.colas),
    }, { configura: configurar });
    const leyendo = [lectura, legales, meta, plantillas].some((l) => l.estado === "cargando");
    const secuencia = (
        <SecuenciaAvance
            titulo="Lista para atender por WhatsApp"
            secciones={secciones}
            cargando={leyendo}
            {...propsCompletar(secciones, (ruta) => router.push(ruta))}
            alReintentar={() => {
                for (const l of [lectura, legales, meta, plantillas]) if (l.estado === "error") l.reintentar();
            }}
        />
    );

    let contenido: ReactNode;
    let descripcion = "Números conectados por la API oficial de Meta (WhatsApp Cloud API) o con QR";
    if (lectura.estado === "cargando") {
        contenido = (
            <div className="grid gap-2" aria-busy="true">
                <span className="sr-only" role="status">
                    Cargando números…
                </span>
                <Esqueleto className="h-20" />
                <Esqueleto className="h-20" />
            </div>
        );
    } else if (lectura.estado === "error") {
        contenido = <ErrorLectura error={lectura.error} reintentar={lectura.reintentar} que="los números" />;
    } else {
        const { numeros, colas, horarios } = lectura.datos;
        const prestados = numeros.filter((n) => n.prestadoPor);
        const propios = numeros.filter((n) => !n.prestadoPor);
        const activos = propios.filter((n) => n.activo).length;
        const inactivos = propios.length - activos;
        const compartidos = propios.filter((n) => (n.meta?.compartidoCon ?? 0) > 0).length;
        const empresa = yo.empresaActiva?.nombre;
        if (numeros.length === 0) descripcion = "Conecta un número para recibir y contestar WhatsApp en la bandeja";
        else
            descripcion = [
                `${activos} ${activos === 1 ? "activo" : "activos"}${inactivos ? ` y ${inactivos} ${inactivos === 1 ? "desactivado" : "desactivados"}` : ""}${empresa ? ` de ${empresa}` : ""}`,
                prestados.length ? `${prestados.length} ${prestados.length === 1 ? "prestado" : "prestados"} por otra empresa` : null,
                compartidos ? `${compartidos} ${compartidos === 1 ? "compartido" : "compartidos"} con otras empresas` : null,
            ]
                .filter(Boolean)
                .join(" · ");
        contenido = (
            <div className="grid gap-3">
                {prestados.map((n) => (
                    <Aviso key={n.id} tono="info" icono={Building2} titulo={`${n.nombre} es de ${n.prestadoPor?.nombre}`} data-aviso-prestado={n.id}>
                        {empresa ?? "Tu empresa"} lo puede usar para {listaUsos(n.usos ?? [], nombreUso)}. Las credenciales, el horario y la conexión los administra{" "}
                        {n.prestadoPor?.nombre}.
                    </Aviso>
                ))}
                <ListaFilas
                    etiqueta="Números de WhatsApp"
                    vacio={
                        <EstadoVacio
                            icono={MessageCircle}
                            titulo="Todavía no hay números de WhatsApp"
                            descripcion="Conéctalo con QR si ya lo usas en la app WhatsApp Business, o con los datos de la API de tu app de Meta."
                            accion={
                                <div className="flex flex-wrap justify-center gap-2">
                                    <Boton asChild variante="contorno">
                                        <Link href={enlaceGuia()}>
                                            <BookOpen aria-hidden />
                                            Ver la guía
                                        </Link>
                                    </Boton>
                                    {agregar}
                                </div>
                            }
                        />
                    }
                >
                    {numeros.map((n) => (
                        <FilaNumero
                            key={n.id}
                            n={n}
                            colas={colas}
                            horarios={horarios}
                            permisos={{ credenciales, configurar, llamadas, compartir }}
                            activar={() => pedirActivar(n)}
                            ir={(ruta) => router.push(ruta)}
                        />
                    ))}
                </ListaFilas>
            </div>
        );
    }

    const hayNumeros = lectura.estado === "listo" && lectura.datos.numeros.length > 0;
    return (
        <>
            <EncabezadoPagina titulo="Números de WhatsApp" descripcion={descripcion} acciones={hayNumeros ? agregar : null} />
            <div className="grid gap-4">
                {secuencia}
                {contenido}
            </div>
            <ConfirmacionModal
                open={porActivar !== null}
                onOpenChange={(a) => !a && setPorActivar(null)}
                icono={Power}
                titulo={`¿Activar ${porActivar?.nombre ?? "el número"}?`}
                resumen={
                    porActivar
                        ? [
                              { etiqueta: "Número", valor: <span className="font-mono">{formatearNumero(porActivar.numero)}</span> },
                              ...(porActivar.meta ? [{ etiqueta: "Conexión", valor: etiquetaTipoConexion(porActivar.meta.tipoConexion) }] : []),
                              { etiqueta: "Uso", valor: (porActivar.usos ?? []).length > 0 ? listaUsos(porActivar.usos ?? [], nombreUso) : "Sin uso" },
                          ]
                        : []
                }
                efecto="Iris vuelve a enviar y recibir por WhatsApp con este número desde ya: los avisos y las conversaciones de sus usos salen por él."
                confirmar="Activar número"
                textoOcupado="Activando…"
                ejecutar={() => (porActivar ? activar(porActivar) : undefined)}
            />
        </>
    );
}

/** Una línea con el uso, la cola y el horario del número (o «—» si no se pudieron ver). */
function detalleFila(n: Fila, colas: Datos["colas"], horarios: Datos["horarios"]): string {
    const partes: string[] = [formatearNumero(n.numero)];
    const usos = n.usos ?? [];
    if (n.avisosEmpresa) partes.push("Avisos de la empresa");
    if (usos.length > 0) partes.push(usos.map(nombreUso).join(", "));
    if (n.prestadoPor) partes.push(`De ${n.prestadoPor.nombre}`);
    else if (n.activo && colas && horarios) {
        const cola = colas.find((x) => x.id === n.colaId);
        const horario = horarios.find((h) => h.id === n.horarioId);
        partes.push(cola ? `Cola ${cola.nombre}` : "Sin cola");
        partes.push(horario ? resumirFranjas(horario.franjas) : "Siempre abierto");
    }
    return partes.join(" · ");
}

function FilaNumero({
    n,
    colas,
    horarios,
    permisos,
    activar,
    ir,
}: {
    n: Fila;
    colas: Datos["colas"];
    horarios: Datos["horarios"];
    permisos: { credenciales: boolean; configurar: boolean; llamadas: boolean; compartir: boolean };
    activar: () => void;
    ir: (ruta: string) => void;
}) {
    const m = n.meta;
    const prestado = Boolean(n.prestadoPor);
    const qr = m?.tipoConexion === "qr";
    const desconectado = m?.conexion === "desconectado";
    const dias = qr && !desconectado && m ? diasSinTelefono(m.ultimoEcoEn, m.conectadoEn) : null;
    const historialVigente = qr && m?.sincronizacion ? !plazoRestante(m.sincronizacion.plazo).vencido : false;
    const base = `/administracion/numeros/${n.id}`;
    const pide = !prestado && m !== null && presentarConexion(m.conexion).credenciales;
    // La fila abre la ficha del número (su primera pestaña); prestado, su detalle; sin permisos, nada.
    const href = prestado
        ? permisos.credenciales
            ? `${base}/prestamo`
            : undefined
        : permisos.credenciales
          ? `${base}/${qr ? "conectado" : "credenciales"}`
          : permisos.configurar && n.activo
            ? `${base}/configurar`
            : undefined;
    const acciones: AccionMenu[] = prestado
        ? [{ id: "detalle", texto: "Ver detalle", icono: Eye, permitida: permisos.credenciales, alElegir: () => ir(`${base}/prestamo`) }]
        : [
              { id: "configurar", texto: "Configurar", icono: SlidersHorizontal, permitida: permisos.configurar && n.activo, alElegir: () => ir(`${base}/configurar`) },
              { id: "credenciales", texto: "Credenciales", icono: KeyRound, permitida: permisos.credenciales && !qr, alElegir: () => ir(`${base}/credenciales`) },
              { id: "llamadas", texto: "Llamadas", icono: Phone, permitida: permisos.llamadas && n.activo && !qr, alElegir: () => ir(`${base}/llamadas`) },
              { id: "compartir", texto: "Compartir", icono: Share2, permitida: permisos.compartir && n.activo && m !== null, alElegir: () => ir(`${base}/compartir`) },
              {
                  id: "historial",
                  texto: "Traer historial",
                  icono: History,
                  permitida: permisos.credenciales && qr && !desconectado && historialVigente,
                  alElegir: () => ir(`${base}/conectado`),
              },
              { id: "reconectar", texto: "Reconectar", icono: QrCode, permitida: permisos.credenciales && desconectado, alElegir: () => ir("/administracion/numeros/nuevo/qr") },
              {
                  id: "activar",
                  texto: "Activar",
                  icono: Power,
                  permitida: permisos.credenciales && !n.activo,
                  alElegir: activar,
              },
          ];
    const estado = prestado ? (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-info" data-insignia="prestado">
            <Building2 aria-hidden className="size-3.5" />
            Prestado por {n.prestadoPor?.nombre}
        </span>
    ) : m ? (
        <span className="grid justify-items-start gap-0.5 sm:justify-items-end">
            {dias !== null ? (
                <span className="inline-flex items-start gap-1.5 text-sm font-medium text-warning" data-aviso-telefono>
                    <Smartphone aria-hidden className="mt-0.5 size-4 shrink-0" />
                    Teléfono sin actividad {dias} días
                </span>
            ) : (
                <EstadoConexion conexion={m.conexion} />
            )}
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-tipo>
                {qr ? <QrCode aria-hidden className="size-3.5" /> : <Code aria-hidden className="size-3.5" />}
                {etiquetaTipoConexion(m.tipoConexion)}
            </span>
            {m.compartidoCon > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-insignia="compartido">
                    <Share2 aria-hidden className="size-3.5" />
                    {textoCompartido(m.compartidoCon)}
                </span>
            ) : null}
            {desconectado ? <span className="text-xs text-muted-foreground">{textoDesconexion(m.desconectadoMotivo)}</span> : null}
            {dias === null && (m.conexion === "token_invalido" || m.conexion === "sin_permiso") ? (
                <span className="text-xs text-muted-foreground" data-slot="consecuencia-conexion">
                    WhatsApp está rechazando los mensajes de este número.
                </span>
            ) : null}
            {dias !== null ? <span className="text-xs text-muted-foreground">Meta lo desconecta a los 14 días sin uso. Abre la app en el teléfono.</span> : null}
        </span>
    ) : null;
    return (
        <FilaLista
            data-numero={n.id}
            data-tipo-conexion={m?.tipoConexion}
            titulo={n.nombre}
            detalle={detalleFila(n, colas, horarios)}
            icono={qr ? QrCode : MessageCircle}
            // Si pide credenciales (token vencido, sin permiso…), el ícono de la fila va en rojo, como su estado.
            tonoIcono={pide ? "peligro" : n.activo ? "marca" : "neutro"}
            data-pide-credenciales={pide ? "true" : undefined}
            {...(href ? { href } : {})}
            extremo={estado}
            extremoTelefono="debajo"
            menu={<MenuAcciones etiqueta={`Acciones de ${n.nombre}`} acciones={acciones} />}
            className={n.activo ? undefined : "text-muted-foreground"}
        />
    );
}
