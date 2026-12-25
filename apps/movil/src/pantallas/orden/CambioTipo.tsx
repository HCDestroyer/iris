// Cambio de tipo de servicio (contrato con Argos 0.15.1 §13.4, B36), espejo de la PWA
// (`apps/web/app/campo/_componentes/cambio-tipo.tsx`): el técnico ve qué cambia y, si el cambio agrega
// internet o IPTV, elige el router (también sin señal: encola orden.fijar_router_cambio); si no elige,
// va el router actual del servicio. Sin precios (el servidor no los manda al técnico) ni nombres de
// sistemas. El cambio se manda al cerrar la orden.
import type { OrdenVista } from "@iris/sync";
import { ArrowRight, CircleCheck, CircleDashed, Router } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Aviso, Boton, Insignia, Pila, Tarjeta, Texto } from "../../componentes";
import { useCampo } from "../../campo/contexto";
import { useTema } from "../../tema/tema";
import { ESPACIO } from "../../tema/tokens";

type Cambio = NonNullable<OrdenVista["cambioTipo"]>;

const TIPOS: Record<string, string> = { internet: "Internet", cable: "Cable (TV)", iptv: "IPTV", mixto: "Internet y cable", otro: "Otro tipo" };
const MOTIVOS: Record<Cambio["motivo"], string> = {
    agregar_internet: "Agregar internet",
    agregar_cable: "Agregar cable (TV)",
    quitar_internet: "Quitar internet",
    quitar_cable: "Quitar cable (TV)",
    otro: "Otro motivo",
};

const tipo = (t: string) => TIPOS[t || "internet"] ?? t;

export function CambioTipo({ orden, editable }: { orden: OrdenVista; editable: boolean }) {
    const c = orden.cambioTipo;
    const { colores } = useTema();
    if (!c) {
        return null;
    }
    const agregaCable = Boolean(c.componentesDestino?.includes("cable") && !c.componentesActuales?.includes("cable"));
    return (
        <Tarjeta titulo="Cambio de tipo de servicio" descripcion="Se aplica al cerrar la orden" testID="cambio-tipo">
            <View style={estilos.fila}>
                <Texto negrita>{tipo(c.tipoActual)}</Texto>
                <ArrowRight size={16} color={colores.textoSuave} accessibilityElementsHidden />
                <Texto negrita>{tipo(c.tipoDestino)}</Texto>
            </View>
            <Texto>{`Plan nuevo: ${c.planNombre}`}</Texto>
            <Texto suave>{`${MOTIVOS[c.motivo]}${c.motivoTexto ? `: ${c.motivoTexto}` : ""}`}</Texto>
            {agregaCable ? <Texto suave>El cable se enciende a distancia; si no se puede, te llegará otra orden para hacerlo en sitio.</Texto> : null}
            {c.requiereRouter ? <RouterCambio orden={orden} cambio={c} editable={editable} /> : null}
        </Tarjeta>
    );
}

function RouterCambio({ orden, cambio, editable }: { orden: OrdenVista; cambio: Cambio; editable: boolean }) {
    const { motor, ejecutar } = useCampo();
    const routers = cambio.routers ?? [];
    const [elegido, setElegido] = useState<number | null>(cambio.routerId ?? null);
    const [guardando, setGuardando] = useState(false);
    const listo = cambio.routerId != null;
    // Sin elegir otro, va el router actual del servicio (no falta nada).
    const actual = !listo && cambio.routerActualId != null;
    const nombreActual = `${cambio.routerActualNombre || `Router ${cambio.routerActualId}`} (el actual)`;
    async function guardar() {
        if (elegido === null) return;
        setGuardando(true);
        await ejecutar(() => motor.registrar("orden.fijar_router_cambio", orden.id, { routerId: elegido }), "Router guardado: se envía al cerrar la orden");
        setGuardando(false);
    }
    return (
        <Pila espacio={ESPACIO.m}>
            <View style={estilos.fila}>
                <Texto negrita>Router</Texto>
                <View style={estilos.derecha}>
                    <Insignia
                        tono={listo || actual ? "success" : "warning"}
                        icono={listo || actual ? CircleCheck : CircleDashed}
                        texto={listo ? cambio.routerNombre || `Router ${cambio.routerId}` : actual ? nombreActual : "Falta elegirlo"}
                        testID="cambio-tipo-router"
                    />
                </View>
            </View>
            {editable && routers.length > 0 ? (
                <>
                    {routers.map((r) => (
                        <Boton
                            key={r.id}
                            variante={elegido === r.id ? "tinta" : "secundario"}
                            icono={Router}
                            etiqueta={`${r.nombre}${elegido === r.id ? ", elegido" : ""}`}
                            alPresionar={() => setElegido(r.id)}
                            testID={`router-${r.id}`}
                        >
                            {r.deZona ? `${r.nombre} (de la zona)` : r.nombre}
                        </Boton>
                    ))}
                    <Boton
                        variante="primario"
                        icono={Router}
                        cargando={guardando}
                        deshabilitado={elegido === null || elegido === cambio.routerId}
                        alPresionar={() => void guardar()}
                        testID="guardar-router-cambio"
                    >
                        Guardar router
                    </Boton>
                </>
            ) : null}
            {editable && routers.length === 0 && !listo && !actual ? (
                <Aviso tono="warning" titulo="No hay routers para elegir">
                    Actualiza las órdenes con señal o pide a despacho que elija el router desde el panel.
                </Aviso>
            ) : null}
        </Pila>
    );
}

const estilos = StyleSheet.create({
    fila: { flexDirection: "row", alignItems: "center", gap: ESPACIO.s },
    derecha: { marginLeft: "auto" },
});
