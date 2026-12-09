package campo

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	campobd "github.com/HCDestroyer/iris/apps/api/internal/campo/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14). Al cerrar una instalación o
// una visita, el técnico anota en la app el usuario y la clave de cada equipo del cliente: la antena
// (CPE) y el router en un servicio inalámbrico; el router propio y, si aplica, la ONU en uno de fibra.
// Iris solo escribe la clave en Argos y nunca la lee:
//
//   - equipo.anotar_clave (lote): la clave viaja cifrada en la cola del teléfono y en el depósito de
//     tránsito del servidor (pendiente clave_equipo, que espera el cierre); nunca en la orden, los
//     eventos, la auditoría (***), los logs ni las respuestas;
//   - orden.omitir_claves (lote): el técnico salta el paso con motivo, salvo que la empresa lo exija
//     (campo.ajustes.cierre_exige_claves);
//   - al cerrar, orden.cerrada lleva clave_registrada por equipo y la cola manda las claves detrás
//     de los equipos de la orden;
//   - GET /ordenes/{id}/claves-equipo: cómo va cada una (sin la clave) y
//     POST /ordenes/{id}/claves-equipo/{clave}/reemplazar tras 409 equipo_cliente_distinto.
//
// Solo con Argos en el contrato 0.16.0 (argos.ClavesEquipoDisponibles); si no, el paso no aparece y
// la orden dice «Anota las claves en Argos».

// Operaciones del lote.
const (
	OpAnotarClaveEquipo = "equipo.anotar_clave"
	OpOmitirClaves      = "orden.omitir_claves"
)

// Eventos.
const (
	EventoClaveEquipoAnotada = "orden.clave_equipo_anotada"
	EventoClavesOmitidas     = "orden.claves_omitidas"
)

// tiposConClaves: las claves se anotan al cerrar una instalación o una visita (§14.1).
func tiposConClaves(tipo string) bool { return tipo == tipoInstalacion || tipo == "visita" }

// EntradaAnotarClaveEquipo son los datos de equipo.anotar_clave.
type EntradaAnotarClaveEquipo struct {
	ID      int64   `json:"-"`
	Rol     string  `json:"rol,omitempty" enum:"antena_cliente,router_cliente,onu" doc:"Obligatorio (422 rol_requerido): antena_cliente (CPE) y router_cliente en inalámbrico; router_cliente y onu en fibra"`
	Serie   *string `json:"serie,omitempty" minLength:"1" maxLength:"64" doc:"Exactamente una de serie o mac (precargada del equipo instalado cuando se puede). Argos la guarda en mayúsculas"`
	MAC     *string `json:"mac,omitempty" maxLength:"17" doc:"AA:BB:CC:DD:EE:FF; se acepta con -, : o sin separador (422 mac_invalida)"`
	Usuario *string `json:"usuario,omitempty" maxLength:"64" auditoria:"sensible" doc:"Opcional; de 1 a 64 caracteres, sin caracteres de control"`
	Clave   string  `json:"clave" maxLength:"128" auditoria:"sensible" doc:"De 1 a 128 caracteres (422 clave_invalida), sin caracteres de control. Nunca se devuelve ni queda en Iris: viaja cifrada hasta Argos y se borra al 200"`
	Sync    *OpSync `json:"-"`
}

func (e EntradaAnotarClaveEquipo) ordenID() int64 { return e.ID }

// EntradaOmitirClaves son los datos de orden.omitir_claves.
type EntradaOmitirClaves struct {
	ID      int64   `json:"-"`
	Motivo  string  `json:"motivo" enum:"cliente_no_la_dio,sin_acceso_al_equipo,equipo_sin_clave,otro"`
	Detalle *string `json:"detalle,omitempty" minLength:"1" maxLength:"200" doc:"Obligatorio con otro"`
	Sync    *OpSync `json:"-"`
}

func (e EntradaOmitirClaves) ordenID() int64 { return e.ID }

// IdentificadorEquipo: la serie o la MAC de un equipo.
type IdentificadorEquipo struct {
	Serie *string `json:"serie,omitempty"`
	MAC   *string `json:"mac,omitempty"`
}

// EquipoActualClave: el aparato que Argos tiene en el rol (409 equipo_cliente_distinto).
type EquipoActualClave struct {
	Rol   string  `json:"rol"`
	Serie *string `json:"serie,omitempty"`
	MAC   *string `json:"mac,omitempty"`
}

// ClaveEquipoOrden: cómo va la clave de un equipo. Nunca la clave ni el usuario.
type ClaveEquipoOrden struct {
	ID          string               `json:"id" doc:"Id de la operación (uuid v7 del teléfono): iris:clave-equipo:<orden_id>:<id>"`
	PendienteID int64                `json:"pendienteId"`
	Rol         string               `json:"rol" enum:"antena_cliente,router_cliente,onu"`
	Serie       *string              `json:"serie,omitempty"`
	MAC         *string              `json:"mac,omitempty"`
	Reemplaza   *IdentificadorEquipo `json:"reemplaza,omitempty" doc:"El aparato que reemplaza en Argos (tras «Reemplazar equipo»)"`
	ConUsuario  bool                 `json:"conUsuario" doc:"Se anotó también el usuario (sin mostrarlo)"`
	Estado      string               `json:"estado" enum:"por_enviar,pendiente,registrada,error,descartada" doc:"por_enviar: sale al cerrar la orden; pendiente: en la cola hacia Argos (espera a los equipos o reintenta); registrada: Argos la guardó; error: Argos la rechazó o no respondió; descartada: la orden se canceló o falló"`
	Codigo      *string              `json:"codigo,omitempty" doc:"equipo_cliente_distinto, clave_invalida, usuario_invalido, mac_invalida, identificador_requerido, identificador_doble, rol_requerido, clave_vencida…"`
	Detalle     *string              `json:"detalle,omitempty" doc:"El error en palabras del supervisor (nunca la clave)"`
	Actual      *EquipoActualClave   `json:"actual,omitempty" doc:"409 equipo_cliente_distinto: lo que Argos tiene hoy en el rol"`
	// Acciones posibles.
	Reintentable  bool      `json:"reintentable" doc:"Argos no respondió tras varios intentos: «Reintentar» (POST /integraciones/pendientes/{pendienteId}/reintentar)"`
	Reemplazable  bool      `json:"reemplazable" doc:"Argos tiene otro aparato en el rol y la clave sigue en Iris: «Reemplazar equipo»"`
	Version       int32     `json:"version" doc:"Versión del pendiente (para reintentar o reemplazar)"`
	ActualizadoEn time.Time `json:"actualizadoEn"`
}

// OmisionClaves: el técnico saltó el paso con este motivo.
type OmisionClaves struct {
	Motivo     string    `json:"motivo" enum:"cliente_no_la_dio,sin_acceso_al_equipo,equipo_sin_clave,otro"`
	Detalle    *string   `json:"detalle,omitempty"`
	UsuarioID  int64     `json:"usuarioId"`
	OcurridoEn time.Time `json:"ocurridoEn"`
}

// ClavesEquipoOrden: el paso «Claves de los equipos» de una instalación o una visita.
type ClavesEquipoOrden struct {
	Disponible bool               `json:"disponible" doc:"Argos acordó el contrato 0.16.0: el paso aparece al cerrar. false: «Anota las claves en Argos»"`
	Exigidas   bool               `json:"exigidas" doc:"La empresa no deja saltar el paso desde la app (cierreExigeClaves)"`
	Omision    *OmisionClaves     `json:"omision,omitempty" doc:"El técnico saltó el paso con este motivo"`
	Equipos    []ClaveEquipoOrden `json:"equipos" doc:"Las claves anotadas, en orden (sin las que se anotaron de nuevo antes de cerrar)"`
}

// EntradaReemplazarClave: «Reemplazar equipo» de una clave rechazada con 409 equipo_cliente_distinto.
type EntradaReemplazarClave struct {
	ID          int64
	PendienteID int64
	Body        CuerpoReemplazarClave
}

// conReemplazo: POST /ordenes/{id}/claves-equipo/{clave}/reemplazar, con su Idempotency-Key.
type conReemplazo struct {
	nucleo.ConIdempotencia
	ID          int64 `path:"id" minimum:"1"`
	PendienteID int64 `path:"clave" minimum:"1" doc:"pendienteId de la clave"`
	Body        CuerpoReemplazarClave
}

// CuerpoReemplazarClave: la versión de la clave que se leyó.
type CuerpoReemplazarClave struct {
	Version int32  `json:"version" minimum:"1" doc:"La versión que se leyó (409 si cambió)"`
	Motivo  string `json:"motivo" minLength:"3" maxLength:"500" doc:"Por qué se reemplaza (queda en la auditoría)"`
}

// --- Validación (§14.2): los códigos de Argos, sin repetir nunca el valor ----------------------

func conControl(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func problemaClave(codigo, campo, mensaje string) *nucleo.Problema {
	return nucleo.NuevoProblema(http.StatusUnprocessableEntity, codigo, "Dato del equipo inválido", mensaje,
		nucleo.ErrorCampo{Field: campo, Message: mensaje, Rule: codigo})
}

// validarClave normaliza la entrada: serie en mayúsculas, MAC con dos puntos y usuario vacío = nil.
func validarClave(in *EntradaAnotarClaveEquipo) error {
	switch in.Rol {
	case "antena_cliente", "router_cliente", "onu":
	case "":
		return problemaClave("rol_requerido", "rol", "Elige qué equipo es: antena, router u ONU")
	default:
		return campoInvalido("rol", "Rol desconocido", "enum")
	}
	if in.Serie != nil && strings.TrimSpace(*in.Serie) == "" {
		in.Serie = nil
	}
	if in.MAC != nil && strings.TrimSpace(*in.MAC) == "" {
		in.MAC = nil
	}
	switch {
	case in.Serie == nil && in.MAC == nil:
		return problemaClave("identificador_requerido", "serie", "Anota la serie o la MAC del equipo")
	case in.Serie != nil && in.MAC != nil:
		return problemaClave("identificador_doble", "serie", "Anota la serie o la MAC, no las dos")
	case in.Serie != nil:
		s := strings.ToUpper(strings.TrimSpace(*in.Serie))
		if conControl(s) || utf8.RuneCountInString(s) > 64 {
			return campoInvalido("serie", "Serie inválida", "serie")
		}
		in.Serie = &s
	default:
		mac, ok := normalizarMAC(*in.MAC)
		if !ok {
			return problemaClave("mac_invalida", "mac", "La MAC debe tener 12 dígitos hexadecimales (AA:BB:CC:DD:EE:FF)")
		}
		in.MAC = &mac
	}
	if in.Usuario != nil && *in.Usuario == "" {
		in.Usuario = nil
	}
	if in.Usuario != nil && (conControl(*in.Usuario) || utf8.RuneCountInString(*in.Usuario) > 64) {
		return problemaClave("usuario_invalido", "usuario", "El usuario debe tener de 1 a 64 caracteres, sin caracteres de control")
	}
	if n := utf8.RuneCountInString(in.Clave); n == 0 || n > 128 || conControl(in.Clave) {
		return problemaClave("clave_invalida", "clave", "La clave debe tener de 1 a 128 caracteres, sin caracteres de control")
	}
	return nil
}

// clavesNoDisponibles: Argos no acordó el contrato 0.16.0.
func clavesNoDisponibles() *nucleo.Problema {
	return nucleo.ReglaNegocio("claves_no_disponibles", "Argos aún no recibe las claves desde Iris (contrato 0.16.0): anótalas en Argos")
}

// prepararClaves: lo común de anotar y omitir (técnico en sitio en su orden, instalación o visita con
// servicio, Argos en 0.16.0).
func (m *Modulo) prepararClaves(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, id int64, s *OpSync, que string) (campobd.CampoOrden, error) {
	f, err := tomar(ctx, t, q, id, nucleo.PermOrdenesAnotarClaveEquipo, nil, s)
	if err != nil {
		return f, err
	}
	if err := accesoEquipo(ctx, f, nucleo.PermOrdenesAnotarClaveEquipo); err != nil {
		return f, err
	}
	if err := noPausada(f, que); err != nil {
		return f, err
	}
	if err := exigirEstado(f, que+" de", EstadoEnSitio); err != nil {
		return f, err
	}
	tipo, err := tipoDe(ctx, q, f)
	if err != nil {
		return f, err
	}
	if !tiposConClaves(tipo.Codigo) {
		return f, nucleo.ReglaNegocio("claves_no_aplican", "Las claves de los equipos se anotan al cerrar una instalación o una visita")
	}
	if f.ServicioID == nil {
		return f, nucleo.ReglaNegocio("orden_sin_servicio", "La orden no tiene servicio de Argos: anota las claves en Argos")
	}
	ok, err := argos.ClavesEquipoDisponibles(ctx, t)
	if err != nil {
		return f, err
	}
	if !ok {
		return f, clavesNoDisponibles()
	}
	if !contexto.ActorDe(ctx).EsUsuario() {
		return f, nucleo.Prohibido("Las claves las anota una persona")
	}
	return f, nil
}

func (m *Modulo) nuevoAnotarClaveEquipo() *auditoria.Caso[EntradaAnotarClaveEquipo, Orden] {
	return accionOrden("ordenes.anotar_clave_equipo", nucleo.PermOrdenesAnotarClaveEquipo, func(e EntradaAnotarClaveEquipo) *OpSync { return e.Sync },
		func(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, in EntradaAnotarClaveEquipo) (campobd.CampoOrden, string, error) {
			f, err := m.prepararClaves(ctx, t, q, in.ID, in.Sync, "anotar las claves")
			if err != nil {
				return f, "", err
			}
			if err := validarClave(&in); err != nil {
				return f, "", err
			}
			if in.Sync == nil {
				return f, "", nucleo.ReglaNegocio("solo_app", "Las claves se anotan desde la app de campo")
			}
			a := contexto.ActorDe(ctx)
			c := pendientes.ClaveEquipo{EmpresaID: f.EmpresaID, OrdenID: f.ID, ServicioID: *f.ServicioID, OperacionID: in.Sync.ID,
				Rol: in.Rol, Usuario: in.Usuario, Clave: in.Clave, Actor: a.ID, Desde: m.cuandoEn(in.Sync, f)}
			if in.Serie != nil {
				c.Serie = *in.Serie
			} else {
				c.MAC = *in.MAC
			}
			reg, _, err := pendientes.EncolarClaveEquipo(ctx, t, m.cfg.Titular.Cifrador, c)
			if err != nil {
				return f, "", err
			}
			// Anotar una clave deshace «saltar el paso».
			if err := q.QuitarOmisionClaves(ctx, f.ID); err != nil {
				return f, "", err
			}
			despues, err := guardar(ctx, t, q, f, f)
			if err != nil {
				return despues, "", err
			}
			return despues, "", t.Emitir(EventoClaveEquipoAnotada, map[string]any{
				"orden_id": f.ID, "empresa_id": f.EmpresaID, "servicio_id": *f.ServicioID, "pendiente_id": reg.ID,
				"operacion_id": in.Sync.ID, "rol": in.Rol, "con_serie": in.Serie != nil, "con_usuario": in.Usuario != nil,
			})
		})
}

func (m *Modulo) nuevoOmitirClaves() *auditoria.Caso[EntradaOmitirClaves, Orden] {
	return accionOrden("ordenes.omitir_claves", nucleo.PermOrdenesAnotarClaveEquipo, func(e EntradaOmitirClaves) *OpSync { return e.Sync },
		func(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, in EntradaOmitirClaves) (campobd.CampoOrden, string, error) {
			f, err := m.prepararClaves(ctx, t, q, in.ID, in.Sync, "saltar las claves")
			if err != nil {
				return f, "", err
			}
			if in.Motivo == "otro" && (in.Detalle == nil || strings.TrimSpace(*in.Detalle) == "") {
				return f, "", campoObligatorio("detalle")
			}
			exige, err := q.CierreExigeClaves(ctx, f.EmpresaID)
			if err != nil {
				return f, "", err
			}
			if exige {
				return f, "", nucleo.ReglaNegocio("claves_exigidas", "La empresa exige anotar la clave de al menos un equipo del cliente")
			}
			claves, err := pendientes.ClavesDeOrdenes(ctx, t, []int64{f.ID})
			if err != nil {
				return f, "", err
			}
			for _, c := range claves[f.ID] {
				if c.Estado != "descartada" {
					return f, "", nucleo.ReglaNegocio("claves_anotadas", "Ya anotaste claves en esta orden: no hace falta saltar el paso")
				}
			}
			cuando := m.cuandoEn(in.Sync, f)
			var op *uuid.UUID
			if in.Sync != nil {
				op = &in.Sync.ID
			}
			o, err := q.GuardarOmisionClaves(ctx, campobd.GuardarOmisionClavesParams{OrdenID: f.ID, Motivo: in.Motivo, Detalle: in.Detalle,
				UsuarioID: contexto.ActorDe(ctx).ID, OperacionID: op, OcurridoEn: cuando})
			if err != nil {
				return f, "", err
			}
			t.RegistrarCambios("orden_claves_omision", f.ID, nil, map[string]any{"motivo": o.Motivo})
			despues, err := guardar(ctx, t, q, f, f)
			if err != nil {
				return despues, "", err
			}
			return despues, "", t.Emitir(EventoClavesOmitidas, map[string]any{"orden_id": f.ID, "empresa_id": f.EmpresaID, "motivo": in.Motivo})
		})
}

// completarClaves agrega a las instalaciones y visitas el paso «Claves de los equipos».
func completarClaves(ctx context.Context, t *auditoria.Tx, q *campobd.Queries, ds []OrdenDetalle) error {
	ids := []int64{}
	for _, d := range ds {
		if tiposConClaves(d.Tipo) {
			ids = append(ids, d.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	disponible, err := argos.ClavesEquipoDisponibles(ctx, t)
	if err != nil {
		return err
	}
	claves, err := pendientes.ClavesDeOrdenes(ctx, t, ids)
	if err != nil {
		return err
	}
	omisiones, err := q.OmisionClavesDeOrdenes(ctx, ids)
	if err != nil {
		return err
	}
	exige := map[int64]bool{}
	for i := range ds {
		d := &ds[i]
		if !tiposConClaves(d.Tipo) {
			continue
		}
		empresa := deref(d.EmpresaID)
		e, visto := exige[empresa]
		if !visto {
			if e, err = q.CierreExigeClaves(ctx, d.EmpresaID); err != nil {
				return err
			}
			exige[empresa] = e
		}
		c := &ClavesEquipoOrden{Disponible: disponible, Exigidas: e && disponible, Equipos: []ClaveEquipoOrden{}}
		for _, k := range claves[d.ID] {
			c.Equipos = append(c.Equipos, aClaveEquipo(k))
		}
		for _, o := range omisiones {
			if o.OrdenID == d.ID {
				c.Omision = &OmisionClaves{Motivo: o.Motivo, Detalle: o.Detalle, UsuarioID: o.UsuarioID, OcurridoEn: o.OcurridoEn}
			}
		}
		d.ClavesEquipo = c
	}
	return nil
}

func textoONil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func aClaveEquipo(k pendientes.EstadoClave) ClaveEquipoOrden {
	c := ClaveEquipoOrden{ID: k.OperacionID, PendienteID: k.PendienteID, Rol: k.Rol, Serie: textoONil(k.Serie), MAC: textoONil(k.MAC),
		ConUsuario: k.ConUsuario, Estado: k.Estado, Codigo: k.Codigo, Detalle: textoONil(k.Detalle), Reintentable: k.Reintentable,
		Reemplazable: k.Reemplazable, Version: k.Version, ActualizadoEn: k.ActualizadoEn}
	if k.Estado != "error" {
		c.Codigo = nil
	}
	if k.Reemplaza != nil {
		c.Reemplaza = &IdentificadorEquipo{Serie: textoONil(k.Reemplaza.Serie), MAC: textoONil(k.Reemplaza.MAC)}
	}
	if k.Actual != nil {
		c.Actual = &EquipoActualClave{Rol: k.Actual.Rol, Serie: textoONil(k.Actual.Serie), MAC: textoONil(k.Actual.MAC)}
	}
	return c
}

// exigirClaves: desde la app, con la empresa que lo exige, el cierre de una instalación o una visita
// necesita al menos una clave anotada (422 faltan_claves_equipo). Desde el panel no se exige: el
// supervisor no anota claves (se anotan en Argos).
func exigirClaves(d OrdenDetalle, desdeApp bool) error {
	c := d.ClavesEquipo
	if !desdeApp || c == nil || !c.Exigidas {
		return nil
	}
	for _, k := range c.Equipos {
		if k.Estado != "descartada" {
			return nil
		}
	}
	return nucleo.ReglaNegocio("faltan_claves_equipo", "La empresa exige anotar la clave de al menos un equipo del cliente antes de cerrar")
}

// marcarClavesEnCerrada: orden.cerrada lleva clave_registrada por equipo (§14.5): el técnico anotó
// la clave de ese aparato (por serie o MAC) y sale a Argos detrás de sus equipos. Nunca la clave.
func marcarClavesEnCerrada(payload map[string]any, d OrdenDetalle) {
	equipos, _ := payload["equipos"].([]map[string]any)
	for _, eq := range equipos {
		serie, _ := eq["serie"].(*string)
		mac, _ := eq["mac"].(*string)
		eq["clave_registrada"] = d.ClavesEquipo != nil && claveDeEquipo(d.ClavesEquipo.Equipos, serie, mac)
	}
}

func claveDeEquipo(claves []ClaveEquipoOrden, serie, mac *string) bool {
	macEquipo := ""
	if mac != nil {
		macEquipo, _ = normalizarMAC(*mac)
	}
	for _, k := range claves {
		if k.Estado == "descartada" {
			continue
		}
		if serie != nil && k.Serie != nil && strings.EqualFold(strings.TrimSpace(*serie), *k.Serie) {
			return true
		}
		if macEquipo != "" && k.MAC != nil && *k.MAC == macEquipo {
			return true
		}
	}
	return false
}

// --- Ver y reemplazar (panel) -------------------------------------------------------------

func (m *Modulo) nuevoVerClaves() *auditoria.Caso[EntradaVerOrden, ClavesEquipoOrden] {
	return auditoria.Nuevo(auditoria.Caso[EntradaVerOrden, ClavesEquipoOrden]{
		Accion: "ordenes.ver_claves_equipo", Acceso: auditoria.Autenticado, AuditarExito: soloLecturas[ClavesEquipoOrden],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaVerOrden) (ClavesEquipoOrden, error) {
			q := campobd.New(t)
			t.FijarEntidad("orden", in.ID)
			f, err := q.OrdenPorID(ctx, in.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return ClavesEquipoOrden{}, noEncontrada()
			}
			if err != nil {
				return ClavesEquipoOrden{}, err
			}
			if err := verificarAcceso(ctx, nucleo.PermOrdenesVer, f); err != nil {
				return ClavesEquipoOrden{}, err
			}
			t.FijarEmpresa(deref(f.EmpresaID))
			tipo, err := tipoDe(ctx, q, f)
			if err != nil {
				return ClavesEquipoOrden{}, err
			}
			ds := []OrdenDetalle{{Orden: aOrden(f, tipo.Codigo)}}
			if err := completarClaves(ctx, t, q, ds); err != nil {
				return ClavesEquipoOrden{}, err
			}
			if ds[0].ClavesEquipo == nil {
				return ClavesEquipoOrden{Equipos: []ClaveEquipoOrden{}}, nil
			}
			return *ds[0].ClavesEquipo, nil
		},
	})
}

func (m *Modulo) nuevoReemplazarClave() *auditoria.Caso[EntradaReemplazarClave, ClaveEquipoOrden] {
	return auditoria.Nuevo(auditoria.Caso[EntradaReemplazarClave, ClaveEquipoOrden]{
		Accion: "ordenes.reemplazar_clave_equipo", Permiso: nucleo.PermOrdenesReemplazarClaveEquipo,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaReemplazarClave) (ClaveEquipoOrden, error) {
			q := campobd.New(t)
			f, err := tomar(ctx, t, q, in.ID, nucleo.PermOrdenesReemplazarClaveEquipo, nil, nil)
			if err != nil {
				return ClaveEquipoOrden{}, err
			}
			if len([]rune(strings.TrimSpace(in.Body.Motivo))) < 3 {
				return ClaveEquipoOrden{}, campoObligatorio("motivo")
			}
			reg, err := pendientes.PorID(ctx, t, in.PendienteID)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && (reg.Operacion != pendientes.OpClaveEquipo || reg.EntidadID != strconv.FormatInt(f.ID, 10))) {
				return ClaveEquipoOrden{}, nucleo.NoEncontrado("La clave del equipo no es de esta orden")
			}
			if err != nil {
				return ClaveEquipoOrden{}, err
			}
			k, err := pendientes.ReemplazarClaveEquipo(ctx, t, in.PendienteID, in.Body.Version, m.ahora(), m.cfg.Titular.Encolar)
			if err != nil {
				return ClaveEquipoOrden{}, err
			}
			t.FijarEntidad("orden", f.ID)
			t.Anotar(map[string]any{"pendiente_id": in.PendienteID, "motivo": strings.TrimSpace(in.Body.Motivo)})
			return aClaveEquipo(k), nil
		},
	})
}

func (m *Modulo) registrarClaves(api huma.API) {
	ver := operacion("verClavesEquipoOrden", http.MethodGet, "/api/v1/ordenes/{id}/claves-equipo", "Claves de los equipos del cliente",
		nucleo.PermOrdenesVer, http.StatusOK, http.StatusNotFound)
	ver.Description = "Permiso: `ordenes.ver` u `ordenes.ver_propias`. El paso «Claves de los equipos» de una instalación o una visita " +
		"(contrato con Argos 0.16.0 §14): si está disponible (Argos en 0.16.0; si no, «Anota las claves en Argos»), si la empresa lo exige, " +
		"el motivo con que se saltó y cada clave anotada con su estado (por enviar, pendiente, registrada en Argos, error o descartada). " +
		"Nunca la clave ni el usuario: Iris solo los escribe en Argos."
	huma.Register(api, ver, func(ctx context.Context, in *EntradaVerOrden) (*cuerpo[ClavesEquipoOrden], error) {
		return responder(m.VerClaves.Ejecutar(ctx, *in))
	})

	reemplazar := operacion("reemplazarClaveEquipoOrden", http.MethodPost, "/api/v1/ordenes/{id}/claves-equipo/{clave}/reemplazar",
		"Reemplazar el equipo de una clave", nucleo.PermOrdenesReemplazarClaveEquipo, http.StatusOK, http.StatusNotFound, http.StatusConflict)
	reemplazar.Description += " Confirmación de nivel 2: `motivo` obligatorio (queda en la auditoría). Tras 409 `equipo_cliente_distinto` de Argos, reenvía la clave con `reemplaza` = el aparato que Argos tiene " +
		"en el rol (su serie o su MAC): Argos sustituye el equipo y le pone la clave. Misma Idempotency-Key hacia Argos (un 4xx no la " +
		"guarda). 422 `reemplazo_no_disponible` (la clave no está en ese error) o `clave_vencida` (se borró a los 7 días: anótala en " +
		"Argos); 409 si la clave cambió (`version`). Emite `integracion.pendiente_corregido`."
	huma.Register(api, reemplazar, func(ctx context.Context, in *conReemplazo) (*cuerpo[ClaveEquipoOrden], error) {
		return responder(m.ReemplazarClave.Ejecutar(ctx, EntradaReemplazarClave{ID: in.ID, PendienteID: in.PendienteID, Body: in.Body}))
	})
}
