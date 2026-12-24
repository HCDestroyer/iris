"use client";

import { Aviso, Boton, Dialogo, DialogoContenido, Esqueleto } from "@iris/ui";
import { CalendarClock, ListTodo, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { ErrorLectura } from "@/componentes/error-lectura";
import { AvisoDemasiadas } from "@/componentes/agenda/vista-mes";
import { PanelProgramarVisita } from "@/componentes/ordenes/programar-visita";
import { ContadoresSituacion, pendientesDe } from "@/componentes/ordenes/situaciones";
import { conflictosDe, textoConflicto } from "@/lib/agenda/mes";
import { filasDeTecnicos, type Cuadrilla, type Zona } from "@/lib/despacho/calendario";
import { diaDesdeIso, etiquetaDia, horaDe, textoMinutos, type Dia } from "@/lib/despacho/fechas";
import { programableDeCita, programableDeOrden, type DestinoProgramar, type Programable } from "@/lib/ordenes/programar";
import { useSesion } from "@/lib/sesion";
import { BandejaSinProgramar, CalendarioTecnicos, Seccion, type Hueco, type Vista } from "./calendario";
import { useAhora, type DatosAgenda } from "./datos";
import { DialogoAgendarTarea } from "./agendar-tarea";

/** El panel abierto: una orden (o ninguna, desde un hueco: se elige ahí) y lo que ya viene puesto. */
type Abierto = { ordenId: number | null; destino: DestinoProgramar | undefined; foto: Programable | null };

/**
 * Calendario por técnico con sus lecturas: si los técnicos o la agenda no se pudieron leer, se
 * muestra el error con «Reintentar» y no se dibuja nada (un hueco vacío parecería tiempo libre).
 * Tocar una cita, la bandeja, arrastrar o un hueco abren el mismo «Programar visita».
 */
export function AgendaTecnicos({
    datos,
    vista,
    desde,
    zonas,
    cuadrillas,
    bandeja = true,
}: {
    datos: DatosAgenda;
    vista: Vista;
    desde: Dia;
    zonas: readonly Zona[] | undefined;
    cuadrillas: readonly Cuadrilla[] | undefined;
    bandeja?: boolean;
}) {
    const { puede } = useSesion();
    const [arrastre, setArrastre] = useState<Programable | null>(null);
    const [abierto, setAbierto] = useState<Abierto | null>(null);
    const [hueco, setHueco] = useState<Hueco | null>(null);
    const [tarea, setTarea] = useState<Hueco | null>(null);
    const ahora = useAhora(60_000);
    const { tecnicos, agenda, situaciones } = datos;
    const puedeProgramar = puede(["ordenes.programar"]);
    const puedeTarea = puede(["agenda.crear_tarea"]);

    if (tecnicos.estado === "error" || agenda.estado === "error") {
        const fallo = tecnicos.estado === "error" ? tecnicos : agenda.estado === "error" ? agenda : null;
        return (
            <ErrorLectura
                error={fallo?.estado === "error" ? fallo.error : null}
                que={tecnicos.estado === "error" ? "los técnicos" : "la agenda"}
                reintentar={() => {
                    if (tecnicos.estado === "error") tecnicos.reintentar();
                    if (agenda.estado === "error") agenda.reintentar();
                }}
            />
        );
    }
    if (tecnicos.estado === "cargando" || agenda.estado === "cargando") {
        return (
            <div className="grid gap-2" aria-busy="true" aria-label="Cargando la agenda">
                <Esqueleto className="h-14" />
                <Esqueleto className="h-14" />
                <Esqueleto className="h-14" />
            </div>
        );
    }

    const calendario = agenda.datos;
    // Un calendario cortado mostraría huecos que parecen tiempo libre (y conteos de conflictos
    // incompletos): se reemplaza la rejilla por el aviso. La bandeja es otra lectura y sigue.
    const truncado = calendario.truncado;
    const filas = filasDeTecnicos(tecnicos.datos.lista, calendario.citas ?? [], calendario.ausencias ?? []);
    const pendientes = situaciones.estado === "listo" && situaciones.datos ? pendientesDe(situaciones.datos) : [];
    const nombres = new Map(filas.map((f) => [f.usuarioId, f.nombre]));

    function abrir(m: Programable | null, destino?: DestinoProgramar) {
        setArrastre(null);
        setHueco(null);
        setAbierto({ ordenId: m?.id ?? null, destino, foto: m });
    }

    // La orden del panel, con la versión de la última lectura (tras «Recargar» por un 409).
    const actual = abierto?.ordenId != null
        ? (() => {
              const cita = (calendario.citas ?? []).find((c) => c.ordenId === abierto.ordenId);
              if (cita) return programableDeCita(cita);
              const o = pendientes.find((x) => x.id === abierto.ordenId);
              return o ? programableDeOrden(o) : undefined;
          })()
        : undefined;

    const conflictos = conflictosDe(calendario.citas ?? [], calendario.ausencias ?? []);
    const conConflicto = (calendario.citas ?? []).filter((c) => conflictos.has(c.ordenId)).sort((a, b) => a.inicio.localeCompare(b.inicio));
    const alHueco = puedeProgramar || puedeTarea ? setHueco : undefined;
    const comun = { filas, calendario, zonas, cuadrillas, alMover: abrir, alHueco, arrastre, setArrastre, ahora, conflictos };
    return (
        <div className="grid gap-4 [&>*]:min-w-0">
            {tecnicos.datos.cortada ? (
                <Aviso tono="info" titulo="Hay más técnicos">
                    Se muestran los primeros {tecnicos.datos.lista.length}. Filtra por cuadrilla o zona para ver el resto.
                </Aviso>
            ) : null}
            {!truncado && conConflicto.length > 0 ? (
                <Aviso
                    tono="error"
                    icono={TriangleAlert}
                    titulo={conConflicto.length === 1 ? "1 orden con conflicto" : `${conConflicto.length} órdenes con conflicto`}
                    data-testid="conflictos"
                >
                    <ul className="grid gap-0.5">
                        {conConflicto.map((c) => (
                            <li key={c.ordenId}>
                                <span className="font-medium tabular-nums">{c.numero}</span> ({filas.find((f) => f.usuarioId === c.tecnicoId)?.nombre ?? `Técnico ${c.tecnicoId}`},{" "}
                                {etiquetaDia(diaDesdeIso(c.inicio) ?? desde)} {horaDe(c.inicio)}): {(conflictos.get(c.ordenId) ?? []).map(textoConflicto).join("; ")}.
                            </li>
                        ))}
                    </ul>
                    <p className="mt-1 text-muted-foreground">Tócalas para reprogramarlas con otra hora u otro técnico.</p>
                </Aviso>
            ) : null}
            {truncado ? <AvisoDemasiadas /> : <CalendarioTecnicos vista={vista} desde={desde} {...comun} />}
            {bandeja && situaciones.estado !== "listo" ? (
                situaciones.estado === "error" ? (
                    <ErrorLectura error={situaciones.error} reintentar={situaciones.reintentar} que="las órdenes por programar" />
                ) : (
                    <Esqueleto className="h-16" />
                )
            ) : null}
            {bandeja && situaciones.estado === "listo" && situaciones.datos !== null ? (
                <Seccion
                    titulo="Por programar"
                    descripcion="Arrastra una orden a la línea de un técnico para darle hora, o a su nombre para dejársela sin fecha."
                    acciones={<ContadoresSituacion situaciones={situaciones.datos} enlazar />}
                    data-testid="sin-programar"
                >
                    <BandejaSinProgramar
                        ordenes={pendientes}
                        cortada={situaciones.datos.sin_tecnico.cortada || situaciones.datos.asignada_sin_fecha.cortada}
                        zonas={zonas}
                        alMover={(m) => abrir(m, vista === "dia" ? { dia: desde } : undefined)}
                        arrastre={arrastre}
                        setArrastre={setArrastre}
                    />
                </Seccion>
            ) : null}
            {hueco ? (
                <MenuHueco
                    hueco={hueco}
                    puedeProgramar={puedeProgramar}
                    puedeTarea={puedeTarea}
                    alCerrar={() => setHueco(null)}
                    alProgramar={() => abrir(null, { tecnicoId: hueco.fila.usuarioId, dia: hueco.dia, minutos: hueco.minutos })}
                    alTarea={() => {
                        setTarea(hueco);
                        setHueco(null);
                    }}
                />
            ) : null}
            {tarea ? (
                <DialogoAgendarTarea
                    tecnico={tarea.fila}
                    dia={tarea.dia}
                    minutos={tarea.minutos}
                    alCerrar={() => setTarea(null)}
                    alHecho={() => {
                        setTarea(null);
                        void datos.refrescar();
                    }}
                />
            ) : null}
            {abierto ? (
                <PanelProgramarVisita
                    key={`${abierto.ordenId}:${JSON.stringify(abierto.destino ?? {})}`}
                    orden={abierto.ordenId === null ? null : (actual ?? abierto.foto)}
                    destino={abierto.destino}
                    nombres={nombres}
                    alCerrar={() => setAbierto(null)}
                    alHecho={() => {
                        setAbierto(null);
                        void datos.refrescar();
                    }}
                    recargar={datos.refrescar}
                />
            ) : null}
        </div>
    );
}

/**
 * Menú corto de un hueco vacío del calendario: «Programar una orden aquí» y, con
 * `agenda.crear_tarea`, «Agendar tarea para el técnico». Sin permisos, no se abre.
 */
function MenuHueco({
    hueco,
    puedeProgramar,
    puedeTarea,
    alCerrar,
    alProgramar,
    alTarea,
}: {
    hueco: Hueco;
    puedeProgramar: boolean;
    puedeTarea: boolean;
    alCerrar: () => void;
    alProgramar: () => void;
    alTarea: () => void;
}) {
    const cuando = `${etiquetaDia(hueco.dia)}${hueco.minutos !== null ? ` ${textoMinutos(hueco.minutos)}` : ""}`;
    return (
        <Dialogo open onOpenChange={(a) => !a && alCerrar()}>
            <DialogoContenido titulo={`${hueco.fila.nombre} · ${cuando}`} descripcion="¿Qué quieres agendar en este hueco?" data-testid="menu-hueco">
                <div className="grid gap-2">
                    {puedeProgramar ? (
                        <Boton onClick={alProgramar}>
                            <CalendarClock />
                            Programar una orden aquí
                        </Boton>
                    ) : null}
                    {puedeTarea ? (
                        <Boton variante="secundario" onClick={alTarea}>
                            <ListTodo />
                            Agendar tarea para el técnico
                        </Boton>
                    ) : null}
                    <Boton variante="contorno" onClick={alCerrar}>
                        Volver
                    </Boton>
                </div>
            </DialogoContenido>
        </Dialogo>
    );
}
