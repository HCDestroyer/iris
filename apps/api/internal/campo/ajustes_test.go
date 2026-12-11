package campo_test

import (
	"context"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Los ajustes de la app de campo desde el panel (Administración → App de campo): cada campo se
// fija solo o junto con los demás, lo omitido queda como estaba, `cierreExigeClaves` (contrato
// 0.16.0 §14) viaja en la respuesta, en el evento y en la auditoría, y sin cambios responde 422.
func TestAjustesCampoDesdeElPanel(t *testing.T) {
	const empresa = 72
	registrarEmpresas(t, empresa)
	e := nuevoEntorno()
	pool := pruebas.Pool(t)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DELETE FROM campo.ajustes WHERE empresa_id = $1", empresa)
	})
	admin := usuarioCon(t, identidad.AsignacionRol{Rol: "admin"})
	ctx := pruebas.ContextoUsuarioEnEmpresa(pool, admin, empresa, permisosDe("admin")...)

	// De fábrica: todo apagado, al cerrar, sin claves.
	v := deber(e.m.VerAjustes.Ejecutar(ctx, struct{}{}))(t)
	if !v.PorDefecto || v.Version != 0 || v.CierreExigeClaves || v.ActivacionModo != campo.ModoAlCerrar || v.CierreExigeBienvenida || v.TecnicosTomanLibres {
		t.Fatalf("por defecto: %+v", v)
	}

	// Primera vez: solo «exigir claves».
	si, no := true, false
	a := deber(e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{CierreExigeClaves: &si}))(t)
	if !a.CierreExigeClaves || a.Version != 1 || a.PorDefecto || a.TecnicosTomanLibres || a.ActivacionModo != campo.ModoAlCerrar {
		t.Fatalf("primera vez: %+v", a)
	}
	evento := func(campos string, claves bool) {
		t.Helper()
		if n := contar(t, `SELECT count(*) FROM integracion.outbox WHERE evento = 'campo.ajustes_cambiados'
			AND (payload->>'empresa_id')::bigint = $1 AND payload->'campos' = $2::jsonb AND (payload->>'cierre_exige_claves')::boolean = $3`,
			empresa, campos, claves); n != 1 {
			t.Fatalf("campo.ajustes_cambiados con campos %s y claves %v: %d", campos, claves, n)
		}
	}
	evento(`["cierre_exige_claves"]`, true)

	// Todo a la vez (como el formulario del panel): el modo, la bienvenida y las libres; claves igual.
	modo := campo.ModoExigirLista
	a = deber(e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{Version: 1, TecnicosTomanLibres: true,
		ActivacionModo: &modo, CierreExigeBienvenida: &si, CierreExigeClaves: &si}))(t)
	if a.Version != 2 || !a.TecnicosTomanLibres || a.ActivacionModo != campo.ModoExigirLista || !a.CierreExigeBienvenida || !a.CierreExigeClaves {
		t.Fatalf("todo a la vez: %+v", a)
	}
	evento(`["tecnicos_toman_libres", "activacion_modo", "cierre_exige_bienvenida"]`, true)

	// Sin `cierreExigeClaves` (un cliente viejo), queda como estaba; apagarlo lo apaga.
	a = deber(e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{Version: 2, TecnicosTomanLibres: false}))(t)
	if a.Version != 3 || a.TecnicosTomanLibres || !a.CierreExigeClaves || a.ActivacionModo != campo.ModoExigirLista {
		t.Fatalf("sin el campo: %+v", a)
	}
	a = deber(e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{Version: 3, CierreExigeClaves: &no}))(t)
	if a.Version != 4 || a.CierreExigeClaves {
		t.Fatalf("apagar claves: %+v", a)
	}
	evento(`["cierre_exige_claves"]`, false)
	if v := deber(e.m.VerAjustes.Ejecutar(ctx, struct{}{}))(t); v.Version != 4 || v.CierreExigeClaves || v.PorDefecto {
		t.Fatalf("relectura: %+v", v)
	}

	// Lo mismo otra vez: 422 sin_cambios, sin evento nuevo; versión vieja: 409.
	_, err := e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{Version: 4, CierreExigeClaves: &no})
	problema(t, err, 422, "sin_cambios")
	_, err = e.m.FijarAjustes.Ejecutar(ctx, campo.EntradaFijarAjustes{Version: 3, CierreExigeClaves: &si})
	problema(t, err, 409, "conflicto_version")
	if n := contar(t, "SELECT count(*) FROM integracion.outbox WHERE evento = 'campo.ajustes_cambiados' AND (payload->>'empresa_id')::bigint = $1", empresa); n != 4 {
		t.Fatalf("eventos: %d", n)
	}

	// Auditoría: cada cambio con su diff de cierre_exige_claves, en la empresa.
	if n := contar(t, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'campo.configurar' AND entidad = 'ajustes_campo'
		AND empresa_id = $1 AND resultado = 'ok' AND actor_id = $2`, empresa, admin); n != 4 {
		t.Fatalf("auditoría ok: %d", n)
	}
	if n := contar(t, `SELECT count(*) FROM auditoria.cambios c JOIN auditoria.acciones a ON a.id = c.accion_id
		WHERE a.accion = 'campo.configurar' AND a.empresa_id = $1 AND c.campo = 'cierre_exige_claves'`, empresa); n != 2 {
		t.Fatalf("diff de cierre_exige_claves: %d", n)
	}
}
