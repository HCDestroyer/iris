// Package apariencia guarda la apariencia de la instalación: el color principal (uno de 7 temas
// con contraste verificado; sin color libre), el modo predeterminado (sistema, claro u oscuro), el
// nombre de la marca, el eslogan y el logo y el fondo del inicio de sesión. Una sola configuración
// para toda la instalación; el modo es por usuario: lo que cada quien elija en su cuenta o en su
// navegador manda sobre el predeterminado.
//
// El panel lee la parte pública sin sesión (también en el inicio de sesión) y sobrescribe con ella
// los tokens --iris-* del color principal; si la API no responde, queda el índigo de fábrica.
package apariencia

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/sync/singleflight"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
	aparienciabd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/apariencia/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Valores de fábrica.
const (
	MarcaFabrica = "Iris"
	ModoFabrica  = "sistema"
	// MaxMarca y MaxEslogan en caracteres.
	MaxMarca   = 60
	MaxEslogan = 120
	// RutaArchivos: prefijo público de los archivos (GET …/{nombre}).
	RutaArchivos = "/api/v1/apariencia/archivos/"
	// VigenciaCache: cuánto guarda el proceso la fila (la lectura es anónima y la pide cada
	// arranque del panel). Un cambio la renueva en este proceso; en otras réplicas vence sola.
	VigenciaCache = 30 * time.Second
)

// Config del módulo.
type Config struct {
	// Almacen de adjuntos (local o S3) donde viven el logo y el fondo. Sin él, subir responde 503.
	Almacen adjuntos.Almacen
	// Reloj (pruebas).
	Reloj func() time.Time
	// DespuesDeLeerFila corre dentro de la lectura compartida, justo después de leer la fila
	// (pruebas: deja una lectura «en vuelo» mientras otra petición cambia la apariencia).
	DespuesDeLeerFila func()
}

// Modulo reúne los casos de uso de la apariencia.
type Modulo struct {
	cfg Config

	Ver         *auditoria.Caso[struct{}, Apariencia]
	Guardar     *auditoria.Caso[CuerpoGuardarApariencia, Apariencia]
	SubirLogo   *auditoria.Caso[EntradaSubirApariencia, Apariencia]
	SubirFondo  *auditoria.Caso[EntradaSubirApariencia, Apariencia]
	QuitarLogo  *auditoria.Caso[CuerpoVersionApariencia, Apariencia]
	QuitarFondo *auditoria.Caso[CuerpoVersionApariencia, Apariencia]
	Restablecer *auditoria.Caso[CuerpoVersionApariencia, Apariencia]
	leerFila    *auditoria.Caso[struct{}, aparienciabd.NucleoApariencium]

	cache    cacheFila
	unaVez   singleflight.Group
	lecturas atomic.Int64
}

// cacheFila guarda la última fila leída. `generacion` sube con cada cambio: una lectura que empezó
// antes no deja en la caché el dato viejo.
type cacheFila struct {
	mu         sync.Mutex
	fila       aparienciabd.NucleoApariencium
	hasta      time.Time
	generacion uint64
}

// Nuevo arma el módulo.
func Nuevo(cfg Config) *Modulo {
	if cfg.Reloj == nil {
		cfg.Reloj = time.Now
	}
	m := &Modulo{cfg: cfg}
	m.Ver = m.nuevoVer()
	m.Guardar = m.nuevoGuardar()
	m.SubirLogo = m.nuevoSubir("apariencia.subir_logo", nucleo.PermAparienciaSubirLogo, UsoLogo)
	m.SubirFondo = m.nuevoSubir("apariencia.subir_fondo", nucleo.PermAparienciaSubirFondo, UsoFondo)
	m.QuitarLogo = m.nuevoQuitar("apariencia.quitar_logo", nucleo.PermAparienciaQuitarLogo, UsoLogo)
	m.QuitarFondo = m.nuevoQuitar("apariencia.quitar_fondo", nucleo.PermAparienciaQuitarFondo, UsoFondo)
	m.Restablecer = m.nuevoRestablecer()
	m.leerFila = auditoria.Nuevo(auditoria.Caso[struct{}, aparienciabd.NucleoApariencium]{
		// Lectura pública y repetida (cada arranque del panel): no deja fila de auditoría.
		Accion: "apariencia.ver_publica", Acceso: auditoria.Publico, AuditarExito: func(aparienciabd.NucleoApariencium) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (aparienciabd.NucleoApariencium, error) {
			m.lecturas.Add(1)
			return aparienciabd.New(t).Apariencia(ctx)
		},
	})
	return m
}

func (m *Modulo) ahora() time.Time { return m.cfg.Reloj().UTC().Truncate(time.Microsecond) }

// LecturasEnBase cuenta las veces que la lectura pública consultó la base (pruebas).
func (m *Modulo) LecturasEnBase() int64 { return m.lecturas.Load() }

// fila devuelve la fila desde la caché del proceso y solo va a la base cuando venció.
func (m *Modulo) fila(ctx context.Context) (aparienciabd.NucleoApariencium, error) {
	ahora := m.cfg.Reloj()
	m.cache.mu.Lock()
	if ahora.Before(m.cache.hasta) {
		f := m.cache.fila
		m.cache.mu.Unlock()
		return f, nil
	}
	generacion := m.cache.generacion
	m.cache.mu.Unlock()
	// Muchas lecturas a la vez con la caché vencida van a la base una sola vez, pero solo las de la
	// misma generación: una lectura que empieza después de un cambio (ya confirmado: la generación
	// sube tras el COMMIT) no se une a una que empezó antes y traería la fila vieja.
	v, err, _ := m.unaVez.Do("fila-"+strconv.FormatUint(generacion, 10), func() (any, error) {
		f, err := m.leerFila.Ejecutar(context.WithoutCancel(ctx), struct{}{})
		if err == nil && m.cfg.DespuesDeLeerFila != nil {
			m.cfg.DespuesDeLeerFila()
		}
		return f, err
	})
	if err != nil {
		return aparienciabd.NucleoApariencium{}, err
	}
	f, _ := v.(aparienciabd.NucleoApariencium)
	m.cache.mu.Lock()
	if m.cache.generacion == generacion {
		m.cache.fila, m.cache.hasta = f, ahora.Add(VigenciaCache)
	}
	m.cache.mu.Unlock()
	return f, nil
}

func (m *Modulo) invalidarCache() {
	m.cache.mu.Lock()
	m.cache.generacion++
	m.cache.hasta = time.Time{}
	m.cache.mu.Unlock()
}

// --- Tipos ---------------------------------------------------------------------------------------

// ArchivoApariencia es el logo o el fondo guardado.
type ArchivoApariencia struct {
	Nombre string `json:"nombre" doc:"<uso>-<16 hex del sha256>-<8 hex al azar>.<ext>: único por subida (se sirve inmutable)"`
	URL    string `json:"url" doc:"Ruta pública del archivo (GET, sin sesión)"`
	Mime   string `json:"mime" enum:"image/png,image/jpeg,image/webp,image/svg+xml" doc:"Decidido por la firma del contenido"`
	Tamano int64  `json:"tamano" doc:"Bytes (del SVG ya saneado)"`
	Sha256 string `json:"sha256"`
}

// PaletaApariencia: el tema elegido con sus colores en claro y en oscuro.
type PaletaApariencia struct {
	Color       string `json:"color" enum:"indigo,azul,violeta,esmeralda,naranja,rosa,pizarra"`
	Claro       string `json:"claro" pattern:"^#[0-9a-f]{6}$"`
	ClaroHover  string `json:"claroHover" pattern:"^#[0-9a-f]{6}$"`
	Oscuro      string `json:"oscuro" pattern:"^#[0-9a-f]{6}$"`
	OscuroHover string `json:"oscuroHover" pattern:"^#[0-9a-f]{6}$"`
}

// AparienciaPublica es lo que lee el panel sin sesión: al arrancar y en el inicio de sesión.
type AparienciaPublica struct {
	Paleta             PaletaApariencia `json:"paleta"`
	ModoPredeterminado string           `json:"modoPredeterminado" enum:"sistema,claro,oscuro" doc:"El inicial: lo que el usuario elija en su cuenta o en su navegador manda"`
	Marca              string           `json:"marca"`
	Eslogan            string           `json:"eslogan"`
	LogoLogin          *string          `json:"logoLogin" nullable:"true" doc:"Ruta del logo del inicio de sesión (null: el de Iris)"`
	FondoLogin         *string          `json:"fondoLogin" nullable:"true" doc:"Ruta del fondo del inicio de sesión (null: sin fondo)"`
	Version            int32            `json:"version"`
}

// LimitesApariencia de los campos y los archivos (los mismos que valida la API).
type LimitesApariencia struct {
	Marca      int   `json:"marca"`
	Eslogan    int   `json:"eslogan"`
	LogoBytes  int64 `json:"logoBytes"`
	FondoBytes int64 `json:"fondoBytes"`
}

// Apariencia es lo que ve y edita el panel.
type Apariencia struct {
	Tema               string             `json:"tema" enum:"indigo,azul,violeta,esmeralda,naranja,rosa,pizarra"`
	ModoPredeterminado string             `json:"modoPredeterminado" enum:"sistema,claro,oscuro"`
	Marca              string             `json:"marca"`
	Eslogan            string             `json:"eslogan"`
	LogoLogin          *ArchivoApariencia `json:"logoLogin,omitempty" doc:"Ausente: sin logo (el de Iris)"`
	FondoLogin         *ArchivoApariencia `json:"fondoLogin,omitempty" doc:"Ausente: sin fondo"`
	Fabrica            bool               `json:"fabrica" doc:"Todo está como viene de fábrica"`
	Version            int32              `json:"version"`
	ActualizadoEn      time.Time          `json:"actualizadoEn"`
	Temas              []TemaApariencia   `json:"temas" doc:"Catálogo de temas, en el orden en que se muestran (el primero es el de fábrica)"`
	Limites            LimitesApariencia  `json:"limites"`
}

// CuerpoGuardarApariencia es PUT /apariencia.
type CuerpoGuardarApariencia struct {
	Version            int32  `json:"version" minimum:"1" doc:"La que leíste: distinta, 409"`
	Tema               string `json:"tema" enum:"indigo,azul,violeta,esmeralda,naranja,rosa,pizarra"`
	ModoPredeterminado string `json:"modoPredeterminado" enum:"sistema,claro,oscuro"`
	Marca              string `json:"marca" minLength:"1" maxLength:"240" doc:"De 1 a 60 caracteres, en una línea"`
	Eslogan            string `json:"eslogan" maxLength:"480" doc:"Hasta 120 caracteres, en una línea (vacío: sin eslogan)"`
}

// CuerpoVersionApariencia es el cuerpo de quitar y restablecer.
type CuerpoVersionApariencia struct {
	Version int32 `json:"version" minimum:"1" doc:"La que leíste: distinta, 409"`
}

// EntradaSubirApariencia es un archivo recibido. El contenido no va a la auditoría (solo su tipo, tamaño y huella).
type EntradaSubirApariencia struct {
	Tamano    int64  `json:"tamano"`
	Contenido []byte `json:"-"`
}

// --- Estado -------------------------------------------------------------------------------------

type archivoFila struct {
	Nombre, Mime, Sha256 string
	Tamano               int64
}

type estado struct {
	Tema, Modo, Marca, Eslogan string
	Logo, Fondo                *archivoFila
}

func fabrica() estado {
	return estado{Tema: TemaFabrica, Modo: ModoFabrica, Marca: MarcaFabrica}
}

func archivoDe(nombre, mime, sha *string, tamano *int64) *archivoFila {
	if nombre == nil || mime == nil || sha == nil || tamano == nil {
		return nil
	}
	return &archivoFila{Nombre: *nombre, Mime: *mime, Sha256: *sha, Tamano: *tamano}
}

func estadoDe(f aparienciabd.NucleoApariencium) estado {
	return estado{Tema: f.Tema, Modo: f.ModoPredeterminado, Marca: f.Marca, Eslogan: f.Eslogan,
		Logo: archivoDe(f.LogoNombre, f.LogoMime, f.LogoSha256, f.LogoTamano), Fondo: archivoDe(f.FondoNombre, f.FondoMime, f.FondoSha256, f.FondoTamano)}
}

func (e estado) archivo(uso Uso) *archivoFila {
	if uso.Codigo == UsoLogo.Codigo {
		return e.Logo
	}
	return e.Fondo
}

func igualArchivo(a, b *archivoFila) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func (e estado) igual(o estado) bool {
	return e.Tema == o.Tema && e.Modo == o.Modo && e.Marca == o.Marca && e.Eslogan == o.Eslogan &&
		igualArchivo(e.Logo, o.Logo) && igualArchivo(e.Fondo, o.Fondo)
}

// auditable: lo que se compara campo por campo (los archivos por su nombre, que lleva la huella).
func (e estado) auditable() map[string]any {
	nombre := func(a *archivoFila) any {
		if a == nil {
			return nil
		}
		return a.Nombre
	}
	return map[string]any{"tema": e.Tema, "modo_predeterminado": e.Modo, "marca": e.Marca, "eslogan": e.Eslogan,
		"logo_login": nombre(e.Logo), "fondo_login": nombre(e.Fondo)}
}

func urlArchivo(a *archivoFila) *string {
	if a == nil {
		return nil
	}
	u := RutaArchivos + a.Nombre
	return &u
}

func paletaDe(codigo string) PaletaApariencia {
	t := temaOFabrica(codigo)
	return PaletaApariencia{Color: t.Codigo, Claro: t.Claro, ClaroHover: t.ClaroHover, Oscuro: t.Oscuro, OscuroHover: t.OscuroHover}
}

func publica(f aparienciabd.NucleoApariencium) AparienciaPublica {
	e := estadoDe(f)
	return AparienciaPublica{Paleta: paletaDe(e.Tema), ModoPredeterminado: e.Modo, Marca: e.Marca, Eslogan: e.Eslogan,
		LogoLogin: urlArchivo(e.Logo), FondoLogin: urlArchivo(e.Fondo), Version: f.Version}
}

func vista(f aparienciabd.NucleoApariencium) Apariencia {
	e := estadoDe(f)
	archivo := func(a *archivoFila) *ArchivoApariencia {
		if a == nil {
			return nil
		}
		return &ArchivoApariencia{Nombre: a.Nombre, URL: RutaArchivos + a.Nombre, Mime: a.Mime, Tamano: a.Tamano, Sha256: a.Sha256}
	}
	return Apariencia{Tema: e.Tema, ModoPredeterminado: e.Modo, Marca: e.Marca, Eslogan: e.Eslogan,
		LogoLogin: archivo(e.Logo), FondoLogin: archivo(e.Fondo), Fabrica: e.igual(fabrica()), Version: f.Version, ActualizadoEn: f.UpdatedAt,
		Temas: Temas, Limites: LimitesApariencia{Marca: MaxMarca, Eslogan: MaxEslogan, LogoBytes: MaxLogo, FondoBytes: MaxFondo}}
}

// LeerPublica devuelve la apariencia pública y su ETag (de su contenido).
func (m *Modulo) LeerPublica(ctx context.Context) (AparienciaPublica, string, error) {
	f, err := m.fila(ctx)
	if err != nil {
		return AparienciaPublica{}, "", err
	}
	p := publica(f)
	b, _ := json.Marshal(p)
	suma := sha256.Sum256(b)
	return p, `"` + hex.EncodeToString(suma[:10]) + `"`, nil
}

// ArchivoPublico abre el logo o el fondo vigente por su nombre. NoEncontrado si no es uno de ellos.
func (m *Modulo) ArchivoPublico(ctx context.Context, nombre string) (ArchivoApariencia, io.ReadCloser, error) {
	f, err := m.fila(ctx)
	if err != nil {
		return ArchivoApariencia{}, nil, err
	}
	e := estadoDe(f)
	for _, uso := range []Uso{UsoLogo, UsoFondo} {
		a := e.archivo(uso)
		if a == nil || a.Nombre != nombre {
			continue
		}
		if m.cfg.Almacen == nil {
			return ArchivoApariencia{}, nil, nucleo.NoDisponible("No hay almacenamiento de archivos configurado")
		}
		rc, err := m.cfg.Almacen.Abrir(ctx, claveAlmacen(a.Nombre))
		if err != nil {
			slog.ErrorContext(ctx, "apariencia: abrir en el almacén", "nombre", nombre, "err", err)
			return ArchivoApariencia{}, nil, nucleo.NoEncontrado("El archivo no está en el almacenamiento")
		}
		return ArchivoApariencia{Nombre: a.Nombre, URL: RutaArchivos + a.Nombre, Mime: a.Mime, Tamano: a.Tamano, Sha256: a.Sha256}, rc, nil
	}
	return ArchivoApariencia{}, nil, nucleo.NoEncontrado("El archivo no existe")
}

// --- Validación ---------------------------------------------------------------------------------

func campo(nombre, mensaje, regla string) *nucleo.Problema {
	return nucleo.Validacion(nucleo.ErrorCampo{Field: nombre, Message: mensaje, Rule: regla})
}

// conControl: saltos de línea o caracteres invisibles (de control, de formato que cambian el
// sentido del texto, separadores de línea o de párrafo). La marca y el eslogan van en una línea.
func conControl(s string) bool {
	return !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool {
		return unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp)
	})
}

func validar(c *CuerpoGuardarApariencia) error {
	if _, ok := TemaPorCodigo(c.Tema); !ok {
		return campo("tema", "Elige uno de los temas", "enum")
	}
	modoValido := false
	for _, md := range Modos {
		modoValido = modoValido || md == c.ModoPredeterminado
	}
	if !modoValido {
		return campo("modoPredeterminado", "Elige sistema, claro u oscuro", "enum")
	}
	c.Marca, c.Eslogan = strings.TrimSpace(c.Marca), strings.TrimSpace(c.Eslogan)
	switch {
	case c.Marca == "":
		return campo("marca", "Escribe el nombre de la marca", "required")
	case conControl(c.Marca):
		return campo("marca", "Escríbelo en una sola línea, sin caracteres invisibles", "una_linea")
	case utf8.RuneCountInString(c.Marca) > MaxMarca:
		return campo("marca", "Hasta 60 caracteres", "maximo")
	case conControl(c.Eslogan):
		return campo("eslogan", "Escríbelo en una sola línea, sin caracteres invisibles", "una_linea")
	case utf8.RuneCountInString(c.Eslogan) > MaxEslogan:
		return campo("eslogan", "Hasta 120 caracteres", "maximo")
	}
	return nil
}

// alcance: la apariencia es de toda la instalación. La ve y la cambia una persona que opera sin
// límite de empresa (empresas.todas, o una instalación sin empresas), como los datos legales.
func alcance(ctx context.Context) error {
	if a := contexto.ActorDe(ctx); a.Tipo != contexto.ActorUsuario || a.ID == 0 {
		return nucleo.NoEncontrado("La apariencia no existe")
	}
	if e := contexto.EmpresasDe(ctx); e.Todas || e.Estado == contexto.EmpresaSinConector {
		return nil
	}
	return nucleo.Prohibido("La apariencia de la instalación la configura quien opera en todas las empresas")
}

// --- Casos de uso -------------------------------------------------------------------------------

func (m *Modulo) nuevoVer() *auditoria.Caso[struct{}, Apariencia] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, Apariencia]{
		Accion: "apariencia.ver", Permiso: nucleo.PermAparienciaVer, SinEmpresa: true,
		AuditarExito: func(Apariencia) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (Apariencia, error) {
			if err := alcance(ctx); err != nil {
				return Apariencia{}, err
			}
			f, err := aparienciabd.New(t).Apariencia(ctx)
			if err != nil {
				return Apariencia{}, err
			}
			return vista(f), nil
		},
	})
}

// bloquear toma la fila para cambiarla y comprueba la versión (0 = sin comprobar: subir archivo).
func bloquear(ctx context.Context, t *auditoria.Tx, version int32) (aparienciabd.NucleoApariencium, error) {
	t.FijarEmpresa(0)
	f, err := aparienciabd.New(t).AparienciaParaActualizar(ctx)
	if err != nil {
		return f, err
	}
	if version != 0 && f.Version != version {
		return f, nucleo.ConflictoVersion("apariencia", "instalacion")
	}
	return f, nil
}

// aplicar guarda el estado nuevo: audita campo por campo, emite apariencia.cambiada y, después del
// COMMIT, renueva la caché y borra del almacén los archivos que ya no se usan. Si nada cambió no
// sube la versión.
func (m *Modulo) aplicar(ctx context.Context, t *auditoria.Tx, antes aparienciabd.NucleoApariencium, nuevo estado) (Apariencia, error) {
	previo := estadoDe(antes)
	if previo.igual(nuevo) {
		t.FijarEntidad("apariencia", antes.ID)
		return vista(antes), nil
	}
	p := aparienciabd.GuardarAparienciaParams{Tema: nuevo.Tema, ModoPredeterminado: nuevo.Modo, Marca: nuevo.Marca, Eslogan: nuevo.Eslogan, Ahora: m.ahora()}
	if a := nuevo.Logo; a != nil {
		p.LogoNombre, p.LogoMime, p.LogoSha256, p.LogoTamano = &a.Nombre, &a.Mime, &a.Sha256, &a.Tamano
	}
	if a := nuevo.Fondo; a != nil {
		p.FondoNombre, p.FondoMime, p.FondoSha256, p.FondoTamano = &a.Nombre, &a.Mime, &a.Sha256, &a.Tamano
	}
	f, err := aparienciabd.New(t).GuardarApariencia(ctx, p)
	if err != nil {
		return Apariencia{}, err
	}
	campos := t.RegistrarCambios("apariencia", f.ID, previo.auditable(), nuevo.auditable())
	if campos == nil {
		campos = []string{}
	}
	if err := t.Emitir("apariencia.cambiada", map[string]any{"campos": campos}); err != nil {
		return Apariencia{}, err
	}
	var huerfanas []string
	for _, uso := range []Uso{UsoLogo, UsoFondo} {
		if a := previo.archivo(uso); a != nil && !igualArchivo(a, nuevo.archivo(uso)) {
			huerfanas = append(huerfanas, claveAlmacen(a.Nombre))
		}
	}
	t.AlConfirmar(func(ctx context.Context) {
		m.invalidarCache()
		for _, clave := range huerfanas {
			if m.cfg.Almacen != nil {
				adjuntos.BorrarContenido(ctx, m.cfg.Almacen, clave)
			}
		}
	})
	return vista(f), nil
}

func (m *Modulo) nuevoGuardar() *auditoria.Caso[CuerpoGuardarApariencia, Apariencia] {
	return auditoria.Nuevo(auditoria.Caso[CuerpoGuardarApariencia, Apariencia]{
		Accion: "apariencia.editar", Permiso: nucleo.PermAparienciaEditar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in CuerpoGuardarApariencia) (Apariencia, error) {
			if err := alcance(ctx); err != nil {
				return Apariencia{}, err
			}
			if err := validar(&in); err != nil {
				return Apariencia{}, err
			}
			antes, err := bloquear(ctx, t, in.Version)
			if err != nil {
				return Apariencia{}, err
			}
			nuevo := estadoDe(antes)
			nuevo.Tema, nuevo.Modo, nuevo.Marca, nuevo.Eslogan = in.Tema, in.ModoPredeterminado, in.Marca, in.Eslogan
			return m.aplicar(ctx, t, antes, nuevo)
		},
	})
}

func (m *Modulo) nuevoSubir(accion string, permiso nucleo.Permiso, uso Uso) *auditoria.Caso[EntradaSubirApariencia, Apariencia] {
	return auditoria.Nuevo(auditoria.Caso[EntradaSubirApariencia, Apariencia]{
		Accion: accion, Permiso: permiso, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaSubirApariencia) (Apariencia, error) {
			if err := alcance(ctx); err != nil {
				return Apariencia{}, err
			}
			listo, err := PrepararArchivo(uso, in.Contenido)
			if err != nil {
				return Apariencia{}, err
			}
			t.Anotar(map[string]any{"mime": listo.Mime, "tamano": len(listo.Contenido), "sha256": listo.Sha256})
			if m.cfg.Almacen == nil {
				return Apariencia{}, nucleo.NoDisponible("No hay almacenamiento de archivos configurado")
			}
			antes, err := bloquear(ctx, t, 0)
			if err != nil {
				return Apariencia{}, err
			}
			nuevo := estadoDe(antes)
			if a := nuevo.archivo(uso); a != nil && a.Sha256 == listo.Sha256 {
				// El mismo archivo otra vez: nada cambia (ni se escribe otro objeto).
				return m.aplicar(ctx, t, antes, nuevo)
			}
			// La clave es única por subida (nombreUnico): si la transacción falla después, el objeto
			// queda huérfano, pero nunca pisa ni lo borra nadie que esté vigente.
			if err := m.cfg.Almacen.Guardar(ctx, claveAlmacen(listo.Nombre), bytes.NewReader(listo.Contenido),
				int64(len(listo.Contenido)), listo.Mime, listo.Sha256); err != nil {
				slog.ErrorContext(ctx, "apariencia: guardar en el almacén", "uso", uso.Codigo, "err", err)
				return Apariencia{}, nucleo.NuevoProblema(503, "almacen_no_disponible", "Almacenamiento no disponible", "Vuelve a intentar en unos minutos")
			}
			a := &archivoFila{Nombre: listo.Nombre, Mime: listo.Mime, Sha256: listo.Sha256, Tamano: int64(len(listo.Contenido))}
			if uso.Codigo == UsoLogo.Codigo {
				nuevo.Logo = a
			} else {
				nuevo.Fondo = a
			}
			return m.aplicar(ctx, t, antes, nuevo)
		},
	})
}

func (m *Modulo) nuevoQuitar(accion string, permiso nucleo.Permiso, uso Uso) *auditoria.Caso[CuerpoVersionApariencia, Apariencia] {
	return auditoria.Nuevo(auditoria.Caso[CuerpoVersionApariencia, Apariencia]{
		Accion: accion, Permiso: permiso, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in CuerpoVersionApariencia) (Apariencia, error) {
			if err := alcance(ctx); err != nil {
				return Apariencia{}, err
			}
			antes, err := bloquear(ctx, t, in.Version)
			if err != nil {
				return Apariencia{}, err
			}
			nuevo := estadoDe(antes)
			if uso.Codigo == UsoLogo.Codigo {
				nuevo.Logo = nil
			} else {
				nuevo.Fondo = nil
			}
			return m.aplicar(ctx, t, antes, nuevo)
		},
	})
}

func (m *Modulo) nuevoRestablecer() *auditoria.Caso[CuerpoVersionApariencia, Apariencia] {
	return auditoria.Nuevo(auditoria.Caso[CuerpoVersionApariencia, Apariencia]{
		Accion: "apariencia.restablecer", Permiso: nucleo.PermAparienciaRestablecer, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in CuerpoVersionApariencia) (Apariencia, error) {
			if err := alcance(ctx); err != nil {
				return Apariencia{}, err
			}
			antes, err := bloquear(ctx, t, in.Version)
			if err != nil {
				return Apariencia{}, err
			}
			return m.aplicar(ctx, t, antes, fabrica())
		},
	})
}
