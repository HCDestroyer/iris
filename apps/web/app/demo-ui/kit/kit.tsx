"use client";

import {
    AccionMotivoModal,
    Aviso,
    BloqueAjustes,
    Boton,
    ConfirmacionModal,
    InsigniaEstado,
    Interruptor,
    Pasos,
    PestanasSegmentadas,
    ProveedorAvisosEmergentes,
    ResumenPares,
    ResumenPaso,
    SecuenciaAvance,
    Tarjeta,
    avisar,
    type SeccionVerificacion,
} from "@iris/ui";
import { Clock, MessageSquareText, Plug, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { useState } from "react";
import { ErrorApi, errorSinConexion } from "@/lib/api/errores";

const PASOS = [
    { id: "modo", titulo: "Elegir modo" },
    { id: "meta", titulo: "En Meta" },
    { id: "datos", titulo: "Datos" },
    { id: "webhook", titulo: "Webhook" },
    { id: "probar", titulo: "Probar" },
] as const;

type IdPaso = (typeof PASOS)[number]["id"];

const SECCIONES: SeccionVerificacion[] = [
    { id: "legal", titulo: "Datos legales", detalle: "Los pide Meta", estado: "listo", href: "/demo-ui/destino" },
    { id: "meta", titulo: "Conexión con Meta", detalle: "App de Meta propia", estado: "listo", href: "/demo-ui/destino" },
    { id: "numero", titulo: "Número de WhatsApp", detalle: "Sin verificar el código", estado: "falta", href: "/demo-ui/destino" },
    { id: "plantillas", titulo: "Plantillas", detalle: "Ninguna aprobada todavía", estado: "falta", href: "/demo-ui/destino" },
    { id: "horario", titulo: "Horario", detalle: "Sin horario, atiende siempre", estado: "recomendado", href: "/demo-ui/destino" },
    { id: "cola", titulo: "Cola", detalle: "Sin probar con un mensaje", estado: "sin_comprobar", href: "/demo-ui/destino" },
];

type Registro = { n: number; motivo: string; clave: string; resultado: "hecho" | "409" | "sin conexión" };

/** Página de muestra de las piezas de la fase 1 del kit (solo con IRIS_DEMO_UI=1). */
export function DemoKit() {
    const [paso, setPaso] = useState<IdPaso>("datos");
    const [modal, setModal] = useState<"sincronizar" | "eliminar" | "revocar" | null>(null);
    const [falla, setFalla] = useState<"ninguna" | "409" | "red">("ninguna");
    const [registros, setRegistros] = useState<Registro[]>([]);
    const [sinLeer, setSinLeer] = useState(false);
    const [pestana, setPestana] = useState("ajustes");
    const indice = PASOS.findIndex((p) => p.id === paso);

    return (
        <main className="mx-auto grid max-w-5xl gap-5 px-4 pt-6 pb-[calc(var(--iris-barra-accion)+1.5rem)] lg:pb-10">
            <h1 className="text-2xl font-semibold tracking-[-0.02em]">Kit de Iris · fase 1</h1>

            {/* 1. Pasos + ResumenPaso */}
            <Tarjeta className="grid gap-5 p-5">
                <h2 className="text-base font-semibold">Agregar número</h2>
                <Pasos etiqueta="Pasos para agregar el número" pasos={PASOS} actual={paso} alElegir={setPaso} />
                <p className="text-sm text-muted-foreground">Contenido del paso «{PASOS[indice]?.titulo}».</p>
                <ResumenPaso resumen={["API de Meta", "+502 5555 0101", "Soporte"]}>
                    <Boton variante="contorno" disabled={indice === 0} onClick={() => setPaso(PASOS[Math.max(0, indice - 1)]?.id ?? "modo")}>
                        Anterior
                    </Boton>
                    <Boton onClick={() => setPaso(PASOS[Math.min(PASOS.length - 1, indice + 1)]?.id ?? "probar")}>Siguiente</Boton>
                </ResumenPaso>
            </Tarjeta>

            {/* 2. SecuenciaAvance / ListaVerificacion */}
            <SecuenciaAvance
                titulo="Lista para atender por WhatsApp"
                secciones={sinLeer ? [...SECCIONES, { id: "limites", titulo: "Límites", estado: "no_leido" }] : SECCIONES}
                alReintentar={() => setSinLeer(false)}
            />
            <SecuenciaAvance titulo="Argos listo" error={{ detalle: "La API de Iris no respondió." }} alReintentar={() => avisar({ titulo: "Reintentando…" })} />

            {/* 5. BloqueAjustes + pestañas de un solo estilo + 3. y 4. confirmaciones */}
            <Tarjeta className="grid gap-4 p-5">
                <PestanasSegmentadas
                    etiqueta="Partes del ajuste"
                    seleccionada={pestana}
                    alCambiar={setPestana}
                    pestanas={[
                        { id: "ajustes", etiqueta: "Ajustes", icono: Settings2 },
                        { id: "historial", etiqueta: "Historial", icono: Clock, contador: 4 },
                    ]}
                />
                <div>
                    <BloqueAjustes titulo="Conexión con Argos" icono={Plug} descripcion="Iris lee clientes y servicios de Argos." accion={<Boton variante="enlace">Probar</Boton>}>
                        <ResumenPares
                            etiqueta="Estado de la conexión"
                            pares={[
                                { etiqueta: "Clientes", valor: "1 240" },
                                { etiqueta: "Última sincronización", valor: "hoy, 08:14" },
                            ]}
                        />
                        <div className="flex flex-wrap gap-2">
                            <Boton variante="contorno" onClick={() => setModal("sincronizar")}>
                                <RefreshCw aria-hidden />
                                Sincronizar con Argos
                            </Boton>
                        </div>
                    </BloqueAjustes>
                    <BloqueAjustes titulo="Mensajes" icono={MessageSquareText} descripcion="Respuestas del asistente.">
                        <Interruptor etiqueta="Responder fuera de horario" defaultChecked />
                    </BloqueAjustes>
                    <BloqueAjustes titulo="Falta conectar la IA" tono="aviso" descripcion="Sin la conexión, el asistente no sugiere respuestas." />
                    <BloqueAjustes titulo="Cuidado" icono={Trash2}>
                        <div className="flex flex-wrap gap-2">
                            <Boton variante="contorno" onClick={() => setModal("revocar")}>
                                Revocar token
                            </Boton>
                            <Boton variante="contorno" onClick={() => setModal("eliminar")}>
                                Eliminar conector
                            </Boton>
                            <Interruptor etiqueta="Fallar una vez con 409" checked={falla === "409"} onChange={(e) => setFalla(e.target.checked ? "409" : "ninguna")} />
                            <Interruptor etiqueta="Fallar una vez sin conexión" checked={falla === "red"} onChange={(e) => setFalla(e.target.checked ? "red" : "ninguna")} />
                        </div>
                        {registros.length > 0 ? (
                            <ul aria-label="Intentos" className="grid gap-1 text-sm">
                                {registros.map((r) => (
                                    <li key={r.n} data-clave={r.clave} data-resultado={r.resultado}>
                                        {r.resultado} · {r.motivo}
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </BloqueAjustes>
                </div>
            </Tarjeta>

            {/* 6. Estilo: avisos, estados y botones */}
            <Tarjeta className="grid gap-4 p-5">
                <h2 className="text-base font-semibold">Avisos, estados y botones</h2>
                <div className="grid gap-2">
                    <Aviso tono="success" titulo="Número conectado">Ya recibe mensajes.</Aviso>
                    <Aviso tono="warning" titulo="El token vence en 3 días" />
                    <Aviso tono="error" titulo="No se pudo leer la centralita" accion={<Boton variante="contorno" tamano="sm">Reintentar</Boton>} />
                    <Aviso tono="info" titulo="Hay una versión nueva de Iris" />
                    <Aviso tono="neutral" titulo="Sin comprobar todavía" />
                </div>
                <div className="flex flex-wrap gap-2" aria-label="Estados">
                    <InsigniaEstado tono="success" texto="Listo" />
                    <InsigniaEstado tono="warning" texto="Falta" />
                    <InsigniaEstado tono="error" texto="Caída" />
                    <InsigniaEstado tono="info" texto="Recomendado" />
                    <InsigniaEstado tono="neutral" texto="Sin comprobar" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Boton>Guardar 3 cambios</Boton>
                    <Boton variante="contorno">Descartar</Boton>
                    <Boton variante="fantasma">Más</Boton>
                    <Boton variante="enlace">Ver todo</Boton>
                    <Boton variante="peligro">Eliminar</Boton>
                    <Boton variante="contornoPeligro">Colgar</Boton>
                </div>
            </Tarjeta>

            <ConfirmacionModal
                open={modal === "sincronizar"}
                onOpenChange={(a) => setModal(a ? "sincronizar" : null)}
                titulo="¿Sincronizar con Argos?"
                icono={RefreshCw}
                resumen={[
                    { etiqueta: "Clientes", valor: "1 240" },
                    { etiqueta: "Servicios", valor: "1 302" },
                ]}
                efecto="Iris vuelve a leer los datos de Argos; tarda unos minutos."
                confirmar="Sincronizar 1 240 clientes"
                ejecutar={async () => {
                    await new Promise((r) => setTimeout(r, 150));
                    avisar({ titulo: "Sincronización pedida" });
                }}
            />
            <ConfirmacionModal
                open={modal === "eliminar"}
                onOpenChange={(a) => setModal(a ? "eliminar" : null)}
                titulo="¿Eliminar el conector «Argos central»?"
                peligro
                resumen={[{ etiqueta: "Tokens", valor: "2" }]}
                efecto="Se borra el conector y sus tokens. No se puede deshacer."
                escribir="ELIMINAR"
                confirmar="Eliminar conector"
                ejecutar={() => void avisar({ titulo: "Conector eliminado" })}
            />
            <AccionMotivoModal
                open={modal === "revocar"}
                onOpenChange={(a) => setModal(a ? "revocar" : null)}
                titulo="¿Revocar el token «Horus lab»?"
                resumen={[{ etiqueta: "Último uso", valor: "hace 2 días" }]}
                efecto="Las llamadas con este token dejan de funcionar."
                confirmar="Revocar token"
                placeholder="Por qué se revoca"
                ejecutar={async (motivo, clave) => {
                    await new Promise((r) => setTimeout(r, 100));
                    const anotar = (resultado: Registro["resultado"]) => setRegistros((r) => [...r, { n: r.length + 1, motivo, clave, resultado }]);
                    if (falla === "409") {
                        setFalla("ninguna");
                        anotar("409");
                        throw new ErrorApi({ estado: 409, codigo: "version", titulo: "Conflicto interno XYZ", detalle: "El token cambió mientras tanto." });
                    }
                    if (falla === "red") {
                        setFalla("ninguna");
                        anotar("sin conexión");
                        throw errorSinConexion(new TypeError("Failed to fetch"));
                    }
                    anotar("hecho");
                    avisar({ titulo: "Token revocado" });
                }}
            />
            <ProveedorAvisosEmergentes />
        </main>
    );
}
