package nucleo_test

import (
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

func TestLimiteIPPorIPYVentana(t *testing.T) {
	l := &nucleo.LimiteIP{Max: 3, Ventana: time.Minute}
	ahora := time.Now()
	for range 3 {
		if _, b := l.Bloqueada("203.0.113.7", ahora); b {
			t.Fatal("bloqueada antes del máximo")
		}
		l.Sumar("203.0.113.7", ahora)
	}
	hasta, b := l.Bloqueada("203.0.113.7", ahora)
	if !b || !hasta.Equal(ahora.Add(time.Minute)) {
		t.Fatalf("la IP que abusa sigue entrando: %v %v", hasta, b)
	}
	// Otra IP no paga lo de la primera.
	if _, b := l.Bloqueada("198.51.100.9", ahora); b {
		t.Fatal("otra IP quedó bloqueada")
	}
	// Al pasar la ventana vuelve a entrar.
	if _, b := l.Bloqueada("203.0.113.7", ahora.Add(time.Minute+time.Second)); b {
		t.Fatal("la ventana no se deslizó")
	}
}

func TestLimiteIPv6CuentaPorPrefijo64(t *testing.T) {
	l := &nucleo.LimiteIP{Max: 2, Ventana: time.Minute}
	ahora := time.Now()
	l.Sumar("2001:db8:1:2::1", ahora)
	l.Sumar("2001:db8:1:2::ffff", ahora)
	if _, b := l.Bloqueada("2001:db8:1:2:abcd::9", ahora); !b {
		t.Fatal("rotar dentro del /64 dio cupo nuevo")
	}
	if _, b := l.Bloqueada("2001:db8:1:3::1", ahora); b {
		t.Fatal("otro /64 quedó bloqueado")
	}
	if nucleo.ClaveIP("::ffff:192.0.2.1") != "192.0.2.1" {
		t.Fatal("IPv4 mapeada sin normalizar")
	}
}

func TestLimiteIPPermitir(t *testing.T) {
	l := &nucleo.LimiteIP{Max: 2, Ventana: time.Minute}
	ahora := time.Now()
	for range 2 {
		if !l.Permitir("192.0.2.1", ahora) {
			t.Fatal("rechazó dentro del máximo")
		}
	}
	if l.Permitir("192.0.2.1", ahora) {
		t.Fatal("pasó del máximo")
	}
	if !l.Permitir("192.0.2.2", ahora) {
		t.Fatal("otra IP rechazada")
	}
}
