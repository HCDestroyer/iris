#!/usr/bin/env bash
# Vulnerabilidades conocidas que el código de la API (apps/api) de verdad llama, en la biblioteca
# estándar de Go (la del toolchain de go.mod) y en los módulos. Falla si hay alguna: se corrigen
# subiendo Go (go.mod y los Dockerfiles) o el módulo afectado.
#
# Las que están en un módulo requerido pero en código que Iris no llama solo se listan: no son
# alcanzables y govulncheck no falla por ellas.
#
#   scripts/vulns-go.sh             (make vulns; CI: job «Go (govulncheck)»)
#   GOVULNCHECK_VERSION=v1.11.0 scripts/vulns-go.sh
set -euo pipefail

raiz="$(cd "$(dirname "$0")/.." && pwd)"
version="${GOVULNCHECK_VERSION:-v1.11.0}"

cd "$raiz/apps/api"
# La versión de Go del repo (la del toolchain de go.mod). Se fija en GOTOOLCHAIN: si `go run` cambiara
# de toolchain para compilar govulncheck (porque su go.mod pide otro Go), ese cambio pasaría al `go`
# que govulncheck llama y analizaría la biblioteca estándar de otra versión.
go_repo="$(go env GOVERSION)"
echo "govulncheck $version con $go_repo en apps/api"
# Sale 3 si hay vulnerabilidades alcanzables (nivel de símbolo); 0 si no hay.
GOTOOLCHAIN="$go_repo" go run "golang.org/x/vuln/cmd/govulncheck@$version" ./...
