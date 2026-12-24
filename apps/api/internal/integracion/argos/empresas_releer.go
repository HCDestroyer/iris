package argos

import (
	"context"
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
//   - retira las que llegan con activa: false y las de origen argos que dejan de venir: quedan
//     inactivas, fuera de los selectores y de la empresa activa, sin crons ni envíos, con sus datos
//     solo de lectura; nunca se borra nada. Una retirada que vuelve activa se reactiva;
//   - las activas pasan a ser el alcance del conector (integracion.conectores.empresas).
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
// sin cabeceras X-Iris-* (§2.5).
func (c *Cliente) Empresas(ctx context.Context) ([]EmpresaArgos, error) {
	var r struct {
		Data []EmpresaArgos `json:"data"`
	}
	if err := c.Pedir(ctx, http.MethodGet, rutaEmpresas, nil, nil, true, &conector.Recurso{Destino: &r}); err != nil {
		return nil, err
	}
	if r.Data == nil {
		return []EmpresaArgos{}, nil
	}
	return r.Data, nil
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
	Activa bool   `json:"activa"`
	EsDemo bool   `json:"es_demo"`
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
			e.NIT = recortarTexto(strings.TrimSpace(*c.NIT), 30)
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
	ListaVacia bool `json:"listaVacia" doc:"Argos devolvió la lista vacía: por seguridad no se retiró ninguna empresa"`
}

// cambio: la relectura cambió algo en Iris.
func (r ResultadoEmpresas) cambio() bool {
	return len(r.Nuevas)+len(r.Actualizadas)+len(r.Retiradas)+len(r.Reactivadas)+len(r.Demo) > 0
}

type entradaAplicarEmpresas struct {
	ConectorID int64          `json:"conector_id"`
	Origen     string         `json:"origen"`
	SinRuta    bool           `json:"sin_ruta,omitempty"`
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
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return ResultadoEmpresas{}, nucleo.ErrSinBD
	}
	c, err := r.m.conexion.PorID(ctx, bd, conectorID)
	if err != nil {
		return ResultadoEmpresas{}, err
	}
	in := entradaAplicarEmpresas{ConectorID: conectorID, Origen: origen}
	crudas, err := r.m.clienteDe(c).Empresas(ctx)
	switch {
	case sinRutaEmpresas(err):
		in.SinRuta = true
	case err != nil:
		return ResultadoEmpresas{ConectorID: conectorID, Origen: origen}, err
	default:
		in.Empresas = normalizarEmpresas(crudas)
	}
	return r.aplicar.Ejecutar(ctx, in)
}

func (r *ReleerEmpresas) logica(ctx context.Context, t *auditoria.Tx, in entradaAplicarEmpresas) (ResultadoEmpresas, error) {
	res := ResultadoEmpresas{ConectorID: in.ConectorID, Origen: in.Origen, SinRuta: in.SinRuta, Leidas: len(in.Empresas),
		Activas: []int64{}, Nuevas: []int64{}, Actualizadas: []int64{}, Retiradas: []int64{}, Reactivadas: []int64{}, Demo: []int64{}}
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
	marcaCambio := false
	for _, e := range in.Empresas {
		vienen[e.ID] = true
		if e.Activa {
			res.Activas = append(res.Activas, e.ID)
		}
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
	// Las de origen argos que dejaron de venir salieron del alcance. Con la lista vacía no se retira
	// nada: un Argos con un error no puede apagar todas las empresas de Iris.
	if len(in.Empresas) == 0 {
		res.ListaVacia = true
		t.Anotar(map[string]any{"lista_vacia": true})
	} else {
		for _, e := range existentes {
			if vienen[e.ID] || !e.Activa || e.Origen != "argos" {
				continue
			}
			if err := r.retirar(ctx, t, q, e, RetiroFueraDeAlcance, &res); err != nil {
				return res, err
			}
		}
	}
	// Las activas son el alcance del conector. Sin alcance_global informado, la lista vacía querría
	// decir «cualquiera» (empresaEnAlcance): entonces el alcance no se toca.
	if len(res.Activas) > 0 || con.AlcanceGlobal != nil {
		slices.Sort(res.Activas)
		antes := slices.Clone(con.Empresas)
		slices.Sort(antes)
		if err := q.FijarEmpresasReleidas(ctx, argosbd.FijarEmpresasReleidasParams{ID: in.ConectorID, Empresas: res.Activas}); err != nil {
			return res, err
		}
		if !slices.Equal(antes, res.Activas) {
			t.RegistrarCambios("conector", in.ConectorID, map[string]any{"empresas": antes}, map[string]any{"empresas": res.Activas})
			if err := t.Emitir("conector.actualizado", map[string]any{"conector_id": in.ConectorID, "sistema": con.Sistema, "campos": []string{"empresas"}}); err != nil {
				return res, err
			}
		}
	} else if err := q.MarcarEmpresasReleidas(ctx, in.ConectorID); err != nil {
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

// actualizar aplica nombre, NIT y activa a una empresa que Iris ya tiene. Devuelve los campos que
// cambiaron (para empresa.actualizada; quien llama emite).
func (r *ReleerEmpresas) actualizar(ctx context.Context, t *auditoria.Tx, q *argosbd.Queries, antes argosbd.EmpresasParaReleerRow, e empresaLeida, res *ResultadoEmpresas) ([]string, error) {
	despues := empresaReleida{Nombre: antes.Nombre, NIT: antes.Nit, Activa: antes.Activa}
	if antes.Origen == "argos" {
		if e.Nombre != "" {
			despues.Nombre = e.Nombre
		}
		despues.NIT = e.NIT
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
		despues.Activa = true
		res.Reactivadas = append(res.Reactivadas, e.ID)
	case !e.Activa && antes.Activa:
		motivo := RetiroInactivaEnArgos
		if _, err := q.RetirarEmpresa(ctx, argosbd.RetirarEmpresaParams{ID: e.ID, Motivo: &motivo}); err != nil {
			return nil, err
		}
		despues.Activa = false
		res.Retiradas = append(res.Retiradas, e.ID)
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
// siempre. Si Argos no responde al releer, la marca de la espera se devuelve y el webhook sigue como
// antes de la 0.18.0.
func (p *ProcesarEntrante) empresaDelWebhook(ctx context.Context, bd conector.DBTX, conectorID, empresa int64) (string, error) {
	conocida, retirada, err := p.empresaConocida(ctx, bd, conectorID, empresa)
	if err != nil || conocida {
		return "", err
	}
	q := argosbd.New(bd)
	anterior, err := q.ReclamarRelecturaEmpresas(ctx, argosbd.ReclamarRelecturaEmpresasParams{
		ConectorID: conectorID, Espera: EsperaRelecturaWebhook.Seconds()})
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
		// Argos caído o un rechazo: la espera se devuelve (el próximo webhook vuelve a intentar) y este
		// sigue como antes de la 0.18.0.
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
	r, err := m.ReleerEmpresas.Ejecutar(ctx, in.ID, RelecturaBoton)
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
		"enciende la marca demo con `es_demo` y **retira** (nunca borra) las que llegan con `activa: false` o dejan de venir; una retirada que vuelve activa se reactiva. " +
		"Una empresa retirada sale de los selectores y de la empresa activa, sus crons y envíos se detienen y sus datos quedan solo de lectura. " +
		"Con un Argos sin la ruta responde 200 con `sinRuta: true` y no cambia nada. Acepta `Idempotency-Key`. " +
		"422 `conector_apagado` si no está activo y `sistema_sin_empresas` si no es de ArgosISP; 404 si no existe; 502/503 si Argos rechaza o no responde."
	huma.Register(api, op, func(ctx context.Context, in *struct {
		nucleo.ConIdempotencia
		ID int64 `path:"id" minimum:"1"`
	}) (*conector.Cuerpo[ResultadoEmpresas], error) {
		return conector.Responder(m.ReleerEmpresasBoton(ctx, EntradaReleerEmpresas{ID: in.ID}))
	})
}
