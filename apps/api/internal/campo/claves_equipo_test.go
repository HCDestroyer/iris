package campo_test

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Claves de los equipos del cliente (contrato argosisp.md 0.16.0 §14) de punta a punta: el lote del
// teléfono anota la clave → depósito cifrado y pendiente esperando el cierre → orden.cerrada con
// clave_registrada → la cola la manda detrás de los equipos → Argos falso → se borra al 200.

const clavePrueba = "Clave-Del-Router-Prueba-2026"

const usuarioPrueba = "admin-cliente-prueba"

// rutaClave: la ruta de Argos de las claves del servicio de entornoTitular.instalacion.
const rutaClave = "/servicios/9901/equipos-cliente/clave"

func nuevoEntornoClaves(t *testing.T, contrato string) *entornoTitular {
	t.Helper()
	e := nuevoEntornoTitular(t)
	exec(t, `UPDATE integracion.conectores SET contrato_remoto = $1 WHERE sistema = 'argosisp'`, contrato)
	t.Cleanup(func() {
		for _, sql := range []string{"DELETE FROM campo.orden_claves_omision", "DELETE FROM campo.ajustes"} {
			if _, err := pruebas.Pool(t).Exec(context.Background(), sql); err != nil {
				t.Error(err)
			}
		}
	})
	return e
}

func anotar(orden int64, rol string, id map[string]any, usuario bool) campo.OperacionLote {
	d := map[string]any{"rol": rol, "clave": clavePrueba}
	for k, v := range id {
		d[k] = v
	}
	if usuario {
		d["usuario"] = usuarioPrueba
	}
	return op(campo.OpAnotarClaveEquipo, orden, d)
}

// instalacionClaves: instalación en sitio del técnico con la identidad validada por un supervisor
// (el cierre no la exige).
func (e *entornoTitular) instalacionClaves(tec int64, ct context.Context) campo.Orden {
	e.t.Helper()
	o := e.instalacion(tec, ct, false)
	f := deber(e.m.VerOrden.Ejecutar(e.cs, campo.EntradaVerOrden{ID: o.ID}))(e.t)
	deber(e.m.Titular.ValidarIdentidad.Ejecutar(e.cs, campo.EntradaValidarIdentidad{ID: o.ID, Version: f.Version, Motivo: "Validada para la prueba de claves"}))(e.t)
	return o
}

func (e *entornoTitular) claves(id int64) campo.ClavesEquipoOrden {
	e.t.Helper()
	return deber(e.m.VerClaves.Ejecutar(e.cs, campo.EntradaVerOrden{ID: id}))(e.t)
}

// cerrarInstalacion: el trabajo de la instalación (equipo HWTC1234) y el cierre, ya en sitio.
func (e *entornoTitular) cerrarInstalacion(ct context.Context, orden int64) {
	e.t.Helper()
	r := e.lote(ct, trabajoDeInstalacion(orden)[2:]...)
	if fin := r.Resultados[len(r.Resultados)-1]; fin.Estado != "aplicada" {
		e.t.Fatalf("cierre: %+v", fin.Error)
	}
}

// sinClave: la clave y el usuario no están en ninguna tabla de Iris fuera del depósito cifrado, y en
// la auditoría la clave queda como ***.
func sinClave(t *testing.T) {
	t.Helper()
	for _, secreto := range []string{clavePrueba, usuarioPrueba} {
		for _, consulta := range []string{
			"SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE $1 OR coalesce(resultado::text, '') LIKE $1 OR coalesce(error::text, '') LIKE $1",
			"SELECT count(*) FROM auditoria.cambios WHERE coalesce(antes::text, '') LIKE $1 OR coalesce(despues::text, '') LIKE $1",
			"SELECT count(*) FROM integracion.outbox WHERE payload::text LIKE $1",
			"SELECT count(*) FROM integracion.entrantes WHERE payload::text LIKE $1",
			"SELECT count(*) FROM integracion.pendientes p WHERE row_to_json(p)::text LIKE $1",
			"SELECT count(*) FROM campo.operaciones_sync WHERE coalesce(resultado::text, '') LIKE $1",
			"SELECT count(*) FROM integracion.datos_transito WHERE position(convert_to('" + secreto + "', 'UTF8') in coalesce(cifrado, ''::bytea)) > 0 AND $1 <> ''",
		} {
			if n := contar(t, consulta, "%"+secreto+"%"); n != 0 {
				t.Fatalf("%q quedó fuera del depósito: %d filas en %q", secreto, n, consulta[:60])
			}
		}
	}
	if n := contar(t, `SELECT count(*) FROM auditoria.acciones a, jsonb_path_query(a.entrada, 'lax $.**.clave') v
		WHERE a.accion IN ('ordenes.anotar_clave_equipo', 'campo.sincronizar') AND v <> '"***"'::jsonb AND $1 <> ''`, "x"); n != 0 {
		t.Fatalf("la clave sin máscara en la auditoría: %d", n)
	}
	if n := contar(t, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'ordenes.anotar_clave_equipo' AND entrada->>'clave' = '***'`); n == 0 {
		t.Fatal("la auditoría de anotar debe llevar la clave como ***")
	}
}

func TestClavesEquiposHastaArgosDetrasDeLosEquipos(t *testing.T) {
	e := nuevoEntornoClaves(t, "0.16.0")
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionClaves(tec, ct)

	router := anotar(o.ID, "router_cliente", map[string]any{"serie": "hwtc1234"}, true)
	antena := anotar(o.ID, "antena_cliente", map[string]any{"mac": "aa-bb-cc-dd-ee-ff"}, false)
	esperar(t, e.lote(ct, router, router, antena), "aplicada", "duplicada", "aplicada")
	// Antes del cierre: esperan, con la clave solo en el depósito cifrado.
	c := e.claves(o.ID)
	if !c.Disponible || c.Exigidas || len(c.Equipos) != 2 || c.Equipos[0].Estado != "por_enviar" || c.Equipos[0].ID != router.ID ||
		*c.Equipos[0].Serie != "HWTC1234" || !c.Equipos[0].ConUsuario || *c.Equipos[1].MAC != "AA:BB:CC:DD:EE:FF" || c.Equipos[1].ConUsuario {
		t.Fatalf("claves por enviar: %+v", c)
	}
	if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o.ID); n != 2 {
		t.Fatalf("dos depósitos cifrados: %d", n)
	}
	e.procesar()
	if l := e.falso.porClave(pendientes.ClaveClaveEquipo(o.ID, uuid.MustParse(router.ID))); l != nil {
		t.Fatalf("la clave no sale antes del cierre: %+v", l)
	}

	e.cerrarInstalacion(ct, o.ID)
	// orden.cerrada: clave_registrada por equipo, nunca la clave.
	var crudo []byte
	if err := pruebas.Pool(t).QueryRow(context.Background(),
		"SELECT payload FROM integracion.outbox WHERE evento = 'orden.cerrada' AND payload->>'orden_id' = $1", strconv.FormatInt(o.ID, 10)).Scan(&crudo); err != nil {
		t.Fatal(err)
	}
	var cerrada struct {
		Equipos []map[string]any `json:"equipos"`
	}
	_ = json.Unmarshal(crudo, &cerrada)
	if len(cerrada.Equipos) != 1 || cerrada.Equipos[0]["clave_registrada"] != true {
		t.Fatalf("orden.cerrada.equipos[].clave_registrada: %s", crudo)
	}
	e.relay()
	claveRouter := pendientes.ClaveClaveEquipo(o.ID, uuid.MustParse(router.ID))
	p := e.pendiente(claveRouter)
	// Detrás de todo lo que aplica los equipos y aún puede aplicarse: activar-instalacion; el comodato
	// nació fallido (el técnico de la prueba no está vinculado a Argos) y no la detiene: la clave crea
	// el equipo por rol y serie (§14.3) y el comodato lo liga después (§14.4).
	activar, comodato := e.pendiente("iris:instalacion:"+strconv.FormatInt(o.ID, 10)), e.pendiente("iris:comodato:"+strconv.FormatInt(o.ID, 10)+":HWTC1234")
	if comodato.Estado != pendientes.EstadoFallidoNegocio {
		t.Fatalf("comodato de la prueba: %+v", comodato)
	}
	if p.Estado != pendientes.EstadoPendiente || !slices.Equal(p.DependeDe, []int64{activar.ID}) ||
		p.Actor == nil || *p.Actor != "usuario:"+strconv.FormatInt(tec, 10) {
		t.Fatalf("la clave sale detrás de los equipos: %+v (activar %d, comodato %d)", p, activar.ID, comodato.ID)
	}

	e.procesar()
	llamadas := e.falso.recibidas()
	iClave := slices.IndexFunc(llamadas, func(l llamadaArgos) bool { return l.Clave == claveRouter })
	iActivar := slices.IndexFunc(llamadas, func(l llamadaArgos) bool { return strings.HasPrefix(l.Clave, "iris:instalacion:") })
	if iClave < 0 || iActivar < 0 || iClave < iActivar {
		t.Fatalf("orden de las llamadas: clave %d, activar %d", iClave, iActivar)
	}
	l := llamadas[iClave]
	if l.Ruta != rutaClave || l.Actor != "usuario:"+strconv.FormatInt(tec, 10) || l.JSON["rol"] != "router_cliente" || l.JSON["serie"] != "HWTC1234" ||
		l.JSON["clave"] != clavePrueba || l.JSON["usuario"] != usuarioPrueba || l.JSON["con_usuario"] != nil || l.JSON["mac"] != nil || l.JSON["equipo_id"] != nil || l.JSON["version"] != nil {
		t.Fatalf("llamada de la clave: %+v", l)
	}
	if !strings.HasPrefix(l.Clave, "iris:clave-equipo:"+strconv.FormatInt(o.ID, 10)+":") {
		t.Fatalf("Idempotency-Key: %s", l.Clave)
	}
	// Al 200 se borra la clave del depósito (§14.5).
	if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o.ID); n != 0 {
		t.Fatalf("la clave se borra al 200: %d", n)
	}
	c = e.claves(o.ID)
	if c.Equipos[0].Estado != "registrada" || c.Equipos[1].Estado != "registrada" {
		t.Fatalf("registradas: %+v", c.Equipos)
	}
	// Ni la respuesta del endpoint ni la ficha la traen.
	b, _ := json.Marshal(c)
	d, _ := json.Marshal(deber(e.m.VerOrden.Ejecutar(e.cs, campo.EntradaVerOrden{ID: o.ID}))(t))
	if strings.Contains(string(b)+string(d), clavePrueba) || strings.Contains(string(b)+string(d), usuarioPrueba) {
		t.Fatal("la clave o el usuario en una respuesta de Iris")
	}
	sinClave(t)
}

func TestClaveEquipoDistintoYReemplazo(t *testing.T) {
	e := nuevoEntornoClaves(t, "0.16.0")
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionClaves(tec, ct)
	router := anotar(o.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, false)
	esperar(t, e.lote(ct, router), "aplicada")
	e.cerrarInstalacion(ct, o.ID)
	e.relay()
	e.falso.rechazar(rutaClave, `409:equipo_cliente_distinto;{"actual":{"rol":"router_cliente","serie":"VIEJO-123","mac":null}}`)
	e.procesar()

	c := e.claves(o.ID)
	k := c.Equipos[0]
	if k.Estado != "error" || k.Codigo == nil || *k.Codigo != pendientes.CodigoEquipoClienteDistinto || k.Actual == nil || *k.Actual.Serie != "VIEJO-123" ||
		!k.Reemplazable || k.Reintentable || k.Detalle == nil || !strings.Contains(*k.Detalle, "Reemplazar equipo") {
		t.Fatalf("409 equipo_cliente_distinto visible: %+v", k)
	}
	// La clave se conserva para reemplazar.
	if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o.ID); n != 1 {
		t.Fatalf("con 409 la clave se conserva: %d", n)
	}
	// Un técnico no reemplaza.
	_, err := e.m.ReemplazarClave.Ejecutar(ct, campo.EntradaReemplazarClave{ID: o.ID, PendienteID: k.PendienteID,
		Body: campo.CuerpoReemplazarClave{Version: k.Version, Motivo: "El técnico cambió el router"}})
	prohibidoONoEncontrado(t, err)
	in := campo.EntradaReemplazarClave{ID: o.ID, PendienteID: k.PendienteID}
	_, err = e.m.ReemplazarClave.Ejecutar(e.cs, in)
	problema(t, err, 422, "validacion") // sin motivo
	in.Body.Motivo = "El técnico cambió el router del cliente"
	in.Body.Version = k.Version + 7
	_, err = e.m.ReemplazarClave.Ejecutar(e.cs, in)
	problema(t, err, 409, "version")
	in.Body.Version = k.Version
	r := deber(e.m.ReemplazarClave.Ejecutar(e.cs, in))(t)
	if r.Estado != "pendiente" || r.Reemplaza == nil || *r.Reemplaza.Serie != "VIEJO-123" {
		t.Fatalf("reemplazo encolado: %+v", r)
	}
	e.procesar()
	clave := pendientes.ClaveClaveEquipo(o.ID, uuid.MustParse(router.ID))
	l := e.falso.porClave(clave)
	if l == nil {
		t.Fatal("la clave no se reenvió a Argos")
	}
	reemplaza, _ := l.JSON["reemplaza"].(map[string]any)
	if reemplaza["serie"] != "VIEJO-123" || l.JSON["clave"] != clavePrueba || l.JSON["serie"] != "HWTC1234" {
		t.Fatalf("reenvío con reemplaza y la misma clave de idempotencia: %+v", l)
	}
	if c := e.claves(o.ID); c.Equipos[0].Estado != "registrada" {
		t.Fatalf("registrada tras reemplazar: %+v", c.Equipos[0])
	}
	if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o.ID); n != 0 {
		t.Fatalf("borrada al 200: %d", n)
	}
	in.Body.Version = e.claves(o.ID).Equipos[0].Version
	_, err = e.m.ReemplazarClave.Ejecutar(e.cs, in)
	problema(t, err, 422, "reemplazo_no_disponible")
	if n := contar(t, "SELECT count(*) FROM integracion.outbox WHERE evento = 'integracion.pendiente_corregido' AND payload->>'idempotency_key' = $1", clave); n != 1 {
		t.Fatalf("integracion.pendiente_corregido: %d", n)
	}
	sinClave(t)
}

func TestClaveEquipoRechazosNoSeReintentanYTemporalesSi(t *testing.T) {
	e := nuevoEntornoClaves(t, "0.16.0")
	tec, ct := e.tecnicoEnEmpresa()
	codigos := []string{"clave_invalida", "usuario_invalido", "mac_invalida", "identificador_requerido", "identificador_doble", "rol_requerido"}
	vistos := []string{}
	for i := 0; i < len(codigos); i += 3 {
		o := e.instalacionClaves(tec, ct)
		esperar(t, e.lote(ct, anotar(o.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, true),
			anotar(o.ID, "antena_cliente", map[string]any{"mac": "AABBCCDDEEFF"}, false),
			anotar(o.ID, "onu", map[string]any{"serie": "ONU-1"}, false)), "aplicada", "aplicada", "aplicada")
		e.cerrarInstalacion(ct, o.ID)
		e.relay()
		e.falso.rechazar(rutaClave, codigos[i:i+3]...)
		e.procesar()
		e.reloj.avanzar(2 * time.Hour)
		e.procesar() // un 422 no se reintenta: nada nuevo
		for _, k := range e.claves(o.ID).Equipos {
			if k.Estado != "error" || k.Codigo == nil || k.Detalle == nil || k.Reintentable || k.Reemplazable || strings.Contains(*k.Detalle, "HTTP") {
				t.Fatalf("422 de negocio con texto claro: %+v", k)
			}
			if pendientes.TextoClaveEquipo(*k.Codigo) != *k.Detalle {
				t.Fatalf("texto del código %s: %q", *k.Codigo, *k.Detalle)
			}
			vistos = append(vistos, *k.Codigo)
		}
		if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o.ID); n != 0 {
			t.Fatalf("un 422 borra la clave: %d", n)
		}
		// Solo «HTTP <status> <código>» y el texto de Iris: nunca el detail de Argos.
		if n := contar(t, `SELECT count(*) FROM integracion.pendientes WHERE entidad_id = $1 AND operacion = 'clave_equipo'
			AND (ultimo_error LIKE '%no cumple la regla%' OR ultimo_error NOT LIKE 'HTTP 422 %')`, strconv.FormatInt(o.ID, 10)); n != 0 {
			t.Fatalf("ultimo_error con el detail de Argos: %d", n)
		}
		if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'integracion.pendiente_fallido' AND payload->>'detalle' LIKE '%no cumple la regla%'
			AND payload->>'operacion' = 'clave_equipo'`); n != 0 {
			t.Fatalf("pendiente_fallido con el detail de Argos: %d", n)
		}
		if n := contar(t, "SELECT count(*) FROM integracion.pendientes WHERE entidad_id = $1 AND operacion = 'clave_equipo' AND intentos <> 1", strconv.FormatInt(o.ID, 10)); n != 0 {
			t.Fatalf("un solo intento por clave rechazada: %d", n)
		}
	}
	slices.Sort(vistos)
	quiero := slices.Clone(codigos)
	slices.Sort(quiero)
	if !slices.Equal(vistos, quiero) {
		t.Fatalf("códigos: %v", vistos)
	}

	// 409 idempotencia_en_curso y 5xx se reintentan con la misma clave (y los mismos bytes).
	o := e.instalacionClaves(tec, ct)
	router := anotar(o.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, true)
	esperar(t, e.lote(ct, router), "aplicada")
	e.cerrarInstalacion(ct, o.ID)
	e.relay()
	e.falso.rechazar(rutaClave, "409:idempotencia_en_curso", "503")
	clave := pendientes.ClaveClaveEquipo(o.ID, uuid.MustParse(router.ID))
	e.procesar()
	if p := e.pendiente(clave); p.Estado != pendientes.EstadoPendiente {
		t.Fatalf("409 idempotencia_en_curso se reintenta: %+v", p)
	}
	for range 2 {
		e.reloj.avanzar(10 * time.Minute)
		e.procesar()
	}
	var cuerpos []string
	for _, l := range e.falso.recibidas() {
		if l.Clave == clave {
			b, _ := json.Marshal(l.JSON)
			cuerpos = append(cuerpos, string(b))
		}
	}
	if len(cuerpos) != 3 || cuerpos[0] != cuerpos[1] || cuerpos[1] != cuerpos[2] {
		t.Fatalf("tres intentos con el mismo cuerpo: %v", len(cuerpos))
	}
	if c := e.claves(o.ID); c.Equipos[0].Estado != "registrada" {
		t.Fatalf("registrada tras reintentar: %+v", c.Equipos[0])
	}
	sinClave(t)
}

func TestClavesExigidasOmitidasYSinContrato(t *testing.T) {
	e := nuevoEntornoClaves(t, "0.16.0")
	tec, ct := e.tecnicoEnEmpresa()
	exec(t, `INSERT INTO campo.ajustes (empresa_id, cierre_exige_claves) VALUES (1, true)`)
	o := e.instalacionClaves(tec, ct)
	if c := e.claves(o.ID); !c.Exigidas {
		t.Fatalf("exigidas: %+v", c)
	}
	esperar(t, e.lote(ct, op(campo.OpOmitirClaves, o.ID, map[string]any{"motivo": "cliente_no_la_dio"})), "rechazada:claves_exigidas")
	r := e.lote(ct, trabajoDeInstalacion(o.ID)[2:]...)
	if fin := r.Resultados[len(r.Resultados)-1]; fin.Error == nil || fin.Error.Codigo() != "faltan_claves_equipo" {
		t.Fatalf("cierre sin claves exigidas: %+v", fin)
	}
	// Validación con los códigos de Argos, sin repetir el valor.
	for _, caso := range []struct {
		datos  map[string]any
		codigo string
	}{
		{map[string]any{"rol": "router_cliente", "mac": "zz-zz", "clave": clavePrueba}, "mac_invalida"},
		{map[string]any{"rol": "router_cliente", "serie": "A", "mac": "AABBCCDDEEFF", "clave": clavePrueba}, "identificador_doble"},
		{map[string]any{"rol": "router_cliente", "clave": clavePrueba}, "identificador_requerido"},
		{map[string]any{"serie": "X1", "clave": clavePrueba}, "rol_requerido"},
		{map[string]any{"rol": "onu", "serie": "X1", "clave": "con\ncontrol"}, "clave_invalida"},
		{map[string]any{"rol": "onu", "serie": "X1", "clave": ""}, "clave_invalida"},
		{map[string]any{"rol": "onu", "serie": "X1", "clave": strings.Repeat("ñ", 129)}, "clave_invalida"},
		{map[string]any{"rol": "onu", "serie": "X1", "clave": clavePrueba, "usuario": strings.Repeat("u", 65)}, "usuario_invalido"},
		{map[string]any{"rol": "onu", "mac": "AA:BB:CC:DD:EE:FF:00:11:22", "clave": clavePrueba}, "mac_invalida"},
		{map[string]any{"rol": "onu", "serie": "X1", "clave": clavePrueba, "usuario": "a\tb"}, "usuario_invalido"},
	} {
		r := e.lote(ct, op(campo.OpAnotarClaveEquipo, o.ID, caso.datos))
		esperar(t, r, "rechazada:"+caso.codigo)
		b, _ := json.Marshal(r)
		if strings.Contains(string(b), clavePrueba) || strings.Contains(string(b), "zz-zz") || strings.Contains(string(b), "ñññ") {
			t.Fatalf("un rechazo repite el valor: %s", b)
		}
	}
	// Con una clave anotada, el cierre pasa (el trabajo ya se aplicó en el lote anterior).
	esperar(t, e.lote(ct, anotar(o.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, false),
		op(campo.OpCerrar, o.ID, map[string]any{"resultado": "exitosa"})), "aplicada", "aplicada")

	// Sin exigir: se salta con motivo (otro exige detalle) y el cierre lleva clave_registrada false.
	exec(t, `UPDATE campo.ajustes SET cierre_exige_claves = false WHERE empresa_id = 1`)
	o2 := e.instalacionClaves(tec, ct)
	esperar(t, e.lote(ct, op(campo.OpOmitirClaves, o2.ID, map[string]any{"motivo": "otro"})), "rechazada:validacion")
	esperar(t, e.lote(ct, op(campo.OpOmitirClaves, o2.ID, map[string]any{"motivo": "sin_acceso_al_equipo"})), "aplicada")
	if c := e.claves(o2.ID); c.Omision == nil || c.Omision.Motivo != "sin_acceso_al_equipo" || len(c.Equipos) != 0 {
		t.Fatalf("omisión: %+v", c)
	}
	e.cerrarInstalacion(ct, o2.ID)
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.cerrada' AND payload->>'orden_id' = $1
		AND payload->'equipos'->0->>'clave_registrada' = 'false'`, strconv.FormatInt(o2.ID, 10)); n != 1 {
		t.Fatalf("clave_registrada false: %d", n)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.claves_omitidas' AND payload->>'orden_id' = $1`, strconv.FormatInt(o2.ID, 10)); n != 1 {
		t.Fatalf("orden.claves_omitidas: %d", n)
	}

	// Anotada y luego la orden falla: no sale y la clave se borra.
	o3 := e.instalacionClaves(tec, ct)
	esperar(t, e.lote(ct, anotar(o3.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, false),
		op(campo.OpFallar, o3.ID, map[string]any{"motivoFalla": "cliente_ausente"})), "aplicada", "aplicada")
	if c := e.claves(o3.ID); c.Equipos[0].Estado != "descartada" {
		t.Fatalf("descartada con la orden fallida: %+v", c.Equipos[0])
	}
	if n := contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", o3.ID); n != 0 {
		t.Fatalf("la clave de una orden fallida se borra: %d", n)
	}

	// Argos en 0.15.x: el paso no aparece y la orden dice «Anota las claves en Argos».
	exec(t, `UPDATE integracion.conectores SET contrato_remoto = '0.15.1' WHERE sistema = 'argosisp'`)
	o4 := e.instalacionClaves(tec, ct)
	if c := e.claves(o4.ID); c.Disponible || c.Exigidas {
		t.Fatalf("sin 0.16.0 el paso no está: %+v", c)
	}
	esperar(t, e.lote(ct, anotar(o4.ID, "router_cliente", map[string]any{"serie": "HWTC1234"}, false)), "rechazada:claves_no_disponibles")
	e.cerrarInstalacion(ct, o4.ID)
	sinClave(t)
}
