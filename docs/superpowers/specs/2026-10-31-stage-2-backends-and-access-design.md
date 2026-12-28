# Stage 2: swappable storage backends and access control

Extends `2026-10-28-smartcards-design.md`. That document stays the source of truth for board behaviour; this one
covers how board data is stored and who may do what.

Marked **(call)** = decided by the designer, not by the owner. Check these while reading.

## 1. Intent

Stage 1 runs on one laptop, stores plain files and trusts every caller. The owner wants a hosted board used by
themselves (admin), their team (read-write) and stakeholders (read-only), mainly to create cards and update status, with
agents working alongside them. They also want storage to be configurable, so a deployment can choose a backend.

**Deployment is not part of this stage.** It is taken up after stage 3, and the host is undecided (Fly.io, Vercel or
another). This stage keeps the app ready to deploy.

## 2. Goals, non-goals, anti-goals

**Goals**
- Storage backends selectable by configuration, delivered in this order: **files (current), SQLite, Postgres, Supabase**.
- Login through OIDC, with Entra ID as the provider the owner needs.
- Three roles (admin, editor, viewer), assigned inside the app.
- Personal tokens for agents, so MCP and REST writes are tied to a real person and limited by that person's role.

**Non-goals (this project)**
- Anything specific to one host: Dockerfile, Helm or Kustomize, CI.
- A scheduled backup inside the server. The platform may already cover
  it. Reopen it with the deployment.
- More than one server process, simultaneous-editing features, presence and Supabase Realtime. Those are stage 3.
- Roles managed in Entra. Keep this possible later, but don't build it.
- Entra sign-in for agents. Pasted personal tokens were accepted for non-prod; revisit before any production use.

**Anti-goals**
- Any change to the local stage 1 experience: `bun run dev` with no configuration must keep working exactly as today, with
  no login.
- A slower board. The 1,000-card budget in `e2e/performance.spec.ts` still has to pass on every backend tested through it.
- Hosted mode that can be left open by accident (see sections 4.1 and 4.2).

## 3. Storage

### 3.1 The seam

`BoardStore` keeps what it does today: boards in memory, one write queue per board, validation through `applyCommand`,
subscribers for live updates, restore checks. Only persistence moves behind a new interface, **`StorageBackend`**.

Roughly (exact shape left to the builder):

- `open()` takes the single-writer lock and returns every board with its full change log.
- `createBoard(board)`
- `commit(boardId, change, board, snapshot?)` durably records one change. Once this returns, the change is committed. If
  it throws, nothing is committed and memory stays unchanged, as today.
- `readSnapshot(boardId, checkInId)`
- `close()` releases the lock.

**(call) Memory stays the read path, with one writer per deployment.** `get`, `list`, `changes` and `subscribe` stay
synchronous, so `app.ts` and `mcp.ts` barely change. The only API that becomes async is `snapshot`, because it reads from
the backend. The alternative, querying the database per request, means an async store everywhere for a benefit that only
arrives with several replicas, and the owner chose one replica. Stage 3 revisits this.

### 3.2 Backends

All backends keep the existing model: an append-only change log (source of truth), the materialised board, and snapshots.

**(call) Tables store JSON documents and aren't normalised into cards and lanes.** The domain logic works on whole boards
in memory, so the database only needs durability, and this keeps the backends small. The tables are:
- `boards(id, version, state)`
- `changes(board_id, seq, entry)`, with primary key `(board_id, seq)`
- `snapshots(board_id, check_in_id, state)`

| Backend | Commit | Single-writer lock | Driver **(call)** |
|---|---|---|---|
| **files** | Log line, then `board.json`, then the snapshot. All crash repair stays inside this backend. | `.lock` pid file (`lock.ts`) | `node:fs`, unchanged |
| **SQLite** | One transaction | `.lock` pid file next to the database file; WAL mode | `bun:sqlite` |
| **Postgres** | One transaction | Session advisory lock on a dedicated connection | `Bun.sql`; switch to the `postgres` package if the contract tests expose a problem |
| **Supabase** | Same as Postgres | Same, so it must use a direct or session-mode connection: transaction pooling breaks session locks | Reuses the Postgres backend |

Supabase is plain Postgres here, plus its connection requirements (TLS, connection mode). It doesn't use Supabase Auth,
Row Level Security or Realtime. Access control stays in this server, so all backends behave alike.

**Verified TLS (owner's project, Bun 1.3.5).** `supabase://` always verifies the server, because the connection carries the
database password across the internet. Bun verifies only when the URL says `sslmode=verify-full`, and then needs the CA:
`tls: true` and `tls: { ca, rejectUnauthorized: true }` both accepted an unrelated CA. No system trust store holds Supabase's
root, so it is pinned in `supabase-ca.ts` and any `sslmode` in the URL is replaced. The pinned fingerprint matches the
certificate from the Supabase dashboard. It expires on 2031-04-26; replace it if Supabase rotates its root sooner.

**Connection mode (verified).** The session pooler (port 5432 on `*.pooler.supabase.com`) holds the lock correctly: a second
client is refused, and the lock frees within a second of the holder closing. Port 6543, the transaction pooler, is refused at
startup. The direct host is IPv6-only on the free plan, so it was not reachable from the test machine and is unverified. The
pooler replaces `application_name` with its own, so nothing may identify a session by that name.

**(call)** Database backends use a dedicated schema, `smartcards`, and never `public`. Supabase can expose `public` tables
through its Data API, which would include sessions and token hashes when Row Level Security is off. Confirmed on the real
project with the tables in place: the publishable key gets 404 by default and `PGRST106` (schema not exposed) with
`Accept-Profile: smartcards`, and no rows either way.

**Database outages (Postgres, Supabase): keep it simple (owner's decision).** If the lock connection drops, another process may have
taken over and memory can't be trusted, so the server exits non-zero. It doesn't restart itself: that needs a supervisor
(systemd, Docker, Kubernetes). Startup itself waits for the database, retrying with backoff until it is reachable and
logging each attempt. The board is unavailable for the length
of the outage, including a brief Supabase maintenance restart.

A write that fails while the lock connection is still up returns an error and leaves memory unchanged. Riding out outages
by serving reads from memory and retaking the lock is a possible later improvement. It's left out because it needs reconnect
logic and takeover detection, and a mistake there could let a stale server overwrite newer data.

### 3.3 Selecting a backend

A storage URL, from `--storage` or the `SMARTCARDS_STORAGE` environment variable (use the variable for anything with a
password in it). Unknown schemes refuse to start.

| Value | Backend |
|---|---|
| `file:./data`, or nothing | files. `--data ./data` keeps working as today. |
| `sqlite:./data/board.db` | SQLite |
| `postgres://…` | Postgres |
| `supabase://…`, otherwise as `postgres://…` | Supabase: Postgres with TLS verified against Supabase's pinned root |

`bun run seed` accepts the same setting.

Schema changes use small numbered migrations, run at startup while holding the lock.

### 3.4 Moving data between backends

**(call)** `bun run migrate-storage --from <url> --to <url>` copies boards, logs and snapshots exactly, keeping `seq` and
timestamps, and refuses a target that already holds a board with the same id. It takes both locks, so the server must be
stopped. Without it, each new backend would strand the existing boards. It's cheap, because it only uses the interface.

**(call)** It also copies accounts: users, roles, token hashes and role history, so a backend move keeps people's access and
their tokens working. Sessions are dropped, so everyone signs in again.

### 3.5 Testing

One **contract test suite** runs against every backend: everything in `store.test.ts` that isn't about file layout, plus
commit atomicity, snapshots never being overwritten, a second process being refused, and reopening with the same state.
File-specific crash repair tests stay with the file backend. Postgres tests run against a real Postgres (Docker, or a
`TEST_POSTGRES_URL`) and are skipped with a visible message when none is available. The full e2e suite keeps running on
the files backend, with one smoke run per other backend.

**(call)** `bun:sqlite` and `Bun.sql` only load under Bun, while `vitest run` appears to start under Node. Run the suite with
`bun --bun vitest run` and keep Vitest. If that proves unreliable, run only the contract suite with `bun test`, and don't
change the drivers.

## 4. Access

### 4.1 Modes

**`--auth none`** (default) is stage 1 behaviour: no login, and the actor comes from the request.

**`--auth oidc`** turns on everything below.

**Refuse to start** if the server binds to anything other than loopback with `--auth none`. This needs a new `--host` flag
(today the host is hardcoded to `127.0.0.1`), and a `--public-url` for OIDC redirects and the board URLs that MCP tools
return (today those are built from `127.0.0.1`).

### 4.2 Login

OIDC authorization code flow with PKCE, configured by issuer URL, client id and client secret (environment only). Entra ID
is the provider that has to work; nothing else is Entra-specific.

**(call)** Only single-tenant issuers are supported. `--auth oidc` refuses to start with Entra's shared `common`,
`organizations` or `consumers` issuers, because everyone who signs in can read every board, so those would open the boards
to outside accounts.

**(call)** A user's id is derived deterministically from issuer plus subject, never from email, because emails change. It
ends up in board logs permanently and survives a backend move.

Browsers get an `HttpOnly`, `Secure`, `SameSite=Lax` session cookie backed by a session record in storage, so restarts
don't log people out. **(call)** Sessions last 30 days and are refreshed on use. Every API route, the SSE stream and the
client require a session or token; only the login and OIDC callback routes and static assets are public. Unauthenticated
browser navigation goes to login, and API calls get 401.

**(call)** CSRF protection is the `SameSite=Lax` cookie plus requiring `application/json` on every write, which all
current writes already send.

### 4.3 Roles

Server-wide, not per board.

| Action | viewer | editor | admin |
|---|---|---|---|
| Read boards, filter, watch live | yes | yes | yes |
| Create or change cards, relations, notes; run check-ins | no | yes | yes |
| Change board settings | no | yes | yes |
| Create boards | no | no | yes |
| Manage users and roles | no | no | yes |

**(call)** Board settings are open to editors, because the team runs its own boards. **(call)** Only admins create boards.

Anyone who can sign in starts as a **viewer**. The first admin comes from a deployment setting, `SMARTCARDS_ADMIN`,
matched against the login's email or `preferred_username` claim at sign-in. **(call)** It applies only while no admin exists,
so it can't promote a demoted admin again. Separately, the app refuses to demote or disable the last admin.

The client hides what the role can't do, the viewer's meeting gestures included (⌥-click, ⌃-click, N, ⌘Z do nothing). The
server enforces it regardless. A role change takes effect on the next request; **(call)** open sessions see it after a
refresh.

An **admin screen** lists users and sets roles.

**(call) Removing access.** An admin can disable a user and can revoke any token. Disabling ends that person's sessions and
tokens and blocks new sign-ins, and sign-in can't re-enable them. Their tokens are revoked, not paused, so one that leaked
before the disabling doesn't work again when they are enabled; the records stay for the list. A disabled user's or revoked token's open live-update
streams are closed too, so the server has to track which streams belong to whom. History keeps their name.

### 4.4 Actors and the people roster

Actors now come from the login, never from the request body.

- A browser write is `{ kind: 'person', personId }` for the signed-in user. The client's "who am I" picker disappears in
  this mode.
- **(call)** An editor or admin is added to a board's roster the first time they open it, through the normal logged
  command, so they can be assigned as owner. Viewers aren't added. The person id is the user's stable id, so it's the same
  across boards.
- **Undo** keeps working as a normal write, subject to the same role check.
- **(call)** A signed-in user's name comes from their login. A change to `people`, also inside a batch, gets a 403 if it
  changes the name or initials of a `u-…` entry (one's own included) or adds a `u-…` entry other than one's own as the
  login gives it. Removing an entry stays allowed, since they rejoin on their next open, so undoing such a removal is
  refused too. Entries without that prefix behave as before, and `--auth none` is unchanged.
- **(call)** Under login an agent may not pass for a person. An `agent_id` or REST `agentId`, an agent entry in a
  `config.update` (also inside a batch) and a new agent named as a card's owner get a 403 if its id or name starts with `u-`
  or matches a roster person's id or name, ignoring case. An existing agent entry that stays as it is may stay.

**(call)** Switching an existing board from `--auth none` to `--auth oidc` is allowed, but there's no step linking old roster
entries to logins. The owner chose to start the hosted version empty, so a moved board would simply show a person's old entry
beside their new login.

### 4.5 Personal tokens for agents

An editor or admin creates tokens in the app and pastes them into their tool (Claude Desktop, Claude Code, Microsoft
Copilot, pi.dev) as an `Authorization: Bearer` header on `/mcp`, or on REST calls. Viewers may create tokens too, for
reading.

Connecting an agent (added 2026-11-15): under a new token, **Connect an agent** gives a ready-to-paste setup per client,
with the MCP URL and the token filled in (`src/client/settings/agentSetup.ts`, `ConnectAgent.tsx`). Claude Code gets one
shell line that removes an older `smartcards` entry at local and user scope (a local one would win) and adds it at
user scope, then `claude mcp get smartcards` to check. Claude Desktop gets a `claude_desktop_config.json` entry through
`npx mcp-remote`, because its custom connectors are called from Anthropic's cloud and can't reach a board on the user's
computer. Other clients get the URL and header and the common `mcpServers` JSON shape. The token is in the setup because it
is shown only once anyway; nothing new is stored. The Claude Code line was run against a live server (connected, rerun,
and a wrong token giving 401 `sign in required`); the Claude Desktop entry was not run here. The README's "Let agents use
the board" has the same steps and a troubleshooting table.

- A token carries its owner's current role, not a copy: demoting a person demotes their agents immediately.
- The agent still sends `agent_id` and `initiative`, so the log keeps its meaning.
- The server ignores any `on_behalf_of` sent by the agent and uses the token's owner. For `initiative: 'self'`, the actor
  shape names no person, so **(call)** every change entry gains an optional `principal` field holding the user id behind the
  request. This needs no replay changes. `--auth none` leaves it out.
- **(call)** On REST, a token's body may name an agent the same way: `agentId` and `initiative` are kept and `onBehalfOf` is
  always the owner. A missing or person-kind actor means the owner in person.
- **(call)** Tokens are random 256-bit values, stored as SHA-256 hashes, and shown once. They have a name and a last-used
  time, can be revoked, and don't expire.
- **To verify in the plan:** that each of the four clients can send a custom header to a remote MCP server. If one can't,
  report it; don't weaken the auth to fit it.

### 4.6 Storing accounts

`StorageBackend` gains account persistence (users, sessions, token hashes, role change history) on every backend. Files
use `<dataDir>/_accounts/`, which can't collide with a board because board ids can't start with `_`. **(call)** Role changes
keep a small history of who changed what and when; this isn't the board change log, because it isn't board data.

## 5. Delivery order

Each step ships on its own branch through `/ship-it`, and leaves `main` working:

1. **Seam:** `StorageBackend`, files moved behind it, contract tests. No behaviour change.
2. **SQLite**, plus the storage URL setting and `migrate-storage`.
3. **Postgres.**
4. **Supabase.**
5. **Access:** `--host`, `--public-url`, OIDC login, roles, admin screen, actors from login, tokens.

**(call)** Backends come first, in the owner's order, so account persistence in step 5 is written once against all four.

## 6. Left to the builder

The exact `StorageBackend` shape, the OIDC library, session cookie details within section 4.2, migration tooling, how tests
provide a fake OIDC provider, and how the admin screen and token screen look (follow the existing board settings UI).

## 7. Done means

- Each backend passes the contract suite, and the 1,000-card e2e budget holds on files and on one database backend.
- A board moved with `migrate-storage` between two backends loads identically.
- With `--auth oidc`, against a fake provider in tests and a real Entra tenant once, a viewer can't write through the UI,
  REST or MCP. An editor can. An admin can change roles. A revoked token or disabled user loses access immediately, including
  open live-update streams.
- The change log shows real people, and agents tied to them, for every write.
- `bun run dev` with no configuration behaves exactly as it does today.

**Real environments.** The owner provides a free Supabase project for step 4, with the connection string passed through the
environment and never committed. An Entra tenant for the real login check isn't arranged yet. Until there is one, step 5 can ship verified against the fake provider, with the real Entra
login recorded as an open check rather than reported as done.
