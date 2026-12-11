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
/** Lo que se dice cuando otra pestaña no confirma que puso su llamada en espera (no se abre el micrófono). */
export const SIN_ESPERA_OTRA_PESTANA = {
    titulo: "No se pudo poner en espera la llamada de la otra pestaña",
    detalle: "Para no tener dos llamadas con audio a la vez, esta no se contestó. Pon la otra en espera (o cuélgala) e intenta otra vez.",
};

export type AccionesOrigen = {
    espera: (id: string, si: boolean) => void;
};

type Publicado = { lineas: readonly Linea[]; acciones: AccionesOrigen; firma: string };

/** Lo mínimo de un `BroadcastChannel` (para probarlo sin navegador). */
export type CanalPestanas = Pick<BroadcastChannel, "postMessage" | "onmessage" | "close">;

/** Una llamada de esta pestaña como viaja a las otras: con desde cuándo está activa (sin espera). */
type LineaViaje = Linea & { activaDesde: number | null };

type MensajePestanas =
    | { tipo: "lineas"; pestana: string; lineas: LineaViaje[] }
    | { tipo: "pedir"; pestana: string }
    | { tipo: "adios"; pestana: string }
    /** Solo se pide poner en espera: sacar de la espera lo hace cada pestaña con su «Volver». */
    | { tipo: "espera"; pestana: string; para: string; clave: string; si: true };

/** Cada cuánto una pestaña vuelve a contar sus llamadas. */
export const LATIDO_PESTANAS_MS = 5_000;
/**
 * Cuándo se dan por perdidas las llamadas de una pestaña que dejó de latir sin despedirse (se cerró
 * de golpe). Largo a propósito: mientras cuente, contestar aquí exige que esa pestaña confirme la
 * espera, y si no confirma no se abre el micrófono (más vale no contestar que dos audios abiertos).
 */
export const VENCE_PESTANA_MS = 120_000;
/** Cuánto se espera a que otra pestaña confirme que puso su llamada en espera. */
export const CONFIRMAR_ESPERA_MS = 2_000;

const FASES: readonly FaseLinea[] = ["sonando", "conectando", "llamando", "en_curso"];

/** Lo que llega de otra pestaña se revisa campo por campo: lo que no tiene forma de llamada se descarta. */
function lineaValida(x: unknown): LineaViaje | null {
    if (!x || typeof x !== "object") return null;
    const l = x as Record<string, unknown>;
    const texto = (v: unknown, max = 200) => typeof v === "string" && v.length <= max;
    if (!texto(l.clave) || !texto(l.id) || (l.origen !== "whatsapp" && l.origen !== "centralita")) return null;
    if (!FASES.includes(l.fase as FaseLinea) || typeof l.enEspera !== "boolean" || typeof l.pausable !== "boolean" || !texto(l.nombre, 300)) return null;
    const numero = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));
    if (!numero(l.desde) || !numero(l.activaDesde ?? null)) return null;
    return {
        clave: l.clave as string,
        id: l.id as string,
        origen: l.origen,
        fase: l.fase as FaseLinea,
        enEspera: l.enEspera,
        pausable: l.pausable,
        nombre: l.nombre as string,
        desde: l.desde as number | null,
        activaDesde: (l.activaDesde as number | null | undefined) ?? null,
    };
}

const activa = (l: Linea) => ocupa(l) && l.pausable && !l.enEspera;

type Espera = { pestana: string; clave: string; listo: (ok: boolean) => void };

/** El coordinador de una pestaña: reúne las llamadas de los dos sistemas (y las de sus otras pestañas). */
export class CoordinadorLlamadas {
    private origenes = new Map<string, Publicado>();
    private oyentes = new Set<() => void>();
    private foto: readonly Linea[] = [];
    private propias: Linea[] = [];
    private remotas = new Map<string, { lineas: LineaViaje[]; visto: number }>();
    /** Desde cuándo está activa (sin espera) cada llamada de esta pestaña. */
    private activasDesde = new Map<string, number>();
    private esperas = new Set<Espera>();
    private canal: CanalPestanas | null = null;
    private pestana = "";
    private ahora: () => number = Date.now;

    suscribir = (f: () => void): (() => void) => {
        this.oyentes.add(f);
        return () => void this.oyentes.delete(f);
    };

    /** Las llamadas de todos los sistemas (la misma referencia mientras no cambien). */
    lineas = (): readonly Linea[] => this.foto;

    /**
     * Une esta pestaña con las demás de la misma persona. Devuelve cómo soltarse (al desmontar o al
     * cerrar la pestaña, avisando a las otras).
     */
    conectar(canal: CanalPestanas, pestana: string, ahora: () => number = Date.now): () => void {
        this.canal = canal;
        this.pestana = pestana;
        this.ahora = ahora;
        canal.onmessage = (e: MessageEvent) => this.recibir(e.data);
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
            for (const e of [...this.esperas]) e.listo(false);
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

    /**
     * Antes de contestar o llamar con `clave`: todas las demás con audio quedan en espera. Las de esta
     * pestaña, al instante; las de otra pestaña, cuando esa lo confirma (publica la llamada en espera,
     * o ya sin ella). `false`: alguna no confirmó en `CONFIRMAR_ESPERA_MS` y **no** se debe abrir el
     * micrófono (ni contestar ni marcar).
     */
    pausarOtras(clave: string): Promise<boolean> {
        const pendientes: Promise<boolean>[] = [];
        for (const l of aPausar(this.foto, clave)) {
            if (l.remota === undefined) {
                this.accionesDe(l)?.espera(l.id, true);
                continue;
            }
            const suya = l.clave.slice(l.remota.length + 1);
            const pestana = l.remota;
            pendientes.push(
                new Promise<boolean>((resolver) => {
                    const e: Espera = {
                        pestana,
                        clave: suya,
                        listo: (ok) => {
                            if (!this.esperas.delete(e)) return;
                            globalThis.clearTimeout(plazo);
                            resolver(ok);
                        },
                    };
                    const plazo = globalThis.setTimeout(() => e.listo(false), CONFIRMAR_ESPERA_MS);
                    this.esperas.add(e);
                    this.enviar({ tipo: "espera", pestana: this.pestana, para: pestana, clave: suya, si: true });
                }),
            );
        }
        return Promise.all(pendientes).then((r) => r.every(Boolean));
    }

    /** «Volver con …»: esa sale de la espera y la que se hablaba entra en espera (si se pudo). */
    async cambiarA(clave: string): Promise<boolean> {
        const l = this.foto.find((x) => x.clave === clave);
        if (!l || !l.pausable || l.remota !== undefined) return false;
        if (!(await this.pausarOtras(clave))) return false;
        this.accionesDe(l)?.espera(l.id, false);
        return true;
    }

    private accionesDe(l: Linea): AccionesOrigen | null {
        for (const p of this.origenes.values()) if (p.lineas.some((x) => x.clave === l.clave)) return p.acciones;
        return null;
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
        if (!this.canal) return;
        const lineas: LineaViaje[] = this.propias.filter(ocupa).map((l) => ({ ...l, activaDesde: this.activasDesde.get(l.clave) ?? null }));
        this.enviar({ tipo: "lineas", pestana: this.pestana, lineas });
    }

    private recibir(dato: unknown) {
        if (!dato || typeof dato !== "object") return;
        const m = dato as Partial<MensajePestanas> & { pestana?: unknown };
        if (typeof m.pestana !== "string" || m.pestana === this.pestana || m.pestana.length > 100) return;
        const pestana = m.pestana;
        if (m.tipo === "pedir") return this.contarme();
        if (m.tipo === "adios") {
            // Se cerró: sus llamadas terminan con ella (no queda ninguna abierta allá).
            for (const e of [...this.esperas]) if (e.pestana === pestana) e.listo(true);
            if (this.remotas.delete(pestana)) this.componer();
            return;
        }
        if (m.tipo === "lineas") {
            const lineas = (Array.isArray(m.lineas) ? m.lineas : []).map(lineaValida).filter((l): l is LineaViaje => l !== null);
            const antes = JSON.stringify(this.remotas.get(pestana)?.lineas ?? []);
            this.remotas.set(pestana, { lineas, visto: this.ahora() });
            // ¿Confirmó la espera que se le pidió? (en espera, o ya no la tiene)
            for (const e of [...this.esperas]) {
                if (e.pestana !== pestana) continue;
                const l = lineas.find((x) => x.clave === e.clave);
                if (!l || l.enEspera || !ocupa(l)) e.listo(true);
            }
            if (antes !== JSON.stringify(lineas)) this.componer();
            this.resolverChoque(pestana, lineas);
            return;
        }
        if (m.tipo === "espera" && m.para === this.pestana && m.si === true && typeof m.clave === "string") {
            // Otra pestaña va a atender una llamada: esta pone la suya en espera.
            const l = this.propias.find((x) => x.clave === m.clave);
            if (l?.pausable) this.accionesDe(l)?.espera(l.id, true);
        }
    }

    /**
     * Respaldo: si aun así otra pestaña y esta tienen cada una una llamada activa (sin espera), la que
     * se activó antes se pone en espera (las dos pestañas llegan a la misma decisión).
     */
    private resolverChoque(pestana: string, lineas: readonly LineaViaje[]) {
        const suyas = lineas.filter(activa);
        if (suyas.length === 0) return;
        const suya = Math.max(...suyas.map((l) => l.activaDesde ?? 0));
        for (const l of this.propias.filter(activa)) {
            const mia = this.activasDesde.get(l.clave) ?? 0;
            if (mia < suya || (mia === suya && this.pestana < pestana)) this.accionesDe(l)?.espera(l.id, true);
        }
    }

    private avisar() {
        this.propias = [...this.origenes.values()].flatMap((p) => p.lineas);
        const ahora = this.ahora();
        for (const clave of [...this.activasDesde.keys()]) if (!this.propias.some((l) => l.clave === clave && activa(l))) this.activasDesde.delete(clave);
        for (const l of this.propias) if (activa(l) && !this.activasDesde.has(l.clave)) this.activasDesde.set(l.clave, ahora);
        this.contarme();
        this.componer();
    }

    private componer() {
        const remotas = [...this.remotas.entries()].flatMap(([p, r]) => r.lineas.map((v): Linea => ({ clave: `${p}/${v.clave}`, origen: v.origen, id: v.id, fase: v.fase, enEspera: v.enEspera, pausable: v.pausable, nombre: v.nombre, desde: v.desde, remota: p })));
        this.foto = [...this.propias, ...remotas];
        for (const f of this.oyentes) f();
    }
}
