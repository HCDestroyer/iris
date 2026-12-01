#!/usr/bin/env bash
# Vulnerabilidades conocidas que el relevo de audio del teléfono (expuesto a internet) de verdad llama,
# en sus dependencias (cmd/turn e internal/mensajeria/relevo). Falla si hay alguna.
#
# Las de la biblioteca estándar se informan pero no fallan: dependen de la versión de Go del repositorio
# (go.mod), que se sube aparte. govulncheck v1.1.4 es la última que corre con Go 1.24.
set -euo pipefail

raiz="$(cd "$(dirname "$0")/.." && pwd)"
salida="$(mktemp)"
trap 'rm -f "$salida"' EXIT

cd "$raiz/apps/api"
go run golang.org/x/vuln/cmd/govulncheck@v1.1.4 -format json ./cmd/turn/... ./internal/mensajeria/relevo/... > "$salida"

llamadas() { # <filtro jq de módulo>
    jq -r "select(.finding != null) | .finding | select(.trace[0].function != null and ($1)) | \"\(.trace[0].module) \(.osv)\"" "$salida" | sort -u
}
stdlib="$(llamadas '.trace[0].module == "stdlib"')"
if [ -n "$stdlib" ]; then
    echo "relevo: avisos de la biblioteca estándar de Go (se corrigen subiendo Go):"
    printf '  %s\n' "$stdlib"
fi
modulos="$(llamadas '.trace[0].module != "stdlib"')"
if [ -n "$modulos" ]; then
    echo "relevo: dependencias con vulnerabilidades que el relevo llama:" >&2
    printf '  %s\n' "$modulos" >&2
    exit 1
fi
echo "relevo: sin vulnerabilidades en sus dependencias"
