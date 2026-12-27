package mensajeria

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	"github.com/google/uuid"

	"github.com/HCDestroyer/iris/apps/api/internal/nucleo"
)

// Rutas del teléfono de Iris, E4c (contratos/voz.md §3.12). Handlers delgados.

const descTelefono = " Solo personas con su sesión (panel o app); un token de API o una integración: 404. La contraseña SIP nunca se devuelve. " +
	"Contrato: `.claude/integration/contratos/voz.md` §3.12 (E4c)."

type entradaTelefonoSIPHTTP struct {
	Protocolos string `header:"Sec-WebSocket-Protocol" maxLength:"200" doc:"sip, iris-ticket.<ticket> (el ticket de un solo uso de POST /telefono/abrir; no va en la URL)"`
	Origin     string `header:"Origin" doc:"Si viene, tiene que ser el de IRIS_BASE_URL"`
}

type timbreAccionHTTP struct {
	ID   uuid.UUID `path:"id"`
	Body EntradaRechazarTimbre
	ip   string
}

// Resolve toma la IP remota, ya corregida con los proxies confiables (para el límite por IP).
func (e *timbreAccionHTTP) Resolve(ctx huma.Context) []error {
	e.ip = nucleo.HostDe(ctx.RemoteAddr())
	return nil
}

type grupoAccionHTTP struct {
	nucleo.ConIdempotencia
	ID      int64 `path:"id" minimum:"1"`
	GrupoID int64 `path:"grupoId" minimum:"1"`
	Body    EntradaEditarGrupo
}

type extensionAccionHTTP[T any] struct {
	nucleo.ConIdempotencia
	ID          int64 `path:"id" minimum:"1"`
	ExtensionID int64 `path:"extensionId" minimum:"1"`
	Body        T
}

func (m *Modulo) registrarTelefono(api huma.API) {
	k := m.Centralita.Telefono
	conf, ext := nucleo.PermCentralitaConfigurar, nucleo.PermCentralitaAsignarExtension
	d := func(o huma.Operation, detalle string) huma.Operation {
		o.Description += " " + detalle + descTelefono
		return o
	}
	// Mi teléfono.
	huma.Register(api, d(op("verTelefono", http.MethodGet, "/telefono", "Mi teléfono de Iris", "", http.StatusOK),
		"Sin permiso: es el tuyo. `disponible` y, si no, `motivo`. `puede` (llamar, transferir, recibir) y el límite de hoy."),
		func(ctx context.Context, _ *struct{}) (*cuerpo[TelefonoMio], error) {
			return responder(k.Mio.Ejecutar(ctx, struct{}{}))
		})
	huma.Register(api, d(op("abrirTelefono", http.MethodPost, "/telefono/abrir", "Abrir el teléfono (ticket del WebSocket y TURN)", "",
		http.StatusCreated, http.StatusTooManyRequests, http.StatusServiceUnavailable),
		"Devuelve la ruta del WebSocket, un ticket de un solo uso (30 s, atado a esta sesión, la empresa y la extensión), la identidad SIP (sin "+
			"contraseña) y el TURN con credencial efímera (`politicaIce: relay`). 422 `sin_centralita`, `sin_extension`, `extension_escritorio`, "+
			"`sin_credencial`, `telefono_apagado`; 503 `turn_no_configurado`. 429 `demasiados_intentos` (6 por minuto y persona) y "+
			"`demasiados_rechazos` (la centralita rechazó 3 contraseñas en 10 min: fail2ban; o, con algún rechazo reciente, "+
			"el turno de REGISTER de la centralita lo tiene otro), con `Retry-After`. "+
			"`dispositivo: app` solo marca (no registra ni recibe)."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaAbrirTelefono]) (*cuerpo[SesionTelefono], error) {
			r, err := k.Abrir.Ejecutar(ctx, in.Body)
			if err == nil {
				nucleo.NoRepetible(ctx)
			}
			return responder(r, err)
		})
	huma.Register(api, d(op("guardiaTelefono", http.MethodPost, "/telefono/guardia", "Recibir llamadas en la app", "", http.StatusOK),
		"Sin permiso: es tu extensión. `activa: true` enciende (o renueva por 24 h) la guardia: mientras no tengas el teléfono abierto en el "+
			"panel o en /campo, Iris tiene tu extensión registrada y, cuando entra una llamada, la deja sonando y avisa a tu app con un push "+
			"de alta prioridad (`llamada`, contratos/push.md). Queda atada a esta sesión: al cerrarla se apaga. `activa: false` la apaga. Los "+
			"422 de `abrir`. Evento `telefono.guardia_cambiada` (no en cada renovación)."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaGuardiaTelefono]) (*cuerpo[GuardiaTelefono], error) {
			return responder(k.Guardia.Cambiar.Ejecutar(ctx, in.Body))
		})
	rechazar := op("rechazarTimbre", http.MethodPost, "/telefono/timbres/{id}/rechazar", "Rechazar una llamada que suena en la app", "",
		http.StatusOK, http.StatusNotFound, http.StatusGone, http.StatusTooManyRequests)
	rechazar.Description += " Sin sesión: lo manda el botón «Rechazar» de la notificación con la `clave` que trajo el push de esa llamada " +
		"(solo sirve para rechazar ese timbre mientras suena). La Issabel recibe 486, como «Rechazar» del panel. Sin una clave válida, siempre " +
		"404 `timbre_no_encontrado` (no se auditan; pasadas 60 por minuto en el proceso, las inválidas responden 429 `demasiados_intentos` con " +
		"`Retry-After`, pero una clave válida siempre entra; pasadas 10 claves inválidas en 10 minutos desde una IP, las inválidas de esa IP " +
		"responden 429; la red del compose y los proxies no cuentan); 410 " +
		"`timbre_terminado` solo con la clave correcta y el timbre que ya no suena o venció. Contrato: `.claude/integration/contratos/voz.md` §3.12 (E4c fase 4)."
	huma.Register(api, rechazar,
		func(ctx context.Context, in *timbreAccionHTTP) (*cuerpo[TimbreRechazado], error) {
			in.Body.ID = in.ID
			return responder(m.RechazarTimbrePublico(ctx, in.ip, in.Body))
		})
	sip := d(op("telefonoSIP", http.MethodGet, "/telefono/sip", "WebSocket SIP del teléfono (subprotocolo sip, RFC 7118)", "",
		http.StatusOK, http.StatusForbidden, http.StatusServiceUnavailable),
		"Se abre con los subprotocolos `sip` e `iris-ticket.<ticket>` (el ticket no va en la URL). Iris es el puente con la Issabel: responde los desafíos de autenticación en el servidor, deja marcar solo los destinos de `llamar` "+
			"(o extensiones y grupos de la centralita) y transferir solo a `transferir/destinos`. 403 `ticket_no_valido` u `origen_no_permitido`; 503 "+
			"`centralita_no_responde`. Cierres: 4001 `reemplazada`, 4003 `sin_acceso`, 4008 `limite`, 4502 `centralita_no_responde`.")
	sip.Responses = map[string]*huma.Response{"101": {Description: "Cambio a WebSocket (subprotocolo sip)"}}
	huma.Register(api, sip, func(ctx context.Context, in *entradaTelefonoSIPHTTP) (*huma.StreamResponse, error) {
		tp, err := m.prepararTelefono(ctx, ticketDeProtocolos(in.Protocolos), in.Origin)
		if err != nil {
			return nil, err
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humachi.Unwrap(hctx)
			if r == nil || w == nil {
				tp.cerrar()
				_, _ = k.cerrarConexio.Ejecutar(context.WithoutCancel(ctx), entradaCerrarConexion{ConexionID: tp.cx.id, Motivo: "sin_upgrade"})
				return
			}
			m.atenderTelefono(tp.ctx, w, r, tp, slog.Default())
		}}, nil
	})
	huma.Register(api, d(op("llamarTelefono", http.MethodPost, "/telefono/llamar", "Llamar con tu extensión", nucleo.PermCentralitaLlamar,
		http.StatusCreated, http.StatusConflict, http.StatusNotFound),
		"Uno de `clienteId`, `ticketId`, `ordenId` (con `telefono` opcional), `usuarioId` (un compañero) o `numero` (teclado). El número externo lo "+
			"pone el servidor y solo puede ser de Guatemala (+502 y 8 dígitos que empiezan por 2 a 7); el teclado acepta además extensiones y grupos "+
			"de la centralita. Con el `ticketId` de un cliente de otro servidor Argos, el número es el de su copia y la llamada queda ligada al "+
			"ticket, sin cliente. Devuelve el `destino` que el teléfono marca (60 s) y la llamada en `marcando`. 422 `destino_no_permitido`, "+
			"`sin_contacto`, `limite_llamadas`, los de `abrir`; 409 `llamadas_simultaneas`; 404 si no ves el cliente, el ticket o la orden. Evento "+
			"`llamada.saliente_iniciada`."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaLlamarTelefono]) (*cuerpo[MarcacionTelefono], error) {
			r, err := k.Llamar.Ejecutar(ctx, in.Body)
			if err == nil {
				nucleo.NoRepetible(ctx)
			}
			return responder(r, err)
		})
	huma.Register(api, d(op("llamadaDirecta", http.MethodPost, "/telefono/llamada-directa", "Anotar una llamada desde el celular (orden)",
		nucleo.PermCentralitaLlamar, http.StatusCreated, http.StatusNotFound),
		"«Llamar desde mi celular»: deja la llamada en la orden (`origen: celular`, sin duración ni audio) y devuelve el número para abrir `tel:`. "+
			"No necesita extensión ni cuenta para el límite. 422 `sin_contacto`; 404 si no ves la orden. Evento `llamada.directa_registrada`."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaLlamadaDirecta]) (*cuerpo[LlamadaDirecta], error) {
			return responder(k.Directa.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, d(op("destinosTransferencia", http.MethodGet, "/telefono/transferir/destinos", "A quién se puede transferir",
		nucleo.PermCentralitaTransferir, http.StatusOK),
		"Las personas con extensión de tu empresa (sin ti) y los grupos activos. El teléfono transfiere con REFER solo a estos números."),
		func(ctx context.Context, _ *struct{}) (*cuerpo[DestinosTransferencia], error) {
			return responder(k.Destinos.Ejecutar(ctx, struct{}{}))
		})
	// Relevo de audio (de la instalación).
	rel := m.Relevo
	dr := func(o huma.Operation, detalle string) huma.Operation {
		o.Description += " " + detalle + " El relevo es de toda la instalación: verlo pide `centralita.configurar`; cambiarlo, además `empresas.todas` " +
			"sin límite de alcance (si no, 403). Nunca devuelve el secreto. Contrato: `.claude/integration/contratos/voz.md` §3.12 (E4c, «El relevo de audio»)."
		return o
	}
	huma.Register(api, dr(op("verRelevoTelefono", http.MethodGet, "/centralita/relevo", "El relevo de audio del teléfono", conf, http.StatusOK),
		"La IP de relevo, las URLs que recibe el navegador (las de fábrica salen de IRIS_BASE_URL y del puerto), si hay secreto, los puertos del "+
			"servidor (para el firewall) y el estado del servicio `turn` (`escuchando`, `sin_configurar`, `apagado`, `error` con `motivo`, `no_responde`)."),
		func(ctx context.Context, _ *struct{}) (*cuerpo[RelevoTelefono], error) {
			return responder(rel.Ver.Ejecutar(ctx, struct{}{}))
		})
	huma.Register(api, dr(op("guardarRelevoTelefono", http.MethodPost, "/centralita/relevo", "Configurar el relevo de audio", conf,
		http.StatusOK, http.StatusConflict, http.StatusForbidden),
		"Con `version`. `relayIp`: la IP con que la Issabel ve a Iris. `urls` vacío = las de fábrica. La primera vez Iris genera el secreto. "+
			"Se aplica sin reiniciar. Evento `telefono.relevo_cambiado`."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaRelevo]) (*cuerpo[RelevoTelefono], error) {
			return responder(rel.Guardar.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, dr(op("rotarRelevoTelefono", http.MethodPost, "/centralita/relevo/rotar", "Cambiar el secreto del relevo", conf,
		http.StatusOK, http.StatusConflict, http.StatusForbidden),
		"Con `version`. Iris genera otro secreto; el anterior sigue valiendo 2 × la vida de la credencial (20 min) para que las llamadas en "+
			"curso no pierdan el audio. Evento `telefono.relevo_cambiado` (`secreto_rotado`)."),
		func(ctx context.Context, in *cuerpoHTTP[EntradaRotarRelevo]) (*cuerpo[RelevoTelefono], error) {
			r, err := rel.Rotar.Ejecutar(ctx, in.Body)
			if err == nil {
				nucleo.NoRepetible(ctx)
			}
			return responder(r, err)
		})
	// Administración.
	huma.Register(api, d(op("telefonoCentralita", http.MethodPost, "/centralitas/{id}/telefono", "Configurar el teléfono de Iris", conf,
		http.StatusOK, http.StatusConflict, http.StatusNotFound),
		"Con `version`. Cambiar puerto, ruta, huella o dominio apaga el teléfono y borra la última prueba. `audioIp` (la IP de audio de la "+
			"Issabel, la única a la que el relevo manda audio de la empresa), `audioPuertoMin`/`audioPuertoMax` (rtp.conf) y `relevoMaxAsignaciones` "+
			"se aplican al relevo sin reiniciar; `audioIp` vacía apaga el teléfono. Evento `centralita.telefono_cambiado`."),
		func(ctx context.Context, in *centralitaAccionHTTP[EntradaTelefonoCentralita]) (*cuerpo[Centralita], error) {
			in.Body.ID = in.ID
			return responder(k.Configurar.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, d(op("probarTelefonoCentralita", http.MethodPost, "/centralitas/{id}/telefono/probar", "Probar el WSS de la centralita", conf,
		http.StatusOK, http.StatusNotFound),
		"Abre el WSS y manda un OPTIONS sin credenciales: `ok`, `huella_distinta`, `no_es_sip` o `no_conecta`, con la huella para compararla. Sin datos "+
			"(o con los guardados) usa la huella fijada y, si pasa, deja `probadoEn` sin subir `version` (probar no es configurar: el formulario abierto sigue pudiendo guardar). Evento `centralita.telefono_probado`."),
		func(ctx context.Context, in *centralitaAccionHTTP[EntradaProbarTelefono]) (*cuerpo[PruebaTelefono], error) {
			in.Body.ID = in.ID
			r, err := k.Probar.Ejecutar(ctx, in.Body)
			if err == nil {
				nucleo.NoRepetible(ctx)
			}
			return responder(r, err)
		})
	for _, a := range []struct {
		id, ruta, resumen string
		caso              func(context.Context, EntradaCambioTelefono) (Centralita, error)
	}{
		{"activarTelefono", "activar", "Encender el teléfono de Iris", k.Activar.Ejecutar},
		{"desactivarTelefono", "desactivar", "Apagar el teléfono de Iris", k.Desactivar.Ejecutar},
	} {
		huma.Register(api, d(op(a.id, http.MethodPost, "/centralitas/{id}/telefono/"+a.ruta, a.resumen, conf, http.StatusOK, http.StatusConflict, http.StatusNotFound),
			"Con `version`. Encender exige una prueba del WSS que pasó (422 `sin_probar`), la IP de audio de la Issabel (422 `sin_ip_audio`), el "+
				"relevo de audio listo (422 `turn_no_configurado`) y que el servidor no lo tenga apagado (422 `apagado_en_servidor`). Apagar "+
				"corta las conexiones de la empresa (4003). Evento `centralita.telefono_cambiado`."),
			func(ctx context.Context, in *centralitaAccionHTTP[EntradaCambioTelefono]) (*cuerpo[Centralita], error) {
				in.Body.ID = in.ID
				return responder(a.caso(ctx, in.Body))
			})
	}
	huma.Register(api, d(op("gruposCentralita", http.MethodGet, "/centralitas/{id}/grupos", "Grupos de la centralita", conf, http.StatusOK, http.StatusNotFound),
		"Grupos de timbrado y colas de Issabel a los que se puede transferir."),
		func(ctx context.Context, in *centralitaIDHTTP) (*cuerpo[ListaGrupos], error) {
			return responder(k.Grupos.Ejecutar(ctx, EntradaVerCentralita{ID: in.ID}))
		})
	huma.Register(api, d(op("crearGrupoCentralita", http.MethodPost, "/centralitas/{id}/grupos", "Agregar un grupo", conf,
		http.StatusOK, http.StatusConflict, http.StatusNotFound), "409 `grupo_existente`. Evento `grupo_centralita.creado`."),
		func(ctx context.Context, in *centralitaAccionHTTP[EntradaCrearGrupo]) (*cuerpo[GrupoCentralita], error) {
			in.Body.CentralitaID = in.ID
			return responder(k.CrearGrupo.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, d(op("editarGrupoCentralita", http.MethodPost, "/centralitas/{id}/grupos/{grupoId}/actualizar", "Editar un grupo", conf,
		http.StatusOK, http.StatusConflict, http.StatusNotFound), "Con `version`. 409 `grupo_existente`. Evento `grupo_centralita.actualizado`."),
		func(ctx context.Context, in *grupoAccionHTTP) (*cuerpo[GrupoCentralita], error) {
			in.Body.CentralitaID, in.Body.GrupoID = in.ID, in.GrupoID
			return responder(k.EditarGrupo.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, d(op("telefonoExtension", http.MethodPost, "/centralitas/{id}/extensiones/{extensionId}/telefono", "Tipo y credencial SIP de una extensión",
		ext, http.StatusOK, http.StatusNotFound),
		"`navegador` exige `sipUsuario` (de fábrica la extensión) y `sipSecreto` la primera vez o al cambiar el usuario (422 `clave_requerida`); "+
			"`escritorio` borra la credencial. La contraseña se guarda cifrada y nunca se devuelve. Cualquier cambio corta la conexión de esa persona. "+
			"Evento `extension.telefono_cambiado`."),
		func(ctx context.Context, in *extensionAccionHTTP[EntradaTelefonoExtension]) (*cuerpo[Extension], error) {
			in.Body.CentralitaID, in.Body.ExtensionID = in.ID, in.ExtensionID
			return responder(k.Extension.Ejecutar(ctx, in.Body))
		})
	huma.Register(api, d(op("probarRegistroExtension", http.MethodPost, "/centralitas/{id}/extensiones/{extensionId}/probar-registro", "Probar registro",
		ext, http.StatusOK, http.StatusNotFound, http.StatusTooManyRequests),
		"REGISTER de consulta (sin Contact: no agrega ni quita registros) con la credencial guardada: `ok`, `credenciales`, `huella_distinta`, "+
			"`no_conecta` o `sin_credencial`. Con `ok` deja `sipProbadoEn` (y borra `sipRechazadoEn`); con `credenciales`, `sipRechazadoEn`. "+
			"Evento `extension.registro_probado`. Para no cebar fail2ban: 429 `credencial_rechazada` si la Issabel ya rechazó esta "+
			"contraseña y no se escribió otra (30 min); 429 `demasiados_rechazos` si la centralita juntó 3 contraseñas rechazadas en 10 min "+
			"(en pruebas o en el puente); y 429 `demasiados_intentos` pasadas 3 pruebas por minuto de la extensión o 10 de "+
			"la centralita. Un solo REGISTER de prueba a la vez por centralita: la otra recibe 429 `prueba_en_curso` (o "+
			"`demasiados_rechazos` si la centralita tiene rechazos en la ventana) con `Retry-After: 10`. Todos con `Retry-After`. Solo marca la contraseña que se probó (si mientras tanto se guardó otra, esa queda igual)."),
		func(ctx context.Context, in *extensionAccionHTTP[struct{}]) (*cuerpo[PruebaRegistro], error) {
			r, err := k.ProbarReg.Ejecutar(ctx, EntradaProbarRegistro{CentralitaID: in.ID, ExtensionID: in.ExtensionID})
			if err == nil {
				nucleo.NoRepetible(ctx)
			}
			return responder(r, err)
		})
}

// ticketDeProtocolos saca el ticket del subprotocolo iris-ticket.<ticket> (o "").
func ticketDeProtocolos(v string) string {
	for _, p := range strings.Split(v, ",") {
		if t, ok := strings.CutPrefix(strings.TrimSpace(p), ProtocoloTicket); ok && t != "" && len(t) <= 64 {
			return t
		}
	}
	return ""
}
