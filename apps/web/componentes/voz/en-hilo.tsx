"use client";

import { avisar, Boton, cn, DialogoConfirmar } from "@iris/ui";
import { Clock, MessageSquare, Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, StickyNote, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { nuevaClaveIdempotencia } from "@/lib/api/cliente";
import { ErrorApi, mensajeDeError } from "@/lib/api/errores";
import { hora } from "@/lib/conversaciones/presentacion";
import { useSesion } from "@/lib/sesion";
import { colgarLlamada, desbloquearNumero } from "@/lib/voz/api";
import type { Mensaje } from "@/lib/conversaciones/tipos";
import { llamadaEnHilo, textoRafaga, type IconoLlamada, type TonoLlamada } from "@/lib/voz/presentacion";
import { PERMISO_CONFIGURAR_LLAMADAS, PERMISO_DESBLOQUEAR_NUMERO, PERMISO_LLAMAR } from "@/lib/voz/tipos";
import { PasoQueFaltaLlamadas, usePasoQueFalta } from "./paso-que-falta";
import { useDevoluciones } from "./devoluciones";
import { useVoz } from "./proveedor";

/** Hasta cuándo una perdida es «reciente»: se puede decir «No te sonó porque…» con el estado de ahora. */
const PERDIDA_RECIENTE_MS = 2 * 60_000;

const ICONO: Record<IconoLlamada, LucideIcon> = {
    contestada: PhoneIncoming,
    perdida: PhoneMissed,
    rechazada: PhoneOff,
    fuera_de_horario: Clock,
    en_curso: PhoneCall,
    fallida: TriangleAlert,
    saliente: PhoneOutgoing,
};

const CLASE: Record<TonoLlamada, { caja: string; icono: string }> = {
    ok: { caja: "border-border bg-card", icono: "bg-success/15 text-success" },
    error: { caja: "border-error/40 bg-error/[0.06]", icono: "bg-error/15 text-error" },
    aviso: { caja: "border-warning/40 bg-warning/[0.06]", icono: "bg-warning/15 text-warning" },
    info: { caja: "border-primary/40 bg-primary/[0.06]", icono: "bg-primary/15 text-primary" },
    neutro: { caja: "border-border bg-card", icono: "bg-elevated text-muted-foreground" },
};

/**
 * «Escribirle»: lleva el cursor a donde se le escribe al cliente. Con la ventana de 24 h cerrada
 * (una llamada sola no la abre) solo se puede mandar una plantilla: el foco va a ese botón.
 */
function irAlCompositor(conversacionId: number) {
    const campo = document.getElementById(`compositor-${conversacionId}`) ?? document.querySelector<HTMLElement>('[data-slot="compositor"] [data-slot="solo-plantilla"] button');
    campo?.scrollIntoView({ block: "nearest" });
    campo?.focus();
}

/**
 * Una llamada en el hilo (`tipo: "llamada"`): tarjeta centrada con icono + texto + color. La
 * perdida es la única en rojo y trae qué hacer: «Devolver la llamada» (E1b; si sigue pendiente y
 * esta persona puede llamar), «Escribirle» y «Descartar». Una saliente (`direccion: saliente`) dice
 * quién la hizo y, si el cliente no contestó, lo dice en ámbar: no hay nada que devolver.
 */
export function LlamadaEnHilo({ m }: { m: Mensaje }) {
    const dev = useDevoluciones();
    const voz = useVoz();
    const { yo, puede } = useSesion();
    const [colgando, setColgando] = useState(false);
    const [desbloqueando, setDesbloqueando] = useState(false);
    const paso = usePasoQueFalta();
    // La hora: la de «vuelve a sonar» (el botón se va solo al pasar) y la de una perdida reciente (pasado
    // el rato, ya no se afirma por qué no sonó). Se relee cada 30 s mientras haga falta.
    const [ahora, setAhora] = useState(() => Date.now());
    const conReloj = (m.llamada?.rafaga !== undefined && !m.llamada.rafaga.levantada) || m.llamada?.estado === "perdida";
    useEffect(() => {
        if (!conReloj) return;
        const id = window.setInterval(() => setAhora(Date.now()), 30_000);
        return () => window.clearInterval(id);
    }, [conReloj]);
    if (!m.llamada) return null;
    const l = m.llamada;
    const base = llamadaEnHilo(l);
    // Rechazada sola por la ráfaga: el motivo (con la hora, a quien configura llamadas) y no «La rechazó…».
    const rafaga = l.direccion === "entrante" && l.estado === "rechazada" && l.motivoFin === "limite" ? textoRafaga(l.rafaga, ahora, puede([PERMISO_CONFIGURAR_LLAMADAS])) : null;
    const v = rafaga ? { ...base, detalle: rafaga.detalle } : base;
    // El servidor dice si esta empresa puede (en un número prestado, la prestataria no).
    const puedeDesbloquear = rafaga?.vigente === true && l.rafaga?.puedeLevantar === true && puede([PERMISO_DESBLOQUEAR_NUMERO]);
    // Una entrante que me está sonando: «Contestar» también aquí. Si no me suena (o no me sonó) por un
    // paso que me falta, se dice cuál y se ofrece en un toque.
    const entrante = l.direccion === "entrante";
    const meSuena = entrante && l.estado === "sonando" && voz?.estado.fase === "sonando" && voz.estado.llamada.id === l.id;
    const faltaPaso = entrante && !meSuena && paso !== null && (l.estado === "sonando" || (l.estado === "perdida" && l.motivoFin !== "agente_salio")) ? paso : null;
    // Lo que falta se ve con el estado de AHORA: solo se afirma la causa mientras suena o en una perdida
    // reciente; en una vieja se dice lo de ahora («Ahora no te sonaría…»), sin inventar el pasado.
    const perdidaReciente = l.estado === "perdida" && ahora - Date.parse(m.creadoEn) < PERDIDA_RECIENTE_MS;
    const cuando = l.estado === "sonando" ? "No te está sonando" : perdidaReciente ? "No te sonó" : "Ahora no te sonaría";
    const Icono = ICONO[v.icono];
    const clase = CLASE[v.tono];
    const pendiente = l.estado === "perdida" ? dev?.deLlamada(l.id) : undefined;
    // Quien supervisa puede colgar la llamada viva de otra persona (la propia se cuelga en la barra).
    const deOtra = (l.estado === "en_curso" || l.estado === "conectando") && l.atendidaPor !== "asistente" && l.usuario !== undefined && l.usuario.id !== yo.usuario.id;
    const puedeColgar = deOtra && puede(["conversaciones.supervisar"]) && puede(["llamadas.colgar"]);
    return (
        <div
            data-mensaje={m.id}
            data-slot="llamada-hilo"
            data-estado={l.estado}
            data-direccion={l.direccion}
            data-tono={v.tono}
            className={cn("flex w-full max-w-[min(100%,26rem)] min-w-0 flex-col gap-2 self-center rounded-xl border p-3", clase.caja)}
        >
            <div className="flex min-w-0 items-center gap-2.5">
                <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", clase.icono)}>
                    <Icono className="size-4" />
                </span>
                <div className="grid min-w-0 flex-1">
                    <p className={cn("truncate text-[0.84375rem] font-semibold", v.tono === "error" && "text-error")}>{v.titulo}</p>
                    <p className="truncate text-xs text-muted-foreground">
                        {v.detalle ? `${v.detalle} · ` : ""}
                        <span className="tabular-nums">{hora(m.creadoEn)}</span>
                    </p>
                </div>
                {l.tieneNota ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Tiene una nota (está en el hilo como nota interna)">
                        <StickyNote aria-hidden className="size-3.5" />
                        <span className="sr-only">Tiene una nota</span>
                    </span>
                ) : null}
            </div>
            {meSuena && voz ? (
                <div className="flex flex-wrap gap-1.5">
                    <Boton tamano="sm" onClick={voz.contestar}>
                        <Phone />
                        Contestar
                    </Boton>
                </div>
            ) : null}
            {faltaPaso ? <PasoQueFaltaLlamadas paso={faltaPaso} cuando={cuando} /> : null}
            {puedeDesbloquear ? (
                <div className="flex flex-wrap gap-1.5">
                    <Boton variante="secundario" tamano="sm" onClick={() => setDesbloqueando(true)}>
                        <PhoneIncoming />
                        Dejar que vuelva a llamar
                    </Boton>
                    <DialogoConfirmar
                        open={desbloqueando}
                        onOpenChange={setDesbloqueando}
                        titulo="¿Dejar que este número vuelva a llamar?"
                        descripcion="Su próxima llamada vuelve a sonar ya, sin esperar los 10 minutos. Queda registrado que lo hiciste tú."
                        textoConfirmar="Dejar que vuelva a llamar"
                        textoCancelar="No por ahora"
                        alConfirmar={async () => {
                            try {
                                await desbloquearNumero(m.conversacionId, nuevaClaveIdempotencia());
                                avisar({ titulo: "Listo: su próxima llamada vuelve a sonar" });
                            } catch (e) {
                                avisar({ tono: "error", titulo: "No se pudo", descripcion: mensajeDeError(e).titulo });
                            }
                            setDesbloqueando(false);
                        }}
                    />
                </div>
            ) : null}
            {puedeColgar ? (
                <div className="flex flex-wrap gap-1.5">
                    <Boton variante="contornoPeligro" tamano="sm" onClick={() => setColgando(true)}>
                        <PhoneOff />
                        Colgar la llamada
                    </Boton>
                    <DialogoConfirmar
                        open={colgando}
                        onOpenChange={setColgando}
                        titulo={`¿Colgar la llamada de ${l.usuario?.nombre ?? "otra persona"}?`}
                        descripcion="Se corta ahora para el cliente y para quien la atiende. Queda registrado que la colgaste tú."
                        textoConfirmar="Colgar la llamada"
                        textoCancelar="No colgar"
                        peligro
                        alConfirmar={async () => {
                            try {
                                await colgarLlamada(l.id, nuevaClaveIdempotencia());
                                avisar({ titulo: "Llamada colgada" });
                            } catch (e) {
                                const yaTermino = e instanceof ErrorApi && (e.codigo === "llamada_terminada" || e.estado === 404);
                                avisar({ tono: yaTermino ? "info" : "error", titulo: yaTermino ? "La llamada ya había terminado" : "No se pudo colgar", ...(yaTermino ? {} : { descripcion: mensajeDeError(e).titulo }) });
                            }
                            setColgando(false);
                        }}
                    />
                </div>
            ) : null}
            {l.estado === "perdida" ? (
                <div className="flex flex-wrap gap-1.5">
                    {pendiente && voz && puede([PERMISO_LLAMAR]) ? (
                        <Boton tamano="sm" disabled={(voz.estado.fase !== "libre" && voz.estado.fase !== "aviso") || voz.comprobando(m.conversacionId)} onClick={() => voz.llamar({ id: m.conversacionId, titulo: pendiente.titulo || pendiente.numero }, { devolucionId: l.devolucionId ?? pendiente.id })}>
                            <PhoneOutgoing />
                            Devolver la llamada
                        </Boton>
                    ) : null}
                    <Boton variante="secundario" tamano="sm" onClick={() => irAlCompositor(m.conversacionId)}>
                        <MessageSquare />
                        Escribirle
                    </Boton>
                    {pendiente && dev?.puedeDescartar ? (
                        <Boton variante="fantasma" tamano="sm" onClick={() => dev.descartar(pendiente)}>
                            Descartar
                        </Boton>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
