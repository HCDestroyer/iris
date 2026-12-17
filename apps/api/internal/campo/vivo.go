package campo

import (
	"bufio"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	campobd "github.com/HCDestroyer/iris/apps/api/internal/campo/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// Datos en vivo en la app de campo (migración campo_tiempo_real).
//
// 1. Un disparador en las instantáneas de Argos (integracion.argos_clientes y argos_servicios)
//    anota en campo.instantaneas_por_avisar el cliente o el servicio que cambió en algo que ve el
//    técnico, solo si tiene una orden abierta asignada, y avisa con NOTIFY iris_campo_instantanea.
//    Cubre todo lo que reescribe la instantánea: los webhooks cliente.* y servicio.* de Argos, el
//    «Refrescar» de la ficha, la relectura de más de 24 h y la primera sincronización.
// 2. El worker (EscucharInstantaneas) toma la cola por tandas con AvisarDatosArgos: cada orden
//    abierta que muestra ese cliente o servicio entra al feed de su técnico (campo.orden_cambios,
//    «actualizada»), que es lo que la app ya lee con GET /campo/cambios.
// 3. Cada fila nueva del feed hace NOTIFY iris_campo con el id del técnico. La API (EscucharFeed)
//    despierta el flujo SSE GET /campo/eventos de ese técnico, que solo dice «hay cambios» (nunca
//    datos): la app pide /campo/cambios con su cursor, como en el sondeo de cada minuto.
//
// Una sincronización masiva no satura: la cola tiene una fila por entidad (mil cambios del mismo
// cliente son un aviso), solo entran las que tienen órdenes abiertas, el feed junta los cambios de
// una orden en una entrada al leerlos, y cada flujo avisa como mucho una vez cada EntreAvisos.

// Canales de NOTIFY (los usa el disparador de la migración campo_tiempo_real).
const (
	CanalFeed         = "iris_campo"
	CanalInstantaneas = "iris_campo_instantanea"
)

// TandaInstantaneas: entidades de la cola por transacción del worker.
const TandaInstantaneas = 500

// EntradaAvisarDatosArgos es la entrada de campo.avisar_datos_argos (el worker).
type EntradaAvisarDatosArgos struct {
	Limite int `json:"limite"`
}

// ResultadoAvisarDatosArgos: una tanda de la cola.
type ResultadoAvisarDatosArgos struct {
	// Instantaneas tomadas de la cola en esta tanda.
	Instantaneas int `json:"instantaneas"`
	// Ordenes que entraron al feed de su técnico, y los técnicos avisados.
	Ordenes  []int64 `json:"ordenes"`
	Tecnicos []int64 `json:"tecnicos"`
	// HayMas: la tanda salió llena (puede quedar cola).
	HayMas bool `json:"-"`
}

func (m *Modulo) nuevoAvisarDatosArgos() *auditoria.Caso[EntradaAvisarDatosArgos, ResultadoAvisarDatosArgos] {
	return auditoria.Nuevo(auditoria.Caso[EntradaAvisarDatosArgos, ResultadoAvisarDatosArgos]{
		Accion: "campo.avisar_datos_argos", Acceso: auditoria.Autenticado, SinEmpresa: true,
		AuditarExito: func(r ResultadoAvisarDatosArgos) bool { return len(r.Ordenes) > 0 },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaAvisarDatosArgos) (ResultadoAvisarDatosArgos, error) {
			r := ResultadoAvisarDatosArgos{Ordenes: []int64{}, Tecnicos: []int64{}}
			if contexto.ActorDe(ctx).Tipo != contexto.ActorSistema {
				return r, nucleo.Prohibido("Solo el worker avisa los datos de Argos")
			}
			limite := in.Limite
			if limite <= 0 || limite > 5000 {
				limite = TandaInstantaneas
			}
			q := campobd.New(t)
			cola, err := q.TomarInstantaneasPorAvisar(ctx, int32(limite)) //nolint:gosec // ≤ 5000
			if err != nil {
				return r, err
			}
			r.Instantaneas, r.HayMas = len(cola), len(cola) == limite
			clientes, servicios := []int64{}, []int64{}
			for _, c := range cola {
				if c.Entidad == "cliente" {
					clientes = append(clientes, c.EntidadID)
				} else {
					servicios = append(servicios, c.EntidadID)
				}
			}
			if len(cola) == 0 {
				return r, nil
			}
			ordenes, err := q.OrdenesVivasDeInstantaneas(ctx, campobd.OrdenesVivasDeInstantaneasParams{Clientes: clientes, Servicios: servicios})
			if err != nil {
				return r, err
			}
			// Vienen por técnico: el candado de su feed una vez y en orden (sin interbloqueos con
			// las acciones de despacho, que toman los mismos candados ordenados).
			var tecnico int64
			for _, o := range ordenes {
				if o.TecnicoID != tecnico {
					tecnico = o.TecnicoID
					if err := q.CandadoCambiosTecnico(ctx, tecnico); err != nil {
						return r, err
					}
					r.Tecnicos = append(r.Tecnicos, tecnico)
				}
				if err := q.CrearCambio(ctx, campobd.CrearCambioParams{TecnicoID: tecnico, OrdenID: o.ID, Tipo: "actualizada"}); err != nil {
					return r, err
				}
				r.Ordenes = append(r.Ordenes, o.ID)
				entidades := []string{}
				if o.ClienteID != nil && slices.Contains(clientes, *o.ClienteID) {
					entidades = append(entidades, "cliente")
				}
				if o.ServicioID != nil && slices.Contains(servicios, *o.ServicioID) {
					entidades = append(entidades, "servicio")
				}
				if o.EmpresaID != nil {
					t.FijarEmpresa(*o.EmpresaID)
				} else {
					t.FijarEmpresa(0)
				}
				if err := t.Emitir("orden.datos_argos_refrescados", map[string]any{
					"orden_id": o.ID, "numero": o.Numero, "tecnico_id": tecnico, "entidades": entidades,
				}); err != nil {
					return r, err
				}
			}
			t.FijarEmpresa(0)
			t.Anotar(map[string]any{"instantaneas": r.Instantaneas, "clientes": len(clientes), "servicios": len(servicios),
				"ordenes": r.Ordenes, "tecnicos": r.Tecnicos})
			return r, nil
		},
	})
}

// AvisarPendientes vacía la cola de instantáneas por tandas (como sistema). maxTandas acota una
// pasada; lo que quede sale en la siguiente.
func (m *Modulo) AvisarPendientes(ctx context.Context, bd nucleo.BD, maxTandas int) (int, error) {
	sctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), bd)
	ordenes := 0
	for i := 0; i < maxTandas; i++ {
		r, err := m.AvisarDatosArgos.Ejecutar(sctx, EntradaAvisarDatosArgos{Limite: TandaInstantaneas})
		if err != nil {
			return ordenes, err
		}
		ordenes += len(r.Ordenes)
		if !r.HayMas {
			break
		}
	}
	return ordenes, nil
}

// EscucharInstantaneas (cmd/worker) hace LISTEN iris_campo_instantanea y vacía la cola al recibir
// un aviso, esperando `junta` para tomar de una vez lo que llega en ráfaga (una sincronización), y
// cada `barrido` aunque no llegue nada (un NOTIFY perdido mientras se reconectaba). Se reconecta
// solo; termina con ctx.
func (m *Modulo) EscucharInstantaneas(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	if log == nil {
		log = slog.Default()
	}
	const junta, barrido = time.Second, time.Minute
	despertar := make(chan struct{}, 1)
	go escucharCanal(ctx, pool, CanalInstantaneas, log, func(string) {
		select {
		case despertar <- struct{}{}:
		default:
		}
	})
	tic := time.NewTicker(barrido)
	defer tic.Stop()
	for {
		if _, err := m.AvisarPendientes(ctx, pool, 40); err != nil && ctx.Err() == nil {
			log.WarnContext(ctx, "campo: avisar datos de Argos", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tic.C:
		case <-despertar:
			select {
			case <-ctx.Done():
				return
			case <-time.After(junta):
			}
		}
	}
}

// escucharCanal hace LISTEN y llama alAviso con el payload de cada NOTIFY, y con "*" al
// (re)conectar (lo perdido mientras tanto). Reintenta con espera; termina con ctx.
func escucharCanal(ctx context.Context, pool *pgxpool.Pool, canal string, log *slog.Logger, alAviso func(string)) {
	espera := time.Second
	for ctx.Err() == nil {
		err := func() error {
			conn, err := pool.Acquire(ctx)
			if err != nil {
				return err
			}
			defer conn.Release()
			if _, err := conn.Exec(ctx, "LISTEN "+canal); err != nil {
				return err
			}
			espera = time.Second
			alAviso("*")
			for {
				n, err := conn.Conn().WaitForNotification(ctx)
				if err != nil {
					return err
				}
				alAviso(n.Payload)
			}
		}()
		if ctx.Err() != nil {
			return
		}
		log.WarnContext(ctx, "campo: se perdió el LISTEN; reintentando", "canal", canal, "err", err, "espera", espera)
		select {
		case <-ctx.Done():
			return
		case <-time.After(espera):
		}
		espera = min(espera*2, 30*time.Second)
	}
}

// Flujo SSE del técnico ---------------------------------------------------------------------------

// ConfigVivo: tiempos y topes del flujo GET /campo/eventos (ceros = los de por defecto).
type ConfigVivo struct {
	// Latido: comentario `: latido` y revalidación de la credencial (25 s).
	Latido time.Duration
	// DuracionMax: el servidor cierra y el cliente se reconecta (30 min).
	DuracionMax time.Duration
	// EntreAvisos: un flujo avisa como mucho una vez en este tiempo (2 s); lo que llega en medio
	// sale junto en el siguiente aviso.
	EntreAvisos time.Duration
	// PorUsuario: flujos abiertos por técnico (3; el cuarto, 429 demasiados_flujos).
	PorUsuario int
	// Maximo: flujos abiertos en el proceso (2000; más, 503 flujos_agotados).
	Maximo int
}

func (c ConfigVivo) conDefectos() ConfigVivo {
	if c.Latido <= 0 {
		c.Latido = 25 * time.Second
	}
	if c.DuracionMax <= 0 {
		c.DuracionMax = 30 * time.Minute
	}
	if c.EntreAvisos <= 0 {
		c.EntreAvisos = 2 * time.Second
	}
	if c.PorUsuario <= 0 {
		c.PorUsuario = 3
	}
	if c.Maximo <= 0 {
		c.Maximo = 2000
	}
	return c
}

// difusorCampo reparte los NOTIFY iris_campo (id del técnico) entre los flujos del proceso.
type difusorCampo struct {
	mu         sync.Mutex
	subs       map[*subCampo]struct{}
	porUsuario map[int64]int
}

type subCampo struct {
	usuario int64
	c       chan struct{}
}

func nuevoDifusorCampo() *difusorCampo {
	return &difusorCampo{subs: map[*subCampo]struct{}{}, porUsuario: map[int64]int{}}
}

func (d *difusorCampo) suscribir(usuario int64, porUsuario, maximo int) (*subCampo, func(), error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.porUsuario[usuario] >= porUsuario {
		return nil, nil, nucleo.DemasiadosIntentos("demasiados_flujos",
			fmt.Sprintf("Ya tienes %d flujos de eventos de campo abiertos: cierra uno antes de abrir otro", porUsuario), 30*time.Second)
	}
	if len(d.subs) >= maximo {
		return nil, nil, nucleo.NuevoProblema(http.StatusServiceUnavailable, "flujos_agotados", "Sin lugar para más flujos",
			"La API tiene el máximo de flujos de eventos de campo abiertos: usa GET /campo/cambios o vuelve a intentar").
			ConCabecera("Retry-After", "30")
	}
	s := &subCampo{usuario: usuario, c: make(chan struct{}, 1)}
	d.subs[s] = struct{}{}
	d.porUsuario[usuario]++
	var una sync.Once
	return s, func() {
		una.Do(func() {
			d.mu.Lock()
			defer d.mu.Unlock()
			delete(d.subs, s)
			if d.porUsuario[usuario]--; d.porUsuario[usuario] <= 0 {
				delete(d.porUsuario, usuario)
			}
		})
	}, nil
}

// avisar despierta los flujos del técnico ("*" = todos). Nunca bloquea.
func (d *difusorCampo) avisar(payload string) {
	todos := payload == "*"
	var usuario int64
	if !todos {
		var err error
		if usuario, err = strconv.ParseInt(payload, 10, 64); err != nil {
			return
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for s := range d.subs {
		if todos || s.usuario == usuario {
			select {
			case s.c <- struct{}{}:
			default:
			}
		}
	}
}

// EscucharFeed (cmd/iris) hace LISTEN iris_campo y despierta los flujos del técnico de cada aviso.
func (m *Modulo) EscucharFeed(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	if log == nil {
		log = slog.Default()
	}
	escucharCanal(ctx, pool, CanalFeed, log, m.difusor.avisar)
}

// AvisarFeedLocal despierta los flujos de un técnico sin pasar por Postgres (pruebas).
func (m *Modulo) AvisarFeedLocal(tecnico int64) { m.difusor.avisar(strconv.FormatInt(tecnico, 10)) }

// flujoCampo: el técnico del flujo y la cabeza de su feed al abrir.
type flujoCampo struct {
	tecnico int64
	cabeza  int64
}

func (m *Modulo) nuevoAbrirEventos() *auditoria.Caso[struct{}, flujoCampo] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, flujoCampo]{
		Accion: "campo.eventos", Permiso: nucleo.PermCampoSincronizar, AuditarExito: soloLecturas[flujoCampo],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (flujoCampo, error) {
			actor := contexto.ActorDe(ctx)
			if !actor.EsUsuario() {
				return flujoCampo{}, nucleo.Prohibido("Los eventos de campo son de un técnico")
			}
			cabeza, err := campobd.New(t).UltimoCambio(ctx, actor.ID)
			return flujoCampo{tecnico: actor.ID, cabeza: cabeza}, err
		},
	})
}

// abrirEventos autoriza el flujo y reserva su lugar en los topes.
func (m *Modulo) abrirEventos(ctx context.Context) (flujoCampo, *subCampo, func(), error) {
	f, err := m.abrirEventosCaso.Ejecutar(ctx, struct{}{})
	if err != nil {
		return flujoCampo{}, nil, nil, err
	}
	sub, quitar, err := m.difusor.suscribir(f.tecnico, m.vivo.PorUsuario, m.vivo.Maximo)
	return f, sub, quitar, err
}

// sigueValiendo relee la credencial (sesión o token vigente, usuario activo y en la empresa) y el
// permiso de sincronizar.
func sigueValiendo(ctx context.Context, bd nucleo.BD) bool {
	nctx, err := identidad.Revalidar(ctx, bd)
	return err == nil && contexto.PermisosDe(nctx).Tiene(string(nucleo.PermCampoSincronizar))
}

// transmitirEventos escribe el flujo: un evento `cambios` al abrir (la app se pone al día) y otro
// cada vez que crece el feed del técnico, como mucho uno cada EntreAvisos. Sin datos: el `id` es la
// cabeza del feed y `data` es `{}`. Cierra si la credencial deja de valer, al pasar DuracionMax o
// cuando el cliente se va.
func (m *Modulo) transmitirEventos(ctx context.Context, w http.ResponseWriter, f flujoCampo, sub *subCampo, quitar func()) {
	defer quitar()
	cfg := m.vivo
	rc := http.NewResponseController(w)
	// El servidor tiene ReadTimeout y WriteTimeout de 60 s: el flujo vive más. Cada escritura tiene
	// su plazo (un cliente que dejó de leer no deja la goroutine colgada).
	_ = rc.SetReadDeadline(time.Time{})
	plazo := func() { _ = rc.SetWriteDeadline(time.Now().Add(max(30*time.Second, 2*cfg.Latido))) }
	plazo()
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache, no-store, no-transform")
	h.Set("X-Accel-Buffering", "no")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	bw := bufio.NewWriter(w)
	enviar := func() bool {
		if err := bw.Flush(); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	bd := nucleo.BDDe(ctx)
	if bd == nil {
		return
	}
	q := campobd.New(bd)
	aviso := func(cabeza int64) bool {
		plazo()
		_, _ = fmt.Fprintf(bw, "id: %d\nevent: cambios\ndata: {}\n\n", cabeza)
		return enviar()
	}
	_, _ = fmt.Fprintf(bw, "retry: 3000\n\n")
	enviado := f.cabeza
	if !aviso(enviado) {
		return
	}
	latido := time.NewTicker(cfg.Latido)
	defer latido.Stop()
	fin := time.NewTimer(cfg.DuracionMax)
	defer fin.Stop()
	ultimoAviso := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-fin.C:
			return
		case <-latido.C:
			if !sigueValiendo(ctx, bd) {
				return
			}
			plazo()
			_, _ = fmt.Fprintf(bw, ": latido\n\n")
			if !enviar() {
				return
			}
		case <-sub.c:
			// Junta los avisos que llegan seguidos (una sincronización masiva) en uno.
			if espera := cfg.EntreAvisos - time.Since(ultimoAviso); espera > 0 {
				select {
				case <-ctx.Done():
					return
				case <-fin.C:
					return
				case <-time.After(espera):
				}
			}
			cabeza, err := q.UltimoCambio(ctx, f.tecnico)
			if err != nil {
				if ctx.Err() == nil {
					slog.WarnContext(ctx, "campo: leer la cabeza del feed", "err", err)
				}
				return
			}
			if cabeza <= enviado {
				continue
			}
			if !sigueValiendo(ctx, bd) {
				return
			}
			enviado, ultimoAviso = cabeza, time.Now()
			if !aviso(cabeza) {
				return
			}
		}
	}
}
