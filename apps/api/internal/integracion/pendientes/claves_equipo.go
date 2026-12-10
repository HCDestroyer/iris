package pendientes

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	pendientesbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14). Al cerrar una instalación o
// una visita, el técnico anota el usuario y la clave de cada equipo del cliente (antena, router, ONU).
// Iris solo escribe: POST /servicios/:id/equipos-cliente/clave con
// iris:clave-equipo:<orden_id>:<operacion_id>.
//
//   - La clave nunca va en el payload: viaja en el depósito de tránsito cifrado (Campos["clave"]) y
//     se mezcla con el cuerpo solo al enviarlo (claves ordenadas: los mismos bytes en cada intento).
//     Se borra al 2xx, a un rechazo que no sea 409 equipo_cliente_distinto, al cancelarse o fallar
//     la orden y, como todo depósito, a los 7 días.
//   - Nace bloqueada esperando el cierre (EsperandoCierre). Al cerrar, el suscriptor de
//     orden.cerrada la libera con depende_de sobre lo que aplica los equipos de la orden en Argos
//     (activar-instalacion, comodatos, cambios…): así el equipo de ese rol ya tiene la serie y la MAC
//     del aparato instalado (§14.1).
//   - 409 equipo_cliente_distinto: queda fallido_negocio con `actual { rol, serie, mac }` en la
//     respuesta guardada; «Reemplazar equipo» (ReemplazarClaveEquipo) suma `reemplaza` y la devuelve
//     a la cola con la misma clave de idempotencia (Argos no guardó la de un 4xx).

// OpClaveEquipo: POST /servicios/:id/equipos-cliente/clave (§14.2).
const OpClaveEquipo = "clave_equipo"

// EsperandoCierre: la clave espera a que la orden se cierre (y a sus equipos en Argos).
const EsperandoCierre = "esperando_cierre"

// Códigos de la 0.16.0 (§14.6) y de Iris.
const (
	CodigoEquipoClienteDistinto = "equipo_cliente_distinto"
	// CodigoClaveVencida: el depósito con la clave ya se borró (7 días): hay que anotarla otra vez.
	CodigoClaveVencida = "clave_vencida"
	// CodigoSinContratoClaves: Argos ya no informa el contrato 0.16.0 al cerrar la orden.
	CodigoSinContratoClaves = "sin_contrato_claves"
)

// RolesEquipoCliente: los roles del equipo del cliente en Argos (§14.2).
var RolesEquipoCliente = []string{"antena_cliente", "router_cliente", "onu"}

// textosClaveEquipo: los rechazos de §14.6 en palabras del supervisor. Ninguno lleva la clave.
var textosClaveEquipo = map[string]string{
	CodigoEquipoClienteDistinto:   "Argos tiene otro aparato en ese rol. Si el técnico lo cambió, usa «Reemplazar equipo».",
	"clave_invalida":              "Argos no aceptó la clave: debe tener de 1 a 128 caracteres y sin caracteres de control. Anótala en Argos.",
	"usuario_invalido":            "Argos no aceptó el usuario: hasta 64 caracteres y sin caracteres de control. Anótalo en Argos.",
	"mac_invalida":                "Argos no entendió la MAC del equipo. Revisa la MAC y anota la clave en Argos.",
	"identificador_requerido":     "Faltó la serie o la MAC del equipo. Anota la clave en Argos.",
	"identificador_doble":         "Se mandó la serie y la MAC a la vez. Anota la clave en Argos.",
	"rol_requerido":               "Faltó el rol del equipo (antena, router u ONU). Anota la clave en Argos.",
	CodigoIdempotenciaReutilizada: "Argos ya tiene esta clave de idempotencia con otro cuerpo. Revísalo en Argos.",
	CodigoClaveVencida:            "La clave se borró de Iris a los 7 días sin llegar a Argos. Anótala en Argos.",
	CodigoSinContratoClaves:       "Argos ya no acepta las claves desde Iris (contrato 0.16.0). Anótala en Argos.",
}

// TextoClaveEquipo: el rechazo de una clave en palabras del supervisor (vacío si no se conoce).
func TextoClaveEquipo(codigo string) string { return textosClaveEquipo[codigo] }

// ClaveClaveEquipo: iris:clave-equipo:<orden_id>:<operacion_id>.
func ClaveClaveEquipo(orden int64, operacion uuid.UUID) string {
	return "iris:clave-equipo:" + strconv.FormatInt(orden, 10) + ":" + operacion.String()
}

// ClaveEquipo es lo que anota el técnico de un equipo del cliente.
type ClaveEquipo struct {
	EmpresaID   *int64
	OrdenID     int64
	ServicioID  int64
	OperacionID uuid.UUID
	Rol         string
	// Exactamente uno: la serie (en mayúsculas) o la MAC (AA:BB:CC:DD:EE:FF).
	Serie   string
	MAC     string
	Usuario *string
	// Clave: va solo al depósito cifrado.
	Clave string
	// Actor: el técnico que la anotó (X-Iris-Actor).
	Actor int64
	Desde time.Time
}

// EncolarClaveEquipo guarda la clave cifrada en el depósito de tránsito de la orden y encola el
// pendiente esperando el cierre. Si el técnico ya había anotado otra clave para ese rol en esta
// orden (sin cerrar), la anterior no sale (resuelto_manual «reemplazado») y su depósito se borra.
func EncolarClaveEquipo(ctx context.Context, t *auditoria.Tx, cif *nucleo.Cifrador, c ClaveEquipo) (Registro, bool, error) {
	if c.Clave == "" || c.Rol == "" || (c.Serie == "") == (c.MAC == "") {
		return Registro{}, false, errors.New("pendientes.EncolarClaveEquipo: rol, clave y exactamente una de serie o mac")
	}
	cuerpo := map[string]any{"rol": c.Rol}
	if c.Serie != "" {
		cuerpo["serie"] = c.Serie
	} else {
		cuerpo["mac"] = c.MAC
	}
	transito := Transito{Campos: map[string]any{"clave": c.Clave}}
	if c.Usuario != nil {
		// El usuario también va solo en el depósito cifrado; el payload guarda que lo hay, sin el valor
		// (marcaConUsuario, que se quita al enviar: los bytes hacia Argos son los mismos).
		cuerpo[marcaConUsuario] = true
		transito.Campos["usuario"] = *c.Usuario
	}
	bytesCuerpo, err := json.Marshal(cuerpo)
	if err != nil {
		return Registro{}, false, err
	}
	clave := ClaveClaveEquipo(c.OrdenID, c.OperacionID)
	if previo, err := PorClave(ctx, t, clave); err == nil {
		return previo, false, nil // la misma operación otra vez
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Registro{}, false, err
	}
	if err := descartarEsperando(ctx, t, c.OrdenID, c.Rol, c.Actor, c.Desde); err != nil {
		return Registro{}, false, err
	}
	return AccionConTransito(ctx, t, cif, Accion{
		EmpresaID: c.EmpresaID, Operacion: OpClaveEquipo, IdempotencyKey: clave, Entidad: "orden",
		EntidadID: strconv.FormatInt(c.OrdenID, 10), Ruta: "/servicios/" + strconv.FormatInt(c.ServicioID, 10) + "/equipos-cliente/clave",
		Cuerpo: bytesCuerpo, Desde: c.Desde, Actor: ActorUsuario(c.Actor), Esperando: EsperandoCierre,
	}, &transito, nil)
}

// marcaConUsuario: en el payload de clave_equipo, que la clave lleva usuario (va en el depósito). No
// sale hacia Argos (cuerpoClaveEquipo la quita).
const marcaConUsuario = "con_usuario"

// cuerpoClaveEquipo: el cuerpo que sale hacia Argos, sin la marca de Iris.
func cuerpoClaveEquipo(cuerpo map[string]any) map[string]any {
	delete(cuerpo, marcaConUsuario)
	return cuerpo
}

// camposOcultosClave: la clave y el usuario de un equipo nunca se muestran en la API de pendientes
// (no van en el payload; si llegaran, ***).
var camposOcultosClave = map[string]bool{"png_base64": true, "clave": true, "usuario": true}

func descartarEsperando(ctx context.Context, t *auditoria.Tx, orden int64, rol string, usuario int64, ahora time.Time) error {
	filas, err := pendientesbd.New(t).DescartarClavesEsperando(ctx, pendientesbd.DescartarClavesEsperandoParams{
		ResueltoPor: &usuario, Ahora: ahora, OrdenID: strconv.FormatInt(orden, 10), Rol: rol})
	if err != nil {
		return err
	}
	for _, f := range filas {
		t.RegistrarCambios("pendiente", f.ID, map[string]any{"estado": EstadoBloqueado}, map[string]any{"estado": f.Estado, "resuelto_como": ComoReemplazado})
		if err := borrarTransito(ctx, t, f, "resuelto_manual", ahora); err != nil {
			return err
		}
	}
	return nil
}

// liberarClavesEquipo: la orden se cerró; sus claves salen detrás de lo que aplica sus equipos en
// Argos. Si Argos ya no informa 0.16.0, quedan fallido_negocio (sin_contrato_claves) y el depósito
// se borra. Devuelve los ids liberados.
func (m *Modulo) liberarClavesEquipo(ctx context.Context, t *auditoria.Tx, orden string, ahora time.Time) ([]int64, error) {
	q := pendientesbd.New(t)
	filas, err := q.ClavesEsperandoDeOrden(ctx, orden)
	if err != nil || len(filas) == 0 {
		return nil, err
	}
	soporta := false
	if m.cfg.Argos != nil {
		if soporta, err = m.cfg.Argos.ClavesEquipo(ctx, t); err != nil {
			return nil, err
		}
	}
	deps, err := q.EquiposVivosDeOrden(ctx, orden)
	if err != nil {
		return nil, err
	}
	if deps == nil {
		deps = []int64{}
	}
	ids := make([]int64, 0, len(filas))
	for _, f := range filas {
		if !soporta {
			g, err := q.FallarEsperando(ctx, pendientesbd.FallarEsperandoParams{Detalle: TextoClaveEquipo(CodigoSinContratoClaves),
				Codigo: CodigoSinContratoClaves, ID: f.ID, Motivo: EsperandoCierre, Version: f.Version})
			if err != nil {
				return nil, err
			}
			t.RegistrarCambios("pendiente", g.ID, map[string]any{"estado": EstadoBloqueado}, map[string]any{"estado": g.Estado, "codigo_error": CodigoSinContratoClaves})
			if err := borrarTransito(ctx, t, g, "cancelado", ahora); err != nil {
				return nil, err
			}
			if err := t.Emitir(EventoFallido, eventoFallo{eventoPendiente: eventoDe(g), Intentos: g.Intentos, Detalle: TextoClaveEquipo(CodigoSinContratoClaves)}); err != nil {
				return nil, err
			}
			continue
		}
		g, err := q.LiberarClaveEquipo(ctx, pendientesbd.LiberarClaveEquipoParams{DependeDe: deps, Ahora: ahora, ID: f.ID})
		if err != nil {
			return nil, err
		}
		t.RegistrarCambios("pendiente", g.ID, map[string]any{"estado": EstadoBloqueado, "esperando": EsperandoCierre},
			map[string]any{"estado": g.Estado, "depende_de": g.DependeDe})
		ids = append(ids, g.ID)
	}
	if len(ids) > 0 {
		if err := bloquearSiDependenciaFallida(ctx, t, deps); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

// EquipoIdentificado: la serie o la MAC de un equipo (exactamente una).
type EquipoIdentificado struct {
	Serie string `json:"serie,omitempty"`
	MAC   string `json:"mac,omitempty"`
}

// EquipoActualArgos: el aparato que Argos tiene hoy en el rol (409 equipo_cliente_distinto).
type EquipoActualArgos struct {
	Rol   string `json:"rol"`
	Serie string `json:"serie,omitempty"`
	MAC   string `json:"mac,omitempty"`
}

// EstadoClave es cómo va la clave de un equipo, para la orden (sin la clave).
type EstadoClave struct {
	PendienteID int64
	OperacionID string
	OrdenID     int64
	Rol         string
	Serie       string
	MAC         string
	Reemplaza   *EquipoIdentificado
	ConUsuario  bool
	// Estado: por_enviar (espera el cierre), pendiente (en la cola), registrada (2xx), error
	// (rechazo o reintentos agotados) o descartada (orden cancelada o fallida).
	Estado        string
	EstadoCola    string
	Codigo        *string
	Detalle       string
	Actual        *EquipoActualArgos
	Reintentable  bool
	Reemplazable  bool
	Version       int32
	ActualizadoEn time.Time
}

// ClavesDeOrdenes lee las claves anotadas de esas órdenes (sin las anotadas de nuevo), por orden.
func ClavesDeOrdenes(ctx context.Context, q pendientesbd.DBTX, ordenes []int64) (map[int64][]EstadoClave, error) {
	salida := map[int64][]EstadoClave{}
	if len(ordenes) == 0 {
		return salida, nil
	}
	ids := make([]string, 0, len(ordenes))
	for _, o := range ordenes {
		ids = append(ids, strconv.FormatInt(o, 10))
	}
	filas, err := pendientesbd.New(q).ClavesEquipoDeOrdenes(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, f := range filas {
		e := estadoClave(f)
		salida[e.OrdenID] = append(salida[e.OrdenID], e)
	}
	return salida, nil
}

func estadoClave(f pendientesbd.IntegracionPendiente) EstadoClave {
	orden, _ := strconv.ParseInt(f.EntidadID, 10, 64)
	e := EstadoClave{PendienteID: f.ID, OrdenID: orden, EstadoCola: f.Estado, Codigo: f.CodigoError, Version: f.Version, ActualizadoEn: f.UpdatedAt}
	if i := strings.LastIndexByte(f.IdempotencyKey, ':'); i >= 0 {
		e.OperacionID = f.IdempotencyKey[i+1:]
	}
	var cuerpo struct {
		Rol        string              `json:"rol"`
		Serie      string              `json:"serie"`
		MAC        string              `json:"mac"`
		ConUsuario bool                `json:"con_usuario"`
		Reemplaza  *EquipoIdentificado `json:"reemplaza"`
	}
	_ = json.Unmarshal(f.Payload, &cuerpo)
	e.Rol, e.Serie, e.MAC, e.ConUsuario, e.Reemplaza = cuerpo.Rol, cuerpo.Serie, cuerpo.MAC, cuerpo.ConUsuario, cuerpo.Reemplaza
	switch {
	case f.Estado == EstadoBloqueado && deref(f.UltimoError) == EsperandoCierre:
		e.Estado = "por_enviar"
	case f.Estado == EstadoHecho:
		e.Estado = "registrada"
	case f.Estado == EstadoFallidoNegocio || f.Estado == EstadoAgotado:
		e.Estado = "error"
	case f.Estado == EstadoResueltoManual:
		e.Estado = "descartada"
	default:
		e.Estado = "pendiente"
	}
	codigo := deref(f.CodigoError)
	if e.Estado == "error" {
		e.Detalle = TextoClaveEquipo(codigo)
		if e.Detalle == "" {
			if f.Estado == EstadoAgotado {
				e.Detalle = "Argos no respondió tras varios intentos. Reintenta cuando Argos esté disponible."
			} else {
				e.Detalle = "Argos rechazó la clave. Anótala en Argos."
			}
		}
		e.Reintentable = f.Estado == EstadoAgotado
		if codigo == CodigoEquipoClienteDistinto {
			var r struct {
				Actual *EquipoActualArgos `json:"actual"`
			}
			if json.Unmarshal(f.Respuesta, &r) == nil && r.Actual != nil && (r.Actual.Serie != "" || r.Actual.MAC != "") {
				e.Actual = r.Actual
				e.Reemplazable = f.TransitoID.Valid
			}
		}
	}
	return e
}

// ReemplazarClaveEquipo: «Reemplazar equipo» de una clave rechazada con 409 equipo_cliente_distinto.
// El cuerpo suma `reemplaza` con la serie (o, sin ella, la MAC) del aparato que Argos tiene en el rol
// y vuelve a la cola con la misma Idempotency-Key (Argos no guarda la clave de un 4xx, §3.1). La
// clave sigue en su depósito cifrado; si ya se borró (7 días), 422 clave_vencida.
func ReemplazarClaveEquipo(ctx context.Context, t *auditoria.Tx, id int64, version int32, ahora time.Time, aviso Encolador) (EstadoClave, error) {
	q := pendientesbd.New(t)
	f, err := q.PendientePorIDParaActualizar(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && f.Operacion != OpClaveEquipo) {
		return EstadoClave{}, nucleo.NoEncontrado("La clave del equipo no existe")
	}
	if err != nil {
		return EstadoClave{}, err
	}
	if f.Version != version {
		return EstadoClave{}, nucleo.Conflicto("version", "La clave cambió mientras la veías; vuelve a cargar la orden")
	}
	antes := estadoClave(f)
	if f.Estado != EstadoFallidoNegocio || deref(f.CodigoError) != CodigoEquipoClienteDistinto || antes.Actual == nil {
		return EstadoClave{}, nucleo.ReglaNegocio("reemplazo_no_disponible", "Solo se reemplaza el equipo de una clave que Argos rechazó porque tiene otro aparato en ese rol")
	}
	if !f.TransitoID.Valid {
		return EstadoClave{}, nucleo.ReglaNegocio(CodigoClaveVencida, TextoClaveEquipo(CodigoClaveVencida))
	}
	dep, err := q.LeerTransito(ctx, f.TransitoID.Bytes)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && dep.Cifrado == nil) {
		return EstadoClave{}, nucleo.ReglaNegocio(CodigoClaveVencida, TextoClaveEquipo(CodigoClaveVencida))
	}
	if err != nil {
		return EstadoClave{}, err
	}
	var cuerpo map[string]any
	if err := json.Unmarshal(f.Payload, &cuerpo); err != nil || cuerpo == nil {
		return EstadoClave{}, errors.New("pendientes: el cuerpo de la clave no es JSON")
	}
	reemplaza := map[string]any{}
	if antes.Actual.Serie != "" {
		reemplaza["serie"] = antes.Actual.Serie
	} else {
		reemplaza["mac"] = antes.Actual.MAC
	}
	cuerpo["reemplaza"] = reemplaza
	nuevo, err := json.Marshal(cuerpo)
	if err != nil {
		return EstadoClave{}, err
	}
	g, err := q.CorregirClaveEquipo(ctx, pendientesbd.CorregirClaveEquipoParams{Payload: nuevo, Ahora: ahora, ID: f.ID, Version: version})
	if errors.Is(err, pgx.ErrNoRows) {
		return EstadoClave{}, nucleo.Conflicto("version", "La clave cambió mientras la veías; vuelve a cargar la orden")
	}
	if err != nil {
		return EstadoClave{}, err
	}
	t.FijarEntidad("pendiente", g.ID)
	if g.EmpresaID != nil {
		t.FijarEmpresa(*g.EmpresaID)
	}
	t.RegistrarCambios("pendiente", g.ID, map[string]any{"estado": f.Estado, "codigo_error": CodigoEquipoClienteDistinto},
		map[string]any{"estado": g.Estado, "reemplaza": reemplaza})
	if err := t.Emitir(EventoCorregido, eventoDe(g)); err != nil {
		return EstadoClave{}, err
	}
	if aviso != nil {
		if err := aviso(ctx, t.Tx, ArgsProcesar{}); err != nil {
			return EstadoClave{}, err
		}
	}
	return estadoClave(g), nil
}
