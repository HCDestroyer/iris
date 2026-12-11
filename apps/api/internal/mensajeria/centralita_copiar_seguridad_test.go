package mensajeria_test

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// bancoCopia: la centralita de la empresa 1 conectada y una persona que opera en las empresas 1, 2 y 3.
func bancoCopia(t *testing.T, ajustes ...func(*mensajeria.Config)) (*bancoCentralita, persona) {
	t.Helper()
	x := nuevoBancoCentralita(t, ajustes...)
	x.sql(`INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (3, 'Empresa 3', 'argos') ON CONFLICT DO NOTHING`)
	dos := x.persona([]int64{1, 2, 3}, rolPropio(x.bandeja, "centralita.configurar", "centralita.asignar_extension"))
	dos.empresa = 2
	return x, dos
}

// Después de copiar, cambiar el destino de la copia sin escribir la clave no la manda a otro servidor.
func TestCentralitaCopiarNoPermiteLlevarLaClaveAOtroServidor(t *testing.T) {
	x, dos := bancoCopia(t)
	x.conectar()
	r := x.api(dos, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{})
	x.exigir(r, http.StatusCreated)
	nueva, version := int64(r.cuerpo["id"].(float64)), r.cuerpo["version"].(float64)
	antes := x.fotoCentralita(2)
	for nombre, cambio := range map[string]map[string]any{
		"host":    {"host": "127.0.0.2", "puerto": x.ami.Puerto(), "usuario": "iris_lectura"},
		"puerto":  {"host": "127.0.0.1", "puerto": 5039, "usuario": "iris_lectura"},
		"usuario": {"host": "127.0.0.1", "puerto": x.ami.Puerto(), "usuario": "otro_usuario"},
	} {
		cuerpo := map[string]any{"version": version, "nombre": "Copia", "huellaTls": x.ami.Huella()}
		for k, v := range cambio {
			cuerpo[k] = v
		}
		x.exigirProblema(x.api(dos, http.MethodPost, fmt.Sprintf("/centralitas/%d/actualizar", nueva), cuerpo), http.StatusUnprocessableEntity, "clave_requerida")
		if despues := x.fotoCentralita(2); despues != antes {
			t.Fatalf("cambiar %s sin la clave modificó la fila", nombre)
		}
	}
}

func TestCentralitaCopiarEsIdempotente(t *testing.T) {
	x, dos := bancoCopia(t)
	x.conectar()
	r1 := x.apiClave(dos, http.MethodPost, "/centralitas/copiar-desde/1", "copia-clave-1", map[string]any{})
	x.exigir(r1, http.StatusCreated)
	r2 := x.apiClave(dos, http.MethodPost, "/centralitas/copiar-desde/1", "copia-clave-1", map[string]any{})
	x.exigir(r2, http.StatusCreated)
	if fmt.Sprint(r1.cuerpo) != fmt.Sprint(r2.cuerpo) {
		t.Fatalf("la repetición cambió la respuesta:\n%v\n%v", r1.cuerpo, r2.cuerpo)
	}
	if n := x.centralitasDe(2); n != 1 {
		t.Fatalf("la repetición creó %d centralitas", n)
	}
	// Otra clave sobre lo ya creado: 409, sin segunda copia.
	x.exigirProblema(x.apiClave(dos, http.MethodPost, "/centralitas/copiar-desde/1", "copia-clave-2", map[string]any{}), http.StatusConflict, "centralita_existente")
	if n := x.centralitasDe(2); n != 1 {
		t.Fatalf("hay %d centralitas", n)
	}
}

// Un token sin el permiso, o de una persona que no opera en el origen, no copia ni ve opciones; una
// empresa activa en que no opera, tampoco.
func TestCentralitaCopiarTokensYEmpresaActiva(t *testing.T) {
	x, _ := bancoCopia(t)
	x.conectar()
	permisos := []string{"centralita.configurar", "centralita.asignar_extension"}

	// Token limitado a asignar extensiones (sin centralita.configurar) de una persona que opera en 1 y 2.
	p := x.entorno.persona([]int64{1, 2}, rolPropio(x.bandeja, permisos...))
	tk, err := identChat.CrearToken.Ejecutar(pruebas.ContextoUsuario(x.bd, p.id, nucleo.PermTokensCrear),
		identidad.EntradaCrearToken{Nombre: "limitado", Permisos: []nucleo.Permiso{"centralita.asignar_extension"}})
	if err != nil {
		t.Fatal(err)
	}
	limitado := persona{id: p.id, token: tk.Valor, empresa: 2}
	x.exigir(x.api(limitado, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusForbidden)
	x.exigir(x.api(limitado, http.MethodGet, "/centralitas/copiables", nil), http.StatusForbidden)

	// Token completo de una persona que solo opera en la 2: no es de la empresa de origen.
	solo := x.entorno.persona([]int64{2}, rolPropio(x.bandeja, permisos...))
	solo.empresa = 2
	x.exigir(x.api(solo, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusForbidden)
	r := x.api(solo, http.MethodGet, "/centralitas/copiables", nil)
	x.exigir(r, http.StatusOK)
	if d, _ := r.cuerpo["data"].([]any); len(d) != 0 {
		t.Fatalf("el token ve empresas que no opera: %v", r.cuerpo)
	}

	// X-Iris-Empresa de una empresa donde no opera.
	fuera := x.entorno.persona([]int64{2}, rolPropio(x.bandeja, permisos...))
	fuera.empresa = 3
	x.exigirProblema(x.api(fuera, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}), http.StatusForbidden, "empresa_no_permitida")
	x.exigirProblema(x.api(fuera, http.MethodGet, "/centralitas/copiables", nil), http.StatusForbidden, "empresa_no_permitida")
	if n := x.centralitasDe(2) + x.centralitasDe(3); n != 0 {
		t.Fatalf("un intento rechazado creó %d centralitas", n)
	}
}

// Varias copias a la vez al mismo destino: una crea, las demás reciben 409 (nunca 500).
func TestCentralitaCopiarSimultaneasAlMismoDestino(t *testing.T) {
	x, dos := bancoCopia(t)
	x.conectar()
	const n = 4
	res := make([]respuesta, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res[i] = x.apiClave(dos, http.MethodPost, "/centralitas/copiar-desde/1", fmt.Sprintf("simultanea-%d", i), map[string]any{})
		}()
	}
	wg.Wait()
	creadas, conflictos := 0, 0
	for _, r := range res {
		switch {
		case r.status == http.StatusCreated:
			creadas++
		case r.status == http.StatusConflict && tipoDe(r) == "centralita_existente":
			conflictos++
		default:
			t.Fatalf("respuesta inesperada: %d %v", r.status, r.cuerpo)
		}
	}
	if creadas != 1 || conflictos != n-1 || x.centralitasDe(2) != 1 {
		t.Fatalf("creadas %d, conflictos %d, en la base %d", creadas, conflictos, x.centralitasDe(2))
	}
}

// Un origen que hoy no cumple las reglas no se copia.
func TestCentralitaCopiarOrigenIncompletoOHoyNoPermitido(t *testing.T) {
	x, dos := bancoCopia(t)
	x.conectar()
	copiar := func() respuesta { return x.api(dos, http.MethodPost, "/centralitas/copiar-desde/1", map[string]any{}) }
	restaurar := func() {
		x.sql(`UPDATE mensajeria.centralitas SET host = '127.0.0.1', puerto = $1, secreto_cifrado = '\x0102', huella_tls = $2 WHERE empresa_id = 1`, x.ami.Puerto(), x.ami.Huella())
	}

	x.sql(`UPDATE mensajeria.centralitas SET activa = false, estado = 'desactivada' WHERE empresa_id = 1`)
	x.sql(`UPDATE mensajeria.centralitas SET secreto_cifrado = NULL WHERE empresa_id = 1`)
	x.exigirProblema(copiar(), http.StatusUnprocessableEntity, "origen_incompleto")
	restaurar()
	x.sql(`UPDATE mensajeria.centralitas SET huella_tls = NULL WHERE empresa_id = 1`)
	x.exigirProblema(copiar(), http.StatusUnprocessableEntity, "origen_incompleto")
	restaurar()
	x.sql(`UPDATE mensajeria.centralitas SET host = '169.254.169.254' WHERE empresa_id = 1`)
	x.exigirProblema(copiar(), http.StatusUnprocessableEntity, "url_no_permitida")
	restaurar()
	x.sql(`UPDATE mensajeria.centralitas SET puerto = 5038 WHERE empresa_id = 1`)
	x.exigirProblema(copiar(), http.StatusUnprocessableEntity, "puerto_no_permitido")
	if n := x.centralitasDe(2); n != 0 {
		t.Fatalf("los rechazos crearon %d centralitas", n)
	}
}
