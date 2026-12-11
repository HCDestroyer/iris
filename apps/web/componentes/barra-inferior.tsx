"use client";

import { BarraNavegacion, Boton, BotonBarra, DestinoBarra, MenuCompleto, MenuDesplegable, MenuDesplegableContenido, MenuDesplegableDisparador, MenuDesplegableElemento, PanelBarraAccion, useAntesDeSalir } from "@iris/ui";
import { Ellipsis, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { accesosIsla, alcanceDe, entradaActiva, MENU, type EntradaMenu } from "@/lib/menu";
import { useSesion } from "@/lib/sesion";
import { BotonAvisos, CREABLES } from "./barra-superior";

type Props = {
    /** Número junto a una entrada (por `href`), solo con datos leídos: en la barra es un punto. */
    contadores?: Readonly<Record<string, number | undefined>>;
    /** Hay tickets con el SLA vencido o en riesgo: el punto de Tickets va en ámbar. */
    urgentes: boolean;
    masAbierto: boolean;
    alCambiarMas: (abierto: boolean) => void;
    /** «Más» a pantalla completa: los grupos (sin lo de la barra), la fila de la cuenta, «Mis vistas» y el buscador. */
    mas: Omit<ComponentProps<typeof MenuCompleto>, "abierto" | "alCambiar">;
};

/** Inicio y los dos accesos del rol: lo que va en la barra (y por eso no se repite en «Más»). */
export function destinosBarra(permisos: Parameters<typeof accesosIsla>[0], alcance: Parameters<typeof accesosIsla>[1]): EntradaMenu[] {
    const inicio = MENU.find((e) => e.href === "/");
    return [...(inicio ? [inicio] : []), ...accesosIsla(permisos, alcance)];
}

/**
 * Barra de navegación del teléfono (debajo de 1024 px): una cápsula de vidrio flotante con
 * `Inicio · 2 accesos del rol · Avisos (con punto) · Más`. No es la isla dinámica (lo pendiente),
 * que va justo encima. Los avisos van aquí y no en el encabezado: un dato, una vez por pantalla.
 * «Más» abre el menú completo a pantalla completa, con buscador (no hay menú lateral).
 */
export function BarraInferior({ contadores, urgentes, masAbierto, alCambiarMas, mas }: Props) {
    const ruta = usePathname();
    const { permisos, yo } = useSesion();
    const activa = entradaActiva(ruta);
    const destinos = destinosBarra(permisos, alcanceDe(yo));
    // «Más» se marca cuando la pantalla abierta está ahí (no en la barra).
    const enMas = activa !== undefined && !destinos.some((e) => e.href === activa.href);
    return (
        <>
            {ruta === "/" ? <AccionInicio /> : null}
            <BarraNavegacion etiqueta="Accesos rápidos">
                {destinos.map((e) => (
                    <DestinoBarra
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
                <BotonAvisos forma="barra" />
                <BotonBarra icono={Ellipsis} etiqueta="Más" actual={enMas} aria-haspopup="dialog" aria-expanded={masAbierto} onClick={() => alCambiarMas(true)} />
            </BarraNavegacion>
            <MenuCompleto abierto={masAbierto} alCambiar={alCambiarMas} {...mas} />
        </>
    );
}

/**
 * La acción principal de Inicio en el teléfono: «Crear» en la barra de acción, encima de la de
 * navegación (lo que hacía el botón redondo «+»). Las listas tienen su «Nuevo…» en la pantalla; en
 * escritorio está en el encabezado.
 */
function AccionInicio() {
    const router = useRouter();
    const antesDeSalir = useAntesDeSalir();
    const { puede } = useSesion();
    const opciones = CREABLES.filter((c) => puede([c.permiso]));
    const unica = opciones.length === 1 ? opciones[0] : undefined;
    if (opciones.length === 0) return null;
    if (unica) {
        const Icono = unica.icono;
        return (
            <PanelBarraAccion etiqueta="Acción principal">
                <Boton asChild className="flex-1">
                    <Link href={unica.href}>
                        <Icono aria-hidden />
                        {unica.etiqueta}
                    </Link>
                </Boton>
            </PanelBarraAccion>
        );
    }
    return (
        <PanelBarraAccion etiqueta="Acción principal">
            <MenuDesplegable>
                <MenuDesplegableDisparador>
                    <Boton className="flex-1" aria-haspopup="menu">
                        <Plus aria-hidden />
                        Crear
                    </Boton>
                </MenuDesplegableDisparador>
                <MenuDesplegableContenido align="center">
                    {opciones.map((c) => (
                        <MenuDesplegableElemento key={c.href} icono={c.icono} onSelect={() => antesDeSalir(() => router.push(c.href))}>
                            {c.etiqueta}
                        </MenuDesplegableElemento>
                    ))}
                </MenuDesplegableContenido>
            </MenuDesplegable>
        </PanelBarraAccion>
    );
}
