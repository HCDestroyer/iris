package argos

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	argosbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/argos/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Relectura de las empresas (contrato 0.18.0 §2.5 y §15). Argos no avisa cuando cambia el alcance
// del usuario técnico Iris: Iris relee GET /api/v1/integraciones/iris/empresas, que trae las empresas
// del alcance, inactivas incluidas con activa: false, y es_demo.
//
// La relectura automática (sincronización, revisión, webhook) y el botón sin confirmar solo agregan y
// actualizan; nunca sacan una empresa del alcance del conector ni retiran ninguna (sea manual o de
// Argos, real o demo):
//
//   - registran las nuevas activas y las agregan al alcance del conector (integracion.conectores.empresas);
//   - actualizan nombre y NIT de la instantánea (origen argos; lo que registró un administrador a mano
//     no se toca; un NIT ausente, null o "" conserva el que tiene Iris);
//   - encienden la marca demo con es_demo (nunca la apagan);
//   - reactivan las retiradas que vuelven activas (y lo suyo que esperaba en la cola vuelve a salir);
//   - lo que saldría del alcance (llega con activa: false o deja de venir) queda en
//     integracion.conectores.empresas_retiro_pendiente («Retiro pendiente de confirmar» en el panel).
//
// Solo «Releer empresas» confirmado por un administrador con alcance global saca empresas del alcance
// y retira las de origen argos (una manual solo sale del alcance). Sin confirmar responde el plan
// (porConfirmar); para confirmar se mandan los ids que se mostraron y, si el plan nuevo no es esa
// lista, 409 plan_cambiado con el plan nuevo. Nunca se retira con una lectura sin empresas activas
// (o la lista vacía: no se toca nada), ni con una respuesta paginada, ni la última empresa real (no
// demo) del alcance (409 ultima_empresa_real). Una empresa retirada queda inactiva: fuera de los
// selectores y de la empresa activa, sin crons ni envíos, con sus datos solo de lectura; nunca se
// borra nada.
//
// Se relee en la etapa empresas de la primera sincronización, en el job del contrato (revisión
// periódica, activar o reactivar el conector y «Revisar ahora»), con «Releer empresas» y al recibir
// un webhook de una empresa que Iris no conoce (una vez cada EsperaRelecturaWebhook por conector).
// Con un Argos sin la ruta (404 o 405) Iris sigue con las empresas del canje, sin error. Se usa con
// cualquier versión de Argos: no depende del contrato informado.

// rutaEmpresas es la lectura de la 0.18.0 (§2.5).
const rutaEmpresas = "/integraciones/iris/empresas"

// Orígenes de una relectura (van a la auditoría).
const (
	RelecturaSincronizacion = "sincronizacion"
	RelecturaRevision       = "revision"
	RelecturaBoton          = "boton"
	RelecturaWebhook        = "webhook"
)

// Motivos del retiro (nucleo.empresas.retirada_motivo).
const (
	RetiroInactivaEnArgos = "inactiva_en_argos"
	RetiroFueraDeAlcance  = "fuera_de_alcance"
)

// EsperaRelecturaWebhook: entre dos relecturas que dispara un webhook de una empresa desconocida
// (un webhook firmado no puede hacer que Iris llame a Argos en bucle).
const EsperaRelecturaWebhook = 5 * time.Minute

// EsperaTrasErrorWebhook: después de una relectura por webhook que falló (Argos caído o un rechazo),
// la siguiente por webhook espera al menos esto.
const EsperaTrasErrorWebhook = time.Minute

// EmpresaArgos es una fila de GET /integraciones/iris/empresas (la forma de empresas[] del canje,
// §1.3, más activa y es_demo).
type EmpresaArgos struct {
	ID     int64   `json:"id"`
	Nombre *string `json:"nombre"`
	NIT    *string `json:"nit"`
	Activa *bool   `json:"activa"`
	EsDemo *bool   `json:"es_demo"`
}

// Empresas lee GET /integraciones/iris/empresas: `{ data }`, sin paginar, con el token del conector y
// sin cabeceras X-Iris-* (§2.5). paginada: la respuesta trae cursor o nextCursor (no nulos), así que
// puede estar incompleta: quien llama no retira nada con ella.
func (c *Cliente) Empresas(ctx context.Context) (empresas []EmpresaArgos, paginada bool, err error) {
	var r struct {
		Data        []EmpresaArgos  `json:"data"`
		Cursor      json.RawMessage `json:"cursor"`
		NextCursor  json.RawMessage `json:"nextCursor"`
		NextCursor2 json.RawMessage `json:"next_cursor"`
	}
	if err := c.Pedir(ctx, http.MethodGet, rutaEmpresas, nil, nil, true, &conector.Recurso{Destino: &r}); err != nil {
		return nil, false, err
	}
	paginada = conCursor(r.Cursor) || conCursor(r.NextCursor) || conCursor(r.NextCursor2)
	if r.Data == nil {
		return []EmpresaArgos{}, paginada, nil
	}
	return r.Data, paginada, nil
}

// conCursor: el campo vino con un valor (no ausente, null ni "").
func conCursor(crudo json.RawMessage) bool {
	v := strings.TrimSpace(string(crudo))
	return v != "" && v != "null" && v != `""`
}

// sinRutaEmpresas: Argos no tiene la ruta (404 o 405): Iris sigue con las empresas del canje.
func sinRutaEmpresas(err error) bool {
	var er *ErrorArgos
	return errors.As(err, &er) && (er.Status == http.StatusNotFound || er.Status == http.StatusMethodNotAllowed)
}

// empresaLeida es una empresa de Argos normalizada (como EmpresasCanje: id > 0, nombre hasta 200 y
// NIT hasta 30 caracteres; sin activa cuenta como activa, como en el canje).
type empresaLeida struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	NIT    string `json:"nit"`
	// ConNIT: Argos mandó un NIT (sin él, null o "", se conserva el que tiene Iris).
	ConNIT bool `json:"con_nit"`
	Activa bool `json:"activa"`
	EsDemo bool `json:"es_demo"`
}

func normalizarEmpresas(crudas []EmpresaArgos) []empresaLeida {
	salida := []empresaLeida{}
	vistas := map[int64]bool{}
	for _, c := range crudas {
		if c.ID <= 0 || vistas[c.ID] {
			continue
		}
		vistas[c.ID] = true
		e := empresaLeida{ID: c.ID, Activa: c.Activa == nil || *c.Activa, EsDemo: c.EsDemo != nil && *c.EsDemo}
		if c.Nombre != nil {
			e.Nombre = recortarTexto(strings.TrimSpace(*c.Nombre), 200)
		}
		if c.NIT != nil {
			// Un "nit": "" explícito cuenta como ausente: no borra el NIT que tiene Iris.
			e.NIT = recortarTexto(strings.TrimSpace(*c.NIT), 30)
			e.ConNIT = e.NIT != ""
		}
		salida = append(salida, e)
	}
	return salida
}

// ResultadoEmpresas es lo que hizo una relectura.
type ResultadoEmpresas struct {
	ConectorID int64  `json:"conectorId"`
	Origen     string `json:"origen" enum:"sincronizacion,revision,boton,webhook"`
	// SinRuta: Argos no tiene GET /integraciones/iris/empresas; nada cambió.
	SinRuta        bool    `json:"sinRuta" doc:"Argos no tiene la lectura de empresas (anterior a la 0.18.0): Iris sigue con las empresas del canje y nada cambió"`
	Leidas         int     `json:"leidas" doc:"Empresas que devolvió Argos (activas e inactivas)"`
	Activas        []int64 `json:"activas" doc:"Las activas que trajo Argos (se agregan al alcance del conector)"`
	Nuevas         []int64 `json:"nuevas" doc:"Registradas en esta relectura"`
	Actualizadas   []int64 `json:"actualizadas" doc:"Con nombre o NIT nuevos"`
	Retiradas      []int64 `json:"retiradas" doc:"Solo con el retiro confirmado: las de origen argos retiradas (activa: false o dejaron de venir); solo lectura, nunca se borran"`
	FueraDeAlcance []int64 `json:"fueraDeAlcance" doc:"Solo con el retiro confirmado: las que salieron del alcance del conector (las retiradas y las manuales, que solo salen del alcance)"`
	Reactivadas    []int64 `json:"reactivadas" doc:"Retiradas que volvieron activas"`
	Demo           []int64 `json:"demo" doc:"Marcadas como demo en esta relectura (es_demo)"`
	// ListaVacia: Argos devolvió la lista vacía: por seguridad no se toca nada.
	ListaVacia bool `json:"listaVacia" doc:"Argos devolvió la lista vacía: por seguridad no se tocó nada"`
	SinActivas bool `json:"sinActivas" doc:"Argos no trajo ninguna empresa activa (o la lista vacía): por seguridad no se tocó nada, tampoco confirmando"`
	Paginada   bool `json:"paginada" doc:"La respuesta de Argos traía cursor o nextCursor (puede estar incompleta): no salió ninguna empresa del alcance, tampoco confirmando"`
	// PorConfirmar: el plan de retiro que el botón muestra para confirmar.
	PorConfirmar []EmpresaPorRetirar `json:"porConfirmar" doc:"Solo el botón sin confirmar: las que saldrían del alcance (y se retirarían si son de origen argos). No salió ninguna: para confirmar, vuelve a llamar con confirmar_retiro y estos ids"`
	// RetiroPendiente: lo que saldría del alcance y quedó pendiente de confirmar (toda relectura sin
	// confirmar).
	RetiroPendiente []EmpresaPorRetirar `json:"retiroPendiente" doc:"Lo que saldría del alcance y quedó pendiente de confirmar con «Releer empresas» (la relectura automática nunca saca ni retira ninguna)"`

	// pendienteCambio: el retiro pendiente cambió (se audita).
	pendienteCambio bool
}

// EmpresaPorRetirar es una empresa que saldría del alcance del conector (porConfirmar,
// retiroPendiente y el problema plan_cambiado).
type EmpresaPorRetirar = nucleo.EmpresaPorRetirar

// cambio: la relectura cambió algo en Iris.
func (r ResultadoEmpresas) cambio() bool {
	return len(r.Nuevas)+len(r.Actualizadas)+len(r.Retiradas)+len(r.FueraDeAlcance)+len(r.Reactivadas)+len(r.Demo) > 0 || r.pendienteCambio
}

type entradaAplicarEmpresas struct {
	ConectorID int64  `json:"conector_id"`
	Origen     string `json:"origen"`
	SinRuta    bool   `json:"sin_ruta,omitempty"`
	Paginada   bool   `json:"paginada,omitempty"`
	Confirmar  bool   `json:"confirmar,omitempty"`
	// Confirmados: los ids del plan que confirmó el administrador (solo con Confirmar).
	Confirmados []int64        `json:"confirmar_retiro,omitempty"`
	Empresas    []empresaLeida `json:"empresas"`
	// LeidaEn: cuándo empezó la lectura a Argos (empresas_releidas_ok_en al aplicarla).
	LeidaEn time.Time `json:"leida_en"`
}

// empresaReleida es lo que se compara en auditoria.cambios.
type empresaReleida struct {
	Nombre string `json:"nombre"`
	NIT    string `json:"nit"`
	Activa bool   `json:"activa"`
}

// ReleerEmpresas lee las empresas de Argos (fuera de transacción) y las aplica en el caso de uso
// integraciones.releer_empresas (idempotente, auditado; empresa.creada y empresa.actualizada).
type ReleerEmpresas struct {
	m       *Modulo
	aplicar *auditoria.Caso[entradaAplicarEmpresas, ResultadoEmpresas]
}

func nuevoReleerEmpresas(m *Modulo) *ReleerEmpresas {
	r := &ReleerEmpresas{m: m}
	r.aplicar = auditoria.Nuevo(auditoria.Caso[entradaAplicarEmpresas, ResultadoEmpresas]{
		Accion: "integraciones.releer_empresas", Permiso: nucleo.PermIntegracionesReleerEmpresas, SinEmpresa: true,
		// Lo automático se audita solo si cambió algo; el botón, siempre.
		AuditarExito: func(res ResultadoEmpresas) bool { return res.Origen == RelecturaBoton || res.cambio() },
		Logica:       r.logica,
	})
	return r
}

// Ejecutar relee las empresas del conector (activo; si no, 503 conector_apagado) sin sacar ninguna
// del alcance. ctx necesita la base y un actor con integraciones.releer_empresas (el sistema lo
// tiene). Argos caído o un rechazo devuelven el error de Argos (el botón lo traduce con Problema; un
// job reintenta).
func (r *ReleerEmpresas) Ejecutar(ctx context.Context, conectorID int64, origen string) (ResultadoEmpresas, error) {
	return r.ejecutar(ctx, conectorID, origen, nil)
}

// ejecutar: confirmados != nil (solo el botón) confirma el plan con esos ids.
func (r *ReleerEmpresas) ejecutar(ctx context.Context, conectorID int64, origen string, confirmados []int64) (ResultadoEmpresas, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return ResultadoEmpresas{}, nucleo.ErrSinBD
	}
	c, err := r.m.conexion.PorID(ctx, bd, conectorID)
	if err != nil {
		return ResultadoEmpresas{}, err
	}
	in := entradaAplicarEmpresas{ConectorID: conectorID, Origen: origen}
	// La hora de la base (como recibido_en de los webhooks), antes de llamar a Argos.
	if err := bd.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&in.LeidaEn); err != nil {
		return ResultadoEmpresas{}, err
	}
	if confirmados != nil && origen == RelecturaBoton {
		in.Confirmar, in.Confirmados = true, confirmados
	}
	crudas, paginada, err := r.m.clienteDe(c).Empresas(ctx)
	switch {
	case sinRutaEmpresas(err):
		in.SinRuta = true
	case err != nil:
		return ResultadoEmpresas{ConectorID: conectorID, Origen: origen}, err
	default:
		in.Empresas, in.Paginada = normalizarEmpresas(crudas), paginada
	}
	return r.aplicar.Ejecutar(ctx, in)
}

func (r *ReleerEmpresas) logica(ctx context.Context, t *auditoria.Tx, in entradaAplicarEmpresas) (ResultadoEmpresas, error) {
	res := ResultadoEmpresas{ConectorID: in.ConectorID, Origen: in.Origen, SinRuta: in.SinRuta, Leidas: len(in.Empresas),
		Activas: []int64{}, Nuevas: []int64{}, Actualizadas: []int64{}, Retiradas: []int64{}, FueraDeAlcance: []int64{},
		Reactivadas: []int64{}, Demo: []int64{}, PorConfirmar: []EmpresaPorRetirar{}, RetiroPendiente: []EmpresaPorRetirar{}}
	t.FijarEntidad("conector", in.ConectorID)
	t.FijarEmpresa(0)
	qc := conectorbd.New(t)
	con, err := qc.ConectorPorIDParaActualizar(ctx, in.ConectorID)
	if errors.Is(err, pgx.ErrNoRows) {
		return res, nucleo.NoEncontrado("No existe el conector")
	}
	if err != nil {
		return res, err
	}
	if con.Sistema != Sistema || con.Estado != "activo" {
		return res, r.m.conexion.Apagado()
	}
	q := argosbd.New(t)
	if in.SinRuta {
		t.Anotar(map[string]any{"sin_ruta": true})
		return res, q.MarcarEmpresasReleidas(ctx, argosbd.MarcarEmpresasReleidasParams{ID: in.ConectorID, LeidaEn: in.LeidaEn})
	}
	for _, e := range in.Empresas {
		if e.Activa {
			res.Activas = append(res.Activas, e.ID)
		}
	}
	slices.Sort(res.Activas)
	if len(res.Activas) == 0 {
		// Sin ninguna activa (o la lista vacía): un Argos con un error no toca nada, tampoco confirmando.
		res.SinActivas, res.ListaVacia = true, len(in.Empresas) == 0
		slog.Default().WarnContext(ctx, "argos: la relectura de empresas no trajo ninguna activa; no se toca nada",
			"conector", in.ConectorID, "origen", in.Origen, "leidas", len(in.Empresas))
		t.Anotar(map[string]any{"origen": in.Origen, "leidas": res.Leidas, "sin_activas": true})
		return res, q.MarcarEmpresasReleidas(ctx, argosbd.MarcarEmpresasReleidasParams{ID: in.ConectorID, LeidaEn: in.LeidaEn})
	}
	existentes, err := q.EmpresasParaReleer(ctx)
	if err != nil {
		return res, err
	}
	porID := make(map[int64]argosbd.EmpresasParaReleerRow, len(existentes))
	for _, e := range existentes {
		porID[e.ID] = e
	}
	plan := planSalida(in.Empresas, con, existentes, porID)
	// Sale del alcance solo lo confirmado (y nunca con una lectura paginada).
	confirmado := false
	switch {
	case in.Paginada:
		res.Paginada = true
		if len(plan) > 0 {
			slog.Default().WarnContext(ctx, "argos: la lectura de empresas vino paginada (puede estar incompleta); no sale ninguna del alcance",
				"conector", in.ConectorID, "origen", in.Origen, "saldrian", len(plan))
		}
	case in.Confirmar:
		if !slices.Equal(ordenados(in.Confirmados), idsDe(plan)) {
			p := nucleo.Conflicto("plan_cambiado", "Las empresas por retirar cambiaron desde que se mostraron: revisa la lista nueva y confírmala otra vez")
			p.PorConfirmar = plan
			return res, p
		}
		if quitaLaUltimaReal(in.Empresas, con, porID, plan) {
			return res, nucleo.Conflicto("ultima_empresa_real",
				"Retirar estas empresas dejaría al conector sin ninguna empresa real (no demo): revisa el alcance del usuario técnico Iris en Argos")
		}
		confirmado = true
	case in.Origen == RelecturaBoton:
		res.PorConfirmar = plan
	}

	marcaCambio := false
	for _, e := range in.Empresas {
		antes, existe := porID[e.ID]
		if !existe {
			if !e.Activa {
				continue // una inactiva que Iris no conocía no se registra
			}
			creada, err := r.crear(ctx, t, q, e)
			if err != nil {
				return res, err
			}
			if creada {
				res.Nuevas = append(res.Nuevas, e.ID)
			}
			if e.EsDemo {
				cambio, err := r.marcarDemo(ctx, t, e.ID)
				if err != nil {
					return res, err
				}
				if cambio {
					res.Demo, marcaCambio = append(res.Demo, e.ID), true
				}
			}
			continue
		}
		campos, err := r.actualizar(ctx, t, q, antes, e, &res)
		if err != nil {
			return res, err
		}
		if e.EsDemo {
			cambio, err := demo.AplicarMarcaArgos(ctx, t, e.ID, true)
			if err != nil {
				return res, err
			}
			if cambio {
				res.Demo, marcaCambio = append(res.Demo, e.ID), true
				campos = append(campos, "demo")
			}
		}
		if len(campos) > 0 {
			if err := t.EmitirEnEmpresa("empresa.actualizada", &e.ID, map[string]any{"empresa_id": e.ID, "campos": campos}); err != nil {
				return res, err
			}
		}
	}
	if confirmado {
		for _, s := range plan {
			if err := r.retirar(ctx, t, q, porID, s, &res); err != nil {
				return res, err
			}
		}
	}
	if !res.Paginada {
		if err := r.fijarRetiroPendiente(ctx, t, q, in.ConectorID, plan, confirmado, &res); err != nil {
			return res, err
		}
	}
	if err := r.fijarAlcance(ctx, t, q, in.ConectorID, in.LeidaEn, con, plan, confirmado, &res); err != nil {
		return res, err
	}
	if marcaCambio || len(res.Retiradas)+len(res.Reactivadas) > 0 {
		// El caché de demo.Cortar también sabe qué empresas están retiradas.
		demo.Invalidar()
		t.AlConfirmar(func(context.Context) { demo.Invalidar() })
	}
	t.Anotar(map[string]any{"origen": in.Origen, "leidas": res.Leidas})
	return res, nil
}

// planSalida: las empresas que saldrían del alcance del conector, ordenadas por id. Son las del
// alcance (las que lista el conector y las registradas activas que empresaEnAlcance acepta, de
// cualquier origen) y las registradas activas de origen argos, que Argos trae con activa: false
// (inactiva_en_argos) o que dejaron de venir (fuera_de_alcance).
//
// Con alcance global (alcance_global true) confirmar no puede sacar a nadie del alcance (sigue siendo
// «todas»): solo retira las registradas activas de origen argos. Por eso el plan solo lleva esas; una
// manual o una que Iris no tiene registrada no entra (no se anota como retiro pendiente, imposible de
// resolver, ni sale en fueraDeAlcance).
func planSalida(leidas []empresaLeida, con conectorbd.IntegracionConectore, existentes []argosbd.EmpresasParaReleerRow,
	porID map[int64]argosbd.EmpresasParaReleerRow) []EmpresaPorRetirar {
	vienen := make(map[int64]bool, len(leidas))
	for _, e := range leidas {
		vienen[e.ID] = e.Activa
	}
	candidatas := slices.Clone(con.Empresas)
	for _, e := range existentes {
		if e.Activa && (empresaEnAlcance(con, e.ID) || e.Origen == "argos") && !slices.Contains(candidatas, e.ID) {
			candidatas = append(candidatas, e.ID)
		}
	}
	global := con.AlcanceGlobal != nil && *con.AlcanceGlobal
	plan := []EmpresaPorRetirar{}
	for _, id := range candidatas {
		activa, viene := vienen[id]
		if activa {
			continue
		}
		if f, ok := porID[id]; global && (!ok || !f.Activa || f.Origen != "argos") {
			continue
		}
		s := EmpresaPorRetirar{ID: id, Nombre: "Empresa " + strconv.FormatInt(id, 10), Motivo: RetiroFueraDeAlcance}
		if f, ok := porID[id]; ok {
			s.Nombre = f.Nombre
		}
		if viene {
			s.Motivo = RetiroInactivaEnArgos
		}
		plan = append(plan, s)
	}
	slices.SortFunc(plan, func(a, b EmpresaPorRetirar) int { return cmp.Compare(a.ID, b.ID) })
	return plan
}

// quitaLaUltimaReal: el plan saca alguna empresa real (no demo) y en el alcance que queda no hay
// ninguna real activa (ni en Iris ni en lo que trajo Argos).
func quitaLaUltimaReal(leidas []empresaLeida, con conectorbd.IntegracionConectore, porID map[int64]argosbd.EmpresasParaReleerRow, plan []EmpresaPorRetirar) bool {
	esDemo := map[int64]bool{}
	for _, e := range leidas {
		esDemo[e.ID] = e.EsDemo
	}
	real := func(id int64) bool {
		f, ok := porID[id]
		return !esDemo[id] && (!ok || !f.Demo)
	}
	sale := map[int64]bool{}
	quitaReal := false
	for _, s := range plan {
		sale[s.ID] = true
		quitaReal = quitaReal || real(s.ID)
	}
	if !quitaReal {
		return false
	}
	for _, e := range leidas {
		if e.Activa && !sale[e.ID] && real(e.ID) {
			return false
		}
	}
	return true
}

func idsDe(plan []EmpresaPorRetirar) []int64 {
	ids := make([]int64, 0, len(plan))
	for _, e := range plan {
		ids = append(ids, e.ID)
	}
	return ids
}

// ordenados: los ids sin repetir y en orden (la lista que confirmó el administrador).
func ordenados(ids []int64) []int64 {
	s := slices.Clone(ids)
	slices.Sort(s)
	return slices.Compact(s)
}

// fijarRetiroPendiente anota lo que saldría del alcance como retiro pendiente de confirmar (o lo
// limpia si no queda nada o ya se confirmó).
func (r *ReleerEmpresas) fijarRetiroPendiente(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, conectorID int64, plan []EmpresaPorRetirar, confirmado bool, res *ResultadoEmpresas) error {
	if len(plan) > 0 && !confirmado {
		res.RetiroPendiente = plan
		cambio, err := q.FijarRetiroPendiente(ctx, argosbd.FijarRetiroPendienteParams{ID: conectorID, Empresas: idsDe(plan)})
		if err != nil {
			return err
		}
		if cambio {
			res.pendienteCambio = true
			t.Anotar(map[string]any{"retiro_pendiente": idsDe(plan)})
			slog.Default().WarnContext(ctx, "argos: empresas que saldrían del alcance; retiro pendiente de confirmar con «Releer empresas»",
				"conector", conectorID, "empresas", idsDe(plan))
		}
		return nil
	}
	n, err := q.LimpiarRetiroPendiente(ctx, conectorID)
	if n > 0 {
		res.pendienteCambio = true
		t.Anotar(map[string]any{"retiro_pendiente_resuelto": true})
	}
	return err
}

// fijarAlcance: el alcance del conector suma las activas que trajo Argos. Sin el retiro confirmado
// no pierde ninguna: también conserva las del plan que estaban en él (con el alcance vacío,
// «cualquiera», quedan listadas). Con el retiro confirmado, salen las del plan.
func (r *ReleerEmpresas) fijarAlcance(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, conectorID int64, leidaEn time.Time, con conectorbd.IntegracionConectore,
	plan []EmpresaPorRetirar, confirmado bool, res *ResultadoEmpresas) error {
	nuevo := slices.Clone(con.Empresas)
	agregar := func(id int64) {
		if !slices.Contains(nuevo, id) {
			nuevo = append(nuevo, id)
		}
	}
	for _, id := range res.Activas {
		agregar(id)
	}
	if confirmado {
		sale := idsDe(plan)
		nuevo = slices.DeleteFunc(nuevo, func(id int64) bool { return slices.Contains(sale, id) })
		res.FueraDeAlcance = sale
	} else {
		// Con el alcance vacío («cualquiera») las del plan quedan listadas; nunca se agrega una que
		// no estaba en el alcance.
		for _, s := range plan {
			if empresaEnAlcance(con, s.ID) {
				agregar(s.ID)
			}
		}
	}
	slices.Sort(nuevo)
	antes := slices.Clone(con.Empresas)
	slices.Sort(antes)
	if err := q.FijarEmpresasReleidas(ctx, argosbd.FijarEmpresasReleidasParams{ID: conectorID, Empresas: nuevo, LeidaEn: leidaEn}); err != nil {
		return err
	}
	if !slices.Equal(antes, nuevo) {
		t.RegistrarCambios("conector", conectorID, map[string]any{"empresas": antes}, map[string]any{"empresas": nuevo})
		if err := t.Emitir("conector.actualizado", map[string]any{"conector_id": conectorID, "sistema": con.Sistema, "campos": []string{"empresas"}}); err != nil {
			return err
		}
	}
	return nil
}

// crear registra una empresa nueva del alcance (empresa.creada). false: otra transacción la creó.
func (r *ReleerEmpresas) crear(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, e empresaLeida) (bool, error) {
	nombre := e.Nombre
	if nombre == "" {
		nombre = "Empresa " + strconv.FormatInt(e.ID, 10)
	}
	f, err := q.CrearEmpresaReleida(ctx, argosbd.CrearEmpresaReleidaParams{ID: e.ID, Nombre: nombre, Nit: e.NIT})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	t.RegistrarCambios("empresa", f.ID, nil, empresaReleida{Nombre: nombre, NIT: e.NIT, Activa: true})
	return true, t.EmitirEnEmpresa("empresa.creada", &f.ID, map[string]any{"empresa_id": f.ID, "origen": f.Origen})
}

// marcarDemo enciende la marca demo de una empresa recién creada (empresa.actualizada campos [demo]).
func (r *ReleerEmpresas) marcarDemo(ctx context.Context, t *auditoria.Tx, empresa int64) (bool, error) {
	cambio, err := demo.AplicarMarcaArgos(ctx, t, empresa, true)
	if err != nil || !cambio {
		return false, err
	}
	return true, t.EmitirEnEmpresa("empresa.actualizada", &empresa, map[string]any{"empresa_id": empresa, "campos": []string{"demo"}})
}

// actualizar aplica nombre y NIT a una empresa que Iris ya tiene y la reactiva si vuelve activa
// (nunca la retira: eso es retirar, solo confirmado). Devuelve los campos que cambiaron (para
// empresa.actualizada; quien llama emite).
func (r *ReleerEmpresas) actualizar(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, antes argosbd.EmpresasParaReleerRow, e empresaLeida, res *ResultadoEmpresas) ([]string, error) {
	despues := empresaReleida{Nombre: antes.Nombre, NIT: antes.Nit, Activa: antes.Activa}
	if antes.Origen == "argos" {
		if e.Nombre != "" {
			despues.Nombre = e.Nombre
		}
		if e.ConNIT {
			despues.NIT = e.NIT
		}
		if despues.Nombre != antes.Nombre || despues.NIT != antes.Nit {
			if err := q.ActualizarEmpresaReleida(ctx, argosbd.ActualizarEmpresaReleidaParams{ID: e.ID, Nombre: despues.Nombre, Nit: despues.NIT}); err != nil {
				return nil, err
			}
			res.Actualizadas = append(res.Actualizadas, e.ID)
		} else if err := q.MarcarEmpresaReleida(ctx, e.ID); err != nil {
			return nil, err
		}
	}
	if e.Activa && !antes.Activa {
		if _, err := q.ReactivarEmpresa(ctx, e.ID); err != nil {
			return nil, err
		}
		// Lo que esperaba en la cola por empresa_retirada sale ya.
		if _, err := q.ReanudarPendientesEmpresa(ctx, &e.ID); err != nil {
			return nil, err
		}
		despues.Activa = true
		res.Reactivadas = append(res.Reactivadas, e.ID)
	}
	campos := t.RegistrarCambios("empresa", e.ID, empresaReleida{Nombre: antes.Nombre, NIT: antes.Nit, Activa: antes.Activa}, despues)
	if campos == nil {
		campos = []string{}
	}
	return campos, nil
}

// retirar: una empresa del plan confirmado. Sale del alcance (fijarAlcance) y, si es de origen argos
// y está activa, queda retirada (empresa.actualizada campos [activa]). Una manual solo sale del alcance.
func (r *ReleerEmpresas) retirar(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, porID map[int64]argosbd.EmpresasParaReleerRow, s EmpresaPorRetirar, res *ResultadoEmpresas) error {
	e, ok := porID[s.ID]
	if !ok || !e.Activa || e.Origen != "argos" {
		return nil
	}
	motivo := s.Motivo
	n, err := q.RetirarEmpresa(ctx, argosbd.RetirarEmpresaParams{ID: e.ID, Motivo: &motivo})
	if err != nil || n == 0 {
		return err
	}
	res.Retiradas = append(res.Retiradas, e.ID)
	campos := t.RegistrarCambios("empresa", e.ID, empresaReleida{Nombre: e.Nombre, NIT: e.Nit, Activa: true}, empresaReleida{Nombre: e.Nombre, NIT: e.Nit, Activa: false})
	return t.EmitirEnEmpresa("empresa.actualizada", &e.ID, map[string]any{"empresa_id": e.ID, "campos": campos})
}

// releerEnSegundoPlano relee desde un job sin cortarlo: un Argos caído o un rechazo quedan en el log
// (la próxima revisión vuelve a intentar).
func (m *Modulo) releerEnSegundoPlano(ctx context.Context, conectorID int64, origen string) {
	if _, err := m.ReleerEmpresas.Ejecutar(ctx, conectorID, origen); err != nil {
		slog.Default().WarnContext(ctx, "argos: releer las empresas", "conector", conectorID, "origen", origen, "err", err)
	}
}

// Webhook de una empresa desconocida ----------------------------------------------------------

// Motivos con que se descarta un webhook por su empresa (integracion.entrantes, auditoría).
const (
	omitidoEmpresaFueraDeAlcance = "empresa_fuera_de_alcance"
	omitidoEmpresaRetirada       = "empresa_retirada"
	// omitidoEmpresaRetiradaSinConfirmar: el webhook de una empresa retirada llevaba más de
	// TopeWebhookEmpresaRetirada sin que una relectura lo resolviera (Argos caído o sin respuesta).
	omitidoEmpresaRetiradaSinConfirmar = "empresa_retirada_sin_confirmar"
)

// TopeWebhookEmpresaRetirada: un webhook de una empresa retirada se pospone, como mucho, esto desde
// que llegó (recibido_en); pasado el plazo se descarta con empresa_retirada_sin_confirmar.
const TopeWebhookEmpresaRetirada = 24 * time.Hour

// ErrEsperaEmpresaRetirada: el webhook es de una empresa retirada y todavía no se puede releer (otra
// relectura por webhook fue hace menos de EsperaRelecturaWebhook): Argos puede haberla reactivado,
// así que el webhook no se descarta. El job del entrante lo pospone Espera (sin gastar intentos) y
// vuelve a mirar; pasada la espera relee y decide.
type ErrEsperaEmpresaRetirada struct {
	Empresa int64
	Espera  time.Duration
}

func (e *ErrEsperaEmpresaRetirada) Error() string {
	return "argos: webhook de la empresa retirada " + strconv.FormatInt(e.Empresa, 10) +
		": se espera la próxima relectura de empresas para decidir (se reintenta)"
}

// empresaDelWebhook decide qué hacer con el empresa_id de un webhook antes de procesarlo:
//
//   - conocida (registrada, activa y en el alcance del conector): sigue normal ("");
//   - desconocida o retirada: relee las empresas una vez (como mucho una cada
//     EsperaRelecturaWebhook por conector) y vuelve a mirar. Si sigue fuera del alcance, se descarta
//     con motivo (empresa_fuera_de_alcance o empresa_retirada).
//
// Con un Argos sin la lectura (404) o con la espera sin cumplir, una empresa desconocida sigue como
// antes de la 0.18.0: cada evento valida su empresa (los que no la validan siguen igual). Una empresa
// retirada se descarta solo después de una relectura que la confirme retirada (o con un Argos sin la
// lectura, que no puede reactivarla). Si una relectura aplicada (de cualquier origen:
// empresas_releidas_ok_en) empezó a leer después de recibido, ya la confirmó y se descarta sin releer;
// pasado TopeWebhookEmpresaRetirada desde recibido, se descarta con empresa_retirada_sin_confirmar.
// Si no, con la espera sin cumplir devuelve ErrEsperaEmpresaRetirada y,
// si Argos no responde al releer, el error de Argos, para que el job reintente (Argos puede haberla
// reactivado y el webhook, p. ej. instalacion.aprovisionada, no se pierde). Si Argos no responde al
// releer, la marca de la espera se devuelve (con el error anotado: la siguiente relectura por webhook
// espera EsperaTrasErrorWebhook) y el webhook de una empresa desconocida sigue como antes de la 0.18.0.
func (p *ProcesarEntrante) empresaDelWebhook(ctx context.Context, bd conector.DBTX, conectorID, empresa int64, recibido time.Time) (string, error) {
	l, err := p.leerEmpresaWebhook(ctx, bd, conectorID, empresa)
	if err != nil || l.conocida {
		return "", err
	}
	retirada := l.retirada
	q := argosbd.New(bd)
	if retirada {
		// Una relectura aplicada que empezó a leer después de que llegó el webhook ya contestó: Argos
		// la sigue dando retirada (si no, la habría reactivado). Se descarta sin volver a releer, así
		// todos los webhooks de esa ventana salen con una sola lectura. activa y la marca de la
		// relectura salen de la misma lectura (leerEmpresaWebhook): una relectura que la reactiva
		// después no puede hacer que se descarte.
		if l.releidaOK != nil && l.releidaOK.After(recibido) {
			return omitidoEmpresaRetirada, nil
		}
		// Tope: nunca se pospone sin fin (con la hora de la base, como recibido_en).
		if l.ahora.Sub(recibido) > TopeWebhookEmpresaRetirada {
			return omitidoEmpresaRetiradaSinConfirmar, nil
		}
	}
	anterior, err := q.ReclamarRelecturaEmpresas(ctx, argosbd.ReclamarRelecturaEmpresasParams{
		ConectorID: conectorID, Espera: EsperaRelecturaWebhook.Seconds(), EsperaError: EsperaTrasErrorWebhook.Seconds()})
	if errors.Is(err, pgx.ErrNoRows) {
		// Ya se releyó hace poco. Una retirada no se descarta sin releer: se reintenta pasada la espera.
		if retirada {
			return "", &ErrEsperaEmpresaRetirada{Empresa: empresa, Espera: EsperaRelecturaWebhook}
		}
		return "", nil
	}
	if err != nil {
		return "", err
	}
	res, err := p.m.ReleerEmpresas.Ejecutar(contexto.Sistema(ctx, contexto.CanalWorker), conectorID, RelecturaWebhook)
	if err != nil {
		// Argos caído o un rechazo: la marca de la última relectura vuelve a la anterior y se anota el
		// error (el próximo webhook vuelve a intentar pasado EsperaTrasErrorWebhook); este sigue como
		// antes de la 0.18.0.
		slog.Default().WarnContext(ctx, "argos: releer las empresas por un webhook", "conector", conectorID, "err", err)
		if errDev := q.DevolverRelecturaEmpresas(context.WithoutCancel(ctx), argosbd.DevolverRelecturaEmpresasParams{ID: conectorID, Anterior: anterior}); errDev != nil {
			return "", errDev
		}
	}
	if err != nil && retirada {
		// Sin poder releer no se sabe si Argos la reactivó: el job reintenta con su espera.
		return "", fmt.Errorf("argos: webhook de la empresa retirada %d: no se pudo releer las empresas (se reintenta): %w", empresa, err)
	}
	if err != nil || res.SinRuta {
		if retirada {
			return omitidoEmpresaRetirada, nil
		}
		return "", nil
	}
	conocida, retirada, err := p.empresaConocida(ctx, bd, conectorID, empresa)
	switch {
	case err != nil || conocida:
		return "", err
	case retirada:
		return omitidoEmpresaRetirada, nil
	}
	return omitidoEmpresaFueraDeAlcance, nil
}

// empresaWebhook es lo que se lee de la empresa de un webhook, en una sola sentencia.
type empresaWebhook struct {
	// conocida: registrada, activa y en el alcance del conector; retirada: registrada e inactiva.
	conocida, retirada bool
	// releidaOK: empresas_releidas_ok_en del conector (la última relectura aplicada); ahora: la hora
	// de la base en esa misma lectura.
	releidaOK *time.Time
	ahora     time.Time
}

// trasLeerEmpresaWebhook: solo para pruebas (export_test.go); corre justo después de la lectura.
var trasLeerEmpresaWebhook func()

// leerEmpresaWebhook lee activa de la empresa y la marca de la última relectura del conector en un
// mismo SELECT (la misma instantánea): se decide sobre esa sola lectura.
func (p *ProcesarEntrante) leerEmpresaWebhook(ctx context.Context, bd conector.DBTX, conectorID, empresa int64) (empresaWebhook, error) {
	con, err := conectorbd.New(bd).ConectorPorID(ctx, conectorID)
	if err != nil {
		return empresaWebhook{}, err
	}
	var l empresaWebhook
	var activa *bool
	err = bd.QueryRow(ctx, `SELECT e.activa, c.empresas_releidas_ok_en, clock_timestamp()
		FROM integracion.conectores c LEFT JOIN nucleo.empresas e ON e.id = $2 WHERE c.id = $1`, conectorID, empresa).Scan(&activa, &l.releidaOK, &l.ahora)
	if err != nil {
		return empresaWebhook{}, err
	}
	if trasLeerEmpresaWebhook != nil {
		trasLeerEmpresaWebhook()
	}
	switch {
	case activa == nil:
	case !*activa:
		l.retirada = true
	default:
		l.conocida = empresaEnAlcance(con, empresa)
	}
	return l, nil
}

// empresaConocida: la empresa está registrada, activa y en el alcance del conector; retirada: está
// registrada e inactiva.
func (p *ProcesarEntrante) empresaConocida(ctx context.Context, bd conector.DBTX, conectorID, empresa int64) (conocida, retirada bool, err error) {
	l, err := p.leerEmpresaWebhook(ctx, bd, conectorID, empresa)
	return l.conocida, l.retirada, err
}

// Botón «Releer empresas» ------------------------------------------------------------------------

// EntradaReleerEmpresas es la entrada de POST /integraciones/conectores/{id}/releer-empresas.
type EntradaReleerEmpresas struct {
	ID int64 `json:"id"`
	// Confirmar: el administrador confirma el plan de retiro con los ids que se le mostraron
	// (ConfirmarRetiro). Sin él, el botón solo dice qué saldría del alcance.
	Confirmar       bool    `json:"confirmar"`
	ConfirmarRetiro []int64 `json:"confirmar_retiro"`
}

// ReleerEmpresasBoton: «Releer empresas» en Integraciones. El permiso (y, para confirmar un retiro,
// el alcance global) se mira antes de llamar a Argos; el caso de uso vuelve a mirar el permiso y audita.
func (m *Modulo) ReleerEmpresasBoton(ctx context.Context, in EntradaReleerEmpresas) (ResultadoEmpresas, error) {
	permisos := contexto.PermisosDe(ctx)
	if !permisos.Tiene(string(nucleo.PermIntegracionesReleerEmpresas)) {
		return ResultadoEmpresas{}, nucleo.Prohibido("Falta el permiso " + string(nucleo.PermIntegracionesReleerEmpresas))
	}
	if in.Confirmar && (!todasGlobal(ctx) || !permisos.TieneGlobal(string(nucleo.PermIntegracionesReleerEmpresas))) {
		return ResultadoEmpresas{}, nucleo.Prohibido("Confirmar el retiro de empresas exige un administrador con alcance global (todas las empresas, sin límite de zona ni cuadrilla)")
	}
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return ResultadoEmpresas{}, nucleo.ErrSinBD
	}
	f, err := conectorbd.New(bd).ConectorPorID(ctx, in.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ResultadoEmpresas{}, nucleo.NoEncontrado("No existe el conector")
	}
	if err != nil {
		return ResultadoEmpresas{}, err
	}
	if f.Sistema != Sistema {
		return ResultadoEmpresas{}, nucleo.ReglaNegocio("sistema_sin_empresas", "Solo los conectores con ArgosISP tienen empresas")
	}
	if f.Estado != "activo" {
		return ResultadoEmpresas{}, nucleo.ReglaNegocio("conector_apagado", "Activa el conector para releer las empresas de Argos")
	}
	var confirmados []int64
	if in.Confirmar {
		confirmados = append([]int64{}, in.ConfirmarRetiro...)
	}
	r, err := m.ReleerEmpresas.ejecutar(ctx, in.ID, RelecturaBoton, confirmados)
	if err != nil {
		return r, Problema(err)
	}
	return r, nil
}

// CuerpoReleerEmpresas es el cuerpo (opcional) de «Releer empresas».
type CuerpoReleerEmpresas struct {
	ConfirmarRetiro []int64 `json:"confirmar_retiro" maxItems:"1000" doc:"Confirma el retiro: los ids de porConfirmar que se mostraron (igual que la query confirmar_retiro)"`
}

// idsConfirmados lee confirmar_retiro de la query («1,4») o del cuerpo. ok: vino alguno de los dos.
func idsConfirmados(query string, cuerpo *CuerpoReleerEmpresas) (ids []int64, ok bool, err error) {
	if cuerpo != nil && cuerpo.ConfirmarRetiro != nil {
		if query != "" {
			return nil, false, nucleo.Validacion(nucleo.ErrorCampo{Field: "confirmar_retiro", Message: "Manda la lista en la query o en el cuerpo, no en los dos"})
		}
		return cuerpo.ConfirmarRetiro, true, nil
	}
	if query == "" {
		return nil, false, nil
	}
	ids = []int64{}
	for _, parte := range strings.Split(query, ",") {
		id, err := strconv.ParseInt(strings.TrimSpace(parte), 10, 64)
		if err != nil || id <= 0 {
			return nil, false, nucleo.Validacion(nucleo.ErrorCampo{Field: "confirmar_retiro", Message: "Lista de ids de empresa separados por comas (p. ej. 1,4)"})
		}
		ids = append(ids, id)
	}
	return ids, true, nil
}

func (m *Modulo) registrarReleerEmpresas(api huma.API) {
	op := conector.Operacion(conector.EtiquetaIntegraciones, "releerEmpresasConector", http.MethodPost, "/api/v1/integraciones/conectores/{id}/releer-empresas",
		"Releer ya las empresas de Argos (contrato 0.18.0 §2.5)", nucleo.PermIntegracionesReleerEmpresas, http.StatusOK,
		http.StatusNotFound, http.StatusConflict, http.StatusBadGateway, http.StatusServiceUnavailable)
	op.Description += " Lee `GET /integraciones/iris/empresas` de Argos y aplica lo leído: registra las nuevas activas y las agrega al alcance del conector, actualiza nombre y NIT, " +
		"enciende la marca demo con `es_demo` y reactiva las retiradas que vuelven activas. Sin confirmar nunca saca una empresa del alcance ni retira ninguna: " +
		"lo que saldría (llega con `activa: false` o deja de venir) vuelve en `porConfirmar` y queda como retiro pendiente. " +
		"Para confirmar se mandan los ids de `porConfirmar` en `confirmar_retiro` (query `1,4` o cuerpo `{\"confirmar_retiro\": [1, 4]}`): salen del alcance y las de origen argos " +
		"quedan **retiradas** (nunca borradas; una manual solo sale del alcance). Confirmar exige alcance global (403). " +
		"409 `plan_cambiado` (con el plan nuevo en `porConfirmar`) si el plan ya no es esa lista y 409 `ultima_empresa_real` si dejaría al conector sin ninguna empresa real (no demo); en los dos no cambia nada. " +
		"Nunca saca ninguna con una lectura paginada (`paginada`), y con una lectura sin empresas activas (`sinActivas`) no toca nada. " +
		"Una empresa retirada sale de los selectores y de la empresa activa, sus crons y envíos se detienen y sus datos quedan solo de lectura. " +
		"Con un Argos sin la ruta responde 200 con `sinRuta: true` y no cambia nada. Acepta `Idempotency-Key`. " +
		"422 `conector_apagado` si no está activo y `sistema_sin_empresas` si no es de ArgosISP; 404 si no existe; 502/503 si Argos rechaza o no responde."
	huma.Register(api, op, func(ctx context.Context, in *struct {
		nucleo.ConIdempotencia
		ID              int64  `path:"id" minimum:"1"`
		ConfirmarRetiro string `query:"confirmar_retiro" maxLength:"20000" doc:"Confirma el retiro: los ids de porConfirmar que se mostraron, separados por comas (1,4). Sin él no sale ninguna empresa del alcance"`
		Body            *CuerpoReleerEmpresas
	}) (*conector.Cuerpo[ResultadoEmpresas], error) {
		ids, confirmar, err := idsConfirmados(in.ConfirmarRetiro, in.Body)
		if err != nil {
			return nil, err
		}
		return conector.Responder(m.ReleerEmpresasBoton(ctx, EntradaReleerEmpresas{ID: in.ID, Confirmar: confirmar, ConfirmarRetiro: ids}))
	})
}
