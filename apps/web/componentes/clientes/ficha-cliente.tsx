"use client";

import {
    Tarjeta,
    TarjetaContenido,
    TarjetaEncabezado,
    TarjetaTitulo,
} from "@iris/ui";
import { enlaceArgosCliente, type EnlacesExternos } from "@/lib/enlaces";
import { esExterno, type Refresco } from "@/lib/directorio/directorio";
import type { Ticket } from "@/lib/tickets/sla";
import { FichaExterna, FichaExternaSinCopia } from "./ficha-externa";
import {
    Contacto,
    DatosClienteServicioConPermiso,
} from "./datos-cliente-servicio";
import { LlamadasDelCliente } from "./llamadas-centralita";

export {
    Contacto,
    DatosClienteServicio as FichaArgos,
    type ContactoCapturado,
} from "./datos-cliente-servicio";

/** Cliente del ticket: «Datos del cliente / servicio» si hay `clienteId`; el de otro servidor Argos, aparte (solo atención); si no, el contacto capturado. */
export function FichaCliente({
    ticket,
    enlaces,
    alRefrescarExterno,
}: {
    ticket: Ticket;
    enlaces: EnlacesExternos | null;
    /** Se releyó el cliente de otro servidor: el ticket que devolvió la API. */
    alRefrescarExterno: (ticket: Ticket, resultado: Refresco["resultado"]) => void;
}) {
    if (esExterno(ticket)) {
        return ticket.clienteExterno ? <FichaExterna ticket={ticket} externo={ticket.clienteExterno} alRefrescar={alRefrescarExterno} /> : <FichaExternaSinCopia ticket={ticket} />;
    }
    if (ticket.clienteId !== null) {
        return (
            <>
                <DatosClienteServicioConPermiso
                    clienteId={ticket.clienteId}
                    servicioId={ticket.servicioId}
                    copia={ticket.datosArgos ?? null}
                    contacto={ticket.contacto}
                    origen="ticket"
                    ticketId={ticket.id}
                    verArgos={enlaceArgosCliente(enlaces, ticket.clienteId)}
                />
                <LlamadasDelCliente clienteId={ticket.clienteId} />
            </>
        );
    }
    return (
        <Tarjeta>
            <TarjetaEncabezado>
                <TarjetaTitulo>Contacto</TarjetaTitulo>
            </TarjetaEncabezado>
            <TarjetaContenido>
                <Contacto
                    contacto={ticket.contacto}
                    vacio="Sin datos de contacto."
                />
            </TarjetaContenido>
        </Tarjeta>
    );
}
