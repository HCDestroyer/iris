// Lo nativo de «Llamar por la empresa» (E4c, contratos/voz.md §3.12) en Android. Las pruebas lo
// reemplazan (`NativoTelefono`), así la lógica de `telefono.tsx` corre sin teléfono:
//  - WebRTC: `react-native-webrtc` (`registerGlobals` pone `RTCPeerConnection`, `MediaStream` y
//    `navigator.mediaDevices` donde JsSIP los busca) y JsSIP 3.13 de `@iris/telefono/jssip`, el mismo
//    agente del navegador. Se cargan solo al llamar (import dinámico).
//  - Micrófono: el permiso del sistema (`RECORD_AUDIO`) y `getUserMedia`. Nada se graba: el audio va
//    en vivo por WebRTC al relevo de la empresa.
//  - Audio de la llamada: `react-native-incall-manager` (modo llamada, auricular o altavoz, sensor de
//    proximidad que apaga la pantalla junto a la oreja, pantalla encendida mientras dura y foco de audio).
//  - Pantalla apagada o la app atrás: el servicio en primer plano de tipo micrófono del módulo local
//    `modules/llamada-activa` (sin él Android silencia el micrófono de una app en segundo plano).
import type { ConfigUa, UaSip } from "@iris/telefono";
// Solo los tipos: los módulos nativos se cargan al llamar (import dinámico).
import type InCallManager from "react-native-incall-manager";
import type * as WebrtcTipos from "react-native-webrtc";
import * as Crypto from "expo-crypto";
import { Linking, PermissionsAndroid, Platform } from "react-native";
import {
    abrirAjustesPantallaCompletaNativo,
    detenerLlamadaActiva,
    escucharTimbreNativo,
    iniciarLlamadaActiva,
    puedePantallaCompletaNativo,
    quitarTimbreNativo,
    silenciarTimbreNativo,
    sobreBloqueoNativo,
    timbrePendienteNativo,
    type TimbreNativo,
} from "../../modules/llamada-activa";

export type PermisoMicrofono = "granted" | "denied" | "prompt";

export interface NativoTelefono {
    /** WebRTC y JsSIP cargados; devuelve cómo crear el agente SIP. */
    cargarUa(): Promise<(c: ConfigUa) => UaSip>;
    /** El permiso del micrófono sin preguntar: `prompt` si el sistema todavía puede preguntar. */
    permisoMicrofono(): Promise<PermisoMicrofono>;
    /** Pide el permiso si falta y abre el micrófono. Falla con `{ estado }` (`esErrorMicrofono`). */
    pedirMicrofono(): Promise<MediaStream>;
    /** El audio del cliente: con WebRTC nativo suena solo; esto lo calla y lo vuelve a poner. */
    reproducir(s: MediaStream): () => void;
    /** Modo llamada (auricular, proximidad, pantalla encendida) mientras dura la llamada. */
    audio: { iniciar(): void; altavoz(si: boolean): void; terminar(): void };
    /** La notificación «Llamada en curso» que mantiene el micrófono con la pantalla apagada. */
    llamadaActiva: { iniciar(titulo: string, texto: string): void; detener(): void };
    /** Los ajustes de la app (para dar el permiso del micrófono si lo negó para siempre). */
    abrirAjustes(): void;
    /** La parte azarosa del `Contact` SIP (Hermes no trae `crypto.getRandomValues`). */
    azar(): string;
    /**
     * La llamada entrante (E4c fase 4): la notificación de llamada del sistema la pone la tarea del push
     * (`push/llamada.ts`); aquí, lo que la app hace con ella.
     */
    entrantes: EntrantesNativo;
}

export interface EntrantesNativo {
    /** La que suena (y qué tocó el técnico en la notificación), al abrir o volver a la app. */
    pendiente(): TimbreNativo | null;
    /** Tocó la notificación, «Contestar» o «Rechazar» (también con la app al frente). */
    escuchar(fn: (t: TimbreNativo) => void): () => void;
    /** Quita la notificación (y su timbre). */
    quitar(id: string): void;
    /** La notificación sigue, sin timbre. */
    silenciar(id: string): void;
    /** La app sobre la pantalla bloqueada mientras suena o se habla. */
    sobreBloqueo(si: boolean): void;
    /** Android 14+: si puede mostrar la llamada a pantalla completa. */
    puedePantallaCompleta(): boolean;
    abrirAjustesPantallaCompleta(): void;
}

/** Un error del micrófono con la forma que reconoce el motor (`esErrorMicrofono`). */
export class ErrorMicrofonoNativo extends Error {
    readonly estado: "denegado" | "sin_microfono" | "no_disponible";
    constructor(estado: "denegado" | "sin_microfono" | "no_disponible") {
        super(`micrófono ${estado}`);
        this.name = "ErrorMicrofonoNativo";
        this.estado = estado;
    }
}

type ModuloWebrtc = typeof WebrtcTipos;
type ModuloInCall = typeof InCallManager;

let webrtc: ModuloWebrtc | null = null;
let incall: ModuloInCall | null = null;
/** El sistema ya no vuelve a preguntar (la persona eligió «No volver a preguntar»). */
let negadoParaSiempre = false;

async function cargarWebrtc(): Promise<ModuloWebrtc> {
    if (!webrtc) {
        const m = await import("react-native-webrtc");
        m.registerGlobals();
        webrtc = m;
    }
    return webrtc;
}

async function cargarInCall(): Promise<ModuloInCall | null> {
    if (!incall) {
        try {
            incall = (await import("react-native-incall-manager")).default;
        } catch {
            return null;
        }
    }
    return incall;
}

const PERMISO = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;

export function nativoTelefono(): NativoTelefono {
    return {
        async cargarUa() {
            await cargarWebrtc();
            void cargarInCall();
            const { cargarJssip } = await import("@iris/telefono/jssip");
            return cargarJssip();
        },
        async permisoMicrofono() {
            if (Platform.OS !== "android") return "prompt";
            if (await PermissionsAndroid.check(PERMISO)) return "granted";
            return negadoParaSiempre ? "denied" : "prompt";
        },
        async pedirMicrofono() {
            if (Platform.OS === "android" && !(await PermissionsAndroid.check(PERMISO))) {
                const r = await PermissionsAndroid.request(PERMISO);
                if (r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) negadoParaSiempre = true;
                if (r !== PermissionsAndroid.RESULTS.GRANTED) throw new ErrorMicrofonoNativo("denegado");
            }
            const m = await cargarWebrtc();
            try {
                const flujo = await m.mediaDevices.getUserMedia({ audio: true, video: false });
                return flujo as unknown as MediaStream;
            } catch {
                throw new ErrorMicrofonoNativo("no_disponible");
            }
        },
        reproducir(s) {
            for (const t of s.getAudioTracks()) t.enabled = true;
            return () => {
                for (const t of s.getAudioTracks()) t.enabled = false;
            };
        },
        audio: {
            iniciar() {
                void cargarInCall().then((i) => i?.start({ media: "audio", auto: true }));
            },
            altavoz(si) {
                incall?.setForceSpeakerphoneOn(si);
            },
            terminar() {
                try {
                    incall?.setForceSpeakerphoneOn(false);
                    incall?.stop();
                } catch {
                    // Ya detenido.
                }
            },
        },
        llamadaActiva: { iniciar: iniciarLlamadaActiva, detener: detenerLlamadaActiva },
        abrirAjustes() {
            void Linking.openSettings();
        },
        entrantes: {
            pendiente: timbrePendienteNativo,
            escuchar: escucharTimbreNativo,
            quitar: quitarTimbreNativo,
            silenciar: silenciarTimbreNativo,
            sobreBloqueo: sobreBloqueoNativo,
            puedePantallaCompleta: puedePantallaCompletaNativo,
            abrirAjustesPantallaCompleta: abrirAjustesPantallaCompletaNativo,
        },
        azar() {
            return Array.from(Crypto.getRandomBytes(6), (b) => b.toString(36).padStart(2, "0"))
                .join("")
                .slice(0, 10);
        },
    };
}
