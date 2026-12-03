"use client";

import { Aviso, Boton, Cargando, PanelAyuda, ProveedorAyuda, type PropsRenderAyuda } from "@iris/ui";
import { ArrowLeft, BookOpen, RotateCw } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type * as ModuloManual from "@/lib/manual/contenido";
import { BuscadorManual } from "./buscador";
import { ContenidoManual } from "./contenido";
import { ManualNoEncontrado } from "./pagina";

/*
 * Ayuda en contexto (el «?» de cada pantalla): la sección del manual de esa pantalla en un panel
 * lateral (escritorio) o una hoja inferior (teléfono), con su título, un buscador del manual y
 * «Abrir el manual completo». El manual (lib/manual/contenido, el JSON del build) se carga aparte
 * la primera vez que se abre: no pesa en cada pantalla. En /campo ese pedazo del build lo precachea
 * el service worker con los demás estáticos, así que la ayuda abre sin señal.
 */

type Manual = typeof ModuloManual;

/** Carga el manual (un pedazo aparte del build). Se puede reemplazar en las pruebas. */
export type CargarManual = () => Promise<Manual>;

const cargarPorOmision: CargarManual = () => import("@/lib/manual/contenido");

type Estado = { tipo: "cargando" } | { tipo: "error" } | { tipo: "listo"; manual: Manual };

function useManual(cargar: CargarManual): { estado: Estado; reintentar: () => void } {
    const [estado, setEstado] = useState<Estado>({ tipo: "cargando" });
    const [intento, setIntento] = useState(0);
    useEffect(() => {
        let vigente = true;
        cargar().then(
            (manual) => vigente && setEstado({ tipo: "listo", manual }),
            () => vigente && setEstado({ tipo: "error" }),
        );
        return () => {
            vigente = false;
        };
    }, [cargar, intento]);
    const reintentar = useCallback(() => {
        setEstado({ tipo: "cargando" });
        setIntento((n) => n + 1);
    }, []);
    return { estado, reintentar };
}

/** Con el manual campo (`/campo/manual`), el buscador busca solo en la sección de la app del técnico. */
const BASE_CAMPO = "/campo/manual";

export type PropsAyudaManual = PropsRenderAyuda & { cargar?: CargarManual };

/** La ayuda de una clave (lo que pinta `ProveedorAyuda`). */
export function AyudaManual({ clave, base, abierto, alCerrar, cargar = cargarPorOmision }: PropsAyudaManual) {
    const { estado, reintentar } = useManual(cargar);
    // La sección que se ve: la de la pantalla o la que se eligió en el buscador o en un enlace.
    const [vista, setVista] = useState(clave);
    const cuerpo = useRef<HTMLDivElement>(null);
    // Al reabrir (o con otra pantalla), vuelve a la sección de la pantalla.
    const [previo, setPrevio] = useState({ clave, abierto });
    if (previo.clave !== clave || previo.abierto !== abierto) {
        setPrevio({ clave, abierto });
        setVista(clave);
    }
    useEffect(() => {
        // Otra sección: arriba del todo (el cuerpo del panel es lo que se desplaza).
        const desplazable = cuerpo.current?.parentElement;
        if (desplazable) desplazable.scrollTop = 0;
        // El enlace o «Volver» que se tocó ya no está: el foco se queda en la sección (Escape sigue cerrando).
        const activo = document.activeElement;
        if (cuerpo.current && (activo === null || activo === document.body || !activo.isConnected)) cuerpo.current.focus({ preventScroll: true });
    }, [vista]);

    const campo = base === BASE_CAMPO;
    const manual = estado.tipo === "listo" ? estado.manual : null;
    const pagina = manual?.paginaManual(vista) ?? null;
    const titulo = pagina?.titulo ?? (estado.tipo === "cargando" ? "Cargando…" : "Manual de esta pantalla");
    const completo = manual ? manual.rutaDeClave(vista) : rutaPlana(vista, campo);

    /** Los enlaces del manual (y los resultados del buscador) se abren aquí mismo, sin salir. */
    const alClic = (evento: MouseEvent<HTMLDivElement>) => {
        if (!manual || evento.defaultPrevented || evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
        const enlace = evento.target instanceof Element ? evento.target.closest("a") : null;
        if (!enlace || enlace.target === "_blank") return;
        const url = new URL(enlace.href, window.location.href);
        if (url.origin !== window.location.origin) return;
        const destino = manual.claveDeRuta(url.pathname);
        if (!destino || !manual.paginaManual(destino)) return;
        evento.preventDefault();
        setVista(destino);
    };

    let contenido: ReactNode;
    if (estado.tipo === "cargando") {
        contenido = <Cargando visible texto="Cargando la ayuda…" />;
    } else if (estado.tipo === "error") {
        contenido = <ErrorAyuda reintentar={reintentar} />;
    } else {
        const paginas = campo ? estado.manual.PAGINAS_CAMPO : estado.manual.PAGINAS_MANUAL;
        contenido = (
            <BuscadorManual key={vista} entradas={estado.manual.entradasBusqueda(paginas)} rutas={estado.manual.rutasDe(paginas)}>
                {vista !== clave ? (
                    <Boton variante="fantasma" tamano="sm" className="justify-self-start" onClick={() => setVista(clave)}>
                        <ArrowLeft />
                        Volver a la ayuda de esta pantalla
                    </Boton>
                ) : null}
                {pagina ? <ContenidoManual fuente={pagina.fuente} ruta={estado.manual.rutaDeClave} sinTitulo /> : <ManualNoEncontrado indice={campo ? BASE_CAMPO : "/manual"} />}
            </BuscadorManual>
        );
    }

    return (
        <PanelAyuda
            abierto={abierto}
            alCerrar={alCerrar}
            titulo={titulo}
            pie={
                <Link href={completo} prefetch={false} className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary underline underline-offset-2">
                    <BookOpen aria-hidden className="size-4" />
                    Abrir el manual completo
                </Link>
            }
        >
            <div ref={cuerpo} data-slot="ayuda-manual" data-clave={vista} tabIndex={-1} className="grid min-w-0 content-start gap-4 outline-none" onClick={alClic}>
                {contenido}
            </div>
        </PanelAyuda>
    );
}

/** Ruta de la página completa sin el manual cargado (para el enlace del pie mientras carga o si falla). */
function rutaPlana(clave: string, campo: boolean): string {
    return campo && clave.startsWith("campo/") ? `${BASE_CAMPO}/${clave.slice("campo/".length)}` : `/manual/${clave}`;
}

/** La sección no cargó: error visible con «Reintentar» (nunca un panel en blanco). */
export function ErrorAyuda({ reintentar }: { reintentar: () => void }) {
    return (
        <Aviso
            tono="error"
            titulo="No se pudo cargar la ayuda"
            accion={
                <Boton variante="secundario" tamano="sm" onClick={reintentar}>
                    <RotateCw />
                    Reintentar
                </Boton>
            }
        >
            Revisa tu conexión e inténtalo de nuevo.
        </Aviso>
    );
}

/** Avisa la ruta abierta (con la consulta, si se pide: la app de campo cambia de vista con `?vista=`). */
function ObservarRuta({ conConsulta, alCambiar }: { conConsulta: boolean; alCambiar: (ruta: string) => void }) {
    const camino = usePathname();
    const consulta = useSearchParams();
    const ruta = conConsulta ? `${camino}?${consulta.toString()}` : camino;
    useEffect(() => alCambiar(ruta), [ruta, alCambiar]);
    return null;
}

/**
 * La ayuda en contexto de una parte de la app (el panel, la app de campo): el «?» (`BotonManual`)
 * abre `AyudaManual` en lugar de ir a otra página. Se cierra al cambiar de ruta; en la app de campo
 * (`conConsulta`) también al cambiar de vista.
 */
export function AyudaContextual({ conConsulta = false, children }: { conConsulta?: boolean; children: ReactNode }) {
    const camino = usePathname();
    const [ruta, setRuta] = useState(camino);
    return (
        <ProveedorAyuda ruta={ruta} renderizar={(props) => <AyudaManual {...props} />}>
            <Suspense fallback={null}>
                <ObservarRuta conConsulta={conConsulta} alCambiar={setRuta} />
            </Suspense>
            {children}
        </ProveedorAyuda>
    );
}
