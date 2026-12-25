// Sesión de la app de campo: la misma del panel (cookie `iris_sesion` + CSRF), leída con
// GET /yo y guardada en el teléfono (solo lo no sensible: id, nombre y empresas) para abrir sin
// señal. La empresa elegida se guarda por usuario.
//
// Regla para abrir sin señal: solo con la sesión guardada de un GET /yo correcto de hace menos de
// HORAS_SIN_SENAL horas (12 por defecto, NEXT_PUBLIC_IRIS_CAMPO_HORAS_SIN_SENAL) y sin cierre de
// sesión explícito; si no, «Conéctate para entrar». A los 7 días la sesión guardada se borra.
import type { Schema } from "@iris/contratos";
import { borrarLocal, escribirLocal, leerLocal, leerLocalJson } from "@/lib/almacen";
import { crearClienteIris } from "@/lib/api/cliente";
import { ErrorApi, errorDesdeRespuesta, errorSinConexion } from "@/lib/api/errores";
import { CODIGO_CAMBIO_REQUERIDO, rutaCambiarContrasena } from "@/lib/cuenta/sesion";
import { errorSesionAjena, ErrorTransporte } from "@iris/sync";
import { CLAVE_USUARIO_RECORDADO, leerUsuarioRecordado, textoUsuarioRecordado, type UsuarioRecordado } from "@iris/sync/campo";
import { cabecerasCampo } from "./app";

export type EmpresaResumen = Schema<"EmpresaResumen">;

export interface SesionCampo {
    usuarioId: number;
    nombre: string;
    correo: string;
    empresas: EmpresaResumen[];
    modoEmpresa: Schema<"Yo">["modoEmpresa"];
    /** Empresa activa que dio la API (la única, o la de la cabecera). */
    empresaActiva: number | null;
    /** Último GET /yo correcto de este usuario (ms). */
    verificadoEn: number;
    /**
     * Permisos efectivos de ese GET /yo: el «+» ofrece «Agregar formulario» solo con
     * `ordenes.registrar`. Ausente en una sesión guardada antes de esta versión (= sin permiso
     * hasta el próximo GET /yo con señal).
     */
    permisos?: string[];
    /** La empresa activa es de prueba (`empresaActiva.demo`): el encabezado muestra «Demo». */
    demo?: boolean;
}

const HORA_MS = 60 * 60 * 1000;
const SIETE_DIAS_MS = 7 * 24 * HORA_MS;
const horasConfiguradas = Number(process.env.NEXT_PUBLIC_IRIS_CAMPO_HORAS_SIN_SENAL);
/** Horas que una sesión verificada en línea permite abrir la app sin señal. */
export const HORAS_SIN_SENAL = Number.isFinite(horasConfiguradas) && horasConfiguradas >= 0 ? horasConfiguradas : 12;

/** ¿Se puede abrir sin señal con esta sesión guardada? */
export function usableSinSenal(s: SesionCampo, ahora = Date.now(), horas = HORAS_SIN_SENAL): boolean {
    const edad = ahora - s.verificadoEn;
    return edad >= 0 && edad <= Math.min(horas * HORA_MS, SIETE_DIAS_MS);
}

/** 403 de la API con una contraseña temporal: solo se puede cambiar (`GET /yo` trae `cambioContrasenaRequerido`). */
export const CODIGO_CAMBIO_CONTRASENA = CODIGO_CAMBIO_REQUERIDO;
/** Pantalla del panel (I3) que vuelve a `/campo` con carga completa al terminar. */
export const RUTA_CAMBIAR_CONTRASENA = rutaCambiarContrasena("/campo");

let yendoACambiarContrasena = false;

/** Lleva a cambiar la contraseña y vuelve a `/campo` (carga completa: la página es del panel). Una sola vez. */
export function irACambiarContrasena(): void {
    if (yendoACambiarContrasena) {
        return;
    }
    yendoACambiarContrasena = true;
    window.location.replace(RUTA_CAMBIAR_CONTRASENA);
}

/** ¿El problema de la API pide cambiar la contraseña? */
export function pideCambioContrasena(problema: { type?: string | null } | null | undefined): boolean {
    return problema?.type === `urn:iris:problema:${CODIGO_CAMBIO_CONTRASENA}`;
}

const CLAVE_SESION = "iris-campo-sesion";
/** Se cerró sesión sin señal: la cookie sigue en la API; al volver la señal se cierra allí. */
const CLAVE_CIERRE_PENDIENTE = "iris-campo-cierre-pendiente";
const claveEmpresa = (usuarioId: number) => `iris-campo-empresa-${usuarioId}`;

function esSesion(v: unknown): v is SesionCampo {
    const x = v as SesionCampo;
    return typeof v === "object" && v !== null && typeof x.usuarioId === "number" && typeof x.verificadoEn === "number" && Array.isArray(x.empresas);
}

/** La sesión guardada (o `null`); pasados 7 días desde la última verificación, se borra. */
export function sesionGuardada(ahora = Date.now()): SesionCampo | null {
    const s = leerLocalJson<SesionCampo | null>(CLAVE_SESION, (v): v is SesionCampo | null => v === null || esSesion(v), null);
    if (s && ahora - s.verificadoEn > SIETE_DIAS_MS) {
        borrarLocal(CLAVE_SESION);
        return null;
    }
    return s;
}

/** Marca un GET /yo correcto del mismo usuario (para la regla sin señal). */
export function marcarVerificada(usuarioId: number, ahora = Date.now()): void {
    const s = sesionGuardada(ahora);
    if (s && s.usuarioId === usuarioId) {
        guardarSesion({ ...s, verificadoEn: ahora });
    }
}

export function cierrePendiente(): boolean {
    return leerLocal(CLAVE_CIERRE_PENDIENTE) === "1";
}

export function marcarCierrePendiente(pendiente: boolean): void {
    if (pendiente) {
        escribirLocal(CLAVE_CIERRE_PENDIENTE, "1");
    } else {
        borrarLocal(CLAVE_CIERRE_PENDIENTE);
    }
}

export function guardarSesion(s: SesionCampo): void {
    escribirLocal(CLAVE_SESION, JSON.stringify(s));
}

/** Olvida la sesión guardada y la empresa elegida de ese usuario (cerrar sesión). */
export function olvidarSesion(usuarioId?: number): void {
    borrarLocal(CLAVE_SESION);
    if (usuarioId !== undefined) {
        borrarLocal(claveEmpresa(usuarioId));
    }
}

export function empresaElegida(usuarioId: number): number | null {
    const id = Number(leerLocal(claveEmpresa(usuarioId)));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function elegirEmpresa(usuarioId: number, empresa: number | null): void {
    if (empresa === null) {
        borrarLocal(claveEmpresa(usuarioId));
    } else {
        escribirLocal(claveEmpresa(usuarioId), String(empresa));
    }
}

export function sesionDesdeYo(yo: Schema<"Yo">): SesionCampo {
    return {
        usuarioId: yo.usuario.id,
        nombre: yo.usuario.nombre,
        correo: yo.usuario.correo,
        empresas: yo.empresas ?? [],
        modoEmpresa: yo.modoEmpresa,
        empresaActiva: yo.empresaActiva?.id ?? null,
        verificadoEn: Date.now(),
        permisos: yo.permisos ?? [],
        ...(yo.empresaActiva?.demo ? { demo: true } : {}),
    };
}

/**
 * GET /yo con la empresa elegida. Un 403 `empresa_no_permitida` (la guardada ya no vale) se
 * repite sin cabecera. Lanza `ErrorApi` (401 = sin sesión; estado 0 = sin señal).
 */
export async function leerYo(empresa: number | null): Promise<Schema<"Yo">> {
    const pedir = async (conEmpresa: number | null) => {
        const cliente = crearClienteIris({ leerEmpresa: () => conEmpresa ?? undefined, alProblemaEmpresa: () => undefined });
        const r = await cliente.GET("/api/v1/yo", { headers: cabecerasCampo() }).catch((e: unknown) => {
            throw errorSinConexion(e);
        });
        if (!r.response.ok || !r.data) {
            throw errorDesdeRespuesta(r.response, r.error);
        }
        return r.data;
    };
    try {
        return await pedir(empresa);
    } catch (e) {
        if (empresa !== null && e instanceof ErrorApi && e.codigo === "empresa_no_permitida") {
            return pedir(null);
        }
        throw e;
    }
}

/**
 * Empresa con la que trabaja el teléfono: `null` sin conector; la única o la elegida; `undefined`
 * si hay varias y falta elegir (o el usuario no tiene ninguna).
 */
export function empresaDeTrabajo(s: SesionCampo, elegida: number | null): number | null | undefined {
    if (s.modoEmpresa === "sin_conector") {
        return null;
    }
    if (elegida !== null && s.empresas.some((e) => e.id === elegida)) {
        return elegida;
    }
    if (s.empresas.length === 1) {
        return s.empresas[0]?.id;
    }
    return undefined;
}

/**
 * Antes de cada envío o bajada del motor: GET /yo debe ser del dueño de la cola (y de su
 * empresa). Si no, `errorSesionAjena()` (la PWA desmonta el motor sin enviar nada). Errores de
 * red o de sesión vuelven como `ErrorTransporte` para el motor.
 */
export async function verificarDueno(usuarioId: number, empresaId: number | null): Promise<void> {
    let yo: Schema<"Yo">;
    try {
        yo = await leerYo(empresaId);
    } catch (e) {
        if (e instanceof ErrorApi) {
            throw e.estado === 0
                ? new ErrorTransporte("red", e.message)
                : new ErrorTransporte("http", e.titulo, e.estado, { type: `urn:iris:problema:${e.codigo}`, title: e.titulo, status: e.estado });
        }
        throw e;
    }
    if (yo.usuario.id !== usuarioId) {
        throw errorSesionAjena("La sesión abierta en este navegador es de otro usuario");
    }
    if (yo.usuario.cambioContrasenaRequerido) {
        // Igual que respondería la API a cualquier otra llamada: nada sale hasta cambiarla.
        throw new ErrorTransporte("http", "Tienes que cambiar tu contraseña", 403, {
            type: `urn:iris:problema:${CODIGO_CAMBIO_CONTRASENA}`,
            title: "Tienes que cambiar tu contraseña",
            status: 403,
        });
    }
    if (empresaId !== null && yo.empresaActiva?.id !== empresaId) {
        throw errorSesionAjena("La sesión abierta ya no trabaja en esta empresa");
    }
    marcarVerificada(usuarioId);
}

/** DELETE /sesion con el canal de campo; lanza si no hay señal (o la API falla). */
export async function cerrarSesionApi(): Promise<void> {
    const cliente = crearClienteIris({ alProblemaEmpresa: () => undefined });
    const r = await cliente.DELETE("/api/v1/sesion", { headers: cabecerasCampo() }).catch((e: unknown) => {
        throw errorSinConexion(e);
    });
    if (!r.response.ok && r.response.status !== 401) {
        throw errorDesdeRespuesta(r.response, r.error);
    }
}

/** El último usuario que entró en este navegador (nombre y correo; nada sensible). */
export function usuarioRecordado(): UsuarioRecordado | null {
    return leerUsuarioRecordado(leerLocal(CLAVE_USUARIO_RECORDADO) ?? null);
}

export function recordarUsuario(u: UsuarioRecordado): void {
    escribirLocal(CLAVE_USUARIO_RECORDADO, textoUsuarioRecordado(u));
}

/** «¿No eres tú?»: el navegador deja de recordarlo (la sesión guardada y su cola no se tocan). */
export function olvidarUsuarioRecordado(): void {
    borrarLocal(CLAVE_USUARIO_RECORDADO);
}

/** Qué limpiar de las bases de campo del navegador (`AlmacenDexie.limpiarBasesDeCampo`). */
export type LimpiezaBases = { modo: "sin_sesion" } | { modo: "otra_persona"; excepto: string };

/**
 * Qué se limpia de las bases de campo según cómo arrancó la app (contrato sync.md §1, «Sesión
 * perdida u otra persona», y argosisp.md 0.10.0 §3.4.8):
 * - sin sesión (401 por sesión vencida o revocada, sin entrar o cerrada sin señal): de todas, lo
 *   que vino del servidor y lo sensible; la cola sin enviar queda para su dueño;
 * - con la sesión de una persona (entró otra persona en el teléfono): de las bases de las demás, lo
 *   mismo; su cola sin enviar nunca se borra y queda bloqueada hasta que vuelva su autor;
 * - cargando, sin señal o con error: nada.
 */
export function limpiezaDeBases(fase: string, usuarioId?: number, motivo?: string): LimpiezaBases | null {
    if (fase === "sin_sesion" || (fase === "conectate" && motivo === "sesion_cerrada")) {
        return { modo: "sin_sesion" };
    }
    if (fase === "lista" && usuarioId !== undefined) {
        return { modo: "otra_persona", excepto: `iris-campo-${usuarioId}-` };
    }
    return null;
}
