package mensajeria

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Auditoría multiempresa B2: con empresas registradas, «sin empresa» (0: un número sin adoptar, el
// asistente de IA de una conversación sin empresa) ya no es «todas las empresas»: no ve clientes de
// ninguna. Con su empresa real, sí.
func TestSinEmpresaNoLeeClientesDeTodas(t *testing.T) {
	pool := pruebas.Pool(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (1, 'Empresa 1', 'argos') ON CONFLICT DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	cliente := 9_300_000_000 + time.Now().UnixNano()%1_000_000
	digitos := fmt.Sprintf("5025%07d", cliente%10_000_000)
	movil := "+" + digitos
	if _, err := pool.Exec(ctx, `INSERT INTO integracion.argos_clientes (id, empresa_id, empresas, nombre, codigo, movil, sincronizado_en)
		VALUES ($1, 1, '{1}', 'Cliente de la 1', 'C-B2', $2, now())`, cliente, movil); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO integracion.argos_servicios (id, empresa_id, cliente_id, sincronizado_en) VALUES ($1, 1, $2, now())`, cliente*10, cliente); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM integracion.argos_servicios WHERE cliente_id = $1`, cliente)
		_, _ = pool.Exec(ctx, `DELETE FROM integracion.argos_clientes WHERE id = $1`, cliente)
	})
	q := mensajeriabd.New(pool)

	if f, err := empresaDeFiltro(ctx, q, 0); err != nil || f != empresaSinDatos {
		t.Fatalf("filtro sin empresa: %d %v", f, err)
	}
	if f, err := empresaDeFiltro(ctx, q, 1); err != nil || f != 1 {
		t.Fatalf("filtro con empresa: %d %v", f, err)
	}

	for _, c := range []struct {
		empresa int64
		ve      bool
	}{{0, false}, {1, true}} {
		cs, err := q.ClientesPorTelefonoInstantanea(ctx, mensajeriabd.ClientesPorTelefonoInstantaneaParams{Digitos: digitos, Empresa: c.empresa})
		if err != nil || (len(cs) == 1) != c.ve {
			t.Fatalf("por teléfono, empresa %d: %+v %v", c.empresa, cs, err)
		}
		bs, err := q.BuscarClientesInstantanea(ctx, mensajeriabd.BuscarClientesInstantaneaParams{Empresa: c.empresa, Q: "C-B2", Limite: 10})
		if err != nil || (len(bs) > 0) != c.ve {
			t.Fatalf("búsqueda, empresa %d: %+v %v", c.empresa, bs, err)
		}
		_, err = q.ClienteInstantaneaEnEmpresa(ctx, mensajeriabd.ClienteInstantaneaEnEmpresaParams{ID: cliente, Empresa: c.empresa})
		if (err == nil) != c.ve || (err != nil && !errors.Is(err, pgx.ErrNoRows)) {
			t.Fatalf("cliente en empresa %d: %v", c.empresa, err)
		}
		ss, err := q.ServiciosDeClientesInstantanea(ctx, mensajeriabd.ServiciosDeClientesInstantaneaParams{Clientes: []int64{cliente}, Empresa: c.empresa})
		if err != nil || (len(ss) == 1) != c.ve {
			t.Fatalf("servicios, empresa %d: %+v %v", c.empresa, ss, err)
		}
		err = clienteEnEmpresa(ctx, q, c.empresa, cliente, nil, false)
		var p *nucleo.Problema
		if c.ve && err != nil || !c.ve && !errors.As(err, &p) {
			t.Fatalf("clienteEnEmpresa %d: %v", c.empresa, err)
		}
	}
	// Ni siquiera un cliente sin servicios (que Argos deja ver a todas las empresas).
	if _, err := pool.Exec(ctx, `UPDATE integracion.argos_clientes SET empresa_id = 0, empresas = '{}', sin_servicios = true WHERE id = $1`, cliente); err != nil {
		t.Fatal(err)
	}
	if err := clienteEnEmpresa(ctx, q, 0, cliente, nil, false); err == nil {
		t.Fatal("sin empresa asocia un cliente sin servicios")
	}
	if err := clienteEnEmpresa(ctx, q, 1, cliente, nil, false); err != nil {
		t.Fatalf("la empresa 1 con un cliente sin servicios: %v", err)
	}
	if cs, err := q.ClientesPorTelefonoInstantanea(ctx, mensajeriabd.ClientesPorTelefonoInstantaneaParams{Digitos: digitos, Empresa: 0}); err != nil || len(cs) != 0 {
		t.Fatalf("por teléfono sin empresa (cliente sin servicios): %+v %v", cs, err)
	}
}
