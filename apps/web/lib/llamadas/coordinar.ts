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
 * - **Entre pestañas** (mismo navegador y persona): cada pestaña cuenta sus llamadas por un
 *   `BroadcastChannel` y las de las otras pestañas entran como `remota`. Ocupan igual: una entrante
 *   aquí con una llamada en otra pestaña dice «Estás en una llamada en otra pestaña» y, al
 *   contestar, se le pide a esa pestaña que la ponga en espera. No van en la barra de esta pestaña.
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
    /** La pestaña que la tiene, si no es esta (entonces la clave lleva esa pestaña delante). */
    remota?: string;
};

export const claveLinea = (origen: OrigenLinea, id: string): string => `${origen}:${id}`;

/** ¿Alguna de las que ocupan (sin contar `clave`) está en otra pestaña? */
export const ocupaEnOtraPestana = (lineas: readonly Linea[], clave: string): boolean => otrasQueOcupan(lineas, clave).some((l) => l.remota !== undefined);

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
    const aqui = lineas.filter((l) => l.pausable && ocupa(l) && l.remota === undefined);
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
    return lineas.filter((l) => l.pausable && ocupa(l) && l.remota === undefined && l.clave !== activa?.clave);
}

/** Lo que cada sistema sabe hacer con sus llamadas. */
export type AccionesOrigen = {
    espera: (id: string, si: boolean) => void;
};

type Publicado = { lineas: readonly Linea[]; acciones: AccionesOrigen; firma: string };

/** Lo mínimo de un `BroadcastChannel` (para probarlo sin navegador). */
export type CanalPestanas = Pick<BroadcastChannel, "postMessage" | "onmessage" | "close">;

type MensajePestanas =
    | { tipo: "lineas"; pestana: string; lineas: Linea[] }
    | { tipo: "pedir"; pestana: string }
    | { tipo: "adios"; pestana: string }
    | { tipo: "espera"; pestana: string; para: string; clave: string; si: boolean };

/** Cada cuánto una pestaña vuelve a contar sus llamadas, y cuándo se dan por perdidas las de una que calló. */
export const LATIDO_PESTANAS_MS = 5_000;
export const VENCE_PESTANA_MS = 20_000;

/** El coordinador de una pestaña: reúne las llamadas de los dos sistemas (y las de sus otras pestañas). */
export class CoordinadorLlamadas {
    private origenes = new Map<string, Publicado>();
    private oyentes = new Set<() => void>();
    private foto: readonly Linea[] = [];
    private propias: Linea[] = [];
    private remotas = new Map<string, { lineas: Linea[]; visto: number }>();
    private canal: CanalPestanas | null = null;
    private pestana = "";
    private ahora: () => number = Date.now;

    /**
     * Une esta pestaña con las demás de la misma persona. Devuelve cómo soltarse (al desmontar o al
     * cerrar la pestaña, avisando a las otras).
     */
    conectar(canal: CanalPestanas, pestana: string, ahora: () => number = Date.now): () => void {
        this.canal = canal;
        this.pestana = pestana;
        this.ahora = ahora;
        canal.onmessage = (e: MessageEvent) => this.recibir(e.data as MensajePestanas);
        this.enviar({ tipo: "pedir", pestana });
        this.contarme();
        const latido = globalThis.setInterval(() => {
            this.contarme();
            this.purgar();
        }, LATIDO_PESTANAS_MS);
        return () => {
            globalThis.clearInterval(latido);
            this.enviar({ tipo: "adios", pestana });
            canal.onmessage = null;
            canal.close();
            this.canal = null;
            if (this.remotas.size > 0) {
                this.remotas.clear();
                this.componer();
            }
        };
    }

    /** Revisa las pestañas que dejaron de latir (para pruebas y el latido). */
    purgar(): void {
        const limite = this.ahora() - VENCE_PESTANA_MS;
        let cambio = false;
        for (const [p, r] of this.remotas) {
            if (r.visto < limite) {
                this.remotas.delete(p);
                cambio = true;
            }
        }
        if (cambio) this.componer();
    }

    private enviar(m: MensajePestanas) {
        try {
            this.canal?.postMessage(m);
        } catch {
            // Canal cerrado: nada que avisar.
        }
    }

    /** Cuenta a las otras pestañas las llamadas de esta que ocupan. */
    private contarme() {
        this.enviar({ tipo: "lineas", pestana: this.pestana, lineas: this.propias.filter(ocupa) });
    }

    private recibir(m: MensajePestanas) {
        if (!m || typeof m !== "object" || m.pestana === this.pestana) return;
        if (m.tipo === "pedir") return this.contarme();
        if (m.tipo === "adios") {
            if (this.remotas.delete(m.pestana)) this.componer();
            return;
        }
        if (m.tipo === "lineas") {
            const antes = JSON.stringify(this.remotas.get(m.pestana)?.lineas ?? []);
            this.remotas.set(m.pestana, { lineas: Array.isArray(m.lineas) ? m.lineas : [], visto: this.ahora() });
            if (antes !== JSON.stringify(m.lineas)) this.componer();
            return;
        }
        if (m.tipo === "espera" && m.para === this.pestana) {
            // Otra pestaña va a atender una llamada: esta pone la suya en espera.
            const l = this.propias.find((x) => x.clave === m.clave);
            if (l?.pausable) this.accionesDe(l)?.espera(l.id, m.si);
        }
    }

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
        for (const l of aPausar(this.foto, clave)) {
            if (l.remota !== undefined) this.enviar({ tipo: "espera", pestana: this.pestana, para: l.remota, clave: l.clave.slice(l.remota.length + 1), si: true });
            else this.accionesDe(l)?.espera(l.id, true);
        }
    }

    /** «Volver con …»: esa sale de la espera y la que se hablaba entra en espera. */
    cambiarA(clave: string): void {
        const l = this.foto.find((x) => x.clave === clave);
        if (!l || !l.pausable || l.remota !== undefined) return;
        this.pausarOtras(clave);
        this.accionesDe(l)?.espera(l.id, false);
    }

    private accionesDe(l: Linea): AccionesOrigen | null {
        for (const p of this.origenes.values()) if (p.lineas.some((x) => x.clave === l.clave)) return p.acciones;
        return null;
    }

    private avisar() {
        this.propias = [...this.origenes.values()].flatMap((p) => p.lineas);
        this.contarme();
        this.componer();
    }

    private componer() {
        const remotas = [...this.remotas.entries()].flatMap(([p, r]) => r.lineas.map((l) => ({ ...l, clave: `${p}/${l.clave}`, remota: p })));
        this.foto = [...this.propias, ...remotas];
        for (const f of this.oyentes) f();
    }
}
