package mensajeria

import "testing"

func TestLimpiarSecretoSIP(t *testing.T) {
	for entrada, esperado := range map[string]string{
		"Clave-1234":    "Clave-1234",
		" Clave-1234":   "Clave-1234",
		"Clave-1234 \t": "Clave-1234",
		"Cla ve-1234":   "Cla ve-1234", // el espacio del medio es parte de la contraseña
		"  \t ":         "",
	} {
		if got := limpiarSecretoSIP(entrada); got != esperado {
			t.Errorf("limpiarSecretoSIP(%q) = %q, quería %q", entrada, got, esperado)
		}
	}
}
