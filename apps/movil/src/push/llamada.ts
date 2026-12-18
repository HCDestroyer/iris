// El push de una llamada entrante (`contratos/push.md`, tipo `llamada`; voz.md §3.12, E4c fase 4).
// Lo atienden la tarea en segundo plano (app cerrada o atrás) y la app al frente: suena la
// notificación de llamada del sistema (módulo `llamada-activa`) y, con la app abierta, el teléfono
// muestra su pantalla. Solo para quien tiene la sesión en el teléfono.
import { mostrarTimbreNativo, quitarTimbreNativo } from "../../modules/llamada-activa";
import { avisarPushLlamada, leerPushLlamada, urlRechazo } from "../campo/entrantes";

export interface DepsPushLlamada {
    usuarioId: number | null;
    baseUrl: string;
    mostrar?: typeof mostrarTimbreNativo;
    quitar?: typeof quitarTimbreNativo;
}

/** `true` si el mensaje era de una llamada (atendido o descartado): no sigue como otro push. */
export function atenderPushLlamada(data: Record<string, unknown>, d: DepsPushLlamada): boolean {
    if (data.tipo !== "llamada") return false;
    const p = leerPushLlamada(data);
    // Para otra persona (cambió la sesión del teléfono), sin sesión o mal formado: no suena.
    if (!p || d.usuarioId === null || p.usuarioId !== d.usuarioId) return true;
    if (p.estado === "sonando") {
        // Ya venció (llegó tarde, sin señal un rato): no suena.
        if (p.timbre.venceEn <= Date.now()) return true;
        (d.mostrar ?? mostrarTimbreNativo)(p.timbre, urlRechazo(d.baseUrl, p.timbre.id));
    } else {
        (d.quitar ?? quitarTimbreNativo)(p.id);
    }
    avisarPushLlamada(p);
    return true;
}
