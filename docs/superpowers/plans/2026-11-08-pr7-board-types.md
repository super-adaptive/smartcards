# PR 7: Board Types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Boards get a type with its own allowed commands, write checks, settle passes, validation, frame size and
cross-board consents. Every existing board is a `main` board with unchanged behaviour; a test-only second type,
`test-strip`, registers next to `main` without changing it; commands a board's type doesn't allow are refused
server-side on REST, MCP, the live socket and undo/redo (#15's three acceptance criteria). Nothing user-visible.

**Architecture:** Pure contract and registry in `src/shared/boardTypes/` (`api.ts`, `registry.ts`, `main.ts`, and the
test-only `fixture.ts`). `applyCommand` asks the board's type when `ApplyContext.boardTypes` is given, which only
`BoardStore.applyNow` does (new writes), never replay; today's value-card check and settle pass move into `main`'s
hooks. `BoardStore.open` takes a registry (built-ins by default), checks every stored board's type, and creates boards
of a type. Server placement and the client's frames read sizes through `frameSizeOf`.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono, Bun WebSocket, Vitest, `bun test`, Playwright,
Biome.

**Spec:** `docs/superpowers/specs/2026-11-08-board-types-design.md` (the source of truth for this PR, with its "Calls
made by the designer" 1–19). Roadmap: `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 7, Review
Focus 5. Builds on PR 6 (`docs/superpowers/plans/2026-11-07-pr6-views.md`), PR 5's guard (`createAuthorize`,
`loginWrite`, `demandNeeds`) and the card-type registry pattern (`src/shared/cardTypes/fixture.ts`, `registryOf`).

## Calls made (decisions the design leaves open)

The design's calls 1–19 apply. Plan-level ones:

1. **Ports:** every e2e command runs with `E2E_PORT_OFFSET=340` (API 4361, web 5514, access API 4372, access control
   4373, access web 5520); the production check uses `http://localhost:4361`.
2. **No demo and no new e2e spec.** There is no user-visible feature (design call 17); AC 1 on the client is proven by
   the whole existing e2e and performance suites, unchanged.
3. **Test helper:** `stripRegistry = boardTypeRegistry(mainBoardType, stripBoardType)` exported from
   `src/shared/boardTypes/fixture.ts`; server tests open their store with `{ boardTypes: stripRegistry }` and create
   `strip` boards with `store.create('strip', 'Strip', { type: 'test-strip' })`.
4. **A "broken" type for tests** (`brokenStripType`, in `commands.boardTypes.test.ts` only): `test-strip` with
   `lane.delete` removed from its list (so a `lane.create`'s inverse is refused), and `test-strip` with an extra settle
   pass that emits `{ type: 'lane.reorder', laneIds: ['l1'] }`, which its list doesn't allow, to prove the logged-step
   refusal.
5. **Pre-flight lessons kept:** characterisation tests expected to pass at once say so; the performance specs never
   retry; a failing test is a bug in the task that built the behaviour, fixed in its own commit there, never a looser
   assertion.

## Global Constraints

- The server is the only writer; every change lands in the change log with an actor. Writes are validated and atomic;
  ids are stable. Nothing in this PR writes to storage that wasn't written before (no migration writes).
- `main` behaves exactly as before: same results, same messages, same log entries, for every command, including
  malformed and unknown ones. The existing suites are the proof and are not edited, except to add `type` where a
  `BoardSummary` literal is compared whole.
- The type is asked on new writes only (`ApplyContext.boardTypes`), never on replay, import or the client's feed.
- Role checks come before type checks; `BOARD_COMMAND_ACTIONS` and the needs are unchanged.
- Performance: p95 frame time under 50 ms at 1,000 cards per board with three such boards in view, and separately with
  19 simulated users. A failing budget means fixing the cause, never raising the number.
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at the
  pointer, ⌘Z undoes.
- English everywhere; 24-hour times. Commits: `✨ feat(scope): …` (or `♻️ refactor`, `🐛 fix`, `✅ test`, `📝 docs`,
  `🔧 chore`), the body says why, no Co-Authored-By trailers, and every message ends with the line
  `Claude-Session: <session url>`.
- Gate before the PR leaves draft: `bun run lint`, `bun run typecheck`,
  `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test`, `bun run build`,
  `E2E_PORT_OFFSET=340 bun run e2e` (performance specs included), and the production performance check.

## Acceptance criteria → tests

| #15 criterion | Tests |
|---|---|
| AC 1: every existing board is a `main` board with unchanged behaviour | Task 2 `main through the registry gives the same results as without it`, `settle.test.ts` unchanged; Task 3 `a board stored before PR 7 opens as main, twice, writing nothing`; Task 5 the full existing suites and performance specs |
| AC 2: a second type registers with its own layout and rules without changes to `main` | Task 1 `test-strip registers next to main`, `frameSizeOf dispatches on the type`; Task 2 `a strip board packs its cards in one change and undo restores them`, `a strip board refuses a second lane`; Task 3 `a strip board is placed with its own frame size` |
| AC 3: commands invalid for a board's type are refused server-side | Task 2 the refusal messages; Task 4 `REST refuses a command the type doesn't allow`, `undo and redo of a strip change`, `MCP add_relation on a strip board is refused`, `a shared-text save on a strip board lands` |

## Review Focus

Numbered `PR7-RF1..4` for this plan; the roadmap's Review Focus 5 (migration rerun) is PR7-RF2.

- **PR7-RF1: `main` unchanged.** Expected: no existing test changes its expectation; unknown command types still answer
  `malformed command: unknown type "<type>"`; the settle pass gives the same log entries through `main`'s hooks.
  Tests: Task 2 (`main through the registry …`, `an unknown command type keeps the apply's own refusal`), Task 5 (gate).
- **PR7-RF2: Migration rerun** (roadmap Review Focus 5). Expected: a board without `type` opens as `main`; a second open
  writes nothing (same version, no change entry, nothing pushed live); an unknown stored type refuses open and releases
  the lock. Tests: Task 3 (`a board stored before PR 7 opens as main, twice, writing nothing`, `a stored unknown type
  refuses open and releases the lock`), Task 3 (`migrate-storage copies type verbatim`).
- **PR7-RF3: Refused on every path, never on replay.** Expected: REST, MCP and undo/redo refuse with the exact message;
  the live socket's writes always pass; a stored entry always replays; an undo is never refused by its type. Tests:
  Task 2 (`no type check on replay`, `an inverse the type doesn't allow is refused when the change is written`), Task 4.
- **PR7-RF4: Roles before types.** Expected: a VIEWER sending a disallowed command to a strip board gets 403 `your role
  does not allow this`, not the type message; a stranger gets 404. Test: Task 4 (`the role check answers before the
  type`).

---

### Task 1: The board-type contract, the registry, `main` and `test-strip` (shared)

**Files:**
- Create: `src/shared/boardTypes/api.ts`, `src/shared/boardTypes/registry.ts`, `src/shared/boardTypes/main.ts`,
  `src/shared/boardTypes/fixture.ts`
- Modify: `src/shared/types.ts` (`Board.type?: BoardTypeId`), `src/shared/validate.ts` (the `type` shape),
  `src/shared/settle.ts` (`checkValueCardLinks`, moved from `checkLinks` in `commands.ts`; `commands.ts` calls it for
  now, so this task changes no behaviour)
- Test: `src/shared/boardTypes/registry.test.ts`, `src/shared/boardTypes/fixture.test.ts`, `src/shared/validate.test.ts`

**Interfaces:**
- Consumes: `Board`, `Command`, `Id`, `boardFrameSize`, `CARD_W`, `GAP`, `FRAME_MARGIN`, `FRAME_TITLE_H`,
  `DEFAULT_LANE_H` (`src/shared/layout.ts`), `dropLinkSteps`, `achieveSteps`.
- Produces, in `api.ts`: `BoardTypeId`, `Consent`, `BoardTypeLayout`, `CrossBoardRules`, `BoardType`,
  `BoardTypeRegistry` (design, The contract).
- Produces, in `registry.ts`: `BOARD_TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/`; `MAIN_BOARD_TYPE = 'main'`;
  `COMMAND_OWNER: Readonly<Record<Command['type'], 'core' | BoardTypeId>>` (every entry `'core'`);
  `REQUIRED_COMMANDS = ['batch', 'board.setCluster', 'card.update', 'config.update'] as const`;
  `boardTypeRegistry(...types)` with the design's refusals (each an `Error` whose message names the type id and the
  problem: `board type "<id>": id must match …`, `… is registered twice`, `a registry needs the "main" type`,
  `board type "<id>" must allow "<command>"`, `board type "<id>" lists unknown command "<command>"`,
  `board type "<id>" lists "<command>", which belongs to "<owner>"`, `board type "<id>": <rule> names "<x>", which is
  not a board type id`); `BUILT_IN_BOARD_TYPES = boardTypeRegistry(mainBoardType)`; `boardTypeOf(board)`;
  `typeAllows(type, commandType)` (`'core'`: `COMMAND_OWNER[t] === 'core'`; list: included; a type `COMMAND_OWNER`
  doesn't own (checked with `Object.hasOwn`): `true`); `stepTypes(command)`; `frameSizeOf(board, collapsed, registry =
  BUILT_IN_BOARD_TYPES)` (falls back to `main` for an unknown type); `crossBoard(registry, kind, from, to)` (both
  consents; an unregistered type consents to nothing).
- Produces, in `main.ts`: `mainBoardType` (design, `main`).
- Produces, in `fixture.ts` (test-only; a header comment says so): `STRIP = 'test-strip'`, `packStrip(board): Command[]`,
  `stripBoardType` (design, The test-only type), `stripRegistry` (plan call 3).
- Produces, in `settle.ts`: `checkValueCardLinks(board, resolved): string[]` (at most one message, today's text
  `value card "<id>" is not a value card of lane "<laneId>"`).

- [x] **Step 1: Write the failing tests.** In `registry.test.ts`:
  - `boardTypeOf reads a missing type as main`; `COMMAND_OWNER names every command type, all core`.
  - `typeAllows: main allows every core command, a list only its own, and an unknown command type is not the type's to
    refuse` (`'foo.bar'` and `'__proto__'` → `true`).
  - `the registry refuses a bad id, a duplicate, a missing main, a missing required command, an unknown or foreign
    command and a malformed consent`, one case each with the message above; `consents may name unregistered types`.
  - `test-strip registers next to main` (AC 2): `stripRegistry.list()` ids are `['main', 'test-strip']`.
  - `frameSizeOf dispatches on the type and falls back to main` (AC 2): a main board equals `boardFrameSize`; a strip
    board with three cards is `{ width: 776, height: 344 }`; a board with `type: 'nope'` equals `boardFrameSize`.
  - `crossBoard needs both consents`: main→main `true` for all three kinds; strip→main transfer `true`, main→strip
    transfer `false` (strip's `transferFrom` is empty), strip→main clone `false`, strip↔main link `true`; a kind to an
    unregistered type `false`.
  In `fixture.test.ts`: `packStrip moves cards to 20 + i × 220, 20 in x-then-id order`, `packStrip on a packed strip is
  empty`, `strip validate: at most one lane, no columns, no relations` (the three messages), `an empty strip's frame is
  336 × 344`.
  In `validate.test.ts`: `type must be a board type id other than main` (`'main'`, `'Bad'`, `7` refused; `'test-strip'`
  and absent accepted).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/shared/boardTypes src/shared/validate.test.ts`.
  Expected: FAIL (`src/shared/boardTypes/registry.ts` missing).
- [x] **Step 3: Implement** as in the Interfaces block. `commands.ts`'s `checkLinks` becomes a call to
  `checkValueCardLinks` that throws its first message as `CommandError('invalid', …)`.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS (Postgres suites skipped
  without `TEST_POSTGRES_URL`); `src/shared/settle.test.ts` and `commands*.test.ts` unchanged and green.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): board types: the contract, the registry, main and a test type" -m "Boards get a type that owns what is specific to it: the commands it accepts, its write checks, settle passes and validation, its frame on the canvas and which cross-board operations it agrees to. Types are built in, so the registry can refuse a broken definition before any board uses it. Every command is core for now, and main allows every core command, so main never has to change when later PRs add commands or types. test-strip, registered only by tests, proves a second type with its own rules and layout."
  ```

### Task 2: The shared apply asks the board's type (shared)

**Files:**
- Modify: `src/shared/commands.ts` (`ApplyContext.boardTypes`; the steps of the design's "Where the type runs";
  `settled` takes the type's passes; `checkLinks` and the hard-coded `dropLinkSteps`/`achieveSteps` calls removed in
  favour of `mainBoardType`'s hooks)
- Test: `src/shared/commands.boardTypes.test.ts`

**Interfaces:**
- Consumes: Task 1's `BoardTypeRegistry`, `boardTypeOf`, `typeAllows`, `stepTypes`, `mainBoardType`, `stripRegistry`,
  `STRIP`.
- Produces: `ApplyContext.boardTypes?: BoardTypeRegistry` (doc comment: "New writes only: the board's type refuses
  commands it doesn't allow, checks the write, settles and validates. Not given on replay."); the refusals of the
  design's table, code `invalid`; without `boardTypes`, `ctx.settle` runs `mainBoardType.checkWrite` and
  `mainBoardType.settle`.

- [x] **Step 1: Write the failing tests** in `commands.boardTypes.test.ts`, on a strip board (`type: 'test-strip'`, one
  lane `l1`) applied with `{ boardTypes: stripRegistry, settle: true }`:
  - `a command the type doesn't allow is refused with the board, type and command named` (AC 3):
    `relation.add`, `zone.add`, `checkIn.start` → `board "strip" is a "test-strip" board, which does not allow
    "<type>"`; `a batch step the type doesn't allow is refused the same way` (`batch[card.create, lane.reorder]` names
    `lane.reorder`).
  - `an inverse the type doesn't allow is refused when the change is written` (PR7-RF3): with plan call 4's type
    lacking `lane.delete`, `lane.create` → `… which could not log "lane.create": it does not allow "lane.delete"`;
    `a settle step the type doesn't allow is refused` (the `lane.reorder` settle) with the same form.
  - `a strip board refuses a second lane, a column and a relation` (AC 2): the three `validate` messages; `card.create`
    with `relatedTo` refused `a strip board has no relations`.
  - `a strip board packs its cards in one change and undo restores them` (AC 2): two cards created at x 500 and 600 end
    at 20 and 240 in one batch; moving the first to x 400 swaps them; applying each inverse with `boardTypes` restores
    the board exactly and is not refused.
  - `no type check on replay` (PR7-RF3): applying a logged `relation.add` to a strip board without `boardTypes` succeeds.
  - `main through the registry gives the same results as without it` (PR7-RF1, characterisation, passes once wired):
    for a corpus of commands on `seededBoard()` from `src/shared/testing.ts` (create, update with `valueCardIds`,
    setStatus to done achieving a goal, move to another lane dropping a link, delete, restore, lane and value-card
    commands, zone add and move, config.update, batch, checkIn start and end), `applyCommand` with
    `{ settle: true, boardTypes: BUILT_IN_BOARD_TYPES }` and with `{ settle: true }` give deep-equal `board`,
    `resolved`, `inverse` and `cardIds`.
  - `an unknown command type keeps the apply's own refusal` (PR7-RF1): `{ type: 'foo.bar' }` on a main board with
    `boardTypes` → `malformed command: unknown type "foo.bar"`.
  - `a board of a type the registry doesn't know is refused` (defensive): `type: 'nope'` → `board "<id>" is of type
    "nope", which this server does not know`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/shared/commands.boardTypes.test.ts`. Expected: FAIL
  (no refusal: `boardTypes` is ignored).
- [x] **Step 3: Implement** the six steps of the design's "Where the type runs in the shared apply".
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS, every existing
  `commands*.test.ts`, `settle*.test.ts` and `validate.test.ts` unchanged.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): the apply refuses what a board's type doesn't allow" -m "On a new write the board's type is asked for every step as sent, as logged and as its undo, so a refused command never lands and the undo of a logged change can never be refused by its type. Value-card links and goals move out of the shared apply into main's settle hooks, in the same order, so main's changes are the same entries as before while another type settles its own way. Replay never asks the type, so a stored log always opens."
  ```

### Task 3: The store holds the registry; boards of a type; frames through the type (storage, server, client)

**Files:**
- Modify: `src/server/store.ts` (`StoreOptions.boardTypes`, default `BUILT_IN_BOARD_TYPES`; `checkBoardTypes` in `open`
  after the canvas check and before `migrateRoles`, inside the `try` that closes the backend; `create(…, { type? })`;
  `applyNow` passes `boardTypes`; `framesOnCanvas` uses `frameSizeOf(board, closedLaneIds(board), this.boardTypes)`;
  `BoardSummary.type` and `list()` fill it), `src/server/canvasStore.ts` (`createBoard` opts gain `type?`, passed to
  `boards.create`), `src/client/canvas/CanvasView.tsx` and `src/client/canvas/BoardController.tsx` (the three
  `boardFrameSize` calls become `frameSizeOf`)
- Test: `src/server/storage/contract.ts` (`describeBackendContract`), `src/server/storage/migrate.buntest.ts`,
  `src/server/store` placement through `src/server/storage/canvas-contract.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `StoreOptions.boardTypes?: BoardTypeRegistry`; `BoardStore.create(id, title, opts: { canvasId?; clusterId?;
  type? })` (`main` or absent: no key; unknown: `CommandError('invalid', 'board type "<id>" is not known')` before any
  write; the new board checked with `validateBoard` and its type's `validate`); `CanvasStore.createBoard(…, opts: { …;
  type? })`; `BoardSummary.type: BoardTypeId`; open refusal `board "<id>" is of type "<type>", which this server does not
  know`.

- [x] **Step 1: Write the failing tests.** In `describeBackendContract` (runs on file, sqlite and, with
  `TEST_POSTGRES_URL`, postgres):
  - `a board stored before PR 7 opens as main, twice, writing nothing` (PR7-RF2, AC 1): seed a board, close, reopen
    twice; `list()` shows `type: 'main'`, the stored board has no `type` key, and version and change count are the same
    after each open.
  - `a strip board keeps its type through commit and reopen` (with `{ boardTypes: stripRegistry }`): created with
    `type: 'test-strip'`, a card created, reopened; `get('strip').type === 'test-strip'`.
  - `a stored unknown type refuses open and releases the lock` (PR7-RF2): a strip board written under `stripRegistry`,
    reopened with the built-ins → rejects with the open message; a further open with `stripRegistry` succeeds.
  - `create refuses an unknown type and writes nothing`; `create with type main stores no key`.
  In `canvas-contract.ts`: `a strip board is placed with its own frame size` (AC 2): on a canvas with a main board, a
  strip board created through `canvases.createBoard` gets a placement whose frame (`frameSizeOf`, 336 × 344) doesn't
  overlap the main board's.
  In `migrate.buntest.ts`: `migrate-storage copies type verbatim` (a strip board's state is deep-equal on the target).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/storage && bun test ./src/server/storage/sqlite.buntest.ts ./src/server/storage/migrate.buntest.ts`.
  Expected: FAIL (`create` ignores `type`; `list()` has no `type`).
- [x] **Step 3: Implement** as in the Interfaces block. Literal `BoardSummary` comparisons in existing tests gain
  `type: 'main'` (found by `bun run typecheck` and the failing assertions); nothing else in them changes.
- [x] **Step 4: Run.** Run: `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server src/client/canvas
  git commit -m "✨ feat(storage): boards of a type, and every stored board read as main" -m "The store takes the registry of board types (the built-ins unless a test brings its own), creates boards of a type and hands the type to every new write. A board stored without a type is a main board by the read rule, so opening writes nothing and a rerun is a no-op; a stored type the server doesn't know stops the open, since running without its rules would let through what it refuses. Placement on the server and frames on the client both take a board's size from its type."
  ```

### Task 4: Every path refuses, and the route creates typed boards (server)

**Files:**
- Modify: `src/server/app.ts` (`POST /api/boards` reads an optional `type`: not a string → 400 `type must be a string`;
  passed to `createBoard`)
- Test: `src/server/app.test.ts`, `src/server/auth/access.test.ts`, `src/server/mcp.test.ts`,
  `src/server/live/socket.buntest.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `stripRegistry` (plan call 3); the access test helpers (`giveRole`, the signed-in requests).
- Produces: `POST /api/boards { id, title, canvasId?, clusterId?, type? }`.

- [x] **Step 1: Write the failing tests.**
  - `app.test.ts` (store opened with `{ boardTypes: stripRegistry }`): `POST /api/boards with type creates a strip
    board` (201, `type: 'test-strip'`); `an unknown type is refused` (400 `board type "nope" is not known`); `a type that
    isn't a string is refused` (400 `type must be a string`); `REST refuses a command the type doesn't allow` (AC 3):
    `relation.add` and `checkIn.start` on the strip board → 400, `error` is the design's message, the board's version is
    unchanged; `undo and redo of a strip change` (PR7-RF3): create two cards, move one past the other, send the change's
    inverse with `undo: true` → 200 and the strip as before the move, then the command again with `undo: true` → 200.
  - `access.test.ts`: `the role check answers before the type` (PR7-RF4): with login on, a VIEWER of the canvas sends
    `relation.add` to a strip board → 403 `your role does not allow this`; a user without access → 404 `board "strip" not
    found`.
  - `mcp.test.ts` (store with `stripRegistry`): `MCP add_relation on a strip board is refused` (AC 3): the tool result is
    an error whose text contains `board "strip" is a "test-strip" board, which does not allow "relation.add"`;
    `list_boards shows each board's type` (`main` and `test-strip`).
  - `socket.buntest.ts` (store with `stripRegistry`): `a shared-text save on a strip board lands` (AC 3, the live path):
    join a card's text, type, leave; the card's title is saved and the change is `via: 'shared-text'`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/app.test.ts src/server/auth/access.test.ts src/server/mcp.test.ts && bun test ./src/server/live/socket.buntest.ts`.
  Expected: FAIL on the route's `type` (the refusal tests over REST and MCP may already pass, since Task 3 wired the
  store: say so in the commit body if they do; they are characterisation of the one choke point).
- [x] **Step 3: Implement** the route change.
- [x] **Step 4: Run.** Run: `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(server): boards of a type over REST, refused commands on every path" -m "POST /api/boards takes a board type, so PR 10 can create story maps and tests can create strip boards through the real route. A command a board's type doesn't allow is refused with the same 400 on REST and in MCP, an undo or redo of an allowed change still goes through, the live socket's shared-text saves keep landing, and a viewer still hears about their role before anything about the board's type."
  ```

### Task 5: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status: a paragraph "PR 7 built: board types": `Board.type` read through `boardTypeOf`, built-in
  types in `src/shared/boardTypes/`, `main` = today's board with value-card settle as its hooks, `COMMAND_OWNER`, the
  refusal message, `StoreOptions.boardTypes`, `test-strip` test-only, `POST /api/boards` `type`, no user-visible
  change), `README.md` (one line for agents and API users: boards have a type, `main` for every board today; the
  refusal), `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (tick PR 7's two items, with a "Built as"
  line and no demo link), `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (the shared `Board.type`
  decision points to the board-types design), `docs/superpowers/specs/2026-11-08-board-types-design.md` ("As built in
  PR 7" for every call that changed while building), `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5
  (stage 5: "PR 7 built: board types")

- [x] **Step 1: Update the docs** as listed. Where building changed a call of this plan or the design, update both in
  this commit and say so in the body.
- [x] **Step 2: Run the full gate.**
  Run: `bun run lint && bun run typecheck && TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run build && E2E_PORT_OFFSET=340 bun run e2e`.
  Expected: all PASS, the Postgres contracts and the performance specs included, with no e2e spec edited.
- [x] **Step 3: Check the production client** with the React tracks on: serve `bun run build` from the API and run
  `E2E_PORT_OFFSET=340 E2E_BASE_URL=http://localhost:4361 E2E_REACT_TRACKS=on bunx playwright test e2e/performance.spec.ts e2e/performance-canvas.spec.ts e2e/performance-crowd.spec.ts --project=chromium`.
  Expected: PASS within the 50 ms p95 budget. A failure is fixed at its cause in a `⚡ perf(client)` commit (for
  example, `frameSizeOf` called outside its memo), never a raised number.
- [x] **Step 4: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs: board types (PR 7)" -m "Records what PR 7 built: a type on every board, main for all of today's, with the contract PRs 8 to 10 plug into (allowed commands, write checks, settle passes, validation, frame size and cross-board consents), refusals on every path, and the calls made where the issue was open. There is no demo: nothing a user sees changed."
  ```

---

## Self-review

- **Spec coverage:** the contract, registry, `main`, `test-strip`, `Board.type` shape (Task 1); the apply's six steps,
  the refusal messages, replay untouched, `main`'s hooks (Task 2); storage, the open check, creation of typed boards,
  frames on both sides, `BoardSummary.type` (Task 3); REST creation, refusal on REST, undo/redo, MCP and the socket,
  roles first (Task 4); docs, gate and the production budget (Task 5).
- **Roadmap PR 7 items:** `Board.type` with a type registry and `main` unchanged, proven by the existing suites (Tasks
  1–3, 5); commands refused server-side and a test-only second type (Tasks 2, 4).
- **Acceptance criteria:** each of #15's three maps to named tests (the table above).
- **Type consistency:** `BoardTypeId`, `Consent`, `BoardTypeLayout`, `CrossBoardRules`, `BoardType`,
  `BoardTypeRegistry`, `BOARD_TYPE_ID`, `MAIN_BOARD_TYPE`, `COMMAND_OWNER`, `REQUIRED_COMMANDS`, `boardTypeRegistry`,
  `BUILT_IN_BOARD_TYPES`, `boardTypeOf`, `typeAllows`, `stepTypes`, `frameSizeOf`, `crossBoard`, `mainBoardType`,
  `checkValueCardLinks`, `STRIP`, `packStrip`, `stripBoardType`, `stripRegistry`, `ApplyContext.boardTypes`,
  `StoreOptions.boardTypes`, `checkBoardTypes`, `BoardSummary.type` are named the same wherever used.
- **Values match the spec:** `BOARD_TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/`; the four required commands; strip packing at
  20 + i × 220, 20; strip frames 336 × 344 empty and 776 × 344 with three cards; code `invalid` (400) and the design's
  messages.
- **Review Focus:** each of PR7-RF1..4 has a named test in its owning task.
- **Proportion:** interfaces, rules and assertions only; no function bodies. No demo task (plan call 2).
