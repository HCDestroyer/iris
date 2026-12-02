#!/usr/bin/env bash
# Smoke test of the Iris phone's TURN relay (service turn) with the production compose: Iris's own relay
# (/usr/local/bin/turn, built here from apps/api/cmd/turn into the same distroless base as the API image)
# starts on the host network as the nonroot user without capabilities and without any secret in its
# environment, stays up and healthy (its healthcheck answers through the control socket), waits for the
# panel's configuration without listening on the TURN port, and refuses a port below 1024.
# What it relays (only to the Issabel of each company and its audio range) is tested in Go against real
# UDP (internal/mensajeria/relevo and TestRelevoDePuntaAPunta). Needs Docker, Go and the host network
# (CI, job Infra). Contract: .claude/integration/contratos/voz.md §3.12 (E4c, "El relevo de audio").
set -euo pipefail

aqui="$(cd "$(dirname "$0")" && pwd)"
raiz="$(cd "$aqui/../.." && pwd)"
tmp="$(mktemp -d)"
proyecto="iris-prueba-turn-$$"
registro="iris-prueba-turn"
version="0.0.0-prueba"
puerto=34781

dc() { docker compose -p "$proyecto" --env-file "$tmp/.env" -f "$aqui/docker-compose.yml" "$@"; }
limpiar() {
    dc down -v --remove-orphans > /dev/null 2>&1 || true
    docker image rm -f "$registro/iris-api:$version" > /dev/null 2>&1 || true
    rm -rf -- "$tmp"
}
trap limpiar EXIT
falla() {
    echo "probar-turn: $*" >&2
    dc logs turn >&2 || true
    exit 1
}

# 1. The image: the turn binary on the API image's base (apps/api/Dockerfile, stage final).
base="$(sed -n 's/^FROM \(gcr\.io\/distroless\/static-debian12:nonroot@sha256:[0-9a-f]*\) AS final$/\1/p' "$raiz/apps/api/Dockerfile")"
[ -n "$base" ] || falla "the base image of apps/api/Dockerfile was not found"
mkdir -p "$tmp/imagen"
(cd "$raiz/apps/api" && CGO_ENABLED=0 go build -o "$tmp/imagen/turn" ./cmd/turn)
printf 'FROM %s\nCOPY turn /usr/local/bin/turn\nUSER nonroot:nonroot\nENTRYPOINT ["/usr/local/bin/turn"]\n' "$base" > "$tmp/imagen/Dockerfile"
docker build -q -t "$registro/iris-api:$version" "$tmp/imagen" > /dev/null

sed -e "s|^IRIS_DIR=.*|IRIS_DIR=$tmp|" -e "s|^IRIS_VERSION=.*|IRIS_VERSION=$version|" -e "s|^IRIS_REGISTRY=.*|IRIS_REGISTRY=$registro|" \
    -e 's|^IRIS_BASE_URL=.*|IRIS_BASE_URL=https://iris.example.com|' \
    -e 's|^IRIS_PG_CONTRASENA=.*|IRIS_PG_CONTRASENA=probar|' \
    -e 's|^IRIS_S3_SECRET_KEY=.*|IRIS_S3_SECRET_KEY=probar-s3|' \
    -e "s|^IRIS_TURN_PUERTO=.*|IRIS_TURN_PUERTO=$puerto|" \
    -e 's|^IRIS_TURN_PUERTO_MIN=.*|IRIS_TURN_PUERTO_MIN=49600|' \
    -e 's|^IRIS_TURN_PUERTO_MAX=.*|IRIS_TURN_PUERTO_MAX=49610|' "$aqui/.env.example" > "$tmp/.env"

# 2. Starts, stays up and becomes healthy (the healthcheck asks through the control socket).
dc up -d --no-deps turn
id="$(dc ps -q turn)"
[ -n "$id" ] || falla "the turn container does not exist"
salud=""
for _ in $(seq 1 30); do
    salud="$(docker inspect -f '{{.State.Health.Status}}' "$id")"
    [ "$salud" = healthy ] && break
    sleep 2
done
[ "$salud" = healthy ] || falla "turn is not healthy ($salud)"
[ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}} {{.HostConfig.NetworkMode}}' "$id")" = "true 0 host" ] || falla "turn did not stay up on the host network"

# PID 1 is turn itself, as the nonroot user (65532, the uid the control socket accepts) and without
# any capability. Distroless has no shell: read its /proc from the host.
pid="$(docker inspect -f '{{.State.Pid}}' "$id")"
estado="$(cat "/proc/$pid/status")" || falla "cannot read the process status"
printf '%s\n' "$estado" | grep -qE '^Name:[[:space:]]+turn$' || falla "PID 1 is not turn: $estado"
printf '%s\n' "$estado" | grep -qE '^Uid:[[:space:]]+65532[[:space:]]+65532[[:space:]]+65532[[:space:]]+65532$' || falla "turn is not uid 65532: $estado"
printf '%s\n' "$estado" | grep -qE '^CapEff:[[:space:]]+0+$' || falla "turn has capabilities: $estado"

# No secret in its environment (it gets everything from the messaging service through the socket).
if docker inspect -f '{{json .Config.Env}}' "$id" | grep -qiE 'SECRETO|CLAVE|CONTRASENA|TOKEN'; then
    falla "turn has a secret in its environment"
fi

# Without a configuration from the panel it does not listen on the TURN port.
salida="$(dc exec -T turn /usr/local/bin/turn estado)" || falla "turn estado failed"
printf '%s' "$salida" | grep -qF '"estado": "sin_configurar"' || falla "unexpected state: $salida"
if command -v ss > /dev/null && ss -Hlnu "sport = :$puerto" | grep -q .; then
    falla "turn listens on $puerto without a configuration"
fi
echo "turn: starts healthy, without privileges nor secrets, and waits for the panel's configuration"
dc down -v > /dev/null 2>&1

# 3. Refuses a privileged port (it runs without capabilities) with a clear message, and never starts.
if out="$(dc run --rm --no-deps -e IRIS_TURN_PUERTO=80 turn 2>&1)"; then
    falla "port 80: it started"
fi
printf '%s' "$out" | grep -qF -- "de 1024 a 65535" || falla "port 80: unexpected output: $out"
echo "turn: refuses port 80"
