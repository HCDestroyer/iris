package mensajeria_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/identidad"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Revisión 2 de la PR #430 (punto 5): un aviso en cola de una empresa retirada no sale ni queda
// entregado (ni aviso.entregado falso para Argos): se pospone sin gastar intentos. La empresa real
// (la 611) envía normal. Al reactivarse la retirada (la 612), su aviso sale. Empresas propias: las 1 y
// 2 de las demás pruebas del paquete pueden tener números de avisos apagados.
func TestAvisoDeEmpresaRetiradaSePospone(t *testing.T) {
	e := nuevoEntorno(t, nil)
	const real, retirada = int64(611), int64(612)
	if _, err := e.bd.Exec(e.ctx, `INSERT INTO nucleo.empresas (id, nombre, origen) VALUES (611, 'Real', 'argos'), (612, 'Retirada', 'argos') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	integ, err := identidad.Nuevo(identidad.Config{}).PrepararIntegracion(e.ctx, identidad.EntradaPrepararIntegracion{Sistema: "argosisp",
		Empresas: []int64{real, retirada}, Correo: pruebas.Correo("argos-retirada")})
	if err != nil {
		t.Fatal(err)
	}
	token := integ.Token.Valor
	retirar := func(si bool) {
		t.Helper()
		if _, err := e.bd.Exec(e.ctx, `UPDATE nucleo.empresas SET activa = $2, retirada_en = CASE WHEN $2 THEN NULL ELSE now() END,
			retirada_motivo = CASE WHEN $2 THEN NULL ELSE 'inactiva_en_argos' END WHERE id = $1`, retirada, !si); err != nil {
			t.Fatal(err)
		}
		demo.Invalidar()
	}
	t.Cleanup(func() { retirar(false) })

	avisos := map[int64]string{}
	for _, empresa := range []int64{real, retirada} {
		c := e.cliente(empresa, fmt.Sprintf("5512-3%03d", empresa))
		cuando := e.reloj.Add(-time.Hour)
		e.exigir(e.pedir(http.MethodPost, "/api/v1/mensajeria/consentimientos", token,
			fmt.Sprintf("argos:consentimiento:%d:%d:whatsapp:%s:acepta", empresa, c, cuando.Format(time.RFC3339)),
			map[string]any{"empresa_id": empresa, "cliente_id": c, "canal": "whatsapp", "estado": "acepta", "origen": "argos_panel", "ocurrido_en": cuando}),
			http.StatusCreated)
		cuerpo := avisoPorVencer(c, "2026-11-10")
		cuerpo["empresa_id"] = empresa
		r := e.pedir(http.MethodPost, "/api/v1/mensajeria/avisos", token, fmt.Sprintf("argos:aviso:retirada:%d:%d", empresa, c), cuerpo)
		e.exigir(r, http.StatusAccepted, "estado", "en_cola")
		avisos[empresa] = r.cuerpo["aviso_id"].(string)
	}
	retirar(true)

	// La real envía normal.
	if espera := e.enviar(avisos[real]); espera != 0 {
		t.Fatalf("la empresa real no espera: %v", espera)
	}
	if n := e.contar(`SELECT count(*) FROM mensajeria.avisos WHERE id = $1 AND estado = 'entregado'`, avisos[real]); n != 1 {
		t.Fatal("el aviso de la empresa real se entrega")
	}
	// La retirada: se pospone, sigue en cola, sin id «demo:…» ni aviso.entregado.
	for range 3 {
		if espera := e.enviar(avisos[retirada]); espera != demo.EsperaRetirada {
			t.Fatalf("el aviso de la empresa retirada se pospone %v, esperaba %v", espera, demo.EsperaRetirada)
		}
	}
	if n := e.contar(`SELECT count(*) FROM mensajeria.avisos WHERE id = $1 AND estado = 'en_cola' AND enviado_en IS NULL AND proveedor_id IS NULL AND entregado_en IS NULL`, avisos[retirada]); n != 1 {
		t.Fatal("el aviso de la empresa retirada sigue en cola, sin enviar ni entregar")
	}
	if n := e.contar(`SELECT count(*) FROM integracion.outbox WHERE evento IN ('aviso.enviado', 'aviso.entregado') AND payload->>'aviso_id' = $1`, avisos[retirada]); n != 0 {
		t.Fatalf("ningún aviso.enviado ni aviso.entregado de la empresa retirada: %d", n)
	}
	e.publicar()
	if len(e.receptor.de("aviso.entregado", "aviso_id", avisos[retirada])) != 0 {
		t.Fatal("a Argos no llega un aviso.entregado falso")
	}

	// Al reactivarse, sale.
	retirar(false)
	if espera := e.enviar(avisos[retirada]); espera != 0 {
		t.Fatalf("reactivada, el aviso sale: espera %v", espera)
	}
	if n := e.contar(`SELECT count(*) FROM mensajeria.avisos WHERE id = $1 AND estado = 'entregado'`, avisos[retirada]); n != 1 {
		t.Fatal("reactivada, el aviso se entrega")
	}
}
