package demo

import (
	"errors"
	"fmt"
	"net/mail"
	"strings"
)

// Datos ficticios del demo (acordados con Argos, argos-isp#491): Iris los reconoce y, con
// IRIS_DEMO=1, se niega a enviarles nada aunque otra salida quedara abierta. Iris genera los suyos
// en los mismos rangos.

// ErrDestinoFicticio: el destino es un dato ficticio del demo.
var ErrDestinoFicticio = errors.New("modo demo: destino ficticio, nunca se contacta")

// bloquesFiccion son los bloques de Ofcom reservados para ficción (Reino Unido, +44), como
// prefijo E.164 sin el «+» y su largo total: 07700 900000–900999 (móvil), 020 7946 0000–0999
// (Londres) y los geográficos y no geográficos para dramas.
var bloquesFiccion = []string{
	"447700900",                                                                  // móvil
	"442079460",                                                                  // Londres
	"441134960", "441144960", "441154960", "441164960", "441174960", "441184960", // Leeds, Sheffield, Nottingham, Leicester, Bristol, Reading
	"441214960", "441314960", "441414960", "441514960", "441614960", "441914980", // Birmingham, Edimburgo, Glasgow, Liverpool, Mánchester, Tyneside
	"442890180", "442920180", "441632960", // Belfast, Cardiff, sin área
	"448081570", "449098790", "443069990", // gratuito, tarificación adicional, 03
}

// TelefonoFicticio dice si el número (E.164 o con separadores) está en un bloque de ficción. Los
// bloques son de 1000 números: el prefijo más tres dígitos.
func TelefonoFicticio(numero string) bool {
	d := soloDigitos(numero)
	if strings.HasPrefix(d, "00") {
		d = d[2:]
	}
	for _, b := range bloquesFiccion {
		if strings.HasPrefix(d, b) && len(d) == len(b)+3 {
			return true
		}
	}
	return false
}

// CorreoFicticio dice si el correo es de un dominio que nunca recibe correo: .invalid, .test,
// .example y los example.com/.net/.org (RFC 2606); el demo de Argos usa @argos-demo.invalid.
func CorreoFicticio(correo string) bool {
	if a, err := mail.ParseAddress(correo); err == nil {
		correo = a.Address
	}
	i := strings.LastIndexByte(correo, '@')
	if i < 0 {
		return false
	}
	dominio := strings.TrimSuffix(strings.ToLower(correo[i+1:]), ".")
	for _, tld := range []string{".invalid", ".test", ".example", ".localhost"} {
		if strings.HasSuffix(dominio, tld) {
			return true
		}
	}
	for _, d := range []string{"example.com", "example.net", "example.org"} {
		if dominio == d || strings.HasSuffix(dominio, "."+d) {
			return true
		}
	}
	return false
}

// NITFicticio: NIT del demo, con cuerpo que empieza en 99 (sin guion ni dígito verificador).
func NITFicticio(nit string) bool {
	return strings.HasPrefix(soloDigitos(strings.SplitN(nit, "-", 2)[0]), "99")
}

// CUIFicticio: CUI (DPI) del municipio 99 (13 dígitos; los dos últimos son el municipio).
func CUIFicticio(cui string) bool {
	d := soloDigitos(cui)
	return len(d) == 13 && strings.HasSuffix(d, "99")
}

// DestinoFicticio dice si el destino (teléfono o correo) es ficticio.
func DestinoFicticio(destino string) bool {
	if strings.Contains(destino, "@") {
		return CorreoFicticio(destino)
	}
	return TelefonoFicticio(destino)
}

// BloquearDestino: con IRIS_DEMO=1, ErrDestinoFicticio si el destino es ficticio y, si no, el
// apagado general (Bloquear). Sin la bandera, nil.
func BloquearDestino(salida, destino string) error {
	if !Activo() {
		return nil
	}
	if DestinoFicticio(destino) {
		return fmt.Errorf("%w (%s)", ErrDestinoFicticio, salida)
	}
	return Bloquear(salida)
}

func soloDigitos(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}
