# Deploying Smartcards

One Docker image holds the server, the API, MCP and the web client. It listens on port 4020 and is configured with
environment variables only.

## Try it

```bash
docker run -p 127.0.0.1:4020:4020 -v smartcards:/data -e SMARTCARDS_ADMIN=you@example.com <image>
```

Open http://localhost:4020. The log shows a one-time password for that e-mail address. With another port on the left,
also set `SMARTCARDS_PUBLIC_URL=http://localhost:<port>`.

## For other people: HTTPS

Set `SMARTCARDS_PUBLIC_URL=https://board.example.com` and put something in front that handles HTTPS: a reverse proxy, a
load balancer or an ingress. The server refuses a plain `http` address on any host but localhost, because sign-in cookies
would travel unencrypted. The proxy must:

- pass WebSockets (`/api/canvases/*/live`) and streams, with an idle timeout of an hour or so;
- keep the original `Host` header;
- be named in `SMARTCARDS_TRUSTED_PROXIES`, so the sign-in limit counts people rather than the proxy.

## Settings

| Variable | What it does |
|---|---|
| `SMARTCARDS_PUBLIC_URL` | The address people use. Default in the image: `http://localhost:4020` |
| `SMARTCARDS_STORAGE` | Where boards are kept, see below. Default in the image: `file:/data` |
| `SMARTCARDS_ADMIN` | E-mail of the first admin; needed on the first start |
| `SMARTCARDS_ADMIN_PASSWORD` | Their password (10 to 200 characters). Left out, the log shows a one-time one |
| `SMARTCARDS_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET` | Single sign-on beside passwords: set all three. Redirect URL: `<public URL>/auth/callback`. Tested against a fake provider only so far, not a real Microsoft Entra tenant |
| `SMARTCARDS_TRUSTED_PROXIES` | Addresses or ranges of your proxies, comma-separated |
| `SMARTCARDS_CARD_TYPES` | Directory with custom card types: mount it and name it here. It runs as trusted code |
| `SMARTCARDS_GITHUB_API_URL` | GitHub Enterprise's API address, for the issue tracker. Default: github.com |
| `SMARTCARDS_LINEAR_API_URL` | Another address for the Linear API |
| `SMARTCARDS_PASSWORD_CONCURRENCY` | How many password checks run at once |
| `SMARTCARDS_LISTEN_HOST`, `_LISTEN_PORT` | Where the server listens inside the container: `0.0.0.0` and `4020` |
| `NODE_EXTRA_CA_CERTS` | A mounted PEM file with your own certificate authority |

**GitHub and Linear** are connected per board, by a board admin, under Board settings → Tracker. Their access tokens are
entered there and kept in the storage, not in the environment.

**Agents** connect to `<public URL>/mcp` with a personal token from the account menu.

## Storage

| `SMARTCARDS_STORAGE` | Notes |
|---|---|
| `file:/data` | Files on the `/data` volume |
| `sqlite:/data/boards.db` | One SQLite file on the volume |
| `postgres://user:password@host:5432/db` | Add `?sslmode=require` to encrypt, or `?sslmode=verify-full` to also check the certificate |
| `supabase://user:password@host:5432/postgres` | The Session pooler URI from the dashboard with its scheme changed. Port 6543 is refused |

URL-encode special characters in a password. Use a direct or session-mode connection, not a transaction pooler.

The container runs as user 1000, which must be able to write to `/data`. A named volume handles that by itself; for a
host directory, run `chown 1000:1000 <dir>`.

## One server per storage

Run exactly one container per storage. A second one is refused, so:

- **Upgrades** stop the old container before starting the new one. Browsers reconnect by themselves.
- **After a crash** with `file:` or `sqlite:`, the new container waits up to 15 seconds before it takes over the data.
- **With Postgres**, the server exits when it loses the database, and needs something that restarts it
  (`--restart unless-stopped`; Kubernetes and ECS already do).
- Don't put `file:` or `sqlite:` storage on a network file system.

`GET /healthz` answers 200 once the server is ready, without an account and under any host name.

## Moving, exporting and backing up

Stop the server first, then run a script from the same image on the same volume:

```bash
docker run --rm -v smartcards:/data -e TO='postgres://…' <image> \
  sh -c 'bun scripts/migrate-storage.ts --from file:/data --to "$TO"'
docker run --rm -v smartcards:/data <image> bun scripts/audit-export.ts --storage file:/data > audit.jsonl
```

Back up the `/data` volume with the server stopped, or use your database's own backups.

## Upgrading from Super Adaptive

The app was called Super Adaptive before. Coming from that version:

- **Variables:** rename every `SUPER_ADAPTIVE_*` variable to `SMARTCARDS_*`. The server refuses to start while an old one is set.
- **Postgres and Supabase:** the schema `super_adaptive` is renamed to `smartcards` at the first start. Stop the old
  server first. An older version can't read the store after that. If you granted roles or wrote queries on the old schema name, update them.
- **Files and SQLite:** nothing to do; keep the same volume or path.
- **Agents:** existing entries named `super-adaptive` keep working. The token screen now sets up `smartcards`; remove
  the old entry if you run it again.
- **Issue trackers:** issues marked by the old version are still recognised.

## Terraform examples

Under [`deploy/terraform`](../deploy/terraform). Copy one, rename `terraform.tfvars.example` to `terraform.tfvars` and fill it in.

| Example | What it makes | Checked |
|---|---|---|
| `docker-host` | The app, Caddy (automatic HTTPS) and Postgres on one Docker machine | Applied on a local Docker engine with `hostname = "localhost"` |
| `kubernetes` | One pod, a service and an ingress; a volume for `file:` or `sqlite:` | Applied on a local k3s cluster with SQLite |
| `aws-ecs` | Fargate, a load balancer, RDS for PostgreSQL and Secrets Manager. Costs money | `terraform validate` only, never applied |

Each accepts any storage URL, `oidc`, and a `settings` map for the other variables. On AWS use Postgres or Supabase: a
Fargate task has no lasting disk. `docker-host` also takes `card_types_dir`; elsewhere, build an image `FROM` this one that
copies your card types in.

Pass secrets as `TF_VAR_…` environment variables rather than writing them to a file. **Terraform keeps them readable in its
state**, so store the state somewhere encrypted and private.

While the image is private, give each example `registry_auth`: a GitHub user name and a token with `read:packages`.

## Publishing a version

Pushing a tag such as `v0.1.0` builds the image for Intel and ARM and publishes `ghcr.io/super-adaptive/smartcards:0.1.0`
(`.github/workflows/image.yml`). The image carries the license and those of the packages in it.
