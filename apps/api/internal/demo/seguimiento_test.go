package demo_test

import (
	"context"
	"errors"
	"strconv"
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
	// Revisión de la #436 (m1): un usuario real que quedó en el registro del demo, y uno con correo de
	// demo pero con un rol que no es de demo, no se desactivan.
	var real, conRolBase int64
	if err := pool.QueryRow(context.Background(), `INSERT INTO nucleo.usuarios (nombre, correo) VALUES ('Persona real', $1) RETURNING id`,
		pruebas.Correo("real-en-registro")).Scan(&real); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(context.Background(), `INSERT INTO nucleo.usuarios (nombre, correo) VALUES ('Con rol base', $1) RETURNING id`,
		"rolbase99.e"+strconv.FormatInt(prueba, 10)+"@"+demo.DominioCorreo).Scan(&conRolBase); err != nil {
		t.Fatal(err)
	}
	exec(t, pool, `INSERT INTO nucleo.usuarios_roles (usuario_id, rol_id) SELECT $1, id FROM nucleo.roles WHERE codigo = 'supervisor'`, conRolBase)
	for _, u := range []int64{real, conRolBase} {
		exec(t, pool, `INSERT INTO demo.registro (clave, empresa_id, entidad, entidad_id) VALUES ($1, $2, 'usuario', $3)`,
			"demo:"+strconv.FormatInt(prueba, 10)+":prueba:"+strconv.FormatInt(u, 10), prueba, u)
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
	if n := contar(t, pool, activos, prueba); n != 2 {
		t.Fatalf("solo quedan activos el usuario real y el del rol base, quedan %d", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM nucleo.usuarios WHERE id IN ($1, $2) AND activo`, real, conRolBase); n != 2 {
		t.Fatal("un usuario real del registro (o con un rol que no es de demo) no se desactiva")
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
