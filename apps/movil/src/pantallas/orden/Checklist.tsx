// Formularios de la orden y su checklist (como la PWA): cada formulario con sus ítems, versión y
// origen; «Agregar formulario» del catálogo del teléfono (también sin señal) y «Quitar» solo el que
// agregó el técnico sin respuestas. Tipos de ítem: sí/no, selección, texto, número, medición y foto.
import { formularioConRespuestas, valorDe, type FormularioOrden, type ItemChecklist, type OrdenVista, type PlantillaFormulario } from "@iris/sync";
import { esquemaNumeroItem, faltantesPorFormulario, ORIGENES_FORMULARIO } from "@iris/sync/campo";
import { Camera, Check, CircleAlert, CircleDashed, Trash2, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Boton, Campo, Dialogo, Insignia, Opciones, Tarjeta, Texto } from "../../componentes";
import { useBorrador } from "../../campo/borradores";
import { useCampo } from "../../campo/contexto";
import { EstadoAdjunto, Miniatura, useTomarFoto } from "./Fotos";

const claveFaltante = (formularioId: string | undefined | null, codigo: string) => `${formularioId ?? ""}:${codigo}`;

function resumen(items: readonly ItemChecklist[]): string {
    const hechos = items.filter((i) => valorDe(i) !== null && valorDe(i) !== "").length;
    return `${hechos} de ${items.length} completos`;
}

export function Checklist({ orden, editable, agregar }: { orden: OrdenVista; editable: boolean; agregar: boolean }) {
    const { estado } = useCampo();
    const items = [...(orden.checklist ?? [])].sort((a, b) => a.posicion - b.posicion);
    const formularios = orden.formularios ?? [];
    const conFormulario = new Set(formularios.map((f) => f.id));
    const sueltos = items.filter((i) => !i.formularioId || !conFormulario.has(i.formularioId));
    const rechazoCierre = estado.rechazos.find((op) => op.ordenId === orden.id && op.tipo === "orden.cerrar");
    const faltan = new Map(faltantesPorFormulario(rechazoCierre?.error).map((f) => [claveFaltante(f.formularioId, f.codigo), f.mensaje]));
    if (items.length === 0) {
        // Sin formularios: dónde se agregan (si se puede).
        return agregar ? <Texto suave>Esta orden no tiene formularios. Agrégalos con «Agregar formulario» del menú «⋯» de la orden.</Texto> : null;
    }
    return (
        <View style={estilos.pila} accessibilityLabel="Formularios">
            {formularios.map((f) => (
                <TarjetaFormulario key={f.id} orden={orden} formulario={f} items={items.filter((i) => i.formularioId === f.id)} editable={editable} faltan={faltan} />
            ))}
            {sueltos.length > 0 ? (
                <Tarjeta titulo="Checklist" descripcion={resumen(sueltos)}>
                    <ListaItems orden={orden} items={sueltos} editable={editable} faltan={faltan} />
                </Tarjeta>
            ) : null}
        </View>
    );
}

function TarjetaFormulario({
    orden,
    formulario,
    items,
    editable,
    faltan,
}: {
    orden: OrdenVista;
    formulario: FormularioOrden;
    items: ItemChecklist[];
    editable: boolean;
    faltan: ReadonlyMap<string, string>;
}) {
    const { motor, ejecutar } = useCampo();
    const quitable = editable && formulario.origen === "tecnico" && !formularioConRespuestas(orden, formulario.id);
    const pendientes = items.filter((i) => faltan.has(claveFaltante(formulario.id, i.codigo))).length;
    return (
        <Tarjeta
            testID={`formulario-${formulario.codigo}`}
            titulo={formulario.nombre}
            descripcion={`Versión ${formulario.numeroVersion} · ${ORIGENES_FORMULARIO[formulario.origen]} · ${items.length > 0 ? resumen(items) : "sin ítems"}`}
            accion={
                quitable ? (
                    <Boton
                        variante="fantasma"
                        icono={Trash2}
                        alPresionar={() =>
                            void ejecutar(() => motor.registrar("orden.quitar_formulario", orden.id, { formularioId: formulario.id }), `«${formulario.nombre}» quitado`)
                        }
                    >
                        Quitar
                    </Boton>
                ) : undefined
            }
        >
            {pendientes > 0 ? <Insignia tono="error" icono={CircleAlert} texto={`Faltan ${pendientes} para cerrar`} /> : null}
            {items.length > 0 ? <ListaItems orden={orden} items={items} editable={editable} faltan={faltan} /> : null}
        </Tarjeta>
    );
}

function ListaItems({ orden, items, editable, faltan }: { orden: OrdenVista; items: readonly ItemChecklist[]; editable: boolean; faltan: ReadonlyMap<string, string> }) {
    return (
        <View style={estilos.pila}>
            {items.map((item) => (
                <View key={`${item.formularioId ?? ""}-${item.itemId}`} style={estilos.item}>
                    <ItemFila orden={orden} item={item} editable={editable} falta={faltan.get(claveFaltante(item.formularioId, item.codigo))} />
                </View>
            ))}
        </View>
    );
}

/**
 * Sumar un formulario del catálogo del teléfono (versión que se ve = la que se guarda), desde
 * «Agregar formulario» del menú «⋯» de la orden. También sin señal.
 */
export function HojaAgregarFormulario({ orden, abierto, alCambiar }: { orden: OrdenVista; abierto: boolean; alCambiar: (abierto: boolean) => void }) {
    const { motor, ejecutar, estado } = useCampo();
    const setAbierto = alCambiar;
    const formularios = orden.formularios ?? [];
    const disponibles = estado.plantillas.filter((p) => p.activa && !formularios.some((f) => f.plantillaId === p.id));
    const agregar = async (p: PlantillaFormulario) => {
        if (await ejecutar(() => motor.registrar("orden.agregar_formulario", orden.id, { plantillaId: p.id, versionId: p.versionId }), `«${p.nombre}» agregado`)) {
            setAbierto(false);
        }
    };
    return (
        <>
            <Dialogo abierto={abierto} alCerrar={() => setAbierto(false)} titulo="Agregar formulario" testID="hoja-agregar-formulario" descripcion="Elige uno del catálogo. Se guarda en el teléfono y se envía al volver la señal.">
                {disponibles.length === 0 ? (
                    <Texto suave>No hay más formularios en el catálogo del teléfono.</Texto>
                ) : (
                    disponibles.map((p) => (
                        <Boton key={p.id} variante="secundario" alPresionar={() => void agregar(p)} etiqueta={p.nombre}>
                            {`${p.nombre} · v${p.numeroVersion} · ${(p.items ?? []).length} ${(p.items ?? []).length === 1 ? "ítem" : "ítems"}${p.requiereFirma ? " · pide firma" : ""}`}
                        </Boton>
                    ))
                )}
            </Dialogo>
        </>
    );
}

function Encabezado({ item, falta }: { item: ItemChecklist; falta?: string | undefined }) {
    const v = valorDe(item);
    const marcado = v !== null && v !== "";
    return (
        <View style={estilos.encabezado}>
            <View style={estilos.flex}>
                <Texto negrita>
                    {item.etiqueta}
                    {item.obligatorio ? " (obligatorio)" : ""}
                </Texto>
            </View>
            {falta ? <Insignia tono="error" icono={CircleAlert} texto="Falta para cerrar" /> : marcado ? null : <Insignia tono="neutral" icono={CircleDashed} texto="Sin marcar" />}
        </View>
    );
}

function ItemFila({ orden, item, editable, falta }: { orden: OrdenVista; item: ItemChecklist; editable: boolean; falta?: string | undefined }) {
    const { motor, ejecutar, estado } = useCampo();
    const v = valorDe(item);
    const marcar = (valor: boolean | number | string, silencioso = false) =>
        ejecutar(() => motor.registrar("checklist.marcar", orden.id, { itemId: item.itemId, valor }), `«${item.etiqueta}» guardado`, { silencioso });
    switch (item.tipo) {
        case "si_no":
            return (
                <>
                    <Encabezado item={item} falta={falta} />
                    <Opciones
                        etiqueta={item.etiqueta}
                        ocultarEtiqueta
                        deshabilitado={!editable}
                        opciones={[
                            { valor: "si", etiqueta: "Sí", icono: Check },
                            { valor: "no", etiqueta: "No", icono: X },
                        ]}
                        valor={v === true ? "si" : v === false ? "no" : undefined}
                        alCambiar={(x) => void marcar(x === "si")}
                    />
                </>
            );
        case "foto": {
            const id = typeof v === "string" ? v : null;
            return <ItemFoto orden={orden} item={item} id={id} editable={editable} falta={falta} adjunto={estado.adjuntos.find((a) => a.id === id)} />;
        }
        case "seleccion":
            return (
                <>
                    <Encabezado item={item} falta={falta} />
                    <Opciones
                        etiqueta={item.etiqueta}
                        ocultarEtiqueta
                        deshabilitado={!editable}
                        opciones={(item.opciones ?? []).map((o) => ({ valor: o, etiqueta: o }))}
                        valor={typeof v === "string" ? v : undefined}
                        alCambiar={(x) => void marcar(x)}
                    />
                </>
            );
        default:
            return <ItemValor item={item} editable={editable} falta={falta} alGuardar={marcar} />;
    }
}

function ItemFoto({
    orden,
    item,
    id,
    editable,
    falta,
    adjunto,
}: {
    orden: OrdenVista;
    item: ItemChecklist;
    id: string | null;
    editable: boolean;
    falta?: string | undefined;
    adjunto: Parameters<typeof EstadoAdjunto>[0]["adjunto"];
}) {
    const { motor, ejecutar } = useCampo();
    const { tomar, procesando } = useTomarFoto();
    return (
        <>
            <Encabezado item={item} falta={falta} />
            <View style={estilos.filaFoto}>
                {id ? <Miniatura id={id} alt={item.etiqueta} /> : null}
                {id ? <EstadoAdjunto adjunto={adjunto} /> : null}
            </View>
            {editable ? (
                <Boton
                    variante="secundario"
                    icono={Camera}
                    cargando={procesando}
                    etiqueta={`${id ? "Cambiar foto" : "Tomar foto"}: ${item.etiqueta}`}
                    alPresionar={() =>
                        void (async () => {
                            const nuevo = await tomar({ ordenId: orden.id, obligatorio: item.obligatorio, item: { itemId: item.itemId, codigo: item.codigo } });
                            if (nuevo) {
                                await ejecutar(() => motor.registrar("checklist.marcar", orden.id, { itemId: item.itemId, valor: nuevo }), "Foto guardada");
                            }
                        })()
                    }
                >
                    {procesando ? "Procesando…" : id ? "Cambiar foto" : "Tomar foto"}
                </Boton>
            ) : null}
        </>
    );
}

/**
 * Texto, número o medición: se guarda solo al salir del campo y con «Guardar y seguir» de la isla (sin
 * botón por campo). Lo escrito y todavía sin guardar es un borrador (`useBorrador`).
 */
function ItemValor({ item, editable, falta, alGuardar }: { item: ItemChecklist; editable: boolean; falta?: string | undefined; alGuardar: (v: string | number, silencioso?: boolean) => Promise<boolean> }) {
    const v = valorDe(item);
    const guardado = v === null ? "" : String(v);
    const [texto, setTexto] = useState(guardado);
    const [error, setError] = useState<string | undefined>();
    const numerico = item.tipo === "numero" || item.tipo === "medicion";
    // Un número escrito con coma («-18,5») es el mismo que el guardado (-18.5): no queda pendiente.
    const leido = numerico ? esquemaNumeroItem.safeParse(texto) : null;
    const enviado = useRef<string | number | null>(null);
    const pendiente = editable && texto.trim() !== "" && (leido?.success ? leido.data !== v : texto.trim() !== guardado);
    const guardar = async ({ silencioso = false }: { silencioso?: boolean } = {}): Promise<true | string> => {
        let valor: string | number;
        if (numerico) {
            const r = esquemaNumeroItem.safeParse(texto);
            if (!r.success) {
                const m = r.error.issues[0]?.message ?? "Escribe un número";
                setError(m);
                return m;
            }
            valor = r.data;
        } else {
            const t = texto.trim();
            if (t === "" || t.length > 2000) {
                const m = t === "" ? "Escribe el valor" : "Máximo 2000 caracteres";
                setError(m);
                return m;
            }
            valor = t;
        }
        setError(undefined);
        // Salir del campo y tocar «Guardar y seguir» casi a la vez: el mismo valor se manda una sola vez.
        if (enviado.current === valor) {
            return true;
        }
        enviado.current = valor;
        const ok = await alGuardar(valor, silencioso);
        if (!ok) {
            enviado.current = null;
        }
        return ok ? true : "No se pudo guardar en el teléfono.";
    };
    const guardarAlSalir = useBorrador(
        `item-${item.formularioId ?? ""}-${item.itemId}`,
        { etiqueta: item.etiqueta, pendiente: () => pendiente && enviado.current !== (leido?.success ? leido.data : texto.trim()), guardar },
        pendiente,
    );
    return (
        <>
            <Encabezado item={item} falta={falta} />
            <Campo
                etiqueta={item.etiqueta}
                ocultarEtiqueta
                valor={texto}
                alCambiar={(t) => {
                    setTexto(t);
                    setError(undefined);
                }}
                onEndEditing={() => {
                    if (pendiente) {
                        void guardarAlSalir();
                    }
                }}
                editable={editable}
                keyboardType={numerico ? "numbers-and-punctuation" : "default"}
                sufijo={item.unidad}
                error={error}
                {...(pendiente ? { ayuda: "Sin guardar: se guarda al salir del campo o con «Guardar y seguir»." } : {})}
            />
        </>
    );
}

const estilos = StyleSheet.create({
    flex: { flex: 1 },
    pila: { gap: 12 },
    item: { gap: 8 },
    encabezado: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
    filaFoto: { flexDirection: "row", alignItems: "center", gap: 12 },
});
