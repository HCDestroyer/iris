package campo

import (
	"bufio"
	"context"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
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
	// Entidad y EntidadID: solo esa fila de la cola (fila por fila tras una tanda que falló).
	Entidad   string `json:"entidad,omitempty"`
	EntidadID int64  `json:"entidadId,omitempty"`
}

// MaxIntentosInstantanea: una fila que falla sola esta cantidad de veces queda apartada.
const MaxIntentosInstantanea = 5

// muestraAuditoria: ids que la auditoría guarda de una tanda (además de los conteos).
const muestraAuditoria = 20

func muestra(ids []int64) []int64 {
	if len(ids) > muestraAuditoria {
		return ids[:muestraAuditoria]
	}
	return ids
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
			p := campobd.TomarInstantaneasPorAvisarParams{Limite: int32(limite)} //nolint:gosec // ≤ 5000
			if in.Entidad != "" {
				p.Entidad, p.EntidadID, p.Limite = &in.Entidad, &in.EntidadID, 1
			}
			cola, err := q.TomarInstantaneasPorAvisar(ctx, p)
			if err != nil {
				return r, err
			}
			if m.antesDeAvisar != nil {
				for _, c := range cola {
					if err := m.antesDeAvisar(c.Entidad, c.EntidadID); err != nil {
						return r, err
					}
				}
			}
			r.Instantaneas, r.HayMas = len(cola), in.Entidad == "" && len(cola) == limite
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
			// Conteos y una muestra: una sincronización masiva no deja arreglos enormes en la auditoría.
			t.Anotar(map[string]any{"instantaneas": r.Instantaneas, "clientes": len(clientes), "servicios": len(servicios),
				"ordenes": len(r.Ordenes), "tecnicos": len(r.Tecnicos),
				"muestra_ordenes": muestra(r.Ordenes), "muestra_tecnicos": muestra(r.Tecnicos)})
			return r, nil
		},
	})
}

// AvisarPendientes vacía la cola de instantáneas por tandas (como sistema). maxTandas acota una
// pasada; lo que quede sale en la siguiente. Si una tanda falla, toma esas filas de a una: la que
// vuelve a fallar suma un intento, espera su reintento y al quinto queda apartada (con su log), así
// una fila mala no atasca la cola.
func (m *Modulo) AvisarPendientes(ctx context.Context, bd nucleo.BD, maxTandas int) (int, error) {
	return m.avisarPendientes(ctx, bd, maxTandas, slog.Default())
}

func (m *Modulo) avisarPendientes(ctx context.Context, bd nucleo.BD, maxTandas int, log *slog.Logger) (int, error) {
	sctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalWorker), bd)
	ordenes := 0
	for i := 0; i < maxTandas; i++ {
		r, err := m.AvisarDatosArgos.Ejecutar(sctx, EntradaAvisarDatosArgos{Limite: TandaInstantaneas})
		if err != nil {
			if ctx.Err() != nil {
				return ordenes, err
			}
			log.WarnContext(ctx, "campo: falló una tanda de datos de Argos; se toman de a una", "err", err)
			n, err := m.avisarDeAUna(sctx, bd, log)
			return ordenes + n, err
		}
		ordenes += len(r.Ordenes)
		if !r.HayMas {
			break
		}
	}
	return ordenes, nil
}

// avisarDeAUna procesa la cola fila por fila (cada una en su transacción) y aparta las que fallan.
func (m *Modulo) avisarDeAUna(sctx context.Context, bd nucleo.BD, log *slog.Logger) (int, error) {
	q := campobd.New(bd)
	filas, err := q.InstantaneasPorAvisar(sctx, TandaInstantaneas)
	if err != nil {
		return 0, err
	}
	ordenes := 0
	for _, f := range filas {
		r, err := m.AvisarDatosArgos.Ejecutar(sctx, EntradaAvisarDatosArgos{Entidad: f.Entidad, EntidadID: f.EntidadID})
		if err == nil {
			ordenes += len(r.Ordenes)
			continue
		}
		if sctx.Err() != nil {
			return ordenes, err
		}
		falla, ferr := q.FallaInstantanea(sctx, campobd.FallaInstantaneaParams{MaxIntentos: MaxIntentosInstantanea, Entidad: f.Entidad, EntidadID: f.EntidadID})
		if ferr != nil {
			return ordenes, ferr
		}
		if falla.ApartadaEn != nil {
			log.ErrorContext(sctx, "campo: dato de Argos apartado de la cola tras fallar", "entidad", f.Entidad, "entidad_id", f.EntidadID,
				"intentos", falla.Intentos, "err", err)
		} else {
			log.WarnContext(sctx, "campo: dato de Argos que falló; se reintenta más tarde", "entidad", f.Entidad, "entidad_id", f.EntidadID,
				"intentos", falla.Intentos, "err", err)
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
	go escucharCanales(ctx, pool, []string{CanalInstantaneas}, log, func(string, string) {
		select {
		case despertar <- struct{}{}:
		default:
		}
	})
	tic := time.NewTicker(barrido)
	defer tic.Stop()
	for {
		if _, err := m.avisarPendientes(ctx, pool, 40, log); err != nil && ctx.Err() == nil {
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

// escucharCanales hace LISTEN de esos canales en una sola conexión y llama alAviso con el canal y el
// payload de cada NOTIFY, y con "*" en cada canal al
// (re)conectar (lo perdido mientras tanto). Reintenta con espera; termina con ctx.
func escucharCanales(ctx context.Context, pool *pgxpool.Pool, canales []string, log *slog.Logger, alAviso func(canal, payload string)) {
	espera := time.Second
	for ctx.Err() == nil {
		err := func() error {
			conn, err := pool.Acquire(ctx)
			if err != nil {
				return err
			}
			defer conn.Release()
			for _, canal := range canales {
				if _, err := conn.Exec(ctx, "LISTEN "+canal); err != nil {
					return err
				}
			}
			espera = time.Second
			for _, canal := range canales {
				alAviso(canal, "*")
			}
			for {
				n, err := conn.Conn().WaitForNotification(ctx)
				if err != nil {
					return err
				}
				alAviso(n.Channel, n.Payload)
			}
		}()
		if ctx.Err() != nil {
			return
		}
		log.WarnContext(ctx, "campo: se perdió el LISTEN; reintentando", "canales", canales, "err", err, "espera", espera)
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
	// PorUsuario: flujos abiertos por técnico en este proceso (3; el cuarto, 429 demasiados_flujos).
	// Es por proceso: con varias réplicas de la API, cada una cuenta los suyos.
	PorUsuario int
	// Maximo: flujos abiertos en el proceso (2000; más, 503 flujos_agotados).
	Maximo int
	// Lecturas: lecturas de la base a la vez desde los flujos (cabeza del feed y revalidación; 16).
	// Un NOTIFY "*" (el LISTEN se reconectó) o una sincronización masiva despiertan a muchos flujos
	// juntos: hacen fila aquí en vez de pedir todos una conexión del pool.
	Lecturas int
	// RetrasoTodos: al despertar a todos con "*", cada flujo espera un tiempo al azar hasta este
	// (5 s) antes de leer, para no llegar todos a la vez.
	RetrasoTodos time.Duration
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
	if c.Lecturas <= 0 {
		c.Lecturas = 16
	}
	if c.RetrasoTodos <= 0 {
		c.RetrasoTodos = 5 * time.Second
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
	// todos: el último aviso fue "*" (se lee con un retraso al azar).
	todos atomic.Bool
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
			if todos {
				s.todos.Store(true)
			}
			select {
			case s.c <- struct{}{}:
			default:
			}
		}
	}
}

// EscucharFeed (cmd/iris) hace LISTEN iris_campo e iris_despacho, en una sola conexión del pool, y
// despierta los flujos del técnico o los mapas de la empresa de cada aviso.
func (m *Modulo) EscucharFeed(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	if log == nil {
		log = slog.Default()
	}
	escucharCanales(ctx, pool, []string{CanalFeed, CanalDespacho}, log, func(canal, payload string) {
		if canal == CanalDespacho {
			m.despacho.avisar(payload)
			return
		}
		m.difusor.avisar(payload)
	})
}

// AvisarFeedLocal despierta los flujos de un técnico sin pasar por Postgres (pruebas).
func (m *Modulo) AvisarFeedLocal(tecnico int64) { m.difusor.avisar(strconv.FormatInt(tecnico, 10)) }

// flujoCampo: el técnico del flujo y la cabeza de su feed al abrir.
type flujoCampo struct {
	tecnico int64
	cabeza  int64
	// rutas: sus rutas publicadas al abrir (MarcaRutas).
	rutas string
}

func (m *Modulo) nuevoAbrirEventos() *auditoria.Caso[struct{}, flujoCampo] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, flujoCampo]{
		Accion: "campo.eventos", Permiso: nucleo.PermCampoSincronizar, AuditarExito: soloLecturas[flujoCampo],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (flujoCampo, error) {
			actor := contexto.ActorDe(ctx)
			if !actor.EsUsuario() {
				return flujoCampo{}, nucleo.Prohibido("Los eventos de campo son de un técnico")
			}
			q := campobd.New(t)
			cabeza, err := q.UltimoCambio(ctx, actor.ID)
			if err != nil {
				return flujoCampo{}, err
			}
			rutas, err := q.MarcaRutas(ctx, actor.ID)
			return flujoCampo{tecnico: actor.ID, cabeza: cabeza, rutas: rutas}, err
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

// conLectura corre fn con un turno del semáforo de lecturas (ConfigVivo.Lecturas). false si ctx
// terminó esperando.
func (m *Modulo) conLectura(ctx context.Context, fn func()) bool {
	select {
	case m.lecturas <- struct{}{}:
	case <-ctx.Done():
		return false
	}
	defer func() { <-m.lecturas }()
	if m.alLeerVivo != nil {
		m.alLeerVivo(true)
		defer m.alLeerVivo(false)
	}
	fn()
	return true
}

// revalidar: sigueValiendo con un turno del semáforo.
func (m *Modulo) revalidar(ctx context.Context, bd nucleo.BD) bool {
	vale := false
	return m.conLectura(ctx, func() { vale = sigueValiendo(ctx, bd) }) && vale
}

// transmitirEventos escribe el flujo: un evento `cambios` al abrir (la app se pone al día) y otro
// cada vez que crece el feed del técnico, como mucho uno cada EntreAvisos. Sin datos: el `id` es un
// contador propio del flujo (1, 2, 3…; nunca el id del feed, que es global) y `data` es `{}`. Cierra si la credencial deja de valer, al pasar DuracionMax o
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
	avisos := 0
	aviso := func() bool {
		plazo()
		avisos++
		_, _ = fmt.Fprintf(bw, "id: %d\nevent: cambios\ndata: {}\n\n", avisos)
		return enviar()
	}
	_, _ = fmt.Fprintf(bw, "retry: 3000\n\n")
	enviado, rutasEnviadas := f.cabeza, f.rutas
	if !aviso() {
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
			if !m.revalidar(ctx, bd) {
				return
			}
			plazo()
			_, _ = fmt.Fprintf(bw, ": latido\n\n")
			if !enviar() {
				return
			}
		case <-sub.c:
			// Junta los avisos que llegan seguidos (una sincronización masiva) en uno. Tras un "*"
			// (todos a la vez), además, un retraso al azar para no leer todos juntos.
			espera := cfg.EntreAvisos - time.Since(ultimoAviso)
			if sub.todos.Swap(false) {
				espera = max(espera, rand.N(cfg.RetrasoTodos)) //nolint:gosec // reparto en el tiempo, no seguridad
			}
			if espera > 0 {
				select {
				case <-ctx.Done():
					return
				case <-fin.C:
					return
				case <-time.After(espera):
				}
			}
			// La cabeza y, si creció, la revalidación, en un mismo turno del semáforo de lecturas.
			var cabeza int64
			var rutas string
			var err error
			vale := true
			if !m.conLectura(ctx, func() {
				if cabeza, err = q.UltimoCambio(ctx, f.tecnico); err != nil {
					return
				}
				if rutas, err = q.MarcaRutas(ctx, f.tecnico); err == nil && (cabeza > enviado || rutas != rutasEnviadas) {
					vale = sigueValiendo(ctx, bd)
				}
			}) {
				return
			}
			if err != nil {
				if ctx.Err() == nil {
					slog.WarnContext(ctx, "campo: leer la cabeza del feed", "err", err)
				}
				return
			}
			if cabeza <= enviado && rutas == rutasEnviadas {
				continue
			}
			if !vale {
				return
			}
			enviado, rutasEnviadas, ultimoAviso = max(enviado, cabeza), rutas, time.Now()
			if !aviso() {
				return
			}
		}
	}
}
