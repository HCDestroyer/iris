package main

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// iris user reset-password por la consola: la contraseña entra solo por stdin, el usuario queda
// con la nueva (y debe cambiarla), se auditan canal consola y diff sin la contraseña, y los
// errores (sin correo, usuario inexistente, contraseña corta) no la repiten.
func TestUsuarioResetPassword(t *testing.T) {
	url, err := pruebas.URL()
	if err != nil {
		t.Fatal(err)
	}
	pool := pruebas.Pool(t)
	ctx := context.Background()
	t.Setenv("IRIS_DB_URL", url)
	cfg, err := config.Cargar()
	if err != nil {
		t.Fatal(err)
	}
	const vieja, nueva = "contrasena-vieja-12345", "temporal-desde-consola-98"
	hash, err := identidad.HashContrasena(vieja)
	if err != nil {
		t.Fatal(err)
	}
	correo := pruebas.Correo("reset")
	var id int64
	if err := pool.QueryRow(ctx, `INSERT INTO nucleo.usuarios (nombre, correo, contrasena_hash) VALUES ('Reset', $1, $2) RETURNING id`, correo, hash).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO nucleo.sesiones (usuario_id, token_hash, csrf_hash, expira_en)
		VALUES ($1::bigint, sha256(('reset-'||$1::bigint::text)::bytea), sha256('csrf'::bytea), now() + interval '1 hour')`, id); err != nil {
		t.Fatal(err)
	}

	correr := func(args []string, stdin string) (string, error) {
		var salida bytes.Buffer
		err := restablecerContrasena(ctx, cfg, args, strings.NewReader(stdin), &salida)
		return salida.String(), err
	}

	// Sin --password-stdin o sin --email: uso, sin tocar nada.
	if _, err := correr([]string{"--email", correo}, nueva+"\n"); err == nil || !strings.Contains(err.Error(), "uso: iris user reset-password") {
		t.Fatalf("sin --password-stdin: %v", err)
	}
	if _, err := correr([]string{"--password-stdin"}, nueva+"\n"); err == nil || !strings.Contains(err.Error(), "uso:") {
		t.Fatalf("sin --email: %v", err)
	}
	// Usuario inexistente, entrada vacía, contraseña corta o igual a la actual: error sin la contraseña.
	if _, err := correr([]string{"--email", "nadie-" + correo, "--password-stdin"}, nueva+"\n"); err == nil || strings.Contains(err.Error(), nueva) {
		t.Fatalf("inexistente: %v", err)
	}
	if _, err := correr([]string{"--email", correo, "--password-stdin"}, ""); err == nil {
		t.Fatal("stdin vacío debía fallar")
	}
	for _, mala := range []string{"corta", vieja} {
		if _, err := correr([]string{"--email", correo, "--password-stdin"}, mala+"\n"); err == nil || strings.Contains(err.Error(), mala) {
			t.Fatalf("%q: %v", mala, err)
		}
	}
	var hashActual string
	if err := pool.QueryRow(ctx, `SELECT contrasena_hash FROM nucleo.usuarios WHERE id = $1`, id).Scan(&hashActual); err != nil || hashActual != hash {
		t.Fatalf("los intentos fallidos no deben cambiar la contraseña: %v", err)
	}

	salida, err := correr([]string{"--email", strings.ToUpper(correo), "--password-stdin", "--motivo", "recuperar la cuenta"}, nueva+"\r\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(salida, nueva) || !strings.Contains(salida, "Contraseña restablecida") || !strings.Contains(salida, "debe cambiarla") {
		t.Fatalf("salida: %q", salida)
	}
	var debe bool
	if err := pool.QueryRow(ctx, `SELECT contrasena_hash, debe_cambiar_contrasena FROM nucleo.usuarios WHERE id = $1`, id).Scan(&hashActual, &debe); err != nil {
		t.Fatal(err)
	}
	if ok, err := identidad.VerificarContrasena(nueva, hashActual); err != nil || !ok || !debe {
		t.Fatalf("contraseña nueva: ok=%v debe_cambiar=%v err=%v", ok, debe, err)
	}
	var sesionesVivas int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM nucleo.sesiones WHERE usuario_id = $1 AND revocada_en IS NULL`, id).Scan(&sesionesVivas); err != nil || sesionesVivas != 0 {
		t.Fatalf("sesiones sin cerrar: %d (%v)", sesionesVivas, err)
	}

	// Auditoría: acción de sistema por la consola, con el motivo y sin la contraseña.
	var canal, actor, entrada string
	if err := pool.QueryRow(ctx, `SELECT canal, actor_tipo, entrada::text FROM auditoria.acciones
		WHERE accion = 'usuarios.restablecer_contrasena' AND entidad_id = ($1::bigint)::text AND resultado = 'ok'`, id).Scan(&canal, &actor, &entrada); err != nil {
		t.Fatal(err)
	}
	if canal != "consola" || actor != "sistema" || !strings.Contains(entrada, "recuperar la cuenta") || strings.Contains(entrada, nueva) {
		t.Fatalf("auditoría: canal=%s actor=%s entrada=%s", canal, actor, entrada)
	}
	var cambios string
	if err := pool.QueryRow(ctx, `SELECT coalesce(string_agg(c::text, ' '), '') FROM auditoria.cambios c WHERE entidad = 'usuario' AND entidad_id = ($1::bigint)::text`, id).Scan(&cambios); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(cambios, nueva) || strings.Contains(cambios, hashActual) {
		t.Fatalf("la auditoría filtra la contraseña o su hash: %s", cambios)
	}
}
