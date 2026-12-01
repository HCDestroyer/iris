// Comando turn: el relevo de audio del teléfono de Iris (contratos/voz.md §3.12, E4c, «El relevo de
// audio»). Reemplaza a coturn: corre en la red del host (servicio `turn` del compose) y no tiene base de
// datos ni secretos en su entorno. La mensajería le manda la configuración que se guarda en el panel
// (IP de relevo, secreto, la Issabel y el rango de audio de cada empresa, límites) por un socket unix
// en un volumen que solo montan los dos, y el relevo la aplica sin reiniciar.
//
//	turn            escucha el socket de control (y el TURN cuando hay una configuración completa)
//	turn salud      el socket de control responde (healthcheck)
//	turn estado     imprime el estado del relevo (sin secretos)
//
// Variables (las del .env que hay que abrir en el firewall): IRIS_TURN_PUERTO (3478, UDP y TCP),
// IRIS_TURN_PUERTO_MIN y IRIS_TURN_PUERTO_MAX (49160–49660, UDP), IRIS_TURN_REALM (iris),
// IRIS_TURN_SOCKET (/run/iris-telefono/relevo.sock), IRIS_TURN_ESCUCHA (0.0.0.0).
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/HCDestroyer/iris/apps/api/internal/mensajeria/relevo"
)

var version = "0.0.0-dev"

func main() {
	if err := correr(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "turn:", err)
		os.Exit(1)
	}
}

type entorno struct {
	op     relevo.Opciones
	socket string
}

func leerEntorno() (entorno, error) {
	e := entorno{op: relevo.Opciones{Escucha: "0.0.0.0", Puerto: 3478, PuertoMin: 49160, PuertoMax: 49660, Realm: "iris"}, socket: relevo.SocketPorDefecto}
	var errs []string
	for nombre, destino := range map[string]*int{"IRIS_TURN_PUERTO": &e.op.Puerto, "IRIS_TURN_PUERTO_MIN": &e.op.PuertoMin, "IRIS_TURN_PUERTO_MAX": &e.op.PuertoMax} {
		v := strings.TrimSpace(os.Getenv(nombre))
		if v == "" {
			continue
		}
		n, err := strconv.Atoi(v)
		// Sin privilegios no se puede escuchar por debajo de 1024.
		if err != nil || n < 1024 || n > 65535 {
			errs = append(errs, fmt.Sprintf("%s=%q: tiene que ser un puerto de 1024 a 65535", nombre, v))
			continue
		}
		*destino = n
	}
	if e.op.PuertoMin > e.op.PuertoMax {
		errs = append(errs, "IRIS_TURN_PUERTO_MIN es mayor que IRIS_TURN_PUERTO_MAX")
	}
	if e.op.Puerto >= e.op.PuertoMin && e.op.Puerto <= e.op.PuertoMax {
		errs = append(errs, "IRIS_TURN_PUERTO está dentro del rango del relevo")
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_TURN_REALM")); v != "" {
		e.op.Realm = v
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_TURN_SOCKET")); v != "" {
		e.socket = v
	}
	if v := strings.TrimSpace(os.Getenv("IRIS_TURN_ESCUCHA")); v != "" {
		e.op.Escucha = v
	}
	if len(errs) > 0 {
		return e, fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return e, nil
}

func correr(args []string) error {
	ent, err := leerEntorno()
	if err != nil {
		return err
	}
	ctx, cancelar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancelar()
	orden := "servir"
	if len(args) > 0 {
		orden = args[0]
	}
	switch orden {
	case "servir":
	case "salud":
		_, err := relevo.Consultar(ctx, ent.socket)
		return err
	case "estado":
		e, err := relevo.Consultar(ctx, ent.socket)
		if err != nil {
			return fmt.Errorf("el relevo no responde: %w", err)
		}
		b, _ := json.MarshalIndent(e, "", "  ")
		fmt.Println(string(b))
		return nil
	default:
		return fmt.Errorf("orden desconocida %q (servir, salud, estado)", orden)
	}
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil)).With("servicio", "turn")
	ent.op.Log = log
	s := relevo.Nuevo(ent.op)
	defer s.Cerrar()
	log.Info("relevo esperando su configuración", "version", version, "socket", ent.socket, "puerto", ent.op.Puerto,
		"rango", fmt.Sprintf("%d-%d", ent.op.PuertoMin, ent.op.PuertoMax))
	errs := make(chan error, 1)
	go func() { errs <- s.Escuchar(ctx, ent.socket) }()
	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
	}
	// Al apagar, el socket se cierra con el contexto.
	select {
	case <-errs:
	case <-time.After(2 * time.Second):
	}
	return nil
}
