# Developing Smartcards

```bash
bun install
bun run dev                                   # API on :4020 + web app on http://localhost:5173; an empty local store is seeded
                                              # with the Meridian Freight organisation: sign in as admin@example.test, password meridian-2027!,
                                              # or with one click under "Quick sign-in (development)" on the sign-in page
bun run seed --data ./data --board demo       # (optional) the single demo board (with the server stopped)
bun run test && bun run e2e                   # unit + browser tests (e2e includes the 1,000-card check)
                                              # `test` also runs the SQLite and Postgres backend suites (*.buntest.ts) under bun test
bun run build && bun run start                # serve the built app from http://127.0.0.1:4020
```

The demo board ("Payments outage recovery") has 8 lanes, each opened by goals (some with a target), Must do and
Nice-to-have zones, mostly done work with a few blocked, in-progress and needs-decision cards, relations of every type,
cards written by people, by agents on someone's request and by agents on their own initiative, and one finished
check-in. `bun run seed --data ./data --board load --cards 1000` builds a 1,000-card board over 10 lanes instead.
Seeding goes through the store like every other write, so the change log is real; it refuses a board id that exists.
One process writes a data directory at a time: the server and the seed script take a lock (`<data>/.lock`, holding
the process id), so seeding a directory a running server has open is refused. Stop the server, seed, start it again.
A lock left behind by a crashed process is taken over automatically.

Storage is chosen with a URL: `--storage <url>`, else the `SMARTCARDS_STORAGE` environment variable, else
`--data <dir>` (same as `file:<dir>`), else `file:./data`. `file:<dir>` keeps boards as files in a directory;
`sqlite:<file>` keeps them all in one SQLite file (runs under bun), e.g. `bun run start --storage sqlite:./data/boards.db`.
While a server runs, SQLite also keeps `-wal` and `-shm` sidecar files next to the database; copy or back up the
file only with the server stopped (a clean stop folds everything into the `.db` file).
`postgres://user:password@host:5432/database` keeps them in Postgres (tables in the schema `smartcards`, never `public`; add
`?sslmode=require` for TLS). The server holds a session advisory lock on one database connection for as long as it runs, so a
second server on the same schema is refused (a server that was just killed may need a few seconds before its session
ends and the lock frees). If that connection drops the server exits non-zero, because another process may have taken
over, and it does not restart itself: with Postgres or Supabase, run it under something that restarts it (systemd,
Docker `restart: always`, a Kubernetes deployment). At startup an unreachable database is waited for with a growing
pause (1 s up to 30 s, each attempt logged without the URL); a refused lock, a wrong password or bad data is not
retried. Use a direct or session-mode connection, not a transaction pooler.
`supabase://user:password@host:5432/postgres` is the same with the server's certificate always verified against Supabase's
root, which is pinned in the code. Copy the **Session pooler** URI from Connect in the Supabase dashboard and change its
scheme. Port 6543, the transaction pooler, is refused. Pass this URL through `SMARTCARDS_STORAGE`, not `--storage`:
`bun run` prints its arguments, password included.
`TEST_POSTGRES_URL=postgres://… bun run test` also runs the Postgres tests (skipped with a warning otherwise). Against
Supabase, add `?sslmode=verify-full` to that URL and set `TEST_POSTGRES_TLS=supabase`.
`E2E_STORAGE="sqlite:$(mktemp -d)/e2e.db" bun run e2e` runs the browser tests on another backend. Error messages show only the
URL's scheme, never the rest, so a password in a URL cannot reach the logs. The `access` project always uses its own
`file:` storage, so `E2E_STORAGE` does not test login and roles on that backend.

`e2e` is split into Playwright projects: the default one, `access` (login, on its own server and fake provider) and `recovery`
(`e2e/shared-text-recovery.spec.ts`, which stops and restarts its own server to prove text survives it). The performance tests
(`e2e/performance*.spec.ts`) are the `performance` project: they measure the production client, which the main e2e API
serves from `bun run build` (made before the server starts), never React's development build. The 20-browser test needs a
quiet machine: it takes 3 to 4 minutes, uses a lot of memory (up to about 16 GB)
and can time out under heavy load, in which case run it again on its own.

For a local Postgres to test against (the seed refuses a board that exists, so drop the schema before each e2e run):

```bash
docker run -d --name sa-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:54329:5432 postgres:17
export E2E_STORAGE=postgres://postgres:test@localhost:54329/postgres
psql "$E2E_STORAGE" -c 'drop schema if exists smartcards cascade'
bun run e2e                                   # or: bunx playwright test e2e/performance.spec.ts
```

The server listens on `--host` (default `127.0.0.1`) and `--port` (default 4020). `--public-url https://board.example.com`
says where people reach it (no path); its host and origin are accepted next to the loopback ones, and it is the base of the
MCP URL. A host other than `127.0.0.1`, `localhost` or `::1` is refused unless `--public-url` is an https URL, so a board is never
exposed to the network over plain http. Sign-in is always on (`--auth` is gone and fails). OIDC is optional: it turns on when
`SMARTCARDS_OIDC_ISSUER` (single-tenant only: the `common`,
`organizations` and `consumers` authorities are refused), `SMARTCARDS_OIDC_CLIENT_ID` and
`SMARTCARDS_OIDC_CLIENT_SECRET` are all set (some but not all is refused). `--admin <email>` or `SMARTCARDS_ADMIN` names the first admin; with
`SMARTCARDS_ADMIN_PASSWORD` that account gets that password, otherwise a one-time password is printed once.
See "Login and roles" below.

**Warning:** the first admin is matched against the login's `email` or `preferred_username` claim, and a username can't be
checked for verification. Use an issuer where people can't choose their own username, as on a single-tenant Entra ID:
otherwise anyone who picks that name before an admin exists becomes admin.

To move to another backend, copy the boards (change logs and snapshots included) with the server stopped:
`bun run migrate-storage --from file:./data --to sqlite:./data/boards.db`. Both storages are locked while it runs. Each
board is copied atomically; a board id the target already holds stops the copy before anything is written, and
`--skip-existing` leaves such boards alone and copies the rest (also how to resume after a failure).

Every card has a History tab in its editor (⌘-click a card): who changed what and when, across boards, clones and a story-map
release. An organisation admin can export the whole audit trail as JSON lines (one per log entry, `{"log":"board"|"canvas"|"org", …}`):
`bun run audit-export --since 2026-11-01 --until 2026-12-01 --out audit.ndjson` with the server stopped (add `--canvas <id>`,
`--board <id>`, `--data <dir>` or `--storage <url>`), or `GET /api/audit?since=…&until=…&canvas=…&board=…` on a running server
with a session or personal token (anyone else gets 403). A date is midnight UTC; a date-time without an offset is read as UTC.
