package nucleo

import (
	"context"
	"fmt"
	"log/slog"
	"math"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// parametroPool es el parámetro de pgxpool que fija el máximo en la propia IRIS_DB_URL.
const parametroPool = "pool_max_conns"

// ConexionesAPI es el máximo del pool de cmd/iris: su LISTEN del feed de campo y las peticiones a la
// vez. No corre jobs ni el relay.
const ConexionesAPI = 20

// AbrirPool abre el pool de un proceso con las `necesarias` conexiones como máximo: las que usan a la vez
// sus trabajos. Se abren según hagan falta; el máximo no las reserva.
//
// pgxpool, sin decirle nada, usa max(4, núcleos). En un servidor de 4 núcleos no alcanza para el worker:
// los LISTEN ocupan 2 fijas y el relay necesita 3 a la vez (candado, evento y suscriptor), así que un
// suscriptor con su propia transacción no recibía sus eventos. En uno de muchos núcleos sobran, y entre
// todos los procesos pasarían del max_connections de Postgres. Por eso no depende de los núcleos.
//
// Manda, en este orden: aMano (IRIS_DB_MAX_CONEXIONES; 0 = sin fijar), pool_max_conns de la URL y las
// necesarias. Si lo puesto a mano no alcanza, se respeta y se avisa.
func AbrirPool(ctx context.Context, url string, aMano int, necesarias int32, log *slog.Logger) (*pgxpool.Pool, error) {
	cfg, err := configPool(url, aMano, necesarias, log)
	if err != nil {
		return nil, fmt.Errorf("conectar a Postgres: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("conectar a Postgres: %w", err)
	}
	return pool, nil
}

func configPool(url string, aMano int, necesarias int32, log *slog.Logger) (*pgxpool.Config, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	// pgxpool consume el parámetro; pgx lo deja entre los de la sesión y sirve para saber si venía.
	crudo, err := pgx.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	_, enURL := crudo.RuntimeParams[parametroPool]
	switch {
	case aMano > 0:
		cfg.MaxConns = int32(min(aMano, math.MaxInt32))
	case !enURL:
		cfg.MaxConns = necesarias
	}
	if cfg.MaxConns < necesarias && log != nil {
		log.Warn("el máximo de conexiones a Postgres puesto a mano (IRIS_DB_MAX_CONEXIONES o pool_max_conns) no alcanza para este proceso: sus trabajos pueden trabarse",
			"maximo", cfg.MaxConns, "necesarias", necesarias)
	}
	return cfg, nil
}
