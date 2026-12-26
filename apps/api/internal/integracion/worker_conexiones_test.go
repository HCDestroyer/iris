package integracion_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Con los LISTEN puestos y las otras colas llenas (cada job con sus 2 conexiones), el relay entrega un
// evento cuyo suscriptor abre su propia transacción. Con el pool por defecto de un servidor de 4
// núcleos (4 conexiones) no alcanza ni con las colas vacías.
func TestRelayEntregaConElWorkerLleno(t *testing.T) {
	url := pruebas.Pool(t).Config().ConnString()
	// 2 LISTEN + (10 + 2) jobs × 2.
	const ocupadas = 26

	entrega := func(t *testing.T, maximo int32, ocupar int) error {
		t.Helper()
		pool, err := nucleo.AbrirPool(context.Background(), url, 0, maximo, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer pool.Close()
		if _, err := emitir.Ejecutar(pruebas.ContextoSistema(pool), "prueba.lleno"); err != nil {
			t.Fatal(err)
		}
		for range ocupar {
			c, err := pool.Acquire(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			defer c.Release()
		}
		var errEntrega error
		corrio := 0
		bus := integracion.NuevoBus()
		bus.Suscribir("lleno", "prueba.lleno", func(ctx context.Context, _ integracion.Evento) error {
			ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
			defer cancelar()
			corrio++
			errEntrega = nucleo.EnTx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, "SELECT 1")
				return err
			})
			return errEntrega
		})
		if _, err := (&integracion.Relay{BD: pool, Bus: bus}).Ejecutar(context.Background()); err != nil {
			t.Fatal(err)
		}
		if corrio != 1 {
			t.Fatalf("el suscriptor corrió %d veces, esperaba 1", corrio)
		}
		return errEntrega
	}

	if err := entrega(t, integracion.ConexionesWorker(), ocupadas); err != nil {
		t.Errorf("con el máximo del worker: %v", err)
	}
	// El caso que se vio: 4 conexiones y solo los 2 LISTEN ocupados.
	if err := entrega(t, 4, 2); err == nil {
		t.Error("con 4 conexiones el suscriptor debía quedarse sin la suya; si ya no es así, revisa conexionesRelay")
	}
}

// El número está escrito para quien instala: si cambia una cola, hay que cambiarlo también ahí y
// revisar que la suma de los procesos quepa en max_connections.
func TestConexionesWorkerDocumentadas(t *testing.T) {
	if n := integracion.ConexionesWorker(); n != 36 {
		t.Errorf("el máximo del worker es %d: actualiza docs/runbooks/install.md y los .env.example", n)
	}
}
