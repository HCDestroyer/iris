import type { Schema } from "@iris/contratos";
import type { Route } from "@playwright/test";

/*
 * Ajustes de seguridad y MFA obligatorio para administradores en la API falsa (e2e/api-falsa.ts),
 * tipados con packages/contratos y fieles a identidad/ajustes_seguridad.go y middleware.go:
 *  - `GET /seguridad/ajustes` y `POST /seguridad/ajustes/editar` (versión → 409; encenderlo sin MFA
 *    propio → 422 `mfa_propio_requerido`);
 *  - con el ajuste encendido, la sesión de un administrador sin MFA solo puede `GET /yo`, configurar
 *    y activar el MFA, cambiar la contraseña, entrar o salir; lo demás, 403 `mfa_requerido`.
 */

type Problema = Schema<"Problema">;
type Ajustes = Schema<"AjustesSeguridad">;

export type OpcionesSeguridad = {
    /** «Exigir MFA a los administradores» encendido al empezar. */
    mfaObligatorio?: boolean;
    /** Administradores sin MFA que informa `adminsSinMfa` (por defecto, 2). */
    adminsSinMfa?: number;
    /** El servidor no tiene IRIS_CLAVE_CIFRADO. */
    sinMfaDisponible?: boolean;
};

export type ApiSeguridad = {
    ajustes: Ajustes;
    /** Cuerpos recibidos en `POST /seguridad/ajustes/editar`, con su Idempotency-Key. */
    ediciones: { cuerpo: Schema<"EntradaEditarAjustesSeguridad">; idempotencia: string | undefined }[];
    /** La sesión de este usuario está limitada a configurar el MFA. */
    limitada: (u: Schema<"Usuario">, privilegiado: boolean) => boolean;
    /** 403 `mfa_requerido` si la sesión está limitada y la ruta no está permitida. */
    cortar: (route: Route, limitada: boolean, metodo: string, ruta: string) => Promise<boolean>;
    manejar: (c: {
        route: Route;
        metodo: string;
        ruta: string;
        actual: Schema<"Usuario">;
        puede: (p: Schema<"Permiso">) => boolean;
        cuerpo: unknown;
        idempotencia: string | undefined;
    }) => Promise<boolean>;
};

const problema = (route: Route, p: Problema) => route.fulfill({ status: p.status, contentType: "application/problem+json", body: JSON.stringify(p) });

/** Lo que puede hacer una sesión limitada a configurar el MFA (identidad/ajustes_seguridad.go). */
function permitidaSinMfa(metodo: string, ruta: string): boolean {
    return (
        (metodo === "POST" && ["/api/v1/yo/mfa", "/api/v1/yo/mfa/activar", "/api/v1/yo/contrasena", "/api/v1/sesion"].includes(ruta)) ||
        (metodo === "DELETE" && ruta === "/api/v1/sesion") ||
        (metodo === "GET" && ruta === "/api/v1/yo")
    );
}

export function apiSeguridad(opciones: OpcionesSeguridad = {}): ApiSeguridad {
    const api: ApiSeguridad = {
        ajustes: {
            mfaObligatorioAdmins: opciones.mfaObligatorio === true,
            version: 1,
            mfaDisponible: opciones.sinMfaDisponible !== true,
            adminsSinMfa: opciones.adminsSinMfa ?? 2,
        },
        ediciones: [],
        limitada: (u, privilegiado) => api.ajustes.mfaObligatorioAdmins && api.ajustes.mfaDisponible && privilegiado && !u.mfaActivo,
        cortar: async (route, limitada, metodo, ruta) => {
            if (!limitada || permitidaSinMfa(metodo, ruta)) return false;
            await problema(route, {
                type: "urn:iris:problema:mfa_requerido",
                title: "Verificación en dos pasos requerida",
                status: 403,
                detail: "Tu usuario tiene permisos de administración y esta instalación exige la verificación en dos pasos: configúrala antes de continuar",
            });
            return true;
        },
        manejar: async ({ route, metodo, ruta, actual, puede, cuerpo, idempotencia }) => {
            if (ruta !== "/api/v1/seguridad/ajustes" && ruta !== "/api/v1/seguridad/ajustes/editar") return false;
            const prohibido = () => problema(route, { type: "urn:iris:problema:prohibido", title: "Sin permiso", status: 403 });
            if (!puede("empresas.todas")) return (await prohibido(), true);
            if (metodo === "GET" && ruta === "/api/v1/seguridad/ajustes") {
                if (!puede("seguridad.ver")) return (await prohibido(), true);
                await route.fulfill({ json: api.ajustes satisfies Ajustes });
                return true;
            }
            if (metodo === "POST" && ruta === "/api/v1/seguridad/ajustes/editar") {
                const e = cuerpo as Schema<"EntradaEditarAjustesSeguridad">;
                api.ediciones.push({ cuerpo: e, idempotencia });
                if (!puede("seguridad.configurar")) return (await prohibido(), true);
                if (e.version !== api.ajustes.version) {
                    await problema(route, { type: "urn:iris:problema:conflicto_version", title: "Conflicto de versión", status: 409 });
                    return true;
                }
                if (e.mfaObligatorioAdmins && !api.ajustes.mfaObligatorioAdmins && !actual.mfaActivo) {
                    await problema(route, {
                        type: "urn:iris:problema:mfa_propio_requerido",
                        title: "Regla de negocio",
                        status: 422,
                        detail: "Activa tu verificación en dos pasos antes de exigirla a los administradores",
                    });
                    return true;
                }
                api.ajustes = {
                    ...api.ajustes,
                    mfaObligatorioAdmins: e.mfaObligatorioAdmins,
                    version: api.ajustes.version + 1,
                    actualizadoPor: actual.id,
                    actualizadoEn: new Date().toISOString(),
                };
                await route.fulfill({ json: api.ajustes satisfies Ajustes });
                return true;
            }
            return false;
        },
    };
    return api;
}
