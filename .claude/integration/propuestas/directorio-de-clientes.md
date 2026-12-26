# Directorio de clientes entre varios Argos: validación y uso desde Iris

Estado: **propuesta para acordar con Argos**. Nada construido.

Pedido del PM (26 dic 2026): buscar en Iris clientes de otros Argos y abrirles tickets. Dijo que Argos ya tenía ese plan, y pidió validarlo y mejorarlo.

Plan revisado: `argos-isp/.claude/integration/contratos/directorio-de-clientes.md` (9 dic 2026), contra el código de Argos 1.48.0 (`0226040`) y de Iris (`main` del 26 dic). La revisión fue de lectura: no se midieron tiempos ni se probó con dos instalaciones.

## 1. Veredicto

**El plan sirve y se mantiene su base:** el directorio vive en un Argos, la búsqueda se reparte a los demás servidores sin copiar datos, y cada uno sigue mandando sobre sus clientes. Encaja con Iris, que admite **un solo conector de Argos activo** (`conectores_activo_uq`): Iris le pregunta a su Argos y ese a los otros. No hace falta conectar Iris a varios Argos.

Antes de construir hay que **corregir seis puntos** (§2) y **agregar los tickets**, que el plan no trata (§3).

## 2. Correcciones al plan

| # | Qué dice el plan | Problema | Corrección |
| --- | --- | --- | --- |
| C1 | Agrupa como la misma persona a quienes tengan la misma huella de NIT o CUI (§7, L4) | Muchos clientes tienen `CF`, y Argos marca otros con `nit_cui_invalido`. Con `CF` se unirían personas que no tienen nada que ver. Además `core.clientes.nit_cui` **no es único**: un NIT de empresa puede tener varias fichas | Sin huella para `cf`, vacío o inválido. NIT de empresa: se muestra «misma empresa», no «misma persona». Coincidir agrupa en pantalla; nunca fusiona |
| C2 | Normaliza el NIT «sin guion ni dígito» (L5) | El dígito verificador es parte del NIT y Argos ya lo valida y guarda. Quitarlo haría otra regla distinta a la del sistema | Usar la misma normalización de `#core/nit_cui` (`limpiarDocumento`), con su dígito. Pasaporte: con país |
| C3 | «No se puede deducir el documento de la huella sin la clave» (L5) | Cierto solo mientras nadie más la tenga: con la clave, los CUI posibles se prueban uno por uno. La huella es un dato personal | La huella y la clave no salen de los servidores Argos: ni al navegador, ni a Iris, ni a registros. A Iris le llega un número de grupo que vale solo para esa búsqueda. La huella lleva versión de clave para poder rotarla |
| C4 | `GET /directorio/buscar?q=` (§3), pero «sin datos en URLs» (§4) | Se contradice. El nombre y el teléfono también son datos personales y quedarían en los registros del proxy | Siempre `POST /directorio/buscar` |
| C5 | Cada nivel se pide «con la identidad de la persona» (§3.1); quien no tiene usuario allá ve hasta `servicios` con la credencial del directorio (§8) | Son dos modelos. Con la credencial, el servidor dueño **no puede comprobar** el permiso de la persona: solo confía en lo que le dicen | Un solo modelo: `resultado`, `básica` y `servicios` van con la credencial del directorio y el actor declarado, solo para auditoría y topes. El servidor dueño limita por empresa, nivel y cantidad. `Detallada` no tiene API: se abre en el panel del dueño con autologin |
| C6 | «Total de servicios y deuda entre servidores» (§7) | Choca con §8: los saldos nunca salen por el directorio | Quitar el total de deuda. Se ve en cada servidor |

Mejoras menores:

- **«Posible mismo cliente» por teléfono** no se puede calcular con los últimos 4 dígitos: hace falta una huella del teléfono ya normalizado (`normalizarTelefono`), con las reglas de C3. Un teléfono compartido en una familia no prueba que sea la misma persona.
- **Reutilizar lo que Argos hizo después del plan:** la búsqueda avanzada del 16 dic (`buscarClientes`, `coincidencias[]`, alcance por empresa) y `destino_seguro.ts` para las URL de los otros servidores.
- **Dejar para después** el motivo de consulta (L7), la bitácora con pantalla propia (P6) y el índice central (D4). La auditoría sí va desde el inicio.

## 3. Lo que falta: buscar y abrir tickets desde Iris

El plan solo menciona a Iris para preguntar «¿este cliente tiene otras fichas?» (D5). El PM necesita buscar **y** atender.

### 3.1 Búsqueda

1. En el buscador de clientes de Iris y al crear un ticket: **«Buscar también en otros Argos»**, solo con el permiso nuevo `clientes.directorio`.
2. Iris llama a **su** Argos con el conector actual y `X-Iris-Actor`; ese Argos pregunta a los demás. Iris nunca guarda credenciales ni direcciones de los otros.
3. Cada resultado dice servidor, empresa, código y estado, con el teléfono enmascarado. Si uno no respondió, se dice cuál y se ofrece «Reintentar»: la lista nunca se presenta como completa.
4. Al elegir uno se pide `básica` y `servicios` en vivo.
5. El NIT/CUI sigue fuera de lo que Iris busca y recibe (contrato 0.8.x). Desde Iris se busca por nombre, teléfono y código.

### 3.2 El ticket

**Un cliente de otro Argos nunca entra en `tickets.cliente_id`.** Ese número se usa en cobros, órdenes, portal, avisos y webhooks, siempre como cliente del Argos conectado: el 25 de otro servidor se tomaría por el 25 de este.

- Tabla nueva `soporte.ticket_cliente_externo`, una fila por ticket: `servidor_id` (UUID estable, no la URL), `servidor_nombre`, `empresa_remota_id` y su nombre, `cliente_remoto_id`, `servicio_remoto_id` (o null), código, nombre, teléfono, dirección, plan, estado y `leido_en`.
- El ticket queda con `cliente_id` y `servicio_id` **null**; una regla de la base impide tener las dos cosas. `empresa_id` es la empresa de Iris que atiende.
- El nombre y el teléfono se copian al contacto del ticket. Así funcionan sin cambios la lista, la búsqueda y las órdenes.
- **Efecto en lo existente (comprobado en el código):** un ticket sin `cliente_id` no se manda a Argos (`mensajeria/webhooks.go`), y crear una orden desde él hereda contacto y zona (`campo/crear_orden.go`).
- **Lo que no se ofrece** con esos clientes: cobros, promesas, activar, cambio de equipo, Wi-Fi, inventario y portal. La pantalla lo dice («Cliente de Servidor Sur · solo atención»).
- **Historial:** los tickets anteriores se buscan por (`servidor_id`, `cliente_remoto_id`).
- **Borrado:** si el servidor dueño responde que ya no existe, se anonimiza la copia, como con las instantáneas.
- **Sin respuesta de los otros Argos:** el ticket se puede crear con el contacto a mano y asociar después.

### 3.3 Visitas técnicas

No hace falta esperarlas para empezar. Como la orden hereda el contacto, una visita **de atención** (dirección, ubicación, fotos, firma) se puede sumar después copiando también las coordenadas. Instalaciones, retiros, materiales y equipos quedan fuera: son del inventario del otro Argos.

## 4. Contrato propuesto (Argos ↔ Iris)

| Pieza | Detalle |
| --- | --- |
| Capacidad | `directorio_clientes: true` en las capacidades de Argos; sin ella, Iris no muestra la opción |
| `POST /directorio/buscar` | `{ q, servidores?[], limite }` → `{ data[], servidores[] { id, nombre, estado: ok \| sin_respuesta \| sin_acceso \| incompatible \| en_pausa } }` |
| `POST /directorio/clientes/leer` | `{ servidor_id, empresa_id, cliente_id, nivel: basica \| servicios }` |
| Permiso del token de Iris | `directorio.buscar`, con tope de nivel `servicios`; nunca saldos, documentos ni credenciales |
| Actor | `X-Iris-Actor` obligatorio. El alcance de servidores y empresas lo aplica Argos al usuario vinculado; sin vínculo, 403 |
| Topes | 3 caracteres mínimos, 20 resultados por servidor, 2 s por servidor y límite por persona y por conector |
| Auditoría | En los dos lados, con el actor y cuántos resultados; nunca el texto buscado |

Los números de versión del contrato se fijan al acordarlo.

## 5. Orden de trabajo

| Fase | Quién | Entrega | Hecho cuando |
| --- | --- | --- | --- |
| **F0** | Los dos | Contrato acordado y maquetas aprobadas por el PM | PR enlazadas en los dos repos |
| **F1** | Argos | Conexión entre servidores, alcances, `buscar` y `leer`, con C1–C6 | Con un servidor caído los demás responden y se avisa; alguien acotado a la empresa B no ve la C |
| **F2** | Iris | «Buscar también en otros Argos» y ticket con cliente externo | Con dos Argos simulados y el **mismo número de cliente** en ambos, ningún ticket, cobro ni aviso se cruza |
| **F3** | Argos | Agrupar por persona y vínculos a mano | Dos clientes `CF` no se agrupan |
| **F4** | Los dos | «Abrir en su Argos» con autologin y visitas de atención | Quien no tiene usuario allá ve el motivo |

F1 y F2 cubren lo que pidió el PM. El plan original ponía el agrupamiento dentro de D1; se mueve a F3 porque no hace falta para atender.

## 6. Pruebas que no pueden faltar

- El mismo `cliente_id` y el mismo `empresa_id` en dos servidores: nada se mezcla.
- Un servidor caído, uno lento, uno con versión distinta y uno con la credencial revocada.
- Alcance por empresa en el directorio **y** en el servidor dueño, quitando cada comprobación por separado.
- `CF`, documento inválido y NIT de empresa con varias fichas.
- Que la huella no aparezca en respuestas a Iris, registros ni auditoría.

## 7. Por decidir

1. **Qué Argos hace de directorio.** Tiene que ser el que está conectado a Iris, o estar conectado con él.
2. **Quién puede buscar en otros Argos** (rol o personas). Por defecto, nadie.
