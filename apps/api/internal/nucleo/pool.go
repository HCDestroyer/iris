package nucleo

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ParametroPool es el parámetro de IRIS_DB_URL que fija a mano el máximo de conexiones de un proceso.
const ParametroPool = "pool_max_conns"

// ConexionesAPI es el mínimo del pool de cmd/iris: su LISTEN del feed de campo y las peticiones a la
// vez. No corre jobs: con pocas conexiones las peticiones esperan, pero no se traban entre sí por él.
const ConexionesAPI = 20

// AbrirPool abre el pool de un proceso con al menos `minimo` conexiones como máximo del pool.
//
// pgxpool, sin decirle nada, usa max(4, núcleos). En un servidor de 4 núcleos eso no alcanza para el
// worker: los LISTEN ocupan conexiones fijas y el relay necesita 3 a la vez (candado, evento y
// suscriptor), así que se quedaba esperando una conexión que nunca se soltaba. Las conexiones se abren
// según hagan falta: el máximo no las reserva.
//
// Si la URL trae pool_max_conns, manda ese valor, y se avisa si queda por debajo del mínimo.
func AbrirPool(ctx context.Context, url string, minimo int32, log *slog.Logger) (*pgxpool.Pool, error) {
	cfg, err := configPool(url, minimo, log)
	if err != nil {
		return nil, fmt.Errorf("conectar a Postgres: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("conectar a Postgres: %w", err)
	}
	return pool, nil
}

func configPool(url string, minimo int32, log *slog.Logger) (*pgxpool.Config, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	// pgxpool consume el parámetro; pgx lo deja entre los de la sesión y sirve para saber si venía.
	crudo, err := pgx.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	if _, aMano := crudo.RuntimeParams[ParametroPool]; !aMano {
		cfg.MaxConns = max(cfg.MaxConns, minimo)
	} else if cfg.MaxConns < minimo && log != nil {
		log.Warn("pool_max_conns de IRIS_DB_URL es menor que el mínimo de este proceso: sus trabajos pueden trabarse esperando una conexión",
			"pool_max_conns", cfg.MaxConns, "minimo", minimo)
	}
	return cfg, nil
}
