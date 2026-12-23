package demo

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	modo "github.com/HCDestroyer/iris/apps/api/internal/nucleo/demo"
)

// tablasEntidad: dónde vive cada entidad que registra el demo.
var tablasEntidad = map[string]string{
	"ticket": "soporte.tickets", "orden": "campo.ordenes", "prospecto": "comercial.prospectos",
	"conversacion": "mensajeria.conversaciones",
}

// esquemasBorrables: solo aquí se borra en cascada lo que cuelga de una entidad del demo. Nunca
// auditoria (solo inserción), la instantánea de Argos ni los conectores.
var esquemasBorrables = []string{"soporte", "campo", "agenda", "comercial", "mensajeria", "notificaciones"}

// ResultadoReiniciar: filas borradas por tabla.
type ResultadoReiniciar struct {
	Filas map[string]int64 `json:"filas"`
}

// reiniciar (demo.reiniciar) borra lo que generó el demo según demo.registro, con lo que cuelga
// de cada fila en los esquemas operativos, en una transacción auditada. Conserva los usuarios.
var reiniciar = auditoria.Nuevo(auditoria.Caso[struct{}, ResultadoReiniciar]{
	Accion: "demo.reiniciar", Acceso: auditoria.Autenticado, SinEmpresa: true,
	Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (ResultadoReiniciar, error) {
		if !modo.Activo() {
			return ResultadoReiniciar{}, ErrSinBandera
		}
		r := ResultadoReiniciar{Filas: map[string]int64{}}
		for _, entidad := range []string{"conversacion", "prospecto", "orden", "ticket"} {
			rows, err := t.Query(ctx, `SELECT entidad_id FROM demo.registro WHERE entidad = $1`, entidad)
			if err != nil {
				return r, err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return r, err
			}
			if err := borrarEnCascada(ctx, t, tablasEntidad[entidad], ids, r.Filas, 0); err != nil {
				return r, err
			}
			if _, err := t.Exec(ctx, `DELETE FROM demo.registro WHERE entidad = $1`, entidad); err != nil {
				return r, err
			}
		}
		// Catálogos del demo (zonas, cuadrillas, colas, etiquetas…) registrados con entidad «catalogo:<tabla>».
		rows, err := t.Query(ctx, `SELECT DISTINCT substr(entidad, 10) FROM demo.registro WHERE entidad LIKE 'catalogo:%'`)
		if err != nil {
			return r, err
		}
		tablas, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return r, err
		}
		for _, tabla := range tablas {
			rows, err := t.Query(ctx, `SELECT entidad_id FROM demo.registro WHERE entidad = $1`, "catalogo:"+tabla)
			if err != nil {
				return r, err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return r, err
			}
			if err := borrarEnCascada(ctx, t, tabla, ids, r.Filas, 0); err != nil {
				return r, err
			}
			if _, err := t.Exec(ctx, `DELETE FROM demo.registro WHERE entidad = $1`, "catalogo:"+tabla); err != nil {
				return r, err
			}
		}
		t.Anotar(map[string]any{"filas": r.Filas})
		return r, nil
	},
})

type referencia struct {
	Tabla, Columna string
	Nula           bool
	ConID          bool
}

// borrarEnCascada borra ids de tabla y, antes, lo que la referencia por clave foránea. Las
// autorreferencias y las referencias desde fuera de esquemasBorrables se ponen en null (si la
// columna no admite null, falla: el demo no borra nada que no sea suyo).
func borrarEnCascada(ctx context.Context, t *auditoria.Tx, tabla string, ids []int64, filas map[string]int64, prof int) error {
	if len(ids) == 0 {
		return nil
	}
	if prof > 8 {
		return fmt.Errorf("demo: referencias demasiado profundas desde %s", tabla)
	}
	rows, err := t.Query(ctx, `SELECT c.conrelid::regclass::text, a.attname, NOT a.attnotnull,
			EXISTS (SELECT 1 FROM pg_attribute i WHERE i.attrelid = c.conrelid AND i.attname = 'id' AND NOT i.attisdropped)
		FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
		WHERE c.contype = 'f' AND c.confrelid = $1::regclass AND cardinality(c.conkey) = 1
		ORDER BY 1, 2`, tabla)
	if err != nil {
		return err
	}
	refs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[referencia])
	if err != nil {
		return err
	}
	for _, ref := range refs {
		esquema, _, _ := strings.Cut(ref.Tabla, ".")
		if ref.Tabla == tabla || !slices.Contains(esquemasBorrables, esquema) {
			if !ref.Nula {
				var n int
				if err := t.QueryRow(ctx, fmt.Sprintf(`SELECT count(*) FROM %s WHERE %s = ANY($1)`, ref.Tabla, pgx.Identifier{ref.Columna}.Sanitize()), ids).Scan(&n); err != nil {
					return err
				}
				if n > 0 && ref.Tabla != tabla {
					return fmt.Errorf("demo: %s.%s referencia %d filas del demo y no es del demo", ref.Tabla, ref.Columna, n)
				}
				if n == 0 {
					continue
				}
			}
			if _, err := t.Exec(ctx, fmt.Sprintf(`UPDATE %s SET %s = NULL WHERE %s = ANY($1)`, ref.Tabla,
				pgx.Identifier{ref.Columna}.Sanitize(), pgx.Identifier{ref.Columna}.Sanitize()), ids); err != nil {
				return err
			}
			continue
		}
		col := pgx.Identifier{ref.Columna}.Sanitize()
		if ref.ConID {
			hr, err := t.Query(ctx, fmt.Sprintf(`SELECT id FROM %s WHERE %s = ANY($1)`, ref.Tabla, col), ids)
			if err != nil {
				return err
			}
			hijos, err := pgx.CollectRows(hr, pgx.RowTo[int64])
			if err != nil {
				return err
			}
			if err := borrarEnCascada(ctx, t, ref.Tabla, hijos, filas, prof+1); err != nil {
				return err
			}
			continue
		}
		tag, err := t.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE %s = ANY($1)`, ref.Tabla, col), ids)
		if err != nil {
			return err
		}
		filas[ref.Tabla] += tag.RowsAffected()
	}
	tag, err := t.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE id = ANY($1)`, tabla), ids)
	if err != nil {
		return err
	}
	filas[tabla] += tag.RowsAffected()
	return nil
}

// Reiniciar borra solo lo del demo (docs/runbooks/demo.md §3) e imprime cuánto.
func Reiniciar(ctx context.Context, d Dependencias, op Opciones) (ResultadoReiniciar, error) {
	if !modo.Activo() {
		return ResultadoReiniciar{}, ErrSinBandera
	}
	s := &Sembrador{d: d, op: op}
	r, err := reiniciar.Ejecutar(s.contextoSistema(ctx), struct{}{})
	if err != nil {
		return r, err
	}
	if op.Salida != nil {
		var total int64
		for _, n := range r.Filas {
			total += n
		}
		_, _ = fmt.Fprintf(op.Salida, "Demo reiniciado: %d filas borradas en %d tablas (usuarios, auditoría e instantánea de Argos intactos).\n", total, len(r.Filas))
	}
	return r, nil
}
