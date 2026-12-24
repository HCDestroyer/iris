package argos

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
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
// del alcance, inactivas incluidas con activa: false, y es_demo. Con lo leído:
//
//   - registra las nuevas del alcance y actualiza nombre y NIT de la instantánea (origen argos; lo
//     que registró un administrador a mano no se toca);
//   - enciende la marca demo con es_demo (nunca la apaga);
//   - retira las de origen argos que llegan con activa: false o dejan de venir: quedan inactivas,
//     fuera de los selectores y de la empresa activa, sin crons ni envíos, con sus datos solo de
//     lectura; nunca se borra nada. Una retirada que vuelve activa se reactiva (y lo suyo que
//     esperaba en la cola de pendientes vuelve a salir);
//   - las activas pasan a ser el alcance del conector (integracion.conectores.empresas).
//
// Frenos del retiro (un Argos con un error no puede apagar las empresas reales de Iris):
//
//   - sin ninguna empresa activa (o la lista vacía): no se retira nada ni cambia el alcance;
//   - una respuesta paginada (trae cursor o nextCursor) está incompleta: no se retira nada;
//   - lo automático (sincronización, revisión, webhook) retira como mucho una empresa por vez y
//     nunca la última activa del conector. Si tocaría más, no retira ninguna y lo anota como
//     «retiro pendiente de confirmar» (integracion.conectores.empresas_retiro_pendiente);
//   - el botón primero dice cuáles retiraría (porConfirmar) y solo retira con confirmar_retiro.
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

// MaxRetirosAutomaticos: lo que la relectura automática puede retirar de una vez.
const MaxRetirosAutomaticos = 1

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
	// ConNIT: Argos mandó el NIT (sin él, o null, se conserva el que tiene Iris).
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
			e.NIT, e.ConNIT = recortarTexto(strings.TrimSpace(*c.NIT), 30), true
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
	SinRuta      bool    `json:"sinRuta" doc:"Argos no tiene la lectura de empresas (anterior a la 0.18.0): Iris sigue con las empresas del canje y nada cambió"`
	Leidas       int     `json:"leidas" doc:"Empresas que devolvió Argos (activas e inactivas)"`
	Activas      []int64 `json:"activas" doc:"Las activas: el alcance del conector desde ahora"`
	Nuevas       []int64 `json:"nuevas" doc:"Registradas en esta relectura"`
	Actualizadas []int64 `json:"actualizadas" doc:"Con nombre o NIT nuevos"`
	Retiradas    []int64 `json:"retiradas" doc:"Retiradas en esta relectura (activa: false o dejaron de venir): solo lectura, nunca se borran"`
	Reactivadas  []int64 `json:"reactivadas" doc:"Retiradas que volvieron activas"`
	Demo         []int64 `json:"demo" doc:"Marcadas como demo en esta relectura (es_demo)"`
	// ListaVacia: Argos devolvió la lista vacía: por seguridad no se retira ninguna empresa.
	ListaVacia bool `json:"listaVacia" doc:"Argos devolvió la lista vacía: por seguridad no se retiró ninguna empresa ni cambió el alcance"`
	SinActivas bool `json:"sinActivas" doc:"Argos no trajo ninguna empresa activa (o la lista vacía): por seguridad no se retiró ninguna ni cambió el alcance del conector"`
	Paginada   bool `json:"paginada" doc:"La respuesta de Argos traía cursor o nextCursor (puede estar incompleta): no se retiró ninguna empresa"`
	// PorConfirmar: el botón sin confirmar_retiro no retira; dice cuáles retiraría.
	PorConfirmar []EmpresaPorRetirar `json:"porConfirmar" doc:"Solo el botón sin confirmar_retiro: las que se retirarían. No se retiró ninguna: vuelve a llamar con confirmar_retiro=true para retirarlas"`
	// RetiroPendiente: lo automático no retiró (tocaría más de MaxRetirosAutomaticos o la última activa).
	RetiroPendiente []EmpresaPorRetirar `json:"retiroPendiente" doc:"Relectura automática: se retirarían más de una o la última activa del conector, así que no se retiró ninguna; queda pendiente de confirmar con «Releer empresas»"`

	// pendienteCambio: el retiro pendiente cambió (se audita).
	pendienteCambio bool
}

// EmpresaPorRetirar es una empresa que la relectura retiraría (porConfirmar, retiroPendiente).
type EmpresaPorRetirar struct {
	ID     int64  `json:"id"`
	Nombre string `json:"nombre"`
	Motivo string `json:"motivo" enum:"inactiva_en_argos,fuera_de_alcance" doc:"inactiva_en_argos: Argos la trae con activa false; fuera_de_alcance: dejó de venir"`
}

// cambio: la relectura cambió algo en Iris.
func (r ResultadoEmpresas) cambio() bool {
	return len(r.Nuevas)+len(r.Actualizadas)+len(r.Retiradas)+len(r.Reactivadas)+len(r.Demo) > 0 || r.pendienteCambio
}

type entradaAplicarEmpresas struct {
	ConectorID int64          `json:"conector_id"`
	Origen     string         `json:"origen"`
	SinRuta    bool           `json:"sin_ruta,omitempty"`
	Paginada   bool           `json:"paginada,omitempty"`
	Confirmar  bool           `json:"confirmar_retiro,omitempty"`
	Empresas   []empresaLeida `json:"empresas"`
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

// Ejecutar relee las empresas del conector (activo; si no, 503 conector_apagado). ctx necesita la
// base y un actor con integraciones.releer_empresas (el sistema lo tiene). Argos caído o un rechazo
// devuelven el error de Argos (el botón lo traduce con Problema; un job reintenta).
func (r *ReleerEmpresas) Ejecutar(ctx context.Context, conectorID int64, origen string) (ResultadoEmpresas, error) {
	return r.ejecutar(ctx, conectorID, origen, false)
}

// ejecutar: confirmar (solo el botón, con confirmar_retiro) retira todo lo que toque.
func (r *ReleerEmpresas) ejecutar(ctx context.Context, conectorID int64, origen string, confirmar bool) (ResultadoEmpresas, error) {
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return ResultadoEmpresas{}, nucleo.ErrSinBD
	}
	c, err := r.m.conexion.PorID(ctx, bd, conectorID)
	if err != nil {
		return ResultadoEmpresas{}, err
	}
	in := entradaAplicarEmpresas{ConectorID: conectorID, Origen: origen, Confirmar: confirmar && origen == RelecturaBoton}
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
		Activas: []int64{}, Nuevas: []int64{}, Actualizadas: []int64{}, Retiradas: []int64{}, Reactivadas: []int64{}, Demo: []int64{},
		PorConfirmar: []EmpresaPorRetirar{}, RetiroPendiente: []EmpresaPorRetirar{}}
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
		return res, q.MarcarEmpresasReleidas(ctx, in.ConectorID)
	}
	existentes, err := q.EmpresasParaReleer(ctx)
	if err != nil {
		return res, err
	}
	porID := make(map[int64]argosbd.EmpresasParaReleerRow, len(existentes))
	for _, e := range existentes {
		porID[e.ID] = e
	}
	vienen := map[int64]bool{}
	for _, e := range in.Empresas {
		vienen[e.ID] = true
		if e.Activa {
			res.Activas = append(res.Activas, e.ID)
		}
	}
	slices.Sort(res.Activas)

	// Qué se retiraría: las de origen argos activas en Iris que llegan con activa: false o dejan de venir.
	retiros := r.planRetiro(in, existentes, porID, vienen)
	retirar := r.frenarRetiro(ctx, in, con, existentes, retiros, &res)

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
		campos, err := r.actualizar(ctx, t, q, antes, e, retirar[e.ID] != "", &res)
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
	// Las de origen argos que dejaron de venir salieron del alcance.
	for _, e := range existentes {
		if retirar[e.ID] != RetiroFueraDeAlcance {
			continue
		}
		if err := r.retirar(ctx, t, q, e, RetiroFueraDeAlcance, &res); err != nil {
			return res, err
		}
	}
	if err := r.fijarRetiroPendiente(ctx, t, q, in, retiros, &res); err != nil {
		return res, err
	}
	if err := r.fijarAlcance(ctx, t, q, in, con, &res); err != nil {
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

// planRetiro: las empresas que la relectura retiraría (id → motivo), sin frenos. Solo las de origen
// argos activas en Iris: lo que registró un administrador a mano no lo retira Argos.
func (r *ReleerEmpresas) planRetiro(in entradaAplicarEmpresas, existentes []argosbd.EmpresasParaReleerRow,
	porID map[int64]argosbd.EmpresasParaReleerRow, vienen map[int64]bool) []EmpresaPorRetirar {
	plan := []EmpresaPorRetirar{}
	for _, e := range in.Empresas {
		if antes, ok := porID[e.ID]; ok && !e.Activa && antes.Activa && antes.Origen == "argos" {
			plan = append(plan, EmpresaPorRetirar{ID: e.ID, Nombre: antes.Nombre, Motivo: RetiroInactivaEnArgos})
		}
	}
	for _, e := range existentes {
		if !vienen[e.ID] && e.Activa && e.Origen == "argos" {
			plan = append(plan, EmpresaPorRetirar{ID: e.ID, Nombre: e.Nombre, Motivo: RetiroFueraDeAlcance})
		}
	}
	slices.SortFunc(plan, func(a, b EmpresaPorRetirar) int { return cmp.Compare(a.ID, b.ID) })
	return plan
}

// frenarRetiro aplica los frenos al plan y devuelve lo que sí se retira ahora (id → motivo). Anota en
// res por qué no se retiró (sinActivas, paginada, porConfirmar, retiroPendiente).
func (r *ReleerEmpresas) frenarRetiro(ctx context.Context, in entradaAplicarEmpresas, con conectorbd.IntegracionConectore,
	existentes []argosbd.EmpresasParaReleerRow, plan []EmpresaPorRetirar, res *ResultadoEmpresas) map[int64]string {
	log := slog.Default()
	switch {
	case len(res.Activas) == 0:
		// Sin ninguna activa (o la lista vacía): un Argos con un error no puede apagar todas las empresas
		// de Iris ni dejar al conector sin alcance (se descartarían los webhooks de las reales).
		res.SinActivas, res.ListaVacia = true, len(in.Empresas) == 0
		log.WarnContext(ctx, "argos: la relectura de empresas no trajo ninguna activa; no se retira nada ni cambia el alcance",
			"conector", in.ConectorID, "origen", in.Origen, "leidas", len(in.Empresas))
		return nil
	case in.Paginada:
		res.Paginada = true
		if len(plan) > 0 {
			log.WarnContext(ctx, "argos: la lectura de empresas vino paginada (puede estar incompleta); no se retira nada",
				"conector", in.ConectorID, "origen", in.Origen, "se_retirarian", len(plan))
		}
		return nil
	case len(plan) == 0:
		return nil
	case in.Origen == RelecturaBoton && !in.Confirmar:
		res.PorConfirmar = plan
		return nil
	case in.Origen != RelecturaBoton && (len(plan) > MaxRetirosAutomaticos || retiraLaUltima(con, existentes, plan, res.Activas)):
		res.RetiroPendiente = plan
		log.WarnContext(ctx, "argos: la relectura automática retiraría más de una empresa o la última activa del conector; no retira ninguna (retiro pendiente de confirmar)",
			"conector", in.ConectorID, "origen", in.Origen, "empresas", idsDe(plan))
		return nil
	}
	retirar := make(map[int64]string, len(plan))
	for _, e := range plan {
		retirar[e.ID] = e.Motivo
	}
	return retirar
}

// retiraLaUltima: el plan deja sin ninguna de las empresas activas que el conector ya tenía (las
// del alcance, o todas las de origen argos con el alcance vacío), contando solo las que siguen
// activas en Argos (las nuevas no cuentan).
func retiraLaUltima(con conectorbd.IntegracionConectore, existentes []argosbd.EmpresasParaReleerRow, plan []EmpresaPorRetirar, activas []int64) bool {
	sale := map[int64]bool{}
	for _, e := range plan {
		sale[e.ID] = true
	}
	tenia, quedan := 0, 0
	for _, e := range existentes {
		if !e.Activa || (len(con.Empresas) > 0 && !slices.Contains(con.Empresas, e.ID)) || (len(con.Empresas) == 0 && e.Origen != "argos") {
			continue
		}
		tenia++
		if !sale[e.ID] && slices.Contains(activas, e.ID) {
			quedan++
		}
	}
	return tenia > 0 && quedan == 0
}

func idsDe(plan []EmpresaPorRetirar) []int64 {
	ids := make([]int64, 0, len(plan))
	for _, e := range plan {
		ids = append(ids, e.ID)
	}
	return ids
}

// fijarRetiroPendiente anota (o limpia) el retiro pendiente de confirmar del conector. Con una
// lectura que no permite decidir (sin activas o paginada) lo deja como estaba.
func (r *ReleerEmpresas) fijarRetiroPendiente(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, in entradaAplicarEmpresas, plan []EmpresaPorRetirar, res *ResultadoEmpresas) error {
	switch {
	case res.SinActivas || res.Paginada || len(res.PorConfirmar) > 0:
		return nil
	case len(res.RetiroPendiente) > 0:
		cambio, err := q.FijarRetiroPendiente(ctx, argosbd.FijarRetiroPendienteParams{ID: in.ConectorID, Empresas: idsDe(plan)})
		if err != nil {
			return err
		}
		if cambio {
			res.pendienteCambio = true
			t.Anotar(map[string]any{"retiro_pendiente": idsDe(plan)})
		}
		return nil
	}
	n, err := q.LimpiarRetiroPendiente(ctx, in.ConectorID)
	if n > 0 {
		res.pendienteCambio = true
		t.Anotar(map[string]any{"retiro_pendiente_resuelto": true})
	}
	return err
}

// fijarAlcance: las activas son el alcance del conector. Sin ninguna activa, el alcance no se toca;
// con el retiro frenado, el alcance no pierde ninguna (las que se retirarían siguen en él). Sin
// alcance_global informado y con el alcance vacío («cualquiera», empresaEnAlcance), una lectura sin
// activas tampoco lo toca.
func (r *ReleerEmpresas) fijarAlcance(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, in entradaAplicarEmpresas, con conectorbd.IntegracionConectore, res *ResultadoEmpresas) error {
	if res.SinActivas {
		return q.MarcarEmpresasReleidas(ctx, in.ConectorID)
	}
	nuevo := slices.Clone(res.Activas)
	if res.Paginada || len(res.PorConfirmar) > 0 || len(res.RetiroPendiente) > 0 {
		for _, id := range con.Empresas {
			if !slices.Contains(nuevo, id) {
				nuevo = append(nuevo, id)
			}
		}
		slices.Sort(nuevo)
	}
	antes := slices.Clone(con.Empresas)
	slices.Sort(antes)
	if err := q.FijarEmpresasReleidas(ctx, argosbd.FijarEmpresasReleidasParams{ID: in.ConectorID, Empresas: nuevo}); err != nil {
		return err
	}
	if !slices.Equal(antes, nuevo) {
		t.RegistrarCambios("conector", in.ConectorID, map[string]any{"empresas": antes}, map[string]any{"empresas": nuevo})
		if err := t.Emitir("conector.actualizado", map[string]any{"conector_id": in.ConectorID, "sistema": con.Sistema, "campos": []string{"empresas"}}); err != nil {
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

// actualizar aplica nombre, NIT y activa a una empresa que Iris ya tiene (retirar: el plan, ya
// frenado, la retira por activa: false). Devuelve los campos que cambiaron (para empresa.actualizada;
// quien llama emite).
func (r *ReleerEmpresas) actualizar(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, antes argosbd.EmpresasParaReleerRow, e empresaLeida, retirar bool, res *ResultadoEmpresas) ([]string, error) {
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
	switch {
	case e.Activa && !antes.Activa:
		if _, err := q.ReactivarEmpresa(ctx, e.ID); err != nil {
			return nil, err
		}
		// Lo que esperaba en la cola por empresa_retirada sale ya.
		if _, err := q.ReanudarPendientesEmpresa(ctx, &e.ID); err != nil {
			return nil, err
		}
		despues.Activa = true
		res.Reactivadas = append(res.Reactivadas, e.ID)
	case !e.Activa && antes.Activa && retirar:
		motivo := RetiroInactivaEnArgos
		n, err := q.RetirarEmpresa(ctx, argosbd.RetirarEmpresaParams{ID: e.ID, Motivo: &motivo})
		if err != nil {
			return nil, err
		}
		if n > 0 {
			despues.Activa = false
			res.Retiradas = append(res.Retiradas, e.ID)
		}
	}
	campos := t.RegistrarCambios("empresa", e.ID, empresaReleida{Nombre: antes.Nombre, NIT: antes.Nit, Activa: antes.Activa}, despues)
	if campos == nil {
		campos = []string{}
	}
	return campos, nil
}

// retirar deja inactiva una empresa que salió del alcance (empresa.actualizada campos [activa]).
func (r *ReleerEmpresas) retirar(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, e argosbd.EmpresasParaReleerRow, motivo string, res *ResultadoEmpresas) error {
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
)

// empresaDelWebhook decide qué hacer con el empresa_id de un webhook antes de procesarlo:
//
//   - conocida (registrada, activa y en el alcance del conector): sigue normal ("");
//   - desconocida o retirada: relee las empresas una vez (como mucho una cada
//     EsperaRelecturaWebhook por conector) y vuelve a mirar. Si sigue fuera del alcance, se descarta
//     con motivo (empresa_fuera_de_alcance o empresa_retirada).
//
// Con un Argos sin la lectura (404) o con la espera sin cumplir, sigue como antes de la 0.18.0: cada
// evento valida su empresa (los que no la validan siguen igual). Una empresa retirada se descarta
// siempre. Si Argos no responde al releer, la marca de la espera se devuelve (con el error anotado: la
// siguiente relectura por webhook espera EsperaTrasErrorWebhook) y el webhook sigue como antes de la
// 0.18.0.
func (p *ProcesarEntrante) empresaDelWebhook(ctx context.Context, bd conector.DBTX, conectorID, empresa int64) (string, error) {
	conocida, retirada, err := p.empresaConocida(ctx, bd, conectorID, empresa)
	if err != nil || conocida {
		return "", err
	}
	q := argosbd.New(bd)
	anterior, err := q.ReclamarRelecturaEmpresas(ctx, argosbd.ReclamarRelecturaEmpresasParams{
		ConectorID: conectorID, Espera: EsperaRelecturaWebhook.Seconds(), EsperaError: EsperaTrasErrorWebhook.Seconds()})
	if errors.Is(err, pgx.ErrNoRows) {
		// Ya se releyó hace poco.
		if retirada {
			return omitidoEmpresaRetirada, nil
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
	if err != nil || res.SinRuta {
		if retirada {
			return omitidoEmpresaRetirada, nil
		}
		return "", nil
	}
	conocida, retirada, err = p.empresaConocida(ctx, bd, conectorID, empresa)
	switch {
	case err != nil || conocida:
		return "", err
	case retirada:
		return omitidoEmpresaRetirada, nil
	}
	return omitidoEmpresaFueraDeAlcance, nil
}

// empresaConocida: la empresa está registrada, activa y en el alcance del conector; retirada: está
// registrada e inactiva.
func (p *ProcesarEntrante) empresaConocida(ctx context.Context, bd conector.DBTX, conectorID, empresa int64) (conocida, retirada bool, err error) {
	con, err := conectorbd.New(bd).ConectorPorID(ctx, conectorID)
	if err != nil {
		return false, false, err
	}
	var activa bool
	err = bd.QueryRow(ctx, `SELECT activa FROM nucleo.empresas WHERE id = $1`, empresa).Scan(&activa)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if !activa {
		return false, true, nil
	}
	return empresaEnAlcance(con, empresa), false, nil
}

// Botón «Releer empresas» ------------------------------------------------------------------------

// EntradaReleerEmpresas es la entrada de POST /integraciones/conectores/{id}/releer-empresas.
type EntradaReleerEmpresas struct {
	ID int64 `json:"id"`
	// ConfirmarRetiro: retira las que toque (sin él, el botón solo dice cuáles retiraría).
	ConfirmarRetiro bool `json:"confirmar_retiro"`
}

// ReleerEmpresasBoton: «Releer empresas» en Integraciones. El permiso se mira antes de llamar a Argos
// (el caso de uso lo vuelve a mirar y audita).
func (m *Modulo) ReleerEmpresasBoton(ctx context.Context, in EntradaReleerEmpresas) (ResultadoEmpresas, error) {
	if !contexto.PermisosDe(ctx).Tiene(string(nucleo.PermIntegracionesReleerEmpresas)) {
		return ResultadoEmpresas{}, nucleo.Prohibido("Falta el permiso " + string(nucleo.PermIntegracionesReleerEmpresas))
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
	r, err := m.ReleerEmpresas.ejecutar(ctx, in.ID, RelecturaBoton, in.ConfirmarRetiro)
	if err != nil {
		return r, Problema(err)
	}
	return r, nil
}

func (m *Modulo) registrarReleerEmpresas(api huma.API) {
	op := conector.Operacion(conector.EtiquetaIntegraciones, "releerEmpresasConector", http.MethodPost, "/api/v1/integraciones/conectores/{id}/releer-empresas",
		"Releer ya las empresas de Argos (contrato 0.18.0 §2.5)", nucleo.PermIntegracionesReleerEmpresas, http.StatusOK,
		http.StatusNotFound, http.StatusBadGateway, http.StatusServiceUnavailable)
	op.Description += " Lee `GET /integraciones/iris/empresas` de Argos y aplica lo leído: registra las nuevas del alcance, actualiza nombre y NIT, " +
		"enciende la marca demo con `es_demo` y **retira** (nunca borra) las de origen argos que llegan con `activa: false` o dejan de venir; una retirada que vuelve activa se reactiva. " +
		"El retiro se confirma: sin `confirmar_retiro=true` no retira ninguna y responde en `porConfirmar` cuáles retiraría; con él, las retira todas. " +
		"Nunca retira con una lectura sin empresas activas (`sinActivas`, tampoco cambia el alcance) ni con una respuesta paginada (`paginada`). " +
		"Una empresa retirada sale de los selectores y de la empresa activa, sus crons y envíos se detienen y sus datos quedan solo de lectura. " +
		"Con un Argos sin la ruta responde 200 con `sinRuta: true` y no cambia nada. Acepta `Idempotency-Key`. " +
		"422 `conector_apagado` si no está activo y `sistema_sin_empresas` si no es de ArgosISP; 404 si no existe; 502/503 si Argos rechaza o no responde."
	huma.Register(api, op, func(ctx context.Context, in *struct {
		nucleo.ConIdempotencia
		ID              int64 `path:"id" minimum:"1"`
		ConfirmarRetiro bool  `query:"confirmar_retiro" doc:"true: retira las empresas que toque (lo que antes devolvió porConfirmar). Sin él no se retira ninguna"`
	}) (*conector.Cuerpo[ResultadoEmpresas], error) {
		return conector.Responder(m.ReleerEmpresasBoton(ctx, EntradaReleerEmpresas{ID: in.ID, ConfirmarRetiro: in.ConfirmarRetiro}))
	})
}
