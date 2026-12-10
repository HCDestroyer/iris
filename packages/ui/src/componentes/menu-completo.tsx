"use client";

import { Modal } from "@heroui/react";
import { ChevronRight, SearchX, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-aria-components";
import { coincideBusqueda, cn } from "../utilidades";
import { Boton } from "./boton";
import { CampoBusqueda } from "./campo-busqueda";
import { FOCO, PUNTO_CONTADOR, textoContadorIsla, type EntradaIsla, type GrupoIsla } from "./menu-isla";

/*
 * «Más» del teléfono a pantalla completa (Argos `MarcoMovil`, fase 4 del rediseño): el `Modal` de
 * HeroUI a toda la pantalla, con su título, la «X» y un buscador arriba. Debajo, la fila de la cuenta
 * (abre el cajón del perfil: «Más» y el cajón se conectan, no se funden), el menú agrupado **sin** lo
 * que ya está en la barra de navegación, lo `extra` («Mis vistas») y, al final y separado, «Ajustes».
 * Al buscar, la lista se vuelve plana (con su grupo debajo) y suma lo de `buscarMas` (las pantallas
 * de Ajustes). Filas de 48 px. Escape, la «X» y elegir una entrada la cierran.
 */

export type PropsMenuCompleto = {
    abierto: boolean;
    alCambiar: (abierto: boolean) => void;
    /** Grupos del menú (los mismos de la isla), ya sin lo que está en la barra de navegación. */
    grupos: readonly GrupoIsla[];
    titulo?: string;
    /** Fila de la cuenta (`FilaCuentaMenu`), arriba de todo. */
    cuenta?: ReactNode;
    /** Bajo los grupos («Mis vistas»); no se muestra mientras se busca. */
    extra?: ReactNode;
    /** Otros resultados del buscador (p. ej. las pantallas de Ajustes), solo mientras se busca. */
    buscarMas?: (texto: string) => readonly (EntradaIsla & { grupo: string })[];
    placeholder?: string;
};

function Fila({ entrada: e, grupo, alElegir }: { entrada: EntradaIsla; grupo?: string | undefined; alElegir: () => void }) {
    const Icono = e.icono;
    return (
        <Link
            href={e.href}
            aria-current={e.actual ? "page" : undefined}
            data-slot="entrada-menu-completo"
            onPress={alElegir}
            className={cn(
                "flex min-h-12 min-w-0 items-center gap-3 rounded-2xl px-3 py-2 text-[0.9375rem] font-medium",
                e.actual ? "bg-primario-suave font-semibold text-primario-texto" : "text-foreground hover:bg-[var(--iris-relleno)]",
                FOCO,
            )}
        >
            <Icono aria-hidden className={cn("size-5 shrink-0", e.actual ? "text-primario-texto" : "text-[var(--iris-texto-apagado)]")} />
            <span className="grid min-w-0 flex-1">
                <span className="truncate">{e.etiqueta}</span>
                {grupo ? <span className="truncate text-xs font-normal text-[var(--iris-texto-apagado)]">{grupo}</span> : null}
            </span>
            {e.proximamente ? <span className="text-xs font-normal text-[var(--iris-texto-apagado)]">Pronto</span> : null}
            {e.contador !== undefined && e.contador > 0 ? (
                <span data-slot="contador" className="inline-flex items-center gap-1.5 text-xs font-bold tabular-nums text-muted-foreground">
                    <span aria-hidden className={cn("size-2 rounded-full", PUNTO_CONTADOR[e.tonoContador ?? "marca"])} />
                    {textoContadorIsla(e.contador)}
                </span>
            ) : null}
        </Link>
    );
}

function Grupo({ grupo, alElegir }: { grupo: GrupoIsla; alElegir: () => void }) {
    const id = useId();
    return (
        <section className={cn("grid gap-0.5", grupo.alPie && "border-t border-border pt-3")}>
            <h3 id={id} className={cn("px-3 pb-1 text-[0.6875rem] font-bold tracking-[0.06em] text-[var(--iris-texto-apagado)] uppercase", grupo.tituloOculto && "sr-only")}>
                {grupo.etiqueta}
            </h3>
            <ul aria-labelledby={id} className="grid gap-0.5">
                {grupo.entradas.map((e) => (
                    <li key={e.href}>
                        <Fila entrada={e} alElegir={alElegir} />
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** «Más» a pantalla completa (teléfono). */
export function MenuCompleto({ abierto, alCambiar, grupos, titulo = "Más", cuenta, extra, buscarMas, placeholder = "Buscar en el menú y en Ajustes…" }: PropsMenuCompleto) {
    const [texto, setTexto] = useState("");
    const idResultados = useId();
    const cambiar = (a: boolean) => {
        if (!a) setTexto("");
        alCambiar(a);
    };
    const cerrar = () => cambiar(false);
    const buscando = texto.trim().length > 0;
    const resultados = buscando
        ? [
              ...grupos.flatMap((g) => g.entradas.filter((e) => coincideBusqueda([e.etiqueta, e.etiquetaCorta, g.etiqueta], texto)).map((entrada) => ({ entrada, grupo: g.etiqueta }))),
              ...(buscarMas?.(texto) ?? []).map(({ grupo, ...entrada }) => ({ entrada, grupo })),
          ].filter((r, i, todos) => todos.findIndex((o) => o.entrada.href === r.entrada.href) === i)
        : [];
    const arriba = grupos.filter((g) => !g.alPie);
    const pie = grupos.filter((g) => g.alPie);
    return (
        <Modal.Backdrop isOpen={abierto} onOpenChange={cambiar} isDismissable variant="transparent" className="z-[55] data-exiting:animate-none data-exiting:transition-none">
            <Modal.Container placement="center" className="size-full p-0 data-exiting:animate-none motion-reduce:animate-none">
                <Modal.Dialog
                    data-slot="menu-completo"
                    className="fixed inset-0 m-0 flex h-dvh max-h-none w-full max-w-none flex-col gap-0 rounded-none border-0 bg-background-secondary p-0 shadow-none"
                >
                    <header className="grid flex-none gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
                        <div className="flex items-center justify-between gap-2">
                            <Modal.Heading className="text-[1.375rem] leading-tight font-bold tracking-[-0.015em]">{titulo}</Modal.Heading>
                            <Boton variante="contorno" tamano="icono" aria-label={`Cerrar «${titulo}»`} title="Cerrar" onClick={cerrar} className="size-11 min-w-11 rounded-full">
                                <X />
                            </Boton>
                        </div>
                        <CampoBusqueda etiqueta="Buscar en el menú" etiquetaVisible={false} valor={texto} alCambiar={setTexto} placeholder={placeholder} controla={idResultados} />
                    </header>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
                        {buscando ? null : cuenta ? <div className="px-1 pb-3">{cuenta}</div> : null}
                        <nav aria-label="Principal" id={idResultados} className="grid min-w-0 gap-4">
                            {buscando ? (
                                resultados.length > 0 ? (
                                    <ul aria-label="Resultados" className="grid gap-0.5">
                                        {resultados.map(({ entrada, grupo }) => (
                                            <li key={entrada.href}>
                                                <Fila entrada={entrada} grupo={grupo} alElegir={cerrar} />
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p role="status" className="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
                                        <SearchX aria-hidden className="size-5" />
                                        Nada coincide con «{texto.trim()}».
                                    </p>
                                )
                            ) : (
                                <>
                                    {arriba.map((g) => (
                                        <Grupo key={g.id} grupo={g} alElegir={cerrar} />
                                    ))}
                                    {extra}
                                    {pie.map((g) => (
                                        <Grupo key={g.id} grupo={g} alElegir={cerrar} />
                                    ))}
                                </>
                            )}
                        </nav>
                    </div>
                </Modal.Dialog>
            </Modal.Container>
        </Modal.Backdrop>
    );
}

export type PropsFilaCuentaMenu = {
    nombre: string;
    /** «Supervisora · Kns Telecom». */
    detalle?: ReactNode;
    /** Avatar (con su punto de disponibilidad). */
    avatar: ReactNode;
    alPresionar: () => void;
};

/** La fila de la cuenta arriba de «Más»: abre el cajón del perfil (primero se cierra «Más»). */
export function FilaCuentaMenu({ nombre, detalle, avatar, alPresionar }: PropsFilaCuentaMenu) {
    return (
        <Boton
            variante="fantasma"
            data-slot="fila-cuenta-menu"
            aria-label={`Tu perfil: ${nombre}`}
            onClick={alPresionar}
            className="h-auto min-h-16 w-full justify-start gap-3 rounded-[var(--iris-radio-isla)] border border-border bg-[var(--iris-tarjeta)] px-3 py-2.5 text-left font-normal shadow-[var(--iris-sombra-flotante)] hover:bg-[var(--iris-relleno)]"
        >
            {avatar}
            <span className="grid min-w-0 flex-1 leading-snug">
                <span className="truncate text-[0.9375rem] font-bold">{nombre}</span>
                {detalle ? <span className="truncate text-xs text-muted-foreground">{detalle}</span> : null}
            </span>
            <ChevronRight aria-hidden className="text-[var(--iris-texto-apagado)]" />
        </Boton>
    );
}
