"use client";

import { Aviso, Boton } from "@iris/ui";
import { Volume2, VolumeX } from "lucide-react";
import { useSyncExternalStore } from "react";
import { activarSonido, audioBloqueado, suscribirAudio } from "@/lib/voz/audio-remoto";

/** ¿El navegador bloqueó el audio de la llamada? (se quita solo cuando vuelve a sonar). */
export function useAudioBloqueado(): boolean {
    return useSyncExternalStore(suscribirAudio, audioBloqueado, () => false);
}

/**
 * El audio de la llamada en llano (panel y app de campo): si el navegador no deja sonar el audio,
 * «Toca para activar el sonido»; si la llamada está en curso y no llega audio del otro lado, se dice
 * (para que no parezca que el cliente calla).
 */
export function AvisoAudioLlamada({ sinAudio }: { sinAudio: boolean }) {
    const bloqueado = useAudioBloqueado();
    if (bloqueado) {
        return (
            <Aviso
                tono="warning"
                titulo="El navegador no deja sonar la llamada"
                icono={VolumeX}
                data-slot="audio-bloqueado"
                accion={
                    <Boton tamano="sm" onClick={activarSonido}>
                        <Volume2 aria-hidden />
                        Toca para activar el sonido
                    </Boton>
                }
            >
                Toca el botón (o cualquier parte de la pantalla) y vas a oír al otro lado.
            </Aviso>
        );
    }
    if (sinAudio) {
        return (
            <Aviso tono="warning" titulo="Sin audio del otro lado" icono={VolumeX} role="status" data-slot="sin-audio">
                No llega sonido desde hace unos segundos. Si sigue así, cuelga y vuelve a llamar.
            </Aviso>
        );
    }
    return null;
}
