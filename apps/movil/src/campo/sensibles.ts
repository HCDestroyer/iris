// Lo sensible de la cola del teléfono (la clave de un equipo del cliente, datos del titular): cuándo
// se olvida al perder la sesión con la app abierta. Mismo criterio que la PWA
// (`apps/web/lib/campo/sensibles.ts`): un 401 (vencida o revocada) o la sesión de otra persona
// (`sesion_ajena`, `dispositivo_ajeno`); un 403 de permiso no cuenta. Sin React.
import { CODIGO_SESION_AJENA, codigoProblema, type EstadoSync } from "@iris/sync";

const CODIGOS_AJENOS: ReadonlySet<string> = new Set([CODIGO_SESION_AJENA, "dispositivo_ajeno"]);

/** ¿El motor perdió la sesión de forma que lo sensible ya no debe quedarse en el teléfono? */
export function sesionPerdida(estado: Pick<EstadoSync, "conexion" | "ultimoError">): boolean {
    if (estado.conexion !== "sin_sesion" || !estado.ultimoError) {
        return false;
    }
    const codigo = codigoProblema(estado.ultimoError.problema);
    return estado.ultimoError.status === 401 || (codigo !== null && CODIGOS_AJENOS.has(codigo));
}
