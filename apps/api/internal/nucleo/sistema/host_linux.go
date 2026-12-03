//go:build linux

package sistema

import "syscall"

// disco lee el uso del sistema de archivos de la carpeta (statfs).
func disco(ruta string) (Disco, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(ruta, &s); err != nil {
		return Disco{}, err
	}
	bloque := s.Bsize
	total := int64(s.Blocks) * bloque     //nolint:gosec // tamaños de disco: caben en int64
	libreTodos := int64(s.Bfree) * bloque //nolint:gosec
	libre := int64(s.Bavail) * bloque     //nolint:gosec
	usado := total - libreTodos
	return Disco{TotalBytes: total, UsadoBytes: usado, LibreBytes: libre, Porcentaje: porcentaje(float64(usado), float64(usado+libre))}, nil
}
