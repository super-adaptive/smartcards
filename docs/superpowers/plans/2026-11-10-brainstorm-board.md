# Brainstorm Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The `brainstorm` board type: everyone signed in sees it and puts stickies on a free surface (a board
`viewer` member may write their own); an outside agent proposes themes that gather their stickies under a proposed
card; the facilitator (a board admin) accepts with Enter or rejects with Esc; an accepted theme holds its stickies
(`gathered`) and can be broken open; themes and stickies are sent to a main board lane or a story-map slot by UR5's
move, leaving a linked clone that follows the card when a story map later releases it; closing the session archives
the board off the canvas.

**Architecture:** Pure logic in `src/shared/brainstorm.ts` (model, gathering layout, the type's own commands, the prune
settle, the archive check) and the type in `src/shared/boardTypes/brainstorm.ts`, registered in
`BUILT_IN_BOARD_TYPES`. The board-type contract gains two optional members: `viewerWrites` (read by
`boardCommandNeeds` and the one guard) and `leavesCloneOnMove` (read by `planMove`/`planUnmove`). Sending reuses UR5's
`card.moveToBoard` / `BoardStore.applyMove`; the release path (`applyLinked`) gains UR5's `clone.repoint` for
brainstorm hosts. Part A (Tasks 1–8) ships a usable board without send and archive; Part B (Tasks 9–14) adds them;
Tasks 15–17 are e2e, performance, demo and docs.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono, Bun WebSocket, SQLite, Postgres, Vitest,
`bun test`, Playwright, ffmpeg (demo only), Biome.

**Spec:** `docs/superpowers/specs/2026-11-10-brainstorm-board-design.md` (§-numbers below are its sections; revised
after rebasing onto UR1–UR5). Builds on PR 7 (board types), PR 9 (linked clones, `commitMany`), PR 10 (story map:
`applyLinked`, `planRelease`/`planUnrelease`), PR 11 (`boardFigures`, `rollUp`), UR3a/3b (sign-in always on;
`roles.ts`, `boardAccessOf`, `allows`, the `createBoard` policy, the creator as board admin), UR3c (`describeEntry`),
UR4 (`BoardDecorator`, `menus.ts`, `NewBoardButton`), UR5 (`cardMove.ts`, `applyMove`, `clone.repoint`, `DropChoice`).

## Status (2026-11-14)

- **Part A (Tasks 1–8): done**, each task reviewed clean (commits `0e15b20..72616e3`). Rulings R1–R9 and deferred
  minors are in the SDD ledger (`.superpowers/sdd/2026-11-10-brainstorm-board/progress.md`, git-ignored).
- **origin/main merged in** (`83e2071`): UR6 board tiles, phase 6b fitted tiles and blocking lines, UR7 chains. Task 12
  must also keep brainstorm boards out of `boardTileFigures`, area tiles and blocking lines; this plan's `rollup.ts` line
  references predate that and are stale.
- **Fixes from testing:** Story map action on main boards only (`820665b`); no Columns section in a brainstorm board's
  settings (`fcc9840`).
- **Ruling R10 (user decision): stickies carry no status** (`0b368be`): the type drops `card.setStatus` and
  `card.toggleDone`, the status gestures, menu entries and badge are hidden on brainstorm boards. This replaces the two
  commands in Task 1's allowed list below; Task 15 needs no status-tint check; Task 17's "As built" records it.
- **Fix from testing:** a brainstorm board has no value column (header width 0, no header resize edge; `4197895`).
- **Part B (Tasks 9–14): done**, each task reviewed clean (commits `4197895..cff6d55`). New rulings: R11 (a send prunes
  before it moves, so ⌘Z restores the proposal), R12 (a send's undo matches its restores against that send's own logged
  inverse), R13 (an archived board leaves the canvas and its spot; restore re-places it in a free spot). For Task 17's
  "As built": `sendRestores` (an undone send restores a proposal only if it is still as the send left it), "Archive with
  N unsent" counts stickies and themes, an archived board opens as a read-only list, a client not subscribed to a board
  when it is archived keeps its frame until the board comes into view.
- **Proof, demo and docs (Tasks 15–17): done**, each task reviewed clean (commits `396f35b..bd7df08`): e2e
  (`e2e/brainstorm.spec.ts`, card-faces variants), the frame budget (`e2e/performance-brainstorm.spec.ts`, worst p95
  33.3 ms after cards became 3D only once flipped), the demo and the "As built". The full `bun run e2e` is green.
- **Next: the final whole-branch review**, then ship. Postgres tests not yet run (no `TEST_POSTGRES_URL`).
  Pre-existing on main (UR5): the file store's log replay refuses a settle batch holding `card.moveToBoard`.

## Calls made (decisions the design leaves open)

1. **Ports** *(sure)*: e2e runs with `E2E_PORT_OFFSET=460`.
2. **Ids and names** *(sure)*: `BRAINSTORM_TYPE = 'brainstorm'`; the one lane's id is `ideas` (title "Ideas", height
   2400, content width 3200); `create_brainstorm` and the UI make ids with `createNamedBoard`'s rule
   (`toolbar/NewBoardButton.tsx:12`) from the title.
3. **Stickies are ordinary cards** *(sure)*: same size constants, so culling and Far rendering need nothing new; the
   look is CSS on brainstorm frames (`.brainstorm .card-node`). A theme is a card with `gathered` set.
4. **The type owns every `brainstorm.*` command, archive included** *(sure)*: archive is offered only on brainstorm
   boards (§9), so `Board.archived` is set by `brainstorm.archive`/`brainstorm.restore`. There is no `brainstorm.send`:
   a send is `card.moveToBoard` from a brainstorm board (§8).
5. **Inverses** *(sure)*: `propose` ↔ `withdraw`; `withdraw`/`reject`/`prune` → `restoreProposal`; `accept` →
   `unaccept`; `breakOpen` → `regather`; `archive` ↔ `restore`. Every resolved form carries the positions it applies,
   so replay never recomputes a layout (the story map's rule).
6. **Actions** *(sure)*: `propose`, `withdraw`, `prune`, `restoreProposal` need `write`; `reject`, `accept`, `unaccept`,
   `breakOpen`, `regather`, `archive`, `restore` need `manageBoard`. A send needs `write` on both boards (UR5's rule)
   **and** `manageBoard` on the brainstorm board: `boardCommandNeeds` adds it when the move's source is a brainstorm
   board (its third argument, call 7).
7. **The own-sticky rule** *(sure)*: `BoardType.viewerWrites = { commands: ['card.create', 'card.update', 'card.move',
   'card.delete', 'card.restore'], mayWrite(board, command, personId) }`; `mayWrite` is true when every touched card's
   `createdBy.by` is `{ kind: 'person', personId }` (`card.create`: always; `card.restore`: the restored card's); a
   batch qualifies only when every step does. `boardCommandNeeds(command, other?, type?: BoardType)` drops the board
   need to `read` for such commands; `authorize.boardCommand` then requires `boardRole === 'viewer'` →
   `account.kind === 'member'` and `mayWrite`, else `RoleDenied(write)`. Viewer-kind accounts are excluded (user's
   decision, spec §13). Agents never get it (the guard consults `mayWrite` for a person
   actor only).
8. **Settle prunes, the guard never sees it** *(sure)*: a card change that takes a member out of its proposal's outline
   (moved out, deleted, sent) gets a `brainstorm.prune` step from the type's `settle`, after the guard checked the sent
   command.
9. **Keys** *(fairly sure)*: on a brainstorm board with a proposal selected, Enter accepts and Escape rejects
   (`useShortcuts.ts:49`'s Escape → `CanvasView.tsx:1047` `onEscape` runs only when no proposal is selected and no
   `DropChoice` is open); Tab and ⇧Tab cycle pending proposals nearest the view centre first. Enter and Tab are unbound
   on the canvas today. A board `viewer` member keeps N on a brainstorm board (`readOnly` at `CanvasView.tsx:2015`
   becomes false there).
10. **Send** *(fairly sure)*: `MovedRecord` (types.ts, the resolved part of `card.moveToBoard`) gains `leftClones?:
    Clone[]`; `planMove` fills it when the source type has `leavesCloneOnMove: true` (one clone per moved card, its id
    the card's, `of: { boardId: target, cardId }`, at the card's lane/x/y); the core apply of the source side adds them,
    `card.moveBack` removes them. Onto a story map: `MovePlace` stays `{cardId, laneId, zoneId, x, y}` with x/y the
    slot's rect, and `card.arrive` gains `moves?: SlotMove[]` (the story map's insert-and-push, computed by the planner
    with the story map's own push function and applied before the cards arrive); `typeRefusal`
    (`cardMove.ts:130-145`) lets a brainstorm source onto a story map. From a brainstorm board a drop sends at once:
    `dropChoices` (`cloneActing.ts:169`) returns `{ move }` only and `letGo` sends without showing `DropChoice`.
11. **The link follows the card** *(sure)*: `applyLinked`'s release branch (`store.ts:875`) finds, per released map
    card, `clonesOfCard(map.id, cardId)` on brainstorm hosts, holds those hosts after map and main in id order (as
    `applyMove` does at `store.ts:954-974`), and writes one `clone.repoint { from: { boardId: main, seq }, clones }` per
    host in the same `commitMany`. After it, `planUnrelease`'s refusal at `storyMapRelease.ts:380` fires; its message
    becomes `"<title>" was sent on from brainstorm <board>; its link now points at <main>, so the release can't be
    undone` when that host is a brainstorm board.
12. **Archived boards in listings** *(sure)*: server `BoardSummary` (`store.ts:37`) and client (`api.ts:115`) gain
    `archived: boolean`; `GET /api/boards` (`app.ts:345`) and MCP `list_boards` (`mcp.ts:58`) leave archived boards out
    unless `?archived=1` / `archived: true`; `countOnCanvas` (`store.ts:212`) skips them; the client drops them in
    `refreshBoards` (`useCanvas.ts:396`), so they never reach `placementOf`, subscriptions or roll-ups.
13. **Roll-ups and check-ins** *(sure)*: `boardFigures` (`rollup.ts:94`) gives a brainstorm board zero figures and
    `rollUp` (`rollup.ts:193`) adds no row for it; `checkIn.start` is not in the type's commands.
14. **e2e world** *(sure)*: Meridian seed accounts through `signIn(browser, baseURL, request, who)` and the `e2e/auth.ts`
    states. Ann (member) creates the brainstorm board and is its board admin (facilitator); Bob is a named editor
    (`addEditor`); the board's editing is `named` (`setEditing`), so Carol (member, not listed) is a board viewer who
    may write own stickies; Hannah (viewer-kind) may not; the agent is Ann's token.
15. **Session line** *(sure)*: every commit message ends with
    `Claude-Session: <session url>`.
16. **Deliberate edits of existing tests** *(sure)*, each named in its commit body: `registry.test.ts`'s built-in list
    (Task 1); `mcp.test.ts`'s tool lists (Task 6); `cardMove` tests asserting `NO_CARDS_ONTO_STORY_MAP` for every
    source keep passing, a new case covers the brainstorm exception (Task 9). Any other failing test is a bug in the
    task.

## Global Constraints

- The server is the only writer; every change lands in a change log with an actor and its principal. Writes are
  validated and atomic; ids are stable (a sticky keeps its id inside a theme, when broken out, and when sent).
- A send and its undo are UR5's one `commitMany`; a release that repoints brainstorm clones commits every board's
  entry together, or none.
- Roles (3b): everyone signed in reads; `write` needs board `editor`, `manageBoard` board admin; the own-sticky rule of
  call 7; an organisation admin under the override is board admin. A send needs `write` on both boards and board admin
  on the brainstorm board (user's decision for the target). `card.arrive`, `card.depart`, `clone.noted`,
  `clone.repoint` are the server's only (403 for every role, organisation admin included). Sign-in is always on.
- Lock order (PR 9 / UR5): a canvas turn may hold several board queues of its canvas, in id order after the command's
  own boards; a board turn never waits on another queue.
- `main` is not edited (its consent is `'any'` already).
- Every backend and `migrate-storage` carry `Board.brainstorm`, `Board.archived`, `Card.gathered`, `leftClones`
  (whole-JSON boards: no migration); data from before opens unchanged; nothing is written at open.
- Performance: p95 frame time < 50 ms with 1,000 stickies and 10 pending proposals in view, with 19 simulated users
  adding and dragging; the spec runs in the `performance` project (production client) and never retries.
- Meeting gestures keep their meaning; accept, reject, send and close need no dialog (close is a popover).
- Nothing on a card's front shows on its back: each new mark (sticky author, theme count, sent mark, proposal
  membership) adds a `VARIANTS` entry in `e2e/card-faces.spec.ts`.
- English everywhere, 24-hour times. Commits: `✨ feat(scope): …` etc., the body says why, no Co-Authored-By, the
  session line of call 15.

## Acceptance criteria → tests

| Spec | Tests |
|---|---|
| §4 board: created under `createBoard`, creator is facilitator, one hidden lane | Task 1 `init makes one lane and no columns`; Task 5 `a member creates a brainstorm board and is its board admin`, `under createBoard canvasAdmins a member is refused`; Task 15 `Ann creates a brainstorm board from + Board` |
| §5 own stickies | Task 4 all; Task 15 `Carol adds a sticky and can't move Bob's; Hannah can't add one` |
| §6 proposals | Task 2 all; Task 15 `the agent's proposal gathers its stickies under a dashed outline` |
| §7 accept/reject/break open | Task 3 all; Task 8 `Enter accepts and Escape rejects the selected proposal`; Task 15 `accept, break open and undo` |
| §8 send; link follows | Tasks 9–11, 13; Task 15 `send to main and to a story map, then release` |
| §9 close and archive | Tasks 12, 14; Task 15 `close the session with unsent stickies, then restore` |
| §10 MCP | Tasks 6, 9, 12 |
| §11 performance | Task 16 |
| §12 history and card faces | Tasks 7, 17 |

## Review Focus

- **RF1: A board viewer's write on someone else's card.** Expected: refused before the queue and again in the turn,
  also inside a batch, through shared typing and through MCP; viewer-kind accounts refused even on their own. Tests:
  Task 4 (`a batch with one foreign step is refused`, `shared typing saves on own sticky only`, `the rule never reaches
  an agent`, `Hannah can't create a sticky`). Mutation check: make `mayWrite` return true → each fails.
- **RF2: A sticky moved or edited while its proposal is accepted.** Expected: the accept takes the members as they are
  in its turn; a member moved out a moment earlier was pruned and stays on the board; a theme never holds a card twice
  or a deleted card. Tests: Task 3 (`accept takes the members as they are in the turn`), Task 5 (`a move out and an
  accept sent together both land, in order`). Mutation check: drop the prune settle → fails.
- **RF3: Undo across boards after a send and a release.** Expected: undoing a send restores both boards and removes the
  clone; refused after an edit on the target (UR5's message); refused with §8's message once a release repointed the
  link. Tests: Task 10 (`undoing a send restores both boards and removes the clone`, `undo is refused after an edit on
  the target`), Task 11 (`a release repoints the brainstorm clone in the same commit`, `unrelease is refused once the
  brainstorm link followed`). Mutation check: drop the repoint entry from `commitMany` → fails.
- **RF4: Writing to an archived board.** Expected: every command refused for every role, the override included, except
  `brainstorm.restore`; `clone.noted`/`clone.repoint` still land; the board appears nowhere on the canvas or in the
  Overview count. Tests: Task 12 (`an archived board refuses every write but restore`, `a release still repoints a
  clone on an archived board`, `the Overview count leaves archived boards out`), Task 14 (`archived boards never load
  on the canvas`).
- **RF5: Escape and Enter elsewhere.** Expected: unchanged behaviour without a selected proposal (Escape still closes
  popovers, `DropChoice` and clears selection; Enter in the inline title edit still commits). Tests: Task 8 (`Escape
  without a selected proposal does what it did`, `Escape in an open DropChoice cancels the drop`, `Enter in the inline
  title edit is not an accept`).

---

# Part A: the board, stickies, proposals and themes

### Task 1: The brainstorm type, its model and init (shared)

**Files:**
- Create: `src/shared/brainstorm.ts`, `src/shared/boardTypes/brainstorm.ts`, `src/shared/brainstorm.test.ts`
- Modify: `src/shared/types.ts` (`Card.gathered`, `Board.brainstorm`, `Board.archived`, the `brainstorm.*` command
  members), `src/shared/boardTypes/registry.ts` (`COMMAND_OWNER`, `BUILT_IN_BOARD_TYPES`),
  `src/shared/boardTypes/registry.test.ts`, `src/shared/permissions.ts` (`BOARD_COMMAND_ACTIONS`, call 6),
  `src/shared/commands.ts:957-964` (dispatch the `brainstorm.*` cases to the type's `apply`, beside the story map's),
  `src/shared/validate.ts`

**Interfaces:**
- Produces:
  ```ts
  // types.ts
  interface Card { /* … */ gathered?: Card[] }
  interface Board { /* … */ brainstorm?: BrainstormState; archived?: Stamp }
  // brainstorm.ts
  export const BRAINSTORM_TYPE = 'brainstorm';
  export const IDEAS_LANE = 'ideas';
  export type CardPos = { cardId: Id; x: number; y: number };
  export interface Proposal {
    id: Id; title: string; description: string; cardIds: Id[];
    at: { x: number; y: number };
    homes: Record<Id, { x: number; y: number }>;
    gathered: Record<Id, { x: number; y: number }>;
    createdBy: Stamp;
  }
  export interface BrainstormState { proposals: Proposal[] }
  export function brainstormOf(board: Board): BrainstormState | null;
  export function archivedOf(board: Board): Stamp | null;
  export function isTheme(card: Card): boolean;
  export function initBrainstorm(board: Board, input: BoardTypeInit): Board | string[];
  export const brainstormBoardType: BoardType;
  ```
  Commands: `brainstorm.propose { title, description, cardIds, at?, proposalId?, homes?, gathered?, createdBy? }`,
  `brainstorm.withdraw { proposalId, moves?: CardPos[] }`, `brainstorm.reject { proposalId, moves?: CardPos[] }`,
  `brainstorm.restoreProposal { proposal: Proposal, moves: CardPos[] }`, `brainstorm.prune { proposalId, cardIds,
  withdraw?: boolean }`, `brainstorm.accept { proposalId, themeId?, title?, description?, createdBy? }`,
  `brainstorm.unaccept { themeId, proposal: Proposal }`, `brainstorm.breakOpen { themeId, moves?: CardPos[] }`,
  `brainstorm.regather { theme: Card }`, `brainstorm.archive { withdrawn?: Proposal[], at? }`, `brainstorm.restore {}`.

- [x] **Step 1: Write the failing tests:**
  - `init makes one lane and no columns`: one lane `{ id: 'ideas', title: 'Ideas', height: 2400 }`, `zones: []`,
    `layout.contentWidth === 3200`, `brainstorm: { proposals: [] }`.
  - `the registry holds the brainstorm type`: `BUILT_IN_BOARD_TYPES.list().map(t => t.id)` is `['main', 'story-map',
    'brainstorm']`; every `brainstorm.*` key of `COMMAND_OWNER` is `'brainstorm'`.
  - `main refuses brainstorm commands with PR 7's message`.
  - `the brainstorm type allows exactly its list`: every `REQUIRED_COMMANDS` entry (the `board.*` access commands and
    `board.retireLegacy` included), `card.create/update/setStatus/toggleDone/move/delete/restore`, `card.moveToBoard`,
    `card.moveBack`, `note.add/remove/restore`, `lane.update`, `lane.growUp`, `CLONE_HOST_COMMANDS` (with
    `clone.repoint`), every `brainstorm.*`; none of `lane.create`, `lane.delete`, `lane.reorder`, `zone.*`,
    `checkIn.*`, `clone.add`, `relation.*`, `valueCard.*`, `card.arrive`, `card.depart`.
  - `crossBoard`: `cloneTo: []`, `cloneFrom: ['main', 'story-map']`, `transferTo: ['main', 'story-map']`,
    `transferFrom: []`, `linkTo: []`, `linkFrom: []`.
  - `validate refuses a malformed gathered card`: a gathered entry without `createdBy` or with a non-string `title`
    names the theme; `gathered: []` is refused ("a theme holds at least one sticky").
- [x] **Step 2: Run** `bunx vitest run src/shared/brainstorm.test.ts src/shared/boardTypes/registry.test.ts` — FAIL.
- [x] **Step 3: Implement** the types, helpers, the type (`layout: { frameSize: boardFrameSize }`, `init`, `validate`,
  `apply` throwing `invalid` until Task 2), the registry and action lines, and `gatheredErrors(card)` in
  `validateBoard` for every board (a theme may arrive on main or a story map).
- [x] **Step 4: Run** the same and `bun run typecheck` — PASS.
- [x] **Step 5: Commit** `✨ feat(shared): brainstorm board type and model`.

### Task 2: Proposals: propose, withdraw, reject, prune (shared)

**Files:** Modify `src/shared/brainstorm.ts`, `src/shared/brainstorm.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const MIN_MEMBERS = 2;
  export const GATHER_GAP = 16;
  export function gatherLayout(board: Board, cardIds: Id[], at?: { x: number; y: number }):
    { at: { x: number; y: number }; gathered: Record<Id, { x: number; y: number }> };
  export function proposalRect(board: Board, p: Proposal): Rect;
  export function applyBrainstormCommand(board: Board, cmd: Command, ctx: ApplyContext, core: CoreHelpers): Outcome;
  export function pruneProposals(board: Board): Command[];
  ```
  `gatherLayout`: a grid of `ceil(sqrt(n))` columns of card-size cells, `GATHER_GAP` apart, its top one card height +
  `GATHER_GAP` below `at`; without `at`, the members' centroid with the block centred under it, moved right one card
  width at a time until `proposalRect` overlaps no other pending proposal and stays inside the lane.

- [x] **Step 1: Write the failing tests:** `propose gathers the members under the proposal card` (each at
  `gathered[id]`, `homes` the old positions, the logged command resolved); `a sticky is in at most one proposal`
  (`sticky "<id>" is already in proposal "<title>"`); `a proposal needs two stickies, and never a theme or a clone`
  ("a proposal gathers at least 2 stickies"); `proposals never overlap`; `withdraw puts back members still where
  gathering left them` (a moved one stays; the inverse re-applies the exact moves); `reject is withdraw by the
  facilitator` (`BOARD_COMMAND_ACTIONS['brainstorm.reject'] === 'manageBoard'`); `prune: a member moved out of the
  outline leaves the proposal` (one left → `withdraw: true`, no card moves); `a deleted member is pruned`; `a sticky
  dragged into an outline is not added`; `replay applies the logged positions` (`gatherLayout` stubbed to throw).
- [x] **Step 2: Run** `bunx vitest run src/shared/brainstorm.test.ts` — FAIL.
- [x] **Step 3: Implement** the layout, the rect, the five commands (inverses per call 5) and `settle: [pruneProposals]`.
- [x] **Step 4: Run** — PASS.
- [x] **Step 5: Commit** `✨ feat(shared): brainstorm proposals gather their stickies`.

### Task 3: Themes: accept, break open, their undo (shared)

**Files:** Modify `src/shared/brainstorm.ts`, `src/shared/brainstorm.test.ts`

**Interfaces:**
- Produces: the `accept`, `unaccept`, `breakOpen`, `regather` branches; `export function breakOpenLayout(board: Board,
  theme: Card): CardPos[]` (gather-size cells in rings around the theme, skipping cells that overlap cards).

- [x] **Step 1: Write the failing tests:** `accept makes one theme holding the members` (at `proposal.at`;
  title/description from the proposal unless overridden; `typeId: null`; first status; `createdBy` the accepting actor;
  members leave `board.cards` and sit in `gathered` in `cardIds` order unchanged; the proposal is gone); `accept takes
  the members as they are in the turn`; `unaccept restores the board exactly`; `break open puts the stickies back with
  their ids` (inverse `regather` exact); `themes don't nest`; `ids stay stable through accept, break open and undo`.
- [x] **Step 2: Run** — FAIL.
- [x] **Step 3: Implement.** An accept's resolved form carries `themeId`, `title`, `description`, `createdBy`.
- [x] **Step 4: Run** — PASS.
- [x] **Step 5: Commit** `✨ feat(shared): accept a proposal into a theme and break it open`.

### Task 4: Board viewers write their own stickies (shared + server)

**Files:**
- Modify: `src/shared/boardTypes/api.ts` (`viewerWrites`), `src/shared/boardTypes/brainstorm.ts`,
  `src/shared/permissions.ts:128` (`boardCommandNeeds`), `src/server/auth/authorize.ts:160-177` (`boardCommand`),
  `src/server/app.ts:430-434` (pre-queue needs), `src/server/mcp/boardTools.ts:53` (`boardWriter`'s up-front `write`),
  `src/server/live/hub.ts:668-677,691-696` (`writeCheck`, the shared-text save)
- Test: `src/shared/permissions.test.ts`, `src/server/auth/authorize.buntest.ts`, `src/server/live/hub.buntest.ts`

**Interfaces:**
- Produces:
  ```ts
  // api.ts
  interface BoardType { viewerWrites?: { commands: readonly Command['type'][];
    mayWrite(board: Board, command: Command, personId: Id): boolean } }
  // permissions.ts
  export function boardCommandNeeds(command: Command, other?: Id, type?: BoardType): Need[];
  // authorize.ts (signature unchanged)
  boardCommand(user: User, board: Board, command: Command, other?: Id): void;
  // server/auth/ownSticky.ts
  export function mayWriteCard(authorize: Authorize, store: BoardStore, user: User, boardId: Id, cardId: Id): boolean;
  ```
- [x] **Step 1: Write the failing tests** (Meridian world, call 14):
  - `a board viewer member may create, edit, move, delete and restore own stickies` (Carol, each 200).
  - `a board viewer is refused on someone else's sticky, in the queue turn too`: Carol's `card.move` on Bob's → 403
    naming editor; the same command straight to `store.apply` with `loginWrite(authorize, carol)` is refused.
  - `a batch with one foreign step is refused`.
  - `a board viewer can't propose, accept or touch the lane` (`brainstorm.propose` → 403 editor; `lane.update` → 403).
  - `Hannah can't create a sticky` (viewer-kind: 403 with `viewer accounts change nothing`).
  - `the rule is the brainstorm board's only` (Carol's `card.create` on a main board with editing `named` → 403).
  - `the rule never reaches an agent` (Carol's token through MCP `create_card` on the brainstorm board → denied).
  - `shared typing saves on own sticky only` (hub suite).
  - `a board viewer who writes joins the roster`.
- [x] **Step 2: Run** `bunx vitest run src/shared/permissions.test.ts && bun test src/server/auth src/server/live` —
  FAIL.
- [x] **Step 3: Implement.** Callers read the type as `BUILT_IN_BOARD_TYPES.get(boardTypeOf(store.get(boardId)))`;
  `boardWriter` asks `read` up front when the board's type has `viewerWrites`, and the turn decides. Pointers need no
  role already (`hub.ts:359`).
- [x] **Step 4: Run** — PASS; `bun run test` shows no other guard test changed.
- [x] **Step 5: Commit** `✨ feat(auth): board viewers write their own stickies on a brainstorm board`.

### Task 5: The store, creation, REST and storage

**Files:**
- Modify: `src/server/store.ts:399-446` (`create` with `type: 'brainstorm'`: nothing type-specific beyond `init`, so
  likely tests only), `src/client/api.ts:128` (`createBoard(id, title, canvasId?, at?, type?)`)
- Test: `src/server/brainstorm.buntest.ts`

- [x] **Step 1: Write the failing tests** (through the backend matrix helper):
  - `a member creates a brainstorm board and is its board admin` (`boardAccessOf(board).admins` is `[ann]`, editing
    `everyone`).
  - `under createBoard canvasAdmins a member is refused` (403).
  - `file replay of every brainstorm command gives the same board` (create, 5 stickies, propose, prune, accept, break
    open, undo each; reopen; deep-equal).
  - `a move out and an accept sent together both land, in order` (the theme lacks the moved sticky).
  - `migrate-storage copies brainstorm boards` (file → sqlite, deep-equal).
- [x] **Step 2: Run** `bun test src/server/brainstorm.buntest.ts` — FAIL (or PASS for characterisation cases; say so).
- [x] **Step 3: Implement.**
- [x] **Step 4: Run** — PASS.
- [x] **Step 5: Commit** `✨ feat(server): create and store brainstorm boards`.

### Task 6: MCP tools for proposals

**Files:**
- Create: `src/server/mcp/brainstormSchema.ts`, `src/server/mcp/brainstormTools.ts`
- Modify: `src/server/mcp/schema.ts` (spread `brainstormTools({ write, board })` beside `storyMapTools` at :343, append
  `BRAINSTORM_INSTRUCTIONS` beside :33), `src/server/mcp.ts:66-89` (dispatch), `src/server/mcp/boardTools.ts`
  (`get_board` section beside `storyMapSection`), `src/server/mcp.test.ts`

**Interfaces:**
- Produces: `create_brainstorm { canvas, title, at? }`, `propose_theme { board, title, description, card_ids, at? }`,
  `withdraw_proposal { board, proposal }`; `brainstormSection(b: Board)` → `{ brainstorm: { stickies, proposals,
  themes } }` (each sticky `{ id, title, description, author }`, themes with `gathered`). No accept, reject or
  break-open tool (§10).
- [x] **Step 1: Write the failing tests:** `propose_theme gathers and get_board lists the proposal`; `there is no tool
  to accept, reject or break open`; `propose_theme with Carol's token is denied naming editor`; `create_brainstorm
  makes the token's owner its board admin`.
- [x] **Steps 2–4:** `bunx vitest run src/server/mcp.test.ts` FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(mcp): brainstorm proposal tools`.

### Task 7: Drawing a brainstorm board (client)

**Files:**
- Create: `src/client/brainstorm/brainstorm.ts`, `src/client/brainstorm/ProposalOverlay.tsx`,
  `src/client/brainstorm/Brainstorm.css`, `src/client/brainstorm/brainstorm.test.ts`
- Modify: `src/client/canvas/CardNode.tsx` (sticky author line, theme look and "N stickies"),
  `src/client/canvas/CardEditor.tsx` (Details tab: read-only gathered list), the frame (class `brainstorm`, lane
  header hidden), `src/client/canvas/CanvasView.tsx` (overlays for visible proposals), `src/shared/history.ts:115+`
  (`describeOne` cases: "Proposed in <title>", "Gathered into <title>", "Broken out of <title>", "Put back")

**Interfaces:**
- Produces: `proposalViews(board: Board): { id; title; description; rect: Rect; card: Rect; count: number; by: string
  }[]`; test ids `proposal-<id>`, `proposal-outline-<id>`, `theme-count-<cardId>`, `gathered-list`.
- [x] **Step 1: Write the failing tests:** `proposalViews matches proposalRect`; `a theme shows N stickies and its editor
  lists them read-only`; `a sticky shows its author's name`; `the outline takes no pointer events except its card`;
  `history reads Gathered into <theme> on a gathered sticky`.
- [x] **Steps 2–4:** `bunx vitest run src/client/brainstorm src/client/canvas src/shared/history.test.ts` FAIL →
  implement → PASS.
- [x] **Step 5: Commit** `✨ feat(client): draw stickies, proposals and themes`.

### Task 8: Acting on a brainstorm board (client)

**Files:**
- Modify: `src/client/interaction/useShortcuts.ts` (Enter, Escape, Tab per call 9), `src/client/canvas/CanvasView.tsx`
  (selected proposal; `readOnly` at :2015; "New brainstorm here" beside "New board here" at :1696),
  `src/client/canvas/menus.ts` (`canvasMenu` gains `newBrainstormHere`; a proposal card's menu: Accept, Reject; a
  theme's card menu: Break open), `src/client/toolbar/NewBoardButton.tsx` (Board / Brainstorm choice),
  `src/client/canvas/roles.ts:51` (`useBoardAccess` gains `canWriteOwn` on brainstorm boards for member accounts)
- Test: `src/client/interaction/useShortcuts.test.ts`, `src/client/brainstorm/brainstorm.test.ts`,
  `src/client/canvas/menus.test.ts`

- [x] **Step 1: Write the failing tests:** `Enter accepts and Escape rejects the selected proposal` (one undo step
  each); `Tab cycles pending proposals nearest the centre first`; `Escape without a selected proposal does what it
  did`; `Escape in an open DropChoice cancels the drop`; `Enter in the inline title edit is not an accept`; `the
  proposal card's buttons and menu do the same`; `a board viewer member drags own sticky, not Bob's`; `N works for a
  board viewer member on a brainstorm board, not on a main board`; `+ Board offers Brainstorm, gated by createsBoard`.
- [x] **Steps 2–4:** `bunx vitest run src/client` FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(client): accept, reject and create brainstorm boards without a dialog`.

# Part B: sending, the link that follows, archive

### Task 9: Sending is a move that leaves a clone (shared)

**Files:**
- Modify: `src/shared/boardTypes/api.ts` (`leavesCloneOnMove?: boolean`), `src/shared/boardTypes/brainstorm.ts`
  (true), `src/shared/types.ts` (`MovedRecord.leftClones?: Clone[]`, `card.arrive.moves?: SlotMove[]`),
  `src/shared/cardMove.ts` (`planMove` :173, `planUnmove` :368, `typeRefusal` :130-145), `src/shared/commands.ts:297`
  (`arriveCards` applies `moves` first) and the source-side apply of `card.moveToBoard`/`card.moveBack`,
  `src/shared/boardTypes/storyMap.ts` (`transferFrom: ['brainstorm']`, `cloneTo: ['brainstorm']`, allow `card.arrive`,
  `card.depart`), `src/shared/permissions.ts` (call 6's extra need)
- Test: `src/shared/cardMove.test.ts`, `src/shared/brainstorm.test.ts`

**Interfaces:**
- Consumes: `planMove(w: MoveWorld): MovePlan | { refused }`, `planUnmove(w: UnmoveWorld): UnmovePlan | { refused }`,
  the story map's push function in `src/shared/storyMap.ts`.
- Produces: `MoveWorld` unchanged in shape; a story-map target's `MovePlace` is the slot's rect; `MovePlan.arrive`
  carries `moves` for a story map.
- [x] **Step 1: Write the failing tests:** `a sticky sent to main arrives as a plain card with the first status and
  leaves a clone with its id`; `a theme carries its gathered stickies`; `a send to a taken story-map slot inserts and
  pushes like storyMap.place`; `moves onto a story map from any other board are still refused`
  (`NO_CARDS_ONTO_STORY_MAP`); `a card in a pending proposal is pruned by the send` (call 8); `a main board's move
  leaves no clone` (unchanged); `planUnmove removes the left clone`; `a send needs board admin on the brainstorm board`
  (`boardCommandNeeds` lists `manageBoard`); `more than MAX_CLONES sent is refused`.
- [x] **Steps 2–4:** `bunx vitest run src/shared/cardMove.test.ts src/shared/brainstorm.test.ts src/shared/storyMap*`
  FAIL → implement → PASS (existing story map and move tests unchanged).
- [x] **Step 5: Commit** `✨ feat(shared): send brainstorm cards by moving them and leaving a clone`.

### Task 10: The store sends across boards

**Files:**
- Modify: `src/server/store.ts:935-1092` (`applyMove` passes the registry so `planMove` sees `leavesCloneOnMove`; no
  new routing), `src/server/mcp/cloneTools.ts:127` (`move_card_to_board` takes `column` and `slot` for a story-map
  target)
- Test: `src/server/brainstorm.buntest.ts`

- [x] **Step 1: Write the failing tests:** `a send is one commitMany: the brainstorm board keeps a clone, the target has
  the card`; `a failing commitMany leaves both boards as they were`; `a send needs board admin here and editor on the
  target` (Ann not an editor of a `named` main board → 403 naming editor on the target; Bob, an editor here but not
  admin → 403 naming admin); `undoing a send restores both boards and removes the clone`; `undo is refused after an
  edit on the target`; `move_card_to_board from a brainstorm board sends into a story-map slot`.
- [x] **Steps 2–4:** `bun test src/server/brainstorm.buntest.ts` FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(server): send brainstorm cards through the move path`.

### Task 11: The link follows a release (server)

**Files:**
- Modify: `src/server/store.ts:875-905` (`applyLinked` release branch, call 11), `src/shared/storyMapRelease.ts:380`
  (the brainstorm wording)
- Test: `src/server/brainstorm.buntest.ts`, `src/shared/storyMapRelease.test.ts`

- [x] **Step 1: Write the failing tests:** `a release repoints the brainstorm clone in the same commit` (its `of` is the
  main card; the brainstorm log has a `clone.repoint` entry); `a release with no brainstorm clones writes nothing
  extra`; `unrelease is refused once the brainstorm link followed` (call 11's message); `clone.repoint is the server's
  only` (403 for an organisation admin over REST).
- [x] **Steps 2–4:** `bun test src/server/brainstorm.buntest.ts && bunx vitest run src/shared/storyMapRelease.test.ts`
  FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(server): a brainstorm link follows its card from the story map to main`.

### Task 12: Close the session and archive (shared + server + MCP)

**Files:**
- Modify: `src/shared/brainstorm.ts` (`archive`, `restore`; `checkWrite` refusing every new write on an archived board
  except `brainstorm.restore`, `clone.noted`, `clone.repoint`), `src/server/store.ts:37,212,252` (call 12),
  `src/server/app.ts:345`, `src/server/mcp.ts:58`, `src/server/mcp/brainstormTools.ts` (`close_session`),
  `src/shared/rollup.ts:94,193` (call 13)
- Test: `src/shared/brainstorm.test.ts`, `src/server/brainstorm.buntest.ts`, `src/shared/rollup.test.ts`

- [x] **Step 1: Write the failing tests:** `archive withdraws pending proposals and stamps the board`; `an archived
  board refuses every write but restore` (board admin and override: `board "<id>" is archived`); `a release still
  repoints a clone on an archived board`; `archived boards are left out of GET /api/boards and list_boards unless
  asked`; `the Overview count leaves archived boards out`; `restore undoes archive exactly`; `close_session archives and
  reports the unsent count`; `a brainstorm board adds nothing to a roll-up`.
- [x] **Steps 2–4:** the three suites FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat: close a brainstorm session and archive its board`.

### Task 13: Sending from the canvas (client)

**Files:**
- Modify: `src/client/canvas/cloneActing.ts:169,243,278` (call 10: `dropChoices`/`dropAcross`/`letGo` send at once from
  a brainstorm home; `cardTargets` :194 for the menu), `src/client/canvas/menus.ts:154` (`cardMenu` labels the move
  entry "Send to board ▸" on a brainstorm board and has no "Clone to board ▸"), `src/client/canvas/CanvasView.tsx:1290,
  1367` (slot outline on a story map for a brainstorm drag), `src/client/canvas/useCardNodes.ts:295-308` and
  `CardNode.tsx` (the `sent` mark "Sent · now on <board> / <lane>", beside `CloneLocationChip`)
- Test: `src/client/canvas/cloneActing.test.ts`, `src/client/canvas/menus.test.ts`

- [x] **Step 1: Write the failing tests:** `a drop from a brainstorm board onto a main lane sends at once, no
  DropChoice`; `onto a story map it lands in the slot under the card`; `the card menu says Send to board on a brainstorm
  board`; `a sent clone shows Sent · now on <board> / <lane>`; `⌘Z after a send sends card.moveBack`; `a refused send
  shows its message in the notice`.
- [x] **Steps 2–4:** `bunx vitest run src/client` FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(client): send brainstorm cards by dragging them to another board`.

### Task 14: Close session and archived boards (client)

**Files:**
- Modify: `src/client/canvas/BoardDecorator.tsx` (`CloseSessionButton` beside `StoryMapButton` :121/:401, board admin:
  a popover listing unsent stickies, themes and pending proposals with counts, and "Archive with N unsent"),
  `src/client/api.ts:115` (`archived`), `src/client/live/useCanvas.ts:396` (`refreshBoards` drops archived boards),
  `src/client/canvas/menus.ts:18` (`canvasMenu`: "Archived boards" → a list, open read-only, Restore for its board
  admin)
- Test: `src/client/live/useCanvas.test.ts`, `src/client/brainstorm/brainstorm.test.ts`

- [x] **Step 1: Write the failing tests:** `archived boards never load on the canvas`; `Close session lists what is
  unsent and archives with one click`; `Restore places the board again`.
- [x] **Steps 2–4:** `bunx vitest run src/client` FAIL → implement → PASS.
- [x] **Step 5: Commit** `✨ feat(client): close a session and restore archived boards`.

# Proof, demo and docs

### Task 15: e2e for the brainstorm board

**Files:**
- Create: `e2e/brainstorm.spec.ts`
- Modify: `playwright.config.ts` (access `testMatch` gains it; chromium `testIgnore` gains it),
  `e2e/access-helpers.ts` (`makeBrainstorm(page, { id?, title?, at? })`, `addSticky(page, boardId, { id?, title, x, y
  })`, `propose(page, boardId, { title, cardIds })`, `stickiesOf(page, boardId)`), `e2e/card-faces.spec.ts`
  (`VARIANTS` for the sticky, a theme, a sent clone, a proposal member)

- [x] **Step 1: Write the tests** (call 14's world, unique ids): `Ann creates a brainstorm board from + Board`; `Carol
  adds a sticky and can't move Bob's; Hannah can't add one`; `the agent's proposal gathers its stickies under a dashed
  outline`; `accept, break open and undo` (Enter, Break open, ⌘Z twice: as before); `Escape rejects and the stickies go
  home`; `send to main and to a story map, then release` (the brainstorm clone names the main card; ⌘Z on the story map
  is refused with call 11's message); `close the session with unsent stickies, then restore`.
- [x] **Step 2: Run** `E2E_PORT_OFFSET=460 bunx playwright test e2e/brainstorm.spec.ts e2e/card-faces.spec.ts` — PASS
  on the first attempt.
- [x] **Step 3: Commit** `✅ test(e2e): brainstorm board end to end`.

### Task 16: The frame budget with a full brainstorm

**Files:**
- Create: `e2e/performance-brainstorm.spec.ts` (canvas `perfb`; the `performance` project picks it up)
- Modify: `scripts/seed-demo.ts` (`--type <id>`), `playwright.config.ts` (seed `perfb-bs` with `--board perfb-bs
  --canvas perfb --cards 1000 --type brainstorm` in both `webServer` branches)

- [x] **Step 1: Write the spec** (one describe, `retries: 0`): 10 proposals of 5 made in `beforeAll` over the API
  (rerun-safe); p95 < 50 ms for scroll, drag pan and ⌘-wheel zoom at Far, Mid and Close; with 19 simulated users adding
  and dragging stickies, started as `performance-crowd.spec.ts` starts them.
- [x] **Step 2: Run** `E2E_PORT_OFFSET=460 bunx playwright test --project=performance e2e/performance-brainstorm.spec.ts`
  — PASS first time; a failure is fixed at its cause.
- [x] **Step 3: Commit** `✅ test(perf): brainstorm board frame budget`.

### Task 17: Demo, docs and the full gate

**Files:**
- Create: `e2e/demo/brainstorm.demo.ts` (access server, 1440×1080, saves `demo-output/brainstorm.webm`)
- Modify: `CLAUDE.md` (a "Brainstorm board is built" paragraph in the house style), the spec (an "As built" section;
  §13 stays as answered), `docs/superpowers/specs/2026-10-28-smartcards-design.md` §14 (board types),
  `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, `README.md` if it lists board types

- [x] **Step 1:** write the demo (stickies from three people, the agent proposes, Enter, break open, send to main and a
  story map, close session) and run `bun run demo brainstorm` — an `.mp4` in `demo-output/`.
- [x] **Step 2:** update the docs.
- [x] **Step 3: Run the gate:** `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e` —
  all green.
- [x] **Step 4: Commit** `📝 docs: brainstorm board as built`.

## Self-review

- Spec coverage: §4 → Tasks 1, 5, 8; §5 → 4, 8; §6 → 2, 6, 7; §7 → 3, 7, 8; §8 → 9, 10, 11, 13; §9 → 12, 14; §10 → 6,
  10, 12; §11 → 5, 16; §12 → calls 2–10, Tasks 7 (history), 15 (card faces); §13 → calls 7 and Task 17.
- Names: `Proposal`, `CardPos`, `brainstormOf`, `archivedOf`, `isTheme`, `viewerWrites`, `leavesCloneOnMove`,
  `leftClones`, `mayWriteCard`, `gatherLayout`, `proposalRect` are defined once (Tasks 1, 2, 4, 9) and used the same
  after. `clone.retarget`, `brainstorm.send`/`unsend`, `planSend`/`planUnsend`, groups and `BoardToolbar.tsx` from the
  first version are gone.
- Review Focus: each RF names its tests in the owning task.
