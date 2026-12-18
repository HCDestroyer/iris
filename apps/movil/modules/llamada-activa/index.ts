// Módulo nativo local (Android), dos piezas:
//  - Mientras dura una llamada por la empresa, un servicio en primer plano de tipo micrófono con su
//    notificación «Llamada en curso». Sin él, Android silencia el micrófono de una app que pasa a
//    segundo plano. No graba nada: solo declara que la app está en una llamada.
//  - La llamada entrante (contratos/voz.md §3.12, E4c fase 4): la notificación de llamada del sistema
//    con tono, «Rechazar», «Contestar», «Silenciar» y pantalla completa sobre el bloqueo. «Rechazar» y
//    «Silenciar» de la notificación los hace el nativo sin abrir la app; «Contestar» y tocarla abren
//    la app (evento «timbre» o `timbrePendiente()` al arrancar).
// En iOS, en la web de Expo y en Jest no existe: las funciones no hacen nada.
import { requireOptionalNativeModule } from "expo";

/** Lo que el nativo sabe de la llamada que suena (y qué tocó el técnico). */
export type TimbreNativo = {
    id: string;
    titulo: string;
    numero: string;
    clave: string;
    /** Milisegundos desde 1970. */
    venceEn: number;
    /** `sonando`, `ver` (tocó la notificación), `contestar` o `rechazado` (desde la notificación). */
    accion: string;
};

type Suscripcion = { remove(): void };

type ModuloLlamadaActiva = {
    iniciar(titulo: string, texto: string): void;
    detener(): void;
    mostrarTimbre(id: string, titulo: string, numero: string, clave: string, venceEn: number, urlRechazo: string): void;
    silenciarTimbre(id: string): void;
    quitarTimbre(id: string): void;
    timbrePendiente(): TimbreNativo | null;
    sobreBloqueo(si: boolean): void;
    puedePantallaCompleta(): boolean;
    abrirAjustesPantallaCompleta(): void;
    addListener(evento: "timbre", f: (t: TimbreNativo) => void): Suscripcion;
};

const modulo = requireOptionalNativeModule<ModuloLlamadaActiva>("LlamadaActiva");

/** Enciende el servicio (solo con la app al frente y el permiso del micrófono dado). */
export function iniciarLlamadaActiva(titulo: string, texto: string): void {
    try {
        modulo?.iniciar(titulo, texto);
    } catch {
        // Sin el servicio la llamada sigue; solo podría cortarse el micrófono al apagar la pantalla.
    }
}

export function detenerLlamadaActiva(): void {
    try {
        modulo?.detener();
    } catch {
        // Ya detenido.
    }
}

function intentar<T>(f: () => T, siFalla: T): T {
    try {
        return modulo ? f() : siFalla;
    } catch {
        return siFalla;
    }
}

/** La notificación de la llamada entrante (la misma llamada dos veces no vuelve a sonar). */
export function mostrarTimbreNativo(t: Omit<TimbreNativo, "accion">, urlRechazo: string): void {
    intentar(() => modulo?.mostrarTimbre(t.id, t.titulo, t.numero, t.clave, t.venceEn, urlRechazo), undefined);
}

export function silenciarTimbreNativo(id: string): void {
    intentar(() => modulo?.silenciarTimbre(id), undefined);
}

export function quitarTimbreNativo(id: string): void {
    intentar(() => modulo?.quitarTimbre(id), undefined);
}

export function timbrePendienteNativo(): TimbreNativo | null {
    return intentar(() => modulo?.timbrePendiente() ?? null, null);
}

export function sobreBloqueoNativo(si: boolean): void {
    intentar(() => modulo?.sobreBloqueo(si), undefined);
}

export function puedePantallaCompletaNativo(): boolean {
    return intentar(() => modulo?.puedePantallaCompleta() ?? true, true);
}

export function abrirAjustesPantallaCompletaNativo(): void {
    intentar(() => modulo?.abrirAjustesPantallaCompleta(), undefined);
}

export function escucharTimbreNativo(f: (t: TimbreNativo) => void): () => void {
    const s = intentar(() => modulo?.addListener("timbre", f) ?? null, null);
    return () => s?.remove();
}
