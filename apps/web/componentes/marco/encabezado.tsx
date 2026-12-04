"use client";

import { BotonFlotante, IndicadorEstado, MenuDesplegable, MenuDesplegableContenido, MenuDesplegableDisparador, MenuDesplegableElemento, useAntesDeSalir } from "@iris/ui";
import { Activity, ClipboardPlus, Ellipsis, LifeBuoy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSesion } from "@/lib/sesion";
import { PERMISO_VER_SALUD, puntoSistema, RUTA_SALUD, textoSistema, useSaludSistema, useVeSistema } from "@/lib/sistema/salud";
import { CREABLES } from "../barra-superior";

/**
 * Los dos accesos rápidos del encabezado: crear ticket y crear orden (según permisos). Se llaman
 * como dicen («Ticket», «Orden»); «Nuevo ticket» va en su globo y en la pantalla de la lista.
 */
const ACCESOS = [
    { href: "/tickets/nuevo", texto: "Ticket", nombre: "Nuevo ticket", icono: LifeBuoy, permiso: "tickets.crear", acento: true },
    { href: "/ordenes/nueva", texto: "Orden", nombre: "Nueva orden", icono: ClipboardPlus, permiso: "ordenes.crear", acento: false },
] as const;

/**
 * Izquierda del encabezado (la cápsula «lo que haces», tras Buscar): los accesos rápidos «Ticket»
 * y «Orden» y «Más» con todo lo que se puede crear. Sin permiso para crear nada, no aparecen. En el
 * teléfono no van: crear está en la barra de acción de Inicio y de cada lista.
 */
export function AccesosRapidos() {
    const { puede } = useSesion();
    const router = useRouter();
    const antesDeSalir = useAntesDeSalir();
    const accesos = ACCESOS.filter((a) => puede([a.permiso]));
    const creables = CREABLES.filter((c) => puede([c.permiso]));
    if (creables.length === 0) return null;
    return (
        <div className="hidden items-center gap-1 lg:flex" data-slot="accesos-rapidos">
            {/* Dentro de la cápsula «lo que haces»: una línea separa Buscar de los accesos (IslasA2). */}
            <span aria-hidden className="mx-1 h-6 w-px bg-border" />
            {accesos.map((a) => {
                const Icono = a.icono;
                return (
                    <BotonFlotante key={a.href} asChild acento={a.acento} className="max-xl:w-10 max-xl:min-w-10 max-xl:justify-center max-xl:px-0">
                        <Link href={a.href} aria-label={a.texto} title={a.nombre} data-acceso={a.texto.toLowerCase()}>
                            <Icono aria-hidden />
                            <span className="hidden xl:inline">{a.texto}</span>
                        </Link>
                    </BotonFlotante>
                );
            })}
            <MenuDesplegable>
                <MenuDesplegableDisparador>
                    <BotonFlotante redondo aria-label="Crear" title="Crear">
                        <Ellipsis />
                    </BotonFlotante>
                </MenuDesplegableDisparador>
                <MenuDesplegableContenido align="start">
                    {creables.map((c) => (
                        <MenuDesplegableElemento key={c.href} icono={c.icono} onSelect={() => antesDeSalir(() => router.push(c.href))}>
                            {c.etiqueta}
                        </MenuDesplegableElemento>
                    ))}
                </MenuDesplegableContenido>
            </MenuDesplegable>
        </div>
    );
}

/**
 * Salud del sistema (lo que vigilas, decisión del PM: reemplaza al botón de integraciones; el estado de
 * Argos y Horus está en Administración › Integraciones). Botón redondo y neutro con el ícono de
 * actividad: punto ámbar si está degradado y rojo si está caído; sin punto si todo está bien o si la
 * lectura falla (nunca un estado inventado). Lee cada minuto con la pestaña visible. Solo con
 * `sistema.ver_salud` y operando en todas las empresas. Lleva a la página de Salud.
 */
export function EstadoSistema() {
    const router = useRouter();
    const antesDeSalir = useAntesDeSalir();
    const permitido = useVeSistema(PERMISO_VER_SALUD);
    const { salud, error } = useSaludSistema(permitido);
    if (!permitido) return null;
    const estado = salud?.estado ?? null;
    return (
        <IndicadorEstado
            icono={<Activity data-slot="icono-sistema" />}
            tono={puntoSistema(estado)}
            texto={textoSistema(estado, error)}
            alPresionar={() => antesDeSalir(() => router.push(RUTA_SALUD))}
        />
    );
}
