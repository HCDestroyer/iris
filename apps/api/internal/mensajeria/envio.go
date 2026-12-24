package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Envío de un aviso en cola (job mensajeria.enviar_aviso), en dos casos de uso del actor sistema
// con la llamada al canal en medio, fuera de transacción:
//
//  1. preparar: el aviso sigue en cola; si es horario de silencio, espera a que termine; si ya
//     venció (variable de caducidad), falla con vencido; si el canal ya no está activo, falla con
//     rechazado_por_canal; si el número está pausado o ya mandó PorMinuto en el último minuto,
//     espera. Si no, reserva el envío (cuenta para el límite) y lo devuelve.
//  2. registrar: con el id del canal queda enviado (aviso.enviado; el simulado lo confirma
//     entregado al instante); un rechazo permanente falla con su motivo; uno temporal se reintenta
//     (River) y, en el último intento, falla con agotado.
//
// Cada aviso termina en un solo estado final (entregado o fallido) y emite un solo evento final.
// Desde la 0.15.1 (§6.6), un aviso auto de Argos que se queda sin canal antes del primer envío (una
// baja o el número de avisos desconectado mientras esperaba) termina en cambio bloqueado con
// aviso.bloqueado, y con un canal explícito una baja posterior al encolado falla con motivo baja.

const (
	accionNada    = "nada"
	accionEsperar = "esperar"
	accionEnviar  = "enviar"
)

type entradaPreparar struct {
	AvisoID uuid.UUID `json:"aviso_id"`
}

type preparado struct {
	Accion  string        `json:"accion"`
	Espera  time.Duration `json:"espera,omitempty"`
	Final   bool          `json:"final,omitempty"`
	mensaje Mensaje
	r       *resuelto
	// empresas que deciden si el aviso sale (la del aviso y la dueña del número).
	empresas []*int64
}

type entradaRegistrar struct {
	AvisoID   uuid.UUID   `json:"aviso_id"`
	Resultado *Resultado  `json:"resultado,omitempty"`
	Error     *ErrorCanal `json:"error,omitempty"`
	Ultimo    bool        `json:"ultimo"`
}

type registrado struct {
	Reintentar bool `json:"reintentar"`
	Cambio     bool `json:"cambio"`
	// CanalCambio: el envío cambió el estado del número (Meta rechazó el token o el permiso, o
	// aceptó un envío y se limpió la marca). Se audita siempre.
	CanalCambio bool `json:"canalCambio,omitempty"`
}

// motivoAvisoArgos: el motivo de un aviso fallido tal como lo conoce el contrato con Argos (§6.6:
// vencido, numero_invalido, rechazado_por_canal, agotado; baja desde la 0.15.1, que se decide al
// preparar). Los motivos propios de la bandeja (token rechazado, sin permiso) salen como
// rechazado_por_canal.
func motivoAvisoArgos(motivo string) string {
	if motivo == MotivoTokenInvalido || motivo == MotivoSinPermisoMeta {
		return MotivoRechazado
	}
	return motivo
}

// Tope de la espera de un envío en curso que no terminó (el proceso cayó a mitad).
const reservaVencida = 2 * time.Minute

func nuevoPrepararEnvio(m *Modulo) *auditoria.Caso[entradaPreparar, preparado] {
	return auditoria.Nuevo(auditoria.Caso[entradaPreparar, preparado]{
		Accion: "mensajeria.preparar_envio", Acceso: auditoria.Autenticado,
		AuditarExito: func(p preparado) bool { return p.Final },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaPreparar) (preparado, error) {
			q := mensajeriabd.New(t)
			a, err := q.AvisoParaActualizar(ctx, in.AvisoID)
			if errors.Is(err, pgx.ErrNoRows) {
				return preparado{Accion: accionNada}, nil
			}
			if err != nil {
				return preparado{}, err
			}
			t.FijarEntidad("aviso", a.ID)
			t.FijarEmpresa(a.EmpresaID)
			ahora := m.ahora()
			switch {
			case a.Estado != EstadoEnCola, a.EnviadoEn != nil && a.ProveedorID != nil:
				return preparado{Accion: accionNada}, nil
			case a.EnviadoEn != nil && ahora.Sub(*a.EnviadoEn) < reservaVencida:
				return preparado{Accion: accionEsperar, Espera: reservaVencida - ahora.Sub(*a.EnviadoEn)}, nil
			}
			if silencio, fin := m.cfg.Silencio.enSilencio(ahora, m.cfg.Zona); silencio {
				return preparado{Accion: accionEsperar, Espera: fin.Sub(ahora)}, nil
			}
			if a.VenceEn != nil && !ahora.Before(*a.VenceEn) {
				return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoVencido, texto("venció antes de poder enviarse"))
			}
			if a.AvisoPadreID.Valid {
				// Copia a un contacto (§3.5): el contacto, su permiso «avisos», el servicio, el permiso
				// del número y la baja se revisan otra vez al enviar.
				puede, err := m.copiaPuedeSalir(ctx, q, a)
				if err != nil {
					return preparado{}, err
				}
				if !puede {
					return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoRechazado, texto("el contacto ya no puede recibir avisos"))
				}
			} else if a.Canal != nil {
				// El aviso del titular: una baja dada mientras esperaba (horario de silencio, número
				// pausado) manda sobre el aviso (§6.4). No es un motivo de §6.6: sale como
				// rechazado_por_canal con detalle «baja», un solo aviso.fallido.
				v, err := q.ConsentimientoVigente(ctx, mensajeriabd.ConsentimientoVigenteParams{EmpresaID: a.EmpresaID, ClienteID: a.ClienteID, Canal: *a.Canal})
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return preparado{}, err
				}
				if err == nil && v.Estado == "baja" {
					// En la 0.15.0, también con auto: un aviso que respondió 202 termina siempre con un
					// único webhook final (§6.6). Desde la 0.15.1, un aviso auto que nunca salió queda
					// bloqueado (aviso.bloqueado) y, con un canal explícito, el motivo es baja.
					// Un auto fuera del alcance del conector sigue lo de la 0.15.0: aviso.bloqueado no le
					// llegaría a Argos.
					v, err := m.avisoDeArgos0151(ctx, q, a)
					if err != nil {
						return preparado{}, err
					}
					switch {
					case v.alcance && bloqueable(a):
						return preparado{Accion: accionNada, Final: true}, m.bloquear(ctx, t, a, *a.Canal+": "+MotivoBaja)
					case v.contrato && !bloqueable(a):
						return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoBaja, nil)
					}
					return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoRechazado, texto(MotivoBaja))
				}
			}
			r, err := m.resolverPorID(ctx, q, a.CanalID, a.EmpresaID)
			if err != nil {
				return preparado{}, err
			}
			if r == nil || a.Destino == nil {
				// El número de avisos se desconectó (o se desactivó) mientras el aviso esperaba. Desde
				// la 0.15.1, un aviso auto que nunca salió queda bloqueado (aviso.bloqueado) si su empresa
				// está en el alcance del conector.
				if !a.AvisoPadreID.Valid {
					bloqueado, err := m.bloquearSiCabe(ctx, t, q, a, MotivoCanalNoDisponible)
					if err != nil || bloqueado {
						return preparado{Accion: accionNada, Final: true}, err
					}
				}
				return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoRechazado, texto("canal_no_disponible"))
			}
			if r.fila != nil && r.fila.PausadoHasta != nil && r.fila.PausadoHasta.After(ahora) {
				return preparado{Accion: accionEsperar, Espera: r.fila.PausadoHasta.Sub(ahora)}, nil
			}
			// Empresa retirada (contrato 0.18.0 §2.5): no sale ni se reserva; se pospone sin gastar
			// intentos y sale cuando Argos la reactive. Nunca queda enviado ni entregado. (Con la marca
			// ilegible sigue: cortarDemo lo pospone antes de llamar al canal.)
			if corte, err := demo.Decidir(ctx, t, &a.EmpresaID, r.empresa()); err == nil && corte == demo.CorteRetirada {
				return preparado{Accion: accionEsperar, Espera: demo.EsperaRetirada}, nil
			}
			if err := q.BloquearRemitente(ctx, r.remitente); err != nil {
				return preparado{}, err
			}
			recientes, err := q.EnviadosRecientes(ctx, mensajeriabd.EnviadosRecientesParams{Remitente: r.remitente, Desde: ahora.Add(-time.Minute)})
			if err != nil {
				return preparado{}, err
			}
			if n := len(recientes); n >= m.cfg.PorMinuto {
				libre := recientes[n-m.cfg.PorMinuto].Add(time.Minute)
				return preparado{Accion: accionEsperar, Espera: max(libre.Sub(ahora), time.Second)}, nil
			}
			if err := q.ReservarEnvio(ctx, mensajeriabd.ReservarEnvioParams{ID: a.ID, EnviadoEn: &ahora}); err != nil {
				return preparado{}, err
			}
			p, _ := PlantillaPorCodigo(a.Plantilla)
			variables := map[string]string{}
			if err := json.Unmarshal(a.Variables, &variables); err != nil {
				return preparado{}, err
			}
			if p.Codigo == PlantillaCredencialesTV {
				// La contraseña de TV sale del depósito solo para este envío (avisos_tv.go).
				if err := m.abrirCredencialesTV(ctx, t, a, variables); err != nil {
					if errors.Is(err, pendientes.ErrTransitoVencido) {
						return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoRechazado, texto("credenciales_tv_vencidas"))
					}
					return preparado{}, err
				}
			}
			cliente := a.ClienteID
			datos, err := datosParaEnvio(ctx, q, p, variables, a.EmpresaID, &cliente, a.ServicioID)
			if err != nil {
				return preparado{}, err
			}
			if a.AvisoPadreID.Valid {
				// La copia a un contacto nunca lleva datos del titular: si la plantilla de Meta los pide,
				// no sale (la empresa cambió de plantilla después de crear la copia).
				if plantillaConDatosTitular(r, p.Codigo) {
					return preparado{Accion: accionNada, Final: true}, m.fallar(ctx, t, a, MotivoRechazado, texto(CopiasSinPlantillaContacto))
				}
				delete(datos, "cliente_nombre")
				delete(datos, "cliente_codigo")
				delete(datos, "plan")
			}
			return preparado{Accion: accionEnviar, r: r, mensaje: Mensaje{AvisoID: a.ID, Destino: *a.Destino, Plantilla: p, Variables: variables, Datos: datos},
				empresas: []*int64{&a.EmpresaID, r.empresa()}}, nil
		},
	})
}

func nuevoRegistrarEnvio(m *Modulo) *auditoria.Caso[entradaRegistrar, registrado] {
	return auditoria.Nuevo(auditoria.Caso[entradaRegistrar, registrado]{
		Accion: "mensajeria.registrar_envio", Acceso: auditoria.Autenticado,
		AuditarExito: func(r registrado) bool { return r.Cambio },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaRegistrar) (registrado, error) {
			q := mensajeriabd.New(t)
			a, err := q.AvisoParaActualizar(ctx, in.AvisoID)
			if err != nil {
				return registrado{}, err
			}
			t.FijarEntidad("aviso", a.ID)
			t.FijarEmpresa(a.EmpresaID)
			if a.Estado != EstadoEnCola {
				return registrado{}, nil
			}
			ahora := m.ahora()
			switch e := in.Error; {
			case e == nil && in.Resultado != nil:
				f, err := q.MarcarEnviado(ctx, mensajeriabd.MarcarEnviadoParams{ID: a.ID, ProveedorID: &in.Resultado.ProveedorID, EnviadoEn: &ahora})
				if err != nil {
					return registrado{}, err
				}
				if err := m.borrarCredencialesTV(ctx, t, a); err != nil {
					return registrado{}, err
				}
				// idempotency_key: campo confirma con ella el mensaje con las credenciales de TV (B38).
				if err := t.Emitir("aviso.enviado", map[string]any{"aviso_id": f.ID, "canal": f.Canal, "canal_id": f.CanalID, "origen": f.Origen,
					"idempotency_key": f.IdempotencyKey, "empresa_id": f.EmpresaID, "plantilla": f.Plantilla}); err != nil {
					return registrado{}, err
				}
				if f.CanalID != nil {
					if _, err := m.limpiarRechazoCanal(ctx, t, *f.CanalID); err != nil {
						return registrado{}, err
					}
				}
				if in.Resultado.Entregado {
					return registrado{Cambio: true}, m.entregar(ctx, t, f, ahora, nil)
				}
				return registrado{Cambio: true}, nil
			case e != nil && e.Pausar && a.CanalID != nil:
				hasta := ahora.Add(time.Hour)
				if err := q.PausarCanal(ctx, mensajeriabd.PausarCanalParams{ID: *a.CanalID, PausadoHasta: &hasta}); err != nil {
					return registrado{}, err
				}
				t.Anotar(map[string]any{"canal_pausado_hasta": hasta})
				fallthrough
			case e != nil && e.Temporal:
				if in.Ultimo {
					return registrado{Cambio: true}, m.fallar(ctx, t, a, MotivoAgotado, &e.Detalle)
				}
				return registrado{Reintentar: true}, q.ContarIntento(ctx, a.ID)
			case e != nil:
				if e.EstadoCanal != "" && a.CanalID != nil {
					// El token o el permiso del número: el canal queda marcado.
					if _, err := m.marcarCanalRechazado(ctx, t, *a.CanalID, e); err != nil {
						return registrado{}, err
					}
				}
				// Hacia Argos el motivo es siempre uno de su contrato (§6.6).
				return registrado{Cambio: true}, m.fallar(ctx, t, a, motivoAvisoArgos(e.Motivo), &e.Detalle)
			}
			return registrado{}, nil
		},
	})
}

// fallar deja el aviso fallido y emite aviso.fallido (el webhook final hacia Argos).
func (m *Modulo) fallar(ctx context.Context, t *auditoria.Tx, a mensajeriabd.MensajeriaAviso, motivo string, detalle *string) error {
	if detalle != nil {
		d := recortar(*detalle, 500)
		detalle = &d
	}
	f, err := mensajeriabd.New(t).MarcarFallido(ctx, mensajeriabd.MarcarFallidoParams{ID: a.ID, Motivo: &motivo, Detalle: detalle, Canal: a.Canal})
	if err != nil {
		return err
	}
	if err := m.borrarCredencialesTV(ctx, t, a); err != nil {
		return err
	}
	t.RegistrarCambios("aviso", f.ID, auditable(a), auditable(f))
	return t.Emitir("aviso.fallido", map[string]any{"aviso_id": f.ID, "idempotency_key": f.IdempotencyKey, "empresa_id": f.EmpresaID,
		"canal": f.Canal, "motivo": motivo, "detalle": f.Detalle, "origen": f.Origen, "cliente_id": f.ClienteID, "plantilla": f.Plantilla})
}

// bloqueable: el aviso es auto, todavía está en cola y nunca salió (ni un envío en curso ni un intento
// que el canal no aceptó). Solo así puede terminar con aviso.bloqueado (0.15.1 §6.6).
func bloqueable(a mensajeriabd.MensajeriaAviso) bool {
	return a.CanalPreferido == CanalAuto && a.Estado == EstadoEnCola && a.EnviadoEn == nil && a.ProveedorID == nil && a.Intentos == 0
}

// avisoDeArgos0151: el aviso lo pidió Argos, el contrato acordado (y el de Iris) es ≥ 0.15.1 y, en
// alcance, su empresa está en el alcance del conector. Los avisos de Iris (origen iris) no cambian:
// no van a Argos.
func (m *Modulo) avisoDeArgos0151(ctx context.Context, q *mensajeriabd.Queries, a mensajeriabd.MensajeriaAviso) (argos0151, error) {
	if a.Origen != "argos" {
		return argos0151{}, nil
	}
	return m.conArgos0151(ctx, q, a.EmpresaID)
}

// bloquearSiCabe deja bloqueado con aviso.bloqueado (0.15.1, C2) un aviso auto de Argos que nunca
// salió y cuyo canal dejó de servir por causa (p. ej. canal_no_disponible o prestamo_revocado), si la
// empresa está en el alcance del conector. false: no cabe; el que llama sigue lo de la 0.15.0.
func (m *Modulo) bloquearSiCabe(ctx context.Context, t *auditoria.Tx, q *mensajeriabd.Queries, a mensajeriabd.MensajeriaAviso, causa string) (bool, error) {
	if !bloqueable(a) {
		return false, nil
	}
	v, err := m.avisoDeArgos0151(ctx, q, a)
	if err != nil || !v.alcance {
		return false, err
	}
	canal := CanalWhatsApp
	if a.Canal != nil {
		canal = *a.Canal
	}
	return true, m.bloquear(ctx, t, a, canal+": "+causa)
}

// bloquear deja bloqueado con canal_no_disponible un aviso auto que nunca salió y emite
// aviso.bloqueado (0.15.1 §6.6): es su único webhook, después no hay aviso.entregado ni aviso.fallido.
// detalle: el canal y la causa («whatsapp: baja»), nunca el número.
func (m *Modulo) bloquear(ctx context.Context, t *auditoria.Tx, a mensajeriabd.MensajeriaAviso, detalle string) error {
	d := recortar(detalle, 500)
	motivo := MotivoCanalNoDisponible
	f, err := mensajeriabd.New(t).MarcarBloqueadoEnCola(ctx, mensajeriabd.MarcarBloqueadoEnColaParams{ID: a.ID, Motivo: &motivo, Detalle: &d})
	if err != nil {
		return err
	}
	if err := m.borrarCredencialesTV(ctx, t, a); err != nil {
		return err
	}
	t.RegistrarCambios("aviso", f.ID, auditable(a), auditable(f))
	return t.Emitir("aviso.bloqueado", map[string]any{"aviso_id": f.ID, "idempotency_key": f.IdempotencyKey, "empresa_id": f.EmpresaID,
		"cliente_id": f.ClienteID, "canal": f.Canal, "origen": f.Origen, "motivo": motivo, "detalle": f.Detalle, "plantilla": f.Plantilla})
}

// entregar deja el aviso entregado y emite aviso.entregado (el webhook final hacia Argos). Una
// lectura posterior solo emite aviso.leido (sin webhook).
func (m *Modulo) entregar(ctx context.Context, t *auditoria.Tx, a mensajeriabd.MensajeriaAviso, entregado time.Time, leido *time.Time) error {
	f, err := mensajeriabd.New(t).MarcarEntregado(ctx, mensajeriabd.MarcarEntregadoParams{ID: a.ID, EntregadoEn: &entregado, LeidoEn: leido})
	if err != nil {
		return err
	}
	t.RegistrarCambios("aviso", f.ID, auditable(a), auditable(f))
	return t.Emitir("aviso.entregado", map[string]any{"aviso_id": f.ID, "idempotency_key": f.IdempotencyKey, "empresa_id": f.EmpresaID,
		"canal": f.Canal, "entregado_en": f.EntregadoEn, "leido_en": f.LeidoEn, "origen": f.Origen, "cliente_id": f.ClienteID})
}

// trabajadorEnvio corre el job de un aviso.
type trabajadorEnvio struct {
	river.WorkerDefaults[ArgsEnviarAviso]
	m  *Modulo
	bd nucleo.BD
}

var errReintentar = errors.New("mensajeria: el canal no aceptó el envío; se reintenta")

func (w *trabajadorEnvio) Work(ctx context.Context, job *river.Job[ArgsEnviarAviso]) error {
	espera, err := w.m.procesarEnvio(ctxSistema(ctx, w.bd), job.Args.AvisoID, job.Attempt >= job.MaxAttempts)
	if err != nil {
		return err
	}
	if espera > 0 {
		return river.JobSnooze(espera)
	}
	return nil
}

// procesarEnvio corre un intento de envío de un aviso. espera > 0: volver a intentar después (horario
// de silencio, límite por minuto, número pausado); errReintentar: el canal falló temporalmente.
func (m *Modulo) procesarEnvio(ctx context.Context, id uuid.UUID, ultimo bool) (time.Duration, error) {
	p, err := m.prepararEnvio.Ejecutar(ctx, entradaPreparar{AvisoID: id})
	if err != nil {
		return 0, err
	}
	switch p.Accion {
	case accionNada:
		return 0, nil
	case accionEsperar:
		return p.Espera, nil
	}
	res, demoCorta, espera := cortarDemo(ctx, p.empresas...)
	if espera > 0 {
		return espera, nil
	}
	var errEnvio error
	if !demoCorta {
		res, errEnvio = p.r.a.EnviarPlantilla(ctx, p.mensaje)
	}
	in := entradaRegistrar{AvisoID: id, Ultimo: ultimo}
	var ec *ErrorCanal
	switch {
	case errEnvio == nil:
		in.Resultado = &res
	case errors.As(errEnvio, &ec):
		in.Error = ec
	default:
		in.Error = &ErrorCanal{Motivo: MotivoRechazado, Detalle: "error del canal", Temporal: true}
	}
	r, err := m.registrarEnvio.Ejecutar(context.WithoutCancel(ctx), in)
	if err != nil {
		return 0, err
	}
	if r.Reintentar {
		return 0, errReintentar
	}
	return 0, nil
}

// Avisos sin acuse ---------------------------------------------------------------------------------

func nuevoVencerAvisos(m *Modulo) *auditoria.Caso[struct{}, int] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, int]{
		Accion: "mensajeria.vencer_avisos", Acceso: auditoria.Autenticado,
		AuditarExito: func(n int) bool { return n > 0 },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (int, error) {
			q := mensajeriabd.New(t)
			ids, err := q.AvisosSinConfirmar(ctx, m.ahora().Add(-m.cfg.SinConfirmar))
			if err != nil {
				return 0, err
			}
			n := 0
			for _, id := range ids {
				a, err := q.AvisoParaActualizar(ctx, id)
				if err != nil {
					return n, err
				}
				if a.Estado != EstadoEnCola {
					continue
				}
				t.FijarEmpresa(a.EmpresaID)
				motivo, detalle := MotivoAgotado, "sin acuse del canal"
				if a.EnviadoEn == nil && a.VenceEn != nil && !m.ahora().Before(*a.VenceEn) {
					// Nunca salió y ya venció (0.15.0, C9): vencido, no agotado.
					motivo, detalle = MotivoVencido, "venció antes de poder enviarse"
				}
				if err := m.fallar(ctx, t, a, motivo, texto(detalle)); err != nil {
					return n, err
				}
				n++
			}
			t.Anotar(map[string]any{"vencidos": n})
			return n, nil
		},
	})
}

// copiaPuedeSalir: la copia de un aviso a un contacto todavía puede enviarse (§3.5 y §6.4).
func (m *Modulo) copiaPuedeSalir(ctx context.Context, q *mensajeriabd.Queries, a mensajeriabd.MensajeriaAviso) (bool, error) {
	if a.ContactoArgosID == nil || a.Destino == nil {
		return false, nil
	}
	ok, err := q.ContactoConAvisosVigente(ctx, mensajeriabd.ContactoConAvisosVigenteParams{Numero: *a.Destino, ContactoID: *a.ContactoArgosID,
		ClienteID: a.ClienteID, ServicioID: a.ServicioID})
	if err != nil || !ok {
		return false, err
	}
	return m.numeroPuedeRecibir(ctx, q, a.EmpresaID, a.ClienteID, *a.Destino)
}
