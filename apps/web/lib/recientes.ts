import { ClipboardList, Handshake, HardHat, LifeBuoy, Users, type LucideIcon } from "lucide-react";

/**
 * Fichas recientes de la isla de escritorio («Recientes»): las últimas fichas que la persona abrió
 * en este navegador, por usuario y empresa, para volver a ellas sin buscarlas. Solo el número o el
 * nombre que la ficha pone en las migas: nada de datos del cliente. Se borran al cerrar sesión.
 */
export type TipoReciente = "ticket" | "orden" | "prospecto" | "tecnico" | "usuario";

export type Reciente = { href: string; nombre: string; tipo: TipoReciente };

export const FICHAS_RECIENTES: Readonly<Record<TipoReciente, { patron: RegExp; etiqueta: string; icono: LucideIcon }>> = {
    ticket: { patron: /^\/tickets\/\d+$/, etiqueta: "Ticket", icono: LifeBuoy },
    orden: { patron: /^\/ordenes\/\d+$/, etiqueta: "Orden", icono: ClipboardList },
    prospecto: { patron: /^\/comercial\/\d+$/, etiqueta: "Prospecto", icono: Handshake },
    tecnico: { patron: /^\/tecnicos\/\d+$/, etiqueta: "Técnico", icono: HardHat },
    usuario: { patron: /^\/usuarios\/\d+$/, etiqueta: "Usuario", icono: Users },
};

/** Cuántas se guardan (la isla muestra las de antes de la pantalla abierta). */
export const MAX_RECIENTES = 6;

const PREFIJO = "iris-isla-recientes-";

/** Tipo de ficha de una ruta (`/tickets/12` → ticket); `null` si no es una ficha. */
export function fichaDeRuta(ruta: string): TipoReciente | null {
    for (const [tipo, ficha] of Object.entries(FICHAS_RECIENTES) as [TipoReciente, (typeof FICHAS_RECIENTES)[TipoReciente]][]) {
        if (ficha.patron.test(ruta)) return tipo;
    }
    return null;
}

/** La lista con `nueva` primero, sin repetir la misma ficha y con `MAX_RECIENTES` como mucho. */
export function agregarReciente(lista: readonly Reciente[], nueva: Reciente): Reciente[] {
    return [nueva, ...lista.filter((r) => r.href !== nueva.href)].slice(0, MAX_RECIENTES);
}

function esReciente(valor: unknown): valor is Reciente {
    if (typeof valor !== "object" || valor === null) return false;
    const r = valor as Record<string, unknown>;
    return typeof r.href === "string" && typeof r.nombre === "string" && typeof r.tipo === "string" && r.tipo in FICHAS_RECIENTES && fichaDeRuta(r.href) === r.tipo;
}

type Almacen = Pick<Storage, "getItem" | "setItem" | "removeItem" | "length" | "key">;

function navegador(): Almacen | undefined {
    try {
        return typeof window === "undefined" ? undefined : window.localStorage;
    } catch {
        return undefined;
    }
}

const clave = (usuarioId: number, empresaId: number) => `${PREFIJO}${usuarioId}-${empresaId}`;

const oyentes = new Set<() => void>();

/** Avisa cuando cambian las recientes guardadas (para `useSyncExternalStore`). */
export function suscribirRecientes(oyente: () => void): () => void {
    oyentes.add(oyente);
    return () => oyentes.delete(oyente);
}

const avisarCambio = () => {
    for (const oyente of oyentes) oyente();
};

/** Lo guardado tal cual (texto: se compara sin copiar). Vacío sin almacenamiento. */
export function crudoRecientes(usuarioId: number, empresaId: number, almacen: Almacen | undefined = navegador()): string {
    try {
        return almacen?.getItem(clave(usuarioId, empresaId)) ?? "";
    } catch {
        return "";
    }
}

/** Las recientes de lo guardado (vacío si lo guardado no sirve). */
export function recientesDeCrudo(crudo: string): Reciente[] {
    try {
        const datos: unknown = crudo ? JSON.parse(crudo) : [];
        return Array.isArray(datos) ? datos.filter(esReciente).slice(0, MAX_RECIENTES) : [];
    } catch {
        return [];
    }
}

/** Las recientes guardadas (vacío si no hay almacenamiento o lo guardado no sirve). */
export function leerRecientes(usuarioId: number, empresaId: number, almacen: Almacen | undefined = navegador()): Reciente[] {
    return recientesDeCrudo(crudoRecientes(usuarioId, empresaId, almacen));
}

export function guardarRecientes(usuarioId: number, empresaId: number, lista: readonly Reciente[], almacen: Almacen | undefined = navegador()): void {
    try {
        almacen?.setItem(clave(usuarioId, empresaId), JSON.stringify(lista));
    } catch {
        // Sin almacenamiento (privado, bloqueado): no hay recientes.
    }
    avisarCambio();
}

/** Borra las recientes de todos los usuarios y empresas: al cerrar sesión. */
export function limpiarRecientes(almacen: Almacen | undefined = navegador()): void {
    if (!almacen) return;
    try {
        const claves: string[] = [];
        for (let i = 0; i < almacen.length; i += 1) {
            const k = almacen.key(i);
            if (k?.startsWith(PREFIJO)) claves.push(k);
        }
        for (const k of claves) almacen.removeItem(k);
    } catch {
        // Sin almacenamiento: no hay nada que borrar.
    }
    avisarCambio();
}
