# PR 9: Linked Clones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One card shown on two boards of one canvas (#16). The owning board holds the card; a host board holds a linked
clone: where the card sits there (lane, column, position). Both show the same title, status and fields; an edit on
either board is one change on the owner, live on both, attributed to its actor, with a reference entry in the host's log
committed in the same `commitMany`; a card deleted on its owner leaves a greyed placeholder on the host that the owner's
undo heals; changing the card needs EDITOR (or ADMIN) of the owner's cluster wherever it is shown, otherwise it is
read-only (#16's four acceptance criteria). Dangling clones never crash (roadmap Review Focus 3).

**Architecture:** Pure clone logic in `src/shared/clones.ts` (the `Clone` type, `cloneErrors`, the five host-board
commands `clone.add/move/remove/restore/noted`, `placedItems`, `cloneEnd` over PR 8's `linkEnd`), routed by the shared
`applyCommand` switch; geometry (lanes, columns, layout fits, `placement.ts`) counts clones as taken room. The needs
join `BOARD_COMMAND_ACTIONS`; the board-type registry gains the "types taking clones" rule. Storage gains
`StorageBackend.commitMany` on file (a journal under `_commits/`), SQLite and Postgres. `BoardStore` keeps a clone
index, hands `clone.add` a synchronous `cloneSource`, and retries a write that touches a cloned card as a write across
boards in the canvas queue, holding the owner's and the hosts' queues and committing the owner change with one
`clone.noted` per host through `commitMany`. MCP gets `src/server/mcp/cloneTools.ts` and card tools that follow a clone
to its card. The client gets pure derivation (`src/client/canvas/clones.ts`), clone nodes in `useCardNodes`, the marks
and placeholder in `CardNode`, clone tiles on the Far layer, an owners tier in `boardsInView` plus catch-up on
`clone.noted`, gestures routed to the owner, cross-board drops that make clones, and the modal's clone header, Remove
and "Also on" list.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono, Bun WebSocket, SQLite (`bun:sqlite`), Postgres,
Vitest, `bun test`, Playwright, ffmpeg (demo only), Biome.

**Spec:** `docs/superpowers/specs/2026-11-09-linked-clones-design.md` (the source of truth for this PR, with its "Calls
made by the designer" 1–28). Roadmap: `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 9 and Review
Focus 3. Builds on PR 8 (`CardRef`, `linkEnd`, the restore-only-what-was-logged rule, `useLinkActions`'s pattern, the
`perfl` precedent, `e2e/access-helpers.ts`), PR 7 (`crossBoard`, `COMMAND_OWNER`, `boardTypeRegistry`, `test-strip`), PR
5 (`BOARD_COMMAND_ACTIONS`, `loginWrite`, `useBoardAccess`, `deniedMessage`), PR 2 (`nodeId`, `boardsInView`,
`FarLayer`, `withCanvas` and the lock order), stage 1 (`checkRestore`, `planDrops`, `placeCard`).

## Calls made (decisions the design leaves open)

The design's calls 1–28 apply. Plan-level ones:

1. **Ports:** every e2e command runs with `E2E_PORT_OFFSET=360` (API 4381, web 5534, access API 4392, access control
   4393, access web 5540); the production check uses `http://localhost:4381`.
2. **`clones.spec.ts` runs in the `access` project.** `playwright.config.ts`: the `access` project's `testMatch` gains
   `'clones.spec.ts'` and `chromium`'s `testIgnore` gains it. `performance-clones.spec.ts` runs in `chromium` (login
   off).
3. **Test ids** the e2e uses: `clone-mark-<clone id>`, `also-on-<cardId>` (the owner's "Also on"),
   `clone-gone-<clone id>`, `clone-remove-<clone id>`, `card-clone-header`, `card-clone-remove`,
   `card-clones`, `card-clone-<hostId>/<cloneId>`, `card-clone-remove-<hostId>/<cloneId>`, and the existing
   `cardNode(page, boardId, id)` (`nodeId` of the host and the clone id), the board notice line, `link-*` untouched.
4. **e2e helpers** go in `e2e/access-helpers.ts`: `addClone(page, hostId, clone)` (`clone.add` over REST as the
   signed-in page, answering the change), `boardChanges(page, boardId, afterSeq?)` (the board log), `boardOf(page,
   boardId)`, `dropOnBoard(page, from: { board, card }, to: { board, lane })` (drags the card node at Close to the
   middle of that lane of the other board's frame, pausing on the way so React Flow sees a drag).
5. **No literal-doc churn:** `Board.clones` is optional, so no test literal changes (unlike `links: []` in PR 8). A new
   `Command` union member may surface in exhaustive `switch`es and `Record<Command['type'], …>` tables (`COMMAND_OWNER`,
   `BOARD_COMMAND_ACTIONS`, any client table): `bun run typecheck` finds them; each gets its line in the task that adds
   the commands (Tasks 1–2).
6. **Pre-flight lessons kept:** characterisation tests expected to pass at once say so; every zoom or Fit waits on
   `cameraSettled`; the performance specs never retry; ids in e2e are unique per test; a failing e2e is a bug in the
   task that built the behaviour, fixed in its own commit there, never a looser assertion. New tests go in their own
   describe blocks (and, server-side, their own stores); the shared setup of existing suites stays unchanged (rule F11;
   the one additive seed of Task 10 is design call 27). **One existing test changes on purpose (preflight F2):**
   `e2e/canvas-boards.spec.ts:397` "a card dropped on another board snaps back" makes exactly the drop call 25
   redefines, so Task 8 rewrites it, in its own commit, as "a card dropped on another board's lane places a linked clone
   there and snaps back", and adds "a card dropped between boards snaps back" beside it. No other existing test changes.
7. **Mutation checks.** Each test named in the Review Focus list says, in its step, which one-line break of the code it
   catches ("Mutation check: …"). A reviewer can delete that line of the implementation and watch exactly that test
   fail. A test that passes with its feature removed is rewritten, not kept.

## Global Constraints

- The server is the only writer; every change lands in a change log with an actor (person, agent on request, agent
  self-initiated) and its principal under login. Writes are validated and atomic; ids are stable. An edit of a cloned
  card is one change on its owner plus one `clone.noted` per host, committed together or not at all.
- Roles (PR 5): changing a clone's card needs `write` on the owner (it is sent there); `clone.add/move/remove/restore`
  need `write` on the host; `clone.noted` is the server's only (`manageCanvas` in the table, and refused on every
  route). `BOARD_COMMAND_ACTIONS` stays a record over every command type and fails closed. Login off: everyone may do
  everything.
- The undo flag is the client's: nothing a client carries is trusted on undo beyond what the server's log recorded.
  `clone.restore` must equal the latest logged removal (`checkRestore`); a sent `createdBy` is refused; `clone.noted` is
  never accepted from a client.
- Nothing cascades between documents: a deleted card leaves its clones dangling; undoing the deletion heals them.
- Lock order: a canvas queue turn may wait on, and hold several, board queues of its canvas; a board queue turn never
  waits on another queue. The canvas apply and `clone.add` read other boards through synchronous `BoardStore` getters.
- Every storage backend and `migrate-storage` carry clones and reference entries; data from before PR 9 opens unchanged
  and nothing is written at open.
- Performance: p95 frame time under 50 ms at 1,000 cards per board with three such boards in view, separately with 19
  simulated users, with two boards and 300 links, and (new) with two 1,000-card boards and 300 clones. A failing budget
  means fixing the cause, never raising the number.
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at the
  pointer, ⌘Z undoes; on a clone they act on its card. No dialog in any clone flow; marks never take pointer events.
- English everywhere; 24-hour times. Commits: `✨ feat(scope): …` (or `♻️ refactor`, `🐛 fix`, `✅ test`, `📝 docs`, `🔧
  chore`, `⚡ perf`), the body says why, no Co-Authored-By trailers, and every message ends with the line
  `Claude-Session: <session url>`.

## Acceptance criteria → tests

| #16 criterion | Tests |
|---|---|
| AC 1: a card shown on two boards shows the same title, status and fields on both | Task 9 `a clone shows its card's title, status and fields on both boards`; Task 6 `cloneViews gives the owner's card at the clone's place`; Task 7 `a clone reads its owner's statuses and fields`; Task 5 `get_board lists clones with their card` |
| AC 2: an edit on either board is one change, visible live on both, attributed to the actor | Task 9 `an edit through the clone is one change on the owner, live on both boards and noted on the host`; Task 4 `an edit of a cloned card commits the owner change and one reference entry per host as one`; Task 3 `commitMany is all or nothing`; Task 8 `gestures on a clone go to the owner` |
| AC 3: deleting the card on its owning board shows a "deleted" placeholder on the other; undo restores it | Task 9 `deleting the card on its owner leaves a placeholder on the host, and undo restores the clone`; Task 1 `cloneEnd reports card-gone and board-gone and never throws`; Task 4 `deletion and undo leave and heal a placeholder`; Task 7 `a gone card draws the placeholder` |
| AC 4: editing a clone needs EDITOR (or ADMIN) on the owning board's cluster; otherwise it is read-only, wherever it is shown | Task 9 `changing a clone's card needs EDITOR of the owner's group, wherever it is shown`; Task 4 `who may change a clone's card and who may move it`; Task 5 `the card tools follow a clone with the owner's roles`; Task 8 `a clone is read-only by its owner's role and movable by its host's` |

## Review Focus

Numbered `PR9-RF1..6` for this plan; the roadmap's Review Focus 3 is PR9-RF2.

- **PR9-RF1: `commitMany` and the lock order.** Expected: the owner change and its reference entries commit together or
  not at all on every backend; a file journal rolls forward and never doubles a line; a write on an uncloned card takes
  the old path; two writes on two boards each cloning the other's card both land (no deadlock); a demotion before the
  turn is honoured on the retried write. Tests: Task 3 (`commitMany is all or nothing: a commitMany failing on its
  second write rolls back the first` on SQLite and Postgres, `a commitMany interrupted after its journal is rolled
  forward on reopen`, `a commitMany failing before the journal's rename writes nothing`, `a journal whose second append
  fails stays …`, `a journal already applied is removed without doubling`, and the refusals `a stale seq refuses the
  whole` and `commitMany refuses a missing document and commits none`), Task 4 (`an edit of a cloned card commits …`, `a
  failing commitMany leaves every board as it was`, `writes on two boards cloning each other's cards don't deadlock`,
  `an uncloned card's edit is a plain commit`, `a write on a cloned card keeps its order …`, `a reroute inside a canvas
  turn is refused`).
- **PR9-RF2: Dangling clones** (roadmap Review Focus 3). Expected: a clone whose card is deleted (or whose board isn't
  on the canvas) draws a placeholder, is listed as gone, never throws; it can be removed; undoing the deletion heals it
  with no clone change; a clone can be restored dangling. Tests: Task 1 (`cloneEnd reports card-gone and board-gone and
  never throws`, `a restore of a dangling clone succeeds`), Task 4 (`deletion and undo leave and heal a placeholder`),
  Task 5 (`get_board reports a gone clone`), Task 6 (`cloneViews draws a placeholder only for a loaded board`), Task 9
  (AC 3).
- **PR9-RF3: Roles.** Expected: the card through a clone needs `write` on the owner wherever it is shown; the clone's
  place needs `write` on the host; `clone.noted` is nobody's; the client switches gestures by those two roles. Tests:
  Task 2 (`clone commands need write on the host`, `clone.noted fails closed`), Task 4 (`who may change a clone's card
  and who may move it`), Task 5, Task 8 (`a clone is read-only by its owner's role and movable by its host's`), Task 9
  (AC 4).
- **PR9-RF4: Undo, redo and restore.** Expected: every clone step undoes exactly; redo of an undone `clone.add` restores
  the same clone; a restore is accepted only as the exact inverse of the latest logged removal; a sent `createdBy` or a
  `clone.noted` is refused even with the undo flag; edits through a clone undo on the owner, during a check-in walk too.
  Tests: Task 1 (`inverses undo exactly`, `a sent createdBy is refused`), Task 2 (`checkNewBoardWrite refuses
  clone.noted`), Task 4 (`the restore only as the inverse of a logged removal`, `clone.noted is refused on every route,
  undo included`), Task 9 (`undo and redo of clones and of edits through them, during a check-in walk`).
- **PR9-RF5: Culling, identity and the frame budget.** Expected: clone nodes are culled card nodes; an owner change that
  touches no cloned card changes no clone node; marks and the "Also on" set keep identity; the budget holds with 300
  clones and a writer on the owner. Tests: Task 6 (`cloneViews keeps view identity …`), Task 7 (`an owner change that
  touches no cloned card keeps every clone node's identity`), Task 10, Task 12.
- **PR9-RF6: Meeting gestures through clones.** Expected: ⌥-click and ⌃-click on a clone (on its mark too) act on the
  card through the owner; N over a clone creates a card on the host; the placeholder's Remove doesn't steal a gesture
  from a neighbouring card; no dialog. Tests: Task 8 (`gestures on a clone go to the owner`, `marks take no pointer
  events`), Task 9 (`meeting gestures on a clone and its mark`).

---

### Task 1: Clones in the board, their commands, geometry and the resolver (shared)

**Files:**
- Create: `src/shared/clones.ts`
- Modify: `src/shared/types.ts` (`Board.clones?`; the `Command` union gains `clone.add`, `clone.move`, `clone.remove`,
  `clone.restore`, `clone.noted`), `src/shared/commands.ts` (`ApplyContext.cloneSource?`; the switch routes `clone.*` to
  `applyCloneCommand`; `cardOf` names a clone; `lane.growUp` moves clones; `lane.delete` refuses clones;
  `checkLayoutFits` and the column and `config.update { zones }` refusals count clones through `placedItems`),
  `src/shared/columns.ts` (zone commands move clones with their column), `src/shared/layout.ts` (content and column
  widths count clones), `src/shared/placement.ts` (`placeCard` treats clones as taken; `planDrops` emits `clone.move`
  for clone ids; `planClones(host, drops: { of: CardRef; rect: Rect }[], closed?)` gives the lane growth plus
  `clone.add`s), `src/shared/validate.ts` (appends `cloneErrors`), `src/shared/boardTypes/registry.ts` (`COMMAND_OWNER`
  gains the five as `'core'`), `src/shared/permissions.ts` (the five `BOARD_COMMAND_ACTIONS` lines: `clone.add`,
  `clone.move`, `clone.remove`, `clone.restore` as `write`, `clone.noted` as `manageCanvas`; the record is exhaustive,
  so Task 1's own typecheck needs them: F7). `applyCommand` skips `registerActor` for `clone.noted` (F1);
  `touchesLayout` counts the four host commands (F20)
- Test: `src/shared/clones.test.ts`, `src/shared/placement.test.ts` (a new `describe`), `src/shared/columns.test.ts` (a
  new `describe`)

**Interfaces:**
- Consumes: `CommandError`, `Stamp`, `Board`, `Card`, `CardRef`, `linkEnd`, `LinkEnd` (`links.ts`), `BOARD_ID`,
  `crossBoard`, `BoardTypeRegistry`, `boardTypeOf`, `placeCard`, `zoneAt`.
- Produces, in `src/shared/clones.ts`: `Clone`, `CLONE_ID = /^[A-Za-z0-9_-]{1,128}$/`, `MAX_CLONES = 500`,
  `clonesOf(board)`, `cloneErrors(board): string[]`, `placedItems(board): { id; laneId; zoneId; x; y }[]` (cards, then
  clones), `CloneSource` (the `ApplyContext.cloneSource` result: `{ boardType; card: 'card' | { cloneOf: CardRef } |
  'missing' } | null`), `applyCloneCommand(board, cmd, ctx): Outcome` with the design's phrases, resolved and inverses,
  `cloneEnd(clone, boardOf, cardOf?): LinkEnd` (passes `linkEnd`'s third `cardOf` argument through, for the client's
  cached id maps: F22). In `placement.ts`: `planClones`. The four host commands answer `cardIds: [cloneId]`;
  `clone.noted` answers its `cloneIds`.

- [x] **Step 1: Write the failing tests.** In `clones.test.ts`, on boards made with `createBoard` plus a `cloneSource`
  stub answering for an owner board `own` (`main`) with cards `c1`, `c2` and a clone `k9` of `x/c1`:
  - `cloneErrors refuses a bad or duplicate id (a card's id included), a 501st clone, of on the board itself, the same
    of twice, a missing lane or column, non-finite x or y, and a missing createdBy`.
  - `clone.add fills the whole clone and its inverse removes it`: without `x`/`y` it lands at `placeCard`'s free spot
    (clear of a card already there), without `zoneId` in the column under its x; `createdBy` is the actor and `now`.
  - `clone.add refuses` each of: a sent `createdBy`, a malformed `of`, `of` on this board, no `cloneSource` with
    `boardTypes` given (`clone sources can't be checked here`), a source board off the canvas (null), a missing card, a
    card that is a clone there (naming the card to clone), a type pair `crossBoard` refuses (`stripRegistry`: a
    `test-strip` host), a second clone of the same card, a 501st, an id a card holds, a missing lane, each with the
    design's phrase and code. Mutation check: dropping the `cloneSource` guard makes the fail-closed case pass silently.
  - `a sent createdBy is refused` (PR9-RF4), also with `skipReactions: true` (the undo flag changes nothing here).
  - `clone.move and clone.remove refuse a missing clone; clone.remove's inverse is the whole clone`.
  - `the four host commands report the clone as touched and run the layout check` (F20): each answers `cardIds:
    [cloneId]`; a `clone.move` below the lane's bottom is refused by `checkLayoutFits`. Mutation check: dropping them
    from `touchesLayout` lets the move through.
  - `a clone.add on a host with value cards and settle on adds no settle step` (F27, characterisation).
  - `clone.restore is refused when the host already shows that card` (F17): remove `k1` (a clone of `own/c1`), add `k2`
    of the same card, then restore `k1` → conflict `card "c1" of board "own" is already on this board: "k2"`, before
    `validateBoard` speaks.
  - `clone.restore puts the clone back exactly and skips the source checks` and `a restore of a dangling clone succeeds`
    (PR9-RF2: `cloneSource` says `missing`; it is restored as it was). The logged-removal rule itself is the store's
    (`checkRestore`, Task 4).
  - `inverses undo exactly` (PR9-RF4): for each of add, move, remove, restore, and a batch of two adds, apply then the
    inverse gives a board deep-equal to the start, the `clones` key gone after the last clone. Mutation check: leaving
    `clones: []` behind fails it.
  - `replay accepts the resolved clone without a source and with its logged createdBy` (F16: no `boardTypes`, no
    `cloneSource`, the logged `clone.add` carrying `createdBy` lands as logged). Mutation check: refusing `createdBy`
    regardless of `boardTypes` fails it.
  - `clone.noted changes nothing but the version's input and refuses an unknown clone on a new write`; on replay it
    never refuses; its inverse is null and its `cardIds` are its `cloneIds`.
  - `clone.noted with an actor off the host's roster changes nothing but the version` (F1): a person not in the host's
    `people` and an agent not in its `agents`, each on a new write and on replay: no refusal, `people` and `agents`
    unchanged. Mutation check: restoring `registerActor` for it fails the test.
  - `cardOf names the card a clone shows`: `card.setStatus` on the host with `cardId: 'k9'` → `card "k9" is a linked
    clone of card "c1" on board "x": change it on that board` (invalid).
  - `cloneEnd reports card-gone and board-gone and never throws` (PR9-RF2): whole → `card`; after `card.delete` of the
    owner card → `card-gone`; owner absent from the lookup → `board-gone`; after `card.restore` whole again.
  - Geometry: `lane.growUp moves a lane's clones with its cards`; `lane.delete refuses a lane that holds clones`; `a
    lane can't shrink under a clone`; in `columns.test.ts` `clones move with their column on zone.update width,
    zone.move and zone.remove`; in `placement.test.ts` `placeCard keeps clear of clones`, `planDrops turns a dropped
    clone into clone.move` and `planClones grows the lane and adds a clone where it was let go, and snaps back outside
    every lane`.
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/shared/clones.test.ts src/shared/placement.test.ts src/shared/columns.test.ts`.
  Expected: FAIL (`src/shared/clones.ts` missing).
- [x] **Step 3: Implement** as in the Interfaces block. The apply never mutates its inputs; thrown non-`CommandError`s
  become `malformed command`, as everywhere in `applyCommand`.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS (every existing suite
  unchanged: clones are absent from every existing board).
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): linked clones on a host board" -m "A card shown on a second board needs a place there without a second card, so the host board holds a clone: the owning card's reference and its lane, column and position. clone.add, clone.move, clone.remove and clone.restore each change one clone and undo exactly; whether the card exists is checked when the clone is made, never after, so a deleted card leaves its clones dangling and undoing the deletion heals them. Lanes, columns, layout fits and drop planning treat a clone as taken room, and a card command naming a clone says which board owns the card."
  ```

### Task 2: Needs, the server-only reference entry and the board-type rule (shared)

**Files:**
- Modify: `src/shared/views.ts` (`checkNewBoardWrite` refuses `clone.noted`, alone or as a batch step: `"clone.noted" is
  written by the server only`), `src/shared/boardTypes/registry.ts` (`boardTypeRegistry` refuses a type whose
  `cloneFrom` isn't `[]` and that doesn't allow `clone.move`, `clone.remove`, `clone.restore` and `clone.noted`: `board
  type "<id>" takes clones, so it must allow "<command>"`; asked through `typeAllows(type, c)` for each, never
  `type.commands.includes`, which on `main`'s `'core'` is a string search: F18; `CLONE_HOST_COMMANDS` exported). The
  `BOARD_COMMAND_ACTIONS` lines are Task 1's (F7); `permissions.ts` gets no edit here
- Test: `src/shared/permissions.test.ts`, `src/shared/views.test.ts`, `src/shared/boardTypes/registry.test.ts`

**Interfaces:**
- Consumes: Task 1's command types and `BOARD_COMMAND_ACTIONS` lines; `typeAllows`.
- Produces: `CLONE_HOST_COMMANDS = ['clone.move', 'clone.remove', 'clone.restore', 'clone.noted'] as const`.

- [x] **Step 1: Write the failing tests:** `clone commands need write on the host` (PR9-RF3: `boardCommandNeeds` of
  each, and of a batch of a `card.move` and a `clone.move`, is `write` on the board; mutation check: mapping
  `clone.move` to `read` fails it; these pass at once since Task 1 added the lines, so they are characterisation);
  `clone.noted fails closed` (alone and as a batch step: `manageCanvas`); `checkNewBoardWrite refuses clone.noted`
  (PR9-RF4: alone and inside a batch, with the phrase; mutation check: removing the batch scan lets a batched note
  through); `a type taking clones must allow what the store and undo need` (a type with `cloneFrom: ['main']` missing
  `clone.restore` is refused with the phrase; with all four and without `clone.add` it is accepted); `main is unchanged
  by the clone rule` (F18, C4: `boardTypeRegistry(mainBoardType)` is accepted and `main`'s definition is not edited;
  mutation check: a `commands.includes` check refuses it); `every board command type has a need and an owner` (existing
  records, now covering `clone.*`; passes once the lines exist).
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/shared/permissions.test.ts src/shared/views.test.ts src/shared/boardTypes/registry.test.ts`.
  Expected: FAIL.
- [x] **Step 3: Implement** `checkNewBoardWrite`'s refusal and the registry rule; the action lines came with Task 1.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): who may place, move and remove a clone" -m "A clone's place is its host board's layout, so placing, moving, removing and restoring one needs EDITOR there, while its card stays the owning board's. The reference entry a host gets for each change of a cloned card is written by the server alone: it is refused on every route and inside batches, and its table line fails closed. A board type that takes clones must allow the clone steps the store and undo write, but may leave out clone.add to make clones only through its own flow."
  ```

### Task 3: `commitMany` on every backend

**Files:**
- Modify: `src/server/storage/backend.ts` (`DocWrite`, `StorageBackend.commitMany`), `src/server/storage/file.ts` (the
  journal under `_commits/`, the version map it checks against, the roll-forward in `open()` before the board scan, a
  test-only `afterJournal?: () => Promise<void>` constructor option), `src/server/storage/sqlite.ts`,
  `src/server/storage/postgres.ts` (one transaction with `UPDATE … WHERE id = $ AND version = $`),
  `src/server/storage/contract.ts` (a new, additive `describe('commitMany')` in `describeBackendContract`; its existing
  tests, the replay test included, stay unchanged: F12), `src/server/storage/migrate.buntest.ts`,
  `src/server/storage/sqlite.buntest.ts` and `src/server/storage/postgres.buntest.ts` (a mid-transaction trigger test
  each: F3)
- Test: `src/server/storage/file.test.ts` (a new `describe('the commit journal')` and the clone replay test), the
  backend contract on file, SQLite and Postgres, `sqlite.buntest.ts`, `postgres.buntest.ts`, `migrate.buntest.ts`

**Interfaces:**
- Consumes: `ChangeEntry`, `CanvasChangeEntry`, `SnapshotWrite`, `writeAtomic`, `appendToLog`, the `broken` set.
- Produces: `type DocWrite = { kind: 'board'; id; change: ChangeEntry; state: Board; snapshot?: SnapshotWrite } | {
  kind: 'canvas'; id; change: CanvasChangeEntry; state: CanvasDoc }`; `commitMany(writes: readonly DocWrite[]):
  Promise<void>` with the design's refusals and phrases. The file backend's version map is filled at
  `open()`/`openCanvases()` and kept by `createBoard`, `commit`, `createCanvas`, `commitCanvas` and `commitMany` (it
  tracks none today, so a `commitMany` after a plain `commit` would read as stale otherwise: F11).

- [x] **Step 1: Write the failing tests.** In the contract's `describe('commitMany')`, each on its own fresh backend:
  - `commitMany commits two boards and a canvas as one, and reopen shows all three` (versions, logs, states).
  - `commitMany refuses a missing document and commits none` (a test of the refusal, not of atomicity: F3): a write for
    board `a` then one for a board that doesn't exist → rejects `not_found`, and after reopen `a` is at its old version
    with its old log.
  - `a stale seq refuses the whole` (a test of the refusal: F3): the second write's seq is the stored version, not + 1 →
    `conflict`, nothing committed.
  - `a document written twice is refused` and `an empty list is refused` (`invalid`, nothing written).
  - `one write is the same as commit` (characterisation: logs and state equal those of `commit`).
  - `a commitMany after a plain commit of the same board is not stale` (F11: the version map follows `commit`).
  **Atomicity, per backend (F3, PR9-RF1):** in `sqlite.buntest.ts` `commitMany is all or nothing: a commitMany failing
  on its second write rolls back the first`: install `CREATE TRIGGER … BEFORE INSERT ON changes WHEN NEW.board_id = 'b'
  BEGIN SELECT RAISE(ABORT, 'boom'); END`, call `commitMany([a, b])`: it rejects; after reopen `a` keeps its version,
  log and state. In `postgres.buntest.ts` the same with a `plpgsql` trigger function (skipped without
  `TEST_POSTGRES_URL`, as the other Postgres tests). Mutation check: committing the writes in separate transactions
  leaves `a` at the new version. In `file.test.ts` `describe('the commit journal')`: `a commitMany interrupted after its
  journal is rolled forward on reopen` (PR9-RF1, the file backend's atomicity proof: `afterJournal` throws; the call
  resolves, per the design; reopen holds both lines once, the journal is gone); `a commitMany failing before the
  journal's rename writes nothing` (F3: a failure injected before the rename: `a`'s log and state untouched, no journal
  left); `a journal whose second append fails stays, the board is refused until reopen, and reopen holds both lines
  once` (F11: the journal outlives a partial failure; mutation check: deleting the journal in a `finally` loses `b`'s
  line); `file replay of clone.add, clone.move, clone.remove, clone.restore and clone.noted gives the same board`
  (characterisation, new here rather than in the contract: F12); `a journal already applied is removed without doubling`
  (both lines already in the logs: reopen leaves each log with one copy); `a journal that disagrees with a log refuses
  open and releases the lock` (a reopen after fixing it succeeds). In `migrate.buntest.ts`: `clones and reference
  entries are copied and a rerun is identical` (characterisation).
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/server/storage && bun test ./src/server/storage/sqlite.buntest.ts ./src/server/storage/postgres.buntest.ts`.
  Expected: FAIL (`commitMany is not a function`).
- [x] **Step 3: Implement** as in the design ("`StorageBackend.commitMany`"). The file backend checks every write
  against its version map before writing the journal. It deletes the journal only after every line and state file was
  written; on any failure after the rename, every document of the journal whose line isn't certainly appended goes into
  `broken` unconditionally (not `appendToLog`'s truncate-then-reject), the failure is logged, the call doesn't reject,
  and the journal stays for the next `open()` (F11). The roll-forward runs inside `open()` before the board scan and
  covers canvas writes too; snapshots need nothing (`restoreSnapshots` rebuilds them).
- [x] **Step 4: Run.** Run:
      `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS, the Postgres contract included.
- [x] **Step 5: Commit**
  ```bash
  git add src/server/storage
  git commit -m "✨ feat(storage): commitMany, several documents committed as one" -m "An edit of a cloned card is a change on its owning board and a reference entry on every board that shows it, and a reader must never see one without the other. commitMany commits board and canvas changes together or not at all: one transaction on SQLite and Postgres, and on files a journal renamed into place as the commit point, rolled forward when the store opens and never applied twice. A stale version, a missing document or a document named twice refuses the whole before anything is written."
  ```

### Task 4: The store: the clone index, the source, writes across boards and REST

**Files:**
- Modify: `src/server/store.ts` (the clone index built in `open` and updated after commits whose steps add, remove or
  restore a clone; `clonesOfCard(boardId, cardId)`; `cloneSource(canvasId, ref)` behind `ctx.cloneSource`; `applyNow`
  ends its turn with an internal reroute when the change touches a cloned card and it holds no hosts; `apply` retries it
  through `canvasStore.withCanvas` as `applyAcross`; `applyAcross` holds the owner's and the hosts' queues, applies,
  builds one `clone.noted` per host through `applyCommand` with the host's `boardTypes`, calls `backend.commitMany`,
  then updates memory, the index and listeners; `checkStep` in `checkRestore` pairs `clone.restore` with
  `clone.remove`), `src/server/canvasStore.ts` (`withCanvas`'s comment: the new lock order)
- Create: `src/server/clones.test.ts`
- Test: `src/server/clones.test.ts`, `src/server/app.test.ts` (unchanged, must stay green)

**Interfaces:**
- Consumes: Tasks 1–3; `loginWrite`, `createAuthorize`, the test harness of `src/server/links.test.ts` (groups `team-a`
  owning board `a`, `team-b` owning `b`).
- Produces: `BoardStore.clonesOfCard(boardId, cardId): readonly { boardId: Id; cloneId: Id }[]` (no copy);
  `BoardStore.cloneSource(canvasId, ref): CloneSource`; private `prepare(state, cmd, actor, opts)` (the JSON copy,
  `checkRestore`, `check`, the check-in id rule, `applyCommand`, `usedCheckInIds`, the `ChangeEntry`) and `finish(…)`
  (memory, index, listeners), shared by the plain and the across path (F4); the board turn's `{ rerouted:
  Promise<Applied> }` marker, which never reaches a caller.

- [x] **Step 1: Write the failing tests** in `clones.test.ts` (its own stores, users and canvas per test, login on
  except where said):
  - `an edit of a cloned card commits the owner change and one reference entry per host as one` (AC 2, PR9-RF1): `a/c1`
    cloned on `b` and `c`; Erin's `card.setStatus` on `a` → `a`'s log ends with it (actor and principal Erin); `b` and
    `c` each end with one `clone.noted { owner: { boardId: 'a', seq, command: 'card.setStatus' }, cloneIds }` with the
    same actor, principal and `at`, `inverse: null`, `cardIds` the clone ids, and `checkInId` the host's running
    check-in (one is started on `b`). Mutation check: skipping the reroute (committing in the owner's turn) leaves `b`
    without its entry.
  - `an uncloned card's edit is a plain commit` (PR9-RF1): no host log grows, `commitMany` is not called (a spy
    backend).
  - `a failing commitMany leaves every board as it was` (PR9-RF1): a backend whose `commitMany` rejects; the apply
    rejects; owner and hosts keep their versions in memory and in `changes()`; the next edit lands normally.
  - `writes on two boards cloning each other's cards don't deadlock` (PR9-RF1): `a/c1` on `b` and `b/c1` on `a`; 20
    interleaved edits of both sent at once all land within 5 s, each with its reference entry. Mutation check: taking
    the hosts' queues from the owner's board turn hangs it (F23).
  - `a write on a cloned card keeps its order after an earlier write on it`: a title edit then a status change sent back
    to back both apply, in order. Mutation check: deferring the enqueue by one `await` before `withCanvas` reorders the
    log (F4).
  - `a reroute inside a canvas turn is refused` (F19): a test-only path that asks for a reroute from inside `withCanvas`
    throws the internal error instead of hanging.
  - `who may change a clone's card and who may move it` (AC 4, PR9-RF3): Hal, EDITOR of `team-b` only: `card.setStatus`
    on `a` → 403; `clone.move` on `b` → lands. Olga, EDITOR of `team-a` only: `card.setStatus` on `a` → lands (with its
    `b` entry), and `b`'s `people` and `agents` are unchanged (F1); `clone.move` on `b` → 403. A VIEWER: both 403.
    `card.setStatus` sent to `b` naming the clone → 400 with the `cardOf` message.
  - `a demotion before the turn is honoured on a retried write` (PR9-RF1): Olga is removed from `team-a` while her edit
    of a cloned card waits behind a slow canvas write; it is refused 403 and no board's log grew. Discriminator (F23, PR
    8 F12): the test asserts Olga is still EDITOR when her edit is sent and the canvas write is gated, so the refusal
    can only come from the retried turn's check.
  - `the restore only as the inverse of a logged removal` (PR9-RF4): remove a clone, POST the inverse with `undo: true`
    → restored; again → 409 `restore must match a recorded deletion`; a restore with a changed `x` → 409. Mutation
    check: dropping the `clone.restore` branch of `checkStep` lets the second POST through (F23).
  - `clone.noted is refused on every route, undo included` (PR9-RF4, F13): as the SUPERADMIN admin (and once with login
    off), REST with and without `undo`, alone and as a batch step → 400 `"clone.noted" is written by the server only`;
    as an EDITOR → 403 from the guard (`manageCanvas`) first; once through `store.apply` directly → the same 400; no log
    grew. (MCP has no tool that sends a raw command.)
  - `deletion and undo leave and heal a placeholder` (AC 3, PR9-RF2): deleting `a/c1` writes `clone.noted` on `b` with
    `command: 'card.delete'`; `b`'s clone is still there; `cloneEnd` says `card-gone`; the deletion's undo
    (`card.restore`, `undo: true`) writes another entry and `cloneEnd` says `card` again; the clone was never changed.
    Mutation check: cascading a `clone.remove` from `card.delete` fails "the clone was never changed" (F23).
  - `clone.add reads its source in the turn`: cloning a card deleted a moment before → 404 `card "c1" is not on board
    "a"`; cloning onto a board on another canvas → 404; naming a board that doesn't exist → the same 404 text as for one
    on another canvas (no existence oracle: F23).
  - `login off: clones work for everyone` (characterisation).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/clones.test.ts`. Expected: FAIL (`clone
      sources
  can't be checked here`, since the store doesn't fill `cloneSource` yet).
- [x] **Step 3: Implement** as in the design ("The store: who holds which queue"). **The hand-over (F4):** the board
  turn runs `prepare`; when the change touches a cloned card and it holds no hosts, it calls
  `canvasStore.withCanvas(canvasId, () => this.applyAcross(…))` **synchronously**, without awaiting it, and returns `{
  rerouted }`; `apply` awaits the inner promise. The board turn never awaits the canvas queue. `applyAcross` runs the
  same `prepare` (every check again, on the board as it is then) and `finish`. **Guards (F19):** a reroute asked for
  inside a canvas turn throws an internal error; after `commitMany` resolves, memory and the clone index are updated for
  **every** board first, then listeners run (owner, then hosts in id order); the index update runs on both commit paths;
  a reroute after `close()` is refused by `withCanvas`'s `checkOpen`. `clone.noted` is applied through `applyCommand`
  without `registerActor` (Task 1, F1). Hold a queue by chaining a gate promise onto `state.queue` and resolving it in a
  `finally`; hosts are taken one after another in id order. The canvas route needs no change: the reroute happens inside
  `BoardStore.apply`, so REST, MCP, the live socket's shared-text save, seeding, migrations and undo all take it.
- [x] **Step 4: Run.** Run:
      `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS (`socket.buntest.ts` included: a shared-text save of a cloned card lands through the retried path).
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(server): edits of cloned cards land on the owner and are noted on every host" -m "The store keeps an index of which boards show which cards. A write that touches a cloned card gives up its board turn and runs again in the canvas queue, where it holds the owning board's queue and each host's, and commits the owner change with one clone.noted per host through commitMany, so a host's log, dots and check-in summary see every change of the card it shows, never one that didn't happen. A canvas turn may now hold several board queues of its canvas; a board turn still never waits on another queue, so nothing deadlocks. clone.add reads its source through a getter, a clone restore must match a logged removal, and writes on uncloned cards take exactly the old path."
  ```

### Task 5: MCP clone tools, and card tools that follow a clone

**Files:**
- Create: `src/server/mcp/cloneTools.ts`, `src/server/mcp/cloneSchema.ts`
- Modify: `src/server/mcp/boardTools.ts` (`update_card`, `set_status`, `add_note` resolve a clone id on its host to the
  owning card; `move_card` with a clone id sends `clone.move` on the host; `get_board` adds `clones` and each card's
  `cloned_on`), `src/server/mcp/schema.ts` (spreads `cloneTools(…)` into `TOOLS` and `CLONE_INSTRUCTIONS` into the
  instructions, as it does `linkSchema.ts`'s), `src/server/mcp.ts` (only the dispatch lines, as for links: F9)
- Create (tests): `src/server/mcp.clones.test.ts` (as `mcp.links.test.ts` is), `src/server/mcp.size.test.ts` (the size
  test is new: none exists, F9)

**Interfaces:**
- Consumes: Tasks 1–4; `optString`, `reqString`, `ToolError` (`args.ts`), `deniedMessage`, `cloneEnd`,
  `BoardStore.clonesOfCard`.
- Produces: `clone_card`, `remove_clone`, the card tools' clone resolution and `get_board`'s clone output exactly as in
  the design's MCP section; one helper `cardTarget(store, boardId, cardId): { boardId; cardId; via?: { boardId; cloneId
  } }`, which runs **first** in `update_card`, `set_status`, `add_note` and `move_card`: the `authorize(principal, {
  canvasId, boardId }, 'write')` check, `ensureOnRoster`, the board `b` read for lookups (`statusId(b, …)`, `typeId`,
  `ownerOf`, `fieldsOf`, `valueCardIdsOf`) and the apply all use the resolved board (F8; today they run on the board
  argument before the switch, boardTools.ts:89–97). `move_card` with a clone id stays on the host (`clone.move`,
  `placeCard` keeping clear of clones). Schemas, `cloneTools({ read, write, … })` and `CLONE_INSTRUCTIONS` live in
  `cloneSchema.ts`.

- [x] **Step 1: Write the failing tests:** `clone_card places a clone and answers its card` (and is refused with the
  design's phrases for its own board, a missing card, a second clone); `remove_clone removes it`; `the card tools follow
  a clone with the owner's roles` (AC 4, PR9-RF3: `set_status` on host `b` with the clone id changes `a/c1` and the
  answer names both; a token whose owner is EDITOR of `team-b` only gets `deniedMessage` for board `a`; `move_card` with
  the clone id moves the clone on `b`); `set_status on a clone with an owner-only status name lands for an owner EDITOR
  who only views the host` (F8: the status name exists only in `a`'s vocabulary; mutation check: authorizing the board
  argument fails it); `a host-only EDITOR is refused without joining the owner's roster` (F8: `a`'s `people` unchanged
  after the refusal); `get_board lists clones with their card` (AC 1: title, status, lane, `gone: null`) and `get_board
  reports a gone clone` (PR9-RF2: after `card.delete` on `a`, `title: null`, `status: null`, `gone: "card"`); `cards
  list where they are cloned`; and, in `mcp.size.test.ts`, `mcp.ts stays at most 300 lines and each src/server/mcp/*.ts
  at most 400` (new: F9).
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/server/mcp.clones.test.ts src/server/mcp.size.test.ts`.
  Expected: FAIL (unknown tool; the size test may pass at once and says so).
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(mcp): place and remove linked clones; card tools follow a clone to its card" -m "Agents prepare boards and see clones in get_board, so they get clone_card and remove_clone, and the card tools take a clone's id wherever it shows: the change goes to the owning card with the owner's roles, and the answer says which board that was. get_board reports a clone whose card is gone instead of failing, and lists for each card the boards that show it."
  ```

### Task 6: Clone derivation and subscriptions (client)

**Files:**
- Create: `src/client/canvas/clones.ts`
- Modify: `src/client/live/subscriptions.ts` (`boardsInView(viewport, pane, frames, open, max, ownersOf?: (ids: readonly
  Id[]) => Id[])`: the owners of the region's clones follow the region, within `max`; F24),
  `src/client/live/boardFeed.ts` (`version(): number | null`, the applied `current` version, which the shown `board()`
  lags by up to a frame: F6), `src/client/live/useCanvas.ts` (a received `clone.noted` whose `owner.seq` is newer than
  the owner feed's `version()` catches that owner up; one catch-up per owner in flight, a newer seq meanwhile running it
  once more afterwards, like `refetch`'s `again`: F6)
- Test: `src/client/canvas/clones.test.ts`, `src/client/live/subscriptions.test.ts` (a new `describe`),
  `src/client/live/useCanvas.test.ts` (a new `describe`), `src/client/live/boardFeed.test.ts` (a new `describe`)

**Interfaces:**
- Consumes: Task 1's `Clone`, `clonesOf`, `cloneEnd`; `nodeId`; `CardRef`.
- Produces:
  - `CloneView = { clone: Clone; card: Card | null; gone: 'card' | 'board' | null; ownerTitle: string; laneTitle: string
    | null }` (`card` is `{ ...ownerCard, id, laneId, zoneId, x, y }`; null when gone);
    `cloneViews(boards: ReadonlyMap<Id, Board>, previous?): Map<hostId, CloneView[]>` (a host whose owner board isn't
    loaded gets no view for that clone; a view kept per host and clone while the clone and its owner card are **equal by
    value**: identity first, then `JSON.stringify`, as `useCardNodes` compares, since the feed `structuredClone`s the
    whole board on every entry: F5; each host's array kept while all its views are). It resolves through
    `cloneEnd(clone, boardOf, cardOf)` with per-board card-id maps cached by `board.cards` identity (PR 8 F16), never a
    scan per clone (F22).
  - `clonedOn(boards, previous?): Map<ownerId, Map<cardId, { boardId: Id; cloneId: Id }[]>>`, kept by value the same
    way; its entries hold `{ boardId, cloneId }` only, so a `clone.move` keeps every owner's map (F15).
  - `cloneTarget(data: CardNodeData): { boardId: Id; cardId: Id }` (the owner for a clone, the node's own card
    otherwise).
  - `cloneOwners(hostIds: readonly Id[], boards): Id[]` (what `CanvasView` passes as `ownersOf`). A modal opened from a
    clone puts the **owner** in `open` (F24).
  - `farClones(views, colorOf): { x; y; color; gone }[]`.
  - `cloneMarkText(view): { title: string; footer: string | null }` ("Linked clone: the card lives on <owner>", "<owner>
    · <lane>"); `goneText(gone, ownerTitle)` ("Deleted on <owner>", "Its board isn't on this canvas").

- [x] **Step 1: Write the failing tests:** `cloneViews gives the owner's card at the clone's place` (AC 1: title,
  status, fields, owner from the owner card; lane, column, x, y and id from the clone); `cloneViews draws a placeholder
  only for a loaded board` (PR9-RF2: owner card deleted → `gone: 'card'`; owner listed but not loaded → no view; owner
  absent from the canvas → `gone: 'board'`); `cloneViews keeps view identity when nothing it shows changed` (PR9-RF5: a
  new owner board object whose other card changed returns the same view objects and the same array; a changed owner card
  gives a new view for its clone only; the next boards are built by `applyCommand` on the previous ones, as the feed
  does, never by spreading (F5); mutation check: comparing by object identity only fails it); `clonedOn lists hosts per
  card and keeps identity`; `cloneTarget maps a clone to its owner`; `the owners of clones in the region are subscribed
  after the region, within the cap`; `a newer clone.noted catches its owner up once` (a fake fetch is called with
  `afterSeq` the applied version, not again for an older seq); `a noted entry for an owner whose own entry was applied
  but not shown fetches nothing` (F6: mutation check: reading `board()` instead of `version()` fetches); `two noted
  entries during one catch-up fetch once more, not twice` (F6); `the feed applies a clone.noted with an actor off the
  host's roster without refetching` (F1, in `boardFeed.test.ts`); `the mark and gone texts word every case`.
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/client/canvas/clones.test.ts src/client/live/subscriptions.test.ts src/client/live/useCanvas.test.ts`.
  Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): derive linked clones and keep their owners live" -m "What a host board draws for its clones is worked out by pure functions over the loaded boards: the owning card at the clone's place, or a placeholder when the card or its board is gone, and for each owning card the boards that show it. View objects are kept while nothing they show changed, so edits elsewhere on the owner never redraw a clone. The client subscribes to the owners of clones in view and catches an owner up when a reference entry names a newer change, so an edit shows on the host live even with the owner off screen."
  ```

### Task 7: Drawing clones: nodes, marks, the placeholder and the Far layer

**Files:**
- Modify: `src/client/canvas/CanvasView.tsx` (`cloneViews` and `clonedOn` memoised on the loaded boards; each host's
  views to its `useCardNodes`; the subscription `owners` tier; Far clones), `src/client/canvas/useCardNodes.ts` (a
  `clones: readonly CloneView[]` input built into card nodes of the host with `data.clone`, culled, folded, filtered by
  place and by the card's values, walk-dimmed, "New" from `createdBy.at`; no handles on clone nodes),
  `src/client/canvas/CardNode.tsx` (`CardNodeData.clone?: { of: CardRef; gone: 'card' | 'board' | null; lookups:
  CardLookups }` and `CardNodeData.clonedOn?: readonly { boardId: Id; cloneId: Id }[]` on owner cards; a clone reads its
  lookups from its node data; the clone mark at Mid and Close and the footer at Close; the owner's "Also on" mark from
  its node data; the placeholder with Remove at Close; marks with `pointer-events: none`),
  `src/client/canvas/FarLayer.tsx` (`FarBoard.clones?` drawn after the cards: a status-coloured tile, a grey one when
  gone; `farClones` memoised on the views in `CanvasView`, never in the draw loop: F22),
  `src/client/checkin/useCheckIn.ts` (the fresh set includes clones whose `createdBy.at` is after the start: F25)
- **How the owner's data reaches a node (F15):** `useCardNodes` reads its own board's `clonedOn` entry (as it reads
  `DanglingContext`, useCardNodes.ts:173) and puts each card's host list into that card node's `data`; a clone node's
  `data` carries the owner's `CardLookups`, kept by value per owner board as `lookupsRef` is (useCardNodes.ts:175–180).
  No canvas-wide context reaches `CardNode`, so only nodes whose list or lookups changed get a new node.
- Test: `src/client/canvas/CardNode.test.tsx` (a new `describe('clones')`),
  `src/client/canvas/cardNodeIdentity.test.tsx` (a new `describe`), `src/client/canvas/FarLayer.test.ts` (a new
  `describe`), `src/client/checkin/useCheckIn.test.tsx` (a new `describe`)

**Interfaces:**
- Consumes: Task 6; `useBoardAccess`; the scopes of `scopes.ts`; `LodContext`.
- Produces: `data-testid`s of plan call 3 on the front; `FarClone`.

- [x] **Step 1: Write the failing tests:** `a clone reads its owner's statuses and fields` (AC 1: a host with other
  status colours draws the clone in the owner's); `a clone shows its mark at Mid and Close and its owner and lane at
  Close`; `the owning card says where else it is`; `a gone card draws the placeholder` (AC 3, PR9-RF2: "Deleted on
  <owner>", Remove only for a viewer who may write the host); `marks take no pointer events` (PR9-RF6: the mark's
  computed `pointer-events` is `none`); `an owner change that touches no cloned card keeps every clone node's identity`
  (PR9-RF5, F5: the boards are built by `applyCommand` on the previous ones, as the feed does; a change of the cloned
  card gives a new node for that clone only; mutation check: passing a fresh `clones` array each render, or comparing by
  object identity, fails it); `a clone.move on the host renders no owner CardNode` (F15: a render counter on the owner's
  card nodes; mutation check: a canvas-wide `clonedOn` context renders all of them); `a clone made during the host's
  check-in carries New` (F25); `the Far layer draws clones in their card's colour and placeholders grey`.
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/client/canvas/CardNode.test.tsx src/client/canvas/cardNodeIdentity.test.tsx src/client/canvas/FarLayer.test.ts`.
  Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): draw linked clones on their host board" -m "A clone is drawn as a card of its host, culled, folded and filtered with the host's cards, but in its owner's look: the owner's statuses, types and people, with a linked-copy mark and, close up, the owning board and lane. The owning card says which boards also show it. A clone whose card was deleted is a greyed placeholder that a host EDITOR can remove, and the Far layer draws clones as tiles without any DOM. Marks never take a click, so meeting gestures reach the card beneath."
  ```

### Task 8: Acting on clones: gestures, moves, cross-board drops and the modal

**Files:**
- Modify: `src/client/canvas/useBoardHandlers.ts` (every card command a gesture sends goes through `cloneTarget` to the
  owner's writes, with the host's notice; content gestures on a clone are on by `useBoardAccess(owner)`, moves and
  Remove by the host's; `onDrop` plans clones with `planDrops`, which emits `clone.move`),
  `src/client/canvas/CanvasView.tsx` (`writesOf(boardId)` in `CanvasToolsContext`; `onNodeDragStop`: the cross-board
  drop rule below; the cards snap back; clones let go off their host snap back), `src/client/canvas/boardContexts.ts`
  (`CanvasToolsContext` gains `writesOf`), `src/client/interaction/StatusPopup.tsx` (opened on a clone with the owner's
  statuses and keys), `src/client/canvas/CardModal.tsx` and `src/client/canvas/CardEditor.tsx` (opened from a clone: the
  owner's card, `card-clone-header`, `card-clone-remove`, no "Delete card"; any card with clones: `card-clones` with
  rows and Remove), `e2e/canvas-boards.spec.ts` (the one deliberate change to an existing test, plan call 6 and F2, in
  its own commit: Step 6)
- Test: `src/client/canvas/useBoardHandlers.test.ts` (a new `describe('clones')`),
  `src/client/canvas/useCanvasMoves.test.tsx` (a new `describe`), `src/client/canvas/CardEditor.test.tsx` (a new
  `describe`), `src/client/interaction/StatusPopup.test.tsx` (a new `describe`), `e2e/canvas-boards.spec.ts`. The
  check-in summary is not touched (a design non-goal: F10).

**Interfaces:**
- Consumes: Tasks 1, 6, 7; `useBoardWrites` (`run`, `say`), the undo stack (`kind: 'board'`), `errorText`,
  `cardPointerAction`, `gestureCommand`, `setEditing`, `setModalId`, `setPopup`.
- Produces: `CanvasToolsContext.writesOf(boardId): BoardWrites | null` (from `CanvasView`'s registry of board writes).
- **How a host's handlers act for the owner (F14):** `useBoardHandlers` resolves `cloneTarget(data)` once per gesture
  (`onNodeClick`: flip, open modal, ⌥-click, status pop-up; `onNodeContextMenu`; `gesture`, the card-type keys; title
  editing through `setEditing`; the pop-up's send). For a clone it uses the owner's `run` from `writesOf(owner)` (the
  owner's feed, so the change shows at once; undo target `{ kind: 'board', boardId: owner }`), the owner's role for
  `canWrite`, the owner's board for `gestureCommand` and the pop-up's statuses, and the host's `say` for refusals. The
  modal and the pop-up opened from a clone stay in the **host's** scope, keyed by the clone id, given the owner's card,
  lookups and writes: nothing asks for focus on the owner, so they work during a walk, when focus is locked on the
  walked board (CanvasView.tsx:670–677). On a placeholder, content gestures send nothing and the modal and pop-up don't
  open.
- **The cross-board drop (F21):** the board under the pointer at the drop decides. If it is a lane of another board, the
  dragged node's board's selected cards are planned there with `planClones` as one batch (one undo step) and sent to
  that board; cards outside its lanes and any clones in the selection snap back. Otherwise today's path runs. A card on
  a board the viewer only views isn't draggable (`draggable: canWrite`), so no gesture clones from it (a known limit).

- [x] **Step 1: Write the failing tests:** `gestures on a clone go to the owner` (AC 2, PR9-RF6: ⌥-click sends
  `card.toggleDone { cardId: 'c1' }` to board `a` and pushes `{ kind: 'board', boardId: 'a' }`; ⌃-click opens the status
  pop-up with `a`'s statuses and its key sets `a`'s status; a refusal shows on `b`'s notice line; the same ⌥-click also
  runs during a check-in walk on the host (F14); mutation check: using the host's `run` sends to `b` and fails); `a
  placeholder takes no content gesture` (⌥-click sends nothing; the modal and pop-up don't open); `a clone is read-only
  by its owner's role and movable by its host's` (AC 4, PR9-RF3: EDITOR of the host only: ⌥-click sends nothing and says
  the design's read-only line, a drag sends `clone.move` to `b`; EDITOR of the owner only, viewer of the host: ⌥-click
  lands on `a`, a drag snaps back); `a dropped selection of a card and a clone is one batch of card.move and
  clone.move`; `a card dropped on another board's lane is one batch of clone.add there and snaps back` (and a clone
  dropped on a third board, or a card on a board that shows it, snaps back with no command); `a dropped selection clones
  the cards inside the other board's lanes and snaps the rest back` (F21); `the modal opened from a clone is the owner's
  card with the clone header and Remove, and no Delete`; `a card's modal lists where else it is with Remove for hosts
  the viewer may write`; `the status pop-up on a clone offers the owner's statuses` (and opens during a walk on the
  host).
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/client/canvas/useBoardHandlers.test.ts src/client/canvas/useCanvasMoves.test.tsx src/client/canvas/CardEditor.test.tsx src/client/interaction/StatusPopup.test.tsx`.
  Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): edit, move and make linked clones without a dialog" -m "Every gesture on a clone acts on its card through the owning board, ⌥-click and the status pop-up included, and undoes there; whether it may is the owning board's role, while moving or removing the clone is the host's. Dropping a card on a lane of another board places a linked clone of it there in one undo step and leaves the card at home. A clone's modal is the owning card's, says where the card lives and offers Remove from this board instead of Delete, and every card's modal lists the boards that also show it."
  ```
- [x] **Step 6: Rewrite the one existing e2e test this changes (F2), in its own commit.** In
  `e2e/canvas-boards.spec.ts`, the test at line 397, "a card dropped on another board snaps back", becomes "a card
  dropped on another board's lane places a linked clone there and snaps back": the same drop; it asserts that A is
  unchanged (version and card), B gained exactly one clone of `a1` and no card, and the card is back at `box0`. Beside
  it, a new test "a card dropped between boards snaps back" drops at a point outside every frame and keeps today's
  assertion that no board was written. Run:
  `E2E_PORT_OFFSET=360 bunx playwright test e2e/canvas-boards.spec.ts --project=chromium`. Expected: PASS.
  ```bash
  git add e2e/canvas-boards.spec.ts
  git commit -m "✅ test(e2e): a card dropped on another board's lane now places a linked clone" -m "Design call 25 gives the drop of a card onto another board's lane a meaning: it places a linked clone there, and the card still snaps back. The old test asserted that this drop wrote nothing, so it is rewritten to assert the clone, and a new test keeps the old guarantee for a drop between boards, outside every frame."
  ```

### Task 9: e2e for linked clones

**Files:**
- Create: `e2e/clones.spec.ts`
- Modify: `e2e/access-helpers.ts` (plan call 4), `playwright.config.ts` (plan call 2)
- Test: `e2e/clones.spec.ts`

**Interfaces:**
- Consumes: Tasks 1–8; the access server (`--admin admin@example.com`); `makeMember`, `grantView`, `seedGroupAs`,
  `post`, `signIn`, `cameraSettled`, `cardNode`.
- Produces: no app code.

- [x] **Step 1: Write the tests**, each in its own `test.describe` with its own canvas, boards and groups (unique ids;
  boards made with `post(admin, '/api/boards', { id, title, canvasId, clusterId })`, never `addBoard`), an owner board
  ("Preparation", group "Product") and a host ("Implementation", group "Delivery") side by side, two lanes and a few
  cards each:
  - `a clone shows its card's title, status and fields on both boards` (AC 1): Erin (EDITOR of both) drops `prep/c1` on
    the host's first lane at Close: a clone node appears there with `clone-mark-…`, the same title, status colour and a
    custom field value as `prep/c1`; `prep/c1` is back where it was and shows `also-on-c1`; Vic (granted view)
    sees the same without a reload.
  - `an edit through the clone is one change on the owner, live on both boards and noted on the host` (AC 2): Erin
    ⌥-clicks the clone: both nodes turn Done on her page and on Vic's without a reload; `prep`'s log grew by one
    `card.toggleDone` with her as principal; the host's log grew by one `clone.noted` naming that seq with her as
    principal; the host shows the changed-since dot on the clone. Then Vic's page, panned so the owner board is out of
    the region, still sees Erin's next title edit through the modal live.
  - `deleting the card on its owner leaves a placeholder on the host, and undo restores the clone` (AC 3, PR9-RF2): Erin
    deletes `prep/c1` from its modal: no page error is logged; the host shows `clone-gone-…` reading "Deleted on
    Preparation"; ⌘Z brings the card back on `prep` and the clone whole on the host, the clone's id unchanged; a second
    deletion followed by the placeholder's Remove takes the clone off; ⌘Z puts the placeholder back.
  - `changing a clone's card needs EDITOR of the owner's group, wherever it is shown` (AC 4, PR9-RF3): Hal (EDITOR of
    Delivery only) ⌥-clicks the clone: nothing changes and the host's notice says the read-only line; he drags the clone
    within the host: it moves (one `clone.move`). Olga (EDITOR of Product only, viewer of the host) ⌥-clicks the clone:
    it turns Done on both boards; her drag of the clone snaps back. A pure viewer gets neither.
  - `meeting gestures on a clone and its mark` (PR9-RF6): ⌥-click on `clone-mark-…` toggles Done; ⌃-click on the clone
    opens the status pop-up and a key sets the owner's status; N with the pointer over the clone creates a card on the
    host, not the owner; no dialog appears.
  - `undo and redo of clones and of edits through them, during a check-in walk` (PR9-RF4): a check-in walk runs on the
    host; Erin makes a clone by a drop, ⌘Z removes it, ⇧⌘Z brings it back with the same id; she sets the clone's status
    with ⌃-click, ⌘Z restores the previous status on both boards; the summary's change count includes the edit made
    through the clone (F10: the summary lists no line for a clone).
- [x] **Step 2: Run.** Run:
      `E2E_PORT_OFFSET=360 bunx playwright test e2e/clones.spec.ts e2e/links.spec.ts e2e/access.spec.ts e2e/views.spec.ts --project=access`.
  Expected: PASS. A failure is a bug in the task that built the behaviour; fix it there in its own commit.
- [x] **Step 3: Run the rest of the suite.** Run: `E2E_PORT_OFFSET=360 bun run e2e`. Expected: PASS (`gestures.spec.ts`
  and `checkin.spec.ts` unchanged; `canvas-boards.spec.ts` with Task 8's rewritten cross-board drop test and its new
  between-boards test, F2).
- [x] **Step 4: Commit**
  ```bash
  git add e2e playwright.config.ts
  git commit -m "✅ test(e2e): linked clones under login, live edits, placeholders and roles" -m "Proves #16 in a browser: a card dropped on another board shows there with the same title, status and fields, an edit through the clone is one change on the owning board that arrives live on both and is noted in the host's log, deleting the card leaves a placeholder that undo heals, and changing the card needs EDITOR of the owning group wherever it is shown while moving the clone is the host's. It also proves that meeting gestures work on a clone and its mark, and that undo and redo of clones and of edits through them work during a check-in walk."
  ```

### Task 10: The frame budget with clones in view

**Files:**
- Create: `e2e/performance-clones.spec.ts`
- Modify: `playwright.config.ts` (both main web-server command lines seed two more boards before the server starts:
  `--board perfc-a --canvas perfc --cards 1000` and `--board perfc-b --canvas perfc --cards 1000`; nothing else changes)
- Test: `e2e/performance-clones.spec.ts`

**Interfaces:**
- Consumes: `performance-helpers.ts` (`expectWithinBudget`, `frameTimes`, `scroll`, `shiftScroll`, `dragPan`,
  `zoomSweep`, `withoutReactDevTracks`, `centreOn`), `command` (`e2e/helpers.ts`), Tasks 1–8.
- Produces: no app code.

- [x] **Step 1: Write the spec.** `test.describe.configure({ retries: 0 })`. `beforeAll`: when `perfc-b` holds fewer
  than 300 clones, add a lane "Clones" to it sized for them and one `batch` of the missing `clone.add`s over REST (login
  off), clone `i` of card `i * 3` of `perfc-a`, on a grid of `CARD_W + GAP` by `CARD_H + GAP`, ten per row, growing the
  content width with `config.update { layout }` when needed (a rerun on the same storage finds them there). Tests, each
  under `withoutReactDevTracks` and `expectWithinBudget` (p95 < 50 ms, every frame time in the message):
  - `scroll, ⇧-scroll and drag pan at Close over the clones` and `… at Mid`;
  - `a ⌘-wheel sweep through Far with clone tiles`;
  - `drag pan while an agent changes cloned cards` (a request loop toggles Done on cloned cards of `perfc-a` every 250
    ms for the measured span, each landing with its reference entry on `perfc-b`; the test asserts at least 8 landed).
  Each test also asserts that clone nodes mounted (at least 20 `clone-mark-…` at Mid and Close).
- [x] **Step 2: Run.** Run:
      `E2E_PORT_OFFSET=360 bunx playwright test e2e/performance-clones.spec.ts e2e/performance-canvas.spec.ts e2e/performance.spec.ts e2e/performance-crowd.spec.ts --project=chromium`.
  Expected: PASS within budget, the existing specs unchanged. A failure is fixed at its cause in a `⚡ perf(client)`
  commit (clone views rebuilt on every owner change, clone nodes not culled, the owner's "Also on" set recomputed per
  card, the catch-up fetching on every entry), never a raised number or a retry.
- [x] **Step 3: Commit**
  ```bash
  git add playwright.config.ts e2e/performance-clones.spec.ts
  git commit -m "✅ test(perf): the frame budget with 300 clones and a writer on their owner" -m "Clones add card nodes to their host, tiles to the Far layer and a second board's live traffic, so the 50 ms p95 budget is measured again on its own canvas with two 1,000-card boards and 300 clones of one on the other: scrolling and panning at Close and Mid, a sweep through Far, and panning while an agent changes cloned cards and every change fans out to the host. The two boards are seeded like perfl's; no existing suite reads them and their setups are untouched."
  ```

### Task 11: Feature demo video

**Files:**
- Create: `e2e/demo/clones.demo.ts`

**Interfaces:**
- Consumes: `caption`, `showCursor` (`e2e/demo/captions.ts`); Task 9's helpers; the `demo` project and
  `bun run demo <slug>` (1440×1080, 4:3); the access server, so the test sets `test.use({ baseURL:
  \`http://localhost:${5180 + OFFSET}\` })` (design call 28), like `e2e/demo/links.demo.ts`.
- Produces: `demo-output/clones.mp4` (not committed; `demo-output/` is ignored).

- [x] **Step 1: Write the demo** `clones.demo.ts`, one test, `test.setTimeout(240_000)`, one recorded page and a second
  unrecorded page. It creates everything it shows itself, over REST as the admin, with explicit ids and titles (never
  `addBoard`'s titling):
  1. Seed: canvas `demo-clones` ("Product canvas"); groups "Product team" and "Delivery team"; boards `demo-clones-prep`
     ("Backlog preparation", Product team) and `demo-clones-impl` ("Implementation", Delivery team), side by side, three
     lanes and 6–8 cards each, the facing edges kept clear so the drop path crosses no card ("Saved searches" at the
     right edge of Preparation); Dana EDITOR of both groups; Hal EDITOR of Delivery team only. Each person signs in
     once. Sign the recorded page in as Dana, open `?canvas=demo-clones`, Fit canvas, zoom to Close on the facing edges.
     `showCursor(page)`.
  2. Dana drags "Saved searches" onto Implementation's first lane: the clone appears with its mark, the card is back
     home with "Also on Implementation": `caption('Drop a card on another board: one card, now in two places')`.
  3. Dana ⌥-clicks the clone: both turn Done: `caption('Change it on either board: it is the same card')`.
  4. Sign the recorded page in as Hal; he ⌥-clicks the clone: nothing changes and the notice says why: `caption('Only
     the owning team changes the card')`; he drags the clone along its lane: `caption('Delivery arranges it on its own
     board')`.
  5. From the second page, Dana deletes "Saved searches" over REST: the recorded page shows the greyed placeholder:
     `caption('Deleted on its board: the clone shows a placeholder')`; the second page restores it (`card.restore` with
     the deletion's inverse, `undo: true`) and the clone is whole again: `caption('Undo on the owning board brings it
     back')`.
  6. Close the page and `await page.video()?.saveAs('demo-output/clones.webm')`.
- [x] **Step 2: Record.** Run: `E2E_PORT_OFFSET=360 bun run demo clones`. Expected: `demo-output/clones.mp4` exists;
  `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 demo-output/clones.mp4`
  prints `h264,1440,1080,yuv420p`. Watch it once: every caption readable, the mark visible at Close, the placeholder
  clearly greyed, every change arriving without a reload.
- [x] **Step 3: Check it stays out of the suite.** Run:
      `E2E_PORT_OFFSET=360 bunx playwright test --list | grep -c '\.demo\.ts'`.
  Expected: `0` (grep then exits 1, which is the pass).
- [x] **Step 4: Commit**
  ```bash
  git add e2e/demo/clones.demo.ts
  git commit -m "🔧 chore(demo): recorded walkthrough of linked clones" -m "Reviewers and stakeholders see linked clones in two minutes without setting up a canvas: a card dropped on the implementation board showing in both places, a change on either arriving on both, another team arranging the clone but not changing the card, and a deletion leaving a placeholder until undo. It runs against the login server through Playwright and never with the e2e suite."
  ```

### Task 12: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status: a paragraph "PR 9 built: linked clones": `Board.clones` with
  `clone.add/move/remove/restore`, the server-only `clone.noted` reference entry, `StorageBackend.commitMany` (file
  journal `_commits/`), writes on cloned cards retried in the canvas queue and the new lock order, the roles (owner for
  the card, host for the place), the placeholder and undo, the marks, the cross-board drop, MCP `clone_card`,
  `remove_clone` and card tools following clones, `e2e/clones.spec.ts` on the access project,
  `e2e/performance-clones.spec.ts` on `perfc`, `bun run demo clones`; every line wrapped at 120 characters), `README.md`
  (clones for users: making one by a drop, what the mark means, who may change the card and who may move the clone, the
  placeholder; what agents may do), `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (tick PR 9's three
  items, with a "Built as" line under PR 9 like PR 8's, and no demo link),
  `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (`commitMany` built in PR 9 with a pointer to the
  linked clones design; the lock order: a canvas turn may hold several board queues of its canvas),
  `docs/superpowers/specs/2026-11-08-board-types-design.md` (`crossBoard` asked for `clone.add`; the "types taking
  clones" registry rule), `docs/superpowers/specs/2026-11-08-cross-board-relations-design.md` (call 1's cost note: PR 9
  built `commitMany` but added no `link.noted`; `linkEnd` now also resolves clones),
  `docs/superpowers/specs/2026-11-09-linked-clones-design.md` ("As built in PR 9" for every call or rule that changed
  while building; its Non-goals already hold F10's walk stops and summary lines, and its Known limits F21's no gesture
  clone from a view-only board and F28's lane deletion after a cloned card's move: keep them current),
  `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5 (stage 5: "PR 9 built: linked clones")

- [x] **Step 1: Update the docs** as listed. Where building changed a call of this plan or the design, update both in
  this commit and say so in the body. No demo link: nothing here publishes the video, and `demo-output/` is git-ignored.
- [x] **Step 2: Run the full gate.**
  Run:
  `bun run lint && bun run typecheck && TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run build && E2E_PORT_OFFSET=360 bun run e2e`.
  Expected: all PASS, the Postgres contracts and the performance specs included.
- [x] **Step 3: Run the e2e on SQLite** (storage changed): `E2E_PORT_OFFSET=360 E2E_STORAGE=sqlite:$(mktemp -d)/e2e.db
  bunx playwright test e2e/clones.spec.ts e2e/canvas-boards.spec.ts --project=access --project=chromium`. Expected:
  PASS.
- [x] **Step 4: Check the production client** with the React tracks on, as CLAUDE.md asks for rendering changes: serve
  `bun run build` from the API and run
  `E2E_PORT_OFFSET=360 E2E_BASE_URL=http://localhost:4381 E2E_REACT_TRACKS=on bunx playwright test e2e/performance.spec.ts e2e/performance-canvas.spec.ts e2e/performance-crowd.spec.ts e2e/performance-clones.spec.ts --project=chromium`.
  Expected: PASS within the 50 ms p95 budget, the clones spec included. A failure is fixed at its cause in a `⚡
  perf(client)` commit, never a raised number.
- [x] **Step 5: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs: linked clones (PR 9)" -m "Records what PR 9 built: one card shown on two boards of a canvas, owned by one and placed on the other, edited through either with the owning board's roles, every change committed with a reference entry on each host through the new commitMany, a placeholder when the card is deleted that the owner's undo heals, and clones made by dropping a card on another board. The stage-4 lock order now lets a canvas turn hold several board queues of its canvas."
  ```

---

## Self-review

- **Spec coverage:** the model, `cloneErrors`, the five commands with resolved, inverses and replay, the geometry rules,
  `cardOf`'s message and the resolver (Task 1); the needs, `clone.noted` refused on every route and the board-type rule
  (Task 2); `commitMany` on every backend with the journal and `migrate-storage` (Task 3); the index, `cloneSource`, the
  reroute, writes across boards, reference entries, the lock order and the restore rule (Task 4); MCP (Task 5);
  derivation, the owners tier and catch-up (Task 6); nodes, marks, placeholder and Far (Task 7); gestures, read-only,
  moves, the cross-board drop and the modal (Task 8; the summary is a non-goal); the e2e (Task 9); the budget (Task 10);
  the demo (Task 11); docs, gate, SQLite e2e and the production budget (Task 12).
- **Roadmap PR 9 items:** `StorageBackend.commitMany` on all backends with an all-or-nothing contract test (Task 3);
  placement references with one owner and edits through a reference going to the owner (Tasks 1, 4, 5, 8); the clone
  marker, read-only without EDITOR on the owner's cluster, and the deleted placeholder with undo, e2e (Tasks 7–9).
- **Acceptance criteria:** each of #16's four maps to named tests (the table above), at server, MCP, client and e2e
  level.
- **Review Focus:** each of PR9-RF1..6 has named tests in its owning tasks, with mutation checks; the roadmap's 3 is
  PR9-RF2.
- **Preflight rulings (`.superpowers/sdd/2026-11-09-pr9-linked-clones/preflight.md`):** F1 (`clone.noted` never
  registers its actor: design table, Tasks 1, 4, 6), F2 (canvas-boards.spec.ts rewritten on purpose: plan call 6, Task 8
  Step 6, Task 9), F3 (trigger and pre-rename atomicity tests: Task 3), F4 and F19 (synchronous hand-over,
  `prepare`/`finish`, guards: Task 4), F5 (identity by value: Tasks 6, 7), F6 (`BoardFeed.version()`, one catch-up in
  flight: Task 6), F7 (action lines in Task 1), F8 (MCP resolves first: Task 5), F9 (MCP layout, new size test: Task 5),
  F10 (summary and walk a non-goal: design, Tasks 8, 9), F11 (journal survival, version map: design, Task 3), F12
  (replay test in `file.test.ts`: Task 3), F13 (403 before 400: design, Task 4), F14 (`writesOf`, modal in the host's
  scope: Task 8), F15 (owner data in node data: Task 7), F16, F17, F20, F27 (design table, Task 1), F18 (`typeAllows`:
  Task 2), F21 (drop rule and limit: design, Task 8), F22 (`cardOf`, memoised `farClones`: Tasks 1, 6, 7), F23
  (discriminators and mutation checks: Tasks 2, 4), F24 (`boardsInView` signature, owner in `open`: Task 6), F25
  (`useCheckIn.ts`: Task 7), F26 (timeout stays: Task 10), F28 (known limit: design, Task 12).
- **PR 8 lessons:** restore only what the log recorded (`clone.restore` through `checkRestore`, `createdBy` never sent,
  `clone.noted` refused with the undo flag: PR9-RF4); check-in walk undo (Task 9's walk test; clone steps are board
  steps, which the walk never holds back); gestures through overlays (marks without pointer events, Task 7 and PR9-RF6);
  mutation-checkable tests (plan call 7).
- **Type consistency:** `prepare`, `finish`, `writesOf`, `BoardFeed.version`, `CLONE_INSTRUCTIONS`, `Clone`, `CLONE_ID`,
  `MAX_CLONES`, `clonesOf`, `cloneErrors`, `placedItems`, `CloneSource`, `applyCloneCommand`, `cloneEnd`, `planClones`,
  `CLONE_HOST_COMMANDS`, `DocWrite`, `commitMany`, `clonesOfCard`, `cloneSource`, `applyAcross`, `cardTarget`,
  `CloneView`, `cloneViews`, `clonedOn`, `cloneTarget`, `cloneOwners`, `farClones`, `FarClone`, `cloneMarkText`,
  `goneText`, `addClone`, `boardChanges`, `boardOf`, `dropOnBoard` are named the same wherever used.
- **Values match the spec:** 500 clones per host, ids `^[A-Za-z0-9_-]{1,128}$`, one clone per card per host, the refusal
  phrases of the design, `clone.noted { owner: { boardId, seq, command }, cloneIds }`, the `_commits/` journal, 300
  clones on `perfc`, offset 360.
- **Proportion:** interfaces, rules and assertions only; no function bodies.
