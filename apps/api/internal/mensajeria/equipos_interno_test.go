package mensajeria

import (
	"strings"
	"testing"
)

// La clave Wi-Fi escrita en el chat no queda en el historial (0.9.0 §12.4); un texto sin ella no cambia.
func TestTaparClaveWifi(t *testing.T) {
	for _, c := range []struct{ entra, sale string }{
		{"la clave de mi wifi es Secreta2026!", "la clave de mi wifi es ***"},
		{"Contraseña del WiFi: casa-perez-99", "Contraseña del WiFi: ***"},
		{"mi wifi, la contraseña nueva sea 'Gatito123'", "mi wifi, la contraseña nueva sea '***"},
		{"no tengo internet desde ayer", "no tengo internet desde ayer"},
		{"la clave es corta", "la clave es corta"},
	} {
		if got := TaparClaveWifi(c.entra); got != c.sale {
			t.Errorf("TaparClaveWifi(%q) = %q, esperaba %q", c.entra, got, c.sale)
		}
	}
}

// Variables de bienvenida_servicio (§12.5): sin enlaces, sin 4 dígitos seguidos, sin saltos de línea.
func TestValidarBienvenida(t *testing.T) {
	for _, c := range []struct {
		nombre, valor string
		ok            bool
	}{
		{"nombre", "Ana Pérez", true}, {"nombre", "Paga en www.estafa.gt", false}, {"nombre", "Cuenta 12345678", false},
		{"plan", "Fibra 100", true}, {"plan", "Plan\nsegundo", false}, {"nombre", strings.Repeat("a", 61), false},
		{"codigo_cliente", "CLI-0091", true}, {"codigo_cliente", "CLI 0091", false},
	} {
		if got := validarBienvenida(c.nombre, c.valor) == ""; got != c.ok {
			t.Errorf("validarBienvenida(%s, %q) = %v, esperaba %v", c.nombre, c.valor, got, c.ok)
		}
	}
	p, _ := PlantillaPorCodigo(PlantillaBienvenidaServicio)
	if txt := p.Render(map[string]string{"nombre": "Ana", "plan": "Fibra", "precio_mensual": "250.00", "moneda": "GTQ", "codigo_cliente": "C-1",
		"cuentas": "BI monetaria 1 a nombre de ISP"}); !strings.Contains(txt, "BI monetaria") || strings.Contains(txt, "{{") {
		t.Fatalf("render: %s", txt)
	}
	if _, ok := PlantillaPorCodigo(PlantillaBienvenidaSinCuentas); !ok {
		t.Fatal("falta la variante sin cuentas")
	}
	for _, c := range CodigosPlantillas() {
		if c == PlantillaBienvenidaSinCuentas {
			t.Fatal("la variante interna no se pide por código")
		}
	}
}

// Revisión de seguridad: ningún enlace ajeno (cualquier dominio, también disfrazado con NFKC) ni
// separador Unicode pasa en nombre o plan; lo legítimo sigue pasando.
func TestValidarBienvenidaEnlacesYUnicode(t *testing.T) {
	malos := []string{
		"pagos-claro.ru", "bit.do/x", "evil.shop", "mi-pago.online", "pago\u2024com", "PAGO.COM", "pago．com", "https://x", "www.x",
		"Ana\u2028Pérez", "Ana\u2029Pérez", "Ana\u0085Pérez", "Ana\rPérez", "Ana\u200bPérez", "Ana\u202ePérez", "Ana\x07",
		"Ana    Pérez", "ana@correo", "ruta/abc",
		// IP, puerto y puntos ideográficos.
		"Ve a 203.0.113.5", "Ve a 203.0.113.5:8080", "host:8080", "evil\u3002com", "evil\uff61com",
		// El largo se mide también sobre el texto tal como llega (NFKC lo acorta: «e» + acento es «é»).
		strings.Repeat("e\u0301", 41),
		// Dígitos de cualquier sistema y con cualquier separador que no sea letra.
		// (8 o más en todo el valor: un teléfono o una cuenta).
		"Tel 5512 3456", "Tel 5512-3456", "Tel 55,12,34,56", "Tel (502)5512_3456", "Cuenta 3001234567", "Cuenta 300-123456-7",
		"Cuenta \u0665\u0665\u0661\u0662\u0663\u0664\u0665\u0666", "Cuenta \u096b\u096b\u0967\u0968\u0969\u096a\u096b\u096c",
		// La barra solo corta en una velocidad real (una sola barra, lados sueltos de una velocidad).
		"Tel 5512/3456", "Tel 55/12/34/56", "Cuenta 1234/5678", "Tel 55 12/34 56", "Tel 5512/345 6", "Cuenta 3001/2345/67",
		"Tel 1/2/3/4/5/6/7/8", "Tel \uff15\uff15\uff11\uff12/\uff13\uff14\uff15\uff16", "Tel \u0665\u0665\u0661\u0662/\u0663\u0664\u0665\u0666",
		// Todos los dígitos fuera de una velocidad suman (8 o más), y un lado de 4 dígitos solo es
		// velocidad si es 1000, 1500, 2000, 2500 o 5000.
		"Tel 5512 y 3456", "Tel 5512a3456", "Cuenta 300 x 123456 x 7", "Tel 5500/3400", "5500/3400 Megas", "m5500/3400 Mbps",
		"2500/1000 55555555", "Tel 5 5 1 2 3 4 5 6",
		// Quitar la velocidad no abre paso a un enlace.
		"evil 100/20.com", "100/20m.ru", "x 100M/20M/abc", "100/20 bit.do/x",
		// Ni una IP escondida tras la velocidad.
		"8.8.8.8/8", "192.168.1.100/20", "Ir a 10.0.0.1/24", "100/20.1.2.3",
		// Dígitos compuestos (en círculo): cuentan como dígitos.
		"Tel 5512 \u2464\u2464\u2464\u2464", "Tel \u2464\u2464\u2464\u2464\u2464\u2464\u2464\u2464",
		// Rellenos invisibles que se ven como espacio.
		"Ana\u3164\u3164\u3164\u3164Pérez", "Ana\u115f\u115f\u115f\u115fPérez", "Ana\u2800\u2800\u2800\u2800Pérez",
		"\u3164", "\u2800\u2800",
	}
	for _, v := range malos {
		for _, campo := range []string{"nombre", "plan"} {
			if validarBienvenida(campo, v) == "" {
				t.Errorf("%s debía rechazar %q", campo, v)
			}
		}
	}
	for _, v := range []string{"Dr. Pérez", "Ñandú Martínez", "O'Brien", "Ana María"} {
		if msg := validarBienvenida("nombre", v); msg != "" {
			t.Errorf("nombre %q: %s", v, msg)
		}
	}
	for _, v := range []string{"Fibra 100 Mbps", "Plan Hogar 2.0", "Internet 10/5", "IPTV + Internet", "Fibra 100 Mbps (promo)", "Plan 2 x 100",
		"Internet 100/20 Mbps", "Fibra 50 - 10", "Duo 50 + 50", "Plan 1.5 / 0.5", "Plan 300 Mbps 2025", "Fibra 1000/1000",
		"Fibra 1000/1000 Mbps", "Internet 100/20Mbps", "Plan 2500/500 Megas", "100/20",
		"Plan 2025 100/20", "Plan 300/300 2025", "Fibra 1000/1000 + 2 TV", "Fibra 1000/1000.", "(1000/1000)", "Internet 100M/20M",
		"100Mbps/20Mbps", "Plan 10/5 y 20/10", "Internet 100 Mb/20 Mb", "Plan 2500/1000 55",
		"Fibra 1 Gbps/500 Mbps", "Fibra 1G/1G"} {
		if msg := validarBienvenida("plan", v); msg != "" {
			t.Errorf("plan %q: %s", v, msg)
		}
	}
}

// El enlace solo lo pone el servidor, una vez, y solo si el turno lo creó.
func TestMarcaEnlaceWifi(t *testing.T) {
	tu := &turnoIA{}
	if _, ok := conEnlaceWifi(tu, "Entra a {{enlace_wifi}}"); ok {
		t.Fatal("sin enlace creado, la marca no se pone")
	}
	u := "https://iris.prueba/wifi/abc"
	tu.enlaceWifi = &u
	if s, ok := conEnlaceWifi(tu, "Entra a {{ enlace_wifi }}"); !ok || s != "Entra a "+u {
		t.Fatalf("marca: %q %v", s, ok)
	}
	if _, ok := conEnlaceWifi(tu, "{{enlace_wifi}} y {{enlace_wifi}}"); ok {
		t.Fatal("dos marcas: falla cerrado")
	}
}

// M3 y bajo 7: con cambiar_wifi, «contraseña: …» se tapa aunque no nombre el Wi-Fi; la bienvenida no
// deja pasar un número largo (7 o más dígitos, decisión del líder tras #300) aunque vaya separado.
func TestClaveSueltaYDigitosSeparados(t *testing.T) {
	if got := TaparClaveWifiAmplio("contraseña: Perro2024!"); strings.Contains(got, "Perro2024") {
		t.Fatalf("amplio: %q", got)
	}
	if got := TaparClaveWifi("contraseña: Perro2024!"); got != "contraseña: Perro2024!" {
		t.Fatalf("sin cambiar_wifi no se tapa: %q", got)
	}
	// 8 o más dígitos en todo el valor (con 7, como «Plan 300 Mbps 2025», pasa).
	for _, v := range []string{"Cuenta 1-2-3-4-5-6-7-8", "pague 12 34 56 78", "12.345.678"} {
		if validarBienvenida("nombre", v) == "" {
			t.Errorf("%q debía rechazarse", v)
		}
	}
}
