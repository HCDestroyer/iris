//go:build !linux

package sistema

import "errors"

// disco: fuera de Linux (desarrollo) no se mide; el componente sale «desconocido».
func disco(string) (Disco, error) {
	return Disco{}, errors.New("disco: solo en Linux")
}
