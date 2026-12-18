package campo_test

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// B38, segunda revisión de seguridad de #423.

// 1. Reintento tras un descarte: con credenciales nuevas, la marca se limpia y el mensaje sale con las
// del intento vigente (entrega iris).
func TestTVReintentoTrasDescarte(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	orden := strconv.FormatInt(o.ID, 10)
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	e.falso.rechazar("/aprovisionar", pendientes.CodigoIPTVUsuarioOcupado)
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(false))), "aplicada")
	for range 2 {
		e.procesar()
		e.relay()
	}
	st := e.tv(o.ID)
	if !st.CredencialesDescartadas || st.Mensaje != campo.MensajeTVNoAplica {
		t.Fatalf("descarte tras el reenvío sin credenciales: %+v", st)
	}
	// Nodo falla y el técnico reintenta con usuario y contraseña nuevos.
	aprov := *e.activacion(o.ID).Actual.AprovisionamientoID
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov,
		"idempotency_key": pendientes.ClaveAprovisionar(o.ID, 1) + pendientes.SufijoTVGenerada, "estado": "fallido", "tipo": "instalacion",
		"causa": "nodo_rechazo", "codigo_nodo": "iptv_usuario_ocupado", "reintentable": false, "servicio_id": *o.ServicioID, "empresa_id": 1})
	if st = e.tv(o.ID); st.Estado != campo.TVFallida || !st.PuedeReintentar {
		t.Fatalf("TV fallida: %+v", st)
	}
	esperar(t, e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{"usuario": "amorales3", "contrasena": "Nueva-Tele-88"})), "aplicada")
	st = e.tv(o.ID)
	if st.CredencialesDescartadas || st.Mensaje != campo.MensajeTVPorEnviar || st.Usuario == nil || *st.Usuario != "amorales3" || !st.ConContrasena {
		t.Fatalf("con credenciales nuevas, sin la marca y con el mensaje por enviar: %+v", st)
	}
	if n := contar(t, `SELECT count(*) FROM campo.orden_eventos WHERE orden_id = $1 AND tipo = 'tv' AND motivo = 'credenciales_nuevas'`, o.ID); n != 1 {
		t.Fatalf("historial de las credenciales nuevas: %d", n)
	}
	e.procesar()
	e.relay()
	st = e.tv(o.ID)
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": *st.Actual.AprovisionamientoID, "estado": "listo", "tipo": "iptv",
		"servicio_id": *o.ServicioID, "empresa_id": 1, "iptv": map[string]any{"usuario": "amorales3", "estado": "activo", "equipos": 0}})
	var payload map[string]any
	var crudo []byte
	if err := pruebas.Pool(t).QueryRow(context.Background(), `SELECT payload FROM integracion.outbox WHERE evento = 'orden.tv_credenciales_por_enviar'
		AND payload->>'orden_id' = $1`, orden).Scan(&crudo); err != nil {
		t.Fatalf("el mensaje se pide con las credenciales del intento vigente: %v", err)
	}
	_ = json.Unmarshal(crudo, &payload)
	if payload["idempotency_key"] != campo.PrefijoClaveMensajeTV+orden+":2" || payload["usuario"] != "amorales3" {
		t.Fatalf("mensaje del intento vigente: %+v", payload)
	}
	sinContrasenaTV(t, "Nueva-Tele-88")
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// 2. Cancelar o fallar detiene el reintento de la TV que no salió (su copia se borra); la activación de
// Internet no se toca.
func TestTVCancelarDetieneElReintento(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "ninguno")
	e.tvFallidaPorNodo(o, ct, usuarioTVPrueba, "")
	esperar(t, e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{"contrasena": "Antes-De-Cancelar-1"})), "aplicada")
	clave := pendientes.ClaveReintentarIPTV(o.ID, 2)
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("la contraseña del reintento en su depósito: %d", n)
	}
	deber(e.m.CancelarOrden.Ejecutar(e.cs, campo.EntradaMotivo{ID: o.ID, Version: e.versionOrden(o.ID), Motivo: "El cliente desistió"}))(t)
	if p := e.pendienteDe(clave); p.Estado != pendientes.EstadoResueltoManual {
		t.Fatalf("el reintento no sale con la orden cancelada: %s", p.Estado)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("ninguna copia sobrevive a la orden: %d", n)
	}
	if p := e.pendienteDe(pendientes.ClaveAprovisionar(o.ID, 1)); p.Estado != pendientes.EstadoHecho {
		t.Fatalf("la activación de Internet no se toca: %s", p.Estado)
	}
	e.procesar()
	if l := e.falso.porClave(clave); l != nil {
		t.Fatalf("reintentar-iptv salió con la orden cancelada: %+v", l)
	}
	e.relay()
	if st := e.tv(o.ID); st.Actual.Estado != campo.TVDescartada {
		t.Fatalf("el intento detenido se descarta: %+v", st.Actual)
	}
	sinContrasenaTV(t, "Antes-De-Cancelar-1")
}

// 3. Un aprovisionar cuyo depósito solo traía la contraseña de TV y se borró no bloquea Internet: sale
// sin ella y queda la marca credenciales_vencidas.
func TestTVContrasenaVencidaNoBloqueaInternet(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "argos")
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(false))), "aplicada")
	if _, err := pruebas.Pool(t).Exec(context.Background(), `UPDATE integracion.datos_transito SET cifrado = NULL, llave_cifrada = NULL,
		borrado_en = now(), motivo_borrado = 'vencido' WHERE orden_id = $1 AND cifrado IS NOT NULL`, o.ID); err != nil {
		t.Fatal(err)
	}
	e.procesar()
	l := e.falso.porClave(pendientes.ClaveAprovisionar(o.ID, 1))
	if l == nil {
		t.Fatalf("aprovisionar no salió: la contraseña de TV no bloquea Internet: %+v", e.pendienteDe(pendientes.ClaveAprovisionar(o.ID, 1)))
	}
	if iptv, _ := l.JSON["iptv"].(map[string]any); iptv["contrasena"] != nil {
		t.Fatalf("sin la contraseña vencida: %+v", l.JSON)
	}
	if p := e.pendienteDe(pendientes.ClaveAprovisionar(o.ID, 1)); p.Estado != pendientes.EstadoHecho || (p.CodigoError != nil && *p.CodigoError == pendientes.CodigoClaveDescartada) {
		t.Fatalf("Internet sigue: %+v", p)
	}
	e.relay()
	st := e.tv(o.ID)
	if !st.CredencialesDescartadas || st.DescarteCodigo == nil || *st.DescarteCodigo != campo.CodigoCredencialesVencidas {
		t.Fatalf("marca credenciales_vencidas: %+v", st)
	}

	// Con la clave Wi-Fi escrita, su falta sí se reporta (y solo entonces).
	o2 := e.instalacionPropia(tec, ct)
	e.conTV(o2, "argos")
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o2.ID, datosActivacion(true))), "aplicada")
	if _, err := pruebas.Pool(t).Exec(context.Background(), `UPDATE integracion.datos_transito SET cifrado = NULL, llave_cifrada = NULL,
		borrado_en = now(), motivo_borrado = 'vencido' WHERE orden_id = $1 AND cifrado IS NOT NULL`, o2.ID); err != nil {
		t.Fatal(err)
	}
	e.procesar()
	if p := e.pendienteDe(pendientes.ClaveAprovisionar(o2.ID, 1)); p.CodigoError == nil || *p.CodigoError != pendientes.CodigoClaveDescartada {
		t.Fatalf("sin la clave Wi-Fi escrita: %+v", p)
	}
}

// 4. El descarte del intento de TV del cierre lo decide la cola (su plan no lleva activar-instalacion),
// nunca un reloj: un orden.cerrada que se procesa tarde no pierde la TV.
func TestTVCierreLoDecideLaCola(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoAlCerrar)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "argos")
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, trabajoDeInstalacion(o.ID)[2:]...), repetir(len(trabajoDeInstalacion(o.ID))-2, "aplicada")...)
	// La cola tarda: pasan 30 minutos y corre la consulta; el intento sigue esperando.
	e.reloj.avanzar(30 * time.Minute)
	if _, err := e.m.Activacion.Consultar(sistema(t)); err != nil {
		t.Fatal(err)
	}
	if st := e.tv(o.ID); st.Estado != campo.TVPendiente {
		t.Fatalf("sin un reloj que descarte: %+v", st.Actual)
	}
	e.relay()
	e.procesar()
	if l := e.falso.porClave(pendientes.ClaveInstalacion(o.ID)); l == nil || l.JSON["iptv"].(map[string]any)["contrasena"] != contrasenaTVPrueba {
		t.Fatalf("activar-instalacion con iptv aunque llegó tarde: %+v", l)
	}

	// Si el plan no lleva activar-instalacion, la cola lo dice y campo descarta el intento y borra la copia.
	o2 := e.instalacionPropia(tec, ct)
	e.conTV(o2, "argos")
	esperar(t, e.lote(ct, anotarTV(o2.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, trabajoDeInstalacion(o2.ID)[2:]...), repetir(len(trabajoDeInstalacion(o2.ID))-2, "aplicada")...)
	if _, err := pruebas.Pool(t).Exec(context.Background(), `UPDATE integracion.outbox SET payload = jsonb_set(payload, '{activacion,modo}', '"pendiente_agente"')
		WHERE evento = 'orden.cerrada' AND payload->>'orden_id' = $1`, strconv.FormatInt(o2.ID, 10)); err != nil {
		t.Fatal(err)
	}
	e.relay()
	e.relay()
	st := e.tv(o2.ID)
	if st.Actual.Estado != campo.TVDescartada || st.Actual.Causa == nil || *st.Actual.Causa != "sin_activacion_al_cerrar" {
		t.Fatalf("la cola descarta el intento del cierre sin activar-instalacion: %+v", st.Actual)
	}
	if n := depositosVivos(t, o2.ID); n != 0 {
		t.Fatalf("sin la copia de la contraseña: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// 5. Solo el aviso que pidió Iris con la plantilla de las credenciales y de la empresa de la orden cambia
// el mensaje.
func TestTVMensajeSoloDelAvisoDeIris(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	orden := strconv.FormatInt(o.ID, 10)
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(false))), "aplicada")
	e.procesar()
	e.relay()
	aprov := *e.activacion(o.ID).Actual.AprovisionamientoID
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov, "idempotency_key": pendientes.ClaveAprovisionar(o.ID, 1),
		"estado": "listo", "tipo": "instalacion", "servicio_estado": "activo", "servicio_id": *o.ServicioID, "empresa_id": 1,
		"iptv": map[string]any{"usuario": usuarioTVPrueba, "estado": "activo", "equipos": 0}})
	clave := campo.PrefijoClaveMensajeTV + orden + ":1"
	for _, p := range []map[string]any{
		{"idempotency_key": clave, "origen": "argos"},
		{"idempotency_key": clave, "empresa_id": 2},
		{"idempotency_key": clave, "plantilla": "corte_programado"},
		{"idempotency_key": clave, "origen": nil},
	} {
		e.eventoAviso("aviso.enviado", p)
		if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVPorEnviar {
			t.Fatalf("un aviso ajeno (%v) no cambia el mensaje: %s", p, st.Mensaje)
		}
	}
	e.eventoAviso("aviso.enviado", map[string]any{"idempotency_key": clave})
	if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVEnviado {
		t.Fatalf("el aviso de Iris sí: %s", st.Mensaje)
	}
}
