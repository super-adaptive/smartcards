# Story map (PR 10, #7)

Status: designed on 2026-11-09 for PR 10 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 9
(`canvas/09-linked-clones`). It builds on the board types design (`2026-11-08-board-types-design.md`: the contract,
`COMMAND_OWNER`, `crossBoard`, "As built in PR 7" on type-owned commands and replay, and PR 9's "types taking clones"
rule), the linked clones design (`2026-11-09-linked-clones-design.md`: `Clone`, `clone.noted`, `commitMany`, the
reroute through the canvas queue, call 16 and the lock order, the placeholder and undo, and the PR 10 constraint C5),
the cross-board relations design (`2026-11-08-cross-board-relations-design.md`: `CardRef`, `linkEnd`, "restore only what
the log recorded"), the roles design (`2026-11-07-roles-design.md`) and the stage-4 design
(`2026-11-05-canvas-of-boards-design.md`: placements, the canvas queue). Ticket: #7. Nobody was available for
questions; every open point is decided under "Calls made by the designer" with why and what it costs if wrong, and
marked **(call N)** where it is used. Conflicts between #7's wording and what PRs 7–9 built are listed under "Where this
design departs from #7's wording".

## Intent

A product team prepares its backlog before the delivery team walks it. Today that happens on a main board, where
half-shaped ideas sit next to work in progress. PR 10 adds the **story map**, the first board type besides `main`: the
large initiatives, epics or goals run across the top as columns, and each column holds its cards top to bottom in
priority order, one card per invisible **slot**. A team drags the **slice line** down to the depth it wants to commit
to and presses **Release slice**: every card above the line that hasn't been released yet moves to its column's lane on
the main board, and from then on it is one card shown in two places. The main board owns it; the story map keeps a
linked clone of it in the slot it came from, marked as released, so the map still reads as the whole plan. The story
map sits on the canvas next to its main board.

## Where this design departs from #7's wording

#7 was written before PRs 7–9. Where their as-built design says otherwise, this design follows them:

1. **`Board.kind: 'main' | 'storyMap'` is `Board.type`, and the id is `story-map`.** PR 7 built `Board.type` with
   `BOARD_TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/`, which refuses `storyMap`. The type id is `story-map`; its own commands are
   named `storyMap.*`, as command types are dotted camelCase (`valueCard.add`). A third type is a third registry entry
   (PR 7 call 1: built in, no plugin system).
2. **"The first zone" is the main board's leftmost column** (`columnBands(main)[0]`, by `x`, not array order: F13),
   or no column when the main board has none.
   The UI says "column" since the columns feature; stored names stay `zones`/`zoneId`.
3. **Slots are not clones before release.** An unreleased slot holds a card of the story map itself (its own title,
   status, notes, history). Release turns it into a linked clone (PR 9) of the card the main board now owns. "The slot
   holds a live reference" is that clone.
4. **"Edited on the main board since" is read from the main board's log.** The undo of a release is refused when any
   change on the main board after the release touched a released card (its `cardIds`), when a released card's clone
   is no longer in the story map, and when the main card is cloned on another board or named by a canvas link (F2). Moving the clone between slots of the story map doesn't block it **(call 14)**.
5. **The lane-delete veto is a new slot in the board-type contract**, `vetoLinked`, on the story map's side, as the
   board types design's "Cross-board rules" section announced. `main`'s own rules are not edited.
6. **#7's "Codebase" section is out of date.** Relations across boards (PR 8), board origins and several boards on one
   canvas (PR 2), and one write queue per board with `commitMany` across them (PR 9) exist; this design uses them.
7. **"Moves the card" is a transfer, not a re-parent.** The story map card leaves the story map and arrives whole on the
   main board (title, description, notes, fields, type data, creator and history line kept), with the story map's
   statuses, card types and fields mapped to the main board's by id **(call 9)**. Its id is kept when it is free on the main
   board (no card, clone, clone-index entry or other log entry names it: F3), otherwise it gets a new one **(call 10)**.

## The model

```ts
// src/shared/storyMap.ts
interface StoryMap {
  /** The main board this story map feeds: on the same canvas, of type `main`, fixed at creation (call 2). */
  mainBoardId: Id;
  /** For every column of the story map, the main board lane it feeds: chosen when the column is made, never changed. */
  columns: Record<Id /* zoneId */, Id /* laneId on the main board */>;
  /** The slice line: the number of slot rows above it (0 = at the top, nothing above). */
  slice: number;
}
const STORY_MAP_TYPE = 'story-map';
const MAX_SLOTS = 500;                         // per column: slots 0..499 (call 6)
const MAX_RELEASED = MAX_CLONES;               // 500 released items per story map: PR 9's per-board clone cap (F4)
const SLOT_PITCH = CARD_H + GAP;               // 150
const STORY_COLUMN_W = CARD_W + 2 * GAP;       // 240: one card wide, the least a story map column may be

// src/shared/types.ts
interface Board { /* … */ storyMap?: StoryMap }   // present exactly on `story-map` boards
```

- **Shape on every board.** `validateBoard` appends `storyMapShapeErrors(board)`: `storyMap` is present exactly when
  `boardTypeOf(board) === 'story-map'` (`a "story-map" board needs its story map` / `only a story map has a story
  map`); `mainBoardId` matches `BOARD_ID` and isn't the board's own id; `columns` is a record whose keys are exactly the
  board's zone ids and whose values are strings (`column "<id>" has no main board lane`, `story map link names column
  "<id>", which is not on this board`); `slice` is an integer in `0..MAX_SLOTS`. A board stored before PR 10 has no
  `storyMap` and reads as before.
- **The slot invariant, on new writes.** The story map type's `validate` (new writes and creation only, PR 7 call 10)
  appends `slotErrors(board)`: exactly one lane; every card and every clone sits in that lane, in a column (`zoneId` not
  null), at `x = column.x + GAP` and `y = GAP + slot × SLOT_PITCH` for an integer `slot` in `0..MAX_SLOTS - 1`; no two
  items share a column and a slot (`slot <n> of column "<name>" holds "<a>" and "<b>"`); every column is at least
  `STORY_COLUMN_W` wide; the lane is tall enough for its lowest item; no relations, value cards or check-in. Geometry
  helpers: `slotOf(item)`, `slotY(slot)`, `slotX(board, zoneId)`, `itemsOf(board)` (cards and clones with their column
  and slot), `occupant(board, zoneId, slot)`.
- **What an item is.** An item is a card of the story map (**unreleased**) or a linked clone on it (**released**, call
  3). A story map's clones are only ever made by a release: its type doesn't allow `clone.add`.
- **The story map's vocabulary.** A new story map gets a copy of its main board's statuses, done status, card types and
  fields (not its people, agents, lanes or columns) **(call 8)**, so a release maps them one to one in the usual case.
- **At most 500 released items per story map (F4).** Released items are clones, and PR 9's `MAX_CLONES` (500) is per
  board, checked by `validateBoard`. `planRelease` refuses a release that would pass it up front, with the story map's
  own message: `a story map shows at most 500 released cards; this release would make <n>` (invalid). It never reaches
  PR 9's generic `a board holds at most 500 linked clones`.

## The board type

```ts
// src/shared/boardTypes/storyMap.ts
const storyMapBoardType: BoardType = {
  id: 'story-map', name: 'Story map',
  commands: [
    // required (PR 7 call 7)
    'batch', 'board.setCluster', 'card.update', 'config.update',
    // cards and notes; card.create only into an empty slot (the slot invariant), storyMap.add inserts and pushes
    'card.create', 'card.setStatus', 'card.toggleDone', 'card.move', 'card.delete', 'card.restore',
    'note.add', 'note.remove', 'note.restore',
    // its one lane and its columns' look; columns come and go through storyMap.addColumn and storyMap.removeColumn
    'lane.update', 'zone.update', 'zone.move',
    // a host of clones (PR 9's rule: clone.move, clone.remove, clone.restore, clone.noted; clone.add left out)
    'clone.move', 'clone.remove', 'clone.restore', 'clone.noted',
    // its own
    'storyMap.add', 'storyMap.place', 'storyMap.setSlice', 'storyMap.addColumn', 'storyMap.removeColumn',
    'storyMap.release', 'storyMap.unrelease',
  ],
  layout: { frameSize: boardFrameSize },            // lanes × columns, as main: one lane, its columns
  init: initStoryMap,                               // new: the board a creation starts from (below)
  apply: applyStoryMapCommand,                      // new: applies the commands it owns (below)
  validate: slotErrors,
  vetoLinked: vetoLinkedLaneDelete,                 // new: a veto on a write to the board it is linked to (below)
  crossBoard: { cloneTo: [], cloneFrom: ['main'], transferTo: ['main'], transferFrom: [],
                linkTo: [], linkFrom: [] },
};
```

- `BUILT_IN_BOARD_TYPES` holds `main` and `story-map`; `COMMAND_OWNER` gains the seven `storyMap.*` commands as
  `'story-map'` and two core commands (`card.arrive`, `card.depart`, below) as `'core'`. `main` allows every core
  command and none of the story map's, so `storyMap.*` on a main board is refused with PR 7's message, and `main`'s
  definition is not edited.
- No relations, links, value cards, check-ins, lane creation or deletion, `lane.growUp`, `lane.reorder`, `zone.add`,
  `zone.remove` or `clone.add` on a story map **(call 4)**: they are left out of its list, so they are refused with PR
  7's message. `config.update` is required; a patch of `zones` that adds or removes a column breaks the shape rule
  (`story map link names column …`), so columns still change only through the story map's commands.
- `crossBoard`: a release asks `crossBoard(registry, 'transfer', 'story-map', 'main')` and `crossBoard(registry,
  'clone', 'main', 'story-map')`. `main` consents to `any`. A main card dropped on a story map, or a story map card on a
  main board, is refused (no `clone.add` there; `cloneTo: []`): the client snaps it back with a notice **(call 19)**.

### What the contract gains (call 1)

```ts
// src/shared/boardTypes/api.ts: three optional members; main has none of them
interface BoardType {
  /* … PR 7's members … */
  /** The board a creation of this type starts from; messages refuse the creation. */
  init?(board: Board, input: BoardTypeInit): Board | string[];
  /**
   * Applies a command this type owns (COMMAND_OWNER), on new writes and on replay. Throws CommandError, like core. The
   * core helpers arrive as an argument, so a type module imports nothing from commands.ts (no import cycle: F11).
   */
  apply?(board: Board, cmd: Command, ctx: ApplyContext, core: CoreHelpers): Outcome;
  /** Messages that refuse a write on `other`, a board this one is linked to; asked by the store, never on replay. */
  vetoLinked?(self: Board, other: Board, resolved: Command): string[];
}
type BoardTypeInit = { linked: Board | null };   // the board it is created for (a story map's main board)
/** What commands.ts hands a type's apply: a core step on the same working copy, and the lookups that throw. */
interface CoreHelpers {
  apply(board: Board, cmd: Command, ctx: ApplyContext): Outcome;
  laneOf(board: Board, laneId: Id): Lane;
  zoneOf(board: Board, zoneId: Id): ZoneDef;
  cardOf(board: Board, cardId: Id): Card;
  error(code: CommandError['code'], message: string): Error;   // builds a CommandError
}

// src/shared/commands.ts
interface ApplyContext {
  /* … */
  /** New writes only: the seq this change will get (`before.version + 1`), set by `prepare` (F7). */
  seq?: number;
  /** New writes of storyMap.addColumn only: the main board's lane ids, read while its queue is held. */
  linkedLanes?: () => Id[] | null;
}
```

- **Dispatch (F11).** The core switch ends in a `never` check, so it has no open `default` for type-owned commands:
  each of the seven `storyMap.*` gets an explicit case that calls `BUILT_IN_BOARD_TYPES.get(COMMAND_OWNER[type]).apply(
  board, cmd, ctx, CORE)`, looked up in the built-in registry (never `ctx.boardTypes`), on new writes and on replay
  alike: that is "As built in PR 7"'s rule that a type's own commands must replay while its rules run on new writes
  only. The type check before it (step 1 of the shared apply) still refuses the command on a board whose type doesn't
  list it. `apply` mutates the working copy the switch hands it, exactly as the core cases do, and reaches core only
  through `CORE` (the `CoreHelpers` commands.ts builds once).
- **Its own seq (F7).** The resolved release's inverse names the release's own seq. `ApplyContext` gains `seq?`, which
  `prepare` sets to `before.version + 1` on every new write; the type's `apply` refuses a new release without it
  (`a release needs its seq`, invalid). Replay never rebuilds an inverse: it takes the logged one.
- **The registry** refuses an `apply` on a type that owns no command and a type that owns commands without `apply`
  (`board type "<id>" owns commands, so it must apply them`).

## Commands

### Story map commands (owner `story-map`, applied by its `apply`)

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `storyMap.addColumn { column: { id?, name, …look, width? }, laneId, index? }` | Adds a column linked to main board lane `laneId`, at `index` (default: last, at the columns' right edge, `rightEdge(zones)`, which `columns.ts` exports for it), `width` at least and by default `STORY_COLUMN_W`; never `appendColumn`'s rule that a first column fills the content width (F12). A column inserted at `index` shifts the columns to its right by its width, their items with them (logged as `moves`). Its look is checked with the checks `zone.add` uses. Refused: a new write without `ctx.linkedLanes` (`story map columns can't be checked here`, invalid; fails closed); `laneId` not a lane of the main board (`lane "<id>" is not on board "<mainId>"`, not_found); a name or look `zone.add` refuses (same messages); an id taken (`column "<id>" already exists`, conflict). Several columns may feed one lane **(call 5)**. On replay the logged link is taken as it is. | the whole column with its id, `x`, `width`, `index` and `laneId` | `storyMap.removeColumn { zoneId }` |
| `storyMap.removeColumn { zoneId }` | Removes an empty column and its link. Refused: missing (`column "<id>" not found`, not_found); still holding items (`column "<name>" still holds 3 cards`, conflict). The command packs the columns to its right left by its width itself, their items with them, through a core `config.update { zones }` step (so `followColumns` moves the items; F12: `zone.remove` leaves a gap and moves nothing). | as sent, with the `moves` of the packed columns' items | `storyMap.addColumn` with the whole column, its `laneId` and `index` (which shifts them back) |
| `storyMap.add { card: CardInput without laneId/x/y/zoneId/relatedTo, zoneId, slot }` | Creates a card in `slot` of column `zoneId`, inserting and pushing (below). `card.create`'s own refusals apply (title, status, owner, type data). | `card` with its id, `zoneId`, `slot`, the `moves` the push made and the lane `height` when it grew | `batch [card.delete {id}, the pushed items moved back, lane.update {height: old}]` (core steps) |
| `storyMap.place { itemId, zoneId, slot }` | Moves a card or clone of this story map to `slot` of column `zoneId`, inserting and pushing. Refused: a missing item (`card "<id>" not found`), column or slot out of range (`slot must be an integer from 0 to 499`). | as sent, with `moves` and `height` | `batch` of `card.move`/`clone.move` putting every moved item back, and `lane.update` when it grew (core steps) |
| `storyMap.setSlice { slice }` | Moves the slice line. Refused: not an integer in `0..MAX_SLOTS`. | as sent | `storyMap.setSlice` with the old value |
| `storyMap.release { cardIds? }` | Sent by clients; the store resolves it (below) and only the resolved form is ever applied or logged. A new write that isn't the store's own (its private server-note marker, F22) is refused (`a release is resolved by the server`, invalid), and so is one without `ctx.seq` (F7). | `{ mainBoardId, mainSeq, items: { id, card, mainCardId, laneId, zoneId, x, y }[], createdBy }` (see Release) | `storyMap.unrelease { releaseSeq: ctx.seq }` |
| `storyMap.unrelease { releaseSeq }` | Sent by clients (as an undo); the store resolves it (below). The same server-note rule. | `{ releaseSeq, mainBoardId, mainSeq, items: { id, card, zoneId, x, y }[] }`: each item's place is the clone's slot at resolution, logged so replay never recomputes it (F16) | `storyMap.release { cardIds }` (a redo releases the same cards) |

**Never batch steps (F6).** `storyMap.release`, `storyMap.unrelease`, `storyMap.addColumn`, `card.arrive` and
`card.depart` join the batch exclusion list of `applyCommand` (beside `checkIn.*`, `board.setCluster` and
`clone.noted`), each refused with `<type> cannot be part of a batch` (invalid), so a batch can't carry them past the
hand-over below.

**Replay applies what was logged (F16).** The resolved `storyMap.add` and `storyMap.place` carry `moves` and `height`,
the resolved `storyMap.removeColumn` and `storyMap.addColumn` their `moves`, and the resolved `storyMap.unrelease` each
item's `zoneId`, `x` and `y`. On replay the type's `apply` puts items exactly where the entry says and never runs insert
and push, the packing or the slot choice again.

**Insert and push (call 7).** `placeItem(board, itemId, zoneId, slot)` in `src/shared/storyMap.ts`, used by
`storyMap.add` and `storyMap.place`:

1. Take the item out of its slot, if it has one (so moving it within its own column frees its old slot first).
2. If `slot` of `zoneId` is empty, put it there. Otherwise find the first empty slot at or below `slot` in that column
   (`r`), move every item in slots `slot..r-1` down by one, and put the item in `slot`. Items below `r` don't move.
   When the push would go past slot 499, the command is refused (`column "<name>" is full`, invalid).
3. Grow the lane, never shrink it, to `GAP + (lowest slot + 2) × SLOT_PITCH`, so there is always an empty row to drop
   into below the lowest card.

The resolved command lists every item it moved (`moves: { id, from: { zoneId, slot } }[]`) so the inverse and the
client's "pushed" animation need no recomputation. A `card.move` or `clone.move` sent directly (REST) must land exactly
on an empty slot: the slot invariant refuses anything else. A `card.restore` (an undo of a deletion) puts the card back
in its slot; if another item took that slot meanwhile, the slot invariant refuses the undo with its message (a known
limit).

**Dots and layout.** Every command reports the items it changed in `cardIds` (the added or placed item and every pushed
one; for the release and unrelease, the released items), so the changed-since dots light them. `storyMap.add`,
`storyMap.place`, `storyMap.addColumn` and `storyMap.removeColumn` count as layout changes (`touchesLayout`), so
`checkLayoutFits` runs after them.

### Two server-only core commands (owner `core`)

| Command | Effect | Inverse |
|---|---|---|
| `card.arrive { from: { boardId, seq }, cards: Card[], heights: { laneId, from, to }[] }` | Puts whole cards on this board (a release's main side): each id free, lane and column there, status, type, fields and owner valid here (the store mapped them, call 9); grows each named lane from `from` to `to` first. `from` names the story map and its release's seq, as `clone.noted`'s `owner` does, so the main board's log points back to the release (F14). `cardIds` = the cards' ids. | `null` |
| `card.depart { to: { boardId, seq }, cardIds, heights: { laneId, height }[] }` | Takes cards off this board (an undone release's main side; `to` names the story map and the unrelease's seq) and sets each named lane back to `height`, the height before the release, **only while the lane is still at the height the release gave it** (F10): a lane someone resized since keeps its height. `cardIds` = the ids. | `null` |

Both are `serverOnly` in `BOARD_COMMAND_ACTIONS` (403 for every role), refused by `checkNewBoardWrite` on every route,
alone and inside a batch (`"card.arrive" is written by the server only`), refused as batch steps by the apply (F6),
and accepted on a new write only with `ctx.serverNote`, the flag the store already sets for `clone.noted` (its comment
now says "the entries the store builds itself"). The store sets it only through `prepare`'s private parameter (below,
F22), never through `ApplyOptions`. They replay as logged. The main board's entry takes `checkInId` from the main
board's running check-in, as `prepareNote` does; arrivals are not lines of that check-in's summary (a known limit,
F14). They never register their actor on the board's roster, as `clone.noted` doesn't
(PR 9 F1): the person who released is on the story map's roster, not necessarily on the main board's.

## Release

### What a release does (calls 9–12)

A client sends `storyMap.release {}` (or, for a redo, `{ cardIds }`) to the story map. The store resolves it in the
canvas queue, holding the story map's queue and its main board's (below), with `planRelease(storyMap, main, cmd, ctx,
taken)` in `src/shared/storyMap.ts`, where `taken(id)` is the store's free-id test (item 3):

1. **Which cards.** Without `cardIds`: every **unreleased** item (a card, not a clone) in a slot above the line (`slot <
   slice`), in column order, then slot order. With `cardIds` (a redo): exactly those, each an unreleased card of this
   story map in a linked column, in the same order; the slice is not asked. Nothing to release is refused (`nothing above
   the slice line to release`, invalid), and so is an unknown or released id in `cardIds` (`card "<id>" can't be
   released: it is not an unreleased card of this story map`, conflict). A release that would leave more than
   `MAX_RELEASED` released items is refused up front: `a story map shows at most 500 released cards; this release would
   make <n>` (invalid, F4).
2. **Where they go on the main board.** Each card goes to its column's linked lane, in the main board's leftmost column
   (`columnBands(main)[0]`, by `x`, whose band reaches the content edge when it is also the last column: `placeCard`'s
   area; or no column when there is none: F13), on a **free row**: the cards of one release for one lane fill, left to
   right and then row by row, the rows of that column's band below its lowest item (or from the top, `y = GAP`, when the
   band is empty in that lane), within the band's width (`placeCard`'s grid, at least one card per row; `placement.ts`
   exports `PITCH_X` and `columnsOf` for it) **(call 11)**. Each lane grows to fit its lowest new card (`heights`, each
   with the height before and after). The content width never changes (a card in a too-narrow first column overhangs
   it, as `placeCard`'s cards do today).
3. **What arrives.** Each card arrives whole: id, title, description, notes, priority, link, creator and `updatedAt`
   kept; its `statusId`, `previousStatusId`, `typeId` and `fields` keys mapped by id to the main board's (a status the
   main board doesn't have becomes the main board's first status; an unknown `previousStatusId` becomes null; a card
   type it doesn't have becomes none, and the card's `typeData` goes with it; a field it doesn't have is dropped, and so
   is a value main's definition of that field id refuses, so the release isn't refused over one value: F14); `owner`
   kept when the main board's roster has that person or agent, otherwise none; `valueCardIds` dropped (value cards belong
   to lanes) **(call 9)**. **Its id stays when it is free on the main board, otherwise the store's `newId` gives one**
   (`mainCardId`) **(call 10)**. An id is free on the main board when all three hold (F3): the main board holds no card
   or clone with that id; no board clones `{ main, id }` (the store's clone index, `clonesOfCard`: a deleted main card
   that hosts still show as a placeholder); and no entry of the main board's log names it in `cardIds` other than
   `card.arrive` and `card.depart` entries from this story map (a deleted card main can still restore). The last clause
   keeps "a redo re-releases with the same ids".
4. **What the story map keeps.** Each released card is replaced, in the same slot, by a linked clone with **the card's
   own id** (call 3): `{ id, of: { boardId: main, cardId: mainCardId }, laneId, zoneId, x, y, createdBy }`, `createdBy`
   the releasing actor and time. The resolved release logs the story map card as it was (`items[].card`), so its undo
   restores exactly what was released, from the log (the PR 8 lesson).
5. **One change, two entries, one commit.** The story map logs the resolved `storyMap.release` (with `mainSeq`, the
   main entry's seq) and the main board logs `card.arrive`, both with the releasing actor, principal and time, committed
   with one `commitMany`. Memory, the clone index and the story map index follow for both boards (both are adopted
   before either is notified), then the listeners run **owner first: the main board (`card.arrive`), then the story
   map** (F5), as PR 9's `applyAcross` notifies the owner before its hosts, so no client draws the new clones as
   "Deleted on" placeholders before their cards arrive. No `clone.noted` is written for a release: the release itself
   is the story map's entry for those clones.
6. **The slice line stays where it is.** Released items above it are clones, so pressing Release again releases only
   cards placed above the line since.

The story map's resolved entry has an inverse, `storyMap.unrelease { releaseSeq }`, so the client's undo stack needs
nothing new: the release's answer is pushed as a board step on the story map, like any change **(call 13)**.

### Undo and redo of a release (call 14)

`storyMap.unrelease { releaseSeq }` takes nothing else from the client. In the canvas queue, holding both queues, the
store resolves it with `planUnrelease(storyMapChanges, mainChanges, storyMap, main, releaseSeq, refs)`, where `refs:
{ clonesOf(ref: CardRef): readonly CloneAt[]; linksNaming(ref: CardRef): readonly CanvasLink[] }` is supplied by the
store from its clone index and the canvas doc (F2):

- Refused when the story map's log has no `storyMap.release` at that seq (`no release at change <seq> of this story
  map`, not_found); when a later `storyMap.unrelease` already names it (`that release was already undone`, conflict);
  when any main board entry after the release's `mainSeq` names a released card's **`mainCardId`** in its `cardIds`
  (not the story map id, which differs under call 10: an edit, a status, a note, a move, a deletion and restore, a
  relation added, a value-card link: `"<title>" changed on <main title> since the release, so the release can't be
  undone`, conflict); when a released card's clone is no longer in the story map, or no longer shows that card
  (`"<title>" is no longer on the story map, so the release can't be undone`, conflict); **when the main card has a
  clone on any board other than this story map's own clone of it** (`refs.clonesOf`: `"<title>" is also shown on
  <board title>, so the release can't be undone`, conflict); and **when a canvas link names the main card at either end,
  in any state** (`refs.linksNaming`: `"<title>" is linked from <board title>, so the release can't be undone`,
  conflict). The last two are read inside the canvas turn; link commands run in the same canvas queue, so they can't
  race it. Slot moves of the clones on the story map don't refuse it.
- Otherwise the story map logs the resolved `storyMap.unrelease { releaseSeq, mainBoardId, mainSeq, items: { id, card,
  zoneId, x, y }[] }`, which replaces each clone with its logged card **at the clone's current slot** (logged, F16; a
  logged status the story map no longer has is mapped with call 9's fallback, so a vocabulary edit doesn't refuse the
  undo), and drops the `clones` key when no clone is left, as the board had it (F15); the main board logs `card.depart
  { to, cardIds, heights }` with the heights the release logged before it grew them (each applied only while the lane is
  still at the height the release gave it: F10): one `commitMany`. Both boards are adopted, then the listeners run
  **story map first** (its clones are cards again), then the main board (F5). Right after a release (nothing touched),
  both boards are back where they were (#7 AC 6).
- The answer carries the inverse `storyMap.release { cardIds }` (the story map ids), so ⇧⌘Z re-releases the same cards:
  to the same lanes, on a free row as above, with the same ids where they are free.

The undo is one undo step across both boards (#7: "one step across both boards"), because it is one story map change
whose resolution writes both. A main board user's ⌘Z never undoes a release: `card.arrive` has no inverse.

### The store: who holds which queue (call 12)

- **Routing by type, first (F6).** In `applyNow`, **before** the in-flight test and before `prepare`, a
  `storyMap.release`, `storyMap.unrelease` or `storyMap.addColumn` sent to a story map always takes PR 9's hand-over to
  `applyLinked`: the board turn writes nothing, enqueues `withCanvas(…, () => this.applyLinked(…))` on the canvas queue
  **synchronously** and returns the `{ rerouted }` marker; `reroutedBoards` counts it, so later writes on the story map
  follow it into the canvas queue and land in the order sent. Asked inside a canvas turn, it throws PR 9's guard
  (`internal: … cannot be rerouted inside a canvas turn`). The in-flight branch, which sends later writes to
  `applyAcross`, sends these three to `applyLinked` instead: `applyAcross` is never handed one of them. There
  `applyLinked` holds the story map's queue, then the main board's (always in that order;
  every holder of two board queues runs inside the one canvas queue, so the order between them can't deadlock), runs
  `prepare` on the story map with the resolved command (every check repeated: `checkRestore`, the guard in the turn, the
  type's rules), builds the main board's entry through `applyCommand` with the main board's `boardTypes` and
  `serverNote`, commits both with `commitMany`, adopts both, then notifies (owner first on a release, the story map
  first on an unrelease: F5). `storyMap.addColumn` writes only the story map but holds the main board's queue from
  reading its lanes until it is adopted, so a lane deletion on the main board can't slip between the check and the
  commit (`ctx.linkedLanes`); its turn also asks `write` on the main board again (call 17).
- **The server-note marker is private (F22).** `prepare(state, cmd, actor, opts, server?: { note: true })` takes it as
  its own parameter, never through `ApplyOptions`, which every route builds and spreads (`{ ...opts, check }`); so no
  caller of `store.apply` can set it. It sets `ctx.serverNote` and `ctx.seq` (F7) for the resolved release pair.
- **The PR 9 constraint (C5) holds by construction.** A story map's main board is on its canvas when the story map is
  made, and no board ever changes canvas, so every clone a release makes is on its owner's canvas, and the canvas queue
  serialises every holder of the two queues.
- **The lane-delete veto (call 15).** `BoardStore` keeps a story map index (`storyMapsOf(mainBoardId)`, built at open,
  updated on create). `prepare`, on both commit paths, after `applyCommand`, asks each story map's type
  `vetoLinked(storyMap, board, resolved)` **only when** `storyMapsOf(board.id)` is non-empty **and**
  `stepTypes(resolved)` includes `lane.delete` (F18), so every other write keeps today's path; messages refuse the
  write as `conflict`. The story map's
  `vetoLinkedLaneDelete` refuses a `lane.delete` (alone or as a batch step, undo of a `lane.create` included) of a lane a
  column links: `lane "<title>" feeds column "<name>" of story map "<title>": remove that column first` (conflict). It
  reads the story map from memory without its queue (a synchronous getter, like `cloneSource`): a link changes only
  through `storyMap.addColumn`, which holds the main board's queue, and `storyMap.removeColumn`, which can only make the
  veto weaker.

## Creating a story map (call 2)

- `POST /api/boards { id, title, canvasId, clusterId?, type: 'story-map', mainBoardId }` and `BoardStore.create(…, {
  type, mainBoardId })`. The canvas turn that creates boards checks: `mainBoardId` names a board on the same canvas (`board
  "<id>" is not on canvas "<id>"`, not_found, the same text for a board that doesn't exist), of type `main` (`a story
  map feeds a main board, not a "<type>" board`, invalid), with no story map yet (`board "<id>" already has a story
  map: "<id>"`, conflict) **(call 2)**. `mainBoardId` on any other type is refused (`only a story map names a main
  board`, invalid). The owning group defaults to the main board's group, not the default group.
- **Who may (F1).** Creating a story map needs `createBoard` (ADMIN) on its **resolved** owning group and `write` on
  the main board. The route, the canvas turn and MCP `create_story_map` first resolve the owning group (`clusterId` when
  given, otherwise the main board's) and use it for every check; the route never asks on `clusterId ??
  DEFAULT_GROUP_ID` for a story map. Both checks run up front and again first in the canvas turn. So nobody outside the
  main board's team can claim its one story map slot (call 2) by naming their own group.
- `initStoryMap(board, { linked })` returns the new board: one lane (`Story map`, height `DEFAULT_LANE_H`), no columns,
  the main board's statuses, done status, card types and fields (call 8), and `storyMap: { mainBoardId, columns: {},
  slice: 0 }`.
- **Placement next to its main board (call 16).** The canvas turn places the story map with `besideBoard(doc, frames,
  mainBoardId, id)` (`src/shared/framePlacement.ts`) instead of the unplaced row: to the left of the main board's frame
  with `UNPLACED_GAP` between them, top edges aligned; when that overlaps a frame or an area, to the right; then below;
  then the unplaced row as today. It joins no area. One `canvas.placeBoard` in the canvas log, as for every new board.
  Main's position is read from `placementOf(doc, frames)` (canvas.ts), which also gives an unplaced main board its slot
  in the row (seeded boards are unplaced: F17). The overlap rule checks placement only, so a story map that later grows
  right past the gap (240 per column beyond the 1,400 content width) overlaps its main board from its eighth column, as
  any growing board can today (a known limit).
- MCP: `create_story_map`, with the same checks.

## Who may do what (call 17)

| What | Needs |
|---|---|
| See a story map, its slice and releases | `read` on the canvas |
| Create a story map | `createBoard` (ADMIN) on its resolved owning group (main's by default) **and** `write` on the main board (F1) |
| Cards on the story map, removing a column, the slice line (`storyMap.add/place/setSlice/removeColumn`, `card.*`, `note.*`, `clone.move/remove`) | `write` on the story map |
| `storyMap.addColumn` | `write` on the story map **and** on its main board (F1: a column vetoes deleting a main lane) |
| `storyMap.release`, `storyMap.unrelease` | `write` on the story map **and** on its main board |
| Change a released card (through its clone, PR 9) | `write` on the main board |
| `card.arrive`, `card.depart`, `clone.noted` | nobody: the server's (`serverOnly`, 403 for every role, SUPERADMIN included) |

- `boardCommandNeeds(command, mainBoardId?)` adds `{ action: 'write', on: { boardId: mainBoardId } }` for
  `storyMap.release`, `storyMap.unrelease` and `storyMap.addColumn`; the route and the MCP tools pass
  `store.mainBoardOf(boardId)` (a new synchronous getter, null for a main board) up front, and `authorize.boardCommand`
  in the queue turn passes `board.storyMap?.mainBoardId`, so a demotion on the main board while the command waits
  refuses it there. Its other caller (`mcp/groupTools.ts`) passes nothing and is unchanged.
- Roles stay as PR 5 made them: SUPERADMIN everywhere, ADMIN and EDITOR per cluster, VIEWER canvas-wide; no per-board
  override. A story map in another group than its main board is possible; then releasing and adding columns need
  EDITOR in both.

## Live

- No new message. A release goes out as the story map's entry in its room and `card.arrive` in the main board's; the
  feeds apply them through `applyCommand`, which applies `storyMap.*` through the built-in registry.
- **Subscriptions.** A story map in view needs its main board for its column headers (lane titles) and its clones.
  `cloneOwners` (PR 9's owners tier, `ownersOf`) also returns a story map's `mainBoardId`, so the main board follows the
  story map into the subscription within `MAX_SUBSCRIBED_BOARDS`.

## Client

### Drawing (calls 18, 20)

- **The frame** of a story map reads "Story map · <main title>" under its title (`story-map-frame-<id>`). It is drawn
  with the existing lane and column machinery: one lane, its columns with their headers.
- **Column headers** show the linked lane under the column's name, "→ <lane title>" (`story-column-lane-<zoneId>`),
  live with the main board's lane title.
- **The lane header** shows no value cards and no lane menu items the type doesn't allow; the client hides controls
  through `typeAllows(boardType, command)` with the built-in registry (PR 7 left this to PR 10): check-in, lane
  creation and deletion, relations, value cards, `zone.add`/`zone.remove` in the column editor.
- **Slots are invisible.** A card snaps to them; no grid is drawn. While a card is dragged over a story map, the slot it
  would take is outlined (`story-slot-target`).
- **The slice line** is a dashed line across the lane's content at `y = slice × SLOT_PITCH + GAP / 2`, with a handle
  in the lane header (`story-slice-<boardId>`) and, on the handle, the **Release slice** button (`story-release-<boardId>`)
  showing how many cards it would release ("Release slice · 4"), disabled at 0 or for a viewer who may not write both
  boards. Only the handle takes pointer events; the line never covers a card's gestures.
- **Released items** are PR 9 clone nodes with the story map's mark: "Released" (`story-released-<cloneId>`, at Mid and
  Close) instead of the generic clone mark; at Close the footer reads "<main title> · <lane>". When the main card's lane
  is not the column's linked lane, a note reads "Now in <lane title>" (`story-moved-<cloneId>`) at Mid and Close (#7's
  moved divergence). A deleted card is PR 9's greyed placeholder, "Deleted on <main title>", healed by the main board's
  undo. Marks take no pointer events.
- **Far.** Items are tiles as on any board; released ones in their main card's status colour (PR 9's clone tiles). The
  slice line is drawn at Far as one line, no DOM.

### Acting (calls 19, 21)

- **Drop on the story map.** A card or released item dragged within a story map is placed by `planStoryDrop(board,
  drops)` (`src/client/storyMap/storyMap.ts`): the column under the dragged card's centre and the slot under it; one
  `storyMap.place` for one card, a `batch` of them top to bottom for a selection (one undo step); outside every column,
  a snap back. Dropping onto a taken slot inserts and pushes (#7 AC 2).
- **Across boards (F20).** The cross-board drop decision moves out of `CanvasView.onNodeDragStop` into a pure
  `crossDrop(home, host, registry): 'clone' | { refused: string }` in `src/client/canvas/cloneActing.ts`, which asks
  `crossBoard(registry, 'clone', homeType, hostType)` and `typeAllows(hostType, 'clone.add')`. So a story map card
  dropped on **any** other board, or any card dropped on **any** story map, snaps back with a notice on the board's
  notice line ("Cards reach the main board by releasing a slice" for a story map card / "A story map takes no cards
  from other boards" for a drop onto one), and no command is sent; main to main still clones (PR 9 call 25).
- **N** over a story map creates a card in the slot under the pointer (`storyMap.add`, inserting and pushing when it is
  taken) and starts editing its title, as N does elsewhere.
- **Meeting gestures** are unchanged: ⌥-click toggles Done and ⌃-click opens the status pop-up on a story map card; on a
  released item they act on the main card (PR 9). No dialog anywhere.
- **The slice line** is dragged by its handle; it snaps to slot boundaries and sends one `storyMap.setSlice` when let
  go (an undo step). **Release slice** sends `storyMap.release {}`; the answer is pushed on the undo stack as a step on
  the story map; ⌘Z sends its inverse (`storyMap.unrelease`), ⇧⌘Z the inverse of that. A refusal ("… changed on <main>
  since the release …") shows on the story map's notice line, as every refused undo does.
- **Making a story map.** On a main board the toolbar's board actions gain "Story map": it fits the view to the board's
  story map when there is one (`story-map-open-<mainId>`); otherwise, for someone with `createBoard` (ADMIN) on the
  main board's group **and** `write` on the main board (F1, F9), it creates one (`POST /api/boards`, id
  `<mainId>-map`, or `-map-2`, … when taken; title "<main title> story map") and fits the view to it. For everyone
  else, with no story map yet, the action is disabled with a title saying why ("Making a story map needs ADMIN in
  <group>"). No dialog.
- **Adding a column.** "+ Column" on a story map opens the existing column popover with one more field, "Main board
  lane", a list of the main board's lanes (preselected: the first lane no column links yet), and sends
  `storyMap.addColumn`, offered only to someone who may write both boards (F1). Removing a column is the popover's
  Remove, refused while it holds cards. The popover is the column editor every board has, not a meeting flow.
- **Deleting a linked lane on the main board** sends `lane.delete` as today; the refusal shows on the main board's
  notice line with the server's message (#7 AC 7).

## MCP (call 22)

New tools in `src/server/mcp/storyMapTools.ts`, their schemas, `storyMapTools({ read, write, … })` and
`STORY_MAP_INSTRUCTIONS` in `src/server/mcp/storyMapSchema.ts`, spread into `TOOLS` and the instructions in
`src/server/mcp/schema.ts` as `cloneSchema.ts` is; `mcp.ts` gets only the dispatch lines; the size test holds, and
`get_board`'s story map section is a helper in `storyMapTools.ts`, so `boardTools.ts` stays within its limit (F21).
`release_slice`, `create_story_map` and `add_story_column` ask `write` on the main board up front, before joining the
roster, as REST does (`boardWriter` asks only the story map's), and again in the queue turn (F21):

- `create_story_map { main_board, title?, group? }`: creates and places the main board's story map with creation's
  checks (F1: `createBoard` on the resolved group, `write` on main); answers its id.
- `add_story_column { board, name, lane, color?, icon? }`: `storyMap.addColumn`, `lane` a main board lane id or title.
- `place_story { board, column, slot?, card?, title? }`: with `card`, moves it (`storyMap.place`); with `title`, creates
  one (`storyMap.add`); `slot` defaults to the column's first empty slot below its lowest item.
- `set_slice { board, slice }` and `release_slice { board }` (answers the released cards with their main board ids and
  lanes).
- `get_board` on a story map adds `story_map: { main_board, slice, columns: [{ id, name, lane, lane_title }] }` and, on
  each card and clone, `slot` and `released` (true for a clone). `create_card` and `move_card` on a story map are refused
  with a pointer to `place_story`; the card tools follow released clones to the main card (PR 9).

## Storage and migration

- No schema change: `storyMap` rides the board document, the new entries ride the board logs, and a release uses PR 9's
  `commitMany`. A board stored before PR 10 has no `storyMap` and opens unchanged; nothing is written at open.
- Replay (file backend, the client's feed) applies `storyMap.*` through the built-in registry and `card.arrive` /
  `card.depart` as core commands, from their logged, resolved form. A server that doesn't know `story-map` refuses to
  open storage holding one (PR 7 call 4).
- `migrate-storage` copies story maps, their logs and the main boards' `card.arrive`/`card.depart` entries verbatim.

## Performance

- A story map is a board of one lane: its items are card nodes, culled, with no DOM at Far. Released items are PR 9
  clone nodes and keep their identity rules.
- The slice line is one element per story map in view; dragging it moves one transform and re-renders nothing else;
  the release count is memoised on the board.
- Proven by `e2e/performance-story-map.spec.ts` on its own canvas `perfs`: a 1,000-card main board `perfs-main` seeded on
  the web-server command line like `perfc`, and a story map `perfs-map` built in `beforeAll` over REST (6 columns × 50
  slots, 300 cards, a slice of 20 released, so 120 released items; `perfs-main` then holds 1,120 cards: F18), measured
  at Close, Mid and through Far with both
  boards in view, while an agent changes released cards on the main board every 250 ms (each fanning out a
  `clone.noted` to the story map), and while the slice line is dragged across ten slots **(call 23)**. p95 < 50 ms, never
  raised.

## Non-goals

- A story map feeding several main boards; cards created on the main board appearing on the story map (#7 out of scope).
- A third board type, loading types from outside the app (PR 7 call 1).
- Releasing below the line, releasing one card by itself through the UI (REST and MCP can name `cardIds`), or
  un-releasing a card without undo.
- Moving a released card back to the story map after its release's undo is refused (the card lives on the main board).
- Grid lines for slots; a story map without columns showing anything but its empty lane.
- Check-ins, relations, value cards and links on a story map.

## Known limits

- **An undo of a story map card's deletion is refused when its slot was taken meanwhile** (the slot invariant). Place the
  other card elsewhere and undo again.
- **A release's undo is all or nothing.** One released card edited on the main board blocks undoing the whole release.
- **The first column of the main board can be narrower than a card**; released cards overhang it, as placed cards do
  today.
- **A story map's clones show the generic card front** (PR 9's known limit on custom card faces).
- **At most 500 released cards per story map** (F4): PR 9's per-board clone cap. A release past it is refused with the
  story map's own message; remove released items (or undo a release) to make room.
- **A `clone.add` of a released card on another host can race its release's undo** (F2). The unrelease reads the clone
  index inside the canvas turn, but `clone.add` doesn't take the canvas queue, so a clone made in that moment is left
  behind as PR 9's "Deleted on" placeholder, which a redo of the release heals.
- **Board-level changes on the main board don't refuse an undo** (F2). Column moves and resizes and field removals move
  or change cards with `cardIds: []`; they are lost with the card when it departs, which is harmless.
- **Arrivals are not lines of a running main board check-in's summary** (F14); the entry carries the check-in's id.
- **A story map growing right can overlap its main board** (F17): placed left with `UNPLACED_GAP` between them, it
  reaches main from its eighth column; the overlap rule checks placement only, as for any growing board.
- **Roster residue across two releases (M5).** Two releases that bring the same person to main, undone in the order
  release 1, release 2, leave that person on main: release 1's undo keeps them because release 2's card names them, and
  release 2 added nobody, so its undo removes nobody. Main stays valid; it names a person it never had.
- **The Close view of the performance spec shows only the story map.** Its 20 released rows and the main board don't
  fit one 1,280 px view at Close; Mid and Far show both boards.
- **The slot outline lags one drag event.** `story-slot-target` reads the node's position before React Flow updates it;
  in a continuous drag nobody sees the lag.

See "As built in PR 10" for what building found about each limit.

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 1 (the contract gains `apply`, `init` and `vetoLinked`),
call 9 (a release is a transfer: the card arrives whole, statuses, types and fields mapped by id), call 11 (where
released cards land: below the lowest item of the main board's first column), call 14 (what blocks the undo of a
release: a main board entry touching a released card, its clone gone from the story map, a clone elsewhere or a canvas
link; slot moves don't), call 2 (one story map per main board), call 16 (placed to the left of its main board). The
preflight's rulings F1–F23 (`.superpowers/sdd/2026-11-09-pr10-story-map/preflight.md`) are folded into the sections
above and the calls below.

1. **The board-type contract gains three optional members: `apply` (the type's own commands, dispatched through the
   built-in registry on new writes and on replay), `init` (the board a creation starts from) and `vetoLinked` (a veto on
   a write to a linked board, asked by the store). `apply` receives the core helpers as an argument and each owned
   command has an explicit case in the core switch (F11).** *Why:* PR 7's design and "As built" named exactly these three gaps
   for PR 10; optional members leave `main` unchanged. *Cost if wrong:* a story map built into the shared switch would
   put a type's commands in core, which PR 7 call 5 rules out.
2. **A story map is created for one main board of its canvas, at most one per main board, in the main board's group by
   default; creating one needs `createBoard` on its resolved owning group and `write` on the main board (F1).** *Why:*
   "next to its main board" names one place, and #7 puts several main boards per story map out of scope; one per main
   board keeps the toolbar's "Story map" a jump; asking `write` on main means only main's team can claim its one slot.
   *Cost if wrong:* lifting the check, and the toolbar
   button becomes a list.
3. **An unreleased slot holds a story map card; a released one holds a linked clone with the card's own id.** *Why:* PR
   9 is the "one card shown in two places"; keeping the id keeps node ids, dots, selection and agents' references on the
   story map stable through the release. *Cost if wrong:* none known.
4. **The story map allows only what it needs** (cards, notes, its lane's title and height, its columns' look and order,
   PR 9's host commands, its own seven), so check-ins, relations, value cards and links are refused with PR 7's message.
   *Why:* fail closed (PR 7 call 6); each of them needs its own design on a board without lanes of work. *Cost if wrong:*
   one line per command in its list, with its tests.
5. **A column is linked to one main board lane, chosen when it is made and never changed; several columns may feed one
   lane.** *Why:* #7 "chosen when the column is created"; epics often land in one lane. *Cost if wrong:* a
   `storyMap.relinkColumn` later.
6. **At most 500 slots per column, and at most 500 released items per story map.** *Why:* the board document is
   rewritten whole on each commit, and 500 is far more than a backlog column shows. The released cap is not a choice:
   released items are clones, and PR 9's `MAX_CLONES` is 500 per board (not per column), so a release that would pass
   it is refused up front with the story map's own message (F4). *Cost if wrong:* constants.
7. **Insert and push moves the run of items from the target slot down to the first empty slot, and the lane only
   grows.** *Why:* #7's wording; a growing-only lane keeps every inverse exact and leaves room to drop below the last
   card. *Cost if wrong:* a story map that never shrinks back (a lane height edit fixes it).
8. **A new story map copies its main board's statuses, done status, card types and fields.** *Why:* a release then maps
   one to one, and both boards show the same status (#7 AC 4). *Cost if wrong:* edits to either vocabulary later diverge;
   the mapping by id (call 9) still holds.
9. **A release transfers the card whole; statuses, types, fields and owner are mapped by id, unknown ones fall back.**
   *Why:* #7 says the card "moves", so its notes and history line go with it, which `card.create` would lose; ids are
   how the default vocabularies already match. *Cost if wrong:* a status mapped to the main board's first status
   surprises someone; a name-based mapping could replace the id one.
10. **The main card keeps the story map card's id when free, otherwise gets a new one. Free means: no card or clone of
    that id on main, no board cloning `{ main, id }`, and no main log entry naming it other than this story map's
    arrivals and departures (F3).** *Why:* stable ids for people and agents (CLAUDE.md "ids are stable"); a deleted main
    card that hosts still show, or that main can still restore, owns its id. *Cost if wrong:* a log reader has to read
    `mainCardId` (it is always logged).
11. **Released cards land in the main board's leftmost column (by `x`: F13), in the free rows below its lowest item in that lane, left
    to right; the lane grows to fit.** *Why:* #7's "a free row at the left of the lane, in the first zone"; below the
    lowest item keeps one release's cards together, so the facilitator sees where the slice landed. *Cost if wrong:* a
    different rule in `planRelease` only (`placeCard`'s first free spot is the obvious alternative).
12. **Release, its undo and `storyMap.addColumn` take PR 9's hand-over to the canvas queue, which holds the story map's
    queue, then the main board's. They are routed by type before the in-flight branch and before `prepare`, never into
    `applyAcross`, and can't be batch steps (F6); listeners run owner first on a release and the story map first on an
    unrelease (F5).** *Why:* the two entries must commit as one, which needs both queues; PR 9 already made holding
    several board queues safe inside the canvas queue; the preflight accepted this order on those conditions. *Cost if
    wrong:* releases wait behind canvas writes,
    as PR 9's edits of cloned cards do (PR 9 call 16's cost).
13. **The release's story map entry carries a real inverse (`storyMap.unrelease { releaseSeq }`, its own seq through
    `ApplyContext.seq`: F7), resolved by the server from the logs; the main board's entry has none.** *Why:* the undo stack then works unchanged, and nothing the client carries is
    trusted beyond the logs (PR 8's lesson). *Cost if wrong:* none known.
14. **The undo of a release is refused when a main board entry after it names a released card's `mainCardId`, when a
    released clone is gone from the story map, when the main card is cloned on another board, or when a canvas link
    names it (F2); it puts each card back at its clone's current slot.** *Why:* #7 names edits on the main board; a
    main board entry's `cardIds` records every change made to the card itself (column moves and field removals are
    board-level, with `cardIds: []`, and leave with the card harmlessly); but a clone on another host and a cross-board
    link live outside the main board's log (the host's log, the canvas doc), and a departure would leave them dangling,
    so they are asked through `refs` in the canvas turn; restoring at the current slot means insertions above a clone
    don't block the undo. *Cost if wrong:* if slot moves should block it too, add the story map's entries to the check;
    the `clone.add` race is a known limit.
15. **A `lane.delete` on a main board is vetoed by the story map's `vetoLinked`, asked by the store on both commit paths;
    `storyMap.addColumn` holds the main board's queue while it reads its lanes. The veto is asked only for `lane.delete`
    steps on a board with a story map (F18).** *Why:* the shared apply sees one board, the two checks must not race, and
    every other write keeps today's cost. *Cost if wrong:* a column linked to a deleted lane, which a release would then
    refuse.
16. **A story map is placed left of its main board, then right, then below, then in the unplaced row, and joins no
    area.** *Why:* preparation reads before delivery, left to right; an area's rectangle would have to grow. *Cost if
    wrong:* a different order in `besideBoard`.
17. **Releasing, undoing a release and adding a column need `write` on both boards; creating a story map needs
    `createBoard` on its resolved owning group and `write` on the main board; everything else on the story map needs
    `write` on the story map (F1).** *Why:* a release writes both boards; a column puts a veto on a main board lane, so
    a person who may only view the main board must not be able to block its team's lane deletions; creation claims the
    main board's one story map; PR 5's roles, no per-board override. *Cost if wrong:* none known.
18. **A released slot shows "Released", and "Now in <lane>" when its card left the column's lane; deletion is PR 9's
    placeholder.** *Why:* #7's divergence cases with PR 9's marks reused. *Cost if wrong:* small text.
19. **Cards cross between a story map and any other board only by a release; cross-board drops from or onto a story
    map snap back with a notice, decided by `crossDrop` (F20).** *Why:* PR 9 call 25's drop would make a clone, which the story map refuses; a silent snap back
    would look broken. *Cost if wrong:* a drop gesture for release later.
20. **The slice line is a dashed line with a handle in the lane header carrying the Release button; it snaps to slot
    rows.** *Why:* #7 "drag it down, then Release slice (no dialog)"; the handle keeps the line off the cards' gestures.
    *Cost if wrong:* placement of one control.
21. **"Story map" in a main board's toolbar creates (for an ADMIN of main's group who may write main) or jumps to it,
    and is disabled with a reason otherwise; "+ Column" asks for the lane in the existing column popover (F9).** *Why:* no dialog in meetings; the popover already exists for columns. *Cost if wrong:* small UI.
22. **MCP gets five story map tools and `get_board` shows slots and the slice.** *Why:* agents prepare backlogs. *Cost if
    wrong:* small tools later.
23. **The budget is proven on its own canvas `perfs`: the main board seeded on the command line, the story map built in
    `beforeAll`, like `perfc`'s clones.** *Why:* PR 9's precedent; the existing suites read none of it. *Cost if wrong:*
    a slower `beforeAll`; the 180 s web-server timeout stays (the start with the tenth seed is measured and recorded:
    F18; a start close to it makes the seed cheaper, never the timeout higher).

## Testing

- **Shared:** `src/shared/storyMap.test.ts` (shape and slot rules; each command's refusals, resolved and inverses
  undoing exactly; insert and push; the release plan's choice, placement and mapping; the unrelease plan's refusals;
  the veto); `src/shared/boardTypes/registry.test.ts` (the story map registers next to `main`; `apply` without owned
  commands and owned commands without `apply` refused; `main` unchanged); `commands.boardTypes.test.ts` (dispatch to the
  type, refusal on `main`, replay without `boardTypes`); `permissions.test.ts`, `views.test.ts` (`card.arrive` and
  `card.depart` server-only).
- **Storage:** file replay of every new command; a story map survives reopen on every backend; `migrate-storage` copies.
- **Server:** `src/server/storyMap.test.ts` over REST, login on: creation and placement, the release as one
  `commitMany` (and a failing `commitMany` writing nothing), its undo and redo, the refusals, roles on both boards with a
  demotion before the turn, the lane-delete veto and its race with `storyMap.addColumn`; `mcp.storyMap.test.ts`.
- **Client:** pure tests of slots, drops, the slice and the marks; render tests of the slice line, the marks and node
  identity; handler tests of drops, N, the slice drag, release and its undo.
- **e2e:** `e2e/story-map.spec.ts` on the access project, one test per #7 acceptance criterion, plus
  `e2e/performance-story-map.spec.ts`; existing specs unchanged and within budget.

## As built in PR 10

Where building decided something the sections above leave open or say differently. The 23 calls stand; the rulings
below qualify or complete them. F-numbers are the preflight's findings, I- and M-numbers those of the task reviews.

### Rulings that changed a call or a rule

- **The contract gained `apply`, `init` and `vetoLinked` (call 1).** `apply` runs the type's own commands, on new writes
  and on replay, through the built-in registry (the qualification of call 10 in the board types design). `init` builds a
  new board of the type and is handed the linked board. `vetoLinked` is asked by the store for a main board's lane
  delete and refuses a lane a story map column feeds. The client reads `typeAllows` through `boardAllows` to hide
  controls a type refuses.
- **Roster, ruling B (Task 2).** A card's creator and note authors must be on the roster of the board that holds it, and
  a person who only wrote on the story map is not on main's. A release therefore brings the story-map-only authors
  (people and agents) to main's roster inside `card.arrive` (`people`, `agents`), and the undo removes exactly those
  through `card.depart` unless main still names them elsewhere (a card's author or note author, an owner, a value card's
  `achieved`, a check-in's `startedBy`). The removals are logged, and replay applies the log. Refusing the release
  (option A) would have broken the common case.
- **`u-` people come from the login record** through the store's `personFor`, falling back to the map's own `u-` roster
  entry, so a deleted account never blocks a release and a roster entry can't plant a person.
- **Agents can't pass for people (Task 2, Task 4).** `passesForPerson` (now `src/shared/people.ts`) refuses an arriving
  agent whose id or name reads as a person on main, as an arriving person, or as a `u-` id; it is also checked on the
  releasing actor, in `planRelease` and `planUnrelease` and on REST. The actor is a required parameter of both.
- **The owner is kept** when that person or agent is on main after the arrival.
- **A no-op place has `inverse: null`** (Task 1 I2): no undo entry, no empty batch. A drop on the card's own slot
  snaps back on the client without sending anything. `place_story` without a slot ignores the moving card when it looks
  for the lowest item; a card already the lowest stays (no-op).
- **`card.arrive` validates `typeData` on new writes, and `storyMap.add` goes through `validateTypeWrites`** (Task 1
  I1), as `card.create` does, without reactions.
- **`removeColumn` refuses a column that still holds items, clones included.**
- **A forged resolved `storyMap.unrelease` ignores everything the client sent but `releaseSeq`.** The items are rebuilt
  from the logs and the unrelease is checked against a release of this map not already undone. A forged resolved release
  is refused (400); `card.arrive` and `card.depart` are `serverOnly` (403 for every role) and need `serverNote`.
- **The `mainSeq` guard and the held queues.** `planRelease` sets `mainSeq` to `main.version + 1` and the store commits
  main's entry at exactly that seq, throwing otherwise. Release and unrelease hold the story map's queue and then main's,
  re-ask the check inside, and read fresh logs inside the held queues, so an undo, redo and undo in one tick can't
  unrelease twice.
- **`card.depart` is a layout command** (`touchesLayout`), so `checkClonesFit` runs when a lane shrinks back. Its
  lowest-item guard counts clones and the main cards a change since the release names (final review M1): a card
  created or dropped in the space the release grew keeps the lane tall, while a card that already overhung its lane
  before the release, untouched since, doesn't (AC 6).
- **The core `batch` flattens step inverses that are batches** (final review I1). A `storyMap.place` and a
  `storyMap.add` (and a `config.update` that adopts cards) have a batch for an inverse, so a selection's inverse used to
  be a nested batch, which every batch refuses: ⌘Z after dragging a selection on a story map failed. The steps still
  undo last to first and each step's own inverse keeps its order. This is a change to core, not to the story map
  alone: every batch's logged inverse is now flat. Tests: "two storyMap.place in one batch undo exactly and redo", "two
  storyMap.add in one batch undo exactly and redo" (`src/shared/storyMap.test.ts`) and "⌘Z after dragging two cards
  down a column puts the story map back as it was" (`src/client/canvas/useBoardHandlers.test.ts`), and "a batch whose
  config.update adopts cards undoes exactly, with a flat inverse, and redoes" (`src/shared/commands.columns.test.ts`).
- **`besideBoard` lives in `canvas.ts`** (`framePlacement.ts` stays a leaf) and counts placed frames only as
  obstacles; with a placed main board the story map goes to its left, with `UNPLACED_GAP` between them.
- **`addColumn` widens `layout.contentWidth`** (Task 9 found the sixth 240-wide column cut off). The inverse and replay
  carry the width; the undo restores the earlier width only while it is unchanged since the add (the F10 rule) and never
  below what fits.
- **Creating a story map.** `createStoryMap` retries only on an id clash and jumps to an existing story map. The "Story
  map" button checks `createBoard` on main's group and says "Making a story map needs ADMIN in <group>" when it can't.
- **Storage.** `storyMapRelease.ts` holds the planners (`storyMap.ts` may not import `commands.ts` at run time) and
  `LINKED_COMMANDS` is in `boardTypes/storyMap.ts`; the store's index of story maps is built at open.
- **Client.** The slice line is drawn by `LaneLayer`, not `LaneHeader`. The Release button's title says why it is
  disabled. The board picker shrinks so the main board's toolbar stays on one line with the Story map button. The slot
  outline (`story-slot-target`) uses the card's centre, like the drop. A story map's "+ Column" opens its own adder
  (`story-column-add`, `story-column-lane-select`), since no command relinks a column.
- **Performance.** `e2e/performance-story-map.spec.ts` (seeded story map beside a 1,000-card main board) ran 3 times
  14 of 14; the Far sweep's worst p95 was 33.4 ms in dev (the known Far to Mid mount), the rest 16.8 ms. The budget was
  never raised. A card dragged three slots down a column and back, twice (twelve slot changes, final review M2), measured
  p95 16.8 ms, so the outline's state stays in `Canvas`; three slots is as far as the 720 px pane goes before React Flow
  pans the view under the pointer.

### Known limits found while building

The limits above stand: F2's `clone.add` race and board-level changes, F4's cap of 500 released cards, F14's arrivals
outside a check-in summary, F17's overlap when a story map grows, and M5's roster residue. Building added the Close
view in the performance spec and the outline that lags one drag event. A refused release still bumps the board's
version, as any refused write does today.
