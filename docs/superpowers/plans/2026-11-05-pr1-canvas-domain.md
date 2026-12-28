# PR 1: Canvases on the Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Canvases exist on the server: a shared canvas model with `canvas.*` commands, a `CanvasStore` with its own
write queue, version and change log, storage on every backend with `migrate-storage`, a virtual default canvas that
holds every existing board, REST `/api/canvases*` and MCP `list_canvases`. No UI.

**Architecture:** `src/shared/canvas.ts` holds the types and a pure `applyCanvasCommand`, shaped like `applyCommand`.
`CanvasStore` (`src/server/canvasStore.ts`) mirrors `BoardStore` and is opened by `BoardStore.open`, so every existing
caller gets it as `store.canvases`. Each backend stores canvas docs and their logs beside the boards. Boards gain an
optional, immutable `canvasId`; a missing one means `default`. The default canvas lives only in memory until its first
write, so opening storage never writes.

**Tech Stack:** TypeScript, bun, Hono, Vitest, `bun test` (SQLite, Postgres, migrate), Biome.

**Spec:** `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (sections "The model", "The default canvas
and the migration", "Commands" rows for PR 1, "The canvas store", "Storage", "REST and MCP"). Roadmap:
`docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 1.

## Global Constraints

- The server is the only writer; every canvas change lands in the canvas change log with an actor (person, agent on
  request, agent self-initiated). Writes are validated and atomic; ids are stable.
- Each board keeps its own write queue, version and change log; a canvas composes boards, it is never one big board.
  No board document is rewritten by this PR.
- Canvas ids: `^[a-z0-9][a-z0-9-]{0,62}$` (the board id rule). Default canvas: id `default`, name `Default canvas`.
- Canvas name: 1–120 characters after trim; description: at most 2,000 characters.
- `default` can be renamed, never deleted. A canvas with boards on it can't be deleted.
- Every storage backend (`file:`, `sqlite:`, `postgres://`, `supabase://`) and `migrate-storage` carry canvases;
  existing data opens unchanged with every board on `default`.
- Create, rename and delete of canvases: SUPERADMIN only, which in this PR means the server role `admin` (action
  `manageCanvas`).
- Postgres suites run only when `TEST_POSTGRES_URL` is set (otherwise skipped with a warning); for Supabase add
  `?sslmode=verify-full` and `TEST_POSTGRES_TLS=supabase`.
- English everywhere. Commits: `✨ feat(scope): …`, the body says why, no Co-Authored-By trailers, and every message
  ends with the line `Claude-Session: <session url>`.

## Review Focus

1. **Migration rerun:** opening pre-stage-4 data twice, or running `migrate-storage` twice, leaves exactly one default
   canvas, never stored until written, and nothing doubled. Tests: Task 3 (`the default canvas stays virtual over
   reopens`), Task 4 (`a rerun copies nothing new`).
2. **Delete races create:** `canvas.delete` and a board creation on the same canvas at the same moment. Expected:
   one wins; never a board on a deleted canvas. Test: Task 3 (`delete and createBoard on one canvas are serialised`).
3. **Crash between log and doc (files):** the canvas log line is written but `canvas.json` is not. Expected: reopen
   replays the log. Test: Task 2 (`a stale canvas.json is replayed from the log`).
4. **A board on a canvas storage doesn't hold** (for example copied by hand without its canvas). Expected: the open is
   refused with a message naming the board and the canvas. Test: Task 3.
5. **Writes to a deleted canvas, and hostile ids:** rename after delete answers 404, restore works once, the id stays
   taken; `_accounts`, `../x` and uppercase ids are refused. Tests: Task 1 and Task 5.

---

### Task 1: Canvas model, commands and validation

**Files:**
- Create: `src/shared/canvas.ts`, `src/shared/canvas.test.ts`
- Modify: `src/shared/types.ts` (`Board.canvasId?`), `src/shared/validate.ts` (canvasId shape),
  `src/shared/permissions.ts` (`manageCanvas`), `src/shared/permissions.test.ts`, `src/shared/validate.test.ts`

**Interfaces:**
- Produces, in `src/shared/canvas.ts`:
  - `DEFAULT_CANVAS_ID = 'default'`, `DEFAULT_CANVAS_NAME = 'Default canvas'`, `CANVAS_ID` (the id regex),
    `MAX_CANVAS_NAME = 120`, `MAX_CANVAS_DESCRIPTION = 2000`
  - `interface Canvas { id: Id; name: string; description: string }`
  - `interface CanvasDoc extends Canvas { version: number; createdBy: Stamp | null; deleted: Stamp | null }`. Later
    PRs add their collections (spec "The model").
  - `type CanvasCommand = { type: 'canvas.update'; patch: { name?: string; description?: string } } | { type: 'canvas.delete' } | { type: 'canvas.restore' }`
  - `interface CanvasChangeEntry { seq: number; at: string; actor: Actor; command: CanvasCommand; inverse: CanvasCommand | null; principal?: Id }`
  - `interface CanvasSummary { id: Id; name: string; description: string; version: number; boards: number }`
  - `interface CanvasApplyContext { actor: Actor; now: string; boardCount: number }`, where `boardCount` is the number
    of boards on the canvas, for the delete rule
  - `createCanvasDoc(id: Id, name: string, description: string, createdBy: Stamp | null): CanvasDoc`
  - `readCanvasDoc(raw: unknown): CanvasDoc`: the read path every backend uses; it fills defaults for missing
    collections (none yet besides `deleted: null`) and throws when the shape is wrong
  - `validateCanvasDoc(doc: CanvasDoc): string[]`
  - `applyCanvasCommand(doc: CanvasDoc, command: CanvasCommand, ctx: CanvasApplyContext): { doc: CanvasDoc; resolved: CanvasCommand; inverse: CanvasCommand }`.
    It throws `CommandError` and never mutates its inputs. It leaves `version` alone: the store sets it.
  - `canvasOf(board: Pick<Board, 'canvasId'>): Id`, which is `board.canvasId ?? DEFAULT_CANVAS_ID`
- Produces, in `src/shared/types.ts`: `Board.canvasId?: Id` (set at creation, never patched).
- Produces, in `src/shared/permissions.ts`: `Action` gains `'manageCanvas'`, allowed to `['admin']`.

- [x] **Step 1: Write the failing tests** in `src/shared/canvas.test.ts`:
  - `createCanvasDoc gives a valid version-0 doc`: `validateCanvasDoc(createCanvasDoc('ops', 'Ops', '', null))`
    equals `[]`, with `version: 0` and `deleted: null`.
  - `ids, names and descriptions are validated`: one error each for the ids `'_accounts'`, `'../x'`, `'Ops'`, `''` and
    a 64-character id; for a name `'   '` and a 121-character name; for a 2,001-character description.
  - `canvas.update renames and its inverse restores only the touched keys`: from name `A`, description `d`, the patch
    `{ name: ' B ' }` gives name `B` (trimmed); `resolved.patch` equals `{ name: 'B' }`; `inverse` equals
    `{ type: 'canvas.update', patch: { name: 'A' } }`; the description stays `d`.
  - `canvas.update refuses unknown and unsafe keys`: the patches `{ id: 'x' }`, `{ version: 3 }` and
    `{ __proto__: {} }` (from `JSON.parse`) are refused with code `invalid`.
  - `canvas.delete sets a tombstone and canvas.restore clears it`: `deleted` equals `{ by: actor, at: now }`; the
    inverse is `{ type: 'canvas.restore' }`, and applying it gives `deleted: null` with the inverse
    `{ type: 'canvas.delete' }`.
  - `canvas.delete is refused for default and while boards are on it`: code `invalid`, the message names the board
    count (`1 board`, `2 boards`).
  - `restore of a canvas that is not deleted is a conflict`, and `delete of a deleted canvas is a conflict`.
  - `a resolved command replays to the same doc`: applying `resolved` to the original doc gives a deep-equal doc.
  - `readCanvasDoc fills missing fields and refuses a wrong shape`: a doc without `deleted` reads with `deleted: null`;
    `{ id: 3 }` throws.
  - `canvasOf`: `canvasOf({})` is `default`; `canvasOf({ canvasId: 'ops' })` is `ops`.
  In `src/shared/validate.test.ts`: `canvasId must be a valid canvas id when present` (`'Ops'` gives one error, absent
  gives none). In `src/shared/permissions.test.ts`: `manageCanvas` is allowed for `admin` only.
  In `src/shared/commands.test.ts`: `config.update cannot patch canvasId` (code `invalid`, the existing
  `cannot be patched` message).

- [x] **Step 2: Run them and see them fail**
  Run: `bunx vitest run src/shared/canvas.test.ts src/shared/validate.test.ts src/shared/permissions.test.ts src/shared/commands.test.ts`
  Expected: FAIL (`canvas.ts` doesn't exist, `manageCanvas` unknown).

- [x] **Step 3: Implement** the interfaces above. Reuse `CommandError` from `commands.ts` and the `checkPatchKeys`
  idea (allowlist `['name', 'description']`, unsafe keys refused). `config.update` already refuses keys outside
  `CONFIG_PATCHABLE`, so `canvasId` needs no new code there; the test pins it.

- [x] **Step 4: Run them and see them pass, plus typecheck and lint**
  Run: `bunx vitest run src/shared && bun run typecheck && bun run lint`
  Expected: PASS, no errors.

- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): canvas model and canvas.* commands" -m "A canvas is the new top-level container (#5). Its document and commands are pure shared code, shaped like the board's, so the store, replay and later the client all apply them the same way. Boards gain an optional canvasId: missing means the default canvas, so no stored board changes."
  ```

### Task 2: Canvas storage on every backend

**Files:**
- Modify: `src/server/storage/backend.ts`, `src/server/storage/file.ts`, `src/server/storage/sqlite.ts`,
  `src/server/storage/postgres.ts`, `src/server/storage/schema.ts`, `src/server/storage/contract.ts`
  (`FlakyBackend` delegates the new methods)
- Create: `src/server/storage/canvas-contract.ts`
- Test: `src/server/storage/file.test.ts`, `src/server/storage/sqlite.buntest.ts`,
  `src/server/storage/postgres.buntest.ts` (each calls `describeCanvasContract`)

**Interfaces:**
- Consumes: `CanvasDoc`, `CanvasChangeEntry`, `readCanvasDoc`, `validateCanvasDoc`, `applyCanvasCommand`,
  `createCanvasDoc` (Task 1).
- Produces, on `StorageBackend`:
  - `interface LoadedCanvas { doc: CanvasDoc; changes: CanvasChangeEntry[] }`
  - `openCanvases(): Promise<LoadedCanvas[]>`: only after `open()` resolved, under its lock; ordered by id; a doc that
    can't be read or doesn't validate refuses, naming the canvas.
  - `createCanvas(doc: CanvasDoc): Promise<void>`: refuses an existing id with `CommandError('conflict')`.
  - `commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void>`: resolved means committed.
  - `importCanvas(data: LoadedCanvas): Promise<void>`: all or nothing; refuses an existing id (`conflict`).
- Produces: `describeCanvasContract(name: string, makeBackend: () => Promise<BackendEnv>)` in `canvas-contract.ts`,
  reusing `BackendEnv` and `opts()` from `contract.ts`.
- Storage layout: files at `<dataDir>/_canvases/<canvasId>/canvas.json` and `changes.jsonl`. SQL migration `id: 3`
  creates `canvases (id TEXT PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL)` and
  `canvas_changes (canvas_id TEXT NOT NULL, seq INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (canvas_id, seq))`.

- [x] **Step 1: Write the failing contract** in `canvas-contract.ts`. It works on the backend directly (no store yet):
  open, act, close, then open a new instance.
  - `a fresh storage has no canvases`: `openCanvases()` gives `[]`.
  - `create + commit survive a reopen`: create `ops` (version 0), commit seq 1 (a `canvas.update` built with
    `applyCanvasCommand`, doc version 1); after a reopen `openCanvases()` deep-equals
    `[{ doc, changes: [entry] }]`, and `principal` is kept, or absent without one.
  - `createCanvas refuses an existing id`: code `conflict`, and the stored doc is unchanged.
  - `canvases are listed by id`: create `b-two`, `a-one`; the order is `a-one`, `b-two`.
  - `importCanvas writes doc and log as one unit`: an import of a doc at version 2 with two entries reopens equal.
  - `importCanvas refuses an existing id and leaves it as it was`.
  - `a failing importCanvas leaves no canvas`: an entry with a duplicate `seq` makes the import reject; after a reopen
    `openCanvases()` gives `[]`.
  - `boards and canvases don't see each other`: a board `ops` and a canvas `ops` coexist; `open()` lists one board
    and `openCanvases()` one canvas.
  In `file.test.ts` (file only):
  - `a stale canvas.json is replayed from the log`: commit seq 1, then write the version-0 `canvas.json` back by hand;
    a reopen gives version 1 and the new name.
  - `a partial last log line is cut`.
  - `an unreadable canvas refuses openCanvases`: a `canvas.json` with name `''` refuses, and the message names the
    canvas id.
  In `sqlite.buntest.ts`: the same unreadable-canvas test, with the row's `state` written by SQL.

- [x] **Step 2: Wire the contract and see it fail**
  Add `describeCanvasContract('FileBackend', …)` to `file.test.ts`, `describeCanvasContract('sqlite', …)` to
  `sqlite.buntest.ts` and `describeCanvasContract('postgres', …)` inside the existing `TEST_POSTGRES_URL` guard of
  `postgres.buntest.ts`, each with the factory its board contract already uses.
  Run: `bunx vitest run src/server/storage/file.test.ts && bun test ./src/server/storage/sqlite.buntest.ts`
  Expected: FAIL (methods missing).

- [x] **Step 3: Implement the file backend.** It follows `loadBoard`, `appendToLog`, `writeAtomic` and `importBoard`.
  The canvas directory is skipped by the board scan because `_canvases` fails `BOARD_ID`. Replay uses
  `applyCanvasCommand` with `boardCount: 0`. A replayed delete can't fail on boards, because a delete only reached
  the log after the store checked the count. Keep one `broken` set per canvas, as for boards.

- [x] **Step 4: Implement SQLite and Postgres.** Add migration 3 to `MIGRATIONS`. A commit is one transaction: insert
  into `canvas_changes`, then update `canvases` and check one row changed; an import is one transaction too. Postgres
  runs every statement through its existing `exec` queue on the lock connection, as `commit` does, and lists ids
  `ORDER BY id COLLATE "C"`.

- [x] **Step 5: Run the storage suites**
  Run: `bunx vitest run src/server/storage && bun test ./src/server/storage/sqlite.buntest.ts ./src/server/storage/postgres.buntest.ts`
  Expected: PASS. Without `TEST_POSTGRES_URL` the Postgres suites are skipped with a warning. Run them once with it set
  before the PR leaves draft.

- [x] **Step 6: Typecheck, lint, commit**
  Run: `bun run typecheck && bun run lint`, expected clean.
  ```bash
  git add src/server/storage
  git commit -m "✨ feat(storage): canvases on every backend" -m "Canvas documents and their change logs are stored beside the boards on files, SQLite and Postgres (and so Supabase), with a shared contract suite, so a canvas behaves the same on every backend. Schema migration 3 adds the two tables; files keep them in _canvases/, out of the board scan."
  ```

### Task 3: CanvasStore and the default canvas

**Files:**
- Create: `src/server/canvasStore.ts`
- Modify: `src/server/store.ts` (`BoardStore.open` opens the canvas store; `create` takes a canvas;
  `BoardSummary.canvasId`), `src/server/storage/canvas-contract.ts` (store-level tests)
- Test: `src/server/storage/canvas-contract.ts` (runs on every backend via Task 2's wiring)

**Interfaces:**
- Consumes: Task 1's shared API; Task 2's backend methods.
- Produces, in `src/server/canvasStore.ts`:
  - `interface CanvasApplied { doc: CanvasDoc; change: CanvasChangeEntry }`
  - `interface CanvasApplyOptions { principal?: Id; check?: (doc: CanvasDoc, command: CanvasCommand, actor: Actor) => void }`
  - `class CanvasStore` with:
    - `list(): CanvasSummary[]`, without deleted canvases, ordered by id, `default` included (virtual or not)
    - `get(canvasId: Id): CanvasDoc`: `not_found` for an unknown or deleted canvas
    - `has(canvasId: Id): boolean`: false for deleted
    - `create(id: Id, name: string, description: string, actor: Actor): Promise<CanvasDoc>`: refuses a taken id,
      deleted ones included (`conflict`)
    - `apply(canvasId: Id, command: CanvasCommand, actor: Actor, opts?: CanvasApplyOptions): Promise<CanvasApplied>`:
      `not_found` on a deleted canvas, except `canvas.restore`
    - `changes(canvasId: Id, opts?: { afterSeq?: number }): CanvasChangeEntry[]`
    - `subscribe(canvasId: Id, fn: (a: CanvasApplied) => void): () => void`
    - `withCanvas<T>(canvasId: Id, fn: () => Promise<T>): Promise<T>`: runs `fn` in that canvas's queue after checking
      that it exists and isn't deleted
    - `createBoard(canvasId: Id, id: Id, title: string): Promise<Board>`, which is
      `withCanvas(canvasId, () => boards.create(id, title, { canvasId }))`
- Produces, in `src/server/store.ts`:
  - `BoardStore.canvases: CanvasStore`, opened inside `BoardStore.open` (after `backend.open()`, it calls
    `backend.openCanvases()`)
  - `create(id: Id, title: string, opts?: { canvasId?: Id }): Promise<Board>`: `canvasId` is stored only when it isn't
    `default`, so boards created on the default canvas look exactly like today's
  - `BoardSummary` gains `canvasId: Id` (from `canvasOf`)
  - `close()` waits for the canvas queues too

- [x] **Step 1: Write the failing store tests** in a `describe('canvas store')` block of `describeCanvasContract`,
  using `BoardStore.open(env.backend(), opts())` and `store.canvases`:
  - `the default canvas stays virtual over reopens`: open, reopen and reopen again: `list()` holds one canvas
    `{ id: 'default', name: 'Default canvas', version: 0 }`, and `backend.openCanvases()` on a fresh instance gives `[]`.
  - `the first write stores the default canvas`: `canvas.update { name: 'Org' }` on `default` gives version 1;
    after a reopen `openCanvases()` holds `default` at version 1 with one change, and `createdBy` is null.
  - `pre-stage-4 boards are on the default canvas`: boards made with `create('b1', …)` list with
    `canvasId: 'default'`, and their stored board has no `canvasId` key.
  - `create, rename, reopen`: `create('ops', 'Ops', '', asPerson)` then `canvas.update`; after a reopen the doc and
    its one change are equal; `createdBy.by` is `asPerson`.
  - `createBoard puts the board on the canvas`: `canvases.createBoard('ops', 'b2', 'Two')`; the board's
    `canvasId` is `ops` and survives a reopen; `list()` shows `boards: 1` for `ops`.
  - `createBoard on an unknown or deleted canvas is not_found`.
  - `delete and createBoard on one canvas are serialised`: start `apply('ops', canvas.delete)` and
    `createBoard('ops', 'b3', …)` without awaiting either, then `Promise.allSettled` both. Exactly one is fulfilled;
    if the delete won, no board `b3` exists; if the board won, `ops` isn't deleted.
  - `a deleted canvas is hidden and refuses writes, restore works once`: after delete, `list()` leaves it out, `get`
    and `canvas.update` are `not_found`, `canvas.restore` succeeds, a second `canvas.restore` is a `conflict`, and
    `create('ops', …)` is a `conflict` while it is deleted.
  - `applies are serialised per canvas`: 10 concurrent renames give seq 1..10.
  - `a failed commit leaves memory and the log unchanged`: reuse `FlakyBackend`'s pattern (extend it with
    `failNextCanvasCommit`).
  - `a board on a canvas storage doesn't hold refuses the open`: `importBoard` a board with `canvasId: 'gone'`; the
    next `BoardStore.open` rejects with a message containing `"b9"` and `"gone"`.
  - `subscribers hear committed changes only`: a subscriber gets one `CanvasApplied` per successful apply.

- [x] **Step 2: Run and see them fail**
  Run: `bunx vitest run src/server/storage/file.test.ts`
  Expected: FAIL (`store.canvases` undefined).

- [x] **Step 3: Implement `CanvasStore`** by mirroring `BoardStore.apply` and `applyNow`: `jsonCopy` the command,
  `opts.check`, `applyCanvasCommand` with `boardCount` counted from the board store, `seq = version + 1`, then the
  commit and the memory update. A virtual default (no stored doc) is created through `backend.createCanvas` inside the
  queue just before its first commit, and the store remembers that it is stored now. The constructor is private;
  `BoardStore.open` builds it with a reference to itself.

- [x] **Step 4: Update `BoardStore`** as in the Interfaces block. `open` checks each board's `canvasOf` against the
  loaded canvases plus `default`, and refuses with
  `board "<id>" is on canvas "<canvasId>", which this storage does not hold`.

- [x] **Step 5: Run every suite that opens a store**
  Run: `bun run test`
  Expected: PASS (Postgres skipped without `TEST_POSTGRES_URL`). Existing tests that compare `list()` output gain
  `canvasId: 'default'`; update those expectations, nothing else.

- [x] **Step 6: Typecheck, lint, commit**
  Run: `bun run typecheck && bun run lint`.
  ```bash
  git add src/server
  git commit -m "✨ feat(server): CanvasStore with a virtual default canvas" -m "Canvases get their own write queue, version and change log, mirroring boards, so canvas edits never wait on or rewrite a board. The default canvas stays in memory until its first write: opening old data never writes, a rerun can't double it, and every existing board is on it without being touched. Board creation runs in the canvas queue so a delete can't race it."
  ```

### Task 4: migrate-storage copies canvases

**Files:**
- Modify: `src/server/storage/migrate.ts`, `scripts/migrate-storage.ts`
- Test: `src/server/storage/migrate.buntest.ts`

**Interfaces:**
- Consumes: `openCanvases`, `importCanvas` (Task 2).
- Produces: `migrateStorage` returns `{ copied, skipped, accounts, canvases: { copied: Id[]; skipped: Id[] } }`.
  Canvases are copied before the boards (so every partial state stays openable), and the boards before the accounts. A canvas id the target holds stops the run before
  anything is copied, unless it is deep-equal to the source's (counted as skipped) or `skipExisting` is set.
  `MigrationError` messages name canvases as `canvas "<id>"`.

- [x] **Step 1: Write the failing tests** in `migrate.buntest.ts`:
  - `canvases are copied with their logs`: files → SQLite → files with canvas `ops` (renamed once) and board `b2` on it;
    the end storage opens with an equal `ops` doc, one change, and `b2.canvasId === 'ops'`.
  - `pre-stage-4 data copies no canvas`: a source with only boards gives `canvases.copied: []`, and the target opened
    through `BoardStore.open` lists `default` at version 0.
  - `a rerun copies nothing new`: the second run with `skipExisting: true` reports `canvases.skipped: ['ops']` and
    `copied: []`, and the target still holds one `ops` with one change.
  - `an identical target canvas isn't a clash`: without `skipExisting`, a target whose `ops` deep-equals the source's
    (and whose boards were also skipped with `skipExisting`) doesn't refuse because of `ops`.
  - `a differing target canvas refuses before anything is copied`: target `ops` renamed differently; the run rejects
    with `MigrationError`, the message contains `canvas "ops"`, and no board was copied.
- [x] **Step 2: Run and see them fail.** Run: `bun test ./src/server/storage/migrate.buntest.ts`. Expected: FAIL.
- [x] **Step 3: Implement** in `migrate.ts`. Check canvas clashes together with board clashes before anything is
  written. Print `Copied N canvas(es)` and `Skipped …` in `scripts/migrate-storage.ts`, following the board lines.
- [x] **Step 4: Run.** Run: `bun test ./src/server/storage/migrate.buntest.ts && bun run typecheck && bun run lint`.
  Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server/storage/migrate.ts src/server/storage/migrate.buntest.ts scripts/migrate-storage.ts
  git commit -m "✨ feat(storage): migrate-storage copies canvases" -m "Moving to another backend must carry every canvas with its log, or boards would land on a canvas the target doesn't hold and refuse to open. A rerun is a no-op: identical canvases count as already copied."
  ```

### Task 5: REST `/api/canvases*`

**Files:**
- Modify: `src/server/app.ts`
- Test: `src/server/app.test.ts`, `src/server/auth/access.test.ts` (role checks under login)

**Interfaces:**
- Consumes: `store.canvases` (Task 3), `can(role, 'manageCanvas')` (Task 1).
- Produces:
  - `GET /api/canvases` gives `CanvasSummary[]`.
  - `POST /api/canvases { id, name, description? }` gives 201 with the `CanvasDoc`; needs `manageCanvas`.
  - `GET /api/canvases/:id` gives the `CanvasDoc`; 404 for unknown or deleted.
  - `POST /api/canvases/:id/commands { command, actor, undo? }` gives `CanvasApplied`; needs `manageCanvas`. The
    actor comes from the session or token exactly as for board commands (reuse `toActor` and `tokenActor`), and the
    principal is recorded.
  - `GET /api/canvases/:id/changes?afterSeq=` gives `CanvasChangeEntry[]`; a non-integer `afterSeq` gives 400.
  - `GET /api/boards?canvas=<id>` filters summaries (an unknown canvas gives 404). `POST /api/boards` accepts an
    optional `canvasId` (default `default`) and goes through `store.canvases.createBoard`.

- [x] **Step 1: Write the failing tests** in `app.test.ts`:
  - `canvases list, create, read, rename`: `GET /api/canvases` lists `default`; POST `{ id: 'ops', name: 'Ops' }`
    gives 201; a `canvas.update` command gives `change.seq === 1`; `GET /api/canvases/ops/changes` has one entry with
    the actor sent.
  - `a board is created on a canvas and filtered by it`: POST `/api/boards { id: 'b2', title: 'T', canvasId: 'ops' }`
    gives 201; `GET /api/boards?canvas=ops` lists only `b2`; `GET /api/boards?canvas=nope` gives 404.
  - `deleted canvases answer 404 and restore`: after `canvas.delete`, `GET /api/canvases/ops` is 404 and a
    `canvas.update` is 404; `canvas.restore` is 200.
  - `bad input`: POST with id `'_accounts'` gives 400; a duplicate id gives 409; deleting `default` gives 400; a
    command without a string `type` gives 400; a non-JSON content type gives 415.
  In `access.test.ts`, under login: a `viewer` and an `editor` get 403 with `ROLE_DENIED` on `POST /api/canvases` and
  on canvas commands, and 200 on `GET /api/canvases`; an `admin` gets 201.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/app.test.ts src/server/auth/access.test.ts`.
  Expected: FAIL (404s).
- [x] **Step 3: Implement** the routes in `app.ts` next to the board routes, with `may('manageCanvas')` on the two
  writes. Errors map through the existing `STATUS` table.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server/app.ts src/server/app.test.ts src/server/auth/access.test.ts
  git commit -m "✨ feat(server): REST routes for canvases" -m "Agents and the coming canvas UI need to list, create, rename and delete canvases and create boards on them. Writes are for the server admin until SUPERADMIN exists (PR 5), through the same role check as every other route."
  ```

### Task 6: MCP `list_canvases`

**Files:**
- Modify: `src/server/mcp.ts`
- Test: `src/server/mcp.test.ts`

**Interfaces:**
- Consumes: `store.canvases.list()`, `BoardSummary.canvasId` (Task 3).
- Produces: a read tool `list_canvases` (no arguments) that returns `CanvasSummary[]`, added to `READ_TOOLS`.
  `list_boards` takes an optional `canvas` (canvas id) and returns the summaries of that canvas, each with `canvasId`.
  An unknown `canvas` is a tool error (`isError: true`), with the message `canvas "<id>" not found`.

- [x] **Step 1: Write the failing tests** in `mcp.test.ts`: `tools/list` includes `list_canvases`;
  `list_canvases` returns `default`; `list_boards { canvas: 'ops' }` returns only boards on `ops`; an unknown canvas
  gives `isError: true`; a viewer's token may call `list_canvases` (it is a read tool).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/mcp.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement** in `mcp.ts`: add the tool to `TOOLS` with the description
  `List all canvases with their board counts.`, and handle it before the `board` argument is read, as `list_boards` is.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server/mcp.ts src/server/mcp.test.ts
  git commit -m "✨ feat(server): MCP list_canvases and list_boards by canvas" -m "Agents work on boards, and with several canvases they need to find which boards belong where. Board ids stay unique, so the card tools need no canvas argument."
  ```

### Task 7: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status: a stage 4 paragraph saying PR 1 is built: canvases on the server, default canvas,
  storage, REST, MCP, no UI yet), `README.md` (under "Let agents use the board": `list_canvases` and the canvas routes),
  `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (tick PR 1's four items),
  `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5 (stage 4: "PR 1 built: canvases on the server")

- [x] **Step 1: Update the docs** as listed. Don't change the design's decisions. If building changed one, update
  `2026-11-05-canvas-of-boards-design.md` in this commit and say so in the body.
- [x] **Step 2: Run the full gate**
  Run: `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e`
  Expected: all green. With storage changed, also run `TEST_POSTGRES_URL=postgres://… bun run test` once and expect
  the Postgres canvas and migrate suites to pass rather than be skipped.
- [x] **Step 3: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs(canvas): PR 1 built, canvases on the server" -m "Keeps the status, the agent docs and the roadmap in step with what landed, so the next PR starts from an accurate picture."
  ```

---

## Self-review

- **Spec coverage (PR 1 rows):** model and commands (Task 1); storage and `importCanvas` (Task 2); the virtual
  default canvas, the missing-canvas refusal, `withCanvas` and `boardStore.canvases` (Task 3); `migrate-storage`
  (Task 4); REST (Task 5); MCP (Task 6). Live, placements, areas, groups, roles and views belong to PRs 2–6.
- **Types:** `CanvasDoc`, `CanvasCommand`, `CanvasChangeEntry`, `CanvasSummary`, `LoadedCanvas` and `CanvasApplied`
  are each defined once (Tasks 1–3) and used with the same names later; `CanvasApplyContext.boardCount` is the one
  thing the store passes in.
- **Review Focus:** each line has a named test in its owning task.
- **Typecheck per commit:** Task 2 adds the backend methods to the interface and to all three backends (and
  `FlakyBackend`) in one commit, so no commit leaves `StorageBackend` half-implemented.
