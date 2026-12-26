package nucleo

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"time"

	nucleobd "github.com/HCDestroyer/iris/apps/api/internal/nucleo/bd"
	"github.com/HCDestroyer/iris/apps/api/internal/nucleo/contexto"
)

// CabeceraIdempotencia es el nombre de la cabecera (CLAUDE.md §6).
const CabeceraIdempotencia = "Idempotency-Key"

// CabeceraRepetida marca una respuesta servida desde nucleo.idempotencia.
const CabeceraRepetida = "Idempotent-Replayed"

// ConIdempotencia se embebe en la entrada de las operaciones que cambian estado para que la
// cabecera quede documentada en el OpenAPI. La aplica MiddlewareIdempotencia.
type ConIdempotencia struct {
	IdempotencyKey string `header:"Idempotency-Key" maxLength:"255" doc:"Clave de idempotencia: con la misma clave y el mismo cuerpo se devuelve la misma respuesta; con otro cuerpo, 422"`
}

// OpcionesIdempotencia configura el middleware.
type OpcionesIdempotencia struct {
	// Vigencia de una clave (24 h por defecto).
	Vigencia time.Duration
	// Tamaño máximo del cuerpo que se acepta con clave (1 MiB por defecto).
	MaxCuerpo int64
	// Reclamo: una clave que sigue en_proceso después de este tiempo se puede retomar (el
	// proceso cayó entre el COMMIT y guardar la respuesta). 2 min por defecto: más que el
	// WriteTimeout del servidor (60 s), para no retomar una petición que sigue viva.
	Reclamo time.Duration
	// Claves HMAC del hash de la petición (ClavesIdempotencia): con la primera se escribe; las
	// demás (la anterior durante una rotación) solo se usan para comparar. Vacía = una clave
	// aleatoria del proceso (desarrollo sin IRIS_CLAVE_CIFRADO).
	Claves []ClaveIdempotencia
	Log    *slog.Logger
	// Omitir: peticiones cuya Idempotency-Key aplica el propio caso de uso (no se guarda ni se
	// repite la respuesta aquí). Lo usa la mensajería (§6.2 y §6.4 del contrato con Argos): repetir
	// la clave devuelve el estado actual del aviso, no la respuesta guardada.
	Omitir func(*http.Request) bool
	// Regla: ajustes de una ruta que habla con otro sistema por contrato (nil o que devuelve nil =
	// los de siempre). La usa POST /integraciones/argosisp/prospectos (contrato con Argos 0.10.0
	// §3.6): clave de 30 días, huella con X-Iris-Empresa y X-Iris-Actor y el código del contrato.
	Regla func(*http.Request) *ReglaIdempotencia
}

// ReglaIdempotencia cambia, para una ruta, la vigencia de la clave, lo que entra en la huella y el
// código del 422 de una clave reutilizada.
type ReglaIdempotencia struct {
	// Vigencia de la clave (0 = la del middleware).
	Vigencia time.Duration
	// Cabeceras que entran en la huella junto con el método, la ruta y el cuerpo (en este orden;
	// ausente = vacía).
	Cabeceras []string
	// CodigoReutilizada: el código del 422 (por defecto idempotencia_reutilizada).
	CodigoReutilizada string
	// MaxCuerpo: tamaño máximo del cuerpo para esta ruta (0 = el del middleware). Lo usa el portal
	// de Argos (contrato 0.9.0 §11.6: hasta 3 adjuntos de 10 MB en multipart).
	MaxCuerpo int64
	// Transitorio: respuestas que no son el resultado de la operación (un tope por minuto, un
	// conector apagado): liberan la clave como un 5xx, y repetir la misma petición la ejecuta. Solo
	// si ningún caso de la petición confirmó con efectos: después de un efecto, se guardan.
	// codigo es lo que sigue a urn:iris:problema: en el type del problem+json ("" si no lo es).
	Transitorio func(status int, codigo string) bool
}

// PrimeraRegla combina reglas de idempotencia: vale la primera que no sea nil.
func PrimeraRegla(reglas ...func(*http.Request) *ReglaIdempotencia) func(*http.Request) *ReglaIdempotencia {
	return func(r *http.Request) *ReglaIdempotencia {
		for _, f := range reglas {
			if x := f(r); x != nil {
				return x
			}
		}
		return nil
	}
}

// codigoProblema: el código del type de un problem+json ("" si el cuerpo no lo es).
func codigoProblema(cuerpo []byte) string {
	var p struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(cuerpo, &p) != nil {
		return ""
	}
	return (&Problema{Type: p.Type}).Codigo()
}

// rutaConCabeceras: la ruta que entra en la huella, con las cabeceras de la regla.
func (r *ReglaIdempotencia) rutaConCabeceras(req *http.Request, ruta string) string {
	if r == nil || len(r.Cabeceras) == 0 {
		return ruta
	}
	var b bytes.Buffer
	b.WriteString(ruta)
	for _, c := range r.Cabeceras {
		fmt.Fprintf(&b, "\n%s: %s", http.CanonicalHeaderKey(c), req.Header.Get(c))
	}
	return b.String()
}

type claveNoRepetible int

// NoRepetible marca la respuesta en curso como no repetible: lleva un secreto (el valor de un
// token, un secreto TOTP) que no debe quedar guardado en nucleo.idempotencia. La clave se
// consume igual, pero sin cuerpo: repetirla responde 409 idempotencia_no_repetible. La llama el
// handler cuando la operación terminó bien; sin Idempotency-Key no hace nada.
func NoRepetible(ctx context.Context) {
	if marca, ok := ctx.Value(claveNoRepetible(0)).(*bool); ok {
		*marca = true
	}
}

// GuardarEnLugar guarda v (en JSON) en nucleo.idempotencia en vez de la respuesta que recibe quien
// llama: para respuestas con datos personales que después hay que poder borrar. Repetir la clave no
// repite la acción y devuelve v con el mismo status. Sin Idempotency-Key no hace nada.
func GuardarEnLugar(ctx context.Context, v any) {
	m, ok := ctx.Value(claveMarcasEjecucion(0)).(*marcasEjecucion)
	if !ok {
		return
	}
	b, err := json.Marshal(v)
	if err != nil {
		b = []byte("{}") // nunca la respuesta completa
	}
	m.enLugar = b
}

type claveMarcasEjecucion int

// marcasEjecucion: qué pasó con los casos de uso de la petición (lo marcan auditoria.Caso).
type marcasEjecucion struct {
	autorizacionFallida bool   // un caso respondió 401/403/… antes de ejecutar su lógica
	confirmado          bool   // algún caso confirmó su transacción
	conEfectos          bool   // algún caso confirmó su transacción y auditó o emitió eventos
	enLugar             []byte // GuardarEnLugar: lo que se guarda en vez de la respuesta
	externo             int    // llamadas a otro sistema con una operación que no es idempotente (EfectoExterno, LlamadaExterna)
}

// conEfecto: algo de la petición pudo cambiar estado (aquí o en otro sistema).
func (m *marcasEjecucion) conEfecto() bool { return m.conEfectos || m.externo > 0 }

// EfectoExterno marca que la petición va a llamar a otro sistema con una operación que no es
// idempotente allá (crear una plantilla en Meta, p. ej.). Se llama justo antes de esa llamada. Si
// después la petición falla con un 5xx, no se sabe si el otro sistema la aplicó: la clave no se
// libera (repetirla podría hacerla dos veces) y queda 'incierta'; repetirla responde 409
// idempotencia_resultado_incierto. Sin Idempotency-Key no hace nada.
func EfectoExterno(ctx context.Context) {
	if m, ok := ctx.Value(claveMarcasEjecucion(0)).(*marcasEjecucion); ok {
		m.externo++
	}
}

// LlamadaExterna corre llamar marcada con EfectoExterno, salvo que falle sin haber enviado la
// petición (PeticionNoEnviada: el nombre no resolvió o la conexión se rechazó): entonces el otro
// sistema no recibió nada y la marca se quita, para que un 5xx libere la clave como siempre.
func LlamadaExterna(ctx context.Context, llamar func() error) error {
	m, _ := ctx.Value(claveMarcasEjecucion(0)).(*marcasEjecucion)
	if m != nil {
		m.externo++
	}
	err := llamar()
	if m != nil && PeticionNoEnviada(err) {
		m.externo--
	}
	return err
}

// PeticionNoEnviada: el error es de antes de enviar la petición (DNS o conexión que no se
// estableció). Cualquier otro error de red (plazo agotado, conexión cortada a media respuesta, TLS)
// no lo es: la petición pudo llegar.
func PeticionNoEnviada(err error) bool {
	if err == nil {
		return false
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return true
	}
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "dial"
}

// AutorizacionFallida marca que un caso de uso se rechazó en la autorización, antes de ejecutar
// nada (sin credenciales, sin permiso, re-autenticación requerida, empresa por elegir). Si
// ningún caso de la petición se confirmó, la clave de idempotencia se libera: repetirla tras
// corregir la causa ejecuta la acción en vez de devolver el rechazo guardado.
func AutorizacionFallida(ctx context.Context) {
	if m, ok := ctx.Value(claveMarcasEjecucion(0)).(*marcasEjecucion); ok {
		m.autorizacionFallida = true
	}
}

// CasoConfirmado marca que un caso de uso de la petición confirmó su transacción (ya no se
// libera la clave aunque otro caso falle en la autorización). conEfectos: además auditó o emitió
// eventos; entonces un 408 o un 429 posterior ya no libera la clave (la acción tuvo efectos).
func CasoConfirmado(ctx context.Context, conEfectos bool) {
	if m, ok := ctx.Value(claveMarcasEjecucion(0)).(*marcasEjecucion); ok {
		m.confirmado = true
		m.conEfectos = m.conEfectos || conEfectos
	}
}

// nuevaReserva: token al azar de la reserva de una clave (columna reserva).
func nuevaReserva() []byte {
	b := make([]byte, 16)
	_, _ = rand.Read(b) // crypto/rand.Read no falla (desde Go 1.24)
	return b
}

// claveDeActor separa las claves por credencial: cada token tiene las suyas (dos tokens del
// mismo usuario no comparten claves ni respuestas) y la sesión las del usuario.
func claveDeActor(a contexto.Actor) string {
	if a.TokenID != 0 {
		return fmt.Sprintf("token:%d", a.TokenID)
	}
	if a.Tipo == contexto.ActorCliente {
		// El actor cliente no es un usuario (ID 0): sus claves son por cliente y empresa.
		return fmt.Sprintf("cliente:%d:%d", a.EmpresaID, a.ClienteID)
	}
	return fmt.Sprintf("%s:%d", a.Tipo, a.ID)
}

// MiddlewareIdempotencia aplica Idempotency-Key a POST, PUT, PATCH y DELETE:
//
//   - misma clave, mismo método, ruta y cuerpo → la misma respuesta guardada (status y cuerpo),
//     con la cabecera Idempotent-Replayed: true;
//   - misma clave con otra petición → 422 idempotencia_reutilizada;
//   - misma clave mientras la primera sigue en curso → 409 idempotencia_en_proceso;
//   - si la primera respondió 5xx sin efectos, o un caso de uso la rechazó en la autorización antes de
//     ejecutar nada (401, 403, empresa por elegir; nucleo.AutorizacionFallida) sin que otro caso
//     de la petición se confirmara, la clave se libera y se puede reintentar;
//   - un 408 o un 429 se responde solo ANTES de cualquier efecto (un tope, «todavía no»): libera la
//     clave mientras ningún caso de la petición haya confirmado con efectos (auditó o emitió
//     eventos). Después de un efecto, un 408 o 429 se guarda como cualquier 4xx: el reintento con la
//     misma clave repite la respuesta y no la acción;
//   - si la primera sigue en_proceso después de Reclamo (el proceso cayó entre el COMMIT y
//     guardar la respuesta, o tarda más que Reclamo), la misma petición la retoma con un token de
//     reserva nuevo y se ejecuta de nuevo. La que perdió la reserva ya no la libera ni la completa
//     (liberar y completar comparan el token). Riesgo residual: la acción puede correr dos veces;
//     los casos de uso lo toleran con version, unicidad o reglas de estado (un 409/422 en el
//     reintento);
//   - si la respuesta llevaba un secreto (NoRepetible), no se guarda su cuerpo y repetir la
//     clave responde 409 idempotencia_no_repetible;
//   - un 5xx después de un efecto (un caso confirmó con efectos, o EfectoExterno) no libera la clave:
//     queda 'incierta' y repetirla responde 409 idempotencia_resultado_incierto;
//   - si la fila se guardó con una clave HMAC que el servidor ya no conoce (se rotó
//     IRIS_CLAVE_CIFRADO y se quitó la anterior), no se puede comparar: 422
//     idempotencia_no_verificable (no se ejecuta otra vez a ciegas).
//
// El cuerpo se guarda como HMAC-SHA256 con clave del servidor, nunca como hash plano (puede
// llevar contraseñas): ver idempotencia_hash.go.
//
// Las claves son por credencial (claveDeActor): dos usuarios, o dos tokens, pueden usar la
// misma. Las peticiones anónimas no se guardan (la respuesta podría servirse a otro). Va
// después de la autenticación y de ConBD.
func MiddlewareIdempotencia(op OpcionesIdempotencia) func(http.Handler) http.Handler {
	if op.Vigencia <= 0 {
		op.Vigencia = 24 * time.Hour
	}
	if op.MaxCuerpo <= 0 {
		op.MaxCuerpo = 1 << 20
	}
	if op.Reclamo <= 0 {
		op.Reclamo = 2 * time.Minute
	}
	if op.Log == nil {
		op.Log = slog.Default()
	}
	if len(op.Claves) == 0 {
		op.Claves = []ClaveIdempotencia{ClaveIdempotenciaAleatoria()}
	}
	actual := op.Claves[0]
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			clave := r.Header.Get(CabeceraIdempotencia)
			if clave == "" || !metodoConEstado(r.Method) || (op.Omitir != nil && op.Omitir(r)) {
				next.ServeHTTP(w, r)
				return
			}
			ctx := r.Context()
			actor := contexto.ActorDe(ctx)
			if actor.Tipo == contexto.ActorAnonimo {
				next.ServeHTTP(w, r)
				return
			}
			if len(clave) > 255 {
				EscribirProblema(w, Validacion(ErrorCampo{Field: CabeceraIdempotencia, Message: "Máximo 255 caracteres", Rule: "maxLength"}))
				return
			}
			bd := BDDe(ctx)
			if bd == nil {
				EscribirProblema(w, ErrorInterno())
				return
			}

			var regla *ReglaIdempotencia
			if op.Regla != nil {
				regla = op.Regla(r)
			}
			maxCuerpo := op.MaxCuerpo
			if regla != nil && regla.MaxCuerpo > 0 {
				maxCuerpo = regla.MaxCuerpo
			}
			cuerpo, err := io.ReadAll(io.LimitReader(r.Body, maxCuerpo+1))
			if err != nil {
				EscribirProblema(w, SolicitudInvalida("No se pudo leer el cuerpo"))
				return
			}
			if int64(len(cuerpo)) > maxCuerpo {
				EscribirProblema(w, NuevoProblema(http.StatusRequestEntityTooLarge, "cuerpo_muy_grande",
					"Cuerpo demasiado grande", "El cuerpo excede el máximo admitido con Idempotency-Key"))
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(cuerpo))

			ruta := r.URL.RequestURI()
			vigencia := op.Vigencia
			if regla != nil && regla.Vigencia > 0 {
				vigencia = regla.Vigencia
			}
			huella := regla.rutaConCabeceras(r, ruta)
			hash := actual.hashPeticion(r.Method, huella, cuerpo)

			q := nucleobd.New(bd)
			claveActor := claveDeActor(actor)
			bdCtx := context.WithoutCancel(ctx)

			if _, err := q.BorrarIdempotenciaExpirada(bdCtx, nucleobd.BorrarIdempotenciaExpiradaParams{Actor: claveActor, Clave: clave}); err != nil {
				op.Log.ErrorContext(ctx, "idempotencia: limpiar clave expirada", "err", err)
			}
			// La reserva lleva un token propio: liberar y completar solo tocan la fila si sigue siendo
			// esta petición la que la tiene (otra puede retomarla pasado Reclamo).
			reserva := nuevaReserva()
			filas, err := q.ReservarIdempotencia(bdCtx, nucleobd.ReservarIdempotenciaParams{
				Actor: claveActor, Clave: clave, Metodo: r.Method, Ruta: ruta,
				HashPeticion: hash, HashClaveID: actual.id, ExpiraEn: time.Now().Add(vigencia), Reserva: reserva,
			})
			if err != nil {
				op.Log.ErrorContext(ctx, "idempotencia: reservar clave", "err", err)
				EscribirProblema(w, ErrorInterno())
				return
			}

			if filas == 0 {
				previa, err := q.ObtenerIdempotencia(bdCtx, nucleobd.ObtenerIdempotenciaParams{Actor: claveActor, Clave: clave})
				if err != nil {
					op.Log.ErrorContext(ctx, "idempotencia: leer clave", "err", err)
					EscribirProblema(w, ErrorInterno())
					return
				}
				igual, verificable := compararPeticion(op.Claves, previa.HashFormato, previa.HashClaveID, previa.HashPeticion, r.Method, huella, cuerpo)
				if !op.responderPrevia(ctx, w, q, previa, igual, verificable, hash, actual.id, reserva, regla, vigencia) {
					return
				}
				// Clave abandonada en en_proceso: esta petición la retomó y se ejecuta.
				op.Log.WarnContext(ctx, "idempotencia: clave en proceso abandonada; se ejecuta de nuevo", "actor", claveActor)
			}

			noRepetible := false
			marcas := &marcasEjecucion{}
			r = r.WithContext(context.WithValue(context.WithValue(ctx, claveNoRepetible(0), &noRepetible), claveMarcasEjecucion(0), marcas))
			grabadora := &grabadora{ResponseWriter: w, status: http.StatusOK}
			defer func() {
				// Ante un pánico la clave se libera, salvo que ya hubiera un efecto (un caso confirmó con
				// efectos o se llamó a otro sistema): entonces queda 'incierta', como con un 5xx. El
				// pánico sigue su camino.
				if rec := recover(); rec != nil {
					if marcas.conEfecto() {
						status := int32(http.StatusInternalServerError)
						_, _ = q.CompletarIdempotencia(bdCtx, nucleobd.CompletarIdempotenciaParams{Actor: claveActor, Clave: clave, Estado: "incierta",
							Status: &status, Reserva: reserva})
					} else {
						_, _ = q.LiberarIdempotencia(bdCtx, nucleobd.LiberarIdempotenciaParams{Actor: claveActor, Clave: clave, Reserva: reserva})
					}
					panic(rec)
				}
			}()
			next.ServeHTTP(grabadora, r)

			// 5xx, un 408 o 429 sin efectos, un rechazo de autorización sin nada ejecutado o un rechazo
			// transitorio de la regla de la ruta: la clave se libera.
			//
			// Regla del 408 y el 429: solo se responden ANTES de cualquier efecto. Dicen «todavía no»
			// (un tope, como demasiados_tickets o meta_limite): no son el resultado de la operación, y el
			// panel y el kit reintentan con la misma clave (claveTrasErrorPorOmision de
			// @iris/ui/idempotencia). Si se guardaran, ese reintento repetiría el 429 aunque el tope ya
			// hubiera bajado. Si un caso de la petición ya confirmó con efectos (auditó o emitió eventos,
			// auditoria.Caso), el 408 o 429 no se cree: la respuesta se guarda como cualquier 4xx y el
			// reintento con la misma clave la repite en vez de volver a ejecutar lo ya hecho.
			// Lo mismo vale para los rechazos transitorios de la regla de una ruta (ReglaIdempotenciaPortal,
			// la de registrar en Argos): después de un efecto, ya no liberan la clave.
			tope := grabadora.status == http.StatusRequestTimeout || grabadora.status == http.StatusTooManyRequests
			deRegla := regla != nil && regla.Transitorio != nil && grabadora.status >= 400 &&
				regla.Transitorio(grabadora.status, codigoProblema(grabadora.cuerpo.Bytes()))
			transitorio := (tope || deRegla) && !marcas.conEfectos
			// Un 5xx después de un efecto (un caso que confirmó con efectos, o una llamada a otro sistema
			// marcada con EfectoExterno) no libera la clave: la acción pudo hacerse. Queda 'incierta', sin
			// cuerpo, y repetir la clave responde 409 idempotencia_resultado_incierto.
			incierta := grabadora.status >= 500 && marcas.conEfecto()
			if !incierta && (grabadora.status >= 500 || transitorio || (marcas.autorizacionFallida && !marcas.confirmado && grabadora.status >= 400)) {
				filas, err := q.LiberarIdempotencia(bdCtx, nucleobd.LiberarIdempotenciaParams{Actor: claveActor, Clave: clave, Reserva: reserva})
				if err != nil {
					op.Log.ErrorContext(ctx, "idempotencia: liberar clave", "err", err)
				} else if filas == 0 {
					op.Log.WarnContext(ctx, "idempotencia: la clave la retomó otra petición; no se libera", "actor", claveActor)
				}
				return
			}
			status := int32(grabadora.status) //nolint:gosec // códigos HTTP caben en int32
			tipo := grabadora.Header().Get("Content-Type")
			completa := nucleobd.CompletarIdempotenciaParams{
				Actor: claveActor, Clave: clave, Estado: "completa", Status: &status, ContentType: &tipo, Respuesta: grabadora.cuerpo.Bytes(),
			}
			switch {
			case incierta:
				completa.Estado, completa.ContentType, completa.Respuesta = "incierta", nil, nil
			case noRepetible:
				completa.Estado, completa.ContentType, completa.Respuesta = "no_repetible", nil, nil
			}
			if marcas.enLugar != nil && completa.Respuesta != nil && grabadora.status < 400 {
				completa.Respuesta = marcas.enLugar
			}
			completa.Reserva = reserva
			if filas, err := q.CompletarIdempotencia(bdCtx, completa); err != nil {
				op.Log.ErrorContext(ctx, "idempotencia: guardar respuesta", "err", err)
			} else if filas == 0 {
				op.Log.WarnContext(ctx, "idempotencia: la clave la retomó otra petición; no se guarda esta respuesta", "actor", claveActor)
			}
		})
	}
}

// responderPrevia responde a una clave ya reservada. Devuelve true solo si la clave estaba
// abandonada en en_proceso y esta petición (la misma) la retomó: entonces hay que ejecutarla.
func (op OpcionesIdempotencia) responderPrevia(ctx context.Context, w http.ResponseWriter, q *nucleobd.Queries,
	previa nucleobd.NucleoIdempotencium, igual, verificable bool, hash, idClave, reserva []byte, regla *ReglaIdempotencia, vigencia time.Duration,
) bool {
	switch {
	case !verificable:
		// La fila es de una clave HMAC que ya no se conoce: no se sabe si es la misma petición.
		// Ejecutarla de nuevo podría repetir la acción (lo que la idempotencia evita): 422.
		EscribirProblema(w, NuevoProblema(http.StatusUnprocessableEntity, "idempotencia_no_verificable",
			"Clave de idempotencia no verificable",
			"La clave se usó antes de un cambio de la clave del servidor y no se puede comparar la petición; "+
				"revisa si la operación ya se hizo y, si no, repítela con otra Idempotency-Key"))
	case !igual:
		codigo := "idempotencia_reutilizada"
		if regla != nil && regla.CodigoReutilizada != "" {
			codigo = regla.CodigoReutilizada
		}
		EscribirProblema(w, NuevoProblema(http.StatusUnprocessableEntity, codigo,
			"Clave de idempotencia reutilizada",
			"La clave ya se usó con otra petición (método, ruta o cuerpo distintos)"))
	case previa.Estado == "incierta":
		EscribirProblema(w, Conflicto("idempotencia_resultado_incierto",
			"La operación con esta clave falló después de empezar a aplicarse y puede que se haya hecho; "+
				"revisa el resultado antes de repetirla con otra clave"))
	case previa.Estado == "no_repetible":
		EscribirProblema(w, Conflicto("idempotencia_no_repetible",
			"La operación ya se hizo con esta clave, pero su respuesta llevaba un secreto que no se guarda; "+
				"consulta el recurso creado o usa otra clave"))
	case previa.Estado == "en_proceso":
		ahora := time.Now()
		filas, err := q.ReclamarIdempotencia(context.WithoutCancel(ctx), nucleobd.ReclamarIdempotenciaParams{
			Actor: previa.Actor, Clave: previa.Clave, HashPeticion: hash, HashClaveID: idClave, HashPrevio: previa.HashPeticion,
			Antes: ahora.Add(-op.Reclamo), ExpiraEn: ahora.Add(vigencia), Reserva: reserva,
		})
		if err != nil {
			op.Log.ErrorContext(ctx, "idempotencia: retomar clave", "err", err)
			EscribirProblema(w, ErrorInterno())
			return false
		}
		if filas == 1 {
			return true
		}
		EscribirProblema(w, Conflicto("idempotencia_en_proceso",
			"Una petición con esta clave sigue en curso; vuelve a intentar en unos segundos"))
	default:
		if previa.ContentType != nil && *previa.ContentType != "" {
			w.Header().Set("Content-Type", *previa.ContentType)
		}
		w.Header().Set(CabeceraRepetida, "true")
		status := http.StatusOK
		if previa.Status != nil {
			status = int(*previa.Status)
		}
		w.WriteHeader(status)
		_, _ = w.Write(previa.Respuesta)
	}
	return false
}

func metodoConEstado(m string) bool {
	return m == http.MethodPost || m == http.MethodPut || m == http.MethodPatch || m == http.MethodDelete
}

// grabadora copia status y cuerpo de la respuesta mientras se escribe.
type grabadora struct {
	http.ResponseWriter
	status   int
	escribio bool
	cuerpo   bytes.Buffer
}

func (g *grabadora) WriteHeader(status int) {
	if !g.escribio {
		g.status = status
		g.escribio = true
	}
	g.ResponseWriter.WriteHeader(status)
}

func (g *grabadora) Write(b []byte) (int, error) {
	if !g.escribio {
		g.escribio = true
	}
	g.cuerpo.Write(b)
	return g.ResponseWriter.Write(b)
}

// Unwrap permite a http.ResponseController llegar al writer original.
func (g *grabadora) Unwrap() http.ResponseWriter { return g.ResponseWriter }
