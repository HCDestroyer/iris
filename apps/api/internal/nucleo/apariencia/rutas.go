package apariencia

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Rutas de la apariencia. Handlers delgados: validan la forma y llaman los casos de uso.

const etiqueta = "apariencia"

// Cabeceras de las respuestas públicas.
const (
	// CachePublica: el navegador puede guardar la respuesta, pero la revalida cada vez (con el ETag
	// responde 304 sin cuerpo).
	CachePublica = "no-cache"
	// CacheArchivo: el nombre lleva la huella del contenido; uno nuevo es otro nombre.
	CacheArchivo = "public, max-age=31536000, immutable"
	// CSPArchivo: un SVG abierto directamente no carga ni ejecuta nada.
	CSPArchivo = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
	// maxCuerpoSubida: el fondo más grande, más las cabeceras del multipart.
	maxCuerpoSubida = MaxFondo + 64<<10
)

var (
	seguridad    = []map[string][]string{{"sesion": {}}}
	nombreValido = regexp.MustCompile(`^(logo-login|fondo-login)-[0-9a-f]{16}-[0-9a-f]{8}\.(png|jpg|webp|svg)$`)
)

type cuerpo[T any] struct {
	Body T
}

type entradaPublica struct {
	IfNoneMatch string `header:"If-None-Match" maxLength:"512" doc:"ETag de la respuesta que ya tienes: si sigue igual, 304 sin cuerpo"`
}

// coincideETag: If-None-Match trae la etiqueta (o *), con o sin W/, sola o en una lista.
func coincideETag(cabecera, etag string) bool {
	for _, v := range strings.Split(cabecera, ",") {
		v = strings.TrimPrefix(strings.TrimSpace(v), "W/")
		if v == "*" || v == etag {
			return true
		}
	}
	return false
}

type salidaPublica struct {
	CacheControl string `header:"Cache-Control"`
	ETag         string `header:"ETag"`
	Body         AparienciaPublica
}

type entradaGuardarHTTP struct {
	nucleo.ConIdempotencia
	Body CuerpoGuardarApariencia
}

type entradaVersionHTTP struct {
	nucleo.ConIdempotencia
	Body CuerpoVersionApariencia
}

type entradaSubirHTTP struct {
	ContentType string `header:"Content-Type"`
	RawBody     []byte
}

type entradaArchivoHTTP struct {
	Nombre string `path:"nombre" maxLength:"60" doc:"Nombre público del archivo (logoLogin o fondoLogin de la apariencia pública)"`
}

// archivoDelCuerpo saca la parte «archivo» de un multipart/form-data, con el límite del uso.
func archivoDelCuerpo(contentType string, crudo []byte, uso Uso) ([]byte, error) {
	mt, params, err := mime.ParseMediaType(contentType)
	if err != nil || mt != "multipart/form-data" || params["boundary"] == "" {
		return nil, nucleo.NuevoProblema(http.StatusUnsupportedMediaType, "tipo_no_soportado", "Tipo de contenido no soportado",
			"Envía el archivo como multipart/form-data en la parte «archivo»")
	}
	r := multipart.NewReader(bytes.NewReader(crudo), params["boundary"])
	for {
		p, err := r.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, nucleo.SolicitudInvalida("Cuerpo multipart inválido")
		}
		if p.FormName() != "archivo" {
			continue
		}
		b, err := io.ReadAll(io.LimitReader(p, uso.Maximo+1))
		if err != nil {
			return nil, nucleo.SolicitudInvalida("El archivo no se pudo leer")
		}
		if int64(len(b)) > uso.Maximo {
			return nil, demasiadoGrande(uso)
		}
		return b, nil
	}
	return nil, nucleo.Validacion(nucleo.ErrorCampo{Field: "archivo", Message: "Elige un archivo", Rule: "required"})
}

// Registrar publica las rutas.
func (m *Modulo) Registrar(api huma.API) {
	const nota = " Una sola apariencia para toda la instalación: exige operar sin límite de empresa (si no, 403). Solo personas." +
		" Emite `apariencia.cambiada { campos[] }` si algo cambia (si nada cambia, no sube la versión)."

	huma.Register(api, huma.Operation{
		OperationID: "verAparienciaPublica", Method: http.MethodGet, Path: "/api/v1/apariencia/publica", Summary: "Apariencia pública (sin sesión)",
		Description: "Sin sesión. La lee el panel al arrancar, también en el inicio de sesión: la paleta del tema (hex claro y oscuro), el modo " +
			"predeterminado, la marca, el eslogan y las rutas del logo y el fondo del inicio de sesión (null si no hay). Con `ETag`: con " +
			"`If-None-Match` igual responde 304 sin cuerpo. `Cache-Control: no-cache` (el navegador revalida siempre). La API guarda la fila en " +
			"memoria hasta 30 s (un cambio la renueva). Si falla, el panel se queda con el índigo de fábrica.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Errors: []int{http.StatusNotModified},
	}, func(ctx context.Context, in *entradaPublica) (*salidaPublica, error) {
		p, etag, err := m.LeerPublica(ctx)
		if err != nil {
			return nil, err
		}
		if in.IfNoneMatch != "" && coincideETag(in.IfNoneMatch, etag) {
			return nil, huma.Status304NotModified()
		}
		return &salidaPublica{CacheControl: CachePublica, ETag: etag, Body: p}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "verApariencia", Method: http.MethodGet, Path: "/api/v1/apariencia", Summary: "Ver la apariencia y el catálogo de temas",
		Description: "Permiso `apariencia.ver`. El tema, el modo predeterminado, la marca, el eslogan, el logo y el fondo del inicio de sesión " +
			"(con tipo, tamaño y huella), `fabrica` (todo como viene), `version`, el catálogo `temas[]` (7 colores con su hex claro y oscuro) y los " +
			"límites." + nota,
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound},
	}, func(ctx context.Context, _ *struct{}) (*cuerpo[Apariencia], error) {
		return responder(m.Ver.Ejecutar(ctx, struct{}{}))
	})

	huma.Register(api, huma.Operation{
		OperationID: "guardarApariencia", Method: http.MethodPut, Path: "/api/v1/apariencia", Summary: "Guardar la apariencia",
		Description: "Permiso `apariencia.editar`. Tema (uno del catálogo: no hay color libre), modo predeterminado (sistema, claro u oscuro), " +
			"marca (1 a 60 caracteres) y eslogan (hasta 120; vacío: sin eslogan), en una línea y sin caracteres invisibles (422 con " +
			"`errors[].field`). `version` la que leíste: distinta, 409. Acepta `Idempotency-Key`. El logo y el fondo se cambian con sus rutas." + nota,
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusUnprocessableEntity},
	}, func(ctx context.Context, in *entradaGuardarHTTP) (*cuerpo[Apariencia], error) {
		return responder(m.Guardar.Ejecutar(ctx, in.Body))
	})

	m.registrarArchivo(api, UsoLogo, "subirLogoLogin", "quitarLogoLogin", "el logo", nucleo.PermAparienciaSubirLogo, nucleo.PermAparienciaQuitarLogo,
		"PNG o SVG, hasta 512 KB", m.SubirLogo.Ejecutar, m.QuitarLogo.Ejecutar, nota)
	m.registrarArchivo(api, UsoFondo, "subirFondoLogin", "quitarFondoLogin", "el fondo", nucleo.PermAparienciaSubirFondo, nucleo.PermAparienciaQuitarFondo,
		"PNG, JPEG, WebP o SVG, hasta 1,5 MB", m.SubirFondo.Ejecutar, m.QuitarFondo.Ejecutar, nota)

	huma.Register(api, huma.Operation{
		OperationID: "restablecerApariencia", Method: http.MethodPost, Path: "/api/v1/apariencia/restablecer", Summary: "Restablecer la apariencia de fábrica",
		Description: "Permiso `apariencia.restablecer`. Índigo, modo del sistema, marca «Iris», sin eslogan, sin logo ni fondo (sus archivos se " +
			"borran del almacén). `version` la que leíste: distinta, 409. Acepta `Idempotency-Key`." + nota,
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict},
	}, func(ctx context.Context, in *entradaVersionHTTP) (*cuerpo[Apariencia], error) {
		return responder(m.Restablecer.Ejecutar(ctx, in.Body))
	})

	huma.Register(api, huma.Operation{
		OperationID: "verArchivoApariencia", Method: http.MethodGet, Path: RutaArchivos + "{nombre}", Summary: "Logo o fondo del inicio de sesión (sin sesión)",
		Description: "Sin sesión. El logo o el fondo vigente por su nombre (lleva parte del sha256: un archivo nuevo es otro nombre). " +
			"`Cache-Control: public, max-age=31536000, immutable`, `ETag` (sha256), `X-Content-Type-Options: nosniff` y " +
			"`Content-Security-Policy` con `sandbox`. Un nombre que ya no es el vigente, 404.",
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Errors: []int{http.StatusNotFound},
		Responses: map[string]*huma.Response{"200": {Description: "El archivo", Content: map[string]*huma.MediaType{
			"image/png": {Schema: &huma.Schema{Type: huma.TypeString, Format: "binary"}}, "image/jpeg": {Schema: &huma.Schema{Type: huma.TypeString, Format: "binary"}},
			"image/webp": {Schema: &huma.Schema{Type: huma.TypeString, Format: "binary"}}, "image/svg+xml": {Schema: &huma.Schema{Type: huma.TypeString, Format: "binary"}},
		}}},
	}, func(ctx context.Context, in *entradaArchivoHTTP) (*huma.StreamResponse, error) {
		if !nombreValido.MatchString(in.Nombre) {
			return nil, nucleo.NoEncontrado("El archivo no existe")
		}
		a, rc, err := m.ArchivoPublico(ctx, in.Nombre)
		if err != nil {
			return nil, err
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			defer func() { _ = rc.Close() }()
			hctx.SetHeader("Content-Type", a.Mime)
			hctx.SetHeader("Content-Length", strconv.FormatInt(a.Tamano, 10))
			hctx.SetHeader("Content-Disposition", `inline; filename="`+a.Nombre+`"`)
			hctx.SetHeader("Cache-Control", CacheArchivo)
			hctx.SetHeader("ETag", `"`+a.Sha256+`"`)
			hctx.SetHeader("X-Content-Type-Options", "nosniff")
			hctx.SetHeader("Content-Security-Policy", CSPArchivo)
			hctx.SetHeader("Cross-Origin-Resource-Policy", "same-origin")
			hctx.SetStatus(http.StatusOK)
			if _, err := io.Copy(hctx.BodyWriter(), io.LimitReader(rc, a.Tamano)); err != nil {
				slog.WarnContext(ctx, "apariencia: descarga interrumpida", "nombre", a.Nombre, "err", err)
			}
		}}, nil
	})
}

func (m *Modulo) registrarArchivo(api huma.API, uso Uso, idSubir, idQuitar, que string, permSubir, permQuitar nucleo.Permiso, tipos string,
	subir func(context.Context, EntradaSubirApariencia) (Apariencia, error), quitar func(context.Context, CuerpoVersionApariencia) (Apariencia, error), nota string) {
	ruta := "/api/v1/apariencia/" + uso.Codigo
	op := huma.Operation{
		OperationID: idSubir, Method: http.MethodPost, Path: ruta, Summary: "Subir " + que + " del inicio de sesión",
		Description: "Permiso `" + string(permSubir) + "`. `multipart/form-data` con la parte `archivo` (" + tipos + "). El tipo se decide por la " +
			"firma del contenido, nunca por el nombre (otro tipo: 422 `tipo_no_permitido`; más grande: 413 `tamano_excedido`). Un SVG se sanea " +
			"(sin scripts, `foreignObject`, `style`, imágenes, enlaces externos, animaciones ni manejadores `on*`; si no se puede leer: 422 " +
			"`svg_invalido`). Se guarda en el almacén de adjuntos por su huella. Reemplaza al anterior; el mismo archivo otra vez no cambia nada." + nota,
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors:           []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusRequestEntityTooLarge, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
		SkipValidateBody: true, MaxBodyBytes: maxCuerpoSubida,
		RequestBody: &huma.RequestBody{Required: true, Content: map[string]*huma.MediaType{
			"multipart/form-data": {Schema: &huma.Schema{Type: huma.TypeObject, Required: []string{"archivo"}, Properties: map[string]*huma.Schema{
				"archivo": {Type: huma.TypeString, Format: "binary", Description: tipos},
			}}},
		}},
	}
	huma.Register(api, op, func(ctx context.Context, in *entradaSubirHTTP) (*cuerpo[Apariencia], error) {
		b, err := archivoDelCuerpo(in.ContentType, in.RawBody, uso)
		if err != nil {
			return nil, err
		}
		return responder(subir(ctx, EntradaSubirApariencia{Tamano: int64(len(b)), Contenido: b}))
	})
	huma.Register(api, huma.Operation{
		OperationID: idQuitar, Method: http.MethodPost, Path: ruta + "/quitar", Summary: "Quitar " + que + " del inicio de sesión",
		Description: "Permiso `" + string(permQuitar) + "`. El archivo se borra del almacén. `version` la que leíste: distinta, 409. Acepta " +
			"`Idempotency-Key`. Sin " + que + ", no cambia nada." + nota,
		Tags: []string{etiqueta}, DefaultStatus: http.StatusOK, Security: seguridad,
		Errors: []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusConflict},
	}, func(ctx context.Context, in *entradaVersionHTTP) (*cuerpo[Apariencia], error) {
		return responder(quitar(ctx, in.Body))
	})
}

func responder(a Apariencia, err error) (*cuerpo[Apariencia], error) {
	if err != nil {
		return nil, err
	}
	return &cuerpo[Apariencia]{Body: a}, nil
}
