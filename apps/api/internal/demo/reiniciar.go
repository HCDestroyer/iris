package demo

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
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

// EntradaReiniciar: la empresa de prueba cuyo demo se borra.
type EntradaReiniciar struct {
	EmpresaID int64 `json:"empresa_id"`
}

// reiniciar (demo.reiniciar) borra lo que generó el demo EN ESA EMPRESA según demo.registro, con lo
// que cuelga de cada fila en los esquemas operativos, en una transacción auditada. Solo desde la
// consola y solo en una empresa demo. Conserva los usuarios y nunca toca auditoria.*.
var reiniciar = auditoria.Nuevo(auditoria.Caso[EntradaReiniciar, ResultadoReiniciar]{
	Accion: "demo.reiniciar", Acceso: auditoria.Autenticado, SinEmpresa: true,
	Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaReiniciar) (ResultadoReiniciar, error) {
		if contexto.ActorDe(ctx).Tipo != contexto.ActorSistema || contexto.CanalDe(ctx) != contexto.CanalConsola {
			return ResultadoReiniciar{}, nucleo.Prohibido("Solo un administrador del servidor reinicia el demo (iris demo --reiniciar)")
		}
		var demo bool
		if err := t.QueryRow(ctx, `SELECT demo FROM nucleo.empresas WHERE id = $1`, in.EmpresaID).Scan(&demo); err != nil {
			return ResultadoReiniciar{}, fmt.Errorf("empresa %d: %w", in.EmpresaID, err)
		}
		if !demo {
			return ResultadoReiniciar{}, fmt.Errorf("%w: empresa %d", ErrNoEsDemo, in.EmpresaID)
		}
		t.FijarEntidad("empresa", in.EmpresaID)
		t.FijarEmpresa(in.EmpresaID)
		r := ResultadoReiniciar{Filas: map[string]int64{}}
		for _, entidad := range []string{"conversacion", "prospecto", "orden", "ticket"} {
			rows, err := t.Query(ctx, `SELECT entidad_id FROM demo.registro WHERE entidad = $1 AND empresa_id = $2`, entidad, in.EmpresaID)
			if err != nil {
				return r, err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return r, err
			}
			if err := borrarEnCascada(ctx, t, in.EmpresaID, tablasEntidad[entidad], textos(ids), r.Filas, 0); err != nil {
				return r, err
			}
			if _, err := t.Exec(ctx, `DELETE FROM demo.registro WHERE entidad = $1 AND empresa_id = $2`, entidad, in.EmpresaID); err != nil {
				return r, err
			}
		}
		// Catálogos del demo (zonas, cuadrillas, colas, etiquetas…) registrados con entidad «catalogo:<tabla>».
		rows, err := t.Query(ctx, `SELECT DISTINCT substr(entidad, 10) FROM demo.registro WHERE entidad LIKE 'catalogo:%' AND empresa_id = $1`, in.EmpresaID)
		if err != nil {
			return r, err
		}
		tablas, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return r, err
		}
		for _, tabla := range tablas {
			rows, err := t.Query(ctx, `SELECT entidad_id FROM demo.registro WHERE entidad = $1 AND empresa_id = $2`, "catalogo:"+tabla, in.EmpresaID)
			if err != nil {
				return r, err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
			if err != nil {
				return r, err
			}
			if err := borrarEnCascada(ctx, t, in.EmpresaID, tabla, textos(ids), r.Filas, 0); err != nil {
				return r, err
			}
			if _, err := t.Exec(ctx, `DELETE FROM demo.registro WHERE entidad = $1 AND empresa_id = $2`, "catalogo:"+tabla, in.EmpresaID); err != nil {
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

// textos pasa ids enteros a texto (borrarEnCascada trabaja con ids de cualquier tipo).
func textos(ids []int64) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = strconv.FormatInt(id, 10)
	}
	return out
}

// tipoID: el tipo de la columna id de la tabla (bigint, uuid…), para comparar los ids en texto.
func tipoID(ctx context.Context, t *auditoria.Tx, tabla string) (string, error) {
	var tipo string
	err := t.QueryRow(ctx, `SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'id' AND NOT attisdropped`, tabla).Scan(&tipo)
	return tipo, err
}

// borrarEnCascada borra ids de tabla y, antes, lo que la referencia por clave foránea. Las
// autorreferencias y las referencias desde fuera de esquemasBorrables se ponen en null (si la
// columna no admite null, falla: el demo no borra nada que no sea suyo). Los ids van en texto y se
// comparan con el tipo de la columna id de la tabla (bigint o uuid).
func borrarEnCascada(ctx context.Context, t *auditoria.Tx, empresa int64, tabla string, ids []string, filas map[string]int64, prof int) error {
	if len(ids) == 0 {
		return nil
	}
	if prof > 8 {
		return fmt.Errorf("demo: referencias demasiado profundas desde %s", tabla)
	}
	tipo, err := tipoID(ctx, t, tabla)
	if err != nil {
		return fmt.Errorf("demo: id de %s: %w", tabla, err)
	}
	lista := "$1::text[]::" + tipo + "[]"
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
		col := pgx.Identifier{ref.Columna}.Sanitize()
		if ref.Tabla == tabla || !slices.Contains(esquemasBorrables, esquema) {
			if !ref.Nula {
				var n int
				if err := t.QueryRow(ctx, fmt.Sprintf(`SELECT count(*) FROM %s WHERE %s = ANY(%s)`, ref.Tabla, col, lista), ids).Scan(&n); err != nil {
					return err
				}
				if n > 0 && ref.Tabla != tabla {
					return fmt.Errorf("demo: %s.%s referencia %d filas del demo y no es del demo", ref.Tabla, ref.Columna, n)
				}
				if n == 0 {
					continue
				}
			}
			if _, err := t.Exec(ctx, fmt.Sprintf(`UPDATE %s SET %s = NULL WHERE %s = ANY(%s)`, ref.Tabla, col, col, lista), ids); err != nil {
				return err
			}
			continue
		}
		if ref.ConID {
			hr, err := t.Query(ctx, fmt.Sprintf(`SELECT id::text FROM %s WHERE %s = ANY(%s)`, ref.Tabla, col, lista), ids)
			if err != nil {
				return err
			}
			hijos, err := pgx.CollectRows(hr, pgx.RowTo[string])
			if err != nil {
				return err
			}
			if err := borrarEnCascada(ctx, t, empresa, ref.Tabla, hijos, filas, prof+1); err != nil {
				return err
			}
			continue
		}
		tag, err := t.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE %s = ANY(%s)`, ref.Tabla, col, lista), ids)
		if err != nil {
			return err
		}
		filas[ref.Tabla] += tag.RowsAffected()
	}
	// Nunca otra empresa: si la tabla tiene empresa_id, todas las filas a borrar deben ser de esta.
	var conEmpresa bool
	if err := t.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'empresa_id' AND NOT attisdropped)`, tabla).Scan(&conEmpresa); err != nil {
		return err
	}
	if conEmpresa {
		var otras int
		if err := t.QueryRow(ctx, fmt.Sprintf(`SELECT count(*) FROM %s WHERE id = ANY(%s) AND empresa_id IS DISTINCT FROM $2`, tabla, lista), ids, empresa).Scan(&otras); err != nil {
			return err
		}
		if otras > 0 {
			return fmt.Errorf("demo: %d filas de %s que cuelgan del demo son de otra empresa; no se borra nada", otras, tabla)
		}
	}
	tag, err := t.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE id = ANY(%s)`, tabla, lista), ids)
	if err != nil {
		return err
	}
	filas[tabla] += tag.RowsAffected()
	return nil
}

// Reiniciar borra solo lo del demo (docs/runbooks/demo.md §3) e imprime cuánto.
func Reiniciar(ctx context.Context, d Dependencias, op Opciones) (ResultadoReiniciar, error) {
	if op.Empresa <= 0 {
		return ResultadoReiniciar{}, errors.New("falta --empresa (el id de Argos de la empresa de prueba)")
	}
	s := &Sembrador{d: d, op: op}
	r, err := reiniciar.Ejecutar(s.contextoSistema(ctx), EntradaReiniciar{EmpresaID: op.Empresa})
	if err != nil {
		return r, err
	}
	// Los usuarios se conservan: quedan con su rol de demo y sin roles prohibidos.
	if _, err := sanearUsuarios(ctx, d, op.Empresa, op.Salida); err != nil {
		return r, err
	}
	if op.Salida != nil {
		var total int64
		for _, n := range r.Filas {
			total += n
		}
		_, _ = fmt.Fprintf(op.Salida, "Demo de la empresa %d reiniciado: %d filas borradas en %d tablas (usuarios, auditoría e instantánea de Argos intactos).\n", op.Empresa, total, len(r.Filas))
	}
	return r, nil
}
