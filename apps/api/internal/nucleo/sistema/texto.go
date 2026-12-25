package sistema

import (
	"fmt"
	"math"
	"strings"
	"time"
)

// duracion dice una duración en palabras sencillas («8 s», «3 min», «2 h», «3 días»).
func duracion(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%d s", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h", int(d.Hours()))
	}
	return fmt.Sprintf("%d días", int(d.Hours()/24))
}

// bytesLegibles: «512 B», «3,4 MB», «120 GB» (base 1024, coma decimal).
func bytesLegibles(n int64) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	unidades := []string{"KB", "MB", "GB", "TB", "PB"}
	v := float64(n)
	i := -1
	for v >= 1024 && i < len(unidades)-1 {
		v /= 1024
		i++
	}
	var s string
	if v < 10 {
		s = fmt.Sprintf("%.1f", math.Floor(v*10)/10)
	} else {
		s = fmt.Sprintf("%.0f", math.Floor(v))
	}
	return strings.Replace(s, ".", ",", 1) + " " + unidades[i] //nolint:gosec // n ≥ 1024: el ciclo corre al menos una vez e i queda en [0, len)
}

// porcentaje redondeado hacia abajo (un 79,9 % no es 80 %).
func porcentaje(parte, total float64) float64 {
	if total <= 0 {
		return 0
	}
	return math.Floor(parte/total*1000) / 10
}

func plural(n int64, uno, varios string) string {
	if n == 1 {
		return "1 " + uno
	}
	return fmt.Sprintf("%d %s", n, varios)
}
