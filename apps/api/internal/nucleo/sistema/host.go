package sistema

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Lecturas del servidor: carga y memoria de /proc (en un contenedor son las del host) y el disco
// de una carpeta (statfs, en host_linux.go).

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
