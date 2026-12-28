# Stage 2: Swappable Storage and Access Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Choose the storage backend by configuration (files, SQLite, Postgres, Supabase), and add OIDC login, roles and personal agent tokens.

**Architecture:** `BoardStore` keeps boards in memory, the write queues and validation. Persistence moves behind a `StorageBackend` interface with one writer per deployment. Access is an optional layer in `app.ts` and `mcp.ts` that derives the actor from a session or token; with `--auth none` the server behaves as it does today.

**Tech Stack:** Bun 1.3, TypeScript, Hono, `bun:sqlite`, `Bun.sql`, `openid-client`, React, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-31-stage-2-backends-and-access-design.md` (read it first; it holds the reasons).

## Global Constraints

- `bun run dev` with no configuration behaves exactly as it does today, with no login.
- Nothing specific to one host: no Dockerfile, charts, CI or artifact packaging.
- Database tables live in schema `smartcards`, never `public`.
- Secrets (database URLs with passwords, OIDC client secret, Supabase connection string) come from the environment and are never committed or logged.
- Meeting interactions never need a dialog. All UI text, docs and comments are in English. Times are 24-hour.
- Each phase is one feature branch in its own worktree, landing through the project `/ship-it`. `main` works after every phase.
- Commits: `emoji type(scope): subject` with a body explaining why; no Co-Authored-By trailers.

## Review Focus

Each line has its test in the task named.

1. A viewer's gesture or ⌘Z in a meeting: nothing happens and no error toast appears, and the server refuses the same request regardless (Tasks 11, 13).
2. A REST body or MCP call naming someone else as actor in `--auth oidc`: the claimed person is ignored and the log shows the real one (Tasks 11, 12).
3. The database connection dropping during a commit: the caller gets an error, memory doesn't advance, and the server exits rather than carrying on with an unknown outcome (Task 6).
4. The server behind a proxy on a public hostname: the existing Host and Origin guard accepts `--public-url` and still refuses other hosts (Task 8).
5. `migrate-storage` failing part way: the failure names what was copied, no board is half-copied, and re-running after fixing the cause works for the boards not yet copied (Task 5).

---

## Phase 1: Storage seam (branch `feat/storage-seam`)

### Task 1: Move file persistence behind `StorageBackend`

**Files:**
- Create: `src/server/storage/backend.ts`, `src/server/storage/file.ts`
- Modify: `src/server/store.ts`, `src/server/main.ts`, `src/server/app.ts:111-113`, `src/server/mcp.ts`, `scripts/seed-demo.ts`, `src/server/*.test.ts` callers of `BoardStore.open`
- `src/server/lock.ts` stays where it is; only `file.ts` calls it from here on

**Interfaces:**
- Produces, in `src/server/storage/backend.ts`:

```ts
export interface LoadedBoard { board: Board; changes: ChangeEntry[] }
export interface SnapshotWrite { checkInId: Id; board: Board }
export interface StorageBackend {
  /** Takes the single-writer lock and loads every board. Throws when another process holds the lock. */
  open(): Promise<LoadedBoard[]>;
  createBoard(board: Board): Promise<void>;
  /** The commit point: resolved means committed, rejected means not committed. */
  commit(boardId: Id, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void>;
  readSnapshot(boardId: Id, checkInId: Id): Promise<Board | null>;
  close(): Promise<void>;
}
```

- Produces: `new FileBackend(dataDir: string)` and `BoardStore.open(backend: StorageBackend, opts?: StoreOptions)`.
- Changes: `BoardStore.snapshot()` returns `Promise<Board>`. `get`, `list`, `changes`, `subscribe` stay synchronous.

- [x] **Step 1: Move the code, keeping `store.test.ts` green**

Into `file.ts`: `appendToLog`, `writeAtomic`, `writeSnapshot`, `loadBoard`, `replay`, `restoreSnapshots`, `exists`, the `broken` flag, the lock, and the directory scan with `BOARD_ID`. In `commit`, keep today's order and meaning: the log line is the commit point, and a failed `board.json` or snapshot write is only logged with `console.error`. `validateBoard` and replay on load stay with the file backend. `BOARD_ID`, `CHECK_IN_ID` checks, `checkRestore`, `usedCheckInIds` and listeners stay in `store.ts`. `create` still registers the board before the write, so concurrent creates conflict.

- [x] **Step 2: Update callers**

`BoardStore.open(new FileBackend(dir))` in `main.ts`, `seed-demo.ts` and tests. Await `store.snapshot` in `app.ts`.

- [x] **Step 3: Run the whole suite**

Run: `bun run test && bun run typecheck && bun run lint`
Expected: all pass with no test assertions changed; only `open` calls differ.

- [x] **Step 4: Commit** as `♻️ refactor(store): move file persistence behind a storage interface`.

### Task 2: Backend contract suite

**Files:**
- Create: `src/server/storage/contract.ts`, `src/server/storage/file.test.ts`
- Modify: `src/server/store.test.ts`

**Interfaces:**
- Produces: `describeBackendContract(name: string, makeBackend: () => Promise<{ backend: () => StorageBackend; cleanup: () => Promise<void> }>)`. `backend()` returns a new instance over the same storage, to simulate a reopen or a second process.

- [x] **Step 1: Write the contract tests**

Through `BoardStore` over the given backend, assert:
- `reopen returns the same board, changes and versions`
- `a failed commit leaves memory and the log unchanged` (inject by wrapping the backend so `commit` rejects once)
- `a second open while the first is open rejects`, then succeeds after `close()`
- `a snapshot is readable after reopen, and unknown ids give not_found`
- `a snapshot is never overwritten`: call `commit` twice with the same `checkInId` and different boards; `readSnapshot` returns the first
- `createBoard for an existing id is refused`
- `changes survive unicode text and 1,000 cards round trip`

Move every test from `store.test.ts` that isn't about file layout or fault injection into the contract. File layout and fs-fault tests move to `file.test.ts`, with the `vi.mock('node:fs/promises')` block.

- [x] **Step 2: Run against the file backend**

Run: `bun run test src/server/storage src/server/store.test.ts`
Expected: PASS. The total count of `test(` calls is at least the original 34.

- [x] **Step 3: Commit** as `✅ test(storage): run one contract suite against any backend`.

**Phase close-out:** `/ship-it`. e2e runs because `src/**` changed.

## Phase 2: SQLite (branch `feat/storage-sqlite`)

### Task 3: `SqliteBackend`

**Files:**
- Create: `src/server/storage/sqlite.ts`, `src/server/storage/sqlite.test.ts`, `src/server/storage/schema.ts`
- Modify: `package.json` (`test` script), `README.md`

**Interfaces:**
- Consumes: `StorageBackend`, `describeBackendContract`.
- Produces: `new SqliteBackend(file: string)`. `schema.ts` exports `MIGRATIONS: { id: number; sql: (schemaPrefix: string) => string }[]`, shared with Postgres. Tables per spec 3.2: `boards(id, version, state)`, `changes(board_id, seq, entry)` with primary key `(board_id, seq)`, `snapshots(board_id, check_in_id, state)` with primary key `(board_id, check_in_id)`, `schema_migrations(id, applied_at)`.

- [x] **Step 1: Switch the runner**

Set `"test": "bun --bun vitest run"`. Run `bun run test`.
Expected: same result as before, including `vi.mock` of `node:fs/promises` in `file.test.ts` and the client tests. If this breaks and can't be fixed in the test setup, fall back as the spec says: keep `vitest run`, name the Bun-only suites `*.buntest.ts`, which Vitest's `*.test.*` pattern already ignores, and set `"test"` to `vitest run` followed by `bun test` with each of those files as an explicit `./` path. Record the outcome in the commit body.

- [x] **Step 2: Write `sqlite.test.ts`**

`describeBackendContract('sqlite', …)` over a temp file, plus `opens in WAL mode` (`PRAGMA journal_mode` is `wal`) and `a process holding the .lock file refuses open`.

- [x] **Step 3: Run to verify failure**, then implement

Run: `bun run test src/server/storage/sqlite.test.ts`
Expected: FAIL, module not found. Implement: lock with `acquireDataDirLock(dirname(file))`; run pending migrations at open; `commit` is one transaction that inserts the change, updates `boards`, and inserts the snapshot with `ON CONFLICT DO NOTHING`. No replay at load: the transaction keeps state and log in step. Still run `validateBoard` on load and throw naming the board.

- [x] **Step 4: Verify and commit** as `✨ feat(storage): add a SQLite backend`.

Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.

### Task 4: Storage URL setting

**Files:**
- Create: `src/server/storage/open.ts`, `src/server/storage/open.test.ts`
- Modify: `src/server/main.ts`, `scripts/seed-demo.ts`, `playwright.config.ts`, `README.md`, `CLAUDE.md`

**Interfaces:**
- Produces: `backendFromUrl(url: string): StorageBackend` and `storageUrl(args: { storage?: string; data?: string; env: Record<string, string | undefined> }): string`. Precedence: `--storage`, then `SMARTCARDS_STORAGE`, then `--data` as `file:<data>`, then `file:./data`.

- [x] **Step 1: Write the tests**

`file:./x` gives `FileBackend`; `sqlite:./x.db` gives `SqliteBackend`; nothing gives `file:./data`; `--data ./y` gives `file:./y`; `mysql://x` throws `unknown storage "mysql:" (use file:, sqlite:, postgres:// or supabase://)`, with the rest of the URL left out of the message so a password can't leak.

- [x] **Step 2: Implement, verify failure first**

Run: `bun run test src/server/storage/open.test.ts`. Expected: FAIL, then PASS after implementing.

- [x] **Step 3: Wire in**

`main.ts` and `seed-demo.ts` use it. In `playwright.config.ts`, an `E2E_STORAGE` value is passed as `--storage` to both the seed and server commands, defaulting to today's temp data dir.

- [x] **Step 4: Smoke test SQLite**

Run: `E2E_STORAGE="sqlite:$(mktemp -d)/e2e.db" bunx playwright test e2e/performance.spec.ts`
Expected: PASS within the existing budget.
Result (2026-11-01): passed, pan p95 about 17 ms at every zoom against the 50 ms budget. This meets the design's "one database backend" criterion.

- [x] **Step 5: Commit** as `✨ feat(storage): choose the backend with a storage URL`.

### Task 5: `migrate-storage`

**Files:**
- Create: `scripts/migrate-storage.ts`, `src/server/storage/migrate.ts`, `src/server/storage/migrate.test.ts`
- Modify: `src/server/storage/backend.ts` and all backends, `package.json`, `README.md`

**Interfaces:**
- Adds to `StorageBackend`: `listSnapshots(boardId: Id): Promise<SnapshotWrite[]>` and `importBoard(data: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void>`, which is atomic per board and refuses an existing id.
- Produces: `migrateStorage(from: StorageBackend, to: StorageBackend, opts?: { skipExisting?: boolean }): Promise<{ copied: Id[]; skipped: Id[] }>`, throwing `MigrationError` with `copied` and `failed` set.

- [x] **Step 1: Write the tests**

- `file to sqlite to file gives identical boards, changes and snapshots` (deep equal, with `seq` and `at` kept)
- `refuses when the target holds any board with a source id, before copying anything`, naming the ids
- `a failure part way reports what was copied and leaves no partial board`, and its message suggests `--skip-existing`
- `re-running with skipExisting copies only the rest`, and lists the others as skipped
- `both locks are taken`: a source with a running store refuses

`importBoard` on the file backend writes into a temp directory and renames it into place.

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/storage/migrate.test.ts`. Expected: FAIL, then PASS.

- [x] **Step 3: Add the script**

`bun run migrate-storage --from <url> --to <url> [--skip-existing]`. Prints copied ids, never full URLs.

- [x] **Step 4: Commit** as `✨ feat(storage): copy boards between backends`.

**Phase close-out:** `/ship-it`.

## Phase 3: Postgres (branch `feat/storage-postgres`)

### Task 6: `PostgresBackend`

**Files:**
- Create: `src/server/storage/postgres.ts`, `src/server/storage/postgres.test.ts`, `src/server/storage/retry.ts`, `src/server/storage/retry.test.ts`
- Modify: `src/server/storage/open.ts`, `src/server/main.ts`, `README.md`

**Interfaces:**
- Produces: `new PostgresBackend(opts: { url: string; schema?: string; tls?: boolean; onLockLost?: () => void; heartbeatMs?: number })`. Defaults: schema `smartcards`, `onLockLost` logs and calls `process.exit(1)`, `heartbeatMs` 5000.
- Produces: `openWithRetry<T>(open: () => Promise<T>, opts?: { isRetryable: (e: unknown) => boolean; sleep?: (ms: number) => Promise<void> }): Promise<T>`, with backoff 1s doubling to a 30s ceiling, logging each attempt without the URL.

- [x] **Step 1: Start a test database**

Run: `docker run -d --name sa-pg -e POSTGRES_PASSWORD=test -p 54329:5432 postgres:17`, then `export TEST_POSTGRES_URL=postgres://postgres:test@localhost:54329/postgres`.
Expected: `psql "$TEST_POSTGRES_URL" -c 'select 1'` succeeds.

- [x] **Step 2: Write the tests**

`postgres.test.ts`, skipped with `console.warn('TEST_POSTGRES_URL not set: skipping Postgres backend tests')` when unset. Each run uses a random schema, dropped in cleanup.
- `describeBackendContract('postgres', …)`
- `a second backend on the same schema is refused while the lock is held`
- `tables exist only in the configured schema`: nothing appears in `public`
- `terminating the lock connection calls onLockLost`: run `pg_terminate_backend` from a second connection, wait up to 2 × `heartbeatMs`
- `a commit that fails because the connection died rejects, and the store's memory doesn't advance`

`retry.test.ts`: retries retryable errors with 1, 2, 4, …, 30, 30 seconds (injected `sleep`); rethrows immediately on a non-retryable error such as a refused lock.

- [x] **Step 3: Implement after seeing failure**

Run: `bun run test src/server/storage/postgres.test.ts src/server/storage/retry.test.ts`
Expected: FAIL, then PASS. Use `Bun.sql`. Hold the lock on a reserved connection with `pg_try_advisory_lock` on a key hashed from the schema name, and run the heartbeat on that same connection. `commit` runs one transaction, with the snapshot insert using `ON CONFLICT DO NOTHING`. Migrations run while holding the lock. If the contract tests expose a `Bun.sql` problem, switch to the `postgres` package and say why in the commit body. Register `postgres://` in `backendFromUrl`, and wrap opening in `openWithRetry` in `main.ts` for connection errors only.

- [x] **Step 4: Smoke test and budget**

Run: `psql "$TEST_POSTGRES_URL" -c 'drop schema if exists smartcards cascade' && E2E_STORAGE="$TEST_POSTGRES_URL" bunx playwright test e2e/performance.spec.ts`
Expected: PASS within the existing budget. The drop gives the seed a clean database on re-runs.
Result (2026-11-01, local `postgres:17`): passed, with the test now covering scroll, ⇧-scroll, drag pan and a ⌘-wheel zoom sweep. Worst p95 is the zoom sweep at 33 ms against the 50 ms budget; the others are about 17 ms.

- [x] **Step 5: Commit** as `✨ feat(storage): add a Postgres backend`.

**Phase close-out:** `/ship-it`, with `TEST_POSTGRES_URL` set so these tests run.

## Phase 4: Supabase (branch `feat/storage-supabase`)

Needs from the owner: a free Supabase project's connection string as `TEST_SUPABASE_URL`, and its project URL and anon key as `SUPABASE_PROJECT_URL` and `SUPABASE_ANON_KEY`. Never commit them. Ask for them at the start of this phase.

### Task 7: `supabase://`

**As built (2026-11-01):** differs from the steps below in three ways. `supabase://` uses `sslmode=verify-full` with a pinned CA rather than `tls: true`, which verifies nothing in Bun (see the design, section 3.2). The tests are in the `*.buntest.ts` files. The suite runs with `?sslmode=verify-full` and `TEST_POSTGRES_TLS=supabase`, through the session pooler.

**Files:**
- Modify: `src/server/storage/open.ts`, `src/server/storage/open.test.ts`, `src/server/storage/postgres.test.ts`, `README.md`

**Interfaces:**
- Consumes: `PostgresBackend` with `tls: true`.

- [x] **Step 1: Write the tests**

- `supabase://u:p@host:5432/db` gives a `PostgresBackend` with TLS required
- `port 6543 is refused`, with a message saying that transaction pooling breaks the single-writer lock and to use the direct or session-mode connection

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/storage/open.test.ts`. Expected: FAIL, then PASS.

- [x] **Step 3: Run the contract suite against the real project**

Run: `TEST_POSTGRES_URL="$TEST_SUPABASE_URL" TEST_POSTGRES_TLS=1 bun run test src/server/storage/postgres.test.ts`, with `postgres.test.ts` passing `tls: true` when `TEST_POSTGRES_TLS` is set.
Expected: PASS, including the lock tests. If a connection mode behaves differently from the plan, stop and report it. If Postgres-level access from this network needs the session pooler rather than the direct host, document which one worked.

- [x] **Step 4: Confirm the schema isn't exposed**

Run: `curl -s -o /dev/null -w '%{http_code}\n' -H "apikey: $SUPABASE_ANON_KEY" "$SUPABASE_PROJECT_URL/rest/v1/boards"`, and the same with header `Accept-Profile: smartcards`.
Expected: neither returns 200 with rows. If either does, stop and report it.

- [x] **Step 5: Run the board against it once and migrate a board into it**

`bun run migrate-storage --from file:<temp seeded dir> --to "$TEST_SUPABASE_URL"`, then start the server on it and check the board loads. Clean up the test schema after.

- [x] **Step 6: Commit** as `✨ feat(storage): support Supabase as a Postgres backend`.

**Phase close-out:** `/ship-it`.

## Phase 5: Access (branch `feat/access`)

### Task 8: Host, public URL and auth mode

**Files:**
- Create: `src/server/config.ts`, `src/server/config.test.ts`
- Modify: `src/server/main.ts`, `src/server/app.ts:40-50`, `README.md`

**Interfaces:**
- Produces: `parseConfig(argv: string[], env: Record<string, string | undefined>): ServerConfig`, with `ServerConfig = { host: string; port: number; publicUrl: string; auth: 'none' | 'oidc'; oidc?: OidcConfig; admin?: string; storage: string }`. `OidcConfig = { issuer: string; clientId: string; clientSecret: string }`, from `SMARTCARDS_OIDC_ISSUER`, `SMARTCARDS_OIDC_CLIENT_ID`, `SMARTCARDS_OIDC_CLIENT_SECRET`.
- Changes: `AppOptions` gains `publicUrl?: string`. Its host is added to the allowed hosts and its origin to the allowed origins.

- [x] **Step 1: Write the tests**

`config.test.ts`:
- defaults give host `127.0.0.1`, port `4020`, auth `none`, and `publicUrl` `http://127.0.0.1:4020`
- `--host 0.0.0.0` with auth `none` throws, naming `--auth oidc`
- `--auth oidc` without the issuer, client id or secret throws, naming the missing variable and no secret values
- issuers ending in `/common/v2.0`, `/organizations/v2.0` or `/consumers/v2.0` throw, saying single-tenant only

`app.test.ts`:
- with `publicUrl: 'https://board.example.com'`, a request with that Host and Origin is accepted, and `Host: evil.example.com` still gets 403

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/config.test.ts src/server/app.test.ts`. Expected: FAIL, then PASS. `main.ts` passes `host` to `Bun.serve` and `publicUrl` to `createMcpHandler({ baseUrl })`.

- [x] **Step 3: Commit** as `✨ feat(server): add host, public URL and auth mode settings`.

### Task 9: Account persistence

**Files:**
- Create: `src/shared/accounts.ts`, `src/server/storage/accounts-contract.ts`
- Modify: `src/server/storage/backend.ts`, `file.ts`, `sqlite.ts`, `postgres.ts`, `schema.ts`, `migrate.ts`, and their tests

**Interfaces:**
- Produces, in `src/shared/accounts.ts`:

```ts
export type Role = 'viewer' | 'editor' | 'admin';
export interface User { id: Id; issuer: string; subject: string; email: string | null; name: string; role: Role; disabled: boolean; createdAt: string; lastLoginAt: string }
export interface TokenRecord { id: Id; userId: Id; name: string; hash: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export interface SessionRecord { hash: string; userId: Id; expiresAt: string }
export interface RoleChange { at: string; by: Id; userId: Id; change: string }
export function userIdFor(issuer: string, subject: string): Id; // 'u-' + first 32 hex chars of sha256(`${issuer}\n${subject}`)
```

- Adds to `StorageBackend`: `accounts: AccountStorage`, with `getUser`, `findUserBySubject`, `listUsers`, `putUser`, `countAdmins`, `putSession`, `getSession`, `deleteSession`, `deleteSessionsFor(userId)`, `putToken`, `getTokenByHash`, `listTokens(userId)`, `addRoleChange`, `listRoleChanges`, and `exportAll()`, `importAll()`.

- [x] **Step 1: Write the accounts contract**

Run in each backend's test file: round trips for each record type; `getTokenByHash` finds only the matching hash; `deleteSessionsFor` removes only that user's sessions; accounts survive a reopen; `userIdFor` is stable for fixed input and differs across issuers.

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/storage`. Expected: FAIL, then PASS. Files live in `<dataDir>/_accounts/` as one JSON file per kind, written with `writeAtomic` and a queue. Database backends add a numbered migration. The file backend's board scan already skips `_accounts` because of `BOARD_ID`; add a test.

- [x] **Step 3: Extend `migrate-storage`**

Test: users, roles, token hashes and role history are copied and sessions aren't. Run: `bun run test src/server/storage/migrate.test.ts`. Expected: PASS.

- [x] **Step 4: Commit** as `✨ feat(storage): store accounts in every backend`.

### Task 10: OIDC login and sessions

**Files:**
- Create: `src/server/auth/oidc.ts`, `src/server/auth/sessions.ts`, `src/server/auth/fake-provider.ts` (test helper), `src/server/auth/oidc.test.ts`
- Modify: `src/server/app.ts`, `src/server/main.ts`, `package.json`

**Interfaces:**
- Consumes: `OidcConfig`, `AccountStorage`, `userIdFor`.
- Produces: `createAuth(opts: { config: ServerConfig; accounts: AccountStorage; now?: () => string }): Auth`. `Auth` has `routes` (a Hono app mounted at `/auth`: `GET /login`, `GET /callback`, `POST /logout`) and `authenticate(req: Request): Promise<Principal | null>`, with `Principal = { user: User; via: 'session' | 'token'; tokenId?: Id }`.

- [x] **Step 1: Write the tests**

Using `fake-provider.ts`, a small in-process OIDC issuer signing ID tokens with `jose`:
- `login redirects with PKCE, state and nonce; the callback creates a viewer and sets a cookie` with `HttpOnly`, `SameSite=Lax`, and `Secure` when `publicUrl` is https
- `a wrong state or nonce is refused and creates nothing`
- `the same subject signing in again keeps the same user id and role`
- `the admin setting promotes only while no admin exists`: the setting's user becomes admin on first login; after a second admin exists and they're demoted, signing in leaves them demoted
- `a disabled user is refused at callback with a plain message`
- `a session lasts 30 days, refreshes on use, and an expired one gives null`
- `sessions are stored hashed`: the raw cookie value isn't found in storage
- `logout deletes the session`

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/auth/oidc.test.ts`. Expected: FAIL, then PASS. Use `openid-client`. Session ids are 256-bit random, stored as SHA-256. Refresh `expiresAt` at most once an hour to avoid a write per request. Don't log tokens, codes or cookies.

- [x] **Step 3: Commit** as `✨ feat(auth): add OIDC login and sessions`.

### Task 11: Roles and actors over REST

**Files:**
- Create: `src/shared/permissions.ts`, `src/shared/permissions.test.ts`, `src/server/auth/roster.ts`, `src/server/auth/connections.ts`, `src/server/auth/access.test.ts`
- Modify: `src/server/app.ts`, `src/server/store.ts`, `src/shared/types.ts`, `src/server/app.test.ts`

**Interfaces:**
- Produces: `can(role: Role, action: 'read' | 'write' | 'createBoard' | 'manageUsers'): boolean`, with the table from spec 4.3.
- Changes: `ChangeEntry` gains `principal?: Id`. `BoardStore.apply(boardId, command, actor, opts?: { principal?: Id })`. Without it the entry has no such key, so `--auth none` logs stay byte-identical.
- Produces: `ensureOnRoster(store, boardId, user): Promise<void>`, adding the user through a `config.update` of `people`, acting as themselves, with retry on conflict.
- Produces: `Connections.track(userId, tokenId | undefined, close: () => void): () => void`, plus `closeUser(userId)` and `closeToken(tokenId)`.

- [x] **Step 1: Write the tests**

In `access.test.ts`, with `--auth oidc` and a fake session for each role:
- every `/api/*` route without a session gives 401, and `/auth/*` doesn't; an unauthenticated browser `GET /` redirects to `/auth/login`
- a viewer can read, and SSE works, but `POST .../commands` and `POST /api/boards` give 403 with `{ ok: false, error }`
- an editor can write and change board settings, and `POST /api/boards` gives 403; an admin can create boards
- `a body naming another actor is ignored`: the logged actor is the session's person, and `principal` is their user id
- an editor opening a board is added to `people` once, as a logged change; a viewer isn't
- `a write with a non-JSON content type is refused`
- `--auth none`: the existing `app.test.ts` passes unchanged, and logged entries have no `principal` key
- `disabling a user closes their open SSE stream`, and the next request gives 401

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/auth/access.test.ts src/shared/permissions.test.ts src/server/app.test.ts`. Expected: FAIL, then PASS. Replay must ignore `principal`. The stream loop in `app.ts` closes when `Connections` asks. Serving the client's static assets stays public.

- [x] **Step 3: Commit** as `✨ feat(auth): enforce roles and take actors from the login`.

### Task 12: Personal tokens and MCP

**Files:**
- Create: `src/server/auth/tokens.ts`, `src/server/auth/tokens.test.ts`
- Modify: `src/server/mcp.ts:135-146,200-240`, `src/server/app.ts:157`, `src/server/mcp.test.ts`

**Interfaces:**
- Produces: `createToken(accounts, userId, name): Promise<{ record: TokenRecord; secret: string }>`, with secret `sat_` + 256-bit base64url, stored as SHA-256; `revokeToken(accounts, tokenId, by: User)`, where only the owner or an admin may revoke.
- Changes: the MCP handler becomes `(req: Request, principal?: Principal) => Promise<Response>`, and `actorOf` takes the principal.

- [x] **Step 1: Write the tests**

- `Authorization: Bearer` on `/mcp` and on REST authenticates; missing, unknown or revoked gives 401
- `a demoted owner's token loses write immediately`
- `a disabled owner's token stops working`
- a viewer's token can call `list_boards` and `get_board`, and `create_card` returns an `isError` tool result that says read-only, with nothing written
- `on_behalf_of naming someone else is ignored`: the logged actor is `{ kind: 'agent', agentId, initiative: 'request', onBehalfOf: <owner> }`
- `initiative self logs the owner as principal`
- the owner is on the roster after the agent's first write, and an unseen `agent_id` behaves as it does today in `--auth none`
- `lastUsedAt updates at most once a minute`
- `revoking a token closes its open streams`
- `--auth none`: `mcp.test.ts` passes unchanged

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/auth/tokens.test.ts src/server/mcp.test.ts`. Expected: FAIL, then PASS. In `--auth oidc`, `on_behalf_of` is optional in the tool schema, and the `INSTRUCTIONS` text says the server fills it in.

- [x] **Step 3: Commit** as `✨ feat(auth): add personal tokens for REST and MCP`.

### Task 13: Client sign-in and read-only mode

**Files:**
- Create: `src/client/session.tsx`, `src/client/session.test.tsx`
- Modify: `src/client/api.ts`, `src/client/App.tsx:27-50`, `src/client/identity.ts`, `src/client/interaction/useShortcuts.ts`, `src/client/interaction/gestures.ts`, `src/client/canvas/*`, `src/client/toolbar/*`, `src/client/settings/BoardSettings.tsx`, `src/server/app.ts`

**Interfaces:**
- Produces: `GET /api/me`, returning `{ auth: 'none' } | { auth: 'oidc'; user: { id, name, role } }`.
- Produces: `useSession(): { session; canWrite: boolean; canCreateBoards: boolean; canManageUsers: boolean }`. With `auth: 'none'` all are true.

- [x] **Step 1: Write the tests**

- `auth none shows the identity picker as today`
- `auth oidc skips the identity picker and uses the signed-in person`
- `a viewer's ⌥-click, ⌃-click, N and ⌘Z do nothing and show no error`
- `a viewer sees no create or edit controls and no board settings`
- `a 401 on any API call sends the browser to /auth/login`, and the live stream does too, rather than retrying forever

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/client`. Expected: FAIL, then PASS. Editors' first-open roster entry comes from the server (Task 11), so remove nothing from the `join` flow for `--auth none`.

- [x] **Step 3: Commit** as `✨ feat(client): sign in and respect the role`.

### Task 14: Admin and token screens

**Files:**
- Create: `src/client/settings/Users.tsx`, `src/client/settings/Tokens.tsx`, their tests, `src/server/auth/admin-routes.ts`, `src/server/auth/admin-routes.test.ts`
- Modify: `src/server/app.ts`, `src/client/App.tsx`

**Interfaces:**
- Produces: `GET /api/admin/users`; `PATCH /api/admin/users/:id` with `{ role?, disabled? }`; `GET`/`POST /api/tokens`; `DELETE /api/tokens/:id`; `GET /api/admin/users/:id/tokens` for admins.

- [x] **Step 1: Write the tests**

Server:
- only admins reach `/api/admin/*`
- `demoting or disabling the last admin gives 409`
- `a role change writes a role history entry`
- `disabling ends sessions and closes streams`
- `an admin can revoke another user's token`
- `a token secret is only in the create response`

Client:
- `Tokens shows the secret once, with a copy button, and never again`
- `Users shows the last-admin refusal inline`

- [x] **Step 2: Implement after seeing failure**

Run: `bun run test src/server/auth/admin-routes.test.ts src/client/settings`. Expected: FAIL, then PASS. Follow the look of `BoardSettings`.

- [x] **Step 3: Commit** as `✨ feat(auth): add user and token management screens`.

### Task 15: End-to-end proof and docs

**Files:**
- Create: `e2e/access.spec.ts`
- Modify: `playwright.config.ts`, `README.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-10-28-smartcards-design.md`

- [x] **Step 1: Write `e2e/access.spec.ts`**

Against the fake provider: a viewer's page has no write controls and gestures do nothing; an editor creates a card that a viewer's page shows live; an admin promotes the viewer, and after a refresh they can edit; a token created in the UI writes over `/mcp`, and stops after revocation.

- [x] **Step 2: Run everything**

Run: `bun run lint && bun run typecheck && bun run test && bun run build && bunx playwright test`
Expected: PASS. Then run `bun run dev` with no configuration and confirm the board opens with no login, as it does today.

- [x] **Step 3: Check the four agent clients**

Check, from each client's own documentation, or by connecting where it's installed here, whether Claude Desktop, Claude Code, Microsoft Copilot and pi.dev can send a custom `Authorization` header to a remote MCP server. Record the result in `README.md`. If one can't, report it to the owner. Don't weaken the auth.

- [x] **Step 4: Real Entra check, or record it as open**

If the owner has provided a tenant: sign in once, and confirm role changes work. Otherwise, write in `README.md` and `CLAUDE.md`'s Status that the real Entra login hasn't been verified, and say so in the phase's final report.

- [x] **Step 5: Update the docs and commit** as `📝 docs(access): document login, roles and tokens`.

README: settings, roles, connecting an agent. `CLAUDE.md`: Status and commands. Main design: mark stage 2's storage and access as built, and list the deployment as shelved.

**Phase close-out:** `/ship-it`.
