package mensajeria

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/formato"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

// Estados y motivos de un aviso (§6.2 y §6.6; GET /avisos/:id, 0.6.1).
const (
	EstadoEnCola    = "en_cola"
	EstadoBloqueado = "bloqueado"
	EstadoEntregado = "entregado"
	EstadoFallido   = "fallido"

	// bloqueado (no se reintenta)
	MotivoSinPermiso        = "sin_permiso"
	MotivoBaja              = "baja"
	MotivoLimiteDiario      = "limite_diario"
	MotivoSinContacto       = "sin_contacto"
	MotivoCanalNoDisponible = "canal_no_disponible"
	// fallido (aviso.fallido)
	MotivoVencido        = "vencido"
	MotivoNumeroInvalido = "numero_invalido"
	MotivoRechazado      = "rechazado_por_canal"
	MotivoAgotado        = "agotado"
)

// EntradaAviso es el cuerpo de POST /mensajeria/avisos (§6.2). No acepta número de teléfono ni
// ningún otro campo: Iris toma el contacto de su instantánea de Argos.
type EntradaAviso struct {
	EmpresaID      int64             `json:"empresa_id" minimum:"1" doc:"Empresa en Argos"`
	ClienteID      int64             `json:"cliente_id" minimum:"1" doc:"Cliente en Argos"`
	ServicioID     *int64            `json:"servicio_id,omitempty" minimum:"1" nullable:"true" doc:"Servicio en Argos (opcional; debe ser del cliente y de la empresa)"`
	Plantilla      string            `json:"plantilla" minLength:"1" maxLength:"64" doc:"Código de la plantilla (§6.3; GET /mensajeria/plantillas)"`
	Variables      map[string]string `json:"variables,omitempty" maxProperties:"20" doc:"Solo las variables declaradas por la plantilla (otras: 422 variable_desconocida). Montos con dos decimales, fechas YYYY-MM-DD en hora de Guatemala"`
	CanalPreferido string            `json:"canal_preferido,omitempty" enum:"whatsapp,telegram,correo,auto" default:"whatsapp" doc:"whatsapp; telegram o correo quedan bloqueados con canal_no_disponible (Iris no los entrega). auto (0.15.0 §13.3, con un Argos ≥ 0.15.0): Iris elige un solo canal de los que declara en capacidades.mensajeria[] para la empresa (hoy solo whatsapp); sin ninguno, bloqueado con canal_no_disponible"`
	// CanalesPermitidos (0.15.0 §6.2, C10): solo con auto; nil = todos los declarados.
	CanalesPermitidos []string `json:"canales_permitidos,omitempty" maxItems:"5" doc:"0.15.0: solo con canal_preferido auto; la intersección del paso con los canales que Iris declara para la empresa. Sin auto, vacía, con valores repetidos o con un canal que Iris no declara: 422 canal_no_permitido. Ausente = todos los declarados"`
	// SuscripcionID y Recordatorio (0.15.0 §13.3): informativos para la bandeja; no cambian la clave.
	SuscripcionID *int64             `json:"suscripcion_id,omitempty" minimum:"1" nullable:"true" doc:"0.15.0: id de la suscripción en Argos (informativo)"`
	Recordatorio  *RecordatorioAviso `json:"recordatorio,omitempty" doc:"0.15.0: el paso del recordatorio de Argos que pide el aviso (informativo)"`
	Prioridad     string             `json:"prioridad,omitempty" enum:"normal,urgente" default:"normal" doc:"urgente (solo corte_programado) salta el límite diario, nunca el horario de silencio ni la falta de permiso"`
	// Origen (0.9.0 §12.5): solo con bienvenida_servicio, la orden de Iris desde la que se activó.
	Origen         *OrigenAviso `json:"origen,omitempty" doc:"Solo con bienvenida_servicio: { tipo: iris_orden, id } cuando la activación vino de una orden de Iris de ese servicio; null o ausente si fue desde el panel de Argos. Fuera de forma: 422 origen_invalido"`
	IdempotencyKey string       `json:"-"`
	// credencialesTV: solo con credenciales_tv (AvisarCredencialesTV), la referencia al depósito con la
	// contraseña de TV; nadie la pide por la API.
	credencialesTV string
}

// RecordatorioAviso es el `recordatorio` de §13.3 (0.15.0): solo informativo para la bandeja.
type RecordatorioAviso struct {
	Disparador string `json:"disparador" enum:"vencimiento,corte_proximo,promesa_por_vencer" doc:"Qué dispara el recordatorio en Argos"`
	Orden      int32  `json:"orden" minimum:"0" maximum:"1000" doc:"Número del paso dentro del recordatorio"`
}

// OrigenAviso es el `origen` de §6.2 (0.9.0).
type OrigenAviso struct {
	Tipo string `json:"tipo" doc:"iris_orden"`
	ID   string `json:"id" maxLength:"40" doc:"Id de la orden de Iris"`
}

func origenInvalido(detalle string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "origen_invalido", "Origen inválido", detalle,
		nucleo.ErrorCampo{Field: "origen", Message: detalle, Rule: "origen"})
}

// AvisoCreado es la respuesta 202 (§6.2).
type AvisoCreado struct {
	AvisoID string  `json:"aviso_id" doc:"Id del aviso (uuid)"`
	Estado  string  `json:"estado" enum:"en_cola,bloqueado,entregado,fallido" doc:"Al crearlo: en_cola o bloqueado. Una repetición con la misma Idempotency-Key devuelve el estado actual"`
	Motivo  *string `json:"motivo,omitempty" doc:"Con bloqueado: sin_permiso, baja, limite_diario, sin_contacto o canal_no_disponible; con fallido, el de aviso.fallido"`
	// Repetido: la clave ya se había usado (cabecera Idempotent-Replayed).
	Repetido bool `json:"-"`
}

// AvisoDetalle es GET /mensajeria/avisos/:id (0.6.1).
type AvisoDetalle struct {
	AvisoID        string     `json:"aviso_id"`
	IdempotencyKey string     `json:"idempotency_key"`
	EmpresaID      int64      `json:"empresa_id"`
	ClienteID      int64      `json:"cliente_id"`
	ServicioID     *int64     `json:"servicio_id" nullable:"true"`
	Plantilla      string     `json:"plantilla"`
	Estado         string     `json:"estado" enum:"en_cola,bloqueado,entregado,fallido"`
	Canal          *string    `json:"canal" nullable:"true"`
	Motivo         *string    `json:"motivo" nullable:"true"`
	Detalle        *string    `json:"detalle" nullable:"true"`
	CreadoEn       time.Time  `json:"creado_en"`
	EntregadoEn    *time.Time `json:"entregado_en" nullable:"true"`
	LeidoEn        *time.Time `json:"leido_en" nullable:"true"`
}

func aDetalle(a mensajeriabd.MensajeriaAviso) AvisoDetalle {
	clave := ""
	if a.IdempotencyKey != nil {
		clave = *a.IdempotencyKey
	}
	return AvisoDetalle{AvisoID: a.ID.String(), IdempotencyKey: clave, EmpresaID: a.EmpresaID, ClienteID: a.ClienteID, ServicioID: a.ServicioID,
		Plantilla: a.Plantilla, Estado: a.Estado, Canal: a.Canal, Motivo: a.Motivo, Detalle: a.Detalle, CreadoEn: a.CreatedAt,
		EntregadoEn: a.EntregadoEn, LeidoEn: a.LeidoEn}
}

func aCreado(a mensajeriabd.MensajeriaAviso, repetido bool) AvisoCreado {
	return AvisoCreado{AvisoID: a.ID.String(), Estado: a.Estado, Motivo: a.Motivo, Repetido: repetido}
}

// normalizar aplica los valores por defecto.
func (in *EntradaAviso) normalizar() {
	if in.CanalPreferido == "" {
		in.CanalPreferido = CanalWhatsApp
	}
	if in.Prioridad == "" {
		in.Prioridad = "normal"
	}
	if in.Variables == nil {
		in.Variables = map[string]string{}
	}
}

// hash de la petición (sin la clave): la misma clave con otro cuerpo es 422.
func hashDe(v any) []byte {
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return h[:]
}

func idempotenciaReutilizada() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "idempotencia_reutilizada", "Clave de idempotencia reutilizada",
		"La Idempotency-Key ya se usó con otra petición")
}

func claveRequerida() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusBadRequest, "idempotency_key_requerida", "Falta Idempotency-Key",
		"Esta operación exige la cabecera Idempotency-Key (argos:aviso:<plantilla>:<envio_id>, argos:consentimiento:…)",
		nucleo.ErrorCampo{Field: nucleo.CabeceraIdempotencia, Message: "Obligatoria", Rule: "required"})
}

func clienteFueraDeEmpresa() *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "cliente_fuera_de_empresa", "Cliente fuera de la empresa",
		"El cliente no existe en Argos o no es de una empresa de esta integración",
		nucleo.ErrorCampo{Field: "cliente_id", Message: "No es un cliente de la empresa", Rule: "empresa"})
}

func errSinCifrado() *nucleo.Problema {
	return nucleo.ReglaNegocio("cifrado_no_disponible", "La mensajería necesita IRIS_CLAVE_CIFRADO para las credenciales de los canales")
}

// exigirEmpresa: un usuario, token o integración solo opera en sus empresas (422
// cliente_fuera_de_empresa, sin revelar si la empresa existe); con X-Iris-Empresa debe ser esa (422
// empresa_no_coincide). El actor sistema no se limita.
func exigirEmpresa(ctx context.Context, q identidadbd.DBTX, empresa int64) error {
	if !contexto.ActorDe(ctx).EsUsuario() {
		return nil
	}
	e := contexto.EmpresasDe(ctx)
	if e.Estado == contexto.EmpresaNoResuelta {
		var err error
		if e, err = identidad.ResolverEmpresa(ctx, identidadbd.New(q), ""); err != nil {
			return err
		}
	}
	switch {
	case !slices.Contains(e.Disponibles, empresa):
		return clienteFueraDeEmpresa()
	case e.Estado == contexto.EmpresaActiva && e.Activa != empresa && len(e.Disponibles) > 1:
		return nucleo.ReglaNegocio("empresa_no_coincide", "empresa_id no es la empresa activa (X-Iris-Empresa)")
	}
	return nil
}

func usuarioDe(ctx context.Context) *int64 {
	if a := contexto.ActorDe(ctx); a.EsUsuario() {
		return &a.ID
	}
	return nil
}

// EnviarAviso (POST /mensajeria/avisos, mensajeria.enviar) ---------------------------------------

// EnviarAviso aplica §6.2 en dos casos de uso, sin transacción abierta mientras se consulta Argos:
//
//  1. previo: permiso, forma de la entrada (plantilla, variables, prioridad), empresa del actor y la
//     Idempotency-Key (obligatoria; una repetición devuelve el aviso con su estado actual, sin
//     consultar Argos; la misma clave con otro cuerpo, 422 idempotencia_reutilizada);
//  2. el contacto del cliente desde la instantánea de Argos (refrescada si tiene más de 24 h);
//  3. final: valida cliente y servicio en la empresa, decide en_cola o bloqueado (permiso, baja,
//     contacto, canal y plantilla aprobada, límite diario), guarda el aviso, lo audita, emite
//     aviso.creado y, en cola, encola su envío (después del horario de silencio si toca).
type EnviarAviso struct {
	m      *Modulo
	previo *auditoria.Caso[EntradaAviso, *AvisoCreado]
	final  *auditoria.Caso[entradaFinalAviso, AvisoCreado]
}

type entradaFinalAviso struct {
	EntradaAviso
	contacto argos.ContactoArgos
	hash     []byte
	// candidatos: con auto, los canales que Iris declara para la empresa (y permite el paso), en orden.
	candidatos []canalDeclarado
}

// MarshalJSON: lo que queda en auditoria.acciones.entrada (sin el contacto de Argos).
func (e entradaFinalAviso) MarshalJSON() ([]byte, error) { return json.Marshal(e.EntradaAviso) }

func nuevoEnviarAviso(m *Modulo) *EnviarAviso {
	k := &EnviarAviso{m: m}
	k.previo = auditoria.Nuevo(auditoria.Caso[EntradaAviso, *AvisoCreado]{
		Accion: "mensajeria.enviar", Permiso: nucleo.PermMensajeriaEnviar, SinEmpresa: true,
		AuditarExito: func(*AvisoCreado) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaAviso) (*AvisoCreado, error) {
			if err := validarAviso(ctx, in, m.ahora()); err != nil {
				return nil, err
			}
			if err := exigirEmpresa(ctx, t, in.EmpresaID); err != nil {
				return nil, err
			}
			return repeticion(ctx, mensajeriabd.New(t), in)
		},
	})
	k.final = auditoria.Nuevo(auditoria.Caso[entradaFinalAviso, AvisoCreado]{
		Accion: "mensajeria.enviar", Permiso: nucleo.PermMensajeriaEnviar, SinEmpresa: true,
		Logica: k.crear,
	})
	return k
}

func validarAviso(ctx context.Context, in EntradaAviso, ahora time.Time) error {
	p, ok := PlantillaPorCodigo(in.Plantilla)
	if !ok || (p.Interna && (p.Codigo != PlantillaCredencialesTV || in.credencialesTV == "")) {
		return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "plantilla_desconocida", "Plantilla desconocida",
			"plantilla debe ser un código de GET /api/v1/mensajeria/plantillas",
			nucleo.ErrorCampo{Field: "plantilla", Message: "No es una plantilla de Iris", Rule: "plantilla"})
	}
	// Una integración (Argos) solo pide las plantillas de Argos (§6.3) y nunca urgente (§6.2: Argos no
	// la usa en la fase 1): las de Iris llevan texto libre y urgente salta el límite diario.
	if contexto.ActorDe(ctx).Tipo == contexto.ActorIntegracion {
		if p.Pide != PideArgos {
			return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "plantilla_no_permitida", "Plantilla no permitida",
				"La plantilla "+p.Codigo+" la pide solo Iris (contrato §6.3)",
				nucleo.ErrorCampo{Field: "plantilla", Message: "No es una plantilla de Argos", Rule: "pide"})
		}
		if in.Prioridad == "urgente" {
			return nucleo.Validacion(nucleo.ErrorCampo{Field: "prioridad", Message: "Una integración no pide avisos urgentes (§6.2)", Rule: "prioridad"})
		}
	}
	if err := validarCanales(in); err != nil {
		return err
	}
	if err := p.validarVariables(in.Variables, ahora); err != nil {
		return err
	}
	if in.Origen != nil {
		// §6.2 (0.9.0): origen solo con bienvenida_servicio, tipo iris_orden y el id de una orden.
		if p.Codigo != PlantillaBienvenidaServicio || in.Origen.Tipo != "iris_orden" || in.ServicioID == nil {
			return origenInvalido("origen va solo con bienvenida_servicio, tipo iris_orden y servicio_id")
		}
		if n, err := strconv.ParseInt(in.Origen.ID, 10, 64); err != nil || n <= 0 {
			return origenInvalido("origen.id debe ser el id de una orden de Iris")
		}
	}
	if in.Prioridad == "urgente" && !p.Urgente {
		return nucleo.Validacion(nucleo.ErrorCampo{Field: "prioridad", Message: "urgente solo con corte_programado", Rule: "prioridad"})
	}
	if in.IdempotencyKey == "" {
		return claveRequerida()
	}
	return claveReservada(ctx, in)
}

// claveReservada: el prefijo iris: es de los avisos que pide Iris (B38: campo confirma con
// iris:tv-credenciales:* el mensaje con las credenciales de TV). Argos usa argos:aviso:<plantilla>:<envio_id>
// (§6.2) y nadie más pide iris:tv-credenciales:* (422 idempotency_key_reservada).
func claveReservada(ctx context.Context, in EntradaAviso) error {
	tv := strings.HasPrefix(in.IdempotencyKey, prefijoClaveTV)
	if (contexto.ActorDe(ctx).Tipo == contexto.ActorIntegracion && strings.HasPrefix(in.IdempotencyKey, "iris:")) || (tv && in.credencialesTV == "") {
		return nucleo.NuevoProblema(http.StatusUnprocessableEntity, "idempotency_key_reservada", "Idempotency-Key reservada",
			"El prefijo iris: es de los avisos que pide Iris; Argos usa argos:aviso:<plantilla>:<envio_id> (§6.2)",
			nucleo.ErrorCampo{Field: nucleo.CabeceraIdempotencia, Message: "Prefijo reservado", Rule: "reservada"})
	}
	return nil
}

// repeticion devuelve el aviso de la misma clave (con su estado actual) o nil si es nueva.
func repeticion(ctx context.Context, q *mensajeriabd.Queries, in EntradaAviso) (*AvisoCreado, error) {
	usuario := usuarioDe(ctx)
	if usuario == nil {
		return nil, nil
	}
	a, err := q.AvisoPorClave(ctx, mensajeriabd.AvisoPorClaveParams{UsuarioID: *usuario, IdempotencyKey: in.IdempotencyKey})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !bytes.Equal(a.HashPeticion, hashDe(in)) {
		return nil, idempotenciaReutilizada()
	}
	r := aCreado(a, true)
	return &r, nil
}

// Ejecutar crea el aviso (o devuelve el de la misma clave).
func (k *EnviarAviso) Ejecutar(ctx context.Context, in EntradaAviso) (AvisoCreado, error) {
	in.normalizar()
	previo, err := k.previo.Ejecutar(ctx, in)
	if err != nil {
		return AvisoCreado{}, err
	}
	if previo != nil {
		return *previo, nil
	}
	var contacto argos.ContactoArgos
	if k.m.cfg.Contactos != nil {
		if contacto, err = k.m.cfg.Contactos.ContactoCliente(ctx, in.ClienteID); err != nil {
			return AvisoCreado{}, err
		}
	}
	return k.final.Ejecutar(ctx, entradaFinalAviso{EntradaAviso: in, contacto: contacto, hash: hashDe(in)})
}

// avisoAuditable es lo que queda en auditoria.cambios (sin el destino).
type avisoAuditable struct {
	EmpresaID int64   `json:"empresa_id"`
	ClienteID int64   `json:"cliente_id"`
	Plantilla string  `json:"plantilla"`
	Estado    string  `json:"estado"`
	Motivo    *string `json:"motivo"`
	Canal     *string `json:"canal"`
}

func auditable(a mensajeriabd.MensajeriaAviso) avisoAuditable {
	return avisoAuditable{EmpresaID: a.EmpresaID, ClienteID: a.ClienteID, Plantilla: a.Plantilla, Estado: a.Estado, Motivo: a.Motivo, Canal: a.Canal}
}

func (k *EnviarAviso) crear(ctx context.Context, t *auditoria.Tx, in entradaFinalAviso) (AvisoCreado, error) {
	m := k.m
	q := mensajeriabd.New(t)
	t.FijarEmpresa(in.EmpresaID)
	if err := q.BloquearAvisosCliente(ctx, mensajeriabd.BloquearAvisosClienteParams{EmpresaID: in.EmpresaID, ClienteID: in.ClienteID}); err != nil {
		return AvisoCreado{}, err
	}
	// Otra petición con la misma clave pudo terminar mientras se consultaba Argos.
	if r, err := repeticion(ctx, q, in.EntradaAviso); err != nil || r != nil {
		if r != nil {
			return *r, err
		}
		return AvisoCreado{}, err
	}
	c := in.contacto
	if !c.Existe || !c.EnEmpresa(in.EmpresaID) {
		t.Anotar(map[string]any{"cliente_en_argos": c.Existe})
		return AvisoCreado{}, clienteFueraDeEmpresa()
	}
	if in.ServicioID != nil {
		if e, ok := c.Servicios[*in.ServicioID]; !ok || e != in.EmpresaID {
			return AvisoCreado{}, nucleo.NuevoProblema(http.StatusUnprocessableEntity, "servicio_fuera_de_empresa", "Servicio fuera de la empresa",
				"El servicio no es del cliente o no es de la empresa", nucleo.ErrorCampo{Field: "servicio_id", Message: "No es un servicio del cliente en la empresa", Rule: "empresa"})
		}
	}
	p, _ := PlantillaPorCodigo(in.Plantilla)
	ahora := m.ahora()
	if in.CanalPreferido == CanalAuto {
		var err error
		if in.candidatos, err = m.candidatosAuto(ctx, q, in.EntradaAviso, ahora); err != nil {
			return AvisoCreado{}, err
		}
	}
	var ordenID *int64
	if in.Origen != nil {
		// La orden debe ser de Iris y de ese servicio (§6.2): si no, 422 origen_invalido.
		n, _ := strconv.ParseInt(in.Origen.ID, 10, 64)
		if _, err := q.OrdenDeServicioParaAviso(ctx, mensajeriabd.OrdenDeServicioParaAvisoParams{ID: n, ServicioID: in.ServicioID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return AvisoCreado{}, origenInvalido("origen.id no es una orden de Iris de ese servicio")
			}
			return AvisoCreado{}, err
		}
		ordenID = &n
	}
	var detalle *string
	variables := in.Variables
	if p.Codigo == PlantillaBienvenidaServicio {
		// Las cuentas para pagar las inserta Iris de su instantánea (§12.5 y §7.8), nunca de Argos.
		cuentas, err := q.CuentasParaBienvenida(ctx, mensajeriabd.CuentasParaBienvenidaParams{EmpresaID: in.EmpresaID, Hace24h: ptrTiempo(ahora.Add(-24 * time.Hour))})
		if err != nil {
			return AvisoCreado{}, err
		}
		variables = maps.Clone(in.Variables)
		if len(cuentas) == 0 {
			p, _ = PlantillaPorCodigo(PlantillaBienvenidaSinCuentas)
			sin := "sin_cuentas"
			detalle = &sin
		} else {
			variables["cuentas"] = textoCuentas(cuentas)
		}
	}
	if p.Codigo == PlantillaCredencialesTV {
		// La referencia al depósito, nunca la contraseña (avisos_tv.go).
		variables = maps.Clone(variables)
		variables["contrasena_tv"] = in.credencialesTV
	}
	id, err := uuid.NewV7()
	if err != nil {
		return AvisoCreado{}, err
	}
	fila := mensajeriabd.InsertarAvisoParams{
		ID: id, EmpresaID: in.EmpresaID, ClienteID: in.ClienteID, ServicioID: in.ServicioID, Plantilla: p.Codigo, OrdenID: ordenID, Detalle: detalle,
		CanalPreferido: in.CanalPreferido, Prioridad: in.Prioridad, Origen: origenDe(ctx), Estado: EstadoEnCola,
		UsuarioID: usuarioDe(ctx), IdempotencyKey: &in.IdempotencyKey, HashPeticion: in.hash, VenceEn: p.venceEn(in.Variables, m.cfg.Zona, ahora), CreadoEn: ahora,
		CanalesPermitidos: in.CanalesPermitidos, SuscripcionID: in.SuscripcionID,
	}
	if in.Recordatorio != nil {
		if fila.Recordatorio, err = json.Marshal(in.Recordatorio); err != nil {
			return AvisoCreado{}, err
		}
	}
	if a := contexto.ActorDe(ctx); a.TokenID != 0 {
		fila.TokenID = &a.TokenID
	}
	if fila.Variables, err = json.Marshal(variables); err != nil {
		return AvisoCreado{}, err
	}
	motivo, err := m.decidir(ctx, q, in, p, &fila, ahora)
	if err != nil {
		return AvisoCreado{}, err
	}
	if motivo != "" {
		fila.Estado, fila.Motivo, fila.FinalizadoEn = EstadoBloqueado, &motivo, &ahora
	} else {
		_, fin := m.cfg.Silencio.enSilencio(ahora, m.cfg.Zona)
		fila.ProgramadoEn = &fin
	}
	// Las copias a contactos se deciden antes de insertar: el original y las copias toman los candados
	// de sus números juntos y en orden (el límite por número cuenta los dos).
	plan, err := m.planDeCopias(ctx, q, fila, p)
	if err != nil {
		return AvisoCreado{}, err
	}
	if err := bloquearNumeros(ctx, q, fila.EmpresaID, fila.Destino, plan); err != nil {
		return AvisoCreado{}, err
	}
	a, err := q.InsertarAviso(ctx, fila)
	if errors.Is(err, pgx.ErrNoRows) {
		// La misma clave entró a la vez (ON CONFLICT): se devuelve ese aviso.
		r, err := repeticion(ctx, q, in.EntradaAviso)
		if err == nil && r == nil {
			err = nucleo.Conflicto("idempotencia_en_curso", "Una petición con esta clave sigue en curso; vuelve a intentar")
		}
		if err != nil {
			return AvisoCreado{}, err
		}
		return *r, nil
	}
	if err != nil {
		return AvisoCreado{}, err
	}
	t.RegistrarCambios("aviso", a.ID, nil, auditable(a))
	if a.Estado == EstadoEnCola {
		if err := m.encolar(ctx, t.Tx, ArgsEnviarAviso{AvisoID: a.ID, programado: *a.ProgramadoEn}); err != nil {
			return AvisoCreado{}, err
		}
	}
	if err := t.Emitir("aviso.creado", map[string]any{
		"aviso_id": a.ID, "empresa_id": a.EmpresaID, "cliente_id": a.ClienteID, "servicio_id": a.ServicioID, "plantilla": a.Plantilla,
		"estado": a.Estado, "motivo": a.Motivo, "origen": a.Origen, "prioridad": a.Prioridad, "programado_en": a.ProgramadoEn,
		"idempotency_key": a.IdempotencyKey,
	}); err != nil {
		return AvisoCreado{}, err
	}
	return aCreado(a, false), m.avisosAContactos(ctx, t, q, a, fila, plan, ahora)
}

// PlantillasCobro son las plantillas de §6.3 que también salen a los contactos con «avisos» (§3.5).
var PlantillasCobro = map[string]bool{"factura_por_vencer": true, "factura_vencida": true, "corte_por_falta_de_pago": true}

// avisosAContactos: un aviso de cobro que quedó en cola sale también a los contactos del cliente con
// «avisos» que cubren el servicio (§3.5, A42/B22), uno por contacto, al número que Iris tiene en su
// caché de contactos (nunca del cuerpo del aviso): el principal o, si ese no tiene permiso, el
// siguiente. Solo con permiso vigente del número (§6.4) y sin baja pedida en el chat, y con el límite
// diario por número (el mismo de un cliente, bajo su candado). Un original bloqueado no genera
// copias. Las copias se auditan y emiten aviso.creado (con aviso_padre_id), sin Idempotency-Key ni
// webhooks hacia Argos (origen iris).
// destinoContacto: el número elegido de un contacto para su copia.
type destinoContacto struct {
	contacto int64
	numero   string
}

// planCopias: a quién sale la copia de un aviso de cobro (se calcula antes de insertar el original,
// para tomar todos los candados de números juntos y en orden). motivo: por qué no hay copias.
type planCopias struct {
	r        *resuelto
	destinos []destinoContacto
	motivo   string
}

func (m *Modulo) planDeCopias(ctx context.Context, q *mensajeriabd.Queries, fila mensajeriabd.InsertarAvisoParams, p Plantilla) (planCopias, error) {
	var plan planCopias
	// Los contactos con «avisos» reciben solo por WhatsApp (0.15.0 §13.3, C13): con auto, solo si el
	// canal elegido para el titular es WhatsApp.
	if !PlantillasCobro[fila.Plantilla] || fila.Canal == nil || *fila.Canal != CanalWhatsApp || fila.Estado != EstadoEnCola {
		return plan, nil
	}
	ks, err := q.ContactosConAvisos(ctx, mensajeriabd.ContactosConAvisosParams{ClienteID: fila.ClienteID, Empresa: fila.EmpresaID, ServicioID: fila.ServicioID})
	if err != nil || len(ks) == 0 {
		return plan, err
	}
	r, err := m.resolver(ctx, q, fila.EmpresaID, CanalWhatsApp)
	if err != nil {
		return plan, err
	}
	if r == nil || !r.a.PermiteAvisos() || !r.a.Aprobada(p.Codigo) {
		return plan, nil
	}
	if plantillaConDatosTitular(r, p.Codigo) {
		// La plantilla de Meta lleva datos del titular (nombre, código o plan): no sale a contactos.
		plan.motivo = CopiasSinPlantillaContacto
		return plan, nil
	}
	plan.r = r
	hecho := map[int64]bool{}
	for _, k := range ks {
		if hecho[k.ContactoID] {
			continue
		}
		ok, err := m.numeroPuedeRecibir(ctx, q, fila.EmpresaID, fila.ClienteID, k.Numero)
		if err != nil {
			return plan, err
		}
		if !ok {
			// Sin permiso o con baja: se prueba el siguiente número del mismo contacto.
			continue
		}
		hecho[k.ContactoID] = true
		plan.destinos = append(plan.destinos, destinoContacto{contacto: k.ContactoID, numero: k.Numero})
	}
	return plan, nil
}

// bloquearNumeros toma los candados de los números (el del original y los de las copias) juntos y en
// orden: dos avisos que comparten números nunca se bloquean entre sí.
func bloquearNumeros(ctx context.Context, q *mensajeriabd.Queries, empresa int64, original *string, plan planCopias) error {
	numeros := []string{}
	if original != nil {
		numeros = append(numeros, *original)
	}
	for _, d := range plan.destinos {
		numeros = append(numeros, d.numero)
	}
	slices.Sort(numeros)
	for _, n := range slices.Compact(numeros) {
		if err := q.BloquearAvisosNumero(ctx, mensajeriabd.BloquearAvisosNumeroParams{EmpresaID: empresa, Destino: n}); err != nil {
			return err
		}
	}
	return nil
}

// avisosAContactos crea las copias del plan (los candados ya están tomados). Un aviso de cobro en cola
// sale también a los contactos del cliente con «avisos» que cubren el servicio (§3.5, A42/B22), uno por
// contacto, al número de la caché, con su permiso por número y el límite diario por número. Las
// copias se auditan y emiten aviso.creado (con aviso_padre_id), sin Idempotency-Key ni webhooks hacia
// Argos (origen iris). Si la plantilla lleva datos del titular, queda en el historial del original.
func (m *Modulo) avisosAContactos(ctx context.Context, t *auditoria.Tx, q *mensajeriabd.Queries, padre mensajeriabd.MensajeriaAviso,
	base mensajeriabd.InsertarAvisoParams, plan planCopias, ahora time.Time) error {
	if plan.motivo != "" {
		motivo := plan.motivo
		if err := q.MarcarCopiasAviso(ctx, mensajeriabd.MarcarCopiasAvisoParams{ID: padre.ID, CopiasMotivo: &motivo}); err != nil {
			return err
		}
		t.Anotar(map[string]any{"copias_contactos": motivo})
		return nil
	}
	r := plan.r
	for _, d := range plan.destinos {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		numero, medio := d.numero, CanalWhatsApp
		fila := base
		fila.ID, fila.Origen, fila.IdempotencyKey, fila.HashPeticion, fila.Estado, fila.Motivo, fila.FinalizadoEn = id, "iris", nil, nil, EstadoEnCola, nil, nil
		fila.Canal, fila.CanalID, fila.Remitente, fila.Destino, fila.ProgramadoEn = &medio, r.canalID, &r.remitente, &numero, nil
		n, err := q.ContarAvisosNumeroDelDia(ctx, mensajeriabd.ContarAvisosNumeroDelDiaParams{EmpresaID: padre.EmpresaID, Destino: numero,
			Desde: inicioDelDia(ahora, m.cfg.Zona)})
		if err != nil {
			return err
		}
		// Urgente salta el límite diario, pero no el tope duro de un número.
		limite := int64(m.cfg.LimiteDiario)
		if padre.Prioridad == "urgente" {
			limite = int64(m.cfg.LimiteDiario * TopeUrgenteNumero)
		}
		if n >= limite {
			motivo := MotivoLimiteDiario
			fila.Estado, fila.Motivo, fila.FinalizadoEn = EstadoBloqueado, &motivo, &ahora
		} else {
			_, fin := m.cfg.Silencio.enSilencio(ahora, m.cfg.Zona)
			fila.ProgramadoEn = &fin
		}
		a, err := q.InsertarAviso(ctx, fila)
		if err != nil {
			return err
		}
		if err := q.FijarAvisoContacto(ctx, mensajeriabd.FijarAvisoContactoParams{ID: a.ID, AvisoPadreID: pgtype.UUID{Bytes: padre.ID, Valid: true},
			ContactoArgosID: &d.contacto}); err != nil {
			return err
		}
		t.RegistrarCambios("aviso", a.ID, nil, auditable(a))
		if a.Estado == EstadoEnCola {
			if err := m.encolar(ctx, t.Tx, ArgsEnviarAviso{AvisoID: a.ID, programado: *a.ProgramadoEn}); err != nil {
				return err
			}
		}
		// Nunca el número ni el contacto en claro: solo el aviso del que es copia.
		if err := t.Emitir("aviso.creado", map[string]any{"aviso_id": a.ID, "empresa_id": a.EmpresaID, "cliente_id": a.ClienteID,
			"servicio_id": a.ServicioID, "plantilla": a.Plantilla, "estado": a.Estado, "motivo": a.Motivo, "origen": a.Origen,
			"prioridad": a.Prioridad, "programado_en": a.ProgramadoEn, "aviso_padre_id": padre.ID}); err != nil {
			return err
		}
	}
	return nil
}

// CopiasSinPlantillaContacto: la plantilla de Meta del aviso lleva datos del titular; no hay copias.
const CopiasSinPlantillaContacto = "sin_plantilla_contacto"

// TopeUrgenteNumero: un aviso urgente salta el límite diario de un número de contacto, pero nunca
// pasa de este múltiplo del límite.
const TopeUrgenteNumero = 2

// plantillaConDatosTitular: la plantilla de Meta de avisos para ese código lleva el nombre, el código o
// el plan del titular.
func plantillaConDatosTitular(r *resuelto, codigo string) bool {
	if w, ok := r.a.(*whatsappCloud); ok {
		if pm, ok := w.avisos[codigo]; ok {
			return necesitaDatosCliente(pm)
		}
	}
	return false
}

// numeroPuedeRecibir: el número de un contacto tiene permiso por número vigente (§6.4) y no pidió la
// baja en el chat.
func (m *Modulo) numeroPuedeRecibir(ctx context.Context, q *mensajeriabd.Queries, empresa, cliente int64, numero string) (bool, error) {
	v, err := q.ConsentimientoVigenteNumero(ctx, mensajeriabd.ConsentimientoVigenteNumeroParams{EmpresaID: empresa, ClienteID: cliente,
		Canal: CanalWhatsApp, Telefono: numero})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil || v.Estado != "acepta" {
		return false, err
	}
	b, err := q.ConsentimientoNumeroVigente(ctx, mensajeriabd.ConsentimientoNumeroVigenteParams{Empresa: empresa, Telefono: numero})
	if errors.Is(err, pgx.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return b.Estado != "baja", nil
}

// origenDe: los avisos de un usuario de integración de Argos son de Argos (sus webhooks van a
// Argos); los demás, de Iris.
func origenDe(ctx context.Context) string {
	if contexto.ActorDe(ctx).Tipo == contexto.ActorIntegracion {
		return "argos"
	}
	return "iris"
}

// decidir aplica las reglas de §6.2 y §6.5 en este orden: permiso registrado, baja, contacto, canal
// (configurado, que admite avisos y con la plantilla aprobada) y límite diario. Devuelve el motivo
// del bloqueo ("" = en cola) y completa canal, remitente y destino. Con auto (0.15.0), el canal es el
// primero de los declarados que puede enviarlo (decidirAuto).
func (m *Modulo) decidir(ctx context.Context, q *mensajeriabd.Queries, in entradaFinalAviso, p Plantilla, fila *mensajeriabd.InsertarAvisoParams, ahora time.Time) (string, error) {
	var motivo string
	var err error
	if in.CanalPreferido == CanalAuto {
		motivo, err = m.decidirAuto(ctx, q, in, p, fila)
	} else {
		motivo, err = m.probarMedioAviso(ctx, q, in, p, fila, in.CanalPreferido)
	}
	if err != nil || motivo != "" {
		return motivo, err
	}
	if in.Prioridad != "urgente" {
		n, err := q.ContarAvisosDelDia(ctx, mensajeriabd.ContarAvisosDelDiaParams{EmpresaID: in.EmpresaID, ClienteID: in.ClienteID,
			Desde: inicioDelDia(ahora, m.cfg.Zona)})
		if err != nil {
			return "", err
		}
		if n >= int64(m.cfg.LimiteDiario) {
			return MotivoLimiteDiario, nil
		}
	}
	return "", nil
}

// probarMedioAviso: permiso, baja, contacto y canal de un medio. "" = el aviso puede salir por ahí (deja
// canal, remitente y destino en la fila).
func (m *Modulo) probarMedioAviso(ctx context.Context, q *mensajeriabd.Queries, in entradaFinalAviso, p Plantilla, fila *mensajeriabd.InsertarAvisoParams, medio string) (string, error) {
	vigente, err := q.ConsentimientoVigente(ctx, mensajeriabd.ConsentimientoVigenteParams{EmpresaID: in.EmpresaID, ClienteID: in.ClienteID, Canal: medio})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return MotivoSinPermiso, nil
	case err != nil:
		return "", err
	case vigente.Estado == "baja":
		return MotivoBaja, nil
	}
	destino := destinoDe(in.contacto, medio)
	if destino == "" {
		return MotivoSinContacto, nil
	}
	if medio != CanalWhatsApp {
		return MotivoCanalNoDisponible, nil
	}
	r, err := m.resolver(ctx, q, in.EmpresaID, medio)
	if err != nil {
		return "", err
	}
	if r == nil || !r.a.PermiteAvisos() || !r.a.Aprobada(p.Codigo) || faltaDatoOpcional(r, p, in.Variables) {
		return MotivoCanalNoDisponible, nil
	}
	fila.Canal, fila.CanalID, fila.Remitente, fila.Destino = &medio, r.canalID, &r.remitente, &destino
	return "", nil
}

// faltaDatoOpcional: la plantilla de Meta del código pide una variable opcional (0.15.0: concepto,
// reintenta_el) que el aviso no trae. No se manda vacía (Meta la rechaza): por ese canal no sale.
func faltaDatoOpcional(r *resuelto, p Plantilla, v map[string]string) bool {
	ausentes := p.opcionalesAusentes(v)
	if len(ausentes) == 0 {
		return false
	}
	w, ok := r.a.(*whatsappCloud)
	if !ok {
		return false
	}
	pm, ok := w.avisos[p.Codigo]
	if !ok {
		return false
	}
	for _, x := range pm.Parametros {
		for _, a := range ausentes {
			if x.Dato == a || (a == "reintenta_el" && x.Dato == "fecha_reintento") {
				return true
			}
		}
	}
	return false
}

// destinoDe: el teléfono E.164 del cliente (primero el móvil) para WhatsApp; "" si no hay uno válido.
func destinoDe(c argos.ContactoArgos, medio string) string {
	if medio != CanalWhatsApp && medio != CanalTelegram {
		return ""
	}
	tels := append(formato.Telefonos("movil", c.Movil), formato.Telefonos("telefono", c.Telefono)...)
	if p := formato.Principal(tels); p != nil && p.E164 != nil {
		return *p.E164
	}
	return ""
}

// ArgsEnviarAviso es el job que manda un aviso en cola.
type ArgsEnviarAviso struct {
	AvisoID    uuid.UUID `json:"aviso_id"`
	programado time.Time
}

// Kind implementa river.JobArgs.
func (ArgsEnviarAviso) Kind() string { return "mensajeria.enviar_aviso" }

// InsertOpts: en la cola de mensajería, después del horario de silencio si toca.
func (a ArgsEnviarAviso) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: Cola, MaxAttempts: 8, ScheduledAt: a.programado}
}

// VerAviso (GET /mensajeria/avisos/:id, mensajeria.enviar) ---------------------------------------

// EntradaVerAviso es el id del aviso.
type EntradaVerAviso struct {
	ID string `json:"id" path:"id" maxLength:"64" doc:"aviso_id"`
}

func nuevoVerAviso(_ *Modulo) *auditoria.Caso[EntradaVerAviso, AvisoDetalle] {
	return auditoria.Nuevo(auditoria.Caso[EntradaVerAviso, AvisoDetalle]{
		Accion: "mensajeria.ver_aviso", Permiso: nucleo.PermMensajeriaEnviar, SinEmpresa: true,
		AuditarExito: func(AvisoDetalle) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaVerAviso) (AvisoDetalle, error) {
			noExiste := nucleo.NoEncontrado("El aviso no existe")
			id, err := uuid.Parse(in.ID)
			if err != nil {
				return AvisoDetalle{}, noExiste
			}
			a, err := mensajeriabd.New(t).AvisoPorID(ctx, id)
			if errors.Is(err, pgx.ErrNoRows) {
				return AvisoDetalle{}, noExiste
			}
			if err != nil {
				return AvisoDetalle{}, err
			}
			// Cada integración solo ve sus avisos: los de otra son 404, como uno inexistente.
			if u := usuarioDe(ctx); u != nil && (a.UsuarioID == nil || *a.UsuarioID != *u) {
				return AvisoDetalle{}, noExiste
			}
			// Ni de una empresa que ya no es de la integración (0.6.1 §6.6).
			if err := exigirEmpresa(ctx, t, a.EmpresaID); err != nil {
				var p *nucleo.Problema
				if errors.As(err, &p) && p.Status < 500 {
					return AvisoDetalle{}, noExiste
				}
				return AvisoDetalle{}, err
			}
			return aDetalle(a), nil
		},
	})
}

// textoCuentas: las cuentas para pagar como las lee el cliente («Banco Industrial, monetaria 123…, a
// nombre de …»), separadas por punto y coma. Sin saltos de línea (los parámetros de Meta no los admiten).
func textoCuentas(cuentas []mensajeriabd.CuentasParaBienvenidaRow) string {
	partes := make([]string, 0, len(cuentas))
	for _, c := range cuentas {
		t := strings.TrimSpace(c.BancoNombre)
		if c.Tipo != nil && *c.Tipo != "" {
			t += " " + *c.Tipo
		}
		t += " " + strings.TrimSpace(c.Numero)
		if c.Titular != nil {
			t += " a nombre de " + strings.TrimSpace(*c.Titular)
		}
		partes = append(partes, strings.TrimSpace(t))
	}
	return strings.Join(partes, "; ")
}
