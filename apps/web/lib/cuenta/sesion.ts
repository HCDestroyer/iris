import type { Schema } from "@iris/contratos";
import type { Permiso } from "../menu";
import { rutaSegura } from "../tiempo";

/*
 * Contraseña temporal (i1.md, PR #21): tras un reinicio de MFA el usuario entra con la
 * contraseña que le dio un administrador y la API corta toda petición de esa sesión con 403
 * `cambio_contrasena_requerido` (salvo `GET /yo`, `POST /yo/contrasena` y entrar o salir) hasta
 * que la cambie. El panel lo detecta en `GET /yo` (`usuario.cambioContrasenaRequerido`), en el
 * inicio de sesión y en cualquier 403 con ese código, y lleva a `/cambiar-contrasena`.
 */

export const RUTA_CAMBIAR_CONTRASENA = "/cambiar-contrasena";
export const RUTA_MFA = "/cuenta/mfa";
export const CODIGO_CAMBIO_REQUERIDO = "cambio_contrasena_requerido";

/*
 * MFA obligatorio para administradores (Administración › Seguridad): con el ajuste encendido, la
 * sesión de un administrador sin MFA solo puede configurarlo; la API responde 403 `mfa_requerido`
 * a lo demás y `GET /yo` lo dice con `mfaPorConfigurar`. El panel lleva a `/configurar-mfa`, fuera
 * del layout del panel (como `/cambiar-contrasena`), porque ahí no se puede leer nada más.
 */
export const RUTA_CONFIGURAR_MFA_OBLIGATORIO = "/configurar-mfa";
export const CODIGO_MFA_REQUERIDO = "mfa_requerido";

/** Destino seguro para volver: ni el login ni las propias pantallas de la cuenta. */
export function siguienteSeguro(valor: string | null | undefined, origen?: string): string {
    const ruta = rutaSegura(valor, "/", origen);
    return ruta.startsWith(RUTA_CAMBIAR_CONTRASENA) || ruta.startsWith(RUTA_CONFIGURAR_MFA_OBLIGATORIO) ? "/" : ruta;
}

/** `/configurar-mfa?siguiente=<ruta>` (sin `siguiente` si es el inicio). */
export function rutaConfigurarMfaObligatorio(siguiente: string): string {
    const destino = siguienteSeguro(siguiente);
    return destino === "/" ? RUTA_CONFIGURAR_MFA_OBLIGATORIO : `${RUTA_CONFIGURAR_MFA_OBLIGATORIO}?${new URLSearchParams({ siguiente: destino })}`;
}

/** La sesión está limitada a configurar el MFA (`GET /yo`). */
export function requiereMfa(yo: Pick<Schema<"Yo">, "mfaPorConfigurar"> | undefined): boolean {
    return yo?.mfaPorConfigurar === true;
}

/** `/cambiar-contrasena?siguiente=<ruta>` (sin `siguiente` si es el inicio). */
export function rutaCambiarContrasena(siguiente: string): string {
    const destino = siguienteSeguro(siguiente);
    return destino === "/" ? RUTA_CAMBIAR_CONTRASENA : `${RUTA_CAMBIAR_CONTRASENA}?${new URLSearchParams({ siguiente: destino })}`;
}

/** `/cuenta/mfa?siguiente=<ruta>` (sin `siguiente` si es el inicio). */
export function rutaConfigurarMfa(siguiente: string): string {
    const destino = siguienteSeguro(siguiente);
    return destino === "/" ? RUTA_MFA : `${RUTA_MFA}?${new URLSearchParams({ siguiente: destino })}`;
}

/** La app de campo se abre con navegación completa (queda bajo su service worker). */
export function esRutaCampo(ruta: string): boolean {
    return ruta === "/campo" || ruta.startsWith("/campo?") || ruta.startsWith("/campo/");
}

export function requiereCambio(usuario: Pick<Schema<"Usuario">, "cambioContrasenaRequerido"> | undefined): boolean {
    return usuario?.cambioContrasenaRequerido === true;
}

/**
 * «Reiniciar MFA» se ofrece con `usuarios.reiniciar_mfa`, sobre otro usuario (la API responde
 * 422 `reinicio_mfa_propio`) y con MFA activo (sin MFA, 422 `mfa_no_configurado`).
 */
export function puedeReiniciarMfa(permisos: readonly Permiso[], yoId: number, usuario: Pick<Schema<"Usuario">, "id" | "mfaActivo">): boolean {
    return permisos.includes("usuarios.reiniciar_mfa") && usuario.id !== yoId && usuario.mfaActivo;
}

/**
 * «Restablecer contraseña» se ofrece con `usuarios.restablecer_contrasena`, sobre otra persona
 * activa (la API responde 422 `restablecer_propia`, `usuario_integracion` o `usuario_inactivo`).
 */
export function puedeRestablecerContrasena(
    permisos: readonly Permiso[],
    yoId: number,
    usuario: Pick<Schema<"Usuario">, "id" | "tipo" | "activo">,
): boolean {
    return permisos.includes("usuarios.restablecer_contrasena") && usuario.id !== yoId && usuario.tipo === "persona" && usuario.activo;
}

/** Qué se cortó al cambiarla: las otras sesiones, los tokens de API y el acceso desde Argos. */
export function textoCortesContrasena(r: Pick<Schema<"ContrasenaCambiada">, "tokensRevocados" | "vinculosSsoBorrados">): string {
    const partes = ["cerramos tus otras sesiones abiertas"];
    if (r.tokensRevocados > 0) partes.push(r.tokensRevocados === 1 ? "revocamos tu token de API" : `revocamos tus ${r.tokensRevocados} tokens de API`);
    if (r.vinculosSsoBorrados > 0) partes.push("quitamos la entrada directa desde Argos (la próxima vez te pedirá vincular otra vez)");
    const ultima = partes.pop() ?? "";
    const texto = partes.length > 0 ? `${partes.join(", ")} y ${ultima}` : ultima;
    return `${texto.charAt(0).toUpperCase()}${texto.slice(1)}.`;
}

type Oyente = () => void;
const oyentes = new Set<Oyente>();

/** El panel escucha el 403 `cambio_contrasena_requerido` de cualquier petición. */
export function suscribirCambioRequerido(oyente: Oyente): () => void {
    oyentes.add(oyente);
    return () => {
        oyentes.delete(oyente);
    };
}

export function notificarCambioRequerido(): void {
    for (const oyente of oyentes) {
        oyente();
    }
}

const oyentesMfa = new Set<Oyente>();

/** El panel escucha el 403 `mfa_requerido` de cualquier petición. */
export function suscribirMfaRequerido(oyente: Oyente): () => void {
    oyentesMfa.add(oyente);
    return () => {
        oyentesMfa.delete(oyente);
    };
}

export function notificarMfaRequerido(): void {
    for (const oyente of oyentesMfa) {
        oyente();
    }
}
