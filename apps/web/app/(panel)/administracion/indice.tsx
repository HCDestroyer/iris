"use client";

import { BotonManualPantalla, Cargando } from "@iris/ui";
import { RequierePermiso } from "@/componentes/requiere-permiso";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { claveUltimaAjustes, contextoDe, pantallaInicial, RUTA_AJUSTES } from "@/lib/ajustes/catalogo";
import { leerLocal } from "@/lib/almacen";
import { useSesion } from "@/lib/sesion";

/** Desde este ancho manda la lista lateral: «Ajustes» abre una pantalla, no un índice. */
const ESCRITORIO = "(min-width: 1024px)";

/**
 * «Ajustes»: en escritorio abre la última pantalla visitada (la primera vez, la primera permitida);
 * no hay índice de tarjetas. En el teléfono, el marco muestra la lista agrupada a pantalla completa
 * con su buscador (es el índice) y esta página solo pone el título.
 */
export function IndiceAjustes() {
    const { yo, permisos } = useSesion();
    const router = useRouter();
    const [escritorio, setEscritorio] = useState(false);
    const redirigido = useRef(false);
    const usuarioId = yo.usuario?.id;
    const todasLasEmpresas = yo.todasLasEmpresas;
    const modoEmpresa = yo.modoEmpresa;
    useEffect(() => {
        const medio = window.matchMedia(ESCRITORIO);
        const decidir = () => {
            setEscritorio(medio.matches);
            // Una sola vez y solo si se sigue en el índice: si la persona ya eligió otra pantalla en
            // la lista (o la sesión se relee), no se la lleva de vuelta a la de inicio.
            if (!medio.matches || redirigido.current || window.location.pathname !== RUTA_AJUSTES) return;
            redirigido.current = true;
            const destino = pantallaInicial(contextoDe({ permisos, todasLasEmpresas, modoEmpresa }), leerLocal(claveUltimaAjustes(usuarioId)));
            if (destino) router.replace(destino.href);
        };
        decidir();
        medio.addEventListener("change", decidir);
        return () => medio.removeEventListener("change", decidir);
    }, [permisos, router, usuarioId, todasLasEmpresas, modoEmpresa]);
    // Con permisos de Ajustes pero ninguna pantalla que pueda abrir (p. ej. solo Salud, sin operar en
    // todas las empresas): «Sin permiso», nunca una lista vacía.
    if (!pantallaInicial(contextoDe({ permisos, todasLasEmpresas, modoEmpresa }), null)) return <RequierePermiso permisos={[]}>{null}</RequierePermiso>;
    return (
        <>
            <div className="flex items-center gap-1.5 lg:sr-only">
                <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.015em]">Ajustes</h1>
                <BotonManualPantalla />
            </div>
            {escritorio ? <Cargando texto="Abriendo Ajustes…" visible /> : null}
        </>
    );
}
