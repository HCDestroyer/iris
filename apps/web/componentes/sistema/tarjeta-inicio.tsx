"use client";

import { Esqueleto } from "@iris/ui";
import Link from "next/link";
import { Bloque, claseEnlaceBloque } from "@/componentes/bloque";
import { ErrorLectura } from "@/componentes/error-lectura";
import { useAhora } from "@/componentes/tickets/insignias";
import { conProblemas, PERMISO_VER_SALUD, RUTA_SALUD, useSaludSistema, useVeSistema } from "@/lib/sistema/salud";
import { FilaComponente } from "./salud";

/**
 * «Salud del servidor» en Inicio: solo lo que no está bien (degradado o caído), con su detalle y
 * desde cuándo; si todo está bien no ocupa lugar. Solo con `sistema.ver_salud`.
 */
export function TarjetaSaludServidor() {
    const permitido = useVeSistema(PERMISO_VER_SALUD);
    if (!permitido) return null;
    return <Contenido />;
}

function Contenido() {
    const ahora = useAhora(30_000);
    const { salud, fallo, leer } = useSaludSistema(true);
    if (fallo) {
        return (
            <Bloque titulo="Salud del servidor" cuerpo="p-4" data-testid="tarjeta-salud">
                <ErrorLectura error={fallo} reintentar={leer} que="la salud del servidor" />
            </Bloque>
        );
    }
    if (!salud) return <Esqueleto className="h-24" />;
    const problemas = conProblemas(salud);
    if (problemas.length === 0) return null;
    return (
        <Bloque
            titulo="Salud del servidor"
            contador={problemas.length}
            accion={
                <Link href={RUTA_SALUD} className={claseEnlaceBloque}>
                    Ver todo
                </Link>
            }
            data-testid="tarjeta-salud"
        >
            <ul className="divide-y divide-border" aria-label="Lo que no está bien en el servidor">
                {problemas.map(({ componente }) => (
                    <FilaComponente key={componente.clave} componente={componente} ahora={ahora} />
                ))}
            </ul>
        </Bloque>
    );
}
