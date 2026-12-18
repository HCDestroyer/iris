package campo_test

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// B38 (contrato argosisp.md 0.17.0 §12.2): TV en la orden de instalación. Las pruebas recorren el flujo
// completo contra Postgres: teléfono → anotar_tv (depósito cifrado) → aprovisionar o activar-instalacion
// con `iptv` → cola → Argos falso → webhook o consulta → intento de TV, y «Reintentar TV».

const (
	usuarioTVPrueba    = "amorales"
	contrasenaTVPrueba = "Tv-Morales-2026"
)

// conTV: el servicio de la orden tiene TV (instantánea con el componente iptv) y Argos hace el paso
// Nodo en la empresa 1 con la entrega dada.
func (e *entornoActivacion) conTV(o campo.Orden, entrega string) {
	e.t.Helper()
	pool := pruebas.Pool(e.t)
	if _, err := pool.Exec(context.Background(), `INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, telefono, direccion, sincronizado_en)
		VALUES (990, 1, '{1}', 'Titular', 'C-990', '5512 3344', 'Zona 10', now()) ON CONFLICT (id) DO NOTHING`); err != nil {
		e.t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, plan_nombre, estado,
			tipo_servicio, componentes, sincronizado_en) VALUES ($1, 1, 990, 'Hogar 100 + TV', 'pendiente_instalacion', 'mixto', '{internet,iptv}', now())
		ON CONFLICT (id) DO UPDATE SET tipo_servicio = 'mixto', componentes = '{internet,iptv}', estado = 'pendiente_instalacion'`, *o.ServicioID); err != nil {
		e.t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `UPDATE integracion.conectores SET capacidades_iptv = $1::jsonb WHERE sistema = 'argosisp'`,
		`[{"empresa_id":1,"entrega_credenciales":"`+entrega+`"}]`); err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DELETE FROM integracion.argos_servicios WHERE id = $1", *o.ServicioID)
		for _, sql := range []string{"DELETE FROM campo.tv_intentos", "DELETE FROM campo.tv_ordenes", "DELETE FROM campo.orden_eventos WHERE tipo = 'tv'"} {
			if _, err := pool.Exec(context.Background(), sql); err != nil {
				e.t.Error(err)
			}
		}
	})
}

func (e *entornoActivacion) tv(id int64) campo.TVOrden {
	e.t.Helper()
	return deber(e.m.VerTV.Ejecutar(e.cs, campo.EntradaVerOrden{ID: id}))(e.t)
}

func anotarTV(orden int64, usuario, contrasena string) campo.OperacionLote {
	d := map[string]any{}
	if usuario != "" {
		d["usuario"] = usuario
	}
	if contrasena != "" {
		d["contrasena"] = contrasena
	}
	return op(campo.OpAnotarTV, orden, d)
}

// sinContrasenaTV: la contraseña de TV no está en ninguna tabla de Iris fuera del depósito cifrado.
func sinContrasenaTV(t *testing.T, contrasena string) {
	t.Helper()
	for _, consulta := range []string{
		"SELECT count(*) FROM auditoria.acciones WHERE entrada::text LIKE $1 OR coalesce(resultado::text, '') LIKE $1 OR coalesce(error::text, '') LIKE $1",
		"SELECT count(*) FROM auditoria.cambios WHERE coalesce(antes::text, '') LIKE $1 OR coalesce(despues::text, '') LIKE $1",
		"SELECT count(*) FROM integracion.outbox WHERE payload::text LIKE $1",
		"SELECT count(*) FROM integracion.pendientes WHERE payload::text LIKE $1 OR coalesce(respuesta::text, '') LIKE $1 OR coalesce(ultimo_error, '') LIKE $1",
		"SELECT count(*) FROM campo.operaciones_sync WHERE coalesce(resultado::text, '') LIKE $1",
		"SELECT count(*) FROM campo.tv_ordenes o WHERE row_to_json(o)::text LIKE $1",
		"SELECT count(*) FROM campo.tv_intentos i WHERE row_to_json(i)::text LIKE $1",
		"SELECT count(*) FROM campo.orden_eventos v WHERE row_to_json(v)::text LIKE $1",
	} {
		if n := contar(t, consulta, "%"+contrasena+"%"); n != 0 {
			t.Fatalf("la contraseña de TV quedó fuera del depósito: %d filas en %q", n, consulta[:60])
		}
	}
	// En la auditoría queda «***».
	if n := contar(t, `SELECT count(*) FROM auditoria.acciones a, jsonb_path_query(a.entrada, 'lax $.**.contrasena') v WHERE v <> '"***"'::jsonb AND $1 <> ''`, "x"); n != 0 {
		t.Fatalf("la contraseña de TV sin máscara en la auditoría: %d", n)
	}
}

func depositosVivos(t *testing.T, orden int64) int {
	t.Helper()
	return contar(t, "SELECT count(*) FROM integracion.datos_transito WHERE orden_id = $1 AND cifrado IS NOT NULL", orden)
}

// Activación desde la orden con TV: el técnico escribe usuario y contraseña; aprovisionar lleva `iptv`
// (la contraseña solo en el cuerpo hacia Argos); el depósito se borra al 2xx; el webhook con el bloque
// iptv deja la activación y la TV listas; con entrega iris sale el pedido del mensaje al cliente y la
// copia se borra cuando la mensajería lo pide.
func TestTVConLaActivacion(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	orden := strconv.FormatInt(o.ID, 10)

	st := e.tv(o.ID)
	if !st.Disponible || st.Entrega != "iris" || !st.PuedeAnotar || st.Estado != campo.TVNinguna {
		t.Fatalf("TV disponible antes de anotar: %+v", st)
	}
	// Formato de Nodo: el usuario con mayúsculas no pasa (sin repetir el valor).
	r := e.lote(ct, anotarTV(o.ID, "A.Morales", contrasenaTVPrueba))
	if res := r.Resultados[0]; res.Error == nil || res.Error.Codigo() != pendientes.CodigoCredencialesInvalidas {
		t.Fatalf("usuario inválido: %+v", res)
	}
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	st = e.tv(o.ID)
	if st.Usuario == nil || *st.Usuario != usuarioTVPrueba || !st.ConContrasena || st.Mensaje != campo.MensajeTVPorEnviar {
		t.Fatalf("TV anotada: %+v", st)
	}
	if n := depositosVivos(t, o.ID); n != 2 {
		t.Fatalf("la copia para Argos y la del mensaje: %d", n)
	}

	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(true))), "aplicada")
	st = e.tv(o.ID)
	if st.Estado != campo.TVPendiente || st.Actual == nil || st.Actual.Origen != campo.OrigenTVActivacion || st.PuedeAnotar {
		t.Fatalf("intento de TV con la activación: %+v", st)
	}
	e.procesar()
	l := e.falso.porClave(pendientes.ClaveAprovisionar(o.ID, 1))
	iptv, _ := l.JSON["iptv"].(map[string]any)
	wifi, _ := l.JSON["wifi"].(map[string]any)
	if iptv["usuario"] != usuarioTVPrueba || iptv["contrasena"] != contrasenaTVPrueba || wifi["clave"] != claveWifiPrueba {
		t.Fatalf("aprovisionar con iptv y Wi-Fi: %+v", l.JSON)
	}
	// Al 2xx se borra el depósito del pendiente; queda solo la copia del mensaje.
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("depósitos tras el 2xx: %d", n)
	}
	e.relay()
	act := e.activacion(o.ID)
	aprov := *act.Actual.AprovisionamientoID
	if st = e.tv(o.ID); st.Estado != campo.TVEnProceso || st.Actual.AprovisionamientoID == nil || *st.Actual.AprovisionamientoID != aprov {
		t.Fatalf("TV en proceso con el aprovisionamiento: %+v", st.Actual)
	}

	// Webhook: activo con el bloque iptv.
	clave := pendientes.ClaveAprovisionar(o.ID, 1)
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov, "idempotency_key": clave, "estado": "listo",
		"tipo": "instalacion", "servicio_estado": "activo", "servicio_id": *o.ServicioID, "empresa_id": 1,
		"iptv": map[string]any{"usuario": usuarioTVPrueba, "estado": "activo", "equipos": 0}})
	if act = e.activacion(o.ID); act.Estado != campo.ActivacionLista {
		t.Fatalf("activación lista: %+v", act.Actual)
	}
	st = e.tv(o.ID)
	// El mensaje se pidió, pero solo consta como enviado cuando la mensajería lo confirma.
	if st.Estado != campo.TVLista || st.Actual.AbonadoEstado == nil || *st.Actual.AbonadoEstado != "activo" || st.Mensaje != campo.MensajeTVPorEnviar {
		t.Fatalf("TV lista y mensaje pedido: %+v %+v", st, st.Actual)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.tv_credenciales_por_enviar' AND payload->>'orden_id' = $1
		AND payload->>'idempotency_key' = $2`, orden, "iris:tv-credenciales:"+orden+":1"); n != 1 {
		t.Fatalf("orden.tv_credenciales_por_enviar: %d", n)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.tv_cambiada' AND payload->>'orden_id' = $1 AND payload->>'a' = 'lista'`, orden); n != 1 {
		t.Fatalf("orden.tv_cambiada a lista: %d", n)
	}
	// La mensajería crea el aviso (en cola: sigue por enviar) y confirma el envío.
	claveMensaje := campo.PrefijoClaveMensajeTV + orden + ":1"
	e.eventoAviso("aviso.creado", map[string]any{"idempotency_key": claveMensaje, "estado": "en_cola"})
	if st = e.tv(o.ID); st.Mensaje != campo.MensajeTVPorEnviar {
		t.Fatalf("aviso en cola: %s", st.Mensaje)
	}
	// Un aviso de otra orden o de otro intento no cambia nada.
	e.eventoAviso("aviso.enviado", map[string]any{"idempotency_key": campo.PrefijoClaveMensajeTV + orden + ":9"})
	if st = e.tv(o.ID); st.Mensaje != campo.MensajeTVPorEnviar {
		t.Fatalf("aviso de otro intento: %s", st.Mensaje)
	}
	e.eventoAviso("aviso.enviado", map[string]any{"idempotency_key": claveMensaje})
	if st = e.tv(o.ID); st.Mensaje != campo.MensajeTVEnviado {
		t.Fatalf("mensaje enviado: %s", st.Mensaje)
	}
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.tv_mensaje_cambiado' AND payload->>'orden_id' = $1 AND payload->>'a' = 'enviado'`, orden); n != 1 {
		t.Fatalf("orden.tv_mensaje_cambiado a enviado: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
	sinClaveWifi(t)
}

// Paso Nodo fallido y «Reintentar TV»: la activación queda lista (Internet activo) y la TV fallida;
// el técnico reintenta con otro usuario con la orden abierta (reintentar-iptv con su clave, sin repetir
// la activación); con la orden cerrada solo el panel; un nodo_no_disponible por la consulta a los 10 min.
func TestTVFallaNodoYReintento(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "ninguno")
	orden := strconv.FormatInt(o.ID, 10)
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, "")), "aplicada")
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(false))), "aplicada")
	e.procesar()
	e.relay()
	aprov := *e.activacion(o.ID).Actual.AprovisionamientoID
	if l := e.falso.porClave(pendientes.ClaveAprovisionar(o.ID, 1)); l.JSON["iptv"].(map[string]any)["contrasena"] != nil {
		t.Fatalf("sin contraseña escrita, iptv solo con el usuario: %+v", l.JSON["iptv"])
	}

	// Antes de fallar, no hay reintento.
	r := e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{}))
	if res := r.Resultados[0]; res.Error == nil || res.Error.Codigo() != "reintento_tv_no_disponible" {
		t.Fatalf("reintento sin falla: %+v", res)
	}
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov, "idempotency_key": pendientes.ClaveAprovisionar(o.ID, 1),
		"estado": "fallido", "tipo": "instalacion", "causa": "nodo_rechazo", "codigo_nodo": "iptv_usuario_ocupado", "reintentable": false,
		"servicio_id": *o.ServicioID, "empresa_id": 1})
	if act := e.activacion(o.ID); act.Estado != campo.ActivacionLista {
		t.Fatalf("con la falla del paso Nodo, Internet queda activo: %+v", act.Actual)
	}
	st := e.tv(o.ID)
	if st.Estado != campo.TVFallida || st.Actual.CodigoNodo == nil || *st.Actual.CodigoNodo != "iptv_usuario_ocupado" ||
		st.Actual.CausaTexto == nil || !st.PuedeReintentar {
		t.Fatalf("TV fallida con «Reintentar TV»: %+v %+v", st, st.Actual)
	}
	if strings.Contains(strings.ToLower(*st.Actual.CausaTexto), "nodo") {
		t.Fatalf("el texto no nombra sistemas: %s", *st.Actual.CausaTexto)
	}

	// El técnico reintenta con otro usuario y una contraseña: reintentar-iptv sobre el aprovisionamiento que falló.
	esperar(t, e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{"usuario": "amorales2", "contrasena": "Otra-Clave-99"})), "aplicada")
	clave := pendientes.ClaveReintentarIPTV(o.ID, 2)
	e.procesar()
	l := e.falso.porClave(clave)
	if l == nil || l.Ruta != "/aprovisionamientos/"+strconv.FormatInt(aprov, 10)+"/reintentar-iptv" || l.Actor != "usuario:"+strconv.FormatInt(tec, 10) {
		t.Fatalf("reintentar-iptv: %+v", l)
	}
	if iptv, _ := l.JSON["iptv"].(map[string]any); iptv["usuario"] != "amorales2" || iptv["contrasena"] != "Otra-Clave-99" {
		t.Fatalf("cuerpo de reintentar-iptv: %+v", l.JSON)
	}
	if n := contar(t, "SELECT count(*) FROM integracion.pendientes WHERE entidad_id = $1 AND operacion = 'aprovisionar'", orden); n != 1 {
		t.Fatalf("no se repite la activación: %d", n)
	}
	e.relay()
	st = e.tv(o.ID)
	if st.Estado != campo.TVEnProceso || st.Actual.Origen != campo.OrigenTVReintento || st.Actual.AprovisionamientoID == nil {
		t.Fatalf("reintento en proceso: %+v", st.Actual)
	}
	nuevo := *st.Actual.AprovisionamientoID

	// El webhook no llega: a los 10 min se consulta y Nodo no respondió.
	e.falso.mu.Lock()
	e.falso.aprovs[strconv.FormatInt(nuevo, 10)] = `{"aprovisionamiento_id":` + strconv.FormatInt(nuevo, 10) + `,"servicio_id":1,"estado":"fallido","tipo":"iptv",` +
		`"causa":"nodo_no_disponible","reintentable":true,"pasos":[{"paso":"iptv","estado":"fallido"}]}`
	e.falso.mu.Unlock()
	e.reloj.avanzar(11 * time.Minute)
	if _, err := e.m.Activacion.Consultar(sistema(t)); err != nil {
		t.Fatal(err)
	}
	st = e.tv(o.ID)
	if st.Estado != campo.TVFallida || st.Actual.Causa == nil || *st.Actual.Causa != "nodo_no_disponible" || !st.PuedeReintentar {
		t.Fatalf("fallida por la consulta: %+v", st.Actual)
	}

	// Con la orden cerrada, el técnico ya no reintenta; el panel sí, sobre el último aprovisionamiento que falló.
	esperar(t, e.lote(ct, trabajoDeInstalacion(o.ID)[2:]...), repetir(len(trabajoDeInstalacion(o.ID))-2, "aplicada")...)
	_, err := e.m.ReintentarTV.Ejecutar(ct, campo.EntradaReintentarTV{ID: o.ID})
	problema(t, err, 403, "orden_no_en_curso")
	deber(e.m.ReintentarTV.Ejecutar(e.cs, campo.EntradaReintentarTV{ID: o.ID}))(t)
	e.procesar()
	if l := e.falso.porClave(pendientes.ClaveReintentarIPTV(o.ID, 3)); l == nil || l.Ruta != "/aprovisionamientos/"+strconv.FormatInt(nuevo, 10)+"/reintentar-iptv" ||
		len(l.JSON["iptv"].(map[string]any)) != 0 {
		t.Fatalf("reintento desde el panel: %+v", l)
	}
	sinContrasenaTV(t, "Otra-Clave-99")
}

// Modo «al cerrar»: el cierre manda activar-instalacion con `iptv` (la contraseña del depósito de campo);
// su aprovisionamiento tipo iptv se sigue con el webhook. Con entrega iris el mensaje no alcanza a salir
// (la TV se pide al cerrar): no se guarda su copia y el técnico las entrega en persona.
func TestTVAlCerrar(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoAlCerrar)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	orden := strconv.FormatInt(o.ID, 10)
	if st := e.tv(o.ID); !st.PedidaAlCerrar {
		t.Fatalf("en modo «al cerrar» la TV se pide al cerrar: %+v", st)
	}
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVNoAplica || depositosVivos(t, o.ID) != 1 {
		t.Fatalf("sin la copia del mensaje en modo «al cerrar»: %+v %d", st, depositosVivos(t, o.ID))
	}
	esperar(t, e.lote(ct, trabajoDeInstalacion(o.ID)[2:]...), repetir(len(trabajoDeInstalacion(o.ID))-2, "aplicada")...)
	st := e.tv(o.ID)
	if st.Estado != campo.TVPendiente || st.Actual.Origen != campo.OrigenTVCierre || st.Mensaje != campo.MensajeTVNoAplica {
		t.Fatalf("intento del cierre: %+v", st)
	}
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("al cerrar queda solo la copia para Argos: %d", n)
	}
	e.relay()
	e.procesar()
	l := e.falso.porClave(pendientes.ClaveInstalacion(o.ID))
	if l == nil {
		t.Fatal("activar-instalacion no salió")
	}
	if iptv, _ := l.JSON["iptv"].(map[string]any); iptv["usuario"] != usuarioTVPrueba || iptv["contrasena"] != contrasenaTVPrueba {
		t.Fatalf("activar-instalacion con iptv: %+v", l.JSON)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("depósitos tras el 2xx: %d", n)
	}
	e.relay()
	st = e.tv(o.ID)
	if st.Estado != campo.TVEnProceso || st.Actual.AprovisionamientoID == nil {
		t.Fatalf("TV en proceso con el aprovisionamiento de activar-instalacion: %+v", st.Actual)
	}
	aprov := *st.Actual.AprovisionamientoID
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov, "estado": "listo", "tipo": "iptv",
		"servicio_id": *o.ServicioID, "empresa_id": 1, "iptv": map[string]any{"usuario": usuarioTVPrueba, "estado": "activo", "equipos": 1}})
	st = e.tv(o.ID)
	if st.Estado != campo.TVLista || st.Actual.Equipos == nil || *st.Actual.Equipos != 1 {
		t.Fatalf("TV lista: %+v", st.Actual)
	}
	if n := contar(t, "SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.tv_credenciales_por_enviar' AND payload->>'orden_id' = $1", orden); n != 0 {
		t.Fatalf("con la orden cerrada no sale el mensaje: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// Argos rechaza las credenciales de un pedido que también activa (422 iptv_usuario_ocupado): la cola lo
// reenvía con `iptv: {}` (Argos las genera) para que Internet no espere; el intento de TV sigue sin
// credenciales y la activación con la clave nueva. Sin TV en el servicio, la orden no la ofrece.
func TestTVCredencialesRechazadas(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "argos")
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	e.falso.rechazar("/aprovisionar", pendientes.CodigoIPTVUsuarioOcupado)
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(true))), "aplicada")
	e.procesar()
	e.relay()
	e.procesar()
	e.relay()
	nueva := pendientes.ClaveAprovisionar(o.ID, 1) + pendientes.SufijoTVGenerada
	l := e.falso.porClave(nueva)
	if l == nil {
		t.Fatal("no salió el reenvío sin credenciales")
	}
	if iptv, _ := l.JSON["iptv"].(map[string]any); len(iptv) != 0 || l.JSON["wifi"].(map[string]any)["clave"] != claveWifiPrueba {
		t.Fatalf("reenvío con iptv vacío y la clave Wi-Fi: %+v", l.JSON)
	}
	act := e.activacion(o.ID)
	if act.Estado != campo.ActivacionEnProceso {
		t.Fatalf("la activación sigue con el reenvío: %+v", act.Actual)
	}
	st := e.tv(o.ID)
	if st.Estado != campo.TVEnProceso || st.Actual.Usuario != nil || st.Actual.ConContrasena {
		t.Fatalf("TV sigue sin credenciales: %+v", st.Actual)
	}
	// Nunca en silencio: la marca con el código, en el historial y para el técnico (sin el código).
	if !st.CredencialesDescartadas || st.DescarteCodigo == nil || *st.DescarteCodigo != pendientes.CodigoIPTVUsuarioOcupado {
		t.Fatalf("credenciales reemplazadas a la vista del panel: %+v", st)
	}
	if n := contar(t, `SELECT count(*) FROM campo.orden_eventos WHERE orden_id = $1 AND tipo = 'tv' AND motivo = 'credenciales_reemplazadas'`, o.ID); n != 1 {
		t.Fatalf("credenciales reemplazadas en el historial: %d", n)
	}
	if st := deber(e.m.VerTV.Ejecutar(ct, campo.EntradaVerOrden{ID: o.ID}))(t); !st.CredencialesDescartadas || st.DescarteCodigo != nil {
		t.Fatalf("el técnico ve la marca sin el código: %+v", st)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("sin depósitos tras el reenvío: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)

	// Un servicio sin TV no ofrece el paso.
	otra := e.instalacionPropia(tec, ct)
	if st := e.tv(otra.ID); st.Disponible || st.NoDisponible == nil {
		t.Fatalf("sin TV: %+v", st)
	}
	r := e.lote(ct, anotarTV(otra.ID, usuarioTVPrueba, ""))
	if res := r.Resultados[0]; res.Error == nil || res.Error.Codigo() != "tv_no_disponible" {
		t.Fatalf("anotar sin TV: %+v", res)
	}
}

// eventoAviso: un evento del aviso con las credenciales como lo emite la mensajería (origen iris,
// plantilla credenciales_tv, empresa 1); payload puede cambiarlos.
func (e *entornoActivacion) eventoAviso(evento string, payload map[string]any) {
	e.t.Helper()
	p := map[string]any{"origen": "iris", "plantilla": "credenciales_tv", "empresa_id": 1}
	for k, v := range payload {
		p[k] = v
	}
	e.eventoArgos(evento, p)
}
