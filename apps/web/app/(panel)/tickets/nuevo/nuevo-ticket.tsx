"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { avisar, Aviso, Campo, CampoArea, CampoSelector, Cargando, FormularioPagina, liberarProteccion, SeccionFormulario } from "@iris/ui";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";
import { ErrorAlta, errorEnCliente } from "@/componentes/clientes/error-alta";
import { CambiarEnDirectorio, ErrorDirectorio, ExternoElegido, useEspera } from "@/componentes/clientes/directorio";
import { SelectorCliente, type SeleccionCliente } from "@/componentes/clientes/selector-cliente";
import { useFichaExterna } from "@/componentes/directorio/proveedor";
import { useCategorias } from "@/componentes/tickets/catalogos";
import { api, resolver } from "@/lib/api/cliente";
import { ErrorApi } from "@/lib/api/errores";
import { useClaveIdempotencia } from "@/lib/idempotencia";
import { vincularTicketCentralita } from "@/lib/centralita/api";
import { anotarEnlace, claveExterno, enlaceDeOtraEmpresa, errorExterno, pedidoDeParametros, refDeFicha, textoEspera, type PedidoExterno } from "@/lib/directorio/directorio";
import { useEmpresaPantalla } from "@/lib/empresa-pantalla";
import { erroresACampos } from "@/lib/formularios";
import { useSesion } from "@/lib/sesion";
import { entradaCrearTicket, esquemaCrearTicket, type DatosCrearTicket, type EntradaFormCrear } from "@/lib/tickets/esquemas";
import { ORDEN_PRIORIDADES, PRIORIDADES } from "@/lib/tickets/presentacion";

const sinSuscripcion = () => () => undefined;
/** `?llamada=<uuid>`: la llamada de la centralita desde la que se crea el ticket. */
function llamadaDeLaUrl(): string | null {
    const id = new URLSearchParams(window.location.search).get("llamada");
    return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/** La empresa activa cambió con el formulario abierto: el ticket iría a la otra. No se manda. */
const cambioDeEmpresa = () => new ErrorApi({ estado: 0, codigo: "empresa_cambio", titulo: "Cambiaste de empresa", detalle: "Vuelve a buscar al cliente y crea el ticket en la empresa que ves arriba." });

const VACIO: EntradaFormCrear = {
    asunto: "",
    categoriaId: "",
    prioridad: "media",
    descripcion: "",
    contacto: { nombre: "", telefono: "", correo: "" },
};

/**
 * «Nuevo ticket» en pantalla propia (`/tickets/nuevo`, permiso `tickets.crear`): asunto,
 * categoría, prioridad, descripción y cliente de Argos o contacto. Al crear, aviso y ficha.
 * Desde el Directorio (`?servidorUid&empresaId&clienteId&servicioId`), con ese cliente ya puesto.
 */
export function NuevoTicket() {
    const pedido = pedidoDeParametros(useSearchParams());
    return <FormularioTicket key={pedido?.tipo === "cliente" ? claveExterno(pedido.ref) : (pedido?.tipo ?? "propio")} pedido={pedido} />;
}

function FormularioTicket({ pedido }: { pedido: PedidoExterno | null }) {
    const { yo, puede } = useSesion();
    const router = useRouter();
    const categorias = useCategorias();
    const listaCategorias = categorias.estado === "listo" ? categorias.datos.filter((c) => c.activa) : [];
    const [seleccion, setSeleccion] = useState<SeleccionCliente | null>(null);
    const cliente = seleccion?.cliente ?? null;
    // Cliente de otro servidor Argos (solo atención): aparte del propio, nunca como `clienteId`.
    // La URL trae solo ids: los datos salen de su ficha y al crear vuelve a decidir la API.
    const ref = pedido?.tipo === "cliente" ? pedido.ref : null;
    const lectura = useFichaExterna(ref);
    const ficha = ref && lectura.lectura.tipo === "listo" ? lectura.lectura.ficha : null;
    const servicioPedido = pedido?.tipo === "cliente" ? pedido.servicioId : null;
    const servicioExterno = ficha?.servicios?.find((s) => s.id === servicioPedido) ?? null;
    const externo = ficha ? { ficha, servicio: servicioExterno } : null;
    const empresa = useEmpresaPantalla();
    const empresaId = yo.empresaActiva?.id ?? null;
    const deOtraEmpresa = ref !== null && enlaceDeOtraEmpresa(ref, empresaId);
    useEffect(() => {
        if (!ref) return;
        if (deOtraEmpresa) router.replace("/directorio");
        else anotarEnlace(ref, empresaId);
        // El cliente y la empresa no cambian con la pantalla montada (`key` y panel por empresa).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // 429 al leer la ficha en su servidor: no se insiste hasta que pase (con un cliente propio no cuenta).
    const { segundos, esperar } = useEspera();
    const espera = externo ? segundos : 0;
    const [apagado, setApagado] = useState(false);
    // Búsqueda sin elegir o «Cambiar cliente» abierto: no se manda ni el anterior ni ninguno.
    const [clienteAMedias, setClienteAMedias] = useState<string | null>(null);
    const [errorGeneral, setErrorGeneral] = useState<unknown>(null);
    // La misma clave al reintentar sin respuesta (otra solo si la API contestó).
    // Otro cliente externo es otro intento: con la clave de antes la API respondería por el anterior.
    const clave = useClaveIdempotencia(externo ? `${claveExterno(refDeFicha(externo.ficha))}:${externo.servicio?.id ?? ""}` : null);
    const form = useForm<EntradaFormCrear, unknown, DatosCrearTicket>({ resolver: zodResolver(esquemaCrearTicket), defaultValues: VACIO });
    const errores = form.formState.errors;
    const buscarCliente = puede(["clientes.ver"]);
    // Desde el aviso de una llamada de la centralita (E4a): `?llamada=<id>&telefono=`. Al crear, la
    // llamada se agrega al ticket (a elección de la persona: nunca automático).
    const llamada = useSyncExternalStore(sinSuscripcion, llamadaDeLaUrl, () => null);
    useEffect(() => {
        const q = new URLSearchParams(window.location.search);
        const tel = q.get("telefono");
        if (tel && /^\+[0-9]{8,15}$/.test(tel) && !form.getValues("contacto.telefono")) form.setValue("contacto.telefono", tel);
    }, [form]);

    async function crear(datos: DatosCrearTicket) {
        if (clienteAMedias || espera > 0 || (pedido && !externo)) return;
        setErrorGeneral(null);
        if (!empresa.vigente()) {
            setSeleccion(null);
            setErrorGeneral(cambioDeEmpresa());
            return;
        }
        try {
            const cuerpo = entradaCrearTicket(
                {
                    ...datos,
                    ...(cliente ? { clienteId: cliente.id } : {}),
                    ...(seleccion?.servicio ? { servicioId: seleccion.servicio.id } : {}),
                },
                externo ? { ...refDeFicha(externo.ficha), ...(externo.servicio ? { servicioId: externo.servicio.id } : {}) } : undefined,
            );
            if (cliente) {
                delete cuerpo.contacto;
            }
            const ticket = await resolver(api().POST("/api/v1/tickets", { body: cuerpo, headers: empresa.cabeceras, params: { header: { "Idempotency-Key": clave.actual() } } }));
            avisar({ titulo: `Ticket ${ticket.numero} creado` });
            if (llamada) {
                try {
                    await vincularTicketCentralita(llamada, ticket.id);
                } catch {
                    avisar({ tono: "warning", titulo: "El ticket se creó, pero la llamada no se pudo agregar", descripcion: "Agrégala desde el aviso o la ficha del cliente." });
                }
            }
            await liberarProteccion();
            router.replace(`/tickets/${ticket.id}`);
        } catch (error) {
            clave.trasError(error);
            const pausa = externo ? errorExterno(error).espera : null;
            if (pausa) esperar(pausa);
            const campos = ["asunto", "categoriaId", "prioridad", "descripcion", "contacto.nombre", "contacto.telefono", "contacto.correo"] as const;
            if (!erroresACampos(error, campos, form.setError)) {
                setErrorGeneral(error);
            }
        }
    }

    const faltaCliente = clienteAMedias ?? (pedido && !externo ? (ref && lectura.lectura.tipo === "leyendo" ? "Leyendo la ficha del cliente." : "Falta el cliente: elígelo en el Directorio.") : null);

    return (
        <FormularioPagina
            titulo="Nuevo ticket"
            descripcion="Alta rápida: lo demás se completa en el detalle."
            alEnviar={(e) => void form.handleSubmit(crear)(e)}
            navegar={router.push}
            volverA={pedido ? "/directorio" : "/tickets"}
            sucio={form.formState.isDirty || seleccion !== null}
            barra={{
                textoGuardar: "Crear ticket",
                textoEnviando: "Creando…",
                enviando: form.formState.isSubmitting,
                faltan: faltaCliente ? ["el cliente"] : espera > 0 ? ["esperar"] : [],
                ...(faltaCliente ? { motivo: faltaCliente } : espera > 0 ? { motivo: `Podrás crear el ticket en ${textoEspera(espera)}.` } : {}),
            }}
            error={errorGeneral ? <ErrorAlta error={errorGeneral} que="el ticket" externo={externo !== null} espera={espera} /> : null}
        >
            {llamada ? (
                <Aviso tono="info" titulo="Desde una llamada de la centralita" data-slot="ticket-desde-llamada">
                    Al crear el ticket, la llamada queda agregada a él.
                </Aviso>
            ) : null}
            <SeccionFormulario titulo="1. El problema">
                <Campo etiqueta="Asunto" autoFocus maxLength={200} error={errores.asunto?.message} {...form.register("asunto")} />
                <div className="grid gap-4 sm:grid-cols-2">
                    <CampoSelector etiqueta="Categoría" error={errores.categoriaId?.message} {...form.register("categoriaId")}>
                        <option value="">Sin categoría</option>
                        {listaCategorias.map((c) => (
                            <option key={c.id} value={c.id}>
                                {c.nombre}
                            </option>
                        ))}
                    </CampoSelector>
                    <CampoSelector etiqueta="Prioridad" error={errores.prioridad?.message} {...form.register("prioridad")}>
                        {[...ORDEN_PRIORIDADES].reverse().map((p) => (
                            <option key={p} value={p}>
                                {PRIORIDADES[p].texto}
                            </option>
                        ))}
                    </CampoSelector>
                </div>
                <CampoArea etiqueta="Descripción" rows={4} maxLength={20000} ayuda="Primer mensaje público del ticket." error={errores.descripcion?.message} {...form.register("descripcion")} />
            </SeccionFormulario>
            <SeccionFormulario titulo="2. Cliente">
                {pedido ? (
                    externo ? (
                        <>
                            <ExternoElegido ficha={externo.ficha} servicio={externo.servicio} error={errorGeneral && errorExterno(errorGeneral).enCliente ? "No se puede abrir el ticket con este cliente: elige otro." : undefined} />
                            {servicioPedido !== null && !externo.servicio ? (
                                <Aviso tono="warning" titulo="Ese servicio no está en su ficha">
                                    El ticket se crea sin servicio. Si hace falta, vuelve al Directorio y elige otro.
                                </Aviso>
                            ) : null}
                        </>
                    ) : ref && lectura.lectura.tipo === "leyendo" ? (
                        <Cargando texto="Leyendo la ficha del cliente…" visible />
                    ) : (
                        <div className="grid gap-3">
                            {lectura.lectura.tipo === "error" ? (
                                <ErrorDirectorio error={lectura.lectura.error} titulo="No se pudo leer la ficha del cliente" espera={lectura.espera} reintentar={lectura.reintentar} />
                            ) : (
                                <Aviso tono="warning" titulo="El enlace no dice bien de qué cliente es">
                                    Búscalo otra vez en el Directorio.
                                </Aviso>
                            )}
                            <CambiarEnDirectorio texto="Volver al Directorio" />
                        </div>
                    )
                ) : buscarCliente ? (
                    <SelectorCliente
                        etiqueta="Cliente en Argos"
                        valor={seleccion}
                        alCambiar={(v) => {
                            setSeleccion(v);
                            setErrorGeneral(null);
                        }}
                        alConectorApagado={setApagado}
                        alBuscarSinElegir={setClienteAMedias}
                        error={errorEnCliente(errorGeneral)}
                        ayuda={cliente ? undefined : "Opcional: si no es cliente, captura el contacto abajo."}
                    />
                ) : null}
                {cliente || pedido ? null : (
                    <fieldset className="grid gap-3 border-t border-separador pt-4">
                        <legend className="px-1 text-sm font-medium">{apagado || !buscarCliente ? "Datos de contacto" : "Contacto (si no es cliente de Argos)"}</legend>
                        <Campo etiqueta="Nombre" maxLength={120} autoComplete="off" error={errores.contacto?.nombre?.message} {...form.register("contacto.nombre")} />
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Campo etiqueta="Teléfono" type="tel" maxLength={40} autoComplete="off" error={errores.contacto?.telefono?.message} {...form.register("contacto.telefono")} />
                            <Campo etiqueta="Correo" type="email" maxLength={254} autoComplete="off" error={errores.contacto?.correo?.message} {...form.register("contacto.correo")} />
                        </div>
                    </fieldset>
                )}
            </SeccionFormulario>
        </FormularioPagina>
    );
}
