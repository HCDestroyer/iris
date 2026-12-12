// Cifrador de la cola del teléfono (`CifradorSqlite` de `@iris/sync/sqlite`): AES-GCM de 256 bits con
// una llave por base (usuario y empresa) que vive solo en el llavero del sistema (`expo-secure-store`:
// en Android, cifrada por una llave del Android Keystore que no sale del teléfono; en iOS, el
// Keychain «solo este dispositivo»). La llave nunca va al archivo SQLite, al almacén de claves, a un
// log ni a la API. Sin React ni módulos nativos: lo nativo (`expo-crypto`) entra por `MotorAes`
// (ver `cifrador-nativo.ts`) y las pruebas ponen el suyo.
import type { CifradorSqlite } from "@iris/sync/sqlite";
import type { AlmacenSecreto } from "../entorno";
import type { ClaveMotor } from "./motor";

/** AES-GCM del teléfono. Las llaves y lo cifrado van en base64; el IV (12 bytes) y la etiqueta (16), dentro. */
export interface MotorAes {
    /** Una llave nueva de 256 bits, al azar. */
    generarLlave(): Promise<string>;
    /** IV al azar + cifrado + etiqueta, en base64. */
    cifrar(llave: string, plano: Uint8Array, asociado: Uint8Array): Promise<string>;
    /** Falla si la llave, el texto o los datos asociados no son los mismos. */
    descifrar(llave: string, cifrado: string, asociado: Uint8Array): Promise<Uint8Array>;
}

/** Nombre de la llave en el llavero: una por base (`iris-campo-<usuario>-<empresa>.db`). */
export const nombreLlave = ({ usuarioId, empresaId }: ClaveMotor) => `iris-campo-llave-${usuarioId}-${empresaId ?? 0}`;

/** Texto → UTF-8 (sin depender de `TextEncoder`). */
export function utf8(texto: string): Uint8Array {
    const bytes: number[] = [];
    for (const c of texto) {
        const p = c.codePointAt(0) ?? 0;
        if (p < 0x80) {
            bytes.push(p);
        } else if (p < 0x800) {
            bytes.push(0xc0 | (p >> 6), 0x80 | (p & 0x3f));
        } else if (p < 0x10000) {
            bytes.push(0xe0 | (p >> 12), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
        } else {
            bytes.push(0xf0 | (p >> 18), 0x80 | ((p >> 12) & 0x3f), 0x80 | ((p >> 6) & 0x3f), 0x80 | (p & 0x3f));
        }
    }
    return Uint8Array.from(bytes);
}

/** UTF-8 → texto (sin depender de `TextDecoder`). */
export function deUtf8(bytes: Uint8Array): string {
    let texto = "";
    for (let i = 0; i < bytes.length; ) {
        const b = bytes[i] ?? 0;
        const largo = b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
        let p = largo === 1 ? b : b & (0xff >> (largo + 1));
        for (let j = 1; j < largo; j++) {
            p = (p << 6) | ((bytes[i + j] ?? 0) & 0x3f);
        }
        texto += String.fromCodePoint(p);
        i += largo;
    }
    return texto;
}

/**
 * El cifrador de una base. La llave se crea la primera vez que hace falta y se guarda en el llavero;
 * si el llavero ya no la puede abrir (p. ej. el sistema invalidó su llave), se reemplaza: lo cifrado
 * con la anterior ya no abre y `AlmacenSqlite` lo descarta con el aviso «se borraron por seguridad».
 */
export function crearCifrador(nombre: string, llavero: AlmacenSecreto, aes: MotorAes): CifradorSqlite {
    let llave: Promise<string> | null = null;
    const obtener = (): Promise<string> => {
        llave ??= (async () => {
            let guardada: string | null = null;
            try {
                guardada = await llavero.leer(nombre);
            } catch {
                await llavero.borrar(nombre).catch(() => undefined);
            }
            if (guardada) {
                return guardada;
            }
            const nueva = await aes.generarLlave();
            await llavero.escribir(nombre, nueva);
            return nueva;
        })();
        // Si falló (llavero no disponible), la próxima vez se intenta de nuevo.
        llave.catch(() => {
            llave = null;
        });
        return llave;
    };
    return {
        async cifrar(plano, asociado) {
            return aes.cifrar(await obtener(), utf8(plano), utf8(asociado));
        },
        async descifrar(cifrado, asociado) {
            return deUtf8(await aes.descifrar(await obtener(), cifrado, utf8(asociado)));
        },
        async olvidar() {
            llave = null;
            await llavero.borrar(nombre);
        },
    };
}
