#!/usr/bin/env bash
# Solo CI: el daemon de Docker del runner baja las imágenes de Docker Hub por el espejo público de
# Google (mirror.gcr.io, mismo contenido que Docker Hub), para no depender del acceso anónimo a Docker
# Hub, que bloquea la IP compartida de los runners (toomanyrequests / unauthorized). Si el espejo no
# tiene una imagen, el daemon vuelve solo a Docker Hub. No cambia las imágenes ni los Dockerfiles.
#
# Recarga el daemon con SIGHUP (registry-mirrors se recarga en caliente): no lo reinicia, así que los
# contenedores de `services:` que ya corren siguen vivos. Esos servicios arrancan antes de los pasos y
# por eso su `image:` apunta directo a mirror.gcr.io en el workflow.
set -euo pipefail

espejo="${ESPEJO_DOCKER:-https://mirror.gcr.io}"
config=/etc/docker/daemon.json

actual="{}"
if sudo test -s "$config"; then
    actual="$(sudo cat "$config")"
fi
nuevo="$(jq --arg e "$espejo" '.["registry-mirrors"] = ((.["registry-mirrors"] // []) + [$e] | unique)' <<<"$actual")"
sudo mkdir -p "$(dirname "$config")"
printf '%s\n' "$nuevo" | sudo tee "$config" >/dev/null

sudo kill -HUP "$(pidof dockerd)"

# El reload es asíncrono: espera a que el daemon reporte el espejo.
for _ in $(seq 1 20); do
    if grep -qF "${espejo%/}" <<<"$(docker info --format '{{json .RegistryConfig.Mirrors}}')"; then
        echo "Espejo de Docker Hub activo: $espejo"
        exit 0
    fi
    sleep 1
done
echo "::error::el daemon de Docker no tomó el espejo $espejo" >&2
docker info >&2 || true
exit 1
