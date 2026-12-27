package soporte

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/formato"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	soportebd "github.com/HCDestroyer/iris/apps/api/internal/soporte/bd"
)

// Ticket de un cliente de OTRO servidor Argos (contrato argosisp.md 0.20.0 §16). Solo atención.
//
// Ese cliente no es del Argos conectado: su número nunca entra en tickets.cliente_id, servicio_id ni
// zona_id, ni en la instantánea, las copias de Argos, los cobros, el portal, los webhooks o los eventos.
// El ticket lleva la marca cliente_externo y una copia mínima en soporte.ticket_cliente_externo; la base
// impide que conviva con cliente_id. La copia no tiene dirección: esa solo sale en vivo al leer la ficha.

// VigenciaClienteExterno: una copia más reciente que esto no se vuelve a leer (§16.1).
const VigenciaClienteExterno = 15 * time.Minute

// LectorDirectorio lee en vivo una ficha de otro servidor (argos.LeerDirectorio): comprueba que quien
// pide es una persona con clientes.directorio, rechaza el servidor propio y audita.
type LectorDirectorio interface {
	Ejecutar(ctx context.Context, in argos.EntradaLeerDirectorio) (argos.FichaDirectorio, error)
}

// EntradaClienteExterno identifica al cliente de otro servidor al crear un ticket. Solo ids: sus datos los
// lee el servidor de Argos.
type EntradaClienteExterno struct {
	argos.RefClienteExterno
	ServicioID *int64 `json:"servicioId,omitempty" minimum:"1" maximum:"999999999999999999" doc:"servicios[].id de la ficha leída (el servicio en ese servidor)"`
}

// ServicioExterno es el servicio elegido, en el otro servidor.
type ServicioExterno struct {
	ID     int64   `json:"id" doc:"Id en ese servidor: no es un servicio del Argos conectado"`
	Codigo *string `json:"codigo" nullable:"true"`
	Plan   *string `json:"plan" nullable:"true"`
	Estado *string `json:"estado" nullable:"true" enum:"pendiente_instalacion,activo,limitado,suspendido,retirado"`
}

// ClienteExterno es la copia que guarda el ticket. Sin dirección: se pide en vivo con POST
// /directorio/clientes/leer.
type ClienteExterno struct {
	ServidorUID    uuid.UUID        `json:"servidorUid"`
	ServidorNombre string           `json:"servidorNombre"`
	EmpresaID      int64            `json:"empresaId" doc:"Empresa en ese servidor: no es una empresa de Iris"`
	EmpresaNombre  string           `json:"empresaNombre"`
	ClienteID      int64            `json:"clienteId" doc:"Cliente en ese servidor: NO es un cliente del Argos conectado"`
	Codigo         *string          `json:"codigo" nullable:"true"`
	Nombre         *string          `json:"nombre" nullable:"true"`
	Tipo           *string          `json:"tipo" nullable:"true" enum:"persona,empresa"`
	Zona           *string          `json:"zona" nullable:"true"`
	Municipio      *string          `json:"municipio" nullable:"true"`
	Telefono       *string          `json:"telefono" nullable:"true"`
	Correo         *string          `json:"correo" nullable:"true"`
	Servicio       *ServicioExterno `json:"servicio,omitempty" doc:"El servicio elegido; ausente si no se eligió uno"`
	SoloAtencion   bool             `json:"soloAtencion" doc:"Siempre true: sin cobros, activaciones, equipos ni portal"`
	LeidoEn        time.Time        `json:"leidoEn" doc:"Cuándo se leyó de su servidor"`
	Anonimizado    bool             `json:"anonimizado" doc:"true: su servidor dijo que ya no existe; solo quedan los ids y los nombres del servidor y la empresa"`
}

func aClienteExterno(f soportebd.SoporteTicketClienteExterno) *ClienteExterno {
	c := &ClienteExterno{
		ServidorUID: f.ServidorUid, ServidorNombre: f.ServidorNombre, EmpresaID: f.EmpresaRemotaID, EmpresaNombre: f.EmpresaNombre,
		ClienteID: f.ClienteRemotoID, Codigo: f.Codigo, Nombre: f.Nombre, Tipo: f.Tipo, Zona: f.Zona, Municipio: f.Municipio,
		Telefono: f.Telefono, Correo: f.Correo, SoloAtencion: true, LeidoEn: f.LeidoEn, Anonimizado: f.AnonimizadoEn != nil,
	}
	if f.ServicioRemotoID != nil {
		c.Servicio = &ServicioExterno{ID: *f.ServicioRemotoID, Codigo: f.ServicioCodigo, Plan: f.ServicioPlan, Estado: f.ServicioEstado}
	}
	return c
}

// conExternos pone el cliente externo en los tickets que lo tienen (una sola consulta, y ninguna si no hay
// ninguno). Una integración (el Argos conectado, Horus) no lo recibe, ni el contacto: no es un cliente suyo.
func conExternos(ctx context.Context, q *soportebd.Queries, ts []*Ticket) error {
	if contexto.ActorDe(ctx).Tipo == contexto.ActorIntegracion {
		for _, t := range ts {
			if t.SoloAtencion {
				*t = t.sinPersonales()
			}
		}
		return nil
	}
	ids := []int64{}
	for _, t := range ts {
		if t.SoloAtencion {
			ids = append(ids, t.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	filas, err := q.ClientesExternosDeTickets(ctx, ids)
	if err != nil {
		return err
	}
	for _, t := range ts {
		if i := slices.IndexFunc(filas, func(f soportebd.SoporteTicketClienteExterno) bool { return f.TicketID == t.ID }); i >= 0 {
			t.ClienteExterno = aClienteExterno(filas[i])
		}
	}
	return nil
}

// sinPersonales quita del ticket de un cliente externo sus datos personales: el contacto y la copia.
func (t Ticket) sinPersonales() Ticket {
	if t.SoloAtencion {
		t.Contacto = Contacto{Verificado: t.Contacto.Verificado}
		t.ClienteExterno = nil
	}
	return t
}

func (t TicketConMensaje) sinPersonales() TicketConMensaje {
	t.Ticket = t.Ticket.sinPersonales()
	return t
}

func (r ResultadoFusion) sinPersonales() ResultadoFusion {
	r.Origen, r.Destino = r.Origen.sinPersonales(), r.Destino.sinPersonales()
	return r
}

func (r RefrescoClienteExterno) sinPersonales() RefrescoClienteExterno {
	r.Ticket = r.Ticket.sinPersonales()
	return r
}

// guardarSinPersonales: con Idempotency-Key, lo que se guarda para repetir la respuesta no lleva los datos
// del cliente externo (no se podrían borrar al anonimizar). Repetir la clave devuelve el mismo ticket, sin
// contacto ni clienteExterno; el panel lo lee completo en GET /tickets/{id}.
func guardarSinPersonales[T any](ctx context.Context, v T) {
	externo := false
	switch x := any(v).(type) {
	case Ticket:
		externo = x.SoloAtencion
	case TicketConMensaje:
		externo = x.Ticket.SoloAtencion
	case ResultadoFusion:
		externo = x.Origen.SoloAtencion || x.Destino.SoloAtencion
	case RefrescoClienteExterno:
		externo = true
	}
	if s, ok := any(v).(interface{ sinPersonales() T }); ok && externo {
		nucleo.GuardarEnLugar(ctx, s.sinPersonales())
	}
}

// unTicket es aTicket con su cliente externo.
func unTicket(ctx context.Context, q *soportebd.Queries, f soportebd.SoporteTicket, ahora time.Time) (Ticket, error) {
	t := aTicket(f, ahora)
	return t, conExternos(ctx, q, []*Ticket{&t})
}

// Crear -----------------------------------------------------------------------------------------------

// reNotaCorreo: el principio de la nota de un correo que no entró como mensaje del cliente (notaDelCorreo).
var reNotaCorreo = regexp.MustCompile(`^Correo de \S+ `)

// mensajeSinPersonales: lo que una integración ve de la conversación de un ticket externo. Los mensajes que
// llegaron por correo llevan la dirección (y el nombre) de quien escribió en el autor, y las notas de correo,
// también en su primera línea.
func mensajeSinPersonales(m Mensaje) Mensaje {
	switch {
	case m.AutorTipo == "cliente":
		m.AutorNombre = autorAnonimo
	case m.AutorTipo == "sistema" && m.Canal == "correo":
		m.AutorNombre = autorAnonimo
		m.Cuerpo = reNotaCorreo.ReplaceAllString(m.Cuerpo, notaCorreoAnonima)
	}
	return m
}

// autorAnonimo y notaCorreoAnonima: lo mismo que deja la anonimización (BorrarRemitentesTicket).
const (
	autorAnonimo      = "Cliente"
	notaCorreoAnonima = "Correo de una dirección que Iris no muestra "
)

// EntradaAuditable: con un cliente externo, el contacto (de esa persona) va como «***» en la auditoría,
// que no se puede borrar.
func (in EntradaCrearTicket) EntradaAuditable() any {
	if (in.ClienteExterno == nil && in.seguimiento == nil) || in.Contacto == nil {
		return in
	}
	c := *in.Contacto
	for _, p := range []**string{&c.Nombre, &c.Telefono, &c.Correo} {
		if *p != nil {
			*p = ptr(auditoria.Mascara)
		}
	}
	in.Contacto = &c
	return in
}

// permitirExterno: el cliente externo no convive con clienteId ni servicioId, y solo lo pone una persona
// con su sesión y clientes.directorio.
func permitirExterno(ctx context.Context, in EntradaCrearTicket) error {
	if in.ClienteID != nil || in.ServicioID != nil {
		return nucleo.Validacion(nucleo.ErrorCampo{Field: "clienteExterno", Message: "Un ticket es de un cliente del Argos conectado (clienteId) o de otro servidor (clienteExterno), no de los dos", Rule: "excluyente"})
	}
	if err := argos.SoloPersonaDirectorio(ctx); err != nil {
		return err
	}
	if !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesDirectorio)) {
		return nucleo.Prohibido("Falta el permiso " + string(nucleo.PermClientesDirectorio))
	}
	return nil
}

// prepararExterno lee la ficha en Argos ANTES de abrir la transacción de tickets.crear. Lo que no cumple
// las reglas de Iris no llega a Argos: lo rechaza (y audita) el caso.
func (m *Modulo) prepararExterno(ctx context.Context, in EntradaCrearTicket) (EntradaCrearTicket, error) {
	in.externo = nil
	if in.ClienteExterno == nil || permitirExterno(ctx, in) != nil || !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermTicketsCrear)) {
		return in, nil
	}
	if m.cfg.Directorio == nil {
		return in, nucleo.NoDisponible("El directorio de clientes de otros servidores no está disponible")
	}
	if idem := conIdempotencia(ctx, in.ClaveIdempotencia); idem != nil {
		// La operación ya creó su ticket: el caso lo devuelve, sin volver a leer.
		bd := nucleo.BDDe(ctx)
		if bd == nil {
			return in, nucleo.ErrSinBD
		}
		if _, err := soportebd.New(bd).TicketPorIdempotencia(ctx, idem); err == nil {
			return in, nil
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return in, err
		}
	}
	f, err := m.cfg.Directorio.Ejecutar(ctx, argos.EntradaLeerDirectorio{RefClienteExterno: in.ClienteExterno.RefClienteExterno})
	if err != nil {
		return in, err
	}
	in.externo = &f
	return in, nil
}

// copiaExterna arma la fila de §16.1 con la ficha leída. La dirección y la referencia no están en la
// tabla: no hay dónde guardarlas.
func copiaExterna(f argos.FichaDirectorio, servicioID *int64) soportebd.GuardarClienteExternoParams {
	telefono := f.Movil
	if telefono == nil {
		telefono = f.Telefono
	}
	p := soportebd.GuardarClienteExternoParams{
		ServidorUid: f.ServidorUID, EmpresaRemotaID: f.Empresa.ID, ClienteRemotoID: f.ClienteID, ServidorNombre: f.ServidorNombre,
		EmpresaNombre: f.Empresa.Nombre, Codigo: &f.Codigo, Nombre: &f.Nombre, Tipo: f.Tipo, Zona: f.Zona, Municipio: f.Municipio,
		Telefono: telefono, Correo: f.Correo, ServicioRemotoID: servicioID, LeidoEn: f.LeidoEn.UTC().Truncate(time.Microsecond),
	}
	if s := servicioDe(f, servicioID); s != nil {
		p.ServicioCodigo, p.ServicioPlan, p.ServicioEstado = &s.Codigo, s.Plan, s.Estado
	}
	return p
}

func servicioDe(f argos.FichaDirectorio, id *int64) *argos.ServicioDirectorio {
	if id == nil {
		return nil
	}
	i := slices.IndexFunc(f.Servicios, func(s argos.ServicioDirectorio) bool { return s.ID == *id })
	if i < 0 {
		return nil
	}
	return &f.Servicios[i]
}

// externoParaCrear valida el pedido dentro del caso y arma la copia (nil sin cliente externo).
func externoParaCrear(ctx context.Context, in EntradaCrearTicket) (*soportebd.GuardarClienteExternoParams, error) {
	if in.seguimiento != nil {
		return copiaDeSeguimiento(ctx, in)
	}
	if in.ClienteExterno == nil {
		return nil, nil
	}
	if err := permitirExterno(ctx, in); err != nil {
		return nil, err
	}
	pedido, f := in.ClienteExterno, in.externo
	// Sin la lectura del servidor (o con la de otra ficha) no se crea: nunca se confía en quien llama.
	if f == nil || !strings.EqualFold(f.ServidorUID.String(), pedido.ServidorUID) || f.Empresa.ID != pedido.EmpresaID || f.ClienteID != pedido.ClienteID {
		return nil, nucleo.NoDisponible("No se pudo leer el cliente en su servidor")
	}
	if pedido.ServicioID != nil && servicioDe(*f, pedido.ServicioID) == nil {
		msg := "El servicio no es de ese cliente"
		if f.Nivel != argos.NivelDirectorioServicios {
			msg = "Tu alcance en ese servidor no permite ver sus servicios: crea el ticket sin servicio"
		}
		return nil, nucleo.Validacion(nucleo.ErrorCampo{Field: "clienteExterno.servicioId", Message: msg, Rule: "servicio"})
	}
	p := copiaExterna(*f, pedido.ServicioID)
	return &p, nil
}

// externoDelCerrado: la copia que hereda el ticket nuevo cuando el contacto de un ticket externo cerrado
// responde por correo. nil si no toca: el cerrado no es externo, quien escribe no es su contacto o no está
// verificado (no se le cuelga la ficha de otra persona), o su servidor ya dijo que el cliente no existe. El
// ticket cerrado ya está bloqueado: una anonimización a la vez espera, y después también ve el nuevo.
func externoDelCerrado(ctx context.Context, q *soportebd.Queries, cerrado *soportebd.SoporteTicket, e soportebd.SoporteCorreosEntrante) (*soportebd.SoporteTicketClienteExterno, error) {
	if cerrado == nil || !cerrado.ClienteExterno || remitenteNoAutorizado(*cerrado, e) != "" {
		return nil, nil
	}
	c, err := q.ClienteExternoParaActualizar(ctx, cerrado.ID)
	if err != nil || c.AnonimizadoEn != nil {
		return nil, err
	}
	return &c, nil
}

// copiaDeSeguimiento repite la copia del ticket cerrado, con su leido_en: no se leyó de nuevo.
func copiaDeSeguimiento(ctx context.Context, in EntradaCrearTicket) (*soportebd.GuardarClienteExternoParams, error) {
	if err := esSistema(ctx); err != nil {
		return nil, err
	}
	if in.ClienteExterno != nil || in.ClienteID != nil || in.ServicioID != nil {
		return nil, nucleo.ErrorInterno()
	}
	c := in.seguimiento
	return &soportebd.GuardarClienteExternoParams{
		ServidorUid: c.ServidorUid, EmpresaRemotaID: c.EmpresaRemotaID, ClienteRemotoID: c.ClienteRemotoID, ServidorNombre: c.ServidorNombre,
		EmpresaNombre: c.EmpresaNombre, Codigo: c.Codigo, Nombre: c.Nombre, Tipo: c.Tipo, Zona: c.Zona, Municipio: c.Municipio,
		Telefono: c.Telefono, Correo: c.Correo, ServicioRemotoID: c.ServicioRemotoID, ServicioCodigo: c.ServicioCodigo,
		ServicioPlan: c.ServicioPlan, ServicioEstado: c.ServicioEstado, LeidoEn: c.LeidoEn,
	}, nil
}

// contactoCopiado son los datos de la copia que van al contacto del ticket (lista, búsqueda, respuesta por
// correo y órdenes usan el contacto).
type contactoCopiado struct{ nombre, telefono, correo *string }

func contactoDeCopia(nombre, telefono, correo *string) contactoCopiado {
	if nombre != nil {
		if r := []rune(*nombre); len(r) > 120 {
			n := strings.TrimSpace(string(r[:120]))
			nombre = &n
		}
	}
	return contactoCopiado{nombre: nombre, telefono: telefono, correo: correo}
}

// completar llena lo que la persona no escribió.
func (c contactoCopiado) completar(e *EntradaContacto) {
	for _, x := range []struct {
		en   **string
		dato *string
	}{{&e.Nombre, c.nombre}, {&e.Telefono, c.telefono}, {&e.Correo, c.correo}} {
		if *x.en == nil {
			*x.en = x.dato
		}
	}
}

func mismoTexto(a, b *string) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

// reemplazar cambia en el contacto del ticket los datos que siguen siendo los de la copia anterior. Un
// dato distinto lo cambió una persona: no se toca. Devuelve los campos que cambiaron.
func (c contactoCopiado) reemplazar(f *soportebd.SoporteTicket, nuevo contactoCopiado) []string {
	campos := []string{}
	for _, x := range []struct {
		campo           string
		en              **string
		anterior, ahora *string
	}{
		{"contacto_nombre", &f.ContactoNombre, c.nombre, nuevo.nombre},
		{"contacto_telefono", &f.ContactoTelefono, c.telefono, nuevo.telefono},
		{"contacto_correo", &f.ContactoCorreo, c.correo, nuevo.correo},
	} {
		if mismoTexto(*x.en, x.anterior) && !mismoTexto(x.anterior, x.ahora) {
			*x.en = x.ahora
			campos = append(campos, x.campo)
		}
	}
	return campos
}

// sinDatosPersonales: el ticket como queda en auditoria.cambios si es de un cliente externo. La auditoría
// no se puede borrar: los datos de esa persona no entran, para que la anonimización sea real.
func sinDatosPersonales(f soportebd.SoporteTicket) soportebd.SoporteTicket {
	if !f.ClienteExterno {
		return f
	}
	for _, p := range []**string{&f.ContactoNombre, &f.ContactoTelefono, &f.ContactoCorreo} {
		if *p != nil {
			*p = ptr(auditoria.Mascara)
		}
	}
	return f
}

// Fusionar --------------------------------------------------------------------------------------------

// fusionMismoCliente: con un cliente externo de por medio, el duplicado (que se cierra) solo se junta con:
//   - externo → externo, de la misma ficha (servidor, empresa y cliente): el 877 de otro servidor no es el
//     clienteId 877;
//   - normal sin cliente ni órdenes → externo: el normal queda cerrado y cerrado es final.
//
// Un externo nunca se fusiona en uno normal: el caso seguiría en un ticket que sí acepta órdenes, con la
// dirección de una persona de otro servidor.
func fusionMismoCliente(ctx context.Context, q *soportebd.Queries, origen, destino soportebd.SoporteTicket) error {
	if !origen.ClienteExterno && !destino.ClienteExterno {
		return nil
	}
	if !destino.ClienteExterno {
		return fusionInvalida(origen.Numero + " es de un cliente de otro servidor Argos (solo atención) y " + destino.Numero +
			" no: fusiona al revés, o ciérralo aparte")
	}
	for _, x := range []soportebd.SoporteTicket{origen, destino} {
		hay, err := q.TicketTieneOrdenes(ctx, x.ID)
		if err != nil {
			return err
		}
		if hay {
			return fusionInvalida(x.Numero + " tiene órdenes de trabajo y el otro ticket es de un cliente de otro servidor Argos (solo atención)")
		}
	}
	distintos := fusionInvalida("Los tickets son de clientes distintos (uno es de otro servidor Argos)")
	if !origen.ClienteExterno {
		if origen.ClienteID != nil {
			return distintos
		}
		return nil
	}
	fs, err := q.ClientesExternosDeTickets(ctx, []int64{origen.ID, destino.ID})
	if err != nil {
		return err
	}
	if len(fs) != 2 || fs[0].ServidorUid != fs[1].ServidorUid || fs[0].EmpresaRemotaID != fs[1].EmpresaRemotaID || fs[0].ClienteRemotoID != fs[1].ClienteRemotoID {
		return distintos
	}
	return nil
}

// Refrescar -------------------------------------------------------------------------------------------

// EntradaRefrescarExterno: POST /tickets/{id}/refrescar-cliente-externo.
type EntradaRefrescarExterno struct {
	ID int64 `path:"id" json:"id" minimum:"1"`
}

// Resultados de refrescar. Ninguno es un error: la copia siempre se puede ver.
const (
	RefrescoActualizado  = "actualizado"
	RefrescoVigente      = "vigente"
	RefrescoSinPermiso   = "sin_permiso"
	RefrescoNoDisponible = "no_disponible"
	RefrescoAnonimizado  = "anonimizado"
	// RefrescoFueraDeEmpresa no es no_disponible: el servidor respondió, y repetirlo enseguida no cambia nada.
	RefrescoFueraDeEmpresa = "fuera_de_empresa"
)

// RefrescoClienteExterno es la respuesta.
type RefrescoClienteExterno struct {
	Resultado string  `json:"resultado" enum:"actualizado,vigente,sin_permiso,no_disponible,anonimizado,fuera_de_empresa" doc:"actualizado: se leyó de su servidor. vigente: la copia tiene 15 minutos o menos. sin_permiso: quien mira no puede leerlo (sigue viendo la copia). no_disponible: no se pudo leer; la copia se conserva. anonimizado: ya no existe en su servidor. fuera_de_empresa: existe, pero ya no en esa empresa; la copia se conserva y no hace falta reintentar"`
	Detalle   *string `json:"detalle" nullable:"true" doc:"Por qué no se actualizó, para mostrar"`
	Ticket    Ticket  `json:"ticket"`
}

// RefrescadorExterno relee la ficha por su servidor_uid fuera de transacción y guarda lo que cambió.
type RefrescadorExterno struct {
	m       *Modulo
	ver     *auditoria.Caso[EntradaRefrescarExterno, externoLeido]
	guardar *auditoria.Caso[entradaGuardarExterno, Ticket]
}

type externoLeido struct {
	ticket Ticket
	copia  soportebd.SoporteTicketClienteExterno
}

type entradaGuardarExterno struct {
	ID     int64  `json:"id"`
	Cambio string `json:"cambio"`
	// inicio: cuándo empezó la lectura; una copia más nueva no se pisa.
	inicio time.Time
	ficha  *argos.FichaDirectorio
}

func (m *Modulo) nuevoRefrescadorExterno() *RefrescadorExterno {
	const accion = "tickets.refrescar_cliente_externo"
	return &RefrescadorExterno{m: m,
		ver: auditoria.Nuevo(auditoria.Caso[EntradaRefrescarExterno, externoLeido]{
			Accion: accion, Permiso: nucleo.PermTicketsVer, AuditarExito: soloLecturas[externoLeido],
			Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaRefrescarExterno) (externoLeido, error) {
				t.FijarEntidad("ticket", in.ID)
				q := soportebd.New(t)
				f, err := leer(ctx, q, in.ID)
				if err != nil {
					return externoLeido{}, err
				}
				fs, err := q.ClientesExternosDeTickets(ctx, []int64{f.ID})
				if err != nil {
					return externoLeido{}, err
				}
				if len(fs) == 0 {
					return externoLeido{}, nucleo.ReglaNegocio("ticket_sin_cliente_externo", "El ticket no es de un cliente de otro servidor Argos")
				}
				tk, err := unTicket(ctx, q, f, m.ahora())
				return externoLeido{ticket: tk, copia: fs[0]}, err
			},
		}),
		guardar: auditoria.Nuevo(auditoria.Caso[entradaGuardarExterno, Ticket]{
			Accion: accion, Permiso: nucleo.PermTicketsVer,
			Logica: func(ctx context.Context, t *auditoria.Tx, in entradaGuardarExterno) (Ticket, error) {
				switch {
				case in.Cambio == RefrescoFueraDeEmpresa:
					return m.marcarFueraDeEmpresa(ctx, t, in)
				case in.ficha == nil:
					return m.anonimizarExterno(ctx, t, in)
				}
				return m.actualizarExterno(ctx, t, in)
			},
		}),
	}
}

// Ejecutar refresca la copia si tiene más de 15 minutos y la persona puede leerla.
func (k *RefrescadorExterno) Ejecutar(ctx context.Context, in EntradaRefrescarExterno) (RefrescoClienteExterno, error) {
	v, err := k.ver.Ejecutar(ctx, in)
	if err != nil {
		return RefrescoClienteExterno{}, err
	}
	igual := func(resultado, detalle string) (RefrescoClienteExterno, error) {
		r := RefrescoClienteExterno{Resultado: resultado, Ticket: v.ticket}
		if detalle != "" {
			r.Detalle = &detalle
		}
		return r, nil
	}
	inicio := k.m.ahora()
	switch {
	case v.copia.AnonimizadoEn != nil:
		return igual(RefrescoAnonimizado, "El cliente ya no existe en su servidor")
	case inicio.Sub(v.copia.LeidoEn) <= VigenciaClienteExterno:
		return igual(RefrescoVigente, "")
	case argos.SoloPersonaDirectorio(ctx) != nil || !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesDirectorio)):
		return igual(RefrescoSinPermiso, "")
	case k.m.cfg.Directorio == nil:
		return igual(RefrescoNoDisponible, "El directorio de clientes de otros servidores no está disponible")
	case v.copia.FueraDeEmpresaEn != nil && inicio.Sub(*v.copia.FueraDeEmpresaEn) <= VigenciaClienteExterno:
		// Ya se preguntó hace poco: repetirlo no cambia nada.
		return igual(RefrescoFueraDeEmpresa, detalleFueraDeEmpresa)
	}
	f, err := k.m.cfg.Directorio.Ejecutar(ctx, argos.EntradaLeerDirectorio{RefClienteExterno: argos.RefClienteExterno{
		ServidorUID: v.copia.ServidorUid.String(), EmpresaID: v.copia.EmpresaRemotaID, ClienteID: v.copia.ClienteRemotoID}})
	guardar := entradaGuardarExterno{ID: in.ID, Cambio: RefrescoActualizado, inicio: inicio, ficha: &f}
	var p *nucleo.Problema
	switch {
	case err == nil:
	case !errors.As(err, &p):
		return RefrescoClienteExterno{}, err
	case p.Codigo() == argos.CodigoClienteExternoNoExiste:
		guardar.Cambio, guardar.ficha = RefrescoAnonimizado, nil
	case p.Codigo() == argos.CodigoClienteExternoFueraDeEmpresa:
		guardar.Cambio, guardar.ficha = RefrescoFueraDeEmpresa, nil
	case p.Status == http.StatusForbidden || p.Codigo() == "argos_sin_vinculo":
		return igual(RefrescoSinPermiso, p.Detail)
	default:
		return igual(RefrescoNoDisponible, p.Detail)
	}
	tk, err := k.guardar.Ejecutar(ctx, guardar)
	if err != nil {
		return RefrescoClienteExterno{}, err
	}
	// Lo que quedó, no lo que se pidió: otra sesión pudo anonimizar o refrescar mientras se leía.
	r := RefrescoClienteExterno{Resultado: RefrescoActualizado, Ticket: tk}
	if tk.ClienteExterno != nil && tk.ClienteExterno.Anonimizado {
		r.Resultado = RefrescoAnonimizado
		r.Detalle = ptr("El cliente ya no existe en su servidor: Iris borró sus datos de este ticket")
	} else if guardar.Cambio == RefrescoFueraDeEmpresa {
		r.Resultado, r.Detalle = RefrescoFueraDeEmpresa, ptr(detalleFueraDeEmpresa)
	}
	return r, nil
}

const detalleFueraDeEmpresa = "Este cliente ya no está en esa empresa de su servidor. Los datos son los últimos que leyó Iris"

// marcarFueraDeEmpresa anota cuándo respondió eso el servidor dueño. La copia, el contacto y leido_en no
// cambian, así que no hay evento.
func (m *Modulo) marcarFueraDeEmpresa(ctx context.Context, t *auditoria.Tx, in entradaGuardarExterno) (Ticket, error) {
	q := soportebd.New(t)
	f, err := tomar(ctx, t, q, in.ID, nucleo.PermTicketsVer, nil)
	if err != nil {
		return Ticket{}, err
	}
	if _, err := q.MarcarFueraDeEmpresa(ctx, soportebd.MarcarFueraDeEmpresaParams{TicketID: in.ID, FueraDeEmpresaEn: &in.inicio}); err != nil {
		return Ticket{}, err
	}
	return unTicket(ctx, q, f, m.ahora())
}

// emitirExterno: ticket.cliente_externo_cambiado, sin datos personales ni los ids del otro servidor.
func emitirExterno(t *auditoria.Tx, f soportebd.SoporteTicket, cambio string) error {
	return t.EmitirEnEmpresa("ticket.cliente_externo_cambiado", f.EmpresaID, map[string]any{"ticket_id": f.ID, "empresa_id": f.EmpresaID, "cambio": cambio})
}

func (m *Modulo) actualizarExterno(ctx context.Context, t *auditoria.Tx, in entradaGuardarExterno) (Ticket, error) {
	q := soportebd.New(t)
	f, err := tomar(ctx, t, q, in.ID, nucleo.PermTicketsVer, nil)
	if err != nil {
		return Ticket{}, err
	}
	antes, err := q.ClienteExternoParaActualizar(ctx, in.ID)
	if err != nil {
		return Ticket{}, err
	}
	// Otra sesión ya lo refrescó, o lo anonimizó, mientras se leía.
	if antes.AnonimizadoEn != nil || antes.LeidoEn.After(in.inicio) {
		return unTicket(ctx, q, f, m.ahora())
	}
	p := copiaExterna(*in.ficha, antes.ServicioRemotoID)
	// La ficha tiene que ser la misma: el trío no cambia nunca.
	if p.ServidorUid != antes.ServidorUid || p.EmpresaRemotaID != antes.EmpresaRemotaID || p.ClienteRemotoID != antes.ClienteRemotoID {
		return Ticket{}, nucleo.ErrorInterno()
	}
	// Lo que el nivel leído no trae se conserva de la copia anterior (otra persona pudo leer más).
	if in.ficha.Nivel != argos.NivelDirectorioServicios {
		p.ServicioCodigo, p.ServicioPlan, p.ServicioEstado = antes.ServicioCodigo, antes.ServicioPlan, antes.ServicioEstado
	}
	if !in.ficha.TraeTelefono {
		p.Telefono = antes.Telefono
	}
	if !in.ficha.TraeCorreo {
		p.Correo = antes.Correo
	}
	despues, err := q.ActualizarClienteExterno(ctx, soportebd.ActualizarClienteExternoParams{
		TicketID: in.ID, ServidorNombre: p.ServidorNombre, EmpresaNombre: p.EmpresaNombre, Codigo: p.Codigo, Nombre: p.Nombre, Tipo: p.Tipo,
		Zona: p.Zona, Municipio: p.Municipio, Telefono: p.Telefono, Correo: p.Correo, ServicioCodigo: p.ServicioCodigo,
		ServicioPlan: p.ServicioPlan, ServicioEstado: p.ServicioEstado, LeidoEn: p.LeidoEn,
	})
	if err != nil {
		return Ticket{}, err
	}
	campos := camposDistintos(antes, despues)
	contacto := contactoDeCopia(antes.Nombre, antes.Telefono, antes.Correo).reemplazar(&f, contactoDeCopia(despues.Nombre, despues.Telefono, despues.Correo))
	if len(contacto) > 0 {
		if f, err = q.FijarContactoTicket(ctx, soportebd.FijarContactoTicketParams{ID: f.ID, ContactoNombre: f.ContactoNombre,
			ContactoTelefono: f.ContactoTelefono, ContactoCorreo: f.ContactoCorreo}); err != nil {
			return Ticket{}, err
		}
	}
	// Solo los nombres de los campos: nunca los valores.
	t.Anotar(map[string]any{"campos": append(campos, contacto...)})
	if len(campos)+len(contacto) > 0 {
		if err := emitirExterno(t, f, RefrescoActualizado); err != nil {
			return Ticket{}, err
		}
	}
	return unTicket(ctx, q, f, m.ahora())
}

func camposDistintos(a, b soportebd.SoporteTicketClienteExterno) []string {
	campos := []string{}
	for _, x := range []struct {
		campo string
		a, b  *string
	}{
		{"servidor_nombre", &a.ServidorNombre, &b.ServidorNombre}, {"empresa_nombre", &a.EmpresaNombre, &b.EmpresaNombre},
		{"codigo", a.Codigo, b.Codigo}, {"nombre", a.Nombre, b.Nombre}, {"tipo", a.Tipo, b.Tipo}, {"zona", a.Zona, b.Zona},
		{"municipio", a.Municipio, b.Municipio}, {"telefono", a.Telefono, b.Telefono}, {"correo", a.Correo, b.Correo},
		{"servicio_codigo", a.ServicioCodigo, b.ServicioCodigo}, {"servicio_plan", a.ServicioPlan, b.ServicioPlan},
		{"servicio_estado", a.ServicioEstado, b.ServicioEstado},
	} {
		if !mismoTexto(x.a, x.b) {
			campos = append(campos, x.campo)
		}
	}
	return campos
}

// numerosE164: los números de un campo de teléfono, como los guardan las llamadas.
func numerosE164(campo *string) []string {
	out := []string{}
	if campo != nil {
		for _, t := range formato.Telefonos("telefono", *campo) {
			if t.E164 != nil {
				out = append(out, *t.E164)
			}
		}
	}
	return out
}

// anonimizarExterno: el servidor dueño dijo que la ficha ya no existe. Borra los datos de todos los
// tickets con copia de esa ficha (el trío completo) leída antes, y el contacto que se copió de ella. Un
// contacto que una persona cambió a mano se conserva.
func (m *Modulo) anonimizarExterno(ctx context.Context, t *auditoria.Tx, in entradaGuardarExterno) (Ticket, error) {
	q := soportebd.New(t)
	ahora := m.ahora()
	// El acceso se comprueba en el ticket desde el que se pidió, sin candado: los candados van en orden de
	// id sobre todos los tickets de la ficha.
	t.FijarEntidad("ticket", in.ID)
	f, err := leer(ctx, q, in.ID)
	if err != nil {
		return Ticket{}, err
	}
	t.FijarEmpresa(deref(f.EmpresaID))
	ref, err := q.ClientesExternosDeTickets(ctx, []int64{in.ID})
	if err != nil || len(ref) == 0 {
		return Ticket{}, err
	}
	hechos, total := []int64{}, 0 // hechos: solo los de la empresa de quien refrescó
	// Hasta que no quede ninguno: mientras se espera el candado de uno cerrado, un correo puede abrir su
	// seguimiento con la misma copia (externoDelCerrado), y la primera lectura no lo vio.
	for {
		tickets, err := q.TicketsDelClienteExterno(ctx, soportebd.TicketsDelClienteExternoParams{ServidorUid: ref[0].ServidorUid,
			EmpresaRemotaID: ref[0].EmpresaRemotaID, ClienteRemotoID: ref[0].ClienteRemotoID, LeidaAntes: in.inicio})
		if err != nil {
			return Ticket{}, err
		}
		if len(tickets) == 0 {
			break
		}
		for _, x := range tickets {
			copia, err := q.ClienteExternoParaActualizar(ctx, x.ID)
			if err != nil {
				return Ticket{}, err
			}
			if copia.AnonimizadoEn != nil || copia.LeidoEn.After(in.inicio) {
				continue
			}
			if len(contactoDeCopia(copia.Nombre, copia.Telefono, copia.Correo).reemplazar(&x, contactoCopiado{})) > 0 {
				if x, err = q.FijarContactoTicket(ctx, soportebd.FijarContactoTicketParams{ID: x.ID, ContactoNombre: x.ContactoNombre,
					ContactoTelefono: x.ContactoTelefono, ContactoCorreo: x.ContactoCorreo}); err != nil {
					return Ticket{}, err
				}
			}
			if _, err := q.AnonimizarClienteExterno(ctx, soportebd.AnonimizarClienteExternoParams{TicketID: x.ID, AnonimizadoEn: &ahora}); err != nil {
				return Ticket{}, err
			}
			// Los correos que se le mandaron y los que mandó: sin su dirección ni su nombre. El de un contacto que
			// una persona puso a mano se conserva.
			correos, err := q.BorrarDestinatariosTicket(ctx, soportebd.BorrarDestinatariosTicketParams{TicketID: x.ID, Conservar: x.ContactoCorreo})
			if err != nil {
				return Ticket{}, err
			}
			if copia.Correo != nil && !mismoTexto(copia.Correo, x.ContactoCorreo) {
				correos = append(correos, *copia.Correo)
			}
			if err := q.BorrarRemitentesTicket(ctx, soportebd.BorrarRemitentesTicketParams{TicketID: x.ID, Correos: noNulo(correos), Conservar: x.ContactoCorreo,
				Autor: autorAnonimo, Nota: notaCorreoAnonima}); err != nil {
				return Ticket{}, err
			}
			if err := q.BorrarNumerosLlamadasTicket(ctx, soportebd.BorrarNumerosLlamadasTicketParams{TicketID: x.ID, Numeros: numerosE164(copia.Telefono),
				Conservar: numerosE164(x.ContactoTelefono)}); err != nil {
				return Ticket{}, err
			}
			if _, err := mensajeSistema(ctx, q, x, false, "El cliente ya no existe en su servidor Argos: Iris borró sus datos de este ticket."); err != nil {
				return Ticket{}, err
			}
			if err := emitirExterno(t, x, RefrescoAnonimizado); err != nil {
				return Ticket{}, err
			}
			total++
			if mismoID(x.EmpresaID, f.EmpresaID) {
				hechos = append(hechos, x.ID)
			}
		}
	}
	t.Anotar(map[string]any{"anonimizados": hechos, "total": total})
	if f, err = q.TicketPorID(ctx, in.ID); err != nil {
		return Ticket{}, err
	}
	return unTicket(ctx, q, f, ahora)
}
