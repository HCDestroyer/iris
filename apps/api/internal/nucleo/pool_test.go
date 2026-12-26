package nucleo

import (
	"bytes"
	"log/slog"
	"runtime"
	"strings"
	"testing"
)

func TestConfigPool(t *testing.T) {
	const base = "postgres://iris:clave-secreta@localhost:5432/iris?sslmode=disable"
	porDefecto := int32(max(4, runtime.NumCPU())) //nolint:gosec // núcleos
	casos := []struct {
		nombre, url string
		minimo      int32
		quiere      int32
		avisa       bool
	}{
		{"sin parámetro sube al mínimo", base, porDefecto + 30, porDefecto + 30, false},
		{"con más núcleos que el mínimo no baja", base, 1, porDefecto, false},
		{"el de la URL manda aunque sea mayor", base + "&pool_max_conns=90", 34, 90, false},
		{"el de la URL manda aunque sea menor, con aviso", base + "&pool_max_conns=6", 34, 6, true},
		{"formato clave=valor", "host=localhost dbname=iris password=clave-secreta pool_max_conns=6", 34, 6, true},
		{"clave=valor sin parámetro", "host=localhost dbname=iris", porDefecto + 30, porDefecto + 30, false},
	}
	for _, c := range casos {
		t.Run(c.nombre, func(t *testing.T) {
			var salida bytes.Buffer
			cfg, err := configPool(c.url, c.minimo, slog.New(slog.NewTextHandler(&salida, nil)))
			if err != nil {
				t.Fatal(err)
			}
			if cfg.MaxConns != c.quiere {
				t.Errorf("máximo %d, quería %d", cfg.MaxConns, c.quiere)
			}
			if (salida.Len() > 0) != c.avisa {
				t.Errorf("aviso: %q", salida.String())
			}
			if strings.Contains(salida.String(), "clave-secreta") {
				t.Error("el aviso lleva la contraseña")
			}
			// No puede llegar a Postgres como parámetro de sesión: rechazaría la conexión.
			if _, hay := cfg.ConnConfig.RuntimeParams[ParametroPool]; hay {
				t.Error("pool_max_conns quedó entre los parámetros de la sesión")
			}
		})
	}
	if _, err := configPool(base+"&pool_max_conns=cero", 34, nil); err == nil {
		t.Error("un pool_max_conns que no es un número debe fallar al arrancar")
	}
}
