import { describe, expect, it } from "vitest";
import { ErrorApi } from "@/lib/api/errores";
import { credencialRechazada, esperaPruebaRegistro, esquemaRelevo, esquemaTelefono, estadoRelevo, estadoTelefonoCentralita, puertosFirewall, textoAudioMotivo, urlsDelFormulario } from "./administracion";

describe("audio de la Issabel y relevo (contratos/voz.md §3.12, «El relevo de audio»)", () => {
    const base = { wssPuerto: "8089", wssRuta: "/ws", sipDominio: "", prefijoSalida: "9", llamadasPorUsuarioDia: "60", llamadasSimultaneas: "10", confirmoRestricciones: true };
    const audio = (extra: Record<string, string>) =>
        esquemaTelefono.safeParse({ ...base, audioIp: "10.20.0.5", audioPuertoMin: "10000", audioPuertoMax: "20000", relevoMaxAsignaciones: "40", ...extra });

    it("la IP de audio es obligatoria, sin puerto, y nunca loopback, link-local ni multicast", () => {
        expect(audio({}).success).toBe(true);
        expect(audio({ audioIp: "fd00::5" }).success).toBe(true);
        for (const mala of ["", "10.20.0.5:5060", "issabel.local", "127.0.0.1", "169.254.169.254", "224.0.0.1", "0.0.0.0", "::1", "fe80::1", "10.20.0.255", "10.20.0.0"]) {
            expect(audio({ audioIp: mala }).success, mala).toBe(false);
        }
    });

    it("el rango de audio va de 1024 a 65535 y en orden", () => {
        expect(audio({ audioPuertoMin: "80" }).success).toBe(false);
        expect(audio({ audioPuertoMin: "1812", audioPuertoMax: "5061" }).success).toBe(false);
        expect(audio({ audioPuertoMin: "10000", audioPuertoMax: "40000" }).success).toBe(false);
        expect(audio({ audioPuertoMin: "20000", audioPuertoMax: "10000" }).success).toBe(false);
        expect(audio({ relevoMaxAsignaciones: "0" }).success).toBe(false);
    });

    it("la IP de relevo y las URLs (vacías = las de fábrica)", () => {
        expect(esquemaRelevo.safeParse({ relayIp: "10.20.0.9", urls: "" }).success).toBe(true);
        expect(esquemaRelevo.safeParse({ relayIp: "10.20.0.9", urls: "turn:iris.kns.gt:3478?transport=udp\nturn:iris.kns.gt:3478?transport=tcp" }).success).toBe(true);
        expect(esquemaRelevo.safeParse({ relayIp: "iris.kns.gt", urls: "" }).success).toBe(false);
        expect(esquemaRelevo.safeParse({ relayIp: "10.20.0.9", urls: "https://iris.kns.gt" }).success).toBe(false);
        expect(urlsDelFormulario(" turn:a:1, turn:b:2\n")).toEqual(["turn:a:1", "turn:b:2"]);
    });

    it("el estado del relevo en llano, con qué hacer", () => {
        const r = { relayIp: "10.20.0.9", apagadoEnServidor: false, puertos: { puerto: 3478, puertoMin: 49160, puertoMax: 49660 } };
        const s = (estado: "escuchando" | "sin_configurar" | "apagado" | "error" | "no_responde", motivo: "relay_ip_no_local" | "puerto_ocupado" | null = null) => ({
            estado,
            motivo,
            asignaciones: 2,
            empresas: 1,
            bloqueados: 0,
            audioRechazado: false,
        });
        expect(estadoRelevo({ ...r, servidor: s("escuchando") })).toMatchObject({ tono: "success", texto: "Funcionando" });
        expect(estadoRelevo({ ...r, servidor: s("no_responde") }).detalle).toContain("irisctl");
        expect(estadoRelevo({ ...r, servidor: s("error", "relay_ip_no_local") }).texto).toBe("La IP de relevo no es de este servidor");
        expect(estadoRelevo({ ...r, servidor: s("error", "puerto_ocupado") }).texto).toContain("3478");
        expect(estadoRelevo({ ...r, relayIp: null, servidor: s("sin_configurar") }).texto).toBe("Falta la IP de relevo");
        expect(estadoRelevo({ ...r, apagadoEnServidor: true, servidor: s("apagado") }).tono).toBe("warning");
        expect(estadoRelevo({ ...r, servidor: { ...s("escuchando"), audioRechazado: true } }).texto).toBe("La IP de audio no se permite");
        expect(puertosFirewall(r.puertos)).toBe("UDP y TCP 3478 · UDP 49160–49660");
    });

    it("sin IP de audio dice por qué (conflicto, host cambiado o falta probar)", () => {
        expect(textoAudioMotivo(null)).toBeNull();
        expect(textoAudioMotivo("conflicto")?.titulo).toBe("La IP de audio es de otra empresa");
        expect(textoAudioMotivo("host_cambiado")?.detalle).toContain("Escríbela otra vez");
        expect(textoAudioMotivo("pendiente_prueba")?.detalle).toContain("prueba");
        const t = {
            activo: false, wssPuerto: 8089, wssRuta: "/ws", huellaWss: "AA", sipDominio: null, prefijoSalida: "", llamadasPorUsuarioDia: 60, llamadasSimultaneas: 10,
            probadoEn: null, restriccionesConfirmadasEn: "2026-12-01T00:00:00Z", audioIp: null, audioMotivo: null, audioPuertoMin: 10000, audioPuertoMax: 20000, relevoMaxAsignaciones: 40,
        } as const;
        expect(estadoTelefonoCentralita(t).falta).toBe("Escribe la IP de audio de la Issabel.");
        expect(estadoTelefonoCentralita({ ...t, audioMotivo: "pendiente_prueba" }).falta).toContain("prueba de la conexión");
        // Con la IP puesta pero en conflicto (la otra centralita volvió a encenderse): sin audio aunque esté encendido.
        expect(estadoTelefonoCentralita({ ...t, activo: true, audioIp: "10.20.0.5", audioMotivo: "conflicto" })).toMatchObject({ tono: "warning", texto: "Sin audio" });
    });
});

describe("«Probar registro» en espera (re-verificación de #252)", () => {
    const e = (codigo: string, reintentarEn?: number, estado = 429) => new ErrorApi({ estado, codigo, titulo: "x", reintentarEn });

    it("dice cuánto esperar con Retry-After", () => {
        expect(esperaPruebaRegistro(e("demasiados_intentos", 42))).toBe("Espera 42 s.");
        expect(esperaPruebaRegistro(e("demasiados_rechazos", 540))).toContain("espera 9 min");
        expect(esperaPruebaRegistro(e("credencial_rechazada", 1700))).toContain("«Cambiar la contraseña»");
    });

    it("otro error no es una espera", () => {
        expect(esperaPruebaRegistro(e("no_encontrado", undefined, 404))).toBeNull();
        expect(esperaPruebaRegistro(new Error("red"))).toBeNull();
    });

    it("la contraseña rechazada es la guardada hasta que se escriba otra", () => {
        expect(credencialRechazada({ sipGuardadoEn: "2026-11-21T10:00:00Z", sipRechazadoEn: "2026-11-21T10:00:00Z" })).toBe(true);
        expect(credencialRechazada({ sipGuardadoEn: "2026-11-21T10:01:00Z", sipRechazadoEn: "2026-11-21T10:00:00Z" })).toBe(false);
        expect(credencialRechazada({ sipGuardadoEn: "2026-11-21T10:00:00Z", sipRechazadoEn: null })).toBe(false);
    });
});
