package argos_test

import (
	"slices"
	"testing"

	"github.com/HCDestroyer/iris/apps/api/internal/integracion/argos"
	"github.com/HCDestroyer/iris/apps/api/internal/integracion/conector"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/pruebas"
)

// Iris (con B36, §13.4; desde la 0.19.0, también la firma v2: firma_v2_test.go) frente a los Argos
// reales: el que solo acepta la 0.15.0 se queda en la 0.15.0 (B36 apagado) y el que acepta hasta la
// 0.18.0, en la 0.18.0 (B36 encendido).
func TestVersionesContratoEnOrden(t *testing.T) {
	if argos.VersionesContrato[0] != argos.ContratoIris {
		t.Fatalf("ContratoIris %s, primera conocida %s", argos.ContratoIris, argos.VersionesContrato[0])
	}
	for i := 1; i < len(argos.VersionesContrato); i++ {
		v := argos.VersionesContrato[i]
		if conector.VersionAlMenos(&v, argos.VersionesContrato[i-1]) {
			t.Fatalf("VersionesContrato fuera de orden en %s", v)
		}
	}
	if !slices.Contains(argos.VersionesContrato, argos.ContratoCambioTipo) {
		t.Fatal("la 0.15.1 no está entre las versiones que Iris habla")
	}
}

func TestArgos145SoloAcepta0150(t *testing.T) {
	for _, c := range []struct {
		nombre     string
		sinEstado  bool
		rechazados []string
	}{
		// GET …/estado dice 0.15.0: Iris baja directo a la mayor que conoce que no pasa de esa.
		{"con estado", false, []string{"0.20.1"}},
		// Sin el contrato en GET …/estado: baja una por una hasta la que Argos acepta.
		{"versión por versión", true, []string{"0.20.1", "0.20.0", "0.19.0", "0.18.0", "0.17.0", "0.16.2", "0.16.1", "0.16.0", "0.15.1"}},
	} {
		t.Run(c.nombre, func(t *testing.T) {
			e := nuevoEntorno(t)
			e.argos.con(func() { e.argos.version = "1.45.0" })
			_, id, _ := e.conectado()
			ctx := pruebas.ContextoSistema(e.pool)
			e.argos.con(func() {
				e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.15.0", "0.15.0", true
				e.argos.estadoSinContrato = c.sinEstado
				e.argos.rechazados = nil
			})
			r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
			if err != nil || r.Estado != argos.VersionOK || r.ContratoInformado == nil || *r.ContratoInformado != "0.15.0" {
				t.Fatalf("informar a Argos 1.45: %+v %v", r, err)
			}
			var rechazados, informados []string
			e.argos.con(func() {
				rechazados, informados = append(rechazados, e.argos.rechazados...), append(informados, e.argos.informados...)
			})
			if !slices.Equal(rechazados, c.rechazados) || informados[len(informados)-1] != "0.15.0" {
				t.Fatalf("rechazados %v, informados %v", rechazados, informados)
			}
			acordado := conector.ContratoAcordado(r.ContratoRemoto, r.ContratoInformado)
			if argos.SoportaCambioTipo(acordado) {
				t.Fatalf("B36 encendido con %v", acordado)
			}
			disponible, err := argos.CambioTipoDisponible(nucleo.ConBD(ctx, e.pool), e.pool)
			if err != nil || disponible {
				t.Fatalf("CambioTipoDisponible con Argos 1.45: %v %v", disponible, err)
			}
		})
	}
}

func TestArgos146Acepta0180(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() { e.argos.version = "1.46.0" })
	_, id, _ := e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)
	e.argos.con(func() {
		e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.18.0", "0.18.0", true
		e.argos.rechazados = nil
	})
	r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
	if err != nil || r.Estado != argos.VersionOK || r.ContratoInformado == nil || *r.ContratoInformado != "0.18.0" ||
		r.ContratoRemoto == nil || *r.ContratoRemoto != "0.18.0" {
		t.Fatalf("informar a Argos 1.46: %+v %v", r, err)
	}
	// Iris informa primero la 0.20.1; Argos 1.46 la rechaza (422) y baja a la 0.18.0.
	var rechazados []string
	e.argos.con(func() { rechazados = append(rechazados, e.argos.rechazados...) })
	if !slices.Equal(rechazados, []string{"0.20.1"}) {
		t.Fatalf("rechazados %v", rechazados)
	}
	disponible, err := argos.CambioTipoDisponible(nucleo.ConBD(ctx, e.pool), e.pool)
	if err != nil || !disponible {
		t.Fatalf("CambioTipoDisponible con Argos 1.46: %v %v", disponible, err)
	}
}

// §3.3: Argos volvió a una versión que solo habla la 0.15.0 pero guarda la 0.20.1 que aceptó antes.
// Iris baja hasta el 409 contrato_regresivo y ahí para: no sigue bajando ni pierde lo que Argos
// guarda; el contrato acordado queda en lo que Argos habla (0.15.0) y B36 se apaga.
func TestContratoRegresivoCortaLaBajada(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() { e.argos.version = "1.50.0" })
	_, id, _ := e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)
	e.argos.con(func() { e.argos.contrato, e.argos.contratoMax, e.argos.noRetrocede = "0.20.1", "0.20.1", true })
	if r, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil || r.ContratoInformado == nil || *r.ContratoInformado != "0.20.1" {
		t.Fatalf("primer informe: %+v %v", r, err)
	}
	var antes int
	e.argos.con(func() {
		antes = len(e.argos.informados)
		e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor, e.argos.version = "0.15.0", "0.15.0", true, "1.45.0"
		e.argos.rechazados, e.argos.regresivos = nil, nil
	})
	r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	var rechazados, regresivos []string
	var despues int
	e.argos.con(func() {
		rechazados, regresivos, despues = append(rechazados, e.argos.rechazados...), append(regresivos, e.argos.regresivos...), len(e.argos.informados)
	})
	if !slices.Equal(rechazados, []string{"0.20.1"}) || !slices.Equal(regresivos, []string{"0.15.0"}) || despues != antes {
		t.Fatalf("rechazados %v, regresivos %v, informados %d → %d", rechazados, regresivos, antes, despues)
	}
	if r.ContratoInformado == nil || *r.ContratoInformado != "0.20.1" || r.ContratoRemoto == nil || *r.ContratoRemoto != "0.15.0" ||
		r.Estado != argos.VersionError {
		t.Fatalf("tras el 409: %+v", r)
	}
	if argos.SoportaCambioTipo(conector.ContratoAcordado(r.ContratoRemoto, r.ContratoInformado)) {
		t.Fatal("B36 encendido con Argos en 0.15.0")
	}
	disponible, err := argos.CambioTipoDisponible(nucleo.ConBD(ctx, e.pool), e.pool)
	if err != nil || disponible {
		t.Fatalf("CambioTipoDisponible tras el 409: %v %v", disponible, err)
	}
}

// N1: si GET …/estado ya dijo que Argos habla una versión menor, la revisión siguiente va directo a ella
// (sin el PUT 0.20.1 que Argos rechazaría); cuando Argos sube, la misma revisión informa la mayor.
func TestContratoSaltaALaVersionLeida(t *testing.T) {
	e := nuevoEntorno(t)
	e.argos.con(func() { e.argos.version = "1.45.0" })
	_, id, _ := e.conectado()
	ctx := pruebas.ContextoSistema(e.pool)
	e.argos.con(func() { e.argos.contrato, e.argos.contratoMax, e.argos.noSoportaMayor = "0.15.0", "0.15.0", true })
	if r, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil || r.ContratoInformado == nil || *r.ContratoInformado != "0.15.0" {
		t.Fatalf("primer informe: %+v %v", r, err)
	}
	e.argos.con(func() { e.argos.rechazados, e.argos.informados = nil, nil })
	if r, err := e.mod.InformarContrato.Ejecutar(ctx, id); err != nil || r.ContratoInformado == nil || *r.ContratoInformado != "0.15.0" ||
		r.Estado != argos.VersionOK {
		t.Fatalf("segundo informe: %+v %v", r, err)
	}
	var rechazados, informados []string
	e.argos.con(func() {
		rechazados, informados = append(rechazados, e.argos.rechazados...), append(informados, e.argos.informados...)
	})
	if len(rechazados) != 0 || !slices.Equal(informados, []string{"0.15.0"}) {
		t.Fatalf("con la versión leída: rechazados %v, informados %v", rechazados, informados)
	}

	// Argos sube a 1.49 (0.19.0): la misma revisión informa la 0.19.0.
	e.argos.con(func() {
		e.argos.version, e.argos.contrato, e.argos.contratoMax = "1.49.0", "0.19.0", "0.19.0"
		e.argos.rechazados, e.argos.informados = nil, nil
	})
	r, err := e.mod.InformarContrato.Ejecutar(ctx, id)
	if err != nil || r.ContratoInformado == nil || *r.ContratoInformado != "0.19.0" || r.ContratoRemoto == nil || *r.ContratoRemoto != "0.19.0" {
		t.Fatalf("tras subir Argos: %+v %v", r, err)
	}
	e.argos.con(func() {
		rechazados, informados = append([]string(nil), e.argos.rechazados...), append([]string(nil), e.argos.informados...)
	})
	if len(rechazados) != 0 || !slices.Equal(informados, []string{"0.15.0", "0.19.0"}) {
		t.Fatalf("tras subir Argos: rechazados %v, informados %v", rechazados, informados)
	}
	if disponible, err := argos.CambioTipoDisponible(nucleo.ConBD(ctx, e.pool), e.pool); err != nil || !disponible {
		t.Fatalf("CambioTipoDisponible: %v %v", disponible, err)
	}
}
