#!/usr/bin/env bash
# Iris production installer and manager (docs/runbooks/install.md).
#
# Install (Ubuntu/Debian with Docker), from the latest GitHub Release:
#
#   curl -fsSLO https://github.com/HCDestroyer/iris/releases/latest/download/install.sh
#   curl -fsSLO https://github.com/HCDestroyer/iris/releases/latest/download/install.sh.sha256
#   sha256sum -c install.sh.sha256 && sudo bash install.sh
#
# It never builds anything: it downloads the release package (production docker-compose.yml and
# scripts), verifies its sha256, writes <dir>/.env (mode 600) with generated secrets, pulls the
# images from ghcr.io, runs the migrations, starts Iris and waits until it is healthy. Running it
# again is safe: existing settings and secrets are kept, and an interrupted install or lab migration
# resumes where it stopped. After the install, the same script is available as `irisctl`.
#
# Usage: install.sh [command] [options]
#
# Commands:
#   install          install or reconfigure (default)
#   upgrade          back up the database, then move to a newer version (--version X.Y.Z or latest)
#   status           installed and latest version, containers and health
#   logs [service]   follow the logs (api, mensajeria, worker, web, postgres, minio...)
#   stop             stop every container (data is kept)
#   start            start everything again and wait until it is healthy
#   backup           database backup now (encrypted with age; infra/respaldo/respaldar.sh)
#   create-admin     create an administrator; the password is printed once
#   maps prepare     download and prepare the streets (OSRM) and turn street routing on; run again with
#                    --force to update them. Whatever is in service keeps working until the new map is ready
#   maps status      street routing: on or off, map in service and a test route
#   compose ARGS     run docker compose on the installation (e.g. irisctl compose ps)
#   version          print the installed version
#
# Install options (anything missing is asked for when there is a terminal):
#   --url URL              public address of the panel, e.g. https://iris.example.com (IRIS_BASE_URL)
#   --argos-origin URL     ArgosISP origin(s) allowed to connect, comma separated (IRIS_ARGOS_ORIGENES)
#   --horus-origin URL     Horus origin(s) allowed to connect, comma separated (IRIS_HORUS_ORIGENES)
#   --web-port N           panel port on 127.0.0.1, the reverse proxy target (IRIS_WEB_PUERTO; 3000)
#   --api-port N           API port on 127.0.0.1, for local checks (IRIS_API_PUERTO; 8080)
#   --enlace IP            IP where the panel AND the API are published, for a reverse proxy on another
#                          machine: the server's internal IP, or 0.0.0.0 (IRIS_WEB_ENLACE and
#                          IRIS_API_ENLACE; 127.0.0.1). Anything else than 127.0.0.1 exposes the
#                          ports on that network: limit them to the proxy's IP in the firewall
#   --enlace-web IP        same, only for the panel (IRIS_WEB_ENLACE)
#   --enlace-api IP        same, only for the API (IRIS_API_ENLACE)
#   --version X.Y.Z        version to install (default: latest release with an install package)
#   --dir PATH             install folder (default /opt/iris)
#   --from-lab ENV_FILE    migrate a `make dev-app` lab install: reuse its .env, database and
#                          attachments (auto-detected when the lab containers exist)
#   --keep-db-password     with a lab: keep the lab database password (default: replace the dev
#                          default "iris" with a generated one)
#   --with-osrm            also run the OSRM routing service (then: irisctl maps prepare, which gets its data)
#   --admin-email EMAIL    create the first administrator with this email
#   --admin-name NAME      name of that administrator (default "Administrator")
#   --no-admin             do not offer to create an administrator
#   --skip-backup          with a lab: migrate without a backup first (not recommended)
#   --fcm-credentials FILE push notifications: Firebase service account JSON; copied to
#                          <dir>/secrets/ (read-only for the containers) with IRIS_FCM_* in the .env
#   --fcm-project ID       Firebase project id (default: project_id of the JSON)
#   --no-fcm               turn push notifications off (keeps the copied file)
#   -y, --yes              never ask; fail if something required is missing
#
# Upgrade options: --version X.Y.Z, --skip-backup (not recommended), -y/--yes.
# maps prepare options: --force (download and prepare again even if there is a map).
#
# Environment (tests and offline servers): IRIS_DIR, IRIS_REPO (HCDestroyer/iris), IRIS_SOURCE
# (local folder with iris-<v>.tar.gz, its .sha256 and a `latest` file, instead of GitHub),
# IRIS_SKIP_PULL=1 (images already loaded), IRIS_WAIT_S (seconds to wait for health, 300),
# IRIS_AGE_URL (where to download the age binary when apt has no package), IRIS_MAPS_RAM_MB and
# IRIS_MAPS_DISK_MB (free RAM and disk that maps prepare requires, instead of its estimate).
set -Eeuo pipefail

# Everything runs inside main(), called on the last line, so bash reads the whole file before running
# anything (safe with `curl ... | bash`). Commands that could read stdin get </dev/null; questions
# read /dev/tty.
main() {

REPO="${IRIS_REPO:-HCDestroyer/iris}"
SOURCE="${IRIS_SOURCE:-}"
DIR="${IRIS_DIR:-/opt/iris}"
WAIT_S="${IRIS_WAIT_S:-300}"
COMPOSE_MIN=2.24
DOCKER_SAFE_LOCALHOST=28
KEEP_RELEASES=3
# age for encrypted backups, when the distribution has no package (Ubuntu 20.04): official release
# binaries, pinned by sha256.
AGE_VERSION=v1.2.1
age_sha256() {
    case "$1" in
        amd64) echo 7df45a6cc87d4da11cc03a539a7470c15b1041ab2b396af088fe9990f7c79d50 ;;
        arm64) echo 57fd79a7ece5fe501f351b9dd51a82fbee1ea8db65a8839db17f5c080245e99f ;;
    esac
}
AGE_URL="${IRIS_AGE_URL:-https://github.com/FiloSottile/age/releases/download/$AGE_VERSION}"
CURL=(curl -fsSL --proto '=https' --tlsv1.2 --retry 3)

log() { printf '\033[1m==>\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,/^set -E/{/^#/p}' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

# --- arguments -------------------------------------------------------------------------------
CMD=install
case "${1:-}" in
    install | upgrade | status | logs | stop | start | backup | create-admin | maps | compose | version) CMD="$1"; shift ;;
    help | -h | --help) usage 0 ;;
    '' | -*) ;;
    *) die "unknown command: $1 (see --help)" ;;
esac

WEB_BIND="" API_BIND=""
URL="" ARGOS="" HORUS="" WEB_PORT="" API_PORT="" VERSION="" FROM_LAB="" ADMIN_EMAIL="" ADMIN_NAME=""
SET_ARGOS=false SET_HORUS=false YES=false NO_ADMIN=false WITH_OSRM=false SKIP_BACKUP=false
KEEP_DB_PASSWORD=false
FCM_CREDENTIALS="" FCM_PROJECT="" NO_FCM=false
MAPS_CMD="" FORCE=false
if [ "$CMD" = maps ]; then
    case "${1:-}" in
        prepare | status) MAPS_CMD="$1"; shift ;;
        -h | --help) usage 0 ;;
        *) die "use: irisctl maps prepare [--force] | irisctl maps status" ;;
    esac
fi
COMPOSE_ARGS=()
if [ "$CMD" = compose ] || [ "$CMD" = logs ]; then
    COMPOSE_ARGS=("$@")
    set --
fi
# An IPv4 address (each part 0-255, no leading zeros) where the panel / API port is published.
valid_bind() {
    local ip="$1" o IFS=.
    [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
    for o in $ip; do
        [ "$o" -le 255 ] && { [ "${#o}" -eq 1 ] || [ "${o:0:1}" != 0 ]; } || return 1
    done
}
need_value() { if [ $# -lt 2 ] || [ -z "$2" ]; then die "$1 needs a value"; fi; }
while [ $# -gt 0 ]; do
    case "$1" in
        --url) need_value "$@"; URL="$2"; shift 2 ;;
        --argos-origin) need_value "$@"; ARGOS="$2"; SET_ARGOS=true; shift 2 ;;
        --horus-origin) need_value "$@"; HORUS="$2"; SET_HORUS=true; shift 2 ;;
        --web-port) need_value "$@"; WEB_PORT="$2"; shift 2 ;;
        --api-port) need_value "$@"; API_PORT="$2"; shift 2 ;;
        --enlace) need_value "$@"; valid_bind "$2" || die "invalid IP for --enlace: $2 (an IPv4 address such as 192.168.1.10, or 0.0.0.0)"; WEB_BIND="$2"; API_BIND="$2"; shift 2 ;;
        --enlace-web) need_value "$@"; valid_bind "$2" || die "invalid IP for --enlace-web: $2 (an IPv4 address such as 192.168.1.10, or 0.0.0.0)"; WEB_BIND="$2"; shift 2 ;;
        --enlace-api) need_value "$@"; valid_bind "$2" || die "invalid IP for --enlace-api: $2 (an IPv4 address such as 192.168.1.10, or 0.0.0.0)"; API_BIND="$2"; shift 2 ;;
        --version) need_value "$@"; VERSION="${2#v}"; shift 2 ;;
        --dir) need_value "$@"; DIR="$2"; shift 2 ;;
        --from-lab) need_value "$@"; FROM_LAB="$2"; shift 2 ;;
        --keep-db-password) KEEP_DB_PASSWORD=true; shift ;;
        --with-osrm) WITH_OSRM=true; shift ;;
        --admin-email | --email) need_value "$@"; ADMIN_EMAIL="$2"; shift 2 ;;
        --admin-name | --name) need_value "$@"; ADMIN_NAME="$2"; shift 2 ;;
        --no-admin) NO_ADMIN=true; shift ;;
        --skip-backup) SKIP_BACKUP=true; shift ;;
        --fcm-credentials) need_value "$@"; FCM_CREDENTIALS="$2"; shift 2 ;;
        --fcm-project) need_value "$@"; FCM_PROJECT="$2"; shift 2 ;;
        --no-fcm) NO_FCM=true; shift ;;
        --force) [ "$MAPS_CMD" = prepare ] || die "--force is only for maps prepare"; FORCE=true; shift ;;
        -y | --yes) YES=true; shift ;;
        -h | --help) usage 0 ;;
        *) die "unknown option: $1 (see --help)" ;;
    esac
done
case "$DIR" in /*) ;; *) DIR="$(pwd)/$DIR" ;; esac
DIR="${DIR%/}"
[ "$DIR" != "" ] || die "--dir cannot be /"
ENV_FILE="$DIR/.env"
# Marker of an install or lab migration that has not finished: "fresh" or "lab <lab .env>".
PENDING="$DIR/.install-pending"
# age installed by this script (when the distribution has no package) lives here.
PATH="$DIR/bin:$PATH"

# --- helpers -----------------------------------------------------------------------------------
has_tty() { ! $YES && { : < /dev/tty; } 2> /dev/null; }
# Where secrets shown once go: the terminal if there is one (not logs or pipes), else stdout.
to_user() { if { : > /dev/tty; } 2> /dev/null; then cat > /dev/tty; else cat; fi; }

ask() { # ask "question" [default] → answer on stdout
    local q="$1" def="${2:-}" a=""
    has_tty || { printf '%s' "$def"; return 0; }
    if [ -n "$def" ]; then printf '%s [%s]: ' "$q" "$def" > /dev/tty; else printf '%s: ' "$q" > /dev/tty; fi
    read -r a < /dev/tty || true
    printf '%s' "${a:-$def}"
}

confirm() { # confirm "question" default(y|n)
    local def="${2:-y}" a
    if ! has_tty; then [ "$def" = y ]; return; fi
    local hint=y/N
    if [ "$def" = y ]; then hint=Y/n; fi
    a="$(ask "$1 [$hint]" "")"
    case "${a,,}" in y | yes) return 0 ;; n | no) return 1 ;; *) [ "$def" = y ] ;; esac
}

rand_alnum() { # letters and digits only (safe in URLs, SQL and .env files)
    local n="${1:-32}" s=""
    while [ "${#s}" -lt "$n" ]; do
        s="$s$(head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
    done
    printf '%s' "${s:0:$n}"
}

version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }
is_semver() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; }

# Value of KEY in an env file (last occurrence, surrounding quotes removed); empty if missing.
env_get() {
    local key="$1" file="${2:-$ENV_FILE}" line
    [ -f "$file" ] || return 0
    line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
    line="${line#*=}"
    line="${line%\"}"; line="${line#\"}"
    line="${line%\'}"; line="${line#\'}"
    printf '%s' "$line"
}
env_has() { grep -qE "^$1=" "${2:-$ENV_FILE}" 2> /dev/null; }

# Sets KEY=VALUE in the .env, in place (keeps order and comments), appending it if missing.
env_set() {
    local key="$1" value="$2" tmp
    tmp="$(mktemp "$DIR/.env.XXXXXX")"
    chmod 600 "$tmp"
    if env_has "$key"; then
        K="$key" V="$value" awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"] }
            index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 } ; next } { print }' "$ENV_FILE" > "$tmp"
    else
        cat "$ENV_FILE" > "$tmp"
        printf '%s=%s\n' "$key" "$value" >> "$tmp"
    fi
    mv -f "$tmp" "$ENV_FILE"
}

# Appends the keys of a newer template that the .env does not have yet (with the template value).
env_add_missing() {
    local template="$1" key added=0
    [ -f "$template" ] || return 0
    while IFS= read -r key; do
        env_has "$key" && continue
        [ "$added" = 1 ] || printf '\n# Added by install.sh %s\n' "$(date -u +%Y-%m-%d)" >> "$ENV_FILE"
        added=1
        printf '%s=%s\n' "$key" "$(env_get "$key" "$template")" >> "$ENV_FILE"
    done < <(grep -oE '^[A-Z][A-Z0-9_]*=' "$template" | tr -d '=')
}

# docker compose on the release folder $1 (current by default), with the optional admin ports file.
compose_at() {
    local rel="$1" args=(--env-file "$ENV_FILE" -f "$1/docker-compose.yml")
    shift
    if [ "$(env_get IRIS_PUERTOS_ADMIN)" = true ] && [ -f "$rel/docker-compose.admin-ports.yml" ]; then
        args+=(-f "$rel/docker-compose.admin-ports.yml")
    fi
    [ "$(env_get IRIS_OSRM)" != true ] || args+=(--profile osrm)
    docker compose "${args[@]}" "$@"
}
compose() { compose_at "$DIR/current" "$@"; }

require_install() {
    [ -f "$ENV_FILE" ] || die "Iris is not installed in $DIR (no .env). Install with: sudo bash install.sh"
    [ -f "$DIR/current/docker-compose.yml" ] || die "$DIR/current/docker-compose.yml is missing (broken install?)"
    if [ -f "$PENDING" ] && [ "$CMD" != install ]; then
        case "$CMD" in
            upgrade | create-admin | start)
                die "the install in $DIR has not finished: run install.sh again to resume it, or discard it (docs/runbooks/install.md, \"Discard an unfinished install\")" ;;
            *) warn "the install in $DIR has not finished (run install.sh again to resume it)" ;;
        esac
    fi
    check_docker
}

check_docker() {
    command -v docker > /dev/null || die "Docker is not installed. Install Docker Engine and the compose plugin first: https://docs.docker.com/engine/install/ubuntu/"
    docker info > /dev/null 2>&1 || die "Docker is installed but not answering (is it running? are you root or in the docker group?)"
    local v e
    v="$(docker compose version --short 2> /dev/null || true)"
    [ -n "$v" ] || die "Docker Compose v2 is missing (apt-get install docker-compose-plugin)"
    version_ge "${v#v}" "$COMPOSE_MIN" || die "Docker Compose $COMPOSE_MIN or newer is required (found $v)"
    e="$(docker version --format '{{.Server.Version}}' 2> /dev/null || true)"
    if [ -n "$e" ] && ! version_ge "$e" "$DOCKER_SAFE_LOCALHOST"; then
        warn "Docker Engine $e: before 28.0, ports published on 127.0.0.1 can be reached by other machines on the same network segment. Upgrade Docker Engine to 28 or newer"
    fi
}

# One lock per Docker host (the compose project is always "iris"), outside the install folder, in a
# directory only root can write. The commands that change the install (install, upgrade, start,
# backup) need root, so every one of them takes this same lock.
lock() {
    local d=/run/iris
    [ "$(id -u)" = 0 ] || die "this command changes the install: run it as root (sudo)"
    command -v flock > /dev/null || die "flock is required (util-linux)"
    install -d -m 700 -o root -g root "$d"
    if [ -L "$d" ] || [ "$(stat -c '%u %a' "$d")" != "0 700" ]; then
        die "$d must be a directory owned by root with mode 700"
    fi
    exec 9> "$d/install.lock"
    flock -n 9 || die "another install.sh/irisctl operation is running on this server"
}

valid_url() { [[ "$1" =~ ^https?://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$ ]]; }
valid_origins() {
    local o
    [ -n "$1" ] || return 0
    for o in ${1//,/ }; do valid_url "$o" || return 1; done
}
# Address to reach a published port from this server: its bind IP (0.0.0.0 or unset = 127.0.0.1).
local_host() {
    local b
    b="$(env_get "$1")"
    case "$b" in '' | 0.0.0.0) echo 127.0.0.1 ;; *) echo "$b" ;; esac
}
valid_port() { [[ "$1" =~ ^[0-9]{1,5}$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }

# Ports published by containers of the iris compose project (they belong to us: not a conflict).
iris_ports() {
    docker ps --filter label=com.docker.compose.project=iris --format '{{.Ports}}' 2> /dev/null |
        tr ',' '\n' | sed -n 's/.*:\([0-9][0-9]*\)->.*/\1/p' | sort -u
}

check_ports() {
    command -v ss > /dev/null || { warn "ss not found: skipping the port check"; return 0; }
    local ours var p vars=(IRIS_WEB_PUERTO IRIS_API_PUERTO)
    if [ "$(env_get IRIS_PUERTOS_ADMIN)" = true ]; then
        vars+=(IRIS_PG_PUERTO IRIS_MINIO_PUERTO IRIS_MINIO_CONSOLA_PUERTO)
        [ "$(env_get IRIS_OSRM)" != true ] || vars+=(IRIS_OSRM_PUERTO)
    fi
    ours=" $(iris_ports | tr '\n' ' ') "
    for var in "${vars[@]}"; do
        p="$(env_get "$var")"
        [ -n "$p" ] || continue
        case "$ours" in *" $p "*) continue ;; esac
        if ss -Hltn "sport = :$p" 2> /dev/null | grep -q .; then
            die "port $p ($var) is already in use on this server. Pick another one: edit $ENV_FILE (or use --web-port/--api-port) and run install.sh again"
        fi
    done
}

# --- release package -----------------------------------------------------------------------------
# Latest version that has an install package (a release whose package is not uploaded yet, or that
# predates the installer, is skipped).
latest_version() {
    local v
    if [ -n "$SOURCE" ]; then
        v="$(tr -d '[:space:]' < "$SOURCE/latest" 2> /dev/null || true)"
    else
        v="$("${CURL[@]}" -H 'Accept: application/vnd.github+json' \
            "https://api.github.com/repos/$REPO/releases?per_page=30" < /dev/null 2> /dev/null |
            grep -oE '"browser_download_url": *"[^"]*/releases/download/v[0-9]+\.[0-9]+\.[0-9]+/iris-[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz"' |
            sed -E 's/.*\/iris-([0-9]+\.[0-9]+\.[0-9]+)\.tar\.gz"$/\1/' | sort -V | tail -n1 || true)"
    fi
    printf '%s' "$v"
}

# Downloads, verifies and unpacks iris-<v>.tar.gz into $DIR/releases/<v> (if not already there).
fetch_release() {
    local v="$1" tmp pkg
    if [ -f "$DIR/releases/$v/docker-compose.yml" ] && [ -f "$DIR/releases/$v/.verified" ]; then
        return 0
    fi
    tmp="$(mktemp -d)"
    pkg="iris-$v.tar.gz"
    log "downloading the Iris $v package"
    if [ -n "$SOURCE" ]; then
        cp "$SOURCE/$pkg" "$SOURCE/$pkg.sha256" "$tmp/" 2> /dev/null || { rm -rf "$tmp"; die "$pkg is not in $SOURCE"; }
    else
        local base="https://github.com/$REPO/releases/download/v$v"
        "${CURL[@]}" -o "$tmp/$pkg" "$base/$pkg" < /dev/null || { rm -rf "$tmp"; die "could not download $base/$pkg (does release v$v have the install package?)"; }
        "${CURL[@]}" -o "$tmp/$pkg.sha256" "$base/$pkg.sha256" < /dev/null || { rm -rf "$tmp"; die "could not download $base/$pkg.sha256"; }
    fi
    (cd "$tmp" && sha256sum -c --quiet "$pkg.sha256") || { rm -rf "$tmp"; die "the sha256 of $pkg does not match: refusing to install it"; }
    # Build provenance (release.yml attests every package): proves it was built by $REPO's workflow.
    if [ -n "$SOURCE" ]; then
        warn "local package ($SOURCE): no provenance check, sha256 only"
    elif command -v gh > /dev/null && gh auth status > /dev/null 2>&1 < /dev/null; then
        local err
        # Only release.yml of $REPO, run from main (on push and on dispatch), signs packages.
        if ! err="$(gh attestation verify "$tmp/$pkg" --repo "$REPO" \
            --signer-workflow "$REPO/.github/workflows/release.yml" --source-ref refs/heads/main \
            < /dev/null 2>&1 > /dev/null)"; then
            rm -rf "$tmp"
            die "gh attestation verify failed for $pkg, refusing to install it. gh said: ${err:-no output}
  (a network, rate-limit or login problem also ends here: fix it and run again)"
        fi
        log "provenance of $pkg verified (built by $REPO's release workflow from main)"
    else
        warn "GitHub CLI (gh) not installed or not logged in$([ "$(id -u)" = 0 ] && echo " as root (sudo gh auth login)"): checking $pkg by sha256 only. To check its provenance by hand, on any machine with gh: download $pkg from https://github.com/$REPO/releases/tag/v$v and run: gh attestation verify $pkg --repo $REPO --signer-workflow $REPO/.github/workflows/release.yml --source-ref refs/heads/main (docs/runbooks/install.md)"
    fi
    tar -xzf "$tmp/$pkg" -C "$tmp" --no-same-owner
    [ -f "$tmp/iris-$v/docker-compose.yml" ] || { rm -rf "$tmp"; die "$pkg does not contain iris-$v/docker-compose.yml"; }
    mkdir -p "$DIR/releases"
    rm -rf "${DIR:?}/releases/$v"
    mv "$tmp/iris-$v" "$DIR/releases/$v"
    : > "$DIR/releases/$v/.verified"
    rm -rf "$tmp"
}

use_release() {
    ln -sfn "releases/$1" "$DIR/current"
    if { [ "$(id -u)" = 0 ] && [ -d /usr/local/bin ] && [ "$DIR" = /opt/iris ]; } || [ "${IRIS_LINK_CLI:-0}" = 1 ]; then
        ln -sfn "$DIR/current/install.sh" /usr/local/bin/irisctl 2> /dev/null || warn "could not create /usr/local/bin/irisctl"
    fi
}

prune_releases() {
    local cur keep=0 v
    cur="$(env_get IRIS_VERSION)"
    while IFS= read -r v; do
        is_semver "$v" || continue
        [ "$v" = "$cur" ] && continue
        keep=$((keep + 1))
        [ "$keep" -le "$KEEP_RELEASES" ] || rm -rf "${DIR:?}/releases/${v:?}"
    done < <(find "$DIR/releases" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2> /dev/null | sort -rV)
}

# --- backups -------------------------------------------------------------------------------------
# age from the distribution, or else the official binary (pinned sha256) into $DIR/bin.
ensure_age() {
    command -v age > /dev/null && command -v age-keygen > /dev/null && return 0
    if [ "$(id -u)" = 0 ] && command -v apt-get > /dev/null; then
        log "installing age (backup encryption)"
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq age < /dev/null > /dev/null 2>&1 ||
            { apt-get update -qq < /dev/null > /dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq age < /dev/null > /dev/null 2>&1; } || true
    fi
    command -v age > /dev/null && command -v age-keygen > /dev/null && return 0

    local arch tmp file
    case "$(uname -m)" in x86_64 | amd64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) return 1 ;; esac
    file="age-$AGE_VERSION-linux-$arch.tar.gz"
    log "the distribution has no age package: downloading age $AGE_VERSION ($arch) from its GitHub release"
    tmp="$(mktemp -d)"
    if "${CURL[@]}" -o "$tmp/$file" "$AGE_URL/$file" < /dev/null 2> /dev/null &&
        printf '%s  %s\n' "$(age_sha256 "$arch")" "$tmp/$file" | sha256sum -c --quiet - 2> /dev/null &&
        tar -xzf "$tmp/$file" -C "$tmp" --no-same-owner age/age age/age-keygen; then
        mkdir -p "$DIR/bin"
        install -m 0755 "$tmp/age/age" "$tmp/age/age-keygen" "$DIR/bin/"
    else
        warn "could not download or verify $AGE_URL/$file"
    fi
    rm -rf "$tmp"
    command -v age > /dev/null && command -v age-keygen > /dev/null
}

# Creates the age key pair for backups if the .env has no recipients file. Sets NEW_BACKUP_KEY=true
# when it creates one. Without age, backups fall back to unencrypted dumps (do_backup).
NEW_BACKUP_KEY=false
ensure_backup_keys() {
    local r
    r="$(env_get IRIS_RESPALDO_DESTINATARIOS)"
    [ -n "$r" ] && [ -s "$r" ] && return 0
    ensure_age || return 0
    mkdir -p "$DIR/backup-keys"
    chmod 700 "$DIR/backup-keys"
    if [ ! -s "$DIR/backup-keys/identity.txt" ] && [ ! -s "$DIR/backup-keys/recipients.txt" ]; then
        (umask 077 && age-keygen -o "$DIR/backup-keys/identity.txt" 2> /dev/null)
        age-keygen -y "$DIR/backup-keys/identity.txt" > "$DIR/backup-keys/recipients.txt"
        NEW_BACKUP_KEY=true
        env_set IRIS_RESPALDO_IDENTIDAD "$DIR/backup-keys/identity.txt"
    elif [ ! -s "$DIR/backup-keys/recipients.txt" ]; then
        age-keygen -y "$DIR/backup-keys/identity.txt" > "$DIR/backup-keys/recipients.txt"
    fi
    env_set IRIS_RESPALDO_DESTINATARIOS "$DIR/backup-keys/recipients.txt"
}

# Database backup: encrypted with age (respaldar.sh) when possible; otherwise an unencrypted
# pg_dump -Fc readable only by root, with a loud warning. Never silently skipped.
do_backup() {
    local r dir user db ts out
    ensure_backup_keys
    dir="$(env_get IRIS_RESPALDO_DIR)"; dir="${dir:-$DIR/backups}"
    mkdir -p "$dir"
    chmod 700 "$dir"
    r="$(env_get IRIS_RESPALDO_DESTINATARIOS)"
    if [ -n "$r" ] && [ -s "$r" ] && command -v age > /dev/null; then
        [ -x "$DIR/current/backup/respaldar.sh" ] || die "$DIR/current/backup/respaldar.sh is missing"
        log "backing up the database (encrypted with age)"
        ENV_FILE="$ENV_FILE" IRIS_COMPOSE_ARCHIVO="$DIR/current/docker-compose.yml" IRIS_RESPALDO_DIR="$dir" \
            "$DIR/current/backup/respaldar.sh" --compose < /dev/null
        return
    fi
    user="$(env_get IRIS_PG_USUARIO)"; db="$(env_get IRIS_PG_BASE)"
    ts="$(date -u +%Y%m%dT%H%M%SZ)"
    out="$dir/${db:-iris}-$ts.dump"
    warn "age is not available: this backup is NOT encrypted ($out, readable only by $(id -un)). Install age and run install.sh again to encrypt the next ones"
    (
        umask 077
        compose exec -T postgres pg_dump --format=custom --compress=6 --username "${user:-iris}" --dbname "${db:-iris}" \
            < /dev/null > "$out.partial" || { rm -f "$out.partial"; exit 1; }
        mv "$out.partial" "$out"
        (cd "$dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
    ) || return 1
    log "Backup: $out"
    # The system health page reads the latest backup from nucleo.respaldos (file name and size only).
    printf '%s\n' "INSERT INTO nucleo.respaldos (archivo, tamano_bytes, cifrado) VALUES (:'archivo', :'tamano', false);" |
        compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 --username "${user:-iris}" --dbname "${db:-iris}" \
            -v archivo="$(basename "$out")" -v tamano="$(stat -c %s "$out")" > /dev/null ||
        warn "could not record the backup in the database (the system health page will not see it)"
    local days
    days="$(env_get IRIS_RESPALDO_DIAS)"
    if [[ "${days:-14}" =~ ^[0-9]+$ ]] && [ "${days:-14}" -gt 0 ]; then
        # Only the files this function writes: <db>-<YYYYMMDDTHHMMSSZ>.dump and its .sha256.
        if [[ "${db:-iris}" =~ ^[A-Za-z0-9_-]+$ ]]; then
            find "$dir" -maxdepth 1 -type f -regextype posix-extended \
                -regex ".*/${db:-iris}-[0-9]{8}T[0-9]{6}Z\.dump(\.sha256)?" -mtime +"${days:-14}" -delete
        fi
    fi
}

# --- start and health ----------------------------------------------------------------------------
wait_healthy() {
    local api web end
    api="$(env_get IRIS_API_PUERTO)"; api="$(local_host IRIS_API_ENLACE):${api:-8080}"
    web="$(env_get IRIS_WEB_PUERTO)"; web="$(local_host IRIS_WEB_ENLACE):${web:-3000}"
    end=$((SECONDS + WAIT_S))
    log "waiting for /api/v1/salud (up to ${WAIT_S}s)"
    while [ "$SECONDS" -lt "$end" ]; do
        if curl -fsS --max-time 5 "http://$api/api/v1/salud" > /dev/null 2>&1 < /dev/null &&
            curl -fsS --max-time 5 "http://$web/api/v1/salud" > /dev/null 2>&1 < /dev/null; then
            log "Iris is healthy: $(curl -fsS --max-time 5 "http://$api/api/v1/salud" < /dev/null)"
            return 0
        fi
        sleep 3
    done
    return 1
}

# Push notifications (docs/runbooks/notificaciones-push.md). The containers run as the distroless
# nonroot user (uid/gid 65532) and mount <dir>/secrets read-only at /run/iris/secrets: the folder is
# root:65532 0750 and the JSON root:65532 0640, so only root and the containers can read it.
FCM_UID=65532
FCM_FILE=fcm-service-account.json
ensure_secrets_dir() {
    mkdir -p "$DIR/secrets"
    chown "root:$FCM_UID" "$DIR/secrets"
    chmod 750 "$DIR/secrets"
    if [ -f "$DIR/secrets/$FCM_FILE" ]; then
        chown "root:$FCM_UID" "$DIR/secrets/$FCM_FILE"
        chmod 640 "$DIR/secrets/$FCM_FILE"
    fi
    remove_old_turn_secret
}

# The Iris phone's TURN relay is now Iris's own turn service, configured in the panel (its secret is
# generated by Iris and stored encrypted in the database). The coturn secret file of older releases is
# no longer used: remove it and its marker (IRIS_TURN_SECRETO of the .env is imported into the panel
# once by the messaging service).
remove_old_turn_secret() {
    rm -f -- "$DIR/secrets/turn-secreto" "$DIR/secrets/turn-secreto.new" "$DIR/secrets/.turn-recrear"
}

# --fcm-credentials FILE [--fcm-project ID] or --no-fcm. The JSON never goes to the .env or the log.
configure_fcm() {
    ensure_secrets_dir
    if $NO_FCM; then
        env_set IRIS_FCM_PROYECTO ""
        env_set IRIS_FCM_CREDENCIALES ""
        log "push notifications off (IRIS_FCM_* emptied; $DIR/secrets/$FCM_FILE kept)"
        return 0
    fi
    [ -n "$FCM_CREDENTIALS" ] || return 0
    # Absolute path: a name that starts with "-" is never read as an option (and -- below too).
    FCM_CREDENTIALS="$(realpath -e -- "$FCM_CREDENTIALS")" || die "cannot find the Firebase credentials: $FCM_CREDENTIALS"
    if [ ! -f "$FCM_CREDENTIALS" ] || [ ! -r "$FCM_CREDENTIALS" ]; then
        die "cannot read the Firebase credentials: $FCM_CREDENTIALS"
    fi
    if ! grep -Eq -- '"type"[[:space:]]*:[[:space:]]*"service_account"' "$FCM_CREDENTIALS" || ! grep -q -- '"private_key"' "$FCM_CREDENTIALS"; then
        die "$FCM_CREDENTIALS is not a Google service account JSON (Firebase console > Project settings > Service accounts > Generate new private key)"
    fi
    local project="$FCM_PROJECT"
    if [ -z "$project" ]; then
        project="$(sed -nE 's/.*"project_id"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' -- "$FCM_CREDENTIALS" | head -n1)"
    fi
    [[ "$project" =~ ^[a-z][a-z0-9-]{4,61}[a-z0-9]$ ]] || die "invalid Firebase project id: '$project' (use --fcm-project ID)"
    install -o root -g "$FCM_UID" -m 640 -- "$FCM_CREDENTIALS" "$DIR/secrets/$FCM_FILE.new"
    mv -f "$DIR/secrets/$FCM_FILE.new" "$DIR/secrets/$FCM_FILE"
    env_set IRIS_FCM_PROYECTO "$project"
    env_set IRIS_FCM_CREDENCIALES "/run/iris/secrets/$FCM_FILE"
    log "push notifications: project $project (credentials in $DIR/secrets/$FCM_FILE, read-only for the containers)"
}

start_all() {
    ensure_secrets_dir
    compose up -d --remove-orphans < /dev/null || return 1
    # The lab's osrm container is not an orphan (the service exists under a profile): remove it when
    # OSRM is off. Its data volume is kept.
    if [ "$(env_get IRIS_OSRM)" != true ]; then
        docker compose --env-file "$ENV_FILE" -f "$DIR/current/docker-compose.yml" --profile osrm \
            rm -sf osrm < /dev/null > /dev/null 2>&1 || true
    fi
    compose up -d --wait --wait-timeout "$WAIT_S" api mensajeria worker web < /dev/null || return 1
    wait_healthy
}

create_admin() {
    local email="$1" name="${2:-Administrator}" pw out
    [[ "$email" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "invalid email: '$email'"
    pw="$(rand_alnum 24)"
    # api has a fixed IP (IRIS_API_IP): a one-off `run` while it is up fails with "Address already
    # in use". Use the running container; `run` only when api is stopped.
    local how=(run --rm --no-deps -T api)
    if [ -n "$(compose ps -q --status running api 2>/dev/null)" ]; then
        how=(exec -T api /usr/local/bin/iris)
    fi
    if ! out="$(printf '%s\n' "$pw" | compose "${how[@]}" admin crear \
        --correo "$email" --nombre "$name" --contrasena-stdin 2>&1)"; then
        printf '%s\n' "$out" | tail -n 5 >&2
        warn "could not create the administrator $email (does it already exist?)"
        return 1
    fi
    to_user << EOF

  First administrator created. This password is shown only once: write it down now.

    User:      $email
    Password:  $pw

  Sign in and change the password. Iris asks administrators to set up MFA
  (an authenticator app) at the first sign-in.

EOF
}

# --- lab migration --------------------------------------------------------------------------------
# The .env of a `make dev-app` install whose containers (project iris) are on this server.
# Only containers started from infra/docker-compose.yml (a lab), never from a production install.
detect_lab_env() {
    local files envs f
    while IFS=$'\t' read -r files envs; do
        case ",$files," in *"/infra/docker-compose.yml,"*) ;; *) continue ;; esac
        f="$(printf '%s' "$envs" | tr ',' '\n' | grep -E '/\.env$' | head -n1 || true)"
        # A checkout this script already moved from $DIR to $DIR-lab (an earlier, aborted run).
        case "$f" in "$DIR"/*) [ -f "$f" ] || f="$DIR-lab/${f#"$DIR"/}" ;; esac
        [ -n "$f" ] && [ -f "$f" ] && { printf '%s' "$f"; return 0; }
    done < <(docker ps -a --filter label=com.docker.compose.project=iris --format \
        '{{.Label "com.docker.compose.project.config_files"}}	{{.Label "com.docker.compose.project.environment_file"}}' 2> /dev/null)
    return 0
}

# Keys of the lab .env that never move to production: they point to Mailpit, to localhost or to the
# build, or the production compose, its template and the installer set them.
LAB_SKIP=" IRIS_DIR IRIS_VERSION IRIS_REGISTRY IRIS_DB_URL IRIS_REDIS_URL IRIS_S3_ENDPOINT IRIS_S3_PATH_STYLE
 IRIS_ADJUNTOS_ALMACEN IRIS_ADJUNTOS_DIR IRIS_OSRM_URL IRIS_OSRM_PBF_URL IRIS_SMTP_HOST IRIS_SMTP_PORT IRIS_SMTP_TLS
 IRIS_SMTP_USUARIO IRIS_SMTP_CONTRASENA IRIS_SMTP_REMITENTE IRIS_CORREO_CA IRIS_CORREO_REDES_PERMITIDAS
 IRIS_MAILPIT_SMTP_PUERTO IRIS_MAILPIT_UI_PUERTO IRIS_REDIS_PUERTO PORT IRIS_PUERTO IRIS_IMAGEN_TAG
 IRIS_BUILD_CA_EXTRA IRIS_API_URL IRIS_RESPALDO_DIR IRIS_RESPALDO_DESTINATARIOS IRIS_RESPALDO_IDENTIDAD
 IRIS_MINIO_IMAGEN IRIS_MC_IMAGEN IRIS_PUERTOS_ADMIN IRIS_OSRM IRIS_PG_CONTRASENA_NUEVA IRIS_TELEFONO "

import_lab_env() {
    local lab="$1" example key value root
    root="$(cd "$(dirname "$lab")" && pwd)"
    example="$root/.env.example"
    log "importing settings from the lab install ($lab)"
    # Values the lab took from .env.example or from the dev compose defaults when its .env had none:
    # the database and MinIO volumes were created with them.
    lab_value() {
        local v
        if env_has "$1" "$lab"; then v="$(env_get "$1" "$lab")"; else v="$(env_get "$1" "$example")"; fi
        printf '%s' "${v:-$2}"
    }
    for key in IRIS_PG_USUARIO:iris IRIS_PG_CONTRASENA:iris IRIS_PG_BASE:iris IRIS_S3_ACCESS_KEY:iris \
        IRIS_S3_SECRET_KEY:iris-dev-solo-local IRIS_S3_BUCKET:iris-adjuntos IRIS_S3_REGION:us-east-1 \
        IRIS_RED_COMPOSE:172.28.10.0/24 IRIS_WEB_IP:172.28.10.10 IRIS_API_IP:172.28.10.11 IRIS_WEB_PUERTO:3000 IRIS_API_PUERTO:8080 \
        IRIS_PG_PUERTO:5432 IRIS_MINIO_PUERTO:9000 IRIS_MINIO_CONSOLA_PUERTO:9001 IRIS_OSRM_PUERTO:5000; do
        env_set "${key%%:*}" "$(lab_value "${key%%:*}" "${key#*:}")"
    done
    # Everything else the lab .env sets explicitly (encryption key, origins, networks, tuning...).
    while IFS= read -r key; do
        case "$LAB_SKIP" in *" $key "*) continue ;; esac
        case "$key" in IRIS_* ) ;; *) continue ;; esac
        value="$(env_get "$key" "$lab")"
        [ -n "$value" ] || continue
        env_set "$key" "$value"
    done < <(grep -oE '^[A-Z][A-Z0-9_]*=' "$lab" | tr -d '=' | awk '!seen[$0]++')
    # The dev default (localhost) is not a public address: ask for the real one.
    case "$(env_get IRIS_BASE_URL)" in http://localhost* | http://127.0.0.1*) env_set IRIS_BASE_URL "" ;; esac
    # Mail networks: the lab allowed the compose network for Mailpit; keep only something else.
    value="$(env_get IRIS_CORREO_REDES_PERMITIDAS "$lab")"
    [ -z "$value" ] || [ "$value" = "$(env_get IRIS_RED_COMPOSE)" ] || env_set IRIS_CORREO_REDES_PERMITIDAS "$value"
    # Backup keys of the lab (relative paths are relative to the repo root): copied into the install,
    # so nothing points into the lab checkout.
    local src
    for key in IRIS_RESPALDO_DESTINATARIOS:recipients.txt IRIS_RESPALDO_IDENTIDAD:identity.txt; do
        src="$(env_get "${key%%:*}" "$lab")"
        [ -n "$src" ] || continue
        case "$src" in /*) ;; *) src="$root/${src#./}" ;; esac
        [ -s "$src" ] || continue
        mkdir -p "$DIR/backup-keys"
        chmod 700 "$DIR/backup-keys"
        install -m 0600 "$src" "$DIR/backup-keys/${key#*:}"
        env_set "${key%%:*}" "$DIR/backup-keys/${key#*:}"
    done
    if docker volume inspect iris_osrm > /dev/null 2>&1 && ! $WITH_OSRM; then
        warn "the lab has an osrm volume; OSRM stays off. To use it: install.sh --with-osrm"
    fi
    # MinIO root credentials: the production compose passes them in a URL (MC_HOST_local), so they
    # must be letters and digits; the lab default secret is public. MinIO takes its root credentials
    # from the environment, so new ones apply when minio starts under the production compose.
    if ! [[ "$(env_get IRIS_S3_ACCESS_KEY)" =~ ^[A-Za-z0-9]{3,}$ ]]; then
        log "the lab MinIO user has characters the production compose cannot use: replacing it with 'iris'"
        env_set IRIS_S3_ACCESS_KEY iris
    fi
    if [ "$(env_get IRIS_S3_SECRET_KEY)" = iris-dev-solo-local ] || ! [[ "$(env_get IRIS_S3_SECRET_KEY)" =~ ^[A-Za-z0-9]{8,}$ ]]; then
        log "replacing the lab MinIO secret (public default, or not letters and digits only) with a generated one"
        env_set IRIS_S3_SECRET_KEY "$(rand_alnum 32)"
    fi
}

# MinIO credentials go in a URL (MC_HOST_local): letters and digits only.
check_s3_credentials() {
    [[ "$(env_get IRIS_S3_ACCESS_KEY)" =~ ^[A-Za-z0-9]{3,}$ ]] ||
        die "IRIS_S3_ACCESS_KEY in $ENV_FILE must be 3+ letters and digits only"
    [[ "$(env_get IRIS_S3_SECRET_KEY)" =~ ^[A-Za-z0-9]{8,}$ ]] ||
        die "IRIS_S3_SECRET_KEY in $ENV_FILE must be 8+ letters and digits only (no / + = or symbols). Changing it is safe: MinIO takes it from the .env when it starts"
}

# Value of a lab setting: its .env, else the repo's .env.example, else the dev compose default.
lab_get() {
    local key="$1" def="$2" lab="$3" v
    if env_has "$key" "$lab"; then v="$(env_get "$key" "$lab")"; else v="$(env_get "$key" "$(dirname "$lab")/.env.example")"; fi
    printf '%s' "${v:-$def}"
}

# Refuses to run a release whose migrations are older than the database (it would run old code on a
# newer schema). MIGRATION in the package is the newest goose version of that release. $1 runs psql
# (arguments follow), $2 the user, $3 the database.
schema_ahead() {
    local run="$1" user="$2" name="$3" rel db
    [ -f "$DIR/releases/$VERSION/MIGRATION" ] || { warn "this package does not declare its schema version: skipping the check"; return 1; }
    rel="$(tr -dc '0-9' < "$DIR/releases/$VERSION/MIGRATION")"
    db="$("$run" psql -XAtq -U "$user" -d "$name" -c \
        "select coalesce(max(version_id), 0) from goose_db_version" < /dev/null 2> /dev/null | tr -dc '0-9' || true)"
    db="${db:-0}"
    [ "$db" -gt "${rel:-0}" ] || return 1
    SCHEMA_DB="$db" SCHEMA_REL="$rel"
    return 0
}
SCHEMA_DB="" SCHEMA_REL=""
schema_die() {
    die "the database is at migration $SCHEMA_DB, newer than Iris $VERSION (up to $SCHEMA_REL). Nothing was migrated. Run install.sh again with a version at least as new as the lab: install.sh --version X.Y.Z"
}
# Before anything is written: the lab's own postgres container (started if it was stopped).
LAB_PG=""
lab_psql() { docker exec -i "$LAB_PG" "$@"; }
# If this check started the lab's postgres, it stops it again however it ends (the lab is left as
# it was found).
stop_lab_pg() { docker stop "$LAB_PG" > /dev/null 2>&1 || true; }
check_schema_lab() {
    local lab="$1" n err
    LAB_PG="$(docker ps -aq --filter label=com.docker.compose.project=iris --filter label=com.docker.compose.service=postgres | head -n1)"
    if [ -z "$LAB_PG" ]; then
        warn "the lab postgres container was not found: the schema is checked later, before migrating"
        return 0
    fi
    local started=false
    if [ "$(docker inspect -f '{{.State.Running}}' "$LAB_PG")" != true ]; then
        if ! err="$(docker start "$LAB_PG" 2>&1 > /dev/null)"; then
            die "could not start the lab database container ($(docker inspect -f '{{.Name}}' "$LAB_PG" | tr -d /)) to check its schema: $err"
        fi
        started=true
        trap stop_lab_pg EXIT
    fi
    for n in $(seq 1 30); do
        docker exec "$LAB_PG" pg_isready -q > /dev/null 2>&1 && break
        [ "$n" -lt 30 ] || die "the lab database did not start (docker logs $LAB_PG)"
        sleep 2
    done
    if schema_ahead lab_psql "$(lab_get IRIS_PG_USUARIO iris "$lab")" "$(lab_get IRIS_PG_BASE iris "$lab")"; then
        schema_die
    fi
    if $started; then
        stop_lab_pg
        trap - EXIT
    fi
}
# Again under the production compose, right before migrating (also when resuming).
compose_psql() { compose exec -T postgres "$@"; }
check_schema() {
    if schema_ahead compose_psql "$(env_get IRIS_PG_USUARIO)" "$(env_get IRIS_PG_BASE)"; then
        schema_die
    fi
}

# Marker: "<fresh|lab> <prepared|migrating> <lab .env>". prepared = nothing migrated yet (the
# version can still change); migrating = the migrations may have run.
set_phase() { printf '%s %s %s\n' "$1" "$2" "$3" > "$PENDING"; }

# SCRAM-SHA-256 verifier of a password (what Postgres stores), so the plain password never reaches
# the server or its logs. Computed with node in the panel image of the release (already pulled; no
# extra image, no network). Password on stdin.
scram_verifier() {
    local img
    img="$(compose config --images < /dev/null | grep -E '/iris-web[:@]' | head -n1)"
    [ -n "$img" ] || die "could not find the panel image to compute the password verifier"
    docker run --rm -i --network none --entrypoint node "$img" -e '
        const c = require("crypto");
        let pw = "";
        process.stdin.on("data", d => pw += d).on("end", () => {
            pw = pw.replace(/\r?\n$/, "");
            const salt = c.randomBytes(16), it = 4096;
            const salted = c.pbkdf2Sync(pw, salt, it, 32, "sha256");
            const hmac = (k, s) => c.createHmac("sha256", k).update(s).digest();
            const stored = c.createHash("sha256").update(hmac(salted, "Client Key")).digest();
            const server = hmac(salted, "Server Key");
            process.stdout.write(`SCRAM-SHA-256$${it}:${salt.toString("base64")}$${stored.toString("base64")}:${server.toString("base64")}`);
        });'
}

# Replaces the dev default database password ("iris"). The new password is saved in the .env
# (IRIS_PG_CONTRASENA_NUEVA) before ALTER ROLE, so an interruption can be resumed.
rotate_db_password() {
    local user db new verifier
    user="$(env_get IRIS_PG_USUARIO)"; db="$(env_get IRIS_PG_BASE)"
    new="$(env_get IRIS_PG_CONTRASENA_NUEVA)"
    if [ -z "$new" ]; then
        new="$(rand_alnum 32)"
        env_set IRIS_PG_CONTRASENA_NUEVA "$new"
    fi
    log "setting the generated database password (replaces the lab default)"
    verifier="$(printf '%s\n' "$new" | scram_verifier)"
    [[ "$verifier" =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$ ]] || die "could not compute the password verifier"
    printf "SET log_statement = 'none'; SET log_min_error_statement = 'panic'; ALTER ROLE \"%s\" PASSWORD '%s';\n" "$user" "$verifier" |
        compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d "$db" > /dev/null
    env_set IRIS_PG_CONTRASENA "$new"
    env_set IRIS_PG_CONTRASENA_NUEVA ""
}

# --- commands -------------------------------------------------------------------------------------
cmd_install() {
    check_docker
    for t in curl tar sha256sum awk; do command -v "$t" > /dev/null || die "$t is required"; done
    lock

    # A `make dev-app` git checkout in the install folder itself (the lab cloned in /opt/iris): move
    # it aside to <dir>-lab before creating anything in it, and migrate from there.
    local lab_moved=false
    if [ -d "$DIR" ] && [ ! -e "$DIR/current" ] && { [ -e "$DIR/.git" ] || [ -f "$DIR/infra/docker-compose.yml" ]; }; then
        [ ! -e "$DIR-lab" ] || die "$DIR is a git checkout and $DIR-lab already exists: use --dir to pick another install folder"
        log "$DIR is a source checkout (lab install). It will be moved to $DIR-lab and Iris installed in $DIR"
        confirm "Move $DIR to $DIR-lab and migrate it?" y || die "cancelled (use --dir to install somewhere else)"
        mv "$DIR" "$DIR-lab"
        [ -n "$FROM_LAB" ] || FROM_LAB="$DIR-lab/.env"
        case "$FROM_LAB" in "$DIR"/*) FROM_LAB="$DIR-lab/${FROM_LAB#"$DIR"/}" ;; esac
        [ -f "$FROM_LAB" ] || die "$FROM_LAB not found (the lab .env)"
        lab_moved=true
    fi
    # As root, never trust a folder another user owns (it could plant files or links).
    if [ -e "$DIR" ] && [ "$(id -u)" = 0 ] && [ "$(stat -c %u "$DIR")" != 0 ]; then
        die "$DIR is owned by $(stat -c %U "$DIR"), not root: move it away (or chown -R root:root it) and run install.sh again"
    fi
    mkdir -p "$DIR"
    chmod 755 "$DIR"

    local mode=fresh resume=false phase=prepared
    if [ -f "$ENV_FILE" ] && [ -f "$PENDING" ]; then
        # An install or lab migration that stopped half way: resume it (same .env, same steps).
        read -r mode phase FROM_LAB < "$PENDING" || true
        case "$mode $phase" in "fresh prepared" | "fresh migrating" | "lab prepared" | "lab migrating") ;; *) die "unreadable $PENDING" ;; esac
        resume=true
        if [ "$mode" = lab ]; then log "resuming the unfinished lab migration in $DIR"; else log "resuming the unfinished install in $DIR"; fi
    elif [ -f "$ENV_FILE" ]; then
        mode=existing
        [ -z "$FROM_LAB" ] || die "Iris is already installed in $DIR: --from-lab is only for the first install"
    else
        # One Iris per Docker host: the compose project and its volumes are always named iris.
        local other
        other="$(docker ps -a --filter label=com.docker.compose.project=iris \
            --format '{{.Label "com.docker.compose.project.config_files"}}' 2> /dev/null |
            tr ',' '\n' | grep -E '/current/docker-compose\.yml$' | grep -vF "$DIR/" | head -n1 || true)"
        [ -z "$other" ] || die "Iris is already installed on this server (${other%/current/docker-compose.yml}); only one install per Docker host"
        [ -n "$FROM_LAB" ] || FROM_LAB="$(detect_lab_env || true)"
        if [ -n "$FROM_LAB" ]; then
            [ -f "$FROM_LAB" ] || die "--from-lab: $FROM_LAB does not exist"
            FROM_LAB="$(cd "$(dirname "$FROM_LAB")" && pwd)/$(basename "$FROM_LAB")"
            mode=lab
            log "found a lab install (make dev-app) that uses $FROM_LAB"
            log "it becomes the production install: same database and attachments, images from GHCR, no Mailpit"
            $lab_moved || confirm "Migrate it now?" y || die "cancelled. To install somewhere else, remove or rename the lab first"
        elif docker volume inspect iris_pgdata > /dev/null 2>&1; then
            die "the Docker volume iris_pgdata already exists but its .env was not found. If it is a make dev-app lab install, run: install.sh --from-lab /path/to/iris/.env"
        fi
    fi

    if [ "$mode" = fresh ] && [ -z "$URL" ] && ! has_tty && [ -z "$(env_get IRIS_BASE_URL)" ]; then
        die "--url is required when there is no terminal to ask (e.g. --url https://iris.example.com)"
    fi

    # Version. A resumed install can still change it while nothing has been migrated.
    if [ "$mode" = existing ] || $resume; then
        local cur
        cur="$(env_get IRIS_VERSION)"
        if [ -n "$VERSION" ] && [ "$VERSION" != "$cur" ]; then
            if $resume && [ "$phase" = prepared ]; then
                log "nothing was migrated yet: switching the unfinished install from $cur to $VERSION"
            elif $resume; then
                die "Iris $cur is being installed and its migrations may have run: finish it (run install.sh again), then irisctl upgrade --version $VERSION"
            else
                die "Iris $cur is installed. To change version: irisctl upgrade --version $VERSION"
            fi
        else
            VERSION="$cur"
        fi
    fi
    [ -n "$VERSION" ] || VERSION="$(latest_version)"
    is_semver "$VERSION" || die "could not tell which version to install (got '$VERSION'); use --version X.Y.Z"
    log "Iris $VERSION in $DIR ($mode)"

    fetch_release "$VERSION"
    # Before writing anything for a lab: is the release at least as new as the lab database?
    if [ "$mode" = lab ] && ! $resume; then
        check_schema_lab "$FROM_LAB"
    fi
    use_release "$VERSION"
    mkdir -p "$DIR/certs"
    ensure_secrets_dir

    # .env. The pending marker goes first: until the end, a re-run resumes this install.
    if [ "$mode" != existing ] && ! $resume; then
        set_phase "$mode" prepared "$FROM_LAB"
        (umask 077 && cp "$DIR/current/env.example" "$ENV_FILE.new")
        mv -f "$ENV_FILE.new" "$ENV_FILE"
        env_set IRIS_DIR "$DIR"
        env_set IRIS_RESPALDO_DIR "$DIR/backups"
        [ -z "${IRIS_REGISTRY:-}" ] || env_set IRIS_REGISTRY "$IRIS_REGISTRY"
        [ "$mode" != lab ] || import_lab_env "$FROM_LAB"
    else
        env_add_missing "$DIR/current/env.example"
    fi
    chmod 600 "$ENV_FILE"
    env_set IRIS_VERSION "$VERSION"
    env_set IRIS_DIR "$DIR"

    # Answers: flags first, then the current value, then a question.
    local ask_more=false
    { [ "$mode" != existing ] && ! $resume; } && ask_more=true
    [ -n "$URL" ] || URL="$(env_get IRIS_BASE_URL)"
    [ -n "$URL" ] || URL="$(ask 'Public address of Iris (e.g. https://iris.example.com)')"
    URL="${URL%/}"
    valid_url "$URL" || die "invalid public address: '$URL' (https://host[:port], no path)"
    case "$URL" in http://*) warn "$URL is not HTTPS: put a reverse proxy with a certificate in front (secure cookies need HTTPS)" ;; esac
    env_set IRIS_BASE_URL "$URL"

    if ! $SET_ARGOS && $ask_more && [ -z "$(env_get IRIS_ARGOS_ORIGENES)" ]; then
        ARGOS="$(ask 'ArgosISP origin allowed to connect (e.g. https://api.argos.example.com; empty = none yet)')"
        SET_ARGOS=true
    fi
    if $SET_ARGOS; then
        valid_origins "$ARGOS" || die "invalid Argos origin(s): '$ARGOS'"
        env_set IRIS_ARGOS_ORIGENES "$ARGOS"
    fi
    if ! $SET_HORUS && $ask_more && [ -z "$(env_get IRIS_HORUS_ORIGENES)" ]; then
        HORUS="$(ask 'Horus origin allowed to connect (empty = none yet)')"
        SET_HORUS=true
    fi
    if $SET_HORUS; then
        valid_origins "$HORUS" || die "invalid Horus origin(s): '$HORUS'"
        env_set IRIS_HORUS_ORIGENES "$HORUS"
    fi

    if [ -z "$WEB_PORT" ] && $ask_more && [ "$mode" = fresh ]; then
        WEB_PORT="$(ask 'Panel port on 127.0.0.1 (your reverse proxy points here)' "$(env_get IRIS_WEB_PUERTO)")"
    fi
    if [ -n "$WEB_PORT" ]; then valid_port "$WEB_PORT" || die "invalid web port: $WEB_PORT"; env_set IRIS_WEB_PUERTO "$WEB_PORT"; fi
    if [ -n "$API_PORT" ]; then valid_port "$API_PORT" || die "invalid API port: $API_PORT"; env_set IRIS_API_PUERTO "$API_PORT"; fi
    [ "$(env_get IRIS_WEB_PUERTO)" != "$(env_get IRIS_API_PUERTO)" ] || die "the web and API ports must differ"
    if [ -n "$WEB_BIND" ]; then env_set IRIS_WEB_ENLACE "$WEB_BIND"; fi
    if [ -n "$API_BIND" ]; then env_set IRIS_API_ENLACE "$API_BIND"; fi
    local b
    for b in "$(env_get IRIS_WEB_ENLACE)" "$(env_get IRIS_API_ENLACE)"; do
        [ -z "$b" ] || valid_bind "$b" || die "invalid IP in $ENV_FILE (IRIS_WEB_ENLACE / IRIS_API_ENLACE): $b"
    done
    if [ -n "$WEB_BIND$API_BIND" ]; then
        for b in "$WEB_BIND" "$API_BIND"; do
            [ -z "$b" ] || [ "$b" = 127.0.0.1 ] && continue
            warn "the panel/API port will be published on $b, not only on this server: anyone who can reach that network can reach it. Limit these ports in the firewall to the reverse proxy's IP (docs/runbooks/install.md, \"Reverse proxy on another machine\")"
            break
        done
    fi

    if $WITH_OSRM; then
        env_set IRIS_OSRM true
        env_set IRIS_OSRM_URL http://osrm:5000
    fi

    # Secrets: only the missing ones.
    local new_key=false
    if [ -z "$(env_get IRIS_CLAVE_CIFRADO)" ]; then
        env_set IRIS_CLAVE_CIFRADO "$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
        new_key=true
    fi
    [ -n "$(env_get IRIS_PG_CONTRASENA)" ] || env_set IRIS_PG_CONTRASENA "$(rand_alnum 32)"
    [ -n "$(env_get IRIS_S3_SECRET_KEY)" ] || env_set IRIS_S3_SECRET_KEY "$(rand_alnum 32)"
    check_s3_credentials
    ensure_backup_keys
    configure_fcm
    chmod 600 "$ENV_FILE"

    check_ports
    compose config --quiet < /dev/null || die "the compose file of $VERSION is not valid with $ENV_FILE"
    if [ "${IRIS_SKIP_PULL:-0}" != 1 ]; then
        log "pulling the images of Iris $VERSION"
        compose pull --quiet --ignore-buildable < /dev/null || die "could not pull the images (is ghcr.io reachable?)"
    fi

    if [ "$mode" = lab ]; then
        compose up -d --wait postgres < /dev/null || die "the lab database did not start under the production compose"
        check_schema
        if $SKIP_BACKUP; then
            warn "--skip-backup: migrating the lab database WITHOUT a backup"
        else
            do_backup || die "the backup of the lab database failed. No migration has run: the database is as the lab left it. Fix the problem and run install.sh again (it resumes the migration)"
        fi
    fi

    # A password change interrupted after ALTER ROLE: finish it before anything connects.
    if [ -n "$(env_get IRIS_PG_CONTRASENA_NUEVA)" ]; then
        compose up -d --wait postgres < /dev/null || die "the database did not start"
        rotate_db_password
    fi

    [ "$mode" = existing ] || set_phase "$mode" migrating "$FROM_LAB"
    log "starting Iris (migrations run first)"
    if ! start_all; then
        [ "$mode" != lab ] || warn "the migrations may have run already. To go back to the lab you need the backup above: docs/runbooks/install.md, \"Back to the lab\""
        die "Iris did not become healthy. Look at: irisctl logs   (settings: $ENV_FILE). Run install.sh again to resume, or discard it: docs/runbooks/install.md, \"Discard an unfinished install\""
    fi
    # Lab defaults that are public (in the repository): replaced once the migrated install is healthy.
    if [ "$mode" = lab ]; then
        if ! $KEEP_DB_PASSWORD && [ "$(env_get IRIS_PG_CONTRASENA)" = iris ]; then
            rotate_db_password
            start_all || die "Iris did not become healthy after changing the database password. Look at: irisctl logs (run install.sh again to resume)"
        fi
    fi
    prune_releases
    rm -f "$PENDING"

    # First administrator (not offered when migrating: the lab already has users).
    if [ -n "$ADMIN_EMAIL" ]; then
        create_admin "$ADMIN_EMAIL" "${ADMIN_NAME:-Administrator}" || true
    elif ! $NO_ADMIN && [ "$mode" = fresh ] && has_tty && confirm "Create the first administrator now?" y; then
        ADMIN_EMAIL="$(ask 'Administrator email')"
        ADMIN_NAME="$(ask 'Administrator name' Administrator)"
        create_admin "$ADMIN_EMAIL" "$ADMIN_NAME" || true
    fi

    print_summary "$new_key"
    offer_identity_removal
}

# The private backup key is needed only to restore: show it once and offer to remove it from the
# server once it is safely copied elsewhere.
offer_identity_removal() {
    local id
    $NEW_BACKUP_KEY || return 0
    id="$DIR/backup-keys/identity.txt"
    [ -s "$id" ] || return 0
    if ! has_tty; then
        warn "the private backup key is in $id (mode 600). Copy it off this server; you can delete it afterwards"
        return 0
    fi
    {
        printf '\n  Private key of the backups (%s) — copy it to a password manager now:\n\n' "$id"
        sed 's/^/    /' "$id"
        printf '\n'
    } > /dev/tty
    if confirm "Have you copied it? Delete it from this server now (backups only need the public key)?" n; then
        rm -f "$id"
        env_set IRIS_RESPALDO_IDENTIDAD ""
        log "deleted $id: to restore a backup, use your copy (IRIS_RESPALDO_IDENTIDAD=<file>)"
    else
        warn "the private backup key stays in $id (mode 600). Copy it off this server; you can delete it afterwards"
    fi
}

# docker_gateway: the gateway of the compose network (IRIS_RED_COMPOSE, 172.28.10.0/24 → 172.28.10.1).
# A reverse proxy on this host reaches the published ports through it, so every user arrives with that IP.
docker_gateway() {
    local red
    red="$(env_get IRIS_RED_COMPOSE)"; red="${red:-172.28.10.0/24}"
    red="${red%/*}"
    printf '%s.1' "${red%.*}"
}

# warn_client_ip: with the host proxy not trusted, the API sees the gateway as the client IP: Iris then
# switches its per-IP login limits off (they cannot tell users apart) and the system health says so.
warn_client_ip() {
    local gw proxies web_proxies bind
    gw="$(docker_gateway)"
    proxies="$(env_get IRIS_PROXIES_CONFIABLES)"
    web_proxies="$(env_get IRIS_WEB_PROXIES_CONFIABLES)"
    bind="$(env_get IRIS_WEB_ENLACE)"
    # Only when the panel is published on 127.0.0.1: then only this host can arrive through the gateway.
    # Published on another IP, anyone on that network arrives with the gateway IP too: do not trust it.
    case "$bind" in ''|127.0.0.1|localhost) ;; *) return 0 ;; esac
    case ",$proxies," in *",$gw,"*|*",$gw/32,"*) return 0 ;; esac
    warn "the panel is reached through Docker's gateway ($gw): Iris sees that IP for every user and cannot limit logins per IP (System health shows \"IP de los clientes\"). If your reverse proxy runs on this server, add $gw to IRIS_PROXIES_CONFIABLES and IRIS_WEB_PROXIES_CONFIABLES in $ENV_FILE (now: '${proxies:-empty}' and '${web_proxies:-empty}'), then irisctl compose up -d api web. docs/runbooks/install.md, \"Real client IP\""
}

print_summary() {
    local new_key="$1" web url host manage="$DIR/current/install.sh"
    if [ -e /usr/local/bin/irisctl ]; then manage=irisctl; fi
    web="$(env_get IRIS_WEB_PUERTO)"
    url="$(env_get IRIS_BASE_URL)"
    host="${url#*://}"; host="${host%%:*}"
    cat << EOF

Iris $(env_get IRIS_VERSION) is running.

  Panel (local):   http://127.0.0.1:$web
  Public address:  $url
  Settings:        $ENV_FILE (mode 600)
  Manage:          $manage status | logs | backup | upgrade | stop | start

EOF
    if [ "$new_key" = true ]; then
        cat << EOF
  IMPORTANT: back up $ENV_FILE OUTSIDE this server now. IRIS_CLAVE_CIFRADO encrypts MFA secrets,
  connector tokens and mailbox passwords: if it is lost, they cannot be recovered.

EOF
    fi
    if ! command -v age > /dev/null; then
        cat << EOF
  WARNING: age is not installed, so backups are NOT encrypted. Install it (apt-get install age, or
  the binary from https://github.com/FiloSottile/age/releases) and run install.sh again.

EOF
    fi
    cat << EOF
Reverse proxy (HTTPS in front of the panel; only the panel port is needed):

  Apache / Virtualmin (Server Configuration → Edit Directives, inside the :443 VirtualHost of $host;
  needs mod_proxy, mod_proxy_http and mod_headers):
      ProxyPreserveHost On
      ProxyPass        / http://127.0.0.1:$web/
      ProxyPassReverse / http://127.0.0.1:$web/
      RequestHeader set X-Forwarded-Proto "https"

  nginx (inside the server { listen 443 ssl; server_name $host; } block):
      client_max_body_size 30m;
      location / {
          proxy_pass http://127.0.0.1:$web;
          proxy_set_header Host \$host;
          proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto https;
      }

  Nginx Proxy Manager on ANOTHER machine: publish the ports on this server's internal IP
  (irisctl install --enlace <IP>, or IRIS_WEB_ENLACE / IRIS_API_ENLACE in the .env, then
  irisctl compose up -d api web) and limit them to the proxy's IP in the firewall. The phone's WebSocket
  goes straight to the API port. docs/runbooks/install.md, "Reverse proxy on another machine".
  Otherwise the ports listen on 127.0.0.1 only, which NPM cannot reach from its
  container or from another machine. Point the NPM Proxy Host $host (with an SSL certificate and
  "Force SSL") to the Apache/nginx of this server, and let that one proxy to 127.0.0.1:$web as
  above. Details: docs/runbooks/install.md, "Reverse proxy".

Real client IP (login limits per IP): a reverse proxy on this server reaches the panel through
  Docker's gateway ($(docker_gateway)). Add that IP to IRIS_PROXIES_CONFIABLES and IRIS_WEB_PROXIES_CONFIABLES
  in $ENV_FILE (keep the panel's own IP in the first one), only while the ports listen on 127.0.0.1.
  docs/runbooks/install.md, "Real client IP".

Check:
  curl -fsS http://$(local_host IRIS_API_ENLACE):$(env_get IRIS_API_PUERTO)/api/v1/salud      # {"estado":"ok",...}
  curl -fsSI $url/entrar                         # HTTP 200 through the proxy

EOF
    warn_client_ip
}

cmd_upgrade() {
    require_install
    lock
    local cur target
    cur="$(env_get IRIS_VERSION)"
    target="${VERSION:-$(latest_version)}"
    is_semver "$target" || die "could not tell which version to install (got '$target'); use --version X.Y.Z"
    if [ "$target" = "$cur" ]; then
        log "Iris $cur is already installed"
        return 0
    fi
    version_ge "$target" "$cur" || die "$target is older than the installed $cur: migrations only move forward (restore a backup instead: docs/runbooks/respaldos.md)"
    log "upgrading Iris $cur → $target"
    check_s3_credentials
    confirm "Continue?" y || die "cancelled"

    fetch_release "$target"
    IRIS_VERSION="$target" compose_at "$DIR/releases/$target" config --quiet < /dev/null ||
        die "the compose file of $target is not valid with $ENV_FILE (nothing changed)"
    if [ "${IRIS_SKIP_PULL:-0}" != 1 ]; then
        log "pulling the images of Iris $target"
        IRIS_VERSION="$target" compose_at "$DIR/releases/$target" pull --quiet < /dev/null ||
            die "could not pull the images of $target (nothing changed)"
    fi
    if $SKIP_BACKUP; then
        warn "--skip-backup: upgrading without a backup"
    else
        do_backup || die "the backup failed: nothing changed (fix it, or use --skip-backup at your own risk)"
    fi

    use_release "$target"
    env_add_missing "$DIR/current/env.example"
    env_set IRIS_VERSION "$target"
    if ! start_all; then
        cat >&2 << EOF

error: Iris $target did not become healthy. Look at: irisctl logs
The database may already be migrated to $target. To go back to $cur:
  1. restore the backup taken above (latest file in $(env_get IRIS_RESPALDO_DIR); docs/runbooks/respaldos.md)
  2. sed -i 's/^IRIS_VERSION=.*/IRIS_VERSION=$cur/' $ENV_FILE && ln -sfn releases/$cur $DIR/current
  3. irisctl start
EOF
        exit 1
    fi
    prune_releases
    log "Iris $target is installed"
}

cmd_status() {
    require_install
    local cur latest api
    cur="$(env_get IRIS_VERSION)"
    latest="$(latest_version 2> /dev/null || true)"
    api="$(env_get IRIS_API_PUERTO)"; api="$(local_host IRIS_API_ENLACE):${api:-8080}"
    echo "Installed: $cur   Latest release: ${latest:-unknown}$([ -n "$latest" ] && [ "$latest" != "$cur" ] && version_ge "$latest" "$cur" && echo '  (irisctl upgrade)')"
    echo "Folder:    $DIR   Public address: $(env_get IRIS_BASE_URL)"
    echo
    compose ps -a --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}' < /dev/null || true
    echo
    local salud
    if salud="$(curl -fsS --max-time 5 "http://$api/api/v1/salud" < /dev/null)"; then
        echo "$salud"
        case "$salud" in
            *'"notificacionesPush":"configurado"'*) echo "Push notifications: on (project $(env_get IRIS_FCM_PROYECTO))" ;;
            *'"notificacionesPush":"error"'*) echo "Push notifications: ERROR in the configuration (irisctl logs api; docs/runbooks/notificaciones-push.md)" ;;
            *) echo "Push notifications: not configured (irisctl install --fcm-credentials FILE)" ;;
        esac
    else
        echo "API health: NOT answering on $api"
    fi
    local last
    last="$(find "$(env_get IRIS_RESPALDO_DIR)" -maxdepth 1 \( -name '*.dump.age' -o -name '*.dump' \) -printf '%T@ %p\n' 2> /dev/null | sort -rn | head -n1 | cut -d' ' -f2- || true)"
    echo "Last backup: ${last:-none}"
}

# --- street maps (OSRM) ---------------------------------------------------------------------------
# irisctl maps prepare | status. The osrm volume (iris_osrm) holds one folder per prepared map and a
# file that says which one is served, so a new map never touches the one in service:
#   /data/maps/<UTC time>/iris.osrm.*   a prepared map, with `source` (url, md5, date), `previous` (the
#                                       map it replaces) and `verified` (it answered the test query)
#   /data/current                       name of the served folder (replaced with one rename)
#   /data/next                          name of a finished map that has not been verified yet: the next
#                                       `maps prepare` tests it instead of downloading again
#   /data/iris.osrm.*                   map left by infra/osrm/preparar.sh in a lab ("legacy"): served
#                                       while there is no /data/current; never written nor deleted here
MAPS_VOLUME=iris_osrm
MAPS_JOB=iris-osrm-prepare
MAPS_URL_DEFAULT=https://download.geofabrik.de/central-america/guatemala-latest.osm.pbf
MAPS_SERVICE_URL=http://osrm:5000
MAPS_WORK="$DIR/maps-work"
MAPS_IMAGE="" MAPS_STATE="" MAPS_NEW=""
# IRIS_OSRM and IRIS_OSRM_URL before turning street routing on, while Iris is not healthy with it yet.
MAPS_ENV_PENDING=false MAPS_OLD_ON="" MAPS_OLD_URL=""

maps_load_image() {
    MAPS_IMAGE="$(compose --profile osrm config --images < /dev/null | grep -E '/osrm-backend[:@]' | head -n1 || true)"
    [ -n "$MAPS_IMAGE" ] || die "could not find the osrm image in $DIR/current/docker-compose.yml"
}
# Runs a shell script on the volume with the OSRM image, without network: maps_sh 'script' [args].
maps_sh() {
    local script="$1"
    shift
    docker run --rm --network none -v "$MAPS_VOLUME:/data" --entrypoint /bin/sh "$MAPS_IMAGE" \
        -c "$script" sh "$@" < /dev/null
}

# State of the served map as key=value lines (id empty = no usable map).
maps_load_state() {
    # shellcheck disable=SC2016  # runs inside the container
    MAPS_STATE="$(maps_sh '
        if [ -s /data/current ]; then
            id="$(cat /data/current)"; d="/data/maps/$id"
            if [ -f "$d/iris.osrm.mldgr" ]; then
                echo "id=$id"
                [ ! -f "$d/verified" ] || echo "verified=yes"
                [ ! -s "$d/previous" ] || echo "previous=$(cat "$d/previous")"
                [ ! -f "$d/source" ] || cat "$d/source"
                echo "size=$(du -sm "$d" | cut -f1)"
            fi
        elif [ -f /data/iris.osrm.mldgr ]; then
            echo "id=legacy"
            echo "verified=yes"
        fi
        if [ -s /data/next ]; then
            id="$(cat /data/next)"
            [ ! -f "/data/maps/$id/iris.osrm.mldgr" ] || { echo "next=$id"; sed "s/^/next_/" "/data/maps/$id/source"; }
        fi')" || die "could not read the $MAPS_VOLUME volume"
}
maps_field() { printf '%s\n' "$MAPS_STATE" | sed -n "s/^$1=//p" | head -n1; }

# Serves map $1 ("legacy" or empty = no /data/current).
maps_point() {
    # shellcheck disable=SC2016
    maps_sh 'set -eu
        case "$1" in
            "" | legacy) rm -f /data/current ;;
            *) printf "%s\n" "$1" > /data/current.new && mv -f /data/current.new /data/current ;;
        esac' "$1"
}
# Deletes every folder of maps prepare (by its name) except the ones given.
maps_prune() {
    # shellcheck disable=SC2016
    maps_sh 'for d in /data/maps/*/; do
            n="$(basename "$d")"
            case "$n" in [0-9]*T[0-9]*Z) ;; *) continue ;; esac
            for keep in "$@"; do [ "$n" != "$keep" ] || continue 2; done
            rm -rf "/data/maps/$n"
        done' "$@" || warn "could not delete old maps from the $MAPS_VOLUME volume"
}

maps_cleanup() {
    docker rm -f "$MAPS_JOB" > /dev/null 2>&1 < /dev/null || true
    rm -rf -- "$MAPS_WORK" || true
    # shellcheck disable=SC2016
    [ -z "$MAPS_NEW" ] || maps_sh 'rm -rf "/data/maps/$1"' "$MAPS_NEW" > /dev/null 2>&1 || true
    maps_env_restore
}
# The .env only stays on once Iris was healthy with it.
maps_env_restore() {
    $MAPS_ENV_PENDING || return 0
    MAPS_ENV_PENDING=false
    env_set IRIS_OSRM "$MAPS_OLD_ON"
    env_set IRIS_OSRM_URL "$MAPS_OLD_URL"
}

# Free RAM and disk for an extract of $1 MB. The minimums are estimates with some room (OSRM needs
# about 2 GB for Guatemala); IRIS_MAPS_RAM_MB / IRIS_MAPS_DISK_MB replace them.
# MAPS_MAX_MB is the biggest extract that the free disk allows, by the same estimate.
MAPS_RAM_FREE=0 MAPS_MAX_MB=0
maps_check_resources() {
    local mb="$1" ram=2048 disk=3072 root dir free
    [ $((mb * 8)) -le "$ram" ] || ram=$((mb * 8))
    [ $((mb * 10)) -le "$disk" ] || disk=$((mb * 10))
    ram="${IRIS_MAPS_RAM_MB:-$ram}" disk="${IRIS_MAPS_DISK_MB:-$disk}"
    [[ "$ram" =~ ^[0-9]+$ && "$disk" =~ ^[0-9]+$ ]] || die "IRIS_MAPS_RAM_MB and IRIS_MAPS_DISK_MB must be whole numbers (MB)"
    MAPS_MAX_MB=0
    MAPS_RAM_FREE="$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo)"
    log "free RAM: $MAPS_RAM_FREE MB (needs about $ram MB)"
    [ "$MAPS_RAM_FREE" -ge "$ram" ] ||
        die "not enough free RAM to prepare the map: $MAPS_RAM_FREE MB free, about $ram MB needed. Nothing changed. Free some memory (or add RAM) and run it again"
    root="$(docker info --format '{{.DockerRootDir}}' 2> /dev/null || true)"
    for dir in "$DIR" "$root"; do
        if [ -z "$dir" ] || [ ! -d "$dir" ]; then
            warn "cannot see Docker's data folder ($dir): its free disk was not checked"
            continue
        fi
        free="$(df -Pm "$dir" | awk 'NR == 2 { print $4 }')"
        log "free disk in $dir: $free MB (needs about $disk MB)"
        [ "$free" -ge "$disk" ] ||
            die "not enough free disk in $dir to prepare the map: $free MB free, about $disk MB needed. Nothing changed. Free some space and run it again"
        # 10 times the extract, or what IRIS_MAPS_DISK_MB allows; always 1 GB left for the database.
        if [ -n "${IRIS_MAPS_DISK_MB:-}" ]; then
            mb=$((10#$disk))
            [ "$mb" -le $((free - 1024)) ] || mb=$((free - 1024))
        else
            mb=$((free / 10))
        fi
        [ "$mb" -ge 1 ] || die "not enough free disk in $dir to prepare the map: $free MB free, and 1024 MB must stay free. Nothing changed"
        if [ "$MAPS_MAX_MB" = 0 ] || [ "$mb" -lt "$MAPS_MAX_MB" ]; then MAPS_MAX_MB="$mb"; fi
    done
}

# With IRIS_PUERTOS_ADMIN=true osrm is also published on this server: is its port free?
maps_check_port() {
    local p
    [ "$(env_get IRIS_PUERTOS_ADMIN)" = true ] && command -v ss > /dev/null || return 0
    p="$(env_get IRIS_OSRM_PUERTO)"; p="${p:-5000}"
    case " $(iris_ports | tr '\n' ' ') " in *" $p "*) return 0 ;; esac
    [ -z "$(ss -Hltn "sport = :$p" 2> /dev/null)" ] ||
        die "port $p (IRIS_OSRM_PUERTO) is already in use on this server, and IRIS_PUERTOS_ADMIN=true publishes osrm on it. Nothing changed. Pick another one in $ENV_FILE and run it again"
}

# maps_download MAX_KB FILE URL: never writes more than MAX_KB. --max-filesize rejects by the size the
# server declares; ulimit stops the write when it declares none. Slower than 20 KB/s for a minute, or
# more than 30 minutes, is a failure: the server lock is held meanwhile. Returns 63 if it is too big.
maps_download() {
    local rc=0
    (
        ulimit -c 0
        ulimit -f "$1" || exit 1
        exec "${CURL[@]}" --speed-limit 20480 --speed-time 60 --max-time 1800 --retry-max-time 1800 \
            --max-filesize $(($1 * 1024)) -o "$2" "$3" < /dev/null
    ) || rc=$?
    # 153 = killed by the size limit (SIGXFSZ); 23 = the write failed.
    case "$rc" in 153 | 23) rc=63 ;; esac
    return "$rc"
}

# Downloads and preprocesses the extract $1 into a new folder; $2 = map to go back to. Sets MAPS_NEW.
maps_build() {
    local url="$1" previous="$2" id sum limit rc=0
    maps_check_resources 0
    mkdir -p "$MAPS_WORK"
    log "downloading $url (a few minutes; up to $MAPS_MAX_MB MB, by the free disk)"
    maps_download 4 "$MAPS_WORK/map.md5" "$url.md5" ||
        die "could not download $url.md5, needed to verify the map. The map in service, if any, did not change"
    sum="$(awk 'NR == 1 { print tolower($1) }' "$MAPS_WORK/map.md5")"
    [[ "$sum" =~ ^[0-9a-f]{32}$ ]] || die "$url.md5 is not an md5 sum"
    maps_download $((MAPS_MAX_MB * 1024)) "$MAPS_WORK/map.osm.pbf" "$url" || rc=$?
    [ "$rc" != 63 ] || die "$url is bigger than the $MAPS_MAX_MB MB that the free disk allows: download stopped. The map in service, if any, did not change"
    [ "$rc" = 0 ] || die "could not download $url (curl exit code $rc; it must finish within 30 minutes). The map in service, if any, did not change"
    printf '%s  %s\n' "$sum" "$MAPS_WORK/map.osm.pbf" | md5sum -c --status - ||
        die "the md5 of the download does not match: it is damaged, or the site was publishing a new one. Run it again in a few minutes. The map in service, if any, did not change"
    log "download verified (md5 $sum)"
    maps_check_resources "$(($(stat -c %s "$MAPS_WORK/map.osm.pbf") / 1048576))"

    id="$(date -u +%Y%m%dT%H%M%SZ)"
    printf 'url=%s\nmd5=%s\nprepared=%s\n' "$url" "$sum" "$id" > "$MAPS_WORK/source"
    printf '%s\n' "$previous" > "$MAPS_WORK/previous"
    # The memory limit makes a map that is too big fail on its own, never the rest of the server.
    limit=$((MAPS_RAM_FREE - 256))
    [ "$limit" -ge 256 ] || limit=256
    log "preparing the streets (several minutes; the map in service, if any, keeps working)"
    MAPS_NEW="$id"
    # shellcheck disable=SC2016
    docker run --rm --init --name "$MAPS_JOB" --network none --memory "${limit}m" --cpu-shares 256 \
        -v "$MAPS_VOLUME:/data" -v "$MAPS_WORK:/in:ro" --entrypoint /bin/sh "$MAPS_IMAGE" -c 'set -eu
            d="/data/maps/$1"
            mkdir -p /data/maps
            mkdir "$d"
            cp /in/map.osm.pbf "$d/iris.osm.pbf"
            osrm-extract -p /opt/car.lua "$d/iris.osm.pbf"
            osrm-partition "$d/iris.osrm"
            osrm-customize "$d/iris.osrm"
            test -f "$d/iris.osrm.mldgr"
            rm -f "$d/iris.osm.pbf"
            cp /in/source /in/previous "$d/"
            printf "%s\n" "$1" > /data/next.new && mv -f /data/next.new /data/next' sh "$id" < /dev/null >&2 || rc=$?
    [ "$rc" != 137 ] || die "OSRM was killed while preparing the map, most likely out of memory (limit: $limit MB). The map in service, if any, did not change"
    [ "$rc" = 0 ] || die "OSRM could not prepare the map (exit code $rc, see above). The map in service, if any, did not change"
    rm -rf -- "$MAPS_WORK"
}

maps_serve() { compose --profile osrm up -d --no-deps "$@" osrm < /dev/null; }

# Asks OSRM for a route from the panel's container (same network and address the API uses), for up to
# $1 seconds. $2 = OSRM address, $3 = URL of the extract: if it is not known to be Guatemala, only the
# nearest street.
maps_test() {
    local end=$((SECONDS + $1)) query="$2/nearest/v1/driving/0,0" out
    case "${3##*/}" in guatemala*) query="$2/route/v1/driving/-90.5133,14.6349;-90.7295,14.5586?overview=false" ;; esac
    while :; do
        # shellcheck disable=SC2016
        if out="$(compose exec -T web node -e '
            fetch(process.argv[1], { signal: AbortSignal.timeout(5000) }).then(r => r.json()).then(j => {
                if (j.code !== "Ok") throw new Error(j.code);
                if (!j.routes) return console.log("OSRM answers (nearest street found)");
                const r = j.routes[0];
                if (!(r.distance > 0)) throw new Error("empty route");
                console.log(`Guatemala City to Antigua Guatemala: ${(r.distance / 1000).toFixed(1)} km, ${Math.round(r.duration / 60)} min by street`);
            }).catch(e => { console.error(e.message); process.exit(1); });' "$query" < /dev/null 2> /dev/null)"; then
            printf '%s\n' "$out"
            return 0
        fi
        [ "$SECONDS" -lt "$end" ] || return 1
        sleep 2
    done
}

maps_web_running() { [ -n "$(compose ps -q --status running web 2> /dev/null < /dev/null)" ]; }
# Starts osrm ($2... = options of maps_serve) and tests it with the extract $1. The answer goes to
# MAPS_RESULT. Returns 1 if OSRM does not answer, 2 if it could not even be asked (osrm did not start, e.g.
# a busy port, or the panel stopped): not the map's fault.
MAPS_RESULT=""
maps_try() {
    local source="$1"
    shift
    maps_serve "$@" || return 2
    if MAPS_RESULT="$(maps_test 60 "$MAPS_SERVICE_URL" "$source")"; then return 0; fi
    maps_web_running || return 2
    return 1
}

# Puts map $1 back in service (empty = none) and says how it ended, to finish an error message.
maps_back() {
    maps_point "$1" || { echo "the previous map could not be put back: run it again"; return 0; }
    if [ -z "$1" ]; then
        compose --profile osrm rm -sf osrm > /dev/null 2>&1 < /dev/null || true
        echo "routes stay in straight lines"
    elif maps_serve --force-recreate >&2; then
        echo "the previous one ($1) is back in service"
    else
        echo "osrm did not start with the previous one ($1) either: routes go in straight lines until it does"
    fi
}

# api and worker with the .env as it is now: compose recreates them only if their settings changed.
maps_apply_env() {
    compose up -d --no-deps --wait --wait-timeout "$WAIT_S" api worker < /dev/null && wait_healthy
}

cmd_maps_prepare() {
    [ ! -f "$PENDING" ] || die "the install in $DIR has not finished: run install.sh again to resume it, then irisctl maps prepare"
    require_install
    local t url wait id previous source next before rc=0
    for t in curl md5sum awk df; do command -v "$t" > /dev/null || die "$t is required"; done
    lock
    url="$(env_get IRIS_OSRM_PBF_URL)"; url="${url:-$MAPS_URL_DEFAULT}"
    [[ "$url" =~ ^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?/[A-Za-z0-9._/-]+\.osm\.pbf$ ]] ||
        die "invalid IRIS_OSRM_PBF_URL in $ENV_FILE: '$url' (https://host/path/name.osm.pbf)"
    # api and worker do not start with a wrong one once IRIS_OSRM_URL is set. Go syntax, greater than 0.
    wait="$(env_get IRIS_OSRM_ESPERA)"; wait="${wait:-3s}"
    if ! [[ "$wait" =~ ^([0-9]{1,6}(\.[0-9]{1,6})?(ns|us|ms|s|m|h))+$ && "$wait" =~ [1-9] ]]; then
        die "invalid IRIS_OSRM_ESPERA in $ENV_FILE: '$wait' (a time greater than 0, e.g. 3s or 1500ms)"
    fi
    case "$(env_get IRIS_OSRM_URL)" in
        '' | "$MAPS_SERVICE_URL") ;;
        *) die "IRIS_OSRM_URL in $ENV_FILE points to another OSRM ($(env_get IRIS_OSRM_URL)). To use the one of this server, leave it empty and run it again" ;;
    esac
    for t in api web; do
        [ -n "$(compose ps -q --status running "$t" 2> /dev/null < /dev/null)" ] || die "Iris is not running ($t is stopped). Start it first: irisctl start"
    done
    maps_check_port
    maps_load_image
    trap maps_cleanup EXIT
    # Leftovers of an interrupted run (the container outlives irisctl if the session is cut).
    maps_cleanup
    # Created by compose (with its labels) the first time.
    docker volume inspect "$MAPS_VOLUME" > /dev/null 2>&1 || compose --profile osrm create osrm < /dev/null ||
        die "could not create the $MAPS_VOLUME volume"

    maps_load_state
    id="$(maps_field id)"
    previous="$(maps_field previous)"
    # The map to go back to is always one that answered.
    [ "$(maps_field verified)" != yes ] || previous="$id"
    source="$(maps_field url)"
    next="$(maps_field next)"
    if $FORCE || [ "$(maps_field next_url)" != "$url" ]; then next=""; fi
    maps_prune "$id" "$previous" "$next"
    if $FORCE || [ -z "$id$next" ]; then
        maps_build "$url" "$previous"
        id="$MAPS_NEW" source="$url"
        MAPS_NEW="" # finished (/data/next names it): from here on an exit must not delete it
    elif [ -n "$next" ]; then
        log "map $next was prepared but not verified: testing it (no new download)"
        id="$next" source="$url"
    else
        log "the map is already prepared ($id). To download a newer one: irisctl maps prepare --force"
        [ -z "$source" ] || [ "$source" = "$url" ] || warn "it comes from $source, not from IRIS_OSRM_PBF_URL ($url): use --force to change it"
    fi

    if [ "$id" = "$previous" ]; then
        maps_try "$source" || rc=$?
        [ "$rc" != 2 ] || die "could not start osrm, or the panel stopped (see above). The map is fine: fix it and run it again"
        [ "$rc" = 0 ] || die "OSRM does not answer. Look at: irisctl compose --profile osrm logs osrm. To prepare the map again: irisctl maps prepare --force"
    else
        log "starting OSRM with the new map"
        maps_point "$id" || die "could not switch to the new map. Run it again"
        maps_try "$source" --force-recreate || rc=$?
        if [ "$rc" = 2 ]; then
            die "could not start osrm, or the panel stopped (see above), so the new map was not tested. It is kept: fix the problem and run irisctl maps prepare again (no new download). Meanwhile, $(maps_back "$previous")"
        elif [ "$rc" != 0 ]; then
            compose --profile osrm logs --tail 20 osrm >&2 < /dev/null || true
            before="$(maps_back "$previous")"
            maps_sh 'rm -f /data/next' || true
            maps_prune "$previous"
            die "OSRM does not answer with the new map (log above), and it was discarded: $before"
        fi
        # shellcheck disable=SC2016
        maps_sh ': > "/data/maps/$1/verified" && rm -f /data/next' "$id" || die "could not mark the map as verified: run it again"
        maps_prune "$id"
    fi

    # Only now does Iris use it. If it does not become healthy, everything goes back as it was.
    before="$(compose ps -q api worker < /dev/null | sort)"
    MAPS_OLD_ON="$(env_get IRIS_OSRM)" MAPS_OLD_URL="$(env_get IRIS_OSRM_URL)"
    if [ "$MAPS_OLD_ON" != true ] || [ "$MAPS_OLD_URL" != "$MAPS_SERVICE_URL" ]; then
        MAPS_ENV_PENDING=true
        env_set IRIS_OSRM true
        env_set IRIS_OSRM_URL "$MAPS_SERVICE_URL"
    fi
    if ! maps_apply_env; then
        $MAPS_ENV_PENDING || die "the map is ready, but Iris is not healthy (street routing was already on). Look at: irisctl logs"
        warn "Iris did not become healthy with street routing on: turning it off again"
        compose logs --tail 20 api worker >&2 < /dev/null || true
        maps_env_restore
        [ "$MAPS_OLD_ON" = true ] || compose --profile osrm rm -sf osrm > /dev/null 2>&1 < /dev/null || true
        if maps_apply_env; then
            die "Iris did not become healthy with street routing on (log above). It was turned off again and Iris is healthy, with routes in straight lines. The map is kept: fix the problem and run irisctl maps prepare again"
        fi
        die "Iris did not become healthy with street routing on (log above). It was turned off again, but Iris is still NOT healthy. Look at: irisctl logs"
    fi
    MAPS_ENV_PENDING=false
    if [ "$before" = "$(compose ps -q api worker < /dev/null | sort)" ]; then
        log "api and worker already had street routing on: not restarted"
    else
        log "api and worker restarted with street routing on"
    fi
    log "test route: $MAPS_RESULT"
    log "done: technicians' routes follow real streets"
}

cmd_maps_status() {
    require_install
    local on url id source result
    on="$(env_get IRIS_OSRM)"; url="$(env_get IRIS_OSRM_URL)"
    if [ -n "$url" ]; then echo "Street routing: on ($url)"; else echo "Street routing: off (routes in straight lines). Turn it on with: irisctl maps prepare"; fi
    maps_load_image
    if ! docker volume inspect "$MAPS_VOLUME" > /dev/null 2>&1; then
        echo "Map: none (irisctl maps prepare)"
    elif ! docker image inspect "$MAPS_IMAGE" > /dev/null 2>&1; then
        echo "Map: unknown (the osrm image is not on this server yet)"
    else
        maps_load_state
        id="$(maps_field id)"
        source="$(maps_field url)"
        case "$id" in
            '') echo "Map: none (irisctl maps prepare)" ;;
            legacy) echo "Map: the one prepared in the lab (irisctl maps prepare --force downloads a newer one)" ;;
            *)
                echo "Map: $id (UTC), $(maps_field size) MB, from $source"
                [ "$(maps_field verified)" = yes ] || echo "     not verified yet: run irisctl maps prepare to finish"
                ;;
        esac
        [ -z "$(maps_field next)" ] || [ "$(maps_field next)" = "$id" ] || echo "     map $(maps_field next) is prepared but not verified: run irisctl maps prepare to use it"
    fi
    [ "$on" != true ] || echo "osrm service: $(compose ps -a --format '{{.Status}}' osrm < /dev/null | grep . || echo 'not created (irisctl start)')"
    if [ -n "$url" ]; then
        if result="$(maps_test 0 "$url" "${source:-}")"; then echo "Test route: $result"; else echo "Test route: NOT answering (irisctl compose --profile osrm logs osrm)"; fi
    fi
}

case "$CMD" in
    install) cmd_install ;;
    upgrade) cmd_upgrade ;;
    status) cmd_status ;;
    logs) require_install; compose logs -f --tail 200 "${COMPOSE_ARGS[@]}" ;;
    stop) require_install; compose stop < /dev/null; log "Iris stopped (data kept). Start again with: irisctl start" ;;
    start) require_install; lock; start_all || die "Iris did not become healthy. Look at: irisctl logs" ;;
    backup) require_install; lock; do_backup ;;
    create-admin)
        require_install
        [ -n "$ADMIN_EMAIL" ] || ADMIN_EMAIL="$(ask 'Administrator email')"
        [ -n "$ADMIN_NAME" ] || ADMIN_NAME="$(ask 'Administrator name' Administrator)"
        create_admin "$ADMIN_EMAIL" "$ADMIN_NAME"
        ;;
    maps) "cmd_maps_$MAPS_CMD" ;;
    compose) require_install; compose "${COMPOSE_ARGS[@]}" ;;
    version) require_install; env_get IRIS_VERSION; echo ;;
esac
}

main "$@"
