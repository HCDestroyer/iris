package sippuente_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/sippuente"
	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/sippuente/sipfalso"
)

// Banco de la guardia: la Issabel falsa, la guardia registrada y lo que avisó.
type bancoGuardia struct {
	t       *testing.T
	falso   *sipfalso.Servidor
	g       *sippuente.Guardia
	hecho   chan error
	mu      sync.Mutex
	sonaron []sippuente.Entrante
	fines   map[string]string
}

func nuevaGuardiaPrueba(t *testing.T, secreto string, ajustar func(*sippuente.OpcionesGuardia)) (*bancoGuardia, error) {
	t.Helper()
	f := sipfalso.Nuevo(usuarioSIP, secretoSIP)
	t.Cleanup(f.Cerrar)
	c, _, err := sippuente.Conectar(context.Background(), sippuente.OpcionesWSS{Host: f.Host(), Puerto: f.Puerto(), Ruta: "/ws", Huella: f.Huella(), Plazo: 2 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	b := &bancoGuardia{t: t, falso: f, hecho: make(chan error, 1), fines: map[string]string{}}
	o := sippuente.OpcionesGuardia{
		Credencial: sippuente.Credencial{Usuario: usuarioSIP, Secreto: secreto, Dominio: dominio},
		Espera:     2 * time.Second,
		AlSonar: func(_ context.Context, e sippuente.Entrante) error {
			b.mu.Lock()
			defer b.mu.Unlock()
			b.sonaron = append(b.sonaron, e)
			return nil
		},
		AlTerminar: func(_ context.Context, callID, motivo string) {
			b.mu.Lock()
			defer b.mu.Unlock()
			b.fines[callID] = motivo
		},
	}
	if ajustar != nil {
		ajustar(&o)
	}
	linea := sippuente.NuevaLinea(c)
	b.g = sippuente.NuevaGuardia(o, linea)
	t.Cleanup(func() { linea.Cerrar(sippuente.CierreNormal, "") })
	if err := b.g.Registrar(context.Background()); err != nil {
		return b, err
	}
	go func() { b.hecho <- b.g.Correr(context.Background()) }()
	t.Cleanup(func() {
		b.g.Parar()
		select {
		case <-b.hecho:
		case <-time.After(5 * time.Second):
			t.Error("la guardia no terminó")
		}
	})
	return b, nil
}

func (b *bancoGuardia) esperar(f func() bool) {
	b.t.Helper()
	for fin := time.Now().Add(5 * time.Second); time.Now().Before(fin); time.Sleep(10 * time.Millisecond) {
		if f() {
			return
		}
	}
	b.t.Fatal("no pasó a tiempo")
}

func (b *bancoGuardia) fin(callID string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.fines[callID]
}

func (b *bancoGuardia) sono(callID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, e := range b.sonaron {
		if e.CallID == callID {
			return true
		}
	}
	return false
}

func respuestaA(f *sipfalso.Servidor, callID, codigo string) bool {
	_, ok := f.Esperar(3*time.Second, func(m string) bool {
		return strings.HasPrefix(m, "SIP/2.0 "+codigo) && strings.Contains(m, callID)
	})
	return ok
}

func TestGuardiaRegistraConLaCredencialYQuedaDisponible(t *testing.T) {
	b, err := nuevaGuardiaPrueba(t, secretoSIP, nil)
	if err != nil {
		t.Fatal(err)
	}
	if b.falso.Registrados() != 1 {
		t.Fatalf("la extensión no quedó registrada")
	}
	// El REGISTER con la contraseña lleva su Contact .invalid y ningún secreto en claro.
	for _, m := range b.falso.Recibidos() {
		if strings.Contains(m, secretoSIP) {
			t.Fatal("la contraseña viajó en claro")
		}
	}
	if _, ok := b.falso.Esperar(time.Second, func(m string) bool {
		return strings.HasPrefix(m, "REGISTER") && strings.Contains(m, "Authorization: Digest") && strings.Contains(m, ".invalid;transport=ws")
	}); !ok {
		t.Fatal("no se registró con el desafío contestado")
	}
	if err := b.g.Soltar(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := <-b.hecho; err != nil {
		t.Fatalf("Soltar terminó con %v", err)
	}
	b.hecho <- nil // para el Cleanup
	b.esperar(func() bool { return b.falso.Registrados() == 0 })
}

func TestGuardiaConContrasenaMala(t *testing.T) {
	_, err := nuevaGuardiaPrueba(t, "otra-clave-mala", nil)
	if !errors.Is(err, sippuente.ErrCredenciales) {
		t.Fatalf("esperaba ErrCredenciales, fue %v", err)
	}
}

func TestGuardiaEntranteRechazadaCanceladaYSinRespuesta(t *testing.T) {
	b, err := nuevaGuardiaPrueba(t, secretoSIP, func(o *sippuente.OpcionesGuardia) { o.Espera = 400 * time.Millisecond })
	if err != nil {
		t.Fatal(err)
	}
	// Rechazada: 100, 180 y 486 a la Issabel.
	id := b.falso.LlamarRegistrado("55551234", dominio)
	b.esperar(func() bool { return b.sono(id) })
	if !respuestaA(b.falso, id, "180") {
		t.Fatal("no sonó en la Issabel (180)")
	}
	if err := b.g.Rechazar(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if !respuestaA(b.falso, id, "486") {
		t.Fatal("el rechazo no llegó como 486")
	}
	b.esperar(func() bool { return b.fin(id) == sippuente.FinRechazado })

	// Cancelada por la Issabel: 200 al CANCEL y 487 al INVITE.
	id2 := b.falso.LlamarRegistrado("55559999", dominio)
	b.esperar(func() bool { return b.sono(id2) })
	b.falso.Cancelar(id2)
	if !respuestaA(b.falso, id2, "487") {
		t.Fatal("sin 487 tras el CANCEL")
	}
	b.esperar(func() bool { return b.fin(id2) == sippuente.FinCancelado })

	// Sin respuesta del teléfono: 480 al vencer.
	id3 := b.falso.LlamarRegistrado("55550000", dominio)
	b.esperar(func() bool { return b.sono(id3) })
	if !respuestaA(b.falso, id3, "480") {
		t.Fatal("sin 480 al vencer")
	}
	b.esperar(func() bool { return b.fin(id3) == sippuente.FinSinRespuesta })
	// «Contestando» de un timbre que ya terminó: no hay timbre.
	if err := b.g.Contestando(context.Background(), id3); !errors.Is(err, sippuente.ErrSinTimbre) {
		t.Fatalf("esperaba ErrSinTimbre, fue %v", err)
	}
}

func TestGuardiaUnaEntranteALaVezYOptions(t *testing.T) {
	b, err := nuevaGuardiaPrueba(t, secretoSIP, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := b.falso.LlamarRegistrado("55551234", dominio)
	b.esperar(func() bool { return b.sono(id) })
	id2 := b.falso.LlamarRegistrado("55554321", dominio)
	if !respuestaA(b.falso, id2, "486") {
		t.Fatal("la segunda entrante tenía que recibir 486")
	}
	if b.sono(id2) {
		t.Fatal("la segunda no avisa al teléfono")
	}
}

func TestGuardiaEntregaLaConexionConElInvite(t *testing.T) {
	b, err := nuevaGuardiaPrueba(t, secretoSIP, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := b.falso.LlamarRegistrado("55551234", dominio)
	b.esperar(func() bool { return b.sono(id) })
	if err := b.g.Contestando(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	lado, err := b.g.Entregar(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-b.hecho:
		if !errors.Is(err, sippuente.ErrEntregada) {
			t.Fatalf("Correr terminó con %v", err)
		}
		b.hecho <- err // para el Cleanup
	case <-time.After(2 * time.Second):
		t.Fatal("la guardia no soltó la conexión")
	}
	m, err := lado.Leer(context.Background())
	if err != nil || !strings.HasPrefix(string(m), "INVITE ") || !strings.Contains(string(m), id) {
		t.Fatalf("lo primero tenía que ser el INVITE: %q %v", m, err)
	}
	// Lo que sigue llegando por la línea es del lado heredado (el CANCEL de quien llama).
	b.falso.Cancelar(id)
	ctx, cancelar := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelar()
	m, err = lado.Leer(ctx)
	if err != nil || !strings.HasPrefix(string(m), "CANCEL ") {
		t.Fatalf("esperaba el CANCEL por la línea heredada: %q %v", m, err)
	}
	if b.fin(id) != "" {
		t.Fatal("una entrante entregada no termina en la guardia")
	}
}
