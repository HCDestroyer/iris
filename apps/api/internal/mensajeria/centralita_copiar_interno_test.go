package mensajeria

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Sin IRIS_CLAVE_CIFRADO no se puede guardar la contraseña copiada: 422 cifrado_no_configurado y nada se crea.
func TestCentralitaCopiarSinClaveDeCifrado(t *testing.T) {
	pool := pruebas.Pool(t)
	base := pruebas.ContextoSistema(pool)
	for _, q := range []string{
		`INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (7001, 'Origen sin cifrado', 'argos'), (7002, 'Destino sin cifrado', 'argos') ON CONFLICT DO NOTHING`,
		`DELETE FROM mensajeria.centralitas WHERE empresa_id IN (7001, 7002)`,
		`INSERT INTO mensajeria.centralitas (empresa_id, nombre, host, puerto, usuario, secreto_cifrado, huella_tls)
		 VALUES (7001, 'Origen', '127.0.0.1', 5039, 'iris_lectura', '\x0102', repeat('a', 64))`,
	} {
		if _, err := pool.Exec(base, q); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(base, `DELETE FROM mensajeria.centralitas WHERE empresa_id IN (7001, 7002)`)
	})
	m := &Modulo{cfg: Config{Ahora: time.Now, CentralitaLoopback: true}} // sin Cifrador
	ctx := pruebas.ContextoUsuario(pool, 1, nucleo.PermCentralitaConfigurar)
	ctx = contexto.ConEmpresas(ctx, contexto.Empresas{Estado: contexto.EmpresaActiva, Activa: 7002, Disponibles: []int64{7001, 7002}})
	_, err := m.nuevoCopiar().Ejecutar(ctx, EntradaCopiarCentralita{EmpresaOrigenID: 7001})
	var p *nucleo.Problema
	if !errors.As(err, &p) || p.Status != 422 || !strings.Contains(p.Type, "cifrado_no_configurado") {
		t.Fatalf("esperaba 422 cifrado_no_configurado, llegó %v", err)
	}
	var n int
	if err := pool.QueryRow(base, `SELECT count(*) FROM mensajeria.centralitas WHERE empresa_id = 7002`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("creó %d centralitas sin poder cifrar (%v)", n, err)
	}
}
