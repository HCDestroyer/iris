package conector

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Enlace de conexión (contrato Argos ↔ Horus §1.4, reutilizado con Argos y Horus):
// https://<A>/conectar#<codigo>, válido 15 min y de un solo uso; el canje es servidor a
// servidor. Hay dos sentidos:
//
//   - enlace_remoto: un administrador del otro sistema genera el enlace y lo pega en Iris
//     (POST /integraciones/<sistema>/conectar). Iris llama al canje del otro sistema
//     (Sistema.RutaCanje) con el código, su URL, la URL del webhook y el secreto que genera (el
//     receptor genera el secreto), y recibe el token.
//   - enlace_local: un administrador de Iris genera el enlace (POST
//     /integraciones/<sistema>/conexion/enlaces) y lo pega en el otro sistema, que llama al
//     canje de Iris (POST /api/v1/integraciones/<sistema>/conexion/canjear) con el código, su
//     URL y su token, y recibe la URL del webhook y el secreto.
//
// En los dos casos el conector nace apagado hasta que un administrador lo activa.

var codigoValido = regexp.MustCompile(`^[A-Za-z0-9_-]{16,200}$`)

func esSinFilas(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// ValidarOrigen normaliza un origen: https (o http con PermitirHTTP), con host, sin usuario,
// consulta ni fragmento. Conserva un prefijo de ruta (el sistema detrás de /argos).
func (n *Nucleo) validarOrigen(crudo, campo string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(crudo))
	invalido := func(msg string) error {
		return nucleo.Validacion(nucleo.ErrorCampo{Field: campo, Message: msg, Rule: "url"})
	}
	if err != nil || u.Host == "" {
		return nil, invalido("Debe ser una URL absoluta (https://…)")
	}
	if u.Scheme != "https" && (u.Scheme != "http" || !n.cfg.PermitirHTTP) {
		return nil, invalido("Debe usar https")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, invalido("No puede llevar usuario, consulta ni fragmento")
	}
	return u, nil
}

func origenDe(u *url.URL) string {
	// Normalizada (0.14.0 §6.6, identidad de la instancia): esquema y host en minúsculas, sin el punto
	// final del host ni el puerto por defecto, y sin la barra final.
	return strings.ToLower(u.Scheme) + "://" + hostNormalizado(u) + strings.TrimRight(u.EscapedPath(), "/")
}

// hostNormalizado: el host en minúsculas, sin el punto final y sin el puerto por defecto del esquema.
func hostNormalizado(u *url.URL) string {
	esquema := strings.ToLower(u.Scheme)
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	porDefecto := map[string]string{"https": "443", "http": "80"}
	if p := u.Port(); p != "" && p != porDefecto[esquema] {
		host += ":" + p
	}
	return host
}

// validarBase es validarOrigen más la protección contra SSRF para una IP escrita tal cual (un
// nombre que resuelve a una IP interna se corta al conectar, red.go).
func (c *Conexion) validarBase(crudo, campo string) (string, error) {
	u, err := c.n.validarOrigen(crudo, campo)
	if err != nil {
		return "", err
	}
	if ip, err := netip.ParseAddr(strings.Trim(u.Hostname(), "[]")); err == nil && !DestinoPermitido(ip, c.s.RedesPermitidas) {
		return "", nucleo.Validacion(nucleo.ErrorCampo{Field: campo, Rule: "url",
			Message: "Apunta a una red interna; si es intencional, agrégala a " + c.s.Remoto.VariableRedes})
	}
	return origenDe(u), nil
}

// parsearEnlace separa https://<sistema>[/prefijo]/conectar#<codigo> en base y código.
func (c *Conexion) parsearEnlace(enlace string) (base, codigo string, err error) {
	invalido := nucleo.Validacion(nucleo.ErrorCampo{Field: "enlace", Message: "Debe ser https://<" + strings.ToLower(c.s.Remoto.Nombre) + ">/conectar#<código>", Rule: "enlace"})
	u, err := url.Parse(strings.TrimSpace(enlace))
	if err != nil || !codigoValido.MatchString(u.Fragment) || !strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/conectar") {
		return "", "", invalido
	}
	codigo = u.Fragment
	u.Fragment = ""
	u.Path = strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/conectar")
	u.RawPath = ""
	base, err = c.validarBase(u.String(), "enlace")
	return base, codigo, err
}

func (c *Conexion) exigirConfiguracion() error {
	if c.n.cfg.Cifrador == nil {
		return SinCifrado()
	}
	if c.n.cfg.BaseURL == "" {
		return nucleo.ReglaNegocio("url_publica_no_configurada", "Falta IRIS_BASE_URL: "+c.s.Remoto.Nombre+" no tendría a dónde enviar los webhooks")
	}
	return nil
}

// insertarConector cifra token y secreto atados a la fila (id reservado) e inserta (apagado).
func (c *Conexion) insertarConector(ctx context.Context, t *auditoria.Tx, id int64, origen, base, token, secreto string, remotoID *string, empresas []int64) (conectorbd.IntegracionConectore, error) {
	lista := make([]EmpresaCanje, 0, len(empresas))
	for _, e := range empresas {
		lista = append(lista, EmpresaCanje{ID: e})
	}
	return c.insertarConectorCon(ctx, t, id, origen, base, token, secreto, remotoID, lista, nil, nil, nil, versionCanje{})
}

// versionCanje: lo que informó el canje del otro sistema sobre su versión (Argos 0.5.0: version_argos y
// contrato) y si aceptó el contrato que mandó Iris.
type versionCanje struct {
	version, contrato, informado *string
}

// versionDe lee la versión del canje: version_argos y contrato si vinieron (recortados y validados) y,
// si el otro sistema respondió contrato, el que mandó Iris queda informado.
func (c *Conexion) versionDe(r RespuestaCanje) versionCanje {
	v := versionCanje{version: textoVersion(r.VersionArgos, 40), contrato: textoVersion(r.Contrato, 20)}
	if v.contrato != nil && c.s.Contrato != "" {
		informado := c.s.Contrato
		v.informado = &informado
	}
	return v
}

// insertarConectorCon es insertarConector con el iris_pat_ que Iris entregó en el canje (o nil) y
// lo que informó el canje de Argos: empresas con nombre y nit, y alcance_global (0.3.1, o nil), y
// el origen de su panel (panel_url, 0.4.0, o nil).
func (c *Conexion) insertarConectorCon(ctx context.Context, t *auditoria.Tx, id int64, origen, base, token, secreto string, remotoID *string, lista []EmpresaCanje, alcanceGlobal *bool, entregado *int64, panel *string, version versionCanje) (conectorbd.IntegracionConectore, error) {
	q := conectorbd.New(t)
	tokenCifrado, err := c.n.cifrar(id, "token", token)
	if err != nil {
		return conectorbd.IntegracionConectore{}, err
	}
	secretoCifrado, err := c.n.cifrar(id, "secreto_webhook", secreto)
	if err != nil {
		return conectorbd.IntegracionConectore{}, err
	}
	var creadoPor *int64
	if a := t.Actor(); a.EsUsuario() {
		creadoPor = &a.ID
	}
	if !c.s.RegistrarEmpresas {
		lista, alcanceGlobal = nil, nil
	}
	empresas := make([]int64, 0, len(lista))
	for _, e := range lista {
		if e.ID > 0 && !slices.Contains(empresas, e.ID) {
			empresas = append(empresas, e.ID)
		}
	}
	f, err := q.InsertarConector(ctx, conectorbd.InsertarConectorParams{
		ID: id, Sistema: c.s.Nombre, BaseUrl: base, Origen: origen, TokenCifrado: tokenCifrado,
		SecretoWebhookCifrado: secretoCifrado, RemotoID: remotoID, Empresas: empresas, CreadoPor: creadoPor,
		TokenEntregadoID: entregado, AlcanceGlobal: alcanceGlobal, PanelUrl: panel,
		VersionRemota: version.version, ContratoRemoto: version.contrato, ContratoInformado: version.informado,
	})
	if err != nil {
		return f, err
	}
	// Las empresas que cubre el token quedan registradas (multiempresa): un administrador les
	// pone nombre y las asigna a los usuarios.
	registradas := map[int64]bool{}
	for _, e := range lista {
		if e.ID <= 0 || registradas[e.ID] {
			continue
		}
		registradas[e.ID] = true
		if err := registrarEmpresaCanje(ctx, t, q, e); err != nil {
			return f, err
		}
	}
	t.FijarEmpresa(0)
	t.RegistrarCambios("conector", f.ID, nil, c.n.AConector(f))
	return f, t.Emitir("conector.creado", map[string]any{"conector_id": f.ID, "sistema": f.Sistema, "origen": f.Origen})
}

// empresaAuditable: lo que se audita de una empresa (como identidad.empresas).
type empresaAuditable struct {
	Nombre string `json:"nombre"`
	NIT    string `json:"nit"`
}

// registrarEmpresaCanje registra o completa una empresa que informa el canje, auditada y con su
// evento (empresa.creada / empresa.actualizada con campos[]), como identidad/empresas.go. Una
// empresa existente solo se completa si es de origen argos: el nombre si sigue siendo el marcador
// «Empresa <id>» y el NIT si está vacío. Lo de un administrador (origen manual, o un nombre ya
// puesto) no se toca.
func registrarEmpresaCanje(ctx context.Context, t *auditoria.Tx, q *conectorbd.Queries, e EmpresaCanje) error {
	if err := registrarDatosEmpresaCanje(ctx, t, q, e); err != nil {
		return err
	}
	// Contrato §15: es_demo enciende la marca demo (docs/runbooks/demo.md); nunca la apaga. Sin
	// es_demo (nil) no se toma como false: la relectura de empresas al activar el conector lo fija.
	cambio, err := demo.AplicarMarcaArgos(ctx, t, e.ID, e.EsDemo != nil && *e.EsDemo)
	if err != nil || !cambio {
		return err
	}
	return t.EmitirEnEmpresa("empresa.actualizada", &e.ID, map[string]any{"empresa_id": e.ID, "campos": []string{"demo"}})
}

// registrarDatosEmpresaCanje registra o completa el nombre y el NIT de la empresa.
func registrarDatosEmpresaCanje(ctx context.Context, t *auditoria.Tx, q *conectorbd.Queries, e EmpresaCanje) error {
	marcador := "Empresa " + itoa(e.ID)
	nombre := e.Nombre
	if nombre == "" {
		nombre = marcador
	}
	defer t.FijarEmpresa(0)
	antes, err := q.EmpresaCanjeParaActualizar(ctx, e.ID)
	if esSinFilas(err) {
		f, errCrear := q.CrearEmpresaCanje(ctx, conectorbd.CrearEmpresaCanjeParams{ID: e.ID, Nombre: nombre, Nit: e.NIT})
		switch {
		case errCrear == nil:
			t.FijarEmpresa(f.ID)
			t.RegistrarCambios("empresa", f.ID, nil, empresaAuditable{Nombre: f.Nombre, NIT: f.Nit})
			return t.Emitir("empresa.creada", map[string]any{"empresa_id": f.ID, "origen": f.Origen})
		case !esSinFilas(errCrear):
			return errCrear
		}
		// Otra transacción la creó entretanto: se completa como existente.
		antes, err = q.EmpresaCanjeParaActualizar(ctx, e.ID)
	}
	if err != nil {
		return err
	}
	if antes.Origen != "argos" {
		return nil
	}
	nuevoNombre, nuevoNIT := antes.Nombre, antes.Nit
	if antes.Nombre == marcador && e.Nombre != "" {
		nuevoNombre = e.Nombre
	}
	if antes.Nit == "" && e.NIT != "" {
		nuevoNIT = e.NIT
	}
	if nuevoNombre == antes.Nombre && nuevoNIT == antes.Nit {
		return q.MarcarEmpresaSincronizada(ctx, e.ID)
	}
	despues, err := q.CompletarEmpresaCanje(ctx, conectorbd.CompletarEmpresaCanjeParams{ID: e.ID, Nombre: nuevoNombre, Nit: nuevoNIT})
	if err != nil {
		return err
	}
	t.FijarEmpresa(e.ID)
	campos := t.RegistrarCambios("empresa", e.ID, empresaAuditable{Nombre: antes.Nombre, NIT: antes.Nit},
		empresaAuditable{Nombre: despues.Nombre, NIT: despues.Nit})
	if campos == nil {
		campos = []string{}
	}
	return t.Emitir("empresa.actualizada", map[string]any{"empresa_id": e.ID, "campos": campos})
}

// Conectar con un enlace del otro sistema --------------------------------------------------

type entradaGuardarConector struct {
	Base       string `json:"base_url"`
	ConectorID int64  `json:"conector_id"`
	// Origen: enlace_remoto (§1.3) o autorizacion (§1.4).
	Origen string `json:"origen"`
	// PanelSugerido: el panel que escribió el administrador en «Conectar con un botón»; vale si el
	// canje no informa panel_url.
	PanelSugerido string `json:"panel_sugerido,omitempty"`
	// autorizacionID: la autorización de §1.4 que se completa (0 en §1.3).
	autorizacionID int64
	// tokenEntregado: id del iris_pat_ entregado al otro sistema (queda en la fila y la auditoría).
	tokenEntregado int64
	secreto        string
	respuesta      RespuestaCanje
	errRemoto      error
}

// Conectar canjea un enlace generado en el otro sistema (sentido enlace_remoto). La llamada va
// fuera de transacción, entre un caso que reserva el id y otro que guarda el conector.
//
// Seguridad: Iris entrega un iris_pat_ al origen del enlace, así que solo acepta orígenes de
// Sistema.Origenes (o el de un conector que ya existe), exige empresas.todas global y el token nace
// con vencimiento (VigenciaTokenCanje): solo queda sin vencimiento al activar el conector. Si el
// canje no se completa (rechazo, respuesta inválida, error o pánico), se revoca; y si el otro sistema
// respondió 200, también se revoca allá el token que entregó (Sistema.RutaRevocarCanje, 0.6.3).
//
// Riesgo: si el otro sistema canjea el código pero Iris no logra guardar el conector (caída
// entre las dos fases), el código queda usado y hay que generar otro enlace.
type Conectar struct {
	c        *Conexion
	reservar *auditoria.Caso[EntradaConectar, int64]
	guardar  *auditoria.Caso[entradaGuardarConector, Conector]
}

func nuevoConectar(c *Conexion) *Conectar {
	k := &Conectar{c: c}
	k.reservar = auditoria.Nuevo(auditoria.Caso[EntradaConectar, int64]{
		Accion: "integraciones.conectar", Permiso: nucleo.PermIntegracionesConectar, SinEmpresa: true,
		AuditarExito: soloLecturas[int64],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaConectar) (int64, error) {
			if err := c.exigirConfiguracion(); err != nil {
				return 0, err
			}
			base, _, err := c.parsearEnlace(in.Enlace)
			if err != nil {
				return 0, err
			}
			if c.n.tokensFijados() == nil {
				return 0, errSinTokens
			}
			// El token que se entrega es de un usuario de integración con todas las empresas: solo
			// lo emite quien opera en todas.
			if !contexto.PermisosDe(ctx).TieneGlobal(string(nucleo.PermEmpresasTodas)) {
				return 0, nucleo.Prohibido("Conectar con " + c.s.Remoto.Nombre + " exige operar en todas las empresas (empresas.todas sin límite de alcance)")
			}
			q := conectorbd.New(t)
			if err := c.exigirOrigen(ctx, q, base); err != nil {
				return 0, err
			}
			return q.SiguienteIDConector(ctx)
		},
	})
	k.guardar = nuevoGuardarConector(c, "integraciones.conectar")
	return k
}

// nuevoGuardarConector guarda el conector (apagado) con lo que respondió el canje en el otro
// sistema. Lo comparten el enlace (§1.3) y «Conectar con un botón» (§1.4).
func nuevoGuardarConector(c *Conexion, accion string) *auditoria.Caso[entradaGuardarConector, Conector] {
	return auditoria.Nuevo(auditoria.Caso[entradaGuardarConector, Conector]{
		Accion: accion, Permiso: nucleo.PermIntegracionesConectar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaGuardarConector) (Conector, error) {
			t.FijarEntidad("conector", in.ConectorID)
			t.Anotar(map[string]any{"sistema": c.s.Nombre, "token_entregado_id": in.tokenEntregado})
			if in.errRemoto != nil {
				return Conector{}, Problema(in.errRemoto)
			}
			token := strings.TrimSpace(in.respuesta.Token)
			if !strings.HasPrefix(token, c.s.PrefijoToken) || len(token) < len(c.s.PrefijoToken)+8 {
				return Conector{}, Rechazo(c.s.Remoto, "El canje de "+c.s.Remoto.Nombre+" no devolvió un token "+c.s.PrefijoToken+"…")
			}
			remotoID, err := in.respuesta.ConectorIDValido()
			if err != nil {
				return Conector{}, Rechazo(c.s.Remoto, "El canje de "+c.s.Remoto.Nombre+" devolvió un conector_id inválido")
			}
			var entregado *int64
			if in.tokenEntregado != 0 {
				entregado = &in.tokenEntregado
			}
			origen := in.Origen
			if origen == "" {
				origen = "enlace_remoto"
			}
			f, err := c.insertarConectorCon(ctx, t, in.ConectorID, origen, in.Base, token, in.secreto,
				remotoID, in.respuesta.EmpresasCanje(), in.respuesta.AlcanceGlobal, entregado, c.panelDelCanje(in.respuesta.PanelURL, in.PanelSugerido),
				c.versionDe(in.respuesta))
			if err != nil {
				return Conector{}, err
			}
			if err := c.guardarWebhookSalida(ctx, t, f.ID, in.Base, in.respuesta.Webhook); err != nil {
				return Conector{}, err
			}
			if in.autorizacionID != 0 {
				if err := conectorbd.New(t).VincularAutorizacion(ctx, conectorbd.VincularAutorizacionParams{ConectorID: &f.ID, ID: in.autorizacionID}); err != nil {
					return Conector{}, err
				}
			}
			// Los tokens de intentos anteriores sin activar ya no sirven. El del conector activo se
			// revoca al activar este (la integración no se corta mientras tanto).
			anteriores, err := conectorbd.New(t).TokensEntregadosDeInactivos(ctx, conectorbd.TokensEntregadosDeInactivosParams{Sistema: c.s.Nombre, Excepto: f.ID})
			if err != nil {
				return Conector{}, err
			}
			for _, id := range anteriores {
				c.n.revocarEntregado(ctx, t.Tx, id, "conector_reemplazado")
			}
			if len(anteriores) > 0 {
				t.Anotar(map[string]any{"tokens_revocados": anteriores})
			}
			return c.n.AConector(f), nil
		},
	})
}

// Ejecutar valida el enlace, reserva el id, emite el token, canjea en el otro sistema y guarda el
// conector apagado.
func (k *Conectar) Ejecutar(ctx context.Context, in EntradaConectar) (Conector, error) {
	id, err := k.reservar.Ejecutar(ctx, in)
	if err != nil {
		return Conector{}, err
	}
	base, codigo, _ := k.c.parsearEnlace(in.Enlace)
	return k.c.canjearYGuardar(ctx, k.guardar, entradaGuardarConector{Base: base, ConectorID: id, Origen: "enlace_remoto"}, codigo, "", nil, nil)
}

// canjearYGuardar emite el iris_pat_ para el otro sistema, canjea el código en Sistema.RutaCanje
// (con code_verifier si el código nació en §1.4) y guarda el conector apagado con guardar. mapear
// traduce un error del canje antes de guardarlo (nil = el mapeo común, Problema). Si respuesta no
// es nil, recibe lo que respondió el canje (para el resumen de §1.4).
func (c *Conexion) canjearYGuardar(ctx context.Context, guardar *auditoria.Caso[entradaGuardarConector, Conector], g entradaGuardarConector, codigo, verificador string, mapear func(error) error, respuesta *RespuestaCanje) (con Conector, err error) {
	secreto, err := NuevoSecreto()
	if err != nil {
		return Conector{}, err
	}
	tokens := c.n.tokensFijados()
	if tokens == nil {
		return Conector{}, errSinTokens
	}
	// El iris_pat_ con el que el otro sistema leerá de Iris (§1.2): va en la petición, nace con
	// vencimiento y se revoca si el canje no termina bien (también ante un pánico).
	tokenID, valor, err := tokens.EmitirTokenCanje(ctx, c.s.Nombre, time.Now().Add(VigenciaTokenCanje))
	if err != nil {
		return Conector{}, err
	}
	ok := false
	defer func() {
		if !ok {
			c.n.revocarEntregado(context.WithoutCancel(ctx), nil, tokenID, "canje_no_completado")
			// 0.6.3: si el otro sistema respondió 200, su token también se revoca allá (job).
			c.encolarRevocarCanje(context.WithoutCancel(ctx), g)
		}
	}()
	g.secreto, g.tokenEntregado = secreto, tokenID
	// token_portal (0.9.0 §1.2): hijo del iris_pat_ de arriba, así que muere con él si el canje falla.
	var tokenPortal string
	if c.s.TokenPortal {
		if _, tokenPortal, err = c.n.EmitirTokenPortal(ctx, tokenID); err != nil {
			return Conector{}, err
		}
	}
	cli := c.clienteHacia(g.Base, "")
	// receptor_argos (0.6.2): la petición sale antes de conocer el receptor del otro sistema (llega
	// en la respuesta), pero esta versión de Iris lo exige y lo guarda o rechaza el canje: true.
	var receptor *bool
	if c.s.ExigirReceptor {
		si := true
		receptor = &si
	}
	// Sin reintentos (el código es de un solo uso) y sin token.
	g.errRemoto = cli.Pedir(ctx, http.MethodPost, c.s.RutaCanje, nil, PeticionCanje{
		Codigo: codigo, Sistema: "iris", BaseURL: c.n.cfg.BaseURL, Token: valor,
		Webhook:      WebhookCanje{URL: c.n.URLWebhook(c.s.Nombre, g.ConectorID), Secreto: secreto},
		CodeVerifier: verificador, Contrato: c.s.Contrato, ReceptorArgos: receptor, TokenPortal: tokenPortal,
	}, false, &Recurso{Destino: &g.respuesta})
	if g.errRemoto != nil && mapear != nil {
		g.errRemoto = mapear(g.errRemoto)
	}
	if respuesta != nil {
		*respuesta = g.respuesta
	}
	antesDeGuardar()
	con, err = guardar.Ejecutar(ctx, g)
	ok = err == nil
	return con, err
}

// panelDelCanje es el origen (esquema://host[:puerto], sin ruta) del panel que informó el canje
// (panel_url, 0.4.0) o, si no vino o no es una URL http(s) limpia, el sugerido (el que escribió el administrador en §1.4). nil si
// ninguno vale: los enlaces «Ver en Argos» usan entonces la API (Argos anterior a 0.4.0).
func (c *Conexion) panelDelCanje(informado, sugerido string) *string {
	for _, crudo := range []string{informado, sugerido} {
		if strings.TrimSpace(crudo) == "" {
			continue
		}
		// Siempre un origen (https://<panel-argos>, §1.4), igual que el que escribe el administrador.
		if u, err := c.n.validarOrigen(crudo, "panel_url"); err == nil {
			if o, err := nucleo.NormalizarOrigen(u.String()); err == nil {
				return &o
			}
		}
	}
	return nil
}

// antesDeGuardar es un punto de prueba (pánico entre el canje y el guardado); no hace nada.
var antesDeGuardar = func() {}

// exigirOrigen: el origen (esquema://host[:puerto]) de un enlace debe estar en Sistema.Origenes o
// ser el del conector activo del sistema. La lista es obligatoria (IRIS_CONECTORES_PERMITIR_HTTP solo
// permite http, no cualquier origen), así un enlace de phishing no se lleva el token del canje.
func (c *Conexion) exigirOrigen(ctx context.Context, q *conectorbd.Queries, base string) error {
	origen, err := nucleo.NormalizarOrigen(base)
	if err != nil {
		return nucleo.Validacion(nucleo.ErrorCampo{Field: "enlace", Message: "Origen inválido", Rule: "url"})
	}
	if slices.Contains(c.s.Origenes, origen) {
		return nil
	}
	activo, err := q.ExisteConectorConBase(ctx, conectorbd.ExisteConectorConBaseParams{Sistema: c.s.Nombre, BaseUrl: base})
	if err != nil {
		return err
	}
	if activo {
		return nil
	}
	if len(c.s.Origenes) == 0 {
		return nucleo.ReglaNegocio("origenes_no_configurados", "Falta "+c.s.Remoto.VariableOrigenes+": configura el origen de "+
			c.s.Remoto.Nombre+" (https://host[:puerto]) antes de conectar; Iris solo entrega su token a orígenes conocidos")
	}
	return nucleo.ReglaNegocio("origen_no_permitido", "El enlace es de "+origen+", que no está en "+c.s.Remoto.VariableOrigenes+
		": si de verdad es "+c.s.Remoto.Nombre+", agrégalo a la lista")
}

// Previsualizar un enlace (sin llamar afuera) ------------------------------------------------

// Previsualizacion es lo que el panel muestra antes de canjear: a qué origen irá el token.
type Previsualizacion struct {
	Sistema           string  `json:"sistema"`
	Origen            string  `json:"origen" doc:"esquema://host[:puerto] del enlace: adónde irá el token de Iris"`
	Permitido         bool    `json:"permitido" doc:"El origen está en la lista o es el del conector activo"`
	Motivo            *string `json:"motivo" nullable:"true" doc:"Si no se permite: origenes_no_configurados u origen_no_permitido"`
	ConectorExistente bool    `json:"conectorExistente" doc:"El conector activo de este sistema tiene ese origen"`
}

func nuevoPrevisualizar(c *Conexion) *auditoria.Caso[EntradaConectar, Previsualizacion] {
	return auditoria.Nuevo(auditoria.Caso[EntradaConectar, Previsualizacion]{
		Accion: "integraciones.previsualizar", Permiso: nucleo.PermIntegracionesConectar, SinEmpresa: true,
		AuditarExito: soloLecturas[Previsualizacion],
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaConectar) (Previsualizacion, error) {
			base, _, err := c.parsearEnlace(in.Enlace)
			if err != nil {
				return Previsualizacion{}, err
			}
			origen, err := nucleo.NormalizarOrigen(base)
			if err != nil {
				return Previsualizacion{}, nucleo.Validacion(nucleo.ErrorCampo{Field: "enlace", Message: "Origen inválido", Rule: "url"})
			}
			q := conectorbd.New(t)
			p := Previsualizacion{Sistema: c.s.Nombre, Origen: origen, Permitido: true}
			if p.ConectorExistente, err = q.ExisteConectorConBase(ctx, conectorbd.ExisteConectorConBaseParams{Sistema: c.s.Nombre, BaseUrl: base}); err != nil {
				return p, err
			}
			if err := c.exigirOrigen(ctx, q, base); err != nil {
				pr, _ := nucleo.AProblema(err)
				if pr == nil || pr.Status >= 500 {
					return p, err
				}
				motivo := pr.Codigo()
				p.Permitido, p.Motivo = false, &motivo
			}
			return p, nil
		},
	})
}

// Generar un enlace para el otro sistema ----------------------------------------------------

func nuevoGenerarEnlace(c *Conexion) *auditoria.Caso[struct{}, EnlaceGenerado] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, EnlaceGenerado]{
		Accion: "integraciones.generar_enlace", Permiso: nucleo.PermIntegracionesConectar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (EnlaceGenerado, error) {
			if err := c.exigirConfiguracion(); err != nil {
				return EnlaceGenerado{}, err
			}
			codigo, err := NuevoSecreto()
			if err != nil {
				return EnlaceGenerado{}, err
			}
			var creadoPor *int64
			if a := t.Actor(); a.EsUsuario() {
				creadoPor = &a.ID
			}
			f, err := conectorbd.New(t).InsertarCodigoConexion(ctx, conectorbd.InsertarCodigoConexionParams{
				Sistema: c.s.Nombre, CodigoHash: Hash256(codigo), ExpiraEn: time.Now().Add(c.n.cfg.VigenciaEnlace), CreadoPor: creadoPor,
			})
			if err != nil {
				return EnlaceGenerado{}, err
			}
			t.FijarEntidad("codigo_conexion", f.ID)
			t.FijarEmpresa(0)
			t.Anotar(map[string]any{"sistema": c.s.Nombre})
			return EnlaceGenerado{Enlace: c.n.cfg.BaseURL + "/conectar#" + codigo, ExpiraEn: f.ExpiraEn}, nil
		},
	})
}

// Canje que llama el otro sistema ------------------------------------------------------------

func nuevoCanjearConexion(c *Conexion) *auditoria.Caso[EntradaCanjear, ConexionCanjeada] {
	return auditoria.Nuevo(auditoria.Caso[EntradaCanjear, ConexionCanjeada]{
		Accion: "integraciones.canjear", Acceso: auditoria.Publico,
		// Un código inválido es un 401 anónimo: no se audita (se cuenta y va al log con muestreo).
		AuditarError: c.n.auditarRechazo("integraciones.canjear"),
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaCanjear) (ConexionCanjeada, error) {
			if err := c.exigirConfiguracion(); err != nil {
				return ConexionCanjeada{}, err
			}
			q := conectorbd.New(t)
			codigo, err := q.TomarCodigoConexion(ctx, conectorbd.TomarCodigoConexionParams{CodigoHash: Hash256(in.Codigo), Sistema: c.s.Nombre})
			if esSinFilas(err) {
				return ConexionCanjeada{}, nucleo.NuevoProblema(http.StatusUnauthorized, "codigo_invalido", "Código inválido",
					"El código de conexión no existe, venció o ya se usó")
			}
			if err != nil {
				return ConexionCanjeada{}, err
			}
			if in.Sistema != c.s.Nombre {
				return ConexionCanjeada{}, nucleo.Validacion(nucleo.ErrorCampo{Field: "sistema", Message: "Debe ser " + c.s.Nombre, Rule: "igual"})
			}
			base, err := c.validarBase(in.URL, "url")
			if err != nil {
				return ConexionCanjeada{}, err
			}
			if err := c.exigirOrigen(ctx, q, base); err != nil {
				return ConexionCanjeada{}, err
			}
			token := strings.TrimSpace(in.Token)
			if !strings.HasPrefix(token, c.s.PrefijoToken) {
				return ConexionCanjeada{}, nucleo.Validacion(nucleo.ErrorCampo{Field: "token",
					Message: "Debe ser un token " + c.s.PrefijoToken + "… de " + c.s.Remoto.Nombre, Rule: "prefijo"})
			}
			id, err := q.SiguienteIDConector(ctx)
			if err != nil {
				return ConexionCanjeada{}, err
			}
			secreto, err := NuevoSecreto()
			if err != nil {
				return ConexionCanjeada{}, err
			}
			var remoto *string
			if in.ConexionID != "" {
				remoto = &in.ConexionID
			}
			f, err := c.insertarConector(ctx, t, id, "enlace_local", base, token, secreto, remoto, in.Empresas)
			if err != nil {
				return ConexionCanjeada{}, err
			}
			if err := q.VincularCodigoConexion(ctx, conectorbd.VincularCodigoConexionParams{ConectorID: &f.ID, ID: codigo.ID}); err != nil {
				return ConexionCanjeada{}, err
			}
			t.IdentificarActor(ActorDe(c.s.Nombre, f.ID))
			return ConexionCanjeada{ConectorID: f.ID, Sistema: "iris", WebhookURL: c.n.URLWebhook(c.s.Nombre, f.ID), WebhookSecreto: secreto, Estado: f.Estado}, nil
		},
	})
}

// Activar, desactivar, listar (por id, cualquier sistema) ------------------------------------

func nuevoActivarConector(n *Nucleo) *auditoria.Caso[EntradaActivarConector, Conector] {
	return auditoria.Nuevo(auditoria.Caso[EntradaActivarConector, Conector]{
		Accion: "integraciones.activar", Permiso: nucleo.PermIntegracionesActivar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaActivarConector) (Conector, error) {
			q := conectorbd.New(t)
			t.FijarEntidad("conector", in.ID)
			t.FijarEmpresa(0)
			antes, err := q.ConectorPorIDParaActualizar(ctx, in.ID)
			if err != nil {
				return Conector{}, err
			}
			if esEliminado(antes) {
				return Conector{}, nucleo.NoEncontrado("")
			}
			if err := nucleo.ExigirVersion(in.Version, antes.Version, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			if antes.Estado == "activo" {
				return Conector{}, nucleo.ReglaNegocio("conector_activo", "El conector ya está activo")
			}
			if _, err := n.Leer(antes); err != nil {
				return Conector{}, err
			}
			// El token que Iris entregó en el canje deja de vencer (si ya venció o se revocó: 422,
			// hay que volver a conectar).
			if antes.TokenEntregadoID != nil {
				tokens := n.tokensFijados()
				if tokens == nil {
					return Conector{}, errSinTokens
				}
				if err := tokens.ConfirmarTokenCanje(ctx, *antes.TokenEntregadoID); err != nil {
					return Conector{}, err
				}
				t.Anotar(map[string]any{"token_entregado_confirmado": *antes.TokenEntregadoID})
			}
			// Reconectar: el conector activo del sistema (si hay) queda reemplazado en esta misma
			// transacción, así la integración no se corta entre el canje y la activación. Su token, y
			// los de otros intentos sin activar, se revocan ahora (no al canjear). Con
			// Sistema.ConfirmarReconexion (Argos 0.6.3) el del activo reemplazado no: sigue vivo hasta que
			// el token nuevo responda 2xx, o 24 h (reconexion.go).
			sis := n.sistema(antes.Sistema)
			var reemplazado, diferido *int64
			if err := q.QuitarReemplazo(ctx, in.ID); err != nil {
				return Conector{}, err
			}
			if otro, err := q.ConectorActivo(ctx, antes.Sistema); err == nil {
				// revocarAnterior (ante una filtración): el token del reemplazado se revoca ya.
				if sis != nil && sis.s.ConfirmarReconexion && !in.RevocarAnterior {
					reemplazado, diferido = &otro.ID, otro.TokenEntregadoID
				}
				if in.RevocarAnterior {
					t.Anotar(map[string]any{"revocar_anterior": true})
				}
				apagado, err := q.CambiarEstadoConector(ctx, conectorbd.CambiarEstadoConectorParams{Estado: "apagado", ID: otro.ID, Version: otro.Version})
				if err := nucleo.VerificarVersion(err, "conector", otro.ID); err != nil {
					return Conector{}, err
				}
				t.RegistrarCambios("conector", otro.ID, n.AConector(otro), n.AConector(apagado))
				if err := t.Emitir("conector.desactivado", map[string]any{
					"conector_id": otro.ID, "sistema": otro.Sistema, "motivo": "reemplazado por el conector " + itoa(in.ID),
				}); err != nil {
					return Conector{}, err
				}
				t.Anotar(map[string]any{"reemplaza_a": otro.ID})
			} else if !esSinFilas(err) {
				return Conector{}, err
			}
			otros, err := q.TokensEntregadosDeOtros(ctx, conectorbd.TokensEntregadosDeOtrosParams{Sistema: antes.Sistema, Excepto: in.ID})
			if err != nil {
				return Conector{}, err
			}
			revocados := make([]int64, 0, len(otros))
			for _, id := range otros {
				if diferido != nil && id == *diferido {
					continue
				}
				n.revocarEntregado(ctx, t.Tx, id, "conector_reemplazado")
				revocados = append(revocados, id)
			}
			if len(revocados) > 0 {
				t.Anotar(map[string]any{"tokens_revocados": revocados})
			}
			var actor *int64
			if a := t.Actor(); a.EsUsuario() {
				actor = &a.ID
			}
			despues, err := q.CambiarEstadoConector(ctx, conectorbd.CambiarEstadoConectorParams{Estado: "activo", ActorID: actor, ID: in.ID, Version: in.Version})
			if err := nucleo.VerificarVersion(err, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			t.RegistrarCambios("conector", in.ID, n.AConector(antes), n.AConector(despues))
			if err := t.Emitir("conector.activado", map[string]any{"conector_id": in.ID, "sistema": despues.Sistema}); err != nil {
				return Conector{}, err
			}
			if reemplazado != nil {
				if err := q.FijarReemplazo(ctx, conectorbd.FijarReemplazoParams{ID: in.ID, ReemplazaConectorID: reemplazado, ReemplazaTokenID: diferido}); err != nil {
					return Conector{}, err
				}
				if n.cfg.Encolar != nil {
					if err := n.cfg.Encolar(ctx, t.Tx, ArgsVencerReemplazo{ConectorViejoID: *reemplazado, ConectorNuevoID: in.ID}); err != nil {
						return Conector{}, err
					}
				}
				if diferido != nil {
					t.Anotar(map[string]any{"token_entregado_diferido": *diferido})
				}
			}
			// Trabajo del sistema al activar (Argos: primera carga de zonas y routers), en la
			// misma transacción.
			if sis != nil && sis.s.AlActivar != nil {
				if err := sis.s.AlActivar(ctx, t.Tx, despues.ID); err != nil {
					return Conector{}, err
				}
			}
			return n.AConector(despues), nil
		},
	})
}

func nuevoDesactivarConector(n *Nucleo) *auditoria.Caso[EntradaCambioConector, Conector] {
	return auditoria.Nuevo(auditoria.Caso[EntradaCambioConector, Conector]{
		Accion: "integraciones.desactivar", Permiso: nucleo.PermIntegracionesDesactivar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaCambioConector) (Conector, error) {
			q := conectorbd.New(t)
			t.FijarEntidad("conector", in.ID)
			t.FijarEmpresa(0)
			antes, err := q.ConectorPorIDParaActualizar(ctx, in.ID)
			if err != nil {
				return Conector{}, err
			}
			if esEliminado(antes) {
				return Conector{}, nucleo.NoEncontrado("")
			}
			if err := nucleo.ExigirVersion(in.Version, antes.Version, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			if antes.Estado != "activo" {
				return Conector{}, nucleo.ReglaNegocio("conector_inactivo", "El conector ya está apagado")
			}
			despues, err := q.CambiarEstadoConector(ctx, conectorbd.CambiarEstadoConectorParams{Estado: "apagado", ID: in.ID, Version: in.Version})
			if err := nucleo.VerificarVersion(err, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			t.RegistrarCambios("conector", in.ID, n.AConector(antes), n.AConector(despues))
			// Apagado, el otro sistema ya no lee de Iris con el token del canje: se revoca (volver
			// a activarlo exige conectar de nuevo).
			if antes.TokenEntregadoID != nil {
				n.revocarEntregado(ctx, t.Tx, *antes.TokenEntregadoID, "conector_desactivado")
				t.Anotar(map[string]any{"token_entregado_revocado": *antes.TokenEntregadoID})
			}
			// Una reconexión sin confirmar (0.6.3): el token del conector reemplazado tampoco sigue vivo.
			if antes.ReemplazaConectorID != nil {
				if antes.ReemplazaTokenID != nil {
					n.revocarEntregado(ctx, t.Tx, *antes.ReemplazaTokenID, "conector_desactivado")
					t.Anotar(map[string]any{"token_reemplazado_revocado": *antes.ReemplazaTokenID})
				}
				if err := q.QuitarReemplazo(ctx, in.ID); err != nil {
					return Conector{}, err
				}
			}
			return n.AConector(despues), t.Emitir("conector.desactivado", map[string]any{
				"conector_id": in.ID, "sistema": despues.Sistema, "motivo": in.Motivo,
			})
		},
	})
}

func nuevoListarConectores(n *Nucleo) *auditoria.Caso[nucleo.ParamsPagina, nucleo.Pagina[Conector]] {
	return auditoria.Nuevo(auditoria.Caso[nucleo.ParamsPagina, nucleo.Pagina[Conector]]{
		Accion: "integraciones.ver", Permiso: nucleo.PermIntegracionesVer, SinEmpresa: true,
		AuditarExito: soloLecturas[nucleo.Pagina[Conector]],
		Logica: func(ctx context.Context, t *auditoria.Tx, in nucleo.ParamsPagina) (nucleo.Pagina[Conector], error) {
			var despues int64
			if _, err := nucleo.DecodificarCursor(in.Cursor, &despues); err != nil {
				return nucleo.Pagina[Conector]{}, err
			}
			q := conectorbd.New(t)
			filas, err := q.ListarConectores(ctx, conectorbd.ListarConectoresParams{DespuesDe: despues, Limite: int32(in.Limite() + 1)}) //nolint:gosec // ≤ 201
			if err != nil {
				return nucleo.Pagina[Conector]{}, err
			}
			ids, err := q.ConectoresEliminables(ctx)
			if err != nil {
				return nucleo.Pagina[Conector]{}, err
			}
			eliminables := make(map[int64]bool, len(ids))
			for _, id := range ids {
				eliminables[id] = true
			}
			return nucleo.Paginar(filas, in.Limite(), func(f conectorbd.IntegracionConectore) Conector {
				c := n.AConector(f)
				c.Eliminable = eliminables[f.ID]
				return c
			}, func(f conectorbd.IntegracionConectore) []any { return []any{f.ID} }), nil
		},
	})
}

// URL pública y enlaces «Ver en …» -------------------------------------------------------

func nuevoCambiarURLPublica(n *Nucleo) *auditoria.Caso[EntradaURLPublica, Conector] {
	return auditoria.Nuevo(auditoria.Caso[EntradaURLPublica, Conector]{
		Accion: "integraciones.configurar_url", Permiso: nucleo.PermIntegracionesConectar, SinEmpresa: true,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaURLPublica) (Conector, error) {
			q := conectorbd.New(t)
			t.FijarEntidad("conector", in.ID)
			t.FijarEmpresa(0)
			var nueva *string
			if in.URLPublica != nil && strings.TrimSpace(*in.URLPublica) != "" {
				// Solo se muestra como enlace en el panel (Iris no la llama): basta con que sea un
				// origen http(s) limpio; nada de javascript: ni credenciales.
				u, err := n.validarOrigen(*in.URLPublica, "urlPublica")
				if err != nil {
					return Conector{}, err
				}
				o := origenDe(u)
				nueva = &o
			}
			antes, err := q.ConectorPorIDParaActualizar(ctx, in.ID)
			if err != nil {
				return Conector{}, err
			}
			if esEliminado(antes) {
				return Conector{}, nucleo.NoEncontrado("")
			}
			if err := nucleo.ExigirVersion(in.Version, antes.Version, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			despues, err := q.CambiarURLPublicaConector(ctx, conectorbd.CambiarURLPublicaConectorParams{UrlPublica: nueva, ID: in.ID, Version: in.Version})
			if err := nucleo.VerificarVersion(err, "conector", in.ID); err != nil {
				return Conector{}, err
			}
			campos := t.RegistrarCambios("conector", in.ID, n.AConector(antes), n.AConector(despues))
			if len(campos) == 0 {
				return n.AConector(despues), nil
			}
			return n.AConector(despues), t.Emitir("conector.actualizado", map[string]any{
				"conector_id": in.ID, "sistema": despues.Sistema, "campos": campos,
			})
		},
	})
}

func nuevoObtenerEnlaces(n *Nucleo) *auditoria.Caso[struct{}, EnlacesExternos] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, EnlacesExternos]{
		// Mismo permiso que ver los datos de Argos (los enlaces llevan a sus fichas): un token o
		// usuario sin clientes.ver no conoce los orígenes de Argos ni de Horus. No es operativa.
		// Con clientes.ver («Ver en …») o con integraciones.abrir_argos (el panel valida contra este
		// origen la URL del autologin Iris → Argos): uno u otro.
		Accion: "integraciones.enlaces", Acceso: auditoria.Autenticado, SinEmpresa: true,
		AuditarExito: soloLecturas[EnlacesExternos],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (EnlacesExternos, error) {
			if p := contexto.PermisosDe(ctx); !p.Tiene(string(nucleo.PermClientesVer)) && !p.Tiene(string(nucleo.PermIntegracionesAbrirArgos)) {
				return EnlacesExternos{}, nucleo.Prohibido("Falta el permiso " + string(nucleo.PermClientesVer) + " o " + string(nucleo.PermIntegracionesAbrirArgos))
			}
			filas, err := conectorbd.New(t).ConectoresActivos(ctx)
			if err != nil {
				return EnlacesExternos{}, err
			}
			// Con solo integraciones.abrir_argos se entrega solo el enlace de Argos (lo que necesita para
			// validar su enlace de autologin): el origen de Horus sigue siendo de clientes.ver.
			todos := contexto.PermisosDe(ctx).Tiene(string(nucleo.PermClientesVer))
			var e EnlacesExternos
			for _, f := range filas {
				enlace := &EnlaceExterno{ConectorID: f.ID, URLPublica: urlPublica(f)}
				switch {
				case f.Sistema == "argosisp":
					e.Argos = enlace
				case f.Sistema == "horus" && todos:
					e.Horus = enlace
				}
			}
			return e, nil
		},
	})
}
