# Board types (PR 7, #15)

Status: designed on 2026-11-08 for PR 7 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 6
(`canvas/06-views`). The stage-4 design (`2026-11-05-canvas-of-boards-design.md`) stays binding where this design
doesn't say otherwise; the vision is `2026-10-28-smartcards-design.md` §14. Nobody was available for questions;
every open point is decided under "Calls made by the designer" with why and what it costs if wrong, and marked
**(call N)** where it is used.

## Intent

Boards get a type, and a type owns the behaviour that is specific to it: which commands its boards accept, what a
valid board of that type is, what the server folds into a change after it (settle), the frame it takes on the canvas,
and which cross-board operations (linked clones, transfers, relations) it agrees to with boards of other types. Every
board that exists today is a `main` board and behaves exactly as before. PR 7 builds the contract, the registry, the
`main` type and a test-only second type that proves the contract. It builds nothing a user sees: the story map (#7,
PR 10) is the first type that will. PRs 8–10 plug into the contract without editing `main`.

## Acceptance criteria (#15)

1. Every existing board is a `main` board with unchanged behaviour. Proven by the existing suites (unit, storage
   contracts, e2e, performance), unchanged, plus an open-twice storage test (see Storage).
2. A second type can be registered and gets its own layout and rules without changes to `main`. Proven by the test-only
   `test-strip` type: its own frame size, allowed commands, validation and settle pass, registered next to `main` in
   tests only.
3. Commands invalid for a board's type are refused server-side. Proven on REST, MCP, the live socket and undo/redo,
   with the exact error below.

## Built in, not loaded (call 1)

Board types are TypeScript modules in the repo (`src/shared/boardTypes/`), compiled with the app, not folders loaded at
runtime like custom card types. The registry has the same shape as the card-type registry (`get(id)`), so a loader can
be added later behind it.

Why not the card-type pattern: a card type is a leaf (its own card, its own data, a face) and the board never depends on
it, so a missing card type can degrade to "type unavailable". A board type is the board's rules: it decides which
commands the server accepts, it changes what the shared apply folds into a change, and from PR 9 on it takes part in
multi-document commits and decides what other boards may do with its cards. A loaded type would make that core
behaviour depend on code outside the app, and a missing one could not degrade safely. There are two types planned
(`main`, the story map); both need deep client rendering work that a face component can't express.

## The model

```ts
// src/shared/types.ts
interface Board {
  /* … */
  /** The board's type, set at creation and never patched. Missing means `main`: read it through `boardTypeOf(board)`. */
  type?: BoardTypeId;
}
// src/shared/boardTypes/api.ts
type BoardTypeId = string;                                   // BOARD_TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/
```

- `type` is stored only when it isn't `main` **(call 2)**, as `canvasId` and `clusterId` are stored only when they
  aren't the defaults. A stored `main` board looks exactly as it did before PR 7.
- `validateBoard` checks the shape only: when present, `type` matches `BOARD_TYPE_ID` and isn't `main`
  (`type must be a board type id other than "main"`). Whether the type is registered is checked by `BoardStore.open`
  and `BoardStore.create`, which hold the registry; `validateBoard` stays pure.
- The type never changes **(call 3)**: no command can set `type` (`config.update`'s patch keys don't include it, so
  `board field "type" cannot be patched` already refuses it). A different type is a different board.
- All types share the `Board` document shape in PR 7 **(call 15)**. A type adds rules; it adds no fields. PR 10 adds the
  story map's own optional field (its slots and lane links) to `Board`, validated by the story map type's `validate`.

## The contract

```ts
// src/shared/boardTypes/api.ts
type Consent = 'any' | readonly BoardTypeId[];

interface BoardTypeLayout {
  /** The frame a board of this type takes on a canvas (flow pixels), with these lanes collapsed. */
  frameSize(board: Board, collapsed: ReadonlySet<Id>): { width: number; height: number };
}

interface CrossBoardRules {                    // read by PR 8 (link), PR 9 (clone), PR 10 (transfer)
  cloneTo: Consent;      cloneFrom: Consent;   // linked clones of this type's cards on boards of these types / onto this type's boards
  transferTo: Consent;   transferFrom: Consent;// cards leave this board for boards of these types / arrive from them
  linkTo: Consent;       linkFrom: Consent;    // cross-board relations from this type's cards / to them
}

interface BoardType {
  id: BoardTypeId;
  name: string;                                // "Board" for main; shown by PR 10's UI
  /** 'core': every command whose owner is 'core' (COMMAND_OWNER). Otherwise exactly these command types. */
  commands: 'core' | readonly Command['type'][];
  layout: BoardTypeLayout;
  /** Checks of one new write, on the board it leaves and the resolved change. Messages; empty when fine. */
  checkWrite?(board: Board, resolved: Command): string[];
  /** Settle passes, in order: each sees the board after the previous one's steps were applied. New writes only. */
  settle?: readonly ((board: Board) => Command[])[];
  /** What a board of this type must be beyond `validateBoard`. New writes and creation only, never open or replay. */
  validate?(board: Board): string[];
  crossBoard: CrossBoardRules;
}

interface BoardTypeRegistry {
  get(id: BoardTypeId): BoardType | undefined;
  list(): BoardType[];
}
```

```ts
// src/shared/boardTypes/registry.ts
const COMMAND_OWNER: Readonly<Record<Command['type'], 'core' | BoardTypeId>>; // every command type today: 'core'
const REQUIRED_COMMANDS = ['batch', 'board.setCluster', 'card.update', 'config.update'] as const;
function boardTypeRegistry(...types: BoardType[]): BoardTypeRegistry;         // throws on a bad definition
const BUILT_IN_BOARD_TYPES: BoardTypeRegistry;                                // main only
function boardTypeOf(board: Pick<Board, 'type'>): BoardTypeId;                // board.type ?? 'main'
function typeAllows(type: BoardType, commandType: string): boolean;            // unknown command types: true (call 9)
function stepTypes(command: Command | null): string[];                        // the command, or each step of a batch
function frameSizeOf(board: Board, collapsed: ReadonlySet<Id>, registry?: BoardTypeRegistry): { width: number; height: number };
function crossBoard(registry: BoardTypeRegistry, kind: 'clone' | 'transfer' | 'link', from: BoardTypeId, to: BoardTypeId): boolean;
```

### Allowed commands

- **Ownership.** `COMMAND_OWNER` names, for every command type, whether it is a core command (applied by the shared
  `applyCommand` switch) or belongs to one board type. It is a `Record` over `Command['type']`, so typecheck makes every
  new command declare its owner. In PR 7 every command is `'core'`. PR 10 adds the story map's own commands with owner
  `'story-map'` and applies them in its type, never in the shared switch **(call 5)**.
- **`main` allows `'core'`**: every core command, including core commands later PRs add (PR 9's placement commands),
  and no command another type owns. So `main`'s definition never changes when a PR adds a command.
- **Every other type lists its commands** **(call 6)**, so a command added later is refused on it until its type
  says otherwise (fail closed). It may list core commands and its own; listing a command another type owns is refused
  when the registry is built.
- **Required commands** **(call 7)**: every type allows `batch` (undo inverses and settled changes are batches),
  `card.update` (shared-text saves, card-type reactions), `config.update` (the roster join of people and agents) and
  `board.setCluster` (ownership moves with the groups of PR 4). A definition without them is refused when the registry
  is built.
- **What is checked** **(call 9)**: on a new write, every step of the command as sent (the command, or each step of a
  batch), then every step of the change as it will be logged (card-type reaction steps and the type's settle steps
  included) and every step of its inverse, must be allowed. Checking the inverse when the change is written means the
  undo of a logged change is not refused by its type provided the type's command list is closed under inverses; an
  undo whose inverse the type disallows is refused with `could not log` (a definition bug, covered by the undo test),
  and a redo resends a change that was allowed. A command type
  that `COMMAND_OWNER` doesn't know (`"foo.bar"`, `"__proto__"`) isn't the type's to refuse: it falls through to the
  apply's own `malformed command: unknown type "<type>"`, as today, so `main` answers exactly as before.

### The exact refusals

All are `CommandError` with code `invalid` (HTTP 400) **(call 8)**:

| When | Message |
|---|---|
| A sent command or batch step the type doesn't allow | `board "<boardId>" is a "<typeId>" board, which does not allow "<commandType>"` |
| A logged step (reaction or settle) or an inverse step the type doesn't allow (a definition bug, never a user's) | `board "<boardId>" is a "<typeId>" board, which could not log "<sentType>": it does not allow "<stepType>"` |
| `checkWrite` or `validate` return messages | the messages joined with `; ` |
| `POST /api/boards` or `BoardStore.create` with an unknown `type` | `board type "<typeId>" is not known` |
| A stored board whose type the registry doesn't know, at open (the server doesn't start) | `board "<boardId>" is of type "<typeId>", which this server does not know` (a plain `Error`, as the canvas check) |

Role checks come first: the guard (`demandNeeds` up front, `loginWrite` in the queue turn) answers 403/404 before the
apply looks at the type, so someone without a role never learns a board's type from a refusal. `BOARD_COMMAND_ACTIONS`
and `boardCommandNeeds` are unchanged.

### Where the type runs in the shared apply

`ApplyContext` gains `boardTypes?: BoardTypeRegistry`: given by `BoardStore.applyNow` on every new write (REST, MCP, the
live socket, seeding, migrations, undo and redo), never on replay (`FileBackend` replay, the client's `boardFeed`), so a
stored change always replays **(call 10)**. `applyCommand` then does, in order:

1. Look up the board's type (`ctx.boardTypes.get(boardTypeOf(board))`; unknown: `invalid` with the open-time message,
   defensive only). Refuse a sent step the type doesn't allow.
2. Apply the command (the shared switch, unchanged).
3. Card-type validation and reactions (unchanged, for every board type) **(call 12)**.
4. When `ctx.settle` and the change has an inverse: the type's `checkWrite`, then its `settle` passes, each folded in as
   today's settle is (one batch, the steps' inverses undone first). Without `ctx.boardTypes`, `ctx.settle` uses `main`'s
   passes, so existing callers and tests keep their behaviour.
5. `checkLayoutFits`, `validateBoard` (unchanged), then the type's `validate` when `ctx.boardTypes` is given.
6. With `ctx.boardTypes`: refuse a logged or inverse step the type doesn't allow.

Hooks return messages and never throw **(call 11)**; the apply turns them into one `CommandError('invalid', …)`.

### `main`

```ts
// src/shared/boardTypes/main.ts
const mainBoardType: BoardType = {
  id: 'main', name: 'Board', commands: 'core',
  layout: { frameSize: boardFrameSize },                     // src/shared/layout.ts, unchanged
  checkWrite: checkValueCardLinks,                           // today's checkLinks, moved to settle.ts, same message
  settle: [dropLinkSteps, achieveSteps],                     // today's settle pass, same order
  crossBoard: { cloneTo: 'any', cloneFrom: 'any', transferTo: 'any', transferFrom: 'any', linkTo: 'any', linkFrom: 'any' },
};
```

Today's `checkLinks` and `settled` in `src/shared/commands.ts` move out of the shared apply into `main`'s hooks
(`checkLinks` becomes `checkValueCardLinks(board, resolved): string[]` in `src/shared/settle.ts`, returning at most the
one message it throws today). `dropLinkSteps` is computed, all its steps applied, then `achieveSteps` is computed:
exactly today's order. So value-card links and goals are `main`'s behaviour, and a type without value cards doesn't pay
for them.

### Layout (call 13)

In PR 7 a type's layout is its **frame**: the size of the board on the canvas. That is what everything outside a board
uses: placement of new boards and the no-overlap rule on the server (`BoardStore.framesOnCanvas`), and the frames,
culling, Fit board and Far layer on the client (`CanvasView`, `BoardController`). Both sides call
`frameSizeOf(board, collapsed)`, which dispatches on the type and falls back to `main` for a type the client's
built-in registry doesn't know. Inside the frame the client still draws lanes, columns and cards as today. PR 10 widens
`BoardTypeLayout` with what the story map draws differently (origin, slot rectangles); new members are optional, with
`main`'s current geometry as their default, so `main` doesn't change.

### Cross-board rules (call 14)

`crossBoard(registry, kind, from, to)` is true when the source type consents to the target (`<kind>To`) and the target
type consents to the source (`<kind>From`). `main` consents to `'any'` in every direction, so a later type decides on
its own side whether it accepts or offers clones, transfers and links with `main`. Nothing calls `crossBoard` in PR 7;
PR 8 asks it for `link.*` (both ends' board types), PR 9 for a placement reference, PR 10 for a release. Those PRs add
their own hooks (where a clone lands, how a transfer maps lanes) as optional members of `BoardType`; `main` takes the
defaults.

The contract has no slot yet for a veto from a *different* board's type, for example PR 10's linked-lane delete
refused on a `main` board because a story map links that lane. `checkWrite(board, resolved)` sees only its own board.
PR 10 adds that slot to the type contract on the story-map side, consulted by the store (the shared apply sees one
board only) for writes on linked boards, without editing `main`'s own rules.

### The registry

`boardTypeRegistry(...types)` refuses (throws `Error`) a definition with: an id not matching `BOARD_TYPE_ID`; a
duplicate id; no `main`; a `commands` list missing a required command; a listed command type that `COMMAND_OWNER`
doesn't know or that another type owns; a `Consent` naming an id that isn't `BOARD_TYPE_ID`-shaped. Consents may name
types that aren't registered (PR 10's story map may name types that come later).

`BUILT_IN_BOARD_TYPES` holds `main` only. `BoardStore.open(backend, { boardTypes })` takes a registry and defaults to
the built-ins; `src/server/main.ts` passes nothing. The test type is registered only by tests, as the card-type fixture
is (`src/shared/cardTypes/fixture.ts`).

## Storage and migration

- Board state is one JSON document on every backend (file, sqlite, postgres, supabase), so `type` needs no schema
  change, and `migrate-storage` copies it verbatim with the board.
- **Existing boards become `main` by the read rule, not by a write (call 2).** `boardTypeOf(board)` answers `main` for
  a board without `type`. `BoardStore.open` checks, after the canvas check and before `migrateRoles`, that every board's
  type is registered (`checkBoardTypes`), and refuses to open otherwise, releasing the lock **(call 4)**. Nothing is
  written, so a rerun is idempotent by construction: no change entry, no version bump, no live traffic for 1,000 boards'
  worth of identical "you are main" writes.
- `BoardStore.create(id, title, { canvasId?, clusterId?, type? })` and `CanvasStore.createBoard(…, { type? })`: `main`
  or absent stores no key; another registered type is stored; an unknown one is refused before anything is written. The
  new board is checked with `validateBoard` and its type's `validate`.
- `BoardSummary` gains `type: BoardTypeId` (from `boardTypeOf`), so `GET /api/boards` and MCP `list_boards` show it.

## Every path

Every board write goes through `BoardStore.apply` → `applyNow` → `applyCommand` with `ctx.boardTypes`; that is the one
place the type is asked, so there is no per-route logic:

- **REST** `POST /api/boards/:id/commands`: the refusal comes back as 400 `{ ok: false, error }` with the message.
- **Undo and redo** are the same route with `undo: true`: the flag skips card-type reactions only, never the type
  check, and an inverse was checked when its change was logged (call 9).
- **MCP** board tools call `store.apply`; the refusal is the tool's error text.
- **Live socket**: its only writes are the shared-text save (`card.update`) and the login-off roster join
  (`config.update`), both required commands, so no type can refuse them **(call 19)**; they still pass the check.
- **Creation**: `POST /api/boards` accepts an optional `type` string (anything else: 400 `type must be a string`).
  There is no MCP tool that creates boards, so MCP gains nothing **(call 16)**.

## What the client shows (call 17)

Nothing new. In production only `main` exists, so no board shows a type and no control changes. The client reads
frame sizes through `frameSizeOf` (three call sites) and `Board.type` arrives in the board JSON. Showing a type on the
frame, and hiding controls a type doesn't allow (`typeAllows`), is PR 10's, when a second type exists for real. PR 7
therefore has no demo.

## The test-only type: `test-strip` (call 18)

`src/shared/boardTypes/fixture.ts`, never registered by the server. A strip is one lane of cards packed left to right:

- **Commands:** `batch`, `board.setCluster`, `card.update`, `config.update` (required), `card.create`,
  `card.setStatus`, `card.toggleDone`, `card.move`, `card.delete`, `card.restore`, `note.add`, `note.remove`,
  `note.restore`, `lane.create`, `lane.update`, `lane.delete`. Not allowed: `relation.*`, `valueCard.*`, `zone.*`,
  `lane.growUp`, `lane.reorder`, `checkIn.*`.
- **validate:** at most one lane (`a strip board has at most one lane`); no columns (`a strip board has no columns`);
  no relations (`a strip board has no relations`, which catches `card.create` with `relatedTo`).
- **settle:** one pass, `packStrip`: the lane's cards sorted by `x`, then id, go to `x = GAP + i × (CARD_W + GAP)`,
  `y = GAP` (20 + i × 220, 20); a `card.move` for each card not already there. Moving a card past another reorders the
  strip (insert-and-push in miniature, the shape PR 10 needs).
- **layout:** `frameSize = { width: 2 × FRAME_MARGIN + GAP + max(1, cards) × (CARD_W + GAP), height: FRAME_TITLE_H +
  DEFAULT_LANE_H + FRAME_MARGIN }`: 336 × 344 empty, 776 × 344 with three cards.
- **crossBoard:** `cloneTo: []`, `cloneFrom: []`, `transferTo: ['main']`, `transferFrom: []`, `linkTo: ['main']`,
  `linkFrom: ['main']`.

## Performance

No rendering path changes. On the server, the type check for `main` is one lookup and a `'core'` comparison per step;
the settle passes are the same functions as today, called through the type. On the client, `frameSizeOf` adds one map
lookup per board where `boardFrameSize` was called: in two `useMemo`s in `CanvasView` and, unmemoised as
`boardFrameSize` was, once per render in `BoardController`; never in the frame loop. The 1,000-card
budget and the crowd budget (p95 < 50 ms, `e2e/performance.spec.ts`, `performance-canvas.spec.ts`,
`performance-crowd.spec.ts`) are expected to hold unchanged; the gate runs them, including the production check with the
React tracks on. A failing budget is fixed at its cause, never by raising the number.

## Non-goals

- Loading board types from a directory, or per-board type settings.
- Changing a board's type.
- Any user-visible type: showing it, creating a board of a type in the UI, hiding controls per type.
- Calling `crossBoard`, placement references, `commitMany`, type-owned commands and their apply hook (PRs 8–10).

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 2 (existing boards become `main` by a read rule, nothing is
written), call 13 (a type's layout in PR 7 is its frame size only), call 14 (cross-board rules need both sides'
consent, and `main` consents to anything), call 4 (an unknown stored type stops the server from starting).

1. **Board types are built in, not loaded like card types.** *Why:* they are the board's rules (allowed commands,
   settle, multi-document commits from PR 9), run on both sides, and can't degrade when missing; only two are planned.
   *Cost if wrong:* a loader behind `BoardTypeRegistry` later; the contract stays.
2. **`type` is stored only when it isn't `main`; existing boards are `main` by `boardTypeOf`, and the "migration" is a
   check in `BoardStore.open` that writes nothing.** *Why:* the precedent of `canvasId` and `clusterId`; a written
   migration would log a change and bump the version of every board for no information, and push it live. *Cost if
   wrong:* if a stored `type: 'main'` is wanted after all (for exports read by other tools), a one-time write in
   `BoardStore.open` modelled on `migrateViews` and a new `board.setType` command limited to the migration.
3. **The type is fixed at creation.** *Why:* a type's rules hold for the board's whole log; switching types would
   need a migration of its content per pair of types. *Cost if wrong:* a "convert" flow later, as a new board plus
   transfers (PR 10's machinery).
4. **A stored board of an unknown type stops the server from starting**, like a board on a canvas the storage doesn't
   hold. *Why:* types are built in, so this only happens after a downgrade, and running with rules missing would let
   commands through that the type refuses. *Cost if wrong:* a downgrade over storage holding story maps doesn't start;
   the alternative is opening such boards read-only.
5. **`COMMAND_OWNER` records, per command type, `'core'` or the type that owns it; all are core in PR 7.** *Why:* PR 10's
   story-map commands must be refused on `main` without editing `main`, and typecheck forces every new command to say
   where it belongs. *Cost if wrong:* one record to drop.
6. **Every type but `main` lists its commands; `main` allows every core command.** *Why:* fail closed for new types,
   unchanged behaviour for `main` as core commands are added. *Cost if wrong:* a new type has to list a core command PR 9
   adds before its boards accept it (intended).
7. **`batch`, `card.update`, `config.update` and `board.setCluster` are required of every type.** *Why:* undo, shared
   text, card-type reactions, the roster join and group ownership all depend on them on every board. *Cost if wrong:* a
   type that wanted to forbid one of them enforces it in `checkWrite` instead.
8. **A refusal is `invalid` (400) with `board "<id>" is a "<type>" board, which does not allow "<command>"`.** *Why:* it
   is wrong for this board whoever asks, unlike a role (403/404); role checks run first. *Cost if wrong:* a status code.
9. **Sent steps, logged steps and inverse steps are all checked on a new write; unknown command types fall through to
   the apply's own refusal.** *Why:* an undo is then not refused by its type when the command list is closed under
   inverses (otherwise it is refused with `could not log`), and `main`'s answers are unchanged.
   *Cost if wrong:* none known; a type author sees a definition bug in their first test.
10. **The type is asked on new writes only, never on replay or in the client feed.** *Why:* a stored log must always
    replay, as with card-type validators (custom card types §4.6). *Cost if wrong:* none known for rules; see the PR 7
    note below for type-owned commands.
11. **Hooks return messages and never throw.** *Why:* the hooks then don't depend on `CommandError` (no import cycle with
    `commands.ts`), and messages join like `validateBoard`'s. *Cost if wrong:* none.
12. **Card-type reactions stay in the shared apply and run before the board type's settle, for every type.** *Why:* card
    types are per card and per board admin choice, orthogonal to the board's type; an auto-achieve must see what a
    reaction did (today's order). *Cost if wrong:* a type that must not run reactions refuses card types in `validate`.
13. **A type's layout in PR 7 is its frame size, used by server placement and client frames; drawing inside the frame
    stays lanes until PR 10.** *Why:* the frame is what placement, no-overlap, culling and Fit need; the story map's
    drawing is PR 10's and needs a real type to shape it. *Cost if wrong:* PR 10 adds layout members (optional, `main`'s
    geometry as default) and touches more client files than planned.
14. **A cross-board operation needs the consent of both types; `main` consents to `'any'`.** *Why:* a later type then
    states its rules with `main` on its own side, so `main` never changes; built-in types are reviewed code, so `main`
    being permissive costs nothing. *Cost if wrong:* if `main` must refuse a pairing, its consent becomes a list (one
    edit to `main`).
15. **All types share the `Board` shape in PR 7.** *Why:* the test type needs nothing more, and the story map's fields
    are PR 10's to shape. *Cost if wrong:* none in PR 7.
16. **`POST /api/boards` takes an optional `type`; MCP gains nothing.** *Why:* the store needs it to create test boards
    and PR 10 needs it on the route; MCP has no create-board tool. *Cost if wrong:* three lines.
17. **No client feature and no demo.** *Why:* only `main` exists in production. *Cost if wrong:* a type label on the
    frame is a small follow-up.
18. **The test type is `test-strip`: one lane, packed left to right, no relations, columns, goals or check-ins.** *Why:*
    it exercises every member of the contract with behaviour that is easy to assert, and its settle pass is a small
    insert-and-push. *Cost if wrong:* none; it never ships.
19. **The live socket needs no type check of its own.** *Why:* its writes are required commands and go through
    `BoardStore.apply` anyway. *Cost if wrong:* if PR 10 lets the socket send other commands, they are checked there too.

## Testing

- **Shared:** `src/shared/boardTypes/registry.test.ts` (`boardTypeOf`, `typeAllows` for `'core'` and lists, every
  registry refusal, `frameSizeOf` dispatch and fallback, `crossBoard` both-sides consent with `'any'` and lists,
  `COMMAND_OWNER` all core); `src/shared/boardTypes/fixture.test.ts` (packing, validation, frame size values);
  `src/shared/commands.boardTypes.test.ts` (refusals with the exact messages for a sent command, a batch step, an
  inverse step and a settle step of a broken type; `validate` and `checkWrite`; settle folded into one batch and undone
  exactly; no refusal on replay; `main` through the registry gives the same results as before on a corpus of commands);
  `src/shared/validate.test.ts` (`type` shape); `src/shared/settle.test.ts` unchanged (characterisation).
- **Storage:** `describeBackendContract`: a board without `type` opens as `main`, twice, with no change entry and the
  same version (migration rerun); a `test-strip` board's `type` survives commit and reopen; a stored unknown type
  refuses open and releases the lock. `migrate.buntest.ts`: `type` copied verbatim.
- **Server:** `app.test.ts` (POST `/api/boards` with `type`; a disallowed command → 400 with the message; undo and redo of
  a strip change; the role check answering before the type); `mcp.test.ts` (`add_relation` on a strip board refused with
  the message; `list_boards` shows `type`); `socket.buntest.ts` (a shared-text save on a strip board lands).
- **e2e and performance:** unchanged and green (they prove AC 1 for the client and the budgets).

## As built in PR 7

Where building decided something the sections above leave open or say differently (none of the 19 calls was reversed;
the plan and the roadmap agree):

- **Call 10 is qualified: type rules run on new writes only, but a type's own commands must replay.** The rules
  (allowed commands, `validate`, `checkWrite`, `settle`) are asked on new writes only. A type's OWN commands, which
  PR 10 will add, must also be applied on replay, through the built-in registry, the way `frameSizeOf` reads it, never through
  `ctx.boardTypes` (which would switch the type's rule checks on during replay and break call 10). PR 7
  adds no such command, so it adds no replay hook. PR 10 adds to the contract an apply-own-commands hook on the type,
  and a replay path that reads the built-in registry: `file.ts` replay and the client's `boardFeed`. Without that,
  replay would meet `malformed command: unknown type "storyMap.…"`. This does not change `main`.
- **A throwing type hook is reported as the type's failure.** A `validate`, `checkWrite` or `settle` of a type other
  than `main` that throws during a write through the apply is logged and surfaces as
  `board type "<id>" failed: <message>` (`invalid`), not as `malformed command`. `main`'s messages are unchanged.
- **`checkValueCardLinks` moved to `settle.ts` and became `main`'s `checkWrite`.** It returns at most one message
  (the first bad link), and the apply joins the hook's messages into one `invalid` error as before, so `main`'s answers
  are the ones the stage-1 suites already pin. The hook runs in the same place the old check ran: only on a new write
  with `settle` on and an inverse, never on replay. Without `boardTypes` in the context, the apply settles and checks
  with `mainBoardType`, so callers that don't pass a registry (the client's local apply, the older tests) behave as
  they always did and are never refused by a type.
- **A type must list its commands unless it is `main`.** `boardTypeRegistry` refuses `commands: 'core'` on any id but
  `main` ("must list its commands: only "main" allows every core command"), as well as a missing required command, an
  unknown command, a command owned by another type, a duplicate id, a bad id and a consent that names a bad id.
  `typeAllows` lets a command type that `COMMAND_OWNER` doesn't know fall through to the apply's own refusal.
- **`stepTypes` is total.** A malformed command or batch yields the step types it can (a batch without a list gives
  none), so the type check never throws before the apply's own validation answers.
- **The refusal wording for logged and inverse steps differs from the sent one.** A sent step (including a batch step)
  reads `board "<id>" is a "<type>" board, which does not allow "<step>"`. A step the apply adds (a card-type
  reaction, a settle step) or an inverse reads `... which could not log "<sent>": it does not allow "<step>"`, where
  `<sent>` is the command type the caller sent (`batch` for a batch), because that is what the caller recognises.
- **An unknown type reaching the apply is refused** with `board "<id>" is of type "<type>", which this server does not
  know`, as a second line of defence behind the check in `BoardStore.open`. That open error also says a newer version
  of Smartcards may have written the board (the downgrade case of call 4). It runs after the canvas check, inside
  the same try that closes the backend, so the storage lock is released.
- **`BoardStore.create` takes `type`** (`main` or absent stores no key; unknown is refused with `board type "<id>" is
  not known` before any write) and runs the type's `validate` on the new board. `canvasStore.createBoard` and
  `POST /api/boards` pass it through; a non-string `type` is `400 type must be a string`. `BoardSummary.type` is
  `boardTypeOf(board)`, so `GET /api/boards` and MCP `list_boards` show `main` for boards stored without one. MCP has
  no other change. `StoreOptions.boardTypes` defaults to `BUILT_IN_BOARD_TYPES`; the socket's `start()` takes an
  optional `boardTypes` so a test can bring `test-strip` (the live socket itself needs no check, call 19).
- **Stored `type: "main"` is invalid.** `validateBoard` accepts `type` only as a board type id other than `main`, so a
  board never carries two spellings of the default. The file backend's snapshot rebuild keeps `type`, so a restored
  snapshot of a typed board is still typed; `migrate-storage` copies it verbatim.
- **`frameSizeOf(board, collapsed, registry)`** dispatches to the type's `layout.frameSize` and lays out a type the
  registry doesn't know as `main`. The server's `framesOnCanvas` passes its registry; the client has no registry yet and
  calls it with the built-ins, so a type it doesn't know is framed as `main` (only `main` exists in production).
- **`test-strip` details.** Its `validate` also refuses `valueCardIds` ("a strip board has no value cards"); its
  settle pass `packStrip` emits a `card.move` per card out of place and copies `laneId` and `zoneId` from the card,
  because `card.move` requires them. Frames are 336 x 344 empty and 776 x 344 with three cards.
- **Two cases of the task brief changed (not of the design).** `card.create` with `relatedTo` on a strip board is not refused: `relatedTo` only steers
  placement, and a relation arrives only through `relation.add`, which the type refuses first (the test asserts no
  relation lands; the validate message is covered by the unit test). A `card.update` with a ghost `valueCardIds` on a
  strip board gets `validateBoard`'s message first and the type's after it.

Known limits (reviewed and deferred):

- `COMMAND_OWNER` is mutated through a cast in one registry test (restored in `finally`); unsafe only under
  `test.concurrent`, which the suite doesn't use.
- A type's `validate` that throws inside `BoardStore.create` is not wrapped, so creation answers 500 rather than the
  type's failure message. Types are built in, so such a throw is a programming bug.
- Lock release after a refused open is proven on SQLite and Postgres only (the file backend can't show it in-process),
  and the `migrate-storage` type-copy test runs file to SQLite only.
- The socket's board-type test is a characterisation: the socket only sends `card.update`, which no type can refuse.
- A board holding a non-`main` type needs a server that knows the type (call 4); this goes in the PR's known
  limitations.
- **PR 8 asked for `crossBoard` and exposed the registry (M3).** `BoardStore.boardTypes` is now a read-only getter (the
  private field was renamed), and `link.add` asks `crossBoard(registry, 'link', fromType, toType)`. Nothing else calls
  it yet; clones and transfers (PR 9) will.
- **PR 9 asked for `crossBoard` for `clone.add`, and added a registry rule.** `clone.add` asks
  `crossBoard(registry, 'clone', ownerType, hostType)`. The registry refuses a type that takes clones (its `cloneFrom` is
  not empty) unless it allows `clone.move`, `clone.remove`, `clone.restore` and `clone.noted` (`CLONE_HOST_COMMANDS`,
  checked through `typeAllows`); `main` is unchanged.
- **PR 10 filled the contract's open slots and registered the story map.** The type contract gained `apply` (the type's
  own commands, folded on new writes and on replay through the built-in registry, as call 10's qualification above
  asked), `init` (a new board of the type, handed the board it links to) and `vetoLinked` (a refusal of another board's
  change, asked by the store for a main board's lane delete). The `story-map` type is in `BUILT_IN_BOARD_TYPES` with its
  seven `storyMap.*` commands owned by it, and its `layout.frameSize` is used by the canvas. The client now uses
  `typeAllows` (through `boardAllows`) to hide controls a type doesn't allow, which the section on the client left to
  PR 10. `crossBoard(registry, 'clone', ...)` lets a story map take clones only through a release. See "As built in
  PR 10" in `2026-11-09-story-map-design.md`.
