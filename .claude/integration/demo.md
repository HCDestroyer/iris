# Integración del agente «demo»

Dueño de: `apps/api/internal/nucleo/demo`, `apps/api/cmd/iris` (comando `iris demo`, PRs siguientes),
`docs/runbooks/demo.md` e `infra/demo/`.

## Ganchos en carpetas de otros frentes

Cortes por empresa de prueba (docs/runbooks/demo.md §1.2); sin la marca, nada cambia:

- I1 · `integracion/outbox.go` (marca `historia_demo`), `nucleo/servidor/middleware.go` (la cabecera
  `X-Request-Id` no puede traer `demo-historia:`), `nucleo/identidad/empresas.go` (`demo` en
  `EmpresaResumen`), `integracion/pendientes/procesar.go` (`OperacionesEquipos`),
  `integracion/argos/atencion_asistente.go` (reconexión temporal). Migración del schema `demo` y las
  columnas `nucleo.empresas.demo*` e `integracion.outbox.historia_demo`; sqlc y OpenAPI regenerados.
- `mensajeria`: `demo_envio.go`, `conv_envio.go`, `envio.go`, `voz_salientes.go`,
  `telefono_llamar.go`, `webhooks.go`, `whatsapp_cloud.go` (destino ficticio); `demo_graph.go` (la
  Graph API de llamadas envuelta: aceptar, rechazar, colgar, comprobar y escribir ajustes se simulan en
  una empresa demo), `voz_entrante.go` (`canalGraphDe` recibe la base y anota el corte de la dueña
  del número y de la llamada), `voz_modelo.go` y `probar_canal.go` («Probar»: 422 `empresa_demo`).
- Relectura de empresas (contrato 0.18.0 §2.5): `integracion/argos/empresas_releer.go` (caso
  `integraciones.releer_empresas`, botón y webhook de empresa desconocida), `sincronizacion.go` (etapa
  `empresas`), `contrato.go` (job del contrato), `webhook.go`, `estado.go` (retiradas en el estado);
  `nucleo/permisos.go` (`integraciones.releer_empresas`, solo admin), `nucleo/identidad`
  (`EmpresasAccesibles` sin retiradas, 422 `empresa_retirada` al escribir en una), `nucleo/contexto`
  (`Empresas.Retirada`), `nucleo/demo` (`Cortar` también corta una retirada; `Decidir` separa la retirada), `soporte` (cron de SLA y
  buzones sin retiradas) y `apps/web` (Integraciones → Argos: «Releer empresas» y las retiradas).
  Migración `empresas_retiro` (`nucleo.empresas.activa`, `retirada_en`, `retirada_motivo` e
  `integracion.conectores.empresas_releidas_en`). Frenos del retiro (revisión de seguridad de la PR
  #430): migración `empresas_retiro_frenos` (`integracion.conectores.empresas_retiro_pendiente`,
  `empresas_retiro_pendiente_en`, `empresas_releer_error_en` y `nucleo.empresas.demo_quitada_en`).
  Segunda revisión (rediseño del freno): **la relectura automática solo agrega y actualiza; nunca saca
  una empresa del alcance ni retira ninguna** (lo que saldría queda en «retiro pendiente de confirmar»);
  solo el botón confirmado por un administrador con alcance global (`todasGlobal`, 403 si no) saca del
  alcance y retira (solo las de origen `argos`; una manual solo sale del alcance), con los ids del plan en
  `confirmar_retiro` (query `1,4` o cuerpo JSON); 409 `plan_cambiado` (extensión `porConfirmar` en
  `nucleo.Problema`) y 409 `ultima_empresa_real`; nunca con la lista vacía, sin activas ni paginada.
  `EmpresasParaReleer` trae `demo`. El NIT vacío de Argos no borra el de Iris y la relectura por webhook
  espera 1 min tras un error.
- `nucleo/demo`: `Decidir` (sale, `CorteDemo`, `CorteRetirada`) y `EsperaRetirada`: los envíos en cola de
  una empresa retirada se posponen (River snooze) y nunca quedan enviados ni entregados
  (`mensajeria/demo_envio.go`, `mensajeria/envio.go` antes de reservar el aviso, `soporte/correo_salida.go`,
  `notificaciones/correo.go` y `enviar.go`). Seguimiento de la #430: las acciones que se rechazan
  (llamadas, «Probar», reconexión) y la Graph API de llamadas también usan `Decidir` (retirada: 422
  `empresa_retirada` o error temporal, nunca simulado); `Cortar` ya no se usa fuera de pruebas. Si la
  retirada es la dueña del número y no la empresa activa («Probar», comprobar o configurar las llamadas,
  llamar por un número prestado): 422 `canal_empresa_retirada`, que `apps/web` no trata como problema de
  empresa (no olvida la activa; `cliente.test.ts`).
- `nucleo/identidad` (sin cambios): el saneo de `internal/demo` usa `QuitarEmpresaUsuario` para dejar a los
  usuarios demo solo en la empresa demo (`usuario.empresa_quitada`).
- `integracion/pendientes/procesar.go`: con la marca ilegible el pendiente se pospone sin gastar
  intentos (`marca_demo_ilegible`); el de una empresa retirada, también (`empresa_retirada`, todas las
  operaciones) y la relectura que la reactiva lo devuelve a la cola (`ReanudarPendientesEmpresa`). Las de
  equipos de una empresa demo siguen terminales con `empresa_demo`. Consulta nueva `PosponerPendiente`.
- `nucleo/permisos_demo.go` y `nucleo/identidad/semilla.go`: roles `<rol>_demo` (`nucleo.RolesDemo`,
  `PermitidoEnDemo`) que la semilla crea como los roles base; `nucleo/servidor/servidor_test.go` cuenta
  los roles del sistema con ellos.
- `mensajeria/en_linea.go` (siembra de la bandeja): `ProcesarEntrante` (el job
  `mensajeria.procesar_entrante`, antes solo en `export_test.go`), `EnviarMensajeConv` (un intento del
  job `mensajeria.enviar_mensaje`) y `FijarRecibirLlamadas` (lo que hace POST
  `/llamadas/recibir/encender|apagar`). Uso interno de `iris demo`, sin cambiar validaciones ni
  comportamiento. `whatsapp_cloud.go`: un destino ficticio es `ErrorCanal{numero_invalido}` (falla de
  una vez, sin reintentos).
- `notificaciones`: `demo.go`, `correo.go`, `enviar.go`.
- I2 · `soporte/correo_salida.go` y `soporte/correo/smtp.go` (destino ficticio).
- I3 · `packages/ui` (`FranjaDemo`) y `apps/web` (encabezado del panel y de `/campo`); I4 ·
  `apps/movil` (`InsigniaDemo`, sesión y encabezado).

Regla para quien agregue una salida nueva: pregunta `demo.Decidir` con la empresa del envío antes de
abrir la conexión (demo: no sale y puede darse por hecho; retirada: se pospone y nunca se da por hecho) (con la marca ilegible, reintenta) y rechaza `demo.RechazarFicticio`; con su prueba
de dos empresas.

## Pedidos

- **Argos §15 y §2.5 (0.18.0, espejado en `contratos/argosisp.md`):** `es_demo` del canje y del
  enlace enciende la marca, y la lectura nueva `GET /api/v1/integraciones/iris/empresas` está
  implementada en Iris (etapa `empresas`, job del contrato, «Releer empresas», webhook de una empresa
  desconocida, retiro sin borrar y reactivación). Iris la usa con cualquier Argos (404 = sin la ruta) y
  sigue informando 0.15.0 en `PUT /integraciones/iris/contrato`. **Pendiente en Argos:** `es_demo` en
  `empresas[]` del canje (§1.3); mientras tanto Iris lo toma de la relectura.
- **Argos (cerrado en argos-isp#491):** datos ficticios (+44 de Ofcom para ficción,
  `@argos-demo.invalid`, NIT `99…`, CUI del municipio 99). Iris los reconoce en `nucleo/demo` y usa
  los mismos rangos para lo suyo.
