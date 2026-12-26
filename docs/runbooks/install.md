# Installing Iris in production

> This runbook and the installer are in English by PM decision (an exception to the repository's
> Spanish-messages rule). Variable names stay as the app reads them (`IRIS_*`).

The production install never builds anything on the server. Each GitHub Release carries:

| Asset | What it is |
| --- | --- |
| `install.sh` + `install.sh.sha256` | The installer, also the day-to-day manager (`irisctl`) |
| `iris-X.Y.Z.tar.gz` + `.sha256` | Install package: production `docker-compose.yml`, `env.example`, the installer and the backup scripts |

The images come from GHCR: `ghcr.io/hcdestroyer/iris-api`, `iris-worker` and `iris-web`, tag `X.Y.Z`,
pinned by digest in the packaged compose (so are Postgres, Redis, MinIO and OSRM). Postgres, Redis
and MinIO run next to them; there is no Mailpit. OSRM (street routing) is optional.

Sources: `infra/produccion/` (compose, env template, `install.sh`, `package.sh`) and
`.github/workflows/release.yml` (job `paquete`).

## 1. Requirements

- Ubuntu or Debian, 4 GB of RAM, 20 GB of free disk.
- Docker Engine and the Compose v2 plugin (2.24 or newer):
  <https://docs.docker.com/engine/install/ubuntu/>. The installer checks them; it does not install Docker.
  **Docker Engine 28 or newer is recommended:** before 28.0, a port published on `127.0.0.1` can be
  reached by other machines on the same network segment. The installer warns about older engines.
- `curl`, `tar`, `sha256sum` (always there on Ubuntu).
- `age` for encrypted backups. The installer installs it with `apt-get`; where the distribution has
  no package (Ubuntu 20.04), it downloads the official `age` v1.2.1 binary from its GitHub release,
  checks its pinned sha256 and keeps it in `/opt/iris/bin`. If that also fails, backups are plain
  `pg_dump` files readable only by root, with a loud warning: a lab migration or an upgrade never
  runs without a backup unless you pass `--skip-backup`.
- A reverse proxy with HTTPS for the public name (Apache/Virtualmin, nginx, Nginx Proxy Manager…).
- **One Iris per Docker host**: the compose project and its volumes are always named `iris`.

## 2. Install

```sh
curl -fsSLO https://github.com/HCDestroyer/iris/releases/latest/download/install.sh
curl -fsSLO https://github.com/HCDestroyer/iris/releases/latest/download/install.sh.sha256
sha256sum -c install.sh.sha256          # must print "install.sh: OK"
sudo bash install.sh
```

Optional, stronger check (needs the GitHub CLI): every release asset carries a build provenance
attestation, which proves it was built by this repository's release workflow:

```sh
gh attestation verify install.sh --repo HCDestroyer/iris \
    --signer-workflow HCDestroyer/iris/.github/workflows/release.yml --source-ref refs/heads/main
```

The installer does the same for the package it downloads (`iris-X.Y.Z.tar.gz`, also on
`irisctl upgrade`), with the same signer workflow and ref (packages are only built by `release.yml`
running from `main`): when `gh` is installed and logged in as root (`sudo gh auth login`), a package
whose attestation does not verify is refused, and `gh`'s own error is shown (a network, rate-limit
or login problem also stops it). Without `gh` it says so, checks the sha256 only and prints the
command to verify the package by hand from any machine that has `gh`.

`install`, `upgrade`, `start`, `backup` and `maps prepare` change the install, so they run as root and share one
lock per server (`/run/iris/install.lock`); `status`, `logs`, `stop` and `compose` only need Docker.

It asks for what it needs. The same answers can be passed as flags (`--yes` never asks):

```sh
sudo bash install.sh --yes \
    --url https://iris.example.com \
    --argos-origin https://argos.example.com \
    --web-port 3000 \
    --admin-email admin@example.com --admin-name "Admin"
```

| Flag | Variable | Notes |
| --- | --- | --- |
| `--url` | `IRIS_BASE_URL` | Public HTTPS address of the panel (the reverse proxy's). Required |
| `--argos-origin` | `IRIS_ARGOS_ORIGENES` | Origin(s) of ArgosISP allowed to connect, comma separated. Empty = connect later |
| `--horus-origin` | `IRIS_HORUS_ORIGENES` | Same for Horus |
| `--web-port` | `IRIS_WEB_PUERTO` | Panel port on 127.0.0.1: the reverse proxy target (3000) |
| `--api-port` | `IRIS_API_PUERTO` | API port on 127.0.0.1, for local checks (8080) |
| `--enlace` | `IRIS_WEB_ENLACE` and `IRIS_API_ENLACE` | IP where the panel and the API are published (default `127.0.0.1`); only for a reverse proxy on another machine, see "Reverse proxy on another machine" |
| `--enlace-web` | `IRIS_WEB_ENLACE` | Same, only the panel |
| `--enlace-api` | `IRIS_API_ENLACE` | Same, only the API |
| `--version` | `IRIS_VERSION` | Default: the latest release |
| `--dir` | `IRIS_DIR` | Default `/opt/iris` |
| `--with-osrm` | `IRIS_OSRM` | Also run OSRM. It has no data until `irisctl maps prepare`, which also turns it on by itself (section 5, "Street routing") |
| `--from-lab` | | Migrate a `make dev-app` install (section 6) |
| `--skip-backup` | | Lab migration without a backup first (not recommended) |

What it does, step by step:

1. Checks Docker, Compose v2 and that the ports it will publish are free (ports used by Iris's own
   containers do not count). It refuses an install folder owned by another user, and only one Iris
   runs per Docker host.
2. Downloads `iris-X.Y.Z.tar.gz` and its `.sha256` from the release, verifies the sum and unpacks it
   into `/opt/iris/releases/X.Y.Z` (`/opt/iris/current` points to it).
3. Writes `/opt/iris/.env` (mode 600) from the template with your answers. It generates
   `IRIS_CLAVE_CIFRADO`, the Postgres password and the MinIO secret **only if they are missing**,
   and an age key pair for backups in `/opt/iris/backup-keys/`. Until the install finishes, a marker
   (`/opt/iris/.install-pending`) makes a re-run resume it with the same steps.
4. Pulls the images, runs the migrations (`migrar`, before api and worker), starts everything and
   waits for `/api/v1/salud` on the API and through the panel.
5. Offers to create the first administrator and prints its password **once** (on the terminal).
6. Prints the reverse-proxy settings and how to check, then shows the private backup key once and
   offers to delete it from the server after you copy it.

Running it again is safe: it keeps every existing value and secret, fills in only what is missing,
applies the flags you pass and makes sure everything is up. Containers that did not change are not
restarted. After the first run the same script is `irisctl` (`/usr/local/bin/irisctl`).

**Back up `/opt/iris/.env` outside the server right away.** `IRIS_CLAVE_CIFRADO` encrypts MFA
secrets, connector tokens and mailbox passwords; without it they cannot be recovered
([key rotation](rotar-clave-cifrado.md)). Copy `/opt/iris/backup-keys/identity.txt` (the private
backup key) outside the server too, and then you may delete it from the server: backups only need
the public key (`recipients.txt`); the private one is only needed to restore.

## 3. Reverse proxy

Only the panel (`IRIS_WEB_PUERTO`) and the API (`IRIS_API_PUERTO`, for health checks) are published,
both on `127.0.0.1` (or on the IP of `IRIS_WEB_ENLACE` / `IRIS_API_ENLACE`, see "Reverse proxy on
another machine" below). Only the panel port goes behind the proxy: the panel serves `/api/*` itself.
Postgres, MinIO and OSRM are reachable only inside the compose network. To reach them from the host
(psql, the MinIO console through an SSH tunnel), set `IRIS_PUERTOS_ADMIN=true` in the `.env` and
`irisctl start`: they are then published on `127.0.0.1` at `IRIS_PG_PUERTO`, `IRIS_MINIO_PUERTO`,
`IRIS_MINIO_CONSOLA_PUERTO` and `IRIS_OSRM_PUERTO` (`docker-compose.admin-ports.yml`).

Apache / Virtualmin (Server Configuration → Edit Directives, in the `:443` VirtualHost; modules
`proxy`, `proxy_http` and `headers`):

```apache
ProxyPreserveHost On
ProxyPass        / http://127.0.0.1:3000/
ProxyPassReverse / http://127.0.0.1:3000/
RequestHeader set X-Forwarded-Proto "https"
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name iris.example.com;
    client_max_body_size 30m;          # photo uploads (25 MiB per attachment)
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

Nginx Proxy Manager: NPM usually runs in Docker or on another machine, and cannot reach a port bound
to the server's `127.0.0.1`. Point the NPM Proxy Host (SSL certificate, "Force SSL") to the
Apache/nginx of the Iris server, and let that one proxy to `127.0.0.1:<IRIS_WEB_PUERTO>` as above.
That is the chain on the PM's server: NPM → Apache (Virtualmin) → `127.0.0.1:53000`.

### Reverse proxy on another machine

By default the panel and the API are published on `127.0.0.1`, so a proxy on another machine (typically
Nginx Proxy Manager) cannot reach them. Do **not** edit `docker-compose.yml`: `irisctl upgrade` replaces
it in every version. Set the IP in the `.env`, which upgrades keep:

```sh
# /opt/iris/.env: this server's internal IP (or 0.0.0.0 for every interface)
IRIS_WEB_ENLACE=192.168.1.10
IRIS_API_ENLACE=192.168.1.10
```

```sh
sudo irisctl compose up -d api web      # recreates only these two with the new address
irisctl status                          # the ports show 192.168.1.10:3000 and :8080
```

At install time, `--enlace 192.168.1.10` sets both (`--enlace-web` and `--enlace-api` set one each; it
must be an IPv4 address or `0.0.0.0`, otherwise the installer refuses it). Nothing else is published:
Postgres, MinIO and Redis stay inside the compose network.

**Firewall.** Any IP other than `127.0.0.1` exposes those ports on that network. Allow ports 3000 and
8080 (`IRIS_WEB_PUERTO`, `IRIS_API_PUERTO`) only from the proxy's IP and drop the rest, for example
with `ufw allow from <proxy IP> to any port 3000 proto tcp` (same for 8080) and `ufw deny 3000/tcp`,
`ufw deny 8080/tcp`. Docker publishes ports ahead of ufw's own rules: put the restriction in the
`DOCKER-USER` chain (or in a firewall in front of the server) if ufw alone does not stop it.

**Public address.** `IRIS_BASE_URL` must be `https://<public domain>` exactly as users type it.
Otherwise the phone's WebSocket answers 403 `origen_no_permitido`.

**Nginx Proxy Manager.** Two pieces, both pointing at the server's internal IP:

1. Proxy Host for the public domain: scheme `http`, forward host the internal IP, port `3000` (the
   panel; it serves `/api/*` itself), SSL certificate and "Force SSL" on. Turn "Websockets Support" on.
2. In that host, a Custom location (tab "Custom locations") for the path
   `/api/v1/mensajeria/telefono/sip`: scheme `http`, same IP, port `8080` (the API). The phone's
   WebSocket goes **directly to the API**; the panel does not forward WebSockets. Turn "Websockets
   Support" on in the location too, and do **not** repeat `proxy_http_version`, `Upgrade` or
   `Connection` in its advanced box (NPM already writes them; duplicating them breaks the host).
   If the proxy sets a long read timeout, add `proxy_read_timeout 3600s;` there.

The live-update streams and the TURN ports are as described above.

Existing installs that edited the compose by hand: the next `irisctl upgrade` brings the new compose
with `127.0.0.1` and the proxy stops reaching Iris. Before upgrading, set `IRIS_WEB_ENLACE` and
`IRIS_API_ENLACE` in the `.env` (`upgrade` keeps them) and, after it, check `irisctl status`.

Live updates (Server-Sent Events): `/api/v1/mensajeria/conversaciones/eventos` (conversations inbox)
and `/api/v1/mensajeria/chat/eventos` (team chat) are long-lived streams (a heartbeat every 25 s, closed
by Iris after 30 min; the browser reconnects). Behind your own proxy (Nginx Proxy Manager, nginx,
Apache, Caddy) they need response buffering off and a long read timeout, or the panel shows
"Sin conexión" again and again. These snippets were not tested in CI:

```nginx
# nginx, or Nginx Proxy Manager → Proxy Host → Advanced (before the general location /)
location ~ ^/api/v1/mensajeria/(conversaciones|chat)/eventos$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

```apache
# Apache: before the general ProxyPass /
ProxyPassMatch "^/api/v1/mensajeria/(conversaciones|chat)/eventos$" "http://127.0.0.1:3000/api/v1/mensajeria/$1/eventos" flushpackets=on timeout=3600
```

```caddyfile
# Caddy: only the two event streams flush immediately; the rest keeps the default
@eventos path_regexp eventos ^/api/v1/mensajeria/(conversaciones|chat)/eventos$
reverse_proxy @eventos 127.0.0.1:3000 {
    flush_interval -1
}
reverse_proxy 127.0.0.1:3000
```

Iris phone (optional, `IRIS_TELEFONO=true`; [centralita-issabel](centralita-issabel.md) §9): its
WebSocket `/api/v1/mensajeria/telefono/sip` goes straight to the API port (the panel does not forward
WebSockets), before the general rule. These snippets were not tested in CI:

```nginx
location = /api/v1/mensajeria/telefono/sip {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 3600s;
}
```

```apache
# Apache (modules proxy_wstunnel and rewrite), before the general ProxyPass /
RewriteEngine On
RewriteCond %{HTTP:Upgrade} =websocket [NC]
RewriteRule ^/api/v1/mensajeria/telefono/sip$ ws://127.0.0.1:8080/api/v1/mensajeria/telefono/sip [P,L]
```

```caddyfile
# Caddy: before the general reverse_proxy
reverse_proxy /api/v1/mensajeria/telefono/sip 127.0.0.1:8080
```

Nginx Proxy Manager: turn on "Websockets Support" in the Proxy Host. The phone's TURN relay (service
`turn`, host network; UDP and TCP 3478, UDP 49160–49660, `IRIS_TURN_PUERTO*`) is not behind the proxy:
open those ports on the Iris server's firewall. Everything else about the phone is set in the panel
([centralita-issabel](centralita-issabel.md) §9.5–§9.6).

### Real client IP

The API trusts `X-Forwarded-For` only from `IRIS_PROXIES_CONFIABLES` (by default, the panel's fixed
IP, `IRIS_WEB_IP`). A reverse proxy on **this** server reaches the published ports through Docker's
gateway (`172.28.10.1`, the `.1` of `IRIS_RED_COMPOSE`), so without more configuration every user
arrives with that IP. Iris then cannot limit logins per IP: it stops counting that IP (otherwise 100
failed logins from anyone would lock everybody out), raises the per-account limit from 10 to 50
(`IRIS_LOGIN_MAX_FALLOS_CORREO_COMPARTIDA`) and **System health** shows «IP de los clientes» in
amber once several different users have signed in that way. `install.sh` warns about it too.

To see the real client IP, while the panel and API ports listen on `127.0.0.1` (the default), add
the gateway to both lists in `/opt/iris/.env`, keeping the panel's IP in the first one:

```sh
IRIS_PROXIES_CONFIABLES=172.28.10.10/32,172.28.10.1/32
IRIS_WEB_PROXIES_CONFIABLES=172.28.10.1/32
```

then `irisctl compose up -d api web`. Your proxy must set `X-Forwarded-For` (the nginx and Apache
examples above do). **Do not** do this if the ports are published on another IP (`--enlace`,
`IRIS_WEB_ENLACE` / `IRIS_API_ENLACE`): then anyone on that network also arrives through the gateway
and could forge their IP; trust only the `/32` of the proxy machine instead
([lab](lab.md), "IP del cliente").

Per-IP login limit: 100 failed logins from one client IP with any account lock that IP for 15 min
(`IRIS_LOGIN_MAX_FALLOS_IP`). An account that signed in successfully from that IP in the last 7 days
still gets in with its correct password, so technicians behind a mobile carrier's CGNAT (many people, one IPv4) are not locked
out by someone else's mistakes. Raise it if many users share one public IP.

Check:

```sh
curl -fsS http://127.0.0.1:8080/api/v1/salud        # {"estado":"ok","version":"X.Y.Z"}
curl -fsS http://127.0.0.1:3000/api/v1/salud        # the same, through the panel
curl -fsSI https://iris.example.com/entrar          # 200 through the reverse proxy
irisctl status
```

Then sign in (a new install asks administrators to set up MFA first), and connect Argos from its panel (the origin must be in
`IRIS_ARGOS_ORIGENES`; see [lab](lab.md), "Conectar con Argos o Horus").

If Argos runs on the same server and Iris reaches it through a private address, add that network to
`IRIS_ARGOS_REDES_PERMITIDAS` (otherwise the SSRF protection blocks it). If Iris reaches Argos
through its public HTTPS name, leave it empty.

### Database connections

Each process opens up to a fixed number of connections, whatever the number of CPU cores: worker 36,
`mensajeria` 28 and API 20. They open on demand, and the total (84) fits in the default
`max_connections` of Postgres (100). Nothing to configure.

- **To set it by hand:** `IRIS_DB_MAX_CONEXIONES=N` in the `.env`, then `irisctl compose up -d`. It is the
  limit of **each** of the three processes, so three times N must stay below 100. Under 36 the worker can
  get stuck waiting for a connection; each process logs a warning at startup if its limit is too low.
- **Do not add `pool_max_conns` to a URL that `psql` or `pg_dump` also use** (backups): they reject it.
- **Symptom of too few connections:** `context deadline exceeded` in `irisctl logs worker`, and events
  that arrive late or not at all.

### AI assistant network

Each company's admin writes the URL of its AI provider (Settings › AI assistant). Iris connects to it
from the `mensajeria` service, so the install decides where that URL may point:

| Variable | Use |
| --- | --- |
| `IRIS_ASISTENTE_REDES_PERMITIDAS` | Internal networks (CIDR or IP, comma separated) where a provider may live, e.g. the ISP's AI server LAN: `10.20.0.0/24`. **Empty = any private IP** (the previous behaviour, so existing installs keep working). With a list, a non-public IP (private, CGNAT, reserved) is only allowed inside it; public IPs (OpenAI, Anthropic, OpenRouter…) are always allowed. Set it: an empty list lets any company admin probe your LAN |
| `IRIS_RED_COMPOSE` | The compose subnet (default `172.28.10.0/24`). The compose file passes it to the API, the worker and `mensajeria`. The provider, the PBX (AMI and WSS) and the Iris AI server can **never** point there (Postgres, Redis, MinIO, the API), even if it is inside `IRIS_ASISTENTE_REDES_PERMITIDAS`. The per-IP limits of the public links (surveys, the call «Reject» button, the Wi-Fi link) never count an address of this subnet: with the host proxy outside `IRIS_PROXIES_CONFIABLES`, every client arrives with the gateway's address |
| `IRIS_ASISTENTE_PERMITIR_LOOPBACK` | `true` only if Ollama listens on the loopback of `mensajeria` itself, i.e. `mensajeria` runs outside Docker (development). In this install `127.0.0.1` inside the container is the container, not the server: for an Ollama on the same server use the server's LAN IP (below) (false) |

Loopback (without the flag above), link-local and cloud metadata are always blocked. The rule is checked
when the URL is saved and again on every connection, with the IP already resolved, so a name that
later resolves somewhere else (DNS rebinding) is cut before connecting. A URL outside the rule is a
422 `url_no_permitida`; a name that resolves outside it fails the test with "dirección no permitida".
The Iris AI server ([servidor-ia](servidor-ia.md)) and the PBX only use `IRIS_RED_COMPOSE` (never the
compose subnet); `IRIS_ASISTENTE_REDES_PERMITIDAS` is only for the companies' AI providers. A failed
"Test" or model list always answers after the same fixed time (12 s), so its latency does not reveal
open or closed ports.

**Ollama, Issabel or the Iris AI server on this same server:** in their URL or host (Settings › AI
assistant, Administration › Integrations › PBX, Iris AI server) write the server's **LAN IP**
(`hostname -I`, e.g. `192.168.10.5`), never the compose gateway (`172.28.10.1`, the `.1` of
`IRIS_RED_COMPOSE`). The gateway is inside the compose subnet, so it is always refused
(`url_no_permitida`, «dirección no permitida»). The service must listen on that LAN IP only: for
Ollama, `OLLAMA_HOST=192.168.10.5:11434`. Ollama, the Issabel AMI and its WSS have no login of their
own that protects them from the Internet, so never bind them to `0.0.0.0` on a server that also has a
public IP. If you must, restrict the port in the firewall (see «Firewall» above: a `DOCKER-USER` or ufw
rule that allows only the LAN and the compose subnet, e.g. `ufw deny 11434/tcp` for the rest).

For an Ollama used as a company's provider with `IRIS_ASISTENTE_REDES_PERMITIDAS` set, the server's IP
must also be inside the list (e.g. `192.168.10.5/32`). The list filters by IP, not by port: with that
`/32`, any company administrator can point the AI provider at any port of this server (SSH, the
reverse proxy, the API). Add it only when Ollama really runs on this server, and do not publish the
API on the LAN IP without the firewall rule.

## 4. Mail (real SMTP)

Production has no Mailpit. Support mailboxes are created in the panel (Support → Mailboxes): each one
stores its own IMAP and SMTP host, port, user and password (encrypted with `IRIS_CLAVE_CIFRADO`), and
TLS is always verified ([buzones](buzones.md)). Relevant variables in `/opt/iris/.env`:

| Variable | Use |
| --- | --- |
| `IRIS_CORREO_REDES_PERMITIDAS` | Empty when the mail server has a public IP. If it is on an internal network, its CIDR |
| `IRIS_CORREO_CA` | **Optional.** Only for a mail server with a private certificate: copy its CA (PEM) to `/opt/iris/certs/` and set `IRIS_CORREO_CA=/run/iris/certs/<file>.pem`. Empty = public CAs |
| `IRIS_CORREO_TIMEOUT` | Time limit per mail connection (30s) |
| `IRIS_SMTP_HOST`, `IRIS_SMTP_PORT`, `IRIS_SMTP_USUARIO`, `IRIS_SMTP_CONTRASENA`, `IRIS_SMTP_TLS`, `IRIS_SMTP_REMITENTE` | System mail (notices to Iris users, e.g. the AI assistant's monthly limit). **Configure it in the panel: Settings › System mail**, with "test before saving", globally or per company; it applies without a restart. These variables are only a fallback, used when there is no active setting in the panel (order: company → global → these variables → no mail). Leave them empty unless you need the fallback |

After editing the `.env`: `irisctl start`.

## 5. Day to day

```sh
irisctl status                 # installed and latest version, containers, health, last backup
irisctl logs [api|worker|web]  # follow the logs
irisctl backup                 # database backup now (/opt/iris/backups, encrypted with age)
irisctl upgrade                # backup → new package and images → migrations → health check
irisctl upgrade --version X.Y.Z
irisctl stop                   # stop everything (data is kept)
irisctl start                  # start again and wait until healthy
irisctl create-admin --email a@b.c --name "Name"
irisctl maps prepare           # street routing: get the streets and turn it on (--force updates them)
irisctl maps status            # street routing: on or off, map in service, test route
irisctl compose ps             # any docker compose command on the install
```

`irisctl upgrade` checks the new compose file, pulls the new images and takes a backup before
changing anything. It refuses to go to an older version (migrations only move forward) and does
nothing if the backup fails (unless `--skip-backup`). If the new version does not become healthy, it prints
how to go back: restore the backup it just took ([respaldos](respaldos.md)), point `IRIS_VERSION`
and `/opt/iris/current` to the previous version and `irisctl start`.

Daily backup (host cron, UTC):

```cron
17 3 * * * /usr/local/bin/irisctl backup >>/var/log/iris-backup.log 2>&1
```

Backups cover the database. Attachments live in the `iris_minio` volume: copy it (or replicate the
bucket) separately. Copy `/opt/iris/backups` to another machine.

### Street routing (OSRM)

Technicians' routes follow real streets only when OSRM runs with a prepared map; without it they are
proposed in straight lines and say so. One command does everything, with Iris running:

```sh
sudo irisctl maps prepare            # first time, or to finish an interrupted run
sudo irisctl maps prepare --force    # download newer streets (e.g. every few months)
irisctl maps status
```

`maps prepare`, step by step:

1. Checks free RAM and disk and says what it found. It asks for about 2 GB of free RAM and 3 GB of
   disk (in the install folder and in Docker's); more for an extract over 250 MB. These are estimates
   with some room: `sudo IRIS_MAPS_RAM_MB=1500 irisctl maps prepare` (or `IRIS_MAPS_DISK_MB`) replaces them.
   It also checks `IRIS_OSRM_ESPERA` and, with `IRIS_PUERTOS_ADMIN=true`, that the port of osrm is free.
2. Downloads the extract `IRIS_OSRM_PBF_URL` of the `.env` (Guatemala, from Geofabrik; it must be
   `https://….osm.pbf`) and checks it against `<url>.md5`. Without a valid md5 it stops.
   The download can never fill the disk (at most a tenth of the free space, or what `IRIS_MAPS_DISK_MB`
   allows leaving 1 GB free) and must finish within 30 minutes.
3. Prepares it in a new folder of the `iris_osrm` volume, with a memory limit so it cannot starve the
   rest of the server. The map in service keeps answering.
4. Switches osrm to the new map and asks it for a route (Guatemala City to Antigua). If it does not
   answer, the map is discarded and the previous one goes back into service; if there was none, street
   routing stays off. If the problem is not the map (osrm cannot start, the panel stopped), the map is
   kept and the next `maps prepare` tests it without downloading again.
5. Sets `IRIS_OSRM=true` and `IRIS_OSRM_URL=http://osrm:5000` in the `.env`, and recreates api and worker
   only if their settings changed (a few seconds without API the first time; none in an update).
   If Iris does not become healthy with it, the `.env` goes back as it was and Iris starts again without it.

It can be run again at any time: after an interruption it cleans up its own leftovers and goes on, and
if everything is ready it only checks it. It holds the server lock while it works, so do not schedule it
at the time of the daily backup (`irisctl backup` would refuse to run). Only the map in service is kept.
A map made with `infra/osrm/preparar.sh` in a lab (`/data/iris.osrm*` in the volume) is used as is and
is never deleted.

If `IRIS_OSRM_URL` points to an OSRM on another server, the command stops without changing it. To turn
street routing off: `IRIS_OSRM=false` and `IRIS_OSRM_URL=` in the `.env`, then `irisctl start`.

| Message | What to do |
| --- | --- |
| `not enough free RAM` / `free disk` | Free some or add more; nothing changed |
| `the md5 of the download does not match` | Geofabrik was probably publishing a new file: run it again in a few minutes |
| `OSRM was killed while preparing the map` | Out of memory: free some RAM or use a smaller extract |
| `is bigger than the … MB that the free disk allows` | Free some disk, or use a smaller extract |
| `port … is already in use` | Another program uses it: change `IRIS_OSRM_PUERTO` in the `.env` |
| `the new map was not tested. It is kept` | Fix what the message above says and run `sudo irisctl maps prepare` again |
| `Iris did not become healthy with street routing on` | It was turned off again: look at the log it printed, fix it and run it again |
| `OSRM has no data` (logs of osrm) | `sudo irisctl maps prepare`; osrm waits for it and does not restart |

## 6. Migrating a `make dev-app` lab install

A lab install keeps its data: the production compose uses the same project (`iris`), service and
volume names (`iris_pgdata`, `iris_minio`), so the containers are recreated with the GHCR images on
top of the same volumes.

On the PM's server the lab is a git checkout in `/opt/iris` (tag v0.2.0) with the containers
`iris-api-1`, `iris-web-1`, `iris-worker-1`, `iris-postgres-1`, `iris-redis-1`, `iris-minio-1` and
`iris-mailpit-1`. Steps:

1. Keep a copy of the lab `.env` outside the server (it has `IRIS_CLAVE_CIFRADO`).
2. Run the installer exactly as in section 2 (`sudo bash install.sh`, from any folder other than
   `/opt/iris`, e.g. your home). It detects the lab and:
   - moves the checkout `/opt/iris` to `/opt/iris-lab` (after asking), before creating anything, and
     installs in `/opt/iris`;
   - checks, before writing anything, that the release is not older than the lab database schema
     (with the lab's own postgres container). If it is, it stops and tells you to pass a newer
     `--version`;
   - builds the new `/opt/iris/.env` from the lab `.env`: encryption key, database and MinIO
     credentials, public address, Argos/Horus origins and networks, ports, Docker subnet and every
     other `IRIS_*` value the lab set. It drops what only made sense in the lab: Mailpit
     (`IRIS_SMTP_*`, `IRIS_CORREO_CA`, its ports), `localhost` URLs, build settings. Lab backup keys
     are copied into `/opt/iris/backup-keys`;
   - replaces the lab MinIO secret when it is the public default or has characters other than
     letters and digits (e.g. one made with `openssl rand -base64`): the production compose passes it
     in a URL. Attachments stay readable: MinIO takes its root credentials from the environment;
   - starts the lab database under the production compose and checks the schema again;
   - takes a backup of the lab database into `/opt/iris/backups` (encrypted with age, or the plain
     fallback above). If the backup fails, it stops before any migration;
   - starts the production containers on the same volumes (migrations run first) and removes Mailpit;
   - once healthy, replaces the public lab database password `iris` with a generated one (stored as a
     SCRAM verifier, never sent in clear; `--keep-db-password` skips it). The new password is saved
     in the `.env` first, so an interruption at any point is finished by the next run.
3. Apache keeps pointing to `127.0.0.1:53000` (and the API stays on `58080`): nothing to change in
   Virtualmin or NPM. Postgres (`55432`) and MinIO (`59000/59001`) are no longer published on the
   host; see "Reverse proxy" for `IRIS_PUERTOS_ADMIN` if you used them.
4. Check: `irisctl status`, sign in with the existing users, open an order with photos.
5. Mailboxes created against Mailpit in the lab now fail: edit them in the panel to use the real
   SMTP/IMAP server.
6. Do not run `make dev-app` in `/opt/iris-lab` again (it would take the containers back with the old
   passwords). When everything works for a few days, delete `/opt/iris-lab` and the old images
   (`docker image rm iris/api:dev iris/worker:dev iris/web:dev`).

If anything stops half way (a busy port, no network, a failed backup), fix it and run
`sudo bash install.sh` again: it resumes the migration, including the backup and the password
changes. While nothing has been migrated yet, the resumed run may use another `--version`. Until the
install finishes, `irisctl status`, `logs`, `stop`, `compose` and `backup` work (with a warning);
`start`, `upgrade` and `create-admin` wait for it. Non-interactive: `sudo bash install.sh --yes`. If the lab `.env` is somewhere else:
`--from-lab /path/to/.env`.

### Discard an unfinished install

`/opt/iris/.install-pending` says how far it got: `lab prepared …` means no migration has run;
`lab migrating …` means the migrations may have run (then use "Back to the lab" below).

With `prepared`, the lab database is untouched and the lab `.env` (in `/opt/iris-lab`) is still
valid as is:

```sh
docker compose --env-file /opt/iris/.env -f /opt/iris/current/docker-compose.yml down   # keeps volumes
sudo mv /opt/iris /opt/iris-discarded && sudo mv /opt/iris-lab /opt/iris
cd /opt/iris && make dev-app
```

MinIO takes its credentials from the `.env` of whoever starts it, so the lab's own secret works
again. Delete `/opt/iris-discarded` once the lab is back (it holds a backup and secrets).

### Back to the lab

Once `migrar` has run, the database schema belongs to the installed release. Going back means
restoring the backup taken in step 2, not just starting the lab again:

```sh
docker compose --env-file /opt/iris/.env -f /opt/iris/current/docker-compose.yml down   # keeps volumes
sudo mv /opt/iris /opt/iris-failed && sudo mv /opt/iris-lab /opt/iris
cd /opt/iris
docker compose -f infra/docker-compose.yml --env-file .env up -d --wait postgres
docker compose -f infra/docker-compose.yml --env-file .env exec -T postgres \
    sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
# encrypted backup (.dump.age):
age -d -i /opt/iris-failed/backup-keys/identity.txt /opt/iris-failed/backups/<file>.dump.age |
    docker compose -f infra/docker-compose.yml --env-file .env exec -T postgres \
    sh -c 'pg_restore --no-owner --exit-on-error --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
# plain fallback backup (.dump): the same pg_restore, reading the file instead of age's output
```

If the installer had already replaced the lab defaults, put the values from
`/opt/iris-failed/.env` into `/opt/iris/.env` before starting the lab: `IRIS_PG_CONTRASENA` (the
database role keeps the new password) and `IRIS_S3_SECRET_KEY`. Then `make dev-app`.
