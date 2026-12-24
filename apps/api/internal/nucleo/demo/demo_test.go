package demo_test

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

func TestMain(m *testing.M) { os.Exit(pruebas.Correr(m)) }

func ptr(v int64) *int64 { return &v }

// Dos empresas: 501 real y 502 de prueba.
func empresas(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (501, 'Real', 'argos'), (502, 'Prueba', 'argos')
		ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE nucleo.empresas SET demo = (id = 502), demo_origen = CASE WHEN id = 502 THEN 'admin' END WHERE id IN (501, 502)`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
}

func TestCortarSoloLaEmpresaDemo(t *testing.T) {
	pool := pruebas.Pool(t)
	empresas(t, pool)
	ctx := context.Background()
	if corta, err := demo.Cortar(ctx, pool, ptr(501)); err != nil || corta {
		t.Fatalf("la empresa real envía normal: corta=%v err=%v", corta, err)
	}
	if corta, err := demo.Cortar(ctx, pool, ptr(502)); err != nil || !corta {
		t.Fatalf("la empresa demo no envía: corta=%v err=%v", corta, err)
	}
	// Número prestado: basta que una de las empresas sea demo.
	if corta, _ := demo.Cortar(ctx, pool, ptr(501), ptr(502)); !corta {
		t.Fatal("con una empresa demo entre las del envío, se corta")
	}
	if corta, err := demo.Cortar(ctx, pool, nil); err != nil || corta {
		t.Fatal("sin empresa (instalación sin conector) envía normal")
	}
}

// Decidir separa la empresa retirada de la demo: lo de una retirada se pospone, nunca se da por
// entregado; la demo gana sobre la retirada; la real sale.
func TestDecidirSeparaRetiradaDeDemo(t *testing.T) {
	pool := pruebas.Pool(t)
	empresas(t, pool)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.empresas (id, nombre, origen, activa, retirada_en, retirada_motivo)
		VALUES (503, 'Retirada', 'argos', false, now(), 'fuera_de_alcance') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	demo.Invalidar()
	for _, c := range []struct {
		empresas []*int64
		corte    demo.Corte
	}{
		{[]*int64{ptr(501)}, demo.Sale},
		{[]*int64{ptr(503)}, demo.CorteRetirada},
		{[]*int64{ptr(501), ptr(503)}, demo.CorteRetirada},
		{[]*int64{ptr(503), ptr(502)}, demo.CorteDemo},
		{[]*int64{nil}, demo.Sale},
	} {
		if got, err := demo.Decidir(ctx, pool, c.empresas...); err != nil || got != c.corte {
			t.Fatalf("%v: %v (esperaba %v) %v", c.empresas, got, c.corte, err)
		}
	}
	if corta, err := demo.Cortar(ctx, pool, ptr(503)); err != nil || !corta {
		t.Fatal("Cortar (las acciones que se rechazan) sigue cortando la retirada")
	}
}

// Con la marca ilegible (falla de base) no se decide «enviar» ni «descartar»: ErrMarcaIlegible, y el
// que llama reintenta.
func TestMarcaIlegibleSeReintenta(t *testing.T) {
	pool := pruebas.Pool(t)
	empresas(t, pool)
	demo.Invalidar()
	url, err := pruebas.URL()
	if err != nil {
		t.Fatal(err)
	}
	cerrado, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	cerrado.Close()
	_, err = demo.Cortar(context.Background(), cerrado, ptr(501))
	if !errors.Is(err, demo.ErrMarcaIlegible) {
		t.Fatalf("sin poder leer la marca debe pedir reintento, vino %v", err)
	}
	demo.Invalidar()
}

func TestHistoriaSoloDelContexto(t *testing.T) {
	if demo.EsHistoria(context.Background()) {
		t.Fatal("un contexto cualquiera no es historia del demo")
	}
	if !demo.EsHistoria(demo.ConHistoria(context.Background())) {
		t.Fatal("ConHistoria marca el contexto")
	}
}
