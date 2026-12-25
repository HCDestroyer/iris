package campo_test

import (
	"context"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/campo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Auditoría multiempresa M1: una orden guarda un clienteId sin verificar (conector apagado o Argos
// caído) y después la instantánea dice que ese cliente es de otra empresa. «Órdenes libres» no
// muestra su nombre; sí el de un cliente de la empresa de la orden (o de una de sus empresas), y lo
// deja de mostrar si el cliente pasa a otra empresa en Argos. Un cliente sin servicios (sin empresa)
// sí se muestra.
func TestOrdenesLibresSinClienteDeOtraEmpresa(t *testing.T) {
	const empresa, otra, cliente = 168, 169, 9168001
	registrarEmpresas(t, empresa, otra)
	e := nuevoEntorno()
	pool := pruebas.Pool(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	zonaDe(t, 1681, empresa)
	var cuadrilla int64
	if err := pool.QueryRow(context.Background(),
		"INSERT INTO agenda.cuadrillas (empresa_id, nombre) VALUES ($1, 'Libres ' || $2) RETURNING id", empresa, pruebas.Unico()).Scan(&cuadrilla); err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO agenda.cuadrilla_zonas (cuadrilla_id, zona_id) VALUES ($1, 1681)", cuadrilla)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DELETE FROM campo.ajustes WHERE empresa_id = $1", empresa)
		_, _ = pool.Exec(context.Background(), "DELETE FROM integracion.argos_clientes WHERE id = $1", cliente)
	})

	d := despacho(t)
	asignarEmpresa(t, d, empresa)
	cd := pruebas.ContextoUsuarioEnEmpresa(pool, d, empresa, permisosDe("despacho")...)
	admin := usuarioCon(t, identidad.AsignacionRol{Rol: "admin"})
	cadm := pruebas.ContextoUsuarioEnEmpresa(pool, admin, empresa, permisosDe("admin")...)
	deber(e.m.FijarAjustes.Ejecutar(cadm, campo.EntradaFijarAjustes{TecnicosTomanLibres: true}))(t)
	tec := usuarioCon(t, identidad.AsignacionRol{Rol: "tecnico"})
	asignarEmpresa(t, tec, empresa)
	exec("INSERT INTO agenda.tecnicos (usuario_id, cuadrilla_id, bodega_id) VALUES ($1, $2, 900)", tec, cuadrilla)
	ct := contexto.ConCanal(pruebas.ContextoUsuarioEnEmpresa(pool, tec, empresa, permisosDe("tecnico")...), contexto.CanalCampo)

	// Sin instantánea (conector apagado): el clienteId se acepta sin verificar.
	zona := int64(1681)
	cl := int64(cliente)
	o := deber(e.m.CrearOrden.Ejecutar(cd, campo.EntradaCrearOrden{Tipo: "visita", Direccion: ptr("Zona norte"), ZonaID: &zona,
		ClienteID: &cl, Descripcion: "Libre con cliente sin verificar"}))(t)

	nombreEnLibres := func() *string {
		t.Helper()
		l := deber(e.m.OrdenesLibres.Ejecutar(ct, campo.EntradaOrdenesLibres{}))(t)
		for _, x := range l.Data {
			if x.ID == o.ID {
				return x.ClienteNombre
			}
		}
		t.Fatalf("la orden %d no está en las libres: %+v", o.ID, l)
		return nil
	}

	// La instantánea llega después y dice que el cliente es de la otra empresa.
	exec(`INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, sincronizado_en)
		VALUES ($1, $2, ARRAY[$2]::bigint[], 'SECRETO OTRA EMPRESA', now())`, cliente, otra)
	if n := nombreEnLibres(); n != nil {
		t.Fatalf("órdenes libres muestra el nombre de un cliente de otra empresa: %q", *n)
	}

	// Un cliente con servicios en las dos empresas sí es de la empresa de la orden.
	exec(`UPDATE integracion.argos_clientes SET nombre = 'Cliente compartido', empresas = ARRAY[$2, $3]::bigint[] WHERE id = $1`, cliente, empresa, otra)
	if n := nombreEnLibres(); n == nil || *n != "Cliente compartido" {
		t.Fatalf("cliente de la empresa (entre varias): %v", n)
	}

	// El cliente pasa por completo a la otra empresa en Argos: deja de mostrarse.
	exec(`UPDATE integracion.argos_clientes SET nombre = 'Ya es de otra', empresa_id = $2, empresas = ARRAY[$2]::bigint[] WHERE id = $1`, cliente, otra)
	if n := nombreEnLibres(); n != nil {
		t.Fatalf("cliente que cambió de empresa: %q", *n)
	}

	// Un cliente sin servicios: guardarFicha lo guarda sin empresa (0 y empresas vacías), como en
	// Argos es de cualquiera; la orden sí muestra su nombre.
	exec(`UPDATE integracion.argos_clientes SET nombre = 'Sin servicios', empresa_id = 0, empresas = '{}', sin_servicios = true WHERE id = $1`, cliente)
	if n := nombreEnLibres(); n == nil || *n != "Sin servicios" {
		t.Fatalf("cliente sin servicios: %v", n)
	}
}
