package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Plantillas en la bandeja (contratos/plantillas-whatsapp.md §2.1 y conversaciones.md §7.2.1):
// escribirle a un cliente, iniciar una conversación o responder fuera de la ventana de 24 h.
//
// La lista sale de la cuenta de WhatsApp (WABA) del número: todas las plantillas que Meta tiene de
// la empresa dueña, con o sin código del catálogo de Iris. Las que no se pueden mandar salen
// deshabilitadas con su motivo («En revisión en Meta», «Pausada por calidad», «Falta el dato…»);
// las del uso `conversaciones` son las sugeridas y van primero. Un número sin cuenta registrada
// sigue con su mapa propio de códigos (por código, con el texto del catálogo).

// Motivos por los que una plantilla de la lista no se puede mandar.
const (
	MotivoListaEnRevision        = "en_revision"
	MotivoListaPausada           = "pausada"
	MotivoListaRechazada         = "rechazada"
	MotivoListaDeshabilitada     = "deshabilitada"
	MotivoListaMarketing         = "marketing_no_permitido"
	MotivoListaVerificacion      = "verificacion"
	MotivoListaArchivo           = "encabezado_con_archivo"
	MotivoListaSinSincronizar    = "sin_sincronizar"
	MotivoListaClienteSinConfirm = MotivoClienteSinConfirmar
	MotivoListaDatoFaltante      = "dato_faltante"
)

// Motivos de un mensaje con plantilla de la cuenta que Iris no llegó a mandar.
const (
	// MotivoPlantillaNoDisponible: la plantilla dejó de poder usarse entre el envío y la salida
	// (Meta la pausó, la deshabilitó o la borraron).
	MotivoPlantillaNoDisponible = "plantilla_no_disponible"
	// MotivoDatoFaltante: un dato que pone Iris (de Argos o de la empresa) estaba vacío.
	MotivoDatoFaltante = "dato_faltante"
)

// VariableConv es un dato de la plantilla: lo escribe quien envía o lo pone Iris.
type VariableConv struct {
	Nombre   string `json:"nombre" doc:"Clave en plantilla.variables (y en la vista previa como {{nombre}})"`
	Etiqueta string `json:"etiqueta" doc:"Cómo se llama el dato para personas («Monto con moneda», «Dato 2»)"`
	Ejemplo  string `json:"ejemplo" doc:"El ejemplo aprobado en Meta (pista del campo)"`
	Formato  string `json:"formato" enum:"monto,moneda,fecha,instante,texto,concepto" doc:"Solo plantillas por código; las de la cuenta son texto"`
	Maximo   int    `json:"maximo" doc:"Caracteres como máximo"`
	// Automatica: la pone Iris (empresa o cliente confirmado en Argos); no se escribe.
	Automatica  bool    `json:"automatica" doc:"La pone Iris (nombre de la empresa o datos del cliente confirmado); no va en plantilla.variables"`
	Valor       *string `json:"valor" nullable:"true" doc:"Con automatica: lo que pondrá Iris (null si se sabrá al enviar, p. ej. el cliente elegido al iniciar)"`
	Obligatoria bool    `json:"obligatoria"`
}

// BotonConv es un botón de la plantilla, como lo verá el cliente.
type BotonConv struct {
	Tipo  string `json:"tipo" enum:"respuesta,url,telefono,copiar_codigo"`
	Texto string `json:"texto"`
}

// PlantillaDisponible es una plantilla de la lista de la bandeja.
type PlantillaDisponible struct {
	Clave       string         `json:"clave" doc:"Única en la lista («wa:<id>» o «codigo:<código>»)"`
	PlantillaID *int64         `json:"plantillaId" nullable:"true" doc:"Plantilla de la cuenta: se envía con plantilla.plantillaId. null = mapa propio del número: se envía con plantilla.codigo"`
	Codigo      string         `json:"codigo" doc:"Con plantillaId null: el código del catálogo con que se envía; si no, vacío"`
	Nombre      string         `json:"nombre" doc:"Nombre de la plantilla en Meta (técnico)"`
	Etiqueta    string         `json:"etiqueta" doc:"Nombre para personas"`
	Idioma      string         `json:"idioma" doc:"Idioma en Meta (es, es_MX, en_US…)"`
	Categoria   string         `json:"categoria" enum:"servicio,marketing,autenticacion" doc:"Categoría de Meta (servicio = utility)"`
	Variables   []VariableConv `json:"variables"`
	Encabezado  *string        `json:"encabezado" nullable:"true" doc:"Encabezado de texto con {{nombre}}; null = sin encabezado de texto"`
	VistaPrevia string         `json:"vistaPrevia" doc:"El cuerpo que recibe el cliente, con {{nombre}} donde va cada dato que se escribe (los automáticos ya puestos)"`
	Pie         *string        `json:"pie" nullable:"true"`
	Botones     []BotonConv    `json:"botones"`
	Disponible  bool           `json:"disponible"`
	Motivo      *string        `json:"motivo" nullable:"true" enum:"en_revision,pausada,rechazada,deshabilitada,marketing_no_permitido,verificacion,encabezado_con_archivo,sin_sincronizar,cliente_sin_confirmar,dato_faltante" doc:"Con disponible false: por qué"`
	MotivoTexto *string        `json:"motivoTexto" nullable:"true" doc:"El motivo en llano, listo para mostrar"`
	Sugerida    bool           `json:"sugerida" doc:"Marcada para conversaciones (uso conversaciones): va primero"`
	// RequiereCliente: lleva datos del cliente de Argos (nombre, código o plan). En «Nueva
	// conversación» no sirve para un contacto de Iris.
	RequiereCliente bool `json:"requiereCliente" doc:"Lleva datos del cliente de Argos: solo con un cliente (confirmado en la conversación o elegido al iniciar)"`
}

// ListaPlantillasConv es { data, nextCursor }.
type ListaPlantillasConv struct {
	Data       []PlantillaDisponible `json:"data"`
	NextCursor *string               `json:"nextCursor" nullable:"true"`
	// Bloqueo: en una conversación, por qué no se le puede mandar ninguna plantilla a ese número
	// ahora (sin permiso de contacto, baja, cliente sin confirmar fuera de la ventana). Lo mismo que
	// respondería el envío, dicho antes de elegir.
	Bloqueo *BloqueoPlantillas `json:"bloqueo,omitempty" doc:"Solo en GET /conversaciones/{id}/plantillas: por qué no se puede mandar ninguna ahora (el mismo 422 que daría el envío)"`
}

// BloqueoPlantillas es el motivo por el que una conversación no admite plantillas ahora.
type BloqueoPlantillas struct {
	Codigo string `json:"codigo" enum:"sin_permiso,baja,cliente_sin_confirmar" doc:"El code del 422 que daría el envío"`
	Texto  string `json:"texto" doc:"En llano, con qué hacer"`
}

// bloqueoPlantillas: el permiso de contacto de la conversación, revisado antes de elegir.
func bloqueoPlantillas(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion, ahora time.Time) (*BloqueoPlantillas, error) {
	err := permisoPlantilla(ctx, q, c, !ventanaDe(c.UltimoEntranteEn, ahora).Abierta)
	var pr *nucleo.Problema
	if err == nil || !errors.As(err, &pr) {
		return nil, err
	}
	b := &BloqueoPlantillas{Codigo: pr.Codigo(), Texto: pr.Detail}
	switch b.Codigo {
	case MotivoSinPermiso:
		if c.ClienteID == nil {
			b.Texto = "Pasaron más de 24 horas y este número no es de un cliente de Argos ni de un contacto de Iris con permiso: WhatsApp no deja escribirle primero. Asocia el cliente (y confírmalo) o espera a que te escriba."
		} else {
			b.Texto = "Pasaron más de 24 horas y el cliente no tiene permiso de contacto por WhatsApp registrado: no se le pueden mandar plantillas hasta que lo acepte o te escriba."
		}
	case MotivoBaja:
		b.Texto = "Este número pidió no recibir mensajes por WhatsApp: no se le pueden mandar plantillas."
	case MotivoClienteSinConfirmar:
		b.Texto = "Pasaron más de 24 horas y el cliente de esta conversación no está confirmado: un supervisor debe confirmarlo para mandarle plantillas."
	}
	return b, nil
}

// contextoPlantillas: para quién se arma la lista.
type contextoPlantillas struct {
	// empresa: la de la conversación (o de quien inicia): su nombre va en empresa_nombre.
	empresa int64
	// conConversacion: lista de una conversación (el cliente es el de la conversación); sin ella
	// («Nueva conversación») los datos del cliente se sabrán al iniciar.
	conConversacion   bool
	cliente, servicio *int64
	clienteConfirmado bool
	// iniciando: «Nueva conversación» (el cliente es el que se eligió).
	iniciando bool
}

// plantillasDisponibles arma la lista de un número (ver arriba).
func (m *Modulo) plantillasDisponibles(ctx context.Context, q *mensajeriabd.Queries, canal mensajeriabd.MensajeriaCanal, cp contextoPlantillas) (ListaPlantillasConv, error) {
	out := ListaPlantillasConv{Data: []PlantillaDisponible{}}
	deLaDuena, err := cuentaEsDelNumero(ctx, q, canal)
	if err != nil {
		return out, err
	}
	if !deLaDuena {
		return m.plantillasPorCodigo(ctx, q, canal)
	}
	duena := derefEmpresa(canal.EmpresaID)
	filas, err := q.PlantillasWAConversacion(ctx, mensajeriabd.PlantillasWAConversacionParams{WabaID: canal.WabaID, Empresa: duena})
	if err != nil {
		return out, err
	}
	reglas, err := reglasDeCuenta(ctx, q, duena, cp.empresa)
	if err != nil {
		return out, err
	}
	auto, err := m.datosAutomaticos(ctx, q, cp)
	if err != nil {
		return out, err
	}
	ahora := m.ahora()
	for _, f := range filas {
		if !reglas.visible(f, ahora) {
			continue
		}
		out.Data = append(out.Data, plantillaDeCuenta(f, ahora, reglas.marketing, cp, auto))
	}
	ordenarPlantillas(out.Data)
	return out, nil
}

// reglasCuenta: qué plantillas de la cuenta puede ver y mandar la empresa de la conversación.
type reglasCuenta struct {
	// prestado: la conversación es de otra empresa que usa el número prestado (§15.3).
	prestado bool
	// marketing: la dueña lo tiene activado y, en un préstamo, también la prestataria.
	marketing bool
}

func reglasDeCuenta(ctx context.Context, q *mensajeriabd.Queries, duena, empresa int64) (reglasCuenta, error) {
	r := reglasCuenta{prestado: empresa != duena}
	var err error
	if r.marketing, err = marketingPermitido(ctx, q, duena); err != nil || !r.marketing || !r.prestado {
		return r, err
	}
	r.marketing, err = marketingPermitido(ctx, q, empresa)
	return r, err
}

// visible: con el número propio, todas las de la cuenta; prestado, solo las que la dueña marcó para
// conversaciones y que hoy se pueden mandar (nunca las de avisos, asistente o boletas, ni las
// rechazadas, en revisión o pausadas: son de la dueña).
func (r reglasCuenta) visible(f mensajeriabd.MensajeriaPlantillaWA, ahora time.Time) bool {
	if !r.prestado {
		return true
	}
	if !slices.Contains(f.Usos, UsoPWConversaciones) {
		return false
	}
	motivo, _ := disponibilidadPW(f, definicionDe(f.Componentes), ahora, r.marketing)
	return motivo == ""
}

// plantillasPorCodigo: un número sin cuenta registrada (o de otra empresa en la cuenta) usa su mapa
// propio de códigos. Un nombre que atiende varios códigos sale una sola vez.
func (m *Modulo) plantillasPorCodigo(ctx context.Context, q *mensajeriabd.Queries, canal mensajeriabd.MensajeriaCanal) (ListaPlantillasConv, error) {
	out := ListaPlantillasConv{Data: []PlantillaDisponible{}}
	aprobadas, err := m.plantillasDeCanal(ctx, q, canal, UsoPWConversaciones)
	if err != nil {
		return out, err
	}
	vistos := map[string]bool{}
	for _, p := range Catalogo {
		pm, ok := aprobadas[p.Codigo]
		if !ok || p.Interna || vistos[pm.Nombre+"\x00"+pm.Idioma] {
			continue
		}
		vistos[pm.Nombre+"\x00"+pm.Idioma] = true
		vars := []VariableConv{}
		for _, v := range p.Variables {
			vars = append(vars, VariableConv{Nombre: v.Nombre, Etiqueta: etiquetaVariableCatalogo(v), Ejemplo: ejemploFormato(v.Formato), Formato: v.Formato,
				Maximo: maximoFormato(v.Formato), Obligatoria: v.Obligatoria})
		}
		out.Data = append(out.Data, PlantillaDisponible{Clave: "codigo:" + p.Codigo, Codigo: p.Codigo, Nombre: pm.Nombre, Etiqueta: legible(pm.Nombre),
			Idioma: pm.Idioma, Categoria: categoriaPlantilla(pm), Variables: vars, VistaPrevia: p.Texto, Botones: []BotonConv{}, Disponible: true,
			Sugerida: true, RequiereCliente: necesitaDatosCliente(pm)})
	}
	ordenarPlantillas(out.Data)
	return out, nil
}

// ordenarPlantillas: disponibles primero (las sugeridas arriba), luego las que no se pueden usar;
// dentro, por nombre para personas.
func ordenarPlantillas(ps []PlantillaDisponible) {
	rango := func(p PlantillaDisponible) int {
		switch {
		case p.Disponible && p.Sugerida:
			return 0
		case p.Disponible:
			return 1
		}
		return 2
	}
	sort.SliceStable(ps, func(i, j int) bool {
		if ri, rj := rango(ps[i]), rango(ps[j]); ri != rj {
			return ri < rj
		}
		return strings.ToLower(ps[i].Etiqueta) < strings.ToLower(ps[j].Etiqueta)
	})
}

// datosAuto: lo que Iris pone solo (nombre de la empresa; con el cliente confirmado, sus datos).
type datosAuto struct {
	valores map[string]string
	// cliente: hay datos del cliente (con conversación: confirmado; sin ella, se sabrán al iniciar).
	cliente bool
}

func (m *Modulo) datosAutomaticos(ctx context.Context, q *mensajeriabd.Queries, cp contextoPlantillas) (datosAuto, error) {
	d := datosAuto{valores: map[string]string{}}
	if nombre, err := q.NombreEmpresaParaPlantilla(ctx, cp.empresa); err != nil {
		return d, err
	} else if nombre != "" {
		d.valores["empresa_nombre"] = nombre
	}
	if !cp.conConversacion || cp.cliente == nil || !cp.clienteConfirmado {
		return d, nil
	}
	c, err := q.DatosClienteParaPlantilla(ctx, mensajeriabd.DatosClienteParaPlantillaParams{ServicioID: cp.servicio, ClienteID: *cp.cliente, EmpresaID: cp.empresa})
	if errors.Is(err, pgx.ErrNoRows) {
		return d, nil
	}
	if err != nil {
		return d, err
	}
	d.cliente = true
	for k, v := range map[string]string{"cliente_nombre": c.Nombre, "cliente_codigo": c.Codigo, "plan": c.Plan} {
		if v != "" {
			d.valores[k] = v
		}
	}
	return d, nil
}

// esDatoCliente: el dato sale de la instantánea del cliente en Argos.
func esDatoCliente(dato string) bool {
	return dato == "cliente_nombre" || dato == "cliente_codigo" || dato == "plan"
}

// esDatoAutomatico: Iris lo pone solo (nunca lo escribe quien envía).
func esDatoAutomatico(dato string) bool { return dato == "empresa_nombre" || esDatoCliente(dato) }

// parametroConv: un dato de la plantilla de la cuenta, con su clave en plantilla.variables.
type parametroConv struct {
	ParametroPWA
	clave   string
	ejemplo string
	maximo  int
}

// claveParametro: el cuerpo usa el nombre tal cual ({{1}}, {{cliente_nombre}}); el encabezado y
// los botones llevan prefijo (pueden repetir el nombre de una del cuerpo).
func claveParametro(p ParametroPWA) string {
	switch p.Componente {
	case "encabezado":
		return "encabezado_" + p.Nombre
	case "boton":
		i := 0
		if p.Boton != nil {
			i = *p.Boton
		}
		return fmt.Sprintf("boton%d_%s", i+1, p.Nombre)
	}
	return p.Nombre
}

// parametrosConv: los datos de una plantilla de la cuenta (encabezado, cuerpo y botones).
func parametrosConv(d DefinicionPWA) []parametroConv {
	ejemplos := map[string]string{}
	for _, v := range d.Variables {
		ejemplos[v.Nombre] = v.Ejemplo
	}
	out := []parametroConv{}
	for _, p := range parametrosDe(d) {
		maximo := 1024
		switch p.Componente {
		case "encabezado":
			maximo = 60
		case "boton":
			maximo = 2000
		}
		out = append(out, parametroConv{ParametroPWA: p, clave: claveParametro(p), ejemplo: ejemplos[p.Nombre], maximo: maximo})
	}
	return out
}

// etiquetaParametro: el nombre del dato para personas.
func etiquetaParametro(p parametroConv) string {
	base := ""
	if p.Dato != "" {
		if d, ok := DatoPorClave(p.Dato); ok {
			base = d.Etiqueta
		}
	}
	if base == "" {
		if _, err := strconv.Atoi(p.Nombre); err == nil {
			base = "Dato " + p.Nombre
		} else {
			base = legible(p.Nombre)
		}
	}
	switch p.Componente {
	case "encabezado":
		return base + " (encabezado)"
	case "boton":
		return base + " (enlace del botón)"
	}
	return base
}

// plantillaDeCuenta: una plantilla de la cuenta en la lista, con su disponibilidad.
func plantillaDeCuenta(f mensajeriabd.MensajeriaPlantillaWA, ahora time.Time, marketing bool, cp contextoPlantillas, auto datosAuto) PlantillaDisponible {
	d := definicionDe(f.Componentes)
	id := f.ID
	pm := PlantillaMeta{Nombre: f.Nombre, Idioma: f.Idioma, Categoria: f.Categoria}
	etiqueta := strings.TrimSpace(f.Etiqueta)
	// La sincronización pone el nombre de Meta con espacios («seguimiento soporte»): en mayúscula.
	if etiqueta == "" || etiqueta == strings.ReplaceAll(f.Nombre, "_", " ") {
		etiqueta = legible(f.Nombre)
	}
	out := PlantillaDisponible{Clave: "wa:" + strconv.FormatInt(f.ID, 10), PlantillaID: &id, Nombre: f.Nombre, Etiqueta: etiqueta, Idioma: f.Idioma,
		Categoria: categoriaPlantilla(pm), Variables: []VariableConv{}, Botones: []BotonConv{}, Pie: d.Pie,
		Sugerida: slices.Contains(f.Usos, UsoPWConversaciones)}
	params := parametrosConv(d)
	valores := map[string]string{}
	faltaCliente, faltaDato := []string{}, []string{}
	for _, p := range params {
		v := VariableConv{Nombre: p.clave, Etiqueta: etiquetaParametro(p), Ejemplo: p.ejemplo, Formato: formatoTexto, Maximo: p.maximo, Obligatoria: true}
		if esDatoAutomatico(p.Dato) {
			v.Automatica = true
			if esDatoCliente(p.Dato) {
				out.RequiereCliente = true
			}
			switch val, ok := auto.valores[p.Dato]; {
			case ok:
				v.Valor, valores[p.clave] = &val, val
			case esDatoCliente(p.Dato) && cp.conConversacion && !auto.cliente:
				faltaCliente = append(faltaCliente, etiquetaParametro(p))
			case !esDatoCliente(p.Dato) || cp.conConversacion:
				// Iris debía tenerlo y está vacío (la empresa sin nombre, el cliente sin plan…).
				faltaDato = append(faltaDato, etiquetaParametro(p))
			}
		}
		out.Variables = append(out.Variables, v)
	}
	if d.Encabezado != nil && d.Encabezado.Tipo == "texto" && d.Encabezado.Texto != nil {
		t := conClaves(*d.Encabezado.Texto, "encabezado", valores)
		out.Encabezado = &t
	}
	out.VistaPrevia = conClaves(d.Cuerpo, "cuerpo", valores)
	for _, b := range d.Botones {
		out.Botones = append(out.Botones, BotonConv{Tipo: b.Tipo, Texto: b.Texto})
	}
	motivo, texto := disponibilidadPW(f, d, ahora, marketing)
	switch {
	case motivo != "":
	case len(faltaCliente) > 0:
		motivo, texto = MotivoListaClienteSinConfirm, "Lleva datos del cliente ("+strings.Join(faltaCliente, ", ")+"): confirma primero el cliente de la conversación"
		if cp.iniciando {
			texto = "Lleva datos del cliente (" + strings.Join(faltaCliente, ", ") + "): elige un cliente de Argos o usa otra plantilla"
		}
	case len(faltaDato) > 0:
		motivo, texto = MotivoListaDatoFaltante, "Falta el dato «"+strings.Join(faltaDato, "», «")+"»: Iris no lo tiene para esta conversación"
	}
	if motivo != "" {
		out.Motivo, out.MotivoTexto = &motivo, &texto
	} else {
		out.Disponible = true
	}
	return out
}

// disponibilidadPW: por qué una plantilla de la cuenta no se puede mandar ("" = se puede).
func disponibilidadPW(f mensajeriabd.MensajeriaPlantillaWA, d DefinicionPWA, ahora time.Time, marketing bool) (string, string) {
	switch f.Estado {
	case EstadoPWAprobada, EstadoPWMarcada:
	case EstadoPWPendiente, "IN_APPEAL":
		return MotivoListaEnRevision, "En revisión en Meta: se podrá usar cuando la aprueben"
	case EstadoPWPausada:
		return MotivoListaPausada, textoPausada(f.PausadaHasta, ahora)
	case EstadoPWRechazada:
		return MotivoListaRechazada, "Meta la rechazó: un administrador puede corregirla en Plantillas de WhatsApp"
	default:
		return MotivoListaDeshabilitada, "Meta la deshabilitó: un administrador puede revisarla en Plantillas de WhatsApp"
	}
	if f.PausadaHasta != nil && f.PausadaHasta.After(ahora) {
		return MotivoListaPausada, textoPausada(f.PausadaHasta, ahora)
	}
	if f.Categoria == CategoriaAutenticacion || d.Autenticacion != nil {
		return MotivoListaVerificacion, "Es de verificación (códigos de un solo uso): solo la usa el portal"
	}
	if f.Categoria == CategoriaMarketing && !marketing {
		return MotivoListaMarketing, "Es de marketing y tu empresa no tiene activado el marketing en Plantillas de WhatsApp"
	}
	if d.Encabezado != nil && d.Encabezado.Tipo != "texto" {
		return MotivoListaArchivo, "Lleva un archivo o una ubicación en el encabezado: todavía no se puede mandar desde la conversación"
	}
	if strings.TrimSpace(d.Cuerpo) == "" {
		return MotivoListaSinSincronizar, "Iris no tiene su texto: sincroniza las plantillas con Meta en Plantillas de WhatsApp"
	}
	return "", ""
}

func textoPausada(hasta *time.Time, ahora time.Time) string {
	if hasta != nil && hasta.After(ahora) {
		return "Pausada por calidad: Meta la reactiva a las " + hasta.In(zonaPlantillas).Format("15:04") +
			" (" + hasta.In(zonaPlantillas).Format("02/01") + ")"
	}
	return "Pausada por calidad en Meta: un administrador puede reanudarla en Plantillas de WhatsApp"
}

// conClaves cambia cada {{nombre}} del texto por {{clave}} (o por el valor si Iris ya lo tiene).
func conClaves(texto, componente string, valores map[string]string) string {
	return reVariablePW.ReplaceAllStringFunc(texto, func(m string) string {
		nombre := reVariablePW.FindStringSubmatch(m)[1]
		clave := claveParametro(ParametroPWA{Componente: componente, Nombre: nombre})
		if v, ok := valores[clave]; ok {
			return v
		}
		return "{{" + clave + "}}"
	})
}

var reNoLegible = regexp.MustCompile(`[_\s]+`)

// legible: «recordatorio_pago_v2» → «Recordatorio pago v2».
func legible(nombre string) string {
	s := strings.TrimSpace(reNoLegible.ReplaceAllString(nombre, " "))
	if s == "" {
		return nombre
	}
	r := []rune(s)
	return strings.ToUpper(string(r[0])) + string(r[1:])
}

// Variables de las plantillas por código (mapa propio del número): su nombre y pista en llano.
var etiquetasCatalogo = map[string]string{"monto": "Monto", "moneda": "Moneda", "vence_en": "Fecha de vencimiento", "fecha": "Fecha",
	"concepto": "Concepto", "fecha_corte": "Fecha de corte", "reintenta_el": "Fecha del reintento", "zona": "Zona", "inicio": "Inicio", "fin": "Fin",
	"hasta": "Hasta", "motivo": "Motivo", "plan": "Plan"}

func etiquetaVariableCatalogo(v Variable) string {
	if e, ok := etiquetasCatalogo[v.Nombre]; ok {
		return e
	}
	return legible(v.Nombre)
}

func ejemploFormato(formato string) string {
	switch formato {
	case formatoMonto:
		return "250.00"
	case formatoMoneda:
		return "GTQ"
	case formatoFecha:
		return "2026-12-31"
	case formatoInstante:
		return "2026-12-31T08:00"
	}
	return ""
}

func maximoFormato(formato string) int {
	switch formato {
	case formatoMonto, formatoMoneda:
		return 20
	case formatoFecha, formatoInstante:
		return 25
	case formatoConcepto:
		return 60
	}
	return 200
}

// Envío con una plantilla de la cuenta ----------------------------------------------------------------

// plantillaDirecta es lo que se guarda y se manda de una plantilla de la cuenta.
type plantillaDirecta struct {
	fila  mensajeriabd.MensajeriaPlantillaWA
	texto string
	// datos: todos los valores por clave (los escritos y los que pone Iris).
	datos map[string]string
}

var reEspaciosMeta = regexp.MustCompile(` {5,}`)

// prepararPlantillaDirecta revisa una plantilla de la cuenta del número y sus datos al enviar (422
// con la causa en llano: nunca sale para que Meta la rechace por algo que Iris ya sabe).
func (m *Modulo) prepararPlantillaDirecta(ctx context.Context, q *mensajeriabd.Queries, canal mensajeriabd.MensajeriaCanal, id int64, vars map[string]string,
	cp contextoPlantillas) (plantillaDirecta, error) {
	deLaDuena, err := cuentaEsDelNumero(ctx, q, canal)
	if err != nil {
		return plantillaDirecta{}, err
	}
	duena := derefEmpresa(canal.EmpresaID)
	var f mensajeriabd.MensajeriaPlantillaWA
	if deLaDuena {
		f, err = q.PlantillaWADeCuenta(ctx, mensajeriabd.PlantillaWADeCuentaParams{ID: id, WabaID: canal.WabaID, Empresa: duena})
	}
	if !deLaDuena || errors.Is(err, pgx.ErrNoRows) {
		return plantillaDirecta{}, reglaConv("plantilla_no_aprobada", "La plantilla no es de la cuenta de WhatsApp de este número: vuelve a abrir la lista de plantillas")
	}
	if err != nil {
		return plantillaDirecta{}, err
	}
	reglas, err := reglasDeCuenta(ctx, q, duena, cp.empresa)
	if err != nil {
		return plantillaDirecta{}, err
	}
	// Prestado: una que la empresa no puede ver es como si no existiera (no se dice por qué).
	if !reglas.visible(f, m.ahora()) {
		return plantillaDirecta{}, reglaConv("plantilla_no_aprobada", "La plantilla no es de la cuenta de WhatsApp de este número: vuelve a abrir la lista de plantillas")
	}
	auto, err := m.datosAutomaticos(ctx, q, cp)
	if err != nil {
		return plantillaDirecta{}, err
	}
	p := plantillaDeCuenta(f, m.ahora(), reglas.marketing, cp, auto)
	if !p.Disponible {
		codigo := "plantilla_no_disponible"
		if *p.Motivo == MotivoListaClienteSinConfirm || *p.Motivo == MotivoListaMarketing {
			codigo = *p.Motivo
		}
		pr := reglaConv(codigo, "«"+p.Etiqueta+"»: "+*p.MotivoTexto)
		pr.Title = "No se puede usar esta plantilla"
		return plantillaDirecta{}, pr
	}
	d := definicionDe(f.Componentes)
	datos := map[string]string{}
	var errs []nucleo.ErrorCampo
	conocidas, automaticas := map[string]bool{}, map[string]string{}
	for _, v := range p.Variables {
		conocidas[v.Nombre] = true
		campo := "plantilla.variables." + v.Nombre
		if v.Automatica {
			automaticas[v.Nombre] = v.Etiqueta
			if v.Valor != nil {
				datos[v.Nombre] = *v.Valor
			}
			continue
		}
		valor := strings.TrimSpace(vars[v.Nombre])
		switch {
		case valor == "":
			errs = append(errs, nucleo.ErrorCampo{Field: campo, Message: "Escribe «" + v.Etiqueta + "»", Rule: "requerida"})
		case strings.ContainsAny(valor, "\n\r\t"):
			errs = append(errs, nucleo.ErrorCampo{Field: campo, Message: "«" + v.Etiqueta + "»: WhatsApp no acepta saltos de línea ni tabulaciones en un dato", Rule: "formato_meta"})
		case reEspaciosMeta.MatchString(valor):
			errs = append(errs, nucleo.ErrorCampo{Field: campo, Message: "«" + v.Etiqueta + "»: WhatsApp no acepta más de 4 espacios seguidos", Rule: "formato_meta"})
		case len([]rune(valor)) > v.Maximo:
			errs = append(errs, nucleo.ErrorCampo{Field: campo, Message: fmt.Sprintf("«%s»: hasta %d caracteres", v.Etiqueta, v.Maximo), Rule: "maximo"})
		default:
			datos[v.Nombre] = valor
		}
	}
	for k := range vars {
		switch {
		case !conocidas[k]:
			errs = append(errs, nucleo.ErrorCampo{Field: "plantilla.variables." + k, Message: "La plantilla no tiene el dato «" + k + "»", Rule: "variable_desconocida"})
		case automaticas[k] != "":
			// Lo pone Iris (de Argos o de la empresa): nunca lo que mande el cliente HTTP.
			errs = append(errs, nucleo.ErrorCampo{Field: "plantilla.variables." + k, Message: "«" + automaticas[k] + "» lo pone Iris: no se manda", Rule: "variable_automatica"})
		}
	}
	if len(errs) > 0 {
		sort.Slice(errs, func(i, j int) bool { return errs[i].Field < errs[j].Field })
		msgs := make([]string, 0, len(errs))
		for _, e := range errs {
			msgs = append(msgs, e.Message)
		}
		pr := nucleo.NuevoProblema(http.StatusUnprocessableEntity, "validacion", "Revisa los datos de la plantilla", strings.Join(msgs, ". "), errs...)
		return plantillaDirecta{}, pr
	}
	return plantillaDirecta{fila: f, datos: datos, texto: textoPlantillaDirecta(d, datos)}, nil
}

// textoPlantillaDirecta: lo que recibe el cliente (encabezado, cuerpo y pie), para el hilo de Iris.
func textoPlantillaDirecta(d DefinicionPWA, datos map[string]string) string {
	poner := func(texto, componente string) string {
		return reVariablePW.ReplaceAllStringFunc(texto, func(m string) string {
			nombre := reVariablePW.FindStringSubmatch(m)[1]
			if v, ok := datos[claveParametro(ParametroPWA{Componente: componente, Nombre: nombre})]; ok {
				return v
			}
			return m
		})
	}
	partes := []string{}
	if d.Encabezado != nil && d.Encabezado.Tipo == "texto" && d.Encabezado.Texto != nil {
		partes = append(partes, poner(*d.Encabezado.Texto, "encabezado"))
	}
	partes = append(partes, poner(d.Cuerpo, "cuerpo"))
	if d.Pie != nil && *d.Pie != "" {
		partes = append(partes, *d.Pie)
	}
	return strings.Join(partes, "\n\n")
}

// PlantillaDirectaSaliente es una plantilla de la cuenta ya armada para Meta.
type PlantillaDirectaSaliente struct {
	Nombre      string
	Idioma      string
	Componentes []map[string]any
}

// componentesDirecta arma los components de Meta con los datos por clave. faltante: la etiqueta del
// dato vacío (no se manda: Meta rechaza un parámetro vacío).
func componentesDirecta(f mensajeriabd.MensajeriaPlantillaWA, datos map[string]string) (*PlantillaDirectaSaliente, string) {
	d := definicionDe(f.Componentes)
	params := parametrosConv(d)
	pm := PlantillaMeta{Nombre: f.Nombre, Idioma: f.Idioma, Nombrados: f.Formato == "NAMED"}
	for _, p := range params {
		if strings.TrimSpace(datos[p.clave]) == "" {
			return nil, etiquetaParametro(p)
		}
		x := p.ParametroPWA
		x.Dato = p.clave
		if p.Dato == "codigo_verificacion" {
			x.Dato = "codigo_verificacion"
		}
		pm.Parametros = append(pm.Parametros, x)
	}
	comps, faltante := componentesEnvio(pm, datos)
	if faltante != "" {
		return nil, faltante
	}
	return &PlantillaDirectaSaliente{Nombre: f.Nombre, Idioma: f.Idioma, Componentes: comps}, ""
}

// directaParaSalir: la plantilla de la cuenta de un mensaje en cola, revisada otra vez antes de salir
// (pudo pausarse o quedarse sin un dato). falla = motivo y detalle si no debe salir.
func (m *Modulo) directaParaSalir(ctx context.Context, q *mensajeriabd.Queries, canal mensajeriabd.MensajeriaCanal, c mensajeriabd.MensajeriaConversacion,
	id int64, vars map[string]string) (*PlantillaDirectaSaliente, string, string, error) {
	duena := derefEmpresa(canal.EmpresaID)
	f, err := q.PlantillaWADeCuenta(ctx, mensajeriabd.PlantillaWADeCuentaParams{ID: id, WabaID: canal.WabaID, Empresa: duena})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, MotivoPlantillaNoDisponible, "La plantilla ya no está en la cuenta de WhatsApp de este número: elige otra", nil
	}
	if err != nil {
		return nil, "", "", err
	}
	cp := contextoPlantillas{empresa: empresaDeConv(c), conConversacion: true, cliente: c.ClienteID, servicio: c.ServicioID, clienteConfirmado: c.ClienteVerificado}
	reglas, err := reglasDeCuenta(ctx, q, duena, cp.empresa)
	if err != nil {
		return nil, "", "", err
	}
	if !reglas.visible(f, m.ahora()) {
		return nil, MotivoPlantillaNoDisponible, "La plantilla ya no se puede usar desde este número prestado: elige otra", nil
	}
	auto, err := m.datosAutomaticos(ctx, q, cp)
	if err != nil {
		return nil, "", "", err
	}
	p := plantillaDeCuenta(f, m.ahora(), reglas.marketing, cp, auto)
	if !p.Disponible {
		motivo := MotivoPlantillaNoDisponible
		switch *p.Motivo {
		case MotivoListaClienteSinConfirm:
			motivo = MotivoClienteSinConfirmar
		case MotivoListaDatoFaltante:
			motivo = MotivoDatoFaltante
		}
		return nil, motivo, "«" + p.Etiqueta + "»: " + *p.MotivoTexto, nil
	}
	datos := map[string]string{}
	for k, v := range vars {
		datos[k] = v
	}
	// Lo automático lo pone Iris, siempre (aunque se hubiera guardado algo con esa clave).
	for _, v := range p.Variables {
		if v.Automatica {
			delete(datos, v.Nombre)
			if v.Valor != nil {
				datos[v.Nombre] = *v.Valor
			}
		}
	}
	s, faltante := componentesDirecta(f, datos)
	if faltante != "" {
		return nil, MotivoDatoFaltante, "Falta el dato «" + faltante + "» de la plantilla «" + p.Etiqueta + "»", nil
	}
	return s, "", "", nil
}

// valoresJSON: las variables escritas, para guardar con el mensaje.
func valoresJSON(vars map[string]string) ([]byte, error) {
	limpio := map[string]string{}
	for k, v := range vars {
		limpio[k] = strings.TrimSpace(v)
	}
	return json.Marshal(limpio)
}
