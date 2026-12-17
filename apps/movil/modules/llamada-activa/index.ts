// Módulo nativo local (Android): mientras dura una llamada por la empresa, un servicio en primer
// plano de tipo micrófono con su notificación «Llamada en curso». Sin él, Android silencia el
// micrófono de una app que pasa a segundo plano (pantalla apagada con el botón, otra app encima) y
// el cliente dejaría de oír al técnico. No graba nada: solo declara que la app está en una llamada.
// En iOS, en la web de Expo y en Jest no existe: las funciones no hacen nada.
import { requireOptionalNativeModule } from "expo";

type ModuloLlamadaActiva = {
    iniciar(titulo: string, texto: string): void;
    detener(): void;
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
