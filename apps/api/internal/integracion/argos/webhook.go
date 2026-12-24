package argos

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	argosbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Webhooks Argos → Iris (§2.3): los recibe el núcleo de conectores (conector.RecibirWebhook:
// firma, ventana, deduplicación por el id firmado, integracion.entrantes) y encola
// ArgsProcesarEntrante. Aquí se procesan: se relee de Argos lo necesario y se refresca la
// instantánea o se emite el evento interno.

// payloadEntrante son los datos que Iris lee del payload de un webhook. Supuesto: ids planos
// (cliente_id, servicio_id) o anidados ({ cliente: { id } }, { servicio: { id, cliente_id } }).
type payloadEntrante struct {
	EmpresaID  *int64 `json:"empresa_id"`
	ClienteID  *int64 `json:"cliente_id"`
	ServicioID *int64 `json:"servicio_id"`
	ID         *int64 `json:"id"`
	Cliente    *Ref   `json:"cliente"`
	Servicio   *struct {
		ID        *int64 `json:"id"`
		ClienteID *int64 `json:"cliente_id"`
	} `json:"servicio"`
	De string `json:"de"`
	A  string `json:"a"`
	// RouterID: router.eliminado y servicio.eliminado (0.3.1).
	RouterID *int64 `json:"router_id"`
	Router   *Ref   `json:"router"`
	// Campos: los que cambiaron en cliente.actualizado (0.3.1; solo nombres).
	Campos []string `json:"campos"`
}

func leerPayload(crudo []byte) payloadEntrante {
	var p payloadEntrante
	_ = conector.Decodificar(crudo, &p)
	return p
}

func (p payloadEntrante) cliente() *int64 {
	switch {
	case p.ClienteID != nil:
		return p.ClienteID
	case p.Cliente != nil && p.Cliente.ID != nil:
		return p.Cliente.ID
	case p.Servicio != nil && p.Servicio.ClienteID != nil:
		return p.Servicio.ClienteID
	}
	return nil
}

func (p payloadEntrante) servicio() *int64 {
	switch {
	case p.ServicioID != nil:
		return p.ServicioID
	case p.Servicio != nil && p.Servicio.ID != nil:
		return p.Servicio.ID
	}
	return p.ID
}

// Eventos que refrescan la instantánea (§2.3).
const (
	EventoClienteActualizado     = "cliente.actualizado"
	EventoServicioCreado         = "servicio.creado"
	EventoServicioConfigCambiada = "servicio.config_cambiada"
	EventoAsignacionCambiada     = "asignacion.cambiada"
	EventoServicioEstadoCambiado = "servicio.estado_cambiado"
)

// EventoServicioRetirado es el evento interno (outbox) que emite Iris cuando Argos avisa que un
// servicio pasó a retirado: gancho para que I2 proponga la orden de retiro (Fase 2).
const EventoServicioRetirado = "argos.servicio_retirado"

// Procesar un entrante (job) ---------------------------------------------------------------

// ResultadoEntrante dice qué se hizo con un webhook.
type ResultadoEntrante struct {
	EntranteID int64  `json:"entrante_id"`
	Resultado  string `json:"resultado"` // aplicado | ignorado | ya_procesado
}

type entradaAplicar struct {
	EntranteID int64  `json:"entrante_id"`
	ClienteID  *int64 `json:"cliente_id,omitempty"`
	ficha      *fichaArgos
	borrar     bool
	// retiro es el servicio releído de Argos cuando el webhook dice «a = retirado»: el evento
	// interno solo sale si Argos confirma el estado (el payload no se cree).
	retiro *ServicioArgos
	// eliminado: servicio o router que Argos eliminó (confirmado con un 404); omitido: por qué el
	// webhook se ignora sin leer Argos (va a la auditoría).
	eliminado *eliminacion
	omitido   string
	errArgos  error
	// Contrato 0.5.0: catálogo releído de Argos, traslado del webhook y si se avisa a campo que
	// cambiaron datos que copian las órdenes.
	catalogo      *cambioCatalogo
	traslado      *argosbd.GuardarTrasladoParams
	datosServicio *int64
	// comprobante: comprobante.aprobado o comprobante.rechazado (§7.2): se emite el evento interno.
	comprobante *comprobanteResuelto
	// promesa: promesa.creada, .cumplida, .incumplida o .cancelada (§7.4): se emite el evento interno.
	promesa *promesaCambiada
	// cuenta: cuenta_bancaria.cambiada (0.8.0 §7.8): la cuenta releída de Argos para la instantánea.
	cuenta *lecturaCuentas
	// e090: webhook de la 0.9.0 (instalacion.*, equipo.wifi_resuelto, servicio.bienvenida_cambiada,
	// factura.*, pago.*): se emite su evento interno.
	e090 *evento090
	// contactos: cliente.contactos_cambiados (0.10.0 §2.3): la caché de contactos del portal (§11.10) y
	// de la atención (§3.5).
	contactos *cambioContactos
	// red: caídas repetidas y falla general (0.13.0 §3.11), validadas: se emite el evento interno.
	red *eventoRed
	// equipos: inventario.equipo_cambiado o inventario.unidad_estado_cambiado (0.12.0 §2.3, B27):
	// estado e historial de las unidades.
	equipos *eventoEquipos
	// titular: servicio.titular_cambiado (0.10.0 §3.4.4): se emite el evento interno si la ficha
	// releída del titular nuevo lo confirma.
	titular *titularCambiado
	// corte: servicio.corte_manual_* (0.15.0 §13.2), validado: se emite argos.corte_manual.
	corte *eventoCorte
}

// ProcesarEntrante aplica un webhook guardado: lee de Argos lo que haga falta (fuera de
// transacción) y en un caso de uso refresca la instantánea, emite los eventos internos y marca
// el entrante procesado. Es idempotente: un entrante procesado no se vuelve a aplicar y el
// refresco es un upsert con la hora de lectura.
//
// Solo se refrescan clientes que ya están en la instantánea (los que Iris mostró alguna vez):
// el resto se marca «ignorado» y se leerá al abrir su ficha. Los eventos que aún no tienen
// efecto en Iris (inventario.equipo_por_recuperar, sesion.terminada…; Fase 2) quedan guardados
// como «ignorado».
type ProcesarEntrante struct {
	m       *Modulo
	aplicar *auditoria.Caso[entradaAplicar, ResultadoEntrante]
}

func nuevoProcesarEntrante(m *Modulo) *ProcesarEntrante {
	p := &ProcesarEntrante{m: m}
	p.aplicar = auditoria.Nuevo(auditoria.Caso[entradaAplicar, ResultadoEntrante]{
		Accion: "integraciones.procesar_webhook", Acceso: auditoria.Autenticado,
		AuditarExito: func(r ResultadoEntrante) bool { return r.Resultado != "ya_procesado" },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaAplicar) (ResultadoEntrante, error) {
			var causa string
			r, err := p.aplicarEn(ctx, t, in, &causa)
			if err != nil {
				causa = err.Error()
			}
			return r, err
		},
	})
	return p
}

func (p *ProcesarEntrante) aplicarEn(ctx context.Context, t *auditoria.Tx, in entradaAplicar, causa *string) (ResultadoEntrante, error) {
	q := argosbd.New(t)
	r := ResultadoEntrante{EntranteID: in.EntranteID}
	e, procesado, err := conector.TomarEntrante(ctx, t, in.EntranteID, causa)
	if err != nil {
		return r, err
	}
	if procesado {
		r.Resultado = "ya_procesado"
		return r, nil
	}
	if in.errArgos != nil {
		return r, in.errArgos
	}
	r.Resultado = "ignorado"
	if in.omitido != "" {
		t.Anotar(map[string]any{"omitido": in.omitido})
	}
	if in.eliminado != nil {
		// Candados del servicio eliminado y de los de la ficha, juntos y en orden de id (N3).
		ids := []int64{in.eliminado.ID}
		if in.ficha != nil && in.eliminado.Tipo == eliminadoServicio {
			ids = append(ids, in.ficha.idsServicios()...)
		}
		if err := bloquear(ctx, q, in.eliminado.Tipo, ids); err != nil {
			return r, err
		}
		// La lápida va antes que el refresco de la ficha: así la ficha no lo recrea.
		if err := aplicarEliminacion(ctx, t, q, e, *in.eliminado); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.comprobante != nil {
		if err := emitirComprobante(t, e, *in.comprobante); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.promesa != nil {
		if err := emitirPromesa(t, e, *in.promesa); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.e090 != nil {
		if err := emitir090(t, *in.e090); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.equipos != nil {
		if err := aplicarEquipos(ctx, t, q, *in.equipos); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.contactos != nil {
		cambio, err := aplicarContactos(ctx, t, q, e, *in.contactos)
		if err != nil {
			return r, err
		}
		if cambio {
			r.Resultado = "aplicado"
		}
	}
	if in.red != nil {
		if err := emitirRed(ctx, t, *in.red, e.ID, p.m.cfg.Encolar); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.corte != nil {
		if err := emitirCorte(t, *in.corte); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	if in.cuenta != nil {
		res, err := guardarCuentas(ctx, t, *in.cuenta)
		if err != nil {
			return r, err
		}
		if res.Cambiadas > 0 || res.Quitadas > 0 {
			r.Resultado = "aplicado"
		}
	}
	switch {
	case in.catalogo != nil:
		if err := aplicarCatalogo(ctx, t, q, *in.catalogo, p.m.cfg.Encolar); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	case in.traslado != nil:
		switch err := aplicarTraslado(ctx, t, q, *in.traslado); {
		case errors.Is(err, errSinCambios):
		case err != nil:
			return r, err
		default:
			r.Resultado = "aplicado"
		}
	}
	// servicio.titular_cambiado: el candado del servicio antes de guardar la ficha (MEDIA 2 de #280).
	titularAtrasado := false
	if in.titular != nil && in.errArgos == nil && in.omitido == "" {
		if titularAtrasado, err = bloquearTitular(ctx, q, in); err != nil {
			return r, err
		}
		if titularAtrasado && in.ficha != nil {
			// La ficha del titular del aviso atrasado no reescribe ese servicio (ya es de otro).
			in.ficha = in.ficha.sinServicio(*in.titular.ServicioID)
		}
	}
	switch {
	case in.borrar && in.ClienteID != nil:
		// Argos ya no tiene al cliente: sus copias en tickets y órdenes se anonimizan.
		if err := q.AnonimizarCopiasDeCliente(ctx, *in.ClienteID); err != nil {
			return r, err
		}
		if err := q.BorrarCliente(ctx, *in.ClienteID); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	case in.ficha != nil:
		if err := guardarFicha(ctx, t, q, *in.ficha); err != nil {
			return r, err
		}
		r.Resultado = "aplicado"
	}
	// Datos que copian las órdenes (0.5.0): campo marca las abiertas «dato de Argos cambió».
	switch e.Evento {
	case EventoServicioDatosCambiados:
		// Un servicio eliminado en Argos (omitido) no avisa a campo.
		if in.datosServicio != nil && in.omitido == "" {
			if err := emitirDatosCambiados(t, e, "servicio", leerPayload(e.Payload).cliente(), in.datosServicio); err != nil {
				return r, err
			}
			r.Resultado = "aplicado"
		}
	case EventoClienteActualizado:
		if c := clienteDelEvento(e); c != nil {
			if err := emitirDatosCambiados(t, e, "cliente", c, nil); err != nil {
				return r, err
			}
		}
	}
	if in.titular != nil && in.errArgos == nil && in.omitido == "" {
		emitido, err := emitirTitularCambiado(ctx, t, q, in, titularAtrasado)
		if err != nil {
			return r, err
		}
		if emitido {
			r.Resultado = "aplicado"
		}
	}
	if e.Evento == EventoServicioEstadoCambiado && strings.EqualFold(leerPayload(e.Payload).A, "retirado") {
		s := in.retiro
		if s == nil || !strings.EqualFold(strings.TrimSpace(s.Estado), "retirado") {
			// Argos no lo confirma (no existe o tiene otro estado): no se propone el retiro.
			t.Anotar(map[string]any{"retiro": "no_confirmado"})
		} else {
			if s.EmpresaID != 0 {
				t.FijarEmpresa(s.EmpresaID)
			}
			var clienteID *int64
			if s.ClienteID != 0 {
				clienteID = &s.ClienteID
			}
			if err := t.Emitir(EventoServicioRetirado, map[string]any{
				"servicio_id": s.ID, "cliente_id": clienteID, "de": leerPayload(e.Payload).De, "a": "retirado",
				"entrante_id": e.ID,
			}); err != nil {
				return r, err
			}
			r.Resultado = "aplicado"
		}
	}
	return r, conector.MarcarEntrante(ctx, t, e.ID, r.Resultado, nil)
}

// Ejecutar procesa el entrante. ctx necesita la base (nucleo.ConBD) y un actor (el worker usa
// el actor sistema).
func (p *ProcesarEntrante) Ejecutar(ctx context.Context, entranteID int64) (ResultadoEntrante, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return ResultadoEntrante{}, nucleo.ErrSinBD
	}
	q := argosbd.New(bd)
	e, err := conector.LeerEntrante(ctx, bd, entranteID)
	if err != nil {
		return ResultadoEntrante{}, err
	}
	in := entradaAplicar{EntranteID: e.ID}
	if e.ProcesadoEn != nil {
		return ResultadoEntrante{EntranteID: e.ID, Resultado: "ya_procesado"}, nil
	}
	datos := leerPayload(e.Payload)
	// 0.18.0 §2.5: una empresa que Iris no conoce (o retirada) relee las empresas una vez; si sigue
	// fuera del alcance, el webhook se descarta con motivo.
	if datos.EmpresaID != nil && *datos.EmpresaID > 0 {
		omitido, err := p.empresaDelWebhook(ctx, bd, e.ConectorID, *datos.EmpresaID, e.RecibidoEn)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		if omitido != "" {
			in.omitido = omitido
			return p.aplicar.Ejecutar(ctx, in)
		}
	}
	switch e.Evento {
	case EventoCatalogoCambiado:
		in.catalogo, in.omitido, in.errArgos = p.leerCatalogo(ctx, bd, e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoTrasladoEnviado, EventoTrasladoRecibido, EventoTrasladoCancelado:
		// El payload trae todo lo que la app muestra (no se relee de Argos).
		con, err := conectorbd.New(bd).ConectorPorID(ctx, e.ConectorID)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		in.traslado, in.omitido = trasladoDe(e, con)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoComprobanteAprobado, EventoComprobanteRechazado:
		// El payload firmado trae todo (no se relee de Argos).
		in.comprobante, in.omitido = comprobanteDe(e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoPromesaCreada, EventoPromesaCumplida, EventoPromesaIncumplida, EventoPromesaCancelada:
		// El payload firmado trae lo que se muestra (no se relee de Argos); nunca el monto. La empresa
		// debe estar en el alcance del conector.
		con, err := conectorbd.New(bd).ConectorPorID(ctx, e.ConectorID)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		in.promesa, in.omitido = promesaDe(e, con)
	case EventoInstalacionAprovisionada, EventoInstalacionFallida, EventoWifiResuelto, EventoBienvenidaCambiada,
		EventoFacturaEmitida, EventoFacturaAnulada, EventoPagoRegistrado, EventoPagoAnulado:
		// 0.9.0: el payload firmado trae lo que Iris guarda (lista blanca); la empresa debe estar en el
		// alcance del conector.
		con, err := conectorbd.New(bd).ConectorPorID(ctx, e.ConectorID)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		in.e090, in.omitido = de090(e, con)
	case EventoEquipoCambiado, EventoUnidadEstadoCambiado:
		// 0.12.0: el payload firmado trae lo que Iris guarda (lista blanca, sin costos); la empresa debe
		// estar en el alcance del conector.
		con, err := conectorbd.New(bd).ConectorPorID(ctx, e.ConectorID)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		in.equipos, in.omitido = deEquipos(e, con)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoContactosCambiados:
		// Se releen los contactos del cliente en Argos (nunca el payload, que no trae números).
		in.contactos, in.omitido, in.errArgos = p.leerContactosWebhook(ctx, bd, e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoCaidasRepetidas, EventoFallaGeneralAbierta, EventoFallaGeneralCerrada:
		// Solo por el webhook firmado; la empresa y cada servicio se validan (lee Argos fuera de la
		// transacción los que Iris no conoce).
		in.red, in.omitido, in.errArgos = p.leerRed(ctx, bd, e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoCorteManualSolicitado, EventoCorteManualCancelado:
		// 0.15.0 §13.2: el payload firmado trae solo ids y códigos; se valida la empresa y el servicio.
		in.corte, in.omitido, in.errArgos = p.leerCorte(ctx, bd, e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoCuentaBancariaCambiada:
		// Se relee la cuenta en Argos y se guarda lo que diga Argos, nunca el payload (§7.8).
		in.cuenta, in.omitido, in.errArgos = p.leerCuentaWebhook(ctx, bd, e)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoServicioDatosCambiados:
		in.datosServicio = datos.servicio()
	case EventoServicioTitularCambiado:
		omitido, err := p.leerTitularCambiado(ctx, bd, e, &in)
		if err != nil {
			return ResultadoEntrante{}, err
		}
		in.omitido = omitido
		return p.aplicar.Ejecutar(ctx, in)
	}
	switch e.Evento {
	case EventoServicioEliminado, EventoRouterEliminado:
		in.eliminado, in.omitido, in.errArgos = p.leerEliminacion(ctx, bd, e, datos)
		if in.eliminado == nil || in.eliminado.Tipo == eliminadoRouter || in.eliminado.clienteFicha == nil {
			return p.aplicar.Ejecutar(ctx, in)
		}
		// Se relee la ficha del cliente del servicio (el de la instantánea, si la había), si Iris
		// lo tiene.
		if _, err := q.ClientePorID(ctx, *in.eliminado.clienteFicha); errors.Is(err, pgx.ErrNoRows) {
			return p.aplicar.Ejecutar(ctx, in)
		} else if err != nil {
			return ResultadoEntrante{}, err
		}
		in.ClienteID = in.eliminado.clienteFicha
		in.ficha, in.borrar, in.errArgos = p.leerDeArgos(ctx, bd, e.ConectorID, *in.ClienteID)
		return p.aplicar.Ejecutar(ctx, in)
	case EventoServicioCreado, EventoServicioConfigCambiada, EventoAsignacionCambiada, EventoServicioEstadoCambiado, EventoServicioDatosCambiados:
		// Un evento atrasado de un servicio que Argos eliminó no recrea la instantánea.
		if s := datos.servicio(); s != nil {
			eliminado, err := servicioEliminado(ctx, q, *s)
			if err != nil {
				return ResultadoEntrante{}, err
			}
			if eliminado {
				in.omitido = omitidoServicioEliminado
				return p.aplicar.Ejecutar(ctx, in)
			}
		}
	}
	// cliente.actualizado relee el cliente con cualquier campos[]: desde que la instantánea guarda
	// tipo, documento fiscal y móvil (datos coherentes), todos los campos del contrato la cambian.
	clienteID, err := clienteARefrescar(ctx, q, e)
	if err != nil {
		return ResultadoEntrante{}, err
	}
	if clienteID != nil {
		in.ClienteID = clienteID
		in.ficha, in.borrar, in.errArgos = p.leerDeArgos(ctx, bd, e.ConectorID, *clienteID)
	}
	if in.errArgos == nil && e.Evento == EventoServicioEstadoCambiado && strings.EqualFold(datos.A, "retirado") {
		in.retiro, in.errArgos = p.confirmarRetiro(ctx, bd, e.ConectorID, datos.servicio())
	}
	return p.aplicar.Ejecutar(ctx, in)
}

// confirmarRetiro relee el servicio en Argos (GET /servicios/:id). nil si no hay id o Argos ya
// no lo tiene; un error (Argos caído) hace que el job se reintente.
func (p *ProcesarEntrante) confirmarRetiro(ctx context.Context, q conector.DBTX, conectorID int64, servicioID *int64) (*ServicioArgos, error) {
	if servicioID == nil {
		return nil, nil
	}
	cli, err := p.clienteArgos(ctx, q, conectorID)
	if err != nil {
		return nil, err
	}
	s, err := cli.ObtenerServicio(ctx, *servicioID)
	if EsNoEncontrado(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if s.ID == 0 {
		s.ID = *servicioID
	}
	return &s, nil
}

// clienteArgos arma el cliente HTTP del conector del entrante (debe estar activo).
func (p *ProcesarEntrante) clienteArgos(ctx context.Context, q conector.DBTX, conectorID int64) (*Cliente, error) {
	c, err := p.m.conexion.PorID(ctx, q, conectorID)
	if err != nil {
		return nil, err
	}
	return p.m.clienteDe(c), nil
}

// clienteARefrescar decide qué cliente refrescar: el del evento, si ya está en la instantánea.
func clienteARefrescar(ctx context.Context, q *argosbd.Queries, e conector.Entrante) (*int64, error) {
	datos := leerPayload(e.Payload)
	var clienteID *int64
	switch e.Evento {
	case EventoClienteActualizado:
		clienteID = datos.cliente()
		if clienteID == nil {
			clienteID = datos.ID
		}
	case EventoServicioCreado, EventoServicioConfigCambiada, EventoAsignacionCambiada, EventoServicioEstadoCambiado, EventoServicioDatosCambiados:
		clienteID = datos.cliente()
		if s := datos.servicio(); clienteID == nil && s != nil {
			srv, err := q.ServicioPorID(ctx, *s)
			if err == nil {
				clienteID = &srv.ClienteID
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return nil, err
			}
		}
	default:
		return nil, nil
	}
	if clienteID == nil {
		return nil, nil
	}
	if _, err := q.ClientePorID(ctx, *clienteID); errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	return clienteID, nil
}

func (p *ProcesarEntrante) leerDeArgos(ctx context.Context, q conector.DBTX, conectorID, clienteID int64) (*fichaArgos, bool, error) {
	cli, err := p.clienteArgos(ctx, q, conectorID)
	if err != nil {
		return nil, false, err
	}
	ficha, err := leerFichaArgos(ctx, q, cli, clienteID)
	if EsNoEncontrado(err) {
		return nil, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	return &ficha, false, nil
}

// clienteDelEvento: el cliente de cliente.actualizado (cliente_id, cliente.id o id).
func clienteDelEvento(e conector.Entrante) *int64 {
	d := leerPayload(e.Payload)
	if c := d.cliente(); c != nil {
		return c
	}
	return d.ID
}
