import type { Schema } from "@iris/contratos";
import { ErrorApi, mensajeDeError } from "../api/errores";
import { ESTADOS_SERVICIO, type PresentacionEstado } from "../datos/presentacion";
import type { ServicioLinea, TipoServicio } from "../datos/servicio";
import type { Permiso } from "../menu";

/*
 * Clientes de otros servidores Argos (contrato con Argos 0.20.0 §16). Iris le pregunta a su Argos y
 * ese pregunta a los demás. Solo lectura y atención.
 *
 * El cliente 877 de otro servidor es OTRA persona que el 877 de este. Un cliente externo se identifica
 * siempre con el trío (`servidorUid`, `empresaId`, `clienteId`): `claveExterno`. Nada de lo que se lee
 * aquí se guarda en el navegador.
 */

export type Disponibilidad = Schema<"DisponibilidadDirectorio">;
export type ClienteDirectorio = Schema<"ClienteDirectorio">;
export type ServidorConsultado = Schema<"ServidorConsultado">;
export type ResultadoDirectorio = Schema<"ResultadoDirectorio">;
export type FichaDirectorio = Schema<"FichaDirectorio">;
export type ServicioDirectorio = Schema<"ServicioDirectorio">;
export type ClienteExterno = Schema<"ClienteExterno">;

/** El trío que identifica a un cliente de otro servidor. */
export type RefExterna = { servidorUid: string; empresaId: number; clienteId: number };

export const PERMISO_DIRECTORIO: Permiso = "clientes.directorio";

export const AVISO_SOLO_ATENCION = "Puedes atender y dar seguimiento. Las visitas, los cobros, las activaciones y los equipos de este cliente se hacen en su Argos.";

const uid = (u: string) => u.toLowerCase();

/** Clave única del cliente externo: servidor + empresa + cliente. Nunca solo el número de cliente. */
export function claveExterno(r: RefExterna): string {
    return `${uid(r.servidorUid)}:${r.empresaId}:${r.clienteId}`;
}

export const refDeFila = (c: ClienteDirectorio): RefExterna => ({ servidorUid: c.servidorUid, empresaId: c.empresa.id, clienteId: c.clienteId });
export const refDeFicha = (f: FichaDirectorio): RefExterna => ({ servidorUid: f.servidorUid, empresaId: f.empresa.id, clienteId: f.clienteId });

/** La instalación no tiene el directorio: no se muestra nada. */
const OCULTAN: ReadonlySet<string> = new Set(["sin_conector", "contrato", "capacidad_apagada"]);

/** ¿Se muestra la opción (el botón o por qué no se puede usar)? */
export function directorioVisible(d: Disponibilidad): boolean {
    return d.disponible || !OCULTAN.has(d.motivo ?? "");
}

/** «Servidor Sur o Servidor Este»; con más de tres, «A, B o 3 más». */
export function nombresServidores(nombres: readonly string[], union: "o" | "y" = "o"): string {
    const lista = nombres.length > 3 ? [...nombres.slice(0, 2), `${nombres.length - 2} más`] : [...nombres];
    const ultimo = lista.pop() ?? "";
    return lista.length === 0 ? ultimo : `${lista.join(", ")} ${union} ${ultimo}`;
}

export const cuantosClientes = (n: number, hayMas = false) => (n === 1 && !hayMas ? "1 cliente" : `${n}${hayMas ? " o más" : ""} clientes`);

const persona = (c: ClienteDirectorio) => `${uid(c.servidorUid)}:${c.clienteId}`;

/** Personas distintas: el mismo cliente en dos empresas de su servidor da dos filas y cuenta una vez (§16.4). */
export const personasDistintas = (clientes: readonly ClienteDirectorio[]): number => new Set(clientes.map(persona)).size;

/** «Mismo cliente en otra empresa» (§16.6 `misma_ficha`): otra fila es el mismo cliente del mismo servidor. */
export function enOtraEmpresa(c: ClienteDirectorio, clientes: readonly ClienteDirectorio[]): boolean {
    return clientes.some((x) => persona(x) === persona(c) && x.empresa.id !== c.empresa.id);
}

/** El municipio o, si su Argos no lo tiene, la zona con su rótulo (el nombre lo puso cada operador). */
export function lugarDe(c: Pick<ClienteDirectorio, "municipio" | "zona">): string | null {
    return c.municipio ?? (c.zona ? `Zona: ${c.zona}` : null);
}

export function presentacionGeneral(estado: ClienteDirectorio["estadoGeneral"]): PresentacionEstado | null {
    return estado && estado !== "sin_servicios" ? (ESTADOS_SERVICIO[estado] ?? null) : null;
}

/** Los servicios en esa empresa y, si el cliente tiene más en su servidor, el total: «1 servicio · 3 en total». */
export function textoServicios(c: Pick<ClienteDirectorio, "estadoGeneral" | "serviciosTotal" | "serviciosTotalCliente">): string {
    const aqui = c.estadoGeneral === "sin_servicios" || c.serviciosTotal === 0 ? "Sin servicios vigentes" : c.serviciosTotal === 1 ? "1 servicio" : `${c.serviciosTotal} servicios`;
    return c.serviciosTotalCliente > c.serviciosTotal ? `${aqui} · ${c.serviciosTotalCliente} en total` : aqui;
}

/** Cuánto se reutiliza una ficha ya leída (solo en memoria) sin volver a pedirla a su servidor. */
export const VIGENCIA_FICHA_MS = 5 * 60_000;

/**
 * Las fichas leídas hace poco (llevan teléfono, correo y dirección). Una vencida se borra al pedirla y al
 * guardar otra: no se queda en memoria hasta cerrar la pestaña.
 */
export class MemoriaFichas {
    private readonly fichas = new Map<string, { ficha: FichaDirectorio; leida: number }>();

    get cuantas(): number {
        return this.fichas.size;
    }

    obtener(r: RefExterna, ahora: number): FichaDirectorio | null {
        this.barrer(ahora);
        return this.fichas.get(claveExterno(r))?.ficha ?? null;
    }

    guardar(ficha: FichaDirectorio, ahora: number): void {
        this.barrer(ahora);
        this.fichas.set(claveExterno(refDeFicha(ficha)), { ficha, leida: ahora });
    }

    vaciar(): void {
        this.fichas.clear();
    }

    private barrer(ahora: number): void {
        for (const [clave, f] of this.fichas) if (ahora - f.leida >= VIGENCIA_FICHA_MS) this.fichas.delete(clave);
    }
}

const TIPOS: ReadonlySet<string> = new Set<TipoServicio>(["internet", "cable", "iptv", "mixto", "otro"]);

/** Un servicio de otro servidor (de la ficha en vivo o de la copia del ticket) como línea de servicio. */
export function lineaExterna(s: ServicioDirectorio | Schema<"ServicioExterno">): ServicioLinea {
    const tipo = "tipo" in s && s.tipo && TIPOS.has(s.tipo) ? (s.tipo as TipoServicio) : undefined;
    return {
        id: s.id,
        estado: s.estado ?? "",
        ...(s.plan ? { planNombre: s.plan } : {}),
        ...(s.codigo ? { codigo: s.codigo } : {}),
        ...("direccion" in s && s.direccion ? { direccion: s.direccion } : {}),
        ...(tipo ? { tipoServicio: tipo } : {}),
    };
}

/** Los vigentes primero y los retirados al final. */
export function ordenarServiciosExternos(servicios: readonly ServicioDirectorio[]): ServicioDirectorio[] {
    const peso = (s: ServicioDirectorio) => (s.estado === "retirado" ? 1 : 0);
    return [...servicios].sort((a, b) => peso(a) - peso(b) || a.id - b.id);
}

/** Por qué no hay resultados de un servidor, en palabras. */
export function textoFallo(s: Pick<ServidorConsultado, "estado" | "motivo">): string {
    if (s.motivo === "limite") return "Demasiadas consultas";
    if (s.motivo === "uid_cambiado") return "Ya no es el servidor que Iris conocía";
    switch (s.estado) {
        case "sin_acceso":
            return "Ya no deja consultarlo";
        case "incompatible":
            return "Su versión de Argos no es compatible";
        case "en_pausa":
            return "En pausa: falló hace poco";
        default:
            return "No respondió";
    }
}

// Búsqueda ------------------------------------------------------------------------------------------

export type GrupoServidor = {
    servidor: ServidorConsultado;
    clientes: ClienteDirectorio[];
    /**
     * Su respuesta llegó en una búsqueda completa. Sin esto nunca se dice «sin coincidencias»: con
     * `completa: false` puede faltar una fila aunque el servidor diga `ok`.
     */
    confirmado: boolean;
    /**
     * Respondió, pero en una petición en la que todos dijeron `ok` y aun así no está completa: Iris no
     * entendió alguna fila. Su total no vale como completo, también si llegó al reintentar.
     */
    incompleto: boolean;
    reintentando: boolean;
    /** Falló el «Reintentar» de este servidor (la petición entera, no el servidor). */
    error: unknown;
};

/**
 * Una búsqueda en los otros servidores. `n` es su número: solo cambia el estado la respuesta de la
 * búsqueda vigente; lo que llegue de una anterior (o de una que se limpió) se descarta.
 */
export type EstadoBusqueda =
    | { n: number; q: string; fase: "buscando" }
    | { n: number; q: string; fase: "error"; error: unknown }
    | { n: number; q: string; fase: "listo"; grupos: GrupoServidor[] };

export type AccionBusqueda =
    | { tipo: "iniciar"; n: number; q: string }
    | { tipo: "llego"; n: number; r: ResultadoDirectorio }
    | { tipo: "fallo"; n: number; error: unknown }
    | { tipo: "reintentar"; n: number; servidorUid: string }
    | { tipo: "reintento_llego"; n: number; servidorUid: string; r: ResultadoDirectorio }
    | { tipo: "reintento_fallo"; n: number; servidorUid: string; error: unknown }
    | { tipo: "limpiar" };

function gruposDe(r: ResultadoDirectorio): GrupoServidor[] {
    const vistas = new Set<string>();
    const filas = (r.data ?? []).filter((c) => {
        const clave = claveExterno(refDeFila(c));
        return vistas.has(clave) ? false : Boolean(vistas.add(clave));
    });
    const servidores = r.servidores ?? [];
    const incompleto = !r.completa && servidores.every((s) => s.estado === "ok");
    return servidores.map((servidor) => ({
        servidor,
        clientes: servidor.estado === "ok" ? filas.filter((c) => uid(c.servidorUid) === uid(servidor.servidorUid)) : [],
        confirmado: r.completa && servidor.estado === "ok",
        incompleto,
        reintentando: false,
        error: null,
    }));
}

export function reducirBusqueda(e: EstadoBusqueda | null, a: AccionBusqueda): EstadoBusqueda | null {
    if (a.tipo === "limpiar") return null;
    if (a.tipo === "iniciar") return { n: a.n, q: a.q, fase: "buscando" };
    if (!e || e.n !== a.n) return e;
    if (a.tipo === "fallo") return { n: e.n, q: e.q, fase: "error", error: a.error };
    if (a.tipo === "llego") return { n: e.n, q: e.q, fase: "listo", grupos: gruposDe(a.r) };
    if (e.fase !== "listo") return e;
    const cambiar = (nuevo: (g: GrupoServidor) => GrupoServidor): EstadoBusqueda => ({
        ...e,
        grupos: e.grupos.map((g) => (uid(g.servidor.servidorUid) === uid(a.servidorUid) ? nuevo(g) : g)),
    });
    switch (a.tipo) {
        case "reintentar":
            return cambiar((g) => ({ ...g, reintentando: true, error: null }));
        case "reintento_fallo":
            return cambiar((g) => ({ ...g, reintentando: false, error: a.error }));
        case "reintento_llego": {
            // Solo cuenta lo de ese servidor; si la respuesta no lo trae, sigue sin responder.
            const suyo = gruposDe(a.r).find((g) => uid(g.servidor.servidorUid) === uid(a.servidorUid));
            return cambiar((g) => suyo ?? { ...g, reintentando: false });
        }
    }
}

/**
 * Los servidores que respondieron pero pueden traer menos de lo que hay, para ofrecer «Buscar otra vez».
 * Con otro servidor sin responder, la API no dice si a uno que contestó le falta una fila: primero toca
 * reintentar el que falta y después confirmar los demás. Uno confirmado nunca sale aquí.
 */
export function porConfirmar(grupos: readonly GrupoServidor[]): GrupoServidor[] {
    const todosRespondieron = grupos.every((g) => g.servidor.estado === "ok");
    return grupos.filter((g) => g.servidor.estado === "ok" && !g.confirmado && (g.incompleto || todosRespondieron));
}

// Errores -------------------------------------------------------------------------------------------

export type ErrorExterno = {
    titulo: string;
    detalle: string | undefined;
    reintentable: boolean;
    /** Segundos que hay que esperar (429 `limite_busquedas`). */
    espera: number | null;
    /** Falta vincular el usuario de Argos. */
    sinVinculo: boolean;
    /** El problema es el cliente elegido (ya no existe, fuera del alcance…): hay que elegir otro. */
    enCliente: boolean;
    /** El alcance de la persona en ese servidor no llega a la ficha. */
    sinNivel: boolean;
};

const DE_CLIENTE: ReadonlySet<string> = new Set(["cliente_externo_no_encontrado", "cliente_externo_fuera_de_empresa", "cliente_propio", "empresa_de_prueba", "directorio_fuera_de_alcance", "directorio_nivel_no_permitido"]);

/** Espera si el servidor no dijo cuánto. */
const ESPERA_POR_OMISION = 30;

/** Los errores del directorio: el mensaje es el de la API; aquí se decide qué se puede hacer. */
export function errorExterno(error: unknown): ErrorExterno {
    const m = mensajeDeError(error);
    const api = error instanceof ErrorApi ? error : null;
    return {
        titulo: m.titulo,
        detalle: m.detalle,
        reintentable: !api || api.estado === 0 || api.estado === 429 || api.estado >= 500,
        espera: api?.estado === 429 ? Math.max(1, api.reintentarEn ?? ESPERA_POR_OMISION) : null,
        sinVinculo: api?.codigo === "argos_sin_vinculo",
        enCliente: api !== null && DE_CLIENTE.has(api.codigo),
        sinNivel: api?.codigo === "directorio_nivel_no_permitido",
    };
}

export function textoEspera(segundos: number): string {
    return segundos < 90 ? `${segundos} s` : `${Math.ceil(segundos / 60)} min`;
}

// Ticket --------------------------------------------------------------------------------------------

type TicketExterno = Pick<Schema<"Ticket">, "soloAtencion" | "clienteExterno">;

/** ¿El ticket es de un cliente de otro servidor? */
export const esExterno = (t: TicketExterno): boolean => Boolean(t.soloAtencion || t.clienteExterno);

/**
 * La API repitió una respuesta guardada (misma `Idempotency-Key`): la de un ticket externo llega sin
 * contacto ni `clienteExterno`. No se pinta: se vuelve a leer el ticket.
 */
export const respuestaRecortada = (t: TicketExterno): boolean => Boolean(t.soloAtencion) && !t.clienteExterno;

/** El nombre del servidor para la lista y la ficha; null si el cliente es de este Argos o no tiene. */
export function servidorDeTicket(t: TicketExterno): string | null {
    return esExterno(t) ? (t.clienteExterno?.servidorNombre ?? "Otro servidor") : null;
}

/**
 * De quién es el ticket. Si es de otro servidor, el nombre de su ficha: el contacto pudo escribirse a mano
 * (quien llama) y solo queda de respaldo.
 */
export function nombreClienteTicket(t: TicketExterno & Pick<Schema<"Ticket">, "contacto">): string | null {
    return t.clienteExterno?.nombre || t.contacto?.nombre || null;
}

/** El cliente del ticket con su servidor: «Juan Pérez (Servidor Sur)». */
export function contactoConServidor(t: TicketExterno & Pick<Schema<"Ticket">, "contacto">): string | null {
    const servidor = servidorDeTicket(t);
    const nombre = nombreClienteTicket(t);
    if (!servidor) return nombre;
    return nombre ? `${nombre} (${servidor})` : `Cliente de ${servidor}`;
}

/**
 * Por qué no se puede fusionar `origen` en `destino` cuando hay un cliente de otro servidor de por medio
 * (la API responde 422 `fusion_invalida`); null si por esto se puede.
 */
export function motivoNoFusionar(origen: TicketExterno, destino: TicketExterno & Pick<Schema<"Ticket">, "clienteId">): string | null {
    if (esExterno(origen) && !esExterno(destino)) return "Este ticket es de un cliente de otro servidor Argos: elige otro ticket de ese mismo cliente";
    if (esExterno(origen) && origen.clienteExterno && destino.clienteExterno && claveExterno(origen.clienteExterno) !== claveExterno(destino.clienteExterno)) return "Ese ticket es de otro cliente: elige uno de este mismo cliente";
    return null;
}

/** Lo escrito a mano en el contacto que no es lo que se copió de la ficha. */
export function contactoPropio(t: Pick<Schema<"Ticket">, "contacto" | "clienteExterno">): Schema<"Ticket">["contacto"] | null {
    const x = t.clienteExterno;
    const c = t.contacto;
    const nombreCopiado = x?.nombre?.slice(0, 120).trim() ?? null;
    // La copia puede traer el teléfono o el correo vacíos: vacío no es un dato escrito a mano.
    const distinto = (a: string | null, b: string | null | undefined) => (a && a !== b ? a : null);
    const nombre = distinto(c.nombre, nombreCopiado);
    const telefono = distinto(c.telefono, x?.telefono);
    const correo = distinto(c.correo, x?.correo);
    return nombre || telefono || correo ? { ...c, nombre, telefono, correo } : null;
}

/** La bandeja con solo los tickets de ese cliente. */
export function enlaceHistorialExterno(r: RefExterna): string {
    const q = new URLSearchParams({ servidorUid: r.servidorUid, clienteExternoEmpresaId: String(r.empresaId), clienteExternoId: String(r.clienteId) });
    return `/tickets?${q.toString()}`;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Parametros = Pick<URLSearchParams, "get">;

const idDeParametro = (params: Parametros, clave: string): number | null => {
    const v = params.get(clave) ?? "";
    const n = Number(v);
    return /^[1-9]\d*$/.test(v) && Number.isSafeInteger(n) ? n : null;
};

function trio(params: Parametros, claveEmpresa: string, claveCliente: string): RefExterna | null {
    const servidorUid = params.get("servidorUid") ?? "";
    const empresaId = idDeParametro(params, claveEmpresa);
    const clienteId = idDeParametro(params, claveCliente);
    return UUID.test(servidorUid) && empresaId !== null && clienteId !== null ? { servidorUid, empresaId, clienteId } : null;
}

/** El cliente externo de la URL de la bandeja: el trío completo o nada. */
export const externoDeParametros = (params: Parametros): RefExterna | null => trio(params, "clienteExternoEmpresaId", "clienteExternoId");

/** «Nuevo ticket» con ese cliente: la URL lleva solo ids; la pantalla lee su ficha y la API decide. */
export function enlaceNuevoTicket(r: RefExterna, servicioId: number | null): string {
    const q = new URLSearchParams({ servidorUid: r.servidorUid, empresaId: String(r.empresaId), clienteId: String(r.clienteId) });
    if (servicioId !== null) q.set("servicioId", String(servicioId));
    return `/tickets/nuevo?${q.toString()}`;
}

export type PedidoExterno = { tipo: "cliente"; ref: RefExterna; servicioId: number | null } | { tipo: "invalido" };

/** El cliente de otro servidor que trae la URL de «Nuevo ticket»; null si la URL no habla de uno. */
export function pedidoDeParametros(params: Parametros): PedidoExterno | null {
    if (params.get("servidorUid") === null) return null;
    const ref = trio(params, "empresaId", "clienteId");
    const servicioId = idDeParametro(params, "servicioId");
    if (!ref || (servicioId === null && params.get("servicioId") !== null)) return { tipo: "invalido" };
    return { tipo: "cliente", ref, servicioId };
}

/** Con qué empresa activa se abrió «Nuevo ticket» para un cliente (solo en memoria). */
let enlace: { clave: string; empresaId: number | null } | null = null;

export function anotarEnlace(r: RefExterna, empresaId: number | null): void {
    enlace = { clave: claveExterno(r), empresaId };
}

/** Cambió la empresa activa desde que se eligió a ese cliente: hay que volver a elegirlo. */
export function enlaceDeOtraEmpresa(r: RefExterna, empresaId: number | null): boolean {
    return enlace !== null && enlace.clave === claveExterno(r) && enlace.empresaId !== empresaId;
}

// Refresco de la copia del ticket -------------------------------------------------------------------

/** La copia es reciente si se leyó hace 15 minutos o menos (la misma regla del servidor). */
export const VIGENCIA_COPIA_MS = 15 * 60_000;
/** Tras un fallo del otro servidor, cuánto se espera para volver a intentarlo solo. */
export const PAUSA_FALLO_MS = 2 * 60_000;

export type Refresco = Schema<"RefrescoClienteExterno">;
export type IntentoRefresco = { resultado: Refresco["resultado"]; detalle: string | null; hasta: number };

/** Resultados que no se repiten solos por un rato. */
const EN_MEMORIA = ["sin_permiso", "fuera_de_empresa", "no_disponible"] as const satisfies readonly Refresco["resultado"][];
type ResultadoEnMemoria = (typeof EN_MEMORIA)[number];

/**
 * Lo que ya se intentó en esta pestaña, solo en memoria. Cada refresco rechazado (sin vínculo o sin
 * alcance) deja una fila en la auditoría de Argos y de Iris: abrir diez veces el ticket no debe dejar
 * diez. Sin permiso vale para el servidor entero; que el cliente ya no esté en esa empresa, para todos sus
 * tickets; un fallo, para ese ticket.
 */
export class MemoriaRefresco {
    private readonly intentos = new Map<string, IntentoRefresco>();

    private clave(persona: string, x: ClienteExterno, ticketId: number, resultado: ResultadoEnMemoria): string {
        if (resultado === "sin_permiso") return `${persona}|s:${uid(x.servidorUid)}:${x.empresaId}`;
        return resultado === "fuera_de_empresa" ? `${persona}|c:${claveExterno(x)}` : `${persona}|t:${ticketId}`;
    }

    vigente(persona: string, x: ClienteExterno, ticketId: number, ahora: number): IntentoRefresco | null {
        for (const resultado of EN_MEMORIA) {
            const i = this.intentos.get(this.clave(persona, x, ticketId, resultado));
            if (i && i.hasta > ahora) return i;
        }
        return null;
    }

    /** Guarda cómo terminó; un resultado bueno borra lo anterior. */
    anotar(persona: string, x: ClienteExterno, ticketId: number, r: Pick<Refresco, "resultado" | "detalle">, ahora: number): void {
        for (const resultado of EN_MEMORIA) this.intentos.delete(this.clave(persona, x, ticketId, resultado));
        const resultado = EN_MEMORIA.find((v) => v === r.resultado);
        if (!resultado) return;
        this.intentos.set(this.clave(persona, x, ticketId, resultado), {
            resultado,
            detalle: r.detalle,
            hasta: ahora + (resultado === "no_disponible" ? PAUSA_FALLO_MS : VIGENCIA_COPIA_MS),
        });
    }
}

/** ¿Hace falta pedir el refresco al abrir el ticket? Con la copia reciente o borrada, el servidor no leería nada. */
export function copiaVencida(x: ClienteExterno, ahora: number): boolean {
    return !x.anonimizado && ahora - Date.parse(x.leidoEn) > VIGENCIA_COPIA_MS;
}

/**
 * El ticket tras un refresco. Mientras se leía, otra acción pudo cambiarlo: si lo que hay en pantalla es
 * más nuevo, solo se toma la copia del cliente.
 */
export function ticketTrasRefresco(actual: Schema<"Ticket">, leido: Schema<"Ticket">): Schema<"Ticket"> {
    if (actual.id !== leido.id) return actual;
    if (leido.version >= actual.version) return leido;
    return leido.clienteExterno ? { ...actual, clienteExterno: leido.clienteExterno } : actual;
}
