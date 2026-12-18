package campo_test

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/pendientes"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// B38, revisión de seguridad de #423: el mensaje con las credenciales solo consta como enviado cuando
// la mensajería lo confirma; ninguna copia de la contraseña sobrevive a la orden; lo que escribió el
// técnico nunca se descarta en silencio; «Reintentar TV» sin contraseña hereda la del intento base.

// tvFallidaPorNodo: la TV de la orden falló en el paso Nodo (Internet activo); devuelve el aprovisionamiento.
func (e *entornoActivacion) tvFallidaPorNodo(o campo.Orden, ct context.Context, usuario, contrasena string) int64 {
	e.t.Helper()
	esperar(e.t, e.lote(ct, anotarTV(o.ID, usuario, contrasena)), "aplicada")
	esperar(e.t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(false))), "aplicada")
	e.procesar()
	e.relay()
	aprov := *e.activacion(o.ID).Actual.AprovisionamientoID
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov, "idempotency_key": pendientes.ClaveAprovisionar(o.ID, 1),
		"estado": "fallido", "tipo": "instalacion", "causa": "nodo_no_disponible", "reintentable": true,
		"servicio_id": *o.ServicioID, "empresa_id": 1})
	if st := e.tv(o.ID); st.Estado != campo.TVFallida {
		e.t.Fatalf("TV fallida por el paso Nodo: %+v", st.Actual)
	}
	return aprov
}

// I1: con el aviso en cola (o bloqueado) al cerrar, el mensaje no consta como enviado: queda en persona
// (el técnico lo ve antes de la firma) y la copia se borra; un aviso que falla después no lo cambia.
func TestTVMensajeAlCerrarConElAvisoEnCola(t *testing.T) {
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
	e.eventoAviso("aviso.creado", map[string]any{"idempotency_key": clave, "estado": "en_cola"})
	if st := e.tv(o.ID); st.Estado != campo.TVLista || st.Mensaje != campo.MensajeTVPorEnviar {
		t.Fatalf("aviso en cola: %+v", st)
	}
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("la copia del mensaje espera al envío: %d", n)
	}

	// Se cierra con el aviso todavía en cola: en persona y sin copias.
	esperar(t, e.lote(ct, trabajoDeInstalacion(o.ID)[2:]...), repetir(len(trabajoDeInstalacion(o.ID))-2, "aplicada")...)
	if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVEnPersona {
		t.Fatalf("al cerrar sin confirmar el envío: %s", st.Mensaje)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("ninguna copia tras el cierre: %d", n)
	}
	// El aviso falla después (la copia ya no está): sigue en persona.
	e.eventoAviso("aviso.fallido", map[string]any{"idempotency_key": clave, "motivo": "rechazado_por_canal"})
	if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVEnPersona {
		t.Fatalf("el fallo después del cierre: %s", st.Mensaje)
	}

	// Con la orden abierta, un aviso bloqueado deja el mensaje fallido (en persona, con su aviso).
	o2 := e.instalacionPropia(tec, ct)
	e.conTV(o2, "iris")
	orden2 := strconv.FormatInt(o2.ID, 10)
	esperar(t, e.lote(ct, anotarTV(o2.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o2.ID, datosActivacion(false))), "aplicada")
	e.procesar()
	e.relay()
	aprov2 := *e.activacion(o2.ID).Actual.AprovisionamientoID
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": aprov2, "idempotency_key": pendientes.ClaveAprovisionar(o2.ID, 1),
		"estado": "listo", "tipo": "instalacion", "servicio_estado": "activo", "servicio_id": *o2.ServicioID, "empresa_id": 1,
		"iptv": map[string]any{"usuario": usuarioTVPrueba, "estado": "activo", "equipos": 0}})
	e.eventoAviso("aviso.creado", map[string]any{"idempotency_key": campo.PrefijoClaveMensajeTV + orden2 + ":1", "estado": "bloqueado", "motivo": "sin_consentimiento"})
	if st := e.tv(o2.ID); st.Mensaje != campo.MensajeTVFallido {
		t.Fatalf("aviso bloqueado: %s", st.Mensaje)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// I3: cancelar o fallar la orden borra todas las copias de la contraseña de TV.
func TestTVCancelarYFallarBorranLasCopias(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()

	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	if n := depositosVivos(t, o.ID); n != 2 {
		t.Fatalf("la copia para Argos y la del mensaje: %d", n)
	}
	deber(e.m.CancelarOrden.Ejecutar(e.cs, campo.EntradaMotivo{ID: o.ID, Version: e.versionOrden(o.ID), Motivo: "El cliente desistió"}))(t)
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("depósitos tras cancelar: %d", n)
	}
	if st := e.tv(o.ID); st.Mensaje != campo.MensajeTVNoAplica || st.PuedeReintentar {
		t.Fatalf("TV de la orden cancelada: %+v", st)
	}

	o2 := e.instalacionPropia(tec, ct)
	e.conTV(o2, "iris")
	esperar(t, e.lote(ct, anotarTV(o2.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	esperar(t, e.lote(ct, op(campo.OpFallar, o2.ID, map[string]any{"motivoFalla": "cliente_ausente"})), "aplicada")
	if n := depositosVivos(t, o2.ID); n != 0 {
		t.Fatalf("depósitos tras fallar: %d", n)
	}
	if n := contar(t, "SELECT count(*) FROM campo.tv_ordenes WHERE orden_id = ANY($1) AND (transito_id IS NOT NULL OR transito_mensaje_id IS NOT NULL)",
		[]int64{o.ID, o2.ID}); n != 0 {
		t.Fatalf("campo no apunta a copias: %d", n)
	}
	// Nunca se reintenta la TV de una orden cancelada o fallida (ni desde el panel).
	_, err := e.m.ReintentarTV.Ejecutar(e.cs, campo.EntradaReintentarTV{ID: o2.ID})
	problema(t, err, 422, "transicion_invalida")
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// I2 y M4: Wi-Fi y TV juntos. Sin la marca wifi, el reenvío sin el Wi-Fi conserva la contraseña de TV;
// si después Argos rechaza las credenciales de TV, se encadena el reenvío sin ellas y queda la marca.
func TestTVConWifiYReenvios(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "argos")
	esperar(t, e.lote(ct, anotarTV(o.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	e.falso.rechazar("/aprovisionar", pendientes.CodigoCapacidadNoDisponible, pendientes.CodigoIPTVUsuarioOcupado)
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o.ID, datosActivacion(true))), "aplicada")
	for range 3 {
		e.procesar()
		e.relay()
	}
	base := pendientes.ClaveAprovisionar(o.ID, 1)
	sinWifi := e.falso.porClave(base + pendientes.SufijoSinWifi)
	if sinWifi == nil {
		t.Fatal("no salió el reenvío sin el Wi-Fi")
	}
	if iptv, _ := sinWifi.JSON["iptv"].(map[string]any); iptv["contrasena"] != contrasenaTVPrueba || iptv["usuario"] != usuarioTVPrueba || sinWifi.JSON["wifi"] != nil {
		t.Fatalf("sin el Wi-Fi, con la contraseña de TV: %+v", sinWifi.JSON)
	}
	generada := e.falso.porClave(base + pendientes.SufijoSinWifi + pendientes.SufijoTVGenerada)
	if generada == nil {
		t.Fatal("no se encadenó el reenvío sin las credenciales de TV")
	}
	if iptv, _ := generada.JSON["iptv"].(map[string]any); len(iptv) != 0 {
		t.Fatalf("reenvío con iptv vacío: %+v", generada.JSON)
	}
	if act := e.activacion(o.ID); act.Estado != campo.ActivacionEnProceso {
		t.Fatalf("Internet no espera a la TV: %+v", act.Actual)
	}
	st := e.tv(o.ID)
	if st.Estado != campo.TVEnProceso || st.Actual.ConContrasena || !st.CredencialesDescartadas {
		t.Fatalf("TV sin las credenciales del técnico, con la marca: %+v %+v", st, st.Actual)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("sin depósitos tras los reenvíos: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
	sinClaveWifi(t)

	// Solo sin la marca wifi: la contraseña de TV sigue en el intento.
	o2 := e.instalacionPropia(tec, ct)
	e.conTV(o2, "argos")
	esperar(t, e.lote(ct, anotarTV(o2.ID, usuarioTVPrueba, contrasenaTVPrueba)), "aplicada")
	e.falso.rechazar("/aprovisionar", pendientes.CodigoCapacidadNoDisponible)
	esperar(t, e.lote(ct, op(campo.OpActivarServicio, o2.ID, datosActivacion(true))), "aplicada")
	for range 2 {
		e.procesar()
		e.relay()
	}
	if st := e.tv(o2.ID); st.Actual == nil || !st.Actual.ConContrasena || st.CredencialesDescartadas {
		t.Fatalf("sin Wi-Fi, la TV conserva la contraseña del técnico: %+v", st)
	}
}

// I5: «Reintentar TV» sin contraseña nueva, con entrega iris: Argos reusa la que guardó; el intento
// hereda la marca, la copia del mensaje se conserva y el mensaje sale con ella.
func TestTVReintentoSinContrasenaConEntregaIris(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "iris")
	orden := strconv.FormatInt(o.ID, 10)
	e.tvFallidaPorNodo(o, ct, usuarioTVPrueba, contrasenaTVPrueba)
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("la copia del mensaje sigue tras la falla: %d", n)
	}
	esperar(t, e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{})), "aplicada")
	e.procesar()
	l := e.falso.porClave(pendientes.ClaveReintentarIPTV(o.ID, 2))
	if l == nil || len(l.JSON["iptv"].(map[string]any)) != 0 {
		t.Fatalf("reintentar-iptv sin credenciales: %+v", l)
	}
	e.relay()
	st := e.tv(o.ID)
	if !st.Actual.ConContrasena || st.Actual.Origen != campo.OrigenTVReintento || st.Mensaje != campo.MensajeTVPorEnviar || st.CredencialesDescartadas {
		t.Fatalf("el reintento hereda la contraseña del técnico: %+v %+v", st, st.Actual)
	}
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": *st.Actual.AprovisionamientoID, "estado": "listo", "tipo": "iptv",
		"servicio_id": *o.ServicioID, "empresa_id": 1, "iptv": map[string]any{"usuario": usuarioTVPrueba, "estado": "activo", "equipos": 1}})
	if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'orden.tv_credenciales_por_enviar' AND payload->>'idempotency_key' = $1`,
		campo.PrefijoClaveMensajeTV+orden+":2"); n != 1 {
		t.Fatalf("el mensaje sale con la contraseña heredada: %d", n)
	}
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("la copia del mensaje espera a la mensajería: %d", n)
	}
	sinContrasenaTV(t, contrasenaTVPrueba)
}

// M2 e I4: el reintento que se agota pierde la contraseña a las 24 h; si después sale sin ella, queda la
// marca (credenciales_vencidas). Resuelto a mano, el intento se descarta y la TV se puede reintentar
// otra vez sobre el aprovisionamiento base (M3).
func TestTVPendienteAgotadoYResueltoAMano(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "ninguno")
	aprov := e.tvFallidaPorNodo(o, ct, usuarioTVPrueba, "")
	pool := pruebas.Pool(t)

	// Reintento con una contraseña nueva que Argos no contesta: agotado.
	esperar(t, e.lote(ct, op(campo.OpReintentarTV, o.ID, map[string]any{"contrasena": "Nueva-Clave-77"})), "aplicada")
	clave := pendientes.ClaveReintentarIPTV(o.ID, 2)
	if n := depositosVivos(t, o.ID); n != 1 {
		t.Fatalf("la contraseña nueva en el depósito del pendiente: %d", n)
	}
	if _, err := pool.Exec(context.Background(), `UPDATE integracion.pendientes SET estado = 'agotado', updated_at = $2 WHERE idempotency_key = $1`,
		clave, e.reloj.ahora().Add(-25*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pend.PurgarTransitoVencido(sistema(t)); err != nil {
		t.Fatal(err)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("a las 24 h de agotado, la contraseña de TV se descarta: %d", n)
	}
	// Un agente lo reintenta: sale sin la contraseña (Argos usa la que tiene) y queda la marca.
	p := e.pendienteDe(clave)
	deber(e.pend.Reintentar.Ejecutar(e.cs, pendientes.EntradaReintentar{ID: p.ID, Version: p.Version}))(t)
	e.procesar()
	if l := e.falso.porClave(clave); l == nil || l.JSON["iptv"].(map[string]any)["contrasena"] != nil {
		t.Fatalf("reintentar-iptv sin la contraseña vencida: %+v", l)
	}
	e.relay()
	st := e.tv(o.ID)
	if st.Actual.ConContrasena || !st.CredencialesDescartadas || st.DescarteCodigo == nil || *st.DescarteCodigo != campo.CodigoCredencialesVencidas {
		t.Fatalf("contraseña vencida a la vista: %+v %+v", st, st.Actual)
	}

	// Falla otra vez por Nodo y el siguiente reintento se resuelve a mano: descartado.
	e.eventoArgos("argos.instalacion_resuelta", map[string]any{"aprovisionamiento_id": *st.Actual.AprovisionamientoID, "estado": "fallido", "tipo": "iptv",
		"causa": "nodo_no_disponible", "reintentable": true, "servicio_id": *o.ServicioID, "empresa_id": 1})
	deber(e.m.ReintentarTV.Ejecutar(e.cs, campo.EntradaReintentarTV{ID: o.ID, Contrasena: ptr("Tercera-Clave-55")}))(t)
	tercero := pendientes.ClaveReintentarIPTV(o.ID, 3)
	e.falso.rechazar("/reintentar-iptv", pendientes.CodigoReintentoIPTVNoAplica)
	e.procesar()
	e.relay()
	if st := e.tv(o.ID); st.Actual.Estado != campo.TVFallida || depositosVivos(t, o.ID) != 0 {
		t.Fatalf("reintento rechazado, sin la contraseña: %+v %d", st.Actual, depositosVivos(t, o.ID))
	}
	p = e.pendienteDe(tercero)
	deber(e.pend.ResolverManual.Ejecutar(e.cs, pendientes.EntradaResolverManual{ID: p.ID, Version: p.Version, Motivo: "Alta de TV hecha en Argos"}))(t)
	e.relay()
	st = e.tv(o.ID)
	if st.Actual.Intento != 3 || st.Actual.Estado != campo.TVDescartada || st.Actual.Causa == nil || *st.Actual.Causa != "resuelto_manual" {
		t.Fatalf("el reintento resuelto a mano: %+v", st.Actual)
	}
	if n := depositosVivos(t, o.ID); n != 0 {
		t.Fatalf("resuelto a mano, sin la contraseña: %d", n)
	}
	if !st.PuedeReintentar {
		t.Fatalf("con el último descartado o fallido, se reintenta sobre la base: %+v", st)
	}
	if l := e.falso.porClave(pendientes.ClaveReintentarIPTV(o.ID, 2)); l == nil || l.Ruta != "/aprovisionamientos/"+strconv.FormatInt(aprov, 10)+"/reintentar-iptv" {
		t.Fatalf("el primer reintento sobre el aprovisionamiento base: %+v", l)
	}
	sinContrasenaTV(t, "Nueva-Clave-77")
	sinContrasenaTV(t, "Tercera-Clave-55")
}

// Permiso y alcance de POST /ordenes/{id}/reintentar-tv: sin el permiso, de otra empresa, fuera de la
// zona o de otro técnico, no; con la zona de la orden, sí.
func TestTVReintentarPermisoYAlcance(t *testing.T) {
	e := nuevoEntornoActivacion(t, campo.ModoPendienteAgente)
	tec, ct := e.tecnicoEnEmpresa()
	o := e.instalacionPropia(tec, ct)
	e.conTV(o, "ninguno")
	e.tvFallidaPorNodo(o, ct, usuarioTVPrueba, "")
	pool := pruebas.Pool(t)
	zonaDe(t, 71, 1)
	zonaDe(t, 72, 1)
	if _, err := pool.Exec(context.Background(), "UPDATE campo.ordenes SET zona_id = 71 WHERE id = $1", o.ID); err != nil {
		t.Fatal(err)
	}

	lec := usuarioCon(t, identidad.AsignacionRol{Rol: "lectura"})
	asignarEmpresa(t, lec, 1)
	_, err := e.m.ReintentarTV.Ejecutar(pruebas.ContextoUsuarioEnEmpresa(pool, lec, 1, permisosDe("lectura")...), campo.EntradaReintentarTV{ID: o.ID})
	problema(t, err, 403, "prohibido")

	if _, err := pool.Exec(context.Background(), "INSERT INTO nucleo.empresas (id, nombre) VALUES (2, 'Empresa 2') ON CONFLICT (id) DO NOTHING"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, sql := range []string{"DELETE FROM nucleo.usuarios_empresas WHERE empresa_id = 2", "DELETE FROM nucleo.empresas WHERE id = 2"} {
			if _, err := pool.Exec(context.Background(), sql); err != nil {
				t.Error(err)
			}
		}
	})
	otraEmpresa := usuarioCon(t, identidad.AsignacionRol{Rol: "supervisor"})
	asignarEmpresa(t, otraEmpresa, 2)
	_, err = e.m.ReintentarTV.Ejecutar(pruebas.ContextoUsuarioEnEmpresa(pool, otraEmpresa, 2, permisosDe("supervisor")...), campo.EntradaReintentarTV{ID: o.ID})
	problema(t, err, 404, "no_encontrado")

	// Otro técnico ni la ve (solo sus órdenes).
	otroTec, _ := e.tecnicoEnEmpresa()
	_, err = e.m.ReintentarTV.Ejecutar(pruebas.ContextoUsuarioEnEmpresa(pool, otroTec, 1, permisosDe("tecnico")...), campo.EntradaReintentarTV{ID: o.ID})
	problema(t, err, 404, "no_encontrado")

	sup := usuarioCon(t, identidad.AsignacionRol{Rol: "supervisor"})
	asignarEmpresa(t, sup, 1)
	permisos := func(zona int64) map[string][]contexto.Alcance {
		return map[string][]contexto.Alcance{"ordenes.reintentar_tv": {{ZonaID: zona}}, "ordenes.ver": {{ZonaID: zona}}}
	}
	enZona := func(mapa map[string][]contexto.Alcance) context.Context {
		ctx := pruebas.ContextoUsuarioEnEmpresa(pool, sup, 1)
		return contexto.ConActor(ctx, contexto.ActorDe(ctx), contexto.NuevosPermisos(mapa))
	}
	_, err = e.m.ReintentarTV.Ejecutar(enZona(permisos(72)), campo.EntradaReintentarTV{ID: o.ID})
	problema(t, err, 404, "no_encontrado") // fuera de su zona ni la ve
	if st := deber(e.m.VerTV.Ejecutar(enZona(permisos(71)), campo.EntradaVerOrden{ID: o.ID}))(t); !st.PuedeReintentar {
		t.Fatalf("con la zona de la orden se ofrece «Reintentar TV»: %+v", st)
	}
	deber(e.m.ReintentarTV.Ejecutar(enZona(permisos(71)), campo.EntradaReintentarTV{ID: o.ID}))(t)
}
