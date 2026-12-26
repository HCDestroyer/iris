#!/usr/bin/env bash
# Toda acción de GitHub de los workflows va fijada por SHA de commit con su versión en un
# comentario (`uses: dueño/accion@<40 hex> # vX.Y.Z`), o es local (`./`). Una etiqueta (`@v4`) se
# puede mover: si la acción se compromete, su código corre en main y escribe cachés que luego
# usan los workflows de publicación (auditoría web-infra M1 y B4).
# Revisa los workflows (`*.yml` y `*.yaml`) y las acciones compuestas del repo
# (`.github/actions/**/action.yml` o `action.yaml`).
set -euo pipefail
shopt -s nullglob globstar

cd "$(dirname "$0")/.."
archivos=(.github/workflows/*.yml .github/workflows/*.yaml .github/actions/**/action.yml .github/actions/**/action.yaml)
if [ ${#archivos[@]} -eq 0 ]; then
    echo "acciones de GitHub: no hay workflows"
    exit 0
fi
sueltas=$(grep -nHE '^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]' "${archivos[@]}" \
    | grep -vE 'uses:[[:space:]]+\./' \
    | grep -vE 'uses:[[:space:]]+[^@[:space:]]+@[0-9a-f]{40}[[:space:]]+#[[:space:]]+v[0-9]' || true)
if [ -n "$sueltas" ]; then
    echo "Acciones sin fijar por SHA (usa «@<sha de 40> # vX.Y.Z»):" >&2
    echo "$sueltas" >&2
    exit 1
fi
echo "acciones de GitHub: todas fijadas por SHA"
