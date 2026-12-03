"use client";

import { Tooltip } from "@heroui/react";
import { CircleQuestionMark } from "lucide-react";
import { createContext, use, type ReactNode } from "react";
import { Button, Link } from "react-aria-components";
import { cn } from "../utilidades";
import { variantesBoton } from "./boton";
import { useAyuda } from "./panel-ayuda";

/**
 * Clave de una pantalla en el manual: `modulo/pantalla` (o más niveles), en minúsculas, con
 * guiones. Es el contrato con el manual de Iris: el «?» abre `/manual/<clave>` y el manual tiene
 * una página para cada clave (tabla del manual: `docs/manual/claves.md`).
 */
export const PATRON_CLAVE_MANUAL = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/;

/** ¿`clave` sigue el formato `modulo/pantalla`? */
export function esClaveManual(clave: string): boolean {
    return PATRON_CLAVE_MANUAL.test(clave);
}

/**
 * Ruta del manual para una pantalla: `/manual/<clave>` en el panel. Con otra base, la clave pierde
 * su primer tramo si es el mismo de la base: dentro de la app de campo (base `/campo/manual`, la que
 * guarda el service worker para abrir sin señal) `campo/hoy` → `/campo/manual/hoy`.
 */
export function rutaManual(clave: string, base = "/manual"): string {
    if (!esClaveManual(clave)) throw new Error(`Clave del manual inválida: «${clave}» (formato modulo/pantalla)`);
    const [primero, ...resto] = clave.split("/");
    const propio = base.split("/").filter(Boolean)[0];
    return base === "/manual" || primero !== propio ? `${base}/${clave}` : `${base}/${resto.join("/")}`;
}

export type PropsBotonManual = {
    /** Pantalla en el manual, con el formato `modulo/pantalla` (`tickets/lista`). */
    clave: string;
    /** Texto del globo y nombre accesible. */
    etiqueta?: string;
    /** Base del manual: `/manual` en el panel, `/campo/manual` dentro de la app de campo. */
    base?: string;
    /** `sm` (32 px) junto a un título; `md` (40 px) en una barra de botones redondos. */
    tamano?: "sm" | "md";
    className?: string;
};

/**
 * El «?» del manual junto al título de cada pantalla: botón redondo (cursor de ayuda) con su nombre
 * accesible y un globo. Con un `ProveedorAyuda` arriba (el panel y la app de campo) abre la ayuda
 * **en contexto**, sin salir de la pantalla: la sección del manual de esta clave en un panel lateral
 * (escritorio) o una hoja inferior (teléfono). Sin proveedor (p. ej. el portal) es un enlace a
 * `/manual/<clave>`. En `/campo` va con `base="/campo/manual"` (la ayuda y su enlace abren sin señal).
 */
export function BotonManual({ clave, base = "/manual", etiqueta = "Manual de esta pantalla", tamano = "sm", className }: PropsBotonManual) {
    const ayuda = useAyuda();
    const href = rutaManual(clave, base);
    const clases = cn(
        variantesBoton({ variante: "fantasma", tamano: tamano === "sm" ? "icono-sm" : "icono" }),
        "cursor-help text-[var(--iris-texto-apagado)] hover:text-foreground [&_svg]:size-[1.125rem]",
        className,
    );
    const abierta = ayuda?.abierta?.clave === clave;
    return (
        <Tooltip delay={400} closeDelay={150}>
            {ayuda ? (
                <Button
                    aria-label={etiqueta}
                    aria-haspopup="dialog"
                    aria-expanded={abierta}
                    data-slot="boton-manual"
                    data-clave={clave}
                    data-href={href}
                    className={clases}
                    onPress={(e) => ayuda.abrir({ clave, base }, e.target instanceof HTMLElement ? e.target : null)}
                >
                    <CircleQuestionMark aria-hidden />
                </Button>
            ) : (
                <Link href={href} aria-label={etiqueta} data-slot="boton-manual" data-clave={clave} className={clases}>
                    <CircleQuestionMark aria-hidden />
                </Link>
            )}
            <Tooltip.Content offset={6} placement="bottom" data-slot="globo" className="max-w-64 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground">
                {etiqueta}
            </Tooltip.Content>
        </Tooltip>
    );
}

const ContextoManual = createContext<string | null>(null);

/**
 * La clave del manual de la pantalla abierta, para los títulos que la muestran solos
 * (`FormularioPagina`, el encabezado de cada página). El marco del panel la calcula de la ruta.
 */
export function ProveedorManual({ clave, children }: { clave: string | null; children: ReactNode }) {
    return <ContextoManual value={clave}>{children}</ContextoManual>;
}

export function useClaveManual(): string | null {
    return use(ContextoManual);
}

/** El «?» de la pantalla abierta (la clave del `ProveedorManual`); sin clave, nada. */
export function BotonManualPantalla({ className }: { className?: string }) {
    const clave = useClaveManual();
    if (!clave || !esClaveManual(clave)) return null;
    return <BotonManual clave={clave} {...(className ? { className } : {})} />;
}
