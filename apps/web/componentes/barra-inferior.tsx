"use client";

import {
    BotonIsla,
    DestinoIsla,
    Hoja,
    HojaContenido,
    IslaDinamica,
    MenuDesplegable,
    MenuDesplegableContenido,
    MenuDesplegableDisparador,
    MenuDesplegableElemento,
    MenuDesplegableEtiqueta,
    useIslaCompacta,
} from "@iris/ui";
import { Ellipsis, Plus } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { accesosIsla, entradaActiva, MENU } from "@/lib/menu";
import { FICHAS_RECIENTES, type Reciente } from "@/lib/recientes";
import { useSesion } from "@/lib/sesion";
import { CREABLES } from "./barra-superior";

/** El contenedor que se desplaza en escritorio (en el teléfono se desplaza la página). */
const AREA_DE_TRABAJO = "#contenido";

/**
 * La acción principal de cada lista (la misma que la pantalla tiene arriba): la isla la ofrece
 * solo cuando no hay otro botón para lo mismo a la vista (un mismo dato, una vez por pantalla).
 */
const ACCION_DE_LISTA: Readonly<Record<string, string>> = {
    "/tickets": "/tickets/nuevo",
    "/ordenes": "/ordenes/nueva",
    "/comercial": "/comercial/nuevo",
};

/**
 * ¿Hay a la vista otro enlace a `href` (el botón de la pantalla o el acceso del encabezado)? No
 * cuenta lo que tapa el encabezado ni lo que está en la isla o en la barra de acción.
 */
function hayOtroVisible(href: string): boolean {
    // Lo que queda bajo el encabezado (en el teléfono el encabezado se va con la página).
    const encabezado = Math.max(0, document.querySelector('[data-slot="encabezado-panel"]')?.getBoundingClientRect().bottom ?? 0);
    for (const enlace of document.querySelectorAll(`a[href="${CSS.escape(href)}"]`)) {
        if (enlace.closest('[data-slot="isla-dinamica"], [data-slot="panel-barra-accion"]')) continue;
        const caja = enlace.getBoundingClientRect();
        if (caja.width === 0 || caja.height === 0) continue;
        // En el encabezado (el acceso «Ticket» u «Orden»): siempre a la vista.
        if (enlace.closest('[data-slot="encabezado-panel"]')) return true;
        if (caja.bottom > encabezado + 4 && caja.top < window.innerHeight) return true;
    }
    return false;
}

/** `hayOtroVisible`, al día con el desplazamiento, el tamaño de la ventana y lo que la pantalla pinta. */
function useOtroVisible(href: string | null): boolean {
    const [visible, setVisible] = useState(true);
    useEffect(() => {
        if (!href) return undefined;
        let pendiente = 0;
        const revisar = () => {
            if (pendiente) return;
            pendiente = requestAnimationFrame(() => {
                pendiente = 0;
                setVisible(hayOtroVisible(href));
            });
        };
        revisar();
        document.addEventListener("scroll", revisar, { capture: true, passive: true });
        window.addEventListener("resize", revisar);
        const cambios = new MutationObserver(revisar);
        cambios.observe(document.body, { childList: true, subtree: true });
        return () => {
            cancelAnimationFrame(pendiente);
            document.removeEventListener("scroll", revisar, { capture: true });
            window.removeEventListener("resize", revisar);
            cambios.disconnect();
        };
    }, [href]);
    return href ? visible : true;
}

type AccionPantalla = { tipo: "crear"; opciones: typeof CREABLES } | { tipo: "enlace"; creable: (typeof CREABLES)[number] };

/**
 * La acción principal de la pantalla (la que en el teléfono iba en `PanelBarraAccion`, ahora dentro
 * de la isla). En Inicio del teléfono, «Crear» (lo que hacía el botón redondo «+»; en escritorio ya
 * está en el encabezado); en Tickets, Órdenes y Comercial, su «Nuevo…», solo cuando el de la
 * pantalla ya no se ve (al bajar por la lista) y no hay otro a la vista («Ticket» y «Orden» del
 * encabezado en escritorio). En las fichas y los formularios la acción es de la pantalla.
 */
function useAccionPantalla(escritorio: boolean): AccionPantalla | null {
    const ruta = usePathname();
    const { puede } = useSesion();
    const opciones = CREABLES.filter((c) => puede([c.permiso]));
    const deLista = opciones.find((c) => c.href === ACCION_DE_LISTA[ruta]) ?? null;
    const otroVisible = useOtroVisible(deLista?.href ?? null);
    if (ruta === "/" && !escritorio && opciones.length > 0) {
        const unica = opciones.length === 1 ? opciones[0] : undefined;
        return unica ? { tipo: "enlace", creable: unica } : { tipo: "crear", opciones };
    }
    return deLista && !otroVisible ? { tipo: "enlace", creable: deLista } : null;
}

type Props = {
    /** Desde 1024 px (hay menú lateral). */
    escritorio: boolean;
    /** Bandeja y Equipo en escritorio: sin isla (su redactor va abajo y necesitan todo el alto). */
    anchoCompleto: boolean;
    /** Número junto a una entrada (por `href`), solo con datos leídos: en la isla es un punto. */
    contadores?: Readonly<Record<string, number | undefined>>;
    /** Hay tickets con el SLA vencido o en riesgo: el punto de Tickets va en ámbar. */
    urgentes: boolean;
    /** Las últimas fichas abiertas («Más» en escritorio). */
    recientes: readonly Reciente[];
    masAbierto: boolean;
    alCambiarMas: (abierto: boolean) => void;
    /** «Más» en el teléfono: el menú completo, la empresa, la cuenta y el tema (en una hoja). */
    children: ReactNode;
};

/**
 * Isla dinámica del panel (decisión del PM, dic. 2026): **la misma isla en el teléfono y en
 * escritorio**, una sola implementación: `acción principal · (Inicio) · 2 accesos del rol · Más`.
 * Flota abajo, se compacta al bajar y vuelve al subir. Inicio va solo en el teléfono (en escritorio
 * ya está en el menú lateral) y los avisos, en el encabezado (un mismo dato, una vez). «Más» abre en
 * el teléfono el menú completo en una hoja (no hay menú lateral) y en escritorio, las fichas
 * recientes (lo que el menú lateral no tiene).
 */
export function IslaPanel({ escritorio, anchoCompleto, contadores, urgentes, recientes, masAbierto, alCambiarMas, children }: Props) {
    const ruta = usePathname();
    const router = useRouter();
    const { permisos } = useSesion();
    const compacta = useIslaCompacta(AREA_DE_TRABAJO, ruta);
    const accion = useAccionPantalla(escritorio);
    if (escritorio && anchoCompleto) return null;
    const activa = entradaActiva(ruta);
    const inicio = escritorio ? undefined : MENU.find((e) => e.href === "/");
    const destinos = [...(inicio ? [inicio] : []), ...accesosIsla(permisos)];
    // «Más» se marca en el teléfono cuando la pantalla abierta está ahí (no en la isla).
    const enMas = !escritorio && activa !== undefined && !destinos.some((e) => e.href === activa.href);
    const otras = recientes.filter((r) => r.href !== ruta);
    return (
        <IslaDinamica etiqueta="Accesos rápidos" forma={escritorio ? "escritorio" : "telefono"} compacta={compacta}>
            {accion?.tipo === "enlace" ? (
                <BotonIsla principal icono={accion.creable.icono} etiqueta={accion.creable.etiqueta} onClick={() => router.push(accion.creable.href)} />
            ) : accion?.tipo === "crear" ? (
                <MenuDesplegable>
                    <MenuDesplegableDisparador>
                        <BotonIsla principal icono={Plus} etiqueta="Crear" aria-haspopup="menu" />
                    </MenuDesplegableDisparador>
                    <MenuDesplegableContenido align="start">
                        {accion.opciones.map((c) => (
                            <MenuDesplegableElemento key={c.href} icono={c.icono} onSelect={() => router.push(c.href)}>
                                {c.etiqueta}
                            </MenuDesplegableElemento>
                        ))}
                    </MenuDesplegableContenido>
                </MenuDesplegable>
            ) : null}
            {destinos.map((e) => (
                <DestinoIsla
                    key={e.href}
                    href={e.href}
                    etiqueta={e.etiqueta}
                    etiquetaCorta={e.etiquetaCorta}
                    icono={e.icono}
                    contador={contadores?.[e.href]}
                    tonoContador={e.href === "/tickets" && urgentes ? "atencion" : "marca"}
                    actual={activa?.href === e.href}
                />
            ))}
            {escritorio ? (
                <MenuDesplegable>
                    <MenuDesplegableDisparador>
                        <BotonIsla icono={Ellipsis} etiqueta="Más" aria-label={otras.length > 0 ? `Más: ${otras.length === 1 ? "1 ficha reciente" : `${otras.length} fichas recientes`}` : "Más"} />
                    </MenuDesplegableDisparador>
                    <MenuDesplegableContenido align="end" className="min-w-64">
                        <MenuDesplegableEtiqueta>Recientes</MenuDesplegableEtiqueta>
                        {otras.length === 0 ? (
                            <MenuDesplegableElemento disabled onSelect={() => undefined}>
                                Aquí aparecen las fichas que abras
                            </MenuDesplegableElemento>
                        ) : (
                            otras.map((r) => {
                                const ficha = FICHAS_RECIENTES[r.tipo];
                                return (
                                    <MenuDesplegableElemento key={r.href} icono={ficha.icono} textValue={`${ficha.etiqueta} ${r.nombre}`} onSelect={() => router.push(r.href)}>
                                        <span className="text-muted-foreground">{ficha.etiqueta}</span> {r.nombre}
                                    </MenuDesplegableElemento>
                                );
                            })
                        )}
                    </MenuDesplegableContenido>
                </MenuDesplegable>
            ) : (
                <Hoja open={masAbierto} onOpenChange={alCambiarMas}>
                    <BotonIsla icono={Ellipsis} etiqueta="Más" actual={enMas} aria-haspopup="dialog" aria-expanded={masAbierto} onClick={() => alCambiarMas(true)} />
                    <HojaContenido titulo="Más" lado="derecha" etiquetaCerrar="Cerrar «Más»">
                        {children}
                    </HojaContenido>
                </Hoja>
            )}
        </IslaDinamica>
    );
}
