"use client";

import { GrupoSegmentado, InsigniaEstado, ListaAjustes, MarcoAjustes, PantallaAjustes, type GrupoListaAjustes, type PropsPantallaAjustes } from "@iris/ui";
import { Building2 } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AvisoTextosConCuentas } from "@/componentes/administracion/textos-con-cuentas";
import { useCambiarEmpresa } from "@/componentes/selector-empresa";
import { ajusteDeRuta, ajustePorId, ajustesPermitidos, claveUltimaAjustes, contextoDe, gruposPermitidos, RUTA_AJUSTES, tituloGrupo } from "@/lib/ajustes/catalogo";
import { leerAjustesAsistente } from "@/lib/asistente/api";
import { PERMISO_CONFIGURAR_ASISTENTE } from "@/lib/asistente/permisos";
import { conVisitas } from "@/lib/asistente/visitas";
import { escribirLocal } from "@/lib/almacen";
import { useSesion } from "@/lib/sesion";

/** Pantallas donde se corrigen los textos con números de cuenta escritos a mano: ahí va su aviso. */
const CON_AVISO_CUENTAS = new Set(["respuestas-rapidas", "manuales", "horarios", "numeros"]);

/**
 * ¿El servidor manda el bloque `visitas` de los ajustes del asistente (§17.10)? Solo se pregunta con
 * el permiso del asistente y con una empresa activa (o sin empresas); se vuelve a preguntar al
 * cambiar de empresa. Mientras no se sabe, o si no se pudo leer, `false`: la pantalla no se lista.
 */
function useVisitasDisponibles(): boolean {
    const { yo, puede } = useSesion();
    const permitido = puede([PERMISO_CONFIGURAR_ASISTENTE]);
    const sinConector = yo.modoEmpresa === "sin_conector";
    const empresa = yo.empresaActiva?.id ?? null;
    const preguntar = permitido && (sinConector || empresa !== null);
    const [disponibles, setDisponibles] = useState<{ clave: string; visitas: boolean } | null>(null);
    const clave = `${empresa ?? "sin"}`;
    useEffect(() => {
        if (!preguntar) return undefined;
        const control = new AbortController();
        leerAjustesAsistente(control.signal).then(
            (ajustes) => !control.signal.aborted && setDisponibles({ clave, visitas: conVisitas(ajustes) }),
            () => !control.signal.aborted && setDisponibles({ clave, visitas: false }),
        );
        return () => control.abort();
    }, [preguntar, clave]);
    return preguntar && disponibles?.clave === clave ? disponibles.visitas : false;
}

/** La lista de Ajustes con las pantallas que el usuario puede abrir (el catálogo único). */
export function ListaAjustesPanel({ className }: { className?: string }) {
    const { yo, permisos } = useSesion();
    const ruta = usePathname();
    const visitas = useVisitasDisponibles();
    const todasLasEmpresas = yo.todasLasEmpresas === true;
    const modoEmpresa = yo.modoEmpresa;
    const grupos = useMemo<GrupoListaAjustes[]>(
        () =>
            gruposPermitidos(contextoDe({ permisos, todasLasEmpresas, modoEmpresa }, visitas)).map((g) => ({
                id: g.id,
                titulo: g.titulo,
                entradas: g.pantallas.map((p) => ({ id: p.id, href: p.href, titulo: p.titulo, descripcion: p.descripcion, icono: p.icono, palabras: p.palabras })),
            })),
        [permisos, todasLasEmpresas, modoEmpresa, visitas],
    );
    return <ListaAjustes grupos={grupos} actual={ajusteDeRuta(ruta)?.id} {...(className ? { className } : {})} />;
}

/**
 * Marco de Ajustes del panel (layouts de `/administracion` y `/usuarios`): la lista a la izquierda y
 * la pantalla a la derecha; en el teléfono, la lista es el índice (`/administracion`). Recuerda la
 * última pantalla abierta, por usuario, para volver a ella al entrar a «Ajustes».
 */
export function MarcoAjustesPanel({ children }: { children: ReactNode }) {
    const { yo, permisos } = useSesion();
    const ruta = usePathname();
    const indice = ruta === RUTA_AJUSTES;
    // Sin ninguna pantalla que pueda abrir, no hay lista que mostrar (solo el «Sin permiso» de la página).
    const conLista = ajustesPermitidos(contextoDe({ permisos, todasLasEmpresas: yo.todasLasEmpresas, modoEmpresa: yo.modoEmpresa })).length > 0;
    const actual = ajusteDeRuta(ruta);
    const usuarioId = yo.usuario?.id;
    useEffect(() => {
        if (actual) escribirLocal(claveUltimaAjustes(usuarioId), actual.id);
    }, [actual, usuarioId]);
    if (!conLista) return children;
    return (
        <MarcoAjustes indice={indice} lista={<ListaAjustesPanel />}>
            {actual && CON_AVISO_CUENTAS.has(actual.id) && ruta === actual.href ? (
                <div className="empty:hidden">
                    <AvisoTextosConCuentas />
                </div>
            ) : null}
            {children}
        </MarcoAjustes>
    );
}

/**
 * Pastillas de empresa de las pantallas por empresa: con una empresa, su nombre; con varias, una
 * pastilla por empresa (la activa en índigo) que cambia la empresa activa. Sin empresas, nada.
 */
export function PastillasEmpresa() {
    const { yo, empresas } = useSesion();
    const cambiar = useCambiarEmpresa();
    if (yo.modoEmpresa === "sin_conector" || empresas.length === 0) return null;
    if (empresas.length === 1) {
        return <InsigniaEstado tono="neutral" icono={Building2} texto={empresas[0]?.nombre ?? ""} data-testid="pastilla-empresa" />;
    }
    return (
        <GrupoSegmentado
            etiqueta="Empresa"
            variante="filtros"
            opciones={empresas.map((e) => ({ valor: String(e.id), etiqueta: e.nombre, icono: Building2 }))}
            valor={yo.empresaActiva ? String(yo.empresaActiva.id) : undefined}
            alCambiar={(v) => void cambiar(Number(v))}
        />
    );
}

export type PropsPantallaAjustesPanel = Omit<PropsPantallaAjustes, "titulo" | "grupo" | "empresas"> & {
    /** `id` del catálogo (`roles`): de ahí salen el título, la frase, el grupo y si es por empresa. */
    id: string;
    /** Título propio (p. ej. una pantalla dentro de la del catálogo); por omisión, el del catálogo. */
    titulo?: string;
};

/** Una pantalla de Ajustes con los datos del catálogo y, si es por empresa, sus pastillas. */
export function PantallaAjustesPanel({ id, titulo, descripcion, ...props }: PropsPantallaAjustesPanel) {
    const pantalla = ajustePorId(id);
    if (!pantalla) throw new Error(`Pantalla de Ajustes desconocida: «${id}»`);
    return (
        <PantallaAjustes
            titulo={titulo ?? pantalla.titulo}
            descripcion={descripcion ?? pantalla.descripcion}
            grupo={tituloGrupo(pantalla.grupo)}
            {...(pantalla.porEmpresa ? { empresas: <PastillasEmpresa /> } : {})}
            {...props}
        />
    );
}
