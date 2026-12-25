// Textos de la app de campo en lenguaje claro: estados (texto + tono), tipos, motivos y problemas
// de la API. Un solo lugar para que la PWA, la app nativa y sus pruebas digan lo mismo; cada app
// pone el icono de cada estado (Lucide de su plataforma).
import type { AvisoResultado, EstadoOrden, FormularioOrden, MotivoFalla, MotivoPausa, OrdenCampo, Problema, TipoOperacionLote, TipoOrden } from "../contrato";
import { codigoProblema } from "../errores";

/** Tono de un estado (mismos nombres que `Tono` de `@iris/ui`). */
export type TonoEstado = "neutral" | "info" | "success" | "warning" | "error";

export const ESTADOS_TEXTO: Record<EstadoOrden, { tono: TonoEstado; texto: string }> = {
    pendiente: { tono: "neutral", texto: "Pendiente" },
    programada: { tono: "neutral", texto: "Programada" },
    en_camino: { tono: "info", texto: "En camino" },
    en_sitio: { tono: "info", texto: "En sitio" },
    pausada: { tono: "warning", texto: "Pausada" },
    cerrada: { tono: "success", texto: "Cerrada" },
    fallida: { tono: "error", texto: "No realizada" },
    cancelada: { tono: "neutral", texto: "Cancelada" },
};

export const TIPOS_ORDEN: Record<TipoOrden, string> = {
    instalacion: "Instalación",
    visita: "Visita técnica",
    retiro: "Retiro",
    cambio_equipo: "Cambio de equipo",
    mantenimiento: "Mantenimiento",
    corte_catv: "Corte de cable (TV)",
    reconexion_catv: "Reconexión de cable (TV)",
    cambio_tipo: "Cambio de tipo de servicio",
};

export const MOTIVOS_FALLA: Record<MotivoFalla, string> = {
    cliente_ausente: "El cliente no estaba",
    sin_acceso: "Sin acceso al lugar",
    sin_cobertura: "Sin cobertura",
    falta_material: "Falta material",
    equipo_defectuoso: "Equipo defectuoso",
    clima: "Mal clima",
    cliente_rechaza: "El cliente no aceptó",
    otro: "Otro motivo",
};

export const MOTIVOS_PAUSA: Record<MotivoPausa, string> = {
    esperando_material: "Esperando material",
    cliente_ausente: "El cliente no está",
    clima: "Mal clima",
    acceso: "Sin acceso por ahora",
    otro: "Otro motivo",
};

export const ORIGENES_FORMULARIO: Record<FormularioOrden["origen"], string> = {
    tipo: "Del tipo de orden",
    despacho: "Agregado por despacho",
    tecnico: "Agregado por ti",
};

/** Avisos de una operación que la API aplicó con un ajuste: el técnico los ve (nada en silencio). */
export const AVISOS_SERVIDOR: Partial<Record<AvisoResultado, string>> = {
    version_anterior:
        "El formulario se editó mientras no tenías señal: se guardó con la versión que viste (tus respuestas son de esos ítems).",
    pausa_ajustada: "La pausa empezaba antes del fin de la anterior: el servidor ajustó su inicio para que no se enciman.",
    solapa_con: "Tu tarea se guardó, pero choca con una cita de tu agenda: revisa la hora.",
};

/** Aviso cuando el teléfono borró datos del titular de la cola (más de 7 días o sin sesión). */
export const TEXTO_SENSIBLES_BORRADAS = "Los datos del titular se borraron por seguridad: vuelve a tomar los datos.";

/**
 * Aviso al entrar en un teléfono donde otra persona dejó cambios sin enviar: se borraron con el
 * resto de sus datos (contrato sync.md §1). `null` si no se perdió nada.
 */
export function textoCambiosAjenosBorrados(n: number): string | null {
    if (n <= 0) return null;
    return n === 1
        ? "Se borró de este teléfono 1 cambio sin enviar de otra persona. Si era trabajo de un compañero, que lo vuelva a registrar."
        : `Se borraron de este teléfono ${n} cambios sin enviar de otra persona. Si eran trabajo de un compañero, que los vuelva a registrar.`;
}

export const CONDICIONES = { buena: "Buena", danada: "Dañada", perdido: "Perdido" } as const;

/** Equipos del cliente en Argos (contrato 0.16.0 §14). */
export const ROLES_EQUIPO_CLIENTE = {
    antena_cliente: "Antena del cliente (CPE)",
    router_cliente: "Router del cliente",
    onu: "ONU",
} as const;

/** Por qué se saltó «Claves de los equipos». */
export const MOTIVOS_SIN_CLAVES_TEXTO = {
    cliente_no_la_dio: "El cliente no quiso darla",
    sin_acceso_al_equipo: "No hubo acceso al equipo",
    equipo_sin_clave: "El equipo no tiene clave",
    otro: "Otro motivo",
} as const;

/** Por qué el corte (o la reconexión) del cable no se pudo hacer a distancia, en palabras del técnico. */
const CAUSAS_CORTE: Record<string, string> = {
    sin_onu: "el servicio no tiene la ONU registrada",
    instancia_no_operativa: "el sistema de la OLT no está disponible",
    smartolt_fallo: "la OLT no respondió",
    catv_no_soportado: "la ONU no admite cortar el cable a distancia",
    // Contrato con Argos 0.16.2: el corte por el ACS. Mismo criterio: sin nombres de sistemas.
    acs_sin_parametro: "la ONU no admite cortar el cable a distancia",
    acs_fallo: "la ONU no respondió al cambio a distancia",
};

export function textoCausaCorte(causa: string | null | undefined): string {
    return (causa ? CAUSAS_CORTE[causa] : undefined) ?? "otra causa";
}

/**
 * Lo que Iris escribió solo en la descripción de una orden de corte manual: qué hacer, la causa, la
 * solicitud y, en un servicio mixto, que solo se toca el cable. El aviso del corte ya lo dice (un dato,
 * una vez) y las órdenes anteriores a Iris 0.55 nombraban sistemas («Argos no pudo hacerlo por
 * SmartOLT …», «Solicitud N de Argos»). Se quita al mostrar; la base no se toca.
 */
const DESCRIPCION_CORTE =
    /^(?:Cortar|Reconectar) el cable \(TV\) a mano en campo o en la OLT: [\s\S]*?\. Solicitud \d+(?: de Argos)?\.(?: Es un servicio mixto: solo se toca el cable; el internet sigue igual\.)?\s*/;

/** La descripción de la orden para el técnico: en un corte manual, sin lo que ya dice el aviso del corte. */
export function descripcionCampo(descripcion: string | null | undefined, corteManual: boolean): string {
    const d = descripcion ?? "";
    return (corteManual ? d.replace(DESCRIPCION_CORTE, "") : d).trim();
}

/** Dirección por confirmar de una orden que abrió Argos: las anteriores decían «servicio N de Argos». */
const DIRECCION_POR_CONFIRMAR = /^Por confirmar \(servicio (\d+) de Argos\)$/;

/** La dirección de la orden para el técnico, sin nombres de sistemas. */
export function direccionCampo(direccion: string | null | undefined): string {
    return (direccion ?? "").replace(DIRECCION_POR_CONFIRMAR, "Por confirmar (servicio $1)");
}

/** Cómo va la clave de un equipo (sin mostrar nunca la clave ni nombrar sistemas). */
export const ESTADOS_CLAVE = {
    por_enviar: "Se envía al cerrar",
    pendiente: "Pendiente",
    registrada: "Clave enviada",
    error: "Error",
    descartada: "Descartada",
} as const;

/**
 * TV en la orden (contrato argosisp.md 0.17.0 §12.2, B38): el estado del último pedido de TV, con su
 * tono (ícono + texto + color en cada app). Sin nombres de sistemas: «Activando la TV», no «Nodo».
 */
export const ESTADOS_TV: Record<"ninguna" | "pendiente" | "en_proceso" | "lista" | "fallida" | "descartada", { texto: string; tono: TonoEstado }> = {
    ninguna: { texto: "Se activa con el servicio", tono: "neutral" },
    pendiente: { texto: "Por enviar", tono: "info" },
    en_proceso: { texto: "Activando la TV", tono: "warning" },
    lista: { texto: "TV lista", tono: "success" },
    fallida: { texto: "La TV no se activó", tono: "error" },
    descartada: { texto: "Se activa con el servicio", tono: "neutral" },
};

/**
 * Quién le entrega al cliente el usuario y la contraseña de TV (capacidades.iptv de la empresa).
 * `alCerrar`: la TV se pide al cerrar la orden (modo «al cerrar»): el mensaje no alcanza a salir, así
 * que lo que escribe el técnico lo entrega en persona.
 */
export function entregaTV(entrega: "ninguno" | "iris" | "argos", conContrasena: boolean, alCerrar = false): { titulo: string; texto: string; enPersona: boolean } {
    if (entrega === "iris" && alCerrar) {
        return {
            titulo: "Si los escribes, entrégaselos en persona",
            texto: "La TV se activa al cerrar la orden y el mensaje no alcanza a salir. Si los dejas vacíos, la empresa se los manda.",
            enPersona: conContrasena,
        };
    }
    if (entrega === "iris" && conContrasena) {
        return { titulo: "Le llegan al cliente por WhatsApp", texto: "Se le mandan cuando la TV quede lista.", enPersona: false };
    }
    if (entrega === "iris") {
        return { titulo: "Le llegan al cliente por mensaje", texto: "Si escribes la contraseña, por WhatsApp cuando la TV quede lista; si la dejas vacía, la empresa se los manda.", enPersona: false };
    }
    if (entrega === "argos") {
        return { titulo: "La empresa se los manda al cliente", texto: "Le llegan por mensaje cuando la TV quede lista.", enPersona: false };
    }
    return { titulo: "Entrégaselos al cliente en persona", texto: "No se le mandan por mensaje: anótaselos antes de irte.", enPersona: true };
}

/** Lo que escribió el técnico no se usó (credenciales_reemplazadas): sin nombres de sistemas. */
export const CREDENCIALES_TV_DESCARTADAS = {
    titulo: "Tus credenciales no se usaron",
    texto: "El sistema generó otras; no le des al cliente las que escribiste.",
} as const;

/**
 * Antes de cerrar: el mensaje con las credenciales no consta como enviado (por enviar o fallido), así
 * que el técnico se las entrega en persona. null: no hace falta avisar.
 */
export function avisoMensajeTV(tv: { mensaje: string; estado: string; credencialesDescartadas?: boolean }): { titulo: string; texto: string } | null {
    if (tv.credencialesDescartadas) {
        return null;
    }
    if (tv.mensaje === "fallido") {
        return { titulo: "Entrégale los datos de TV en persona", texto: "No se le pudo mandar el mensaje: dale al cliente el usuario y la contraseña que escribiste." };
    }
    if (tv.mensaje !== "por_enviar") {
        return null;
    }
    if (tv.estado === "lista") {
        return { titulo: "Entrégale los datos de TV en persona", texto: "Todavía no se confirma que le llegó el mensaje: al cerrar ya no sale. Dale al cliente el usuario y la contraseña que escribiste." };
    }
    return { titulo: "Entrégale los datos de TV en persona", texto: "La TV todavía no está lista, así que al cerrar no se le mandan por mensaje: dale al cliente el usuario y la contraseña que escribiste." };
}

/** Formato de Nodo (§12.2), el mismo que valida el servidor: el error nunca repite el valor. */
export const USUARIO_TV = /^[a-z0-9._-]{4,32}$/;
export const CONTRASENA_TV = /^[!-~]{8,64}$/;

export const OPERACIONES: Record<TipoOperacionLote, string> = {
    "orden.iniciar_camino": "En camino",
    "orden.llegar": "Llegué",
    "checklist.marcar": "Checklist",
    "nota.agregar": "Nota",
    "nota.editar": "Nota editada",
    "nota.eliminar": "Nota eliminada",
    "material.usar": "Material",
    "equipo.instalar": "Equipo instalado",
    "equipo.retirar": "Equipo retirado",
    "equipo.cambiar": "Cambio de equipo",
    "equipo.no_recuperado": "Equipo no recuperado",
    "firma.capturar": "Firma del cliente",
    "adjunto.registrar": "Foto o archivo",
    "orden.cerrar": "Cierre de la orden",
    "orden.fallar": "Orden no realizada",
    "orden.pausar": "Pausa",
    "orden.reanudar": "Reanudación",
    "orden.agregar_formulario": "Formulario agregado",
    "orden.quitar_formulario": "Formulario quitado",
    "traslado.recibir": "Recepción de traslado",
    "tarea.crear": "Tarea propia",
    "tarea.completar": "Tarea hecha",
    "tarea.anular": "Tarea anulada",
    "llamada.directa": "Llamada desde tu celular",
    "orden.registrar_identidad": "Identidad del titular",
    "orden.cambiar_titular": "Cambio de titular",
    "orden.completar_datos": "Datos del titular y del lugar",
    "orden.cambiar_plan": "Cambio de plan",
    "orden.activar_servicio": "Activar servicio",
    "orden.firmar_contrato": "Firma del contrato",
    "equipo.anotar_clave": "Clave de un equipo",
    "orden.omitir_claves": "Claves de los equipos saltadas",
    "orden.anotar_tv": "Usuario y contraseña de TV",
    "orden.reintentar_tv": "Reintentar la TV",
    "orden.fijar_router_cambio": "Router del cambio de tipo",
};

/** Motivo de un rechazo o error de la API, en palabras del técnico. */
const PROBLEMAS: Record<string, string> = {
    transicion_invalida: "La orden ya no está en un estado que permita esta acción.",
    orden_reasignada: "La orden se asignó a otro técnico.",
    orden_cancelada: "Despacho canceló la orden.",
    router_no_aplica: "Este cambio de tipo no agrega internet ni IPTV: no lleva router.",
    no_es_cambio_tipo: "La orden no es un cambio de tipo de servicio.",
    bloqueada_por_rechazo: "Quedó detenida por un rechazo anterior de la misma orden.",
    faltan_adjuntos: "Faltan fotos o la firma por terminar de subir.",
    cierre_incompleto: "Falta completar el trabajo antes de cerrar.",
    contrato_por_firmar: "Falta la firma del contrato nuevo.",
    validacion: "Algún dato no es válido.",
    tarea_anulada: "Tu supervisor anuló la tarea.",
    tarea_completada: "La tarea ya estaba hecha.",
    tarea_ajena: "Ese id ya es de otra tarea.",
    orden_ya_tomada: "Otro técnico tomó la orden primero.",
    libres_apagado: "La empresa no permite tomar órdenes libres.",
    no_encontrado: "La orden ya no existe o ya no la puedes ver.",
    operacion_ajena: "Esta operación la registró otro usuario.",
    equipo_no_admitido: "Este tipo de orden no admite ese movimiento de equipo.",
    equipo_no_en_comodato: "Ese equipo no está en comodato de este servicio.",
    equipo_duplicado: "Ese equipo ya está registrado en la orden.",
    tecnico_fuera_de_empresa: "La orden es de otra empresa.",
    mime_no_permitido: "Ese tipo de archivo no se acepta.",
    tamano_excedido: "El archivo es demasiado grande.",
    sha256_distinto: "El archivo llegó dañado.",
    mime_distinto: "El archivo no es del tipo que dice ser.",
    adjunto_rechazado: "El servidor rechazó el archivo.",
    adjunto_existente: "Ya existe otro archivo con el mismo identificador.",
    entidad_no_adjuntable: "No se pueden adjuntar archivos a esta orden.",
    demasiadas_subidas: "Hay demasiadas subidas en curso; se reintenta sola.",
    version_anterior: "El formulario tiene una versión más nueva; se usó la que viste.",
    pausa_ajustada: "El servidor ajustó la hora de inicio de la pausa.",
    plantilla_inactiva: "Ese formulario se desactivó mientras no tenías señal. Quítalo del teléfono o pide a despacho que lo active.",
    formulario_duplicado:
        "Despacho ya agregó ese formulario a la orden. Si es la misma versión, tus respuestas pasan al que ya tiene; si la versión es distinta, revisa «Por enviar» antes de descartar: puede haber respuestas que no se guardaron.",
    formulario_ajeno: "Ese formulario lo agregó despacho u otro técnico: no lo puedes quitar.",
    formulario_ya_quitado: "Ese formulario ya se había quitado.",
    formulario_con_respuestas: "El formulario ya tiene respuestas: no se puede quitar.",
    formulario_del_tipo: "El formulario del tipo de orden nunca se quita.",
    formulario_quitado: "Despacho quitó ese formulario mientras no tenías señal: esta respuesta no se guardó. Pide que lo vuelva a asignar.",
    orden_ya_pausada: "La orden ya estaba pausada (despacho u otro teléfono la pausó).",
    orden_no_pausada: "La orden ya no estaba pausada (despacho la reanudó, reprogramó o canceló).",
    orden_pausada: "La orden está pausada: primero reanúdala.",
    conflicto_version: "Alguien la cambió mientras no tenías señal. Revisa cómo quedó y vuelve a intentarlo con «Rehacer», o descártala.",
    nota_eliminada: "Esa nota ya se había eliminado.",
    nota_ajena: "Esa nota la escribió otra persona: solo ella (o despacho) la cambia.",
    nota_no_encontrada: "Esa nota ya no está en la orden.",
    traslado_no_encontrado: "Ese traslado ya no está a tu nombre. Descártalo: si llegó el material, avisa a bodega.",
    traslado_sin_confirmar: "La recepción no se pudo confirmar en 24 h. Vuelve a intentarlo con «Rehacer».",
    recepcion_en_envio: "Otra recepción de este traslado se estaba enviando. Vuelve a intentarlo con «Rehacer».",
    traslado_cancelado: "Bodega canceló el traslado: ya no se recibe.",
    traslado_ya_recibido: "Ese traslado ya estaba recibido.",
    traslado_de_otro_tecnico: "Ese traslado es para otro técnico.",
    lineas_invalidas: "Las líneas recibidas no coinciden con el traslado.",
    firma_invalida: "La firma no es válida: vuelve a firmar.",
    // Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14). Nunca repiten la clave.
    clave_invalida: "La clave debe tener de 1 a 128 caracteres, sin saltos de línea ni tabuladores. Descártala y anótala otra vez.",
    usuario_invalido: "El usuario debe tener hasta 64 caracteres, sin saltos de línea ni tabuladores. Descártala y anótala otra vez.",
    mac_invalida: "La MAC debe tener 12 dígitos hexadecimales (AA:BB:CC:DD:EE:FF). Descártala y anótala otra vez.",
    identificador_requerido: "Falta la serie o la MAC del equipo. Descártala y anótala otra vez.",
    identificador_doble: "Anota la serie o la MAC, no las dos. Descártala y anótala otra vez.",
    rol_requerido: "Elige qué equipo es: antena, router u ONU.",
    claves_no_disponibles: "Por ahora las claves no se anotan aquí: pásaselas a tu supervisor.",
    claves_no_aplican: "Las claves se anotan al cerrar una instalación o una visita.",
    claves_exigidas: "La empresa exige anotar la clave de al menos un equipo: no se puede saltar.",
    claves_anotadas: "Ya anotaste claves en esta orden: no hace falta saltar el paso.",
    faltan_claves_equipo: "La empresa exige anotar la clave de al menos un equipo antes de cerrar.",
    // TV en la orden (0.17.0 §12.2, B38). Nunca repiten la contraseña ni nombran sistemas.
    credenciales_invalidas: "El usuario o la contraseña de TV no tienen el formato correcto. Descártala y escríbela otra vez.",
    tv_no_disponible: "Este servicio no tiene TV que dar de alta desde la orden.",
    tv_ya_pedida: "La TV ya se pidió: si falla, usa «Reintentar TV».",
    tv_en_curso: "Ya hay un pedido de TV en curso: espera su resultado.",
    reintento_tv_no_disponible: "La TV no se puede reintentar ahora: espera el resultado o avisa a tu supervisor.",
    // Rechazos del servidor cuyo `detail` nombra sistemas internos (es para el panel): al técnico solo
    // le llega qué pasa con su trabajo y qué hacer (docs/ui/guia.md, «Textos del técnico»).
    equipo_cliente_distinto: "El cliente tiene otro equipo registrado en ese lugar: tu supervisor lo revisa.",
    clave_vencida: "La clave ya no está guardada: pásasela a tu supervisor.",
    bodega_invalida: "No se pudo usar esa bodega. Avisa a tu supervisor.",
    empresa_requerida: "Elige la empresa en la que trabajas.",
    empresa_no_coincide: "El cliente o el servicio es de otra empresa. Avisa a tu supervisor.",
    orden_sin_servicio: "La orden no tiene servicio asociado: avisa a tu supervisor.",
    argos_no_disponible: "No se pudo completar en este momento. Vuelve a intentarlo; si sigue, avisa a tu supervisor.",
    argos_apagado: "No está disponible en este momento. Avisa a tu supervisor.",
    conector_apagado: "No está disponible en este momento. Avisa a tu supervisor.",
    cuota_argos: "Demasiados intentos en el último minuto: vuelve a intentarlo en un momento.",
    argos_sin_conector: "Este paso no aplica en tu empresa: sigue con la orden.",
    identidad_en_envio: "La identidad ya se está enviando: espera su resultado.",
    identidad_registrada: "La identidad ya quedó registrada.",
    paso_agotado: "La identidad no se pudo enviar: tu supervisor la reintenta.",
    demasiados_cambios_titular: "El servicio ya tiene el máximo de 2 cambios de titular. Avisa a tu supervisor.",
    activacion_no_disponible: "Este servicio se activa al cerrar la orden.",
    activacion_al_cerrar: "La activación ya salió al cerrar la orden: tu supervisor la revisa.",
    equipo_no_disponible: "No se pudo leer el equipo en este momento. Vuelve a intentarlo; si sigue, avisa a tu supervisor.",
    equipo_sin_gestion: "Este equipo no se puede manejar a distancia.",
    wifi_no_disponible: "El cambio de Wi-Fi no está disponible en tu empresa.",
    bienvenida_no_disponible: "El mensaje de bienvenida no está disponible en tu empresa.",
    // llamada.directa (E4c fase 3, contratos/sync.md §2).
    limite_llamadas: "Llegaste al límite de 20 llamadas desde tu celular por día en esta orden: esta no quedó anotada.",
    hora_invalida: "La hora del teléfono no cuadra con la orden (revisa la fecha y la hora del celular): la llamada no quedó anotada.",
};

/** El error de una clave de equipo en palabras del técnico (el `detalle` del servidor es para el supervisor). */
export function textoErrorClave(codigo: string | null | undefined): string {
    return (codigo ? PROBLEMAS[codigo] : undefined) ?? "No se pudo registrar la clave: tu supervisor la revisa.";
}

/**
 * ¿El texto nombra un sistema interno (Argos, Horus, el conector…)? El `detail` libre del servidor
 * está escrito para el panel; al técnico nunca le llega así (docs/ui/guia.md, «Textos del técnico»).
 */
export function nombraSistemas(texto: string | null | undefined): boolean {
    return !!texto && /\b(argos|argosisp|horus|conector|aprovisiona\w*)\b/i.test(texto);
}

/** El primer texto libre que no nombre sistemas internos. */
function textoLibre(...textos: (string | null | undefined)[]): string | undefined {
    return textos.find((t): t is string => !!t && !nombraSistemas(t));
}

export function textoProblema(problema: Problema | null | undefined, porDefecto = "El servidor no aceptó la acción."): string {
    const codigo = codigoProblema(problema);
    return (codigo ? PROBLEMAS[codigo] : undefined) ?? textoLibre(problema?.detail, problema?.title) ?? porDefecto;
}

function etiquetaItem(orden: Pick<OrdenCampo, "checklist"> | null | undefined, codigo: string): string {
    return orden?.checklist?.find((i) => i.codigo === codigo)?.etiqueta ?? codigo;
}

/**
 * Lo que el técnico lee cuando al envío le faltó un dato (p. ej. `versionNota`). Solo una nota se
 * arregla con «Rehacer» (trae la versión del servidor); otra operación se descarta y se rehace.
 */
export const TEXTO_FALTA_DATO = "Falta un dato; toca «Rehacer» para enviarlo de nuevo.";
export const TEXTO_FALTA_DATO_DESCARTAR = "Falta un dato; toca «Descartar» y vuelve a hacerlo.";
/** Lo que el técnico lee cuando un dato no tiene la forma que pide la API. */
export const TEXTO_DATO_INVALIDO = "Un dato no tiene el formato esperado; toca «Rehacer» para enviarlo de nuevo o «Descartar».";
export const TEXTO_DATO_INVALIDO_DESCARTAR = "Un dato no tiene el formato esperado; toca «Descartar» y vuelve a hacerlo.";

/** Operaciones cuyo «Rehacer» corrige un dato faltante (vuelve a leer la nota del servidor). */
const REHACER_CORRIGE: ReadonlySet<string> = new Set(["nota.editar", "nota.eliminar"]);

/**
 * Mensaje en inglés del validador de esquema de la API (`expected required property … to be
 * present`, `expected number >= 1`…): nunca llega tal cual al técnico.
 */
function esMensajeDelValidador(mensaje: string, regla?: string): boolean {
    return regla === "esquema" || /^(expected|unexpected)\b/i.test(mensaje.trim());
}

function mensajeDelValidador(mensaje: string, tipo?: string): string {
    const rehacer = tipo !== undefined && REHACER_CORRIGE.has(tipo);
    if (/\brequired\b/i.test(mensaje)) {
        return rehacer ? TEXTO_FALTA_DATO : TEXTO_FALTA_DATO_DESCARTAR;
    }
    return rehacer ? TEXTO_DATO_INVALIDO : TEXTO_DATO_INVALIDO_DESCARTAR;
}

/**
 * Un `errors[].field` del problema, explicado (lo que falta o lo que está mal). Con `regla`
 * (`errors[].rule`) `esquema`, o un mensaje en inglés del validador, da un texto en español que
 * sugiere «Rehacer» solo si rehacer la operación (`tipo`) lo corrige; si no, «Descartar».
 */
export function describirCampo(campo: string, mensaje: string, orden?: Pick<OrdenCampo, "checklist"> | null, regla?: string, tipo?: string): string {
    if (mensaje && esMensajeDelValidador(mensaje, regla)) {
        return mensajeDelValidador(mensaje, tipo);
    }
    const [raiz, ...resto] = campo.split(".");
    const clave = resto.join(".");
    switch (raiz) {
        case "adjuntos": {
            if (clave === "firma") {
                return "Falta subir la firma del cliente.";
            }
            const [tipo, item] = clave.split(":", 2);
            if (tipo === "foto" && item) {
                return `Falta subir la foto «${etiquetaItem(orden, item)}».`;
            }
            return `Falta subir: ${clave}.`;
        }
        case "checklist":
            return `Falta el ítem «${etiquetaItem(orden, clave)}» del checklist.`;
        case "equipos":
            return clave === "retirar" ? "Registra el equipo retirado." : "Registra el equipo instalado.";
        case "firma":
            return "Falta la firma del cliente.";
        case "formularios":
            // `formularios.<id>.checklist.<código>`: la API ya dice qué ítem y de qué formulario.
            return mensaje || `Falta un ítem de un formulario (${campo}).`;
        default:
            return mensaje && !nombraSistemas(mensaje) ? mensaje : `Revisa el dato «${campo}».`;
    }
}

/** Motivo completo de un rechazo: el código en claro y, debajo, cada cosa que falta o está mal. */
export function detallesProblema(problema: Problema | null | undefined, orden?: Pick<OrdenCampo, "checklist"> | null, tipo?: string): string[] {
    // Sin repetir: dos datos que faltan se leen como una sola línea.
    return [...new Set((problema?.errors ?? []).map((e) => describirCampo(e.field, e.message, orden, e.rule, tipo)))];
}

/** Ítem que falta en el cierre, por formulario (`formularios.<id>.checklist.<código>`). */
export interface FaltanteFormulario {
    formularioId: string;
    codigo: string;
    mensaje: string;
}

export function faltantesPorFormulario(problema: Problema | null | undefined): FaltanteFormulario[] {
    const lista: FaltanteFormulario[] = [];
    for (const e of problema?.errors ?? []) {
        const m = /^formularios\.([^.]+)\.checklist\.(.+)$/.exec(e.field);
        if (m?.[1] && m[2]) {
            lista.push({ formularioId: m[1], codigo: m[2], mensaje: e.message });
        }
    }
    return lista;
}
