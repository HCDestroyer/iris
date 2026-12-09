package mensajeria

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// Copiar la conexión de la centralita de otra empresa (varias empresas comparten la misma Issabel):
// la clave del AMI se descifra y se vuelve a cifrar dentro del servidor, atada a la fila nueva. Nunca
// sale en una respuesta, en la auditoría ni en el evento.

// CentralitaCopiable es la conexión de otra empresa de la que se puede copiar. Sin el secreto.
type CentralitaCopiable struct {
	EmpresaID     int64  `json:"empresaId"`
	EmpresaNombre string `json:"empresaNombre"`
	Nombre        string `json:"nombre"`
	Host          string `json:"host"`
	Puerto        int32  `json:"puerto"`
	Usuario       string `json:"usuario"`
}

// ListaCentralitasCopiables es GET /centralitas/copiables.
type ListaCentralitasCopiables struct {
	Data []CentralitaCopiable `json:"data"`
}

// EntradaCopiarCentralita es POST /centralitas/copiar-desde/{empresaId}.
type EntradaCopiarCentralita struct {
	EmpresaOrigenID int64  `json:"-"`
	Nombre          string `json:"nombre,omitempty" maxLength:"80" doc:"Nombre de la nueva centralita. Sin él, el de la empresa de origen"`
}

// operaEn dice si el actor opera en la empresa (la activa cuenta). Conservador: sin usuario, no.
func operaEn(ctx context.Context, empresa int64) bool {
	// Solo personas, tokens e integraciones (que pasan por el mismo ACL); cualquier otro actor, no.
	if !contexto.ActorDe(ctx).EsUsuario() {
		return false
	}
	e := contexto.EmpresasDe(ctx)
	return e.Todas || slices.Contains(e.Disponibles, empresa) || (e.Estado == contexto.EmpresaActiva && e.Activa == empresa)
}

func (m *Modulo) nuevoCopiables() *auditoria.Caso[struct{}, ListaCentralitasCopiables] {
	return auditoria.Nuevo(auditoria.Caso[struct{}, ListaCentralitasCopiables]{
		Accion: "centralita.copiables", Permiso: nucleo.PermCentralitaConfigurar, AuditarExito: sinAuditar[ListaCentralitasCopiables],
		Logica: func(ctx context.Context, t *auditoria.Tx, _ struct{}) (ListaCentralitasCopiables, error) {
			out := ListaCentralitasCopiables{Data: []CentralitaCopiable{}}
			// Lo mismo que operaEn: un actor que no es usuario no ve ninguna (empresasDelActor lo trataría como «todas»).
			if !contexto.ActorDe(ctx).EsUsuario() {
				return out, nil
			}
			todas, empresas, err := empresasDelActor(ctx, t)
			if err != nil {
				return out, err
			}
			destino := empresaDeCtx(ctx)
			if destino == 0 {
				return out, nil
			}
			fs, err := mensajeriabd.New(t).CentralitasCopiables(ctx, mensajeriabd.CentralitasCopiablesParams{Destino: destino, Todas: todas, Empresas: empresas})
			if err != nil {
				return out, err
			}
			for _, f := range fs {
				if f.EmpresaID == nil {
					continue
				}
				out.Data = append(out.Data, CentralitaCopiable{EmpresaID: *f.EmpresaID, EmpresaNombre: f.EmpresaNombre, Nombre: f.Nombre, Host: f.Host, Puerto: f.Puerto, Usuario: f.Usuario})
			}
			return out, nil
		},
	})
}

func (m *Modulo) nuevoCopiar() *auditoria.Caso[EntradaCopiarCentralita, Centralita] {
	return auditoria.Nuevo(auditoria.Caso[EntradaCopiarCentralita, Centralita]{
		Accion: "centralita.copiar", Permiso: nucleo.PermCentralitaConfigurar,
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaCopiarCentralita) (Centralita, error) {
			destino := empresaDeCtx(ctx)
			if destino == 0 {
				return Centralita{}, nucleo.ReglaNegocio("sin_empresa_activa", "Elige la empresa en la que quieres crear la centralita")
			}
			if in.EmpresaOrigenID == destino {
				return Centralita{}, nucleo.ReglaNegocio("copia_misma_empresa", "Elige otra empresa: esa es la que ya tienes activa")
			}
			// Hay que operar en las dos empresas: la de origen no viene de la cabecera, así que se comprueba aquí.
			if !operaEn(ctx, in.EmpresaOrigenID) {
				return Centralita{}, nucleo.Prohibido("No operas en la empresa de origen")
			}
			q := mensajeriabd.New(t)
			if _, err := q.CentralitaDeEmpresa(ctx, destino); err == nil {
				return Centralita{}, nucleo.Conflicto("centralita_existente", "La empresa ya tiene una centralita: edítala")
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return Centralita{}, err
			}
			origen, err := q.CentralitaDeEmpresa(ctx, in.EmpresaOrigenID)
			if errors.Is(err, pgx.ErrNoRows) {
				return Centralita{}, nucleo.NoEncontrado("Esa empresa no tiene centralita")
			}
			if err != nil {
				return Centralita{}, err
			}
			if origen.SecretoCifrado == nil || origen.HuellaTls == nil {
				return Centralita{}, nucleo.ReglaNegocio("origen_incompleto", "La centralita de origen no tiene la contraseña o la huella guardadas: conéctala primero")
			}
			// Los datos de hoy tienen que cumplir las reglas de hoy (puertos, direcciones permitidas).
			if err := m.validarConexion(origen.Host, origen.Puerto, origen.Usuario, nil, *origen.HuellaTls); err != nil {
				return Centralita{}, err
			}
			if m.cfg.Cifrador == nil {
				return Centralita{}, nucleo.ReglaNegocio("cifrado_no_configurado", "Falta IRIS_CLAVE_CIFRADO: no se puede guardar la contraseña del AMI")
			}
			nombre := strings.TrimSpace(in.Nombre)
			if nombre == "" {
				nombre = origen.Nombre
			}
			f, err := q.InsertarCentralita(ctx, mensajeriabd.InsertarCentralitaParams{EmpresaID: ptrEmpresa(destino), Nombre: nombre,
				Host: origen.Host, Puerto: origen.Puerto, Usuario: origen.Usuario})
			if esUnica(err) {
				return Centralita{}, nucleo.Conflicto("centralita_existente", "La empresa ya tiene una centralita: edítala")
			}
			if err != nil {
				return Centralita{}, err
			}
			// La clave pasa por la memoria del servidor y se vuelve a cifrar atada a la fila nueva.
			plano, err := m.cfg.Cifrador.Descifrar(origen.SecretoCifrado, DatosAsociadosCentralita(origen.ID))
			if err != nil {
				return Centralita{}, errors.New("centralita: no se pudo leer la contraseña de la centralita de origen")
			}
			cif, err := m.cfg.Cifrador.Cifrar(plano, DatosAsociadosCentralita(f.ID))
			clear(plano)
			if err != nil {
				return Centralita{}, err
			}
			ahora, huella := m.ahora(), *origen.HuellaTls
			f.SecretoCifrado, f.SecretoGuardadoEn, f.HuellaTls = cif, &ahora, &huella
			if f, err = guardarCentralita(ctx, q, f); err != nil {
				return Centralita{}, err
			}
			t.Anotar(map[string]any{"copiada_de_empresa_id": in.EmpresaOrigenID, "centralita_origen_id": origen.ID})
			t.FijarEntidad("centralita", f.ID)
			t.RegistrarCambios("centralita", f.ID, nil, centralitaAuditable(f))
			return aCentralita(f), t.Emitir("centralita.creada", map[string]any{"centralita_id": f.ID, "empresa_id": f.EmpresaID, "tipo": f.Tipo, "modo": f.Modo,
				"origen": "copia", "origen_empresa_id": in.EmpresaOrigenID})
		},
	})
}
