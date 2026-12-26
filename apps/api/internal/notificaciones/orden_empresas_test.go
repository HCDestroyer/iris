package notificaciones_test

import (
	"strings"
	"testing"
	"time"
)

// Auditoría multiempresa M1: el push de una orden nunca lleva el nombre de un cliente de otra
// empresa (su clienteId pudo guardarse sin verificar, con el conector apagado o Argos caído, o el
// cliente cambió de empresa en Argos). Queda el contacto de la orden. Con un cliente de la empresa
// de la orden (entre varias) o sin servicios, sí sale su nombre.
func TestPushOrdenSinClienteDeOtraEmpresa(t *testing.T) {
	e := nuevoEntorno(t, true)
	tec := e.persona([]int64{1}, "tecnico")
	tok := e.dispositivo(tec)
	const cliente = 9168001
	t.Cleanup(func() { _, _ = e.bd.Exec(e.ctx, `DELETE FROM integracion.argos_clientes WHERE id = $1`, cliente) })
	if _, err := e.bd.Exec(e.ctx, `INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, sincronizado_en)
		VALUES ($1, 2, '{2}', 'SECRETO OTRA EMPRESA', now()) ON CONFLICT (id) DO UPDATE SET empresa_id = 2, empresas = '{2}', nombre = EXCLUDED.nombre`, cliente); err != nil {
		t.Fatal(err)
	}
	orden := func(req string) (map[string]string, map[string]any) {
		t.Helper()
		id, _ := e.orden(1, tec.id, time.Date(2026, 11, 6, 20, 0, 0, 0, time.UTC), time.Date(2026, 11, 6, 22, 0, 0, 0, time.UTC))
		if _, err := e.bd.Exec(e.ctx, `UPDATE campo.ordenes SET cliente_id = $2 WHERE id = $1`, id, cliente); err != nil {
			t.Fatal(err)
		}
		e.evento("orden.asignada", emp(1), req, map[string]any{"orden_id": id, "tecnico_id": tec.id, "tecnico_anterior_id": nil, "origen": "asignar"})
		e.enviarEncolados()
		ms := e.fcm.para(tok)
		if len(ms) == 0 {
			t.Fatal("sin push")
		}
		m := ms[len(ms)-1]
		return m.Data, datos(t, m)
	}

	d, dt := orden("req-otra")
	if strings.Contains(d["cuerpo"], "SECRETO") || dt["cliente"] != "Familia Morales" {
		t.Fatalf("push con el cliente de otra empresa: cuerpo %q, cliente %v", d["cuerpo"], dt["cliente"])
	}

	// Un cliente con servicios en las dos empresas es de la empresa de la orden.
	if _, err := e.bd.Exec(e.ctx, `UPDATE integracion.argos_clientes SET nombre = 'Cliente compartido', empresas = '{1,2}' WHERE id = $1`, cliente); err != nil {
		t.Fatal(err)
	}
	d, dt = orden("req-compartido")
	if !strings.HasSuffix(d["cuerpo"], " · Cliente compartido") || dt["cliente"] != "Cliente compartido" {
		t.Fatalf("push con el cliente de la empresa: cuerpo %q, cliente %v", d["cuerpo"], dt["cliente"])
	}

	// Un cliente sin servicios se guarda sin empresa (0 y empresas vacías): es de cualquiera, como en
	// Argos, y el push lleva su nombre.
	if _, err := e.bd.Exec(e.ctx, `UPDATE integracion.argos_clientes SET nombre = 'Sin servicios', empresa_id = 0, empresas = '{}', sin_servicios = true WHERE id = $1`, cliente); err != nil {
		t.Fatal(err)
	}
	d, dt = orden("req-sin-servicios")
	if !strings.HasSuffix(d["cuerpo"], " · Sin servicios") || dt["cliente"] != "Sin servicios" {
		t.Fatalf("push con el cliente sin servicios: cuerpo %q, cliente %v", d["cuerpo"], dt["cliente"])
	}
}
