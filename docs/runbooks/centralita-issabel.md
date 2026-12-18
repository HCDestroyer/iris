# Centralita Issabel: preparar Issabel 5 para Iris (E4a, solo lectura; E4c, el teléfono de Iris)

Para quien administra la centralita. Centralita de referencia: **Issabel 5** (issabel-pbx 5.0.0-4,
IssabelPBX 2.12.0-5) sobre Rocky Linux 8.10 con **Asterisk 18.19.0**. Contrato: `.claude/integration/
contratos/voz.md` §2.10 y §3.12.
El teléfono de Iris (sección 9) se probó también de punta a punta con una **Issabel 4 (FreePBX) con Asterisk
18.19.0** en producción; lo que hizo falta ahí está en 9.0, 9.3.1–9.3.3, 9.4.2, 9.5 y 9.7.

En la parte de solo lectura (pasos 1–8) Iris **solo escucha**: no marca, no graba, no cambia nada en Issabel. Se conecta al AMI (Asterisk
Manager Interface) **cifrado** en el puerto **5039**, con un usuario que solo puede leer los eventos
de llamadas y el registro de llamadas (CDR). Cuando suena la extensión de alguien de tu equipo, a esa
persona le sale en Iris una ventana con el cliente.

Los comandos van en inglés, tal como son; se corren como `root` en el servidor de Issabel.

## 1. Cómo llega Iris a la centralita

El AMI **nunca** se abre a internet. Elige una:

- **VPN o túnel** entre el servidor de Iris y la oficina (WireGuard o IPsec). Es lo recomendado.
- **IP fija de Iris** con una regla en el firewall de Issabel que solo deje entrar esa IP al 5039.

Anota la IP con la que Iris llega a Issabel (en los ejemplos, `10.20.0.9`).

## 2. Certificado para el AMI cifrado (TLS)

Si Issabel ya tiene un certificado (el de la interfaz web sirve), úsalo. Si no, uno autofirmado:

```sh
mkdir -p /etc/asterisk/keys
openssl req -x509 -newkey rsa:2048 -nodes -days 1825 \
  -keyout /etc/asterisk/keys/ami.key -out /etc/asterisk/keys/ami.crt -subj "/CN=issabel-ami"
chown asterisk:asterisk /etc/asterisk/keys/ami.*
chmod 600 /etc/asterisk/keys/ami.key
```

Huella SHA-256 del certificado (la vas a comparar con la que muestra Iris al probar):

```sh
openssl x509 -in /etc/asterisk/keys/ami.crt -noout -fingerprint -sha256
```

## 3. Encender el AMI cifrado

En `/etc/asterisk/manager.conf`, sección `[general]` (en IssabelPBX los cambios propios van en
`manager_custom.conf` cuando el archivo lo regenera la interfaz; revisa cuál incluye tu instalación):

```ini
[general]
enabled = yes
tlsenable = yes
tlsbindaddr = 0.0.0.0:5039
tlscertfile = /etc/asterisk/keys/ami.crt
tlsprivatekey = /etc/asterisk/keys/ami.key
```

El AMI sin cifrar (5038) puede seguir para la propia Issabel, pero **solo en `127.0.0.1`**; Iris no
lo acepta.

## 4. Usuario AMI de solo lectura para Iris

En `/etc/asterisk/manager_custom.conf` (o «PBX › Configuración avanzada › Usuarios AMI» si tu
versión lo ofrece):

```ini
[iris_lectura]
secret = (una contraseña larga, solo para Iris)
deny = 0.0.0.0/0.0.0.0
permit = 10.20.0.9/255.255.255.255
read = call,cdr
write =
eventfilter = !Event: RTCP*
eventfilter = !Event: VarSet
eventfilter = !Event: Newexten
```

- `read = call,cdr` y **`write =` vacío**: Iris comprueba al probar y en cada conexión que el usuario
  no pueda ejecutar acciones de escritura. Mira la clase de cada acción que el AMI le permite: con
  cualquiera de `system`, `call`, `originate`, `config`, `command`, `agent`, `user`, `dtmf`, `agi`,
  `message`, `aoc`, `cc`, `test` (o `all`) en `write`, Iris no se enciende. Iris no necesita ninguna clase de escritura: deja
  `write =` vacío (ni siquiera `reporting`).
- `permit`: solo la IP de Iris.
- Los `eventfilter` quitan eventos que Iris no usa (menos tráfico).

## 5. Linkedid en el registro de llamadas (CDR)

Iris une los eventos de una llamada por su **Linkedid**. Para que el CDR por AMI lo traiga, en
`/etc/asterisk/cdr_manager.conf`:

```ini
[general]
enabled = yes

[mappings]
linkedid => LinkedID
```

Sin esto Iris usa el `UniqueID` del canal de origen (funciona en la mayoría de las llamadas, pero la
duración de algunas transferencias puede quedar incompleta).

## 6. Recargar

```sh
asterisk -rx "manager reload"
asterisk -rx "module reload cdr_manager.so"
asterisk -rx "manager show settings"
asterisk -rx "manager show user iris_lectura"
```

`manager show settings` debe decir `TLS enable: Yes` y `TLS Bind address: 0.0.0.0:5039`.

## 7. Firewall de Issabel

En **Security › Firewall**, agrega una regla que permita **TCP 5039 solo desde la IP de Iris** (o
desde la red de la VPN) y deja el resto cerrado. Desde otra máquina fuera de la VPN, el puerto debe
verse cerrado:

```sh
nc -zv <ip-publica-de-issabel> 5039   # esperado: falla
```

## 8. En Iris

1. **Administración › Integraciones › Centralita › Conectar**: nombre, dirección (la IP de Issabel en
   la VPN), usuario `iris_lectura` y su contraseña.
2. **Probar conexión**: compara la huella que muestra Iris con la del paso 2. Si no es la misma, no
   sigas (alguien está en medio).
3. Guardar y encender. El estado debe pasar a «Conectada».
4. **Extensiones**: asigna a cada persona su extensión (como aparece en Issabel). Solo a ellas les
   sale la ventana; Iris descarta los eventos de las demás extensiones sin guardarlos.

### Varias empresas con la misma Issabel

La centralita y sus extensiones son de **una empresa** (la activa en el selector del panel). Si varias empresas
comparten la Issabel, cada una tiene su propia centralita en Iris, con el mismo host, puerto y usuario AMI:

1. Una vez, en la primera empresa, conecta la centralita como arriba (pasos 1 a 4).
2. En cada empresa nueva, con el selector en esa empresa, abre **Centralita** (dice «*empresa* no tiene
   centralita») y elige **Copiar la conexión de otra empresa** (hay que operar en las dos y tener
   `centralita.configurar`). El servidor crea la centralita con host, puerto, usuario y huella ya
   confirmada, y vuelve a cifrar la contraseña del AMI atada a la fila nueva: **la contraseña no viaja al
   navegador**, no sale en respuestas, auditoría ni eventos, y la centralita de origen no cambia. Queda apagada.
3. **Probar conexión** y **Encender**, y asigna las extensiones de esa empresa (cada empresa las suyas; la
   misma persona puede tener una extensión en cada una, o ninguna).

Cada centralita abre su propia conexión al AMI: es normal ver una sesión de `iris_lectura` por empresa. Si
rotas la contraseña en la Issabel, cámbiala en cada empresa (no hay enlace entre las copias). El teléfono de
Iris no se copia: cada empresa lo prueba y lo enciende (la IP de audio compartida, como en 9.5).

## Qué hace Iris con cada tipo de canal

- Teléfono de una extensión (`PJSIP/201-0000001a` o `SIP/201-0000001a`): es lo único de donde Iris
  saca una extensión.
- Colas y grupos de timbrado (`Local/201@from-queue-…;1` y `;2`): Iris ignora el canal Local y espera
  el que marca al teléfono (`PJSIP/201-…`) con el mismo Linkedid: la ventana sale a quienes de verdad
  les suena el teléfono, una sola vez por persona.
- Llamadas internas (de un teléfono a otro, o con un número de 2 a 7 dígitos): se ignoran.
- Una entrante que nadie contestó («motivo cuando no suena»): de cada extensión que sonó, Iris guarda el
  `DialStatus` del `DialEnd` (BUSY, NOANSWER, CANCEL, CHANUNAVAIL, CONGESTION…; otro valor queda como
  «otro») y la causa Q.850 del `Hangup` de su canal (17 ocupado, 19 no contestó, 21 rechazada…). No lo
  interpreta: BUSY no distingue otra llamada, No molestar ni un rechazo. Si la Issabel no manda esos
  eventos al usuario `iris_lectura` (`read = call` los incluye), la llamada queda «Sin respuesta» sin
  detalle. Iris no lee el estado de registro de las extensiones.
- Salientes desde el teléfono de escritorio: se guardan **solo si el número es de un cliente**, sin
  ventana. Las personales no quedan en Iris.

## Si algo falla

| Lo que ves en Iris | Qué revisar |
| --- | --- |
| «No se pudo conectar» | VPN o ruta hasta la IP; `tlsenable` y el 5039; firewall; usuario y contraseña |
| «Este usuario puede hacer cambios» | `write =` vacío en `iris_lectura` y `manager reload` |
| «El certificado de la centralita cambió» | Si renovaste el certificado, compara la huella nueva y confírmala; si no, avisa: puede haber alguien en medio |
| «Sin conexión desde …» | Iris reintenta sola. Las llamadas de ese rato **no** quedan en Iris |

## 9. El teléfono de Iris (E4c): contestar y llamar desde el panel y la app

Contrato: `.claude/integration/contratos/voz.md` §3.12, «E4c». **Iris es el puente**: el navegador y la
app hablan solo con Iris; Iris abre la conexión SIP con la Issabel por WSS (8089) y responde la contraseña
SIP en el servidor (nunca llega al navegador). El audio va siempre por el relevo TURN de Iris: la Issabel
solo habla con la IP de Iris, nunca con internet. Esta parte es aparte de la de solo lectura (1–8): el
teléfono funciona con o sin el AMI encendido, pero con el AMI la ventana con el cliente sale también en
las llamadas del teléfono y la duración de cada llamada sale del CDR.

Los ejemplos de esta sección usan IPs de ejemplo: el servidor de Iris en `10.20.0.9`, la Issabel en
`10.20.0.5`, la red interna `10.20.0.0/24`, el dominio público de Iris `iris.ejemplo.com` con la IP pública
`203.0.113.10`, el prefijo de salida `9` y la extensión `201`. Cámbialos por los tuyos.

### 9.0 Lista de verificación de punta a punta (en este orden)

Es lo que hizo falta para dejar funcionando el teléfono de Iris con una Issabel real (Issabel 4 / FreePBX con
Asterisk 18.19.0). Sigue los pasos en este orden y no pases al siguiente hasta que el comando de comprobación
dé lo esperado. Los comandos van en la consola de la Issabel salvo donde dice otra cosa.

| # | Paso | Cómo se comprueba | Esperado |
| --- | --- | --- | --- |
| 1 | WSS en el 8089 (9.1) | `asterisk -rx "http show status"` | `HTTPS Server Enabled and Bound to 0.0.0.0:8089` |
| 2 | Transporte WSS de PJSIP (9.2) | `asterisk -rx "pjsip show transports"` | `transport-wss` con `wss` |
| 3 | `websocket_enabled=no` en `chan_sip` y **reinicio completo** de Asterisk (9.2.1) | `asterisk -rx "module show like websocket"` | `res_pjsip_transport_websocket.so` en **Running**; en `grep -n "res_pjsip_transport_websocket" /var/log/asterisk/full \| tail` no hay un «declined to load» seguido de un «Loaded» |
| 4 | Extensión **PJSIP** de la persona, con **Context = from-iris** (9.3) | `asterisk -rx "pjsip show endpoints" \| grep 201` | la extensión aparece |
| 5 | Sus dos bloques en `/etc/asterisk/pjsip_custom_post.conf`: `[201](+type=endpoint)` con `webrtc`, `rewrite_contact`, `force_rport`, `rtp_symmetric` y `[201](+type=aor)` con `max_contacts = 1` y `remove_existing = yes` (9.3) | `grep -n -A8 "^\[201\]" /etc/asterisk/pjsip_custom_post.conf` | los dos bloques, cada uno con su `(+type=…)` |
| 6 | Recargar | `asterisk -rx "pjsip reload"` y luego `grep -n -B3 "Could not create an object of type 'endpoint'" /var/log/asterisk/full \| tail -20` | ningún error nuevo de la `201` |
| 7 | Que la extensión cargó como WebRTC | `asterisk -rx "pjsip show endpoint 201" \| grep -E "webrtc\|media_use_received_transport\|media_encryption\|context"` | `webrtc: yes`, `media_use_received_transport: true`, `media_encryption: dtls`, `context: from-iris` |
| 8 | El contexto `from-iris` restringido (9.3.1) | `asterisk -rx "dialplan show from-iris"` | solo las líneas de la guía (`_9[2-7]XXXXXXX` y `_XX` … `_XXXXXX`) |
| 9 | fail2ban no banea a Iris (9.4.1) | `fail2ban-client get asterisk ignoreip` | incluye la IP de Iris |
| 10 | En el servidor de Iris: firewall del relevo y, si hace falta, reenvío del 3478 (9.5) | desde una PC de la red: `Test-NetConnection 10.20.0.9 -Port 3478` | `TcpTestSucceeded : True` |
| 11 | En Iris: WSS, audio, relevo (con las URLs internas y públicas si aplica) y la confirmación de la guía (9.6) | la pantalla Teléfono | relevo **Funcionando**, teléfono encendido |
| 12 | En Iris: la extensión tipo **En Iris** con su contraseña y **Probar registro** (9.6) | en la Issabel, con el teléfono de Iris abierto: `asterisk -rx "pjsip show contacts"` | `201/sip:201@10.20.0.9:<puerto>;transport=ws` en **Avail** |
| 13 | Llamada de prueba: a otra extensión y a un número de Guatemala | si algo falla, la traza de 9.7.2 | INVITE → 200 → ACK, y BYE al colgar |

**Por qué el `(+type=…)` del paso 5 no es opcional.** En Issabel, la extensión, su AOR y su autenticación son
tres secciones con el mismo nombre (`[201]`). Un `[201](+)` a secas se pega a la primera, que es el *endpoint*;
si el bloque lleva una opción de otro tipo (por ejemplo `max_contacts`, que es del AOR), Asterisk no la
reconoce y **descarta la extensión entera**: desaparece de `pjsip show endpoints`, «Probar registro» falla y
nadie le puede llamar. Lo mismo pasa si pones en `(+type=endpoint)` una opción del AOR, o al revés. El log lo
dice justo antes de la línea «Could not create an object of type 'endpoint'»:

```sh
grep -n -B3 "Could not create an object of type 'endpoint'" /var/log/asterisk/full | tail -20
#   «Could not find option suitable for category '201' named 'max_contacts'»: falta el filtro o la opción está en el bloque equivocado
```

### 9.1 WSS en la Issabel (8089)

En `/etc/asterisk/http.conf` (o en `http_custom.conf` si tu instalación lo incluye):

```ini
[general]
enabled = yes
bindaddr = 127.0.0.1
bindport = 8088
tlsenable = yes
tlsbindaddr = 0.0.0.0:8089
tlscertfile = /etc/asterisk/keys/ami.crt
tlsprivatekey = /etc/asterisk/keys/ami.key
```

Puede ser el mismo certificado del AMI (paso 2) u otro. Su huella (la compararás con la que muestra Iris):

```sh
openssl x509 -in /etc/asterisk/keys/ami.crt -noout -fingerprint -sha256
asterisk -rx "module reload http"
asterisk -rx "http show status"     # HTTPS Server Enabled and Bound to 0.0.0.0:8089
```

### 9.2 Transporte WSS de PJSIP

En `/etc/asterisk/pjsip_custom.conf` (o en «Asterisk SIP Settings › PJSIP» si tu versión ofrece WSS):

```ini
[transport-wss]
type = transport
protocol = wss
bind = 0.0.0.0
```

Y en `/etc/asterisk/rtp.conf`: `icesupport = yes` y el rango de audio (`rtpstart = 10000`, `rtpend = 20000`).
No hace falta STUN: el navegador siempre llega por el TURN de Iris.

### 9.2.1 «Wrong password» con la contraseña correcta: `chan_sip` atiende el WebSocket

**Síntoma.** «Probar registro» dice que la centralita no aceptó la contraseña, y en la consola de Asterisk
(`asterisk -rvvv`) aparece `chan_sip.c: Registration from '<sip:9901@…>' failed … - Wrong password`, aunque la
contraseña sea idéntica a la de la extensión PJSIP. `asterisk -rx "sip show peer 9901"` dice «Peer 9901 not found».

**Causa.** Solo un módulo puede atender el protocolo WebSocket `sip`. Si `chan_sip` lo toma,
`res_pjsip_transport_websocket.so` queda en **Not Running**, y `chan_sip` rechaza con «Wrong password» a toda
extensión PJSIP (no distingue «no existe» de «contraseña mala»). Se comprueba con:

```sh
asterisk -rx "module show like websocket"   # res_pjsip_transport_websocket.so debe estar Running
```

**Arreglo** (probado en Asterisk 18 de Issabel; no toca las extensiones normales de `chan_sip`):

```sh
echo "websocket_enabled=no" >> /etc/asterisk/sip_general_custom.conf
asterisk -rx "core restart when convenient"   # reinicio completo de Asterisk (corta las llamadas en curso)
asterisk -rx "module show like websocket"     # después del reinicio: Running
```

**Reinicia Asterisk completo; no uses `module load res_pjsip_transport_websocket.so` con Asterisk encendido.**
Si el módulo se negó a cargar al arrancar (porque `chan_sip` tenía el WebSocket) y luego se carga a mano, queda
registrado **dos veces** el transporte `ws` de PJSIP. El registro y las respuestas funcionan, pero todo lo que
Asterisk inicia hacia el teléfono de Iris (OPTIONS, llamadas entrantes, BYE) busca el `ws` viejo y falla con
`PJSIP_EUNSUPTRANSPORT` (9.7.1). `pjsip reload` y `module reload` no lo arreglan. Hace falta reiniciar.

Si después del reinicio el módulo sigue en «Not Running», revisa `/var/log/asterisk/full` (por ejemplo un
`noload` en `/etc/asterisk/modules.conf`). Después, **Probar registro** en Iris. Cada intento fallido cuenta para fail2ban: antes, 9.4.1.

### 9.3 Una extensión PJSIP por persona que usa el teléfono de Iris

En **PBX › Extensiones**, una extensión **PJSIP** propia para el teléfono de Iris de cada persona (no la del
teléfono de escritorio: así no se mezclan). **El número de la extensión es su usuario SIP** (en Iris,
«usuario SIP» se deja vacío o igual a la extensión). Su contraseña (*secret*) es la que vas a escribir
**una vez** en Iris. Lo demás va en `/etc/asterisk/pjsip_custom_post.conf`, en **dos bloques** (uno para la
extensión, *endpoint*, y otro para su registro, *AOR*):

```ini
[201](+type=endpoint)
webrtc = yes                 ; DTLS-SRTP, ICE, AVPF y rtcp_mux
allow = !all,opus,ulaw
direct_media = no
rewrite_contact = yes        ; guarda el Contact con la IP y el puerto reales de la conexión de Iris
force_rport = yes            ; responde a la IP y el puerto de donde llegó el mensaje, no a los del Via
rtp_symmetric = yes          ; manda el audio a donde llega el audio (el relevo de Iris)
context = from-iris          ; el contexto restringido de 9.3.1 (en la extensión: «Context» = from-iris)

[201](+type=aor)
max_contacts = 1
remove_existing = yes
```

**Importante: escribe el filtro `(+type=endpoint)` y `(+type=aor)`, no `(+)` a secas.** En Issabel, la extensión,
su AOR y su autenticación son tres secciones con el mismo nombre (`[201]`). Un `(+)` sin filtro se pega a la
primera, que es el *endpoint*. `max_contacts` y `remove_existing` son opciones del AOR: el *endpoint* no las
conoce, Asterisk **descarta la extensión entera** y `pjsip show endpoint 201` dice «Unable to find object».
El error sale en el log:

```sh
grep -n -B3 "Could not create an object of type 'endpoint'" /var/log/asterisk/full | tail -20
#   «Could not find option suitable for category '201' named 'max_contacts' …»: falta el filtro (+type=…)
#   «You cannot request automatically generated certificates (dtls_auto_generate_cert) and also specify a
#    certificate file (dtls_cert_file)»: ver el párrafo siguiente
#   «Error parsing <opción>=<valor> at line N of <archivo>»: un valor mal escrito en esa línea
```

**El certificado DTLS.** Issabel suele poner `dtls_cert_file` y `dtls_private_key` en las extensiones WebRTC.
Compruébalo con `grep -rn "dtls_cert_file" /etc/asterisk/pjsip*.conf`. **Si la extensión tiene certificado, no
agregues `dtls_auto_generate_cert`**: las dos juntas hacen que Asterisk descarte la extensión. Agrega
`dtls_auto_generate_cert = yes` en el bloque del *endpoint* solo si no tiene `dtls_cert_file`.

Después de guardar el archivo:

```sh
grep -n "pjsip_custom_post" /etc/asterisk/pjsip.conf   # debe estar incluido
asterisk -rx "pjsip reload"
asterisk -rx "pjsip show aor 201" | grep -E "max_contacts|remove_existing"   # 1 y true
```

`rewrite_contact`, `force_rport` y `rtp_symmetric` son lo habitual con WebRTC: el teléfono de Iris se anuncia
con un `Contact` de mentira (`sip:9901@<azar>.invalid;transport=ws`, como todo navegador) y la Issabel solo
puede alcanzarlo por la conexión WSS que abrió Iris. Asterisk ya reescribe el `Contact` de todo lo que llega
por WebSocket a la IP y el puerto de esa conexión, con `transport=ws` (en Asterisk 13.17 o más nuevo también
cuando la conexión es `wss`: así se llama ese transporte en PJSIP); las tres líneas dejan lo mismo escrito en la
extensión y cubren el audio. **No arreglan** el `PJSIP_EUNSUPTRANSPORT` de 9.7.1.

**Llamadas en la app de Android (E4c fase 4).** Con la app del técnico y sin el teléfono abierto en el panel,
Iris mismo registra la extensión (la «guardia»: un REGISTER con otro `Contact` `.invalid`, por la misma conexión
WSS y la misma IP de Iris) y despierta al teléfono con un push cuando entra una llamada. Por eso `max_contacts = 1`
y `remove_existing = yes` son obligatorios: el registro del navegador reemplaza al de la guardia y al revés. Para
probarlo: `asterisk -rx "pjsip show contacts" | grep 201` muestra un solo contacto `…invalid` con la app sola; al
abrir el teléfono en el panel, el del navegador. Nada nuevo en el firewall.

`webrtc = yes` enciende `use_avpf`, `media_encryption = dtls`, `dtls_verify = fingerprint`,
`dtls_setup = actpass`, `ice_support`, `media_use_received_transport` y `rtcp_mux`. Luego:

```sh
asterisk -rx "pjsip reload"
asterisk -rx "pjsip show endpoint 201" | grep -E "webrtc|media_use_received_transport|media_encryption |use_avpf|ice_support"
#   webrtc: yes, media_use_received_transport: true, media_encryption: dtls, use_avpf: true, ice_support: true
```

Si `media_use_received_transport` sale `false` o `media_encryption` no es `dtls`, **`webrtc = yes` no se aplicó** a esa
extensión. Revisa que el bloque `[201](+type=endpoint)` lleve el mismo nombre que la extensión y que esté en
`pjsip_custom_post.conf`. Sin `webrtc = yes`, Asterisk rechaza el audio del navegador (488) antes del dialplan, y la
llamada no sale. Un `transport = transport-wss` fijo en la extensión no estorba: Asterisk busca igual la conexión
WebSocket viva.

Para **salir a la calle**, la ruta de salida de la Issabel debe aceptar los 8 números de Guatemala con el
prefijo que uses (por ejemplo `9` + 8 números): ese prefijo se escribe en Iris como «Prefijo de salida».
Para **transferir a un grupo**, anota el número de cada grupo de timbrado o cola (PBX › Ring Groups /
Queues); en Iris se dan de alta en «Grupos». Las extensiones y los grupos que marca o transfiere el
teléfono de Iris son de **2 a 6 cifras**: ningún número interno debe coincidir con una ruta de salida.

#### 9.3.1 Requisito: que el teléfono de Iris no pueda llamar a donde Iris no deja (obligatorio)

Iris solo deja marcar números de Guatemala y transferir a la lista de la empresa, pero hay cosas que pasan
**dentro del audio o de la Issabel** y que Iris no ve: las funciones de Asterisk por teclado (`##`
transferir, `*2` transferir con consulta, que viajan como DTMF dentro del audio cifrado) y los desvíos.
Por eso, **antes de encender el teléfono** la Issabel debe tener esto (Iris pide confirmarlo al guardar:
«Confirmo que la Issabel está configurada como dice la guía»):

1. **Contexto propio** para las extensiones del teléfono de Iris, que solo sale a Guatemala (prefijo + 8
   números que empiezan por 2 a 7) y a números internos de 2 a 6 cifras. En
   `/etc/asterisk/extensions_custom.conf` (con prefijo `9`; cámbialo si usas otro):

   ```ini
   [from-iris]
   ; Sin transferencias por teclado (T/t) ni desvíos (i) en lo que marca el teléfono de Iris.
   exten => _9[2-7]XXXXXXX,1,Set(__TRANSFER_CONTEXT=from-iris)
    same => n,Set(__DIAL_OPTIONS=ri)
    same => n,Set(__TRUNK_OPTIONS=i)
    same => n,Goto(from-internal,${EXTEN},1)
   exten => _XX,1,Goto(from-iris-interno,${EXTEN},1)
   exten => _XXX,1,Goto(from-iris-interno,${EXTEN},1)
   exten => _XXXX,1,Goto(from-iris-interno,${EXTEN},1)
   exten => _XXXXX,1,Goto(from-iris-interno,${EXTEN},1)
   exten => _XXXXXX,1,Goto(from-iris-interno,${EXTEN},1)

   [from-iris-interno]
   exten => _X.,1,Set(__TRANSFER_CONTEXT=from-iris)
    same => n,Set(__DIAL_OPTIONS=ri)
    same => n,Goto(from-internal,${EXTEN},1)
   ```

   Y en cada extensión del teléfono de Iris, **Context = from-iris** (9.3).
2. **`TRANSFER_CONTEXT=from-iris`** (arriba): una transferencia (REFER) solo llega a lo que permite ese
   contexto.
3. **Sin transferencias por teclado:** en «Settings › Advanced Settings» (o «General Settings»),
   **Asterisk Dial Options** sin `T` ni `t` (de fábrica `Ttr` → `r`) y **Asterisk Outbound Trunk Dial
   Options** sin `T` ni `t`. Esto vale también para las llamadas que **entran** al teléfono de Iris (con
   `t`, quien contesta podría transferir con `##`). Los teléfonos de escritorio siguen transfiriendo con su
   botón (eso es SIP, no DTMF).
4. **Sin desvíos:** la opción `i` de Dial (arriba) hace que Asterisk ignore un 302 del navegador. Iris ya
   cambia cualquier desvío del navegador por un 480, así que esto es una segunda barrera.
5. **Ruta de salida sin internacionales ni números especiales:** solo `9|[2-7]XXXXXXX` (y, si hace falta,
   los cortos de emergencia). Nada de `00.`, `+.`, `1XXX` ni `_X.`.

Compruébalo desde la consola de la Issabel con una extensión del teléfono de Iris:

```sh
asterisk -rx "dialplan show 0019005551234@from-iris"   # esperado: no hay coincidencia
asterisk -rx "dialplan show 955551234@from-iris"       # esperado: sale por from-internal
asterisk -rx "pjsip show endpoint 201" | grep context  # esperado: from-iris
asterisk -rx "database show" | grep -i dial_options     # sin T ni t
```

**En la instalación real, el contexto `from-iris` existía pero sin estas restricciones** (alguien lo había
creado con un `_X.` que mandaba todo a `from-internal`): el teléfono funcionaba, pero cualquier número salía.
Funcionar no prueba que esté restringido. Míralo entero:

```sh
asterisk -rx "dialplan show from-iris"
#   esperado: solo _9[2-7]XXXXXXX y _XX, _XXX, _XXXX, _XXXXX, _XXXXXX (y from-iris-interno con _X.)
#   mal: un _X., _9X., _0X., _00X. o _+X. en from-iris, o un include => from-internal
asterisk -rx "dialplan show from-iris-interno"
```

Si ves algo más, déjalo como arriba en `extensions_custom.conf` y `asterisk -rx "dialplan reload"`. **Es
obligatorio** aunque el teléfono ya funcione: al marcar «Confirmo que la Issabel está configurada como dice la
guía» lo estás afirmando, e Iris no lo puede comprobar.

Lo que queda **solo como configuración de la Issabel** (Iris no lo puede ver): el DTMF dentro del audio
(RFC 4733), el contexto de la extensión, las opciones de Dial y las rutas de salida. Iris corta lo que pasa
por SIP: REFER a números libres, desvíos (3xx), DTMF por INFO (`##` y `*2`), `Contact` ajenos y
cabeceras de identidad.

#### 9.3.2 Marcar extensiones y grupos desde el teléfono de Iris

El teléfono de Iris marca solo dos cosas:

- **Números de Guatemala** de 8 dígitos (que empiezan por 2 a 7). Iris les antepone el **«Prefijo de salida»**
  (por ejemplo `9`): marcar `55551234` llega a la Issabel como `955551234`.
- **Extensiones y grupos dados de alta en Iris** (de 2 a 6 cifras): las extensiones asignadas a una persona
  (de tipo «En Iris» o «En su teléfono de escritorio») y los grupos de «Grupos».

Una extensión que **solo existe en la Issabel** (por ejemplo la `9001` de recepción, que nadie tiene en Iris)
da «Solo números de Guatemala (8 dígitos) o extensiones y grupos de tu empresa». Para poder marcarla:

- si es el teléfono de una persona, **asígnasela en Iris** con tipo **En su teléfono de escritorio** (no pide
  contraseña; Iris solo le muestra quién llama);
- si es un grupo de timbrado, una cola o un aparato compartido, **dalo de alta en «Grupos»** con su número.

**El prefijo `9` no choca con extensiones que empiezan por 9.** En Asterisk un patrón tiene que coincidir con
el número completo, incluido el largo: la ruta de salida `_9XXXXXXXX` (o `_9[2-7]XXXXXXX` en `from-iris`) son
**9 dígitos** y una extensión como `9001` son 4. Iris tampoco los confunde: lo de 2 a 6 cifras es interno y
lo de 8 es un número de Guatemala, al que le pone el prefijo. Compruébalo:

```sh
asterisk -rx "dialplan show 9001@from-iris"       # esperado: _XXXX → from-iris-interno
asterisk -rx "dialplan show 955551234@from-iris"  # esperado: _9[2-7]XXXXXXX → from-internal
```

Si `9001@from-iris` no encuentra nada, la extensión no está en `from-iris` (revisa 9.3.1); si cae en
`_9[2-7]XXXXXXX`, ese número interno tiene 9 dígitos y choca con la ruta de salida: cámbialo.

#### 9.3.3 Otra persona con el teléfono de Iris

1. En la Issabel, **PBX › Extensiones**: una extensión **PJSIP** nueva (por ejemplo `202`) con su *secret* y
   **Context = from-iris**. Aplica los cambios.
2. En `/etc/asterisk/pjsip_custom_post.conf`, sus **dos bloques**, copiando los de la `201` y cambiando el
   número en los dos:

   ```ini
   [202](+type=endpoint)
   webrtc = yes
   allow = !all,opus,ulaw
   direct_media = no
   rewrite_contact = yes
   force_rport = yes
   rtp_symmetric = yes
   context = from-iris

   [202](+type=aor)
   max_contacts = 1
   remove_existing = yes
   ```

3. Recarga y comprueba:

   ```sh
   asterisk -rx "pjsip reload"
   grep -n -B3 "Could not create an object of type 'endpoint'" /var/log/asterisk/full | tail -5   # nada de la 202
   asterisk -rx "pjsip show endpoint 202" | grep -E "webrtc|media_use_received_transport|media_encryption|context"
   ```

4. En Iris, **Centralita › Extensiones › Asignar extensión**: la persona, la extensión `202`, tipo **En Iris** y
   la misma contraseña. **Probar registro** debe decir «ok».
5. La persona abre su teléfono; en la Issabel, `asterisk -rx "pjsip show contacts"` muestra la `202` en **Avail**.

### 9.4 Firewall de la Issabel

Solo la IP de Iris (o la red de la VPN) puede llegar a **TCP 8089** y al **rango UDP de audio**
(10000–20000). **Ningún otro puerto UDP** de la Issabel (en especial **5060/5061**, SIP sin WSS) se abre a la
IP de Iris: el relevo TURN de Iris solo debe poder mandar audio. Nada de eso se abre a internet:

```sh
nc -zv <ip-publica-de-issabel> 8089     # desde fuera de la VPN: esperado, falla
```

### 9.4.1 Que fail2ban no banee a Iris

Si una contraseña SIP o AMI falla varias veces seguidas, fail2ban de la Issabel bloquea la IP de origen,
y como todas las personas entran por la IP de Iris, **se cae el teléfono de todos** (y el AMI). Evítalo
poniendo la IP de Iris (y la red de gestión) como ignoradas, **en cada jail**:

**Ojo:** en Issabel, `/etc/fail2ban/jail.d/issabel.conf` define un `ignoreip` propio en cada jail
(de fábrica, solo `127.0.0.1`). Ese valor **reemplaza** al `[DEFAULT]` de `jail.local`, así que poner la IP solo
en `jail.local` no basta.

1. Mira dónde está definido y qué jails hay:

    ```sh
    grep -rn "ignoreip" /etc/fail2ban/
    fail2ban-client status          # «Jail list»: los de Asterisk son asterisk y asterisk-ami
    ```

2. En `/etc/fail2ban/jail.local`, sección `[DEFAULT]`, agrega la IP de Iris y la red de gestión
   (separadas por espacio):

    ```ini
    [DEFAULT]
    ignoreip = 127.0.0.1/8 <ip-de-iris>/32 <red-de-gestion>/24
    ```

3. Agrégalas también a cada `ignoreip` de `jail.d/issabel.conf`. Ejemplo con Iris en `172.31.250.14` y la red de
   gestión `10.20.6.0/24` (cambia los valores por los tuyos; el `\/` escapa la barra del prefijo; no duplican lo que
   ya esté en la línea):

    ```sh
    cp /etc/fail2ban/jail.d/issabel.conf /root/issabel.conf.bak
    sed -i '/^ignoreip = /{/172\.31\.250\.14/!s/$/ 172.31.250.14/}' /etc/fail2ban/jail.d/issabel.conf
    sed -i '/^ignoreip = /{/10\.20\.6\.0\/24/!s/$/ 10.20.6.0\/24/}' /etc/fail2ban/jail.d/issabel.conf
    fail2ban-client reload
    ```

4. Comprueba en los jails de Asterisk que quedaron y que Iris no está bloqueada:

    ```sh
    for j in asterisk asterisk-ami; do
      fail2ban-client get $j ignoreip
      fail2ban-client status $j | grep -i banned
    done
    ```

5. Si ya te bloquearon: `fail2ban-client set <jail> unbanip <ip-de-iris>` en cada jail donde aparezca.
6. Después, en Iris, **Probar registro** de las extensiones afectadas.

### 9.4.2 Después de reiniciar la Issabel

Mientras Asterisk arranca, o si una extensión no cargó (9.0, paso 6), la Issabel rechaza el registro. Iris lo
toma como contraseña rechazada: corta el teléfono de esa persona, marca la extensión «sin probar» y no deja
reabrir hasta otro «Probar registro» que pase. Para volver:

1. Comprueba que la extensión cargó: `asterisk -rx "pjsip show endpoint 201" | grep -E "webrtc|context"`. Si dice
   «Unable to find object», mira el log (9.0, paso 6).
2. Comprueba que fail2ban no bloqueó a Iris en los reintentos:

   ```sh
   fail2ban-client status asterisk | grep -i banned
   fail2ban-client set asterisk unbanip 10.20.0.9   # solo si aparece la IP de Iris
   ```

3. En Iris, en la extensión: **Cambiar la contraseña**, escribe **la misma Secret** que tiene en la Issabel y
   **Probar registro**. Con la contraseña rechazada, Iris no vuelve a probar la guardada (así no alimenta a
   fail2ban); por eso hay que escribirla otra vez aunque no haya cambiado.

### 9.5 En el servidor de Iris

El teléfono ya **no se configura en el `.env`**: todo va en el panel (9.6) y se aplica sin reiniciar. El
relevo de audio (TURN) es el servicio `turn` de Iris (red del host, sin privilegios), que reemplaza a
coturn y arranca solo con `irisctl start`; no escucha hasta que una empresa enciende el teléfono. En el
servidor solo queda lo que una página web no puede hacer:

1. **Abrir los puertos del relevo en el firewall del servidor de Iris.** Son dos cosas distintas:

   - **TCP y UDP 3478**: por aquí el navegador y la app hablan con el relevo. Es **el único puerto del
     relevo que se publica a internet**, y solo si hay técnicos o agentes fuera de la red (abajo).
   - **UDP 49160–49660**: por aquí el relevo y la Issabel se mandan el audio. **Solo lo usan la Issabel e
     Iris**: se abre a la red interna y a la IP de la Issabel, **nunca a internet** (el navegador no lo usa:
     su audio va dentro del 3478).

   Con **firewalld** (Rocky, Alma, RHEL), con las IPs de ejemplo:

   ```sh
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.0.0/24" port port="3478" protocol="udp" accept'
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.0.0/24" port port="3478" protocol="tcp" accept'
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.0.0/24" port port="49160-49660" protocol="udp" accept'
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="10.20.0.5/32" port port="49160-49660" protocol="udp" accept'
   # Solo si publicas el relevo a internet (técnicos fuera de la red sin VPN):
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" port port="3478" protocol="udp" accept'
   firewall-cmd --permanent --add-rich-rule='rule family="ipv4" port port="3478" protocol="tcp" accept'
   firewall-cmd --reload
   firewall-cmd --list-rich-rules
   ```

   (La regla de la IP de la Issabel hace falta cuando la Issabel no está dentro de `10.20.0.0/24`, por ejemplo
   si llega por una VPN; si está dentro, sobra pero no estorba.)

   El mismo resultado con **ufw** (Ubuntu, Debian):

   ```sh
   ufw allow from 10.20.0.0/24 to any port 3478 proto udp
   ufw allow from 10.20.0.0/24 to any port 3478 proto tcp
   ufw allow from 10.20.0.0/24 to any port 49160:49660 proto udp
   ufw allow from 10.20.0.5 to any port 49160:49660 proto udp
   # Solo si publicas el relevo a internet:
   ufw allow 3478/udp && ufw allow 3478/tcp
   ufw status numbered
   ```

   Si alguno choca con otro programa, cámbialos en `/opt/iris/.env` (`IRIS_TURN_PUERTO`,
   `IRIS_TURN_PUERTO_MIN`, `IRIS_TURN_PUERTO_MAX`; de 1024 a 65535) y corre `irisctl start`. La pantalla
   Teléfono muestra los puertos que usa el servidor.

   **Que el navegador alcance el relevo.** El navegador recibe las «URLs del relevo»; de fábrica son
   `turn:<dominio de Iris>:3478` por UDP y por TCP. Si el dominio público de Iris (`iris.ejemplo.com`) resuelve
   a una IP pública (`203.0.113.10`) que **no reenvía el 3478** al servidor de Iris, el navegador no llega al
   relevo y el audio falla aunque todo lo demás esté bien. Se ve así: una llamada saliente se queda en
   «Sonando» y nunca llega a la Issabel (no aparece en `asterisk -rvvv`), y «Contestar» una entrante no conecta.
   **Arreglo:** en **Teléfono en Iris › Relevo de audio › Cambiar la IP de relevo › Avanzado: URLs del relevo**,
   escribe las internas y las públicas, una por línea (**máximo 4**). El navegador prueba todas y usa la que
   alcanza:

   ```text
   turn:10.20.0.9:3478?transport=udp
   turn:10.20.0.9:3478?transport=tcp
   turn:iris.ejemplo.com:3478?transport=udp
   turn:iris.ejemplo.com:3478?transport=tcp
   ```

   Pruébalo desde una PC con Windows de la red (y, si publicas, desde fuera):

   ```powershell
   Test-NetConnection 10.20.0.9 -Port 3478          # TcpTestSucceeded : True
   Test-NetConnection iris.ejemplo.com -Port 3478   # True solo si el reenvío del 3478 está hecho
   ```

   `Test-NetConnection` solo prueba TCP; si el TCP pasa y el firewall deja el UDP igual que el TCP, el UDP
   también llega.

   **Reenvío en un MikroTik** (solo 3478 TCP y UDP hacia el servidor de Iris; nunca el rango 49160–49660).
   Con la IP pública fija:

   ```routeros
   /ip firewall nat
   add chain=dstnat dst-address=203.0.113.10 protocol=udp dst-port=3478 action=dst-nat to-addresses=10.20.0.9 to-ports=3478 comment="Iris relevo UDP"
   add chain=dstnat dst-address=203.0.113.10 protocol=tcp dst-port=3478 action=dst-nat to-addresses=10.20.0.9 to-ports=3478 comment="Iris relevo TCP"
   /ip firewall filter
   add chain=forward action=accept connection-nat-state=dstnat protocol=udp dst-address=10.20.0.9 dst-port=3478 place-before=0 comment="Iris relevo UDP"
   add chain=forward action=accept connection-nat-state=dstnat protocol=tcp dst-address=10.20.0.9 dst-port=3478 place-before=0 comment="Iris relevo TCP"
   ```

   Si tienes varias IPs públicas o una que cambia, usa una lista en lugar de `dst-address`:
   `/ip firewall address-list add list=ip-publica-iris address=203.0.113.10` y en las dos reglas `dstnat`
   `dst-address-list=ip-publica-iris`. `place-before=0` pone las reglas `forward` antes de los `drop` que ya
   tenga el router. Comprueba con `/ip firewall nat print stats where comment~"Iris"`: los contadores suben al
   llamar desde fuera.

   **Técnicos o agentes fuera de la oficina.** Dos caminos:

   - **VPN** (recomendado): agrega el rango de la VPN a las reglas del 3478 de arriba (no al rango 49160–49660)
     y usa las URLs internas.
   - **Relevo publicado**: el reenvío del 3478 y las URLs públicas. El relevo solo deja pasar audio hacia la
     Issabel de cada empresa y pide la clave de las llamadas, que Iris entrega solo a quien tiene sesión.

2. **Opcional, defensa extra: la regla de iptables del relevo.** El relevo ya solo deja pasar audio a la
   IP de audio de la Issabel de cada empresa y a su rango de audio (lo revisa en cada paquete, y nunca
   hacia una IP del propio servidor, loopback, link-local o multicast). Si además quieres que el kernel
   lo impida, en el servidor de Iris (con tu IP de relevo, la de la Issabel y su `rtp.conf`):

   ```sh
   iptables -A OUTPUT -s 10.20.0.9 -d 10.20.0.5 -p udp --sport 49160:49660 --dport 10000:20000 -j ACCEPT
   iptables -A OUTPUT -s 10.20.0.9 -p udp --sport 49160:49660 -j DROP
   ```

   (guárdalo con `netfilter-persistent save` o el mecanismo de tu distribución). Si cambias en el panel
   la IP de la Issabel o su rango, cambia también esta regla.

- **Proxy delante de Iris:** el WebSocket del teléfono va directo a la API (el panel no reenvía
  WebSockets). La ruta exacta `/api/v1/mensajeria/telefono/sip` se manda a `127.0.0.1:<IRIS_API_PUERTO>`
  (8080) con *upgrade* (ver [install](install.md), «Reverse proxy»). En Nginx Proxy Manager, enciende
  «Websockets Support» en el Proxy Host.
- **Interruptor de emergencia:** `IRIS_TELEFONO_APAGADO=true` en `/opt/iris/.env` y `irisctl start`
  apagan el teléfono en todas las empresas y el relevo deja de escuchar, diga lo que diga el panel.
  Quítalo (o déjalo en `false`) para volver a lo del panel.
- **Si venías de una versión con coturn:** la primera vez que arranca, Iris trae al panel
  `IRIS_TURN_SECRETO`, `IRIS_TURN_RELAY_IP`, `IRIS_TURN_URLS` e `IRIS_TURN_ISSABEL_IP` (esta, como IP de
  audio de la primera centralita que no tenga una; la IP de audio es única) y desde entonces no las vuelve a
  leer. `IRIS_TELEFONO` ya no se usa (ni enciende ni apaga nada). `irisctl start` borra el archivo viejo
  `/opt/iris/secrets/turn-secreto`. **Después, obligatorio:** en la pantalla Teléfono, **Cambiar la clave**
  (el panel avisa «La clave vino del archivo .env» hasta que lo hagas: esa clave sigue escrita en el
  servidor) y luego borra `IRIS_TURN_SECRETO`, `IRIS_TURN_URLS`, `IRIS_TURN_RELAY_IP` e
  `IRIS_TURN_ISSABEL_IP` de `/opt/iris/.env`. La clave importada deja de valer 20 minutos después de
  cambiarla. **Rota fuera de horario de llamadas:** las que duren más de 20 min tras la rotación se
  cortan en su siguiente renovación y el agente vuelve a llamar (es a propósito: una clave cambiada deja
  de valer de verdad). Los demás cambios del panel no cortan las llamadas en curso.
- **Qué hace el relevo solo** (no hay que configurarlo): manda audio únicamente a la IP de audio de la
  Issabel de cada empresa y a su rango de audio (desde 10000, a lo más 20001 puertos: nunca RADIUS
  1812/1813, CoA 3799 ni SIP 5060/5061); nunca a una IP del propio servidor, de la red de los contenedores,
  loopback, link-local o multicast, ni a una IPv4 que termine en `.0` o `.255` (como no conoce la máscara
  de la red de la Issabel, las trata como red o difusión dirigida), y sus sockets van sin `SO_BROADCAST`.
  Solo lo usan las personas con extensión del navegador activa (a quien desactivan o le quitan la extensión
  se le corta el relevo). Por TCP acepta 1536 conexiones en total; de las que aún no tienen asignación, 1024
  en total y 32 por IP de origen, y cierra la que no abre una en 5 s (también la que se queda sin la suya).
  Llenos esos topes, la conexión nueva expulsa a la ociosa más antigua de su IP o, si el lleno es el
  total, la más antigua entre las IPs que más ociosas tienen; solo expulsa a una que lleve al menos 250 ms
  abierta y, si no hay ninguna así, rechaza a la nueva. Las que ya hablan nunca se expulsan.
  **Riesgo aceptado:** para negarle el TCP nuevo a un cliente de otra IP, hay que llenar las 1024 y
  mantener todas las de las IPs con más ociosas con menos de 250 ms: al menos 32 IPs y unas 4100 conexiones
  TCP nuevas por segundo, sin parar. Desde la misma IP (o el mismo NAT) que el cliente bastan 32 conexiones
  renovadas cada 250 ms (unas 130 por segundo). El UDP y las llamadas en curso no se ven afectados. Si pasa,
  bloquea esas IPs en el firewall del servidor. Varias empresas pueden compartir una Issabel (la misma IP de audio con el mismo host). Solo
  cuentan como Issabel de otra empresa las centralitas **activas y con la conexión probada**; entre dos con
  la misma IP de audio y distinto host, gana la que la tenía desde antes. Si cambias el host de la
  centralita, su IP de audio se quita y, si era la del host anterior, se copia la del host nuevo **cuando
  pase la prueba de la conexión** (si es la Issabel de otra empresa que ya la usaba, queda sin audio con el
  motivo «La IP de audio es de otra empresa»; si el host es un nombre, también queda sin audio). Una IP de
  audio puesta a mano se borra: vuelve a revisarla en la pantalla Teléfono, que dice por qué quedó vacía.
  Si la otra centralita está apagada, quien administra toda la instalación puede volver a fijarla. El contenedor `turn`
  tiene `pids_limit: 256`, `ulimits nofile` 4096 (1536 conexiones TCP más 200 sockets UDP de relevo),
  `GOMAXPROCS=4`, `mem_limit: 512m` y `GOMEMLIMIT=180MiB` (por debajo de `mem_limit`; `verificar.sh` lo
  exige): el recolector de memoria actúa antes de que el contenedor llegue a su tope, porque si se queda
  sin memoria se cortan todas las llamadas. Por TCP, el relevo cierra la conexión que declara un mensaje
  STUN o ChannelData de más de 4 KB (ningún cliente legítimo manda más de 1600 bytes), así que miles de
  conexiones a medio mandar no acumulan memoria. Lee los marcos con la misma regla que pion y también
  cierra los que no son ni uno ni otro o son ambiguos (un ChannelData con la marca de STUN), para que nadie
  pueda desincronizar el filtro.
- Revisar el relevo desde el servidor: `irisctl logs turn` y
  `docker compose -p iris exec turn /usr/local/bin/turn estado` (estado, empresas y asignaciones; nunca
  el secreto).

### 9.6 En Iris

Todo en **Administración › Integraciones › Centralita › Teléfono**:

1. **WSS de la Issabel**: puerto `8089`, ruta `/ws`, **Probar**: compara la huella con la del paso 9.1 (si
   no es la misma, no sigas).
2. **Audio de la Issabel**: la **IP de audio de la Issabel** (la que ve Iris por la VPN o la red local; casi
   siempre la misma de la centralita, con el botón «Usar …»). Es la única IP a la que el relevo manda el
   audio de tu empresa, y no puede ser la de la centralita de otra empresa. Quien administra solo su
   empresa solo puede poner **la IP de su centralita** (la del AMI); otra IP, o si la centralita está
   escrita con un nombre, la pone quien administra toda la instalación. En «Avanzado», el rango de audio de
   su `rtp.conf` (de fábrica 10000–20000; desde 10000 y a lo más 20001 puertos) y cuántas llamadas pueden
   pasar a la vez por el relevo (de fábrica 40).
3. **Relevo de audio** (de todo el servidor; lo cambia quien opera en todas las empresas): **Escribir la
   IP de relevo**, la IP de este servidor con que la Issabel lo ve (VPN o misma red). Las URLs que recibe
   el navegador salen solas del dominio de Iris y del puerto (en «Avanzado: URLs del relevo» se pueden
   cambiar: si el dominio público no reenvía el 3478, pon las internas y las públicas, 9.5). La clave de
   las llamadas la genera Iris y nunca se muestra; **Cambiar la clave** genera otra (la anterior vale 20
   minutos más: rota fuera de horario de llamadas; las que duren más de 20 min tras la rotación se cortan y
   el agente vuelve a llamar). El estado dice si el relevo está **Funcionando**, **En
   espera** (ninguna empresa con el teléfono encendido), o qué hacer si no responde o la IP de relevo no es
   de este servidor.
4. Guarda con la huella, el dominio SIP (vacío = la IP de la Issabel), el prefijo de salida, los límites
   (llamadas por persona y día, de fábrica 60; a la vez en la empresa, 10) y **marca «Confirmo que la
   Issabel está configurada como dice la guía»** (9.3.1; sin eso no enciende). Al guardar, Iris prueba con
   lo guardado y lo **enciende** (con el botón «Encender» de la centralita también).
5. **Extensiones**: a cada persona, su extensión con tipo **Navegador** y la contraseña SIP del paso 9.3
   (se guarda cifrada y no se vuelve a mostrar). **Probar registro** debe decir «ok»: sin eso la persona no
   puede abrir el teléfono. Si la Issabel rechaza la contraseña durante el uso, Iris corta, marca la
   extensión como «sin probar» y no deja reabrir hasta otro «Probar registro» que pase (así el navegador no
   reintenta hasta que fail2ban bloquee la IP de Iris para todos).
6. En el panel, la persona abre su teléfono (permiso del micrófono la primera vez). Solo suena en una
   pestaña; las otras muestran «Usar el teléfono aquí».

### 9.7 Si algo falla

| Lo que ves en Iris | Qué revisar |
| --- | --- |
| Probar: «No conecta» | 8089 y `tlsenable` en `http.conf`; firewall solo con la IP de Iris; VPN |
| Probar: «No es SIP» | `transport-wss` en PJSIP y `pjsip reload`; la ruta `/ws` |
| Probar: «El certificado cambió» | Si renovaste el certificado del 8089, compara la huella nueva; si no, avisa |
| Probar registro: «Credenciales» | La contraseña de la extensión PJSIP y que sea la extensión del navegador |
| No hay audio o se corta a los pocos segundos | Puertos del relevo abiertos en el firewall del servidor de Iris (9.5); la IP de relevo alcanzable desde la Issabel; la IP de audio y el rango de audio de la Issabel (9.6) iguales a su `rtp.conf`; `webrtc = yes` |
| Relevo: «El relevo no responde» | `irisctl status` y `irisctl logs turn` (el servicio `turn` tiene que estar corriendo) |
| Relevo: «La IP de relevo no es de este servidor» | La IP de relevo tiene que ser de una interfaz del servidor de Iris (`ip addr`), la de la VPN o la de la red local |
| Relevo: «Otro programa usa el puerto 3478» | Un coturn viejo u otro servicio: detenlo o cambia `IRIS_TURN_PUERTO` (9.5) |
| «Apagado en el servidor» | `IRIS_TELEFONO_APAGADO=true` en `/opt/iris/.env` (9.5) |
| «La centralita no responde» al abrir el teléfono | Igual que «No conecta»; Iris reintenta al volver a abrir |
| Probar registro: «Credenciales» justo después de reiniciar la Issabel, con la contraseña correcta | La Issabel rechaza registros mientras arranca o si la extensión no cargó: 9.4.2 (extensión cargada, `fail2ban-client status asterisk`, y **Cambiar la contraseña** con la misma Secret + **Probar registro**) |
| La extensión no existe para la Issabel («Unable to find object» en `pjsip show endpoint 201`) después de editar `pjsip_custom_post.conf` | Un `[201](+)` sin filtro o una opción en el bloque equivocado: `grep -n -B3 "Could not create an object of type 'endpoint'" /var/log/asterisk/full`; usa `(+type=endpoint)` y `(+type=aor)` (9.0, 9.3) |
| La saliente se queda en «Sonando» y no aparece en la consola de la Issabel; «Contestar» una entrante no conecta | El navegador no alcanza el relevo por el 3478: el dominio de Iris resuelve a una IP pública que no lo reenvía. URLs del relevo internas y públicas; firewall y reenvío del 3478 (9.5); `Test-NetConnection <host> -Port 3478` |
| Audio solo de un lado o se corta, con el relevo «Funcionando» | Rango UDP 49160–49660 del servidor de Iris abierto a la IP de la Issabel (9.5); `rtp_symmetric = yes` (9.3) |
| Al marcar una extensión: «Solo números de Guatemala (8 dígitos) o extensiones y grupos de tu empresa» | La extensión solo existe en la Issabel: asígnala a su persona (tipo «En su teléfono de escritorio») o dala de alta en «Grupos» (9.3.2) |
| Un número interno que empieza por 9 sale a la calle (o al revés) | `dialplan show <ext>@from-iris` (9.3.2): un interno de 9 dígitos choca con la ruta `_9XXXXXXXX` |
| `dialplan show from-iris` muestra un `_X.` o un `include => from-internal` | El contexto no está restringido: déjalo como en 9.3.1. Es obligatorio aunque el teléfono funcione |
| Una llamada no conecta y no sabes dónde se corta | Traza SIP: 9.7.2 |
| Otra extensión que llama a la de Iris oye «no disponible» (DND o fuera de línea), el registro sale `Unavail` aunque el teléfono diga «Listo», y la consola dice `Unsupported transport (PJSIP_EUNSUPTRANSPORT) sending OPTIONS request to endpoint 9901` | El módulo WebSocket de PJSIP se cargó a mano con Asterisk encendido (9.2.1) y quedó registrado dos veces. Reinicia Asterisk completo (9.7.1) |

#### 9.7.1 «Unsupported transport (PJSIP_EUNSUPTRANSPORT)»: reinicia Asterisk

**Síntoma.** El teléfono de Iris está en «Listo» y «Probar registro» sale bien, pero:

- `pjsip show contacts` muestra `sip:9901@<IP de Iris>:<puerto>;transport=ws` en **Unavail**;
- `netstat -tnp | grep 8089` muestra esa misma conexión `ESTABLISHED`;
- la consola repite `Error 171060 'Unsupported transport (PJSIP_EUNSUPTRANSPORT)' sending OPTIONS request to endpoint 9901`;
- quien llama a la extensión oye «no disponible», y Asterisk no le manda al teléfono ni el BYE ni nada que empiece él.

**Causa.** `res_pjsip_transport_websocket` registra el tipo de transporte `ws` cada vez que se carga, y pjproject
no lo borra nunca. Pasa si el módulo se negó a cargar al arrancar (porque `chan_sip` tenía el WebSocket, 9.2.1) y
luego se cargó con `module load`. Las conexiones nuevas usan el `ws` de la segunda carga, pero al mandar algo a
un `Contact` con `transport=ws` PJSIP busca el primero, que no tiene conexiones, y falla. La conexión sí existe.
Iris no puede evitarlo: Asterisk siempre reescribe el `Contact` de un WebSocket a `transport=ws`, aunque Iris
mande `wss`.

**Cómo confirmarlo** (los mensajes desde el último arranque de Asterisk):

```sh
grep -n "res_pjsip_transport_websocket" /var/log/asterisk/full | tail
#   «res_pjsip_transport_websocket declined to load» al arrancar, y después «Loaded res_pjsip_transport_websocket.so»
```

**Arreglo.** Con `websocket_enabled=no` ya guardado en `sip_general_custom.conf` (9.2.1), reinicia Asterisk
completo. Corta las llamadas en curso: hazlo fuera de horario.

```sh
asterisk -rx "core restart when convenient"   # o: systemctl restart asterisk
asterisk -rx "module show like websocket"     # Running desde el arranque
asterisk -rx "pjsip show contacts"            # con el teléfono de Iris abierto: 9901 … Avail
```

Probado con Asterisk 20.6 (el código del módulo es igual en 18.19). Tras cargar el módulo a mano, el error sale en
cada OPTIONS. Después de un reinicio completo, el registro queda en Avail y los OPTIONS llegan al teléfono.

#### 9.7.2 Diagnóstico con traza SIP

Cuando una llamada no conecta y no queda claro dónde se corta, mira los mensajes SIP entre Iris y la Issabel.
En la consola de la Issabel:

```sh
asterisk -rvvv
pjsip set logger host 10.20.0.9    # solo lo que va y viene de la IP de Iris
```

Haz la llamada de prueba y busca, en orden:

- **INVITE**: la llamada empieza. Si una saliente no muestra ningún INVITE, no llegó a la Issabel: casi siempre
  es el relevo (el navegador no lo alcanza; 9.5) o el teléfono de Iris no está abierto.
- **SIP/2.0 200 OK** a ese INVITE: contestaron. Un **488** antes del 200 es `webrtc = yes` que no se aplicó
  (9.3); un **401/403** que se repite, la contraseña; un **404**, el número no está en `from-iris` (9.3.1).
- **ACK** después del 200: la llamada quedó establecida. Un 200 que se repite sin ACK es que la respuesta no
  llega de vuelta (`rewrite_contact`, `force_rport`; o el transporte, 9.7.1).
- **BYE** al colgar, y su 200 OK.
- **481 Call/Transaction Does Not Exist**: llegó un BYE o un re-INVITE de una llamada que ya no existe para la
  otra parte (se colgó de un lado antes, o un reinicio de la Issabel en medio). Si pasa en cada llamada,
  revisa 9.7.1.

Al terminar, **apágalo** (genera mucho log):

```sh
pjsip set logger off
```

La traza no lleva la contraseña SIP: la autenticación es por digest y solo viaja un resumen (`response=`),
que no sirve para obtener la contraseña de una extensión bien elegida. Sí lleva números, extensiones e IPs:
compártela solo con quien da soporte.

### 9.8 El caso completo en producción (proxy en otra máquina, varias empresas, qué esperar)

Lo que se aprendió al poner el teléfono web en producción.

**El camino de la conexión.** Navegador → proxy inverso (por ejemplo Nginx Proxy Manager, NPM) → API de Iris
(WebSocket `/api/v1/mensajeria/telefono/sip`) → Issabel por WSS 8089. El panel no reenvía WebSockets.

1. **Proxy inverso en OTRA máquina.** En el Proxy Host del dominio de Iris, además de «Websockets Support»,
   agrega una **Custom location**: ruta `/api/v1/mensajeria/telefono/sip`, esquema `http`, y como destino la
   **API de Iris vista desde la máquina del proxy** (la IP del servidor de Iris y `IRIS_API_PUERTO`, 8080 de
   fábrica; no `127.0.0.1`, que sería la máquina del proxy). Ese puerto debe ser alcanzable desde el proxy y
   solo desde él. Sin esa location el WebSocket cae en el panel y no abre. Detalle en [install](install.md),
   «Reverse proxy».
2. **`IRIS_BASE_URL` tiene que ser exactamente el origen del panel** (esquema + dominio, ej.
   `https://iris.ejemplo.com`). El navegador manda `Origin` y la API lo compara con `IRIS_BASE_URL`; si no
   coincide responde **403 `origen_no_permitido`**. Es lo primero que se revisa si el teléfono no abre y lo
   demás está bien (dominio distinto, `http` en vez de `https`, otro subdominio). Si lo cambias, corre
   `irisctl start`.
3. **El ticket es de un solo uso.** El panel pide un ticket y lo usa en el WebSocket; si venció, ya se usó o no
   es de esta sesión, responde **403 `ticket_no_valido`**. No hay nada que arreglar en el servidor: se vuelve a
   abrir el teléfono, que pide otro ticket.
4. **Límite: 6 aperturas por minuto y persona** (429 `demasiados_intentos`). Si al probar se llega al tope,
   **espera 1 minuto** entre intentos; recargar sin parar no lo arregla.
5. **Personas con varias empresas (técnicos).** El ticket lleva atada la empresa con la que se abrió el
   teléfono y el WebSocket la usa (un WebSocket del navegador no puede mandar `X-Iris-Empresa`). Antes de la
   corrección (0.48.0) abrir el teléfono con varias empresas podía dar `ticket_no_valido`; si lo ves
   en una versión anterior, actualiza.
6. **Una centralita por empresa.** Cada empresa configura la suya y sus extensiones. **Varias empresas pueden
   compartir el mismo Issabel** (mismo host y misma IP de audio, cada una con sus extensiones propias): ver 9.5.
7. **Llamadas de WhatsApp: solo en números por API, nunca en uno por QR** (encenderlas en un número QR
   devuelve 422 `llamadas_no_disponibles_qr`). Es independiente del teléfono web con la Issabel.

**En la Issabel:**

8. **Hora:** Issabel trabaja en **EST**. Iris guarda UTC y muestra `America/Guatemala`; al comparar un CDR o un
   log de Asterisk con Iris, la diferencia de hora no es un error.
9. **Puerto 8088 de Asterisk (HTTP sin cifrar) en `127.0.0.1`** (`bindaddr = 127.0.0.1`, 9.1); solo el 8089
   (TLS) se abre, y solo a la IP de Iris (9.4).
10. **Rango RTP:** el rango de audio (ej. 49152-65535) **no se abre a todo el mundo**: solo a la IP de relevo
    de Iris. Ojo: Iris acepta un rango desde 10000 y de a lo más 20001 puertos, y debe ser igual al de
    `rtp.conf` (9.6); si tu Issabel usa uno más grande, redúcelo en `rtp.conf`.
11. **fail2ban:** la IP de Iris en `ignoreip` de **cada jail** (9.4.1); si no, repetidos fallos de contraseña
    apagan el teléfono de todas las personas.
12. **Verifica el WebSocket:**

    ```sh
    asterisk -rx "module show like websocket"
    ```

    Con el teléfono abierto en Iris, la fila del módulo de WebSocket debe mostrar **Use Count 1** (uno por
    persona conectada). Con 0 no hay nadie conectado por WebSocket.

**Lo que Iris no puede decirte.** Issabel **no reporta «no molestar» ni «ocupado»** de una extensión hacia
Iris. Si una llamada no suena en el navegador, Iris no puede decir por qué: revisa en la Issabel esa extensión
(no molestar, teléfono de escritorio, llamadas en curso) y en Iris que sea de tipo Navegador, haya pasado
«Probar registro» y el teléfono esté abierto en una sola pestaña (9.6).
