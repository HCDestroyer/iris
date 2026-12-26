package sistema

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	sistemabd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema/bd"
)

// ComponenteSalud es una pieza de la instalación con su estado. La lista no es fija: el panel pinta
// cualquiera.
type ComponenteSalud struct {
	Clave      string             `json:"clave" doc:"Identificador estable: api, postgres, redis, ip_clientes, cola:<nombre>, outbox, worker, mensajeria, turn, cron:<trabajo>, respaldos, cpu, memoria, disco, disco_base"`
	Nombre     string             `json:"nombre" doc:"Nombre para mostrar"`
	Estado     string             `json:"estado" enum:"ok,degradado,caido,desconocido"`
	Detalle    string             `json:"detalle" doc:"Frase en español sencillo, sin secretos, hosts ni rutas del servidor"`
	LatenciaMs *int64             `json:"latenciaMs" nullable:"true" doc:"Lo que tardó el chequeo; null si no aplica o no respondió"`
	Desde      *time.Time         `json:"desde" nullable:"true" doc:"Desde cuándo está así, cuando se sabe (el último latido, el evento más viejo, el último respaldo…)"`
	Metricas   map[string]float64 `json:"metricas" doc:"Números del chequeo (p. ej. esperando, fallidos_hora, porcentaje)"`
}

// GrupoSalud agrupa los componentes para el panel.
type GrupoSalud struct {
	Clave       string            `json:"clave" enum:"nucleo,colas,servicios,procesos,host"`
	Nombre      string            `json:"nombre"`
	Estado      string            `json:"estado" enum:"ok,degradado,caido,desconocido" doc:"El peor de sus componentes (desconocido no lo baja)"`
	Componentes []ComponenteSalud `json:"componentes"`
}

// Salud es GET /sistema/salud.
type Salud struct {
	Estado     string       `json:"estado" enum:"ok,degradado,caido" doc:"caido si cae la API, Postgres o Redis; degradado si cualquier otro está degradado o caído; ok si no. desconocido no lo baja"`
	Version    string       `json:"version"`
	Commit     string       `json:"commit" doc:"Commit de la imagen; vacío si no se informó al construirla"`
	RevisadoEn time.Time    `json:"revisadoEn"`
	Grupos     []GrupoSalud `json:"grupos"`
}

var gruposSalud = []struct{ clave, nombre string }{
	{"nucleo", "Núcleo"}, {"colas", "Colas y eventos"}, {"servicios", "Servicios"}, {"procesos", "Procesos"}, {"host", "Servidor"},
}

// Los que tumban la instalación (salud.md: caído si cae api, postgres o redis).
var nucleares = map[string]bool{"api": true, "postgres": true, "redis": true}

// chequeo es una revisión que devuelve cero o más componentes (las colas y los crons, varios). Si no
// termina a tiempo sale `alVencer`.
type chequeo struct {
	grupo    string
	clave    string
	nombre   string
	alVencer string // estado si no respondió a tiempo
	correr   func(ctx context.Context) []ComponenteSalud
}

func ms(d time.Duration) *int64 {
	v := d.Milliseconds()
	return &v
}

func componente(clave, nombre, estado, detalle string) ComponenteSalud {
	return ComponenteSalud{Clave: clave, Nombre: nombre, Estado: estado, Detalle: detalle, Metricas: map[string]float64{}}
}

func (m *Modulo) nuevoVerSalud() *auditoria.Caso[struct{}, Salud] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, Salud]{
		Accion: "sistema.ver_salud", Permiso: nucleo.PermSistemaVerSalud, SinEmpresa: true,
		// Lectura repetida (el botón lee cada minuto): no deja fila de auditoría.
		AuditarExito: func(Salud) bool { return false },
		Logica: func(ctx context.Context, _ *auditoria.Tx, _ struct{}) (Salud, error) {
			if err := alcanceInstalacion(ctx); err != nil {
				return Salud{}, err
			}
			return m.Revisar(ctx), nil
		},
	})
}

// Revisar corre los chequeos en paralelo, cada uno con su plazo, y arma la respuesta. Nunca falla:
// lo que no responde sale caído o desconocido.
func (m *Modulo) Revisar(ctx context.Context) Salud {
	chequeos := m.chequeos()
	resultados := make([][]ComponenteSalud, len(chequeos))
	listos := make([]chan struct{}, len(chequeos))
	for i, c := range chequeos {
		listos[i] = make(chan struct{})
		go func() {
			defer close(listos[i])
			cctx, cancelar := context.WithTimeout(context.WithoutCancel(ctx), m.cfg.PlazoChequeo)
			defer cancelar()
			resultados[i] = c.correr(cctx)
		}()
	}
	// Un margen corto sobre el plazo: lo que no terminó para entonces no se espera.
	limite := time.NewTimer(m.cfg.PlazoChequeo + 150*time.Millisecond)
	defer limite.Stop()
	vencio := false
	porGrupo := map[string][]ComponenteSalud{}
	for i, c := range chequeos {
		if !vencio {
			select {
			case <-listos[i]:
			case <-limite.C:
				vencio = true
			}
		}
		select {
		case <-listos[i]:
			porGrupo[c.grupo] = append(porGrupo[c.grupo], resultados[i]...)
		default:
			porGrupo[c.grupo] = append(porGrupo[c.grupo], componente(c.clave, c.nombre, c.alVencer,
				fmt.Sprintf("No respondió en %d s", int(m.cfg.PlazoChequeo.Seconds()+0.5))))
		}
	}
	s := Salud{Estado: EstadoOK, Version: m.cfg.Version, Commit: m.cfg.Commit, RevisadoEn: m.ahora(), Grupos: []GrupoSalud{}}
	for _, g := range gruposSalud {
		cs := porGrupo[g.clave]
		if len(cs) == 0 {
			continue
		}
		grupo := GrupoSalud{Clave: g.clave, Nombre: g.nombre, Estado: EstadoOK, Componentes: cs}
		for _, c := range cs {
			grupo.Estado = peor(grupo.Estado, c.Estado)
			switch {
			case c.Estado == EstadoCaido && nucleares[c.Clave]:
				s.Estado = EstadoCaido
			case (c.Estado == EstadoCaido || c.Estado == EstadoDegradado) && s.Estado == EstadoOK:
				s.Estado = EstadoDegradado
			}
		}
		s.Grupos = append(s.Grupos, grupo)
	}
	return s
}

// peor entre dos estados; desconocido no baja a nadie.
func peor(a, b string) string {
	orden := map[string]int{EstadoOK: 0, EstadoDesconocido: 0, EstadoDegradado: 1, EstadoCaido: 2}
	if orden[b] > orden[a] {
		return b
	}
	return a
}

func (m *Modulo) chequeos() []chequeo {
	cs := []chequeo{
		{grupo: "nucleo", clave: "api", nombre: "API", alVencer: EstadoDesconocido, correr: m.chequeoAPI},
		{grupo: "nucleo", clave: "postgres", nombre: "Base de datos", alVencer: EstadoCaido, correr: m.chequeoPostgres},
		{grupo: "nucleo", clave: "redis", nombre: "Caché (Redis)", alVencer: EstadoCaido, correr: m.chequeoRedis},
		{grupo: "colas", clave: "colas", nombre: "Colas de trabajos", alVencer: EstadoDesconocido, correr: m.chequeoColas},
		{grupo: "colas", clave: "outbox", nombre: "Eventos por publicar", alVencer: EstadoDesconocido, correr: m.chequeoOutbox},
		{grupo: "servicios", clave: "worker", nombre: "Trabajos de fondo (worker)", alVencer: EstadoDesconocido, correr: m.chequeoWorker},
		{grupo: "servicios", clave: "mensajeria", nombre: "Mensajería", alVencer: EstadoCaido, correr: m.chequeoMensajeria},
		{grupo: "procesos", clave: "crons", nombre: "Tareas programadas", alVencer: EstadoDesconocido, correr: m.chequeoCrons},
		{grupo: "procesos", clave: "respaldos", nombre: "Respaldos", alVencer: EstadoDesconocido, correr: m.chequeoRespaldos},
		{grupo: "host", clave: "cpu", nombre: "Procesador", alVencer: EstadoDesconocido, correr: m.chequeoCPU},
		{grupo: "host", clave: "memoria", nombre: "Memoria", alVencer: EstadoDesconocido, correr: m.chequeoMemoria},
		{grupo: "host", clave: "disco", nombre: "Disco de datos", alVencer: EstadoDesconocido, correr: m.chequeoDisco},
	}
	if m.cfg.IPsDeInicioDeSesion != nil {
		cs = append(cs, chequeo{grupo: "nucleo", clave: "ip_clientes", nombre: "IP de los clientes", alVencer: EstadoDesconocido, correr: m.chequeoIPClientes})
	}
	return cs
}

// VentanaIPClientes: un inicio de sesión con una IP que no identifica al cliente en este tiempo
// deja «IP de los clientes» degradado.
const VentanaIPClientes = 24 * time.Hour

// chequeoIPClientes avisa si los inicios de sesión llegan con la IP del gateway de Docker o de un
// proxy (el proxy del host no está en IRIS_PROXIES_CONFIABLES): entonces los límites por IP no
// pueden distinguir a los clientes y Iris los apaga (identidad/limites_acceso.go). Identidad solo
// lo informa cuando varios usuarios distintos entraron así (identidad.UsuariosParaAvisoIP): un
// contenedor o una prueba suelta desde la red del compose no lo dispara.
func (m *Modulo) chequeoIPClientes(context.Context) []ComponenteSalud {
	atribuible, noAtribuible := m.cfg.IPsDeInicioDeSesion()
	ahora := m.cfg.Reloj()
	switch {
	case !noAtribuible.IsZero() && ahora.Sub(noAtribuible) < VentanaIPClientes:
		c := componente("ip_clientes", "IP de los clientes", EstadoDegradado,
			"Los inicios de sesión llegan con la IP del gateway de Docker o de un proxy, no con la de cada persona: Iris no puede frenar los intentos por IP. "+
				"Pon la IP del proxy del host (el gateway de la red de Docker) en IRIS_PROXIES_CONFIABLES e IRIS_WEB_PROXIES_CONFIABLES y reinicia")
		desde := noAtribuible.UTC()
		c.Desde = &desde
		return []ComponenteSalud{c}
	case !atribuible.IsZero():
		return []ComponenteSalud{componente("ip_clientes", "IP de los clientes", EstadoOK, "Los inicios de sesión llegan con la IP de cada persona")}
	default:
		return []ComponenteSalud{componente("ip_clientes", "IP de los clientes", EstadoDesconocido, "Todavía no hubo inicios de sesión desde que arrancó la API")}
	}
}

// Núcleo ---------------------------------------------------------------------------------------

func (m *Modulo) chequeoAPI(context.Context) []ComponenteSalud {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	encendida := m.cfg.Reloj().Sub(m.cfg.Encendido)
	version := m.cfg.Version
	if version == "" {
		version = "0.0.0-dev"
	}
	detalle := "Versión " + version
	if c := commitCorto(m.cfg.Commit); c != "" {
		detalle += " (" + c + ")"
	}
	detalle += ", encendida hace " + duracion(encendida)
	c := componente("api", "API", EstadoOK, detalle)
	desde := m.cfg.Encendido.UTC()
	c.Desde = &desde
	c.Metricas["encendida_seg"] = float64(int64(encendida.Seconds()))
	c.Metricas["memoria_mb"] = float64(mem.Sys / (1 << 20))
	c.Metricas["gorrutinas"] = float64(runtime.NumGoroutine())
	return []ComponenteSalud{c}
}

func commitCorto(c string) string {
	c = strings.TrimSpace(c)
	if len(c) > 7 {
		return c[:7]
	}
	return c
}

func (m *Modulo) chequeoPostgres(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	var usadas, maximo int64
	err := m.cfg.Pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_stat_activity), current_setting('max_connections')::bigint`).Scan(&usadas, &maximo)
	lat := time.Since(inicio)
	if err != nil {
		return []ComponenteSalud{componente("postgres", "Base de datos", EstadoCaido, "La base de datos no responde")}
	}
	pc := porcentaje(float64(usadas), float64(maximo))
	c := componente("postgres", "Base de datos", EstadoOK, fmt.Sprintf("Responde en %d ms; usa %d de %d conexiones", lat.Milliseconds(), usadas, maximo))
	c.LatenciaMs = ms(lat)
	c.Metricas["conexiones"], c.Metricas["conexiones_max"], c.Metricas["conexiones_porcentaje"] = float64(usadas), float64(maximo), pc
	switch {
	case lat.Milliseconds() >= PostgresLentoMs:
		c.Estado, c.Detalle = EstadoDegradado, fmt.Sprintf("Responde lento: %d ms (el límite es %d ms)", lat.Milliseconds(), PostgresLentoMs)
	case pc >= PostgresConexionesPc:
		c.Estado, c.Detalle = EstadoDegradado, fmt.Sprintf("Usa %d de %d conexiones (%s %%)", usadas, maximo, numero(pc))
	}
	return []ComponenteSalud{c}
}

func (m *Modulo) chequeoRedis(ctx context.Context) []ComponenteSalud {
	if m.cfg.RedisURL == "" {
		return []ComponenteSalud{componente("redis", "Caché (Redis)", EstadoDesconocido, "Sin configurar (IRIS_REDIS_URL vacía)")}
	}
	lat, err := pingRedis(ctx, m.cfg.RedisURL)
	if err != nil {
		return []ComponenteSalud{componente("redis", "Caché (Redis)", EstadoCaido, "Redis no responde")}
	}
	c := componente("redis", "Caché (Redis)", EstadoOK, fmt.Sprintf("Responde en %d ms", lat.Milliseconds()))
	c.LatenciaMs = ms(lat)
	if lat.Milliseconds() >= RedisLentoMs {
		c.Estado, c.Detalle = EstadoDegradado, fmt.Sprintf("Responde lento: %d ms (el límite es %d ms)", lat.Milliseconds(), RedisLentoMs)
	}
	return []ComponenteSalud{c}
}

// Colas y eventos --------------------------------------------------------------------------------

// nombresCola: las colas de River de Iris con su nombre para el panel.
var nombresCola = map[string]string{
	"default": "Cola general", "integracion": "Cola de integraciones", "relay": "Cola de eventos", "mensajeria": "Cola de mensajería",
}

func nombreCola(c string) string {
	if n, ok := nombresCola[c]; ok {
		return n
	}
	return "Cola " + c
}

func (m *Modulo) tabla(nombre string) string {
	return pgx.Identifier{m.cfg.EsquemaRiver, nombre}.Sanitize()
}

// tablaMensajeria: la tabla de River de la mensajería (su propio schema).
func (m *Modulo) tablaMensajeria(nombre string) string {
	return pgx.Identifier{m.cfg.EsquemaRiverMensajeria, nombre}.Sanitize()
}

// conteosCola: lo que tiene cada cola en una tabla river_job (ver chequeoColas).
const conteosCola = `SELECT queue,
		count(*) FILTER (WHERE state = 'available' AND scheduled_at <= now()) AS esperando,
		min(scheduled_at) FILTER (WHERE state = 'available' AND scheduled_at <= now()) AS espera_desde,
		count(*) FILTER (WHERE state IN ('discarded', 'retryable')) AS fallidos
	FROM %s
	WHERE (state = 'available' AND scheduled_at <= now())
	   OR (state = 'discarded' AND finalized_at > now() - interval '1 hour')
	   OR (state = 'retryable' AND attempted_at > now() - interval '1 hour')
	GROUP BY queue`

func (m *Modulo) chequeoColas(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	// Las colas que River conoce (las de cada proceso, aunque estén vacías) y lo que tiene cada una:
	// esperando (disponibles ya vencidas) y fallidos en la última hora (descartados o por reintentar).
	// Las dos tablas de River: la del worker (river) y la de la mensajería (river_mensajeria). Una
	// cola con filas en las dos (la de la mensajería mientras se mueven sus trabajos, al actualizar)
	// sale una vez, con la suma.
	filas, err := m.cfg.Pool.Query(ctx, `
		WITH conteos AS (
			SELECT queue, sum(esperando) AS esperando, min(espera_desde) AS espera_desde, sum(fallidos) AS fallidos
			FROM (`+fmt.Sprintf(conteosCola, m.tabla("river_job"))+` UNION ALL `+fmt.Sprintf(conteosCola, m.tablaMensajeria("river_job"))+`) x
			GROUP BY queue),
		colas AS (
			SELECT name FROM `+m.tabla("river_queue")+` UNION SELECT name FROM `+m.tablaMensajeria("river_queue")+`)
		SELECT coalesce(q.name, c.queue), coalesce(c.esperando, 0)::bigint, c.espera_desde, coalesce(c.fallidos, 0)::bigint
		FROM colas q FULL JOIN conteos c ON c.queue = q.name
		ORDER BY 1`)
	if err != nil {
		return []ComponenteSalud{componente("colas", "Colas de trabajos", EstadoDesconocido, "No se pudieron leer las colas")}
	}
	defer filas.Close()
	lat := time.Since(inicio)
	var cs []ComponenteSalud
	for filas.Next() {
		var cola string
		var esperando, fallidos int64
		var desde *time.Time
		if err := filas.Scan(&cola, &esperando, &desde, &fallidos); err != nil {
			return []ComponenteSalud{componente("colas", "Colas de trabajos", EstadoDesconocido, "No se pudieron leer las colas")}
		}
		c := componente("cola:"+cola, nombreCola(cola), EstadoOK, "")
		c.LatenciaMs = ms(lat)
		c.Metricas["esperando"], c.Metricas["fallidos_hora"] = float64(esperando), float64(fallidos)
		var partes []string
		if esperando > 0 {
			partes = append(partes, plural(esperando, "trabajo esperando", "trabajos esperando"))
			c.Desde = desde
		}
		if fallidos > 0 {
			partes = append(partes, plural(fallidos, "fallido en la última hora", "fallidos en la última hora"))
		}
		switch {
		case fallidos >= ColaFallidosRojo || esperando >= ColaEsperaRojo:
			c.Estado = EstadoCaido
		case fallidos >= ColaFallidosAmbar || esperando >= ColaEsperaAmbar:
			c.Estado = EstadoDegradado
		}
		if len(partes) == 0 {
			c.Detalle = "Al día"
		} else {
			c.Detalle = strings.Join(partes, "; ")
		}
		cs = append(cs, c)
	}
	if filas.Err() != nil {
		return []ComponenteSalud{componente("colas", "Colas de trabajos", EstadoDesconocido, "No se pudieron leer las colas")}
	}
	if len(cs) == 0 {
		return []ComponenteSalud{componente("colas", "Colas de trabajos", EstadoDesconocido, "Ninguna cola registrada todavía (¿arrancó el worker?)")}
	}
	return cs
}

func (m *Modulo) chequeoOutbox(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	q := sistemabd.New(m.cfg.Pool)
	p, err := q.OutboxPendiente(ctx)
	if err != nil {
		return []ComponenteSalud{componente("outbox", "Eventos por publicar", EstadoDesconocido, "No se pudo leer el outbox")}
	}
	fallidos, err := q.OutboxFallidosDia(ctx)
	if err != nil {
		return []ComponenteSalud{componente("outbox", "Eventos por publicar", EstadoDesconocido, "No se pudo leer el outbox")}
	}
	c := componente("outbox", "Eventos por publicar", EstadoOK, "Al día")
	c.LatenciaMs = ms(time.Since(inicio))
	c.Metricas["pendientes"], c.Metricas["fallidos_24h"] = float64(p.Pendientes), float64(fallidos)
	if p.Pendientes > 0 {
		edad := m.cfg.Reloj().Sub(p.MasViejo)
		viejo := p.MasViejo.UTC()
		c.Desde = &viejo
		c.Metricas["mas_viejo_seg"] = float64(int64(edad.Seconds()))
		c.Detalle = fmt.Sprintf("%s; el más viejo, hace %s", plural(p.Pendientes, "evento esperando", "eventos esperando"), duracion(edad))
		switch {
		case edad >= OutboxRojo:
			c.Estado = EstadoCaido
		case edad >= OutboxAmbar:
			c.Estado = EstadoDegradado
		}
	}
	if fallidos > 0 {
		c.Detalle += "; " + plural(fallidos, "evento fallido", "eventos fallidos") + " en 24 h (se revisan a mano)"
	}
	return []ComponenteSalud{c}
}

// Servicios -------------------------------------------------------------------------------------

// Colas del worker (las demás son de otros procesos) y el trabajo que corre cada 5 s.
var colasWorker = []string{"default", "integracion", "relay"}

const kindRelay = "integracion.relay_outbox"

// Latido del worker: el relevo del outbox (integracion.relay_outbox) termina cada IRIS_RELAY_INTERVALO
// (5 s). Ámbar sin una corrida en 24 intervalos (2 min como mínimo) y rojo en 60 (5 min como mínimo).
// river_queue.updated_at (River lo anota cada 10 min) queda solo de respaldo cuando no hay ninguna
// corrida del relevo guardada: nunca da más que «con problemas».
const (
	LatidoWorkerAmbarMin = 2 * time.Minute
	LatidoWorkerRojoMin  = 5 * time.Minute
	// ColasWorkerRespaldo: con solo el reporte de las colas, hasta cuándo se cree que vive.
	ColasWorkerRespaldo = 12 * time.Minute
)

// umbralesLatido del worker según su intervalo del relevo.
func umbralesLatido(intervalo time.Duration) (ambar, rojo time.Duration) {
	return max(LatidoWorkerAmbarMin, 24*intervalo), max(LatidoWorkerRojoMin, 60*intervalo)
}

func (m *Modulo) chequeoWorker(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	var relevo, colas *time.Time
	err := m.cfg.Pool.QueryRow(ctx, `SELECT
		(SELECT max(finalized_at) FROM `+m.tabla("river_job")+` WHERE kind = $1 AND state = 'completed'),
		(SELECT max(updated_at) FROM `+m.tabla("river_queue")+` WHERE name = ANY($2::text[]))`, kindRelay, colasWorker).Scan(&relevo, &colas)
	if err != nil {
		return []ComponenteSalud{componente("worker", "Trabajos de fondo (worker)", EstadoDesconocido, "No se pudo leer el latido de River")}
	}
	c := componente("worker", "Trabajos de fondo (worker)", EstadoOK, "")
	c.LatenciaMs = ms(time.Since(inicio))
	ambar, rojo := umbralesLatido(m.cfg.RelayIntervalo)
	ahora := m.cfg.Reloj()
	switch {
	case relevo != nil:
		edad := ahora.Sub(*relevo)
		u := relevo.UTC()
		c.Desde = &u
		c.Metricas["latido_seg"] = float64(int64(edad.Seconds()))
		c.Detalle = "Último latido hace " + duracion(edad)
		switch {
		case edad >= rojo:
			c.Estado = EstadoCaido
		case edad >= ambar:
			c.Estado = EstadoDegradado
		}
	case colas != nil && ahora.Sub(*colas) < ColasWorkerRespaldo:
		// Sin corridas del relevo guardadas: solo el reporte de las colas (respaldo).
		u := colas.UTC()
		c.Desde = &u
		c.Estado = EstadoDegradado
		c.Detalle = "Sin corridas recientes del relevo de eventos; River vio sus colas hace " + duracion(ahora.Sub(*colas))
	default:
		c.Estado, c.Detalle = EstadoCaido, "Sin señales de vida (¿está encendido el worker?)"
	}
	return []ComponenteSalud{c}
}

// saludMensajeria es lo que responde GET /api/v1/salud de cmd/mensajeria.
type saludMensajeria struct {
	Estado  string `json:"estado"`
	Version string `json:"version"`
	Relevo  string `json:"relevo"`
}

// chequeoMensajeria pregunta a la mensajería por su salud y, con el teléfono encendido en alguna
// empresa, por el relevo de audio (el servicio turn solo le responde a ella por su socket).
func (m *Modulo) chequeoMensajeria(ctx context.Context) []ComponenteSalud {
	encendido, errTel := sistemabd.New(m.cfg.Pool).TelefonoEncendido(ctx)
	conTurn := errTel == nil && encendido
	if m.cfg.MensajeriaURL == "" {
		cs := []ComponenteSalud{componente("mensajeria", "Mensajería", EstadoDesconocido, "Sin configurar (IRIS_MENSAJERIA_URL vacía)")}
		if conTurn {
			cs = append(cs, componente("turn", "Relevo de audio del teléfono", EstadoDesconocido, "No se pudo preguntar: la mensajería no está configurada"))
		}
		return cs
	}
	inicio := time.Now()
	s, err := m.leerSaludMensajeria(ctx)
	lat := time.Since(inicio)
	if err != nil {
		cs := []ComponenteSalud{componente("mensajeria", "Mensajería", EstadoCaido, "La mensajería no responde")}
		if conTurn {
			cs = append(cs, componente("turn", "Relevo de audio del teléfono", EstadoDesconocido, "No se pudo preguntar: la mensajería no responde"))
		}
		return cs
	}
	c := componente("mensajeria", "Mensajería", EstadoOK, fmt.Sprintf("Responde en %d ms", lat.Milliseconds()))
	if s.Version != "" {
		c.Detalle += " (versión " + s.Version + ")"
	}
	c.LatenciaMs = ms(lat)
	cs := []ComponenteSalud{c}
	if conTurn {
		t := componente("turn", "Relevo de audio del teléfono", EstadoOK, "")
		switch s.Relevo {
		case "escuchando":
			t.Detalle = "Escuchando"
		case "sin_configurar":
			t.Estado, t.Detalle = EstadoDegradado, "El teléfono está encendido, pero al relevo le falta su configuración (Integraciones › Centralita)"
		case "apagado":
			t.Estado, t.Detalle = EstadoDegradado, "El teléfono está apagado en el servidor (IRIS_TELEFONO_APAGADO)"
		case "error":
			t.Estado, t.Detalle = EstadoCaido, "El relevo no pudo abrir su puerto o su configuración no sirve"
		case "no_responde":
			t.Estado, t.Detalle = EstadoCaido, "El relevo no responde"
		default:
			t.Estado, t.Detalle = EstadoDesconocido, "La mensajería no informó el estado del relevo"
		}
		cs = append(cs, t)
	}
	return cs
}

func (m *Modulo) leerSaludMensajeria(ctx context.Context) (saludMensajeria, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(m.cfg.MensajeriaURL, "/")+"/api/v1/salud", nil)
	if err != nil {
		return saludMensajeria{}, err
	}
	resp, err := m.cfg.HTTP.Do(req)
	if err != nil {
		return saludMensajeria{}, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode != http.StatusOK {
		return saludMensajeria{}, fmt.Errorf("respondió %d", resp.StatusCode)
	}
	var s saludMensajeria
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<10)).Decode(&s); err != nil {
		return saludMensajeria{}, err
	}
	return s, nil
}

// Procesos --------------------------------------------------------------------------------------

// tareaProgramada es un cron clave: su trabajo de River y cuánto puede pasar sin una corrida correcta.
type tareaProgramada struct {
	kind, nombre string
	ambar        time.Duration
	mensajeria   bool // solo si la mensajería está configurada (la encola su proceso)
}

var tareasProgramadas = []tareaProgramada{
	{kind: "soporte.revisar_sla", nombre: "Vencimientos del SLA", ambar: 10 * time.Minute},
	{kind: "mensajeria.mantenimiento", nombre: "Mantenimiento de la bandeja", ambar: 10 * time.Minute, mensajeria: true},
	{kind: "nucleo.idempotencia_purga", nombre: "Limpieza de claves de idempotencia", ambar: 3 * time.Hour},
	{kind: KindCalculoAlmacenamiento, nombre: "Cálculo del almacenamiento", ambar: 26 * time.Hour},
}

func (m *Modulo) chequeoCrons(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	var kinds []string
	var tareas []tareaProgramada
	for _, t := range tareasProgramadas {
		if t.mensajeria && m.cfg.MensajeriaURL == "" {
			continue
		}
		kinds, tareas = append(kinds, t.kind), append(tareas, t)
	}
	// Cada tarea corre en uno de los dos schemas de River (el mantenimiento de la bandeja, en el de la
	// mensajería); se leen los dos, y vale la corrida más reciente.
	filas, err := m.cfg.Pool.Query(ctx, `SELECT k, greatest(
			(SELECT max(finalized_at) FROM `+m.tabla("river_job")+` WHERE kind = k AND state = 'completed'),
			(SELECT max(finalized_at) FROM `+m.tablaMensajeria("river_job")+` WHERE kind = k AND state = 'completed'))
		FROM unnest($1::text[]) WITH ORDINALITY AS t(k, n) ORDER BY n`, kinds)
	if err != nil {
		return []ComponenteSalud{componente("crons", "Tareas programadas", EstadoDesconocido, "No se pudieron leer las corridas")}
	}
	ultimas, err := pgx.CollectRows(filas, func(f pgx.CollectableRow) (*time.Time, error) {
		var k string
		var t *time.Time
		err := f.Scan(&k, &t)
		return t, err
	})
	if err != nil || len(ultimas) != len(tareas) {
		return []ComponenteSalud{componente("crons", "Tareas programadas", EstadoDesconocido, "No se pudieron leer las corridas")}
	}
	lat := time.Since(inicio)
	cs := make([]ComponenteSalud, 0, len(tareas))
	for i, t := range tareas {
		c := componente("cron:"+t.kind, t.nombre, EstadoOK, "")
		c.LatenciaMs = ms(lat)
		u := ultimas[i]
		if u == nil {
			// River guarda las corridas terminadas 24 h.
			c.Estado, c.Detalle = EstadoDegradado, "Sin corridas correctas en las últimas 24 h"
			cs = append(cs, c)
			continue
		}
		edad := m.cfg.Reloj().Sub(*u)
		uu := u.UTC()
		c.Desde = &uu
		c.Metricas["ultima_seg"] = float64(int64(edad.Seconds()))
		c.Detalle = "Última corrida correcta hace " + duracion(edad)
		if edad > t.ambar {
			c.Estado = EstadoDegradado
		}
		cs = append(cs, c)
	}
	return cs
}

func (m *Modulo) chequeoRespaldos(ctx context.Context) []ComponenteSalud {
	inicio := time.Now()
	r, err := sistemabd.New(m.cfg.Pool).UltimoRespaldo(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return []ComponenteSalud{componente("respaldos", "Respaldos", EstadoCaido, "No hay respaldos registrados (irisctl backup o infra/respaldo/respaldar.sh)")}
	}
	if err != nil {
		return []ComponenteSalud{componente("respaldos", "Respaldos", EstadoDesconocido, "No se pudo leer el último respaldo")}
	}
	edad := m.cfg.Reloj().Sub(r.TerminadoEn)
	c := componente("respaldos", "Respaldos", EstadoOK, "Último respaldo hace "+duracion(edad))
	c.LatenciaMs = ms(time.Since(inicio))
	t := r.TerminadoEn.UTC()
	c.Desde = &t
	c.Metricas["ultimo_seg"] = float64(int64(edad.Seconds()))
	if r.TamanoBytes != nil {
		c.Metricas["bytes"] = float64(*r.TamanoBytes)
		c.Detalle += " (" + bytesLegibles(*r.TamanoBytes) + ")"
	}
	if !r.Cifrado {
		c.Detalle += "; sin cifrar"
	}
	switch {
	case edad >= RespaldoRojo:
		c.Estado = EstadoCaido
	case edad >= RespaldoAmbar:
		c.Estado = EstadoDegradado
	}
	return []ComponenteSalud{c}
}

// Servidor --------------------------------------------------------------------------------------

func numero(v float64) string {
	return strings.Replace(fmt.Sprintf("%.1f", v), ".", ",", 1)
}

func (m *Modulo) chequeoCPU(ctx context.Context) []ComponenteSalud {
	carga, err := m.leerCarga(ctx)
	if err != nil {
		return []ComponenteSalud{componente("cpu", "Procesador", EstadoDesconocido, "No se pudo leer la carga del servidor")}
	}
	nucleos := runtime.NumCPU()
	r := carga / float64(nucleos)
	c := componente("cpu", "Procesador", EstadoOK, fmt.Sprintf("Carga de 5 min: %s con %d núcleos (%s por núcleo)", numero(carga), nucleos, numero(r)))
	c.Metricas["carga5"], c.Metricas["nucleos"], c.Metricas["por_nucleo"] = carga, float64(nucleos), r
	switch {
	case r >= CPURojo:
		c.Estado = EstadoCaido
	case r >= CPUAmbar:
		c.Estado = EstadoDegradado
	}
	return []ComponenteSalud{c}
}

func (m *Modulo) chequeoMemoria(ctx context.Context) []ComponenteSalud {
	leido, err := m.leerMemoria(ctx)
	total, disponible := leido[0], leido[1]
	if err != nil {
		return []ComponenteSalud{componente("memoria", "Memoria", EstadoDesconocido, "No se pudo leer la memoria del servidor")}
	}
	usada := total - disponible
	pc := porcentaje(float64(usada), float64(total))
	c := componente("memoria", "Memoria", EstadoOK, fmt.Sprintf("Usa %s de %s (%s %%)", bytesLegibles(usada), bytesLegibles(total), numero(pc)))
	c.Metricas["usada_bytes"], c.Metricas["total_bytes"], c.Metricas["porcentaje"] = float64(usada), float64(total), pc
	switch {
	case pc >= MemoriaRojoPc:
		c.Estado = EstadoCaido
	case pc >= MemoriaAmbarPc:
		c.Estado = EstadoDegradado
	}
	return []ComponenteSalud{c}
}

func (m *Modulo) chequeoDisco(ctx context.Context) []ComponenteSalud {
	cs := []ComponenteSalud{m.componenteDisco(ctx, "disco", "Disco de datos", m.cfg.DiscoDatos)}
	if m.cfg.DiscoBase != "" {
		cs = append(cs, m.componenteDisco(ctx, "disco_base", "Disco de la base", m.cfg.DiscoBase))
	}
	return cs
}

// componenteDisco nunca dice la carpeta: solo cuánto se usa.
func (m *Modulo) componenteDisco(ctx context.Context, clave, nombre, ruta string) ComponenteSalud {
	d, err := m.leerDisco(ctx, ruta)
	if errors.Is(err, errColgado) || errors.Is(err, context.DeadlineExceeded) {
		return componente(clave, nombre, EstadoDesconocido, "Sin respuesta del disco")
	}
	if err != nil {
		return componente(clave, nombre, EstadoDesconocido, "No se pudo leer el disco")
	}
	c := componente(clave, nombre, EstadoOK, fmt.Sprintf("Usa %s de %s (%s %%); quedan %s", bytesLegibles(d.UsadoBytes), bytesLegibles(d.TotalBytes), numero(d.Porcentaje), bytesLegibles(d.LibreBytes)))
	c.Metricas["usado_bytes"], c.Metricas["total_bytes"], c.Metricas["libre_bytes"], c.Metricas["porcentaje"] = float64(d.UsadoBytes), float64(d.TotalBytes), float64(d.LibreBytes), d.Porcentaje
	c.Estado = estadoDisco(d.Porcentaje)
	return c
}

func estadoDisco(pc float64) string {
	switch {
	case pc >= DiscoRojoPc:
		return EstadoCaido
	case pc >= DiscoAmbarPc:
		return EstadoDegradado
	}
	return EstadoOK
}
