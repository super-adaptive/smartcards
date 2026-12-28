# Views (PR 6, #14)

Status: designed on 2026-11-07 for PR 6 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 5
(`canvas/05-roles`). It refines "Views (PR 6)" in `2026-11-05-canvas-of-boards-design.md`, which stays binding where
this design doesn't say otherwise, and builds on the roles design (`2026-11-07-roles-design.md`, its "As built in PR 5"
included), the groups design and the areas design. Vision: `2026-10-28-smartcards-design.md` §14. Nobody was
available for questions; every open point is decided under "Calls made by the designer" with why and what it costs if
wrong, and marked **(call N)** where it is used.

## Intent

A view is a named place on the canvas: an exact position and zoom, or a board, area or lane to frame, optionally with a
filter. A facilitator walking 15–20 people through a canvas jumps between places in one step instead of panning; anyone
keeps their own shortcuts.

- **Personal views** belong to one person and are seen by nobody else. Anyone who can read the canvas (VIEWER and up)
  makes them.
- **Shared views** belong to a scope: a board, a cluster (user group), an area or the whole canvas. Board and cluster
  views are made by an ADMIN of that cluster; area and canvas views by a SUPERADMIN. Every reader of the canvas sees
  them **(call 1)**.

The per-board `SavedView`s of stage 1 become shared board-scope views once, at open, and keep working. Views are edited
one at a time; no command replaces the whole list. A picker in the toolbar and the `V` key jump to a view, animated
unless the viewer asked for reduced motion.

## The model

```ts
// src/shared/views.ts
type ViewTarget =
  | { kind: 'viewport'; x: number; y: number; zoom: number }      // x, y: the canvas point at the screen's centre (call 5)
  | { kind: 'board'; id: Id; zoom?: 'far' | 'mid' | 'close' }     // no zoom: fit the board (call 6)
  | { kind: 'area'; id: Id }                                      // fit the area
  | { kind: 'lane'; boardId: Id; laneId: Id };                    // fit the lane
interface ViewFilter {                                            // call 4
  board?: { boardId: Id; state: FilterState };                    // the board filter of stage 1, for that board
  cluster?: { groupId: Id; mode: 'dim' | 'hide' };                // the cluster filter of PR 4
}
type ViewScope =
  | { kind: 'canvas' } | { kind: 'area'; areaId: Id } | { kind: 'cluster'; groupId: Id } | { kind: 'board'; boardId: Id };
interface View {                                                  // shared: in the canvas doc
  id: Id; name: string; target: ViewTarget; filter: ViewFilter | null; scope: ViewScope;
  createdBy: Stamp;                                               // the actor and time of its view.add
}
interface PersonalView {                                          // personal: in accounts storage (call 11)
  id: Id; ownerId: Id; canvasId: Id; name: string; target: ViewTarget; filter: ViewFilter | null;
  updatedAt: string;
}
// src/shared/canvas.ts
interface CanvasDoc { /* … */ views: View[] }                     // in the order they were added
```

This refines the stage-4 sketch: the area target has no zoom (an area is always fitted), the filter is a `ViewFilter`
instead of one board's `FilterState` (a canvas has a filter per board plus the cluster filter), and a view records who
made it.

- `VIEW_ID = /^[A-Za-z0-9_.-]{1,128}$/` (the dot is for migrated ids, call 15); new ids are the store's `newId()`
  (UUIDs, never a dot). A `view.add` whose id has a `.` is refused (`view ids with a "." are kept for migrated saved
  views`, invalid) unless it is the migration's own write (the apply context's `migration` flag, set only by
  `migrateViews` through `CanvasStore.apply`, never from a request or by the actor's name), a replay, or the undo of a
  logged removal restoring the view as it was. So nobody can take a migrated id before the migration gets to it.
- `MAX_VIEW_NAME = 80` (trimmed, at least one character), `MAX_SHARED_VIEWS = 200` per canvas, `MAX_PERSONAL_VIEWS = 50`
  per person per canvas, at most `MAX_FILTER_IDS = 500` ids in each list of a `FilterState` **(call 14)**.
- A viewport target has finite `x` and `y` within ±2,000,000 and `zoom` within [0.05, 2] (the canvas's `MIN_ZOOM` and
  `MAX_ZOOM`).
- `readCanvasDoc` reads a doc without `views` as `[]`, so docs written by PRs 1–5 open unchanged. `validateCanvasDoc`
  appends `viewErrors(doc)`: ids valid and unique, at most 200, names, target, scope and filter shapes
  (`filterStateErrors` in `src/shared/filters.ts`, shared with personal views), `createdBy` a stamp. Whether a view's
  board, area, group or lane exists is not an invariant of the doc: it is checked when a view is written, never after
  **(call 7)**.
- `normalizeFilter` moves from `src/client/toolbar/FilterBar.tsx` to `src/shared/filters.ts`; the client imports it
  from there. Applying a stored filter always goes through it.

### Available and unavailable views

```ts
interface ViewWorld {
  canvasId: Id;                              // for the refusals' wording
  boardIds: ReadonlySet<Id>;                 // the boards on this canvas
  areaIds: ReadonlySet<Id>;
  groupIds: ReadonlySet<Id>;
  laneIds(boardId: Id): ReadonlySet<Id> | null;
}
function viewWorld(doc: Pick<CanvasDoc, 'id' | 'areas' | 'groups'>, boardIds: Iterable<Id>,
  lanesOf: (boardId: Id) => readonly Id[] | null): ViewWorld;
function viewAvailable(view: { target: ViewTarget; scope?: ViewScope }, world: ViewWorld): boolean;
function splitViews<V extends { target: ViewTarget; scope?: ViewScope }>(views: readonly V[], world: ViewWorld):
  { available: V[]; unavailable: V[] };
```

`viewWorld` takes board ids and a lane lookup rather than boards, because nobody holding a canvas has its boards whole
without copying them: the apply builds it from `ctx.boards` ids and `ctx.lanesOf`, REST and MCP from `framesOnCanvas`
ids and `BoardStore.lanesOnCanvas`, the client from its loaded boards (pre-flight F2).

A view is **unavailable** when its target or its scope names a board that isn't on the canvas, an area or group the doc
doesn't have, or a lane its board doesn't have. A viewport target is always available. A filter that names something
gone doesn't make a view unavailable: those parts are ignored when it is applied (a missing board's part, a missing
group's cluster part; stale status or lane ids in a `FilterState` already hide nothing).

Unavailable views are never offered as a jump, never throw and never move the camera. Nothing cascades: removing an
area, a lane or a group leaves its views as they are, so undoing the removal brings them back exactly **(call 8)**. Those
who may manage an unavailable view (its owner, or whoever may edit its scope) see it in the picker's "Unavailable (n)"
section with its reason ("area removed", "lane removed", "board not on this canvas", "group removed") and Remove.

There is no flow that deletes a board today, so "a view whose board was deleted" is the case of a board not on the
canvas; it is covered by `viewAvailable` and by the server reporting such a view as unavailable over MCP.

## Commands (shared views)

One view per command, so two people editing views never overwrite each other (the ticket's "no whole-list
last-write-wins"). All three are canvas commands in the canvas log with their actor and are undone exactly.

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `view.add { view }` (`view` without `createdBy`, `id` optional) | Appends the view. Refused: an id that exists (`view "<id>" already exists`, conflict); a 201st view (`a canvas holds at most 200 shared views`, invalid); a name, target, scope or filter shape that fails `viewErrors`; a target or scope that doesn't exist now (`view target: board "<id>" is not on canvas "<id>"`, `view target: area "<id>" is not on canvas "<id>"`, `view target: lane "<id>" is not on board "<id>"`, `view scope: board "<id>" is not on canvas "<id>"`, `view scope: area "<id>" is not on canvas "<id>"`, `view scope: group "<id>" is not on canvas "<id>"`, not_found); a `createdBy` sent by anything but the undo of a logged removal of exactly that view (`createdBy may be sent only by the undo of a removal of view "<id>"`, invalid). | `id` and `createdBy` (from actor and time) filled; `createdBy` may be sent only by an undo; the name trimmed | `view.remove { viewId, scope }` |
| `view.update { viewId, scope, patch }` (`patch` ⊆ `name`, `target`, `filter`, at least one key) | Replaces only the patched fields. Refused: a missing view (`view "<id>" not found`, not_found); a stored scope that differs from `scope` (`view "<id>" belongs to another scope`, conflict) **(call 2)**; any other patch key; the same checks as `view.add` for what is patched. | as sent, the name trimmed | `view.update` with the previous values of the patched fields |
| `view.remove { viewId, scope }` | Removes the view. Refused: missing, or another scope, as above. | as sent | `view.add { view }` with the whole stored view, `createdBy` included |

- The scope never changes: moving a view to another scope is a `view.add` and a `view.remove` **(call 2)**.
- **Only the undo of a logged removal restores `createdBy`** (pre-flight F3, tightened after review). `CanvasApplyOptions`
  and `CanvasApplyContext` gain `undo?: boolean`; `POST /api/canvases/:id/commands` passes `undo === true` from its body,
  as the board route does (the client already sends it on undo and redo); MCP never does. Because `undo` is only the
  client's word, a `view.add` carrying `createdBy` is also checked against the canvas's own log: `CanvasApplyContext`
  gains `removedViews(viewId)`, filled by `CanvasStore` from the inverses of its `view.remove` entries, and the view is
  taken only when the sent view, cleaned, equals one of them whole: name, target, filter, scope and `createdBy` (key
  order aside). The logged view is what is stored. Matching the stamp alone would let anyone who manages some scope
  re-add a removed id with their own content and scope under its author's name.
  Anything else is refused with `createdBy may be sent only by the undo of a removal of view "<id>"` (invalid). Replay
  accepts the `createdBy` of a logged `view.add` as it is.
- Existence checks need what the canvas doc doesn't hold. `CanvasApplyContext` gains `lanesOf(boardId): readonly Id[] |
  null` (null when the board isn't on this canvas), filled by `CanvasStore` from `BoardStore.lanesOnCanvas`; boards on the
  canvas come from `ctx.boards`, as for placements. On replay the existence checks are skipped and the shape checks stay,
  as for `canvas.placeBoard`; replay contexts pass `lanesOf: () => null`.
- There is no order command: the picker sorts by name **(call 3)**.

## Who may do what (resolves roles call 5)

| What | Needs |
|---|---|
| See shared views | `read` on the canvas: every reader sees every available shared view **(call 1)** |
| `view.*` with `scope: { kind: 'board', boardId }` | `manageBoard` on `{ boardId }` (ADMIN of the board's group chain); `manageCanvas` when that board isn't on this canvas |
| `view.*` with `scope: { kind: 'cluster', groupId }` | `manageCluster` on `{ groupId }` (ADMIN of that group or one above it) |
| `view.*` with `scope: { kind: 'area' }` or `{ kind: 'canvas' }` | `manageCanvas` (SUPERADMIN) |
| Personal views: list, create, change, delete their own | `read` on the canvas; only ever the caller's own **(call 9)** |

- `CANVAS_COMMAND_NEEDS` gains `view.add`, `view.update`, `view.remove` with `on: 'viewScope'`: the need is worked out by
  `viewScopeNeed(scope: unknown): Need` from `command.view.scope` (`view.add`) or `command.scope` (the other two). A
  scope that is missing, malformed or of an unknown kind needs `manageCanvas` on the canvas, so the table still fails
  closed. `viewScopeNeed` and `canvasCommandNeeds` take an optional `onCanvas(boardId)`; the guard's in-turn check, the
  REST route and MCP pass one from `BoardStore.boardMeta`, so a board scope whose board left the canvas (or never
  existed) needs `manageCanvas`: a SUPERADMIN can still remove such an unavailable view, where `manageBoard` on a board
  the canvas doesn't have would answer 404 to everyone (pre-flight F4). Because the in-turn check judges the scope the command names and `applyViewCommand` refuses a command whose
  scope differs from the stored view's, nobody edits a view by naming a scope they manage **(call 2)**.
- `deniedMessage` already words these: a board scope "that needs ADMIN of the group that owns board "<id>"", a cluster
  scope "that needs ADMIN of group "<id>"", area and canvas "that needs a SUPERADMIN".
- **Roles call 5 is resolved:** shared views stay an ADMIN's (board, cluster) or a SUPERADMIN's (area, canvas), as
  stage 1's board views were `manageBoard`; EDITORs and VIEWERs, who could not save views since PR 5, get personal
  views. `views` leaves `config.update` for new writes **(call 10)**: a `config.update` (or a batch step) whose patch sets
  a non-empty `views` is refused before it applies, with `saved views are canvas views now: use view.add` (invalid). The
  check is `checkNewBoardWrite(command)` in `src/shared/views.ts`, called by `BoardStore.apply` for new writes only, so
  stored log entries that set `views` still replay. `views: []` passes (the migration sends it). `Board.views` stays in
  the type for stored data and is `[]` once migrated.
- Login off: everyone may do everything, as today; shared views work the same, personal views stay in the browser
  **(call 12)**.

## Personal views (accounts storage)

New on `AccountStorage`, on every backend:

```ts
listViews(ownerId: Id, canvasId: Id): Promise<PersonalView[]>;   // ordered by id
/** Creates or replaces by (ownerId, id), as one unit with the count check; refuses a 51st view of that owner on that
 *  canvas (invalid: `you keep at most 50 views per canvas`) and a canvasId that differs from the stored one (conflict). */
putView(view: PersonalView): Promise<void>;
/** True when a view was removed. */
deleteView(ownerId: Id, viewId: Id): Promise<boolean>;
```

- `AccountsExport` gains `views: PersonalView[]` (ordered by owner, then id); `exportAll` and `importAll` carry them, and
  an export without the field (none exists outside tests) reads as `[]`. So `migrate-storage` copies personal views with
  the users, and its "identical target" rule covers them **(call 16)**.
- **SQLite and Postgres** (Supabase is Postgres): schema migration 4 adds `personal_views (owner_id TEXT NOT NULL, id TEXT
  NOT NULL, canvas_id TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (owner_id, id))` with an index on `(owner_id,
  canvas_id)`. The count check and the write run in one transaction. **File:** `_accounts/views.json`, written like the
  other account files. `parsePersonalView` refuses a stored record that can't be read, so `open()` refuses, as for
  users.
- Not logged (they aren't board data, like sessions), no undo **(call 11)**. Personal views of a canvas the owner can no
  longer read stay stored and aren't served; nothing deletes them.

### REST

| Route | Needs | Answers |
|---|---|---|
| `GET /api/canvases/:id/my-views` | `read` on the canvas | `PersonalView[]`, the caller's on that canvas, unavailable ones included (the client splits them) |
| `POST /api/canvases/:id/my-views { name, target, filter? }` | `read` | 201 and the view; the id is `newId()`; target checked against the store as for `view.add` |
| `PATCH /api/canvases/:id/my-views/:viewId { name?, target?, filter? }` | `read` | the view; 404 `view "<id>" not found` when the caller has no such view |
| `DELETE /api/canvases/:id/my-views/:viewId` | `read` | 204, or 404 |

The routes ask the guard (`read` on the canvas, 404 for no role, as every canvas route) and only ever touch the
caller's own views, by construction: the owner is the session's or the token's user, never a parameter. Without login
every route answers 404 `personal views need login`. Shared views need no new route: they are canvas commands on
`POST /api/canvases/:id/commands`.

## The migration of saved views (Review Focus 5 style)

`migrateViews(store)` in `src/server/migrateViews.ts`, called by `BoardStore.open` right after `migrateRoles`, so the
server, the seed and every test store get it. Boards are taken in id order; for each board with a non-empty `views`:

1. For each `SavedView`, in order, the shared view `legacyView(board, saved)`:
   - id `<boardId>.<savedId>` when that matches `VIEW_ID`, else `<boardId>.h<16 hex digits of FNV-1a 64 of savedId>`
     (stage-1 ids were never checked for shape), so the id is the same on every run **(call 15)**;
   - name trimmed and cut to 80 characters, `View` when empty;
   - target `{ kind: 'board', id: boardId }` for `viewport: 'fitBoard'` and for `null` (a filter-only view now also goes
     to its board), `{ kind: 'board', id: boardId, zoom }` for `far`, `mid`, `close`;
   - filter `{ board: { boardId, state: normalizeFilter(saved.filter) } }`;
   - scope `{ kind: 'board', boardId }`.
   It is added with `view.add` on the board's canvas as `MIGRATION_ACTOR`, unless the canvas already has that view:
   the same id with the same name, target, filter and scope (`sameLegacyView`; `createdBy` aside). A different view
   under that id (data stored before dotted ids were reserved, or two saved ids that map to one id) is not counted:
   the server logs `saved view "<savedId>" of board "<id>" not migrated: view id "<viewId>" is taken by a different
   view` and the board keeps its list, as for the cap. Any other refusal of the add (a board on a deleted canvas) is
   logged the same way with its reason; the server always opens.
2. When every saved view of the board is now on the canvas, `config.update { views: [] }` on the board, as
   `MIGRATION_ACTOR`.

- **Rerun:** a second open finds every board's `views` empty and writes nothing.
- **Crash part way:** views already added are skipped; the board list is emptied on the next open. Nothing is doubled.
- **The cap:** when the canvas reaches 200 views, the rest of that board's saved views aren't added, its list is left as
  it is (nothing is lost), and the server logs `saved views of board "<id>": <n> not migrated: canvas "<id>" holds 200
  views, the most it can`. A later open, after someone removed views, carries on. Each board on its own: one board over
  the cap doesn't stop the others.
- The default canvas stays virtual until a migration write needs it, as for roles.
- **`migrate-storage`** copies boards (with their `views`) and canvases verbatim and never migrates; the first open of
  the target migrates. A rerun after the target was opened is refused, as for roles (roles call 18).

## The picker and the jump (client)

- **One Views button** in the toolbar replaces the board's `ViewsMenu` (`src/client/toolbar/ViewsMenu.tsx` is deleted).
  It opens `ViewPicker` (`src/client/canvas/ViewPicker.tsx`), a popover owned by the canvas, mounted only while open
  **(call 25)**.
- **`V`** opens it with focus in its search field, from anywhere on the canvas: never while typing in a field, never
  with a modifier, inert in `data-no-shortcuts` zones (card modal, settings), like the other shortcuts. `v` joins the
  keys card types can't take, in the client's `RESERVED` and the loader's `RESERVED_KEYS` **(call 17)**. In the picker:
  `1`–`9` jump to the first nine listed while the search field is empty (once it has text, digits are text); typing
  filters by name and scope label, case-insensitive; ↑/↓ move, Enter jumps to the highlighted (the first by default),
  Escape closes and gives focus back to where it was.
- **Sections,** in this order: "Mine"; "This board" (the focused board's); "<group>" for the focused board's group and
  each group above it, nearest first; "<area>" (the area the focused board is in); "Canvas"; "Elsewhere" (every other
  shared view, labelled with its scope, e.g. "Platform · board"). Empty sections don't show. Within a section, by name
  with a numeric compare (`Intl.Collator(undefined, { numeric: true })`), then id **(call 3)**. Numbers 1–9 run across
  the sections in that order. Unavailable views come last, under "Unavailable (n)", only for those who may manage them.
- **The jump** (`jumpTo(view)`):
  1. If the view has a filter, it is applied: the board part replaces that board's filter (through the board's
     `BoardScope.setFilter`; a board not on the canvas is skipped), and the cluster filter becomes the cluster part, or
     none without one. A view without a filter leaves every filter as it is **(call 4)**.
  2. The camera moves to `cameraFor(target, geometry, screen)` over `VIEW_JUMP_MS = 400` ms (React Flow's default ease),
     or at once when `prefersReducedMotion()` **(call 18)**. Board and lane targets use the board's lanes as this viewer
     draws them (folded lanes folded), as Fit board and Fit lane do.
  3. Focus moves to the target's board (board and lane targets), else to `focusTarget` once the camera has settled.
  - When the target board would be hidden by the cluster filter's Hide after step 1, the mode becomes Dim, so the jump
    never lands on empty canvas **(call 20)**.
  - During a check-in walk the walk owns the camera: `V` does nothing and the Views button is disabled with the title
    "Views rest during a check-in walk" **(call 19)**.
- **Saving** ("Save current view" at the bottom of the picker): a name, then
  - "Frame": Exact position (default), Lane "<title>" (the focused board's lane nearest the screen's centre), Board
    "<title>" (the focused board, fitted), Area "<title>" (the focused board's area, when it is in one);
  - "Share with": Just me (default); Board "<title>" (with `canManageBoard`); Group "<name>" for each group of the
    focused board's chain the person ADMINs; Area "<title>" and Canvas (SUPERADMIN). Login off: all of them;
  - "Include filters", on by default when the focused board's filter or the cluster filter is active, off and disabled
    when neither is **(call 22)**.
  Saving a shared view sends `view.add` and pushes it on the canvas undo stack (`kind: 'canvas'`); a personal one posts
  to `my-views` (login) or writes `sab.views.<canvasId>` (login off).
- **Managing** a row the person may edit: Rename (inline field), "Update to current" (re-captures the frame kind it
  already has: an exact position takes the current one, a framing target stays and only the filter is re-captured when
  "Include filters" was on), and Delete, which asks once inline ("Delete?" on the same button, no dialog) **(call 21)**.
  Shared edits are `view.update`/`view.remove`, undoable with ⌘Z; personal ones aren't logged and have no undo.
- **Live:** shared views arrive with every `canvas.change` of the canvas socket, so an open picker updates in place.
  Personal views are read when the picker opens and after the person's own writes; another tab of the same person sees
  a new personal view the next time it opens the picker **(call 13)**.
- **Refusals** show in the picker's notice line, as the drop notices do (`errorText`), e.g. "Your role has changed: this
  was not saved.".
- **Performance:** views never enter the card nodes' derivation, the picker is mounted only while open, and a
  `canvas.change` that only adds or edits a view changes no card node's identity (the 1,000-card budget, and
  `RolesContext` keeps its identity as in PR 5).

## MCP

New tools in `src/server/mcp/viewTools.ts` (so `mcp.ts` stays at most 300 lines and every file under `src/server/mcp/`
at most 400):

- `list_views { canvas? }` (needs `read`): every shared view of the canvas and the token owner's personal views, each with
  `scope` (`"personal"` for theirs), `available: boolean` and, when unavailable, the reason.
- `save_view { canvas?, view?, name, scope, target, filter? }`: `scope` is `"personal"` or a `ViewScope` object; with
  `view` it updates that view (`view.update` for shared, the personal route's logic for personal), else adds one.
  Shared views go through the canvas command with the guard up front and in the queue turn (`loginCanvasWrite`); refusals
  use `deniedMessage`. Personal views need login: `personal views need login` without it.
- `remove_view { canvas?, view, scope }`.
- The instructions text gains a paragraph on views: personal vs shared, who may make which, and that a jump is the
  person's own (agents don't move anyone's camera).

## Non-goals

- `?view=<id>` links, a view per check-in, views that move the camera of other people (presenting), views across
  canvases.
- Manual ordering of views, folders, or pinning (call 3).
- Moving a view between scopes in one command (call 2).
- Per-view read audiences narrower than the canvas (call 1); private boards don't exist (roles non-goal).

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 1 (every canvas reader sees every shared view), call 3 (no
manual order: the picker sorts by name, so a facilitator orders a walk by naming views "1 …", "2 …"), call 4 (a view's
filter replaces the target board's filter and the cluster filter, and leaves other boards' filters alone).

1. **Shared views are seen by every reader of the canvas; the scope decides who manages a view and where the picker
   lists it.** *Why:* VIEWER is canvas-wide since PR 5 (no board or cluster can be read by fewer people than the
   canvas), the binding design says "everyone who can read the scope sees them", and the ticket's "everyone with access to
   that scope" is then every canvas reader. *Cost if wrong:* if "in a scope" was meant as the members of a group, cluster
   views need a membership filter in `splitViews` and the picker (one rule, no data change).
2. **A view's scope is fixed; `view.update` and `view.remove` name it and are refused when it differs.** *Why:* the
   need can then be read from the command alone (a record that fails closed, as every canvas command), and the in-turn
   check plus the scope comparison mean nobody edits a view by naming a scope they manage. *Cost if wrong:* moving a view
   to another scope is an add and a remove (two undo steps, a new id).
3. **No order command: views sort by name with a numeric compare.** *Why:* order is a whole-list property, which the
   ticket wants gone; a facilitator gets a walk order by naming ("1 Payments", "2 Platform"), and 1–9 follow it. *Cost if
   wrong:* a `view.move { viewId, scope, beforeId }` and an `order` field later; names chosen for order now would stay.
4. **A view's filter is optional; when present it replaces the filter of the board it names and the cluster filter (none
   without a cluster part), and leaves other boards alone.** *Why:* filters are per board and per viewer; a view taken on
   one board shouldn't wipe the others, while a half-applied cluster filter would surprise. "Include filters" makes
   "position only" explicit. *Cost if wrong:* someone expecting a view to clear every board's filter still sees other
   boards filtered.
5. **A viewport target stores the canvas point at the screen's centre and the zoom, not React Flow's translation.**
   *Why:* the same view on the meeting-room screen and a laptop centres the same place. *Cost if wrong:* a larger screen
   shows more around it, never less of the middle.
6. **A board target fits the board's lanes, or with a zoom preset puts the lanes' top-left at the screen's top-left (with
   Fit's padding) at that zoom; an area target fits the area; a lane target fits the lane.** *Why:* reuses Fit board and
   Fit lane and the old `?board=` look, and maps the stage-1 presets onto a board. *Cost if wrong:* a migrated "Close"
   view lands at the board's top-left, where stage 1 kept the current centre.
7. **Targets and scopes are checked when written, never after; a dangling one makes the view unavailable.** *Why:* "hidden
   rather than broken" (AC 3) and undo: a removal undone must bring the view back as it was. *Cost if wrong:* dangling
   views take room under the cap until someone removes them (they are shown, with the reason, to whoever may).
8. **Nothing cascades from removing an area, lane or group to views.** *Why:* lanes live in board docs and views in the
   canvas doc (a cascade would need a multi-document commit, PR 9); and undo of the removal restores the view for free.
   *Cost if wrong:* cleaning up is by hand, in "Unavailable".
9. **Who edits: personal views their owner (VIEWER and up); board scope `manageBoard` on the board; cluster scope
   `manageCluster` on the group; area and canvas scope `manageCanvas`.** *Why:* the ticket and the binding design's
   action table. *Cost if wrong:* none known; a team EDITOR who wants to share asks their ADMIN.
10. **`config.update` setting a non-empty `views` is refused for new writes, outside `applyCommand`.** *Why:* the list
    must not grow again behind the canvas views, while old log entries that set it must still replay. *Cost if wrong:* a
    cached old client's "Save view" is refused with a message that says where views went.
11. **Personal views are one record per view in accounts storage, keyed by owner and id, edited one at a time over
    `/api/canvases/:id/my-views`, not logged, no undo.** *Why:* the binding "personal views per account, not logged";
    per-view routes keep "no whole list" for personal ones too. *Cost if wrong:* a deleted personal view is gone (Delete
    asks once).
12. **Without login, personal views live in `sab.views.<canvasId>` in localStorage; the routes answer 404.** *Why:* the
    binding design; there are no accounts to store them under. *Cost if wrong:* they don't follow a person to another
    browser, as filters don't.
13. **Personal views aren't pushed live across a person's tabs; they are read when the picker opens.** *Why:* they aren't
    in any document a socket carries, and the picker is where they are used. *Cost if wrong:* one more fetch on open.
14. **Caps: 200 shared views per canvas, 50 personal per person per canvas, names 1–80 characters, 500 ids per filter
    list.** *Why:* the canvas doc is rewritten whole on each commit; a picker past a few dozen views needs search anyway.
    *Cost if wrong:* a constant to raise.
15. **Migrated ids are `<boardId>.<savedId>`, hashed when that wouldn't be a valid id; a filter-only saved view now goes
    to its board.** *Why:* the binding id scheme, stable across reruns whatever stage 1 stored; a view on a canvas must go
    somewhere, and its board is where its filter applies. *Cost if wrong:* a stage-1 "filter only" view also moves the
    camera.
16. **`migrate-storage` carries personal views inside `exportAll`/`importAll`; shared views ride the canvas doc.**
    *Why:* views belong to their users, and the existing "identical target" rule then covers them. *Cost if wrong:*
    none known.
17. **`V` opens the picker; `v` becomes a reserved key that card types can't take; 1–9 jump only while the search is
    empty.** *Why:* the binding design's key; a card type's gesture on `v` would otherwise steal it over its cards;
    digits must stay typeable in names like "Q3". *Cost if wrong:* a custom card type with a `v` gesture now loads as
    unavailable (none in the repo has one).
18. **The jump takes 400 ms, instant with reduced motion; the filter applies first, then the camera; focus moves to the
    target's board.** *Why:* the binding duration; filter first so the camera lands on what will be shown; board chrome
    should follow the jump. *Cost if wrong:* a timing constant.
19. **During a check-in walk views rest.** *Why:* the walk owns the camera, as Fit board and Fit canvas already rest.
    *Cost if wrong:* a facilitator ends the walk to jump.
20. **A jump whose target board would be hidden by the cluster filter's Hide switches it to Dim.** *Why:* landing on
    empty canvas reads as broken. *Cost if wrong:* the viewer's Hide becomes Dim after such a jump.
21. **Delete asks once inline; shared deletes are also undoable with ⌘Z.** *Why:* no dialog in a meeting; personal views
    have no undo. *Cost if wrong:* one more click per delete.
22. **The save form defaults to Just me, Exact position, and Include filters when a filter is on.** *Why:* the commonest
    case (AC 1) is one Enter away; sharing is a deliberate choice. *Cost if wrong:* an admin picks a scope each time.
23. **MCP gets `list_views`, `save_view`, `remove_view`; an agent's personal views are its owner's.** *Why:* agents
    prepare check-ins; a token acts for its owner everywhere else too. *Cost if wrong:* an agent can fill its owner's 50
    personal views.
24. **`views.spec.ts` and the demo run on the access server (login on); `e2e/access-server.ts` writes a stage-1 board with
    two saved views, on its own canvas `legacy-views`, through the file backend before the server starts.** *Why:*
    personal views and scopes need accounts; AC 4 needs data from before PR 6 opened by the real start path, on a canvas
    no access test lists. *Cost if wrong:* the access server starts a little slower and carries one more board.
25. **The picker is mounted only while open and views never enter card node derivation.** *Why:* the frame budget at
    1,000 cards with 19 simulated users. *Cost if wrong:* none.

## Testing

- **Shared:** `src/shared/views.test.ts`: `viewErrors` (ids, names, caps, every target and scope kind, filter shapes);
  `view.add/update/remove` validation with the design's phrases, inverses undoing exactly, replay of resolved giving the
  same doc and skipping existence; scope mismatch refused; `viewAvailable` for a missing board, area, group and lane and
  a filter naming something gone (still available); `checkNewBoardWrite` (a non-empty `views`, inside a batch too;
  `views: []` passes); `legacyView` (ids, hashed ids, presets, null). `src/shared/permissions.test.ts`: every view scope's
  need, malformed scopes failing closed, the record still covering every canvas command type.
- **Storage:** the accounts contract (`putView`, `listViews`, `deleteView`, the 50 cap as one unit, the canvasId
  conflict, export and import carry views); `describeCanvasContract` (the saved-view migration: two boards' views become
  board-scope views with the migration actor and the boards' lists empty; a rerun writes nothing; a crash after some
  `view.add`s finishes on reopen without a second entry; the cap leaves the list and logs; Review Focus 5);
  `migrate.buntest.ts` (personal views copied; a rerun is `identical`; pre-PR-6 boards copied with their lists and
  migrated on the target's first open).
- **Server:** `src/server/views.test.ts` (the `my-views` routes: owner only, 404 for a stranger, a viewer may, caps, the
  target check, login off 404); `access.test.ts` (`view.*` per role over REST); `mcp.test.ts` (the three tools per role,
  personal views of the token owner only, unavailable views reported).
- **Client:** `src/client/canvas/views.test.ts` (`cameraFor` per target kind and screen size, sections and order,
  numbering, search); `ViewPicker.test.tsx` (keys, scope options per role, Include filters, inline delete, unavailable
  section); `usePersonalViews.test.ts` (REST under login, localStorage without); a render test that a view-only canvas
  change keeps the card nodes' identity.
- **e2e:** `e2e/views.spec.ts` on the access project, one test per acceptance criterion and the Review Focus tests of
  the plan, plus a login-off describe; `e2e/filters.spec.ts`'s saved-view test moves to the picker. The performance specs
  are unchanged and within budget.

## As built in PR 6

Where building decided something the sections above leave open or say differently (the first three change the design's
text; the plan and the roadmap agree):

- **The restore rule for `createdBy` (changes the model).** A `view.add` that carries `createdBy` is accepted only as an
  undo (`CanvasApplyOptions.undo`, which the canvas route sets from the client's undo flag) and only when the whole sent
  view equals a view this canvas's log removed under that id (scope included); the logged copy is what gets stored, so
  nothing the sender adds survives. Anything else carrying `createdBy` is refused, and a plain `view.add` is stamped by the
  server. Reason: `createdBy` is shown to readers, and the undo flag alone would have let any manager of a scope forge
  an attribution. Known limit: any manager of a removed view's scope can restore it exactly, not only the one who removed
  it; content and attribution come back unchanged.
- **Dotted ids are migration-only, through a flag (changes the id rule).** `newId()` never makes a dot, and a non-replay
  `view.add` whose id contains `.` is refused unless `CanvasApplyOptions.migration` is set, which only `migrateViews`
  sets. It keys on that flag, not on the `migration` actor, because the actor is spoofable without login and through
  self-agent tokens and MCP. This stops anyone squatting `<boardId>.<savedId>` before the migration reaches it.
- **A board-scope view whose board left the canvas needs `manageCanvas` (changes the need table; F4).** The board's
  `manageBoard` can't be asked once the board is off the canvas, so the need falls back to `manageCanvas` and a
  SUPERADMIN can remove the leftover. Over REST and MCP a non-SUPERADMIN sending such a command gets 403 "that needs a
  SUPERADMIN", not 404: the caller can read the canvas, so 404 would be the wrong answer.
- **`viewWorld(doc, boardIds, lanesOf)`** (F2) builds what availability and existence checks read, and carries the canvas
  id for its `not_found` messages.
- **The migration logs and keeps.** `migrateViews` runs in `BoardStore.open` and moves each board's saved views to shared
  board-scope views with the actor `migration`, then empties the board's list. A view refused for any reason (over the
  cap, an invalid target) is logged with its reason and the board keeps its list; the server always opens. A clash on the
  id counts as migrated only when the stored view equals `legacyView(board, saved)` (scope, target, filter, name); any
  other view under that id is logged as "taken by a different view" and the list is kept. So a migrated view an ADMIN
  later edited, on a board that kept its list, logs that line on every open: nothing is lost, and it is rare.
- **Personal views run through a per-owner in-process queue** (`personalViews`), because a PATCH racing a DELETE could
  resurrect the view. The server is one process, so a queue in memory is enough; several server processes on one store
  would race. In Postgres `putView` also takes a per-owner advisory lock so the count check and the write are one unit.
  POST ignores unknown keys, PATCH refuses them (as `view.add` and `view.update` do), and `cleanTarget`/`cleanFilter`
  are shared with the canvas commands.
- **Unknown top-level filter keys are dropped**, not refused, as `area.add` keeps known fields only; a sender's typo is
  silently ignored.
- **`V` is taken from card types; `v` is reserved** (call 17). No type in the repo used it; one that does loads as
  unavailable with a reason. `V` also respects the busy guard the other shortcuts have (no status pop-up or relation
  picker open) and does nothing during a check-in walk.
- **The picker opens centred at the top of the screen**, not under the Views button, because `V` opens it from anywhere.
  It is mounted only while open, keeps focus inside (a click on blank picker space too, so N and ⌘Z never reach the
  board), and Escape returns focus to the button when it was opened from there. `pickerSections` takes a fifth argument,
  the scope names, because search matches scope labels and section titles.
- **Include filters captures the focused board's whole filter**, an empty one too, so a jump restores it exactly (call 4).
  Under login, Share with offers only Just me until `/api/me` answers (it fails closed); the chosen scope and frame are
  kept by value, not by index, so a live role change can't save to a scope nobody picked.
- **`MCP`:** `save_view` requires only `scope`; with `view` it patches the given fields, without it `add` refuses a
  missing name or target. With login off, `list_views` lists shared views only and personal save/remove answer
  "personal views need login". Output keeps the stored field names (`createdBy`, `updatedAt`).
- **Personal views of a canvas the owner can no longer read** stay stored and aren't served; one written in the gap
  between the check and the write is one more unserved record.

Known limits (reviewed and deferred):

- Log entries from before the shape fix whose inverses hold junk keys can't be undone (unreleased branch data only).
- `migrate-storage` skips accounts when the export has no users, so personal views without a user row aren't copied
  (only reachable through direct storage use).
- A jump from far away may find the target culled, so a "not in view" check can pass by absence; the landing proves it.
- The picker's rows hold action buttons inside `role=option`, and unavailable rows lack their own ARIA text.
- The nearest-lane option of the save form is fixed when the picker opens. A second Enter during an in-flight rename
  resends the same update (harmless).
- `VIEW_MIN_ZOOM`/`VIEW_MAX_ZOOM` duplicate `CanvasView`'s private zoom limits (same values); `CanvasView.tsx` (about
  1,280 lines) and `ViewPicker.tsx` (about 590) keep growing.
- No board-deletion e2e (no flow deletes a board); a board that left the canvas is proven by `ViewPicker.test`, the
  shared `viewAvailable` tests and the REST and MCP tests.
- `e2e/views.spec.ts` runs on the access project; `bun run demo views` records the walkthrough.
- **PR 11 note.** A view gained an optional `level` (`{ kind: 'boards' }` or `{ kind: 'rollUp'; depth }`), on shared and
  personal views, validated by `viewShapeErrors`. Removing one is `view.update` with `level: null`, logged with
  `level: null` in the resolved patch (an empty patch would not replay), and login off the personal store deletes the
  key. A jump pins the level before the camera moves. See "As built in PR 11" in the aggregation design.
