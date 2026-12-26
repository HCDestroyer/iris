"use client";

import { AvatarUsuario, Boton, Dialogo, DialogoContenido, MenuCuenta, MenuDesplegable, MenuDesplegableContenido, MenuDesplegableDisparador, MenuDesplegableElemento, MenuDesplegableEtiqueta, MenuDesplegableSeparador, MenuEnLinea, type OpcionCuenta, PanelEmergente, useAntesDeSalir } from "@iris/ui";
import { ChevronDown, CircleCheck, CircleUserRound, KeyRound, Link2, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { PERMISO_ABRIR_ARGOS } from "@/lib/asistente/permisos";
import { rutaConfigurarMfa, textoCortesContrasena } from "@/lib/cuenta/sesion";
import { listaColas, useDisponibilidad } from "@/lib/conversaciones/disponibilidad";
import { claveManualDeRuta } from "@/lib/manual/claves";
import { rutaEntrar, useSesion } from "@/lib/sesion";
import { AvatarDisponible, ControlDisponibilidad, MiEstadoCorto, useEstoyDisponible } from "../conversaciones/disponibilidad";
import { SelectorEmpresa } from "../selector-empresa";
import { SelectorTema } from "../selector-tema";
import { useVoz } from "../voz/proveedor";
import { ControlRecibir } from "../voz/recibir";
import { BloqueoContrasena, FormularioContrasena } from "./formulario-contrasena";

type Props = {
    cerrando: boolean;
    cerrarSesion: () => void;
};

type ContextoCuenta = { abrirCambioContrasena: () => void };

const Cuenta = createContext<ContextoCuenta | null>(null);

/**
 * Dueño del diálogo «Cambiar contraseña»: vive fuera del menú para que siga abierto aunque el menú
 * (o la hoja «Más» del teléfono) se cierre al elegir la opción.
 */
/** Cerrar sesión con cambios sin guardar no sale: la isla dinámica se sacude y lo dice. */
function useCerrarSesionProtegido(cerrar: () => void): () => void {
    const antesDeSalir = useAntesDeSalir();
    return () => antesDeSalir(cerrar);
}

export function ProveedorCuenta({ children }: { children: ReactNode }) {
    const { refrescarSesion } = useSesion();
    const router = useRouter();
    const ruta = usePathname();
    const [dialogo, setDialogo] = useState(false);
    const valor = useMemo(() => ({ abrirCambioContrasena: () => setDialogo(true) }), []);
    return (
        <Cuenta.Provider value={valor}>
            {children}
            <Dialogo open={dialogo} onOpenChange={setDialogo}>
                {dialogo ? (
                    <DialogoCambiarContrasena
                        alExpirar={() => router.replace(rutaEntrar(ruta, "expirada"))}
                        alTerminar={() => {
                            setDialogo(false);
                            refrescarSesion();
                        }}
                        alCancelar={() => setDialogo(false)}
                        volverA={ruta}
                    />
                ) : null}
            </Dialogo>
        </Cuenta.Provider>
    );
}

/** Opciones de la cuenta: las mismas en el menú de la barra superior y en «Más» del teléfono. */
function OpcionesCuenta({ cerrando, cerrarSesion, antes, soloCorreo = false }: Props & { antes?: () => void; soloCorreo?: boolean }) {
    const { yo, puede } = useSesion();
    const router = useRouter();
    const ruta = usePathname();
    const cuenta = useContext(Cuenta);
    const con = (accion: () => void) => () => {
        antes?.();
        accion();
    };
    return [
        <MenuDesplegableEtiqueta key="etiqueta">
            {soloCorreo ? null : <span className="truncate font-medium">{yo.usuario.nombre}</span>}
            <span className="truncate text-xs font-normal text-muted-foreground">{yo.usuario.correo}</span>
        </MenuDesplegableEtiqueta>,
        <MenuDesplegableSeparador key="sep-1" />,
        <MenuDesplegableElemento key="perfil" icono={CircleUserRound} onSelect={con(() => router.push("/cuenta"))}>
            Mi perfil
        </MenuDesplegableElemento>,
        <MenuDesplegableElemento key="contrasena" icono={KeyRound} onSelect={con(() => cuenta?.abrirCambioContrasena())}>
            Cambiar contraseña
        </MenuDesplegableElemento>,
        yo.usuario.mfaActivo ? (
            <MenuDesplegableElemento key="mfa" icono={CircleCheck} disabled>
                Verificación en dos pasos activa
            </MenuDesplegableElemento>
        ) : (
            <MenuDesplegableElemento key="mfa" icono={ShieldCheck} onSelect={con(() => router.push(rutaConfigurarMfa(ruta)))}>
                Configurar verificación en dos pasos
            </MenuDesplegableElemento>
        ),
        // B3: el vínculo con Argos autoriza aprobar y rechazar boletas; se hace desde «Mi perfil».
        puede([PERMISO_ABRIR_ARGOS]) ? (
            <MenuDesplegableElemento key="argos" icono={Link2} onSelect={con(() => router.push("/cuenta#argos"))}>
                Vincular mi usuario de Argos
            </MenuDesplegableElemento>
        ) : null,
        <MenuDesplegableSeparador key="sep-2" />,
        <MenuDesplegableElemento key="salir" icono={LogOut} onSelect={con(cerrarSesion)} disabled={cerrando}>
            {cerrando ? "Cerrando sesión…" : "Cerrar sesión"}
        </MenuDesplegableElemento>,
    ];
}

/**
 * La cuenta en el encabezado del panel (rediseño): `MenuCuenta` de @iris/ui con el nombre, el rol y
 * la empresa; dentro, la disponibilidad en la bandeja (si atiende conversaciones), la empresa activa
 * (si hay varias), el tema y las opciones de siempre, «Manual y atajos» y «Cerrar sesión» al final.
 */
export function CuentaEncabezado({
    cerrando,
    cerrarSesion: cerrar,
    cajon = false,
    abierto,
    alCambiar,
}: Props & {
    /** Teléfono: el cajón del perfil desde abajo (con la disponibilidad y «Recibir llamadas»). */
    cajon?: boolean;
    abierto?: boolean;
    alCambiar?: (abierto: boolean) => void;
}) {
    const cerrarSesion = useCerrarSesionProtegido(cerrar);
    const { yo, puede, empresas } = useSesion();
    const router = useRouter();
    const ruta = usePathname();
    const cuenta = useContext(Cuenta);
    const disponibilidad = useDisponibilidad();
    const disponible = useEstoyDisponible();
    const voz = useVoz();
    const rol = textoRol(yo.usuario.roles?.[0]?.rol);
    const claveManual = claveManualDeRuta(ruta);
    const varias = yo.modoEmpresa !== "sin_conector" && empresas.length > 1;
    const unica = yo.modoEmpresa !== "sin_conector" && empresas.length === 1 ? empresas[0]?.nombre : undefined;
    const nombreEmpresa = yo.empresaActiva?.nombre ?? unica;
    const empresa = nombreEmpresa ? <span data-testid={unica ? "empresa-activa" : undefined}>{nombreEmpresa}</span> : undefined;
    const opciones: OpcionCuenta[] = [
        { id: "perfil", texto: "Mi perfil", icono: CircleUserRound, alElegir: () => router.push("/cuenta") },
        { id: "contrasena", texto: "Cambiar contraseña", icono: KeyRound, alElegir: () => cuenta?.abrirCambioContrasena() },
        yo.usuario.mfaActivo
            ? { id: "mfa", texto: "Verificación en dos pasos activa", icono: CircleCheck, deshabilitada: true, alElegir: () => undefined }
            : { id: "mfa", texto: "Configurar verificación en dos pasos", icono: ShieldCheck, alElegir: () => router.push(rutaConfigurarMfa(ruta)) },
        ...(puede([PERMISO_ABRIR_ARGOS]) ? [{ id: "argos", texto: "Vincular mi usuario de Argos", icono: Link2, alElegir: () => router.push("/cuenta#argos") }] : []),
    ];
    return (
        <MenuCuenta
            nombre={yo.usuario.nombre}
            correo={yo.usuario.correo}
            {...(rol ? { rol } : {})}
            {...(empresa ? { empresa } : {})}
            {...(disponibilidad ? { disponible } : {})}
            titulo={disponibilidad ? "Tu cuenta y disponibilidad" : "Tu cuenta"}
            controles={
                <>
                    {disponibilidad ? (
                        cajon ? (
                            <section aria-label="Tu disponibilidad" className="grid gap-2">
                                <span className="text-xs font-medium text-dimmed">Conversaciones</span>
                                <ControlDisponibilidad />
                            </section>
                        ) : (
                            <ControlDisponibilidad />
                        )
                    ) : null}
                    {/* En el teléfono «Recibir llamadas» va aquí (en escritorio tiene su botón en el encabezado). */}
                    {cajon && voz?.contesta ? (
                        <section aria-label="Llamadas" className="grid gap-2">
                            <span className="text-xs font-medium text-dimmed">Llamadas</span>
                            <ControlRecibir />
                        </section>
                    ) : null}
                    {varias ? (
                        <div className="grid gap-1.5">
                            <span className="text-xs font-medium text-dimmed">Empresa</span>
                            <SelectorEmpresa />
                        </div>
                    ) : null}
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-dimmed">Tema</span>
                        <SelectorTema />
                    </div>
                </>
            }
            opciones={opciones}
            alAbrirManual={() => router.push("/manual")}
            {...(claveManual ? { alAbrirAyuda: () => router.push(`/manual/${claveManual}`) } : {})}
            alCerrarSesion={cerrarSesion}
            cerrando={cerrando}
            cajon={cajon}
            {...(abierto !== undefined ? { abierto } : {})}
            {...(alCambiar ? { alCambiar } : {})}
        />
    );
}

/**
 * Menú del usuario en la barra superior: su nombre y correo, «Mi perfil», «Cambiar contraseña»,
 * «Configurar verificación en dos pasos» (si no la tiene) y «Cerrar sesión».
 */
export function MenuUsuario({ cerrando, cerrarSesion: cerrar }: Props) {
    const cerrarSesion = useCerrarSesionProtegido(cerrar);
    const { yo } = useSesion();
    return (
        <MenuDesplegable>
            <MenuDesplegableDisparador asChild>
                <Boton variante="fantasma" className="max-w-64 px-2 sm:px-2.5" aria-label={`Tu cuenta: ${yo.usuario.nombre}`} title="Tu cuenta">
                    <UserRound />
                    <span className="hidden min-w-0 truncate md:inline" data-testid="usuario-nombre">
                        {yo.usuario.nombre}
                    </span>
                    <ChevronDown className="text-muted-foreground" />
                </Boton>
            </MenuDesplegableDisparador>
            <MenuDesplegableContenido>{OpcionesCuenta({ cerrando, cerrarSesion })}</MenuDesplegableContenido>
        </MenuDesplegable>
    );
}

/** «soporte» → «Soporte», «integracion_argos» → «Integracion argos». */
export function textoRol(rol: string | undefined): string {
    if (!rol) return "";
    const t = rol.replaceAll("_", " ");
    return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * La cuenta al pie de la barra lateral (nuevo diseño): iniciales, nombre y rol; abre el mismo
 * menú que en la barra superior. Contraída, solo las iniciales.
 */
export function MenuUsuarioLateral({ cerrando, cerrarSesion: cerrar, contraida = false }: Props & { contraida?: boolean }) {
    const cerrarSesion = useCerrarSesionProtegido(cerrar);
    const { yo } = useSesion();
    const rol = textoRol(yo.usuario.roles?.[0]?.rol);
    const disponibilidad = useDisponibilidad();
    if (disponibilidad) return <CuentaConDisponibilidad cerrando={cerrando} cerrarSesion={cerrarSesion} contraida={contraida} rol={rol} />;
    return (
        <MenuDesplegable>
            <MenuDesplegableDisparador asChild>
                <Boton
                    variante="fantasma"
                    className={contraida ? "size-10 justify-center rounded-lg p-0" : "h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left font-normal"}
                    aria-label={`Tu cuenta: ${yo.usuario.nombre}`}
                    title="Tu cuenta"
                >
                    <AvatarUsuario nombre={yo.usuario.nombre} />
                    {contraida ? null : (
                        <span className="grid min-w-0 flex-1">
                            <span className="truncate text-[0.8125rem] font-semibold" data-testid="usuario-nombre">
                                {yo.usuario.nombre}
                            </span>
                            {rol ? <span className="truncate text-xs text-muted-foreground">{rol}</span> : null}
                        </span>
                    )}
                    {contraida ? null : <ChevronDown className="text-muted-foreground" />}
                </Boton>
            </MenuDesplegableDisparador>
            <MenuDesplegableContenido align="start">{OpcionesCuenta({ cerrando, cerrarSesion })}</MenuDesplegableContenido>
        </MenuDesplegable>
    );
}

/**
 * Con la bandeja (fase 1.1): la cuenta al pie de la barra lateral lleva el punto de disponibilidad
 * y abre un panel con Disponible / No disponible arriba, la línea que lo explica y debajo las
 * opciones de siempre.
 */
function CuentaConDisponibilidad({ cerrando, cerrarSesion, contraida, rol }: Props & { contraida: boolean; rol: string }) {
    const { yo } = useSesion();
    const disponible = useEstoyDisponible();
    const d = useDisponibilidad();
    const colas = d ? listaColas(d.colas) : "";
    const [abierto, setAbierto] = useState(false);
    const estado = disponible === null ? "" : disponible ? ", disponible" : ", no disponible";
    return (
        <PanelEmergente
            titulo="Tu cuenta y disponibilidad"
            lado={contraida ? "end" : "top start"}
            abierto={abierto}
            alCambiar={setAbierto}
            className="w-[min(20rem,calc(100vw-1rem))]"
            disparador={
                <Boton
                    variante="fantasma"
                    className={contraida ? "size-10 justify-center rounded-lg p-0" : "h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left font-normal"}
                    aria-label={`Tu cuenta: ${yo.usuario.nombre}${estado}`}
                    title="Tu cuenta"
                >
                    <AvatarDisponible nombre={yo.usuario.nombre} disponible={disponible} />
                    {contraida ? null : (
                        <span className="grid min-w-0 flex-1">
                            <span className="truncate text-[0.8125rem] font-semibold" data-testid="usuario-nombre">
                                {yo.usuario.nombre}
                            </span>
                            {disponible === null ? rol ? <span className="truncate text-xs text-muted-foreground">{rol}</span> : null : <MiEstadoCorto />}
                        </span>
                    )}
                    {contraida ? null : <ChevronDown className="text-muted-foreground" />}
                </Boton>
            }
        >
            <div className="flex min-w-0 items-center gap-3">
                <AvatarDisponible nombre={yo.usuario.nombre} disponible={disponible} tamano="md" />
                <span className="grid min-w-0">
                    <span className="truncate text-sm font-semibold">{yo.usuario.nombre}</span>
                    <span className="truncate text-xs text-muted-foreground">{[rol, colas].filter(Boolean).join(" · ")}</span>
                </span>
            </div>
            <ControlDisponibilidad />
            <div className="-mx-2 border-t border-border pt-1">
                <MenuEnLinea etiqueta="Tu cuenta">{OpcionesCuenta({ cerrando, cerrarSesion, antes: () => setAbierto(false), soloCorreo: true })}</MenuEnLinea>
            </div>
        </PanelEmergente>
    );
}

type Etapa = { tipo: "formulario" } | { tipo: "listo"; texto: string } | { tipo: "bloqueado"; segundos: number };

function DialogoCambiarContrasena({
    alTerminar,
    alCancelar,
    alExpirar,
    volverA,
}: {
    alTerminar: () => void;
    alCancelar: () => void;
    alExpirar: () => void;
    volverA: string;
}) {
    const [etapa, setEtapa] = useState<Etapa>({ tipo: "formulario" });
    return (
        <DialogoContenido
            titulo="Cambiar contraseña"
            descripcion={
                etapa.tipo === "formulario"
                    ? "Escribe tu contraseña actual y la nueva. Cerraremos tus otras sesiones, revocaremos tus tokens de API y quitaremos la entrada directa desde Argos."
                    : undefined
            }
            // Tras el 429 la sesión ya no existe: cerrar el diálogo dejaría un panel muerto.
            cerrable={etapa.tipo !== "bloqueado"}
        >
            {etapa.tipo === "bloqueado" ? (
                <BloqueoContrasena segundos={etapa.segundos} siguiente={volverA} />
            ) : etapa.tipo === "listo" ? (
                <div className="grid gap-4">
                    <div className="flex items-start gap-3" role="status">
                        <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
                        <div className="grid gap-1">
                            <p className="font-medium">Contraseña cambiada</p>
                            <p className="text-sm text-muted-foreground">Desde ahora entra con tu contraseña nueva. {etapa.texto}</p>
                        </div>
                    </div>
                    <Boton onClick={alTerminar} className="justify-self-end">
                        Listo
                    </Boton>
                </div>
            ) : (
                <FormularioContrasena
                    alCambiar={(r) => setEtapa({ tipo: "listo", texto: textoCortesContrasena(r) })}
                    alBloquear={(segundos) => setEtapa({ tipo: "bloqueado", segundos })}
                    alExpirar={alExpirar}
                    acciones={
                        <Boton variante="fantasma" onClick={alCancelar}>
                            Cancelar
                        </Boton>
                    }
                />
            )}
        </DialogoContenido>
    );
}
