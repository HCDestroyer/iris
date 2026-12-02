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

"$aqui/package.sh" 0.0.0 "$tmp/dist" > /dev/null
(cd "$tmp/dist" && sha256sum -c --quiet iris-0.0.0.tar.gz.sha256 install.sh.sha256)
for f in docker-compose.yml docker-compose.admin-ports.yml env.example install.sh README.md VERSION MIGRATION backup/respaldar.sh backup/restaurar.sh; do
    tar -tzf "$tmp/dist/iris-0.0.0.tar.gz" "iris-0.0.0/$f" > /dev/null
done
bash "$tmp/dist/install.sh" --help > /dev/null
echo "paquete de instalación: ok"
