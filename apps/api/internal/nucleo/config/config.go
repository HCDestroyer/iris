// Package config lee la configuración de los comandos desde variables de entorno IRIS_*
// (documentadas en apps/api/.env.example).
package config

import (
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Config de la API y el worker.
type Config struct {
	// IRIS_DB_URL: cadena de conexión de Postgres (obligatoria).
	DBURL string
	// IRIS_DB_MAX_CONEXIONES: máximo de conexiones a Postgres de cada proceso. 0 (vacía) = el que
	// calcula cada uno según sus trabajos (nucleo.AbrirPool).
	DBMaxConexiones int
	// IRIS_PUERTO (o PORT): puerto HTTP. 3500 por defecto.
	Puerto int
	// IRIS_LOG_NIVEL: debug, info, warn, error.
	LogNivel slog.Level
	// IRIS_COOKIE_SEGURA: Secure en las cookies (true por defecto).
	CookieSegura bool
	// IRIS_DURACION_SESION: vida de una sesión (12h).
	DuracionSesion time.Duration
	// IRIS_CLAVE_CIFRADO: 32 bytes en base64 para cifrar secretos (TOTP, conectores, buzones).
	// Sin ella, no hay MFA ni conectores.
	ClaveCifrado string
	// IRIS_CLAVE_CIFRADO_ANTERIOR: la clave que se está rotando (solo para descifrar). Se pone
	// mientras dura la rotación (`iris clave rotar`) y se quita al terminar.
	ClaveCifradoAnterior string
	// IRIS_RELAY_INTERVALO: cada cuánto corre el relay del outbox aunque no haya NOTIFY (5s).
	RelayIntervalo time.Duration
	// IRIS_IDEMPOTENCIA_RECLAMO: tras cuánto una Idempotency-Key que quedó en proceso (el
	// proceso cayó) se puede retomar (2m).
	IdempotenciaReclamo time.Duration
	// IRIS_BASE_URL: origen público de Iris (el del panel, que hace de proxy de /api). Con él
	// se arman la URL del webhook que se entrega a Argos y los enlaces de conexión.
	BaseURL string
	// IRIS_PROXIES_CONFIABLES: redes (CIDR o IP, separadas por coma) de los proxies cuyo
	// X-Forwarded-For se cree. Vacía = no se confía en ninguno (se usa la IP de la conexión).
	ProxiesConfiables []netip.Prefix
	// IRIS_RED_COMPOSE: la subred de los servicios de la instalación (CIDR). Una IP de cliente que cae
	// ahí es la del gateway (proxy del host no confiable): no identifica a nadie y los límites por IP
	// no la cuentan. Vacía = sin esa regla.
	RedCompose []netip.Prefix
	// IRIS_ARGOS_REDES_PERMITIDAS: redes internas (CIDR o IP, separadas por coma) a las que el
	// conector sí puede llamar. Vacía = Argos debe estar en una IP pública: loopback, privadas,
	// enlace local, CGNAT y demás reservadas se bloquean al conectar (protección SSRF). Solo
	// para desarrollo y laboratorio.
	ArgosRedesPermitidas []netip.Prefix
	// IRIS_ARGOS_TIMEOUT: tiempo máximo de cada llamada a Argos (5s).
	ArgosTimeout time.Duration
	// IRIS_HORUS_REDES_PERMITIDAS: como IRIS_ARGOS_REDES_PERMITIDAS, para el conector Horus.
	HorusRedesPermitidas []netip.Prefix
	// IRIS_HORUS_TIMEOUT: tiempo máximo de cada llamada a Horus (5s).
	HorusTimeout time.Duration
	// IRIS_ARGOS_ORIGENES / IRIS_HORUS_ORIGENES: orígenes (https://host[:puerto], separados por coma)
	// de los que Iris acepta un enlace de conexión. Iris entrega un token al canjear: sin esta lista
	// un enlace de phishing se llevaría uno. Obligatoria (también en desarrollo): vacía, solo vale el
	// origen del conector activo.
	ArgosOrigenes []string
	HorusOrigenes []string
	// IRIS_DURACION_SESION_PORTAL: vida de una sesión del portal de soporte (2h).
	DuracionSesionPortal time.Duration
	// Autologin desde Argos: IRIS_DURACION_SESION_SSO (vida de una sesión abierta por el
	// autologin, 8h), IRIS_SSO_TOPE_EMISION (tickets por conector y minuto, 120) e
	// IRIS_SSO_ALERTA_EXTERNOS / IRIS_SSO_VENTANA_ALERTA (alerta si un conector pide tickets para más
	// de N id_externo distintos en la ventana; 20 en 10m).
	DuracionSesionSSO time.Duration
	SSOTopeEmision    int
	SSOAlertaExternos int
	SSOVentanaAlerta  time.Duration
	// Límites del inicio de sesión (identidad/limites_acceso.go): IRIS_LOGIN_MAX_FALLOS_IP (fallos
	// desde una IP de cliente, con cualquier correo, que la bloquean 15 min; 100) e
	// IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA (fallos de un correo desde una IP que no identifica a
	// nadie: la red del compose o un proxy confiable; 50). Cero = el valor de fábrica.
	LoginMaxFallosIP               int
	LoginMaxFallosCorreoCompartida int
	// IRIS_WEBHOOK_VENTANA: desfase máximo aceptado en X-Webhook-Timestamp (5m).
	WebhookVentana time.Duration
	// IRIS_CONECTORES_PERMITIR_HTTP: acepta conectores con base_url http:// (solo desarrollo;
	// false por defecto: el token viaja en Authorization y exige https).
	ConectoresPermitirHTTP bool
	// Adjuntos (internal/nucleo/adjuntos).
	//  IRIS_ADJUNTOS_ALMACEN: local | s3 (por defecto s3 si hay IRIS_S3_ENDPOINT, si no local).
	//  IRIS_ADJUNTOS_DIR: directorio del almacenamiento local (./datos/adjuntos).
	//  IRIS_ADJUNTOS_TAMANO_MAX: bytes por adjunto (26214400 = 25 MiB).
	//  IRIS_ADJUNTOS_MIME: tipos permitidos, separados por coma (vacía = los de adjuntos.MIMEPorDefecto).
	AdjuntosAlmacen   string
	AdjuntosDir       string
	AdjuntosTamanoMax int64
	AdjuntosMIME      []string
	//  IRIS_ADJUNTOS_MAX_EN_CURSO_USUARIO (50), IRIS_ADJUNTOS_MAX_BYTES_USUARIO (524288000),
	//  IRIS_ADJUNTOS_MAX_EN_CURSO_ENTIDAD (30): cuotas de subidas sin terminar (429).
	//  IRIS_ADJUNTOS_ABANDONO (48h): sin actividad por más de esto, la subida se rechaza.
	AdjuntosMaxEnCursoUsuario int
	AdjuntosMaxBytesUsuario   int64
	AdjuntosMaxEnCursoEntidad int
	AdjuntosAbandono          time.Duration
	// IRIS_ACCESOS_RETENCION_DIAS: días que se guarda el historial de accesos (nucleo.accesos;
	// 180 por defecto, mínimo 7). La purga la hace el worker cada hora.
	AccesosRetencion time.Duration
	// IRIS_S3_*: almacenamiento S3 compatible (MinIO en dev), el mismo del docker-compose.
	S3Endpoint, S3Region, S3Bucket, S3AccessKey, S3SecretKey string
	S3EstiloRuta                                             bool
	// Version de la compilación (-ldflags "-X main.version=…").
	Version string
	// Salud del sistema (internal/nucleo/sistema):
	//  IRIS_REDIS_URL: Redis (solo caché); la salud le hace PING y el cálculo lee su memoria.
	//  IRIS_SISTEMA_DISCO_DATOS: carpeta cuyo disco es el de datos (vacía: la de los adjuntos
	//  locales o «/»). IRIS_SISTEMA_DISCO_BASE: la del volumen de la base si está montado aparte
	//  (vacía: la base comparte el disco de datos). Nunca se muestran en el panel.
	RedisURL          string
	SistemaDiscoDatos string
	SistemaDiscoBase  string
}

// PuertoDesdeEntorno lee IRIS_PUERTO (o PORT); 3500 si no hay ninguna. Lo usan Cargar y
// `iris salud`, que no necesita el resto de la configuración.
func PuertoDesdeEntorno() (int, error) {
	puerto := os.Getenv("IRIS_PUERTO")
	if puerto == "" {
		puerto = os.Getenv("PORT")
	}
	if puerto == "" {
		return 3500, nil
	}
	n, err := strconv.Atoi(puerto)
	if err != nil || n <= 0 || n > 65535 {
		return 0, fmt.Errorf("IRIS_PUERTO inválido: %s", puerto)
	}
	return n, nil
}

// Cargar lee el entorno.
func Cargar() (Config, error) {
	c := Config{
		DBURL:          os.Getenv("IRIS_DB_URL"),
		Puerto:         3500,
		LogNivel:       slog.LevelInfo,
		CookieSegura:   true,
		DuracionSesion: 12 * time.Hour,
		ClaveCifrado:   os.Getenv("IRIS_CLAVE_CIFRADO"),

		ClaveCifradoAnterior: os.Getenv("IRIS_CLAVE_CIFRADO_ANTERIOR"),
		RelayIntervalo:       5 * time.Second,

		IdempotenciaReclamo: 2 * time.Minute,
		ArgosTimeout:        5 * time.Second,
		HorusTimeout:        5 * time.Second,

		DuracionSesionPortal: 2 * time.Hour,
		DuracionSesionSSO:    8 * time.Hour,
		SSOTopeEmision:       120,
		SSOAlertaExternos:    20,
		SSOVentanaAlerta:     10 * time.Minute,
		WebhookVentana:       5 * time.Minute,

		AdjuntosDir:       "./datos/adjuntos",
		AdjuntosTamanoMax: 25 << 20,
		S3Endpoint:        os.Getenv("IRIS_S3_ENDPOINT"),
		S3Region:          os.Getenv("IRIS_S3_REGION"),
		S3Bucket:          os.Getenv("IRIS_S3_BUCKET"),
		S3AccessKey:       os.Getenv("IRIS_S3_ACCESS_KEY"),
		S3SecretKey:       os.Getenv("IRIS_S3_SECRET_KEY"),
		S3EstiloRuta:      true,

		RedisURL:          strings.TrimSpace(os.Getenv("IRIS_REDIS_URL")),
		SistemaDiscoDatos: strings.TrimSpace(os.Getenv("IRIS_SISTEMA_DISCO_DATOS")),
		SistemaDiscoBase:  strings.TrimSpace(os.Getenv("IRIS_SISTEMA_DISCO_BASE")),
	}
	var errs []string
	if c.DBURL == "" {
		errs = append(errs, "IRIS_DB_URL es obligatoria")
	}
	if n, err := PuertoDesdeEntorno(); err != nil {
		errs = append(errs, err.Error())
	} else {
		c.Puerto = n
	}
	if c.ClaveCifradoAnterior != "" && c.ClaveCifrado == "" {
		errs = append(errs, "IRIS_CLAVE_CIFRADO_ANTERIOR sin IRIS_CLAVE_CIFRADO")
	}
	if v := os.Getenv("IRIS_LOG_NIVEL"); v != "" {
		if err := c.LogNivel.UnmarshalText([]byte(v)); err != nil {
			errs = append(errs, "IRIS_LOG_NIVEL inválido: "+v)
		}
	}
	if v := os.Getenv("IRIS_COOKIE_SEGURA"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_COOKIE_SEGURA inválido: "+v)
		}
		c.CookieSegura = b
	}
	if v := os.Getenv("IRIS_CONECTORES_PERMITIR_HTTP"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_CONECTORES_PERMITIR_HTTP inválido: "+v)
		}
		c.ConectoresPermitirHTTP = b
	}
	if v := strings.TrimRight(os.Getenv("IRIS_BASE_URL"), "/"); v != "" {
		u, err := url.Parse(v)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			errs = append(errs, "IRIS_BASE_URL inválido: "+v)
		}
		c.BaseURL = v
	}
	redes, err := ParsearRedes(os.Getenv("IRIS_PROXIES_CONFIABLES"))
	if err != nil {
		errs = append(errs, "IRIS_PROXIES_CONFIABLES inválido: "+err.Error())
	}
	c.ProxiesConfiables = redes
	compose, err := ParsearRedes(os.Getenv("IRIS_RED_COMPOSE"))
	if err != nil {
		errs = append(errs, "IRIS_RED_COMPOSE inválido: "+err.Error())
	}
	c.RedCompose = compose
	permitidas, err := ParsearRedes(os.Getenv("IRIS_ARGOS_REDES_PERMITIDAS"))
	if err != nil {
		errs = append(errs, "IRIS_ARGOS_REDES_PERMITIDAS inválido: "+err.Error())
	}
	c.ArgosRedesPermitidas = permitidas
	horus, err := ParsearRedes(os.Getenv("IRIS_HORUS_REDES_PERMITIDAS"))
	if err != nil {
		errs = append(errs, "IRIS_HORUS_REDES_PERMITIDAS inválido: "+err.Error())
	}
	c.HorusRedesPermitidas = horus
	for nombre, destino := range map[string]*[]string{"IRIS_ARGOS_ORIGENES": &c.ArgosOrigenes, "IRIS_HORUS_ORIGENES": &c.HorusOrigenes} {
		origenes, err := ParsearOrigenes(os.Getenv(nombre))
		if err != nil {
			errs = append(errs, nombre+" inválido: "+err.Error())
		}
		*destino = origenes
	}
	for nombre, destino := range map[string]*time.Duration{
		"IRIS_DURACION_SESION": &c.DuracionSesion, "IRIS_RELAY_INTERVALO": &c.RelayIntervalo,
		"IRIS_IDEMPOTENCIA_RECLAMO": &c.IdempotenciaReclamo,
		"IRIS_ARGOS_TIMEOUT":        &c.ArgosTimeout, "IRIS_WEBHOOK_VENTANA": &c.WebhookVentana,
		"IRIS_HORUS_TIMEOUT": &c.HorusTimeout, "IRIS_DURACION_SESION_PORTAL": &c.DuracionSesionPortal,
		"IRIS_DURACION_SESION_SSO": &c.DuracionSesionSSO, "IRIS_SSO_VENTANA_ALERTA": &c.SSOVentanaAlerta,
	} {
		if v := os.Getenv(nombre); v != "" {
			d, err := time.ParseDuration(v)
			if err != nil || d <= 0 {
				errs = append(errs, nombre+" inválido: "+v)
			}
			*destino = d
		}
	}
	for nombre, destino := range map[string]*int{"IRIS_SSO_TOPE_EMISION": &c.SSOTopeEmision, "IRIS_SSO_ALERTA_EXTERNOS": &c.SSOAlertaExternos,
		"IRIS_DB_MAX_CONEXIONES": &c.DBMaxConexiones, "IRIS_LOGIN_MAX_FALLOS_IP": &c.LoginMaxFallosIP, "IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA": &c.LoginMaxFallosCorreoCompartida} {
		if v := os.Getenv(nombre); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n <= 0 {
				errs = append(errs, nombre+" inválido: "+v)
			}
			*destino = n
		}
	}
	errs = append(errs, c.cargarAdjuntos()...)
	if len(errs) > 0 {
		return c, fmt.Errorf("configuración: %s", strings.Join(errs, "; "))
	}
	return c, nil
}

func (c *Config) cargarAdjuntos() []string {
	var errs []string
	c.AdjuntosAlmacen = strings.ToLower(strings.TrimSpace(os.Getenv("IRIS_ADJUNTOS_ALMACEN")))
	if c.AdjuntosAlmacen == "" {
		c.AdjuntosAlmacen = "local"
		if c.S3Endpoint != "" {
			c.AdjuntosAlmacen = "s3"
		}
	}
	if c.AdjuntosAlmacen != "local" && c.AdjuntosAlmacen != "s3" {
		errs = append(errs, "IRIS_ADJUNTOS_ALMACEN inválido: "+c.AdjuntosAlmacen+" (local o s3)")
	}
	if v := os.Getenv("IRIS_ADJUNTOS_DIR"); v != "" {
		c.AdjuntosDir = v
	}
	if v := os.Getenv("IRIS_ADJUNTOS_TAMANO_MAX"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n <= 0 {
			errs = append(errs, "IRIS_ADJUNTOS_TAMANO_MAX inválido: "+v)
		}
		c.AdjuntosTamanoMax = n
	}
	for _, m := range strings.Split(os.Getenv("IRIS_ADJUNTOS_MIME"), ",") {
		if m = strings.ToLower(strings.TrimSpace(m)); m != "" {
			if !strings.Contains(m, "/") || m == "text/html" {
				errs = append(errs, "IRIS_ADJUNTOS_MIME: tipo inválido o no permitido: "+m)
			}
			c.AdjuntosMIME = append(c.AdjuntosMIME, m)
		}
	}
	c.AdjuntosMaxEnCursoUsuario, c.AdjuntosMaxBytesUsuario, c.AdjuntosMaxEnCursoEntidad = 50, 500<<20, 30
	c.AdjuntosAbandono = 48 * time.Hour
	for nombre, destino := range map[string]*int64{"IRIS_ADJUNTOS_MAX_BYTES_USUARIO": &c.AdjuntosMaxBytesUsuario} {
		if v := os.Getenv(nombre); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				errs = append(errs, nombre+" inválido: "+v)
			}
			*destino = n
		}
	}
	for nombre, destino := range map[string]*int{
		"IRIS_ADJUNTOS_MAX_EN_CURSO_USUARIO": &c.AdjuntosMaxEnCursoUsuario, "IRIS_ADJUNTOS_MAX_EN_CURSO_ENTIDAD": &c.AdjuntosMaxEnCursoEntidad,
	} {
		if v := os.Getenv(nombre); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n <= 0 {
				errs = append(errs, nombre+" inválido: "+v)
			}
			*destino = n
		}
	}
	if v := os.Getenv("IRIS_ADJUNTOS_ABANDONO"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			errs = append(errs, "IRIS_ADJUNTOS_ABANDONO inválido: "+v)
		}
		c.AdjuntosAbandono = d
	}
	c.AccesosRetencion = 180 * 24 * time.Hour
	if v := os.Getenv("IRIS_ACCESOS_RETENCION_DIAS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 7 {
			errs = append(errs, "IRIS_ACCESOS_RETENCION_DIAS inválido (entero ≥ 7): "+v)
		}
		c.AccesosRetencion = time.Duration(n) * 24 * time.Hour
	}
	if v := os.Getenv("IRIS_S3_PATH_STYLE"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, "IRIS_S3_PATH_STYLE inválido: "+v)
		}
		c.S3EstiloRuta = b
	}
	return errs
}

// ParsearRedes lee una lista de CIDR o IP separadas por coma (una IP sola es /32 o /128).
func ParsearRedes(v string) ([]netip.Prefix, error) {
	var redes []netip.Prefix
	for _, parte := range strings.Split(v, ",") {
		parte = strings.TrimSpace(parte)
		if parte == "" {
			continue
		}
		if strings.Contains(parte, "/") {
			p, err := netip.ParsePrefix(parte)
			if err != nil {
				return nil, fmt.Errorf("%q no es un CIDR", parte)
			}
			redes = append(redes, p.Masked())
			continue
		}
		ip, err := netip.ParseAddr(parte)
		if err != nil {
			return nil, fmt.Errorf("%q no es una IP ni un CIDR", parte)
		}
		ip = ip.Unmap()
		redes = append(redes, netip.PrefixFrom(ip, ip.BitLen()))
	}
	return redes, nil
}

// ParsearOrigenes lee una lista de orígenes separados por coma (https://host[:puerto]) y los
// normaliza (nucleo.NormalizarOrigen). Una ruta, consulta o credenciales son un error.
func ParsearOrigenes(v string) ([]string, error) {
	var salida []string
	for _, parte := range strings.Split(v, ",") {
		parte = strings.TrimSpace(parte)
		if parte == "" {
			continue
		}
		o, err := nucleo.NormalizarOrigen(parte)
		if err != nil {
			return nil, fmt.Errorf("%q no es un origen https://host[:puerto]", parte)
		}
		if u, _ := url.Parse(parte); u != nil && (strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "") {
			return nil, fmt.Errorf("%q lleva ruta o consulta: solo esquema, host y puerto", parte)
		}
		salida = append(salida, o)
	}
	return salida, nil
}

// Logger arma el slog JSON del proceso.
func (c Config) Logger() *slog.Logger {
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: c.LogNivel}))
}

// IPsSinLimite: las IP que no identifican a un cliente en los límites por IP (la red del compose y los
// proxies confiables; nucleo.LimiteIP.Excluidas).
func (c Config) IPsSinLimite() []netip.Prefix {
	return append(append([]netip.Prefix{}, c.RedCompose...), c.ProxiesConfiables...)
}
