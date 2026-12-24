package demo

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
)

// DominioCorreo de todo lo que inventa Iris en el demo: dentro del rango ficticio acordado con
// Argos (@argos-demo.invalid; .invalid nunca recibe correo, RFC 2606).
const DominioCorreo = "iris.argos-demo.invalid"

// plantillaUsuarios: cuántos usuarios de demo hay por rol base (docs/runbooks/demo.md §3). Cada uno
// lleva la variante de demo de su rol (nucleo.RolDemo: «admin_demo»…), nunca el rol base: ninguno
// tiene empresas.todas, un permiso sensible ni administración (nucleo.PermitidoEnDemo).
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
					Roles: []identidad.AsignacionRol{{Rol: nucleo.RolDemo(p.Rol)}}, Empresas: []int64{s.op.Empresa},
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
	_, err := sanearUsuarios(ctx, s.d, s.op.Empresa, s.op.Salida)
	return err
}

// correoDemo: «<rol>NN.e<empresa>@iris.argos-demo.invalid».
var correoDemo = regexp.MustCompile(`^([a-z]+)[0-9]{2,}\.e[0-9]+@` + regexp.QuoteMeta(DominioCorreo) + `$`)

// asignacionDemo es un rol asignado a un usuario de demo, con sus permisos.
type asignacionDemo struct {
	Rol         string
	ZonaID      *int64
	CuadrillaID *int64
	Permisos    []string
}

// sanearUsuarios deja a cada usuario de demo de la empresa con su rol de demo y sin ningún rol con un
// permiso prohibido (empresas.todas, sensibles, administración: nucleo.PermitidoEnDemo). Corre en cada
// `iris demo --empresa N`, también con --reiniciar: arregla las instalaciones sembradas antes de los
// roles de demo (sus usuarios tenían el rol base, admin incluido). Por los casos de uso de identidad
// (usuarios.asignar_rol y usuarios.quitar_rol): auditado y con usuario.rol_asignado y
// usuario.rol_quitado. También les quita cualquier empresa distinta de la demo
// (usuarios.quitar_empresa, usuario.empresa_quitada). Devuelve cuántos roles quitó.
func sanearUsuarios(ctx context.Context, d Dependencias, empresa int64, salida io.Writer) (int, error) {
	if d.Identidad == nil {
		return 0, errors.New("demo: falta el módulo de identidad")
	}
	cx := nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), d.Pool)
	rows, err := d.Pool.Query(ctx, `SELECT u.id, lower(u.correo) FROM demo.registro r JOIN nucleo.usuarios u ON u.id = r.entidad_id
		WHERE r.entidad = 'usuario' AND r.empresa_id = $1 ORDER BY u.id`, empresa)
	if err != nil {
		return 0, err
	}
	type usuario struct {
		ID     int64
		Correo string
	}
	usuarios, err := pgx.CollectRows(rows, pgx.RowToStructByPos[usuario])
	if err != nil {
		return 0, err
	}
	quitados, empresasQuitadas := 0, 0
	for _, u := range usuarios {
		asignados, err := asignacionesDe(ctx, d.Pool, u.ID)
		if err != nil {
			return quitados, err
		}
		// Primero su rol de demo (si le falta), luego se quita lo prohibido: nunca queda sin rol.
		if m := correoDemo.FindStringSubmatch(u.Correo); m != nil && slices.Contains(nucleo.RolesConDemo, m[1]) {
			rol := nucleo.RolDemo(m[1])
			if !slices.ContainsFunc(asignados, func(a asignacionDemo) bool { return a.Rol == rol && a.ZonaID == nil && a.CuadrillaID == nil }) {
				if _, err := d.Identidad.AsignarRolUsuario.Ejecutar(cx, identidad.EntradaRolUsuario{UsuarioID: u.ID,
					AsignacionRol: identidad.AsignacionRol{Rol: rol}}); err != nil {
					return quitados, fmt.Errorf("asignar %s a %s: %w", rol, u.Correo, err)
				}
			}
		}
		for _, a := range asignados {
			if !slices.ContainsFunc(a.Permisos, func(p string) bool { return !nucleo.PermitidoEnDemo(nucleo.Permiso(p)) }) {
				continue
			}
			if _, err := d.Identidad.QuitarRolUsuario.Ejecutar(cx, identidad.EntradaRolUsuario{UsuarioID: u.ID,
				AsignacionRol: identidad.AsignacionRol{Rol: a.Rol, ZonaID: a.ZonaID, CuadrillaID: a.CuadrillaID}}); err != nil {
				return quitados, fmt.Errorf("quitar %s a %s: %w", a.Rol, u.Correo, err)
			}
			quitados++
		}
		// Ninguna empresa distinta de la demo (un usuario de demo con acceso a una empresa real la
		// vería con datos reales): usuarios.quitar_empresa, auditado y con usuario.empresa_quitada.
		otras, err := empresasAjenas(ctx, d.Pool, u.ID, empresa)
		if err != nil {
			return quitados, err
		}
		for _, otra := range otras {
			if _, err := d.Identidad.QuitarEmpresaUsuario.Ejecutar(cx, identidad.EntradaEmpresaUsuario{UsuarioID: u.ID, EmpresaID: otra}); err != nil {
				return quitados, fmt.Errorf("quitar la empresa %d a %s: %w", otra, u.Correo, err)
			}
			empresasQuitadas++
		}
	}
	if quitados > 0 && salida != nil {
		_, _ = fmt.Fprintf(salida, "Usuarios de demo de la empresa %d: %d roles con permisos que el demo no admite quitados (quedan con su rol de demo).\n", empresa, quitados)
	}
	if empresasQuitadas > 0 && salida != nil {
		_, _ = fmt.Fprintf(salida, "Usuarios de demo de la empresa %d: %d accesos a otras empresas quitados (solo quedan en la empresa demo).\n", empresa, empresasQuitadas)
	}
	return quitados, nil
}

// empresasAjenas: las empresas del usuario distintas de la demo.
func empresasAjenas(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, usuario, empresa int64) ([]int64, error) {
	rows, err := db.Query(ctx, `SELECT empresa_id FROM nucleo.usuarios_empresas WHERE usuario_id = $1 AND empresa_id <> $2 ORDER BY empresa_id`, usuario, empresa)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[int64])
}

// asignacionesDe: los roles del usuario con sus permisos.
func asignacionesDe(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, usuario int64) ([]asignacionDemo, error) {
	rows, err := db.Query(ctx, `SELECT ro.codigo, ur.zona_id, ur.cuadrilla_id,
			coalesce(array_agg(rp.permiso ORDER BY rp.permiso) FILTER (WHERE rp.permiso IS NOT NULL), '{}')::text[]
		FROM nucleo.usuarios_roles ur JOIN nucleo.roles ro ON ro.id = ur.rol_id
		LEFT JOIN nucleo.roles_permisos rp ON rp.rol_id = ro.id
		WHERE ur.usuario_id = $1 GROUP BY ro.codigo, ur.zona_id, ur.cuadrilla_id ORDER BY ro.codigo`, usuario)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[asignacionDemo])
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
