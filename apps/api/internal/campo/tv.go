package campo

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	campobd "github.com/HCDestroyer/iris/apps/api/internal/campo/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// TV en la orden de instalación (contrato argosisp.md 0.17.0 §12.2, pedido B38). En un servicio con
// IPTV (y con capacidades.iptv de Argos), el técnico puede escribir el usuario y la contraseña de TV
// (orden.anotar_tv; opcionales: vacíos, Argos los genera). Iris los manda en `iptv` del pedido que
// active el servicio —aprovisionar (la activación desde la orden) o activar-instalacion (el cierre en
// modo «al cerrar»)— y sigue el paso Nodo: campo.tv_intentos, con su resultado por la cola, el webhook
// instalacion.* o la consulta a los 10 min. Si falla (nodo_no_disponible o nodo_rechazo), «Reintentar
// TV» (orden.reintentar_tv o POST /ordenes/{id}/reintentar-tv) llama reintentar-iptv sin repetir la ONU,
// el comodato ni la activación; el técnico con la orden abierta y el panel siempre (también cerrada).
// La orden se puede cerrar con Internet activo y la TV pendiente o fallida.
//
// La contraseña nunca se guarda en campo: va cifrada al depósito de tránsito (pendientes) y se borra al
// 2xx de Argos; con entrega_credenciales = iris, una segunda copia espera al mensaje al cliente (solo
// si el técnico las escribió) y la mensajería la borra al terminar el aviso; a más tardar se borra al
// cerrar, cancelar o fallar la orden (limpiarTV). El mensaje solo consta como enviado cuando la
// mensajería lo confirma (aviso.enviado); si no salió antes del cierre, el técnico las entrega en
// persona. Nunca va en eventos, logs, respuestas ni en la auditoría (***).
//
// Lo que escribió el técnico nunca se descarta en silencio: si no se usó (Argos lo rechazó y el pedido
// salió sin ello, la contraseña se borró antes de mandarse o la TV se pidió sin ella), queda la marca
// credenciales_reemplazadas con el código, una entrada en el historial y el aviso al técnico.

// Operaciones del lote.
const (
	OpAnotarTV     = "orden.anotar_tv"
	OpReintentarTV = "orden.reintentar_tv"
)

// Eventos de la TV (contratos/eventos.md). Nunca la contraseña.
const (
	EventoTVAnotada               = "orden.tv_anotada"
	EventoTVPedida                = "orden.tv_pedida"
	EventoTVCambiada              = "orden.tv_cambiada"
	EventoTVCredencialesPorEnviar = "orden.tv_credenciales_por_enviar" //nolint:gosec // nombre de un evento, no una credencial
	EventoTVMensajeCambiado       = "orden.tv_mensaje_cambiado"
)

// CausaCredencialesReemplazadas: lo que escribió el técnico no se usó (historial y aviso).
const CausaCredencialesReemplazadas = "credenciales_reemplazadas" //nolint:gosec // nombre de una causa, no una credencial

// CodigoCredencialesVencidas: la contraseña del técnico ya se había borrado al pedir la TV (7 días, un
// intento anterior que la consumió, o la orden cerrada antes de pedirla).
const CodigoCredencialesVencidas = "credenciales_vencidas" //nolint:gosec // código, no una credencial

// plantillaCredencialesTV: la plantilla del aviso con las credenciales (mensajeria.PlantillaCredencialesTV).
const plantillaCredencialesTV = "credenciales_tv" //nolint:gosec // código de plantilla, no una credencial

// PrefijoClaveMensajeTV: la Idempotency-Key del aviso con las credenciales (iris:tv-credenciales:<orden>:<intento>).
const PrefijoClaveMensajeTV = "iris:tv-credenciales:"

// Estados de un intento de TV.
const (
	TVPendiente  = "pendiente"
	TVEnProceso  = "en_proceso"
	TVLista      = "lista"
	TVFallida    = "fallida"
	TVDescartada = "descartada"
	// TVNinguna: la orden no tiene intentos (solo en el estado).
	TVNinguna = "ninguna"
)

// Orígenes de un intento de TV.
const (
	OrigenTVActivacion = "activacion"
	OrigenTVCierre     = "cierre"
	OrigenTVReintento  = "reintento"
)

// Estados del mensaje con las credenciales al cliente (entrega_credenciales = iris).
const (
	MensajeTVNoAplica  = "no_aplica"
	MensajeTVPorEnviar = "por_enviar"
	MensajeTVEnviado   = "enviado"
	MensajeTVFallido   = "fallido"
	MensajeTVEnPersona = "en_persona"
)

var reUsuarioTV = regexp.MustCompile(`^[a-z0-9._-]{4,32}$`)

// contrasenaTVValida: de 8 a 64 caracteres ASCII visibles, sin espacios (^[!-~]{8,64}$, §12.2).
func contrasenaTVValida(c string) bool {
	if len(c) < 8 || len(c) > 64 {
		return false
	}
	for i := 0; i < len(c); i++ {
		if c[i] < '!' || c[i] > '~' {
			return false
		}
	}
	return true
}

// --- Entradas y salidas ------------------------------------------------------------------------

// EntradaAnotarTV son los datos de orden.anotar_tv.
type EntradaAnotarTV struct {
	ID         int64   `json:"-"`
	Usuario    *string `json:"usuario,omitempty" doc:"Opcional: ^[a-z0-9._-]{4,32}$ (422 credenciales_invalidas). Vacío: lo genera Argos"`
	Contrasena *string `json:"contrasena,omitempty" auditoria:"sensible" doc:"Opcional: ^[!-~]{8,64}$ (422 credenciales_invalidas). Vacía: la genera Argos. Nunca se devuelve ni queda en Iris: viaja cifrada hasta Argos y se borra"`
	Sync       *OpSync `json:"-"`
}

func (e EntradaAnotarTV) ordenID() int64 { return e.ID }

// EntradaReintentarTV son los datos de orden.reintentar_tv y de POST /ordenes/{id}/reintentar-tv.
type EntradaReintentarTV struct {
	ID         int64   `json:"-"`
	Usuario    *string `json:"usuario,omitempty" doc:"Opcional: otro usuario de TV (p. ej. tras nodo_rechazo por usuario ocupado). Vacío: Argos usa el que ya tiene el servicio"`
	Contrasena *string `json:"contrasena,omitempty" auditoria:"sensible" doc:"Opcional: ^[!-~]{8,64}$. Vacía: se conserva la anterior. Nunca se devuelve ni queda en Iris"`
	Sync       *OpSync `json:"-"`
}

func (e EntradaReintentarTV) ordenID() int64 { return e.ID }

// IntentoTV es un pedido del paso Nodo. Nunca la contraseña.
type IntentoTV struct {
	ID                  uuid.UUID  `json:"id"`
	Intento             int32      `json:"intento"`
	Origen              string     `json:"origen" enum:"activacion,cierre,reintento" doc:"activacion: con «Activar servicio»; cierre: con activar-instalacion al cerrar; reintento: «Reintentar TV»"`
	Estado              string     `json:"estado" enum:"pendiente,en_proceso,lista,fallida,descartada" doc:"pendiente: aún no llega a Argos; en_proceso: esperando a Nodo; lista; fallida: ver causa; descartada: la activación falló antes de la TV"`
	Usuario             *string    `json:"usuario" nullable:"true" doc:"El usuario de TV pedido (null: lo genera Argos) o el que confirmó Nodo"`
	ConContrasena       bool       `json:"conContrasena" doc:"Se mandó una contraseña escrita (nunca se muestra)"`
	AprovisionamientoID *int64     `json:"aprovisionamientoId" nullable:"true"`
	Causa               *string    `json:"causa" nullable:"true" doc:"Con fallida: nodo_no_disponible, nodo_rechazo o el código de Argos que rechazó el pedido (iptv_usuario_ocupado, credenciales_invalidas…)"`
	CausaTexto          *string    `json:"causaTexto" nullable:"true" doc:"La causa en palabras de la persona, sin nombres de sistemas"`
	CodigoNodo          *string    `json:"codigoNodo" nullable:"true" doc:"Con nodo_rechazo: el code de Nodo (solo con ordenes.ver: el panel)"`
	Reintentable        *bool      `json:"reintentable" nullable:"true"`
	Detalle             *string    `json:"detalle" nullable:"true" doc:"Texto de Argos, sin secretos (solo con ordenes.ver: el panel)"`
	AbonadoEstado       *string    `json:"abonadoEstado" nullable:"true" enum:"pendiente,activo,corte,baja" doc:"El estado del abonado en Nodo (con lista)"`
	Equipos             *int32     `json:"equipos" nullable:"true" doc:"Decodificadores o apps que Nodo reportó (con lista)"`
	CreadoEn            time.Time  `json:"creadoEn"`
	ActualizadoEn       time.Time  `json:"actualizadoEn"`
	ResueltoEn          *time.Time `json:"resueltoEn" nullable:"true"`
}

// TVOrden: la TV de una instalación (0.17.0 §12.2). Nunca la contraseña.
type TVOrden struct {
	Disponible              bool        `json:"disponible" doc:"El servicio tiene TV y Argos hace el paso Nodo (capacidades.iptv): el paso «TV del cliente» aparece"`
	NoDisponible            *string     `json:"noDisponible" nullable:"true" doc:"Por qué no: no_es_instalacion, sin_servicio, sin_iptv (el servicio no tiene TV) o sin_capacidad (Argos < 0.17.0)"`
	Entrega                 string      `json:"entrega" enum:"ninguno,iris,argos" doc:"Quién le entrega las credenciales al cliente (capacidades.iptv de la empresa): ninguno (el técnico en persona), iris (por WhatsApp, solo si el técnico las escribió; si no, Argos) o argos"`
	Usuario                 *string     `json:"usuario" nullable:"true" doc:"El usuario de TV que anotó el técnico (null: se genera)"`
	ConContrasena           bool        `json:"conContrasena" doc:"El técnico escribió una contraseña (nunca se muestra)"`
	AnotadoEn               *time.Time  `json:"anotadoEn" nullable:"true"`
	Mensaje                 string      `json:"mensaje" enum:"no_aplica,por_enviar,enviado,fallido,en_persona" doc:"El mensaje con las credenciales al cliente (entrega iris): por_enviar (cuando la TV quede lista, o pedido y aún sin confirmar), enviado (la mensajería confirmó el envío), fallido (no salió: el técnico las entrega en persona) o en_persona (la orden se cerró sin que saliera: el técnico las entrega)"`
	PedidaAlCerrar          bool        `json:"pedidaAlCerrar" doc:"La TV se pide al cerrar la orden (modo «al cerrar»): con entrega iris, si el técnico escribe las credenciales las entrega en persona (el mensaje no alcanza a salir)"`
	CredencialesDescartadas bool        `json:"credencialesDescartadas" doc:"Lo que escribió el técnico no se usó (se generaron otras): no debe darle al cliente las que escribió"`
	DescarteCodigo          *string     `json:"descarteCodigo" nullable:"true" doc:"Con credencialesDescartadas: el código que lo causó (iptv_usuario_ocupado, credenciales_invalidas, credenciales_vencidas…; solo con ordenes.ver)"`
	Estado                  string      `json:"estado" enum:"ninguna,pendiente,en_proceso,lista,fallida,descartada" doc:"El del último intento"`
	Internet                string      `json:"internet" enum:"ninguna,pendiente,en_proceso,listo,fallido" doc:"La activación de Internet desde la orden (el intento vivo o el último): ninguna = se activa al cerrar"`
	Actual                  *IntentoTV  `json:"actual,omitempty" required:"false" doc:"El último intento"`
	Intentos                []IntentoTV `json:"intentos" doc:"Del último al primero"`
	PuedeAnotar             bool        `json:"puedeAnotar" doc:"El técnico todavía puede escribir o cambiar el usuario y la contraseña (aún no se pidió a Argos)"`
	PuedeReintentar         bool        `json:"puedeReintentar" doc:"«Reintentar TV» está disponible para quien lee (falló por el paso Nodo, sin otro intento vivo, con el permiso y el acceso)"`
}

// --- Filas (SQL a mano: dos tablas pequeñas de este caso) ---------------------------------------

type filaTVOrden struct {
	OrdenID           int64
	EmpresaID         *int64
	Usuario           *string
	ConContrasena     bool
	TransitoID        *uuid.UUID
	TransitoMensajeID *uuid.UUID
	Entrega           string
	MensajeEstado     string
	MensajeClave      *string
	AnotadoEn         *time.Time
	DescartadasEn     *time.Time
	DescarteCodigo    *string
}

const columnasTVOrden = `orden_id, empresa_id, usuario, con_contrasena, transito_id, transito_mensaje_id, entrega, mensaje_estado, mensaje_clave,
	anotado_en, descartadas_en, descarte_codigo`

func escanearTVOrden(r pgx.Row) (filaTVOrden, error) {
	var f filaTVOrden
	err := r.Scan(&f.OrdenID, &f.EmpresaID, &f.Usuario, &f.ConContrasena, &f.TransitoID, &f.TransitoMensajeID, &f.Entrega, &f.MensajeEstado,
		&f.MensajeClave, &f.AnotadoEn, &f.DescartadasEn, &f.DescarteCodigo)
	return f, err
}

func leerTVOrden(ctx context.Context, q pgxQuerier, orden int64, paraActualizar bool) (*filaTVOrden, error) {
	sql := `SELECT ` + columnasTVOrden + ` FROM campo.tv_ordenes WHERE orden_id = $1`
	if paraActualizar {
		sql += ` FOR UPDATE`
	}
	f, err := escanearTVOrden(q.QueryRow(ctx, sql, orden))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &f, nil
}

type filaTVIntento struct {
	ID                  uuid.UUID
	OrdenID             int64
	EmpresaID           *int64
	ServicioID          int64
	Intento             int32
	Origen              string
	IdempotencyKey      string
	PendienteID         *int64
	ActivacionID        *uuid.UUID
	AprovisionamientoID *int64
	ReintentaID         *int64
	Usuario             *string
	ConContrasena       bool
	Estado              string
	Causa               *string
	CodigoNodo          *string
	Reintentable        *bool
	Detalle             *string
	AbonadoEstado       *string
	Equipos             *int32
	ConsultadoEn        *time.Time
	ResueltoEn          *time.Time
	EntranteID          *int64
	CreatedAt           time.Time
	UpdatedAt           time.Time
}

const columnasTVIntento = `id, orden_id, empresa_id, servicio_id, intento, origen, idempotency_key, pendiente_id, activacion_id,
	aprovisionamiento_id, reintenta_id, usuario, con_contrasena, estado, causa, codigo_nodo, reintentable, detalle, abonado_estado,
	equipos, consultado_en, resuelto_en, entrante_id, created_at, updated_at`

func escanearTVIntento(r pgx.Row) (filaTVIntento, error) {
	var f filaTVIntento
	err := r.Scan(&f.ID, &f.OrdenID, &f.EmpresaID, &f.ServicioID, &f.Intento, &f.Origen, &f.IdempotencyKey, &f.PendienteID, &f.ActivacionID,
		&f.AprovisionamientoID, &f.ReintentaID, &f.Usuario, &f.ConContrasena, &f.Estado, &f.Causa, &f.CodigoNodo, &f.Reintentable,
		&f.Detalle, &f.AbonadoEstado, &f.Equipos, &f.ConsultadoEn, &f.ResueltoEn, &f.EntranteID, &f.CreatedAt, &f.UpdatedAt)
	return f, err
}

func intentosTV(ctx context.Context, q pgxQuerier, ordenes []int64) (map[int64][]filaTVIntento, error) {
	filas, err := q.Query(ctx, `SELECT `+columnasTVIntento+` FROM campo.tv_intentos WHERE orden_id = ANY($1) ORDER BY orden_id, intento DESC`, ordenes)
	if err != nil {
		return nil, err
	}
	defer filas.Close()
	r := map[int64][]filaTVIntento{}
	for filas.Next() {
		f, err := escanearTVIntento(filas)
		if err != nil {
			return nil, err
		}
		r[f.OrdenID] = append(r[f.OrdenID], f)
	}
	return r, filas.Err()
}

func intentoTVPor(ctx context.Context, q pgxQuerier, where string, arg any, paraActualizar bool) (*filaTVIntento, error) {
	sql := `SELECT ` + columnasTVIntento + ` FROM campo.tv_intentos WHERE ` + where + ` ORDER BY intento DESC LIMIT 1`
	if paraActualizar {
		sql += ` FOR UPDATE`
	}
	f, err := escanearTVIntento(q.QueryRow(ctx, sql, arg))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &f, nil
}

// aIntentoTV: el intento para quien lee. El code de Nodo y el texto de Argos solo con ordenes.ver (el
// panel); el técnico ve la causa en palabras, sin nombres de sistemas.
func aIntentoTV(f filaTVIntento, verDetalle bool) IntentoTV {
	i := IntentoTV{ID: f.ID, Intento: f.Intento, Origen: f.Origen, Estado: f.Estado, Usuario: f.Usuario, ConContrasena: f.ConContrasena,
		AprovisionamientoID: f.AprovisionamientoID, Causa: f.Causa, Reintentable: f.Reintentable,
		AbonadoEstado: f.AbonadoEstado, Equipos: f.Equipos, CreadoEn: f.CreatedAt, ActualizadoEn: f.UpdatedAt,
		ResueltoEn: f.ResueltoEn}
	if verDetalle {
		i.CodigoNodo, i.Detalle = f.CodigoNodo, f.Detalle
	}
	if f.Estado == TVFallida {
		i.CausaTexto = TextoCausaTV(f.Causa)
	}
	return i
}

// verDetalleTV: quien lee tiene ordenes.ver (el panel).
func verDetalleTV(ctx context.Context) bool {
	return contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesVer))
}

// textosCausaTV: la causa de un intento de TV fallido, sin nombres de sistemas.
var textosCausaTV = map[string]string{
	argos.CausaNodoNoDisponible:            "El sistema de TV no respondió. Internet sigue activo: reintenta la TV",
	argos.CausaNodoRechazo:                 "El sistema de TV rechazó el alta. Internet sigue activo: revisa el usuario y reintenta",
	pendientes.CodigoIPTVUsuarioOcupado:    "Ese usuario de TV ya lo tiene otro cliente: escribe otro y reintenta",
	pendientes.CodigoCredencialesInvalidas: "El usuario o la contraseña de TV no tienen el formato correcto",
	pendientes.CodigoReintentoIPTVNoAplica: "La TV no se puede reintentar desde aquí: revísala con tu supervisor",
	"rechazado_por_argos":                  "No se pudo pedir la TV: revísala con tu supervisor",
}

// TextoCausaTV: el texto de una causa de TV; uno general si no se conoce.
func TextoCausaTV(causa *string) *string {
	if causa == nil {
		return nil
	}
	if t, ok := textosCausaTV[*causa]; ok {
		return &t
	}
	if strings.HasPrefix(*causa, "iptv_") {
		t := textosCausaTV[argos.CausaNodoRechazo]
		return &t
	}
	t := "La TV no se activó: revísala con tu supervisor"
	return &t
}

// causaNodo: la TV falló en el paso Nodo (el servicio ya quedó activo).
func causaNodo(c *string) bool {
	return c != nil && (*c == argos.CausaNodoNoDisponible || *c == argos.CausaNodoRechazo)
}

// --- Disponibilidad ---------------------------------------------------------------------------

// tvDisponible: la instalación tiene TV y Argos hace el paso Nodo en la empresa. motivo vacío =
// disponible; entrega es capacidades.iptv[].entrega_credenciales de la empresa.
func (m *Modulo) tvDisponible(ctx context.Context, q *campobd.Queries, t pgxQuerier, f campobd.CampoOrden, tipo string) (entrega, motivo string, err error) {
	entrega = argos.EntregaIPTVNinguno
	switch {
	case tipo != tipoInstalacion:
		return entrega, "no_es_instalacion", nil
	case f.ServicioID == nil || f.EmpresaID == nil:
		return entrega, "sin_servicio", nil
	}
	s, err := q.ServicioArgos(ctx, *f.ServicioID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && s.EmpresaID != *f.EmpresaID) {
		return entrega, "sin_servicio", nil
	}
	if err != nil {
		return entrega, "", err
	}
	if !argos.IncluyeIPTV(s.TipoServicio, s.Componentes) {
		return entrega, "sin_iptv", nil
	}
	if m.cfg.ArgosEquipos.EntregaIPTV == nil {
		return entrega, "sin_capacidad", nil
	}
	e, conTV, err := m.cfg.ArgosEquipos.EntregaIPTV(ctx, t, *f.EmpresaID)
	if err != nil {
		return entrega, "", err
	}
	if !conTV {
		return entrega, "sin_capacidad", nil
	}
	return e, "", nil
}

// validarCredencialesTV normaliza (vacío = nil) y aplica el formato de Nodo; el error nunca repite el
// valor.
func validarCredencialesTV(usuario, contrasena **string) error {
	if *usuario != nil && strings.TrimSpace(**usuario) == "" {
		*usuario = nil
	}
	if *contrasena != nil && **contrasena == "" {
		*contrasena = nil
	}
	if *usuario != nil && !reUsuarioTV.MatchString(**usuario) {
		return nucleo.NuevoProblema(http.StatusUnprocessableEntity, pendientes.CodigoCredencialesInvalidas, "Usuario de TV inválido",
			"El usuario de TV lleva de 4 a 32 letras minúsculas, números, punto, guion o guion bajo",
			nucleo.ErrorCampo{Field: "usuario", Message: "De 4 a 32: minúsculas, números, punto, guion y guion bajo", Rule: pendientes.CodigoCredencialesInvalidas})
	}
	if *contrasena != nil && !contrasenaTVValida(**contrasena) {
		return nucleo.NuevoProblema(http.StatusUnprocessableEntity, pendientes.CodigoCredencialesInvalidas, "Contraseña de TV inválida",
			"La contraseña de TV lleva de 8 a 64 caracteres, sin espacios",
			nucleo.ErrorCampo{Field: "contrasena", Message: "De 8 a 64 caracteres, sin espacios", Rule: pendientes.CodigoCredencialesInvalidas})
	}
	return nil
}

// --- Anotar (técnico) -------------------------------------------------------------------------

func (m *Modulo) nuevoAnotarTV() *auditoria.Caso[EntradaAnotarTV, Orden] {
	return accionOrden("ordenes.anotar_tv", nucleo.PermOrdenesAnotarTV, func(e EntradaAnotarTV) *OpSync { return e.Sync },
		func(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, in EntradaAnotarTV) (campobd.CampoOrden, string, error) {
			f, err := tomar(ctx, t, q, in.ID, nucleo.PermOrdenesAnotarTV, nil, in.Sync)
			if err != nil {
				return f, "", err
			}
			if err := accesoEquipo(ctx, f, nucleo.PermOrdenesAnotarTV); err != nil {
				return f, "", err
			}
			if err := noPausada(f, "anotar la TV"); err != nil {
				return f, "", err
			}
			if err := exigirEstado(f, "anotar la TV de", EstadoEnSitio); err != nil {
				return f, "", err
			}
			if in.Sync == nil {
				return f, "", nucleo.ReglaNegocio("solo_app", "El usuario y la contraseña de TV se escriben desde la app de campo")
			}
			a := contexto.ActorDe(ctx)
			if !a.EsUsuario() {
				return f, "", nucleo.Prohibido("La TV la anota una persona")
			}
			tipo, err := tipoDe(ctx, q, f)
			if err != nil {
				return f, "", err
			}
			entrega, motivo, err := m.tvDisponible(ctx, q, t, f, tipo.Codigo)
			if err != nil {
				return f, "", err
			}
			if motivo != "" {
				return f, "", nucleo.ReglaNegocio("tv_no_disponible", "Este servicio no tiene TV que dar de alta desde la orden")
			}
			if err := validarCredencialesTV(&in.Usuario, &in.Contrasena); err != nil {
				return f, "", err
			}
			pedido, err := intentoTVPor(ctx, t, `orden_id = $1 AND estado <> 'descartada'`, f.ID, false)
			if err != nil {
				return f, "", err
			}
			if pedido != nil {
				return f, "", nucleo.Conflicto("tv_ya_pedida", "La TV ya se pidió: si falló, usa «Reintentar TV»")
			}
			ahora := m.ahora()
			antes, err := leerTVOrden(ctx, t, f.ID, true)
			if err != nil {
				return f, "", err
			}
			if antes != nil {
				for _, id := range []*uuid.UUID{antes.TransitoID, antes.TransitoMensajeID} {
					if id != nil {
						if err := pendientes.BorrarTransitoID(ctx, t, *id, "cancelado", ahora); err != nil {
							return f, "", err
						}
					}
				}
			}
			var tid, tmid *uuid.UUID
			mensaje := MensajeTVNoAplica
			if in.Contrasena != nil {
				d := pendientes.Transito{Campos: map[string]any{pendientes.CampoContrasenaTV: *in.Contrasena}}
				id, err := pendientes.GuardarTransito(ctx, t, m.cfg.Titular.Cifrador, f.EmpresaID, f.ID, d, ahora)
				if err != nil {
					return f, "", err
				}
				tid = &id
				alCerrar, err := m.tvPedidaAlCerrar(ctx, t, q, f)
				if err != nil {
					return f, "", err
				}
				if entrega == argos.EntregaIPTVIris && !alCerrar {
					// La copia para el mensaje al cliente (solo si el técnico las escribió, §4.3). En modo
					// «al cerrar» la TV se pide al cerrar y el mensaje no alcanza a salir: en persona.
					dm := pendientes.Transito{Campos: map[string]any{"usuario": in.Usuario, "contrasena": *in.Contrasena}}
					idm, err := pendientes.GuardarTransito(ctx, t, m.cfg.Titular.Cifrador, f.EmpresaID, f.ID, dm, ahora)
					if err != nil {
						return f, "", err
					}
					tmid, mensaje = &idm, MensajeTVPorEnviar
				}
			}
			if _, err := t.Exec(ctx, `INSERT INTO campo.tv_ordenes (orden_id, empresa_id, usuario, con_contrasena, transito_id, transito_mensaje_id,
					entrega, mensaje_estado, anotado_por, anotado_en, operacion_id)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
				ON CONFLICT (orden_id) DO UPDATE SET usuario = EXCLUDED.usuario, con_contrasena = EXCLUDED.con_contrasena,
					transito_id = EXCLUDED.transito_id, transito_mensaje_id = EXCLUDED.transito_mensaje_id, entrega = EXCLUDED.entrega,
					mensaje_estado = EXCLUDED.mensaje_estado, mensaje_clave = NULL, descartadas_en = NULL, descarte_codigo = NULL,
					anotado_por = EXCLUDED.anotado_por,
					anotado_en = EXCLUDED.anotado_en, operacion_id = EXCLUDED.operacion_id, version = campo.tv_ordenes.version + 1, updated_at = now()`,
				f.ID, f.EmpresaID, in.Usuario, in.Contrasena != nil, tid, tmid, entrega, mensaje, a.ID, m.cuandoEn(in.Sync, f), in.Sync.ID); err != nil {
				return f, "", err
			}
			cambios := map[string]any{"usuario": in.Usuario, "con_contrasena": in.Contrasena != nil, "entrega": entrega}
			if in.Contrasena != nil {
				cambios["contrasena"] = "***"
			}
			t.RegistrarCambios("orden_tv", f.ID, nil, cambios)
			despues, err := guardar(ctx, t, q, f, f)
			if err != nil {
				return despues, "", err
			}
			return despues, "", t.Emitir(EventoTVAnotada, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID,
				"con_usuario": in.Usuario != nil, "con_contrasena": in.Contrasena != nil, "entrega": entrega})
		})
}

// --- Pedido con la activación o el cierre --------------------------------------------------------

// pedidoTV: lo que el pedido a Argos lleva en `iptv` (la contraseña sale del depósito de campo).
type pedidoTV struct {
	usuario    *string
	contrasena *string
	origen     *uuid.UUID // el depósito de campo (se borra al pasarla al pendiente)
	// heredada: «Reintentar TV» sin contraseña nueva sobre un intento que la llevaba (Argos reusa la que
	// guardó; origen_contrasena sigue en iris). Ver heredaContrasenaTV.
	heredada bool
}

// conContrasena: el intento lleva (o reusa en Argos) la contraseña que escribió el técnico.
func (p *pedidoTV) conContrasena() bool { return p.contrasena != nil || p.heredada }

func (p *pedidoTV) cuerpo() map[string]any {
	c := map[string]any{}
	if p.usuario != nil {
		c["usuario"] = *p.usuario
	}
	return c
}

// tvParaPedido: si el pedido que activa el servicio debe llevar `iptv` (instalación con TV, Argos con
// el paso Nodo y sin un intento de TV vivo o listo), con lo que anotó el técnico.
func (m *Modulo) tvParaPedido(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, f campobd.CampoOrden, tipo string) (*pedidoTV, error) {
	_, motivo, err := m.tvDisponible(ctx, q, t, f, tipo)
	if err != nil || motivo != "" {
		return nil, err
	}
	vivo, err := intentoTVPor(ctx, t, `orden_id = $1 AND estado IN ('pendiente', 'en_proceso', 'lista')`, f.ID, false)
	if err != nil || vivo != nil {
		return nil, err
	}
	p := &pedidoTV{}
	tv, err := leerTVOrden(ctx, t, f.ID, true)
	if err != nil || tv == nil || tv.DescartadasEn != nil {
		return p, err
	}
	p.usuario = tv.Usuario
	if tv.TransitoID != nil {
		d, err := pendientes.LeerTransitoDeOrden(ctx, t, m.cfg.Titular.Cifrador, *tv.TransitoID, f.ID, f.EmpresaID)
		if err != nil && !errors.Is(err, pendientes.ErrTransitoVencido) {
			return nil, err
		}
		if c, ok := d.Campos[pendientes.CampoContrasenaTV].(string); ok && err == nil {
			p.contrasena, p.origen = &c, tv.TransitoID
		}
	}
	if tv.ConContrasena && p.contrasena == nil {
		// La contraseña ya no está (7 días, un intento anterior la consumió o la orden se cerró antes):
		// el pedido sale con `iptv: {}` (Argos las genera) y el técnico lo ve; nunca en silencio.
		p.usuario = nil
		return p, m.descartarCredencialesTV(ctx, t, f, CodigoCredencialesVencidas)
	}
	return p, nil
}

// crearIntentoTV guarda el intento (y borra el depósito de campo si su contraseña ya va en el del
// pendiente) y emite orden.tv_pedida.
func (m *Modulo) crearIntentoTV(ctx context.Context, t *auditoria.Tx, f campobd.CampoOrden, origen, clave string, activacion *uuid.UUID,
	pendiente *int64, reintenta *int64, p *pedidoTV, pedidoPor *int64, borrarOrigen bool) (filaTVIntento, error) {
	var n int32
	if err := t.QueryRow(ctx, `SELECT coalesce(max(intento), 0) + 1 FROM campo.tv_intentos WHERE orden_id = $1`, f.ID).Scan(&n); err != nil {
		return filaTVIntento{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return filaTVIntento{}, err
	}
	estado := TVPendiente
	r, err := escanearTVIntento(t.QueryRow(ctx, `INSERT INTO campo.tv_intentos (id, orden_id, empresa_id, servicio_id, intento, origen,
			idempotency_key, pendiente_id, activacion_id, reintenta_id, usuario, con_contrasena, estado, pedido_por)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING `+columnasTVIntento,
		id, f.ID, f.EmpresaID, *f.ServicioID, n, origen, clave, pendiente, activacion, reintenta, p.usuario, p.conContrasena(), estado, pedidoPor))
	if esViolacionUnica(err) {
		return r, nucleo.Conflicto("tv_en_curso", "Ya hay un pedido de TV en curso para esta orden: espera su resultado")
	}
	if err != nil {
		return r, err
	}
	if borrarOrigen && p.origen != nil {
		if err := pendientes.BorrarTransitoID(ctx, t, *p.origen, "entregado", m.ahora()); err != nil {
			return r, err
		}
		if _, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET transito_id = NULL, updated_at = now() WHERE orden_id = $1`, f.ID); err != nil {
			return r, err
		}
	}
	t.RegistrarCambios("tv_intento", r.ID, nil, map[string]any{"intento": r.Intento, "origen": origen, "estado": r.Estado,
		"usuario": r.Usuario, "con_contrasena": r.ConContrasena})
	if err := historial(ctx, t, campobd.New(t), f.ID, "tv", nil, &estado, nil, map[string]any{"intento": n, "origen": origen}, m.ahora()); err != nil {
		return r, err
	}
	return r, t.Emitir(EventoTVPedida, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "tv_intento_id": r.ID, "intento": n,
		"origen": origen, "servicio_id": *f.ServicioID, "pendiente_id": pendiente, "con_usuario": p.usuario != nil, "con_contrasena": p.conContrasena()})
}

// tvAlCerrar: lo de la TV al cerrar la orden (la orden ya tomada):
//   - si el cierre manda activar-instalacion (la misma regla que el plan de la cola:
//     pendientes.CierreActivaInstalacion), con TV y sin otro intento, nace el intento de origen cierre:
//     la cola le agrega `iptv` (y la contraseña del depósito de campo) al encolar;
//   - lo demás, limpiarTV.
func (m *Modulo) tvAlCerrar(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, f campobd.CampoOrden, tipo, resultado string, act activacionCierre) error {
	if tipo != tipoInstalacion {
		return nil
	}
	conservar := false
	if resultado == "exitosa" && pendientes.CierreActivaInstalacion(act.modo, act.estado) {
		p, err := m.tvParaPedido(ctx, t, q, f, tipo)
		if err != nil {
			return err
		}
		if p != nil {
			a := actorUsuario(t)
			if _, err := m.crearIntentoTV(ctx, t, f, OrigenTVCierre, pendientes.ClaveInstalacion(f.ID), nil, nil, nil, p, a, false); err != nil {
				return err
			}
			conservar = p.origen != nil // la cola la pasa al pendiente y la borra
		}
	}
	return m.limpiarTV(ctx, t, f.ID, EstadoCerrada, conservar)
}

// limpiarTV: al terminar la orden (cerrar, cancelar o fallar) no queda ninguna copia de la contraseña
// en campo: se borran la del mensaje al cliente y la de Argos (salvo la que el cierre todavía pasa a la
// cola: conservar). El mensaje que no consta como enviado ya no sale: al cerrar, el técnico las entrega
// en persona (se le avisa antes de la firma); al cancelar o fallar, no aplica.
func (m *Modulo) limpiarTV(ctx context.Context, t *auditoria.Tx, orden int64, final string, conservar bool) error {
	tv, err := leerTVOrden(ctx, t, orden, true)
	if err != nil || tv == nil {
		return err
	}
	ahora := m.ahora()
	if tv.TransitoMensajeID != nil {
		if err := pendientes.BorrarTransitoID(ctx, t, *tv.TransitoMensajeID, "cancelado", ahora); err != nil {
			return err
		}
	}
	transito := tv.TransitoID
	if transito != nil && !conservar {
		if err := pendientes.BorrarTransitoID(ctx, t, *transito, "cancelado", ahora); err != nil {
			return err
		}
		transito = nil
	}
	mensaje := tv.MensajeEstado
	if mensaje == MensajeTVPorEnviar || mensaje == MensajeTVFallido {
		mensaje = MensajeTVEnPersona
		if final != EstadoCerrada {
			mensaje = MensajeTVNoAplica
		}
	}
	if _, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET transito_id = $2, transito_mensaje_id = NULL, mensaje_estado = $3,
		version = version + 1, updated_at = now() WHERE orden_id = $1`, orden, transito, mensaje); err != nil {
		return err
	}
	if mensaje == tv.MensajeEstado {
		return nil
	}
	t.RegistrarCambios("orden_tv", orden, map[string]any{"mensaje": tv.MensajeEstado}, map[string]any{"mensaje": mensaje})
	return t.Emitir(EventoTVMensajeCambiado, map[string]any{"orden_id": orden, "empresa_id": tv.EmpresaID, "de": tv.MensajeEstado,
		"a": mensaje, "motivo": "orden_" + final})
}

// reiniciarTV: al reabrir la orden, el paso «TV del cliente» se toma de nuevo.
func reiniciarTV(ctx context.Context, t *auditoria.Tx, orden int64) error {
	_, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET usuario = NULL, con_contrasena = false, transito_id = NULL, transito_mensaje_id = NULL,
		mensaje_estado = 'no_aplica', mensaje_clave = NULL, anotado_por = NULL, anotado_en = NULL, descartadas_en = NULL, descarte_codigo = NULL,
		version = version + 1, updated_at = now() WHERE orden_id = $1`, orden)
	return err
}

// descartarCredencialesTV: lo que escribió el técnico no se usó (Argos lo rechazó y el pedido salió
// sin ello, o la contraseña ya no estaba). Nunca en silencio: queda la marca con el código, una
// entrada en el historial y el aviso al técnico y al panel. La copia del mensaje se borra: no se le
// manda al cliente una contraseña que no es la suya (las nuevas las manda quien las generó).
func (m *Modulo) descartarCredencialesTV(ctx context.Context, t *auditoria.Tx, f campobd.CampoOrden, codigo string) error {
	tv, err := leerTVOrden(ctx, t, f.ID, true)
	if err != nil || tv == nil || tv.DescartadasEn != nil || (!tv.ConContrasena && tv.Usuario == nil) {
		return err
	}
	ahora := m.ahora()
	for _, id := range []*uuid.UUID{tv.TransitoID, tv.TransitoMensajeID} {
		if id != nil {
			if err := pendientes.BorrarTransitoID(ctx, t, *id, "cancelado", ahora); err != nil {
				return err
			}
		}
	}
	mensaje := tv.MensajeEstado
	if mensaje == MensajeTVPorEnviar || mensaje == MensajeTVFallido {
		mensaje = MensajeTVNoAplica
	}
	if _, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET transito_id = NULL, transito_mensaje_id = NULL, mensaje_estado = $2,
		descartadas_en = $3, descarte_codigo = $4, version = version + 1, updated_at = now() WHERE orden_id = $1`,
		f.ID, mensaje, ahora, codigo); err != nil {
		return err
	}
	t.RegistrarCambios("orden_tv", f.ID, map[string]any{"mensaje": tv.MensajeEstado, "credenciales": "anotadas"},
		map[string]any{"mensaje": mensaje, "credenciales": CausaCredencialesReemplazadas, "codigo": codigo})
	causa := CausaCredencialesReemplazadas
	if err := historial(ctx, t, campobd.New(t), f.ID, "tv", nil, nil, &causa, map[string]any{"codigo": codigo}, ahora); err != nil {
		return err
	}
	if mensaje == tv.MensajeEstado {
		return nil
	}
	return t.Emitir(EventoTVMensajeCambiado, map[string]any{"orden_id": f.ID, "empresa_id": tv.EmpresaID, "de": tv.MensajeEstado,
		"a": mensaje, "motivo": CausaCredencialesReemplazadas})
}

// tvPedidaAlCerrar: la TV de la orden se pide al cerrar (modo «al cerrar», sin una activación viva).
func (m *Modulo) tvPedidaAlCerrar(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, f campobd.CampoOrden) (bool, error) {
	modo, _, _, err := m.ajustesActivacion(ctx, t, q, f, "")
	if err != nil {
		return false, err
	}
	var estado string
	if err := t.QueryRow(ctx, `SELECT estado FROM campo.activaciones WHERE orden_id = $1 ORDER BY (estado <> 'fallido') DESC, intento DESC LIMIT 1`,
		f.ID).Scan(&estado); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	return pendientes.CierreActivaInstalacion(modo, estado), nil
}

// --- Reintentar TV ----------------------------------------------------------------------------

// baseReintento: el aprovisionamiento que falló por el paso Nodo (el último), para reintentar-iptv.
func baseReintento(intentos []filaTVIntento) *int64 {
	for _, i := range intentos {
		if i.Estado == TVFallida && i.AprovisionamientoID != nil && causaNodo(i.Causa) {
			return i.AprovisionamientoID
		}
		if i.Estado == TVLista {
			return nil
		}
	}
	return nil
}

// reintentoTVDisponible: el último intento que no se descartó falló, hay un aprovisionamiento base y
// ninguno vivo. Devuelve también el intento base.
func reintentoTVDisponible(intentos []filaTVIntento) (*int64, *filaTVIntento, bool) {
	for i := range intentos {
		switch intentos[i].Estado {
		case TVDescartada:
			continue
		case TVFallida:
			base := baseReintento(intentos[i:])
			if base == nil {
				return nil, nil, false
			}
			for j := i; j < len(intentos); j++ {
				if intentos[j].Estado == TVFallida && intentos[j].AprovisionamientoID != nil && *intentos[j].AprovisionamientoID == *base {
					return base, &intentos[j], true
				}
			}
			return base, nil, true
		}
		return nil, nil, false
	}
	return nil, nil, false
}

// heredaContrasenaTV: «Reintentar TV» sin contraseña nueva sobre un intento que llevaba la del técnico.
// Argos (0.17.0 §12.2, confirmado) reusa la que guardó y origen_contrasena sigue en iris: con entrega
// iris, las manda Iris (se conserva la copia del mensaje). Si Argos generara otras, las manda Argos.
func heredaContrasenaTV(base *filaTVIntento, nueva *string) bool {
	return nueva == nil && base != nil && base.ConContrasena
}

// reintentoTVPermitido: la TV se reintenta con la orden abierta o cerrada; nunca cancelada o fallida.
func reintentoTVPermitido(f campobd.CampoOrden) bool {
	return f.Estado != EstadoCancelada && f.Estado != EstadoFallida
}

func (m *Modulo) nuevoReintentarTV() *auditoria.Caso[EntradaReintentarTV, Orden] {
	return accionOrden("ordenes.reintentar_tv", nucleo.PermOrdenesReintentarTV, func(e EntradaReintentarTV) *OpSync { return e.Sync },
		func(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, in EntradaReintentarTV) (campobd.CampoOrden, string, error) {
			f, err := tomar(ctx, t, q, in.ID, nucleo.PermOrdenesReintentarTV, nil, in.Sync)
			if err != nil {
				return f, "", err
			}
			// El técnico, en su orden abierta; un agente desde el panel, también con la orden cerrada.
			if err := accesoEquipo(ctx, f, nucleo.PermOrdenesReintentarTV); err != nil {
				return f, "", err
			}
			if !reintentoTVPermitido(f) {
				return f, "", transicionInvalida("reintentar la TV de", "cancelada o fallida")
			}
			a := contexto.ActorDe(ctx)
			if !a.EsUsuario() {
				return f, "", nucleo.Prohibido("La TV la reintenta una persona (X-Iris-Actor)")
			}
			tipo, err := tipoDe(ctx, q, f)
			if err != nil {
				return f, "", err
			}
			entrega, motivo, err := m.tvDisponible(ctx, q, t, f, tipo.Codigo)
			if err != nil {
				return f, "", err
			}
			if motivo != "" {
				return f, "", nucleo.ReglaNegocio("tv_no_disponible", "Este servicio no tiene TV que dar de alta desde la orden")
			}
			if err := validarCredencialesTV(&in.Usuario, &in.Contrasena); err != nil {
				return f, "", err
			}
			todos, err := intentosTV(ctx, t, []int64{f.ID})
			if err != nil {
				return f, "", err
			}
			base, filaBase, ok := reintentoTVDisponible(todos[f.ID])
			if !ok {
				return f, "", nucleo.Conflicto("reintento_tv_no_disponible", "La TV solo se reintenta cuando falló en el sistema de TV y no hay otro pedido en curso")
			}
			var n int32
			if err := t.QueryRow(ctx, `SELECT coalesce(max(intento), 0) + 1 FROM campo.tv_intentos WHERE orden_id = $1`, f.ID).Scan(&n); err != nil {
				return f, "", err
			}
			clave := pendientes.ClaveReintentarIPTV(f.ID, n)
			p := &pedidoTV{usuario: in.Usuario, contrasena: in.Contrasena, heredada: heredaContrasenaTV(filaBase, in.Contrasena)}
			cuerpo, err := json.Marshal(map[string]any{"iptv": p.cuerpo()})
			if err != nil {
				return f, "", err
			}
			var transito *pendientes.Transito
			if in.Contrasena != nil {
				transito = &pendientes.Transito{Campos: map[string]any{pendientes.CampoContrasenaTV: *in.Contrasena}}
			}
			cuando := m.cuandoEn(in.Sync, f)
			reg, creado, err := pendientes.AccionConTransito(ctx, t, m.cfg.Titular.Cifrador, pendientes.Accion{
				EmpresaID: f.EmpresaID, Operacion: pendientes.OpReintentarIPTV, IdempotencyKey: clave, Entidad: "orden",
				EntidadID: strconv.FormatInt(f.ID, 10), Ruta: "/aprovisionamientos/" + strconv.FormatInt(*base, 10) + "/reintentar-iptv",
				Cuerpo: cuerpo, DependeDe: []int64{}, Desde: cuando, Actor: pendientes.ActorUsuario(a.ID),
			}, transito, m.cfg.Titular.Encolar)
			if err != nil {
				return f, "", err
			}
			if !creado {
				return f, "", errors.New("campo: la clave de reintentar-iptv ya existía")
			}
			if _, err := m.crearIntentoTV(ctx, t, f, OrigenTVReintento, clave, nil, &reg.ID, base, p, &a.ID, false); err != nil {
				return f, "", err
			}
			// Con credenciales nuevas, lo anotado es lo de este intento: la marca de un descarte anterior
			// ya no aplica (el descarte es del intento que no las usó).
			if err := m.credencialesDelReintento(ctx, t, f, in, entrega); err != nil {
				return f, "", err
			}
			// Con entrega iris y una contraseña nueva escrita, el mensaje sale con ella (con la orden abierta).
			if entrega == argos.EntregaIPTVIris && in.Contrasena != nil && f.Estado != EstadoCerrada {
				if err := m.nuevoMensajeTV(ctx, t, f, in.Usuario, *in.Contrasena); err != nil {
					return f, "", err
				}
			}
			despues, err := guardar(ctx, t, q, f, f)
			return despues, "", err
		})
}

// credencialesDelReintento: «Reintentar TV» con usuario o contraseña nuevos. Lo anotado pasa a ser lo
// del intento vigente (sin la contraseña) y la marca de un descarte anterior se limpia con su entrada en
// el historial: el técnico deja de ver «no le des las que escribiste» y el mensaje sale con las nuevas.
func (m *Modulo) credencialesDelReintento(ctx context.Context, t *auditoria.Tx, f campobd.CampoOrden, in EntradaReintentarTV, entrega string) error {
	if in.Usuario == nil && in.Contrasena == nil {
		return nil
	}
	antes, err := leerTVOrden(ctx, t, f.ID, true)
	if err != nil {
		return err
	}
	if _, err := t.Exec(ctx, `INSERT INTO campo.tv_ordenes (orden_id, empresa_id, usuario, con_contrasena, entrega)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (orden_id) DO UPDATE SET usuario = coalesce($3, campo.tv_ordenes.usuario),
			con_contrasena = campo.tv_ordenes.con_contrasena OR $4, descartadas_en = NULL, descarte_codigo = NULL,
			version = campo.tv_ordenes.version + 1, updated_at = now()`,
		f.ID, f.EmpresaID, in.Usuario, in.Contrasena != nil, entrega); err != nil {
		return err
	}
	if antes == nil || antes.DescartadasEn == nil {
		return nil
	}
	t.RegistrarCambios("orden_tv", f.ID, map[string]any{"credenciales": CausaCredencialesReemplazadas},
		map[string]any{"credenciales": "nuevas_del_reintento", "con_usuario": in.Usuario != nil, "con_contrasena": in.Contrasena != nil}) //nolint:gosec // valores de auditoría («nuevas_del_reintento»), no una credencial
	motivo := "credenciales_nuevas"
	return historial(ctx, t, campobd.New(t), f.ID, "tv", nil, nil, &motivo, nil, m.ahora())
}

// nuevoMensajeTV reemplaza la copia para el mensaje al cliente (entrega iris).
func (m *Modulo) nuevoMensajeTV(ctx context.Context, t *auditoria.Tx, f campobd.CampoOrden, usuario *string, contrasena string) error {
	ahora := m.ahora()
	tv, err := leerTVOrden(ctx, t, f.ID, true)
	if err != nil {
		return err
	}
	if tv != nil && tv.TransitoMensajeID != nil {
		if err := pendientes.BorrarTransitoID(ctx, t, *tv.TransitoMensajeID, "cancelado", ahora); err != nil {
			return err
		}
	}
	dm := pendientes.Transito{Campos: map[string]any{"usuario": usuario, "contrasena": contrasena}}
	idm, err := pendientes.GuardarTransito(ctx, t, m.cfg.Titular.Cifrador, f.EmpresaID, f.ID, dm, ahora)
	if err != nil {
		return err
	}
	_, err = t.Exec(ctx, `INSERT INTO campo.tv_ordenes (orden_id, empresa_id, entrega, transito_mensaje_id, mensaje_estado)
		VALUES ($1, $2, 'iris', $3, 'por_enviar')
		ON CONFLICT (orden_id) DO UPDATE SET transito_mensaje_id = EXCLUDED.transito_mensaje_id, mensaje_estado = 'por_enviar',
			mensaje_clave = NULL, version = campo.tv_ordenes.version + 1, updated_at = now()`, f.ID, f.EmpresaID, idm)
	return err
}

// --- Resolver un intento (cola, webhook y consulta) ---------------------------------------------

// EntradaResolverTV: lo que se supo de un intento de TV (actor sistema).
type EntradaResolverTV struct {
	Fuente              string
	IdempotencyKey      *string
	AprovisionamientoID *int64
	// Estado al que pasa (en_proceso, lista, fallida o descartada); vacío = solo anota.
	Estado        string
	Causa         *string
	CodigoNodo    *string
	Reintentable  *bool
	Detalle       *string
	Usuario       *string
	AbonadoEstado *string
	Equipos       *int32
	EntranteID    *int64
	ServicioID    *int64
	EmpresaID     *int64
	Revivir       bool
	// NuevaClave: la cola reenvió el pedido con otra clave (credenciales rechazadas): el intento la
	// sigue; SinCredenciales, sin el usuario ni la contraseña (Argos los genera).
	NuevaClave      *string
	SinCredenciales bool
	// CodigoDescarte: lo que escribió el técnico no se usó (credenciales_reemplazadas, con este código):
	// con SinCredenciales (reenvío con `iptv: {}`) o porque la contraseña se borró antes de mandarse.
	CodigoDescarte *string
	// Manual: el pendiente se resolvió a mano (un intento fallido también se descarta).
	Manual bool
}

// transicionTVValida: un fallido solo revive con un 2xx o se descarta al resolverse a mano (manual).
func transicionTVValida(de, a string, revivir, manual bool) bool {
	switch de {
	case TVPendiente:
		return a == TVEnProceso || a == TVLista || a == TVFallida || a == TVDescartada
	case TVEnProceso:
		return a == TVLista || a == TVFallida || a == TVDescartada
	case TVFallida:
		return (revivir && (a == TVEnProceso || a == TVLista)) || (manual && a == TVDescartada)
	}
	return false
}

func (m *Modulo) nuevoResolverTV() *auditoria.Caso[EntradaResolverTV, ResultadoResolver] {
	return auditoria.Nuevo(auditoria.Caso[EntradaResolverTV, ResultadoResolver]{
		Accion: "ordenes.resolver_tv", Acceso: auditoria.Autenticado,
		AuditarExito: func(r ResultadoResolver) bool { return r.Resultado == "aplicado" },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaResolverTV) (ResultadoResolver, error) {
			q := campobd.New(t)
			r := ResultadoResolver{Resultado: "desconocido"}
			var previo *filaTVIntento
			var err error
			if in.IdempotencyKey != nil {
				if previo, err = intentoTVPor(ctx, t, `idempotency_key = $1`, *in.IdempotencyKey, false); err != nil {
					return r, err
				}
			}
			if previo == nil && in.AprovisionamientoID != nil {
				if previo, err = intentoTVPor(ctx, t, `aprovisionamiento_id = $1`, *in.AprovisionamientoID, false); err != nil {
					return r, err
				}
			}
			if previo == nil {
				return r, nil
			}
			t.FijarEntidad("orden", previo.OrdenID)
			t.FijarEmpresa(deref(previo.EmpresaID))
			f, err := q.OrdenPorIDParaActualizar(ctx, previo.OrdenID)
			if err != nil {
				return r, err
			}
			antes, err := intentoTVPor(ctx, t, `id = $1`, previo.ID, true)
			if err != nil || antes == nil {
				return r, err
			}
			r.OrdenID, r.De, r.Resultado = antes.OrdenID, antes.Estado, "sin_cambios"
			if (in.ServicioID != nil && *in.ServicioID != antes.ServicioID) || (in.EmpresaID != nil && !mismoID(in.EmpresaID, antes.EmpresaID)) {
				t.Anotar(map[string]any{"webhook_de_otro_servicio": true})
				return r, nil
			}
			if in.AprovisionamientoID != nil && antes.AprovisionamientoID != nil && *antes.AprovisionamientoID != *in.AprovisionamientoID {
				t.Anotar(map[string]any{"aprovisionamiento_distinto": *in.AprovisionamientoID})
				return r, nil
			}
			d := *antes
			cambia := false
			ahora := m.ahora()
			if d.AprovisionamientoID == nil && in.AprovisionamientoID != nil {
				d.AprovisionamientoID, cambia = in.AprovisionamientoID, true
			}
			if in.Fuente == FuenteConsulta {
				d.ConsultadoEn, cambia = &ahora, true
			}
			descartar := false
			if in.NuevaClave != nil && *in.NuevaClave != d.IdempotencyKey && (d.Estado == TVPendiente || d.Estado == TVEnProceso) {
				d.IdempotencyKey, cambia = *in.NuevaClave, true
				if in.SinCredenciales {
					descartar = d.Usuario != nil || d.ConContrasena
					d.Usuario, d.ConContrasena = nil, false
				}
			}
			if in.CodigoDescarte != nil && !in.SinCredenciales && d.ConContrasena {
				// La contraseña se borró antes de mandarse: salió sin ella.
				d.ConContrasena, cambia, descartar = false, true, true
			}
			if in.Estado != "" && in.Estado != d.Estado && transicionTVValida(d.Estado, in.Estado, in.Revivir, in.Manual) {
				d.Estado, cambia = in.Estado, true
				switch in.Estado {
				case TVLista:
					d.Causa, d.CodigoNodo, d.Reintentable, d.Detalle, d.ResueltoEn = nil, nil, nil, nil, &ahora
					d.AbonadoEstado, d.Equipos = in.AbonadoEstado, in.Equipos
					if in.Usuario != nil {
						d.Usuario = in.Usuario
					}
				case TVFallida, TVDescartada:
					d.Causa, d.CodigoNodo, d.Reintentable, d.Detalle, d.ResueltoEn = in.Causa, in.CodigoNodo, in.Reintentable,
						recortar(textoLimpio(in.Detalle), 300), &ahora
				case TVEnProceso:
					d.Causa, d.CodigoNodo, d.Reintentable, d.Detalle, d.ResueltoEn = nil, nil, nil, nil, nil
				}
				if in.EntranteID != nil {
					d.EntranteID = in.EntranteID
				}
			}
			if !cambia {
				return r, nil
			}
			if _, err := t.Exec(ctx, `UPDATE campo.tv_intentos SET idempotency_key = $2, aprovisionamiento_id = $3, usuario = $4,
					con_contrasena = $5, estado = $6, causa = $7, codigo_nodo = $8, reintentable = $9, detalle = $10, abonado_estado = $11,
					equipos = $12, consultado_en = $13, resuelto_en = $14, entrante_id = $15, updated_at = now() WHERE id = $1`,
				d.ID, d.IdempotencyKey, d.AprovisionamientoID, d.Usuario, d.ConContrasena, d.Estado, d.Causa, d.CodigoNodo, d.Reintentable,
				d.Detalle, d.AbonadoEstado, d.Equipos, d.ConsultadoEn, d.ResueltoEn, d.EntranteID); err != nil {
				if esViolacionUnica(err) {
					t.Anotar(map[string]any{"revivir_rechazado": true})
					return r, nil
				}
				return r, err
			}
			r.A, r.Resultado = d.Estado, "aplicado"
			if descartar {
				codigo := "rechazado_por_argos"
				if in.CodigoDescarte != nil {
					codigo = *in.CodigoDescarte
				}
				if err := m.descartarCredencialesTV(ctx, t, f, codigo); err != nil {
					return r, err
				}
			}
			t.RegistrarCambios("tv_intento", d.ID, map[string]any{"estado": antes.Estado, "aprovisionamiento_id": antes.AprovisionamientoID},
				map[string]any{"estado": d.Estado, "aprovisionamiento_id": d.AprovisionamientoID, "causa": d.Causa, "codigo_nodo": d.CodigoNodo})
			if d.Estado == antes.Estado {
				return r, nil
			}
			if _, err := guardar(ctx, t, q, f, f); err != nil {
				return r, err
			}
			if err := historial(ctx, t, q, f.ID, "tv", &antes.Estado, &d.Estado, d.Causa, map[string]any{"intento": d.Intento, "fuente": in.Fuente}, ahora); err != nil {
				return r, err
			}
			if err := t.Emitir(EventoTVCambiada, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "tv_intento_id": d.ID,
				"intento": d.Intento, "servicio_id": d.ServicioID, "de": antes.Estado, "a": d.Estado, "causa": d.Causa,
				"codigo_nodo": d.CodigoNodo, "aprovisionamiento_id": d.AprovisionamientoID, "fuente": in.Fuente}); err != nil {
				return r, err
			}
			if d.Estado == TVLista {
				return r, m.pedirMensajeTV(ctx, t, f, d)
			}
			if d.Estado == TVDescartada && d.Origen == OrigenTVCierre && f.Estado != EstadoEnSitio {
				// La copia que esperaba a la cola del cierre ya no sale.
				return r, m.limpiarTV(ctx, t, f.ID, f.Estado, false)
			}
			return r, nil
		},
	})
}

// pedirMensajeTV: con la TV lista, entrega iris y la orden abierta, pide el mensaje al cliente con las
// credenciales que escribió el técnico (orden.tv_credenciales_por_enviar; la mensajería abre la copia y
// la borra). Si el intento salió sin ellas (Argos las generó), las manda Argos: la copia se borra.
func (m *Modulo) pedirMensajeTV(ctx context.Context, t *auditoria.Tx, f campobd.CampoOrden, d filaTVIntento) error {
	tv, err := leerTVOrden(ctx, t, f.ID, true)
	if err != nil || tv == nil || tv.MensajeEstado != MensajeTVPorEnviar || tv.TransitoMensajeID == nil || tv.DescartadasEn != nil {
		return err
	}
	if !d.ConContrasena || f.Estado == EstadoCerrada || f.ClienteID == nil {
		estado := MensajeTVNoAplica
		if f.Estado == EstadoCerrada {
			estado = MensajeTVEnPersona
		}
		if err := pendientes.BorrarTransitoID(ctx, t, *tv.TransitoMensajeID, "cancelado", m.ahora()); err != nil {
			return err
		}
		_, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET transito_mensaje_id = NULL, mensaje_estado = $2, updated_at = now() WHERE orden_id = $1`, f.ID, estado)
		return err
	}
	clave := PrefijoClaveMensajeTV + strconv.FormatInt(f.ID, 10) + ":" + strconv.FormatInt(int64(d.Intento), 10)
	// Sigue «por enviar» hasta que la mensajería confirme el envío (aviso.enviado, resolverMensajeTV).
	if _, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET mensaje_clave = $2, updated_at = now() WHERE orden_id = $1`, f.ID, clave); err != nil {
		return err
	}
	return t.Emitir(EventoTVCredencialesPorEnviar, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "cliente_id": f.ClienteID,
		"servicio_id": f.ServicioID, "transito_id": *tv.TransitoMensajeID, "idempotency_key": clave, "usuario": d.Usuario})
}

// --- Traducir lo que llega ---------------------------------------------------------------------

// resolverTVDesdePendiente: el resultado de la cola de un pedido con TV (aprovisionar,
// activar-instalacion o reintentar-iptv).
func (m *Modulo) resolverTVDesdePendiente(ctx context.Context, evento string, reg pendientes.Registro) error {
	in := EntradaResolverTV{Fuente: FuentePendiente, IdempotencyKey: &reg.IdempotencyKey}
	switch evento {
	case pendientes.EventoHecho:
		if v := numeroDeRespuesta(reg.Respuesta, "aprovisionamiento_id"); v != nil {
			in.AprovisionamientoID = v
		}
		if reg.Operacion == pendientes.OpActivarInstalacion && in.AprovisionamientoID == nil {
			// Argos activó sin el paso Nodo (no devolvió su aprovisionamiento): no hay qué seguir.
			in.Estado, in.Causa = TVDescartada, ptr("sin_aprovisionamiento_tv")
			break
		}
		in.Estado, in.Revivir = TVEnProceso, true
		if vencida, err := pendientes.ContrasenaTVVencida(ctx, nucleo.BDDe(ctx), reg); err != nil {
			return err
		} else if vencida {
			in.CodigoDescarte = ptr(CodigoCredencialesVencidas)
		}
		if est := campoTexto(reg.Respuesta, "estado"); est != nil && reg.Operacion == pendientes.OpReintentarIPTV {
			// Repetir la clave de uno terminado: Argos responde 200 con el estado final.
			switch *est {
			case ActivacionLista:
				in.Estado = TVLista
			case ActivacionFallida:
				in.Estado, in.Causa = TVFallida, campoTexto(reg.Respuesta, "causa")
			}
		}
	case pendientes.EventoFallido:
		if reg.ReemplazadoPor != nil {
			nuevo, err := pendientes.PorID(ctx, nucleo.BDDe(ctx), *reg.ReemplazadoPor)
			if err != nil {
				return err
			}
			switch {
			case strings.HasSuffix(nuevo.IdempotencyKey, pendientes.SufijoSinTV):
				in.Estado, in.Causa = TVDescartada, reg.CodigoError
			case !pendientes.ConservaContrasenaTV(nuevo.IdempotencyKey) && pendientes.ConservaContrasenaTV(reg.IdempotencyKey):
				// Argos rechazó las credenciales: el reenvío sale con `iptv: {}` (las genera Argos).
				in.NuevaClave, in.SinCredenciales, in.CodigoDescarte = &nuevo.IdempotencyKey, true, reg.CodigoError
			default:
				in.NuevaClave = &nuevo.IdempotencyKey // sin Wi-Fi: la TV sigue igual (su depósito conserva la contraseña)
			}
			break
		}
		in.Estado, in.Causa, in.Detalle = TVFallida, reg.CodigoError, reg.UltimoError
		if reg.Operacion != pendientes.OpReintentarIPTV {
			// La activación falló antes del paso Nodo: la TV va con el próximo intento.
			in.Estado = TVDescartada
		}
		if in.Causa == nil {
			in.Causa = ptr("rechazado_por_argos")
		}
	case pendientes.EventoResueltoManual:
		in.Estado, in.Causa, in.Manual = TVDescartada, ptr("resuelto_manual"), true
	default:
		return nil
	}
	_, err := m.ResolverTV.Ejecutar(ctx, in)
	return err
}

func numeroDeRespuesta(respuesta []byte, campo string) *int64 {
	v, ok := pendientes.CampoDeRespuesta(respuesta, campo)
	if !ok {
		return nil
	}
	var n json.Number
	if json.Unmarshal(v, &n) != nil {
		return nil
	}
	i, err := n.Int64()
	if err != nil || i <= 0 {
		return nil
	}
	return &i
}

// eventoInstalacionTV: lo de la TV en argos.instalacion_resuelta.
type eventoInstalacionTV struct {
	Tipo       *string `json:"tipo"`
	CodigoNodo *string `json:"codigo_nodo"`
	IPTV       *struct {
		Usuario *string `json:"usuario"`
		Estado  *string `json:"estado"`
		Equipos *int32  `json:"equipos"`
	} `json:"iptv"`
}

// resolverTVDesdeInstalacion: instalacion.aprovisionada / .fallida para el intento de TV.
func (m *Modulo) resolverTVDesdeInstalacion(ctx context.Context, e eventoInstalacion, tv eventoInstalacionTV, fuente string) error {
	in := EntradaResolverTV{Fuente: fuente, IdempotencyKey: e.IdempotencyKey, AprovisionamientoID: e.AprovisionamientoID,
		EntranteID: e.EntranteID, ServicioID: e.ServicioID, EmpresaID: e.EmpresaID, Reintentable: e.Reintentable, Detalle: e.Detalle,
		CodigoNodo: tv.CodigoNodo}
	soloTV := tv.Tipo != nil && *tv.Tipo == "iptv"
	switch e.Estado {
	case ActivacionLista:
		if tv.IPTV == nil && !soloTV {
			// Activó sin el paso Nodo: el intento de TV no tiene qué esperar.
			in.Estado, in.Causa = TVDescartada, ptr("sin_paso_tv")
			break
		}
		in.Estado = TVLista
		if tv.IPTV != nil {
			in.Usuario, in.AbonadoEstado, in.Equipos = tv.IPTV.Usuario, tv.IPTV.Estado, tv.IPTV.Equipos
		}
	case ActivacionFallida:
		in.Estado, in.Causa = TVFallida, e.Causa
		if !soloTV && !causaNodo(e.Causa) {
			in.Estado = TVDescartada // la activación falló antes de la TV
		}
	default:
		return nil
	}
	_, err := m.ResolverTV.Ejecutar(ctx, in)
	return err
}

// consultarTV: los intentos de TV en proceso sin aviso de Argos en 10 min se consultan con
// GET /aprovisionamientos/:id.
func (m *Modulo) consultarTV(ctx context.Context) (int, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return 0, nucleo.ErrSinBD
	}
	if m.cfg.ArgosEquipos.LeerAprovisionamiento == nil {
		return 0, nil
	}
	antes := m.ahora().Add(-EsperaWebhook)
	filas, err := bd.Query(ctx, `SELECT `+columnasTVIntento+` FROM campo.tv_intentos WHERE estado = 'en_proceso' AND aprovisionamiento_id IS NOT NULL
		AND coalesce(consultado_en, updated_at) < $1 ORDER BY updated_at LIMIT 50`, antes)
	if err != nil {
		return 0, err
	}
	var lista []filaTVIntento
	for filas.Next() {
		f, err := escanearTVIntento(filas)
		if err != nil {
			filas.Close()
			return 0, err
		}
		lista = append(lista, f)
	}
	filas.Close()
	if err := filas.Err(); err != nil {
		return 0, err
	}
	n := 0
	for _, f := range lista {
		a, err := m.cfg.ArgosEquipos.LeerAprovisionamiento(ctx, *f.AprovisionamientoID)
		in := EntradaResolverTV{Fuente: FuenteConsulta, IdempotencyKey: &f.IdempotencyKey, AprovisionamientoID: f.AprovisionamientoID}
		if err == nil {
			switch pasoEstado(a.Pasos, "iptv") {
			case "hecho":
				in.Estado = TVLista
			case "fallido":
				in.Estado, in.Causa, in.CodigoNodo, in.Reintentable, in.Detalle = TVFallida, a.Causa, a.CodigoNodo, a.Reintentable, a.Detalle
			}
			if in.Estado == "" && a.Estado == ActivacionFallida {
				in.Estado, in.Causa, in.CodigoNodo, in.Reintentable, in.Detalle = TVFallida, a.Causa, a.CodigoNodo, a.Reintentable, a.Detalle
				if !causaNodo(a.Causa) && (a.Tipo == nil || *a.Tipo != "iptv") {
					in.Estado = TVDescartada
				}
			}
			if in.Estado == TVLista && a.IPTV != nil {
				in.Usuario, in.AbonadoEstado = a.IPTV.Usuario, a.IPTV.Estado
				eq := int32(min(a.IPTV.Equipos, 1000)) //nolint:gosec // acotado a 1000
				in.Equipos = &eq
			}
		}
		if _, err := m.ResolverTV.Ejecutar(ctx, in); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func pasoEstado(pasos []argos.PasoAprovisionamiento, paso string) string {
	for _, p := range pasos {
		if p.Paso == paso {
			return p.Estado
		}
	}
	return ""
}

// --- Ver ----------------------------------------------------------------------------------------

// completarTV agrega a las instalaciones el bloque de TV.
func (m *Modulo) completarTV(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, ds []OrdenDetalle) error {
	ids := []int64{}
	for _, d := range ds {
		if d.Tipo == tipoInstalacion {
			ids = append(ids, d.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	intentos, err := intentosTV(ctx, t, ids)
	if err != nil {
		return err
	}
	for i := range ds {
		d := &ds[i]
		if d.Tipo != tipoInstalacion {
			continue
		}
		f, err := q.OrdenPorID(ctx, d.ID)
		if err != nil {
			return err
		}
		tv, err := m.estadoTV(ctx, t, q, f, d.Tipo, intentos[d.ID])
		if err != nil {
			return err
		}
		d.TV = &tv
	}
	return nil
}

func (m *Modulo) estadoTV(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, f campobd.CampoOrden, tipo string, intentos []filaTVIntento) (TVOrden, error) {
	r := TVOrden{Estado: TVNinguna, Intentos: []IntentoTV{}, Mensaje: MensajeTVNoAplica, Internet: ActivacionNinguna}
	if err := t.QueryRow(ctx, `SELECT estado FROM campo.activaciones WHERE orden_id = $1 ORDER BY (estado <> 'fallido') DESC, intento DESC LIMIT 1`,
		f.ID).Scan(&r.Internet); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return r, err
	}
	entrega, motivo, err := m.tvDisponible(ctx, q, t, f, tipo)
	if err != nil {
		return r, err
	}
	r.Entrega, r.Disponible = entrega, motivo == ""
	if motivo != "" {
		r.NoDisponible = &motivo
	}
	tv, err := leerTVOrden(ctx, t, f.ID, false)
	if err != nil {
		return r, err
	}
	verDetalle := verDetalleTV(ctx)
	if tv != nil {
		r.Usuario, r.ConContrasena, r.AnotadoEn, r.Mensaje = tv.Usuario, tv.ConContrasena, tv.AnotadoEn, tv.MensajeEstado
		if tv.AnotadoEn != nil || tv.TransitoMensajeID != nil {
			r.Entrega = tv.Entrega
		}
		if tv.DescartadasEn != nil {
			r.CredencialesDescartadas = true
			if verDetalle {
				r.DescarteCodigo = tv.DescarteCodigo
			}
		}
	}
	if r.Disponible && f.Estado != EstadoCerrada {
		if r.PedidaAlCerrar, err = m.tvPedidaAlCerrar(ctx, t, q, f); err != nil {
			return r, err
		}
	}
	for _, i := range intentos {
		r.Intentos = append(r.Intentos, aIntentoTV(i, verDetalle))
	}
	if len(r.Intentos) > 0 {
		r.Actual, r.Estado = &r.Intentos[0], r.Intentos[0].Estado
	}
	pedido := false
	for _, i := range intentos {
		if i.Estado != TVDescartada {
			pedido = true
		}
	}
	r.PuedeAnotar = r.Disponible && !pedido && f.Estado == EstadoEnSitio
	if _, _, ok := reintentoTVDisponible(intentos); ok && r.Disponible && reintentoTVPermitido(f) &&
		contexto.PermisosDe(ctx).Tiene(string(nucleo.PermOrdenesReintentarTV)) && accesoEquipo(ctx, f, nucleo.PermOrdenesReintentarTV) == nil {
		r.PuedeReintentar = true
	}
	return r, nil
}

func (m *Modulo) nuevoVerTV() *auditoria.Caso[EntradaVerOrden, TVOrden] {
	return auditoria.Nuevo(auditoria.Caso[EntradaVerOrden, TVOrden]{
		Accion: "ordenes.ver_tv", Acceso: auditoria.Autenticado, AuditarExito: soloLecturas[TVOrden],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaVerOrden) (TVOrden, error) {
			q := campobd.New(t)
			t.FijarEntidad("orden", in.ID)
			f, err := q.OrdenPorID(ctx, in.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return TVOrden{}, noEncontrada()
			}
			if err != nil {
				return TVOrden{}, err
			}
			if err := verificarAcceso(ctx, nucleo.PermOrdenesVer, f); err != nil {
				return TVOrden{}, err
			}
			t.FijarEmpresa(deref(f.EmpresaID))
			tipo, err := tipoDe(ctx, q, f)
			if err != nil {
				return TVOrden{}, err
			}
			intentos, err := intentosTV(ctx, t, []int64{f.ID})
			if err != nil {
				return TVOrden{}, err
			}
			return m.estadoTV(ctx, t, q, f, tipo.Codigo, intentos[f.ID])
		},
	})
}

func (m *Modulo) registrarTV(api huma.API) {
	ver := operacion("verTVOrden", http.MethodGet, "/api/v1/ordenes/{id}/tv", "TV de la instalación",
		nucleo.PermOrdenesVer, http.StatusOK, http.StatusNotFound)
	ver.Description = "Permiso: `ordenes.ver` u `ordenes.ver_propias`. La TV de una instalación con IPTV (contrato con Argos 0.17.0 §12.2): " +
		"si está disponible (el servicio tiene TV y Argos hace el paso Nodo), quién entrega las credenciales, lo que anotó el técnico " +
		"(el usuario; nunca la contraseña), el mensaje al cliente y cada pedido del paso Nodo con su estado y causa, y si se puede «Reintentar TV»."
	huma.Register(api, ver, func(ctx context.Context, in *EntradaVerOrden) (*cuerpo[TVOrden], error) {
		return responder(m.VerTV.Ejecutar(ctx, *in))
	})
	registrarAccion(api, accion("reintentarTVOrden", "reintentar-tv", "Reintentar la TV (solo el paso Nodo)",
		"Con el último pedido de TV fallido por el paso Nodo (nodo_no_disponible o nodo_rechazo), Argos repite solo el alta en el sistema de "+
			"TV (POST /aprovisionamientos/:id/reintentar-iptv, iris:aprovisionar-iptv:<orden_id>:<intento>): no repite la ONU, el comodato ni la "+
			"activación. Usuario y contraseña opcionales (vacíos: los que ya tiene el servicio). El técnico, en su orden abierta (también sin "+
			"señal: orden.reintentar_tv); un agente desde el panel, también con la orden cerrada. 409 `reintento_tv_no_disponible` o "+
			"`tv_en_curso`; 422 `tv_no_disponible` o `credenciales_invalidas`. La contraseña nunca se guarda: viaja cifrada hasta Argos y se "+
			"borra. Emite `orden.tv_pedida`.",
		nucleo.PermOrdenesReintentarTV), m.ReintentarTV.Ejecutar, func(e *EntradaReintentarTV, id int64) { e.ID = id })
}

// --- El mensaje con las credenciales (lo que confirma la mensajería) ----------------------------

// Resultados del aviso con las credenciales de TV.
const (
	ResultadoMensajeEnviado = "enviado"
	ResultadoMensajeFallido = "fallido"
)

// EntradaMensajeTV: lo que la mensajería supo del aviso iris:tv-credenciales:<orden>:<intento>
// (aviso.enviado, aviso.fallido, aviso.bloqueado, aviso.creado bloqueado o aviso.omitido). Actor sistema.
type EntradaMensajeTV struct {
	Clave     string
	Resultado string
	Motivo    string
	// EmpresaID: la del aviso; debe ser la de la orden (si no, se ignora).
	EmpresaID *int64
}

// ordenDeClaveMensajeTV: la orden de la clave del aviso (0 si no es de la TV).
func ordenDeClaveMensajeTV(clave string) int64 {
	if !strings.HasPrefix(clave, PrefijoClaveMensajeTV) {
		return 0
	}
	partes := strings.Split(strings.TrimPrefix(clave, PrefijoClaveMensajeTV), ":")
	if len(partes) != 2 {
		return 0
	}
	n, err := strconv.ParseInt(partes[0], 10, 64)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

// nuevoResolverMensajeTV: el mensaje solo consta como enviado cuando la mensajería lo confirma. Si no
// salió (bloqueado, fallido u omitido), con la orden abierta queda fallido (el técnico las entrega en
// persona: se le avisa antes de la firma); con la orden cerrada, en persona. Solo el aviso vigente
// (mensaje_clave) cambia el estado; un evento repetido no hace nada.
func (m *Modulo) nuevoResolverMensajeTV() *auditoria.Caso[EntradaMensajeTV, ResultadoResolver] {
	return auditoria.Nuevo(auditoria.Caso[EntradaMensajeTV, ResultadoResolver]{
		Accion: "ordenes.resolver_mensaje_tv", Acceso: auditoria.Autenticado,
		AuditarExito: func(r ResultadoResolver) bool { return r.Resultado == "aplicado" },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaMensajeTV) (ResultadoResolver, error) {
			r := ResultadoResolver{Resultado: "desconocido"}
			orden := ordenDeClaveMensajeTV(in.Clave)
			if orden == 0 {
				return r, nil
			}
			q := campobd.New(t)
			f, err := q.OrdenPorIDParaActualizar(ctx, orden)
			if errors.Is(err, pgx.ErrNoRows) {
				return r, nil
			}
			if err != nil {
				return r, err
			}
			t.FijarEntidad("orden", f.ID)
			t.FijarEmpresa(deref(f.EmpresaID))
			if in.EmpresaID == nil || !mismoID(in.EmpresaID, f.EmpresaID) {
				t.Anotar(map[string]any{"aviso_de_otra_empresa": true})
				return r, nil
			}
			tv, err := leerTVOrden(ctx, t, f.ID, true)
			if err != nil || tv == nil || tv.MensajeClave == nil || *tv.MensajeClave != in.Clave {
				return r, err
			}
			r.OrdenID, r.De, r.Resultado = f.ID, tv.MensajeEstado, "sin_cambios"
			nuevo := tv.MensajeEstado
			switch {
			case in.Resultado == ResultadoMensajeEnviado && tv.MensajeEstado != MensajeTVEnviado && tv.MensajeEstado != MensajeTVNoAplica:
				nuevo = MensajeTVEnviado
			case in.Resultado == ResultadoMensajeFallido && tv.MensajeEstado == MensajeTVPorEnviar:
				nuevo = MensajeTVFallido
				if f.Estado == EstadoCerrada {
					nuevo = MensajeTVEnPersona
				}
			}
			if nuevo == tv.MensajeEstado {
				return r, nil
			}
			if _, err := t.Exec(ctx, `UPDATE campo.tv_ordenes SET mensaje_estado = $2, version = version + 1, updated_at = now() WHERE orden_id = $1`,
				f.ID, nuevo); err != nil {
				return r, err
			}
			r.A, r.Resultado = nuevo, "aplicado"
			t.RegistrarCambios("orden_tv", f.ID, map[string]any{"mensaje": tv.MensajeEstado}, map[string]any{"mensaje": nuevo, "motivo": in.Motivo})
			if _, err := guardar(ctx, t, q, f, f); err != nil {
				return r, err
			}
			return r, t.Emitir(EventoTVMensajeCambiado, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "de": tv.MensajeEstado,
				"a": nuevo, "motivo": in.Motivo})
		},
	})
}

// eventoAvisoTV: lo que campo usa de los eventos del aviso (nunca el contenido).
type eventoAvisoTV struct {
	IdempotencyKey *string `json:"idempotency_key"`
	Estado         *string `json:"estado"`
	Motivo         *string `json:"motivo"`
	Origen         *string `json:"origen"`
	EmpresaID      *int64  `json:"empresa_id"`
	Plantilla      *string `json:"plantilla"`
}

// suscribirMensajeTV: el resultado del aviso con las credenciales de TV.
func (m *Modulo) suscribirMensajeTV(bus *integracion.Bus, bd nucleo.BD, log *slog.Logger) {
	manejar := func(ctx context.Context, e integracion.Evento) error {
		var p eventoAvisoTV
		if json.Unmarshal(e.Payload, &p) != nil || p.IdempotencyKey == nil || ordenDeClaveMensajeTV(*p.IdempotencyKey) == 0 {
			return nil
		}
		// Solo el aviso que pidió Iris con la plantilla de las credenciales (nunca uno de Argos con la misma
		// clave), de la empresa de la orden (se revisa en el caso).
		if p.Origen == nil || *p.Origen != "iris" || p.Plantilla == nil || *p.Plantilla != plantillaCredencialesTV {
			return nil
		}
		in := EntradaMensajeTV{Clave: *p.IdempotencyKey, Resultado: ResultadoMensajeFallido, Motivo: e.Evento, EmpresaID: p.EmpresaID}
		switch e.Evento {
		case "aviso.enviado":
			in.Resultado = ResultadoMensajeEnviado
		case "aviso.creado":
			if p.Estado == nil || *p.Estado != "bloqueado" {
				return nil
			}
		}
		if p.Motivo != nil {
			in.Motivo += ": " + *p.Motivo
		}
		_, err := m.ResolverMensajeTV.Ejecutar(nucleo.ConBD(ctx, bd), in)
		if err != nil {
			log.WarnContext(ctx, "campo: no se pudo anotar el mensaje de la TV", "evento", e.ID, "err", err)
		}
		return err
	}
	for _, ev := range []string{"aviso.creado", "aviso.enviado", "aviso.fallido", "aviso.bloqueado", "aviso.omitido"} {
		bus.Suscribir("campo.mensaje_tv", ev, manejar)
	}
}

// eventoOmitidoTV: lo que campo usa de integracion.pendiente_omitido.
type eventoOmitidoTV struct {
	OrdenID string `json:"orden_id"`
	Motivo  string `json:"motivo"`
}

// suscribirCierreSinTV: la cola decidió que el cierre no manda activar-instalacion (su plan no lo lleva):
// el intento de TV del cierre se descarta y la copia de la contraseña se borra. Lo decide el mismo
// suscriptor de orden.cerrada, nunca un reloj.
func (m *Modulo) suscribirCierreSinTV(bus *integracion.Bus, bd nucleo.BD, log *slog.Logger) {
	bus.Suscribir("campo.tv_cierre_sin_activacion", pendientes.EventoOmitido, func(ctx context.Context, e integracion.Evento) error {
		var p eventoOmitidoTV
		if json.Unmarshal(e.Payload, &p) != nil || p.Motivo != pendientes.MotivoTVSinActivacion {
			return nil
		}
		orden, err := strconv.ParseInt(p.OrdenID, 10, 64)
		if err != nil || orden <= 0 {
			return nil
		}
		clave := pendientes.ClaveInstalacion(orden)
		_, err = m.ResolverTV.Ejecutar(nucleo.ConBD(ctx, bd), EntradaResolverTV{Fuente: FuentePendiente, IdempotencyKey: &clave,
			Estado: TVDescartada, Causa: ptr("sin_activacion_al_cerrar")})
		if err != nil {
			log.WarnContext(ctx, "campo: no se pudo descartar la TV del cierre", "evento", e.ID, "err", err)
		}
		return err
	})
}
