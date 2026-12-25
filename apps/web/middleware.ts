import { NextResponse, type NextRequest } from "next/server";
import { cabeceraHsts, nuevoNonce, origenPublico, politicaContenido } from "./lib/seguridad/cabeceras";

// Dos trabajos, en cada página (no en /api, los estáticos del build ni /sw.js):
//
// 1. Cabeceras por petición: la CSP con un nonce nuevo para los scripts (Next lo lee de la cabecera
//    de la petición y lo pone en los suyos) y HSTS si el panel se publica por https.
//
// 2. Sin cookie de sesión no se sirve el panel: se manda al inicio de sesión con la ruta de vuelta.
//    La cookie es HttpOnly y aquí no se valida (eso lo hace la API en GET /yo; un 401 también lleva
//    al inicio de sesión). /campo (I4) no exige sesión aquí: su shell lo sirve el service worker sin
//    señal y la propia app pide entrar cuando GET /yo responde 401.
//
// El portal de soporte (/soporte) es otro actor: nunca exige `iris_sesion`. Sin la cookie del
// portal (`iris_portal`) manda a /soporte/entrar, que pide entrar desde el portal del proveedor.
// /soporte/entrar no exige nada (lee el ticket del fragmento, que el servidor nunca ve).
// La encuesta pública (/encuesta#<token>) tampoco: es sin sesión y el token va en el fragmento.
// Ni el autologin desde Argos (/sso/entrar#<ticket>), que abre la sesión.
// Ni las páginas legales públicas que revisa Meta (privacidad, términos y eliminación de datos, en
// español y en /en/…): responden 200 a un visitante anónimo y a un rastreador (lib/legal/paginas.ts).
const COOKIE_SESION = "iris_sesion";
const COOKIE_PORTAL = "iris_portal";

/** Rutas (sin la `/` inicial) que se sirven sin `iris_sesion`. */
const SIN_SESION =
    /^(?:api\/|_next\/|entrar(?:\/|$)|campo(?:\/|$)|encuesta(?:\/|$)|sso\/entrar(?:\/|$)|privacidad(?:\/|$)|terminos(?:\/|$)|eliminacion-de-datos(?:\/|$)|en\/(?:privacy|terms|data-deletion)(?:\/|$)|sw\.js|soporte\/entrar(?:\/|$)|icon\.svg|favicon\.ico|robots\.txt|manifest\.webmanifest)/;

/** ¿Esta ruta del panel pide `iris_sesion`? */
export function exigeSesion(ruta: string): boolean {
    return !SIN_SESION.test(ruta.replace(/^\//, ""));
}

/**
 * Origen de las redirecciones: el público configurado (`IRIS_BASE_URL`). Nunca `Host` ni
 * `X-Forwarded-Host`, que escribe el cliente: con una caché delante, un 307 hacia otro sitio
 * quedaría guardado para todos. Sin `IRIS_BASE_URL` (solo `next dev` o pruebas), el origen con que
 * arrancó el servidor de Next.
 */
function origenRedireccion(peticion: NextRequest): string {
    return (origenPublico() ?? peticion.nextUrl).origin;
}

/** La redirección que toca, o `null` si la página se sirve. */
function redireccion(peticion: NextRequest): NextResponse | null {
    const { pathname, search } = peticion.nextUrl;
    if (pathname === "/soporte" || pathname.startsWith("/soporte/")) {
        if (pathname === "/soporte/entrar" || pathname.startsWith("/soporte/entrar/") || peticion.cookies.get(COOKIE_PORTAL)?.value) {
            return null;
        }
        return NextResponse.redirect(new URL("/soporte/entrar", origenRedireccion(peticion)));
    }
    if (!exigeSesion(pathname) || peticion.cookies.get(COOKIE_SESION)?.value) {
        return null;
    }
    const ruta = `${pathname}${search}`;
    const destino = ruta === "/" ? "/entrar" : `/entrar?${new URLSearchParams({ siguiente: ruta })}`;
    return NextResponse.redirect(new URL(destino, origenRedireccion(peticion)));
}

export function middleware(peticion: NextRequest) {
    const nonce = nuevoNonce();
    const publico = origenPublico();
    const csp = politicaContenido({ nonce, desarrollo: process.env.NODE_ENV === "development", publico });

    let respuesta = redireccion(peticion);
    if (!respuesta) {
        // Next toma el nonce de la CSP de la petición; `x-nonce` es para el layout (next-themes).
        const cabeceras = new Headers(peticion.headers);
        cabeceras.set("x-nonce", nonce);
        cabeceras.set("Content-Security-Policy", csp);
        respuesta = NextResponse.next({ request: { headers: cabeceras } });
    }
    respuesta.headers.set("Content-Security-Policy", csp);
    const hsts = cabeceraHsts(publico);
    if (hsts) respuesta.headers.set("Strict-Transport-Security", hsts);
    return respuesta;
}

export const config = {
    // Todo menos la API (sus respuestas llevan sus propias cabeceras, next.config.ts), los
    // estáticos con hash del build (el hilo de MapLibre se carga como Worker desde ahí) y el
    // service worker, que el navegador baja sin seguir redirecciones.
    matcher: ["/((?!api/|_next/static/|_next/image|sw\\.js|swe-worker-).*)"],
};
