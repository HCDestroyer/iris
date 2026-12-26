package nucleo

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigPool(t *testing.T) {
	const base = "postgres://iris:clave-secreta@localhost:5432/iris?sslmode=disable"
	casos := []struct {
		nombre, url string
		aMano       int
		necesarias  int32
		quiere      int32
		avisa       bool
	}{
		// 1 es menos que el valor por defecto de pgxpool en cualquier equipo: no depende de los núcleos.
		{"sin nada puesto, las necesarias aunque haya más núcleos", base, 0, 1, 1, false},
		{"sin nada puesto, las necesarias aunque haya menos núcleos", base, 0, 5000, 5000, false},
		{"la variable manda, mayor", base, 50, 36, 50, false},
		{"la variable manda, menor, con aviso", base, 6, 36, 6, true},
		{"la variable manda sobre la URL", base + "&pool_max_conns=90", 40, 36, 40, false},
		{"la URL manda, mayor", base + "&pool_max_conns=90", 0, 36, 90, false},
		{"la URL manda, menor, con aviso", base + "&pool_max_conns=6", 0, 36, 6, true},
		{"formato clave=valor", "host=localhost dbname=iris password=clave-secreta pool_max_conns=6", 0, 36, 6, true},
		{"clave=valor sin parámetro", "host=localhost dbname=iris", 0, 36, 36, false},
	}
	for _, c := range casos {
		t.Run(c.nombre, func(t *testing.T) {
			var salida bytes.Buffer
			cfg, err := configPool(c.url, c.aMano, c.necesarias, slog.New(slog.NewTextHandler(&salida, nil)))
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
			if _, hay := cfg.ConnConfig.RuntimeParams[parametroPool]; hay {
				t.Error("pool_max_conns quedó entre los parámetros de la sesión")
			}
		})
	}
	if _, err := configPool(base+"&pool_max_conns=cero", 0, 36, nil); err == nil {
		t.Error("un pool_max_conns que no es un número debe fallar al arrancar")
	}
}

// Ningún proceso abre su pool por su cuenta: volvería al valor por defecto de pgxpool.
func TestLosProcesosUsanAbrirPool(t *testing.T) {
	archivos, err := filepath.Glob("../../cmd/*/*.go")
	if err != nil || len(archivos) == 0 {
		t.Fatalf("cmd: %d archivos, %v", len(archivos), err)
	}
	usan := map[string]bool{}
	for _, a := range archivos {
		if strings.HasSuffix(a, "_test.go") {
			continue
		}
		b, err := os.ReadFile(a)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), "pgxpool.New") {
			t.Errorf("%s abre el pool con pgxpool: usa nucleo.AbrirPool", a)
		}
		if strings.Contains(string(b), "nucleo.AbrirPool(") {
			usan[filepath.Base(filepath.Dir(a))] = true
		}
	}
	for _, p := range []string{"iris", "worker", "mensajeria"} {
		if !usan[p] {
			t.Errorf("cmd/%s no usa nucleo.AbrirPool", p)
		}
	}
}
