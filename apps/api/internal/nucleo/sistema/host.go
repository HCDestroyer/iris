package sistema

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// Lecturas del servidor: carga y memoria de /proc (en un contenedor son las del host) y el disco
// de una carpeta (statfs, en host_linux.go).
//
// statfs y la lectura de /proc no se cancelan: con un montaje colgado (NFS) se quedan bloqueadas
// para siempre. Por eso van por sinColgarse: en su gorrutina, con un select sobre ctx, y a lo más
// una a la vez por clave (si la anterior sigue colgada, no se lanza otra: errColgado).

// errColgado: la lectura anterior de esa clave todavía no vuelve (disco o /proc sin respuesta).
var errColgado = errors.New("sin respuesta del disco")

// enVuelo son las lecturas que no han vuelto, por clave («disco:/datos», «proc:loadavg»…).
type enVuelo struct {
	mu     sync.Mutex
	claves map[string]bool
}

func (v *enVuelo) tomar(clave string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.claves == nil {
		v.claves = map[string]bool{}
	}
	if v.claves[clave] {
		return false
	}
	v.claves[clave] = true
	return true
}

func (v *enVuelo) soltar(clave string) {
	v.mu.Lock()
	delete(v.claves, clave)
	v.mu.Unlock()
}

// sinColgarse corre fn en su gorrutina y vuelve con ctx.Err() si ctx vence antes. Si ya hay una
// lectura de la misma clave sin volver, no lanza otra y devuelve errColgado.
func sinColgarse[T any](ctx context.Context, v *enVuelo, clave string, fn func() (T, error)) (T, error) {
	var cero T
	if !v.tomar(clave) {
		return cero, errColgado
	}
	type resultado struct {
		valor T
		err   error
	}
	listo := make(chan resultado, 1)
	go func() {
		defer v.soltar(clave)
		valor, err := fn()
		listo <- resultado{valor, err}
	}()
	select {
	case r := <-listo:
		return r.valor, r.err
	case <-ctx.Done():
		return cero, ctx.Err()
	}
}

// leerDisco: el disco de una carpeta sin colgarse (cfg.LeerDisco en pruebas).
func (m *Modulo) leerDisco(ctx context.Context, ruta string) (Disco, error) {
	return sinColgarse(ctx, &m.vuelo, "disco:"+ruta, func() (Disco, error) { return m.cfg.LeerDisco(ruta) })
}

func (m *Modulo) leerCarga(ctx context.Context) (float64, error) {
	return sinColgarse(ctx, &m.vuelo, "proc:loadavg", func() (float64, error) { return cargaCinco(m.cfg.Proc) })
}

func (m *Modulo) leerMemoria(ctx context.Context) ([2]int64, error) {
	return sinColgarse(ctx, &m.vuelo, "proc:meminfo", func() ([2]int64, error) {
		t, d, err := memoria(m.cfg.Proc)
		return [2]int64{t, d}, err
	})
}

// cargaCinco devuelve la carga media de 5 minutos (/proc/loadavg).
func cargaCinco(proc string) (float64, error) {
	b, err := os.ReadFile(filepath.Join(proc, "loadavg")) //nolint:gosec // /proc (o la de las pruebas), no del usuario
	if err != nil {
		return 0, err
	}
	campos := strings.Fields(string(b))
	if len(campos) < 2 {
		return 0, errors.New("loadavg ilegible")
	}
	return strconv.ParseFloat(campos[1], 64)
}

// memoria devuelve el total y lo disponible en bytes (/proc/meminfo, MemTotal y MemAvailable).
func memoria(proc string) (total, disponible int64, err error) {
	b, err := os.ReadFile(filepath.Join(proc, "meminfo")) //nolint:gosec // /proc (o la de las pruebas), no del usuario
	if err != nil {
		return 0, 0, err
	}
	for linea := range strings.SplitSeq(string(b), "\n") {
		campos := strings.Fields(linea)
		if len(campos) < 2 {
			continue
		}
		n, err := strconv.ParseInt(campos[1], 10, 64)
		if err != nil {
			continue
		}
		switch campos[0] {
		case "MemTotal:":
			total = n * 1024
		case "MemAvailable:":
			disponible = n * 1024
		}
	}
	if total <= 0 {
		return 0, 0, errors.New("meminfo ilegible")
	}
	return total, disponible, nil
}

// Disco es el uso de un volumen.
type Disco struct {
	TotalBytes int64 `json:"totalBytes"`
	UsadoBytes int64 `json:"usadoBytes"`
	LibreBytes int64 `json:"libreBytes" doc:"Lo que puede usar Iris (sin la reserva del sistema)"`
	// Porcentaje usado, como lo cuenta df: usado / (usado + libre para usuarios).
	Porcentaje float64 `json:"porcentaje"`
}
