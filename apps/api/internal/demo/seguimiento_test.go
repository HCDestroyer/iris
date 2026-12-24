package demo_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/demo"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Seguimiento de la #430: no se siembra en una empresa retirada (inactiva), e `iris empresa demo
// --quitar` desactiva los usuarios de demo de la empresa (usuarios.desactivar, auditado y con
// usuario.desactivado); repetirlo no hace nada más.
func TestQuitarDemoDesactivaUsuariosYNoSiembraRetirada(t *testing.T) {
	pool := pruebas.Pool(t)
	preparar(t, pool, 150, true)
	exec(t, pool, `UPDATE nucleo.empresas SET activa = false, retirada_en = now(), retirada_motivo = 'inactiva_en_argos' WHERE id = $1`, prueba)
	modo.Invalidar()
	if _, _, err := correr(t, pool, demo.Opciones{}); !errors.Is(err, demo.ErrEmpresaInactiva) {
		t.Fatalf("en una empresa retirada no se siembra, vino %v", err)
	}
	if n := contar(t, pool, `SELECT count(*) FROM demo.corridas`); n != 0 {
		t.Fatalf("al negarse no escribe nada; corridas %d", n)
	}
	exec(t, pool, `UPDATE nucleo.empresas SET activa = true, retirada_en = NULL, retirada_motivo = NULL WHERE id = $1`, prueba)
	modo.Invalidar()
	if _, _, err := correr(t, pool, demo.Opciones{}); err != nil {
		t.Fatal(err)
	}
	activos := `SELECT count(*) FROM demo.registro r JOIN nucleo.usuarios u ON u.id = r.entidad_id WHERE r.entidad = 'usuario' AND r.empresa_id = $1 AND u.activo`
	if n := contar(t, pool, activos, prueba); n != totalUsuarios {
		t.Fatalf("usuarios de demo activos tras sembrar: %d", n)
	}
	eventos := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.desactivado'`)
	var salida strings.Builder
	r, err := demo.MarcarEmpresa(context.Background(), dependencias(t, pool), demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo", Quitar: true}, &salida)
	if err != nil || r.Demo || r.UsuariosDesactivados != totalUsuarios {
		t.Fatalf("--quitar desactiva los usuarios de demo: %+v %v", r, err)
	}
	if !strings.Contains(salida.String(), "desactivados") {
		t.Fatalf("lo dice en la salida:\n%s", salida.String())
	}
	if n := contar(t, pool, activos, prueba); n != 0 {
		t.Fatalf("quedan %d usuarios de demo activos", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM integracion.outbox WHERE evento = 'usuario.desactivado'`); n != eventos+totalUsuarios {
		t.Fatalf("un usuario.desactivado por usuario: %d", n-eventos)
	}
	if n := contar(t, pool, `SELECT count(*) FROM auditoria.acciones WHERE accion = 'usuarios.desactivar' AND error IS NULL
		AND entrada->>'motivo' LIKE '%iris empresa demo --quitar%'`); n < totalUsuarios {
		t.Fatalf("cada desactivación queda auditada: %d", n)
	}
	// Repetir --quitar no desactiva nada más.
	if r, err := demo.MarcarEmpresa(context.Background(), dependencias(t, pool), demo.EntradaMarcarEmpresa{EmpresaID: prueba, Confirmar: "Fibra Demo", Quitar: true}, nil); err != nil || r.UsuariosDesactivados != 0 {
		t.Fatalf("repetir --quitar: %+v %v", r, err)
	}
}
