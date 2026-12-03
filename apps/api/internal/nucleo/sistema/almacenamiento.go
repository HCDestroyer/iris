package sistema

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	sistemabd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/sistema/bd"
)

// Uso de almacenamiento: lo mide un cálculo (botón o job diario) y lo guarda con su historial. La
// lectura (GET) devuelve el último cálculo: nunca mide en el momento.

// claveCandado es el candado de sesión (pg_advisory_lock) que deja correr un cálculo a la vez en toda
// la instalación (API y worker). Menor que 2^31 (ver CandadoTomado).
const claveCandado int64 = 0x49524953 // «IRIS»

// Partes del cálculo (en `faltaron` cuando no se midieron completas).
const (
	ParteVolumenes = "volumenes"
	ParteBase      = "base"
	ParteRedis     = "redis"
	ParteAdjuntos  = "adjuntos"
	ParteAlmacen   = "almacen"
)

// Volumen es un disco con su barra.
type Volumen struct {
	Clave  string `json:"clave" enum:"datos,base"`
	Nombre string `json:"nombre"`
	Disco
	Estado     string `json:"estado" enum:"ok,degradado,caido" doc:"80 % ámbar (degradado) y 95 % rojo (caido)"`
	Compartido bool   `json:"compartido" doc:"La base de datos vive en este mismo disco"`
}

// ArchivoMayor es el adjunto más grande de una categoría (sin la clave del almacén).
type ArchivoMayor struct {
	Bytes        int64      `json:"bytes"`
	Mime         string     `json:"mime"`
	CompletadoEn *time.Time `json:"completadoEn" nullable:"true"`
}

// CategoriaAdjuntos agrupa los adjuntos completos por entidad (orden, ticket, conversación…) y tipo.
type CategoriaAdjuntos struct {
	Entidad      string        `json:"entidad"`
	Tipo         string        `json:"tipo" enum:"foto,firma,documento"`
	Numero       int64         `json:"numero"`
	Bytes        int64         `json:"bytes"`
	Numero30Dias int64         `json:"numero30Dias" doc:"Los que se completaron en los últimos 30 días"`
	Bytes30Dias  int64         `json:"bytes30Dias" doc:"Crecimiento de los últimos 30 días"`
	MasGrande    *ArchivoMayor `json:"masGrande,omitempty" doc:"Ausente si la categoría no tiene ninguno"`
}

// RecorridoAlmacen es lo que de verdad hay en el almacén (MinIO o la carpeta local), recorrido objeto
// por objeto. Completo false: el plazo no alcanzó (lo contado es una parte).
type RecorridoAlmacen struct {
	Objetos  int64 `json:"objetos"`
	Bytes    int64 `json:"bytes"`
	Completo bool  `json:"completo"`
}

// AdjuntosAlmacenamiento: los adjuntos del cálculo.
type AdjuntosAlmacenamiento struct {
	Almacen     string              `json:"almacen" enum:"local,s3,desconocido" doc:"Dónde se guardan: carpeta local o S3 compatible (MinIO)"`
	Numero      int64               `json:"numero"`
	Bytes       int64               `json:"bytes"`
	Bytes30Dias int64               `json:"bytes30Dias"`
	Categorias  []CategoriaAdjuntos `json:"categorias"`
	Recorrido   *RecorridoAlmacen   `json:"recorrido,omitempty" doc:"Ausente si el almacén no se puede recorrer"`
}

// TamanoSchema es lo que ocupa un schema (tablas, índices y TOAST).
type TamanoSchema struct {
	Schema string `json:"schema"`
	Bytes  int64  `json:"bytes"`
}

// TablaMayor es una de las 10 tablas que más ocupan.
type TablaMayor struct {
	Schema         string `json:"schema"`
	Tabla          string `json:"tabla"`
	Bytes          int64  `json:"bytes"`
	FilasEstimadas int64  `json:"filasEstimadas"`
}

// BaseDatos del cálculo.
type BaseDatos struct {
	Bytes         int64          `json:"bytes"`
	PorSchema     []TamanoSchema `json:"porSchema"`
	TablasMayores []TablaMayor   `json:"tablasMayores"`
}

// ResultadoAlmacenamiento es lo medido. Lo que falta (null) está en `faltaron` o no aplica (Redis sin
// configurar, almacén que no se recorre).
type ResultadoAlmacenamiento struct {
	Volumenes []Volumen               `json:"volumenes"`
	Adjuntos  *AdjuntosAlmacenamiento `json:"adjuntos,omitempty" doc:"Ausente si no se pudo medir (ver faltaron)"`
	Base      *BaseDatos              `json:"base,omitempty" doc:"Ausente si no se pudo medir (ver faltaron)"`
	Redis     *MemoriaRedis           `json:"redis,omitempty" doc:"Ausente sin IRIS_REDIS_URL o si no respondió (ver faltaron)"`
}

// CalculoAlmacenamiento es una fila del historial.
type CalculoAlmacenamiento struct {
	ID            int64     `json:"id"`
	Origen        string    `json:"origen" enum:"boton,cron"`
	Estado        string    `json:"estado" enum:"completo,parcial"`
	UsuarioID     *int64    `json:"usuarioId" nullable:"true"`
	UsuarioNombre *string   `json:"usuarioNombre" nullable:"true"`
	IniciadoEn    time.Time `json:"iniciadoEn"`
	TerminadoEn   time.Time `json:"terminadoEn"`
	DuracionMs    int64     `json:"duracionMs"`
	LimiteSeg     int32     `json:"limiteSeg" doc:"15 desde el botón, 300 desde el job diario"`
	Faltaron      []string  `json:"faltaron" doc:"Partes que no alcanzaron el plazo o no se pudieron medir: volumenes, base, redis, adjuntos, almacen"`
}

// Almacenamiento es GET /sistema/almacenamiento (y la respuesta de recalcular).
type Almacenamiento struct {
	CalculoAlmacenamiento *CalculoAlmacenamiento   `json:"calculo,omitempty" doc:"El último; ausente si nunca se calculó"`
	Resultado             *ResultadoAlmacenamiento `json:"resultado,omitempty" doc:"Lo que midió el último cálculo; ausente si nunca se calculó"`
	EnCurso               bool                     `json:"enCurso" doc:"Hay un cálculo corriendo ahora (recalcular respondería 409)"`
	Historial             []CalculoAlmacenamiento  `json:"historial" doc:"Los 10 últimos, del más nuevo al más viejo"`
}

// CalculoResumen es lo que devuelve el job diario.
type CalculoResumen struct {
	ID     int64
	Estado string
}

func (m *Modulo) nuevoVerAlmacenamiento() *auditoria.Caso[struct{}, Almacenamiento] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, Almacenamiento]{
		Accion: "sistema.ver_almacenamiento", Permiso: nucleo.PermSistemaVerAlmacenamiento, SinEmpresa: true,
		AuditarExito: func(Almacenamiento) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (Almacenamiento, error) {
			return m.leer(ctx, t)
		},
	})
}

func (m *Modulo) leer(ctx context.Context, t *auditoria.Tx) (Almacenamiento, error) {
	q := sistemabd.New(t)
	a := Almacenamiento{Historial: []CalculoAlmacenamiento{}}
	u, err := q.UltimoCalculoAlmacenamiento(ctx)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return Almacenamiento{}, err
	default:
		var r ResultadoAlmacenamiento
		if err := json.Unmarshal(u.Resultado, &r); err != nil {
			return Almacenamiento{}, err
		}
		a.Resultado = &r
	}
	h, err := q.HistorialAlmacenamiento(ctx, 10)
	if err != nil {
		return Almacenamiento{}, err
	}
	for i, f := range h {
		c := CalculoAlmacenamiento{ID: f.ID, Origen: f.Origen, Estado: f.Estado, UsuarioID: f.UsuarioID, IniciadoEn: f.IniciadoEn, TerminadoEn: f.TerminadoEn,
			DuracionMs: f.TerminadoEn.Sub(f.IniciadoEn).Milliseconds(), LimiteSeg: f.LimiteSeg, Faltaron: f.Faltaron}
		if f.UsuarioID != nil {
			nombre := f.UsuarioNombre
			c.UsuarioNombre = &nombre
		}
		if c.Faltaron == nil {
			c.Faltaron = []string{}
		}
		a.Historial = append(a.Historial, c)
		if i == 0 && a.Resultado != nil {
			ultimo := c
			a.CalculoAlmacenamiento = &ultimo
		}
	}
	// El candado es de esta base (los de otra base del mismo servidor no cuentan).
	if err := t.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted
		AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
		AND classid = 0 AND objid = $1::bigint::oid AND objsubid = 1)`, claveCandado).Scan(&a.EnCurso); err != nil {
		return Almacenamiento{}, err
	}
	return a, nil
}

func (m *Modulo) nuevoRecalcular() *auditoria.Caso[struct{}, Almacenamiento] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, Almacenamiento]{
		Accion: "sistema.recalcular_almacenamiento", Permiso: nucleo.PermSistemaRecalcularAlmacenamiento, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (Almacenamiento, error) {
			actor := contexto.ActorDe(ctx)
			if actor.ID == 0 {
				return Almacenamiento{}, nucleo.Prohibido("El cálculo desde el botón lo pide una persona o un token")
			}
			id := actor.ID
			if _, err := m.calcularYGuardar(ctx, t, "boton", &id, m.cfg.PlazoBoton); err != nil {
				return Almacenamiento{}, err
			}
			return m.leer(ctx, t)
		},
	})
}

func (m *Modulo) nuevoCalcularCron() *auditoria.Caso[struct{}, CalculoResumen] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, CalculoResumen]{
		Accion: "sistema.recalcular_almacenamiento", Permiso: nucleo.PermSistemaRecalcularAlmacenamiento, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (CalculoResumen, error) {
			return m.calcularYGuardar(ctx, t, "cron", nil, m.cfg.PlazoCron)
		},
	})
}

// ErrEnCurso: ya hay un cálculo corriendo (409).
func errEnCurso() error {
	return nucleo.Conflicto("calculo_en_curso", "Ya se está calculando el almacenamiento; espera a que termine")
}

// calcularYGuardar toma el candado (409 si otro cálculo lo tiene), mide con el plazo, guarda la fila
// del historial y emite sistema.almacenamiento_calculado, todo en la transacción del caso.
func (m *Modulo) calcularYGuardar(ctx context.Context, t *auditoria.Tx, origen string, usuario *int64, plazo time.Duration) (CalculoResumen, error) {
	if m.cfg.Pool == nil {
		return CalculoResumen{}, nucleo.NoDisponible("Sin base de datos")
	}
	conn, err := m.cfg.Pool.Acquire(ctx)
	if err != nil {
		return CalculoResumen{}, err
	}
	q := sistemabd.New(conn)
	tomado, err := q.CandadoAlmacenamiento(ctx, claveCandado)
	if err != nil {
		conn.Release()
		return CalculoResumen{}, err
	}
	if !tomado {
		conn.Release()
		return CalculoResumen{}, errEnCurso()
	}
	defer func() {
		// Con un contexto propio: si ctx ya venció, el candado se suelta igual.
		sctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancelar()
		if _, err := q.SoltarCandadoAlmacenamiento(sctx, claveCandado); err != nil {
			// Sin soltar, la conexión no vuelve al pool con el candado puesto.
			_ = conn.Conn().Close(sctx)
		}
		conn.Release()
	}()

	inicio := m.ahora()
	r, faltaron := m.medir(ctx, plazo)
	fin := m.ahora()
	estado := "completo"
	if len(faltaron) > 0 {
		estado = "parcial"
	}
	crudo, err := json.Marshal(r)
	if err != nil {
		return CalculoResumen{}, err
	}
	f, err := sistemabd.New(t).InsertarCalculoAlmacenamiento(ctx, sistemabd.InsertarCalculoAlmacenamientoParams{
		Origen: origen, Estado: estado, UsuarioID: usuario, IniciadoEn: inicio, TerminadoEn: fin,
		LimiteSeg: int32(max(1, (plazo+time.Second-1)/time.Second)), Faltaron: faltaron, Resultado: crudo, //nolint:gosec // segundos: caben
	})
	if err != nil {
		return CalculoResumen{}, err
	}
	t.FijarEntidad("almacenamiento_calculo", f.ID)
	t.Anotar(map[string]any{"origen": origen, "estado": estado, "faltaron": faltaron})
	payload := map[string]any{"calculo_id": f.ID, "origen": origen, "estado": estado, "faltaron": faltaron,
		"duracion_ms": fin.Sub(inicio).Milliseconds(), "disco_porcentaje": nil, "base_bytes": nil, "adjuntos_bytes": nil}
	for _, v := range r.Volumenes {
		if v.Clave == "datos" {
			payload["disco_porcentaje"] = v.Porcentaje
		}
	}
	if r.Base != nil {
		payload["base_bytes"] = r.Base.Bytes
	}
	if r.Adjuntos != nil {
		payload["adjuntos_bytes"] = r.Adjuntos.Bytes
	}
	if err := t.Emitir("sistema.almacenamiento_calculado", payload); err != nil {
		return CalculoResumen{}, err
	}
	return CalculoResumen{ID: f.ID, Estado: estado}, nil
}

// medir corre las partes en paralelo con un solo plazo. Lo que no termina (o falla) va en faltaron.
func (m *Modulo) medir(ctx context.Context, plazo time.Duration) (ResultadoAlmacenamiento, []string) {
	ctx, cancelar := context.WithTimeout(ctx, plazo)
	defer cancelar()
	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		r        = ResultadoAlmacenamiento{Volumenes: []Volumen{}}
		faltaron []string
	)
	falto := func(parte string) {
		mu.Lock()
		faltaron = append(faltaron, parte)
		mu.Unlock()
	}
	parte := func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fn()
		}()
	}
	parte(func() {
		vs, err := m.medirVolumenes()
		mu.Lock()
		defer mu.Unlock()
		if err != nil {
			faltaron = append(faltaron, ParteVolumenes)
		}
		r.Volumenes = vs
	})
	parte(func() {
		b, err := m.medirBase(ctx)
		if err != nil {
			falto(ParteBase)
			return
		}
		mu.Lock()
		r.Base = &b
		mu.Unlock()
	})
	if m.cfg.RedisURL != "" {
		parte(func() {
			mr, err := memoriaRedis(ctx, m.cfg.RedisURL)
			if err != nil {
				falto(ParteRedis)
				return
			}
			mu.Lock()
			r.Redis = &mr
			mu.Unlock()
		})
	}
	var adj *AdjuntosAlmacenamiento
	parte(func() {
		a, err := m.medirAdjuntos(ctx)
		if err != nil {
			falto(ParteAdjuntos)
			return
		}
		mu.Lock()
		adj = &a
		mu.Unlock()
	})
	var recorrido *RecorridoAlmacen
	if rec, ok := m.cfg.Almacen.(adjuntos.Recorredor); ok {
		parte(func() {
			var n, bytes int64
			err := rec.Recorrer(ctx, func(_ string, tamano int64) { n, bytes = n+1, bytes+tamano })
			mu.Lock()
			recorrido = &RecorridoAlmacen{Objetos: n, Bytes: bytes, Completo: err == nil}
			mu.Unlock()
			if err != nil {
				falto(ParteAlmacen)
			}
		})
	}
	wg.Wait()
	if adj != nil {
		adj.Recorrido = recorrido
		r.Adjuntos = adj
	}
	if faltaron == nil {
		faltaron = []string{}
	}
	return r, ordenar(faltaron)
}

func ordenar(partes []string) []string {
	orden := []string{ParteVolumenes, ParteBase, ParteRedis, ParteAdjuntos, ParteAlmacen}
	salida := []string{}
	for _, p := range orden {
		for _, f := range partes {
			if f == p {
				salida = append(salida, p)
				break
			}
		}
	}
	return salida
}

func (m *Modulo) medirVolumenes() ([]Volumen, error) {
	vs := []Volumen{}
	d, err := disco(m.cfg.DiscoDatos)
	if err != nil {
		return vs, err
	}
	nombre := "Datos y base"
	if m.cfg.DiscoBase != "" {
		nombre = "Datos"
	}
	vs = append(vs, Volumen{Clave: "datos", Nombre: nombre, Disco: d, Estado: estadoDisco(d.Porcentaje), Compartido: m.cfg.DiscoBase == ""})
	if m.cfg.DiscoBase != "" {
		b, err := disco(m.cfg.DiscoBase)
		if err != nil {
			return vs, err
		}
		vs = append(vs, Volumen{Clave: "base", Nombre: "Base de datos", Disco: b, Estado: estadoDisco(b.Porcentaje)})
	}
	return vs, nil
}

func (m *Modulo) medirBase(ctx context.Context) (BaseDatos, error) {
	b := BaseDatos{PorSchema: []TamanoSchema{}, TablasMayores: []TablaMayor{}}
	var err error
	if b.Bytes, err = sistemabd.New(m.cfg.Pool).TamanoBase(ctx); err != nil {
		return b, err
	}
	filas, err := m.cfg.Pool.Query(ctx, `SELECT n.nspname::text, sum(pg_total_relation_size(c.oid))::bigint
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relkind IN ('r', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
		GROUP BY 1 ORDER BY 2 DESC`)
	if err != nil {
		return b, err
	}
	b.PorSchema, err = pgx.CollectRows(filas, func(f pgx.CollectableRow) (TamanoSchema, error) {
		var s TamanoSchema
		return s, f.Scan(&s.Schema, &s.Bytes)
	})
	if err != nil {
		return b, err
	}
	filas, err = m.cfg.Pool.Query(ctx, `SELECT n.nspname::text, c.relname::text, pg_total_relation_size(c.oid)::bigint, greatest(c.reltuples, 0)::bigint
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relkind IN ('r', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
		ORDER BY 3 DESC LIMIT 10`)
	if err != nil {
		return b, err
	}
	b.TablasMayores, err = pgx.CollectRows(filas, func(f pgx.CollectableRow) (TablaMayor, error) {
		var t TablaMayor
		return t, f.Scan(&t.Schema, &t.Tabla, &t.Bytes, &t.FilasEstimadas)
	})
	return b, err
}

func (m *Modulo) medirAdjuntos(ctx context.Context) (AdjuntosAlmacenamiento, error) {
	a := AdjuntosAlmacenamiento{Almacen: "desconocido", Categorias: []CategoriaAdjuntos{}}
	if m.cfg.Almacen != nil {
		a.Almacen = m.cfg.Almacen.Nombre()
	}
	q := sistemabd.New(m.cfg.Pool)
	cats, err := q.CategoriasAdjuntos(ctx, m.ahora().Add(-30*24*time.Hour))
	if err != nil {
		return a, err
	}
	mayores, err := q.MasGrandePorCategoria(ctx)
	if err != nil {
		return a, err
	}
	for _, c := range cats {
		cat := CategoriaAdjuntos{Entidad: c.Entidad, Tipo: c.Tipo, Numero: c.Numero, Bytes: c.Bytes, Numero30Dias: c.Numero30Dias, Bytes30Dias: c.Bytes30Dias}
		for _, g := range mayores {
			if g.Entidad == c.Entidad && g.Tipo == c.Tipo {
				cat.MasGrande = &ArchivoMayor{Bytes: g.Tamano, Mime: g.Mime, CompletadoEn: g.CompletadoEn}
			}
		}
		a.Numero += c.Numero
		a.Bytes += c.Bytes
		a.Bytes30Dias += c.Bytes30Dias
		a.Categorias = append(a.Categorias, cat)
	}
	return a, nil
}

// Job diario --------------------------------------------------------------------------------------

// KindCalculoAlmacenamiento es el kind del job diario.
const KindCalculoAlmacenamiento = "nucleo.almacenamiento_calcular"

// ArgsCalcularAlmacenamiento es el job diario del cálculo.
type ArgsCalcularAlmacenamiento struct{}

// Kind implementa river.JobArgs.
func (ArgsCalcularAlmacenamiento) Kind() string { return KindCalculoAlmacenamiento }

// InsertOpts: único por hora (varios workers o un reinicio no lo duplican).
func (ArgsCalcularAlmacenamiento) InsertOpts() river.InsertOpts {
	return river.InsertOpts{MaxAttempts: 3, UniqueOpts: river.UniqueOpts{ByPeriod: time.Hour}}
}

type trabajadorAlmacenamiento struct {
	river.WorkerDefaults[ArgsCalcularAlmacenamiento]
	m *Modulo
}

// Timeout: el plazo del cron más el margen para guardar.
func (w *trabajadorAlmacenamiento) Timeout(*river.Job[ArgsCalcularAlmacenamiento]) time.Duration {
	return w.m.cfg.PlazoCron + time.Minute
}

func (w *trabajadorAlmacenamiento) Work(ctx context.Context, _ *river.Job[ArgsCalcularAlmacenamiento]) error {
	ctx = nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalCron), w.m.cfg.Pool)
	_, err := w.m.CalcularDiario(ctx)
	var p *nucleo.Problema
	if errors.As(err, &p) && p.Codigo() == "calculo_en_curso" {
		// Alguien recalculó con el botón justo ahora: se vuelve a intentar en un rato.
		return river.JobSnooze(2 * time.Minute)
	}
	return err
}

// RegistrarTrabajos agrega el job del cálculo al cliente de River del worker.
func (m *Modulo) RegistrarTrabajos(workers *river.Workers) {
	river.AddWorker(workers, &trabajadorAlmacenamiento{m: m})
}

// TrabajoPeriodicoAlmacenamiento calcula una vez al día (y al arrancar el worker).
func TrabajoPeriodicoAlmacenamiento() *river.PeriodicJob {
	return river.NewPeriodicJob(river.PeriodicInterval(24*time.Hour),
		func() (river.JobArgs, *river.InsertOpts) { return ArgsCalcularAlmacenamiento{}, nil },
		&river.PeriodicJobOpts{RunOnStart: true})
}
