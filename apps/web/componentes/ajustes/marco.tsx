"use client";

import { Cargando, cn, GrupoSegmentado, InsigniaEstado, ListaAjustes, MarcoAjustes, PantallaAjustes, type GrupoListaAjustes, type PropsPantallaAjustes } from "@iris/ui";
import { Building2 } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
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
 * Respuestas ya conocidas de «¿hay visitas?», por usuario y empresa, con sus suscriptores. El marco
 * se vuelve a montar al pasar de `/administracion` a `/usuarios` (otro layout): con lo ya sabido, la
 * lista sale completa desde el primer cuadro y no vuelve a crecer. Una sola lectura a la vez por clave.
 */
const visitasConocidas = new Map<string, boolean>();
const visitasEnCurso = new Set<string>();
const suscriptoresVisitas = new Set<() => void>();

function suscribirVisitas(aviso: () => void): () => void {
    suscriptoresVisitas.add(aviso);
    return () => suscriptoresVisitas.delete(aviso);
}

function guardarVisitas(clave: string, visitas: boolean) {
    visitasConocidas.set(clave, visitas);
    for (const aviso of suscriptoresVisitas) aviso();
}

/** Lo más que la lista espera la respuesta; después sale sin la pantalla de visitas. */
const ESPERA_VISITAS_MS = 4000;

/**
 * ¿El servidor manda el bloque `visitas` de los ajustes del asistente (§17.10)? Solo se pregunta con
 * el permiso del asistente y con una empresa activa (o sin empresas); se vuelve a preguntar al
 * cambiar de empresa. Si no se pudo leer, `false`: la pantalla no se lista.
 *
 * `null` mientras no se sabe: la lista no se muestra todavía. Si apareciera primero sin «Visitas» y
 * la fila entrara después, todo lo de abajo bajaría una fila bajo el puntero y el clic abriría otra
 * pantalla (p. ej. «Argos y Horus» → «Usuarios»). Si la respuesta tarda más de `ESPERA_VISITAS_MS`,
 * la lista sale sin esa pantalla y no cambia en este montaje (la respuesta queda para el siguiente).
 */
function useVisitasDisponibles(): boolean | null {
    const { yo, puede } = useSesion();
    const permitido = puede([PERMISO_CONFIGURAR_ASISTENTE]);
    const sinConector = yo.modoEmpresa === "sin_conector";
    const empresa = yo.empresaActiva?.id ?? null;
    const preguntar = permitido && (sinConector || empresa !== null);
    const clave = `${yo.usuario?.id ?? "anonimo"}:${empresa ?? "sin"}`;
    const conocida = useSyncExternalStore(
        suscribirVisitas,
        () => visitasConocidas.get(clave),
        () => undefined,
    );
    const [vencida, setVencida] = useState<string | null>(null);
    useEffect(() => {
        if (!preguntar || visitasConocidas.has(clave)) return undefined;
        const plazo = window.setTimeout(() => {
            if (!visitasConocidas.has(clave)) setVencida(clave);
        }, ESPERA_VISITAS_MS);
        if (!visitasEnCurso.has(clave)) {
            // Sin cancelar al desmontar: la respuesta vale para el montaje siguiente.
            visitasEnCurso.add(clave);
            leerAjustesAsistente()
                .then(
                    (ajustes) => guardarVisitas(clave, conVisitas(ajustes)),
                    () => guardarVisitas(clave, false),
                )
                .finally(() => visitasEnCurso.delete(clave));
        }
        return () => window.clearTimeout(plazo);
    }, [preguntar, clave]);
    if (!preguntar || vencida === clave) return false;
    return conocida ?? null;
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
            gruposPermitidos(contextoDe({ permisos, todasLasEmpresas, modoEmpresa }, visitas === true)).map((g) => ({
                id: g.id,
                titulo: g.titulo,
                entradas: g.pantallas.map((p) => ({ id: p.id, href: p.href, titulo: p.titulo, descripcion: p.descripcion, icono: p.icono, palabras: p.palabras })),
            })),
        [permisos, todasLasEmpresas, modoEmpresa, visitas],
    );
    // Mientras no se sabe si va «Visitas», nada que se pueda pulsar: la lista sale ya en su lugar.
    if (visitas === null) return <Cargando texto="Cargando Ajustes…" className={cn("p-3", className)} />;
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
