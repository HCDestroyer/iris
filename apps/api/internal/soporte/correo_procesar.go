package soporte

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	soportebd "github.com/HCDestroyer/iris/apps/api/internal/soporte/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/soporte/correo"
)

// Proceso de un correo guardado (job soporte.procesar_correos, único por buzón, en orden de
// llegada; cada correo en su transacción y una sola vez: estado pendiente → procesado | ignorado
// | error):
//
//   - Autorespuestas y rebotes (Auto-Submitted, Precedence bulk/junk/list/auto_reply,
//     X-Autoreply, MAILER-DAEMON, multipart/report, Return-Path <>) y correos del propio buzón:
//     ignorado.
//   - Ticket existente si In-Reply-To/References apuntan a un correo de ese hilo (una respuesta
//     que enviamos o un correo ya ligado) o si el asunto trae el número ([TK-000123]) y el
//     remitente es el contacto del ticket. El ticket debe ser de la misma empresa del buzón (si
//     no, se trata como correo nuevo). Si se fusionó, va al destino; si está cerrado, se abre uno
//     nuevo que lo menciona. Si el cerrado es de un cliente de otro servidor Argos y escribe su
//     contacto verificado, el nuevo es de ese mismo cliente (solo atención).
//   - En ese ticket (el destino, tras una fusión), solo el contacto del ticket (dirección
//     normalizada) con el remitente verificado (Authentication-Results del authserv_id del
//     buzón: ver correo.Verificar) entra como mensaje público del cliente y cambia el estado:
//     en_espera → abierto (reanuda), resuelto → abierto (reabre). Cualquier otro (un tercero en
//     CC, un reenvío, un From falsificado o sin verificar) queda como nota interna «correo de X
//     no verificado / no es el contacto»: no cambia estado, ni contacto, ni destinatario de las
//     respuestas (que siempre es el contacto: correo_salida.go).
//   - Si no: ticket nuevo con origen correo, empresa, categoría y prioridad del buzón, y el
//     remitente como contacto (sin conector con lectura por correo en Argos no se identifica al
//     cliente: queda el contacto a mano). Si el remitente no está verificado, el ticket queda
//     con contacto_verificado = false (el panel lo muestra).
//   - Un correo truncado (tamaño o límites MIME: limite) entra igual con una nota que lo dice.
//   - Una regla de negocio que impide crear (p. ej. el buzón quedó sin empresa al registrar
//     empresas) deja el correo en error con el motivo; un error de base se reintenta.

var numeroEnAsunto = regexp.MustCompile(`\[(TK-\d{6,})\]`)

// EntradaProcesarCorreo es la entrada de correos.procesar (acción interna del worker).
type EntradaProcesarCorreo struct {
	ID int64 `json:"correoId"`
}

// ResultadoProcesarCorreo dice qué se hizo con el correo.
type ResultadoProcesarCorreo struct {
	Estado    string  `json:"estado"`
	Resultado *string `json:"resultado"`
	TicketID  *int64  `json:"ticketId"`
	MensajeID *int64  `json:"mensajeId"`
	Motivo    *string `json:"motivo"`
}

func aResultadoCorreo(e soportebd.SoporteCorreosEntrante) ResultadoProcesarCorreo {
	return ResultadoProcesarCorreo{Estado: e.Estado, Resultado: e.Resultado, TicketID: e.TicketID, MensajeID: e.MensajeID, Motivo: e.Motivo}
}

func (m *Modulo) nuevoProcesarCorreo() *auditoria.Caso[EntradaProcesarCorreo, ResultadoProcesarCorreo] {
	return auditoria.Nuevo(auditoria.Caso[EntradaProcesarCorreo, ResultadoProcesarCorreo]{
		Accion: "correos.procesar",
		Acceso: auditoria.Autenticado,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaProcesarCorreo) (ResultadoProcesarCorreo, error) {
			if err := esSistema(ctx); err != nil {
				return ResultadoProcesarCorreo{}, err
			}
			q := soportebd.New(t)
			t.FijarEntidad("correo_entrante", in.ID)
			e, err := q.CorreoEntranteParaProcesar(ctx, in.ID)
			if err != nil {
				return ResultadoProcesarCorreo{}, err
			}
			t.FijarEmpresa(deref(e.EmpresaID))
			if e.Estado != "pendiente" {
				t.Anotar(map[string]any{"repetida": true})
				return aResultadoCorreo(e), nil
			}
			b, err := q.BuzonPorID(ctx, e.BuzonID)
			if err != nil {
				return ResultadoProcesarCorreo{}, err
			}
			r, err := m.procesarCorreo(ctx, t, q, b, e)
			var p *nucleo.Problema
			if errors.As(err, &p) && p.Status < 500 {
				// Regla de negocio: no se arregla reintentando. Queda en error con su motivo.
				r = ResultadoProcesarCorreo{Estado: "error", Motivo: ptr(correo.Recortar(p.Codigo()+": "+p.Detail, 500))}
			} else if err != nil {
				return ResultadoProcesarCorreo{}, err
			}
			if err := q.CerrarCorreoEntrante(ctx, soportebd.CerrarCorreoEntranteParams{
				ID: e.ID, Estado: r.Estado, Resultado: r.Resultado, Motivo: r.Motivo, TicketID: r.TicketID,
				MensajeID: r.MensajeID, Ahora: ptr(m.ahora()),
			}); err != nil {
				return ResultadoProcesarCorreo{}, err
			}
			t.Anotar(map[string]any{"estado": r.Estado, "resultado": r.Resultado, "ticket_id": r.TicketID, "motivo": r.Motivo})
			return r, t.Emitir("correo.recibido", map[string]any{
				"correo_id": e.ID, "buzon_id": e.BuzonID, "estado": r.Estado, "resultado": r.Resultado,
				"ticket_id": r.TicketID, "mensaje_id": r.MensajeID, "motivo": r.Motivo,
			})
		},
	})
}

func (m *Modulo) procesarCorreo(ctx context.Context, t *auditoria.Tx, q *soportebd.Queries, b soportebd.SoporteBuzon, e soportebd.SoporteCorreosEntrante) (ResultadoProcesarCorreo, error) {
	ignorado := func(motivo string) (ResultadoProcesarCorreo, error) {
		return ResultadoProcesarCorreo{Estado: "ignorado", Motivo: &motivo}, nil
	}
	switch {
	case e.Automatico != nil:
		return ignorado("automatico: " + *e.Automatico)
	case strings.EqualFold(e.Remitente, b.Correo):
		return ignorado("remitente_propio")
	}
	ticket, cerrado, err := m.ticketDelCorreo(ctx, q, b, e)
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	if ticket != nil {
		if motivo := remitenteNoAutorizado(*ticket, e); motivo != "" {
			return m.notaDelCorreo(ctx, t, q, *ticket, e, motivo)
		}
		return m.respuestaDelCliente(ctx, t, q, *ticket, e)
	}
	return m.ticketDesdeCorreo(ctx, t, q, b, e, cerrado)
}

// ticketDelCorreo busca el ticket al que responde el correo (FOR UPDATE). cerrado es el ticket
// cerrado al que respondía, también bloqueado (el nuevo lo menciona y puede seguir su cliente externo).
func (m *Modulo) ticketDelCorreo(ctx context.Context, q *soportebd.Queries, b soportebd.SoporteBuzon, e soportebd.SoporteCorreosEntrante) (abierto, cerrado *soportebd.SoporteTicket, err error) {
	var id int64
	ids := append([]string{}, e.Referencias...)
	if e.InReplyTo != nil {
		ids = append(ids, *e.InReplyTo)
	}
	if len(ids) > 0 {
		v, err := q.TicketDeHilo(ctx, soportebd.TicketDeHiloParams{BuzonID: b.ID, Ids: ids})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, err
		}
		id = v
	}
	if id == 0 {
		// Por número en el asunto, solo si lo manda el contacto del ticket (cualquiera puede
		// escribir [TK-…] en un asunto).
		if n := numeroEnAsunto.FindStringSubmatch(e.Asunto); n != nil {
			f, err := q.TicketPorNumero(ctx, n[1])
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return nil, nil, err
			}
			if err == nil && esContacto(f, e.Remitente) {
				id = f.ID
			}
		}
	}
	for saltos := 0; id != 0 && saltos < 5; saltos++ {
		f, err := q.TicketPorIDParaActualizar(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, cerrado, nil
		}
		if err != nil {
			return nil, nil, err
		}
		// Un buzón nunca toca tickets de otra empresa.
		if !mismoID(f.EmpresaID, b.EmpresaID) {
			return nil, cerrado, nil
		}
		if f.Estado != EstadoCerrado {
			return &f, cerrado, nil
		}
		cerrado = &f
		if f.FusionadoEnID == nil {
			return nil, cerrado, nil
		}
		id = *f.FusionadoEnID
	}
	return nil, cerrado, nil
}

// textoDelCorreo arma el cuerpo del mensaje del cliente.
func textoDelCorreo(e soportebd.SoporteCorreosEntrante, sinCita bool) string {
	cuerpo := e.Cuerpo
	if sinCita {
		cuerpo = correo.QuitarCita(cuerpo)
	}
	if e.Truncado {
		cuerpo = notaTruncado(derefStr(e.Limite)) + "\n\n" + cuerpo
	}
	var adjuntos []correo.Adjunto
	_ = json.Unmarshal(e.Adjuntos, &adjuntos)
	if len(adjuntos) > 0 {
		lineas := []string{"", "Adjuntos del correo (no importados):"}
		for _, a := range adjuntos {
			nombre := a.Nombre
			if nombre == "" {
				nombre = "(sin nombre)"
			}
			lineas = append(lineas, fmt.Sprintf("- %s (%s, %d bytes)", nombre, a.Tipo, a.Tamano))
		}
		cuerpo += strings.Join(lineas, "\n")
	}
	if strings.TrimSpace(cuerpo) == "" {
		cuerpo = "(Correo sin texto)"
	}
	return correo.Recortar(strings.TrimSpace(cuerpo), maxCuerpoCorreo)
}

// notaTruncado explica por qué el correo no se importó completo.
func notaTruncado(limite string) string {
	switch limite {
	case correo.LimiteMIMEAnidado, correo.LimitePartes, correo.LimiteProfundidad:
		return "(El correo tiene una estructura MIME demasiado compleja (" + limite + ") y no se importó completo; revísalo en el buzón.)"
	case correo.LimiteBytes:
		return "(El correo es demasiado grande para analizarlo completo; se importó solo el principio. Revísalo en el buzón.)"
	case correo.LimiteTiempo:
		return "(El análisis del correo superó el tiempo máximo y no se importó completo; revísalo en el buzón.)"
	}
	return "(El correo superó el tamaño máximo y no se importó su contenido; revísalo en el buzón.)"
}

// normalizarCorreo deja una dirección comparable: sin nombre ni <>, sin espacios y en
// minúsculas. Vacío si no es una dirección.
func normalizarCorreo(s string) string {
	s = strings.TrimSpace(s)
	if d, err := mail.ParseAddress(s); err == nil {
		s = d.Address
	}
	s = strings.ToLower(strings.TrimSpace(s))
	if !strings.Contains(s, "@") {
		return ""
	}
	return s
}

// esContacto: el remitente es el contacto del ticket (dirección normalizada).
func esContacto(f soportebd.SoporteTicket, remitente string) bool {
	c := normalizarCorreo(derefStr(f.ContactoCorreo))
	return c != "" && c == normalizarCorreo(remitente)
}

// remitenteNoAutorizado dice por qué el correo no puede actuar como el cliente en el ticket
// (vacío = sí puede): debe ser el contacto y estar verificado.
func remitenteNoAutorizado(f soportebd.SoporteTicket, e soportebd.SoporteCorreosEntrante) string {
	if !esContacto(f, e.Remitente) {
		return "remitente_no_es_contacto"
	}
	if !e.Verificado {
		return "remitente_no_verificado"
	}
	return ""
}

// notaDelCorreo guarda el correo como nota interna del ticket: no cambia estado, contacto ni
// destinatarios, y no emite ticket.respondido (no es un mensaje del cliente).
func (m *Modulo) notaDelCorreo(ctx context.Context, t *auditoria.Tx, q *soportebd.Queries, f soportebd.SoporteTicket, e soportebd.SoporteCorreosEntrante, motivo string) (ResultadoProcesarCorreo, error) {
	t.FijarEmpresa(deref(f.EmpresaID))
	porque := "no es el contacto del ticket"
	if motivo == "remitente_no_verificado" {
		porque = "no verificado (el servidor de correo no autenticó el remitente)"
	}
	cuerpo := correo.Recortar("Correo de "+e.Remitente+" "+porque+": se guarda como nota interna, no cambia el estado "+
		"y no recibe las respuestas.\n\n"+textoDelCorreo(e, true), maxCuerpoCorreo)
	msj, err := q.CrearNotaCorreo(ctx, soportebd.CrearNotaCorreoParams{
		TicketID: f.ID, EmpresaID: f.EmpresaID, AutorNombre: autorDelCorreo(e), Cuerpo: cuerpo,
	})
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	return ResultadoProcesarCorreo{Estado: "procesado", Resultado: ptr("nota_interna"), TicketID: &f.ID, MensajeID: &msj.ID, Motivo: &motivo}, nil
}

func autorDelCorreo(e soportebd.SoporteCorreosEntrante) string {
	if e.RemitenteNombre != "" {
		return correo.Recortar(e.RemitenteNombre+" <"+e.Remitente+">", 300)
	}
	return e.Remitente
}

// respuestaDelCliente agrega el correo como mensaje público del cliente y aplica la regla de
// estado: en_espera → abierto (reanuda) y resuelto → abierto (reabre).
func (m *Modulo) respuestaDelCliente(ctx context.Context, t *auditoria.Tx, q *soportebd.Queries, antes soportebd.SoporteTicket, e soportebd.SoporteCorreosEntrante) (ResultadoProcesarCorreo, error) {
	f, motivo, err := m.reactivarPorCliente(ctx, t, q, antes, "correo")
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	msj, err := q.CrearMensajeCliente(ctx, soportebd.CrearMensajeClienteParams{
		TicketID: f.ID, EmpresaID: f.EmpresaID, AutorNombre: autorDelCorreo(e), Canal: "correo", Cuerpo: textoDelCorreo(e, true),
	})
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	if err := cambioDeEstado(ctx, t, q, antes, f, motivo); err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	return ResultadoProcesarCorreo{Estado: "procesado", Resultado: ptr("respuesta"), TicketID: &f.ID, MensajeID: &msj.ID}, nil
}

// asuntoDelCorreo deja un asunto válido para el ticket (3 a 200 caracteres).
func asuntoDelCorreo(e soportebd.SoporteCorreosEntrante) string {
	a := strings.TrimSpace(e.Asunto)
	if len([]rune(a)) < 3 {
		a = "Correo de " + e.Remitente
	}
	return correo.Recortar(a, 200)
}

// ticketDesdeCorreo crea el ticket (tickets.crear anidado, origen correo) y le agrega el correo
// como primer mensaje del cliente.
func (m *Modulo) ticketDesdeCorreo(ctx context.Context, t *auditoria.Tx, q *soportebd.Queries, b soportebd.SoporteBuzon, e soportebd.SoporteCorreosEntrante, cerrado *soportebd.SoporteTicket) (ResultadoProcesarCorreo, error) {
	contacto := &EntradaContacto{Correo: &e.Remitente}
	if e.RemitenteNombre != "" {
		contacto.Nombre = ptr(correo.Recortar(e.RemitenteNombre, 120))
	}
	asunto := asuntoDelCorreo(e)
	seguimiento, err := externoDelCerrado(ctx, q, cerrado, e)
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	if seguimiento != nil {
		if len([]rune(strings.TrimSpace(e.Asunto))) < 3 {
			// Sin asunto, Iris no escribe la dirección: ni el asunto ni la auditoría se borran al anonimizar.
			asunto = "Seguimiento de " + cerrado.Numero
		}
		// El contacto del cerrado, no el nombre que trae el correo: así, si su servidor dice que ya no
		// existe, la anonimización reconoce lo que se copió de la ficha.
		contacto = &EntradaContacto{Nombre: cerrado.ContactoNombre, Telefono: cerrado.ContactoTelefono, Correo: cerrado.ContactoCorreo}
	}
	tk, err := m.CrearTicket.Ejecutar(ctx, EntradaCrearTicket{
		EmpresaID: b.EmpresaID, CategoriaID: b.CategoriaID, Prioridad: b.Prioridad, Origen: "correo",
		Asunto: asunto, Contacto: contacto, seguimiento: seguimiento,
	})
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	if !e.Verificado {
		// Puede entrar sin verificar (es un ticket nuevo: no toca a nadie más), pero marcado.
		if err := q.MarcarContactoNoVerificado(ctx, tk.ID); err != nil {
			return ResultadoProcesarCorreo{}, err
		}
	}
	cuerpo := textoDelCorreo(e, false)
	if cerrado != nil {
		cuerpo = correo.Recortar("(Seguimiento de "+cerrado.Numero+", que ya estaba cerrado.)\n\n"+cuerpo, maxCuerpoCorreo)
	}
	msj, err := q.CrearMensajeCliente(ctx, soportebd.CrearMensajeClienteParams{
		TicketID: tk.ID, EmpresaID: tk.EmpresaID, AutorNombre: autorDelCorreo(e), Canal: "correo", Cuerpo: cuerpo,
	})
	if err != nil {
		return ResultadoProcesarCorreo{}, err
	}
	return ResultadoProcesarCorreo{Estado: "procesado", Resultado: ptr("ticket_creado"), TicketID: &tk.ID, MensajeID: &msj.ID}, nil
}

// ProcesarCorreos procesa, en orden, todos los correos pendientes del buzón. Lo llama el worker
// (actor sistema). Si uno falla por un error que no es de negocio, se detiene (para no
// desordenar el hilo) y River reintenta.
func (m *Modulo) ProcesarCorreos(ctx context.Context, buzonID int64) (int, error) {
	q := soportebd.New(nucleo.BDDe(ctx))
	n := 0
	for {
		ids, err := q.CorreosPendientes(ctx, soportebd.CorreosPendientesParams{BuzonID: buzonID, Limite: 100})
		if err != nil {
			return n, err
		}
		if len(ids) == 0 {
			return n, nil
		}
		for _, id := range ids {
			if _, err := m.ProcesarCorreo.Ejecutar(ctx, EntradaProcesarCorreo{ID: id}); err != nil {
				return n, err
			}
			n++
		}
	}
}
