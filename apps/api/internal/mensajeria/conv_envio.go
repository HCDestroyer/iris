package mensajeria

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/HCDestroyer/iris/apps/api/internal/auditoria"
	mensajeriabd "github.com/HCDestroyer/iris/apps/api/internal/mensajeria/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/adjuntos"
)

// Responder y anotar (contratos/conversaciones.md §8): el mensaje queda en_cola y sale por el job
// mensajeria.enviar_mensaje. Ventana de 24 h, plantillas aprobadas en el número y permiso de
// contacto como en los avisos. El contenido nunca va a la auditoría (solo id, tipo y hash).

// MotivoFueraDeVentana: Meta rechazó el texto porque pasaron 24 h (o el cliente nunca escribió).
const MotivoFueraDeVentana = "fuera_de_ventana"

// Motivos de un mensaje que Meta rechazó por el número, no por el mensaje (el canal queda marcado).
const (
	// MotivoTokenInvalido: Meta rechazó el token del número (401 / código 190).
	MotivoTokenInvalido = "token_invalido"
	// MotivoSinPermisoMeta: el token no tiene permiso sobre el número o su cuenta (403 / 10 / 200–299).
	MotivoSinPermisoMeta = "sin_permiso_meta"
)

// MaxAdjuntoSaliente: bytes de un adjunto que se manda por WhatsApp (16 MB de Meta para medios).
const MaxAdjuntoSaliente = 16 << 20

// EntradaResponder es POST /conversaciones/{id}/mensajes.
type EntradaResponder struct {
	ConversacionID    int64             `json:"-"`
	ID                uuid.UUID         `json:"id" doc:"uuid v7 generado en el cliente: el servidor es idempotente por él"`
	Texto             *string           `json:"texto,omitempty" maxLength:"4096" doc:"Texto plano (o pie del adjunto)"`
	Plantilla         *PlantillaMensaje `json:"plantilla,omitempty" doc:"Plantilla aprobada en el número (la única opción fuera de la ventana de 24 h)"`
	AdjuntoID         *uuid.UUID        `json:"adjuntoId,omitempty" doc:"Adjunto completo de esta conversación (POST /api/v1/adjuntos, entidad conversacion)"`
	RespuestaRapidaID *int64            `json:"respuestaRapidaId,omitempty" minimum:"1" doc:"Si el texto salió de una respuesta rápida (métricas)"`
	SugerenciaID      *uuid.UUID        `json:"sugerenciaId,omitempty" doc:"Si el texto salió de una sugerencia del asistente (lista o usada, de esta conversación; si no, 422 sugerencia_no_vigente): la marca usada y mide si se envió editada (§16.2)"`
	Cuentas           bool              `json:"cuentas,omitempty" doc:"«Enviar cuentas» (contrato con Argos 0.8.0 §7.8): el servidor arma el texto con las cuentas de Argos (GET /conversaciones/{id}/texto-cuentas); va sin texto, plantilla ni adjunto, y con cuentasHash. 422 sin_cuentas_para_enviar si la empresa no tiene cuentas activas en quetzales con titular; 409 cuentas_cambiaron si el texto ya no es el que se mostró o la conversación cambió de empresa"`
	CuentasHash       string            `json:"cuentasHash,omitempty" maxLength:"64" doc:"Con cuentas: el hash del texto que se mostró (TextoCuentasConv.hash). Lo que se ve es lo que se envía"`
	IdempotencyKey    string            `json:"-"`
	// cuentasEmpresa: la empresa con cuyas cuentas se armó el texto («Enviar cuentas» o la marca
	// {{cuentas}} del asistente); ≠ 0 = el texto lleva cuentas y la conversación debe seguir en ella.
	cuentasEmpresa int64
}

// MarshalJSON: a la auditoría van el id, el tipo y el hash; nunca el texto ni las variables.
func (e EntradaResponder) MarshalJSON() ([]byte, error) {
	var plantilla *string
	var plantillaID *int64
	if e.Plantilla != nil {
		plantilla, plantillaID = &e.Plantilla.Codigo, e.Plantilla.PlantillaID
	}
	return json.Marshal(map[string]any{"conversacion_id": e.ConversacionID, "id": e.ID, "con_texto": e.Texto != nil, "plantilla": plantilla, "plantilla_id": plantillaID,
		"adjunto_id": e.AdjuntoID, "respuesta_rapida_id": e.RespuestaRapidaID, "sugerencia_id": e.SugerenciaID, "cuentas": e.Cuentas,
		"hash": hashContenidoConv(e.ConversacionID, e.Texto, e.Plantilla, e.AdjuntoID)})
}

// EntradaNota es POST /conversaciones/{id}/notas.
type EntradaNota struct {
	ConversacionID int64     `json:"-"`
	ID             uuid.UUID `json:"id" doc:"uuid v7 generado en el cliente"`
	Texto          string    `json:"texto" minLength:"1" maxLength:"4000" doc:"Nota interna en texto plano (nunca sale a WhatsApp)"`
	Menciones      []int64   `json:"menciones,omitempty" maxItems:"10" uniqueItems:"true" doc:"Usuarios mencionados: pasan a ver la conversación y reciben aviso"`
	IdempotencyKey string    `json:"-"`
}

// MarshalJSON: sin el texto.
func (e EntradaNota) MarshalJSON() ([]byte, error) {
	t := e.Texto
	return json.Marshal(map[string]any{"conversacion_id": e.ConversacionID, "id": e.ID, "menciones": e.Menciones,
		"hash": hashContenidoConv(e.ConversacionID, &t, nil, nil)})
}

// MensajeConvEnviado es la respuesta: Repetido = el id ya se había recibido (200).
type MensajeConvEnviado struct {
	MensajeConversacion
	Repetido bool `json:"-"`
}

func hashContenidoConv(conv int64, texto *string, p *PlantillaMensaje, adjunto *uuid.UUID) []byte {
	b, _ := json.Marshal(struct {
		C int64             `json:"c"`
		T *string           `json:"t"`
		P *PlantillaMensaje `json:"p"`
		A *uuid.UUID        `json:"a"`
	}{conv, texto, p, adjunto})
	h := hashDe(json.RawMessage(b))
	return h
}

// repetidoConv: el mismo id ya está (misma conversación y contenido → el mensaje; si no, 409); la
// misma Idempotency-Key con otro id → 422.
func repetidoConv(ctx context.Context, q *mensajeriabd.Queries, conv int64, id uuid.UUID, a alcanceConv, clave string, hash []byte) (*mensajeriabd.MensajeriaConversacionMensaje, error) {
	autor := a.usuario
	f, err := q.MensajeConversacionPorID(ctx, id)
	switch {
	case err == nil:
		// El mismo id solo vale para quien lo mandó: una persona, o el asistente (saliente sin autor).
		mismo := f.AutorID != nil && *f.AutorID == autor
		if a.asistente {
			mismo = f.AutorID == nil && f.Automatico != nil && *f.Automatico == AutomaticoAsistente
		}
		if f.ConversacionID != conv || !mismo || !bytes.Equal(f.HashContenido, hash) {
			return nil, nucleo.Conflicto("mensaje_id_reutilizado", "Ese id de mensaje ya se usó con otro contenido")
		}
		return &f, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, err
	}
	if clave != "" && !a.asistente {
		previo, err := q.MensajeConversacionPorClave(ctx, mensajeriabd.MensajeConversacionPorClaveParams{AutorID: &autor, IdempotencyKey: &clave})
		if err == nil && previo.ID != id {
			return nil, idempotenciaReutilizada()
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	return nil, nil
}

// permisoPlantilla: una plantilla nunca sale a un número con baja vigente (BAJA por chat o registrada
// a mano), haya o no cliente. Fuera de la ventana exige además cliente de Argos verificado con
// permiso vigente acepta (§6.4 del contrato con Argos) o contacto de Iris con acepta por número.
func permisoPlantilla(ctx context.Context, q *mensajeriabd.Queries, c mensajeriabd.MensajeriaConversacion, fueraDeVentana bool) error {
	v, err := q.ConsentimientoNumeroVigente(ctx, mensajeriabd.ConsentimientoNumeroVigenteParams{Empresa: empresaDeConv(c), Telefono: c.Numero})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	porNumero := ""
	if err == nil {
		porNumero = v.Estado
	}
	if porNumero == "baja" {
		return reglaConv(MotivoBaja, "Ese número pidió no recibir mensajes por WhatsApp")
	}
	if c.ClienteID == nil {
		// Contacto de Iris (o desconocido): el permiso es por número.
		if porNumero == "acepta" && c.ContactoIrisID != nil {
			return nil
		}
		if fueraDeVentana {
			return reglaConv(MotivoSinPermiso, "Fuera de la ventana de 24 h solo se escribe a un cliente de Argos (o a un contacto de Iris) con permiso de contacto")
		}
		return nil
	}
	if fueraDeVentana && !c.ClienteVerificado {
		return clienteSinConfirmar()
	}
	vc, err := q.ConsentimientoVigente(ctx, mensajeriabd.ConsentimientoVigenteParams{EmpresaID: empresaDeConv(c), ClienteID: *c.ClienteID, Canal: CanalWhatsApp})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if fueraDeVentana {
			return reglaConv(MotivoSinPermiso, "El cliente no tiene permiso de contacto registrado por WhatsApp")
		}
		return nil
	case err != nil:
		return err
	case vc.Estado == "baja":
		return reglaConv(MotivoBaja, "El cliente pidió no recibir mensajes por WhatsApp")
	}
	return nil
}

func clienteSinConfirmar() *nucleo.Problema {
	return reglaConv("cliente_sin_confirmar", "El número no coincide con un teléfono del cliente en Argos: un supervisor debe confirmar la asociación")
}

func tipoDeMime(mime string) string {
	switch {
	case strings.HasPrefix(mime, "image/"):
		return "imagen"
	case strings.HasPrefix(mime, "audio/"):
		return "audio"
	case strings.HasPrefix(mime, "video/"):
		return "video"
	}
	return "documento"
}

func nuevoResponder(m *Modulo) *auditoria.Caso[EntradaResponder, MensajeConvEnviado] {
	return auditoria.Nuevo(auditoria.Caso[EntradaResponder, MensajeConvEnviado]{
		Accion: "conversaciones.responder", Permiso: nucleo.PermConversacionesResponder,
		AuditarExito: func(r MensajeConvEnviado) bool { return !r.Repetido },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaResponder) (MensajeConvEnviado, error) {
			// También el asistente de IA cuando atiende solo (§17.8): solo texto, dentro de la ventana y
			// con el permiso de contacto vigente.
			a, err := alcanceAccionDe(ctx, "conversaciones.responder")
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			if a.asistente && (in.Cuentas || in.Texto == nil || in.Plantilla != nil || in.AdjuntoID != nil || in.RespuestaRapidaID != nil || in.SugerenciaID != nil) {
				return MensajeConvEnviado{}, nucleo.Prohibido("El asistente de IA solo envía texto")
			}
			if in.ID == uuid.Nil {
				return MensajeConvEnviado{}, campoConv("id", "Falta el id del mensaje", "required")
			}
			if in.Texto != nil {
				tx := strings.TrimSpace(*in.Texto)
				if tx == "" {
					in.Texto = nil
				} else {
					in.Texto = &tx
				}
			}
			switch {
			case in.Plantilla != nil && (in.Texto != nil || in.AdjuntoID != nil):
				return MensajeConvEnviado{}, campoConv("plantilla", "Una plantilla va sola (sin texto ni adjunto)", "exclusivo")
			case in.Plantilla == nil && in.Texto == nil && in.AdjuntoID == nil:
				return MensajeConvEnviado{}, reglaConv("mensaje_vacio", "Escribe un texto, adjunta un archivo o elige una plantilla")
			}
			// Las medidas de la foto se leen ANTES de bloquear la conversación, con un plazo corto: un
			// almacenamiento lento nunca retiene el candado. Si fallan o vencen, el mensaje sale sin ellas.
			// (Solo se usan si después el adjunto resulta de esta conversación y se puede ver.)
			var medidasPrevias medidas
			if in.AdjuntoID != nil {
				medidasPrevias = m.medidasPrevias(ctx, t, *in.AdjuntoID, in.ConversacionID)
			}
			q := mensajeriabd.New(t)
			c, err := convVisible(ctx, q, a, in.ConversacionID, true)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			t.FijarEmpresa(empresaDeConv(c))
			t.FijarEntidad("conversacion", c.ID)
			hash := hashContenidoConv(c.ID, in.Texto, in.Plantilla, in.AdjuntoID)
			if previo, err := repetidoConv(ctx, q, c.ID, in.ID, a, in.IdempotencyKey, hash); err != nil || previo != nil {
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				ms, err := mensajesConv(ctx, q, []mensajeriabd.MensajeriaConversacionMensaje{*previo})
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				return MensajeConvEnviado{MensajeConversacion: ms[0], Repetido: true}, nil
			}
			// «Enviar cuentas»: el texto se armó con las cuentas de una empresa; si la conversación pasó a
			// otra mientras tanto, no se manda (§7.8: solo las cuentas de la empresa de la conversación).
			// Igual con el texto de las cuentas que puso el asistente (marca {{cuentas}}).
			if (in.Cuentas && in.cuentasEmpresa == 0) || (in.cuentasEmpresa != 0 && in.cuentasEmpresa != empresaDeConv(c)) {
				return MensajeConvEnviado{}, cuentasCambiaron()
			}
			canal, err := q.CanalPorID(ctx, c.CanalID)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			if !canal.Activo {
				return MensajeConvEnviado{}, reglaConv("canal_inactivo", "El número de esta conversación está desactivado")
			}
			// Responder en una resuelta o con plantilla abre la conversación al cliente: en un número
			// compartido, no si otra empresa tiene una abierta con ese teléfono (§15.3).
			if c.Estado == EstadoConvResuelta || in.Plantilla != nil {
				if err := otraEmpresaConversa(ctx, q, canal.ID, empresaDeConv(c), c.Numero); err != nil {
					return MensajeConvEnviado{}, err
				}
			}
			if in.Plantilla != nil {
				// Un número prestado: las plantillas solo con un uso de conversación (§15.3).
				u, err := usoDe(ctx, q, canal, empresaDeConv(c))
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				if !u.propio && !tieneUsoConversacion(u.usos) {
					return MensajeConvEnviado{}, usoNoPermitido("Tu empresa usa este número solo para avisos: no puede mandar plantillas")
				}
			}
			ahora := m.ahora()
			ventana := ventanaDe(c.UltimoEntranteEn, ahora)
			n := nuevoMensaje{id: in.ID, direccion: DirSaliente, tipo: "texto", texto: in.Texto, autor: a.usuarioPtr(), hash: hash,
				estadoEntrega: nombrePtr(EntregaEnCola), respuesta: in.RespuestaRapidaID}
			if in.IdempotencyKey != "" && !a.asistente {
				n.clave = &in.IdempotencyKey
			}
			if a.asistente {
				// Saliente sin autor: «asistente» (autorTipo asistente_ia, §17.4). Nunca a quien pidió no
				// recibir mensajes (BAJA del número o del cliente).
				n.automatico = nombrePtr(AutomaticoAsistente)
				puede, err := m.puedeContestarBot(ctx, q, c)
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				if !puede && ventana.Abierta {
					return MensajeConvEnviado{}, reglaConv("sin_permiso_de_contacto", "El cliente pidió no recibir mensajes")
				}
			}
			if in.Plantilla != nil && in.Plantilla.PlantillaID != nil {
				// Plantilla de la cuenta del número (por id): la causa de cada rechazo, en llano.
				if in.Plantilla.Codigo != "" {
					return MensajeConvEnviado{}, campoConv("plantilla", "Manda plantillaId o codigo, no los dos", "plantilla")
				}
				pd, err := m.prepararPlantillaDirecta(ctx, q, canal, *in.Plantilla.PlantillaID, in.Plantilla.Variables,
					contextoPlantillas{empresa: empresaDeConv(c), conConversacion: true, cliente: c.ClienteID, servicio: c.ServicioID, clienteConfirmado: c.ClienteVerificado})
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				if err := permisoPlantilla(ctx, q, c, !ventana.Abierta); err != nil {
					return MensajeConvEnviado{}, err
				}
				n.tipo, n.plantilla, n.plantillaWA, n.texto = "plantilla", &pd.fila.Nombre, &pd.fila.ID, &pd.texto
				if n.variables, err = valoresJSON(in.Plantilla.Variables); err != nil {
					return MensajeConvEnviado{}, err
				}
			} else if in.Plantilla != nil {
				p, ok := PlantillaPorCodigo(in.Plantilla.Codigo)
				if !ok {
					return MensajeConvEnviado{}, campoConv("plantilla.codigo", "No es una plantilla de Iris", "plantilla")
				}
				usables, err := m.plantillasDeCanal(ctx, q, canal, UsoPWConversaciones)
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				pm, ok := usables[p.Codigo]
				if !ok {
					return MensajeConvEnviado{}, reglaConv("plantilla_no_aprobada", "La plantilla no está aprobada en el número de esta conversación")
				}
				if necesitaDatosCliente(pm) && !c.ClienteVerificado {
					return MensajeConvEnviado{}, reglaConv("cliente_sin_confirmar",
						"Esta plantilla lleva datos del cliente de Argos (nombre, código o plan): confirma primero el cliente de la conversación o usa otra plantilla")
				}
				if in.Plantilla.Variables == nil {
					in.Plantilla.Variables = map[string]string{}
				}
				if err := p.validarVariables(in.Plantilla.Variables, m.ahora()); err != nil {
					return MensajeConvEnviado{}, err
				}
				if err := permisoPlantilla(ctx, q, c, !ventana.Abierta); err != nil {
					return MensajeConvEnviado{}, err
				}
				n.tipo, n.plantilla = "plantilla", &p.Codigo
				if n.variables, err = json.Marshal(in.Plantilla.Variables); err != nil {
					return MensajeConvEnviado{}, err
				}
				texto := p.Render(in.Plantilla.Variables)
				n.texto = &texto
			} else if !ventana.Abierta {
				return MensajeConvEnviado{}, reglaConv(MotivoFueraDeVentana,
					"Pasaron más de 24 h desde el último mensaje del cliente: solo se puede mandar una plantilla aprobada")
			}
			if in.AdjuntoID != nil {
				adj, err := adjuntos.DeEntidad(ctx, t, *in.AdjuntoID, EntidadAdjuntosConversacion, strconv.FormatInt(c.ID, 10))
				if err != nil || adj.Estado != adjuntos.EstadoCompleto || !adjuntoDeEmpresa(ctx, q, adj.ID, empresaDeConv(c)) {
					return MensajeConvEnviado{}, reglaConv("adjunto_no_listo", "El adjunto no es de esta conversación o aún no termina de subir")
				}
				if adj.Tamano > MaxAdjuntoSaliente {
					return MensajeConvEnviado{}, reglaConv("adjunto_no_listo", "El adjunto pesa más de 16 MB")
				}
				n.adjunto, n.tipo = in.AdjuntoID, tipoDeMime(adj.Mime)
				n.medidas = medidasPrevias
			}
			if in.RespuestaRapidaID != nil {
				if _, err := q.RespuestaRapidaPorID(ctx, mensajeriabd.RespuestaRapidaPorIDParams{ID: *in.RespuestaRapidaID, Empresa: empresaDeConv(c)}); err != nil {
					return MensajeConvEnviado{}, campoConv("respuestaRapidaId", "No es una respuesta rápida de la empresa", "respuesta_rapida")
				}
			}
			sug, err := sugerenciaParaResponder(ctx, q, c, in.SugerenciaID)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			f, err := m.agregarMensaje(ctx, t, &c, n)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			if err := m.registrarEnvioSugerencia(ctx, t, c, sug, a.usuario, in.Texto, f.ID); err != nil {
				return MensajeConvEnviado{}, err
			}
			antes := c.Estado
			if c.Estado == EstadoConvAbierta {
				c.Estado = EstadoConvEsperando
			}
			asignada := false
			if c.AsignadoA == nil && !a.asistente {
				// Decisión del líder (pendiente del PM): si nadie la tiene, queda con quien responde.
				if _, err := puedeAtender(ctx, t, c, a.usuario); err == nil {
					c.AsignadoA, c.AsignadoEn, asignada = &a.usuario, &ahora, true
				}
			}
			c.EsperaDesde, c.SlaVenceEn, c.SlaAvisado = nil, nil, false
			bot := c
			if c, err = guardarConv(ctx, q, c, antes != c.Estado || asignada); err != nil {
				return MensajeConvEnviado{}, err
			}
			c.BotEsperaEn, c.BotVenceEn, c.BotMotivo, c.BotAtendioEn, c.BotMenu = bot.BotEsperaEn, bot.BotVenceEn, bot.BotMotivo, bot.BotAtendioEn, bot.BotMenu
			if asignada {
				if err := limpiarEspera(ctx, q, &c); err != nil {
					return MensajeConvEnviado{}, err
				}
			}
			if !a.asistente {
				if err := m.tocarActividad(ctx, q, a); err != nil {
					return MensajeConvEnviado{}, err
				}
				// Una persona escribió: el asistente se detiene en esta conversación hasta que se resuelva
				// (§17.8). Si además quedó asignada, la base ya lo dejó detenido.
				if c.AsistenteEstado != nil && *c.AsistenteEstado != AsistenteDetenido {
					if err := q.DetenerAsistente(ctx, c.ID); err != nil {
						return MensajeConvEnviado{}, err
					}
					c.AsistenteEstado = nombrePtr(AsistenteDetenido)
				}
			}
			if asignada {
				if err := t.Emitir("conversacion.asignada", map[string]any{"conversacion_id": c.ID, "empresa_id": c.EmpresaID, "usuario_id": a.usuario,
					"anterior_id": nil, "origen": "responder", "actor_id": a.usuario}); err != nil {
					return MensajeConvEnviado{}, err
				}
			}
			if err := m.emitirEventoConv(ctx, t, c, EventoConvActualizada, nil, nil); err != nil {
				return MensajeConvEnviado{}, err
			}
			if err := m.encolar(ctx, t.Tx, ArgsEnviarMensaje{MensajeID: f.ID}); err != nil {
				return MensajeConvEnviado{}, err
			}
			t.Anotar(map[string]any{"mensaje_id": f.ID, "tipo": f.Tipo})
			ev := map[string]any{"conversacion_id": c.ID, "mensaje_id": f.ID, "empresa_id": c.EmpresaID,
				"autor_id": a.usuarioPtr(), "tipo": f.Tipo, "plantilla": f.Plantilla, "respuesta_rapida_id": f.RespuestaRapidaID}
			if a.asistente {
				ev["automatico"] = AutomaticoAsistente
			}
			if err := t.Emitir("conversacion.mensaje_enviado", ev); err != nil {
				return MensajeConvEnviado{}, err
			}
			ms, err := mensajesConv(ctx, q, []mensajeriabd.MensajeriaConversacionMensaje{f})
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			return MensajeConvEnviado{MensajeConversacion: ms[0]}, nil
		},
	})
}

func nuevoAnotar(m *Modulo) *auditoria.Caso[EntradaNota, MensajeConvEnviado] {
	return auditoria.Nuevo(auditoria.Caso[EntradaNota, MensajeConvEnviado]{
		Accion: "conversaciones.nota", Permiso: nucleo.PermConversacionesResponder,
		AuditarExito: func(r MensajeConvEnviado) bool { return !r.Repetido },
		Logica: func(ctx context.Context, t *auditoria.Tx, in EntradaNota) (MensajeConvEnviado, error) {
			a, err := alcanceConvDe(ctx)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			texto := strings.TrimSpace(in.Texto)
			if texto == "" || in.ID == uuid.Nil {
				return MensajeConvEnviado{}, campoConv("texto", "La nota está vacía", "required")
			}
			q := mensajeriabd.New(t)
			c, err := convVisible(ctx, q, a, in.ConversacionID, true)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			t.FijarEmpresa(empresaDeConv(c))
			t.FijarEntidad("conversacion", c.ID)
			hash := hashContenidoConv(c.ID, &texto, nil, nil)
			if previo, err := repetidoConv(ctx, q, c.ID, in.ID, a, in.IdempotencyKey, hash); err != nil || previo != nil {
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				ms, err := mensajesConv(ctx, q, []mensajeriabd.MensajeriaConversacionMensaje{*previo})
				if err != nil {
					return MensajeConvEnviado{}, err
				}
				return MensajeConvEnviado{MensajeConversacion: ms[0], Repetido: true}, nil
			}
			menciones := []int64{}
			for _, u := range in.Menciones {
				if u == a.usuario || slices.Contains(menciones, u) {
					continue
				}
				if _, _, err := usuarioAtiende(ctx, t, empresaDeConv(c), u); err != nil {
					return MensajeConvEnviado{}, err
				}
				menciones = append(menciones, u)
			}
			n := nuevoMensaje{id: in.ID, direccion: DirNota, tipo: "texto", texto: &texto, autor: &a.usuario, menciones: menciones, hash: hash}
			if in.IdempotencyKey != "" {
				n.clave = &in.IdempotencyKey
			}
			f, err := m.agregarMensaje(ctx, t, &c, n)
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			if err := m.mencionar(ctx, t, c, f.ID, a.usuario, menciones, "mencion"); err != nil {
				return MensajeConvEnviado{}, err
			}
			if _, err := guardarConv(ctx, q, c, false); err != nil {
				return MensajeConvEnviado{}, err
			}
			if err := m.tocarActividad(ctx, q, a); err != nil {
				return MensajeConvEnviado{}, err
			}
			t.Anotar(map[string]any{"mensaje_id": f.ID})
			if err := t.Emitir("conversacion.nota_agregada", map[string]any{"conversacion_id": c.ID, "mensaje_id": f.ID, "empresa_id": c.EmpresaID,
				"autor_id": a.usuario, "menciones": menciones}); err != nil {
				return MensajeConvEnviado{}, err
			}
			ms, err := mensajesConv(ctx, q, []mensajeriabd.MensajeriaConversacionMensaje{f})
			if err != nil {
				return MensajeConvEnviado{}, err
			}
			return MensajeConvEnviado{MensajeConversacion: ms[0]}, nil
		},
	})
}

// mencionar agrega a los usuarios como participantes, les manda el evento del flujo y emite
// conversacion.mencion (para un futuro push).
func (m *Modulo) mencionar(ctx context.Context, t *auditoria.Tx, c mensajeriabd.MensajeriaConversacion, mensaje uuid.UUID, autor int64, usuarios []int64, origen string) error {
	q := mensajeriabd.New(t)
	tipo := EventoConvMencion
	if origen == "guardia" {
		tipo = EventoConvGuardia
	}
	for _, u := range usuarios {
		if _, err := q.InsertarParticipante(ctx, mensajeriabd.InsertarParticipanteParams{ConversacionID: c.ID, UsuarioID: u, Origen: origen}); err != nil {
			return err
		}
		uu := u
		if err := m.emitirEventoConv(ctx, t, c, tipo, &mensaje, &uu); err != nil {
			return err
		}
		if origen == "mencion" {
			if err := t.Emitir("conversacion.mencion", map[string]any{"conversacion_id": c.ID, "mensaje_id": mensaje, "empresa_id": c.EmpresaID,
				"usuario_id": u, "autor_id": autor}); err != nil {
				return err
			}
		}
	}
	return nil
}

// Envío (job mensajeria.enviar_mensaje) --------------------------------------------------------------

// ArgsEnviarMensaje manda un mensaje saliente de una conversación.
type ArgsEnviarMensaje struct {
	MensajeID uuid.UUID `json:"mensaje_id"`
}

// Kind implementa river.JobArgs.
func (ArgsEnviarMensaje) Kind() string { return "mensajeria.enviar_mensaje" }

// InsertOpts: cola de mensajería, 8 intentos, uno por mensaje.
func (ArgsEnviarMensaje) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: Cola, MaxAttempts: 8, UniqueOpts: river.UniqueOpts{ByArgs: true}}
}

type trabajadorMensaje struct {
	river.WorkerDefaults[ArgsEnviarMensaje]
	m  *Modulo
	bd nucleo.BD
}

func (w *trabajadorMensaje) Work(ctx context.Context, job *river.Job[ArgsEnviarMensaje]) error {
	espera, err := w.m.procesarMensaje(ctxSistema(ctx, w.bd), job.Args.MensajeID, job.Attempt >= job.MaxAttempts)
	if err != nil {
		return err
	}
	if espera > 0 {
		return river.JobSnooze(espera)
	}
	return nil
}

type mensajePreparado struct {
	Accion  string        `json:"accion"`
	Espera  time.Duration `json:"espera,omitempty"`
	salida  MensajeSaliente
	adaptad Adaptador
	// empresas que deciden si el envío sale (la de la conversación y la dueña del número).
	empresas []*int64
}

type entradaRegistrarMensaje struct {
	MensajeID uuid.UUID   `json:"mensaje_id"`
	Resultado *Resultado  `json:"resultado,omitempty"`
	Error     *ErrorCanal `json:"error,omitempty"`
	Ultimo    bool        `json:"ultimo"`
}

func nuevoPrepararMensaje(m *Modulo) *auditoria.Caso[uuid.UUID, mensajePreparado] {
	return auditoria.Nuevo(auditoria.Caso[uuid.UUID, mensajePreparado]{
		Accion: "mensajeria.preparar_mensaje", Acceso: auditoria.Autenticado, AuditarExito: func(mensajePreparado) bool { return false },
		Logica: func(ctx context.Context, t *auditoria.Tx, id uuid.UUID) (mensajePreparado, error) {
			q := mensajeriabd.New(t)
			f, err := q.MensajeConversacionParaActualizar(ctx, id)
			if errors.Is(err, pgx.ErrNoRows) {
				return mensajePreparado{Accion: accionNada}, nil
			}
			if err != nil {
				return mensajePreparado{}, err
			}
			if f.EstadoEntrega == nil || *f.EstadoEntrega != EntregaEnCola || f.ProveedorID != nil {
				return mensajePreparado{Accion: accionNada}, nil
			}
			c, err := q.ConversacionClientePorID(ctx, f.ConversacionID)
			if err != nil {
				return mensajePreparado{}, err
			}
			t.FijarEmpresa(empresaDeConv(c))
			canal, err := q.CanalPorID(ctx, c.CanalID)
			if err != nil {
				return mensajePreparado{}, err
			}
			ahora := m.ahora()
			if !canal.Activo {
				return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoRechazado, "el número se desactivó")
			}
			if canal.DesconectadoEn != nil {
				return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoRechazado, "Meta desconectó el número")
			}
			if u, err := usoDe(ctx, q, canal, empresaDeConv(c)); err != nil || !u.activo {
				if err != nil {
					return mensajePreparado{}, err
				}
				return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoRechazado, "prestamo_revocado")
			}
			if canal.PausadoHasta != nil && canal.PausadoHasta.After(ahora) {
				return mensajePreparado{Accion: accionEsperar, Espera: canal.PausadoHasta.Sub(ahora)}, nil
			}
			r, err := m.resueltoDe(ctx, q, canal)
			if err != nil {
				return mensajePreparado{}, err
			}
			// El enlace del Wi-Fi (0.9.0 §12.4) va con su token solo hacia Meta.
			textoMeta, err := m.conTokenEnlace(ctx, q, c.ID, f.Texto, ahora)
			if err != nil {
				return mensajePreparado{}, err
			}
			s := MensajeSaliente{ID: f.ID, Destino: c.Numero, Texto: textoMeta}
			if f.PlantillaWaID != nil {
				// Plantilla de la cuenta: se revisa otra vez (pudo pausarse o perder un dato) y el
				// permiso de contacto, por si quedó retenida.
				if err := permisoPlantilla(ctx, q, c, !ventanaDe(c.UltimoEntranteEn, ahora).Abierta); err != nil {
					var pr *nucleo.Problema
					if errors.As(err, &pr) {
						return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, pr.Codigo(), pr.Detail)
					}
					return mensajePreparado{}, err
				}
				vars := map[string]string{}
				_ = json.Unmarshal(f.Variables, &vars)
				d, motivo, detalle, err := m.directaParaSalir(ctx, q, canal, c, *f.PlantillaWaID, vars)
				if err != nil {
					return mensajePreparado{}, err
				}
				if motivo != "" {
					return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, motivo, detalle)
				}
				s.Texto, s.Directa = nil, d
			} else if f.Plantilla != nil {
				p, ok := PlantillaPorCodigo(*f.Plantilla)
				if !ok {
					return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoRechazado, "plantilla desconocida")
				}
				// Pudo quedar retenida (número pausado): el permiso de contacto se revisa de nuevo.
				if err := permisoPlantilla(ctx, q, c, !ventanaDe(c.UltimoEntranteEn, ahora).Abierta); err != nil {
					var pr *nucleo.Problema
					if errors.As(err, &pr) {
						return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, pr.Codigo(), pr.Detail)
					}
					return mensajePreparado{}, err
				}
				vars := map[string]string{}
				_ = json.Unmarshal(f.Variables, &vars)
				// Los datos del cliente de Argos solo con el cliente confirmado en la conversación: si la
				// plantilla del número los lleva y el cliente no está confirmado, el mensaje falla con su
				// motivo (nunca sale con datos vacíos ni se quitan en silencio).
				cliente, servicio := c.ClienteID, c.ServicioID
				if !c.ClienteVerificado {
					usables, err := m.plantillasDeCanal(ctx, q, canal, "")
					if err != nil {
						return mensajePreparado{}, err
					}
					if pm, ok := usables[p.Codigo]; ok && necesitaDatosCliente(pm) {
						return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoClienteSinConfirmar, "la plantilla lleva datos del cliente y el cliente no está confirmado")
					}
					cliente, servicio = nil, nil
				}
				datos, err := datosParaEnvio(ctx, q, p, vars, empresaDeConv(c), cliente, servicio)
				if err != nil {
					return mensajePreparado{}, err
				}
				s.Texto, s.Plantilla, s.Variables, s.Datos = nil, &p, vars, datos
			}
			if f.Automatico != nil && *f.Automatico == AutomaticoPermisoLlamada {
				// La solicitud de permiso de llamada: interactiva dentro de la ventana; fuera, la plantilla del número.
				s.PermisoLlamada = &PermisoLlamadaSaliente{}
				if !ventanaDe(c.UltimoEntranteEn, ahora).Abierta {
					aj, err := q.VozAjustesCanal(ctx, c.CanalID)
					if err != nil || aj.PlantillaPermiso == nil {
						return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoFueraDeVentana, "sin plantilla de permiso de llamada")
					}
					s.PermisoLlamada.Plantilla, s.PermisoLlamada.Idioma = *aj.PlantillaPermiso, aj.PlantillaPermisoIdioma
				}
			}
			if id := uuidDe(f.AdjuntoID); id != nil {
				datos, adj, err := adjuntos.Contenido(ctx, m.cfg.Almacen, t, *id, EntidadAdjuntosConversacion, strconv.FormatInt(c.ID, 10), MaxAdjuntoSaliente)
				if err != nil {
					return mensajePreparado{Accion: accionNada}, m.fallarMensaje(ctx, t, f, c, MotivoRechazado, "adjunto no disponible")
				}
				s.Medio = &MedioSaliente{Tipo: f.Tipo, Mime: adj.Mime, Nombre: "archivo", Datos: datos}
			}
			return mensajePreparado{Accion: accionEnviar, salida: s, adaptad: r.a, empresas: []*int64{c.EmpresaID, r.empresa()}}, nil
		},
	})
}

// fallarMensaje deja el mensaje fallido (con su motivo) y emite conversacion.mensaje_fallido.
func (m *Modulo) fallarMensaje(ctx context.Context, t *auditoria.Tx, f mensajeriabd.MensajeriaConversacionMensaje, c mensajeriabd.MensajeriaConversacion, motivo, detalle string) error {
	return m.fallarMensajeCon(ctx, t, f, c, motivo, detalle, nil)
}

// codigosFalla: los números del rechazo del proveedor, para guardar junto al mensaje (nil si no hubo).
func codigosFalla(e *ErrorCanal) (status, codigo, subcodigo *int32) {
	if e == nil {
		return nil, nil, nil
	}
	p := func(v int) *int32 {
		if v == 0 {
			return nil
		}
		x := int32(v) //nolint:gosec // códigos HTTP y de Meta: caben de sobra
		return &x
	}
	return p(e.Status), p(e.Codigo), p(e.Subcodigo)
}

// fallarMensajeCon es fallarMensaje con el rechazo del proveedor (sus códigos numéricos se guardan).
func (m *Modulo) fallarMensajeCon(ctx context.Context, t *auditoria.Tx, f mensajeriabd.MensajeriaConversacionMensaje, c mensajeriabd.MensajeriaConversacion, motivo, detalle string, e *ErrorCanal) error {
	d := recortar(detalle, 300)
	p := mensajeriabd.MarcarEnvioMensajeParams{ID: f.ID, EstadoEntrega: EntregaFallido, MotivoFalla: &motivo, DetalleFalla: &d, Intento: 1}
	p.FallaStatus, p.FallaCodigo, p.FallaSubcodigo = codigosFalla(e)
	g, err := mensajeriabd.New(t).MarcarEnvioMensaje(ctx, p)
	if err != nil {
		return err
	}
	t.FijarEntidad("mensaje_conversacion", f.ID)
	t.RegistrarCambios("mensaje_conversacion", f.ID, map[string]any{"estado_entrega": f.EstadoEntrega}, map[string]any{"estado_entrega": g.EstadoEntrega, "motivo": motivo})
	// Una solicitud de permiso de llamada que no salió no cuenta para su límite.
	if f.Automatico != nil && *f.Automatico == AutomaticoPermisoLlamada {
		// (agotados los intentos sin respuesta de Meta, pudo llegar: no se descuenta a ciegas)
		if err := m.solicitudDePermisoFallida(ctx, t, f, c, motivo == MotivoAgotado); err != nil {
			return err
		}
	}
	if err := m.emitirEventoConv(ctx, t, c, EventoConvMensajeActualizad, &f.ID, nil); err != nil {
		return err
	}
	return t.Emitir("conversacion.mensaje_fallido", map[string]any{"conversacion_id": c.ID, "mensaje_id": f.ID, "empresa_id": c.EmpresaID,
		"motivo": motivo, "autor_id": f.AutorID})
}

func nuevoRegistrarMensaje(m *Modulo) *auditoria.Caso[entradaRegistrarMensaje, registrado] {
	return auditoria.Nuevo(auditoria.Caso[entradaRegistrarMensaje, registrado]{
		Accion: "mensajeria.registrar_mensaje", Acceso: auditoria.Autenticado,
		// Un envío normal no deja fila (son muchos); el que cambia el estado del número, sí.
		AuditarExito: func(r registrado) bool { return r.CanalCambio },
		Logica: func(ctx context.Context, t *auditoria.Tx, in entradaRegistrarMensaje) (registrado, error) {
			q := mensajeriabd.New(t)
			f, err := q.MensajeConversacionParaActualizar(ctx, in.MensajeID)
			if err != nil {
				return registrado{}, err
			}
			if f.EstadoEntrega == nil || *f.EstadoEntrega != EntregaEnCola {
				return registrado{}, nil
			}
			c, err := q.ConversacionClientePorID(ctx, f.ConversacionID)
			if err != nil {
				return registrado{}, err
			}
			t.FijarEmpresa(empresaDeConv(c))
			ahora := m.ahora()
			e := in.Error
			switch {
			case in.Resultado != nil:
				p := mensajeriabd.MarcarEnvioMensajeParams{ID: f.ID, EstadoEntrega: EntregaEnviado, ProveedorID: &in.Resultado.ProveedorID, EnviadoEn: &ahora, Intento: 1}
				if in.Resultado.Entregado {
					p.EstadoEntrega, p.EntregadoEn = EntregaEntregado, &ahora
				}
				if _, err := q.MarcarEnvioMensaje(ctx, p); err != nil {
					return registrado{}, err
				}
				limpio, err := m.limpiarRechazoCanal(ctx, t, c.CanalID)
				if err != nil {
					return registrado{}, err
				}
				return registrado{Cambio: true, CanalCambio: limpio}, m.emitirEventoConv(ctx, t, c, EventoConvMensajeActualizad, &f.ID, nil)
			case e != nil && e.Pausar:
				hasta := ahora.Add(time.Hour)
				if err := q.PausarCanal(ctx, mensajeriabd.PausarCanalParams{ID: c.CanalID, PausadoHasta: &hasta}); err != nil {
					return registrado{}, err
				}
				fallthrough
			case e != nil && e.Temporal:
				if in.Ultimo {
					return registrado{Cambio: true}, m.fallarMensajeCon(ctx, t, f, c, MotivoAgotado, e.Detalle, e)
				}
				return registrado{Reintentar: true}, nil
			case e != nil:
				// Meta rechazó el token o el permiso del número: el canal lo dice ya, sin esperar a «Probar».
				marcado, err := m.marcarCanalRechazado(ctx, t, c.CanalID, e)
				if err != nil {
					return registrado{}, err
				}
				return registrado{Cambio: true, CanalCambio: marcado}, m.fallarMensajeCon(ctx, t, f, c, e.Motivo, e.Detalle, e)
			}
			return registrado{}, nil
		},
	})
}

// procesarMensaje corre un intento de envío de un mensaje de conversación.
func (m *Modulo) procesarMensaje(ctx context.Context, id uuid.UUID, ultimo bool) (time.Duration, error) {
	p, err := m.prepararMensaje.Ejecutar(ctx, id)
	if err != nil {
		return 0, err
	}
	switch p.Accion {
	case accionNada:
		return 0, nil
	case accionEsperar:
		return p.Espera, nil
	}
	res, demoCorta, espera := cortarDemo(ctx, p.empresas...)
	if espera > 0 {
		return espera, nil
	}
	var errEnvio error
	if !demoCorta {
		res, errEnvio = p.adaptad.EnviarConversacion(ctx, p.salida)
	}
	in := entradaRegistrarMensaje{MensajeID: id, Ultimo: ultimo}
	var ec *ErrorCanal
	switch {
	case errEnvio == nil:
		in.Resultado = &res
	case errors.As(errEnvio, &ec):
		in.Error = ec
	default:
		in.Error = &ErrorCanal{Motivo: MotivoRechazado, Detalle: "error del canal", Temporal: true}
	}
	r, err := m.registrarMensaje.Ejecutar(context.WithoutCancel(ctx), in)
	if err != nil {
		return 0, err
	}
	if r.Reintentar {
		return 0, errReintentar
	}
	return 0, nil
}
