package mensajeria

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte"
)

// Acciones desde la conversación (contratos/conversaciones.md §6): reutilizan el caso de uso del
// módulo dueño en la misma transacción (un savepoint), y dejan un vínculo y un mensaje de sistema.

func noDisponible(que string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusServiceUnavailable, "servicio_no_disponible", "No disponible", que+" no está disponible en este servicio")
}

// vincular deja el vínculo, el mensaje de sistema y el evento de la conversación.
func (m *Modulo) vincular(ctx context.Context, t *auditoria.Tx, c *mensajeriabd.MensajeriaConversacion, a alcanceConv, tipo, id, referencia, evento string) error {
	q := mensajeriabd.New(t)
	// El asistente de IA no es un usuario: el vínculo queda sin creador y el mensaje de sistema lo nombra.
	actor := a.usuarioPtr()
	nombre := nombrePtr(NombreAsistenteIA)
	if actor != nil {
		nombre = actorNombre(ctx, q, *actor)
	}
	if err := q.InsertarVinculo(ctx, mensajeriabd.InsertarVinculoParams{ConversacionID: c.ID, Tipo: tipo, EntidadID: id, Referencia: referencia, CreadoPor: actor}); err != nil {
		return err
	}
	if err := m.sistema(ctx, t, c, EventoSistema{Tipo: evento, ActorNombre: nombre, Referencia: &referencia, EntidadID: &id}); err != nil {
		return err
	}
	return t.Emitir("conversacion.vinculo_creado", map[string]any{"conversacion_id": c.ID, "empresa_id": c.EmpresaID, "tipo": tipo,
		"entidad_id": id, "referencia": referencia, "actor_id": actor})
}

// accionConAsegurar: verifica que ve la conversación, asegura la instantánea del cliente de la
// conversación fuera de transacción y corre la acción final.
func (m *Modulo) asegurarCliente(ctx context.Context, previo *auditoria.Caso[EntradaConversacion, convLeida], id int64, servicio *int64) (convLeida, error) {
	l, err := previo.Ejecutar(ctx, EntradaConversacion{ID: id})
	if err != nil {
		return l, err
	}
	if m.cfg.Argos != nil && l.conv.ClienteID != nil {
		if servicio == nil {
			servicio = l.conv.ServicioID
		}
		cliente := *l.conv.ClienteID
		if servicio != nil {
			// Un servicio a cargo de quien escribe (§3.8) es de otro cliente: se asegura ese.
			if bd := nucleo.BDDe(ctx); bd != nil {
				if s, err := mensajeriabd.New(bd).ServicioInstantaneaPorID(ctx, *servicio); err == nil && s.ClienteID != cliente {
					if rol, err := m.rolDeConversacion(ctx, mensajeriabd.New(bd), l.conv); err == nil {
						for _, k := range rol.ACargo {
							if k.ClienteID == s.ClienteID {
								cliente = s.ClienteID
							}
						}
					}
				}
			}
		}
		if err := m.cfg.Argos.AsegurarInstantanea(ctx, cliente, servicio); err != nil {
			return l, err
		}
	}
	return l, nil
}

// Ticket ------------------------------------------------------------------------------------------

// EntradaTicketConv es POST /conversaciones/{id}/crear-ticket.
type EntradaTicketConv struct {
	ID          int64  `json:"-"`
	Asunto      string `json:"asunto" minLength:"3" maxLength:"200"`
	Descripcion string `json:"descripcion,omitempty" maxLength:"20000" doc:"Primer mensaje público del ticket"`
	CategoriaID *int64 `json:"categoriaId,omitempty" minimum:"1"`
	Prioridad   string `json:"prioridad,omitempty" enum:"baja,media,alta,critica"`
	ServicioID  *int64 `json:"servicioId,omitempty" minimum:"1" doc:"Por defecto, el de la conversación"`
	ZonaID      *int64 `json:"zonaId,omitempty" minimum:"1"`
	Clave       string `json:"-"`
}

// MarshalJSON: sin la descripción (puede tener datos del cliente).
func (e EntradaTicketConv) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"id": e.ID, "asunto": e.Asunto, "categoria_id": e.CategoriaID, "prioridad": e.Prioridad,
		"servicio_id": e.ServicioID, "zona_id": e.ZonaID, "largo_descripcion": len([]rune(e.Descripcion))})
}

// VinculoCreado es la respuesta de las acciones: lo creado y la conversación al día.
type VinculoCreado struct {
	Vinculo      VinculoConversacion        `json:"vinculo"`
	Conversacion ConversacionClienteDetalle `json:"conversacion"`
}

// CrearTicketConv crea un ticket ligado a la conversación.
type CrearTicketConv struct {
	m      *Modulo
	previo *auditoria.Caso[EntradaConversacion, convLeida]
	final  *auditoria.Caso[EntradaTicketConv, VinculoCreado]
}

func nuevoCrearTicketConv(m *Modulo) *CrearTicketConv {
	k := &CrearTicketConv{m: m, previo: nuevoLeerConvPara("conversaciones.crear_ticket", nucleo.PermTicketsCrear)}
	k.final = auditoria.Nuevo(auditoria.Caso[EntradaTicketConv, VinculoCreado]{
		Accion: "conversaciones.crear_ticket", Permiso: nucleo.PermTicketsCrear,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaTicketConv) (VinculoCreado, error) {
			var v VinculoConversacion
			d, err := m.accionConvDe(ctx, t, "conversaciones.crear_ticket", in.ID, 0, func(a alcanceConv, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
				if m.cfg.Soporte == nil {
					return noDisponible("Crear tickets")
				}
				e := soporte.EntradaCrearTicket{ClienteID: c.ClienteID, ServicioID: c.ServicioID, ZonaID: in.ZonaID, CategoriaID: in.CategoriaID,
					Prioridad: in.Prioridad, Asunto: in.Asunto, Descripcion: in.Descripcion, ClaveIdempotencia: in.Clave}
				if in.ServicioID != nil {
					e.ServicioID = in.ServicioID
				}
				if c.ClienteID != nil {
					// Un contacto reporta solo con «reportar» y sobre un servicio suyo (o a su cargo:
					// el ticket es del dueño del servicio), §3.5 y §3.8.
					acc, err := m.accesoAServicio(ctx, q, *c, e.ServicioID, PermisoContactoReportar)
					if err != nil {
						return err
					}
					e.ClienteID = &acc.ClienteID
					if acc.ServicioID != nil {
						e.ServicioID = acc.ServicioID
					}
				}
				if c.ClienteID == nil {
					nombre := c.Numero
					if c.PerfilNombre != nil {
						nombre = *c.PerfilNombre
					}
					e.Contacto = &soporte.EntradaContacto{Nombre: &nombre, Telefono: &c.Numero}
				}
				tk, err := m.cfg.Soporte.CrearTicket.Caso.Ejecutar(ctx, e)
				if err != nil {
					return err
				}
				v = VinculoConversacion{Tipo: "ticket", ID: strconv.FormatInt(tk.ID, 10), Referencia: tk.Numero, CreadoEn: m.ahora()}
				return m.vincular(ctx, t, c, a, "ticket", v.ID, tk.Numero, "ticket_creado")
			})
			return VinculoCreado{Vinculo: v, Conversacion: d}, err
		},
	})
	return k
}

// Ejecutar crea el ticket.
func (k *CrearTicketConv) Ejecutar(ctx context.Context, in EntradaTicketConv) (VinculoCreado, error) {
	if _, err := k.m.asegurarCliente(ctx, k.previo, in.ID, in.ServicioID); err != nil {
		return VinculoCreado{}, err
	}
	return k.final.Ejecutar(ctx, in)
}

// Orden ----------------------------------------------------------------------------------------------

// EntradaOrdenConv es POST /conversaciones/{id}/crear-orden.
type EntradaOrdenConv struct {
	ID          int64   `json:"-"`
	Tipo        string  `json:"tipo" enum:"instalacion,visita,retiro,cambio_equipo,mantenimiento"`
	Descripcion string  `json:"descripcion,omitempty" maxLength:"4000"`
	TicketID    *int64  `json:"ticketId,omitempty" minimum:"1" doc:"Ticket de origen (p. ej. el creado desde la conversación)"`
	ServicioID  *int64  `json:"servicioId,omitempty" minimum:"1" doc:"Por defecto, el de la conversación"`
	Direccion   *string `json:"direccion,omitempty" maxLength:"300" doc:"Obligatoria si no sale de la instantánea de Argos"`
	ZonaID      *int64  `json:"zonaId,omitempty" minimum:"1"`
	CuadrillaID *int64  `json:"cuadrillaId,omitempty" minimum:"1"`
	Clave       string  `json:"-"`
	// visita: los topes del asistente al agendar (§17.10), que se comprueban dentro de la transacción.
	visita *topesVisita
}

// CrearOrdenConv crea una orden ligada a la conversación.
type CrearOrdenConv struct {
	m      *Modulo
	previo *auditoria.Caso[EntradaConversacion, convLeida]
	final  *auditoria.Caso[EntradaOrdenConv, VinculoCreado]
}

func nuevoCrearOrdenConv(m *Modulo) *CrearOrdenConv {
	k := &CrearOrdenConv{m: m, previo: nuevoLeerConvPara("conversaciones.crear_orden", nucleo.PermOrdenesCrear)}
	k.final = auditoria.Nuevo(auditoria.Caso[EntradaOrdenConv, VinculoCreado]{
		Accion: "conversaciones.crear_orden", Permiso: nucleo.PermOrdenesCrear,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaOrdenConv) (VinculoCreado, error) {
			if in.TicketID != nil {
				if err := soporte.OcultarOrdenDeExterno(ctx, t, *in.TicketID); err != nil {
					return VinculoCreado{}, err
				}
			}
			var v VinculoConversacion
			d, err := m.accionConvDe(ctx, t, "conversaciones.crear_orden", in.ID, 0, func(a alcanceConv, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
				// Quién la pide (§3.5): el titular, o un contacto con «reportar» sobre un servicio suyo
				// (o a su cargo: la orden es del dueño del servicio, §3.8).
				var acc *accesoServicio
				if c.ClienteID != nil {
					servicio := in.ServicioID
					var ticketCliente, ticketServicio *int64
					if in.TicketID != nil {
						// Con ticket, el permiso se comprueba sobre el servicio del ticket, que debe ser de la
						// empresa y del cliente de la conversación (o de uno a su cargo, §3.8).
						rol, err := m.rolDeConversacion(ctx, q, *c)
						if err != nil {
							return err
						}
						clientes := []int64{*c.ClienteID}
						for _, k := range rol.ACargo {
							clientes = append(clientes, k.ClienteID)
						}
						tk, err := q.TicketParaOrden(ctx, mensajeriabd.TicketParaOrdenParams{ID: *in.TicketID, Empresa: empresaDeConv(*c), Clientes: clientes})
						if errors.Is(err, pgx.ErrNoRows) {
							return reglaConv("ticket_ajeno", "El ticket no es del cliente de la conversación")
						}
						if err != nil {
							return err
						}
						if tk.ClienteExterno {
							return soporte.TicketSoloAtencion()
						}
						ticketCliente, ticketServicio = tk.ClienteID, tk.ServicioID
						if servicio == nil {
							servicio = tk.ServicioID
						}
					}
					x, err := m.accesoAServicio(ctx, q, *c, servicio, PermisoContactoReportar)
					if err != nil {
						return err
					}
					// Un contacto no usa el ticket de otro cliente, uno sin cliente ni uno de un servicio que no
					// cubre (el servicio del ticket también tiene que ser suyo).
					if in.TicketID != nil && x.Contacto != argos.ContactoTitular {
						if ticketCliente == nil || *ticketCliente != x.ClienteID || ticketServicio == nil {
							return reglaConv("ticket_ajeno", "El ticket no es del servicio de quien escribe")
						}
						if _, err := m.accesoAServicio(ctx, q, *c, ticketServicio, PermisoContactoReportar); err != nil {
							return reglaConv("ticket_ajeno", "El ticket no es del servicio de quien escribe")
						}
					}
					acc = &x
				}
				if m.cfg.Campo == nil {
					return noDisponible("Crear órdenes")
				}
				e := campo.EntradaCrearOrden{Tipo: in.Tipo, TicketID: in.TicketID, Descripcion: in.Descripcion, Direccion: in.Direccion,
					ZonaID: in.ZonaID, CuadrillaID: in.CuadrillaID, ClaveIdempotencia: in.Clave}
				if a.asistente {
					// El asistente SIEMPRE manda el cliente de la conversación y el servicio pedido, también
					// con ticket: campo rechaza la orden si el ticket es de otro cliente o de otro servicio
					// (nunca hereda en silencio los del ticket).
					if c.ClienteID == nil || in.ServicioID == nil {
						return reglaConv("sin_cliente", "La visita exige el cliente de la conversación y su servicio")
					}
					e.ClienteID, e.ServicioID = c.ClienteID, in.ServicioID
					if err := m.topesDeVisita(ctx, t, c, in); err != nil {
						return err
					}
				}
				if in.TicketID == nil {
					e.ClienteID, e.ServicioID = c.ClienteID, c.ServicioID
					if in.ServicioID != nil {
						e.ServicioID = in.ServicioID
					}
					nombre := c.Numero
					if c.PerfilNombre != nil {
						nombre = *c.PerfilNombre
					}
					e.Contacto = &campo.EntradaContactoOrden{Nombre: &nombre, Telefono: &c.Numero}
				}
				if acc != nil && e.ClienteID != nil {
					e.ClienteID = &acc.ClienteID
					if acc.ServicioID != nil {
						e.ServicioID = acc.ServicioID
					}
				}
				o, err := m.cfg.Campo.CrearOrden.Caso.Ejecutar(ctx, e)
				if err != nil {
					return err
				}
				v = VinculoConversacion{Tipo: "orden", ID: strconv.FormatInt(o.ID, 10), Referencia: o.Numero, CreadoEn: m.ahora()}
				return m.vincular(ctx, t, c, a, "orden", v.ID, o.Numero, "orden_creada")
			})
			return VinculoCreado{Vinculo: v, Conversacion: d}, err
		},
	})
	return k
}

// Ejecutar crea la orden.
func (k *CrearOrdenConv) Ejecutar(ctx context.Context, in EntradaOrdenConv) (VinculoCreado, error) {
	if _, err := k.m.asegurarCliente(ctx, k.previo, in.ID, in.ServicioID); err != nil {
		return VinculoCreado{}, err
	}
	return k.final.Ejecutar(ctx, in)
}

// Prospecto -------------------------------------------------------------------------------------------

// EntradaProspectoConv es POST /conversaciones/{id}/crear-prospecto (la entrada de POST /prospectos).
type EntradaProspectoConv struct {
	ID int64 `json:"-"`
	comercial.EntradaCrearProspecto
	// venta: los topes del asistente al registrar un interesado, que se comprueban dentro de la transacción.
	venta *topesVenta
}

func nuevoCrearProspectoConv(m *Modulo) *auditoria.Caso[EntradaProspectoConv, VinculoCreado] {
	return auditoria.Nuevo(auditoria.Caso[EntradaProspectoConv, VinculoCreado]{
		Accion: "conversaciones.crear_prospecto", Permiso: nucleo.PermProspectosCrear,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaProspectoConv) (VinculoCreado, error) {
			var v VinculoConversacion
			d, err := m.accionConvDe(ctx, t, "conversaciones.crear_prospecto", in.ID, 0, func(a alcanceConv, _ *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
				if m.cfg.Comercial == nil {
					return noDisponible("Crear prospectos")
				}
				if a.asistente {
					// El asistente que vende: sus reglas y topes dentro de la transacción; si ligó el
					// prospecto abierto del número, no crea otro.
					ligado, err := m.prospectoDelAsistente(ctx, t, a, c, in)
					if err != nil || ligado != nil {
						if ligado != nil {
							v = *ligado
						}
						return err
					}
				}
				e := in.EntradaCrearProspecto
				if e.Telefono == nil {
					e.Telefono = &c.Numero
				}
				if e.Origen == "" {
					e.Origen = "otro"
				}
				if e.OrigenDetalle == nil {
					e.OrigenDetalle = nombrePtr("WhatsApp")
				}
				p, err := m.cfg.Comercial.CrearProspecto.Ejecutar(ctx, e)
				if err != nil {
					return err
				}
				c.ProspectoID = &p.ID
				if c.Asociacion == nil {
					c.Asociacion = nombrePtr("manual")
				}
				v = VinculoConversacion{Tipo: "prospecto", ID: strconv.FormatInt(p.ID, 10), Referencia: p.Numero, CreadoEn: m.ahora()}
				return m.vincular(ctx, t, c, a, "prospecto", v.ID, p.Numero, "prospecto_creado")
			})
			return VinculoCreado{Vinculo: v, Conversacion: d}, err
		},
	})
}

// Boletas (contrato con Argos §7.2) -------------------------------------------------------------------

// EntradaBoleta es POST /conversaciones/{id}/boletas.
type EntradaBoleta struct {
	ID               int64     `json:"-"`
	AdjuntoID        uuid.UUID `json:"adjuntoId" doc:"Imagen o PDF de esta conversación (la que mandó el cliente)"`
	ServicioID       *int64    `json:"servicioId,omitempty" minimum:"1"`
	Metodo           string    `json:"metodo" enum:"deposito,transferencia,ach,remesa"`
	CuentaBancariaID int64     `json:"cuentaBancariaId" minimum:"1" doc:"Cuenta de la empresa (GET /cuentas-bancarias de Argos)"`
	BancoOrigenID    *int64    `json:"bancoOrigenId,omitempty" minimum:"1" doc:"Obligatorio con transferencia y ach"`
	Referencia       string    `json:"referencia" minLength:"1" maxLength:"60"`
	Monto            string    `json:"monto" pattern:"^[0-9]{1,10}\\.[0-9]{2}$" doc:"Decimal con 2 decimales, en GTQ"`
	FechaDeposito    string    `json:"fechaDeposito" format:"date" doc:"AAAA-MM-DD, no futura"`
	Nota             *string   `json:"nota,omitempty" maxLength:"500"`
	// cuenta: la cuenta releída en Argos antes de la transacción (RegistrarBoleta, el asistente); nil = sin leer.
	cuenta *cuentaLeida
}

// MarshalJSON: sin la nota.
func (e EntradaBoleta) MarshalJSON() ([]byte, error) {
	largo := 0
	if e.Nota != nil {
		largo = len([]rune(*e.Nota))
	}
	return json.Marshal(map[string]any{"id": e.ID, "adjunto_id": e.AdjuntoID, "servicio_id": e.ServicioID, "metodo": e.Metodo,
		"cuenta_bancaria_id": e.CuentaBancariaID, "banco_origen_id": e.BancoOrigenID, "referencia": e.Referencia, "monto": e.Monto,
		"fecha_deposito": e.FechaDeposito, "largo_nota": largo})
}

// Boleta es una boleta mandada (o por mandar) a Argos.
type Boleta struct {
	ID            uuid.UUID `json:"id"`
	Estado        string    `json:"estado" enum:"por_enviar,registrada,fallida,aprobada,rechazada"`
	ComprobanteID *int64    `json:"comprobanteId" nullable:"true" doc:"Id del comprobante en Argos"`
	Detalle       *string   `json:"detalle" nullable:"true"`
	Referencia    string    `json:"referencia"`
	Monto         string    `json:"monto"`
	CreadaEn      time.Time `json:"creadaEn"`
	// Decisión (contrato con Argos 0.7.0 §7.7).
	ConversacionID      int64       `json:"conversacionId"`
	PuedeDecidir        bool        `json:"puedeDecidir" doc:"La boleta está registrada en Argos (pendiente de revisar) y el Argos conectado informa contrato ≥ 0.7.0: el panel muestra «Aprobar y registrar pago» y «Rechazar» a quien tenga boletas.aprobar o boletas.rechazar. En la respuesta de registrar siempre es false (aún no llega a Argos)"`
	PagoID              *int64      `json:"pagoId" nullable:"true" doc:"El pago que registró Argos al aprobarla"`
	MotivoRechazo       *string     `json:"motivoRechazo" nullable:"true"`
	CausaRechazo        *string     `json:"causaRechazo" nullable:"true" enum:"no_aparece,monto_distinto,ilegible,falta_dato,duplicado,otro"`
	VerificadoPorNombre *string     `json:"verificadoPorNombre" nullable:"true" doc:"El usuario de Argos que la aprobó o rechazó (el vinculado a quien decidió en Iris, o caja en Argos). null mientras no se decide o si Argos no lo informó"`
	DecididaPor         *UsuarioRef `json:"decididaPor,omitempty" doc:"El usuario de Iris que decidió desde la conversación; ausente si decidió caja en el panel de Argos"`
	DecididaEn          *time.Time  `json:"decididaEn" nullable:"true"`
	AvisoCliente        *string     `json:"avisoCliente" nullable:"true" enum:"enviado,sin_aviso" doc:"Si se le avisó al cliente en la conversación al resolverla. sin_aviso: ventana de 24 h cerrada sin plantilla aprobada ni permiso de contacto, baja o número apagado"`
	ConfirmacionArgos   *string     `json:"confirmacionArgos" nullable:"true" enum:"pendiente,agotada" doc:"Argos avisó (webhook) que el comprobante se resolvió e Iris todavía lo está confirmando con Argos (pendiente), o no pudo confirmarlo después de varios intentos (agotada: revisarla en Argos; aprobar o rechazar desde aquí la sincroniza). null = nada por confirmar"`
}

func aBoleta(f mensajeriabd.MensajeriaBoleta) Boleta {
	monto := ""
	if v, err := f.Monto.Value(); err == nil && v != nil {
		monto, _ = v.(string)
	}
	return Boleta{ID: f.ID, Estado: f.Estado, ComprobanteID: f.ComprobanteID, Detalle: f.Detalle, Referencia: f.Referencia, Monto: monto, CreadaEn: f.CreatedAt,
		ConversacionID: f.ConversacionID, PagoID: f.PagoID, MotivoRechazo: f.MotivoRechazo, CausaRechazo: f.CausaRechazo,
		VerificadoPorNombre: f.VerificadoPorNombre, DecididaEn: f.DecididaEn, AvisoCliente: f.AvisoCliente, ConfirmacionArgos: confirmacionDe(f)}
}

// confirmacionDe: si hay una resolución avisada por Argos sin confirmar todavía.
func confirmacionDe(f mensajeriabd.MensajeriaBoleta) *string {
	switch {
	case f.ResolucionAgotadaEn != nil:
		return nombrePtr(ConfirmacionAgotada)
	case len(f.Resolucion) > 0:
		return nombrePtr(ConfirmacionPendiente)
	}
	return nil
}

func nuevoRegistrarBoleta(m *Modulo) *auditoria.Caso[EntradaBoleta, Boleta] {
	return auditoria.Nuevo(auditoria.Caso[EntradaBoleta, Boleta]{
		Accion: "conversaciones.registrar_boleta", Permiso: nucleo.PermConversacionesRegistrarBoleta,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaBoleta) (Boleta, error) {
			if m.cfg.Argos == nil {
				return Boleta{}, noDisponible("Registrar boletas en Argos")
			}
			fecha, err := time.Parse("2006-01-02", in.FechaDeposito)
			if err != nil {
				return Boleta{}, campoConv("fechaDeposito", "Fecha inválida (AAAA-MM-DD)", "date")
			}
			if fecha.After(m.ahora().In(m.cfg.Zona)) {
				return Boleta{}, campoConv("fechaDeposito", "La fecha del depósito no puede ser futura", "no_futura")
			}
			if (in.Metodo == "transferencia" || in.Metodo == "ach") && in.BancoOrigenID == nil {
				return Boleta{}, campoConv("bancoOrigenId", "Obligatorio con transferencia y ach", "required")
			}
			var monto pgtype.Numeric
			if err := monto.Scan(in.Monto); err != nil {
				return Boleta{}, campoConv("monto", "Monto inválido", "monto")
			}
			var b Boleta
			_, err = m.accionConvDe(ctx, t, "conversaciones.registrar_boleta", in.ID, 0, func(a alcanceConv, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
				if c.ClienteID == nil {
					return reglaConv("sin_cliente", "Asocia la conversación a un cliente de Argos antes de registrar su boleta")
				}
				if !c.ClienteVerificado {
					return clienteSinConfirmar()
				}
				servicio := c.ServicioID
				if in.ServicioID != nil {
					servicio = in.ServicioID
				}
				// Quién paga (§3.5, §3.8): el titular, o un contacto con «pagar» sobre un servicio suyo
				// (también uno que tiene a cargo). La boleta queda a nombre del dueño del servicio.
				acc, err := m.accesoAServicio(ctx, q, *c, servicio, PermisoContactoPagar)
				if err != nil {
					return err
				}
				servicio = acc.ServicioID
				if servicio == nil && in.ServicioID == nil {
					servicio = c.ServicioID
				}
				if err := clienteEnEmpresa(ctx, q, empresaDeConv(*c), acc.ClienteID, servicio, false); err != nil {
					return err
				}
				// La cuenta es de la empresa de la conversación y está activa (Argos también lo valida).
				cuenta, err := m.validarCuentaBoleta(ctx, a, c, in)
				if err != nil {
					return err
				}
				datos, _, err := adjuntos.Contenido(ctx, m.cfg.Almacen, t, in.AdjuntoID, EntidadAdjuntosConversacion, strconv.FormatInt(c.ID, 10), 5<<20)
				if err != nil || !esMimeBoleta(http.DetectContentType(datos)) || !adjuntoDeEmpresa(ctx, q, in.AdjuntoID, empresaDeConv(*c)) {
					return reglaConv("adjunto_no_listo", "La boleta debe ser una imagen JPG, PNG o WebP o un PDF completo de esta conversación, de hasta 5 MB")
				}
				id, err := uuid.NewV7()
				if err != nil {
					return err
				}
				f, err := q.InsertarBoleta(ctx, mensajeriabd.InsertarBoletaParams{ID: id, EmpresaID: c.EmpresaID, ConversacionID: c.ID, ClienteID: acc.ClienteID,
					ServicioID: servicio, AdjuntoID: in.AdjuntoID, Metodo: in.Metodo, CuentaBancariaID: in.CuentaBancariaID, BancoOrigenID: in.BancoOrigenID,
					Referencia: in.Referencia, Monto: monto, FechaDeposito: pgtype.Date{Time: fecha, Valid: true}, Nota: in.Nota,
					RegistradaPor: a.usuarioPtr(), ProximoIntento: m.ahora(), PorAsistente: a.asistente, CuentaValidacion: &cuenta})
				if err != nil {
					return err
				}
				// X-Iris-Contacto con que saldrá a Argos (la misma en cada reintento: va en la huella).
				if err := q.FijarContactoBoleta(ctx, mensajeriabd.FijarContactoBoletaParams{ID: f.ID, ContactoArgos: &acc.Contacto}); err != nil {
					return err
				}
				f.ContactoArgos = &acc.Contacto
				b = aBoleta(f)
				t.RegistrarCambios("boleta", f.ID, nil, map[string]any{"cliente_id": f.ClienteID, "servicio_id": f.ServicioID, "metodo": f.Metodo, "contacto_argos": acc.Contacto,
					"referencia": f.Referencia, "monto": in.Monto, "adjunto_id": f.AdjuntoID, "cuenta_bancaria_id": f.CuentaBancariaID, "cuenta_validacion": cuenta})
				if err := m.vincular(ctx, t, c, a, "boleta", f.ID.String(), "Boleta "+f.Referencia, "boleta_registrada"); err != nil {
					return err
				}
				return t.Emitir("boleta.registrada", map[string]any{"boleta_id": f.ID, "conversacion_id": c.ID, "empresa_id": c.EmpresaID,
					"cliente_id": f.ClienteID, "servicio_id": f.ServicioID})
			})
			return b, err
		},
	})
}

// esMimeBoleta: los tipos que Argos acepta como comprobante (§7.2), según los bytes.
func esMimeBoleta(mime string) bool {
	switch strings.ToLower(strings.TrimSpace(strings.Split(mime, ";")[0])) {
	case "image/jpeg", "image/png", "image/webp", "application/pdf":
		return true
	}
	return false
}

// Despacho de boletas: el reloj del proceso las manda a Argos (POST /comprobantes multipart) con
// reintentos a 1 min, 5 min, 30 min, 2 h y 12 h; un rechazo de negocio la deja fallida.

type boletaPorEnviar struct {
	ID    uuid.UUID `json:"boleta_id"`
	nada  bool
	f     mensajeriabd.MensajeriaBoleta
	datos []byte
	mime  string
	a     argos.AtencionIris
}

type resultadoBoleta struct {
	ID            uuid.UUID `json:"boleta_id"`
	ComprobanteID *int64    `json:"comprobante_id,omitempty"`
	Error         string    `json:"error,omitempty"`
	Temporal      bool      `json:"temporal,omitempty"`
	// CuentaRevalidada: el despacho comprobó con Argos la cuenta de una boleta registrada sin validar.
	CuentaRevalidada bool `json:"cuenta_revalidada,omitempty"`
	// CuentaRechazada: la cuenta se desactivó en Argos (§7.8): la boleta falla sin reintento y, si la
	// registró el asistente, la conversación pasa a una persona.
	CuentaRechazada bool `json:"cuenta_rechazada,omitempty"`
}

func nuevoPrepararBoleta(m *Modulo) *auditoria.Caso[uuid.UUID, boletaPorEnviar] {
	return auditoria.Nuevo(auditoria.Caso[uuid.UUID, boletaPorEnviar]{
		Accion: "mensajeria.preparar_boleta", Acceso: auditoria.Autenticado, AuditarExito: sinAuditar[boletaPorEnviar],
		Logica: func(ctx context.Context, t *auditoria.Tx, id uuid.UUID) (boletaPorEnviar, error) {
			q := mensajeriabd.New(t)
			f, err := q.BoletaParaEnviar(ctx, id)
			if errors.Is(err, pgx.ErrNoRows) {
				return boletaPorEnviar{nada: true}, nil
			}
			if err != nil {
				return boletaPorEnviar{}, err
			}
			if f.Estado != "por_enviar" {
				return boletaPorEnviar{nada: true}, nil
			}
			// Otro despacho la reservó (o espera su reintento): dos corridas solapadas no la mandan dos veces.
			if f.ProximoIntento.After(m.ahora()) {
				return boletaPorEnviar{nada: true}, nil
			}
			// Reservada 5 min: otro despacho no la toma mientras se manda.
			if _, err := q.ResultadoBoleta(ctx, mensajeriabd.ResultadoBoletaParams{ID: id, Estado: f.Estado, ComprobanteID: f.ComprobanteID,
				Detalle: f.Detalle, ProximoIntento: m.ahora().Add(5 * time.Minute)}); err != nil {
				return boletaPorEnviar{}, err
			}
			datos, adj, err := adjuntos.Contenido(ctx, m.cfg.Almacen, t, f.AdjuntoID, EntidadAdjuntosConversacion, strconv.FormatInt(f.ConversacionID, 10), 5<<20)
			if err != nil {
				return boletaPorEnviar{}, err
			}
			empresa := int64(0)
			if f.EmpresaID != nil {
				empresa = *f.EmpresaID
			}
			// La recibió el asistente de IA (por_asistente): X-Iris-Actor asistente_ia.
			quien := alcanceConv{asistente: true, empresa: empresa}
			if !f.PorAsistente && f.RegistradaPor != nil {
				quien = alcanceConv{usuario: *f.RegistradaPor, empresa: empresa}
			}
			a := atencionDe(quien, f.ConversacionID)
			if f.ContactoArgos != nil {
				a.Contacto = *f.ContactoArgos
			}
			return boletaPorEnviar{ID: id, f: f, datos: datos, mime: adj.Mime, a: a}, nil
		},
	})
}

func nuevoResultadoBoleta(m *Modulo) *auditoria.Caso[resultadoBoleta, struct{}] {
	return auditoria.Nuevo(auditoria.Caso[resultadoBoleta, struct{}]{
		Accion: "mensajeria.enviar_boleta", Acceso: auditoria.Autenticado,
		AuditarExito: func(struct{}) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in resultadoBoleta) (struct{}, error) {
			q := mensajeriabd.New(t)
			f, err := q.BoletaParaEnviar(ctx, in.ID)
			if err != nil {
				return struct{}{}, err
			}
			if f.Estado != "por_enviar" {
				return struct{}{}, nil
			}
			if f.EmpresaID != nil {
				t.FijarEmpresa(*f.EmpresaID)
			}
			t.FijarEntidad("boleta", f.ID)
			if in.CuentaRevalidada {
				if err := q.MarcarCuentaBoleta(ctx, mensajeriabd.MarcarCuentaBoletaParams{ID: f.ID, CuentaValidacion: nombrePtr(CuentaValidada)}); err != nil {
					return struct{}{}, err
				}
				t.RegistrarCambios("boleta", f.ID, map[string]any{"cuenta_validacion": f.CuentaValidacion}, map[string]any{"cuenta_validacion": CuentaValidada})
			}
			ahora := m.ahora()
			p := mensajeriabd.ResultadoBoletaParams{ID: f.ID, Estado: "registrada", ComprobanteID: in.ComprobanteID, ProximoIntento: ahora}
			switch {
			case in.ComprobanteID != nil:
			case in.Temporal && int(f.Intentos) < len(EsperasWebhook):
				p.Estado, p.Detalle, p.ProximoIntento = "por_enviar", nombrePtr(recortar(in.Error, 300)), ahora.Add(EsperasWebhook[f.Intentos])
				_, err := q.ResultadoBoleta(ctx, p)
				return struct{}{}, err
			default:
				p.Estado, p.Detalle = "fallida", nombrePtr(recortar(in.Error, 300))
			}
			g, err := q.ResultadoBoleta(ctx, p)
			if err != nil {
				return struct{}{}, err
			}
			t.RegistrarCambios("boleta", g.ID, map[string]any{"estado": f.Estado}, map[string]any{"estado": g.Estado, "comprobante_id": g.ComprobanteID})
			c, err := q.ConversacionClienteParaActualizar(ctx, g.ConversacionID)
			if err != nil {
				return struct{}{}, err
			}
			ev := EventoSistema{Tipo: "boleta_registrada", Referencia: nombrePtr("Boleta " + g.Referencia), EntidadID: nombrePtr(g.ID.String())}
			evento := "boleta.registrada_en_argos"
			if g.Estado == "fallida" {
				ev.Tipo, ev.Detalle, evento = "boleta_fallida", g.Detalle, "boleta.fallida"
			}
			if err := m.sistema(ctx, t, &c, ev); err != nil {
				return struct{}{}, err
			}
			if g.Estado == "fallida" && in.CuentaRechazada && g.PorAsistente && c.AsistenteEstado != nil && *c.AsistenteEstado == AsistenteAtendiendo {
				if err := m.pasarAPersonaPorCuenta(ctx, t, &c); err != nil {
					return struct{}{}, err
				}
			} else if _, err := guardarConv(ctx, q, c, false); err != nil {
				return struct{}{}, err
			}
			if g.Estado == "registrada" {
				return struct{}{}, t.Emitir(evento, map[string]any{"boleta_id": g.ID, "conversacion_id": c.ID, "empresa_id": c.EmpresaID, "comprobante_id": g.ComprobanteID})
			}
			return struct{}{}, t.Emitir(evento, map[string]any{"boleta_id": g.ID, "conversacion_id": c.ID, "empresa_id": c.EmpresaID, "detalle": g.Detalle})
		},
	})
}

// despacharBoletas manda las boletas vencidas (hasta 50 por corrida).
func (m *Modulo) despacharBoletas(ctx context.Context, bd nucleo.BD) error {
	if m.cfg.Argos == nil {
		return nil
	}
	ids, err := mensajeriabd.New(bd).BoletasVencidas(ctx, m.ahora())
	if err != nil {
		return err
	}
	var primero error
	for _, id := range ids {
		if err := m.enviarBoleta(ctx, id); err != nil && primero == nil {
			primero = err
		}
	}
	return primero
}

func (m *Modulo) enviarBoleta(ctx context.Context, id uuid.UUID) error {
	p, err := m.prepararBoleta.Ejecutar(ctx, id)
	if err != nil || p.nada {
		return err
	}
	f := p.f
	monto := ""
	if v, err := f.Monto.Value(); err == nil && v != nil {
		monto, _ = v.(string)
	}
	ext := ".jpg"
	switch p.mime {
	case "application/pdf":
		ext = ".pdf"
	case "image/png":
		ext = ".png"
	case "image/webp":
		ext = ".webp"
	}
	in := argos.EntradaComprobante{ClienteID: f.ClienteID, ServicioID: f.ServicioID, Metodo: f.Metodo, CuentaBancariaID: f.CuentaBancariaID,
		BancoOrigenID: f.BancoOrigenID, Referencia: f.Referencia, Monto: monto, FechaDeposito: f.FechaDeposito.Time.Format("2006-01-02"),
		Archivo: conector.Archivo{Campo: "archivo", Nombre: "boleta-" + f.ID.String() + ext, Mime: p.mime, Datos: p.datos}, Nota: f.Nota,
		Clave: "iris:boleta:" + f.ID.String()}
	res := resultadoBoleta{ID: id}
	// Registrada sin validar la cuenta (Argos no respondía o el conector estaba apagado) o anterior a
	// la marca (cuenta_validacion nula): se revalida antes de mandar el comprobante. Si no es una cuenta activa en GTQ de la empresa, la
	// boleta falla sin hacer el POST; si Argos sigue sin responder, sigue el reintento normal.
	if f.CuentaValidacion == nil || *f.CuentaValidacion != CuentaValidada {
		k, err := m.cfg.Argos.ReleerCuentaBancaria(ctx, f.CuentaBancariaID)
		switch {
		case argosNiegaCuenta(err):
			res.Error = MotivoCuentaBoleta
		case err != nil:
			res.Error, res.Temporal = resumenErrorArgos(err)
		case !k.Activa && k.EmpresaID != nil && *k.EmpresaID == p.a.EmpresaID:
			res.Error, res.CuentaRechazada = MotivoCuentaInactiva, true
		case !cuentaParaBoleta(k, p.a.EmpresaID):
			res.Error = MotivoCuentaBoleta
		default:
			res.CuentaRevalidada = true
		}
		if !res.CuentaRevalidada {
			_, err = m.resultadoBoleta.Ejecutar(context.WithoutCancel(ctx), res)
			return err
		}
	}
	r, errArgos := m.cfg.Argos.RegistrarComprobante(ctx, p.a, in)
	switch {
	case errArgos == nil:
		res.ComprobanteID = &r.ID
	case argos.EsCuentaInactiva(errArgos):
		// La cuenta se desactivó en Argos después del depósito (§7.8, 0.8.0): no se reintenta; caja
		// registra el pago a mano y, si la atendía el asistente, la conversación pasa a una persona.
		res.Error, res.CuentaRechazada = MotivoCuentaInactiva, true
	default:
		res.Error, res.Temporal = resumenErrorArgos(errArgos)
	}
	_, err = m.resultadoBoleta.Ejecutar(context.WithoutCancel(ctx), res)
	return err
}

// NotaCuentaInactiva: la nota interna cuando el asistente registró una boleta en una cuenta que Argos
// tenía desactivada (nunca el número de cuenta).
const NotaCuentaInactiva = "El asistente registró una boleta en una cuenta bancaria que Argos tiene desactivada. Caja registra el pago a mano en Argos; avísale al cliente."

// pasarAPersonaPorCuenta deja para una persona la conversación cuya boleta (registrada por el
// asistente) Argos rechazó porque la cuenta se desactivó (§7.8, decisión del PM §10.2 punto 13): nota
// interna, espera con su SLA, el asistente en espera_persona y asistente.paso_a_persona.
func (m *Modulo) pasarAPersonaPorCuenta(ctx context.Context, t *auditoria.Tx, c *mensajeriabd.MensajeriaConversacion) error {
	q := mensajeriabd.New(t)
	nota := NotaCuentaInactiva
	if _, err := m.agregarMensaje(ctx, t, c, nuevoMensaje{direccion: DirNota, tipo: "texto", texto: &nota, automatico: nombrePtr(AutomaticoAsistente)}); err != nil {
		return err
	}
	ahora := m.ahora()
	c.Estado = EstadoConvAbierta
	if c.EsperaDesde == nil {
		c.EsperaDesde = &ahora
		vence, err := m.slaDe(ctx, q, *c)
		if err != nil {
			return err
		}
		c.SlaVenceEn, c.SlaAvisado = vence, false
	}
	g, err := guardarConv(ctx, q, *c, true)
	if err != nil {
		return err
	}
	if g, err = q.FijarAsistenteConv(ctx, mensajeriabd.FijarAsistenteConvParams{ID: g.ID, Estado: nombrePtr(AsistenteEsperaPersona),
		Turnos: g.AsistenteTurnos, PresentoEn: g.AsistentePresentoEn}); err != nil {
		return err
	}
	*c = g
	if err := fijarMotivoPaso(ctx, q, c, PasoHerramientaFallo); err != nil {
		return err
	}
	if err := m.actividad(ctx, q, c, "espera_persona", "Espera a una persona"); err != nil {
		return err
	}
	if err := m.emitirEventoConv(ctx, t, *c, EventoConvActualizada, nil, nil); err != nil {
		return err
	}
	return t.Emitir("asistente.paso_a_persona", map[string]any{"conversacion_id": c.ID, "empresa_id": c.EmpresaID, "motivo": PasoHerramientaFallo,
		"cola_id": c.ColaID, "turnos": c.AsistenteTurnos})
}

// DetalleArgosIlegible: el detalle de una boleta cuando Argos respondió algo que Iris no pudo leer.
const DetalleArgosIlegible = "Argos respondió algo que Iris no entiende"

// resumenErrorArgos: el detalle seguro para guardar y si se reintenta (caído, sin conector).
func resumenErrorArgos(err error) (string, bool) {
	var er *conector.ErrorRemoto
	if errors.As(err, &er) {
		if er.Ilegible {
			// Un 2xx que Iris no pudo decodificar: no es que Argos no responda.
			return DetalleArgosIlegible, true
		}
		if er.Caido() {
			return "Argos no respondió", true
		}
		if er.Status == http.StatusUnauthorized || er.Status == http.StatusForbidden {
			return "Argos rechazó la credencial del conector", true
		}
		d := "Argos respondió " + strconv.Itoa(er.Status)
		if er.Tipo != "" {
			partes := strings.Split(er.Tipo, ":")
			d += " " + recortar(partes[len(partes)-1], 60)
		}
		return d, false
	}
	var p *nucleo.Problema
	if errors.As(err, &p) {
		return p.Codigo(), p.Status >= 500
	}
	return "error inesperado", true
}

// Promesas (contrato con Argos §7.4) -------------------------------------------------------------------

// EntradaSimularPromesa es POST /conversaciones/{id}/promesas/simular.
type EntradaSimularPromesa struct {
	ID         int64   `json:"-"`
	ServicioID int64   `json:"servicioId" minimum:"1"`
	VenceEl    *string `json:"venceEl,omitempty" format:"date" doc:"Día prometido (AAAA-MM-DD)"`
}

// SimulacionPromesaConv es la política de Argos para la promesa (sin crear nada).
type SimulacionPromesaConv struct {
	Resultado string          `json:"resultado" doc:"aprobada, rechazada o pendiente_aprobacion"`
	Regla     *string         `json:"regla" nullable:"true"`
	Motivo    *string         `json:"motivo" nullable:"true"`
	Monto     json.RawMessage `json:"monto" doc:"Lo vencido que cubriría"`
	Limites   json.RawMessage `json:"limites" doc:"plazo_max_dias, fecha_maxima, max_por_periodo, en_periodo, deuda_vencida…"`
}

// EntradaPromesa es POST /conversaciones/{id}/promesas.
type EntradaPromesa struct {
	ID         int64  `json:"-"`
	ServicioID int64  `json:"servicioId" minimum:"1"`
	VenceEl    string `json:"venceEl" format:"date" doc:"Día prometido (AAAA-MM-DD); Iris manda el final de ese día en hora de Guatemala"`
	Clave      string `json:"-"`
}

// PromesaConv es la promesa que pidió Iris y lo que decidió Argos.
type PromesaConv struct {
	ID             uuid.UUID `json:"id"`
	Estado         string    `json:"estado" enum:"activa,rechazada,pendiente_aprobacion"`
	PromesaArgosID *int64    `json:"promesaArgosId" nullable:"true"`
	Monto          *string   `json:"monto" nullable:"true"`
	Regla          *string   `json:"regla" nullable:"true"`
	Motivo         *string   `json:"motivo" nullable:"true"`
	VenceEl        string    `json:"venceEl"`
	CreadaEn       time.Time `json:"creadaEn"`
	Repetida       bool      `json:"-"`
}

func aPromesa(f mensajeriabd.MensajeriaPromesa) PromesaConv {
	return PromesaConv{ID: f.ID, Estado: f.Estado, PromesaArgosID: f.PromesaArgosID, Monto: f.Monto, Regla: f.Regla, Motivo: f.Motivo,
		VenceEl: f.VenceEl.Time.Format("2006-01-02"), CreadaEn: f.CreatedAt}
}

// Promesas reúne simular y crear.
type Promesas struct {
	m       *Modulo
	previo  *auditoria.Caso[entradaPreviaPromesa, previaPromesa]
	final   *auditoria.Caso[entradaFinalPromesa, PromesaConv]
	simular *auditoria.Caso[EntradaSimularPromesa, simulacionLeida]
}

// simulacionLeida: la conversación y a nombre de quién va la simulación, leídos en la misma
// transacción (§3.5).
type simulacionLeida struct {
	convLeida
	acc accesoServicio
}

type entradaPreviaPromesa struct {
	ID         int64  `json:"conversacion_id"`
	ServicioID int64  `json:"servicio_id"`
	Clave      string `json:"-"`
	hash       []byte
}

type previaPromesa struct {
	repetida *PromesaConv
	a        alcanceConv
	conv     mensajeriabd.MensajeriaConversacion
	// acc: a nombre de quién va (titular o contacto), leído en la transacción de la conversación.
	acc accesoServicio
}

type entradaFinalPromesa struct {
	// dueno: el cliente dueño del servicio (el de la conversación o uno a cargo, §3.8).
	dueno int64
	// contacto: X-Iris-Contacto con que salió a Argos.
	contacto string
	EntradaPromesa
	// cliente: el de la conversación cuando se pidió a Argos.
	cliente int64
	id      uuid.UUID
	hash    []byte
	r       argos.PromesaArgos
	vence   time.Time
}

// MarshalJSON: lo auditado.
func (e entradaFinalPromesa) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]any{"conversacion_id": e.ID, "servicio_id": e.ServicioID, "vence_el": e.VenceEl, "promesa_id": e.id,
		"estado_argos": e.r.Estado, "promesa_argos_id": e.r.ID})
}

func nuevasPromesas(m *Modulo) *Promesas {
	k := &Promesas{m: m}
	k.simular = auditoria.Nuevo(auditoria.Caso[EntradaSimularPromesa, simulacionLeida]{
		Accion: "conversaciones.simular_promesa", Permiso: nucleo.PermConversacionesRegistrarPromesa, AuditarExito: sinAuditar[simulacionLeida],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaSimularPromesa) (simulacionLeida, error) {
			a, err := alcanceAccionDe(ctx, "conversaciones.simular_promesa")
			if err != nil {
				return simulacionLeida{}, err
			}
			q := mensajeriabd.New(t)
			c, err := convVisible(ctx, q, a, in.ID, false)
			if err != nil {
				return simulacionLeida{}, err
			}
			out := simulacionLeida{convLeida: convLeida{ID: c.ID, alcance: a, conv: c}}
			if c.ClienteID == nil || !c.ClienteVerificado || m.cfg.Argos == nil {
				return out, nil
			}
			// Quién la pide (§3.5, §3.8): el titular, o un contacto con «pagar» sobre ese servicio.
			out.acc, err = m.accesoAServicio(ctx, q, c, &in.ServicioID, PermisoContactoPagar)
			return out, err
		},
	})
	k.previo = auditoria.Nuevo(auditoria.Caso[entradaPreviaPromesa, previaPromesa]{
		Accion: "conversaciones.registrar_promesa", Permiso: nucleo.PermConversacionesRegistrarPromesa, AuditarExito: sinAuditar[previaPromesa],
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaPreviaPromesa) (previaPromesa, error) {
			a, err := alcanceAccionDe(ctx, "conversaciones.registrar_promesa")
			if err != nil {
				return previaPromesa{}, err
			}
			q := mensajeriabd.New(t)
			c, err := convVisible(ctx, q, a, in.ID, false)
			if err != nil {
				return previaPromesa{}, err
			}
			if lectura, err := soloLecturaConv(ctx, q, c); err != nil || lectura {
				if err == nil {
					err = conversacionSoloLectura()
				}
				return previaPromesa{}, err
			}
			if c.ClienteID == nil {
				return previaPromesa{}, reglaConv("sin_cliente", "Asocia la conversación a un cliente de Argos antes de pedir una promesa")
			}
			if !c.ClienteVerificado {
				return previaPromesa{}, clienteSinConfirmar()
			}
			if in.Clave != "" {
				var f mensajeriabd.MensajeriaPromesa
				if a.asistente {
					// El asistente no es un usuario: su clave vale dentro de la conversación (el id sale de ella).
					f, err = q.PromesaPorIDConv(ctx, mensajeriabd.PromesaPorIDConvParams{ID: idPromesaAsistente(in.ID, in.Clave), ConversacionID: in.ID})
				} else {
					f, err = q.PromesaPorClave(ctx, mensajeriabd.PromesaPorClaveParams{SolicitadaPor: &a.usuario, IdempotencyKey: &in.Clave})
				}
				switch {
				case err == nil:
					if string(f.HashPeticion) != string(in.hash) {
						return previaPromesa{}, idempotenciaReutilizada()
					}
					p := aPromesa(f)
					p.Repetida = true
					return previaPromesa{repetida: &p}, nil
				case !errors.Is(err, pgx.ErrNoRows):
					return previaPromesa{}, err
				}
			}
			// Quién la pide (§3.5, §3.8): el titular, o un contacto con «pagar» sobre ese servicio (también
			// uno que tiene a cargo: la promesa es del dueño del servicio, con X-Iris-Contacto).
			acc, err := m.accesoAServicio(ctx, q, c, &in.ServicioID, PermisoContactoPagar)
			if err != nil {
				return previaPromesa{}, err
			}
			return previaPromesa{a: a, conv: c, acc: acc}, nil
		},
	})
	k.final = auditoria.Nuevo(auditoria.Caso[entradaFinalPromesa, PromesaConv]{
		Accion: "conversaciones.registrar_promesa", Permiso: nucleo.PermConversacionesRegistrarPromesa,
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaFinalPromesa) (PromesaConv, error) {
			var p PromesaConv
			_, err := m.accionConvDe(ctx, t, "conversaciones.registrar_promesa", in.ID, 0, func(a alcanceConv, q *mensajeriabd.Queries, c *mensajeriabd.MensajeriaConversacion) error {
				// Mientras Argos respondía la conversación pudo cambiar de cliente o perder la verificación.
				if c.ClienteID == nil || *c.ClienteID != in.cliente || !c.ClienteVerificado {
					return nucleo.Conflicto("cliente_cambiado", "El cliente de la conversación cambió mientras se pedía la promesa; revisa en Argos y vuelve a intentarlo")
				}
				// Quien la pidió sigue siendo el mismo (titular o el mismo contacto con «pagar»).
				acc, err := m.accesoAServicio(ctx, q, *c, &in.ServicioID, PermisoContactoPagar)
				if err != nil {
					return err
				}
				if acc.Contacto != in.contacto || acc.ClienteID != in.dueno {
					return nucleo.Conflicto("cliente_cambiado", "Quien escribe en la conversación cambió mientras se pedía la promesa; revisa en Argos y vuelve a intentarlo")
				}
				estado := in.r.Estado
				if estado != "activa" && estado != "rechazada" && estado != "pendiente_aprobacion" {
					estado = "pendiente_aprobacion"
				}
				dueno := *c.ClienteID
				if in.dueno != 0 {
					dueno = in.dueno
				}
				params := mensajeriabd.InsertarPromesaParams{ID: in.id, EmpresaID: c.EmpresaID, ConversacionID: c.ID, ClienteID: dueno,
					ServicioID: in.ServicioID, VenceEl: pgtype.Date{Time: in.vence, Valid: true}, Estado: estado, SolicitadaPor: a.usuarioPtr(), HashPeticion: in.hash}
				if in.r.ID != 0 {
					params.PromesaArgosID = &in.r.ID
				}
				if len(in.r.Monto) > 0 && string(in.r.Monto) != "null" {
					params.Monto = nombrePtr(strings.Trim(string(in.r.Monto), `"`))
				}
				if in.r.ResultadoEvaluacion != nil {
					params.Regla, params.Motivo = in.r.ResultadoEvaluacion.Regla, in.r.ResultadoEvaluacion.Motivo
					if params.Motivo != nil {
						params.Motivo = nombrePtr(recortar(*params.Motivo, 300))
					}
				}
				if in.Clave != "" {
					params.IdempotencyKey = &in.Clave
				}
				f, err := q.InsertarPromesa(ctx, params)
				if errors.Is(err, pgx.ErrNoRows) {
					return nucleo.Conflicto("idempotencia_en_curso", "Una petición con esta clave sigue en curso; vuelve a intentar")
				}
				if err != nil {
					return err
				}
				p = aPromesa(f)
				t.RegistrarCambios("promesa", f.ID, nil, map[string]any{"servicio_id": f.ServicioID, "vence_el": p.VenceEl, "estado": f.Estado,
					"promesa_argos_id": f.PromesaArgosID})
				ref := "Promesa " + p.VenceEl
				if err := m.vincular(ctx, t, c, a, "promesa", f.ID.String(), ref, "promesa_creada"); err != nil {
					return err
				}
				return t.Emitir("promesa.solicitada", map[string]any{"promesa_id": f.ID, "conversacion_id": c.ID, "empresa_id": c.EmpresaID,
					"cliente_id": f.ClienteID, "servicio_id": f.ServicioID, "estado": f.Estado, "promesa_argos_id": f.PromesaArgosID})
			})
			return p, err
		},
	})
	return k
}

// idPromesaAsistente: el id (y la clave hacia Argos) de una promesa que pide el asistente de IA: la
// misma en cada reintento del turno.
func idPromesaAsistente(conv int64, clave string) uuid.UUID {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("iris:promesa:asistente:"+strconv.FormatInt(conv, 10)+":"+clave))
}

// finDelDia: el final del día local (23:59:59) en UTC.
func finDelDia(dia string, zona *time.Location) (time.Time, time.Time, error) {
	d, err := time.ParseInLocation("2006-01-02", dia, zona)
	if err != nil {
		return time.Time{}, time.Time{}, campoConv("venceEl", "Fecha inválida (AAAA-MM-DD)", "date")
	}
	return d, d.Add(24*time.Hour - time.Second).UTC(), nil
}

// Simular consulta la política de Argos (sin crear nada).
func (k *Promesas) Simular(ctx context.Context, in EntradaSimularPromesa) (SimulacionPromesaConv, error) {
	sl, err := k.simular.Ejecutar(ctx, in)
	if err != nil {
		return SimulacionPromesaConv{}, err
	}
	l, acc := sl.convLeida, sl.acc
	if k.m.cfg.Argos == nil {
		return SimulacionPromesaConv{}, noDisponible("Simular promesas en Argos")
	}
	if l.conv.ClienteID == nil {
		return SimulacionPromesaConv{}, reglaConv("sin_cliente", "Asocia la conversación a un cliente de Argos")
	}
	if !l.conv.ClienteVerificado {
		return SimulacionPromesaConv{}, clienteSinConfirmar()
	}
	// El servicio debe ser del cliente (el de la conversación o el que tiene a cargo) en la empresa.
	if err := k.m.cfg.Argos.AsegurarInstantanea(ctx, acc.ClienteID, &in.ServicioID); err != nil {
		return SimulacionPromesaConv{}, err
	}
	if err := clienteEnEmpresa(ctx, mensajeriabd.New(nucleo.BDDe(ctx)), l.alcance.empresa, acc.ClienteID, &in.ServicioID, false); err != nil {
		return SimulacionPromesaConv{}, err
	}
	var vence *time.Time
	if in.VenceEl != nil {
		_, v, err := finDelDia(*in.VenceEl, k.m.cfg.Zona)
		if err != nil {
			return SimulacionPromesaConv{}, err
		}
		vence = &v
	}
	at := atencionDe(l.alcance, l.ID)
	at.Contacto = acc.Contacto
	r, err := k.m.cfg.Argos.SimularPromesa(ctx, at, in.ServicioID, vence)
	if err != nil {
		return SimulacionPromesaConv{}, rechazoPromesaArgos(err)
	}
	return SimulacionPromesaConv{Resultado: r.Resultado, Regla: r.Regla, Motivo: r.Motivo, Monto: r.Monto, Limites: r.Limites}, nil
}

// Crear pide la promesa a Argos (fuera de transacción) y guarda lo que decidió.
func (k *Promesas) Crear(ctx context.Context, in EntradaPromesa) (PromesaConv, error) {
	if k.m.cfg.Argos == nil {
		return PromesaConv{}, noDisponible("Pedir promesas a Argos")
	}
	dia, vence, err := finDelDia(in.VenceEl, k.m.cfg.Zona)
	if err != nil {
		return PromesaConv{}, err
	}
	b, _ := json.Marshal(in)
	h := sha256.Sum256(append(b, []byte(strconv.FormatInt(in.ID, 10))...))
	pre, err := k.previo.Ejecutar(ctx, entradaPreviaPromesa{ID: in.ID, ServicioID: in.ServicioID, Clave: in.Clave, hash: h[:]})
	if err != nil {
		return PromesaConv{}, err
	}
	if pre.repetida != nil {
		return *pre.repetida, nil
	}
	acc := pre.acc
	if k.m.cfg.Argos != nil {
		if err := k.m.cfg.Argos.AsegurarInstantanea(ctx, acc.ClienteID, &in.ServicioID); err != nil {
			return PromesaConv{}, err
		}
	}
	if err := clienteEnEmpresa(ctx, mensajeriabd.New(nucleo.BDDe(ctx)), pre.a.empresa, acc.ClienteID, &in.ServicioID, false); err != nil {
		return PromesaConv{}, err
	}
	// Con la misma Idempotency-Key, el mismo id (y la misma clave hacia Argos) en cada reintento.
	// Argos guarda la clave solo con un 2xx: tras un rechazo se puede cambiar la fecha con la misma
	// clave. Si Argos ya la creó pero Iris no guardó nada (la respuesta se perdió), la misma clave con
	// otro pedido es su 422 idempotency_key_reutilizada → 409 promesa_ya_enviada (revisar en Argos).
	id := uuid.Must(uuid.NewV7())
	if in.Clave != "" {
		id = uuid.NewSHA1(uuid.NameSpaceOID, []byte("iris:promesa:"+strconv.FormatInt(pre.a.usuario, 10)+":"+in.Clave))
		if pre.a.asistente {
			id = idPromesaAsistente(in.ID, in.Clave)
		}
	}
	at := atencionDe(pre.a, in.ID)
	at.Contacto = acc.Contacto
	r, err := k.m.cfg.Argos.CrearPromesa(ctx, at, in.ServicioID, vence, "iris:promesa:"+id.String())
	if err != nil {
		return PromesaConv{}, rechazoPromesaArgos(err)
	}
	return k.final.Ejecutar(ctx, entradaFinalPromesa{EntradaPromesa: in, cliente: *pre.conv.ClienteID, dueno: acc.ClienteID, contacto: acc.Contacto, id: id, hash: h[:], r: r, vence: dia})
}

// Rechazos de Argos a una promesa (POST /promesas y /promesas/simular, Argos 1.17.0) -------------------

// codigosIntegracionPromesa: lo que Argos rechaza porque Iris armó mal el pedido (cabeceras de §7.1,
// Idempotency-Key, empresa), con el status que Argos documenta. No es del cliente ni de quien
// atiende: es un fallo de la integración.
var codigosIntegracionPromesa = map[string]int{
	"cabecera_iris_requerida":   http.StatusBadRequest,
	"idempotency_key_requerida": http.StatusBadRequest,
	"empresa_no_coincide":       http.StatusUnprocessableEntity,
}

// negocioPromesa: los 422 de negocio que Argos documenta (lista blanca): código, título y texto de Iris.
var negocioPromesa = map[string][3]string{
	"servicio_retirado": {"servicio_retirado", "Servicio retirado", "El servicio está retirado en Argos: no admite promesas de pago"},
	"sin_plantilla": {"sin_plantilla_facturacion", "Sin plantilla de facturación",
		"Este servicio no tiene plantilla de facturación en Argos; asígnale una en Argos para poder ofrecer promesas"},
	"servicio_pendiente_instalacion": {"servicio_sin_instalar", "Servicio sin instalar",
		"El servicio aún está pendiente de instalación en Argos: no admite promesas de pago hasta que se instale"},
}

// Códigos de Iris para los rechazos de Argos a una promesa.
const (
	CodigoPromesaNoPermitida = "promesa_no_permitida"
	CodigoPromesaYaEnviada   = "promesa_ya_enviada"
	CodigoPromesaIntegracion = "argos_promesa_integracion"
	// maxReintentarPromesaArgos: tope del Retry-After que Iris repite (segundos).
	maxReintentarPromesaArgos   = 60
	textoPromesaYaEnviada       = "Argos ya recibió este pedido con otros datos. Revisa en Argos si la promesa quedó creada antes de volver a intentarlo"
	textoPromesaNoPermitidaFijo = "el sistema de facturación no acepta la promesa para este servicio. No la prometas."
)

// rechazoPromesaArgos traduce el rechazo de Argos a una promesa (simular o crear) a un motivo en
// llano. Cada código se reconoce solo con el status que Argos documenta para él. Los de negocio son
// reglas de Iris (409/422 con su código y un texto fijo); los de integración son 502
// argos_promesa_integracion con el código de Argos (nunca su detail ni datos del cliente). Lo demás
// (Argos caído, 401/403, 404, un 409 desconocido) sigue como argos.Problema.
func rechazoPromesaArgos(err error) error {
	var er *conector.ErrorRemoto
	if !errors.As(err, &er) || er.Codigo == "" || er.Status < 400 || er.Status >= 500 ||
		er.Status == http.StatusUnauthorized || er.Status == http.StatusForbidden || er.Status == http.StatusNotFound || er.Status == http.StatusTooManyRequests {
		return argos.Problema(err)
	}
	c, st := er.Codigo, er.Status
	if n, ok := negocioPromesa[c]; ok && st == http.StatusUnprocessableEntity {
		return problemaPromesa(n[0], n[1], n[2])
	}
	if s, ok := codigosIntegracionPromesa[c]; ok && st == s {
		return integracionPromesa(er)
	}
	switch {
	case c == "promesa_abierta" && st == http.StatusConflict:
		return nucleo.NuevoProblema(http.StatusConflict, "promesa_abierta", "Ya tiene una promesa abierta",
			"El servicio ya tiene una promesa de pago activa o pendiente en Argos (por ejemplo, una reconexión temporal): no se puede pedir otra hasta que esa termine")
	case c == "idempotencia_en_curso" && st == http.StatusConflict:
		p := nucleo.NuevoProblema(http.StatusConflict, "idempotencia_en_curso", "Argos aún procesa la promesa",
			"Argos sigue procesando este mismo pedido: vuelve a intentarlo en unos segundos")
		if s := int(er.ReintentarEn().Seconds()); s > 0 {
			p = p.ConCabecera("Retry-After", strconv.Itoa(min(s, maxReintentarPromesaArgos)))
		}
		return p
	case c == "idempotency_key_reutilizada" && st == http.StatusUnprocessableEntity:
		// Argos ya guardó un 2xx con esta clave y otro pedido (la respuesta se perdió y se cambió la
		// fecha): puede haber una promesa en Argos que Iris no registró.
		slog.Warn("mensajeria: Argos ya tiene esta clave de promesa con otro pedido", "status", st, "codigo", c)
		return nucleo.NuevoProblema(http.StatusConflict, CodigoPromesaYaEnviada, "Promesa ya enviada a Argos", textoPromesaYaEnviada)
	case c == "validacion" && st == http.StatusUnprocessableEntity && esFechaPromesa(er):
		texto := "La fecha de la promesa no es válida o ya pasó: elige hoy o un día futuro"
		switch {
		case slices.Contains(er.Reglas, "futuro"):
			texto = "La fecha de la promesa ya pasó: elige hoy o un día futuro"
		case slices.Contains(er.Reglas, "fecha"):
			texto = "Argos no reconoce la fecha de la promesa: elige otro día"
		}
		return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "promesa_fecha_invalida", "Fecha no válida", texto,
			nucleo.ErrorCampo{Field: "venceEl", Message: texto, Rule: "futuro"})
	case st == http.StatusUnprocessableEntity && c != "validacion":
		// Una regla de Argos que Iris aún no conoce: de negocio, con su código para el panel (corto y sin
		// texto libre). Al asistente le llega un texto fijo (deErrorPromesa).
		slog.Warn("mensajeria: Argos rechazó la promesa con un código desconocido", "status", st, "codigo", c)
		return problemaPromesa(CodigoPromesaNoPermitida, "Argos no acepta la promesa", "Argos no acepta la promesa para este servicio (código de Argos: "+c+")")
	case st == http.StatusBadRequest || c == "validacion":
		// Un 400 o una validación que no es de la fecha: Iris armó mal el pedido.
		return integracionPromesa(er)
	}
	return argos.Problema(err)
}

func problemaPromesa(codigo, titulo, detalle string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, codigo, titulo, detalle)
}

// integracionPromesa: Argos rechazó el pedido por cómo lo armó Iris. 502 con el código de Argos; en
// el log solo status, código y campos (nunca el detail de Argos).
func integracionPromesa(er *conector.ErrorRemoto) *nucleo.Problema {
	slog.Warn("mensajeria: Argos rechazó la promesa por la integración", "status", er.Status, "codigo", er.Codigo, "campos", camposSeguros(er.Campos))
	return nucleo.NuevoProblema(http.StatusBadGateway, CodigoPromesaIntegracion, "Falla de integración con Argos",
		"Argos no aceptó el pedido de Iris (HTTP "+strconv.Itoa(er.Status)+", código "+er.Codigo+"). No es un problema del cliente: vuelve a intentarlo y, si se repite, avisa al administrador")
}

// codigoCampo: un nombre de campo corto y sin texto libre (vence_en), como las reglas del conector.
var codigoCampo = regexp.MustCompile(`^[a-z0-9_]{1,60}$`)

// camposSeguros: solo los errors[].field de Argos que son un código simple (para el log).
func camposSeguros(campos []string) []string {
	out := []string{}
	for _, c := range campos {
		if codigoCampo.MatchString(c) {
			out = append(out, c)
		}
	}
	return out
}

// esFechaPromesa: la validación de Argos es de la fecha: el campo es vence_en (y solo ese), o la
// regla es futuro o fecha. Sin campo ni regla no se sabe: es de integración.
func esFechaPromesa(er *conector.ErrorRemoto) bool {
	if len(er.Campos) > 0 {
		for _, c := range er.Campos {
			if c != "vence_en" {
				return false
			}
		}
		return true
	}
	return slices.Contains(er.Reglas, "futuro") || slices.Contains(er.Reglas, "fecha")
}
