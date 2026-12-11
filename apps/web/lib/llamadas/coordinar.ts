/*
 * Llamadas de WhatsApp y de la centralita a la vez (contratos/voz.md §3.13). El panel tiene dos
 * sistemas de llamadas: la voz de WhatsApp (`componentes/voz/proveedor.tsx`) y el teléfono de la
 * centralita (`componentes/telefono/proveedor.tsx`, y la ventana de E4a para el teléfono de
 * escritorio). Este coordinador los junta en un solo «ocupado»:
 *
 * - Cada sistema publica sus llamadas como `Linea` y cómo ponerlas en espera.
 * - Antes de contestar o llamar, `pausarOtras` pone en espera todas las demás que tengan audio en
 *   esta pestaña, sean del sistema que sean: **nunca dos audios abiertos a la vez**.
 * - La barra muestra una sola llamada (`lineaActiva`) y cuántas quedan en espera (`lineasEnEspera`).
 *
 * Es puro y sin React: el proveedor lo envuelve en un contexto y las pruebas lo usan tal cual.
 */

export type OrigenLinea = "whatsapp" | "centralita";

/** `conectando`: se está contestando (WhatsApp: reserva, micrófono, audio). */
export type FaseLinea = "sonando" | "conectando" | "llamando" | "en_curso";

export type Linea = {
    /** `<origen>:<id>`: única entre los dos sistemas. */
    clave: string;
    origen: OrigenLinea;
    /** El id dentro de su sistema (la llamada de WhatsApp, la sesión SIP o la llamada de E4a). */
    id: string;
    fase: FaseLinea;
    enEspera: boolean;
    /**
     * ¿Se puede poner en espera desde esta pestaña? `false`: la llamada va por el teléfono de
     * escritorio (E4a): ocupa a la persona, pero el audio no está aquí.
     */
    pausable: boolean;
    /** Quién está del otro lado, para la barra y el menú de las que esperan. */
    nombre: string;
    /** Cuándo se contestó (ms), si se sabe. */
    desde: number | null;
};

export const claveLinea = (origen: OrigenLinea, id: string): string => `${origen}:${id}`;

/** ¿Esta llamada ocupa a la persona? Todo menos la que solo suena. */
export const ocupa = (l: Linea): boolean => l.fase !== "sonando";

/** Las llamadas que ocupan a la persona, sin contar `clave` (la que suena o la que se va a atender). */
export function otrasQueOcupan(lineas: readonly Linea[], clave?: string): Linea[] {
    return lineas.filter((l) => l.clave !== clave && ocupa(l));
}

/**
 * Cómo se presenta una entrante nueva: `libre` (solo «Contestar»), `pausar` (hay otra con audio
 * aquí: «Estás en otra llamada» + «Pausar y contestar») o `fuera` (la otra va por el teléfono de
 * escritorio: Iris no puede pausarla, se dice y se ofrece «Contestar»).
 */
export function modoEntrante(lineas: readonly Linea[], clave: string): "libre" | "pausar" | "fuera" {
    const otras = otrasQueOcupan(lineas, clave);
    if (otras.length === 0) return "libre";
    return otras.some((l) => l.pausable) ? "pausar" : "fuera";
}

/** Qué poner en espera antes de atender `clave`: las demás con audio aquí que aún no esperan. */
export function aPausar(lineas: readonly Linea[], clave: string): Linea[] {
    return lineas.filter((l) => l.clave !== clave && ocupa(l) && l.pausable && !l.enEspera);
}

/**
 * La llamada de la barra: la que se habla (en curso y sin espera); si no, la que se contesta o se
 * marca; si todas esperan, la que llegó primero (para ofrecer «Volver»). Solo las de esta pestaña.
 */
export function lineaActiva(lineas: readonly Linea[]): Linea | null {
    const aqui = lineas.filter((l) => l.pausable && ocupa(l));
    return (
        aqui.find((l) => l.fase === "en_curso" && !l.enEspera) ??
        aqui.find((l) => (l.fase === "conectando" || l.fase === "llamando") && !l.enEspera) ??
        aqui.find((l) => !l.enEspera) ??
        aqui[0] ??
        null
    );
}

/** Las que esperan, sin la de la barra (para «N en espera» y «Volver con …»). */
export function lineasEnEspera(lineas: readonly Linea[], activa: Linea | null): Linea[] {
    return lineas.filter((l) => l.pausable && ocupa(l) && l.clave !== activa?.clave);
}

/** Lo que cada sistema sabe hacer con sus llamadas. */
export type AccionesOrigen = {
    espera: (id: string, si: boolean) => void;
};

type Publicado = { lineas: readonly Linea[]; acciones: AccionesOrigen; firma: string };

/** El coordinador de una pestaña: reúne las llamadas de los dos sistemas. */
export class CoordinadorLlamadas {
    private origenes = new Map<string, Publicado>();
    private oyentes = new Set<() => void>();
    private foto: readonly Linea[] = [];

    suscribir = (f: () => void): (() => void) => {
        this.oyentes.add(f);
        return () => void this.oyentes.delete(f);
    };

    /** Las llamadas de todos los sistemas (la misma referencia mientras no cambien). */
    lineas = (): readonly Linea[] => this.foto;

    /**
     * Un sistema dice qué llamadas tiene (reemplaza lo anterior). `fuente`: quién publica (un mismo
     * origen puede tener dos fuentes: el teléfono de Iris y la ventana de E4a).
     */
    publicar(fuente: string, lineas: readonly Linea[], acciones: AccionesOrigen): void {
        const firma = JSON.stringify(lineas);
        const antes = this.origenes.get(fuente);
        this.origenes.set(fuente, { lineas, acciones, firma });
        if (antes?.firma !== firma) this.avisar();
    }

    retirar(fuente: string): void {
        if (this.origenes.delete(fuente)) this.avisar();
    }

    /** Antes de contestar o llamar con `clave`: todas las demás con audio aquí quedan en espera. */
    pausarOtras(clave: string): void {
        for (const l of aPausar(this.foto, clave)) this.accionesDe(l)?.espera(l.id, true);
    }

    /** «Volver con …»: esa sale de la espera y la que se hablaba entra en espera. */
    cambiarA(clave: string): void {
        const l = this.foto.find((x) => x.clave === clave);
        if (!l || !l.pausable) return;
        this.pausarOtras(clave);
        this.accionesDe(l)?.espera(l.id, false);
    }

    private accionesDe(l: Linea): AccionesOrigen | null {
        for (const p of this.origenes.values()) if (p.lineas.some((x) => x.clave === l.clave)) return p.acciones;
        return null;
    }

    private avisar() {
        this.foto = [...this.origenes.values()].flatMap((p) => p.lineas);
        for (const f of this.oyentes) f();
    }
}
