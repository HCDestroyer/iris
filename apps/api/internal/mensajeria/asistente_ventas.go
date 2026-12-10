package mensajeria

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// El asistente de IA vende (.claude/integration/asistente-ventas.md). Con la acción vender encendida
// recibe cuatro herramientas: registrar_interesado (crea el prospecto y lo liga a la conversación),
// evaluar_cobertura (toma del servidor la última ubicación de WhatsApp del cliente y corre la
// factibilidad), ver_planes (los planes de lista de Argos) y pasar_a_ventas (pasa a una persona con
// motivo venta). La lógica de prospectos y factibilidad vive en comercial: aquí solo se aplican las
// reglas del asistente. Nunca cotiza, gana ni firma: eso es de personas.

// AccionVender: la acción del perfil que enciende las herramientas de venta.
const AccionVender = "vender"

// Herramientas de venta.
const (
	HerrRegistrarInteresado = "registrar_interesado"
	HerrEvaluarCobertura    = "evaluar_cobertura"
	HerrVerPlanes           = "ver_planes"
	HerrPasarAVentas        = "pasar_a_ventas"
)

// PasoVenta: motivo de asistente.paso_a_persona cuando un interesado pasa a ventas.
const PasoVenta = "venta"

// OrigenDetalleAsistente: el origen_detalle de los prospectos que registra el asistente (origen otro).
const OrigenDetalleAsistente = "WhatsApp · asistente de IA"

// MaxPlanesAsistente: los planes de lista que ve el modelo como mucho.
const MaxPlanesAsistente = 10

// reMontoPlan: el precio de un plan como lo publica Argos (decimal con 2 cifras).
var reMontoPlan = regexp.MustCompile(`^[0-9]{1,10}(?:\.[0-9]{1,2})?$`)

// VentasAsistente son los topes de la empresa para que el asistente venda.
type VentasAsistente struct {
	ProspectosPorDiaEmpresa int32 `json:"prospectosPorDiaEmpresa" minimum:"1" maximum:"500" doc:"Prospectos que el asistente registra en toda la empresa por día (30 por defecto)"`
	CoberturasPorDia        int32 `json:"coberturasPorDia" minimum:"1" maximum:"10" doc:"Veces que revisa la cobertura por conversación y día (3 por defecto)"`
}

func ventasPorDefecto() VentasAsistente {
	return VentasAsistente{ProspectosPorDiaEmpresa: 30, CoberturasPorDia: 3}
}

// ventasDe lee los topes guardados (nil o inválido = los de fábrica).
func ventasDe(crudo []byte) VentasAsistente {
	v := ventasPorDefecto()
	if len(crudo) == 0 {
		return v
	}
	var g VentasAsistente
	if json.Unmarshal(crudo, &g) != nil || validarVentas(&g) != nil {
		return v
	}
	return g
}

// validarVentas revisa los topes con sus rangos (los valida el servidor, no solo el esquema).
func validarVentas(v *VentasAsistente) error {
	if v.ProspectosPorDiaEmpresa < 1 || v.ProspectosPorDiaEmpresa > 500 {
		return campoConv("ventas.prospectosPorDiaEmpresa", "Entre 1 y 500", "rango")
	}
	if v.CoberturasPorDia < 1 || v.CoberturasPorDia > 10 {
		return campoConv("ventas.coberturasPorDia", "Entre 1 y 10", "rango")
	}
	return nil
}

// ctxVentas: el contexto del asistente con los permisos de comercial que necesita para vender. Solo
// lo arman las herramientas de venta, y solo con la acción vender encendida en el perfil vigente:
// fuera de ahí el actor asistente_ia no tiene prospectos.* ni factibilidad.evaluar.
func ctxVentas(ctx context.Context, empresa int64) context.Context {
	mapa := map[string][]contexto.Alcance{}
	for _, p := range append(nucleo.PermisosAsistenteIA(), nucleo.PermisosAsistenteVentas()...) {
		mapa[string(p)] = []contexto.Alcance{{}}
	}
	return contexto.ComoAsistenteIA(ctx, empresa, contexto.NuevosPermisos(mapa))
}

// ctxPlanes: el contexto acotado a leer los planes de lista (comercial.Planes exige cotizaciones.crear,
// el permiso de su caso de lectura). Solo lo arma ver_planes: el asistente no tiene herramienta para
// cotizar y ningún otro contexto lleva ese permiso.
func ctxPlanes(ctx context.Context, empresa int64) context.Context {
	mapa := map[string][]contexto.Alcance{}
	for _, p := range append(nucleo.PermisosAsistenteIA(), nucleo.PermisosAsistentePlanes()...) {
		mapa[string(p)] = []contexto.Alcance{{}}
	}
	return contexto.ComoAsistenteIA(ctx, empresa, contexto.NuevosPermisos(mapa))
}

// topesVenta: lo que se comprueba dentro de la transacción que crea el prospecto.
type topesVenta struct {
	porDiaEmpresa int32
}

// prospectoDelAsistente aplica, dentro de la transacción de crear-prospecto, las reglas del asistente:
// un cliente asociado no es un prospecto; un prospecto por conversación; si ya hay uno abierto con el
// número se liga ese (y no se crea otro); y el tope por día de la empresa (con candado: dos
// conversaciones a la vez no se pasan). Devuelve el vínculo si ligó uno existente.
func (m *Modulo) prospectoDelAsistente(ctx context.Context, t *auditoria.Tx, a alcanceConv, c *mensajeriabd.MensajeriaConversacion, in EntradaProspectoConv) (*VinculoConversacion, error) {
	if in.venta == nil {
		return nil, nucleo.Prohibido("El asistente de IA solo registra interesados con la acción vender")
	}
	if c.ClienteID != nil {
		return nil, reglaConv("es_cliente", "La conversación es de un cliente: no se registra como prospecto")
	}
	if c.ProspectoID != nil {
		return nil, reglaConv("prospecto_existente", "La conversación ya tiene un prospecto")
	}
	q := mensajeriabd.New(t)
	empresa := empresaDeConv(*c)
	ps, err := q.ProspectosDelNumero(ctx, mensajeriabd.ProspectosDelNumeroParams{Digitos: soloDigitos(c.Numero), Empresa: empresa})
	if err != nil {
		return nil, err
	}
	if len(ps) > 0 {
		// Prospecto duplicado por teléfono: se liga el abierto del número. Si el número no es su
		// principal (registrado desde Argos, §3.6) o hay varios, no se toca: lo ve una persona.
		if len(ps) > 1 || !ps[0].Principal {
			return nil, reglaConv("prospecto_restringido", "El número ya está en un prospecto del que no es el principal")
		}
		c.ProspectoID = &ps[0].ID
		id := strconv.FormatInt(ps[0].ID, 10)
		v := VinculoConversacion{Tipo: "prospecto", ID: id, Referencia: ps[0].Numero, CreadoEn: m.ahora()}
		return &v, m.vincular(ctx, t, c, a, "prospecto", id, ps[0].Numero, "prospecto_vinculado")
	}
	if err := q.CandadoChat(ctx, "venta:empresa:"+strconv.FormatInt(empresa, 10)); err != nil {
		return nil, err
	}
	n, err := q.ProspectosAsistenteRecientes(ctx, empresa)
	if err != nil {
		return nil, err
	}
	if n >= int64(in.venta.porDiaEmpresa) {
		return nil, reglaConv("tope_prospectos_empresa", "Se llegó al tope de prospectos que el asistente registra por día en la empresa")
	}
	return nil, nil
}

// herramientasVentas: las de vender, solo con la acción encendida, comercial disponible y un número
// que no está restringido. Registrar y evaluar la cobertura, solo para quien no es cliente.
func (m *Modulo) herramientasVentas(t *turnoIA) []HerramientaIA {
	if !t.acciones[AccionVender] || m.cfg.Comercial == nil || t.prospectoRestringido {
		return nil
	}
	var hs []HerramientaIA
	if t.clienteID == 0 && !t.variosClientes {
		hs = append(hs, HerramientaIA{Nombre: HerrRegistrarInteresado,
			Descripcion: "Registra al interesado que quiere contratar el servicio (una vez por conversación). Pídele antes su nombre y la dirección donde lo quiere; nunca documentos.",
			Parametros: map[string]any{"nombre": pTexto("Nombre del interesado, como lo dijo"), "direccion": pTexto("Dirección donde quiere el servicio, como la dijo"),
				"plan_interes_id": pEntero("Id del plan que eligió (de ver_planes); 0 si aún no eligió")}},
			HerramientaIA{Nombre: HerrEvaluarCobertura,
				Descripcion: "Revisa si hay cobertura con la última ubicación que el cliente compartió por WhatsApp (clip → Ubicación). Sin argumentos: el sistema toma la ubicación. Devuelve el resultado y la frase que puedes decir."})
	}
	return append(hs, HerramientaIA{Nombre: HerrVerPlanes, Descripcion: "Devuelve los planes de internet de lista con su precio mensual (sin instalación ni descuentos). Son los únicos precios que puedes dar."},
		HerramientaIA{Nombre: HerrPasarAVentas, Descripcion: "Pasa la conversación a una persona de ventas para que confirme la instalación, cotice y cierre. Termina tu turno.",
			Parametros: map[string]any{"resumen": pTexto("Resumen breve para ventas: qué quiere el cliente y qué plan le interesa")}})
}

// pasoVenta: el turno termina y pasa a ventas con ese resumen.
func pasoVenta(resumen string) resHerramienta {
	return resHerramienta{paso: PasoVenta, resumen: resumen}
}

// prospectoDeConv: el prospecto ligado a la conversación (nil si no tiene).
func (m *Modulo) prospectoDeConv(ctx context.Context, t *turnoIA) (*mensajeriabd.ProspectoParaVentaRow, error) {
	q := mensajeriabd.New(nucleo.BDDe(ctx))
	c, err := q.ConversacionClientePorID(ctx, t.conv)
	if err != nil {
		return nil, err
	}
	if c.ProspectoID == nil {
		return nil, nil
	}
	p, err := q.ProspectoParaVenta(ctx, mensajeriabd.ProspectoParaVentaParams{ID: *c.ProspectoID, Empresa: t.empresa})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &p, err
}

// coberturaPropia: el asistente solo escribe coordenadas y evalúa la factibilidad de un prospecto que
// registró él, sin una factibilidad manual (la visita técnica manda) y antes de cotizar (la cotización
// y la orden usan esas coordenadas). En cualquier otro caso no toca nada: lo ve ventas.
func coberturaPropia(p *mensajeriabd.ProspectoParaVentaRow) bool {
	return p.DelAsistente && !p.ConManual &&
		slices.Contains([]string{comercial.EstadoNuevo, comercial.EstadoContactado, comercial.EstadoFactibilidad}, p.Estado)
}

// herrRegistrarInteresado registra al interesado como prospecto de la empresa y lo liga a la conversación.
func (m *Modulo) herrRegistrarInteresado(ctx context.Context, t *turnoIA, l LlamadaIA, h accionHecha) (resHerramienta, accionHecha) {
	h.Accion = HerrRegistrarInteresado
	var a struct {
		Nombre        string `json:"nombre"`
		Direccion     string `json:"direccion"`
		PlanInteresID int64  `json:"plan_interes_id"`
	}
	if args(l.Argumentos, &a) != nil || a.PlanInteresID < 0 {
		return rechazo("argumentos no válidos (nombre, direccion y, si eligió uno, plan_interes_id)."), h
	}
	if t.hechas[HerrRegistrarInteresado] {
		return rechazo("ya registraste al interesado en este turno."), h
	}
	if m.cfg.Comercial == nil {
		return pasoVenta("Quiere contratar, pero el registro de prospectos no está disponible."), h
	}
	if t.clienteID != 0 {
		// Un cliente que pide otro servicio o un cambio de plan: lo atiende ventas, sin crear nada.
		return pasoVenta("Ya es cliente y pide otro servicio o un cambio de plan."), h
	}
	if p, err := m.prospectoDeConv(ctx, t); err != nil {
		return resHerramienta{fallo: true}, h
	} else if p != nil {
		h.Entidad, h.EntidadID = "prospecto", strconv.FormatInt(p.ID, 10)
		t.permitir(ResRegistrar)
		return resHerramienta{contenido: "Ya está registrado como interesado: " + p.Numero + ". No lo registres otra vez; sigue con evaluar_cobertura o ver_planes."}, h
	}
	nombre := strings.TrimSpace(reEspacios.ReplaceAllString(RedactarParaIA(a.Nombre), " "))
	if len([]rune(nombre)) < 2 || len([]rune(nombre)) > 200 {
		return rechazo("el nombre debe tener entre 2 y 200 caracteres. Pregúntale su nombre al cliente."), h
	}
	direccion := strings.TrimSpace(reEspacios.ReplaceAllString(RedactarParaIA(a.Direccion), " "))
	if len([]rune(direccion)) < 3 || len([]rune(direccion)) > 300 {
		return rechazo("la dirección debe tener entre 3 y 300 caracteres. Pregúntale al cliente dónde quiere el servicio."), h
	}
	e := comercial.EntradaCrearProspecto{Origen: "otro", OrigenDetalle: nombrePtr(OrigenDetalleAsistente), Nombre: nombre, Direccion: direccion,
		Notas:             PrefijoDichoPorCliente + "el nombre y la dirección los escribió el cliente por WhatsApp al asistente de IA.",
		ClaveIdempotencia: "iris:asistente:" + t.id.String() + ":prospecto"}
	// El plan solo si salió de ver_planes en este turno (nunca un id inventado).
	if plan, ok := t.planesVistos[a.PlanInteresID]; ok && a.PlanInteresID > 0 {
		e.PlanInteresID, e.PlanInteresNombre = &a.PlanInteresID, &plan
	}
	v, err := m.Conv.CrearProspec.Ejecutar(ctxVentas(ctx, t.empresa), EntradaProspectoConv{ID: t.conv, EntradaCrearProspecto: e,
		venta: &topesVenta{porDiaEmpresa: t.ventas.ProspectosPorDiaEmpresa}})
	if err != nil {
		var pr *nucleo.Problema
		if errors.As(err, &pr) {
			switch pr.Codigo() {
			case "tope_prospectos_empresa":
				return pasoVenta("Quiere contratar; se llegó al tope de interesados que el asistente registra por día en la empresa."), h
			case "prospecto_restringido":
				return pasoVenta("Quiere contratar; su número ya está en un prospecto del que no es el principal (o en varios)."), h
			case "es_cliente":
				return pasoVenta("Ya es cliente y pide otro servicio o un cambio de plan."), h
			case "prospecto_existente":
				return rechazo("la conversación ya tiene un interesado registrado. Sigue con evaluar_cobertura o ver_planes."), h
			}
		}
		return deError(err), h
	}
	h.Entidad, h.EntidadID = "prospecto", v.Vinculo.ID
	h.actividadTipo, h.actividadTexto = "prospecto_registrado", "Registró al interesado "+v.Vinculo.Referencia
	t.permitir(ResRegistrar)
	return resHerramienta{contenido: "Interesado registrado: " + v.Vinculo.Referencia + ". Si aún no compartió su ubicación, pídele que la mande por WhatsApp (clip → Ubicación) y luego usa evaluar_cobertura."}, h
}

// textoCobertura: lo único que el modelo sabe del resultado (nunca distancia, router ni caja).
func textoCobertura(resultado string, conUbicacion bool) string {
	if resultado == comercial.FactibleViable {
		return "Resultado: viable. Díselo al cliente sin cambiar el sentido: «Por la ubicación que nos compartiste, en principio llegamos a tu zona; un asesor te confirma la instalación.» " +
			"No des plazos de instalación. Puedes darle los planes con ver_planes."
	}
	b := "Resultado: " + resultado + ". No digas que hay ni que no hay cobertura ni des plazos de instalación. Dile: «Un asesor revisa tu zona y te confirma.»"
	if !conUbicacion {
		b += " El cliente no ha compartido su ubicación: si quiere, puede mandarla por aquí (clip → Ubicación)."
	}
	return b + " Después usa pasar_a_ventas."
}

// herrEvaluarCobertura guarda la última ubicación de WhatsApp del cliente en el prospecto y evalúa la
// factibilidad con el motor de comercial.
func (m *Modulo) herrEvaluarCobertura(ctx context.Context, t *turnoIA, l LlamadaIA, h accionHecha) (resHerramienta, accionHecha) {
	h.Accion = HerrEvaluarCobertura
	if args(l.Argumentos, &struct{}{}) != nil {
		return rechazo("evaluar_cobertura no lleva argumentos: el sistema toma la ubicación que compartió el cliente."), h
	}
	if t.hechas[HerrEvaluarCobertura] {
		return rechazo("ya revisaste la cobertura en este turno."), h
	}
	if m.cfg.Comercial == nil {
		return pasoVenta("Quiere contratar, pero la factibilidad no está disponible."), h
	}
	p, err := m.prospectoDeConv(ctx, t)
	if err != nil {
		return resHerramienta{fallo: true}, h
	}
	if p == nil {
		return rechazo("primero registra al interesado con registrar_interesado (nombre y dirección)."), h
	}
	h.Entidad, h.EntidadID = "prospecto", strconv.FormatInt(p.ID, 10)
	if !coberturaPropia(p) {
		return pasoVenta("Quiere contratar; su prospecto " + p.Numero + " ya está en manos de ventas (" + p.Estado + "): la cobertura la confirma una persona."), h
	}
	q := mensajeriabd.New(nucleo.BDDe(ctx))
	if n, err := q.AccionesAsistenteRecientes(ctx, mensajeriabd.AccionesAsistenteRecientesParams{ConversacionID: t.conv, Accion: HerrEvaluarCobertura,
		Desde: m.ahora().Add(-24 * time.Hour)}); err != nil {
		return resHerramienta{fallo: true}, h
	} else if n >= int64(t.ventas.CoberturasPorDia) {
		return pasoVenta("Quiere contratar; ya se revisó su cobertura varias veces hoy."), h
	}
	ctxV := ctxVentas(ctx, t.empresa)
	version := p.Version
	ub, err := q.UltimaUbicacionConv(ctx, mensajeriabd.UltimaUbicacionConvParams{ConversacionID: t.conv, Desde: t.desde})
	conUbicacion := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return resHerramienta{fallo: true}, h
	}
	// Sin ubicación de WhatsApp no se inventan coordenadas: la factibilidad queda indeterminada
	// (sin_coordenadas) salvo que el prospecto ya tenga las suyas.
	if conUbicacion && (p.Lat == nil || p.Lon == nil || *p.Lat != ub.Lat || *p.Lon != ub.Lon) {
		pr, err := m.cfg.Comercial.EditarProspecto.Ejecutar(ctxV, comercial.EntradaEditarProspecto{ID: p.ID, Version: p.Version, Lat: &ub.Lat, Lon: &ub.Lon})
		if err != nil {
			return deError(err), h
		}
		version = pr.Version
	}
	f, err := m.cfg.Comercial.EvaluarFactibilidad(ctxV, comercial.EntradaFactibilidad{ProspectoID: p.ID, Version: version,
		Notas: "Evaluada por el asistente de IA con la ubicación que compartió el cliente por WhatsApp (sin verificar en sitio)."})
	if err != nil {
		return deError(err), h
	}
	if f.Resultado == comercial.FactibleViable {
		t.permitir(ResCobertura)
	}
	return resHerramienta{contenido: textoCobertura(f.Resultado, conUbicacion || p.Lat != nil)}, h
}

// herrVerPlanes: los planes activos de Argos (precio de lista), filtrados por el router de una
// factibilidad viable si la hay. Lo que devuelve es la única fuente de precios del modelo.
func (m *Modulo) herrVerPlanes(ctx context.Context, t *turnoIA, l LlamadaIA, h accionHecha) (resHerramienta, accionHecha) {
	h.Accion = HerrVerPlanes
	if args(l.Argumentos, &struct{}{}) != nil {
		return rechazo("ver_planes no lleva argumentos."), h
	}
	if t.hechas[HerrVerPlanes] {
		return rechazo("ya leíste los planes en este turno: usa los de arriba."), h
	}
	if m.cfg.Comercial == nil {
		return pasoVenta("Pregunta por los planes, pero los planes no están disponibles."), h
	}
	in := comercial.EntradaPlanes{}
	p, err := m.prospectoDeConv(ctx, t)
	if err != nil {
		return resHerramienta{fallo: true}, h
	}
	if p != nil {
		h.Entidad, h.EntidadID = "prospecto", strconv.FormatInt(p.ID, 10)
		f, err := mensajeriabd.New(nucleo.BDDe(ctx)).UltimaFactibilidadProspecto(ctx, p.ID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return resHerramienta{fallo: true}, h
		}
		if err == nil && f.Resultado == comercial.FactibleViable && f.RouterID != nil {
			in.RouterID = *f.RouterID
		}
	}
	ps, err := m.cfg.Comercial.Planes(ctxPlanes(ctx, t.empresa), in)
	if err != nil {
		return deError(err), h
	}
	if !ps.Disponible || len(ps.Data) == 0 {
		// Argos caído o sin conector: sin planes no hay precios. Lo atiende ventas.
		return resHerramienta{contenido: "No hay planes disponibles para mostrar ahora. No des precios ni nombres de planes: dile que un asesor le comparte los planes y usa pasar_a_ventas."}, h
	}
	var b strings.Builder
	b.WriteString("Planes de lista (precio mensual, sin instalación ni descuentos). Dáselos tal cual, sin cálculos ni promociones:\n")
	if t.planesVistos == nil {
		t.planesVistos = map[int64]string{}
	}
	for _, pl := range ps.Data[:min(len(ps.Data), MaxPlanesAsistente)] {
		nombre := limpiarDato(pl.Nombre, 80)
		t.planesVistos[pl.ID] = recortar(pl.Nombre, 200)
		precio := "precio a confirmar con un asesor"
		if pl.Precio != nil && reMontoPlan.MatchString(*pl.Precio) {
			precio = "Q" + *pl.Precio + " al mes"
		}
		fmt.Fprintf(&b, "- [%d] %s: %s\n", pl.ID, nombre, precio)
	}
	b.WriteString("No crees cotizaciones ni prometas descuentos o plazos de instalación. Si el cliente elige uno, puedes registrarlo con registrar_interesado (plan_interes_id).")
	return resHerramienta{contenido: b.String()}, h
}

// herrPasarAVentas: pasar_a_persona con motivo venta. La nota interna lleva lo que el servidor sabe
// del prospecto (notaVenta); el resumen del modelo va rotulado como dicho por el cliente.
func (m *Modulo) herrPasarAVentas(ctx context.Context, t *turnoIA, l LlamadaIA) resHerramienta {
	var a struct {
		Resumen string `json:"resumen"`
	}
	_ = args(l.Argumentos, &a)
	h := accionHecha{Accion: HerrPasarAVentas, Resultado: "ok"}
	if p, err := m.prospectoDeConv(ctx, t); err == nil && p != nil {
		h.Entidad, h.EntidadID = "prospecto", strconv.FormatInt(p.ID, 10)
	}
	m.registrarAccion(ctx, t, h)
	return pasoVenta(a.Resumen)
}

// notaVenta: lo que la nota de relevo a ventas dice del prospecto (texto del servidor): su número,
// el resultado de la factibilidad y lo que falta. Nunca la distancia, el router ni datos del cliente.
func (m *Modulo) notaVenta(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion) (string, error) {
	falta := []string{}
	b := "Venta: "
	var p *mensajeriabd.ProspectoParaVentaRow
	if c.ProspectoID != nil {
		f, err := q.ProspectoParaVenta(ctx, mensajeriabd.ProspectoParaVentaParams{ID: *c.ProspectoID, Empresa: empresaDeConv(c)})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		if err == nil {
			p = &f
		}
	}
	if p == nil {
		if c.ClienteID != nil {
			b += "es cliente (no se registró como prospecto)."
		} else {
			b += "el interesado no quedó registrado como prospecto."
			falta = append(falta, "registrarlo")
		}
	} else {
		b += "prospecto " + p.Numero + "."
		f, err := q.UltimaFactibilidadProspecto(ctx, p.ID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			b += " Cobertura: sin revisar."
			falta = append(falta, "revisar la cobertura (pedir su ubicación)")
		case err != nil:
			return "", err
		case f.Resultado == comercial.FactibleViable:
			b += " Cobertura: viable en principio (con la ubicación que compartió el cliente)."
			falta = append(falta, "confirmar la instalación")
		default:
			b += " Cobertura: " + f.Resultado + "."
			falta = append(falta, "confirmar la cobertura")
		}
	}
	falta = append(falta, "la cotización formal y el contrato")
	return b + " Falta: " + strings.Join(falta, ", ") + ".", nil
}
