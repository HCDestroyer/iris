"use client";
// Motor de sincronización del teléfono (uno por usuario y empresa): IndexedDB con Dexie y la API
// por el cliente openapi-fetch del panel (cookie + X-CSRF-Token + X-Iris-Empresa fija del motor).
import {
    CODIGO_SESION_AJENA,
    ColaPosiciones,
    crearHistorialApi,
    crearInventarioApi,
    crearLibresApi,
    crearSubidorApi,
    crearTransporteApi,
    crearTransportePosicionesApi,
    crearVivoCampoFetch,
    ErrorTransporte,
    MotorSync,
    TiempoRealCampo,
    type EstadoPosiciones,
    type EstadoSync,
    type InventarioCampo,
    type LibresCampo,
    type OrdenCampo,
    type OrdenHistorial,
} from "@iris/sync";
import type { MotorChat } from "@iris/sync/chat";
import { AlmacenDexie } from "@iris/sync/dexie";
import { useSyncExternalStore } from "react";
import { crearClienteIris } from "@/lib/api/cliente";
import { CABECERA_EMPRESA } from "@/lib/empresa";
import { cabecerasCampo, identidadPWA } from "./app";
import { abrirChat } from "./chat";
import { verificarDueno } from "./sesion";

export interface ClaveMotor {
    usuarioId: number;
    /** `null` = sin conector (empresa_id null). */
    empresaId: number | null;
}

export const nombreBase = ({ usuarioId, empresaId }: ClaveMotor) => `iris-campo-${usuarioId}-${empresaId ?? 0}`;

export interface MotorAbierto {
    motor: MotorSync;
    /** Cola de la ubicación en vivo, en la misma base (mismo aislamiento por usuario y empresa). */
    posiciones: ColaPosiciones;
    almacen: AlmacenDexie;
    /** «Por recibir» y «Mi bodega» (solo con señal), comprobando antes que la sesión sea del dueño. */
    inventario: InventarioCampo;
    /**
     * Agenda de «Mañana» y «Semana» (solo con señal, en memoria): las órdenes del técnico con cita
     * hasta `hasta`. El técnico no tiene `agenda.ver` (el calendario de despacho, `GET /agenda`):
     * su agenda es la de `GET /campo/paquete?fecha=hasta` (programadas hasta ese día), que no toca
     * la cola ni el paquete guardado.
     */
    agenda: (hasta: string) => Promise<OrdenCampo[]>;
    /** Chat interno del equipo (misma base, misma verificación del dueño). */
    chat: MotorChat;
    /** «Historial del cliente» del menú de la orden (solo con señal). */
    historialCliente: (clienteId: number) => Promise<OrdenHistorial[]>;
    /** Órdenes libres y tomar una (solo con señal; nunca por la cola). */
    libres: LibresCampo;
    /**
     * Aviso en vivo (`GET /campo/eventos`): con la app a la vista, cada cambio del servidor (datos de
     * Argos, despacho) despierta al motor, que pide `/campo/cambios`. `null` sin `ReadableStream`
     * (queda el sondeo de cada minuto).
     */
    vivo: TiempoRealCampo | null;
}

/**
 * Abre el motor de ese usuario y empresa. Antes de cada envío o bajada comprueba con GET /yo que
 * la sesión del navegador sigue siendo de ese usuario (y empresa); si entró otra persona, llama
 * `alSesionAjena` y no envía nada (la cola queda intacta en su base).
 */
export async function abrirMotor(clave: ClaveMotor, alSesionAjena: () => void, opciones: { flujoChat?: boolean } = {}): Promise<MotorAbierto> {
    // La empresa va fija en el cliente: la cola de una empresa nunca sale con la cabecera de otra.
    const cliente = crearClienteIris({ leerEmpresa: () => clave.empresaId ?? undefined, alProblemaEmpresa: () => undefined });
    const almacen = new AlmacenDexie({ nombre: nombreBase(clave) });
    const verificarIdentidad = async () => {
        try {
            await verificarDueno(clave.usuarioId, clave.empresaId);
        } catch (e) {
            if (e instanceof ErrorTransporte && e.codigo === CODIGO_SESION_AJENA) {
                alSesionAjena();
            }
            throw e;
        }
    };
    // X-Iris-App y X-Iris-Pendientes en cada envío: la API registra versión y cola de este teléfono.
    let abierto: MotorSync | null = null;
    const app = identidadPWA(() => abierto?.obtenerEstado().pendientes ?? null);
    const transporte = crearTransporteApi(cliente, app);
    const motor = await MotorSync.abrir({
        almacen,
        transporte,
        subidor: crearSubidorApi(cliente, app),
        plataforma: "pwa",
        verificarIdentidad,
    });
    abierto = motor;
    const posiciones = await ColaPosiciones.abrir({
        almacen,
        transporte: crearTransportePosicionesApi(cliente, app),
        dispositivoId: motor.dispositivoId,
        verificarIdentidad,
    });
    const lecturas = crearInventarioApi(cliente, app);
    const inventario: InventarioCampo = {
        porRecibir: async () => {
            await verificarIdentidad();
            return lecturas.porRecibir();
        },
        miBodega: async () => {
            await verificarIdentidad();
            return lecturas.miBodega();
        },
    };
    const agenda = async (hasta: string) => {
        await verificarIdentidad();
        return (await transporte.obtenerPaquete(hasta)).datos.ordenes ?? [];
    };
    const leerHistorial = crearHistorialApi(cliente, app);
    const historialCliente = async (clienteId: number) => {
        await verificarIdentidad();
        return leerHistorial(clienteId);
    };
    const apiLibres = crearLibresApi(cliente, app);
    const libres: LibresCampo = {
        listar: async (cursor) => {
            await verificarIdentidad();
            return apiLibres.listar(cursor);
        },
        tomar: async (id) => {
            await verificarIdentidad();
            return apiLibres.tomar(id);
        },
    };
    const chat = await abrirChat({ usuarioId: clave.usuarioId, almacen, cliente, app, verificarIdentidad, conFlujo: opciones.flujoChat ?? true });
    // El flujo lleva la cookie y X-Iris-Empresa (con `fetch`: EventSource no deja fijar cabeceras).
    const vivo =
        typeof ReadableStream === "undefined"
            ? null
            : new TiempoRealCampo({
                  abrir: crearVivoCampoFetch({
                      baseUrl: "",
                      fetch: (url, init) => fetch(url, { ...init, credentials: "include", cache: "no-store" }),
                      cabeceras: () => ({ ...cabecerasCampo(), ...(clave.empresaId !== null ? { [CABECERA_EMPRESA]: String(clave.empresaId) } : {}) }),
                  }),
                  alAviso: () => motor.avisoDelServidor(),
              });
    return { motor, posiciones, almacen, inventario, agenda, libres, historialCliente, chat, vivo };
}

/** Estado de la cola de posiciones para React. */
export function useEstadoPosiciones(cola: ColaPosiciones): EstadoPosiciones {
    return useSyncExternalStore(cola.suscribir, cola.obtenerEstado, cola.obtenerEstado);
}

/** Estado del motor para React (`useSyncExternalStore`). */
export function useEstadoMotor(motor: MotorSync): EstadoSync {
    return useSyncExternalStore(motor.suscribir, motor.obtenerEstado, motor.obtenerEstado);
}
