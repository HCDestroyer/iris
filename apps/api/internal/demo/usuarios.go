package demo

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// DominioCorreo de todo lo que inventa Iris en el demo: dentro del rango ficticio acordado con
// Argos (@argos-demo.invalid; .invalid nunca recibe correo, RFC 2606).
const DominioCorreo = "iris.argos-demo.invalid"

// plantillaUsuarios: cuántos usuarios de demo hay por rol base (docs/runbooks/demo.md §3).
var plantillaUsuarios = []struct {
	Rol      string
	Cantidad int
}{
	{"admin", 1}, {"supervisor", 1}, {"despacho", 2}, {"soporte", 6}, {"tecnico", 12},
	{"ventas", 3}, {"lectura", 1}, {"caja", 1},
}

var nombres = []string{"Ana", "Luis", "María", "José", "Carmen", "Carlos", "Lucía", "Jorge", "Sofía", "Miguel",
	"Andrea", "Diego", "Gabriela", "Óscar", "Paola", "Fernando", "Rosa", "Edwin", "Karla", "Byron",
	"Mónica", "Kevin", "Alejandra", "Mario", "Claudia", "Erick", "Wendy", "Juan", "Silvia", "Hugo"}

var apellidos = []string{"López", "García", "Pérez", "Hernández", "Morales", "Castillo", "Rodríguez", "Méndez",
	"Cifuentes", "Ramírez", "Gómez", "Ortiz", "Juárez", "Barrios", "Sosa", "Coc", "Caal", "Tzul",
	"Xol", "Pop", "Choc", "Rax", "Monterroso", "Aguilar", "Estrada", "Velásquez"}

// UsuarioDemo es un usuario de demo con su rol.
type UsuarioDemo struct {
	ID     int64
	Rol    string
	Correo string
	Nombre string
}

// CorreoDemo: «<rol>NN.e<empresa>@iris.argos-demo.invalid» (la empresa en el correo: cada empresa de
// prueba tiene sus propios usuarios).
func CorreoDemo(rol string, n int, empresa int64) string {
	return fmt.Sprintf("%s%02d.e%d@%s", rol, n, empresa, DominioCorreo)
}

// usuarios crea (por el caso de uso usuarios.crear) los que falten. Los usuarios sobreviven a
// --reiniciar: no son actividad, y así sus contraseñas siguen valiendo. La contraseña de uno nuevo
// es al azar (no sale de la semilla), se imprime una sola vez y la API pide cambiarla al entrar.
func (s *Sembrador) usuarios(ctx context.Context) error {
	var nuevos []string
	for _, p := range plantillaUsuarios {
		for n := 1; n <= p.Cantidad; n++ {
			correo := CorreoDemo(p.Rol, n, s.op.Empresa)
			// El nombre se sortea siempre, exista o no, para que lo que sigue no dependa de eso.
			nombre := nombres[s.rng.IntN(len(nombres))] + " " + apellidos[s.rng.IntN(len(apellidos))]
			clave := fmt.Sprintf("demo:%d:usuario:%s", s.op.Empresa, correo)
			if _, ok, err := s.registrado(ctx, clave); err != nil {
				return err
			} else if ok {
				s.res.Previos["usuarios"]++
				continue
			}
			var id int64
			err := s.d.Pool.QueryRow(ctx, `SELECT id FROM nucleo.usuarios WHERE lower(correo) = lower($1)`, correo).Scan(&id)
			switch {
			case err == nil: // creado en una corrida cortada antes de registrarlo
				s.res.Previos["usuarios"]++
			case errors.Is(err, pgx.ErrNoRows):
				secreto, err := identidad.NuevoSecreto()
				if err != nil {
					return err
				}
				u, err := s.d.Identidad.CrearUsuario.Ejecutar(s.ctx, identidad.EntradaCrearUsuario{
					Nombre: nombre, Correo: correo, Contrasena: secreto[:24], Tipo: "persona",
					Roles: []identidad.AsignacionRol{{Rol: p.Rol}}, Empresas: []int64{s.op.Empresa},
				})
				if err != nil {
					return fmt.Errorf("crear %s: %w", correo, err)
				}
				id = u.ID
				s.res.Creados["usuarios"]++
				nuevos = append(nuevos, fmt.Sprintf("  %-10s %-28s %s", p.Rol, correo, secreto[:24]))
			default:
				return err
			}
			if err := s.registrar(ctx, clave, "usuario", id); err != nil {
				return err
			}
		}
	}
	if len(nuevos) > 0 {
		_, _ = fmt.Fprintf(s.op.Salida, "Usuarios de demo nuevos (las contraseñas NO se vuelven a mostrar; la API pide cambiarlas al entrar):\n%s\n",
			strings.Join(nuevos, "\n"))
	}
	return nil
}

// Usuarios devuelve los usuarios de demo de la empresa con un rol, en orden.
func Usuarios(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, empresa int64, rol string) ([]UsuarioDemo, error) {
	rows, err := db.Query(ctx, `SELECT u.id, $2::text, u.correo, u.nombre FROM demo.registro r
		JOIN nucleo.usuarios u ON u.id = r.entidad_id
		WHERE r.entidad = 'usuario' AND r.empresa_id = $1 AND u.correo LIKE $2 || '%@`+DominioCorreo+`' ORDER BY u.correo`, empresa, rol)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[UsuarioDemo])
}
