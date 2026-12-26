// Package sistema responde por la salud de la instalación de Iris y su uso de almacenamiento
// (modelo de Argos, salud.md v1.1.0, adaptado a Iris):
//
//   - GET /sistema/salud: chequeos en paralelo, cada uno con 1 s de límite y sin caché. Un
//     componente que falla sale «caído» o «desconocido», nunca un 500.
//   - GET /sistema/almacenamiento y POST /sistema/almacenamiento/recalcular: el cálculo pesado
//     (volúmenes, adjuntos por tipo y entidad, base de datos y Redis) lo hace un job diario de River
//     y el botón «Recalcular» (15 s; 5 min el job). Lo que no alcanza el plazo queda «parcial». Uno a
//     la vez (409) y con historial. Nada se borra.
//
// Son de la instalación: no dependen de la empresa activa. Ningún detalle lleva secretos, hosts
// internos ni rutas del servidor.
package sistema

import (
	"context"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// alcanceInstalacion: la salud y el almacenamiento son de toda la instalación. Además de su permiso,
// los ve quien opera en todas las empresas (empresas.todas) o cualquiera en una instalación sin
// empresas, como los datos legales y el correo global. El job diario (actor sistema) pasa siempre.
func alcanceInstalacion(ctx context.Context) error {
	if contexto.ActorDe(ctx).Tipo == contexto.ActorSistema {
		return nil
	}
	if e := contexto.EmpresasDe(ctx); e.Todas || e.Estado == contexto.EmpresaSinConector {
		return nil
	}
	return nucleo.Prohibido("La salud y el almacenamiento son de toda la instalación: los ve quien opera en todas las empresas")
}

// DiscoDatos: la carpeta cuyo disco es el de datos. IRIS_SISTEMA_DISCO_DATOS o, sin ella, la de los
// adjuntos locales (con S3, «/»: en un contenedor es el disco donde Docker guarda sus volúmenes).
func DiscoDatos(cfg config.Config) string {
	switch {
	case cfg.SistemaDiscoDatos != "":
		return cfg.SistemaDiscoDatos
	case cfg.AdjuntosAlmacen == "local" && cfg.AdjuntosDir != "":
		return cfg.AdjuntosDir
	}
	return "/"
}

// Estados de un componente y de la instalación.
const (
	EstadoOK          = "ok"
	EstadoDegradado   = "degradado"
	EstadoCaido       = "caido"
	EstadoDesconocido = "desconocido"
)

// Umbrales (los de Argos, salud.md v1.1.0; el disco es decisión del PM).
const (
	PostgresLentoMs      = 500
	PostgresConexionesPc = 80
	RedisLentoMs         = 200
	ColaFallidosAmbar    = 1
	ColaFallidosRojo     = 50
	ColaEsperaAmbar      = 500
	ColaEsperaRojo       = 5000
	OutboxAmbar          = time.Minute
	OutboxRojo           = 10 * time.Minute
	RespaldoAmbar        = 26 * time.Hour
	RespaldoRojo         = 72 * time.Hour
	CPUAmbar             = 1.5
	CPURojo              = 3.0
	MemoriaAmbarPc       = 90
	MemoriaRojoPc        = 97
	DiscoAmbarPc         = 80
	DiscoRojoPc          = 95
)

// Plazos.
const (
	// PlazoChequeo: lo que espera cada chequeo de la salud.
	PlazoChequeo = time.Second
	// PlazoBoton: el cálculo de almacenamiento desde el botón «Recalcular».
	PlazoBoton = 15 * time.Second
	// PlazoCron: el cálculo diario.
	PlazoCron = 5 * time.Minute
)

// Config del módulo. Lo arman la API (salud y almacenamiento) y el worker (el job diario).
type Config struct {
	// Pool: los chequeos van por conexiones propias (no por la transacción del caso de uso) y el
	// candado del cálculo de almacenamiento ocupa una conexión mientras dura.
	Pool *pgxpool.Pool
	// Version y Commit de la API (main.version, main.commit).
	Version string
	Commit  string
	// Encendido: cuándo arrancó el proceso (por defecto, al armar el módulo).
	Encendido time.Time
	// RedisURL (IRIS_REDIS_URL). Vacía: Redis sale «desconocido» (sin configurar).
	RedisURL string
	// MensajeriaURL (IRIS_MENSAJERIA_URL). Vacía: la mensajería sale «desconocido».
	MensajeriaURL string
	// HTTP para la mensajería (por defecto, uno con 1 s).
	HTTP *http.Client
	// Almacen de adjuntos: si sabe listar sus objetos (adjuntos.Recorredor), el cálculo mide lo que
	// de verdad ocupa.
	Almacen adjuntos.Almacen
	// DiscoDatos: carpeta cuyo disco es «Datos» (IRIS_SISTEMA_DISCO_DATOS; por defecto, la de los
	// adjuntos locales o «/»). DiscoBase: la del volumen de la base, si está montado aparte
	// (IRIS_SISTEMA_DISCO_BASE; vacía = la base está en el mismo disco).
	DiscoDatos string
	DiscoBase  string
	// EsquemaRiver: el schema de River del worker («river»). EsquemaRiverMensajeria: el de la
	// mensajería («river_mensajeria»), con su cola y su mantenimiento.
	EsquemaRiver           string
	EsquemaRiverMensajeria string
	// Proc: raíz de /proc (pruebas).
	Proc string
	// Reloj (pruebas).
	Reloj func() time.Time
	// Plazos (pruebas); cero = los de fábrica.
	PlazoChequeo time.Duration
	PlazoBoton   time.Duration
	PlazoCron    time.Duration
	// RelayIntervalo: cada cuánto corre el relevo del outbox en el worker (IRIS_RELAY_INTERVALO): el
	// latido del worker. Cero = 5 s.
	RelayIntervalo time.Duration
	// IPsDeInicioDeSesion: cuándo fue el último inicio de sesión correcto con la IP del cliente y el
	// último con una que no identifica a nadie, este solo si lo hicieron varios usuarios distintos
	// (identidad.Modulo.IPsDeInicioDeSesion). nil = no se informa.
	IPsDeInicioDeSesion func() (atribuible, noAtribuible time.Time)
	// LeerDisco (pruebas): por defecto, statfs.
	LeerDisco func(ruta string) (Disco, error)
}

// Modulo reúne los casos de uso.
type Modulo struct {
	cfg Config

	VerSalud          *auditoria.Caso[struct{}, Salud]
	VerAlmacenamiento *auditoria.Caso[struct{}, Almacenamiento]
	Recalcular        *auditoria.Caso[struct{}, Almacenamiento]
	calcularCron      *auditoria.Caso[struct{}, CalculoResumen]
	VerActividad      *auditoria.Caso[EntradaActividad, nucleo.Pagina[ActividadReciente]]

	// vuelo: lecturas del disco y de /proc que no han vuelto (una a la vez por clave).
	vuelo enVuelo
	// recorriendo: el recorrido del almacén de un cálculo anterior sigue sin volver (un montaje
	// colgado): el siguiente no lanza otro.
	recorriendo atomic.Bool
}

// Nuevo arma el módulo.
func Nuevo(cfg Config) *Modulo {
	if cfg.Reloj == nil {
		cfg.Reloj = time.Now
	}
	if cfg.Encendido.IsZero() {
		cfg.Encendido = cfg.Reloj()
	}
	if cfg.HTTP == nil {
		cfg.HTTP = &http.Client{Timeout: PlazoChequeo, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	if cfg.DiscoDatos == "" {
		cfg.DiscoDatos = "/"
	}
	if cfg.EsquemaRiver == "" {
		cfg.EsquemaRiver = "river"
	}
	if cfg.EsquemaRiverMensajeria == "" {
		cfg.EsquemaRiverMensajeria = "river_mensajeria"
	}
	if cfg.Proc == "" {
		cfg.Proc = "/proc"
	}
	if cfg.PlazoChequeo <= 0 {
		cfg.PlazoChequeo = PlazoChequeo
	}
	if cfg.PlazoBoton <= 0 {
		cfg.PlazoBoton = PlazoBoton
	}
	if cfg.RelayIntervalo <= 0 {
		cfg.RelayIntervalo = 5 * time.Second
	}
	if cfg.LeerDisco == nil {
		cfg.LeerDisco = disco
	}
	if cfg.PlazoCron <= 0 {
		cfg.PlazoCron = PlazoCron
	}
	m := &Modulo{cfg: cfg}
	m.VerSalud = m.nuevoVerSalud()
	m.VerAlmacenamiento = m.nuevoVerAlmacenamiento()
	m.Recalcular = m.nuevoRecalcular()
	m.calcularCron = m.nuevoCalcularCron()
	m.VerActividad = m.nuevoVerActividad()
	return m
}

func (m *Modulo) ahora() time.Time { return m.cfg.Reloj().UTC().Truncate(time.Microsecond) }

// CalcularDiario corre el cálculo del job diario (actor sistema; 5 min).
func (m *Modulo) CalcularDiario(ctx context.Context) (CalculoResumen, error) {
	return m.calcularCron.Ejecutar(ctx, struct{}{})
}
