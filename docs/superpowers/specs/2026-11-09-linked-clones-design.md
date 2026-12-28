# Linked clones (PR 9, #16)

Status: designed on 2026-11-09 for PR 9 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 8
(`canvas/08-cross-board-links`). It builds on the stage-4 design (`2026-11-05-canvas-of-boards-design.md`) for storage,
the lock order and live, on the roles design (`2026-11-07-roles-design.md`, "As built in PR 5") for who may do what, on
the board types design (`2026-11-08-board-types-design.md`, call 14 and "As built in PR 7") for cross-board consent, and
on the cross-board relations design (`2026-11-08-cross-board-relations-design.md`, "As built in PR 8") for `CardRef`,
the end resolver and the restore rule. Ticket: #16. Nobody was available for questions; every open point is decided
under "Calls made by the designer" with why and what it costs if wrong, and marked **(call N)** where it is used.

## Intent

A team prepares work on one board and does it on another: "Saved searches" sits on the backlog-preparation board and
must also sit on the implementation board, where the delivery team walks it every morning. Today that is two cards that
drift apart. PR 9 makes it one card shown in two places: a **linked clone**. The card lives on its **owning board**,
with its one title, status, fields, notes and history. Another board of the same canvas, the **host**, holds only where
the card sits there: a lane, a column and a position. Editing the card on either board edits the one card; both boards
update live; the change is the owning board's, and the host's log gets a reference entry naming it, so the host's
"changed since" dots and check-in summary see it. A card deleted on its owning board leaves a greyed "deleted"
placeholder on the host until the owner's undo brings it back.

PR 9 builds the general mechanism: the clone, its commands, `StorageBackend.commitMany`, the reference entry, the
marker, read-only access and the placeholder. For `main` boards (the only type in production) a person makes a clone by
dropping a card on another board's lane. PR 10's story map is the first type that makes clones through its own flow (a
slice release).

## The model

```ts
// src/shared/clones.ts
interface Clone {
  /** Unique among this board's cards and clones: a card id on this board (call 4). */
  id: Id;
  /** The card it shows: on another board of the same canvas (call 3). */
  of: CardRef;
  laneId: Id;
  zoneId: Id | null;
  x: number;                                   // relative to the lane content area, as a card's
  y: number;
  /** The actor and time of its clone.add; shown on the card's back, never sent by a client (call 17). */
  createdBy: Stamp;
}
const CLONE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_CLONES = 500;                        // per host board (call 21)
function clonesOf(board: Pick<Board, 'clones'>): readonly Clone[];   // board.clones ?? []

// src/shared/types.ts
interface Board { /* … */ clones?: Clone[] }   // absent: none; the key goes again with the last clone (call 5)
```

- **Clones live in the host's board document** **(call 1)**, not in the canvas doc. They sit in its lanes and columns,
  move with them, block a lane's deletion and are drawn with its cards; their moves are the host's layout and go in the
  host's queue and log. The canvas doc doesn't change in PR 9.
- The code says `clone` and `Board.clones` where the roadmap says "placement reference", because `placements` already
  names where boards sit on a canvas (`CanvasDoc.placements`, `canvas.placeBoard`). The UI says "linked clone" **(call
  2)**.
- `validateBoard` appends `cloneErrors(board)`: at most `MAX_CLONES`; ids match `CLONE_ID` and are unique among the
  board's cards and clones (`duplicate card id "<id>"`, the message a card gets); `of.boardId` matches `BOARD_ID` and
  isn't the board's own id; `of.cardId` is a string; at most one clone per `of` (`card "<cardId>" of board "<boardId>"
  is on this board twice`); the lane exists; the column exists or is null; `x` and `y` are finite numbers; `createdBy`
  is a stamp. Whether `of` exists is **not** an invariant: it is checked when a clone is made, never after **(call 6)**,
  so a deleted card leaves its clones in place, as PR 8 leaves links.
- A board stored before PR 9 has no `clones` key and reads as none; nothing is written at open.

### Everything that places cards places clones

A clone takes room in its lane like a card. `placedItems(board): { id, laneId, zoneId, x, y }[]` (cards, then clones) in
`src/shared/clones.ts` is what geometry iterates wherever it iterates `board.cards` to place, fit or move cards on the
host:

- `lane.growUp` moves the lane's clones down with its cards; `lane.delete` refuses a lane that holds clones (`lane
  "<id>" still has 2 linked clones`, conflict, after the cards' message);
- `checkLayoutFits` (a lane or the content width can't shrink under a clone), the column widths in
  `src/shared/layout.ts`, and the column commands (`zone.add`, `zone.update`, `zone.move`, `zone.remove`, and
  `config.update { zones }`'s refusal of a column that still holds cards) treat a clone in a column as a card in it:
  clones move with their column;
- `placeCard` and `planDrops` (`src/shared/placement.ts`) treat clones as taken room, and `planDrops` turns a dropped
  clone into a `clone.move` where it turns a card into a `card.move`.

A clone is not a card for anything else on the host: relations, value cards, settle passes, card types and the `main`
type's `checkWrite` never see it **(call 12)**.

### The card a clone shows, and when it is gone

```ts
// src/shared/clones.ts: the PR 8 resolver, for clones
function cloneEnd(clone: Clone, boardOf: (boardId: Id) => Board | undefined): LinkEnd;   // = linkEnd(clone.of, boardOf)
```

`linkEnd` (PR 8, `src/shared/links.ts`) stays the one place that decides whether a referenced card exists: `card`,
`card-gone` (the board is there, the card isn't: deleted, or never there) or `board-gone` (the board isn't on this
canvas). It never throws (Review Focus 3). The server (MCP output, the reference entries) and the client (clone nodes,
the placeholder, the modal) all use it. No board can be deleted and no board leaves its canvas, so `board-gone` only
comes from storage that lacks a board, as for links.

## Commands

Five host-board commands in `src/shared/clones.ts`, routed by the shared `applyCommand` switch, all `core` in
`COMMAND_OWNER` (so `main` allows them unchanged), each one clone at a time.

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `clone.add { clone: { id?, of, laneId, zoneId?, x?, y? } }` | Places a clone of `of` on this board. Refused: a sent `createdBy` on a new write (`a clone's createdBy is set by the server`, invalid; replay takes the logged `createdBy` as it is: F16); `of` malformed (`a clone needs of: { boardId, cardId }`, invalid); `of.boardId` this board (`card "<cardId>" is already on this board`, invalid); a new write without `ctx.cloneSource` (`clone sources can't be checked here`, invalid; fails closed); the source board not on this canvas (`board "<id>" is not on canvas "<id>"`, not_found); the card missing there (`card "<cardId>" is not on board "<boardId>"`, not_found); the card is itself a clone there (`card "<id>" on board "<b>" is a linked clone of card "<c>" on board "<d>": clone that card`, invalid; call 7); board types that don't consent (`a "<owner type>" board's cards can't be cloned onto a "<host type>" board`, invalid; call 15); this board already shows that card (`card "<cardId>" of board "<boardId>" is already on this board: "<cloneId>"`, conflict; call 8); a 501st clone (`a board holds at most 500 linked clones`, invalid); the id taken by a card or clone (`card "<id>" already exists`, conflict); a missing lane or column (not_found, as for cards). Without `x`/`y` the clone goes to `placeCard`'s free spot in the lane; without `zoneId` to the column under its x, as `card.create` does. | the whole `Clone`: `id`, `zoneId`, `x`, `y`, `createdBy` filled; `cardIds: [cloneId]` | `clone.remove { cloneId }` |
| `clone.move { cloneId, laneId, zoneId, x, y }` | Moves the clone on this board. Refused: a missing clone (`linked clone "<id>" not found`, not_found), lane or column. | as sent; `cardIds: [cloneId]` | `clone.move` to where it was |
| `clone.remove { cloneId }` | Takes the clone off this board; the card stays on its owner. Refused: missing. | as sent; `cardIds: [cloneId]` | `clone.restore { clone: <the whole stored clone> }` |
| `clone.restore { clone }` | Puts a removed clone back exactly as it was, dangling or not. Accepted only as the exact inverse of the latest logged `clone.remove` of that id, once (`restore must match a recorded deletion`, conflict: `checkRestore` in `src/server/store.ts`, as for cards and notes; call 17); skips the source and consent checks (it may come back dangling, as it left); keeps the id and cap checks and one clone per card: when the host already shows that card through another clone, it is refused with `clone.add`'s phrase (`card "<cardId>" of board "<boardId>" is already on this board: "<cloneId>"`, conflict), checked before `validateBoard` (F17). | as sent; `cardIds: [cloneId]` | `clone.remove { cloneId }` |
| `clone.noted { owner: { boardId, seq, command }, cloneIds }` | The reference entry (below). Written only by the server, never sent: `checkNewBoardWrite` refuses it on every route, undo included, and in a batch (`"clone.noted" is written by the server only`, invalid; under login the guard's `manageCanvas` answers 403 first for anyone below SUPERADMIN: F13). Applying it changes nothing but the version: it **never registers its actor on the host**, on a new write or on replay (`applyCommand` skips `registerActor` for it), so the host's `people` and `agents` stay as they are and the actor is kept for attribution only (F1). On a new write it refuses a clone id the board doesn't hold. | as written; `cardIds` = its `cloneIds` | `null`: not undoable |

- **Dots and layout (F20, F27).** The four host commands report `cardIds: [cloneId]`, so the host's changed-since dots
  light the clone, and all four count as layout changes (`touchesLayout`), so `checkLayoutFits` runs after them. They
  have inverses, so the host type's `checkWrite` and settle passes run as for any write; `main`'s read cards only, so a
  clone is invisible to them (call 12) and a `clone.add` adds no settle step.
- **Batches.** `clone.add`, `clone.move`, `clone.remove` and `clone.restore` may be batch steps (a drop of several cards
  onto a host is one batch of `clone.add`s, one undo step; a dropped selection mixing cards and clones is one batch of
  `card.move`s and `clone.move`s). `clone.noted` never is.
- **Cards named through a clone.** `cardOf` on the host, given a clone's id, refuses with `card "<cloneId>" is a linked
  clone of card "<cardId>" on board "<boardId>": change it on that board` (invalid) instead of `not found`, so a REST
  client sending `card.setStatus` to the host learns where the card is. The client never does this: it sends edits to
  the owner **(call 9)**.
- **Replay** (the file backend's open and the client's board feed) passes no `boardTypes`, so `clone.add` accepts the
  resolved clone as logged without asking a source; the shape checks and `validateBoard` stay. A new write always has
  `boardTypes` (the store gives it on every path), so a new write without `cloneSource` fails closed.

`ApplyContext` gains:

```ts
/**
 * New writes: the card a clone.add names, as its board holds it now, read without that board's queue; null when the
 * board isn't on this board's canvas.
 */
cloneSource?: (ref: CardRef) => { boardType: BoardTypeId; card: 'card' | { cloneOf: CardRef } | 'missing' } | null;
```

## The reference entry and `commitMany`

### What is logged where (call 10)

An edit of a cloned card is a change on its owning board, with its actor, principal, inverse and undo, exactly as an
edit of any card. In the same commit, **each host board that holds a clone of a card the change touched** gets one
reference entry:

```ts
{ type: 'clone.noted', owner: { boardId: 'prep', seq: 42, command: 'card.setStatus' }, cloneIds: ['k7'] }
```

- It is a `ChangeEntry` of the host with the owner change's `actor`, `principal` and `at`, the host's own `seq`, the
  host's running check-in id as its `checkInId`, `inverse: null` and `cardIds` = its `cloneIds`. So the host's
  changed-since dots light the clone, the host's check-in summary counts it among the changes (it lists no line for it:
  F10), and anyone reading the host's log (`GET /api/boards/:id/changes`, MCP `get_changes`) sees who changed which
  clone's card and where to find the change.
- "Touched" is the owner change's `cardIds`, so every change of the card counts: edits, status, notes, moves, deletion
  and restore, and an undo of any of them (the undo is a new owner change). Changes of the owner's settings (a status
  renamed, a lane retitled) touch no card and get no reference entry, though a clone shows them live **(call 11)**.
- The owner change and its reference entries commit together through `commitMany`, or not at all: no reader ever sees a
  reference entry for a change that didn't happen, or a change whose host missed its entry. That is #16's "the change
  log is the owning board's, with a reference entry on the other", and why the roadmap gives PR 9 `commitMany`.
- "One change" (#16 AC 2) is the owner change: one undo step, one entry in the owner's log. The reference entry is a
  pointer to it, never undone and never sent by a client.

### `StorageBackend.commitMany`

```ts
// src/server/storage/backend.ts
type DocWrite =
  | { kind: 'board'; id: Id; change: ChangeEntry; state: Board; snapshot?: SnapshotWrite }
  | { kind: 'canvas'; id: Id; change: CanvasChangeEntry; state: CanvasDoc };
/**
 * Several commits as one unit. Resolved means every write committed; rejected means none did. Each document at most
 * once; each change's seq is its document's next. A single write is the same as commit or commitCanvas.
 */
commitMany(writes: readonly DocWrite[]): Promise<void>;
```

- **Refusals, before anything is written:** an empty list (`commitMany needs at least one write`, invalid); a document
  twice (`commitMany writes "<kind> <id>" twice`, invalid); a document that doesn't exist (`board "<id>" does not
  exist`, not_found); a seq that isn't the stored version + 1 (`board "<id>" is at version <v>, not <seq - 1>`,
  conflict). Board and canvas writes may mix, as the roadmap's shared decisions say; PR 9 writes boards only, PR 10's
  release may write a canvas too **(call 13)**.
- **SQLite and Postgres:** one transaction over every write's change row, state row and snapshot row, with `UPDATE …
  WHERE id = ? AND version = ?` so a stale seq rolls everything back. Postgres keeps its rule: a server-side failure
  means "not committed", a lost connection means "unknown" and the lock is reported lost. Supabase is the Postgres
  backend.
- **Files** have no transaction, so a journal is the commit point **(call 14)**: `commitMany` checks every write against
  the versions it tracks, writes `<dataDir>/_commits/<uuid>.json` (every write, whole) with the same temp-and-rename as
  `board.json`, then appends each change line, writes each state file and snapshot, and deletes the journal only after
  every line and state file was written. Once the journal is renamed into place the commit has happened: on any later
  failure, every document of the journal whose line isn't certainly appended goes into `broken` unconditionally (refused
  until reopen; unlike `appendToLog`'s truncate-then-reject), the failure is logged, the call doesn't reject, and **the
  journal stays** for the next `open()` (F11). A failure before the rename leaves no journal and nothing written. The
  version map the checks read is filled at `open()`/`openCanvases()` and kept by `createBoard`, `commit`,
  `createCanvas`, `commitCanvas` and `commitMany` (the file backend tracks no versions before PR 9). `open()` first
  rolls every journal forward: for each write, a log whose last seq is one short gets the line appended; a log that
  already holds that seq must hold the same entry, or open refuses (`storage holds a multi-document commit "<uuid>" that
  disagrees with board "<id>"'s log`) and releases the lock; then the journal goes. The roll-forward runs inside
  `open()` before the board scan and covers canvas writes too; snapshots need nothing (`restoreSnapshots` rebuilds a
  missing one at open). The usual replay then repairs `board.json`. The leading underscore keeps the board scan from
  taking `_commits` for a board, as with `_accounts` and `_canvases`.
- **`migrate-storage`** copies boards, canvases and their logs verbatim, so clones and reference entries come along; the
  source's `open()` rolls any journal forward first. Its "identical target" rule covers them; nothing changes in it.

### The store: who holds which queue (call 16)

`BoardStore` keeps an index, built at open and updated after each commit whose steps add, remove or restore a clone:
`"<ownerBoardId>/<cardId>"` → the host boards and the clone ids there. `clonesOfCard(boardId, cardId)` reads it without
copying.

1. A board write runs in its board's queue, as today. After `applyCommand`, the store looks up the change's `cardIds` in
   the index. None cloned: it commits with `commit`, as today.
2. Some cloned: the write gives up its turn before committing anything and is retried as a **write across boards**, in
   its canvas's queue (`withCanvas`), like `board.setCluster`. There it takes the owner's queue, applies the command
   again (on the board as it is then), looks the touched cards up again, takes each host's queue in turn, looks up once
   more which of the held hosts still hold a clone of a touched card, applies one `clone.noted` per such host through
   `applyCommand` (with the host's `boardTypes`, so a type that doesn't allow it refuses the whole write), and commits
   all of it with one `commitMany`. After it resolves, memory and the clone index follow for **every** board first, then
   the listeners run (owner, then hosts in id order). Every queue is released in a `finally`. **How the board turn hands
   over (F4).** The board turn decides and then calls `canvasStore.withCanvas(canvasId, () => this.applyAcross(…))`
   **synchronously**, without awaiting it, and returns a `{ rerouted: Promise<Applied> }` marker; `apply` awaits the
   inner promise. So the canvas queue takes rerouted writes in board-queue order, and the board turn never waits on the
   canvas queue. `applyNow` is split into `prepare(state, cmd, actor, opts)` (the JSON copy, `checkRestore`, `check`,
   the check-in id rule, `applyCommand`, `usedCheckInIds`, the `ChangeEntry`) and `finish(…)` (memory, index,
   listeners), and both paths call the same two, so the retried write repeats every check of the first try. **Guards
   (F19).** A reroute asked for inside a canvas turn throws an internal error (only `board.setCluster` and `createBoard`
   run there, and neither touches cards), so a future deadlock becomes a test failure. The index is updated on both
   commit paths (a host batch may itself touch a cloned card). `withCanvas` calls `checkOpen`, so a reroute after
   `close()` is refused, not lost.
3. **The lock order** becomes: a canvas queue turn may wait on board queues of its canvas, and may hold several of them;
   a board queue turn never waits on another queue. A board write that turns out to touch a cloned card ends its board
   turn (writing nothing) and hands itself to the canvas queue synchronously; it never awaits the canvas queue from a
   board turn (F4). No deadlock: every holder of two board queues runs inside the one queue of their canvas, and a board
   is on exactly one canvas. This replaces "no code path holds two board queues at once" in `CanvasStore.withCanvas`'s
   comment and the stage-4 design.
4. **Races it absorbs.** A clone added while an edit of its card is in flight may miss that edit's reference entry: the
   clone's own `clone.add` lights its dot, and the clone shows the card as it is. A clone removed meanwhile gets none
   (step 2 looks once more). A card deleted while a clone of it is being added lands the clone dangling, shown as such.
   `clone.add` reads its source through `cloneSource`, a synchronous getter (`BoardStore.cloneSource(canvasId, ref)`, no
   copy), never through the owner's queue, as PR 8's `linkBoard` does.
5. **The cost.** Writes on cloned cards wait behind canvas writes (views, links, area moves) and are applied twice.
   While a rerouted write on a board waits in the canvas queue, every later write on that board takes the canvas queue
   too, without being tried on the board first (the canvas turn repeats every check), so writes on a board land in the
   order they were sent, and a write that depends on an earlier one (a note added, then removed; an undo, then an edit;
   a card moved out of a lane, then the lane's deletion) is checked against a board that holds it. That window lasts
   until the rerouted writes commit. A write applied inside a canvas turn (`board.setCluster`) is applied in place: the
   rerouted writes were queued after that turn.

## Who may do what (call 19)

| What | Needs |
|---|---|
| See clones, placeholders and reference entries | `read` on the canvas (VIEWER is canvas-wide since PR 5) |
| Edit the card a clone shows (every `card.*` and `note.*` command, shared text) | `write` on the **owning** board: the client sends it there, so today's guard decides |
| `clone.add` | `write` on the host; the owning board isn't asked (call 18) |
| `clone.move`, `clone.remove`, `clone.restore` | `write` on the host |
| `clone.noted` | nobody: written by the server only |

- `BOARD_COMMAND_ACTIONS` gains `clone.add`, `clone.move`, `clone.remove`, `clone.restore` as `write`, and `clone.noted`
  as a `serverOnly` action that no role holds (403 for everyone, SUPERADMIN included; see "As built in PR 9").
- #16 AC 4: a clone's card is editable by EDITOR and up of the **owning** board's cluster, wherever it is shown, and
  read-only for everyone else. Someone who is EDITOR of the host only may move the clone around the host and remove it,
  not change the card. Someone who is EDITOR of the owner only may change the card through the clone on a host they only
  view, not move the clone there.
- #16's divergence case "no read access on the owning board" can't arise: VIEWER is canvas-wide and a clone never
  crosses canvases, so whoever sees the host reads the owner. If private boards come (a roles non-goal), the resolver
  reports such an owner as `board-gone` for that reader (no data change), as PR 8 call 17 plans for links.
- Login off: everyone may do everything, as today.

## Live

- No new message. The owner change goes out in the owner's board room and the reference entry in the host's, as any
  change does.
- **Subscriptions (call 20).** A host in view is only live for its clones if its owners are too. The client subscribes,
  after the boards with a card open and the region's boards, to the owning boards of the clones on the region's boards
  (`boardsInView(viewport, pane, frames, open, max, ownersOf?: (ids: readonly Id[]) => Id[])`: the owners of the
  region's clones follow the region, within `MAX_SUBSCRIBED_BOARDS`; F24). A modal opened from a clone puts the
  **owner** in `open`, for the shared-typing room.
- **Catch-up (F6).** A `clone.noted` names the owner change's `seq`. A client that receives one for an owner whose
  **applied** version is older (not subscribed, past the cap, or the subscription not caught up yet) fetches
  `/api/boards/<owner>/changes?afterSeq=<its version>`, as subscribing does. The check reads `BoardFeed.version()` (the
  applied `current`, new), never the shown board, which lags it by up to a frame. One catch-up per owner is in flight at
  a time; a newer seq arriving meanwhile runs it once more afterwards, like `refetch`'s `again`. So an edit shows on the
  host live even when the owner isn't subscribed.

## Client

### Drawing (calls 22, 23, 24)

- **Clone nodes.** `cloneViews(boards, previous)` in `src/client/canvas/clones.ts`, a pure function memoised in
  `CanvasView`, gives per host the clones as they are drawn: the owner's card with the clone's id, lane, column and
  position (`{ ...ownerCard, id, laneId, zoneId, x, y }`), or a placeholder when `cloneEnd` says the card or its board
  is gone, or nothing while the owner board isn't loaded (never `board-gone` for a board that is merely not loaded yet:
  PR 8 F19). It keeps each view object while its clone and its owner card are **equal by value** (identity first, then
  `JSON.stringify`, as `useCardNodes` does: the feed `structuredClone`s the whole board on every entry, so object
  identity never holds; F5), a `Map` by host and clone id, and keeps each host's array while all its views are kept. So
  an edit of another card on the owner, a `clone.noted`, or a pointer move keeps every clone node's identity. On the
  client `cloneEnd` passes `linkEnd`'s `cardOf` with the per-board id maps cached by `board.cards` (PR 8 F16), never a
  scan per clone (F22).
- `useCardNodes` takes the host's `clones` and builds them as card nodes of the host: node id `nodeId(hostId, cloneId)`,
  data `{ boardId: hostId, card, clone: { of, gone, lookups } }` with `gone` null, `'card'` or `'board'` and `lookups`
  the owner's `CardLookups`, kept by value per owner board as `lookupsRef` is (F15). They are culled, hidden in folded
  or closed lanes, dimmed during a walk and spotlit with the lane like the host's cards. The host's filters apply to a
  clone by its place (lane, column) and by its card's values compared by id (call 23). A clone carries no relation
  handles: relations and links attach to the owning card only (call 12).
- **The marker (call 22).** A clone's front shows a small linked-copy mark (`clone-mark-<clone id>`, Lucide
  `copy`, title "Linked clone: the card lives on <owner board>") at Mid and Close; at Close the front's footer also
  reads "<owner board> · <owner lane>", so a card moved to another lane on its owner says where it went (#16's "moved"
  divergence; PR 10 adds the story map's own "now in <lane>" note). The owning card's front shows "Also on <board>" (or
  "Also on 2 boards", the names in its title) at Mid and Close (`also-on-<cardId>`), from `clonedOn(boards,
  previous)`, identity-kept by value; its per-owner map holds `{ boardId, cloneId }` only, so a `clone.move` keeps it.
  `useCardNodes` reads its own board's `clonedOn` entry (as it reads `DanglingContext`) and puts each card's host list
  into that node's `data`, so only nodes whose list changed get a new node; no canvas-wide context reaches `CardNode`
  (F15). Neither mark takes pointer events, so ⌥-click and ⌃-click on a mark reach the card (the PR 8 lesson: overlays
  never swallow meeting gestures).
- **The placeholder (Review Focus 3).** A clone whose card is gone is drawn greyed in its place
  (`clone-gone-<hostId>/<cloneId>`): "Deleted on <owner board>" or "Its board isn't on this canvas", no status, no
  fields. At Close it has a "Remove" button (`clone-remove-<hostId>/<cloneId>`) for those who may write the host
  (`clone.remove`). Undoing the deletion on the owner (`card.restore`, the card back under its id) makes the clone whole
  again with no clone change.
- **Status set.** A clone shows its owner's statuses, types, people and fields (from the owner's lookups in its node
  data), so it looks exactly like the card on its owner (#16 AC 1, "the owning board's status set").
- **Far.** The Far layer draws a clone as a tile in its card's status colour (the owner's), and a placeholder as a grey
  tile; no marks at Far. No DOM. `farClones` is memoised on the views, never computed in the draw loop (F22).
- **"New" during a check-in.** A clone made during the host's running check-in carries the "New" flag, from its
  `createdBy.at`, as a card does (`useCheckIn`'s fresh set reads clones as well as cards; F25).

### Acting on a clone (calls 9, 24, 25)

- **Gestures go to the owner (F14).** ⌥-click (toggle Done), ⌃-click (the status pop-up, with the owner's statuses and
  keys), card-type keys, title editing, flipping and opening the modal on a clone act on the owning card. `CanvasView`
  provides `writesOf(boardId): BoardWrites | null` through `CanvasToolsContext`; `useBoardHandlers` resolves
  `cloneTarget(data)` (`src/client/canvas/clones.ts`) once per gesture and then uses the owner's `run` (the owner's
  feed, so the change shows at once; undo target `{ kind: 'board', boardId: <owner> }`), the owner's role for
  `canWrite`, the owner's board for `gestureCommand` and the pop-up's statuses, and the host's `say` for refusals. On a
  placeholder, content gestures send nothing and the modal and pop-up don't open.
- **Read-only by the owner's role.** Content gestures on a clone are on only when the viewer may write the owner
  (`useBoardAccess(owner)`), even on a host they only view; moving and removing the clone only when they may write the
  host. A viewer's ⌥-click on a read-only clone changes nothing and says "Read-only: changing this card needs EDITOR in
  <owner's group>" on the host's notice line.
- **N** creates a card on the board under the pointer, as today: over a clone, that is the host.
- **Moving a clone** drags it like a card on its host: the drop is one batch of `clone.move`s (and `card.move`s for
  cards in the same selection) through the host's 50% rule. A clone dropped outside its host's lanes snaps back.
- **Making a clone (call 25).** Dropping a card on a lane of another board of the canvas places a linked clone of it
  there, where it was let go (the host's 50% rule, through `planClones(host, drops, closed)` in
  `src/shared/placement.ts`), as one batch on the host (one undo step); the card itself snaps back home, unchanged.
  Today such a drop just snaps back. It needs `write` on the host and the two types' consent; a refusal snaps back with
  the host's notice ("You can't place cards on <board>: that needs EDITOR in its group", or the server's message). A
  clone dropped on a third board, or a card dropped on a board that already shows it, snaps back. No dialog. **For a
  selection (F21):** the board under the pointer at the drop decides. If it is a lane of another board, the selected
  cards of the dragged node's board are planned there with `planClones` as one batch (one undo step); cards outside its
  lanes and any clones in the selection snap back. Otherwise today's path runs. A card on a board the viewer only views
  isn't draggable (`draggable: canWrite`), so the gesture can't clone from such a board; REST and MCP can (a known
  limit).
- **The card modal** opened from a clone stays in the **host's** scope (keyed by the clone id), given the owner's card,
  lookups and writes; nothing asks for focus on the owner, so the modal and the status pop-up work during a walk, when
  focus is locked on the walked board (F14). It is the owning card's content (shared typing in the owner's room) with a
  line at the top: "Linked clone on <host>: the card lives on <owner>" (`card-clone-header`), and "Remove from <host>"
  (`card-clone-remove`) for those who may write the host. It has no "Delete card": a card is deleted on its owner. The
  modal of any card with clones lists them under "Also on" (`card-clones`, one row `card-clone-<hostId>/<cloneId>` per
  clone with its board and lane, and Remove for those who may write that host).
- **Undo.** Every clone command and every edit through a clone is an ordinary board step of the stack, so ⌘Z and ⇧⌘Z
  work on them during a check-in walk too (the walk only holds back steps that move boards: PR 8 I1). A redo of an
  undone `clone.add` sends `clone.restore`, which the host's log makes valid; nothing the client carries is trusted
  beyond that.
- **The check-in walk and summary (F10).** The walk stops only at the host's own cards; a clone is shown with its lane
  at the lane stop. The summary counts reference entries among the changes (unchanged code) and lists no line for a
  clone.

## MCP

New tools in `src/server/mcp/cloneTools.ts`; their schemas, `cloneTools({ read, write, … })` and `CLONE_INSTRUCTIONS` in
`src/server/mcp/cloneSchema.ts`, spread into `TOOLS` and the instructions in `src/server/mcp/schema.ts`, as
`linkSchema.ts` is; `mcp.ts` gets only the dispatch lines. A new size test keeps `mcp.ts` at most 300 lines and each
`src/server/mcp/*.ts` at most 400 (none existed before; F9) **(call 26)**:

- `clone_card { board, lane, column?, of: { board, card }, x?, y? }`: `clone.add` on `board` (the host); answers the
  clone with its card's title and status.
- `remove_clone { board, clone }`: `clone.remove` on the host.
- **The card tools follow a clone to its card.** `update_card`, `set_status` and `add_note` given a clone id on its host
  change the owning card on its owner (the owner's role decides; the answer says `edited card "<cardId>" on board
  "<ownerId>" (linked clone "<cloneId>" on board "<hostId>")`); `move_card` given a clone id moves the clone on its host
  (`clone.move`, with `placeCard` keeping clear of clones). `add_relation` and `remove_relation` with a clone end are
  refused with the `cardOf` message.
- **Resolution comes first (F8).** For `update_card`, `set_status`, `add_note` and `move_card`, `cardTarget(store,
  boardId, cardId)` runs before anything else; the authorize check, the roster join, the board `b` read for lookups
  (status, type, owner, field and value-card names: the owner's vocabulary) and the apply all use the resolved board. So
  an owner EDITOR who only views the host can change the card through it, and a host-only EDITOR is refused without
  joining the owner's roster.
- `get_board` lists the board's `clones`, each `{ id, of: { board, card }, lane, column, x, y, title, status, gone }`
  (`title` and `status` the card's, null when gone; `gone` null, `"card"` or `"board"`), and each card gains `cloned_on:
  [{ board, clone }]` when it has clones.
- The instructions (`CLONE_INSTRUCTIONS`) gain a paragraph: what a linked clone is, that its card is changed on its
  owning board with that board's roles (the card tools follow a clone there), and that the host's log holds a
  `clone.noted` per change.

REST needs no new route: clone commands are board commands on `POST /api/boards/:id/commands`, and the board JSON
carries `clones`.

## Board types (call 15)

- `clone.add` asks `crossBoard(registry, 'clone', <owner type>, <host type>)`: the owner's `cloneTo` and the host's
  `cloneFrom`. Restore, moves and replay never ask. `main` consents to `any`, so `main` to `main` clones work (the only
  pairing in production).
- **A type that accepts clones** (`cloneFrom` other than `[]`) must allow `clone.move`, `clone.remove`, `clone.restore`
  and `clone.noted` (asked through `typeAllows`, so `main`'s `'core'` passes unchanged; F18), which the store and undo
  need on any host; `boardTypeRegistry` refuses a definition without them (`board type "<id>" takes clones, so it must
  allow "<command>"`). `clone.add` is optional: a type that leaves it out accepts clones only through its own commands,
  which is how a type decides when a clone is made (#16's "the board type decides when a clone is created", PR 10's
  slice release). `main` allows every core command, so it needs nothing.
- `test-strip` lists none of them and consents to no clones, so its boards refuse clone commands with PR 7's message.

## Storage and migration

- No schema change: clones ride the board document (`board.json`, the SQL `boards.state`) and reference entries the
  board log. `commitMany` uses the existing tables. The file backend gains `_commits/`. Data from before PR 9 opens
  unchanged on every backend and nothing is written at open (a file data dir without `_commits/` has nothing to roll
  forward).
- Contract tests (`describeBackendContract`): clones survive commit and reopen; the `commitMany` rules above; a file
  replay of `clone.add`, `clone.move`, `clone.remove`, `clone.restore` and `clone.noted` gives the same board. File-only
  tests for the journal. `migrate.buntest.ts`: clones and reference entries copied, a rerun identical.

## Performance

- Clone nodes are card nodes of the host: culled with them, at most 500 per host (call 21), no DOM at Far.
- `cloneViews` and `clonedOn` keep object identity per clone; a change on the owner that touches no cloned card changes
  no clone node, and a change on a cloned card changes that clone's node only. A render test proves it, as PR 8's did
  for links.
- The owner's subscription adds one board room's traffic per owner of clones in view, nothing per clone.
- On the server, an edit of an uncloned card costs one index lookup per touched card. An edit of a cloned card is
  applied twice and waits on the canvas queue; reference entries are one small entry per host.
- Proven by a new spec `e2e/performance-clones.spec.ts` on its own canvas `perfc` with two 1,000-card boards (`perfc-a`,
  `perfc-b`, seeded by `playwright.config.ts` like `perfl`) and 300 clones of `perfc-a`'s cards on `perfc-b`: scroll,
  ⇧-scroll and drag pan at Close and Mid over the clones, a ⌘-wheel sweep through Far, and a drag pan while an agent
  changes the status of cloned cards every 250 ms, each under the p95 50 ms budget **(call 27)**. The existing perf and
  crowd specs are unchanged and must stay green.

## Non-goals

- Walk stops and summary lines for clones in a check-in (follow-up ticket, F10): the walk shows a clone with its lane,
  and the summary counts its reference entries among the changes.

- The story map, slice release, transfers and "now in <lane>" notes (PR 10). Undo of several boards as one step (PR 10).
- Clones across canvases (the roadmap's "nothing across canvases"); a clone of a clone; two clones of one card on one
  board (call 8).
- Moving a card's ownership to another board, or making a clone the owner.
- Relations or links drawn to clones; value cards, card-type reactions or settle passes on the host seeing a clone.
- A reference entry in the owner's log for clone steps on a host (the host's own log has them), or a canvas-log entry.
- Changing a clone's `of` in place (remove and add).

## Known limits

- **No gesture clone from a board one only views (F21).** Its cards aren't draggable, so a viewer of the owner who is
  EDITOR of the host makes the clone over REST or MCP.
- **The pointer picks the board, the card's centre picks the lane.** A card grabbed by a corner near a frame's edge can
  have its centre outside every lane of the board under the pointer; nothing is cloned and the card snaps back silently.
- **A clone's modal types in the owner's room**, so shared typing, presence and the viewer's open card are the owner's.
- **A clone shows the generic card front, not a custom card type's face.** Call 12 says card types never see a clone, so the
  face is skipped. A possible follow-up: `CardNode` reads `useBoardScope(clone.of.boardId, …)` for the owner's board.
- **A host's `clone.noted` read in a catch-up or refetch doesn't catch the owner up.** Only a `clone.noted` that arrives
  over the socket starts the owner's catch-up (`useCanvas`, `ownerChanged`). One the host reads in its own catch-up
  after a reconnect, or in a refetch after a gap, doesn't, to keep F6's one fetch per owner. A subscribed owner catches
  up on its own welcome; an owner outside the subscription cap keeps showing its card as it was until its next change
  is noted over the socket or a view change subscribes it.
- **Crowd with clones is unmeasured.** `performance-crowd.spec.ts` runs on boards without clones; clones are measured
  only in `performance-clones.spec.ts`.
- **The deadlock proof needs every host on the owner's canvas.** `cloneSource` guarantees it at `clone.add`; a feature that
  moves a board between canvases (PR 10's release) must keep it true or refuse while clones exist.

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 10 (every change of a cloned card writes a reference entry
on each host, moves included), call 16 (writes on cloned cards are retried through the canvas queue, which changes the
lock order and the ordering of writes on one board), call 25 (dropping a card on another board's lane makes a clone),
call 18 (the owning board isn't asked when its card is cloned), call 27 (the perf canvas is seeded on the web-server
command line, an additive change to shared setup).

1. **Clones live in the host's board document, not the canvas doc.** *Why:* they are positions in the host's lanes and
   columns, move with them, block its lane deletions and are drawn as its cards; their moves belong to the host's queue,
   log and role. *Cost if wrong:* moving them to the canvas doc later is a data migration of every host board.
2. **The code says `clone`/`Board.clones`, not "placement".** *Why:* `placements` already means board positions on the
   canvas. *Cost if wrong:* a rename.
3. **A clone shows a card of another board of the same canvas, never of its own board or another canvas.** *Why:* the
   roadmap's "nothing across canvases"; a card is already on its own board. *Cost if wrong:* none known.
4. **A clone's id is a card id of the host (unique among its cards and clones).** *Why:* node ids, changed-since dots,
   check-in summaries and selection all key on a card id per board, so a clone fits them all with no new id space. *Cost
   if wrong:* `card.create` with a chosen id that a clone holds is refused as a duplicate.
5. **`Board.clones` is absent until the first clone and goes again with the last.** *Why:* a stored board looks as
   before PR 9, and an undone first clone leaves the board deep-equal to before. *Cost if wrong:* none.
6. **Whether the card exists is checked when a clone is made, never after; nothing cascades from the owner into the
   host.** *Why:* the PR 8 rule (call 16): a cascade would be a write across boards on every deletion, and undo then
   needs nothing (Review Focus 3). *Cost if wrong:* placeholders stay until someone removes them.
7. **A clone of a clone is refused, naming the card to clone.** *Why:* one owner per card; a chain of clones would need
   a walk to find it. *Cost if wrong:* the drop gesture could follow the chain itself.
8. **At most one clone of a card per host.** *Why:* two places for one card on one board say nothing new and draw two
   identical nodes. *Cost if wrong:* a check to lift.
9. **The client sends every edit through a clone to the owning board; REST refuses card commands naming a clone with a
   message naming the owner; MCP's card tools follow the clone.** *Why:* the owner's queue, log, guard and undo then
   apply unchanged, and nothing on the server rewrites a command's target (a server-side redirect would make the guard
   and the undo target disagree). Agents get the convenience in one place. *Cost if wrong:* a REST client must look up
   `of`.
10. **Every owner change that touches a cloned card writes one `clone.noted` on each host holding a clone of it, in the
    same `commitMany`; moves on the owner included.** *Why:* #16 asks for a reference entry on the other board; the
    host's dots, check-in summary and log readers then see the change, which a facilitator walking the host needs.
    Filtering out owner moves would be a second rule for little gain (a move to another lane is news on the host). *Cost
    if wrong:* a host's dots also light for owner moves that don't change what the clone shows; a filter on
    `owner.command` drops them.
11. **Reference entries follow the card, not the owner's settings.** *Why:* a status renamed on the owner touches every
    card; noting it on every host would flood their logs. The clone still shows the new name live. *Cost if wrong:* a
    host's log doesn't say why its clones' status colours changed.
12. **A clone is a card only for placing, drawing, gestures and dots on its host; relations, links, value cards, settle,
    card types and chains never see it.** *Why:* those belong to the card on its owner; drawing a relation to a clone
    would claim the host's card is related. *Cost if wrong:* a host can't relate its own cards to a clone (relate the
    owning card through a link).
13. **`commitMany` takes board and canvas writes; PR 9 writes boards only.** *Why:* the roadmap's shared decision
    ("several board/canvas commits as one unit"), and PR 10's release may write a canvas; the contract test covers a mix
    now so PR 10 doesn't reopen storage. *Cost if wrong:* none.
14. **On files, a journal under `_commits/` is the commit point, rolled forward on open.** *Why:* the only
    all-or-nothing step a file system gives is a rename; a half-written set of logs would be a commit with no commit
    point. *Cost if wrong:* a journal that disagrees with a log stops the server from starting until it is looked at
    (never silently doubled or dropped).
15. **`clone.add` asks `crossBoard('clone', owner type, host type)`; a type taking clones must list the clone commands
    the store and undo need; `clone.add` is optional for it.** *Why:* board types call 14, and leaving out `clone.add`
    is how a type keeps clone-making to its own flow. *Cost if wrong:* none in PR 9: only `main` exists.
16. **A board write that touches a cloned card is retried as a write across boards in the canvas queue; a canvas turn
    may hold several board queues of its canvas.** *Why:* the owner change and its reference entries must commit as one,
    so the host queues must be held, and holding several queues is safe only when one queue serialises the holders; the
    canvas queue already does for `board.setCluster`. Writes on uncloned cards stay exactly as fast as today. The board
    turn hands over synchronously and never awaits the canvas queue (F4). *Cost if wrong:* while a rerouted write waits, every write
    on that board waits behind the canvas queue too (16.5); if the canvas queue gets busy (many links or views
    edited during a meeting), edits of cloned cards wait behind it; a per-canvas "across" queue separate from canvas-doc
    writes would fix that without changing the model.
17. **A clone's `createdBy` is the server's (refused when sent on a new write, taken as logged on replay: F16);
    `clone.restore` must equal the latest logged removal and keeps one clone per card (F17); `clone.noted` is never
    accepted from a client, undo included.** *Why:* the PR 8 lesson: the undo flag is the client's, so only what the
    server's log recorded may come back. *Cost if wrong:* none known.
18. **Making a clone needs `write` on the host only; the owning board isn't asked.** *Why:* a clone changes nothing on
    the owner, and its card stays editable only by the owner's EDITORs; #16 names no consent. The owner sees "Also on
    <board>" on its card. *Cost if wrong:* a team could see its card shown on a board it doesn't like; PR 8's approval
    setting could be extended to clones (`Board.incomingClones`).
19. **Editing the card through a clone needs `write` on the owner; moving or removing the clone needs `write` on the
    host.** *Why:* #16 AC 4 for the card; the clone's place is the host's layout. *Cost if wrong:* none known.
20. **The client subscribes to the owners of clones in view, and catches up an owner when a `clone.noted` names a newer
    seq.** *Why:* "visible live on both" must hold with the owner off screen; the catch-up covers the subscription cap.
    *Cost if wrong:* an owner's pointers and presence traffic arrive for a board not in view.
21. **At most 500 clones per host board.** *Why:* the board document is rewritten whole on each commit, and 500 is far
    more than a lane shows; the same cap as links per canvas. *Cost if wrong:* a constant, with the perf spec.
22. **A clone is marked by a linked-copy mark at Mid and Close and its owner and lane at Close; the owning card says
    "Also on <board>".** *Why:* #16 asks for the mark on the front; the owner's team learns where its card is shown
    (call 18). Marks take no pointer events. *Cost if wrong:* small text at Mid.
23. **The host's filters apply to a clone by its place and by its card's values compared by id.** *Why:* the default
    statuses, types and people share ids across boards, so filters mean the same; anything else needs a mapping between
    vocabularies that nobody asked for. *Cost if wrong:* on boards with their own statuses, a status filter on the host
    doesn't catch clones in the owner's matching status.
24. **Gestures on a clone act on its card through the owner; refusals show on the host's notice line.** *Why:* #16
    "editing the card on either board edits the one card"; the person is looking at the host. *Cost if wrong:* none
    known.
25. **Dropping a card on another board's lane makes a linked clone there; the card snaps back.** *Why:* the drop already
    has no other meaning (it snaps back today), it needs no dialog or menu, and it says where the clone goes in the same
    motion. Undo removes it. *Cost if wrong:* an accidental drop across a board edge makes a clone (⌘Z); if PR 10 or a
    later transfer wants that drop for moving a card, cloning moves to a modifier or a modal action.
26. **MCP gets `clone_card` and `remove_clone`; the card tools follow clones; `get_board` shows them.** *Why:* agents
    prepare boards and must not need to know which board owns a card they see. *Cost if wrong:* small tools later.
27. **The budget is proven on a new canvas `perfc` with two 1,000-card boards and 300 clones, seeded on the web-server
    command line like `perfl`, in its own spec file.** *Why:* the PR 8 precedent; existing suites read none of it and
    their describes and stores are unchanged; seeding over REST in `beforeAll` would measure a different board shape
    than every other perf spec. *Cost if wrong:* the main web server starts a little slower (two more seeded boards); if
    the start passes its 180 s timeout on a remote backend, the startup timeout is raised, never the budget.
28. **`clones.spec.ts` and the demo run on the access server (login on).** *Why:* AC 4 is a role rule. *Cost if wrong:*
    none; the other criteria hold with login off too (they are also proven at server level).

## Testing

- **Shared:** `src/shared/clones.test.ts`: `cloneErrors` (ids, cap, duplicates with cards, `of` on own board, twice the
  same `of`, lane, column, stamp); each command's validation with the design's phrases, resolved and inverses; inverses
  undoing exactly (deep-equal, the `clones` key gone after the last); `clone.add` placing at a free spot and a column;
  fail closed without `cloneSource`; consent through `crossBoard` with `test-strip`; replay accepting the resolved
  clone; `clone.noted` changing nothing but refusing an unknown clone on a new write; `cardOf`'s message; `cloneEnd` for
  whole, card-gone, board-gone (Review Focus 3); the geometry rules (growUp, lane.delete, layout fits, columns moving
  clones, `placeCard`, `planDrops` with clones, `planClones`). `permissions.test.ts`: the new actions, `clone.noted`
  failing closed. `registry.test.ts`: a type taking clones without the commands refused; `views.test.ts`:
  `checkNewBoardWrite` refusing `clone.noted` alone and in a batch.
- **Storage:** the backend contract (clones survive; `commitMany` all-or-nothing, stale seq, twice, missing document,
  mixed board and canvas, one write equals `commit`; file replay of the five commands); `file.test.ts` (journal rolled
  forward, already-applied journal removed without doubling, disagreeing journal refusing open and releasing the lock);
  `migrate.buntest.ts`.
- **Server:** `src/server/clones.test.ts` over REST: an edit of a cloned card commits the owner change and one reference
  entry per host as one (versions, actor, principal, `checkInId` of the host's check-in), none for an uncloned card;
  `commitMany` failing leaves every board as it was; concurrent edits on two boards each cloning the other's card both
  land (no deadlock); the roles of call 19 (AC 4) including a demotion before the turn; the restore rule; deletion and
  undo leaving and healing a placeholder; `clone.noted` refused on every route. `mcp.test.ts`: the two tools, the card
  tools following a clone, `get_board`'s output.
- **Client:** `src/client/canvas/clones.test.ts` (`cloneViews`, placeholders, identity, `clonedOn`, `cloneTarget`, the
  owners tier of `boardsInView`); render tests for the marks, the placeholder and node identity; handler tests for
  gestures going to the owner, read-only by the owner's role, moves by the host's role, a cross-board drop making a
  clone; the modal's header, Remove and "Also on".
- **e2e:** `e2e/clones.spec.ts` on the access project, one test per acceptance criterion, Review Focus 3, gestures
  through marks, a check-in walk with undo, plus the new performance spec; the existing specs unchanged and within
  budget.

## As built in PR 9

Where building decided something the sections above leave open or say differently. The 28 calls stand; the rulings
below qualify or complete them. The F-numbers are the findings of the preflight scan of the plan against the code, the
I- and M-numbers those of the task reviews.

### Rulings that changed a call or a rule

- **`clone.noted` is refused with 403 for every role, SUPERADMIN included (F13, stricter than the preflight's 400).** It
  is a `serverOnly` action that no role holds, so the guard refuses it before anything runs, on every route. It is
  refused alone and inside a batch (`checkNewBoardWrite`), and undo can't send it. The store writes it itself, past
  `store.apply`, with `ApplyContext.serverNote` set. `applyCommand` never registers its actor on the host (F1), on new
  writes or on replay, so a reference entry doesn't put the owner's editor on the host's roster.
- **`clone.restore` fails closed.** A new write needs `ApplyContext.verifiedRestore`, set by the store only when the
  restored clone matches what the host's own log removed; without it the shared apply refuses. A forged `clone.restore`
  from a host writer gets **409**: the guard passes, the host's log refuses a restore it never logged, and nothing is
  written. Replay accepts both `clone.restore` and `clone.noted` as logged.
- **`tidyLane` re-grids clones together with cards** (`placedItems` in `layout.ts`), and `LaneHeader` sends
  `clone.move` for the clones it moves. Without it a tidy would lay cards over clones.
- **`clone.add` runs the layout fit-check** (I1), so the undo of a clone's move can't be refused for lack of room.
- **The `commitMany` file journal.** A write is a journal of whole states under `_commits/`, written durably (fsync of
  file and directory) and rolled forward on open. A journal that is empty, unparseable or badly shaped, read
  successfully, counts as "never completed": it is moved to `.corrupt` (quarantined, not deleted) and open goes on. An
  I/O error reading it keeps the journal and refuses the open, so a committed write is never lost. Every entry is
  validated before anything is applied (kind, `BOARD_ID`/`CANVAS_ID`, seq of at least 1), so a journal can't name a path
  outside the data directory.
- **The store counts rerouted writes in flight per board (Task 4 I1, final review I1).** While a board has one, every
  new write on it goes to the canvas queue without a first try on the board (`applyAcross` repeats every check), except
  inside a canvas turn, where it is applied in place. A later write that depends on an earlier rerouted one is
  therefore checked against a board that holds it, and a write whose card lost its clones meanwhile can't overtake an
  earlier one (no lost update). This removed the preflight's known reorder (F28: a cloned card moved out of a lane,
  then the lane's deletion, refused with "still has cards"). Call 16.4's race (a clone made between the guard and the
  turn) is accepted.
- **The lock order (call 16, F4, F19).** A canvas turn may hold several board queues of its canvas; a board turn never
  awaits the canvas queue: it enqueues on it synchronously and returns a marker. An `AsyncLocalStorage` turn context
  (`applyNow`) makes any path that breaks this throw. Listeners and timers run `outsideTurn` (`turns.exit`), so a
  text-session save on a cloned card isn't taken for a nested turn (N1).
- **MCP.** The card tools resolve the clone before authorizing, joining the roster and reading lookups (F8); `move_card`
  on an orphaned clone is handled; the size test keeps `mcp.ts` and `src/server/mcp/*.ts` within their limits.
  `get_board` copies its cards (0.04 ms).
- **Test ids and notices.** The owner's card mark is `also-on-<cardId>`, the clone's mark is `clone-mark-<clone id>`
  and the placeholder `clone-gone-<clone id>`; a refused clone action shows its notice in the toolbar's `span.error`,
  not in `.canvas-toast` (which stays for canvas notices). Every earlier mention of `clone-of-…` in the design or plan
  reads `also-on-…`.
- **The owner's catch-up starts only from a socket `clone.noted` (final review M5).** See Known limits.
- **A clone's front shows presence from the owner's room** (`CardPresence` with `clone.of`, final review M3), where its
  modal types since the Task 8 fix.
- **A clone on the owner board never counts as a cloned card** (final review M4). `hostsOf` skips an id that is a clone
  on the owner board, so a clone that reuses a deleted card's id, still cloned elsewhere, writes no `clone.noted`.
- **Selecting a clone puts its host board in focus mode,** like any card, and the dim of other cards in the demo's
  scenes comes from that focus mode.
- **A clone's modal edits in the owner's room (Task 8 fix).** Shared typing, presence and the viewer's open card
  (`openCardBoardId`) are the owner's (`liveOf(boardId)`), not a solo session on the host. The host-only viewer is
  refused by the hub's write checks. `onDrop` refuses a drop onto a host the person may not write.
- **No card Delete key.** A card is deleted from its modal, so a clone offers Remove instead of Delete; Backspace on a
  selected clone does nothing.
- **`linkEnd` resolves clones as well (PR 8's resolver).** A link to a clone's card follows `cardOf`; relations and
  links still attach to the owning card only.
- **Pending links look solid during pan and zoom** (PR 8 performance fix B). This trades against PR 8's decision 19 and
  is recorded in the cross-board relations design ("Link lines are solid while the view moves"); not repeated here.
- **Performance.** `e2e/performance-clones.spec.ts` ran 3 times at 10 of 10 with the worst p95 at 33.4 ms. The Far → Mid
  frame is long (266 ms in dev, 117 ms in production) and known; the budget was never raised. Its canvas `perfc` is
  seeded by `playwright.config.ts` like `perfl`.
- **PR 10 constraint (C5).** A moved card's clones stay on the owner's canvas, so every host stays on the owner's canvas.
  The deadlock proof needs it; a release that moves boards between canvases must keep it true or refuse while clones
  exist.
  PR 10 keeps C5 by construction: the story map and its main board are on one canvas (a story map is made on its main
  board's canvas and nothing moves a board between canvases), so a release's hosts and owners stay together. The story
  map is the first type to make clones through its own flow: a release turns each slot into a clone of the card now on
  main, written with the owner's entry in one `commitMany`; the clones are ordinary PR 9 clones, and their undo is the
  release's undo ("As built in PR 10" in `2026-11-09-story-map-design.md`).
- **Ledger rulings that only qualify the plan:** `registry.test`'s fixture with `cloneFrom: []` is forced by the new
  board-type rule (F11); `mcp.test.ts`'s tool lists gained four lines; the walk test makes its clone before the walk.

## As built in UR1

User-review phase 1 (card faces; design `2026-11-10-user-review-design.md`, section 2.2 "Clone marks").

- **Mirror fix.** The front face of a flipped card is `visibility: hidden` from the flip's midpoint (at once with reduced
  motion); on unflip the active look becomes visible at t=0 under its still-hidden face and the opaque back covers it.
  The clone chip sits in the close look's layout flow, so no clone mark hangs outside its card. `.new-flag` (top -9px)
  and `.story-moved` (bottom -9px) still overhang; they are safe because they inherit the front's hidden visibility.
  Nothing on the front shows mirrored on the back. The guard is
  `e2e/card-faces.spec.ts`: for a plain card, a card linked to a value card, a clone's source, a clone and a placeholder
  (which does not flip) it checks computed visibility and `elementFromPoint` over the card grown by 12 px. A new card
  mark adds its variant there (the rule is in `CLAUDE.md`, "Rules").
- **One chip look.** `src/client/canvas/CloneChip.tsx`: the Lucide Link icon first, then the location, with an ellipsis
  and the full text in the button's title. `CloneLocationChip` on a clone ("Owner board · Lane"), `ClonedOnChip` on the
  source ("Test", "Test +2"), on the front and the back. At Mid zoom only the icon shows; at Close the text shows and is
  clickable. The `clone-foot` line and the "Also on…" bar are retired. Test ids: `clone-mark-<id>`,
  `clone-mark-<id>-back`, `also-on-<id>`, `also-on-<id>-back`. A released story-map clone shows the chip next to
  "Released".
- **Jump.** `src/client/canvas/cardJump.ts` (`CardJumpContext`, `planCardJump`): a plain click on the location centres
  the other card at Close zoom or closer, else fits its board's frame, else does nothing and says so in the canvas
  notice. The camera animates for `VIEW_JUMP_MS` (instant with reduced motion), and the card is focused and selected.
  With several clones the source chip opens a small list (`role=menu`; Esc or a pick returns focus to the chip, ArrowUp/ArrowDown move and wrap, a click on the chip toggles the list). ⌥, ⌃, ⌘ and ⇧ clicks fall through
  to the card's own gestures (`useBoardHandlers.ts` `onNodeClick` exempts `.clone-chip-text` from its button ignore).
  A jump is ignored during a check-in walk, as roll-up jumps are.

## As built in UR5

User-review phase 5 (move vs clone; design `2026-11-10-user-review-design.md`, section 2.2, "As built in UR5").

- **A clone follows a moved card.** When a card moves to another board of its canvas (`card.moveToBoard`), every clone
  of it on a third board is re-pointed at the card on its new owner in the same commit, by a server-only
  `clone.repoint { from: { boardId, seq }, clones: [{ cloneId, of }] }` on that board's log (403 for every role when a
  client sends it, as `clone.noted` is). A clone of it on the target is removed (`card.arrive.removeClones`) and comes
  back on undo (`card.depart.restoreClones`). The undo re-points every clone that then points at the card back to the
  source, also one made after the move. A host whose type can't show a clone of a card on the target refuses the move.
- **Drop and menu.** A plain drop on another board no longer clones at once: it asks `Move here (M)` / `Clone here (C)` /
  `Cancel (Esc)`. ⌥-drag clones at once (the `drag-clone` mark shows while it would), and the card menu has
  `Clone to board ▸ <board> ▸ <lane>`, which places the clone at the lane's default point (`defaultPlace`).
- **Known limit.** A clone added on an uninvolved board while a move commits can keep pointing at the source; Remove
  heals it.
