package mensajeria_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/comercial"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// El asistente de IA vende (.claude/integration/asistente-ventas.md): contra Postgres real, con el
// proveedor falso, una planta falsa (viable al norte de la latitud 14) y planes de Argos falsos.

// plantaFalsa: viable con el router 77 a 120 m si lat > 14; si no, no viable a 9 km.
type plantaFalsa struct{}

func (plantaFalsa) Evaluar(_ context.Context, _ *int64, lat, _ float64) (comercial.Evaluacion, error) {
	router, d := int64(77), 120.0
	if lat > 14 {
		return comercial.Evaluacion{Resultado: comercial.FactibleViable, Motor: "distancia", RouterID: &router, RouterNombre: "Torre Norte", DistanciaM: &d}, nil
	}
	lejos := 9000.0
	return comercial.Evaluacion{Resultado: comercial.FactibleNoViable, Motor: "distancia", RouterID: &router, DistanciaM: &lejos}, nil
}

// planesFalsos: los planes de Argos (o Argos caído) y el router con que se pidieron.
type planesFalsos struct {
	mu      sync.Mutex
	caido   bool
	routers []*int64
}

func (p *planesFalsos) Planes(_ context.Context, router *int64, _ string) ([]comercial.PlanComercial, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.routers = append(p.routers, router)
	if p.caido {
		return nil, nucleo.NuevoProblema(http.StatusServiceUnavailable, "argos_no_disponible", "Argos no disponible", "")
	}
	precio, fibra := "250.00", "395.50"
	return []comercial.PlanComercial{{ID: 12, Nombre: "Hogar 20 Mbps", Precio: &precio, Activo: true}, {ID: 13, Nombre: "Fibra 100", Precio: &fibra, Activo: true}}, nil
}

type ventas struct {
	*bandejaIA
	planes *planesFalsos
}

func nuevasVentas(t *testing.T, acciones map[string]any, cambios map[string]any) *ventas {
	planes := &planesFalsos{}
	x := nuevaBandejaIACon(t, func(c *mensajeria.Config) {
		c.Comercial = comercial.Nuevo(comercial.Config{Reloj: c.Ahora, Planta: plantaFalsa{}, Planes: planes})
	})
	acc := map[string]any{"vender": true}
	for k, v := range acciones {
		acc[k] = v
	}
	c := map[string]any{"perfiles": []any{perfilCon(acc, "alta")}, "maxTurnos": 20}
	for k, v := range cambios {
		c[k] = v
	}
	x.autonomo("siempre_primero", c)
	return &ventas{bandejaIA: x, planes: planes}
}

// ubicacion: el cliente comparte su ubicación por WhatsApp (clip → Ubicación).
func (v *ventas) ubicacion(num, wamid string, lat, lon float64) {
	v.t.Helper()
	v.webhook(v.mensajeCliente(num, wamid, fmt.Sprintf(`"type":"location","location":{"latitude":%v,"longitude":%v}`, lat, lon)))
}

type prospectoVenta struct {
	id                   int64
	numero, estado, orig string
	detalle, notas       string
	telefono             *string
	lat                  *float64
	creadoPor            *int64
	plan                 *int64
}

// prospecto: el prospecto ligado a la conversación (id 0 si no tiene).
func (v *ventas) prospecto(conv string) prospectoVenta {
	v.t.Helper()
	var p prospectoVenta
	err := v.bd.QueryRow(v.ctx, `SELECT p.id, p.numero, p.estado, p.origen, coalesce(p.origen_detalle, ''), p.notas, p.telefono, p.lat, p.creado_por, p.plan_interes_id
		FROM mensajeria.conversaciones c JOIN comercial.prospectos p ON p.id = c.prospecto_id WHERE c.id = $1`, conv).
		Scan(&p.id, &p.numero, &p.estado, &p.orig, &p.detalle, &p.notas, &p.telefono, &p.lat, &p.creadoPor, &p.plan)
	if err != nil && !strings.Contains(err.Error(), "no rows") {
		v.t.Fatal(err)
	}
	return p
}

func (v *ventas) notas(conv string) string {
	v.t.Helper()
	var s string
	if err := v.bd.QueryRow(v.ctx, `SELECT coalesce(string_agg(texto, ' | ' ORDER BY seq), '') FROM mensajeria.conversacion_mensajes WHERE conversacion_id = $1 AND direccion = 'nota'`, conv).Scan(&s); err != nil {
		v.t.Fatal(err)
	}
	return s
}

const registrar = `{"nombre": "Marta Pérez", "direccion": "5a avenida 10-20, zona 1", "plan_interes_id": 0}`

// De punta a punta: registra al interesado, revisa la cobertura con su ubicación, le da los planes de
// lista y lo pasa a ventas con la nota del prospecto. Todo auditado como asistente_ia, con sus eventos.
func TestVentasDePuntaAPunta(t *testing.T) {
	v := nuevasVentas(t, nil, nil)
	num := numeroCliente()
	c := v.turno(num, "wamid.ve1", "Hola, quiero contratar internet. Soy Marta Pérez, vivo en la 5a avenida 10-20 zona 1", "Planes y precios",
		llama("registrar_interesado", registrar), dice("Gracias, Marta. ¿Me compartes tu ubicación por WhatsApp (clip → Ubicación) para revisar tu zona?"))
	conv := cid(c)
	p := v.prospecto(conv)
	if p.id == 0 || p.estado != "nuevo" || p.orig != "otro" || p.detalle != mensajeria.OrigenDetalleAsistente || p.creadoPor != nil || p.telefono == nil ||
		!strings.Contains(p.notas, mensajeria.PrefijoDichoPorCliente) {
		t.Fatalf("prospecto: %+v (acciones %v)", p, v.acciones(conv))
	}
	if a := strings.Join(v.acciones(conv), ","); a != "registrar_interesado:ok,responder:ok" {
		t.Fatalf("acciones: %s", a)
	}
	if a := c["actividadAsistente"].(map[string]any); a["tipo"] != "prospecto_registrado" || !strings.Contains(fmt.Sprint(a["texto"]), p.numero) {
		t.Fatalf("actividad: %v", a)
	}
	if n := v.contar(`SELECT count(*) FROM mensajeria.conversacion_vinculos WHERE conversacion_id = $1 AND tipo = 'prospecto' AND entidad_id = $2`, conv, fmt.Sprint(p.id)); n != 1 {
		t.Fatal("el prospecto no quedó ligado a la conversación")
	}
	if n := v.contar(`SELECT count(*) FROM auditoria.acciones WHERE accion = 'prospectos.crear' AND actor_tipo = 'asistente_ia' AND canal = 'ia' AND resultado = 'ok' AND entidad_id = $1`, fmt.Sprint(p.id)); n != 1 {
		t.Fatal("crear el prospecto no quedó auditado como asistente_ia")
	}
	if n := v.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'prospecto.creado' AND payload->>'prospecto_id' = $1`, fmt.Sprint(p.id)); n != 1 {
		t.Fatalf("prospecto.creado: %d", n)
	}
	if n := v.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'conversacion.vinculo_creado' AND payload->>'conversacion_id' = $1
		AND payload->>'tipo' = 'prospecto' AND payload->>'entidad_id' = $2`, conv, fmt.Sprint(p.id)); n != 1 {
		t.Fatalf("conversacion.vinculo_creado: %d", n)
	}
	if n := v.contar(`SELECT count(*) FROM integracion.outbox WHERE evento = 'asistente.accion_ejecutada' AND payload->>'conversacion_id' = $1
		AND payload->>'accion' = 'registrar_interesado' AND payload->>'entidad' = 'prospecto'`, conv); n != 1 {
		t.Fatal("falta asistente.accion_ejecutada de registrar_interesado")
	}

	// Comparte su ubicación: la cobertura sale de ahí (nunca de la dirección escrita).
	v.ubicacion(num, "wamid.ve2", 14.62, -90.51)
	*v.reloj = v.reloj.Add(21 * time.Second)
	v.turno(num, "wamid.ve3", "Listo, ahí te la mandé. ¿Qué planes tienen?", "Planes y precios",
		llama("evaluar_cobertura", `{}`), llama("ver_planes", `{}`),
		dice("Por la ubicación que nos compartiste, en principio llegamos a tu zona; un asesor te confirma la instalación. Tenemos Hogar 20 Mbps a Q250.00 al mes y Fibra 100 a Q395.50 al mes."))
	p = v.prospecto(conv)
	if p.lat == nil || *p.lat != 14.62 || p.estado != "factibilidad" {
		t.Fatalf("el prospecto no guardó la ubicación: %+v (acciones %v)", p, v.acciones(conv))
	}
	if n := v.contar(`SELECT count(*) FROM comercial.factibilidades WHERE prospecto_id = $1 AND resultado = 'viable' AND evaluada_por IS NULL`, p.id); n != 1 {
		t.Fatal("falta la factibilidad viable")
	}
	// Los planes se pidieron con el router de la factibilidad viable.
	v.planes.mu.Lock()
	if len(v.planes.routers) != 1 || v.planes.routers[0] == nil || *v.planes.routers[0] != 77 {
		t.Fatalf("router de los planes: %v", v.planes.routers)
	}
	v.planes.mu.Unlock()
	// El modelo nunca ve la distancia, el router ni la caja.
	cuerpos := v.ia.cuerposAutonomos()
	ultimo := cuerpos[len(cuerpos)-1]
	if !strings.Contains(ultimo, "Resultado: viable") {
		t.Fatal("lo que vio el modelo de la cobertura no es la frase fija")
	}
	for _, no := range []string{"Torre Norte", "120 m", "distancia", "router_id"} {
		if strings.Contains(ultimo, no) {
			t.Fatalf("el modelo vio %q", no)
		}
	}
	ms := v.delAsistente(conv)
	if !strings.Contains(textoDe(ms[len(ms)-1]), "en principio llegamos") {
		t.Fatalf("no envió la respuesta: %q (acciones %v)", textoDe(ms[len(ms)-1]), v.acciones(conv))
	}

	// Elige y pasa a ventas: la nota lleva el prospecto, la cobertura y lo que falta.
	c = v.turno(num, "wamid.ve4", "Me interesa el de 20, ¿cómo sigo?", "Planes y precios", llama("pasar_a_ventas", `{"resumen": "Quiere el plan Hogar 20 Mbps"}`))
	v.exigirPaso(c, "venta")
	if a := c["asistente"].(map[string]any); a["motivoPaso"] != "venta" {
		t.Fatalf("motivoPaso: %v", a["motivoPaso"])
	}
	nota := v.notas(conv)
	for _, s := range []string{"quiere contratar", "prospecto " + p.numero, "viable en principio", "Falta:", "cotización formal", "Según el cliente: Quiere el plan Hogar 20 Mbps"} {
		if !strings.Contains(nota, s) {
			t.Fatalf("la nota no dice %q: %s", s, nota)
		}
	}
	if a := strings.Join(v.acciones(conv), ","); !strings.Contains(a, "pasar_a_ventas:ok") {
		t.Fatalf("acciones: %s", a)
	}
	// Nunca más de lo que da el permiso del asistente: no ganó ni cotizó.
	if n := v.contar(`SELECT count(*) FROM comercial.cotizaciones WHERE prospecto_id = $1`, p.id); n != 0 {
		t.Fatal("el asistente no cotiza")
	}
}

// Las reglas de honestidad: sin ubicación no se inventan coordenadas ni se promete cobertura; un
// resultado que no es viable tampoco; los precios solo los de ver_planes.
func TestVentasHonestidad(t *testing.T) {
	v := nuevasVentas(t, nil, nil)
	num := numeroCliente()
	c := v.turno(num, "wamid.vh1", "Quiero internet en mi casa, soy Luis Gómez de la 3a calle zona 5", "Planes y precios",
		llama("registrar_interesado", `{"nombre": "Luis Gómez", "direccion": "3a calle, zona 5"}`), llama("evaluar_cobertura", `{}`),
		dice("¡Sí hay cobertura en tu zona!"))
	conv := cid(c)
	p := v.prospecto(conv)
	if p.lat != nil {
		t.Fatal("sin ubicación no se inventan coordenadas")
	}
	if n := v.contar(`SELECT count(*) FROM comercial.factibilidades WHERE prospecto_id = $1 AND resultado = 'indeterminado' AND motivo = 'sin_coordenadas'`, p.id); n != 1 {
		t.Fatal("sin ubicación la factibilidad queda indeterminada (sin_coordenadas)")
	}
	cuerpos := v.ia.cuerposAutonomos()
	if !strings.Contains(cuerpos[len(cuerpos)-1], "no ha compartido su ubicación") {
		t.Fatal("el modelo no supo que falta la ubicación")
	}
	// Prometió cobertura sin resultado viable: no se envía y sigue una persona.
	v.exigirPaso(c, "sin_respuesta")
	for _, m := range v.delAsistente(conv) {
		if strings.Contains(textoDe(m), "cobertura") {
			t.Fatalf("se envió una promesa de cobertura: %q", textoDe(m))
		}
	}

	// Ubicación lejana: no viable. Tampoco dice que no hay cobertura.
	v2 := numeroCliente()
	c2 := v.turno(v2, "wamid.vh2", "Quiero contratar, soy Ana Ruiz, aldea El Rancho", "Planes y precios",
		llama("registrar_interesado", `{"nombre": "Ana Ruiz", "direccion": "Aldea El Rancho"}`), dice("Gracias, Ana. ¿Me compartes tu ubicación?"))
	conv2 := cid(c2)
	v.ubicacion(v2, "wamid.vh3", 13.9, -90.2)
	*v.reloj = v.reloj.Add(21 * time.Second)
	c2 = v.turno(v2, "wamid.vh4", "Ya está", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Lo siento, no tenemos cobertura en esa zona."))
	v.exigirPaso(c2, "sin_respuesta")
	cuerpos = v.ia.cuerposAutonomos()
	if u := cuerpos[len(cuerpos)-1]; !strings.Contains(u, "Resultado: no_viable") || !strings.Contains(u, "No digas que hay ni que no hay cobertura") {
		t.Fatal("el resultado no viable no llegó con su frase fija")
	}
	_ = conv2

	// Un precio que no salió de ver_planes no se envía.
	v3 := numeroCliente()
	c3 := v.turno(v3, "wamid.vh5", "¿Cuánto cuesta el internet?", "Planes y precios", llama("ver_planes", `{}`), dice("El plan Hogar 20 Mbps cuesta Q199 al mes."))
	v.exigirPaso(c3, "sin_respuesta")
	// Con Argos caído no hay planes ni precios: el modelo lo sabe.
	v.planes.mu.Lock()
	v.planes.caido = true
	v.planes.mu.Unlock()
	v4 := numeroCliente()
	v.turno(v4, "wamid.vh6", "¿Qué planes tienen?", "Planes y precios", llama("ver_planes", `{}`), llama("pasar_a_ventas", `{"resumen": "Pregunta por los planes"}`))
	cuerpos = v.ia.cuerposAutonomos()
	if !strings.Contains(cuerpos[len(cuerpos)-1], "No hay planes disponibles") {
		t.Fatal("con Argos caído el modelo debía saber que no hay planes")
	}
}

// Las reglas y los topes: apagada de fábrica, un prospecto por conversación, el prospecto abierto del
// número se reutiliza, un cliente no se registra, tope por día de la empresa y de coberturas.
func TestVentasReglasYTopes(t *testing.T) {
	// Sin vender encendida, el modelo no recibe las herramientas (y si las pide, se rechazan).
	x := nuevasVentas(t, map[string]any{"vender": false}, nil)
	num := numeroCliente()
	c := x.turno(num, "wamid.vr0", "Quiero contratar", "Planes y precios", llama("registrar_interesado", registrar), dice("Te paso con ventas."))
	if cuerpos := x.ia.cuerposAutonomos(); strings.Contains(cuerpos[0], "registrar_interesado\"") {
		t.Fatal("con vender apagada no se ofrecen sus herramientas")
	}
	if x.prospecto(cid(c)).id != 0 || !strings.Contains(strings.Join(x.acciones(cid(c)), ","), "herramienta_no_permitida:rechazada") {
		t.Fatalf("con vender apagada no se registra nada: %v", x.acciones(cid(c)))
	}

	v := nuevasVentas(t, nil, map[string]any{"ventas": map[string]any{"prospectosPorDiaEmpresa": 1, "coberturasPorDia": 1}})
	r := v.api(v.admin, http.MethodGet, "/asistente/ajustes", nil)
	v.exigir(r, http.StatusOK)
	if aj := r.cuerpo["ventas"].(map[string]any); aj["prospectosPorDiaEmpresa"] != float64(1) || aj["coberturasPorDia"] != float64(1) {
		t.Fatalf("ventas: %v", aj)
	}
	v.exigir(v.ajustes(map[string]any{"ventas": map[string]any{"prospectosPorDiaEmpresa": 0, "coberturasPorDia": 1}}), http.StatusUnprocessableEntity)
	v.exigir(v.ajustes(map[string]any{"ventas": map[string]any{"prospectosPorDiaEmpresa": 30, "coberturasPorDia": 11}}), http.StatusUnprocessableEntity)
	// El tope del día cuenta los del asistente en la empresa: se limpia lo de otras pruebas.
	if _, err := v.bd.Exec(v.ctx, `UPDATE comercial.prospectos SET created_at = created_at - interval '2 days' WHERE idempotencia LIKE 'asistente_ia:%'`); err != nil {
		t.Fatal(err)
	}

	n1 := numeroCliente()
	c1 := v.turno(n1, "wamid.vr1", "Quiero contratar", "Planes y precios", llama("registrar_interesado", registrar), dice("Gracias, Marta."))
	conv1 := cid(c1)
	p1 := v.prospecto(conv1)
	if p1.id == 0 {
		t.Fatalf("no registró: %v", v.acciones(conv1))
	}
	// Otra vez en la misma conversación: lo reconoce y no crea otro.
	v.turno(n1, "wamid.vr2", "Soy Marta, ¿me registraste?", "Planes y precios", llama("registrar_interesado", registrar), dice("Sí, Marta, ya tenemos tus datos."))
	if n := v.contar(`SELECT count(*) FROM comercial.prospectos WHERE telefono = $1`, *p1.telefono); n != 1 {
		t.Fatalf("prospectos del número: %d", n)
	}
	// Tope de coberturas por conversación (1): la segunda revisión del día pasa a ventas.
	v.turno(n1, "wamid.vr3", "¿Llegan a mi casa?", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Un asesor revisa tu zona y te confirma."))
	c1 = v.turno(n1, "wamid.vr4", "¿Y ahora?", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Un asesor revisa tu zona y te confirma."))
	v.exigirPaso(c1, "venta")
	if !strings.Contains(v.notas(conv1), "varias veces hoy") {
		t.Fatalf("nota: %s", v.notas(conv1))
	}

	// Tope por día de la empresa (1): el segundo interesado pasa a ventas sin crear nada.
	n2 := numeroCliente()
	c2 := v.turno(n2, "wamid.vr5", "Quiero contratar", "Planes y precios", llama("registrar_interesado", `{"nombre": "Pedro Sosa", "direccion": "Zona 7"}`), dice("Gracias."))
	v.exigirPaso(c2, "venta")
	if v.prospecto(cid(c2)).id != 0 || !strings.Contains(v.notas(cid(c2)), "tope de interesados") {
		t.Fatalf("el tope de la empresa no frenó: %s", v.notas(cid(c2)))
	}

	// Un cliente que pide otro servicio: ventas, sin prospecto (y sin registrar ni evaluar).
	conv3, _ := v.conClienteArgos()
	*v.reloj = v.reloj.Add(21 * time.Second)
	n3 := v.numeroDe(conv3)
	c3 := v.turno(n3, "wamid.vr6", "Quiero otro servicio para mi negocio", "Planes y precios", llama("pasar_a_ventas", `{"resumen": "Otro servicio"}`))
	v.exigirPaso(c3, "venta")
	cuerpos := v.ia.cuerposAutonomos()
	if strings.Contains(cuerpos[len(cuerpos)-1], "registrar_interesado\"") {
		t.Fatal("a un cliente no se le ofrece registrar_interesado")
	}
	if v.prospecto(conv3).id != 0 || !strings.Contains(v.notas(conv3), "es cliente") {
		t.Fatalf("cliente: %s", v.notas(conv3))
	}

	// El prospecto abierto del número (creado en el panel) se liga, no se duplica.
	if _, err := v.bd.Exec(v.ctx, `UPDATE comercial.prospectos SET created_at = created_at - interval '2 days' WHERE idempotencia LIKE 'asistente_ia:%'`); err != nil {
		t.Fatal(err)
	}
	n4 := numeroCliente()
	var previo int64
	if err := v.bd.QueryRow(v.ctx, `INSERT INTO comercial.prospectos (empresa_id, origen, nombre, direccion, telefono) VALUES (1, 'panel', 'Rosa Paz', 'Zona 9', $1) RETURNING id`,
		"+502 "+n4[3:7]+"-"+n4[7:]).Scan(&previo); err != nil {
		t.Fatal(err)
	}
	// Llega después de creada la conversación por otro camino: se crea sin prospecto y se liga al registrar.
	c4 := v.llega(n4, "wamid.vr7", "Hola", "Planes y precios")
	if _, err := v.bd.Exec(v.ctx, `UPDATE mensajeria.conversaciones SET prospecto_id = NULL WHERE id = $1`, c4); err != nil {
		t.Fatal(err)
	}
	v.guion(llama("registrar_interesado", `{"nombre": "Rosa Paz", "direccion": "Zona 9"}`), dice("Gracias, Rosa."))
	v.correr(c4)
	if p := v.prospecto(c4); p.id != previo {
		t.Fatalf("no ligó el prospecto abierto del número: %+v (acciones %v)", p, v.acciones(c4))
	}
	if n := v.contar(`SELECT count(*) FROM mensajeria.conversacion_mensajes WHERE conversacion_id = $1 AND direccion = 'sistema' AND evento->>'tipo' = 'prospecto_vinculado'`, c4); n != 1 {
		t.Fatal("falta el mensaje de sistema prospecto_vinculado")
	}
}

// El asistente no tiene los permisos de venta fuera de sus herramientas: crear un prospecto por la
// bandeja como asistente sin la acción encendida se rechaza.
func TestVentasPermisosDelActor(t *testing.T) {
	v := nuevasVentas(t, nil, nil)
	num := numeroCliente()
	conv := v.llega(num, "wamid.vp1", "Hola", "Planes y precios")
	id, _ := strconv.ParseInt(conv, 10, 64)
	_, err := v.m.Conv.CrearProspec.Ejecutar(mensajeria.CtxAsistenteIA(v.ctx, 1), mensajeria.EntradaProspectoConv{ID: id,
		EntradaCrearProspecto: comercial.EntradaCrearProspecto{Nombre: "X Y", Direccion: "Zona 1"}})
	var pr *nucleo.Problema
	if err == nil || !errors.As(err, &pr) || pr.Status != http.StatusForbidden {
		t.Fatalf("el asistente sin la acción vender no crea prospectos: %v", err)
	}
}

// Revisión de seguridad de #381: el asistente solo escribe coordenadas y evalúa la factibilidad de un
// prospecto que registró él, sin factibilidad manual y antes de cotizar. Si no, pasa a ventas sin
// tocar nada (las coordenadas y la factibilidad manual del técnico quedan como estaban).
func TestVentasNoPisaProspectosAjenos(t *testing.T) {
	v := nuevasVentas(t, nil, nil)
	intocado := func(conv, que string, lat *float64, factibilidades int) {
		t.Helper()
		p := v.prospecto(conv)
		if (lat == nil) != (p.lat == nil) || (lat != nil && *p.lat != *lat) {
			t.Fatalf("%s: el asistente cambió las coordenadas: %v", que, p.lat)
		}
		if n := v.contar(`SELECT count(*) FROM comercial.factibilidades WHERE prospecto_id = $1`, p.id); n != factibilidades {
			t.Fatalf("%s: factibilidades %d, esperaba %d", que, n, factibilidades)
		}
		if !strings.Contains(v.notas(conv), "la cobertura la confirma una persona") {
			t.Fatalf("%s: nota %s", que, v.notas(conv))
		}
	}

	// 1. Con una factibilidad manual (visita técnica) no viable: un pin nuevo no la tapa.
	n1 := numeroCliente()
	c1 := cid(v.turno(n1, "wamid.vs1", "Quiero contratar", "Planes y precios", llama("registrar_interesado", registrar), dice("Gracias, Marta.")))
	p1 := v.prospecto(c1)
	if _, err := v.bd.Exec(v.ctx, `UPDATE comercial.prospectos SET lat = 13.5, lon = -90.1, estado = 'factibilidad' WHERE id = $1`, p1.id); err != nil {
		t.Fatal(err)
	}
	if _, err := v.bd.Exec(v.ctx, `INSERT INTO comercial.factibilidades (empresa_id, prospecto_id, resultado, motor, lat, lon, notas)
		VALUES (1, $1, 'no_viable', 'manual', 13.5, -90.1, 'El técnico visitó: no hay paso de fibra.')`, p1.id); err != nil {
		t.Fatal(err)
	}
	v.ubicacion(n1, "wamid.vs2", 14.62, -90.51)
	*v.reloj = v.reloj.Add(21 * time.Second)
	c := v.turno(n1, "wamid.vs3", "Ya te mandé otra ubicación", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Un asesor revisa tu zona."))
	v.exigirPaso(c, "venta")
	lat := 13.5
	intocado(c1, "manual", &lat, 1)

	// 2. Cotizado: las coordenadas ya las usa la cotización.
	n2 := numeroCliente()
	c2 := cid(v.turno(n2, "wamid.vs4", "Quiero contratar", "Planes y precios", llama("registrar_interesado", `{"nombre": "Ana Ruiz", "direccion": "Zona 4"}`), dice("Gracias, Ana.")))
	if _, err := v.bd.Exec(v.ctx, `UPDATE comercial.prospectos SET estado = 'cotizado' WHERE id = $1`, v.prospecto(c2).id); err != nil {
		t.Fatal(err)
	}
	v.ubicacion(n2, "wamid.vs5", 14.62, -90.51)
	*v.reloj = v.reloj.Add(21 * time.Second)
	c = v.turno(n2, "wamid.vs6", "Listo", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Un asesor revisa tu zona."))
	v.exigirPaso(c, "venta")
	intocado(c2, "cotizado", nil, 0)

	// 3. Un prospecto que no registró el asistente (del panel, ligado por su número).
	n3 := numeroCliente()
	var ajeno int64
	if err := v.bd.QueryRow(v.ctx, `INSERT INTO comercial.prospectos (empresa_id, origen, nombre, direccion, telefono) VALUES (1, 'panel', 'Rosa Paz', 'Zona 9', $1) RETURNING id`,
		"+502 "+n3[3:7]+"-"+n3[7:]).Scan(&ajeno); err != nil {
		t.Fatal(err)
	}
	c3 := v.llega(n3, "wamid.vs7", "Hola, ¿llegan a mi casa?", "Planes y precios")
	if p := v.prospecto(c3); p.id != ajeno {
		t.Fatalf("la conversación no quedó con el prospecto del número: %+v", p)
	}
	v.ubicacion(n3, "wamid.vs8", 14.62, -90.51)
	*v.reloj = v.reloj.Add(21 * time.Second)
	c = v.turno(n3, "wamid.vs9", "Ahí va", "Planes y precios", llama("evaluar_cobertura", `{}`), dice("Un asesor revisa tu zona."))
	v.exigirPaso(c, "venta")
	intocado(c3, "ajeno", nil, 0)
}

// Las frases que dan la cobertura por hecha se bloquean sin una factibilidad viable (y pasan con ella).
func TestVentasFrasesDeCobertura(t *testing.T) {
	for _, s := range []string{"¡Sí hay cobertura en tu zona!", "Sí cubrimos tu colonia.", "Tu zona está cubierta.", "Damos servicio en tu zona.",
		"Estás dentro del área de cobertura.", "Tu dirección tiene cobertura.", "Llegamos a tu colonia sin problema.", "Lo siento, no tenemos cobertura ahí.",
		"Estás fuera del área de cobertura.", "Tenemos internet en esa zona."} {
		if mensajeria.TextoAutonomoValido(s, nil, nil, nil) {
			t.Errorf("sin factibilidad viable pasó: %q", s)
		}
		if !mensajeria.TextoAutonomoValido(s, nil, nil, []string{mensajeria.ResCobertura}) {
			t.Errorf("con factibilidad viable no pasó: %q", s)
		}
	}
	for _, s := range []string{"Depende de la cobertura.", "Un asesor revisa tu zona y te confirma.", "¿Me compartes tu ubicación?"} {
		if !mensajeria.TextoAutonomoValido(s, nil, nil, nil) {
			t.Errorf("una frase neutral no pasó: %q", s)
		}
	}
}
