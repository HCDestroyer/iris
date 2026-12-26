#!/usr/bin/env bash
# Checks the production install files without Docker images: `docker compose config` of the
# production compose with the env template (and the osrm profile), and that package.sh builds a
# package whose tarball holds what install.sh expects. Used by `make lint-infra` and CI.
set -euo pipefail

aqui="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

sed -e "s|^IRIS_DIR=.*|IRIS_DIR=$tmp|" -e 's|^IRIS_VERSION=.*|IRIS_VERSION=0.0.0|' \
    -e 's|^IRIS_BASE_URL=.*|IRIS_BASE_URL=https://iris.example.com|' \
    -e 's|^IRIS_PG_CONTRASENA=.*|IRIS_PG_CONTRASENA=verificar|' \
    -e 's|^IRIS_S3_SECRET_KEY=.*|IRIS_S3_SECRET_KEY=verificar-s3|' "$aqui/.env.example" > "$tmp/.env"
docker compose --env-file "$tmp/.env" -f "$aqui/docker-compose.yml" --profile osrm config --quiet
docker compose --env-file "$tmp/.env" -f "$aqui/docker-compose.yml" -f "$aqui/docker-compose.admin-ports.yml" --profile osrm config --quiet
echo "compose de producción: ok"

# La mensajería borra del almacén la foto de un mensaje del chat eliminado: debe ver el mismo
# almacenamiento de adjuntos que la API (variables IRIS_ADJUNTOS_ALMACEN, IRIS_ADJUNTOS_DIR e
# IRIS_S3_*, y los mismos volúmenes), en producción y en dev.
mismo_almacen() { # <descripción> <argumentos de docker compose…>
    local desc="$1"; shift
    local dif
    dif="$(docker compose "$@" config --format json | jq -r '
        def almacen($s): {env: (.services[$s].environment // {} | with_entries(select(.key | test("^IRIS_(ADJUNTOS_ALMACEN|ADJUNTOS_DIR|S3_)")))),
                          vol: ([.services[$s].volumes // [] | .[] | .target | select(. != "/run/iris/secrets" and . != "/run/iris-telefono")] | sort)};
        . as $c | ["mensajeria", "worker"][] as $s | select(($c | almacen($s)) != ($c | almacen("api"))) | $s')"
    if [ -n "$dif" ]; then
        echo "$desc: estos servicios no tienen el mismo almacenamiento de adjuntos que la API: $dif" >&2
        exit 1
    fi
    echo "$desc: mensajería y worker con el almacén de adjuntos de la API"
}
mismo_almacen "compose de producción" --env-file "$tmp/.env" -f "$aqui/docker-compose.yml"

# Notificaciones push: solo la API (estado en /salud) y el worker (envío) montan, de solo lectura, la
# carpeta de secretos con el JSON de la cuenta de servicio de Firebase; mensajería y migrar no. El
# .env de ejemplo trae IRIS_FCM_* vacías (push apagado por defecto; docs/runbooks/notificaciones-push.md).
secretos_push() { # <descripción> <argumentos de docker compose…>
    local desc="$1"; shift
    local mal
    mal="$(docker compose "$@" config --format json | jq -r '
        def montajes($c; $s): [$c.services[$s].volumes // [] | .[] | select(.target == "/run/iris/secrets")];
        . as $c
        | ((["api", "worker"][] as $s | select((montajes($c; $s) | map(select(.read_only == true)) | length) != 1) | "\($s) sin el montaje de solo lectura"),
           (["mensajeria", "migrar"][] as $s | select((montajes($c; $s) | length) != 0) | "\($s) no debe tenerlo"))')"
    if [ -n "$mal" ]; then
        echo "$desc: /run/iris/secrets: $mal" >&2
        exit 1
    fi
    echo "$desc: secretos de push de solo lectura solo en api y worker"
}
secretos_push "compose de producción" --env-file "$tmp/.env" -f "$aqui/docker-compose.yml"
secretos_push "compose de dev" -f "$aqui/../docker-compose.yml" --env-file "$aqui/../../.env.example" --profile app
# El relevo del teléfono (turn): sin secretos en su entorno; el socket de control solo lo montan turn y
# mensajería (contratos/voz.md §3.12).
relevo="$(docker compose --env-file "$tmp/.env" -f "$aqui/docker-compose.yml" config --format json | jq -r '
    . as $c
    | ([$c.services | to_entries[] | select([.value.volumes // [] | .[] | select(.target == "/run/iris-telefono")] | length > 0) | .key] | sort) as $con
    | (if $con != ["mensajeria", "turn"] then "el socket del relevo lo montan \($con)" else empty end),
      ($c.services.turn.environment // {} | keys[] | select(test("SECRETO|CLAVE|CONTRASENA|TOKEN")) | "turn tiene \(.) en su entorno"),
      (if $c.services.turn.network_mode != "host" then "turn no está en la red del host" else empty end),
      (if ($c.services.turn.cap_drop // []) != ["ALL"] then "turn con capacidades" else empty end),
      (if ($c.services.turn.pids_limit // 0) < 256 or ($c.services.turn.mem_limit // 0) == 0 or ($c.services.turn.ulimits.nofile // null) == null
       then "turn sin pids_limit (≥ 256), mem_limit o ulimits nofile" else empty end),
      # 1536 conexiones TCP del relevo + 200 sockets UDP de relevo + margen (relevo/servidor.go).
      (if ($c.services.turn.ulimits.nofile.soft // $c.services.turn.ulimits.nofile // 0 | tonumber? // 0) < 4096
       then "turn con ulimits nofile < 4096 (el relevo admite 1536 conexiones TCP)" else empty end),
      (if ($c.services.turn.environment.GOMAXPROCS // "") != "4" then "turn sin GOMAXPROCS=4" else empty end),
      # GOMEMLIMIT por debajo de mem_limit: el GC recoge antes de que el contenedor llegue a su tope.
      (def bytes: tostring | capture("^(?<n>[0-9]+)(?<u>[A-Za-z]*)$")
         | (.n | tonumber) * ({"": 1, "b": 1, "k": 1024, "kb": 1024, "kib": 1024, "m": 1048576, "mb": 1048576, "mib": 1048576,
             "g": 1073741824, "gb": 1073741824, "gib": 1073741824}[.u | ascii_downcase] // 0);
       ($c.services.turn.environment.GOMEMLIMIT // "") as $gml
       | ($c.services.turn.mem_limit // 0) as $ml
       | if $gml == "" then "turn sin GOMEMLIMIT"
         elif (($gml | bytes) // 0) == 0 or (($ml | bytes) // 0) == 0 or ($gml | bytes) >= ($ml | bytes)
         then "turn con GOMEMLIMIT (\($gml)) que no queda por debajo de mem_limit (\($ml))" else empty end)')"
if [ -n "$relevo" ]; then
    echo "compose de producción: $relevo" >&2
    exit 1
fi
echo "compose de producción: relevo del teléfono sin secretos en el entorno y con el socket solo en turn y mensajería"
for v in IRIS_FCM_PROYECTO IRIS_FCM_CREDENCIALES; do
    grep -qE "^$v=$" "$aqui/.env.example" || { echo "$v debe estar vacía en infra/produccion/.env.example" >&2; exit 1; }
done
mismo_almacen "compose de dev" -f "$aqui/../docker-compose.yml" --env-file "$aqui/../../.env.example" --profile app

# IP donde se publican el panel y la API (IRIS_WEB_ENLACE / IRIS_API_ENLACE): por defecto 127.0.0.1, y un
# valor propio llega al compose; solo esos dos servicios publican puertos (Postgres, MinIO y Redis no).
publicados() { # <argumentos de docker compose…>: «servicio host_ip:puerto» por cada puerto publicado
    docker compose "$@" config --format json | jq -r '
        .services | to_entries[] | .key as $s | (.value.ports // [])[] | "\($s) \(.host_ip):\(.published)"' | sort
}
base=(-f "$aqui/docker-compose.yml")
esperado="api 127.0.0.1:8080
web 127.0.0.1:3000"
[ "$(publicados --env-file "$tmp/.env" "${base[@]}")" = "$esperado" ] ||
    { echo "compose de producción: por defecto solo api y web en 127.0.0.1" >&2; publicados --env-file "$tmp/.env" "${base[@]}" >&2; exit 1; }
if ! grep -qE '^IRIS_WEB_ENLACE=127\.0\.0\.1$' "$aqui/.env.example" || ! grep -qE '^IRIS_API_ENLACE=127\.0\.0\.1$' "$aqui/.env.example"; then
    echo "infra/produccion/.env.example debe traer IRIS_WEB_ENLACE e IRIS_API_ENLACE con 127.0.0.1" >&2
    exit 1
fi
sed -e 's|^IRIS_WEB_ENLACE=.*|IRIS_WEB_ENLACE=192.168.1.10|' -e 's|^IRIS_API_ENLACE=.*|IRIS_API_ENLACE=0.0.0.0|' "$tmp/.env" > "$tmp/.env.enlace"
[ "$(publicados --env-file "$tmp/.env.enlace" "${base[@]}")" = "api 0.0.0.0:8080
web 192.168.1.10:3000" ] || { echo "compose de producción: IRIS_*_ENLACE no llega a los puertos publicados" >&2; exit 1; }
echo "compose de producción: puertos publicados en 127.0.0.1 por defecto y en la IP de IRIS_*_ENLACE"

# install.sh: --enlace / --enlace-web / --enlace-api solo aceptan una IPv4 o 0.0.0.0 (se valida al leer
# los argumentos: no hace falta root ni Docker), y `irisctl upgrade` conserva el valor del .env:
# env_add_missing solo agrega las variables que faltan, nunca pisa las que ya están.
for opcion in --enlace --enlace-web --enlace-api; do
    for mala in 999.1.1.1 1.2.3 01.2.3.4 localhost 10.0.0.1/24 ::1 '1.2.3.4 '; do
        if salida="$(bash "$aqui/install.sh" "$opcion" "$mala" --help 2>&1)"; then
            echo "install.sh $opcion '$mala' debió rechazarse" >&2; exit 1
        fi
        case "$salida" in *"invalid IP for $opcion"*) ;; *) echo "install.sh $opcion '$mala': mensaje inesperado: $salida" >&2; exit 1 ;; esac
    done
    for buena in 127.0.0.1 0.0.0.0 192.168.1.10 10.0.0.255; do
        bash "$aqui/install.sh" "$opcion" "$buena" --help > /dev/null ||
            { echo "install.sh $opcion $buena debió aceptarse" >&2; exit 1; }
    done
done
bash "$aqui/install.sh" --enlace-web --help > /dev/null 2>&1 && { echo "install.sh --enlace-web sin valor debió fallar" >&2; exit 1; }
{ sed -n '/^env_get() {/,/^}/p;/^env_has() /p;/^env_add_missing() {/,/^}/p' "$aqui/install.sh"; } > "$tmp/funciones.sh"
(
    set -euo pipefail
    ENV_FILE="$tmp/.env.upgrade"
    # shellcheck source=/dev/null
    . "$tmp/funciones.sh"
    printf 'IRIS_VERSION=0.0.0\nIRIS_WEB_ENLACE=192.168.1.10\n' > "$ENV_FILE"
    env_add_missing "$aqui/.env.example"
    [ "$(env_get IRIS_WEB_ENLACE)" = 192.168.1.10 ] || { echo "upgrade pisó IRIS_WEB_ENLACE" >&2; exit 1; }
    [ "$(env_get IRIS_API_ENLACE)" = 127.0.0.1 ] || { echo "upgrade no agregó IRIS_API_ENLACE con su valor por defecto" >&2; exit 1; }
) || exit 1
echo "install.sh: --enlace validado y upgrade conserva IRIS_*_ENLACE"

# Rutas por calles: solo la API y el worker (recalcula rutas) reciben la dirección y el plazo de OSRM del
# .env, y encenderlas no cambia la configuración de ningún otro servicio (compose no los recrea).
sed -e 's|^IRIS_OSRM=.*|IRIS_OSRM=true|' -e 's|^IRIS_OSRM_URL=.*|IRIS_OSRM_URL=http://osrm:5000|' \
    -e 's|^IRIS_OSRM_ESPERA=.*|IRIS_OSRM_ESPERA=7s|' "$tmp/.env" > "$tmp/.env.osrm"
cp "$tmp/.env" "$tmp/.env.antes"
huellas() { cp "$1" "$tmp/.env"; docker compose --env-file "$tmp/.env" "${base[@]}" config --hash '*' | sort; } # env_file lee $IRIS_DIR/.env
huellas "$tmp/.env.osrm" > "$tmp/huellas.si"
calles="$(docker compose --env-file "$tmp/.env" "${base[@]}" config --format json | jq -r '
    .services | to_entries[] | select((.value.environment.IRIS_OSRM_URL // "") != "") | "\(.key) \(.value.environment.IRIS_OSRM_URL) \(.value.environment.IRIS_OSRM_ESPERA)"' | sort)"
huellas "$tmp/.env.antes" > "$tmp/huellas.no"
[ "$calles" = "api http://osrm:5000 7s
worker http://osrm:5000 7s" ] || { echo "compose de producción: IRIS_OSRM_URL e IRIS_OSRM_ESPERA deben llegar solo a api y worker: $calles" >&2; exit 1; }
cambian="$(comm -3 "$tmp/huellas.no" "$tmp/huellas.si" | awk '{ print $1 }' | sort -u | tr '\n' ' ')"
[ "$cambian" = "api worker " ] || { echo "compose de producción: encender OSRM recrearía: $cambian" >&2; exit 1; }
echo "compose de producción: IRIS_OSRM_URL e IRIS_OSRM_ESPERA solo en api y worker, y encenderlas no recrea nada más"

# El máximo de conexiones a la base puesto en el .env llega a los tres procesos que abren un pool.
sed 's|^IRIS_DB_MAX_CONEXIONES=.*|IRIS_DB_MAX_CONEXIONES=40|' "$tmp/.env.antes" > "$tmp/.env"
conexiones="$(docker compose --env-file "$tmp/.env" "${base[@]}" config --format json | jq -r '
    .services | to_entries[] | select(.key == ("api", "mensajeria", "worker")) | "\(.key) \(.value.environment.IRIS_DB_MAX_CONEXIONES)"' | sort)"
cp "$tmp/.env.antes" "$tmp/.env"
[ "$conexiones" = "api 40
mensajeria 40
worker 40" ] || { echo "compose de producción: IRIS_DB_MAX_CONEXIONES debe llegar a api, mensajeria y worker: $conexiones" >&2; exit 1; }
echo "compose de producción: IRIS_DB_MAX_CONEXIONES llega a api, mensajeria y worker"
"$aqui/probar-mapas.sh"

"$aqui/package.sh" 0.0.0 "$tmp/dist" > /dev/null
(cd "$tmp/dist" && sha256sum -c --quiet iris-0.0.0.tar.gz.sha256 install.sh.sha256)
for f in docker-compose.yml docker-compose.admin-ports.yml env.example install.sh README.md VERSION MIGRATION backup/respaldar.sh backup/restaurar.sh; do
    tar -tzf "$tmp/dist/iris-0.0.0.tar.gz" "iris-0.0.0/$f" > /dev/null
done
bash "$tmp/dist/install.sh" --help > /dev/null
echo "paquete de instalación: ok"
