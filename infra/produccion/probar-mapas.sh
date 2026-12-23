#!/usr/bin/env bash
# Prueba `irisctl maps prepare|status` y el arranque del servicio osrm sin daemon de Docker, sin red y sin
# root: docker, curl y los programas de OSRM son dobles. Los guiones que irisctl corre dentro del
# contenedor y la orden del servicio osrm son los reales (sobre una carpeta en vez del volumen). La llama
# verificar.sh (`make lint-infra` y CI). NO prueba OSRM de verdad ni la descarga de Geofabrik.
set -euo pipefail

aqui="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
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
    jq -r '.services.osrm.command[2]' | sed -e 's/\$\$/$/g' -e "s|/data|$VOL|g" > "$tmp/servicio-osrm.sh"

# --- dobles ---
cat > "$tmp/osrm/osrm-extract" << 'DOBLE'
#!/bin/sh
[ ! -f "$P/falla-extract" ] || exit "$(cat "$P/falla-extract")"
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
while [ $# -gt 0 ]; do [ "$1" != -o ] || sale="$2"; shift; done
case "$u" in
    */api/v1/salud) echo '{"estado":"ok"}' ;;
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
    PATH="$OSRM_BIN:$PATH" sh "$SERVICIO" 2> "$P/registro-osrm" || true
}
case "$1" in
    info) case "$*" in *DockerRootDir*) echo "$P" ;; esac ;;
    version) echo 29.0.0 ;;
    rm) ;;
    image) ;;
    volume) [ -d "$VOL" ] ;;
    run)
        [ -d "$VOL" ] || { echo "docker run antes de crear el volumen con compose" >&2; exit 1; }
        entrada=""
        while [ "$1" != -c ]; do
            case "$1" in *:/in:ro) entrada="${1%:/in:ro}" ;; esac
            shift
        done
        guion="${2//\/data/$VOL}"; guion="${guion//\/in\//$entrada/}"
        shift 2
        [ -z "$entrada" ] || [ ! -f "$P/servido" ] || echo "sirviendo $(cat "$P/servido")" >> "$P/llamadas"
        PATH="$OSRM_BIN:$PATH" sh -c "$guion" "$@"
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
                [ ! -f "$P/corte-al-reiniciar" ] || { rm "$P/corte-al-reiniciar"; exit 130; }
                nuevo="$(grep -E '^IRIS_OSRM(_URL)?=' "$ENV_PRUEBA" | md5sum)"
                [ "$nuevo" = "$(cat "$P/api-worker")" ] || { echo "api y worker reiniciados" >> "$P/llamadas"; echo "$nuevo" > "$P/api-worker"; } ;;
            "exec -T web node "*) [ -f "$P/servido" ] || exit 1; for u in "$@"; do :; done; echo "ruta de prueba $u" ;;
            "logs "*) cat "$P/registro-osrm" ;;
            "rm -sf osrm") rm -f "$P/servido"; echo "osrm quitado" >> "$P/llamadas" ;;
            *) echo "doble de docker compose: orden inesperada: $orden $*" >&2; exit 99 ;;
        esac
        ;;
    *) echo "doble de docker: orden inesperada: $*" >&2; exit 99 ;;
esac
DOBLE
chmod +x "$tmp/bin/"* "$tmp/osrm/"*
# La espera por OSRM no tarda de verdad: cada pausa adelanta el reloj de bash.
# shellcheck disable=SC2016  # lo expande el guion editado
sed -i 's/^        sleep 2$/        SECONDS=$((SECONDS + 30))/' "$tmp/irisctl"
export ENV_PRUEBA="$dir/.env" SERVICIO="$tmp/servicio-osrm.sh" OSRM_BIN="$tmp/osrm"
grep -E '^IRIS_OSRM(_URL)?=' "$dir/.env" | md5sum > "$P/api-worker"

# --- ayudas ---
fallar() { echo "maps: $*" >&2; echo "--- salida:" >&2; cat "$tmp/salida" >&2; echo "--- llamadas:" >&2; cat "$P/llamadas" >&2; exit 1; }
correr() { # corre irisctl con los dobles; deja la salida en $tmp/salida y lo que hizo en $P/llamadas
    : > "$P/llamadas"
    PATH="$tmp/bin:$PATH" IRIS_MAPS_RAM_MB="${RAM:-1}" IRIS_MAPS_DISK_MB="${DISCO:-1}" \
        bash "$tmp/irisctl" "$@" --dir "$dir" > "$tmp/salida" 2>&1
}
bien() { local que="$1"; shift; correr "$@" || fallar "$que: debió terminar bien"; }
mal() { # <qué> <texto del mensaje> <orden…>
    local que="$1" texto="$2"; shift 2
    if correr "$@"; then fallar "$que: debió fallar"; fi
    grep -qF -- "$texto" "$tmp/salida" || fallar "$que: falta el mensaje «$texto»"
    [ ! -e "$dir/maps-work" ] || fallar "$que: quedó la descarga"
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

# Sin datos, el servicio nombra la orden que los prepara.
if PATH="$tmp/osrm:$PATH" sh "$SERVICIO" 2> "$tmp/salida"; then fallar "osrm sin datos debió terminar con error"; fi
dice "irisctl maps prepare"

# Primer mapa, con un corte justo antes de reiniciar api y worker: al repetir, termina lo que faltaba.
echo "calles 1" > "$P/extracto"
touch "$P/corte-al-reiniciar"; mal "corte al reiniciar" "the map is ready" maps prepare
sirve "calles 1"
bien "repetir tras el corte" maps prepare
no_hizo "descarga"; hizo "api y worker reiniciados"; hizo candado
dice "route/v1/driving/-90.5133,14.6349;-90.7295,14.5586"
entorno IRIS_OSRM=true; entorno IRIS_OSRM_URL=http://osrm:5000
primero="$(cat "$VOL/current")"
[ ! -e "$VOL/maps/$primero/iris.osm.pbf" ] || fallar "quedó el extracto en el volumen"

bien "repetir sin cambios" maps prepare
no_hizo "descarga"; no_hizo "osrm recreado"; no_hizo "api y worker reiniciados"
bien "estado con mapa" maps status
dice "Street routing: on"; dice "Map: $primero"; dice "Test route: ruta de prueba"

# Actualizar: mientras se prepara sirve el anterior; un fallo en cualquier punto lo deja en servicio.
otro_segundo; echo "calles 2" > "$P/extracto"
echo 1 > "$P/falla-extract"; mal "falla al preparar" "did not change" maps prepare --force; rm "$P/falla-extract"
hizo "sirviendo calles 1"; sirve "calles 1"
[ "$(mapas)" = 1 ] || fallar "quedaron mapas a medias"
otro_segundo; echo malo > "$P/extracto"
mal "mapa nuevo que no arranca" "($primero) is back in service" maps prepare --force
sirve "calles 1"; [ "$(cat "$VOL/current")" = "$primero" ] || fallar "no volvió al mapa anterior"
[ "$(mapas)" = 1 ] || fallar "quedó el mapa que no arranca"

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
dice "/nearest/v1/driving/"
sed -i 's|^IRIS_OSRM_URL=.*|IRIS_OSRM_URL=http://10.0.0.5:5000|' "$dir/.env"
mal "OSRM de otro servidor" "points to another OSRM" maps prepare
entorno IRIS_OSRM_URL=http://10.0.0.5:5000

echo "irisctl maps: ok (con dobles de docker y curl)"
