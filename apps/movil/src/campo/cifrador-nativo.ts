// AES-GCM nativo (`expo-crypto`: javax.crypto en Android, CryptoKit en iOS) y el llavero del sistema
// (`expo-secure-store`) para el cifrador de la cola (`cifrador.ts`). Hermes no trae `crypto.subtle`.
import type { CifradorSqlite } from "@iris/sync/sqlite";
import { AESEncryptionKey, AESKeySize, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import type { AlmacenSecreto } from "../entorno";
import { crearCifrador, nombreLlave, type MotorAes } from "./cifrador";
import type { ClaveMotor } from "./motor";

export const aesNativo: MotorAes = {
    async generarLlave() {
        return (await AESEncryptionKey.generate(AESKeySize.AES256)).encoded("base64");
    },
    async cifrar(llave, plano, asociado) {
        const sellado = await aesEncryptAsync(plano, await AESEncryptionKey.import(llave, "base64"), { additionalData: asociado, nonce: { length: 12 }, tagLength: 16 });
        return sellado.combined("base64");
    },
    async descifrar(llave, cifrado, asociado) {
        const sellado = AESSealedData.fromCombined(cifrado, { ivLength: 12, tagLength: 16 });
        return aesDecryptAsync(sellado, await AESEncryptionKey.import(llave, "base64"), { additionalData: asociado, output: "bytes" });
    },
};

/**
 * Llavero de la llave de la cola: «solo este dispositivo» y con el teléfono desbloqueado (la llave no
 * pasa a una copia de seguridad ni a otro teléfono; `allowBackup` ya está apagado en Android).
 */
const opciones: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export const llaveroNativo: AlmacenSecreto = {
    leer: (clave) => SecureStore.getItemAsync(clave, opciones),
    escribir: (clave, valor) => SecureStore.setItemAsync(clave, valor, opciones),
    borrar: (clave) => SecureStore.deleteItemAsync(clave, opciones),
};

export const cifradorNativo = (clave: ClaveMotor): CifradorSqlite => crearCifrador(nombreLlave(clave), llaveroNativo, aesNativo);
