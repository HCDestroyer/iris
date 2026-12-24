package mensajeria

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// errorConsultor: la base no responde (marca ilegible).
type errorConsultor struct{}

func (errorConsultor) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return nil, errors.New("sin base")
}

// graphContador es una Graph API falsa que cuenta cada petición por número (phone_number_id).
type graphContador struct {
	mu       sync.Mutex
	porCanal map[string]int
	srv      *httptest.Server
}

func nuevoGraphContador(t *testing.T) *graphContador {
	g := &graphContador{porCanal: map[string]int{}}
	g.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		partes := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		g.mu.Lock()
		g.porCanal[partes[0]]++
		g.mu.Unlock()
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/settings"):
			_, _ = fmt.Fprint(w, `{"calling":{"status":"ENABLED","call_icon_visibility":"DEFAULT","callback_permission_status":"ENABLED"}}`)
		case r.Method == http.MethodGet:
			_, _ = fmt.Fprintf(w, `{"id":%q,"display_phone_number":"+502 2200 0000","verified_name":"Real","quality_rating":"GREEN"}`, partes[0])
		default:
			_, _ = fmt.Fprint(w, `{"success":true}`)
		}
	}))
	t.Cleanup(g.srv.Close)
	return g
}

func (g *graphContador) de(pnid string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.porCanal[pnid]
}

// canalPrueba registra un número de WhatsApp de la empresa con credenciales cifradas.
func canalPrueba(t *testing.T, m *Modulo, empresa int64) (int64, string) {
	t.Helper()
	ctx := context.Background()
	q := mensajeriabd.New(pruebas.Pool(t))
	id, err := q.SiguienteIDCanal(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cifradas, err := m.cifrarCredenciales(id, credenciales{Token: "token-de-meta-0123456789abcdef", AppSecret: "secreto", VerifyToken: "verify"})
	if err != nil {
		t.Fatal(err)
	}
	pnid := fmt.Sprint(time.Now().UnixNano()%1e12 + id)
	ahora := time.Now()
	if _, err := q.InsertarCanal(ctx, mensajeriabd.InsertarCanalParams{ID: id, EmpresaID: &empresa, Tipo: TipoWhatsAppCloud, Canal: CanalWhatsApp,
		Nombre: "Soporte " + pnid, Numero: "+5022" + pnid[len(pnid)-7:], PhoneNumberID: pnid, CredencialesCifradas: cifradas, Plantillas: []byte("{}"), Usos: []string{"soporte"},
		GuardadoEn: &ahora}); err != nil {
		t.Fatal(err)
	}
	return id, pnid
}

// docs/runbooks/demo.md §1.2: en los números de una empresa demo, aceptar, rechazar o colgar una
// llamada, comprobar o escribir los ajustes de llamadas y «Probar» el número no llaman a la Graph
// API (cero peticiones); en la empresa real las mismas acciones sí llegan a Meta.
func TestDemoGraphLlamadasSinMeta(t *testing.T) {
	empresasDemo(t)
	pool := pruebas.Pool(t)
	clave := make([]byte, 32)
	_, _ = rand.Read(clave)
	cif, err := nucleo.NuevoCifrador(base64.StdEncoding.EncodeToString(clave))
	if err != nil {
		t.Fatal(err)
	}
	g := nuevoGraphContador(t)
	m := Nuevo(Config{Cifrador: cif, MetaURL: g.srv.URL, HTTPMeta: g.srv.Client(), Version: "prueba"})
	ctx := nucleo.ConBD(context.Background(), pool)
	var usuario int64
	if err := pool.QueryRow(ctx, `INSERT INTO nucleo.usuarios (nombre, correo) VALUES ('Admin demo', $1) RETURNING id`, pruebas.Correo("demo-graph")).Scan(&usuario); err != nil {
		t.Fatal(err)
	}

	acciones := func(empresa int64) (string, AjustesMetaLlamadas, PruebaCanal, error) {
		t.Helper()
		id, pnid := canalPrueba(t, m, empresa)
		cg, err := m.canalGraphDe(ctx, pool, id)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range []string{MetaAceptar, MetaRechazar, MetaTerminar} {
			if err := m.graph().Accion(ctx, cg, "wacid.prueba", a, "", false); err != nil {
				t.Fatalf("empresa %d, %s: %v", empresa, a, err)
			}
		}
		ajustes, err := m.graph().Ajustes(ctx, cg)
		if err != nil {
			t.Fatalf("empresa %d, comprobar: %v", empresa, err)
		}
		if err := m.graph().FijarAjustes(ctx, cg, AjustesMetaLlamadas{Habilitadas: true, IconoVisible: true}); err != nil {
			t.Fatalf("empresa %d, escribir ajustes: %v", empresa, err)
		}
		prueba, errProbar := m.ProbarCanal.Ejecutar(pruebas.ContextoUsuarioEnEmpresa(pool, usuario, empresa, nucleo.PermMensajeriaConfigurar), EntradaProbarCanal{ID: id})
		return pnid, ajustes, prueba, errProbar
	}

	// Empresa demo (602): nada llega a Meta; el flujo de llamadas sigue con la respuesta simulada y
	// «Probar» responde 422 empresa_demo.
	pnid, ajustes, _, err := acciones(602)
	var p *nucleo.Problema
	if !errors.As(err, &p) || p.Codigo() != "empresa_demo" {
		t.Fatalf("«Probar» un número de la empresa demo: 422 empresa_demo, vino %v", err)
	}
	if ajustes != AjustesDemo {
		t.Fatalf("comprobar en la empresa demo responde lo simulado: %+v", ajustes)
	}
	if n := g.de(pnid); n != 0 {
		t.Fatalf("la Graph API recibió %d peticiones de un número de la empresa demo", n)
	}

	// Empresa real (601): las mismas acciones llegan a Meta (3 acciones; comprobar, que lee los ajustes y
	// los límites del número; escribir los ajustes y probar).
	pnid, ajustes, prueba, err := acciones(601)
	if err != nil {
		t.Fatalf("«Probar» en la empresa real: %v", err)
	}
	if prueba.Estado != PruebaConectado && prueba.Estado != "numero_no_coincide" {
		t.Fatalf("«Probar» en la empresa real consultó a Meta: %+v", prueba)
	}
	if !ajustes.Habilitadas {
		t.Fatalf("comprobar en la empresa real lee a Meta: %+v", ajustes)
	}
	if n := g.de(pnid); n < 6 {
		t.Fatalf("la Graph API debía recibir al menos 6 peticiones del número de la empresa real, recibió %d", n)
	}
}

// Una llamada en un número prestado: la empresa de la llamada también decide (cortarGraph).
func TestDemoGraphNumeroPrestado(t *testing.T) {
	empresasDemo(t)
	pool := pruebas.Pool(t)
	ctx := nucleo.ConBD(context.Background(), pool)
	cg := CanalGraph{PhoneNumberID: "1"}
	cortarGraph(ctx, pool, &cg, p64(601))
	if cg.corta || cg.ilegible {
		t.Fatalf("número de la empresa real: %+v", cg)
	}
	cortarGraph(ctx, pool, &cg, p64(602))
	if !cg.corta {
		t.Fatal("la llamada de la empresa demo en un número de la real tampoco llama a Meta")
	}
	var ilegible CanalGraph
	demo.Invalidar()
	cortarGraph(context.Background(), errorConsultor{}, &ilegible, p64(601))
	if !ilegible.ilegible {
		t.Fatal("con la marca ilegible no se llama a Meta")
	}
	var em *ErrMetaLlamada
	if err := (graphCortado{}).Accion(ctx, ilegible, "x", MetaTerminar, "", false); !errors.As(err, &em) || !em.SinRespuesta {
		t.Fatalf("con la marca ilegible la acción se reintenta (sin respuesta), vino %v", err)
	}
}
