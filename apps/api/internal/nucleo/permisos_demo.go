package nucleo

import (
	"slices"
	"strings"
)

// Roles de los usuarios de demo (docs/runbooks/demo.md §3). Los usuarios que siembra `iris demo` en
// una empresa de prueba nunca llevan un rol base: llevan su variante «<rol>_demo», que la semilla crea
// y mantiene igual que los roles base (con los permisos del rol base menos los prohibidos en el demo).
// Ningún usuario de demo puede tener empresas.todas, un permiso sensible (PermisosSensibles) ni nada
// de administración de usuarios, roles, empresas, integraciones, tokens o conectores: sus contraseñas
// se imprimen en la consola de quien presenta el demo, y con esos permisos llegarían a las empresas
// reales de la instalación.

// SufijoRolDemo: «admin» → «admin_demo».
const SufijoRolDemo = "_demo"

// RolesConDemo son los roles base que tienen variante de demo (los de la plantilla de usuarios).
var RolesConDemo = []string{"admin", "supervisor", "despacho", "soporte", "tecnico", "ventas", "lectura", "caja"}

// prefijosProhibidosDemo: módulos de administración que ningún usuario de demo tiene (ni ver).
var prefijosProhibidosDemo = []string{"empresas.", "usuarios.", "roles.", "integraciones.", "tokens.", "conectores.", "accesos.", "portal_argos."}

// RolDemo da el código de la variante de demo de un rol base.
func RolDemo(base string) string { return base + SufijoRolDemo }

// PermitidoEnDemo dice si un usuario de demo puede tener el permiso. clientes.directorio no: lee clientes
// reales de los otros servidores Argos, que no son de la empresa de prueba.
func PermitidoEnDemo(p Permiso) bool {
	if p == PermEmpresasTodas || p == PermClientesDirectorio || PermisosSensibles[p] {
		return false
	}
	return !slices.ContainsFunc(prefijosProhibidosDemo, func(pre string) bool { return strings.HasPrefix(string(p), pre) })
}

// RolesDemo son las variantes de demo de RolesConDemo: los permisos del rol base que PermitidoEnDemo
// deja. La semilla (identidad.SincronizarCatalogo) los crea y mantiene como roles del sistema.
func RolesDemo() []DefRol {
	salida := make([]DefRol, 0, len(RolesConDemo))
	for _, codigo := range RolesConDemo {
		i := slices.IndexFunc(RolesBase, func(r DefRol) bool { return r.Codigo == codigo })
		if i < 0 {
			continue
		}
		base := RolesBase[i]
		permisos := slices.DeleteFunc(slices.Clone(base.PermisosDeRol()), func(p Permiso) bool { return !PermitidoEnDemo(p) })
		salida = append(salida, DefRol{Codigo: RolDemo(codigo), Nombre: base.Nombre + " (demo)",
			Descripcion: base.Descripcion + ". Solo para los usuarios de una empresa de prueba: sin administración ni permisos sensibles",
			Permisos:    permisos})
	}
	return salida
}
