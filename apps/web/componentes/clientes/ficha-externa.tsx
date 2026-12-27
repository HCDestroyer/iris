"use client";

import { avisar, Boton, Cargando, Tarjeta, TarjetaContenido, TarjetaEncabezado, TarjetaTitulo } from "@iris/ui";
import { clasificarMarcado } from "@iris/telefono";
import { History, MapPin, Phone, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ErrorLectura } from "@/componentes/error-lectura";
import { puedeLlamar, useTelefono } from "@/componentes/telefono/proveedor";
import { useAhora } from "@/componentes/tickets/insignias";
import { api, resolver } from "@/lib/api/cliente";
import { haceTiempo } from "@/lib/datos/presentacion";
import { enlaceTel, telefonos as partirTelefonos, type Telefono } from "@/lib/datos/telefono";
import {
    claveExterno,
    contactoPropio,
    copiaVencida,
    enlaceHistorialExterno,
    errorExterno,
    lineaExterna,
    MemoriaRefresco,
    PERMISO_DIRECTORIO,
    refDeFicha,
    type ClienteExterno,
    type RefExterna,
    type Refresco,
} from "@/lib/directorio/directorio";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { useLectura } from "@/lib/lectura";
import { useSesion } from "@/lib/sesion";
import { consultaExterna } from "@/lib/tickets/filtros";
import type { Ticket } from "@/lib/tickets/sla";
import { Contacto } from "./datos-cliente-servicio";
import { AvisoSoloAtencion, DatosExternos, DireccionEnVivo, ErrorDirectorio, InsigniaServidor, InsigniaSoloAtencion, useEspera } from "./directorio";

/** Lo ya intentado en esta pestaña (solo en memoria): volver al ticket no repite una lectura rechazada. */
const memoria = new MemoriaRefresco();
/** Refrescos en curso, por persona y ticket: nunca dos a la vez (si la ficha se vuelve a montar, espera el mismo). */
const enCurso = new Map<string, Promise<Refresco>>();

type EstadoRefresco = { tipo: "nada" } | { tipo: "leyendo" } | { tipo: "listo"; resultado: Refresco["resultado"]; detalle: string | null; aMano: boolean } | { tipo: "error"; detalle: string };

/** Cómo terminó el refresco, para decirlo bajo los botones. null: no hay nada que decir. */
function textoRefresco(r: EstadoRefresco): string | null {
    if (r.tipo === "error") return `No se pudo actualizar: ${r.detalle}`;
    if (r.tipo !== "listo") return null;
    switch (r.resultado) {
        case "sin_permiso":
            return `Ves la última copia. ${r.detalle ?? "No tienes acceso a ese servidor en Argos."}`;
        case "no_disponible":
            return `Ves la última copia. ${r.detalle ?? "El servidor del cliente no respondió."}`;
        case "fuera_de_empresa":
            return `${r.detalle ?? "Este cliente ya no está en esa empresa de su servidor. Los datos son los últimos que leyó Iris"}.`;
        case "vigente":
            return r.aMano ? "Ya estaba al día: se leyó hace 15 minutos o menos." : null;
        default:
            return null;
    }
}

/**
 * El cliente de otro servidor Argos en la ficha del ticket (contrato §16.1): la copia que guarda Iris, sin
 * dirección. Al abrir se pide refrescarla solo si está vencida y la persona puede leerla; la dirección se
 * lee en vivo al pedirla y no se guarda en ningún lado.
 */
export function FichaExterna({ ticket, externo: x, alRefrescar }: { ticket: Ticket; externo: ClienteExterno; alRefrescar: (t: Ticket, resultado: Refresco["resultado"]) => void }) {
    const { yo, puede } = useSesion();
    const empresa = useEmpresaPantalla();
    const ahora = useAhora();
    const puedeLeer = puede([PERMISO_DIRECTORIO]) && !x.anonimizado;
    const persona = `${yo.usuario.id}:${yo.empresaActiva?.id ?? 0}`;
    // Al abrir: con la copia vencida se relee; si ya se intentó hace poco y no se pudo, se dice lo mismo sin repetirlo.
    const [refresco, setRefresco] = useState<EstadoRefresco>(() => {
        if (!puedeLeer || !copiaVencida(x, Date.now())) return { tipo: "nada" };
        const previo = memoria.vigente(persona, x, ticket.id, Date.now());
        return previo ? { tipo: "listo", resultado: previo.resultado, detalle: previo.detalle, aMano: false } : { tipo: "leyendo" };
    });
    const montada = useRef(true);
    useEffect(() => {
        montada.current = true;
        return () => {
            montada.current = false;
        };
    }, []);

    async function pedir(aMano: boolean) {
        const clave = `${persona}|${ticket.id}`;
        let peticion = enCurso.get(clave);
        if (!peticion) {
            peticion = resolver(api().POST("/api/v1/tickets/{id}/refrescar-cliente-externo", { params: { path: { id: ticket.id } }, headers: empresa.cabeceras })).finally(() => enCurso.delete(clave));
            enCurso.set(clave, peticion);
        }
        try {
            const r = await peticion;
            memoria.anotar(persona, x, ticket.id, r, Date.now());
            if (!montada.current || !empresa.vigente()) return;
            setRefresco({ tipo: "listo", resultado: r.resultado, detalle: r.detalle, aMano });
            if (aMano && r.resultado === "actualizado") avisar({ titulo: "Datos del cliente actualizados" });
            alRefrescar(r.ticket, r.resultado);
        } catch (e) {
            const m = errorExterno(e);
            if (montada.current) setRefresco({ tipo: "error", detalle: m.detalle ?? m.titulo });
        }
    }
    const alAbrir = useRef(refresco.tipo === "leyendo");
    useEffect(() => {
        if (!alAbrir.current) return;
        alAbrir.current = false;
        void pedir(false);
        // Solo al abrir la ficha (cada ticket monta la suya).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const propio = contactoPropio(ticket);
    const tels = partirTelefonos("telefono", x.telefono);
    const nota = textoRefresco(refresco);
    return (
        <Tarjeta data-testid="ficha-externa" data-anonimizado={x.anonimizado || undefined}>
            <TarjetaEncabezado>
                <TarjetaTitulo>Cliente</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3">
                <DatosExternos
                    nombre={x.nombre ?? "Cliente sin datos"}
                    servidor={x.servidorNombre}
                    codigo={x.codigo}
                    empresa={x.empresaNombre}
                    telefonos={tels}
                    correo={x.correo}
                    direccion={puedeLeer ? <Direccion key={claveExterno(x)} externo={x} /> : undefined}
                    servicio={x.servicio && !x.anonimizado ? lineaExterna(x.servicio) : null}
                />
                {x.anonimizado ? (
                    <p className="text-sm" data-testid="cliente-anonimizado">
                        Este cliente ya no existe en su servidor: Iris borró sus datos de este ticket.
                    </p>
                ) : (
                    <AvisoSoloAtencion />
                )}
                {propio ? (
                    <div className="grid gap-1.5" data-testid="contacto-del-ticket">
                        <span className="text-xs font-medium text-muted-foreground">Contacto escrito en el ticket</span>
                        <Contacto contacto={propio} vacio="" />
                    </div>
                ) : null}
                <div className="flex flex-wrap gap-3 empty:hidden">
                    {tels[0] ? <Llamar ticketId={ticket.id} telefono={tels[0]} nombre={x.nombre ?? "el cliente"} /> : null}
                    {puedeLeer ? (
                        <Boton variante="secundario" disabled={refresco.tipo === "leyendo"} onClick={() => {
                                setRefresco({ tipo: "leyendo" });
                                void pedir(true);
                            }}>
                            {refresco.tipo === "leyendo" ? <Cargando texto="Actualizando…" decorativo /> : <RefreshCw />}
                            {refresco.tipo === "leyendo" ? "Actualizando…" : "Actualizar"}
                        </Boton>
                    ) : null}
                </div>
                {nota ? (
                    <p role="status" className="text-[0.8125rem] text-muted-foreground" data-testid="nota-refresco">
                        {nota}
                    </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.8125rem] text-muted-foreground">
                    <Anteriores key={claveExterno(x)} ticketId={ticket.id} externo={x} />
                    {x.anonimizado ? null : <span data-testid="datos-leidos">Datos leídos {haceTiempo(x.leidoEn, Math.max(ahora, Date.parse(x.leidoEn)))}</span>}
                </div>
            </TarjetaContenido>
        </Tarjeta>
    );
}

/** La marca sin la copia (no debería pasar para una persona): se dice qué es y se muestra el contacto. */
export function FichaExternaSinCopia({ ticket }: { ticket: Ticket }) {
    return (
        <Tarjeta data-testid="ficha-externa">
            <TarjetaEncabezado>
                <TarjetaTitulo>Cliente</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido className="grid gap-3">
                <div className="flex flex-wrap gap-2">
                    <InsigniaServidor nombre="Otro servidor" />
                    <InsigniaSoloAtencion />
                </div>
                <Contacto contacto={ticket.contacto} vacio="Sin datos de contacto." />
                <AvisoSoloAtencion />
            </TarjetaContenido>
        </Tarjeta>
    );
}

/** «Ver dirección»: la lee en vivo. Queda solo en esta pantalla; al salir se pierde. */
function Direccion({ externo: x }: { externo: ClienteExterno }) {
    const empresa = useEmpresaPantalla();
    const { segundos, esperar } = useEspera();
    const [lectura, setLectura] = useState<{ tipo: "nada" } | { tipo: "leyendo" } | { tipo: "error"; error: unknown } | { tipo: "listo"; direccion: string | null; referencia: string | null }>({ tipo: "nada" });
    const control = useRef<AbortController | null>(null);
    useEffect(() => () => control.current?.abort(), []);

    async function leer() {
        control.current?.abort();
        const c = new AbortController();
        control.current = c;
        setLectura({ tipo: "leyendo" });
        const pedido = { servidorUid: x.servidorUid, empresaId: x.empresaId, clienteId: x.clienteId };
        try {
            const f = await resolver(api().POST("/api/v1/directorio/clientes/leer", { body: { ...pedido, nivel: "basica" }, headers: empresa.cabeceras, signal: c.signal }));
            if (c.signal.aborted) return;
            const valida = empresa.vigente() && claveExterno(refDeFicha(f)) === claveExterno(pedido);
            setLectura(valida ? { tipo: "listo", direccion: f.direccion, referencia: f.referencia } : { tipo: "nada" });
        } catch (error) {
            if (c.signal.aborted) return;
            const s = errorExterno(error).espera;
            if (s) esperar(s);
            setLectura({ tipo: "error", error });
        }
    }

    if (lectura.tipo === "listo") return <DireccionEnVivo direccion={lectura.direccion} referencia={lectura.referencia} />;
    if (lectura.tipo === "error") return <ErrorDirectorio error={lectura.error} titulo="No se pudo leer la dirección" espera={segundos} reintentar={() => void leer()} />;
    if (lectura.tipo === "leyendo") return <Cargando texto="Leyendo la dirección…" visible />;
    return (
        <Boton variante="enlace" tamano="sm" className="justify-self-start" onClick={() => void leer()}>
            <MapPin />
            Ver dirección
        </Boton>
    );
}

/**
 * «Llamar»: con el teléfono de Iris encendido y un número de Guatemala, por la extensión (el número lo pone
 * el servidor con la copia, y la llamada queda en el ticket); si no, el teléfono del aparato (`tel:`).
 */
function Llamar({ ticketId, telefono, nombre }: { ticketId: number; telefono: Telefono; nombre: string }) {
    const t = useTelefono();
    const [ocupado, setOcupado] = useState(false);
    const marcado = clasificarMarcado(telefono.e164 ?? telefono.original);
    if (puedeLlamar(t) && marcado.tipo === "externo") {
        return (
            <Boton
                disabled={ocupado}
                onClick={async () => {
                    setOcupado(true);
                    await t.llamar({ clave: "externo", etiqueta: telefono.mostrar, entrada: { ticketId, telefono: "principal" }, nombre, numero: telefono.mostrar });
                    setOcupado(false);
                }}
            >
                <Phone />
                Llamar
            </Boton>
        );
    }
    const href = enlaceTel(telefono);
    return href ? (
        <Boton asChild>
            <a href={href}>
                <Phone />
                Llamar
            </a>
        </Boton>
    ) : null;
}

const LIMITE_ANTERIORES = 50;

/** Los otros tickets del mismo cliente, con el enlace a la bandeja filtrada. */
function Anteriores({ ticketId, externo: x }: { ticketId: number | null; externo: RefExterna }) {
    const { puede } = useSesion();
    if (!puede(["tickets.ver"])) return null;
    return <ConteoAnteriores ticketId={ticketId} externo={x} />;
}

/** Los tickets que Iris ya tiene de ese cliente (vista rápida del Directorio). */
export function TicketsDelExterno({ externo }: { externo: RefExterna }) {
    return (
        <div className="text-[0.8125rem] empty:hidden">
            <Anteriores ticketId={null} externo={externo} />
        </div>
    );
}

function ConteoAnteriores({ ticketId, externo: x }: { ticketId: number | null; externo: RefExterna }) {
    const lectura = useLectura((signal) => resolver(api().GET("/api/v1/tickets", { params: { query: { ...consultaExterna(x), limit: LIMITE_ANTERIORES } }, signal })));
    if (lectura.estado === "cargando") return <Cargando texto="Leyendo sus tickets…" visible />;
    if (lectura.estado === "error") return <ErrorLectura error={lectura.error} que="los tickets anteriores" reintentar={lectura.reintentar} />;
    const otros = (lectura.datos.data ?? []).filter((t) => t.id !== ticketId);
    if (otros.length === 0) return <span data-testid="tickets-anteriores">{ticketId === null ? "Sin tickets anteriores" : "Sin otros tickets"}</span>;
    const mas = lectura.datos.nextCursor !== null;
    const anteriores = ticketId === null || otros.every((t) => t.id < ticketId);
    return (
        <Link href={enlaceHistorialExterno(x)} className="inline-flex items-center gap-1.5 text-primary underline-offset-4 hover:underline" data-testid="tickets-anteriores">
            <History aria-hidden className="size-3.5" />
            {`${otros.length}${mas ? " o más" : ""} ${otros.length === 1 && !mas ? (anteriores ? "ticket anterior" : "ticket más") : anteriores ? "tickets anteriores" : "tickets más"}`}
        </Link>
    );
}
