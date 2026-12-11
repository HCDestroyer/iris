package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/config"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	identidadbd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad/bd"
)

const usoUsuario = "uso: iris user reset-password --email <correo> --password-stdin [--motivo <texto>] [--revocar-tokens]"

// restablecerContrasena pone una contraseña temporal a un usuario desde la consola del servidor
// (recuperar la cuenta de un administrador que ya no entra). Corre el mismo caso de uso que el
// panel (usuarios.restablecer_contrasena) como actor sistema, canal consola: cierra sus sesiones,
// borra sus vínculos de autologin, queda auditado y el usuario debe cambiarla al entrar. La
// contraseña llega solo por la entrada estándar (--password-stdin): nunca por argumento, que
// queda en el historial y en la lista de procesos, ni se imprime, ni se escribe en los logs.
func restablecerContrasena(ctx context.Context, cfg config.Config, args []string, entrada io.Reader, salida io.Writer) error {
	fs := flag.NewFlagSet("user reset-password", flag.ContinueOnError)
	fs.SetOutput(salida)
	correo := fs.String("email", "", "correo del usuario")
	desdeStdin := fs.Bool("password-stdin", false, "leer la contraseña temporal de la entrada estándar (obligatorio)")
	motivo := fs.String("motivo", "restablecida desde la consola del servidor", "motivo, para la auditoría")
	revocar := fs.Bool("revocar-tokens", false, "revocar también sus tokens iris_pat_ (menos los de un conector activo)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 || strings.TrimSpace(*correo) == "" || !*desdeStdin {
		return errors.New(usoUsuario)
	}
	linea, err := bufio.NewReader(entrada).ReadString('\n')
	if err != nil && linea == "" {
		return errors.New("leer la contraseña de la entrada estándar: no llegó nada")
	}
	contrasena := strings.TrimRight(linea, "\r\n")

	pool, err := conectar(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := identidad.SincronizarCatalogo(ctx, pool); err != nil {
		return err
	}
	id, err := modulo(cfg)
	if err != nil {
		return err
	}
	u, err := identidadbd.New(pool).UsuarioPorCorreo(ctx, strings.ToLower(strings.TrimSpace(*correo)))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("no hay un usuario con el correo %s", strings.TrimSpace(*correo))
		}
		return err
	}
	cctx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), pool)
	r, err := id.RestablecerContrasena.Ejecutar(cctx, identidad.EntradaRestablecerContrasena{
		ID: u.ID, Version: u.Version, Motivo: *motivo, ContrasenaTemporal: contrasena, RevocarTokens: revocar,
	})
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(salida, "Contraseña restablecida: id %d, %s\nSesiones cerradas: %d. Tokens revocados: %d, conservados: %d.\nAl entrar con ella, el usuario debe cambiarla.\n",
		r.ID, r.Correo, r.SesionesCerradas, r.TokensRevocados, r.TokensConservados)
	return err
}
