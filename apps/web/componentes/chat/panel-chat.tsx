"use client";

import { Aviso, Boton, cn, Dialogo, DialogoContenido, Globo, PanelLateral } from "@iris/ui";
import { textoContador } from "@iris/sync/chat";
import { Building2, ChevronRight, Maximize2, MessageCircle, MessageCircleOff, MessageCircleWarning, RotateCw, SquarePen } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { FiltroChat } from "@/lib/chat/presentacion";
import { IndicadorEnVivo } from "./comunes";
import { BotonCerrarPanel, ConversacionEquipo } from "./conversacion";
import { DialogoNuevoMensaje } from "./dialogos";
import { ListaChat } from "./lista";
import { mensajeDeError } from "@/lib/api/errores";
import { useSesion } from "@/lib/sesion";
import { useCambiarEmpresa } from "../selector-empresa";
import { useArranqueChat, useChatEquipo } from "./proveedor";

const ID_PANEL = "panel-chat-equipo";

const CLASE_BOTON = "relative size-11 min-w-11 rounded-full border border-border bg-[var(--iris-tarjeta)] p-0 text-muted-foreground shadow-[var(--iris-sombra-flotante)] md:size-11 [&_svg]:size-[1.125rem]";

/**
 * Ícono del chat del equipo en la barra superior, en todas las pantallas del panel. Número = lo que
 * pide actuar (directas sin leer y menciones, `GET /resumen`); un punto si solo hay mensajes nuevos.
 * Con `chat.ver` el ícono siempre se ve: mientras arranca, si no pudo arrancar o sin empresa activa,
 * apagado y diciendo por qué (nunca desaparece sin explicación). Sin `chat.ver`, no se muestra.
 */
export function BotonChatEquipo() {
    const chat = useChatEquipo();
    const arranque = useArranqueChat();
    const ruta = usePathname();
    if (!chat) return arranque ? <BotonChatNoDisponible arranque={arranque} /> : null;
    const n = chat.contadores.todas;
    const etiqueta = n > 0 ? `Chat del equipo: ${n === 1 ? "1 pide" : `${n} piden`} tu respuesta` : chat.punto ? "Chat del equipo: mensajes nuevos" : "Chat del equipo";
    // En la página Equipo el panel no hace falta: el ícono lleva a la misma.
    const enEquipo = ruta === "/equipo";
    return (
        <Globo texto="Chat del equipo">
            <Boton
                variante={chat.panel.abierto ? "contorno" : "secundario"}
                tamano="icono-sm"
                aria-label={etiqueta}
                aria-expanded={enEquipo ? undefined : chat.panel.abierto}
                aria-controls={chat.panel.abierto ? ID_PANEL : undefined}
                data-slot="boton-chat-equipo"
                data-estado="listo"
                className={cn(CLASE_BOTON, chat.panel.abierto && "border-primary text-primary")}
                onClick={() => (chat.panel.abierto ? chat.cerrarPanel() : chat.abrirPanel())}
            >
                <MessageCircle />
                {n > 0 ? (
                    <span aria-hidden data-slot="insignia-chat-equipo" className="absolute -top-1.5 -right-1.5 min-w-[1.125rem] rounded-full bg-primary px-1 text-center text-[0.625rem] leading-[1.125rem] font-bold text-primary-foreground ring-2 ring-background tabular-nums">
                        {textoContador(n)}
                    </span>
                ) : chat.punto ? (
                    <span aria-hidden data-slot="punto-chat-equipo" className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-primary ring-2 ring-background" />
                ) : null}
            </Boton>
        </Globo>
    );
}

type ArranqueChat = NonNullable<ReturnType<typeof useArranqueChat>>;

const NO_DISPONIBLE = {
    cargando: { icono: MessageCircle, globo: "Chat del equipo: abriendo…" },
    error: { icono: MessageCircleWarning, globo: "Chat del equipo: no se pudo abrir" },
    sin_empresa: { icono: MessageCircleOff, globo: "Chat del equipo: elige una empresa para usarlo" },
} as const;

/**
 * El ícono cuando el chat no está listo: apagado, con su globo y, al tocarlo, el motivo con lo que
 * se puede hacer (elegir la empresa o «Reintentar»). Mientras abre (un instante) no hace nada.
 */
function BotonChatNoDisponible({ arranque }: { arranque: ArranqueChat }) {
    const [abierto, setAbierto] = useState(false);
    const { icono: Icono, globo } = NO_DISPONIBLE[arranque.estado];
    const cargando = arranque.estado === "cargando";
    return (
        <>
            <Globo texto={globo}>
                <Boton
                    variante="secundario"
                    tamano="icono-sm"
                    aria-label={globo}
                    aria-haspopup={cargando ? undefined : "dialog"}
                    aria-busy={cargando || undefined}
                    data-slot="boton-chat-equipo"
                    data-estado={arranque.estado}
                    className={cn(CLASE_BOTON, "text-[var(--iris-texto-apagado)]", arranque.estado === "error" && "text-warning")}
                    onClick={cargando ? undefined : () => setAbierto(true)}
                >
                    <Icono />
                    {arranque.estado === "error" ? <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-warning ring-2 ring-background" /> : null}
                </Boton>
            </Globo>
            {cargando ? null : (
                <Dialogo open={abierto} onOpenChange={setAbierto}>
                    {abierto ? <MotivoChatNoDisponible arranque={arranque} alCerrar={() => setAbierto(false)} /> : null}
                </Dialogo>
            )}
        </>
    );
}

function MotivoChatNoDisponible({ arranque, alCerrar }: { arranque: ArranqueChat; alCerrar: () => void }) {
    const { empresas } = useSesion();
    const cambiar = useCambiarEmpresa();
    if (arranque.estado === "error") {
        const { titulo, detalle } = mensajeDeError(arranque.error);
        return (
            <DialogoContenido titulo="Chat del equipo" descripcion="No se pudo abrir el chat del equipo.">
                <Aviso
                    tono="error"
                    titulo={titulo}
                    accion={
                        <Boton
                            variante="secundario"
                            tamano="sm"
                            onClick={() => {
                                alCerrar();
                                arranque.reintentar();
                            }}
                        >
                            <RotateCw />
                            Reintentar
                        </Boton>
                    }
                >
                    {detalle}
                </Aviso>
            </DialogoContenido>
        );
    }
    if (empresas.length === 0) {
        return (
            <DialogoContenido titulo="Chat del equipo" descripcion="El chat del equipo es de cada empresa.">
                <Aviso tono="warning" titulo="No tienes empresas asignadas" icono={Building2}>
                    Pide a un administrador de Iris que te asigne la empresa en que trabajas.
                </Aviso>
            </DialogoContenido>
        );
    }
    return (
        <DialogoContenido titulo="Elige la empresa" descripcion="El chat del equipo es de cada empresa: elige en cuál quieres verlo.">
            <ul className="grid gap-2" aria-label="Empresas">
                {empresas.map((e) => (
                    <li key={e.id}>
                        <Boton
                            variante="secundario"
                            className="w-full justify-between"
                            onClick={() => {
                                alCerrar();
                                void cambiar(e.id);
                            }}
                        >
                            <span className="inline-flex min-w-0 items-center gap-2">
                                <Building2 aria-hidden />
                                <span className="truncate">{e.nombre}</span>
                            </span>
                            <ChevronRight aria-hidden />
                        </Boton>
                    </li>
                ))}
            </ul>
        </DialogoContenido>
    );
}

/** Panel lateral del chat (sin telón): la lista o una conversación, con «Atrás». */
export function PanelChatEquipo() {
    const chat = useChatEquipo();
    const router = useRouter();
    const ruta = usePathname();
    const [filtro, setFiltro] = useState<FiltroChat>("todas");
    const [busqueda, setBusqueda] = useState("");
    const [nuevo, setNuevo] = useState(false);

    // En la página Equipo el panel se cierra solo (la misma conversación ya está ahí).
    const cerrar = chat?.cerrarPanel;
    useEffect(() => {
        if (ruta === "/equipo") cerrar?.();
    }, [ruta, cerrar]);

    if (!chat) return null;
    const { panel } = chat;
    const abrirEnPagina = () => {
        chat.cerrarPanel();
        router.push(panel.conversacion !== null ? `/equipo?c=${panel.conversacion}` : "/equipo");
    };
    const botonPagina = (
        <Globo texto="Abrir en página">
            <Boton variante="fantasma" tamano="icono-sm" onClick={abrirEnPagina} aria-label="Abrir en página">
                <Maximize2 />
            </Boton>
        </Globo>
    );

    return (
        <>
            <PanelLateral id={ID_PANEL} abierto={panel.abierto} alCerrar={chat.cerrarPanel} etiqueta="Chat del equipo">
                {panel.conversacion === null ? (
                    <ListaChat
                        className="min-h-0 flex-1"
                        seleccionada={null}
                        filtro={filtro}
                        alFiltrar={setFiltro}
                        busqueda={busqueda}
                        alBuscar={setBusqueda}
                        alElegir={(id) => chat.elegirEnPanel(id)}
                        encabezado={
                            <div className="flex min-w-0 items-center gap-1.5">
                                <h2 className="text-lg font-bold" data-foco-inicial tabIndex={-1}>
                                    Equipo
                                </h2>
                                <IndicadorEnVivo estado={chat.enVivo} className="ml-1" />
                                <span className="flex-1" />
                                {chat.puedeEnviar ? (
                                    <Boton variante="fantasma" tamano="icono-sm" aria-label="Nuevo mensaje" onClick={() => setNuevo(true)}>
                                        <SquarePen />
                                    </Boton>
                                ) : null}
                                {botonPagina}
                                <BotonCerrarPanel alCerrar={chat.cerrarPanel} />
                            </div>
                        }
                    />
                ) : (
                    <ConversacionEquipo
                        id={panel.conversacion}
                        variante="panel"
                        alAtras={() => chat.elegirEnPanel(null)}
                        acciones={
                            <>
                                {botonPagina}
                                <BotonCerrarPanel alCerrar={chat.cerrarPanel} />
                            </>
                        }
                    />
                )}
            </PanelLateral>
            <DialogoNuevoMensaje abierto={nuevo} alCerrar={() => setNuevo(false)} alAbrir={(id) => {
                setNuevo(false);
                chat.elegirEnPanel(id);
            }} />
        </>
    );
}
