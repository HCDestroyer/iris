#!/usr/bin/env bash
# Prueba `irisctl maps prepare|status` y el arranque del servicio osrm sin daemon de Docker, sin red y sin
# root: docker, curl y los programas de OSRM son dobles. Los guiones que irisctl corre dentro del
# contenedor, la orden del servicio osrm y la consulta de prueba (con node, contra un servidor HTTP que hace
# de OSRM) son los reales, sobre una carpeta en vez del volumen; el tope de la descarga se prueba además
# con el curl real. La llama verificar.sh (`make lint-infra` y CI). NO prueba OSRM de verdad, ni la
# descarga de Geofabrik, ni contenedores reales. Requiere node, jq, curl y docker compose (sin daemon).
set -euo pipefail

aqui="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
servidor="" en_espera=""
limpiar() {
    [ -z "$en_espera" ] || kill -9 "$en_espera" 2> /dev/null || true
    [ -z "$servidor" ] || kill "$servidor" 2> /dev/null || true
    [ ! -s "$tmp/estado/contenedor" ] || kill -9 -- "-$(cat "$tmp/estado/contenedor")" 2> /dev/null || true
    rm -rf "$tmp"
}
trap limpiar EXIT
export P="$tmp/estado"            # estado de los dobles
export VOL="$tmp/volumen"         # lo que en el contenedor es /data
dir="$tmp/iris"
mkdir -p "$P" "$tmp/bin" "$tmp/osrm" "$dir/current"

# --- instalación mínima ---
sed -e "s|^IRIS_DIR=.*|IRIS_DIR=$dir|" -e 's|^IRIS_VERSION=.*|IRIS_VERSION=0.0.0|' \
    -e 's|^IRIS_BASE_URL=.*|IRIS_BASE_URL=https://iris.example.com|' \
    -e 's|^IRIS_PG_CONTRASENA=.*|IRIS_PG_CONTRASENA=prueba|' \
    -e 's|^IRIS_S3_SECRET_KEY=.*|IRIS_S3_SECRET_KEY=pruebaprueba|' "$aqui/.env.example" > "$dir/.env"
cp "$aqui/docker-compose.yml" "$dir/current/"
# El candado pide root y /run/iris: aquí solo se anota que se tomó.
# shellcheck disable=SC2016  # lo expande el guion editado
sed '/^lock() {/,/^}/c\lock() { echo candado >> "$P/llamadas"; }' "$aqui/install.sh" > "$tmp/irisctl"
# La orden real del servicio osrm, con /data en la carpeta de prueba.
docker compose --env-file "$dir/.env" -f "$dir/current/docker-compose.yml" --profile osrm config --format json |
    jq -r '.services.osrm.command[2]' | sed -e 's/\$\$/$/g' -e "s|/data|$VOL|g" -e 's/sleep 10/sleep 0.2/' > "$tmp/servicio-osrm.sh"

# --- dobles ---
cat > "$tmp/osrm/osrm-extract" << 'DOBLE'
#!/bin/sh
[ ! -f "$P/falla-extract" ] || exit "$(cat "$P/falla-extract")"
[ ! -f "$P/extract-lento" ] || { : > "$P/preparando"; sleep 60; }
[ "$1 $2" = "-p /opt/car.lua" ] || exit 9
cp "$3" "${3%.osm.pbf}.osrm.ebg"
DOBLE
cat > "$tmp/osrm/osrm-partition" << 'DOBLE'
#!/bin/sh
cp "$1.ebg" "$1.partition"
DOBLE
cat > "$tmp/osrm/osrm-customize" << 'DOBLE'
#!/bin/sh
cp "$1.partition" "$1.mldgr"
DOBLE
# osrm-routed: deja anotado qué mapa carga; un mapa cuyo contenido dice «malo» no arranca.
cat > "$tmp/osrm/osrm-routed" << 'DOBLE'
#!/bin/sh
for m in "$@"; do :; done
grep -q malo "$m.mldgr" && exit 1
cat "$m.mldgr" > "$P/servido"
DOBLE
cat > "$tmp/bin/curl" << 'DOBLE'
#!/usr/bin/env bash
for u in "$@"; do :; done
sale=/dev/null
tope=0
while [ $# -gt 0 ]; do
    case "$1" in -o) sale="$2" ;; --max-filesize) tope="$2" ;; --max-time) limite="$2" ;; esac
    shift
done
case "$u" in *.pbf*) [ "$tope" -gt 0 ] && [ "${limite:-0}" -gt 0 ] || { echo "descarga sin tope" >&2; exit 98; } ;; esac
case "$u" in
    */api/v1/salud) [ ! -f "$P/enferma" ] || exit 22; echo '{"estado":"ok"}' ;;
    *.osm.pbf.md5) echo "descarga $u" >> "$P/llamadas"; [ ! -f "$P/sin-md5" ] || exit 22; md5sum "$P/extracto" | sed 's|  .*|  otro-nombre.osm.pbf|' > "$sale" ;;
    *.osm.pbf) cp "$P/extracto" "$sale"; [ ! -f "$P/descarga-rota" ] || echo x >> "$sale" ;;
    *) exit 22 ;;
esac
DOBLE
cat > "$tmp/bin/docker" << 'DOBLE'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" | tr '\n' ' ' | cut -c1-300 >> "$P/docker"
servir() { # arranca el servicio osrm con su orden real
    rm -f "$P/servido"
    [ ! -f "$P/no-arranca" ] || { echo "port is already allocated" >&2; return 1; }
    PATH="$OSRM_BIN:$PATH" timeout 5 sh "$SERVICIO" 2> "$P/registro-osrm" || true
}
case "$1" in
    info) case "$*" in *DockerRootDir*) echo "$P" ;; esac ;;
    version) echo 29.0.0 ;;
    ps) ;;
    rm) # docker rm -f iris-osrm-prepare
        [ "$2 $3" = "-f iris-osrm-prepare" ] || exit 99
        [ -e "$P/contenedor" ] || exit 1
        kill -9 -- "-$(cat "$P/contenedor")" 2> /dev/null || true
        rm -f "$P/contenedor" ;;
    image) ;;
    volume) [ -d "$VOL" ] ;;
    run)
        [ -d "$VOL" ] || { echo "docker run antes de crear el volumen con compose" >&2; exit 1; }
        entrada=""
        nombre="" red="" memoria=""
        while [ "$1" != -c ]; do
            case "$1" in
                *:/in:ro) entrada="${1%:/in:ro}" ;;
                --name) nombre="$2" ;;
                --network) red="$2" ;;
                --memory) memoria="$2" ;;
            esac
            shift
        done
        [ "$red" = none ] || { echo "contenedor con red" >&2; exit 97; }
        guion="${2//\/data/$VOL}"; guion="${guion//\/in\//$entrada/}"
        shift 2
        [ -z "$entrada" ] || [ ! -f "$P/servido" ] || echo "sirviendo $(cat "$P/servido")" >> "$P/llamadas"
        [ -n "$nombre" ] || { PATH="$OSRM_BIN:$PATH" sh -c "$guion" "$@"; exit; }
        # El de preparar: con nombre y tope de memoria, y sigue vivo aunque muera el cliente de docker.
        [[ "$memoria" =~ ^[1-9][0-9]*m$ ]] || { echo "preparación sin tope de memoria" >&2; exit 97; }
        [ ! -e "$P/contenedor" ] || { echo "Conflict. The container name $nombre is already in use" >&2; exit 125; }
        rm -f "$P/fin"
        PATH="$OSRM_BIN:$PATH" setsid sh -c 'echo $$ > "$P/contenedor"; rc=0; sh -c "$0" "$@" || rc=$?; rm -f "$P/contenedor"; echo "$rc" > "$P/fin"' "$guion" "$@" &
        until [ -s "$P/fin" ]; do sleep 0.05; done
        exit "$(cat "$P/fin")"
        ;;
    compose)
        shift
        while [[ "${1:-}" == -* ]]; do [ "$1" != --profile ] || perfil="$2"; shift 2; done
        orden="$1"; shift
        case "$orden $*" in
            "version --short") echo 2.40.0 ;;
            "config --images") [ "${perfil:-}" != osrm ] || echo ghcr.io/project-osrm/osrm-backend:v6.0.0@sha256:0 ;;
            "create osrm") mkdir "$VOL" ;;
            "ps -q --status running "*) [ -f "$P/detenido" ] || echo contenedor ;;
            "ps -q api worker") cat "$P/api-worker" ;;
            "ps -a "*) echo "Up 5 minutes" ;;
            up*" --force-recreate osrm") echo "osrm recreado" >> "$P/llamadas"; servir ;;
            up*" osrm") [ -f "$P/servido" ] || servir ;;
            "up "*" --no-deps "*" api worker")
                [ ! -f "$P/api-lenta" ] || { : > "$P/encendiendo"; sleep 60; }
                nuevo="$(grep -E '^IRIS_OSRM_URL=' "$ENV_PRUEBA")"
                [ "$nuevo" = "$(cat "$P/api-worker")" ] || { echo "api y worker reiniciados" >> "$P/llamadas"; echo "$nuevo" > "$P/api-worker"; }
                rm -f "$P/enferma"
                if [ -f "$P/enferma-con-calles" ] && [ "$nuevo" != "IRIS_OSRM_URL=" ]; then : > "$P/enferma"; exit 1; fi ;;
            "exec -T web node -e "*) # la consulta real, contra el servidor que hace de OSRM
                [ ! -f "$P/web-cae" ] || : > "$P/detenido"
                [ ! -f "$P/detenido" ] || exit 1
                shift 4
                exec node -e "$1" "${2/http:\/\/osrm:5000/http:\/\/127.0.0.1:$(cat "$P/puerto")}" ;;
            "logs "*" api worker") echo "registro de api y worker" ;;
            "logs "*) cat "$P/registro-osrm" ;;
            "rm -sf osrm") rm -f "$P/servido"; echo "osrm quitado" >> "$P/llamadas" ;;
            *) echo "doble de docker compose: orden inesperada: $orden $*" >&2; exit 99 ;;
        esac
        ;;
    *) echo "doble de docker: orden inesperada: $*" >&2; exit 99 ;;
esac
DOBLE
cat > "$tmp/bin/ss" << 'DOBLE'
#!/bin/sh
case "$*" in *":5000") [ ! -f "$P/puerto-ocupado" ] || echo "LISTEN 0 4096 127.0.0.1:5000 0.0.0.0:*" ;; esac
DOBLE
chmod +x "$tmp/bin/"* "$tmp/osrm/"*
# Hace de osrm-routed: contesta según el mapa que «cargó» el doble y anota cada consulta.
cat > "$tmp/osrm.js" << 'DOBLE'
const fs = require('fs'), P = process.env.P;
require('http').createServer((q, r) => {
    fs.appendFileSync(P + '/llamadas', 'consulta ' + q.url + '\n');
    let mapa;
    try { mapa = fs.readFileSync(P + '/servido', 'utf8'); } catch { return q.socket.destroy(); }
    const ruta = q.url === '/route/v1/driving/-90.5133,14.6349;-90.7295,14.5586?overview=false';
    let j = { code: 'InvalidUrl' };
    if (ruta) j = mapa.includes('sin ruta') ? { code: 'NoRoute' } : { code: 'Ok', routes: [{ distance: mapa.includes('vacia') ? 0 : 38123, duration: 3000 }] };
    if (q.url === '/nearest/v1/driving/0,0') j = { code: 'Ok', waypoints: [{}] };
    r.end(JSON.stringify(j));
}).listen(0, '127.0.0.1', function () { fs.writeFileSync(P + '/puerto', String(this.address().port)); });
DOBLE
node "$tmp/osrm.js" &
servidor=$!
for _ in $(seq 100); do [ ! -s "$P/puerto" ] || break; sleep 0.1; done
[ -s "$P/puerto" ] || { echo "no arrancó el servidor que hace de OSRM" >&2; exit 1; }
# La espera por OSRM no tarda de verdad: cada pausa adelanta el reloj de bash.
# shellcheck disable=SC2016  # lo expande el guion editado
sed -i 's/^        sleep 2$/        SECONDS=$((SECONDS + 30))/' "$tmp/irisctl"
export ENV_PRUEBA="$dir/.env" SERVICIO="$tmp/servicio-osrm.sh" OSRM_BIN="$tmp/osrm"
grep -E '^IRIS_OSRM_URL=' "$dir/.env" > "$P/api-worker"

# --- ayudas ---
fallar() { echo "maps: $*" >&2; echo "--- salida:" >&2; cat "$tmp/salida" >&2; echo "--- llamadas:" >&2; cat "$P/llamadas" >&2; exit 1; }
correr() { # corre irisctl con los dobles; deja la salida en $tmp/salida y lo que hizo en $P/llamadas
    : > "$P/llamadas"
    PATH="$tmp/bin:$PATH" IRIS_MAPS_RAM_MB="${RAM:-1}" IRIS_MAPS_DISK_MB="${DISCO:-1}" IRIS_WAIT_S=1 \
        bash "$tmp/irisctl" "$@" --dir "$dir" > "$tmp/salida" 2>&1
}
bien() { local que="$1"; shift; correr "$@" || fallar "$que: debió terminar bien"; }
mal() { # <qué> <texto del mensaje> <orden…>
    local que="$1" texto="$2"; shift 2
    if correr "$@"; then fallar "$que: debió fallar"; fi
    grep -qF -- "$texto" "$tmp/salida" || fallar "$que: falta el mensaje «$texto»"
    [ ! -e "$dir/maps-work" ] || fallar "$que: quedó la descarga"
    [ ! -e "$P/contenedor" ] || fallar "$que: quedó el contenedor de la preparación"
}
hizo() { grep -qF "$1" "$P/llamadas" || fallar "falta: $1"; }
no_hizo() { if grep -qF "$1" "$P/llamadas"; then fallar "no debía: $1"; fi; }
dice() { grep -qF -- "$1" "$tmp/salida" || fallar "falta el mensaje «$1»"; }
sirve() { [ "$(cat "$P/servido" 2> /dev/null)" = "$1" ] || fallar "debía servir «$1»"; }
entorno() { grep -qxF "$1" "$dir/.env" || fallar "falta $1 en el .env"; }
mapas() { find "$VOL/maps" -mindepth 1 -maxdepth 1 2> /dev/null | wc -l; }
otro_segundo() { sleep 1.1; }     # las carpetas llevan la hora en segundos

# --- casos ---
: > "$tmp/salida"; : > "$P/llamadas"
for malo in "maps" "maps borrar" "upgrade --force" "maps status --force"; do
    # shellcheck disable=SC2086
    if PATH="$tmp/bin:$PATH" bash "$tmp/irisctl" $malo > /dev/null 2>&1; then fallar "«$malo» debió rechazarse"; fi
done

echo "calles 1" > "$P/extracto"
bien "estado sin mapa" maps status
dice "Street routing: off"; dice "Map: none"
[ ! -d "$VOL" ] || fallar "maps status creó el volumen"

RAM=99999999 mal "sin RAM" "not enough free RAM" maps prepare
no_hizo "descarga"
DISCO=999999999 mal "sin disco" "not enough free disk" maps prepare
no_hizo "descarga"
touch "$P/detenido"; mal "Iris detenido" "irisctl start" maps prepare; rm "$P/detenido"
touch "$P/sin-md5"; mal "sin md5" "could not download" maps prepare; rm "$P/sin-md5"
touch "$P/descarga-rota"; mal "md5 distinto" "md5 of the download does not match" maps prepare; rm "$P/descarga-rota"
echo 137 > "$P/falla-extract"; mal "sin memoria al preparar" "out of memory" maps prepare; rm "$P/falla-extract"
echo malo > "$P/extracto"; mal "primer mapa que no arranca" "routes stay in straight lines" maps prepare
hizo "osrm quitado"
[ "$(mapas)" = 0 ] || fallar "quedaron mapas a medias"
entorno IRIS_OSRM=false; entorno IRIS_OSRM_URL=

for ruta in "sin ruta" "vacia"; do
    echo "$ruta" > "$P/extracto"; otro_segundo
    mal "ruta de prueba: $ruta" "routes stay in straight lines" maps prepare
done
for espera in 0 0s 3 -3s abc "3 s" 3d; do
    sed -i "s|^IRIS_OSRM_ESPERA=.*|IRIS_OSRM_ESPERA=$espera|" "$dir/.env"
    mal "IRIS_OSRM_ESPERA=$espera" "invalid IRIS_OSRM_ESPERA" maps prepare; no_hizo "descarga"
done
sed -i 's|^IRIS_OSRM_ESPERA=.*|IRIS_OSRM_ESPERA=1m2.5s|' "$dir/.env"
sed -i 's|^IRIS_PUERTOS_ADMIN=.*|IRIS_PUERTOS_ADMIN=true|' "$dir/.env"
touch "$P/puerto-ocupado"; mal "puerto ocupado" "port 5000 (IRIS_OSRM_PUERTO) is already in use" maps prepare; rm "$P/puerto-ocupado"
no_hizo "descarga"
sed -i 's|^IRIS_PUERTOS_ADMIN=.*|IRIS_PUERTOS_ADMIN=false|' "$dir/.env"

# Sin datos, el servicio lo dice una sola vez, nombra la orden que los prepara, espera y toma el mapa solo.
PATH="$tmp/osrm:$PATH" sh "$SERVICIO" 2> "$tmp/salida" &
en_espera=$!
sleep 1
kill -0 "$en_espera" 2> /dev/null || fallar "osrm sin datos debió quedarse esperando"
[ "$(grep -c "irisctl maps prepare" "$tmp/salida")" = 1 ] || fallar "osrm sin datos debe decirlo una vez"
echo "llega luego" > "$VOL/iris.osrm.mldgr"
wait "$en_espera" || fallar "osrm no tomó el mapa que llegó"
sirve "llega luego"; rm "$VOL/iris.osrm.mldgr" "$P/servido"
PATH="$tmp/osrm:$PATH" sh "$SERVICIO" 2> "$tmp/salida" & en_espera=$!
sleep 0.5; kill "$en_espera"; wait "$en_espera" || fallar "osrm esperando debe detenerse con SIGTERM"
en_espera=""

# Iris no sana con las calles encendidas: todo vuelve como estaba y el mapa se conserva.
otro_segundo; echo "calles 1" > "$P/extracto"; touch "$P/enferma-con-calles"
mal "Iris no sana" "It was turned off again and Iris is healthy" maps prepare
entorno IRIS_OSRM=false; entorno IRIS_OSRM_URL=; hizo "osrm quitado"
[ "$(cat "$P/api-worker")" = "IRIS_OSRM_URL=" ] || fallar "api y worker quedaron con las calles encendidas"
rm "$P/enferma-con-calles"
# Un corte mientras se espera a que Iris sane: el .env no queda encendido sin haberlo comprobado.
touch "$P/api-lenta"
PATH="$tmp/bin:$PATH" IRIS_MAPS_RAM_MB=1 IRIS_MAPS_DISK_MB=1 setsid \
    bash "$tmp/irisctl" maps prepare --dir "$dir" > "$tmp/salida" 2>&1 &
corrida=$!
for _ in $(seq 100); do [ ! -f "$P/encendiendo" ] || break; sleep 0.1; done
entorno IRIS_OSRM=true
kill -s HUP -- "-$corrida"
wait "$corrida" 2> /dev/null && fallar "corte al encender: debió terminar con error"
entorno IRIS_OSRM=false; entorno IRIS_OSRM_URL=
rm "$P/api-lenta"
bien "repetir ya arreglado" maps prepare
no_hizo "descarga"; hizo "api y worker reiniciados"; hizo candado
sirve "calles 1"; dice "Guatemala City to Antigua Guatemala: 38.1 km, 50 min by street"
entorno IRIS_OSRM=true; entorno IRIS_OSRM_URL=http://osrm:5000
primero="$(cat "$VOL/current")"
[ ! -e "$VOL/maps/$primero/iris.osm.pbf" ] || fallar "quedó el extracto en el volumen"

bien "repetir sin cambios" maps prepare
no_hizo "descarga"; no_hizo "osrm recreado"; no_hizo "api y worker reiniciados"
bien "estado con mapa" maps status
dice "Street routing: on"; dice "Map: $primero"; dice "Test route: Guatemala City to Antigua Guatemala: 38.1 km"

# Actualizar: mientras se prepara sirve el anterior; un fallo en cualquier punto lo deja en servicio.
otro_segundo; echo "calles 2" > "$P/extracto"
echo 1 > "$P/falla-extract"; mal "falla al preparar" "did not change" maps prepare --force; rm "$P/falla-extract"
hizo "sirviendo calles 1"; sirve "calles 1"
[ "$(mapas)" = 1 ] || fallar "quedaron mapas a medias"
otro_segundo; echo malo > "$P/extracto"
mal "mapa nuevo que no arranca" "($primero) is back in service" maps prepare --force
sirve "calles 1"; [ "$(cat "$VOL/current")" = "$primero" ] || fallar "no volvió al mapa anterior"
[ "$(mapas)" = 1 ] || fallar "quedó el mapa que no arranca"

# La sesión se corta (señal a todo el grupo) mientras prepara: el contenedor sobrevive a su cliente. No
# queda nada a medias, sigue el mapa anterior y la siguiente corrida funciona.
echo "calles 1b" > "$P/extracto"; touch "$P/extract-lento"
for senal in HUP TERM INT KILL; do
    otro_segundo; rm -f "$P/preparando"; : > "$P/llamadas"
    # INT llega ignorada a los procesos en segundo plano de un guion: se restablece antes de empezar.
    PATH="$tmp/bin:$PATH" IRIS_MAPS_RAM_MB=1 IRIS_MAPS_DISK_MB=1 setsid env --default-signal=INT \
        bash "$tmp/irisctl" maps prepare --force --dir "$dir" > "$tmp/salida" 2>&1 &
    corrida=$!
    for _ in $(seq 100); do [ ! -f "$P/preparando" ] || break; sleep 0.1; done
    [ -f "$P/preparando" ] || fallar "$senal: no llegó a preparar"
    preparador="$(cat "$P/contenedor")"
    kill -s "$senal" -- "-$corrida"
    wait "$corrida" 2> /dev/null && fallar "$senal: debió terminar con error"
    if [ "$senal" = KILL ]; then
        kill -0 -- "-$preparador" 2> /dev/null || fallar "KILL: el contenedor debía quedar huérfano"
    else
        # Hasta 5 s: el sistema tarda un momento en recoger los procesos terminados.
        for _ in $(seq 50); do kill -0 -- "-$preparador" 2> /dev/null || break; sleep 0.1; done
        if kill -0 -- "-$preparador" 2> /dev/null; then fallar "$senal: quedó el contenedor de la preparación"; fi
        [ ! -e "$dir/maps-work" ] || fallar "$senal: quedó la descarga"
        [ "$(mapas)" = 1 ] || fallar "$senal: quedó un mapa a medias"
    fi
    sirve "calles 1"; [ "$(cat "$VOL/current")" = "$primero" ] || fallar "$senal: cambió el mapa en servicio"
done
rm "$P/extract-lento"; otro_segundo
bien "actualizar con un contenedor huérfano" maps prepare --force
sirve "calles 1b"; [ "$(mapas)" = 1 ] || fallar "quedaron mapas a medias"
primero="$(cat "$VOL/current")"

# Un problema ajeno al mapa (osrm no arranca, el panel se detiene) no lo descarta: sigue el anterior y la
# próxima corrida lo retoma sin descargar.
otro_segundo; echo "calles 1c" > "$P/extracto"
touch "$P/web-cae"; mal "el panel se detiene" "It is kept" maps prepare --force; rm "$P/web-cae" "$P/detenido"
dice "($primero) is back in service"; sirve "calles 1b"
bien "estado con un mapa por probar" maps status; dice "is prepared but not verified"
touch "$P/no-arranca"; mal "osrm no arranca" "It is kept" maps prepare; rm "$P/no-arranca"
no_hizo "descarga"; dice "did not start with the previous one"
bien "retomar el mapa por probar" maps prepare
no_hizo "descarga"; sirve "calles 1c"; [ "$(mapas)" = 1 ] || fallar "quedó el mapa anterior"
[ ! -e "$VOL/next" ] || fallar "quedó marcado como por probar"

# Restos de otra corrida y archivos ajenos: se borra solo lo que es de irisctl.
mkdir "$VOL/maps/20200101T000000Z" "$VOL/maps/ajeno"; echo a > "$VOL/ajeno"; mkdir "$dir/maps-work"
otro_segundo; echo "calles 2" > "$P/extracto"
bien "actualizar" maps prepare --force
sirve "calles 2"; no_hizo "api y worker reiniciados"
if [ ! -d "$VOL/maps/ajeno" ] || [ ! -f "$VOL/ajeno" ]; then fallar "borró algo ajeno"; fi
[ "$(mapas)" = 2 ] || fallar "quedaron mapas viejos"

# Corte entre cambiar de mapa y comprobarlo: la repetición lo comprueba y, si no sirve, vuelve al anterior.
segundo="$(cat "$VOL/current")"
mkdir "$VOL/maps/20990101T000000Z"; echo malo > "$VOL/maps/20990101T000000Z/iris.osrm.mldgr"
echo "$segundo" > "$VOL/maps/20990101T000000Z/previous"; echo 20990101T000000Z > "$VOL/current"
mal "mapa sin comprobar" "($segundo) is back in service" maps prepare
sirve "calles 2"

# Volumen de un laboratorio (/data/iris.osrm.*): se sirve tal cual y nunca se borra.
rm -rf "$VOL"; mkdir "$VOL"; rm -f "$P/servido"; echo laboratorio > "$VOL/iris.osrm.mldgr"
bien "mapa del laboratorio" maps prepare
no_hizo "descarga"; sirve laboratorio
hizo "consulta /nearest/v1/driving/0,0"; no_hizo "consulta /route"
echo malo > "$P/extracto"
mal "volver al del laboratorio" "(legacy) is back in service" maps prepare --force
sirve laboratorio
otro_segundo; echo "calles 3" > "$P/extracto"
bien "reemplazar el del laboratorio" maps prepare --force
sirve "calles 3"; [ -f "$VOL/iris.osrm.mldgr" ] || fallar "borró el mapa del laboratorio"

# Otra dirección u otro OSRM en el .env.
sed -i 's|^IRIS_OSRM_PBF_URL=.*|IRIS_OSRM_PBF_URL=http://ejemplo.com/x.osm.pbf|' "$dir/.env"
mal "extracto sin https" "invalid IRIS_OSRM_PBF_URL" maps prepare --force
sed -i -e 's|^IRIS_OSRM_PBF_URL=.*|IRIS_OSRM_PBF_URL=https://ejemplo.com/honduras-latest.osm.pbf|' "$dir/.env"
otro_segundo; bien "otro extracto" maps prepare --force
hizo "consulta /nearest/v1/driving/0,0"; no_hizo "consulta /route"
sed -i 's|^IRIS_OSRM_URL=.*|IRIS_OSRM_URL=http://10.0.0.5:5000|' "$dir/.env"
mal "OSRM de otro servidor" "points to another OSRM" maps prepare
entorno IRIS_OSRM_URL=http://10.0.0.5:5000

# El tope de la descarga con el curl real: el servidor declara el tamaño, no lo declara, o cabe.
sed -n '/^maps_download() {/,/^}/p' "$aqui/install.sh" > "$tmp/descarga.sh"
cat > "$tmp/archivos.js" << 'DOBLE'
require('http').createServer((q, r) => {
    if (q.url === '/declara') r.setHeader('Content-Length', 3000000);
    if (q.url === '/cabe') return r.end(Buffer.alloc(60000));
    let n = 0;
    const seguir = () => { while (n < 300) { n++; if (!r.write(Buffer.alloc(10000))) return r.once('drain', seguir); } r.end(); };
    r.on('error', () => {});
    seguir();
}).listen(0, '127.0.0.1', function () { require('fs').writeFileSync(process.env.P + '/puerto-archivos', String(this.address().port)); });
DOBLE
kill "$servidor"
node "$tmp/archivos.js" & servidor=$!
for _ in $(seq 100); do [ ! -s "$P/puerto-archivos" ] || break; sleep 0.1; done
(
    # shellcheck disable=SC2034  # la usa maps_download
    CURL=(curl -fsS --noproxy '*')
    # shellcheck source=/dev/null
    . "$tmp/descarga.sh"
    sitio="http://127.0.0.1:$(cat "$P/puerto-archivos")"
    maps_download 100 "$tmp/cabe" "$sitio/cabe" || { echo "maps: no bajó un archivo que cabe" >&2; exit 1; }
    for caso in declara no-declara; do
        rc=0; maps_download 100 "$tmp/$caso" "$sitio/$caso" 2> /dev/null || rc=$?
        [ "$rc" = 63 ] || { echo "maps: $caso: un archivo mayor que el tope terminó con $rc" >&2; exit 1; }
        [ ! -e "$tmp/$caso" ] || [ "$(stat -c %s "$tmp/$caso")" -le 102400 ] || { echo "maps: $caso: pasó del tope" >&2; exit 1; }
    done
    # Un curl que no respeta --max-filesize sin tamaño declarado (antes de 8.4): lo corta ulimit.
    # shellcheck disable=SC2016,SC2034
    CURL=(bash -c 'while [ "$1" != -o ]; do shift; done; head -c 3000000 /dev/zero > "$2"' viejo)
    rc=0; maps_download 100 "$tmp/viejo" x 2> /dev/null || rc=$?
    if [ "$rc" = 0 ] || [ "$(stat -c %s "$tmp/viejo")" -gt 102400 ]; then echo "maps: sin --max-filesize la descarga pasó del tope" >&2; exit 1; fi
) || exit 1

echo "irisctl maps: ok (con dobles de docker, curl y OSRM)"
