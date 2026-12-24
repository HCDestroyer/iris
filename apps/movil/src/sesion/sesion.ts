// Sesión de la app nativa: el mismo flujo que la PWA (`POST /sesion`, `POST /sesion/mfa` con el
// código TOTP, `GET /yo`), con la cookie que guarda el teléfono y el CSRF en el llavero. Se guarda
// en el teléfono solo lo no sensible (id, nombre, empresas) para abrir sin señal con la misma regla
// que la PWA: una verificación en línea de hace menos de 12 h, y a los 7 días se borra.
import type { Schema } from "@iris/contratos";
import { errorSesionAjena, ErrorTransporte, PREFIJO_PROBLEMA } from "@iris/sync";
import { CLAVE_USUARIO_RECORDADO, leerUsuarioRecordado, ofrecerHuella, textoUsuarioRecordado, type UsuarioRecordado } from "@iris/sync/campo";
import { crearClienteMovil } from "../api/cliente";
import { ErrorApi, errorDesdeRespuesta, errorSinConexion, resolver } from "../api/errores";
import { entorno, leerJson } from "../entorno";

export type EmpresaResumen = Schema<"EmpresaResumen">;
export type SesionIniciada = Schema<"SesionIniciada">;

export interface SesionCampo {
    usuarioId: number;
    nombre: string;
    correo: string;
    empresas: EmpresaResumen[];
    modoEmpresa: Schema<"Yo">["modoEmpresa"];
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
const horas = Number(process.env.EXPO_PUBLIC_IRIS_CAMPO_HORAS_SIN_SENAL);
/** Horas que una sesión verificada en línea permite abrir la app sin señal (12, como la PWA). */
export const HORAS_SIN_SENAL = Number.isFinite(horas) && horas >= 0 ? horas : 12;

export const CLAVE_SESION = "iris-campo-sesion";
export const CLAVE_CSRF = "iris-campo-csrf";
/** Se cerró sesión sin poder avisar a la API: bloquea la entrada automática hasta lograr el DELETE. */
export const CLAVE_CIERRE_PENDIENTE = "iris-campo-cierre-pendiente";
/** CSRF de la sesión que falta cerrar (el DELETE lo necesita). */
const CLAVE_CSRF_CIERRE = "iris-campo-csrf-cierre";
export const CODIGO_CAMBIO_CONTRASENA = "cambio_contrasena_requerido";
const claveEmpresa = (usuarioId: number) => `iris-campo-empresa-${usuarioId}`;

let csrf: string | null = null;

/** Token CSRF en memoria (lo leen los clientes al armar cada petición). */
export const leerCsrf = (): string | null => csrf;

/** Carga el CSRF guardado en el llavero (al abrir la app). */
export async function cargarCsrf(): Promise<void> {
    csrf = await entorno().secreto.leer(CLAVE_CSRF);
}

async function guardarCsrf(valor: string | null): Promise<void> {
    csrf = valor;
    if (valor) {
        await entorno().secreto.escribir(CLAVE_CSRF, valor);
    } else {
        await entorno().secreto.borrar(CLAVE_CSRF);
    }
}

/** Cliente con la sesión del teléfono (y la empresa fija si se da). */
export function cliente(empresa?: number | null) {
    const e = entorno();
    return crearClienteMovil({ baseUrl: e.baseUrl, fetch: e.fetch, leerCsrf, empresa: empresa ?? null });
}

/** ¿Se puede abrir sin señal con esta sesión guardada? */
export function usableSinSenal(s: SesionCampo, ahora = Date.now(), horasSinSenal = HORAS_SIN_SENAL): boolean {
    const edad = ahora - s.verificadoEn;
    return edad >= 0 && edad <= Math.min(horasSinSenal * HORA_MS, SIETE_DIAS_MS);
}

function esSesion(v: unknown): v is SesionCampo {
    const x = v as SesionCampo;
    return typeof v === "object" && v !== null && typeof x.usuarioId === "number" && typeof x.verificadoEn === "number" && Array.isArray(x.empresas);
}

/** La sesión guardada (o `null`); a los 7 días sin verificar se borra. */
export function sesionGuardada(ahora = Date.now()): SesionCampo | null {
    const s = leerJson(CLAVE_SESION, esSesion);
    if (s && ahora - s.verificadoEn > SIETE_DIAS_MS) {
        entorno().claves.borrar(CLAVE_SESION);
        return null;
    }
    return s;
}

/**
 * La API dijo que la sesión ya no vale (401, o 403 de sesión en el motor o en la cola de posiciones):
 * la guardada deja de servir para abrir sin señal y para la tarea del GPS.
 */
export function olvidarSesionGuardada(): void {
    entorno().claves.borrar(CLAVE_SESION);
}

export function guardarSesion(s: SesionCampo): void {
    entorno().claves.escribir(CLAVE_SESION, JSON.stringify(s));
}

export function sesionDesdeYo(yo: Schema<"Yo">, ahora = Date.now()): SesionCampo {
    return {
        usuarioId: yo.usuario.id,
        nombre: yo.usuario.nombre,
        correo: yo.usuario.correo,
        empresas: yo.empresas ?? [],
        modoEmpresa: yo.modoEmpresa,
        empresaActiva: yo.empresaActiva?.id ?? null,
        verificadoEn: ahora,
        permisos: yo.permisos ?? [],
        ...(yo.empresaActiva?.demo ? { demo: true } : {}),
    };
}

export function empresaElegida(usuarioId: number): number | null {
    const id = Number(entorno().claves.leer(claveEmpresa(usuarioId)));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function elegirEmpresa(usuarioId: number, empresa: number | null): void {
    if (empresa === null) {
        entorno().claves.borrar(claveEmpresa(usuarioId));
    } else {
        entorno().claves.escribir(claveEmpresa(usuarioId), String(empresa));
    }
}

/** `null` sin conector; la única o la elegida; `undefined` si falta elegir. */
export function empresaDeTrabajo(s: SesionCampo, elegida: number | null): number | null | undefined {
    if (s.modoEmpresa === "sin_conector") {
        return null;
    }
    if (elegida !== null && s.empresas.some((e) => e.id === elegida)) {
        return elegida;
    }
    return s.empresas.length === 1 ? s.empresas[0]?.id : undefined;
}

/** `POST /sesion`: guarda el CSRF; con MFA activo la sesión queda pendiente del código. */
export async function iniciarSesion(datos: Schema<"EntradaIniciarSesion">): Promise<SesionIniciada> {
    // Si quedó una sesión por cerrar en la API, se intenta una vez. Entrar con la contraseña siempre se
    // permite: si el DELETE no se puede por algo que no es la red (CSRF perdido, 403, 5xx), se descarta
    // el pendiente y la sesión vieja del servidor caduca sola. Sin red el login tampoco va.
    if ((await intentarCierrePendiente()) === "fallo") {
        await olvidarCierrePendiente();
    }
    const r = await resolver(cliente().POST("/api/v1/sesion", { body: datos }));
    await guardarCsrf(r.csrfToken);
    return r;
}

/** `POST /sesion/mfa` con el código TOTP: la API cambia la sesión por una nueva (y su CSRF). */
export async function verificarMfa(datos: Schema<"EntradaVerificarMFA">): Promise<SesionIniciada> {
    const r = await resolver(cliente().POST("/api/v1/sesion/mfa", { body: datos }));
    await guardarCsrf(r.csrfToken);
    return r;
}

/** GET /yo con la empresa elegida; un 403 `empresa_no_permitida` se repite sin ella. */
export async function leerYo(empresa: number | null): Promise<Schema<"Yo">> {
    const pedir = async (conEmpresa: number | null) => {
        const r = await cliente(conEmpresa)
            .GET("/api/v1/yo")
            .catch((e: unknown) => {
                throw errorSinConexion(e);
            });
        if (!r.response.ok || !r.data) {
            if (r.response.status === 401) {
                // Sesión cerrada o revocada en la API (p. ej. logout remoto): la guardada deja de valer
                // para abrir sin señal y para la tarea del GPS en segundo plano.
                olvidarSesionGuardada();
            }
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
 * Antes de cada envío o bajada del motor (como la PWA): la sesión del teléfono debe seguir siendo
 * del dueño de la cola y de su empresa. Si no, `errorSesionAjena()` y no sale nada.
 */
export async function verificarDueno(usuarioId: number, empresaId: number | null, ahora: () => number = Date.now): Promise<void> {
    let yo: Schema<"Yo">;
    try {
        yo = await leerYo(empresaId);
    } catch (e) {
        if (e instanceof ErrorApi) {
            throw e.estado === 0
                ? new ErrorTransporte("red", e.message)
                : new ErrorTransporte("http", e.titulo, e.estado, { type: `${PREFIJO_PROBLEMA}${e.codigo}`, title: e.titulo, status: e.estado });
        }
        throw e;
    }
    if (yo.usuario.id !== usuarioId) {
        throw errorSesionAjena("La sesión abierta en este teléfono es de otro usuario");
    }
    if (yo.usuario.cambioContrasenaRequerido) {
        throw new ErrorTransporte("http", "Tienes que cambiar tu contraseña", 403, {
            type: `${PREFIJO_PROBLEMA}${CODIGO_CAMBIO_CONTRASENA}`,
            title: "Tienes que cambiar tu contraseña",
            status: 403,
        });
    }
    if (empresaId !== null && yo.empresaActiva?.id !== empresaId) {
        throw errorSesionAjena("La sesión abierta ya no trabaja en esta empresa");
    }
    const guardada = sesionGuardada(ahora());
    if (guardada?.usuarioId === usuarioId) {
        guardarSesion({ ...guardada, verificadoEn: ahora() });
    }
}

/** `DELETE /sesion` con el CSRF de esa sesión. Un 401 (ya no existía) cuenta como cerrada. */
async function borrarSesionApi(csrfSesion: string | null): Promise<void> {
    const e = entorno();
    const c = crearClienteMovil({ baseUrl: e.baseUrl, fetch: e.fetch, leerCsrf: () => csrfSesion });
    try {
        await resolver(c.DELETE("/api/v1/sesion"));
    } catch (error) {
        if (!(error instanceof ErrorApi && error.estado === 401)) {
            throw error;
        }
    }
}

async function olvidarCierrePendiente(): Promise<void> {
    entorno().claves.borrar(CLAVE_CIERRE_PENDIENTE);
    await entorno().secreto.borrar(CLAVE_CSRF_CIERRE);
}

/** Desde cuándo hay un cierre pendiente (ms), o `null`. Lo ilegible o el formato viejo («1») cuentan como vencidos (0). */
function cierrePendienteDesde(): number | null {
    const texto = entorno().claves.leer(CLAVE_CIERRE_PENDIENTE);
    if (texto === null) {
        return null;
    }
    const desde = Number(texto);
    return Number.isFinite(desde) && desde > 1 ? desde : 0;
}

/** ¿Quedó un cierre de sesión sin llegar a la API? */
export function hayCierrePendiente(): boolean {
    return entorno().claves.leer(CLAVE_CIERRE_PENDIENTE) !== null;
}

export type ResultadoCierre = "listo" | "sin_red" | "fallo";

/**
 * Reintenta el `DELETE /sesion` de un cierre que no llegó a la API. Mientras siga pendiente, la app
 * no entra sola con la cookie vieja (entrar con la contraseña sí: ver `iniciarSesion`). Solo un 2xx o un 401 (la sesión
 * ya no existe) lo dan por cerrado; sin señal (`sin_red`) o con otro error (`fallo`: 403, 5xx…) sigue
 * pendiente. A los 7 días (la vida de la sesión) se olvida con su CSRF.
 */
export async function intentarCierrePendiente(ahora = Date.now()): Promise<ResultadoCierre> {
    const desde = cierrePendienteDesde();
    if (desde === null) {
        return "listo";
    }
    if (ahora - desde > SIETE_DIAS_MS) {
        await olvidarCierrePendiente();
        return "listo";
    }
    try {
        await borrarSesionApi(await entorno().secreto.leer(CLAVE_CSRF_CIERRE));
    } catch (e) {
        return e instanceof ErrorApi && e.estado === 0 ? "sin_red" : "fallo";
    }
    await olvidarCierrePendiente();
    return "listo";
}

/** `true` si no queda nada por cerrar. Mientras sea `false`, la app no entra sola (pide la contraseña). */
export async function reintentarCierrePendiente(ahora = Date.now()): Promise<boolean> {
    return (await intentarCierrePendiente(ahora)) === "listo";
}

/**
 * Cierra la sesión: olvida en el teléfono el CSRF, la sesión guardada y la empresa elegida, y hace
 * `DELETE /sesion`. Si no llega a la API (sin señal o error), queda un «cierre pendiente» que bloquea
 * la entrada automática y se reintenta antes de cualquier `GET /yo` o inicio de sesión.
 */
export async function cerrarSesion(usuarioId: number): Promise<void> {
    const csrfSesion = csrf;
    await guardarCsrf(null);
    entorno().claves.borrar(CLAVE_SESION);
    elegirEmpresa(usuarioId, null);
    try {
        await borrarSesionApi(csrfSesion);
    } catch {
        entorno().claves.escribir(CLAVE_CIERRE_PENDIENTE, String(Date.now()));
        if (csrfSesion) {
            await entorno().secreto.escribir(CLAVE_CSRF_CIERRE, csrfSesion);
        }
    }
}

/** El último usuario que entró en este teléfono (nombre y correo; nada sensible). */
export function usuarioRecordado(): UsuarioRecordado | null {
    return leerUsuarioRecordado(entorno().claves.leer(CLAVE_USUARIO_RECORDADO));
}

export function recordarUsuario(u: UsuarioRecordado): void {
    entorno().claves.escribir(CLAVE_USUARIO_RECORDADO, textoUsuarioRecordado(u));
}

/** «¿No eres tú?»: el teléfono deja de recordarlo (la sesión guardada y su cola no se tocan). */
export function olvidarUsuarioRecordado(): void {
    entorno().claves.borrar(CLAVE_USUARIO_RECORDADO);
}

/** «Desbloquear con huella» de «Yo»: `si`, `no` (lo apagó o dijo que no al ofrecimiento) o sin decidir. */
const CLAVE_HUELLA = "iris-campo-huella";
/** Se acaba de entrar con la contraseña: el primer aviso puede ofrecer la huella (una sola vez). */
const CLAVE_ENTRO_CON_CONTRASENA = "iris-campo-entro-con-contrasena";

/** ¿Está encendido «Desbloquear con huella»? Apagado por defecto: la app abre sin pedir nada. */
export function huellaActiva(): boolean {
    return entorno().claves.leer(CLAVE_HUELLA) === "si";
}

export function activarHuella(si: boolean): void {
    entorno().claves.escribir(CLAVE_HUELLA, si ? "si" : "no");
}

/** ¿Tiene el teléfono biometría con algo registrado? */
export async function biometriaDisponible(): Promise<boolean> {
    const biometria = entorno().biometria;
    return biometria ? biometria.disponible().catch(() => false) : false;
}

export function marcarEntradaConContrasena(): void {
    entorno().claves.escribir(CLAVE_ENTRO_CON_CONTRASENA, "1");
}

/**
 * Tras entrar con la contraseña, ¿se ofrece la huella? Una sola vez: solo si nunca se decidió (ni
 * «Usar huella» ni «no») y el teléfono tiene biometría. Consume la marca; quien la muestre guarda
 * «no» de inmediato (si acepta, pasa a «si»), así no vuelve a salir.
 */
export async function debeOfrecerHuella(): Promise<boolean> {
    const claves = entorno().claves;
    if (claves.leer(CLAVE_ENTRO_CON_CONTRASENA) === null) {
        return false;
    }
    claves.borrar(CLAVE_ENTRO_CON_CONTRASENA);
    return claves.leer(CLAVE_HUELLA) === null && (await biometriaDisponible());
}

/**
 * ¿Se pide la huella antes de abrir la sesión guardada? Con «Desbloquear con huella» encendido en
 * «Yo», biometría en el teléfono y una sesión guardada con su token en el llavero (`ofrecerHuella`).
 * No depende del usuario recordado: olvidarlo no salta el bloqueo. La huella solo desbloquea:
 * después se verifica como siempre (`GET /yo` o, sin señal, `usableSinSenal`). Nunca se guarda la
 * contraseña.
 */
export async function pedirHuella(guardada: SesionCampo | null): Promise<boolean> {
    const biometria = entorno().biometria;
    if (!huellaActiva() || !biometria || !guardada || !leerCsrf()) {
        return false;
    }
    const disponible = await biometria.disponible().catch(() => false);
    return ofrecerHuella({ huellaActiva: huellaActiva(), biometria: disponible, sesionGuardada: guardada, tokenGuardado: leerCsrf() !== null });
}

/**
 * «¿No eres tú?» con una sesión guardada en el teléfono (la pantalla de bloqueo o la de entrar):
 * cierra esa sesión por completo. `DELETE /sesion` (sin señal queda pendiente y nada entra solo
 * hasta lograrlo), borra el CSRF del llavero y la sesión guardada, apaga «Desbloquear con huella» y
 * olvida al usuario recordado. Lo pendiente de la cola no se borra: sale cuando su técnico vuelva a
 * entrar.
 */
export async function noSoyYo(): Promise<void> {
    const guardada = sesionGuardada();
    olvidarUsuarioRecordado();
    activarHuella(false);
    if (guardada || leerCsrf() !== null) {
        await cerrarSesion(guardada?.usuarioId ?? 0);
    }
}

/** Qué hacer al abrir la app (o al volver a verificar la sesión). */
export type Apertura =
    | { tipo: "entrar"; motivo?: "expirada" | "salida" }
    | { tipo: "huella"; guardada: SesionCampo }
    | { tipo: "yo"; yo: Schema<"Yo"> }
    | { tipo: "guardada"; sesion: SesionCampo }
    | { tipo: "sin_conexion" };

/**
 * La regla de apertura (la usa `App.tsx`): un cierre pendiente bloquea todo; con la huella encendida
 * y una sesión guardada se pide la huella antes de cualquier `GET /yo`; si no (o ya desbloqueada),
 * `GET /yo` y, sin señal, la guardada si es reciente.
 */
export async function abrirApp(desbloqueada: boolean): Promise<Apertura> {
    await cargarCsrf();
    // Se cerró sesión sin señal: antes de cualquier GET /yo se cierra en la API; mientras no se
    // pueda, nada entra solo (la cookie vieja no abre la app).
    if (!(await reintentarCierrePendiente())) {
        return { tipo: "entrar", motivo: "salida" };
    }
    const guardada = sesionGuardada();
    if (!desbloqueada && guardada && (await pedirHuella(guardada))) {
        return { tipo: "huella", guardada };
    }
    try {
        return { tipo: "yo", yo: await leerYo(guardada ? empresaElegida(guardada.usuarioId) : null) };
    } catch (e) {
        if (e instanceof ErrorApi && e.estado === 0) {
            return guardada && usableSinSenal(guardada) ? { tipo: "guardada", sesion: guardada } : { tipo: "sin_conexion" };
        }
        return guardada ? { tipo: "entrar", motivo: "expirada" } : { tipo: "entrar" };
    }
}

/** Pide la huella (o el rostro); `true` si la persona la confirmó. Un error del sistema cuenta como no. */
export async function autenticarConHuella(): Promise<boolean> {
    const biometria = entorno().biometria;
    if (!biometria) {
        return false;
    }
    return biometria.autenticar("Entra a Iris con tu huella").catch(() => false);
}
