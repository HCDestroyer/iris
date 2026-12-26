package argos

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	conectorbd "github.com/HCDestroyer/iris/apps/api/internal/integracion/conector/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Directorio de clientes entre varios Argos (contrato 0.20.0 §16). Iris habla solo con su Argos (el
// conector activo) y ese pregunta a los otros. Solo lectura y atención.
//
// Lo que aquí se lee NUNCA es un cliente del Argos conectado: el 877 de otro servidor es otra persona que
// el 877 de este. La clave de una ficha es siempre el trío (servidor_uid, empresa.id, cliente_id); nada
// de esto entra en la instantánea integracion.argos_*. El servidor propio se busca por el camino de
// siempre (§2.1) y aquí se rechaza.
//
// El texto buscado no queda en ningún lado: ni en la auditoría, ni en los registros, ni en los errores,
// ni en la idempotencia guardada (SinIdempotenciaDirectorio).

// ContratoDirectorio es el primer contrato con el directorio.
const ContratoDirectorio = "0.20.0"

// PlazoDirectorio es lo que Iris espera a su Argos en una operación del directorio (§16.8), con todas
// sus llamadas. Sin reintentos.
const PlazoDirectorio = 4 * time.Second

// Topes de §16.4.
const (
	minTextoDirectorio     = 3
	maxTextoDirectorio     = 100
	maxLimiteDirectorio    = 20
	maxServidoresPorPedido = 20
)

// Niveles de una ficha.
const (
	NivelDirectorioBasica    = "basica"
	NivelDirectorioServicios = "servicios"
)

// Rutas de Iris del directorio.
const rutaDirectorio = "/api/v1/directorio/"

// CodigoClienteExternoNoExiste: el servidor dueño confirmó que la ficha ya no existe (404
// cliente_no_encontrado). Es el único error con el que se anonimiza una copia.
const CodigoClienteExternoNoExiste = "cliente_externo_no_encontrado"

// CodigoClienteExternoFueraDeEmpresa: el cliente existe en su servidor, pero ya no en esa empresa (404
// cliente_fuera_de_empresa, 0.20.1). La copia se conserva.
const CodigoClienteExternoFueraDeEmpresa = "cliente_externo_fuera_de_empresa"

// SinIdempotenciaDirectorio: buscar y leer son POST solo para que el texto no vaya en la URL. Son
// lecturas: su petición y su respuesta (datos personales de otro servidor) no se guardan aunque llegue una
// Idempotency-Key.
func SinIdempotenciaDirectorio(r *http.Request) bool {
	return strings.HasPrefix(r.URL.Path, rutaDirectorio)
}

// SoloPersonaDirectorio: el directorio es de personas con su sesión. El asistente de IA, los usuarios de
// integración y los tokens de API (también el de un admin) quedan fuera aunque su rol tenga
// clientes.directorio.
func SoloPersonaDirectorio(ctx context.Context) error {
	if a := contexto.ActorDe(ctx); a.Tipo != contexto.ActorUsuario || a.ID == 0 {
		return soloPersonas("Buscar o leer clientes de otros servidores Argos")
	}
	return nil
}

// Tipos de la API ---------------------------------------------------------------------------------

// ServidorDirectorio es otro servidor Argos en el que la persona puede buscar.
type ServidorDirectorio struct {
	ID          int64     `json:"id" doc:"Id de la conexión en el Argos conectado: vale solo para esta sesión (para servidores[] y «Reintentar»)"`
	ServidorUID uuid.UUID `json:"servidorUid" doc:"Identidad estable del servidor"`
	Nombre      string    `json:"nombre"`
	NivelMaximo *string   `json:"nivelMaximo" nullable:"true" enum:"resultado,basica,servicios" doc:"Hasta dónde puede leer la persona; una empresa concreta puede permitir menos. null = Argos no lo dijo"`
	Estado      *string   `json:"estado" nullable:"true" enum:"ok,sin_respuesta,sin_acceso,incompatible,en_pausa" doc:"El último conocido; null si nadie lo ha consultado"`
}

// Motivos por los que el directorio no está disponible.
const (
	MotivoSinConector       = "sin_conector"
	MotivoContrato          = "contrato"
	MotivoCapacidad         = "capacidad_apagada"
	MotivoSinVinculo        = "sin_vinculo"
	MotivoUsuarioInactivo   = "usuario_inactivo"
	MotivoSinPermisoArgos   = "sin_permiso_argos"
	MotivoSinAlcance        = "sin_alcance"
	MotivoSinOtros          = "sin_otros_servidores"
	MotivoIrisApagado       = "iris_apagado"
	MotivoArgosNoResponde   = "argos_no_disponible"
	MotivoDirectorioRechazo = "argos_rechazo"
	motivoServidorPropio    = "cliente_propio"
	estadoServidorOK        = "ok"
	estadoSinRespuesta      = "sin_respuesta"
	motivoServidorError     = "error"
	motivoServidorLimite    = "limite"
	motivoServidorCambiado  = "uid_cambiado"
)

// DisponibilidadDirectorio dice si la persona puede buscar en otros servidores o por qué no.
type DisponibilidadDirectorio struct {
	Disponible bool                 `json:"disponible"`
	Motivo     *string              `json:"motivo" nullable:"true" enum:"sin_conector,contrato,capacidad_apagada,sin_vinculo,usuario_inactivo,sin_permiso_argos,sin_alcance,sin_otros_servidores,iris_apagado,argos_no_disponible,argos_rechazo" doc:"null si está disponible. sin_conector, contrato y capacidad_apagada: la instalación no lo tiene (no mostrar la opción); los demás: mostrar detalle"`
	Detalle    *string              `json:"detalle" nullable:"true" doc:"Qué hacer, para mostrar"`
	Servidores []ServidorDirectorio `json:"servidores" doc:"Los otros servidores (nunca el del Argos conectado)"`
}

// EmpresaDirectorio es la empresa en ese servidor.
type EmpresaDirectorio struct {
	ID     int64  `json:"id" doc:"Id en ese servidor: no es una empresa de Iris"`
	Nombre string `json:"nombre"`
}

// ClienteDirectorio es una fila de la búsqueda.
type ClienteDirectorio struct {
	ServidorID            int64             `json:"servidorId"`
	ServidorUID           uuid.UUID         `json:"servidorUid"`
	ServidorNombre        string            `json:"servidorNombre"`
	Empresa               EmpresaDirectorio `json:"empresa"`
	ClienteID             int64             `json:"clienteId" doc:"Id en ese servidor: NO es un cliente del Argos conectado. La ficha se identifica con (servidorUid, empresa.id, clienteId)"`
	Codigo                string            `json:"codigo"`
	Nombre                string            `json:"nombre"`
	Tipo                  *string           `json:"tipo" nullable:"true" enum:"persona,empresa"`
	EstadoGeneral         *string           `json:"estadoGeneral" nullable:"true" enum:"suspendido,limitado,pendiente_instalacion,activo,retirado,sin_servicios"`
	ServiciosTotal        int64             `json:"serviciosTotal"`
	ServiciosTotalCliente int64             `json:"serviciosTotalCliente"`
	Zona                  *string           `json:"zona" nullable:"true"`
	Municipio             *string           `json:"municipio" nullable:"true"`
	TelefonoFinal         *string           `json:"telefonoFinal" nullable:"true" doc:"Los últimos 4 dígitos"`
	Coincidencia          *string           `json:"coincidencia" nullable:"true" enum:"nombre,telefono,codigo"`
	Grupo                 *int64            `json:"grupo" nullable:"true" doc:"Vale solo dentro de esta respuesta"`
	GrupoTipo             *string           `json:"grupoTipo" nullable:"true" enum:"misma_ficha,misma_persona,misma_empresa,posible"`
}

// ServidorConsultado es cómo respondió cada servidor.
type ServidorConsultado struct {
	ID          int64     `json:"id"`
	ServidorUID uuid.UUID `json:"servidorUid"`
	Nombre      string    `json:"nombre"`
	Estado      string    `json:"estado" enum:"ok,sin_respuesta,sin_acceso,incompatible,en_pausa"`
	Motivo      *string   `json:"motivo" nullable:"true" enum:"timeout,error,limite,credencial_revocada,no_expuesto,uid_cambiado,version,circuito_abierto"`
	Resultados  *int64    `json:"resultados" nullable:"true" doc:"Filas que se muestran de ese servidor; null si no respondió"`
	Truncado    bool      `json:"truncado" doc:"Hay más: afinar la búsqueda"`
}

// ResultadoDirectorio es la respuesta de la búsqueda.
type ResultadoDirectorio struct {
	Data       []ClienteDirectorio  `json:"data"`
	Servidores []ServidorConsultado `json:"servidores"`
	Completa   bool                 `json:"completa" doc:"false: falta al menos un servidor (o una fila que Iris no entendió). Nunca mostrar «sin resultados» ni un total como completos: mostrar lo que llegó, qué servidores faltan y «Reintentar»"`
}

// ServicioDirectorio es un servicio de la ficha.
type ServicioDirectorio struct {
	ID        int64   `json:"id" doc:"Id en ese servidor"`
	Codigo    string  `json:"codigo"`
	Tipo      *string `json:"tipo" nullable:"true"`
	Estado    *string `json:"estado" nullable:"true" enum:"pendiente_instalacion,activo,limitado,suspendido,retirado"`
	Plan      *string `json:"plan" nullable:"true"`
	Direccion *string `json:"direccion" nullable:"true"`
	Desde     *string `json:"desde" nullable:"true" format:"date"`
}

// FichaDirectorio es una ficha leída en vivo. Iris no la guarda: un ticket guarda solo la copia mínima de
// §16.1 (soporte.ticket_cliente_externo), sin direcciones.
type FichaDirectorio struct {
	ServidorUID    uuid.UUID            `json:"servidorUid"`
	ServidorNombre string               `json:"servidorNombre"`
	Empresa        EmpresaDirectorio    `json:"empresa"`
	Nivel          string               `json:"nivel" enum:"basica,servicios"`
	ClienteID      int64                `json:"clienteId" doc:"Id en ese servidor: NO es un cliente del Argos conectado"`
	Codigo         string               `json:"codigo"`
	Nombre         string               `json:"nombre"`
	Tipo           *string              `json:"tipo" nullable:"true" enum:"persona,empresa"`
	EstadoGeneral  *string              `json:"estadoGeneral" nullable:"true" enum:"suspendido,limitado,pendiente_instalacion,activo,retirado,sin_servicios"`
	ServiciosTotal int64                `json:"serviciosTotal"`
	Zona           *string              `json:"zona" nullable:"true"`
	Municipio      *string              `json:"municipio" nullable:"true"`
	Telefono       *string              `json:"telefono" nullable:"true"`
	Movil          *string              `json:"movil" nullable:"true"`
	Correo         *string              `json:"correo" nullable:"true"`
	Direccion      *string              `json:"direccion" nullable:"true" doc:"Solo en vivo: Iris no la guarda"`
	Referencia     *string              `json:"referencia" nullable:"true" doc:"Solo en vivo: Iris no la guarda"`
	Servicios      []ServicioDirectorio `json:"servicios" nullable:"true" doc:"null con nivel basica"`
	LeidoEn        time.Time            `json:"leidoEn"`
	// TraeTelefono y TraeCorreo: la lectura traía el campo (aunque fuera null). Sin él, quien tiene una
	// copia conserva lo que sabía.
	TraeTelefono bool `json:"-"`
	TraeCorreo   bool `json:"-"`
}

// RefClienteExterno es el trío que identifica una ficha de otro servidor.
type RefClienteExterno struct {
	ServidorUID string `json:"servidorUid" format:"uuid" doc:"servidorUid de la búsqueda"`
	EmpresaID   int64  `json:"empresaId" minimum:"1" maximum:"999999999999999999" doc:"empresa.id de la búsqueda (la empresa en ese servidor)"`
	ClienteID   int64  `json:"clienteId" minimum:"1" maximum:"999999999999999999" doc:"clienteId de la búsqueda (el cliente en ese servidor)"`
}

// EntradaBuscarDirectorio es la entrada de la búsqueda. El texto nunca se audita: esta estructura no
// llega a ningún caso de uso auditado.
type EntradaBuscarDirectorio struct {
	Q          string  `json:"q" auditoria:"sensible" doc:"Nombre, teléfono o código; de 3 a 100 caracteres. Nunca queda guardado"`
	Servidores []int64 `json:"servidores,omitempty" doc:"Ids de GET /directorio/servidores; sin él, todos los otros servidores. «Reintentar» manda solo el que falló"`
	Limite     int64   `json:"limite,omitempty" doc:"Filas por servidor, de 1 a 20 (20 por defecto)"`
}

// EntradaLeerDirectorio es la entrada de la lectura.
type EntradaLeerDirectorio struct {
	RefClienteExterno
	Nivel string `json:"nivel,omitempty" enum:"basica,servicios" doc:"Sin él, el mayor que la persona pueda leer (servicios y, si no, basica)"`
}

// Validación de lo que llega de Argos --------------------------------------------------------------

var (
	reTelefonoFinal = regexp.MustCompile(`^[0-9]{4}$`)
	reFechaCorta    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

	nivelesDirectorio     = []string{"resultado", NivelDirectorioBasica, NivelDirectorioServicios}
	estadosServidor       = []string{estadoServidorOK, estadoSinRespuesta, "sin_acceso", "incompatible", "en_pausa"}
	motivosServidor       = []string{"timeout", motivoServidorError, motivoServidorLimite, "credencial_revocada", "no_expuesto", motivoServidorCambiado, "version", "circuito_abierto"}
	estadosServicioRemoto = []string{"pendiente_instalacion", "activo", "limitado", "suspendido", "retirado"}
	estadosGenerales      = append(slices.Clone(estadosServicioRemoto), "sin_servicios")
)

const maxIDRemoto = 999_999_999_999_999_999 // ^[1-9]\d{0,17}$

func idRemoto(v int64) bool { return v > 0 && v <= maxIDRemoto }

// uidRemoto acepta solo la forma con guiones de un UUID que no sea cero.
func uidRemoto(s string) (uuid.UUID, bool) {
	if len(s) != 36 {
		return uuid.UUID{}, false
	}
	u, err := uuid.Parse(s)
	return u, err == nil && u != uuid.UUID{}
}

func conControl(s string) bool { return strings.ContainsFunc(s, unicode.IsControl) }

// textoRemoto recorta el texto a maximo; vacío o con caracteres de control = nil (no se guarda).
func textoRemoto(s *string, maximo int) *string {
	if s == nil {
		return nil
	}
	v := strings.TrimSpace(*s)
	if v == "" || conControl(v) {
		return nil
	}
	v = recortarRunas(v, maximo)
	return &v
}

// textoLibreRemoto es textoRemoto para direcciones: los saltos de línea valen como espacios.
func textoLibreRemoto(s *string, maximo int) *string {
	if s == nil {
		return nil
	}
	v := strings.Join(strings.Fields(*s), " ")
	return textoRemoto(&v, maximo)
}

// enumRemoto: un valor que esta versión no conoce es nil.
func enumRemoto(s *string, valores []string) *string {
	if s == nil || !slices.Contains(valores, *s) {
		return nil
	}
	return s
}

type empresaRemota struct {
	ID     int64   `json:"id"`
	Nombre *string `json:"nombre"`
	EsDemo *bool   `json:"es_demo"`
}

type zonaRemota struct {
	Nombre *string `json:"nombre"`
}

func (z *zonaRemota) texto() *string {
	if z == nil {
		return nil
	}
	return textoRemoto(z.Nombre, 120)
}

type servidorRemoto struct {
	ID          int64   `json:"id"`
	ServidorUID string  `json:"servidor_uid"`
	Nombre      *string `json:"nombre"`
	// Propio: sin el campo no se sabe si es el conectado; se trata como propio (falla cerrado).
	Propio      *bool   `json:"propio"`
	NivelMaximo *string `json:"nivel_maximo"`
	Estado      *string `json:"estado"`
	Motivo      *string `json:"motivo"`
	Truncado    bool    `json:"truncado"`
}

type filaRemota struct {
	ServidorID            int64         `json:"servidor_id"`
	ServidorUID           string        `json:"servidor_uid"`
	Empresa               empresaRemota `json:"empresa"`
	ClienteID             int64         `json:"cliente_id"`
	Codigo                *string       `json:"codigo"`
	Nombre                *string       `json:"nombre"`
	Tipo                  *string       `json:"tipo"`
	EstadoGeneral         *string       `json:"estado_general"`
	ServiciosTotal        int64         `json:"servicios_total"`
	ServiciosTotalCliente int64         `json:"servicios_total_cliente"`
	Zona                  *zonaRemota   `json:"zona"`
	Municipio             *string       `json:"municipio"`
	TelefonoFinal         *string       `json:"telefono_final"`
	Coincidencia          *string       `json:"coincidencia"`
	Grupo                 *int64        `json:"grupo"`
	GrupoTipo             *string       `json:"grupo_tipo"`
}

// opcionalRemoto distingue un campo que no vino (el nivel no lo da) de uno que vino en null (no tiene).
type opcionalRemoto struct {
	valor *string
	vino  bool
}

// UnmarshalJSON implementa json.Unmarshaler (también se llama con null).
func (o *opcionalRemoto) UnmarshalJSON(b []byte) error {
	o.vino = true
	return json.Unmarshal(b, &o.valor)
}

type fichaRemota struct {
	ServidorUID string        `json:"servidor_uid"`
	Empresa     empresaRemota `json:"empresa"`
	Nivel       string        `json:"nivel"`
	Cliente     struct {
		ID             int64          `json:"id"`
		Codigo         *string        `json:"codigo"`
		Nombre         *string        `json:"nombre"`
		Tipo           *string        `json:"tipo"`
		EstadoGeneral  *string        `json:"estado_general"`
		ServiciosTotal int64          `json:"servicios_total"`
		Zona           *zonaRemota    `json:"zona"`
		Municipio      *string        `json:"municipio"`
		Telefono       opcionalRemoto `json:"telefono"`
		Movil          opcionalRemoto `json:"movil"`
		Email          opcionalRemoto `json:"email"`
		Direccion      *string        `json:"direccion"`
		Referencia     *string        `json:"referencia"`
	} `json:"cliente"`
	Servicios []struct {
		ID           int64   `json:"id"`
		Codigo       *string `json:"codigo"`
		TipoServicio *string `json:"tipo_servicio"`
		Estado       *string `json:"estado"`
		Plan         *struct {
			Nombre *string `json:"nombre"`
		} `json:"plan"`
		Direccion *string `json:"direccion"`
		Desde     *string `json:"desde"`
	} `json:"servicios"`
}

func correoRemoto(s *string) *string {
	v := textoRemoto(s, 254)
	if v == nil || len(*v) != len(strings.TrimSpace(*s)) || strings.Count(*v, "@") != 1 || strings.ContainsAny(*v, " <>,;") {
		return nil
	}
	c := strings.ToLower(*v)
	return &c
}

// respuestaInesperada: Argos respondió algo fuera del contrato. Nunca dice qué.
func respuestaInesperada() *nucleo.Problema {
	return conector.Rechazo(Remoto, "Argos respondió algo que Iris no reconoce en el directorio de clientes; avisa a un administrador")
}

// problemaDirectorio traduce los errores de §16.7 a lo que ve la persona, con qué hacer. Nunca copia
// texto de Argos ni lo registra: solo el status y el código.
func problemaDirectorio(ctx context.Context, err error) error {
	var er *ErrorArgos
	if !errors.As(err, &er) {
		return err
	}
	prohibido := func(codigo, titulo, detalle string) error {
		return nucleo.NuevoProblema(http.StatusForbidden, codigo, titulo, detalle)
	}
	switch {
	case er.Bloqueado():
		return Problema(err)
	case er.Ilegible:
		return respuestaInesperada()
	case er.Status == http.StatusForbidden:
		switch er.Codigo {
		case "actor_ia_no_permitido", "actor_no_permitido":
			return soloPersonas("Buscar o leer clientes de otros servidores Argos")
		case "actor_sin_vinculo":
			return nucleo.Conflicto("argos_sin_vinculo", "Vincula tu usuario de Argos para buscar en otros servidores («Vincular mi usuario de Argos» en tu cuenta)")
		case "actor_inactivo":
			return prohibido("argos_usuario_inactivo", "Usuario de Argos inactivo", "Tu usuario de Argos está inactivo: pide a un administrador de Argos que lo active")
		case "actor_sin_permiso":
			return prohibido("argos_sin_permiso", "Sin permiso en Argos", "Tu usuario de Argos no tiene el permiso directorio.buscar: pídelo a un administrador de Argos")
		case "sin_alcance_directorio":
			return prohibido("directorio_sin_alcance", "Sin servidores asignados", "Tu usuario de Argos no tiene servidores asignados en el directorio: pide a un administrador de Argos que te dé el alcance")
		case "fuera_de_alcance":
			return prohibido("directorio_fuera_de_alcance", "Fuera de tu alcance", "Ese servidor o esa empresa ya no están en tu alcance del directorio: pide acceso a un administrador de Argos")
		case "nivel_no_permitido":
			return prohibido("directorio_nivel_no_permitido", "Nivel no permitido", "Tu alcance en ese servidor no permite ver estos datos del cliente: pide a un administrador de Argos un nivel mayor")
		}
	case er.Status == http.StatusNotFound && er.ProblemJSON && er.Codigo == "cliente_no_encontrado":
		return nucleo.NuevoProblema(http.StatusNotFound, CodigoClienteExternoNoExiste, "El cliente ya no existe",
			"Ese cliente ya no existe en su servidor")
	case er.Status == http.StatusNotFound && er.ProblemJSON && er.Codigo == "cliente_fuera_de_empresa":
		return nucleo.NuevoProblema(http.StatusNotFound, CodigoClienteExternoFueraDeEmpresa, "El cliente ya no está en esa empresa",
			"Ese cliente ya no está en esa empresa de su servidor: búscalo otra vez, puede aparecer en otra")
	case er.Status == http.StatusConflict && er.Codigo == "iris_apagado":
		return IrisApagado()
	case er.Status == http.StatusUnprocessableEntity && er.Codigo == CodigoCapacidadNoDisponible:
		return directorioNoDisponible(MotivoCapacidad)
	case er.Status == http.StatusUnprocessableEntity && slices.Contains(er.Reglas, "servidor_no_disponible"):
		return nucleo.ReglaNegocio("directorio_servidor_no_disponible", "Uno de los servidores ya no está en tu alcance: vuelve a abrir la búsqueda")
	case er.Status == http.StatusTooManyRequests:
		detalle := "Hiciste demasiadas búsquedas en otros servidores; espera un momento"
		if er.Extensiones["alcance"] == "conector" {
			detalle = "Entre todos se hicieron demasiadas búsquedas en otros servidores; espera un momento"
		}
		return nucleo.DemasiadosIntentos("limite_busquedas", detalle, er.ReintentarEn())
	case er.Status == http.StatusServiceUnavailable && er.Codigo == "servidor_no_disponible":
		return servidorNoDisponible(er.Servidor)
	case er.Caido():
		return NoDisponible()
	}
	slog.WarnContext(ctx, "argos: el directorio rechazó la petición", "status", er.Status, "codigo", er.Codigo)
	if er.Status == http.StatusUnauthorized || er.Status == http.StatusForbidden {
		return nucleo.NuevoProblema(http.StatusBadGateway, "argos_sin_permiso", "Argos rechazó la credencial",
			"El conector de Iris no puede usar el directorio en Argos: pide a un administrador que revise la conexión")
	}
	return conector.Rechazo(Remoto, "Argos no aceptó la petición al directorio (HTTP "+strconv.Itoa(er.Status)+")")
}

// servidorNoDisponible: el servidor dueño no dejó leer.
func servidorNoDisponible(s *conector.ServidorProblema) *nucleo.Problema {
	detalle := "El servidor del cliente no respondió; vuelve a intentar en unos minutos"
	if s != nil {
		switch {
		case s.Motivo == motivoServidorCambiado:
			detalle = "Ese servidor ya no es el que Iris conocía: pide a un administrador de Argos que revise su conexión"
		case s.Estado == "sin_acceso":
			detalle = "El servidor del cliente ya no deja consultarlo: avisa a un administrador de Argos"
		case s.Estado == "incompatible":
			detalle = "El servidor del cliente tiene una versión de Argos que no es compatible: avisa a un administrador de Argos"
		}
	}
	return nucleo.NuevoProblema(http.StatusServiceUnavailable, "directorio_servidor_sin_respuesta", "Servidor no disponible", detalle)
}

var detallesDirectorio = map[string]string{
	MotivoSinConector: "No hay un conector con ArgosISP activo",
	MotivoContrato:    "Buscar en otros servidores necesita que Iris y Argos hablen el contrato " + ContratoDirectorio + ": hay que actualizarlos",
	MotivoCapacidad:   "El Argos conectado no tiene encendido el directorio de clientes: lo enciende un administrador de Argos",
	MotivoSinOtros:    "Tu usuario de Argos no tiene otros servidores en su alcance: pide acceso a un administrador de Argos",
}

func directorioNoDisponible(motivo string) *nucleo.Problema {
	return nucleo.ReglaNegocio("directorio_no_disponible", detallesDirectorio[motivo])
}

// Conector y llamadas ------------------------------------------------------------------------------

// previoDirectorio es lo que se comprueba en Iris antes de llamar a Argos.
type previoDirectorio struct {
	conector conector.Leido
	usuario  int64
	// demo: la empresa activa es de prueba.
	demo bool
	// motivo: por qué la instalación no tiene el directorio ("" = lo tiene).
	motivo string
}

// motivoInstalacion: por qué este conector no tiene el directorio ("" = lo tiene).
func motivoInstalacion(c conectorbd.IntegracionConectore) string {
	switch {
	case !conector.VersionAlMenos(c.ContratoRemoto, ContratoDirectorio) || !conector.VersionAlMenos(c.ContratoInformado, ContratoDirectorio):
		return MotivoContrato
	case c.CapacidadDirectorio == nil || !*c.CapacidadDirectorio:
		return MotivoCapacidad
	}
	return ""
}

// HayDirectorio dice si la instalación tiene el directorio, solo con lo que hay en la base: no llama a
// Argos ni descifra el token. Es lo que enciende la entrada del menú (GET /yo); quién puede buscar de
// verdad lo comprueban las rutas del directorio.
func (m *Modulo) HayDirectorio(ctx context.Context, q conector.DBTX) (bool, error) {
	c, err := conectorbd.New(q).ConectorActivo(ctx, Sistema)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil && motivoInstalacion(c) == "", err
}

// previoDirectorio falla cerrado: hace falta un conector activo, que los dos lados hablen el contrato 0.20.0 (el
// token de Iris recibe directorio.buscar solo cuando Iris lo informa, §16.2) y la marca
// directorio_clientes en true.
func (m *Modulo) previoDirectorio(ctx context.Context, t *auditoria.Tx) (previoDirectorio, error) {
	if err := SoloPersonaDirectorio(ctx); err != nil {
		return previoDirectorio{}, err
	}
	r := previoDirectorio{usuario: contexto.ActorDe(ctx).ID}
	c, err := m.conectorActivo(ctx, t)
	var p *nucleo.Problema
	if errors.As(err, &p) && p.Codigo() == "conector_apagado" {
		r.motivo = MotivoSinConector
		return r, nil
	}
	if err != nil {
		return r, err
	}
	r.conector, r.motivo = c, motivoInstalacion(c.IntegracionConectore)
	if e := contexto.EmpresaDe(ctx); e != 0 {
		if err := t.QueryRow(ctx, `SELECT demo FROM nucleo.empresas WHERE id = $1`, e).Scan(&r.demo); err != nil {
			return r, err
		}
	}
	return r, nil
}

func (m *Modulo) casoPrevioDirectorio(accion string) *auditoria.Caso[struct{}, previoDirectorio] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, previoDirectorio]{
		Accion: accion, Permiso: nucleo.PermClientesDirectorio, AuditarExito: soloLecturas[previoDirectorio],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (previoDirectorio, error) {
			return m.previoDirectorio(ctx, t)
		},
	})
}

// mismaClase: una empresa de prueba solo ve clientes de empresas de prueba, y una real solo de reales. Sin
// la marca, la empresa remota cuenta como real.
func (p previoDirectorio) mismaClase(e empresaRemota) bool {
	return (e.EsDemo != nil && *e.EsDemo) == p.demo
}

func (m *Modulo) clienteDirectorio(p previoDirectorio) *conector.Cliente {
	return m.clienteDe(p.conector).ConCabecera(CabeceraActor, "usuario:"+strconv.FormatInt(p.usuario, 10))
}

// servidoresAjenos lee GET /directorio/servidores (§16.5 bis) y separa los otros servidores del propio.
func servidoresAjenos(ctx context.Context, cli *conector.Cliente) (ajenos []ServidorDirectorio, propios []uuid.UUID, err error) {
	var r struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := cli.Pedir(ctx, http.MethodGet, "/directorio/servidores", nil, nil, false, &r); err != nil {
		return nil, nil, problemaDirectorio(ctx, err)
	}
	for _, crudo := range r.Data {
		var s servidorRemoto
		if json.Unmarshal(crudo, &s) != nil {
			continue
		}
		uid, ok := uidRemoto(s.ServidorUID)
		if !ok {
			continue
		}
		if s.Propio == nil || *s.Propio {
			propios = append(propios, uid)
			continue
		}
		nombre := textoRemoto(s.Nombre, 120)
		if !idRemoto(s.ID) || nombre == nil {
			continue
		}
		ajenos = append(ajenos, ServidorDirectorio{ID: s.ID, ServidorUID: uid, Nombre: *nombre,
			NivelMaximo: enumRemoto(s.NivelMaximo, nivelesDirectorio), Estado: enumRemoto(s.Estado, estadosServidor)})
	}
	// Un uid que además viene como propio es el Argos conectado: nunca se trata como otro servidor.
	ajenos = slices.DeleteFunc(ajenos, func(s ServidorDirectorio) bool { return slices.Contains(propios, s.ServidorUID) })
	return ajenos, propios, nil
}

// Servidores disponibles ----------------------------------------------------------------------------

// ServidoresDirectorio dice si la persona puede buscar en otros servidores, y en cuáles.
type ServidoresDirectorio struct {
	m      *Modulo
	previo *auditoria.Caso[struct{}, previoDirectorio]
}

func nuevoServidoresDirectorio(m *Modulo) *ServidoresDirectorio {
	return &ServidoresDirectorio{m: m, previo: m.casoPrevioDirectorio("clientes.ver_directorio")}
}

// motivoDeProblema: el motivo de DisponibilidadDirectorio para un problema del directorio.
var motivoDeProblema = map[string]string{
	"argos_sin_vinculo": MotivoSinVinculo, "argos_usuario_inactivo": MotivoUsuarioInactivo, "argos_sin_permiso": MotivoSinPermisoArgos,
	"directorio_sin_alcance": MotivoSinAlcance, "directorio_no_disponible": MotivoCapacidad, "iris_apagado": MotivoIrisApagado,
	"argos_no_disponible": MotivoArgosNoResponde,
}

// Ejecutar no falla por lo que diga Argos: lo devuelve como motivo.
func (k *ServidoresDirectorio) Ejecutar(ctx context.Context) (DisponibilidadDirectorio, error) {
	no := func(motivo, detalle string) DisponibilidadDirectorio {
		return DisponibilidadDirectorio{Motivo: &motivo, Detalle: &detalle, Servidores: []ServidorDirectorio{}}
	}
	pre, err := k.previo.Ejecutar(ctx, struct{}{})
	if err != nil {
		return DisponibilidadDirectorio{}, err
	}
	if pre.motivo != "" {
		return no(pre.motivo, detallesDirectorio[pre.motivo]), nil
	}
	cx, cancelar := context.WithTimeout(ctx, PlazoDirectorio)
	defer cancelar()
	ajenos, _, err := servidoresAjenos(cx, k.m.clienteDirectorio(pre))
	var p *nucleo.Problema
	switch {
	case errors.As(err, &p):
		motivo := MotivoDirectorioRechazo
		if x, ok := motivoDeProblema[p.Codigo()]; ok && (p.Codigo() != "argos_sin_permiso" || p.Status == http.StatusForbidden) {
			motivo = x
		}
		return no(motivo, p.Detail), nil
	case err != nil:
		return DisponibilidadDirectorio{}, err
	case len(ajenos) == 0:
		return no(MotivoSinOtros, detallesDirectorio[MotivoSinOtros]), nil
	}
	return DisponibilidadDirectorio{Disponible: true, Servidores: ajenos}, nil
}

// Buscar --------------------------------------------------------------------------------------------

// BuscarDirectorio reparte la búsqueda (la reparte el Argos conectado) en los otros servidores.
type BuscarDirectorio struct {
	m         *Modulo
	previo    *auditoria.Caso[struct{}, previoDirectorio]
	registrar *auditoria.Caso[busquedaAuditada, struct{}]
}

// busquedaAuditada es lo único que queda de una búsqueda (§16.8): qué servidores, cómo respondieron y
// cuántas filas. Nunca el texto ni los clientes.
type busquedaAuditada struct {
	Servidores []servidorAuditado `json:"servidores"`
	Limite     int64              `json:"limite"`
	Completa   bool               `json:"completa"`
	err        error
}

type servidorAuditado struct {
	ID          int64     `json:"id"`
	ServidorUID uuid.UUID `json:"servidor_uid"`
	Estado      string    `json:"estado,omitempty"`
	Motivo      *string   `json:"motivo,omitempty"`
	Resultados  *int64    `json:"resultados,omitempty"`
}

func nuevoBuscarDirectorio(m *Modulo) *BuscarDirectorio {
	return &BuscarDirectorio{m: m, previo: m.casoPrevioDirectorio("clientes.buscar_directorio"),
		registrar: auditoria.Nuevo(auditoria.Caso[busquedaAuditada, struct{}]{
			Accion: "clientes.buscar_directorio", Permiso: nucleo.PermClientesDirectorio,
			Logica: func(ctx context.Context, _ *auditoria.Tx, in busquedaAuditada) (struct{}, error) {
				if err := SoloPersonaDirectorio(ctx); err != nil {
					return struct{}{}, err
				}
				return struct{}{}, in.err
			},
		})}
}

// validarBusqueda: los mensajes nunca repiten el texto.
func validarBusqueda(in EntradaBuscarDirectorio) (EntradaBuscarDirectorio, error) {
	campo := func(c, msg, regla string) error {
		return nucleo.Validacion(nucleo.ErrorCampo{Field: c, Message: msg, Rule: regla})
	}
	in.Q = strings.TrimSpace(in.Q)
	n := len([]rune(in.Q))
	switch {
	case n < minTextoDirectorio:
		return in, campo("q", "Escribe al menos 3 caracteres", "min_length")
	case n > maxTextoDirectorio:
		return in, campo("q", "Escribe como mucho 100 caracteres", "max_length")
	case conControl(in.Q):
		return in, campo("q", "Tiene caracteres que no se pueden buscar", "caracteres")
	}
	if in.Limite == 0 {
		in.Limite = maxLimiteDirectorio
	}
	if in.Limite < 1 || in.Limite > maxLimiteDirectorio {
		return in, campo("limite", "De 1 a 20", "range")
	}
	if len(in.Servidores) > maxServidoresPorPedido || slices.ContainsFunc(in.Servidores, func(v int64) bool { return !idRemoto(v) }) {
		return in, campo("servidores", "Hasta 20 ids de servidores", "servidores")
	}
	in.Servidores = slices.Clone(in.Servidores)
	slices.Sort(in.Servidores)
	in.Servidores = slices.Compact(in.Servidores)
	return in, nil
}

// Ejecutar busca y audita (también si Argos rechazó la búsqueda).
func (k *BuscarDirectorio) Ejecutar(ctx context.Context, in EntradaBuscarDirectorio) (ResultadoDirectorio, error) {
	pre, err := k.previo.Ejecutar(ctx, struct{}{})
	if err != nil {
		return ResultadoDirectorio{}, err
	}
	in, err = validarBusqueda(in)
	aud := busquedaAuditada{Servidores: []servidorAuditado{}, Limite: in.Limite}
	var r ResultadoDirectorio
	if err == nil {
		r, err = k.buscar(ctx, pre, in, &aud)
	}
	aud.Completa, aud.err = r.Completa, err
	if _, errAud := k.registrar.Ejecutar(ctx, aud); errAud != nil {
		return ResultadoDirectorio{}, errAud
	}
	return r, nil
}

func (k *BuscarDirectorio) buscar(ctx context.Context, pre previoDirectorio, in EntradaBuscarDirectorio, aud *busquedaAuditada) (ResultadoDirectorio, error) {
	var cero ResultadoDirectorio
	if pre.motivo != "" {
		return cero, directorioNoDisponible(pre.motivo)
	}
	cx, cancelar := context.WithTimeout(ctx, PlazoDirectorio)
	defer cancelar()
	cli := k.m.clienteDirectorio(pre)
	ajenos, _, err := servidoresAjenos(cx, cli)
	if err != nil {
		return cero, err
	}
	if len(in.Servidores) > 0 {
		// Un id propio, desconocido o fuera del alcance: el mismo error (no se dice cuál existe).
		for _, id := range in.Servidores {
			if !slices.ContainsFunc(ajenos, func(s ServidorDirectorio) bool { return s.ID == id }) {
				return cero, nucleo.ReglaNegocio("directorio_servidor_no_disponible", "Uno de los servidores ya no está en tu alcance: vuelve a abrir la búsqueda")
			}
		}
		ajenos = slices.DeleteFunc(ajenos, func(s ServidorDirectorio) bool { return !slices.Contains(in.Servidores, s.ID) })
	}
	if len(ajenos) == 0 {
		return cero, directorioNoDisponible(MotivoSinOtros)
	}
	// El contrato admite 20 servidores por petición: los que no caben salen como no consultados.
	pedidos := ajenos[:min(len(ajenos), maxServidoresPorPedido)]
	ids := make([]int64, 0, len(pedidos))
	for _, s := range pedidos {
		ids = append(ids, s.ID)
		aud.Servidores = append(aud.Servidores, servidorAuditado{ID: s.ID, ServidorUID: s.ServidorUID})
	}
	var crudo struct {
		Data       []json.RawMessage `json:"data"`
		Servidores []json.RawMessage `json:"servidores"`
		Completa   bool              `json:"completa"`
	}
	cuerpo := map[string]any{"q": in.Q, "servidores": ids, "limite": in.Limite}
	if err := cli.Pedir(cx, http.MethodPost, "/directorio/buscar", nil, cuerpo, false, &crudo); err != nil {
		return cero, problemaDirectorio(ctx, err)
	}
	r := armarResultado(pre, ajenos, len(pedidos), in.Limite, crudo.Data, crudo.Servidores, crudo.Completa)
	aud.Servidores = aud.Servidores[:0]
	for _, s := range r.Servidores {
		aud.Servidores = append(aud.Servidores, servidorAuditado{ID: s.ID, ServidorUID: s.ServidorUID, Estado: s.Estado, Motivo: s.Motivo, Resultados: s.Resultados})
	}
	return r, nil
}

// armarResultado valida la respuesta de §16.4 contra lo que se pidió: solo filas de los servidores
// pedidos (id y uid), con su trío completo. Lo que no se entiende se descarta y la búsqueda deja de ser
// completa.
func armarResultado(pre previoDirectorio, ajenos []ServidorDirectorio, consultados int, limite int64, filas, servidores []json.RawMessage, completa bool) ResultadoDirectorio {
	r := ResultadoDirectorio{Data: []ClienteDirectorio{}, Servidores: make([]ServidorConsultado, 0, len(ajenos)), Completa: completa}
	porID := map[int64]int{}
	for i, s := range ajenos {
		x := ServidorConsultado{ID: s.ID, ServidorUID: s.ServidorUID, Nombre: s.Nombre, Estado: estadoSinRespuesta}
		motivo := motivoServidorError
		if i >= consultados {
			motivo = motivoServidorLimite
		}
		x.Motivo = &motivo
		r.Servidores = append(r.Servidores, x)
		porID[s.ID] = i
	}
	for _, crudo := range servidores {
		var s servidorRemoto
		if json.Unmarshal(crudo, &s) != nil {
			continue // queda como sin_respuesta / error
		}
		i, ok := porID[s.ID]
		if !ok || i >= consultados {
			continue
		}
		x := &r.Servidores[i]
		if uid, ok := uidRemoto(s.ServidorUID); !ok || uid != x.ServidorUID {
			motivo := motivoServidorCambiado
			x.Estado, x.Motivo = "sin_acceso", &motivo
			continue
		}
		estado := enumRemoto(s.Estado, estadosServidor)
		if estado == nil {
			continue
		}
		x.Estado, x.Motivo, x.Truncado = *estado, enumRemoto(s.Motivo, motivosServidor), s.Truncado
		if x.Estado == estadoServidorOK {
			var n int64
			x.Motivo, x.Resultados = nil, &n
		}
	}
	for _, crudo := range filas {
		c, demo, ok := filaDe(pre, crudo)
		if !ok {
			r.Completa = false
			continue
		}
		i, conocido := porID[c.ServidorID]
		if !conocido || r.Servidores[i].Estado != estadoServidorOK || r.Servidores[i].ServidorUID != c.ServidorUID {
			r.Completa = false
			continue
		}
		s := &r.Servidores[i]
		if demo {
			continue // de otra clase (prueba o real): no se ofrece ni se cuenta
		}
		if *s.Resultados >= limite {
			s.Truncado = true
			continue
		}
		*s.Resultados++
		c.ServidorNombre = s.Nombre
		r.Data = append(r.Data, c)
	}
	for _, s := range r.Servidores {
		r.Completa = r.Completa && s.Estado == estadoServidorOK
	}
	return r
}

// filaDe valida una fila. otraClase: la empresa es de prueba y la activa no, o al revés.
func filaDe(pre previoDirectorio, crudo json.RawMessage) (c ClienteDirectorio, otraClase, ok bool) {
	var f filaRemota
	if json.Unmarshal(crudo, &f) != nil {
		return c, false, false
	}
	uid, okUID := uidRemoto(f.ServidorUID)
	empresa, codigo, nombre := textoRemoto(f.Empresa.Nombre, 200), textoRemoto(f.Codigo, 60), textoRemoto(f.Nombre, 200)
	if !okUID || !idRemoto(f.ServidorID) || !idRemoto(f.Empresa.ID) || !idRemoto(f.ClienteID) || empresa == nil || codigo == nil || nombre == nil {
		return c, false, false
	}
	c = ClienteDirectorio{
		ServidorID: f.ServidorID, ServidorUID: uid, Empresa: EmpresaDirectorio{ID: f.Empresa.ID, Nombre: *empresa}, ClienteID: f.ClienteID,
		Codigo: *codigo, Nombre: *nombre, Tipo: enumRemoto(f.Tipo, []string{"persona", "empresa"}),
		EstadoGeneral: enumRemoto(f.EstadoGeneral, estadosGenerales), ServiciosTotal: max(f.ServiciosTotal, 0),
		ServiciosTotalCliente: max(f.ServiciosTotalCliente, 0), Zona: f.Zona.texto(), Municipio: textoRemoto(f.Municipio, 120),
		Coincidencia: enumRemoto(f.Coincidencia, []string{"nombre", "telefono", "codigo"}),
	}
	if f.TelefonoFinal != nil && reTelefonoFinal.MatchString(*f.TelefonoFinal) {
		c.TelefonoFinal = f.TelefonoFinal
	}
	if tipo := enumRemoto(f.GrupoTipo, []string{"misma_ficha", "misma_persona", "misma_empresa", "posible"}); tipo != nil && f.Grupo != nil && *f.Grupo > 0 {
		c.Grupo, c.GrupoTipo = f.Grupo, tipo
	}
	return c, !pre.mismaClase(f.Empresa), true
}

// Leer ----------------------------------------------------------------------------------------------

// LeerDirectorio lee en vivo la ficha de un cliente de otro servidor.
type LeerDirectorio struct {
	m         *Modulo
	previo    *auditoria.Caso[struct{}, previoDirectorio]
	registrar *auditoria.Caso[lecturaAuditada, struct{}]
}

// lecturaAuditada: el trío y el nivel (§16.8). Nunca los datos de la ficha.
type lecturaAuditada struct {
	ServidorUID     uuid.UUID `json:"servidor_uid"`
	EmpresaRemotaID int64     `json:"empresa_remota_id"`
	ClienteRemotoID int64     `json:"cliente_remoto_id"`
	Nivel           string    `json:"nivel"`
	err             error
}

func nuevoLeerDirectorio(m *Modulo) *LeerDirectorio {
	return &LeerDirectorio{m: m, previo: m.casoPrevioDirectorio("clientes.leer_directorio"),
		registrar: auditoria.Nuevo(auditoria.Caso[lecturaAuditada, struct{}]{
			Accion: "clientes.leer_directorio", Permiso: nucleo.PermClientesDirectorio,
			Logica: func(ctx context.Context, t *auditoria.Tx, in lecturaAuditada) (struct{}, error) {
				t.FijarEntidad("cliente_externo", in.ServidorUID.String()+":"+strconv.FormatInt(in.EmpresaRemotaID, 10)+":"+strconv.FormatInt(in.ClienteRemotoID, 10))
				if err := SoloPersonaDirectorio(ctx); err != nil {
					return struct{}{}, err
				}
				return struct{}{}, in.err
			},
		})}
}

// Ejecutar lee la ficha y audita el trío y el nivel. La lectura es de una persona con
// clientes.directorio; el servidor propio se rechaza (422 cliente_propio): ese cliente va por clienteId.
func (k *LeerDirectorio) Ejecutar(ctx context.Context, in EntradaLeerDirectorio) (FichaDirectorio, error) {
	pre, err := k.previo.Ejecutar(ctx, struct{}{})
	if err != nil {
		return FichaDirectorio{}, err
	}
	uid, ok := uidRemoto(in.ServidorUID)
	aud := lecturaAuditada{ServidorUID: uid, EmpresaRemotaID: in.EmpresaID, ClienteRemotoID: in.ClienteID}
	var f FichaDirectorio
	switch {
	case !ok || !idRemoto(in.EmpresaID) || !idRemoto(in.ClienteID):
		aud.err = nucleo.Validacion(nucleo.ErrorCampo{Field: "servidorUid", Message: "Indica el servidor, la empresa y el cliente que dio la búsqueda", Rule: "cliente_externo"})
	case in.Nivel != "" && in.Nivel != NivelDirectorioBasica && in.Nivel != NivelDirectorioServicios:
		aud.err = nucleo.Validacion(nucleo.ErrorCampo{Field: "nivel", Message: "basica o servicios", Rule: "enum"})
	default:
		aud.Nivel = in.Nivel
		f, aud.err = k.leer(ctx, pre, uid, in, &aud.Nivel)
	}
	if _, errAud := k.registrar.Ejecutar(ctx, aud); errAud != nil {
		return FichaDirectorio{}, errAud
	}
	return f, nil
}

func (k *LeerDirectorio) leer(ctx context.Context, pre previoDirectorio, uid uuid.UUID, in EntradaLeerDirectorio, nivel *string) (FichaDirectorio, error) {
	var cero FichaDirectorio
	if pre.motivo != "" {
		return cero, directorioNoDisponible(pre.motivo)
	}
	cx, cancelar := context.WithTimeout(ctx, PlazoDirectorio)
	defer cancelar()
	cli := k.m.clienteDirectorio(pre)
	ajenos, propios, err := servidoresAjenos(cx, cli)
	if err != nil {
		return cero, err
	}
	if slices.Contains(propios, uid) {
		return cero, nucleo.ReglaNegocio(motivoServidorPropio, "Ese cliente es del Argos conectado: ábrelo desde el buscador de clientes de siempre")
	}
	// El servidor tiene que venir en la lista y marcado como ajeno: si no viene (fuera del alcance, o el
	// propio excluido del alcance), no se puede saber que no es el conectado.
	i := slices.IndexFunc(ajenos, func(s ServidorDirectorio) bool { return s.ServidorUID == uid })
	if i < 0 {
		return cero, nucleo.NuevoProblema(http.StatusForbidden, "directorio_fuera_de_alcance", "Fuera de tu alcance",
			"Ese servidor no está en tu alcance del directorio: pide acceso a un administrador de Argos")
	}
	niveles := []string{in.Nivel}
	if in.Nivel == "" {
		niveles = []string{NivelDirectorioServicios, NivelDirectorioBasica}
		if n := ajenos[i].NivelMaximo; n != nil && *n == NivelDirectorioBasica {
			niveles = niveles[1:]
		}
	}
	var r fichaRemota
	for _, n := range niveles {
		*nivel = n
		r = fichaRemota{}
		err = cli.Pedir(cx, http.MethodPost, "/directorio/clientes/leer", nil,
			map[string]any{"servidor_uid": uid.String(), "empresa_id": in.EmpresaID, "cliente_id": in.ClienteID, "nivel": n}, false, &r)
		var er *ErrorArgos
		if err == nil || !errors.As(err, &er) || er.Codigo != "nivel_no_permitido" {
			break
		}
	}
	if err != nil {
		return cero, problemaDirectorio(ctx, err)
	}
	f, ok := fichaDe(r, uid, in, *nivel)
	if !ok {
		return cero, respuestaInesperada()
	}
	if !pre.mismaClase(r.Empresa) {
		return cero, nucleo.ReglaNegocio("empresa_de_prueba", "Los clientes de una empresa de prueba solo se atienden desde una empresa de prueba, y los reales desde una real")
	}
	f.ServidorNombre, f.LeidoEn = ajenos[i].Nombre, time.Now().UTC()
	return f, nil
}

// fichaDe valida la ficha: tiene que ser exactamente la que se pidió (servidor, empresa y cliente). Con
// cualquier diferencia no se usa ni un dato.
func fichaDe(r fichaRemota, uid uuid.UUID, in EntradaLeerDirectorio, nivel string) (FichaDirectorio, bool) {
	suyo, ok := uidRemoto(r.ServidorUID)
	empresa, codigo, nombre := textoRemoto(r.Empresa.Nombre, 200), textoRemoto(r.Cliente.Codigo, 60), textoRemoto(r.Cliente.Nombre, 200)
	if !ok || suyo != uid || r.Empresa.ID != in.EmpresaID || r.Cliente.ID != in.ClienteID || r.Nivel != nivel ||
		empresa == nil || codigo == nil || nombre == nil {
		return FichaDirectorio{}, false
	}
	c := r.Cliente
	f := FichaDirectorio{
		ServidorUID: uid, Empresa: EmpresaDirectorio{ID: r.Empresa.ID, Nombre: *empresa}, Nivel: nivel, ClienteID: c.ID,
		Codigo: *codigo, Nombre: *nombre, Tipo: enumRemoto(c.Tipo, []string{"persona", "empresa"}),
		EstadoGeneral: enumRemoto(c.EstadoGeneral, estadosGenerales), ServiciosTotal: max(c.ServiciosTotal, 0),
		Zona: c.Zona.texto(), Municipio: textoRemoto(c.Municipio, 120), Telefono: textoRemoto(c.Telefono.valor, 40), Movil: textoRemoto(c.Movil.valor, 40),
		Correo: correoRemoto(c.Email.valor), Direccion: textoLibreRemoto(c.Direccion, 300), Referencia: textoLibreRemoto(c.Referencia, 500),
		TraeTelefono: c.Telefono.vino || c.Movil.vino, TraeCorreo: c.Email.vino,
	}
	if nivel != NivelDirectorioServicios {
		return f, true
	}
	f.Servicios = make([]ServicioDirectorio, 0, len(r.Servicios))
	for _, s := range r.Servicios {
		cod := textoRemoto(s.Codigo, 60)
		if !idRemoto(s.ID) || cod == nil || len(f.Servicios) >= 200 {
			continue
		}
		x := ServicioDirectorio{ID: s.ID, Codigo: *cod, Tipo: textoRemoto(s.TipoServicio, 60), Estado: enumRemoto(s.Estado, estadosServicioRemoto),
			Direccion: textoLibreRemoto(s.Direccion, 300)}
		if x.Tipo != nil && !reCodigo.MatchString(*x.Tipo) {
			x.Tipo = nil
		}
		if s.Plan != nil {
			x.Plan = textoRemoto(s.Plan.Nombre, 200)
		}
		if s.Desde != nil && reFechaCorta.MatchString(*s.Desde) {
			x.Desde = s.Desde
		}
		f.Servicios = append(f.Servicios, x)
	}
	return f, true
}

// Rutas ---------------------------------------------------------------------------------------------

func (m *Modulo) registrarDirectorio(api huma.API) {
	comun := " Contrato con Argos 0.20.0 §16. Solo una persona con su sesión (el asistente de IA, una integración o un token de API, aunque su rol tenga el permiso: 403 `solo_personas`). Solo lectura y atención: nada de esto es un cliente del Argos conectado."
	servidores := conector.Operacion(etiquetaClientes, "servidoresDirectorio", http.MethodGet, "/api/v1/directorio/servidores",
		"Otros servidores Argos en los que puedes buscar clientes", nucleo.PermClientesDirectorio, http.StatusOK)
	servidores.Description += comun + " Siempre responde 200 con `disponible` o el `motivo` y el `detalle` de qué hacer: el panel muestra u oculta la opción sin errores."
	huma.Register(api, servidores, func(ctx context.Context, _ *struct{}) (*conector.Cuerpo[DisponibilidadDirectorio], error) {
		return conector.Responder(m.ServidoresDirectorio.Ejecutar(ctx))
	})

	const errores = " 422 `directorio_no_disponible` (la instalación no lo tiene) y `directorio_servidor_no_disponible`; 409 `argos_sin_vinculo` (vincular el usuario de Argos) e `iris_apagado`; 403 `argos_usuario_inactivo`, `argos_sin_permiso`, `directorio_sin_alcance`; 429 `limite_busquedas` con `Retry-After`; 502 `argos_no_disponible` («Reintentar»)."
	buscar := conector.Operacion(etiquetaClientes, "buscarDirectorio", http.MethodPost, "/api/v1/directorio/buscar",
		"Buscar clientes en los otros servidores Argos", nucleo.PermClientesDirectorio, http.StatusOK,
		http.StatusConflict, http.StatusTooManyRequests, http.StatusBadGateway)
	buscar.Description += comun + " Es `POST` para que el texto no vaya en la URL; no queda guardado en ningún lado (la `Idempotency-Key` se ignora). El servidor propio no se busca aquí (`GET /clientes`). Un servidor que falla no hace fallar la búsqueda: con `completa: false` se muestra lo que llegó y «Reintentar» repite con `servidores: [id]`. Auditada: servidores, estados y cuántas filas." + errores
	huma.Register(api, buscar, func(ctx context.Context, in *conector.Cuerpo[EntradaBuscarDirectorio]) (*conector.Cuerpo[ResultadoDirectorio], error) {
		return conector.Responder(m.BuscarDirectorio.Ejecutar(ctx, in.Body))
	})

	leer := conector.Operacion(etiquetaClientes, "leerClienteDirectorio", http.MethodPost, "/api/v1/directorio/clientes/leer",
		"Leer en vivo la ficha de un cliente de otro servidor Argos", nucleo.PermClientesDirectorio, http.StatusOK,
		http.StatusNotFound, http.StatusConflict, http.StatusTooManyRequests, http.StatusBadGateway, http.StatusServiceUnavailable)
	leer.Description += comun + " Iris no guarda la ficha. La dirección y la referencia solo salen aquí. Auditada con el servidor, la empresa, el cliente y el nivel. 422 `cliente_propio` (es del Argos conectado: usar `GET /clientes/{id}`) y `empresa_de_prueba`; 403 `directorio_fuera_de_alcance` y `directorio_nivel_no_permitido`; 404 `cliente_externo_no_encontrado` (ya no existe en su servidor) y `cliente_externo_fuera_de_empresa` (existe, pero ya no en esa empresa: buscarlo otra vez); 503 `directorio_servidor_sin_respuesta`." + errores
	huma.Register(api, leer, func(ctx context.Context, in *conector.Cuerpo[EntradaLeerDirectorio]) (*conector.Cuerpo[FichaDirectorio], error) {
		return conector.Responder(m.LeerDirectorio.Ejecutar(ctx, in.Body))
	})
}
