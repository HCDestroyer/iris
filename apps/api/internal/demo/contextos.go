package demo

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// Reloj de la siembra: los módulos lo leen en cada caso de uso, y el demo lo mueve a la hora de
// cada paso de la historia (un ticket de hace 4 meses se crea con la hora de hace 4 meses).
type Reloj struct{ t time.Time }

// Ahora es la hora que ven los casos de uso.
func (r *Reloj) Ahora() time.Time { return r.t }

func (r *Reloj) fijar(t time.Time) { r.t = t.UTC() }

// rngDe da un generador propio para cada clave: lo generado para una clave no depende de lo que
// ya existía (un corte a la mitad se retoma igual).
func (s *Sembrador) rngDe(clave string) *rand.Rand {
	h := fnv.New64a()
	_, _ = h.Write([]byte(clave))
	return rand.New(rand.NewPCG(uint64(s.op.Semilla), h.Sum64())) //nolint:gosec // G404 y G115: determinista a propósito
}

// todosLosPermisos: los usuarios de demo actúan con todos los permisos (alcance global); la
// auditoría registra a la persona y su rol se ve en el panel.
func todosLosPermisos() contexto.Permisos {
	mapa := map[string][]contexto.Alcance{}
	for _, p := range nucleo.Catalogo {
		mapa[string(p.Codigo)] = []contexto.Alcance{{}}
	}
	return contexto.NuevosPermisos(mapa)
}

// comoUsuario: el usuario de demo actúa en el panel sobre la empresa dada.
func (s *Sembrador) comoUsuario(u UsuarioDemo, empresa int64, canal contexto.Canal) context.Context {
	ctx := contexto.ConActor(context.Background(), contexto.Actor{Tipo: contexto.ActorUsuario, ID: u.ID, Nombre: u.Nombre}, s.permisos)
	ctx = contexto.ConCanal(ctx, canal)
	ctx = contexto.ConEmpresas(ctx, contexto.Empresas{Estado: contexto.EmpresaActiva, Activa: empresa, Disponibles: []int64{s.op.Empresa}})
	return historia(nucleo.ConBD(ctx, s.d.Pool))
}

// comoCliente: el cliente de Argos en el portal de soporte.
func (s *Sembrador) comoCliente(c Cliente) context.Context {
	ctx := contexto.ComoCliente(context.Background(), contexto.Actor{
		Tipo: contexto.ActorCliente, ClienteID: c.ID, EmpresaID: c.EmpresaID, Nombre: c.Nombre,
	})
	return historia(nucleo.ConBD(ctx, s.d.Pool))
}

// comoSistema: actor sistema por el canal dado (correo, Argos, Horus, crons), en la empresa.
func (s *Sembrador) comoSistema(empresa int64) context.Context {
	ctx := contexto.Sistema(context.Background(), contexto.CanalConsola)
	ctx = contexto.ConEmpresas(ctx, contexto.Empresas{Estado: contexto.EmpresaActiva, Activa: empresa, Disponibles: []int64{s.op.Empresa}})
	return historia(nucleo.ConBD(ctx, s.d.Pool))
}

// campos describe los errores por campo de un problema (para que un fallo de la siembra se entienda).
func campos(err error) string {
	var p *nucleo.Problema
	if !errors.As(err, &p) || len(p.Errors) == 0 {
		return ""
	}
	var b strings.Builder
	for _, e := range p.Errors {
		fmt.Fprintf(&b, " [%s: %s]", e.Field, e.Message)
	}
	return b.String()
}

// contextoSistema: actor sistema, canal consola, con la base.
func (s *Sembrador) contextoSistema(ctx context.Context) context.Context {
	return nucleo.ConBD(contexto.Sistema(ctx, contexto.CanalConsola), s.d.Pool)
}

// historia marca el contexto como parte de la siembra (demo.ConHistoria: lo que emita no sale como
// webhook a Argos en una empresa demo) y le da un RequestID «demo-historia:…» para leer la
// auditoría. El filtro depende de la marca del contexto, no del prefijo.
func historia(ctx context.Context) context.Context {
	return modo.ConHistoria(contexto.ConRequestID(ctx, modo.PrefijoHistoria+contexto.NuevoRequestID()))
}
