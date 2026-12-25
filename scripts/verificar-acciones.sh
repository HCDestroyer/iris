#!/usr/bin/env bash
# Toda acción de GitHub de los workflows va fijada por SHA de commit con su versión en un
# comentario (`uses: dueño/accion@<40 hex> # vX.Y.Z`), o es local (`./`). Una etiqueta (`@v4`) se
# puede mover: si la acción se compromete, su código corre en main y escribe cachés que luego
# usan los workflows de publicación (auditoría web-infra M1 y B4).
set -euo pipefail

cd "$(dirname "$0")/.."
sueltas=$(grep -nE '^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]' .github/workflows/*.yml \
    | grep -vE 'uses:[[:space:]]+\./' \
    | grep -vE 'uses:[[:space:]]+[^@[:space:]]+@[0-9a-f]{40}[[:space:]]+#[[:space:]]+v[0-9]' || true)
if [ -n "$sueltas" ]; then
    echo "Acciones sin fijar por SHA (usa «@<sha de 40> # vX.Y.Z»):" >&2
    echo "$sueltas" >&2
    exit 1
fi
echo "acciones de GitHub: todas fijadas por SHA"
