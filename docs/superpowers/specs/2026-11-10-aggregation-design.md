# Aggregation: zoom-level roll-ups (PR 11, #20)

Status: designed on 2026-11-10 for PR 11 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 10
(`canvas/10-story-map`). It builds on the stage-4 design (`2026-11-05-canvas-of-boards-design.md`: one React Flow
canvas, loading every board of a canvas, the subscription region and its 64-board cap, the Far layer), the groups
design (`2026-11-06-groups-design.md`: `UserGroup`, `clusterOf`, `groupChain`, `groupTree`, `groupDescendants`), the
areas design (call 20: the "Not live" hint deferred to this PR), the roles design (`2026-11-07-roles-design.md`: VIEWER
is canvas-wide, no per-board override, no private board), the views design (`2026-11-07-views-design.md`: `View`,
`PersonalView`, `view.*`, the jump), the cross-board relations design (`CanvasLink`, active links, dangling ends), the
linked clones design (`Board.clones`, never in `Board.cards`) and the story map design (`Board.storyMap`, released
items are clones). Ticket: #20. Nobody was available for questions; every open point is decided under "Calls made by the
designer" with why and what it costs if wrong, and marked **(call N)** where it is used. Where #20's wording conflicts
with what PRs 2–10 built, the conflict is listed under "Where this design departs from #20's wording". The preflight's
rulings F1–F24 (`.superpowers/sdd/2026-11-10-pr11-aggregation/preflight.md`), all accepted by the controller (F4 with
the thresholds `[30, 18, 12]`), are folded into the sections below and marked (Fn) where they apply.

## Intent

A facilitator walks 15–20 stakeholders through a canvas of many boards. Zoomed in, they see cards; zoomed out, every
card is a coloured tile and nobody can read anything. PR 11 makes zooming out mean something: past a threshold below
Far, the boards of each department give way to one generated **roll-up** of that department, and further out the
departments give way to the roll-up of the organisation. The levels follow the user-group tree that a SUPERADMIN
already maintains (PR 4, PR 5), so a department head sees the department's state at a glance and an executive sees the
organisation's. A roll-up is a read-only tile: per child board or child group it shows the open business goals (value
cards), the status roll-up, the blocked and attention counts and the goals achieved. Its numbers are the boards'
numbers, live. A click on a row jumps to its source. A view can pin a level, so "Department check-in" opens on the
department roll-ups at any zoom.

Nothing is stored for a roll-up: it is worked out in the browser from the boards the browser already holds. The only
new stored data is the optional level a view pins.

## Where this design departs from #20's wording

#20 was written on 2026-11-05, before PRs 2–10. Where their as-built design says otherwise, this design follows them:

1. **"The same crossfade/hysteresis as semantic zoom":** semantic zoom has hysteresis (10 % on the on-screen card
   width, `lodFor`) but no crossfade; Far, Mid and Close switch at once. Roll-up levels use the same 10 % hysteresis and
   add a 200 ms fade of the roll-up tiles only **(call 7)**. Far, Mid and Close stay as they are.
2. **"A team's boards collapse into its department roll-up" places the roll-up where the boards are, but clusters are
   not places.** PR 4: "Ownership says nothing about where a board is: a cluster's boards can sit in different areas".
   A roll-up tile is drawn over the bounding box of the frames it replaces **(call 5)**; where two departments' boards
   interleave, their tiles overlap (Known limits). Keeping a department's boards in one area avoids it.
3. **"The department board" is not a board.** PR 7 built board types for stored boards with commands, a log and a
   queue. A roll-up has none of them: it is a derived tile, not a `Board` and not a board type **(call 1)**.
4. **`rollUp(group, boards)` (roadmap) takes more than the boards.** A blocked count follows active canvas links
   (PR 8) to cards on other boards, so the roll-up reads the canvas's groups and per-board summaries that include the
   link-blocked cards: `rollUp(groupId, input)` **(call 3)**.
5. **"Blocked" before side stack S1.** #19's blocking flags on statuses and relation types have not landed. Until they
   do, *blocked* means "not closed and waiting on an unclosed card through a `blocks` or `needs` relation or active
   link", and *attention* means "in a status whose role is `attention`". The default "Blocked" status has role
   `attention`, so a card in it counts as attention, not blocked, unless a relation also blocks it **(call 4)**.
6. **"Configured by a SUPERADMIN":** nothing new to configure. The tree is the canvas's groups and their parents, which
   only a SUPERADMIN may change (`group.update` needs `manageCanvas`, PR 5). Ownership is `board.setCluster` (ADMIN of
   both groups, PR 5).
7. **"Whether a group can opt out of a level" (#20's open question):** no opt-out in PR 11 **(call 9)**. A view that
   pins `boards` is the way to keep boards on screen at any zoom.
8. **"Roll-ups … live":** a board is live in the browser only while subscribed, and the socket takes at most 64 boards
   (PR 2 call 13). A roll-up row of a board that is not subscribed says "Not live" (the hint the areas design deferred
   to this PR, call 20 there) and shows the numbers it was last synced at **(call 12)**.

## The aggregation tree and its levels

- The **aggregation tree** is the canvas's group tree, derived from `groupTree(doc.groups)`'s rows **only** (F3): each
  group's depth is its row's depth (0 at the top); its **tree parent** is `parentId` only when that parent's depth is its
  own depth − 1, else none; its children are the inverse of the tree parent. A board belongs to the group
  `clusterOf(board)` and to every tree ancestor of it. Nothing in this PR walks `groupChain` or a raw `parentId` map:
  on a list with a cycle `groupTree` puts the cycle's groups (and those under them) at depth 0 without walking them,
  while `groupChain` and `parentId` still link them, and mixing the two would count a board in two tiles.
- The canvas's **height** `H` is the largest depth of a group that owns a board of the canvas. Story maps count as boards
  here (they are replaced with their cluster's other boards).
- A **cut** `c` (0 ≤ c < H) is an aggregation level: every group at depth `c` whose subtree owns a board is drawn as
  one roll-up **tile**, replacing every board whose owner is at depth ≥ `c` below it. A board whose owner is shallower
  than `c` stays drawn as a board. So with Organisation (depth 0) → Departments (1) → Teams (2) and the boards on the
  teams, `H = 2`: cut 1 shows a tile per department, cut 0 one tile for the organisation **(call 2)**.
- **Level** `k` (1 ≤ k ≤ H) is the k-th step out: cut `H − k`. Level 0 is "boards", no aggregation.
- **A canvas with `H = 0` has no levels:** every canvas with only the default group, or whose boards are all owned by
  top-level groups, behaves exactly as before PR 11 and derives nothing **(call 2, "constant cost")**.
- `tileOf(board, cut)` climbs tree parents from the board's owner to the ancestor at depth `cut`. A board owned by a
  group that isn't in `groups` has no group: it stands at every cut (and adds depth 0 to the height) (F3).
- A list with a parent cycle (which validation refuses on every write) still ends and counts each board once: the
  cycle's groups are top-level tree nodes with no tree parent among them, so each board has one tree path (Review Focus
  4).

## What a roll-up holds

### Figures

```ts
// src/shared/rollup.ts
export interface Figures {
  cards: number;          // the board's own cards (Board.cards); clones are never counted
  open: number;           // by status role (statusRole): open, attention, done, dropped
  attention: number;
  done: number;
  dropped: number;
  blocked: number;        // not closed and waiting on an unclosed card (call 4)
  goalsOpen: number;      // value cards with achieved === null
  goalsAchieved: number;  // value cards with achieved !== null
}
```

- **Per board** (`boardFigures(board, linkBlocked)`, whose `figures` these are): `cards = board.cards.length`; the four role counts by
  `statusRole(board, card.statusId)` (they sum to `cards`); `attention` is the attention-role count, the same number the
  check-in summary calls "still blocked"; `goalsOpen` and `goalsAchieved` over every lane's value cards; `blocked` is
  the number of cards X, not closed, such that a board relation `blocks` from an unclosed card to X, or `needs` from X
  to an unclosed card, exists, or X is in `linkBlocked` (the same rule over active canvas links, worked out by
  `linkBlocked(links, boardOf)`, where a dangling end or an end on a board the browser doesn't hold blocks nothing).
  Each card counts once however many relations block it. Relation type ids `blocks` and `needs` are the defaults of
  every board and `LINK_TYPES`; a board that deleted those types has no blocked cards.
- **Top goals:** each board row also lists its first open goals, at most `ROLLUP_TOP_GOALS = 2`, in lane order (lane
  order is business-value priority), each `{ laneId, valueCardId, title }`.
- **Per group:** the sum of the figures of every board in its subtree, story maps excepted.
- **Clones are never counted (call 10).** A linked clone (PR 9) is in `Board.clones`, never in `Board.cards`, so a card
  shown on three boards counts once, on its owner, in its owner's group. A card cloned into another department counts in
  its owner's department.
- **Story maps count their own stories, apart (call 10).** A story map's row shows `stories` (its own cards, not yet
  released) and `released` (its released items, which are clones of main board cards). Neither is added to the group's
  figures: the released cards are counted on the main board, and unreleased stories are a plan, not work in progress.
  So a released card is counted once, on its main board.
- **Boards the browser doesn't hold** (a board of the canvas whose document hasn't loaded or failed to load) are rows
  saying "Not loaded", with no figures, and the tile counts them in `missing`. Totals never guess.

### Rows and the tile

```ts
export type RollUpRow =
  | { kind: 'board'; boardId: Id; title: string; figures: Figures; topGoals: TopGoal[] }
  | { kind: 'storyMap'; boardId: Id; title: string; stories: number; released: number }
  | { kind: 'missing'; boardId: Id; title: string }
  | { kind: 'group'; groupId: Id; name: string; boards: number; figures: Figures };

export interface RollUp {
  groupId: Id;
  name: string;
  depth: number;
  boardIds: Id[];      // every board it replaces (its subtree's), story maps and missing ones included
  rows: RollUpRow[];   // the group's own boards (by title, numeric collation), then each child group with boards in
                       // its subtree (in groupTree order)
  totals: Figures;     // the sum of the board and group rows
  missing: number;
}
```

- A tile has a header (the group's name, its board count, `totals` as a status bar by role and the four counts) and
  one row per entry of `rows` **(call 6)**. A board row shows its title, its status bar, attention, blocked, "goals
  n open · m achieved" and its top open goals. A group row shows the child group's name, its board count and the same
  figures. At most `ROLLUP_MAX_ROWS = 12` rows are drawn; past that a last row "+ n more" jumps to the tile's group.
- The status bar has four segments by role, in a fixed palette (open slate, attention amber, done green, dropped grey),
  never the board's own status colours: status sets differ per board and a group sums several **(call 6)**.
- Filters don't apply to figures: a roll-up always counts whole boards, so its numbers equal the boards'. The cluster
  filter dims or hides whole tiles: a tile is dimmed when every board it replaces is dimmed, and hidden when every one is
  hidden.

## Where a roll-up is drawn (call 5)

- A tile's rectangle is the bounding box of the frames it replaces (their placed rects, `frames` in canvas coordinates),
  grown by `ROLLUP_PAD = 48`. It is drawn above areas and frames, below the toolbar and popovers.
- **Replaced by `2026-11-13-fitted-tiles-design.md`:** the 360 px panel, its clamping and its scrolling are gone; an area
  tile is a 4:3 box that replaces its area and its content fits that box. What follows is the original text.
- Its content is screen-constant: a 360 px wide panel with a 14 px font, anchored at the tile's top-left, like an area's
  title (`AREA_TITLE_MIN_PX`). The font size in flow units is `14 / zoom`, worked out from a zoom quantised to 5 %
  steps, so a zoom sweep re-renders a tile only when the step changes. The panel is clamped to the visible part of its
  tile (tile ∩ viewport, `panelPlacement`) with a maximum height, so a panel larger than its tile scrolls inside it
  (As built; Known limits).
- Tiles at one cut are drawn in `groupTree` order; a later tile overlapping an earlier one is drawn on top.

## Thresholds, hysteresis and crossfade (call 7)

- Roll-up levels are sub-levels of Far: the semantic level (`lodFor`) stays `far` at every roll-up level, so every Far
  rule (no card nodes, the Far layer, N doing nothing) holds there.
- By the on-screen card width `w = CARD_W × zoom` (as `lodFor`), level `k` begins below `ROLLUP_BELOW[k − 1]`:
  `[30, 18, 12]` px, zoom 0.15, 0.09 and 0.06 **(call 8, F4)**. Levels beyond `H` don't exist: a canvas with `H = 2`
  uses the first two thresholds.
- **Reachability (F4):** the canvas's minimum zoom is 0.05 (`MIN_ZOOM`, exported from `zoom.ts`) and `CARD_W` is 200, so the
  smallest on-screen card is 10 px. With the hysteresis below, the bands are: level 1 entered below 27 px (zoom 0.135),
  left at 33 px (0.165); level 2 entered below 16.2 px (0.081), left at 19.8 px (0.099); level 3 entered below
  10.8 px (0.054), left at 13.2 px (0.066). 10 px < 10.8 px, so zooming reaches all three levels, and each band's exit
  lies below the next band's entry (13.2 < 16.2, 19.8 < 27), so no zoom belongs to two bands. (The first draft's 10.8 px
  third threshold needed 9.72 px to enter: unreachable.) Deeper levels are reached only by a pin.
- **Hysteresis:** entering level `k` from a finer one needs `w < ROLLUP_BELOW[k − 1] × 0.9`; leaving it for a finer one
  needs `w ≥ ROLLUP_BELOW[k − 1] × 1.1`, the same 10 % as `lodFor` (`levelFor(zoom, prev, levels)`). A large zoom step
  (a ⌘-wheel step of `deltaY` 100 changes the zoom by about 15 %) may cross a level at once, as `lodFor` does.
- **Crossfade:** a tile that appears fades in over `ROLLUP_FADE_MS = 200` while the boards it replaces stay drawn under
  it; when the fade ends they are dropped from the Far layer and their frames are hidden. Going back, the boards are
  drawn again at once and the tile fades out over them. With reduced motion (`prefersReducedMotion()`) both are
  instant. The fade is CSS opacity on the tile nodes only, so nothing else renders during it.

## Pinning a level (call 11)

- `type ViewLevel = { kind: 'boards' } | { kind: 'rollUp'; depth: number }` (depth: the cut, an integer
  `0 … MAX_GROUPS − 1`). `View.level?` and `PersonalView.level?` are optional and stored only when set, so every view
  stored before PR 11 opens unchanged.
- **A pin overrides the zoom.** While a level is pinned the canvas shows it at every zoom: `boards` shows boards even
  zoomed far out; `rollUp` at depth `d` shows the tiles of cut `d`, Close included. A board whose tile is shown renders
  no card node, frame or Far tile. A pinned depth the tree doesn't have (`d ≥ H`) shows boards; the chip says so.
- **The pin is per viewer and per tab**, held in memory: a reload follows the zoom again. It is never written.
- **The level chip** (`rollup-level`, bottom left beside the zoom controls) shows on any canvas with levels: the current
  level's label ("Boards", or the names of the tiles' groups at that cut in `groupTree` order (siblings by name), two at
  most then "+n", e.g. "Platform, Product": F16) and a Pin button (`rollup-pin`); while pinned it reads "Pinned: <label>" with an unpin × (`rollup-unpin`).
  Both are single clicks: no dialog.
- **Views:** a jump to a view with a level pins it before the camera moves (`planJump` gains a `level` step); a jump to
  a view without one leaves the pin as it is, as a view without a filter leaves the filters (views call 4), except that
  a jump whose target is a board or lane that the pinned level would replace lifts the pin, so a jump never lands under
  a tile (as views call 20 turns Hide into Dim). The picker's save form gains "Pin level: <label>", on by default while a
  pin is active, else off; "Update to current" re-captures the level only for a view that has one. Rows of views that
  pin a level say so ("· pins Platform, Product", in `groupTree` order: siblings by name). **The level
  captured is the level shown** (F22): the pin when one is set, else the zoom's (`{ kind: 'boards' }` at level 0, else
  `{ kind: 'rollUp', depth: cut }`). The picker offers no way to remove a shared view's level in PR 11: that is
  `view.update` with `level: null` over REST or MCP (Known limits).
- **Board and lane jumps are clamped (F5):** on a canvas with levels, a jump to a view whose target is a board or a lane
  (fitted or with a zoom preset), and Fit lane (⇧L), land at a zoom no lower than `ROLLUP_EXIT_ZOOM` (0.2), centred on
  the target, so a view always shows its target; `planJump` passes this as a `minZoom` argument to `cameraFor`'s fit,
  which stays pure. Viewport and area targets and Fit canvas are unchanged (they may show tiles: that is the overview).
  Without levels nothing changes.
- `view.add` takes `level`; `view.update`'s patch takes `level` (a `ViewLevel`, or `null` to remove it) **(F9)**:
  - a removal is logged with `level: null` in its resolved patch (never `patch: {}`, which replay and a peer's
    `applyCanvasCommand` would refuse), and the inverse of setting a first level carries `level: null`; the resolved
    patch and inverse are built from the patch's keys, not from `structuredClone(view[key])`, which drops an absent key;
  - `view.add` builds `level` into its candidate view (only when given) before `finish` and `restorableView`, so the
    undo of removing a view with a level brings it back whole;
  - `sharedViewErrors` checks `level` when present, so `viewErrors` refuses a malformed stored one, and
    `parsePersonalView` (src/shared/accounts.ts:192) passes `level` to `viewShapeErrors` too, so a personal view read
    back from storage is checked (F10); login off, `usePersonalViews` deletes the key on a `null` patch instead of
    storing `null` (F10). Who may save, update or remove a view is unchanged (its scope).
- MCP `save_view` takes `level: "boards" | <depth> | null`; `list_views` shows each view's `level`.

## Clicking: jumping to the source (call 13)

- A **board row** (and its title) jumps to its board: the camera fits the board, at a zoom no lower than the Far preset
  (0.2), so the board is drawn, and a pinned roll-up level is lifted. Focus moves to the board.
- A **top goal** jumps to its lane (the views' lane target), lifting a pinned roll-up level.
- A **group row**, the **header** and "+ n more" at level `k` land **inside level `k − 1`'s band** (F1). Unpinned, the
  camera centres the bounding box of the group's boards (the child group's for a row, the tile's own group for the
  header and "+ n more") at its fit zoom clamped into `[exitZoom(k), enterZoom(k − 1))`, with a 1 % margin inside each
  end so the landing never sits on a threshold. `exitZoom(k) = ROLLUP_BELOW[k − 1] × 1.1 / CARD_W` (the zoom that leaves
  level `k`); `enterZoom(j) = ROLLUP_BELOW[j − 1] × 0.9 / CARD_W` for `j ≥ 1` (the zoom that enters level `j`); when
  `k − 1 = 0` there is no upper bound. So at level 2 a click on Product's row lands in `[0.099 × 1.01, 0.135 × 0.99)`,
  at level 1, with Product's tile in view, even when Product's four small boards would fit at 0.3 (which is boards);
  a group too large to fit lands at no lower than `exitZoom(k)` and is centred. Pinned, the pin moves one depth down
  (`d + 1`, or `boards` past `H − 1`) and the camera fits the group unclamped.
- Rows are buttons (Enter and Space work; the tile is not focusable as a whole). A click with ⌥, ⌃, ⇧ or ⌘ held does
  nothing on a tile: it never jumps and never writes.
- **Fit board** (0) on a canvas with levels lands at a zoom no lower than 0.2 too, so it never lands on a roll-up level;
  on a canvas without levels it is unchanged. Fit canvas is unchanged: zoomed out that far, it may well show tiles,
  which is the overview.

## Computed in the browser (call 1)

Roll-ups are generated on the client, from the board documents and the canvas doc it already holds.

- **Why the client:** since PR 2 opening a canvas loads every board document of it and the canvas doc, and the boards
  in view stay live over the canvas socket. A server roll-up would add an endpoint, a cache invalidated by every board
  write, a second live stream of roll-up deltas and a second copy of the counting rules, and buy no access benefit (see
  below). The shared, pure `rollUp` keeps the rules in one place, so a server or MCP roll-up can call it later.
- **The server stays the only writer and nothing is written:** a roll-up has no command, no log entry and no storage.
  The only writes PR 11 adds are a view's `level`, through `view.add`/`view.update` (logged in the canvas log with
  their actor) or a personal view (accounts storage, as before).

### Access: no roll-up shows a board its viewer can't read

- **VIEWER is the canvas-wide baseline** (PR 5): being on a canvas's access list, or a member of any group of it, lets
  you read the whole canvas and every board on it; there is no per-board override and no private board. Groups belong
  to one canvas and nothing is linked or shared across canvases. So every board a roll-up of canvas C counts is a board
  of C, and anyone who sees C's roll-ups may read every one of those boards.
- **The client only counts what the server sent it:** `rollUp` is a pure function of the board documents the browser
  holds, each served under `read` on its canvas (REST and the socket's subscribe both ask the guard). A board the
  browser doesn't hold is a "Not loaded" row with a title from the canvas's board list (which itself lists only
  readable boards) and no figures.
- **Losing access** ends it as before: the socket closes with 4403 and the client drops the canvas, tiles included
  (Review Focus 2).
- **Read-only for every role:** VIEWER, EDITOR, ADMIN and SUPERADMIN see the same tiles with the same numbers and
  nothing on a tile writes. There is nothing role-dependent to hide.
- **Cost if this changes:** if a later PR adds private boards or per-board read rules, a roll-up must not sum a board
  its viewer can't read; the roll-up then moves to the server, behind the guard, through the same `rollUp`.

## Live (call 12)

- A tile's figures follow its boards' documents: every board change applied in the browser gives a new `Board`, whose
  figures are worked out again; the rest keep theirs. Group changes (`group.add`, `group.update` of a parent,
  `group.remove`) are canvas changes and reach every client on the canvas socket, re-shaping the tree and the tiles at
  once. An owner change (`board.setCluster`) is a board command: it reaches a client only for a subscribed board
  (hub.ts:384), so a not-live board's row stays in its old tile until it is subscribed again (F13, Known limits).
- **Subscriptions:** at a roll-up level the client keeps every board of each tile that meets the subscription region
  subscribed, not only the frames meeting the region, through `boardsInView`'s `ownersOf` hook. Tile mates therefore
  share the owners tier with the clone owners, sorted with them nearest the view's centre first, after the open cards'
  and the region's boards; the 64-board cap and its priority stay as PR 2 built them (F13). `updateRegion` runs again
  when the shown cut or the tiles change without a camera move (a pin click), as it does for `clonedOnMap`.
- **"Not live" (F2):** `liveOf` can't tell (it answers a handle for every board while the socket lives:
  CanvasView.tsx:903, useCanvas.ts:179). `CanvasState` gains `subscribed: ReadonlySet<Id>`: the
  `SubscriptionTracker`'s current set (lingering boards included; the tracker gains a change callback) minus the boards
  the server refused (`CanvasClient.notLive`), a new set only when it changes. A board row whose board is not in it
  shows `Not live` and its last synced numbers; the tile header says "n boards not live".

## Meeting gestures and the check-in walk

- Roll-up levels are Far: N does nothing there (no board under the pointer: replaced boards don't count as under it);
  ⌥-click and ⌃-click have no card to act on and do nothing on a tile; ⌘Z and ⇧⌘Z work as on the canvas. No dialog
  anywhere in a roll-up flow (call 13).
- **A check-in walk switches aggregation off on the walking client** (level 0, pin ignored while it lasts): the walk
  owns the camera and the board it stands on must be drawn **(call 14)**.

## Performance (call 15)

The derived-view rules of PRs 8–10 apply:

- **Constant cost on canvases without levels:** `aggregationTree` is worked out from the groups key (ids, names,
  parents: PR 4's `groupsKey`) and the owners key (board id → cluster), both strings; with `H = 0` no board figures are
  worked out, no tile node is made and the node list is the same array as before.
- **Lazy (F14):** board figures, `linkBlocked` and tiles are worked out only while a cut is shown or a tile is fading,
  not whenever `H > 0`: at Close on a canvas with levels (unpinned) nothing is derived.
- **Value identity (F14):** a board's figures are cached on its `Board` object (a `WeakMap`), reused while its
  link-blocked set is the same by value; `linkBlocked` looks cards up through a per-`Board` index cached in a `WeakMap`,
  never `cards.find` per link. Tiles keep their identity through a ref map by group id, each new tile compared with the
  previous one by `sameValue` (as `cloneViews` reuses its previous result), with tile rects compared by value since
  `frames` is a new map on every scope change (CanvasView.tsx:484). So a change on one board re-renders only the tile
  that holds it, and a canvas change that only edits a view or an area changes no tile.
- **A replaced board is a hidden board (F6):** once its tile's fade has ended, a replaced board is treated as a board
  the cluster filter hides, everywhere the canvas reads `hiddenBoards` (CanvasView.tsx:515): its frame and card nodes
  stay in the node list with `hidden: true` (cached per node, as `lookFrame` and `decorated` do, so their identity and
  measurements survive and no relation edge names a missing node), its relation edges and link lines are dropped at
  every zoom (a pin at Mid or Close included), `boardAt` ignores it, and it is left out of `farBoards`. One set,
  `replacedNow`, is merged into the hidden set. Two exceptions: Fit canvas still fits it, and the cluster filter's own
  notices never mention it.
- **Culling:** tiles are plain React Flow nodes (`rollup:<groupId>`) with their rect as width and height, culled by
  `onlyRenderVisibleElements` like frames.
- **Tiles never stop the canvas moving (F19):** a tile covers most of the view at its level, so its node carries no
  `nopan`, `nodrag` or `nowheel` class: drag, scroll and ⌘-wheel over it pan and zoom the canvas; only the row buttons
  take clicks.
- **Memoised Far drawing (F7):** the Far layer gets the boards left standing. Today it keeps only the boards passed in
  the current render (`cache.current = next`, FarLayer.tsx:208), which would re-derive every returning board when a
  level is left. It now carries entries over and prunes only ids not in a new `keep` prop (the canvas's board ids), so
  a board dropped for a level and passed again, unchanged, is not re-derived.
- **What a level change renders:** the tile nodes, the `hidden` flags of the replaced boards' frames and card nodes, and
  the Far layer's board list.
- **Budget:** p95 frame time under 50 ms on a canvas of 20 boards (`perfa`: 19 of 250 cards and one of 1,000) zoomed
  out through Far into the roll-up levels, panned at each, with an agent changing cards (the 1,000-card board among
  them), and with `boards` pinned so all 20 are drawn at Far.

## Storage and migration

No new storage. A view's `level` rides in the canvas doc's `views` (every backend stores the doc whole) and in a
personal view's JSON state (`personal_views.state` on SQLite and Postgres, the account file on files), so
`migrate-storage` copies it with no change. Data from before PR 11 opens unchanged and nothing is written at open.

## Non-goals

- Roll-ups on the server or over MCP (`get_rollup`), roll-up history or trends, burn-down (W2).
- A group opting out of a level; team-level tiles (a cut at `H`); roll-ups across canvases.
- Roll-ups of a filtered board; per-status colours in a group's bar; editing anything from a tile.
- The "Not live" hint on frames (still deferred: only roll-up rows get it here).
- Blocked chains (#19, side stack S1); once S1 lands, `blocked` is worked out from its `blockedImpact`.

## Known limits

- **Interleaved clusters overlap.** A tile covers the bounding box of its boards' frames; when two departments' boards
  are mixed on the canvas their tiles overlap, the later one (tree order) on top, and a board left standing (owned
  higher up) can sit under a tile. One area per department avoids it.
- **Replaced (fitted tiles): there is no panel, so a small tile no longer scrolls; its layout steps down to fit.**
  **A panel is clamped to the visible part of its tile** (a department of one small board, far out): a small tile
  shows only its first rows, and the rest scroll inside the panel (As built).
- **Three levels by zoom (F4).** The thresholds 30, 18 and 12 px are all reachable at the minimum zoom of 0.05 (see
  "Reachability"); a deeper tree's upper levels need a pinned view.
- **Owner changes reach only subscribed boards (F13):** a `board.setCluster` on a board that isn't subscribed leaves its
  row in the old tile on other clients until it is subscribed again.
- **The picker can't remove a shared view's level (F22):** `view.update` with `level: null` over REST or MCP does.
- **Past 64 boards in view some rows are not live**, marked as such, until the view moves closer to them.
- **Blocked is by relation only until S1** (call 4): a card in the "Blocked" status counts as attention.
- **Pointers over a replaced board** are still drawn (over its tile).

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 5 (a tile covers the bounding box of its boards' frames),
call 2 (levels are cuts by depth from the top, offered only below the deepest owning group, and a canvas with `H = 0`
has none), call 4 (blocked by relation, attention by status role, until S1), call 10 (story maps add nothing to a
group's figures), call 11 (a pin overrides the zoom at every zoom and lives only in the tab), call 8 (the thresholds and
three levels by zoom).

1. **Roll-ups are worked out in the browser, by the pure shared `rollUp`, and never stored.** *Why:* the client already
   holds every board of the canvas, live in view; VIEWER is canvas-wide, so a client roll-up can't show more than its
   viewer may read; a server roll-up would add an endpoint, a cache and a live stream for nothing. *Cost if wrong:* the
   day boards become private, the roll-up moves behind the guard on the server, through the same function.
2. **Levels are cuts by depth from the top; the canvas's height `H` is the deepest group that owns a board; cuts
   `0 … H − 1` exist and level `k` is cut `H − k`; with `H = 0` there are none.** *Why:* #20's "team boards collapse
   into the department board, department boards into the organisation board" is exactly cuts `H − 1`, `H − 2`, …; depth
   from the top is stable when a team is added below; and a flat canvas (every existing canvas) keeps its behaviour
   and cost. *Cost if wrong:* uneven trees put a shallow team's boards in a tile of its own at a cut that equals its
   depth; another rule (counting from the leaves) changes `cutsFor` only.
3. **`rollUp(groupId, input)` reads per-board summaries, not boards:** `RollUpInput = { groups; boards: RollUpBoard[] }`
   with `RollUpBoard = { id; title; clusterId; summary: BoardFigures | null }` and `BoardFigures` the figures, top goals
   and story map counts of one board. *Why:* summaries are cached per board, so a tile is a sum of a few numbers per
   board and a change re-sums one tile; the link-blocked cards need the canvas links. *Cost if wrong:* none known.
4. **Blocked = not closed and waiting on an unclosed card through `blocks` (as its target) or `needs` (as its source),
   on its board or over an active link; attention = an attention-role status.** *Why:* that is the dependency meaning of
   blocked that S1 will generalise (its defaults: `blocks` with the target depending, `needs` with the source
   depending), and attention is what the check-in already sorts first; counting the "Blocked" status as blocked would
   tie a number to a status name. *Cost if wrong:* `boardFigures` changes in one place, and S1 replaces it anyway.
5. **A tile covers the bounding box of the frames it replaces, grown by 48 px, with a screen-constant panel at its
   top-left.** *Why:* zooming out keeps everything where it was, which is the point of semantic zoom; a generated layout
   of tiles would lose the canvas's geography, and drawing a tile per frame would repeat it. *Cost if wrong:* interleaved
   clusters overlap (Known limits); an alternative placement changes `tileRect` only.
6. **A tile shows its group's totals and one row per own board and per child group; the bar is by role in a fixed
   palette; board rows list two top open goals; at most 12 rows.** *Why:* #20's proposed contents, readable at a glance
   in a meeting; roles are what every board shares. *Cost if wrong:* layout constants.
7. **Same 10 % hysteresis as `lodFor`, plus a 200 ms fade of the tiles only.** *Why:* #20 asks for both and Far/Mid/
   Close have no fade to share; fading only the tile (opaque, over boards that stay drawn until it is done) costs one
   CSS transition and no extra layer. *Cost if wrong:* a constant.
8. **Thresholds at an on-screen card width of 30, 18 and 12 px (zoom 0.15, 0.09, 0.06); the minimum zoom stays 0.05
   (F4).** *Why:* the first sits clearly inside Far (which starts at 60 px) so Far's tiles stay readable as colour first;
   the second is 0.6 of the first and the third 0.67 of the second, so that the minimum zoom reaches it: level 3 is
   entered below 12 × 0.9 = 10.8 px and the smallest card is 0.05 × 200 = 10 px (the first draft's 10.8 px needed
   9.72 px: unreachable); every band's exit stays below the next band's entry (13.2 < 16.2, 19.8 < 27). Lowering the
   minimum zoom would change Fit canvas and every far-zoom spec. *Cost if wrong:* constants; a deeper tree's upper levels
   need a pin.
9. **No opt-out per group.** *Why:* #20 leaves it open and no one asked for it; a pinned `boards` view covers "I want
   the boards here". *Cost if wrong:* a group flag and one condition in `cutsFor`.
10. **Count only `Board.cards`; story maps count their stories and released items apart, outside every total.** *Why:* a
    clone is never in `Board.cards`, so a card on three boards counts once, on its owner; a released card is a clone on
    the story map and a card on the main board, so it counts once there; unreleased stories are a plan, and counting
    them as open would make every department with a backlog look behind. *Cost if wrong:* adding the stories to totals
    is one line in `rollUp`.
11. **A pin overrides the zoom at every zoom, is held per tab in memory, and a view may carry one (`View.level`).** *Why:*
    "Department check-in" must open on department tiles whatever the screen; a pin that survived reloads would surprise
    the next session; the view is where a facilitator stores it. *Cost if wrong:* a localStorage key.
12. **Live through the existing subscriptions, with tile mates kept subscribed; rows past the 64-board cap say "Not
    live".** *Why:* no new live path; the cap is the server's (PR 2 call 13). *Cost if wrong:* stale numbers on a
    canvas of more than 64 boards in view, marked as such.
13. **A board row or a goal jumps to its source at a zoom of at least 0.2 and lifts a roll-up pin; a group row, the
    header and "+ n more" land inside the next finer level's band, clamped both ways (F1); Fit board, Fit lane and view
    jumps to a board or lane never land on a roll-up level (F5); modified clicks do nothing.** *Why:* #20 "clicking an
    item zooms into the source board": a fit of a large board alone can be below the first threshold and would land on
    the tile again; and "one level in" must be exactly one level: with only a lower bound, a small department fits at
    a zoom above every threshold and the click skips its level and lands on boards; with only an upper bound, a large
    one stays on the level it came from. *Cost if wrong:* the clamp constants.
14. **No aggregation on a client during its check-in walk.** *Why:* the walk owns the camera and stands on a board that
    must be drawn (views call 19, groups call 24). *Cost if wrong:* none known.
15. **The performance spec uses its own canvas `perfa` of 20 boards: 19 of 250 cards seeded by one process
    (`seed-demo.ts --board perfa --boards 19 --cards 250`) and `perfa-20` of 1,000 cards (one more seed line), 5,750
    cards in all, with a three-level tree (F8).** *Why:* 20 frames is what aggregation is for, and the Far layer is
    measured with all 20 pinned; CLAUDE.md's 1,000-card rule is per board, and a board's figures are worked out again on
    every change of it, so the writer loop changes `perfa-20` (a department-owned board) among its six; 20 × 1,000 cards
    would add 20,000 cards to a web-server start that already seeds ten 1,000-card boards against a 180 s timeout, while
    one more costs one seed. *Cost if wrong:* `--cards 1000` on the 19 and a measured start.

## Testing

- **Shared:** `src/shared/rollup.test.ts`: figures per board (roles, blocked by relation and by link, goals, clones and
  story maps), the tree (height, cuts, depth of a board's tile), `rollUp` (rows, totals, missing, story maps apart),
  deep (200 levels), wide (200 children) and cyclic trees, and a seeded property test that at every cut every board is
  counted at most once and the tiles plus the standing boards sum to the canvas, with cycles and unknown owners in 10 %
  of its draws and `rollUp(g).boardIds` equal to the tile's membership (F3); relation cycles in the blocked count (F21);
  `src/shared/views.test.ts`: `level` shape, add, update, remove and their inverses, a removal logged as `level: null`
  and replayed, the undo of a removed view with a level, a malformed stored level refused (F9).
- **Server and storage:** `src/server/views.test.ts` (personal views with a level), the accounts contract (a level
  survives on every backend), `migrate.buntest.ts` (copied), `mcp.views` tests.
- **Client:** pure tests of `levelFor` (thresholds, hysteresis, level 3 reachable: F4), tile geometry, tile mates, jump
  targets clamped both ways (F1) and the pin; `subscribed` in `subscriptions.test.ts` and `useCanvas.test.ts` (F2);
  render tests of the tile (figures, rows, Not live from `subscribed`, read-only, no pan-blocking classes), its identity,
  the constant cost and replaced boards kept hidden (F6); the Far layer keeping a returning board's drawing (F7).
- **e2e:** `e2e/aggregation.spec.ts` in the access project, one test per #20 acceptance criterion, roles, pins and
  counting; `e2e/performance-aggregation.spec.ts`; `bun run demo aggregation`.

## As built in PR 11

> **Changed in phase 3b (UR3b, R2, T7-a).** Groups were removed, so roll-ups are cut by **area** and have one level until
> phase 6 adds board tiles: the boards of each area give way to one area tile at a card width of 30 px (the 18 and 12 px
> thresholds and the group tree are gone), boards outside every area stay frames, and a canvas with no board in an area
> has no level. Any stored `{ kind: 'rollUp', depth }` reads as the area level and saving writes `depth: 1` (MCP
> `save_view` normalises any valid number). The rulings below about three thresholds and group levels describe the
> original build.
>
> **Changed in phase 6 (UR6).** Board tiles came back as the first level (below 30 px) and the area tile moved to 18 px;
> see the user-review design's "As built in UR6" (`2026-11-10-user-review-design.md`, under 2.5).

Where building decided something the sections above leave open or say differently. The 15 calls stand; the rulings
below qualify or complete them. F-numbers are the preflight's findings, I- and M-numbers those of the task reviews
(`.superpowers/sdd/2026-11-10-pr11-aggregation/`).

### Rulings that changed a call or a rule

- **Thresholds `[30, 18, 12]` px (F4, call 8).** The first draft's third level began below 10.8 px, which needs a zoom
  of 0.054 from a hysteresis band that starts at 0.9 × the threshold, i.e. a card narrower than 9.72 px; the smallest
  card at `MIN_ZOOM` (0.05, now exported from `zoom.ts` and imported by the tests, so they can't drift from it: Task 4
  I1) is 200 × 0.05 = 10 px. With 30, 18 and 12 px: level 3 is entered below 10.8 px and left at 13.2 px, level 2 is
  entered below 16.2 px and left at 19.8 px, level 1 below 27 px and at 33 px, so all three are reachable and no zoom
  belongs to two bands. A deeper tree's upper levels need a pin.
- **Row jumps are clamped on both sides (F1).** A group row's jump neither skips a level on the way in nor lands
  at a zoom that shows a tile again: `rowTarget` returns the camera for a board or goal (never below `ROLLUP_EXIT_ZOOM`,
  0.2) and for a group or tile a fit clamped into the band of its own level; a pinned group row steps the pin one level
  in (`pinOneIn`) instead of reading `rowTarget`. `planJump` adds no level step on a canvas with `H = 0` (Task 6 M2). A
  target that can't be framed gives the canvas notice "Nothing to show…" and does not move.
- **Tree-only derivation (F3).** Every figure, tile and `boardsUnder` walks `groupTree`'s rows only; nothing reads
  `groupChain` or a raw `parentId`, so a parent cycle counts each board once.
- **One card index, one board-to-group map.** `src/shared/cardIndex.ts` is the shared card index (keyed by `board.cards`,
  used by `rollup.ts` and the client's `links.ts`); `boardsUnder` is built once per render input and handed to `rollUp` as
  `RollUpInput.under` (Task 1 I1 and M1).
- **"Not live" comes from `CanvasState.subscribed` (F2).** The subscription tracker reports changes through
  `onChange`; `CanvasState.subscribed` is the tracker's set minus refused boards and is a new set only when its content
  changes, as `CanvasState.known` (id, title, cluster) is the same array while equal. This is the areas design's call
  20: the hint is built for roll-up rows and stays deferred on frames.
- **A replaced board is hidden like a cluster-hidden one (F6),** Fit canvas excepted: frames, card nodes, relation
  edges, link lines, `boardAt` and `farBoards` read the filter looks plus the replaced set, while the cluster-filter-only
  set still feeds the notices, the focus hand-off, Fit canvas and the jump.
- **The Far layer's `keep` (F7).** `deriveDrawn` carries a board's drawing over while the board stays in the `keep`
  set (all the canvas's board ids) and prunes the rest, so a board that returns from under a tile is not redrawn.
- **The zoom-level selector is capped at the tree's levels,** so on a canvas with `H = 0` a zoom change across a
  threshold never re-renders the canvas.
- **Leaving tiles are set during the cut render (eff3908).** `useRollUps` first rendered one commit without tiles
  and set the fading copies from a layout effect, so every tile unmounted and mounted again at each exit. The leaving
  tiles are now set while the cut change renders, and five crossings of the first threshold cost 5 tile mounts, not 10.
  `performance-aggregation.spec.ts` counts them.
- **The panel is placed in the visible part of its tile on all four sides.** When a tile is larger than the pane the
  panel would sit off-screen; `panelPlacement` puts it at the visible corner of the tile ∩ viewport (store-driven, no
  render on a pan), with a maximum height and a 3 px `--ink` outline so it stays visible on any tint. Its right/bottom
  and narrow-tile cases and the `KEEP_TOP` margin are unit tested (Task 7 I2).
- **Only a tile larger than the pane moves its panel, and a panel never leaves its tile (fixed 2026-11-13).** Following
  the visible part applied to every tile, so a small tile touching a pane inset had its panel narrowed or shifted on
  every pan, and `MIN_WIDTH`, `MIN_HEIGHT` and `KEEP_TOP` let a panel hang past a small tile; the panel was also placed
  against the tile's outer rect although it sits inside the 3 px border, so it spilled by the border width. Now a tile
  that fits in the pane (inside its insets) keeps the panel at its corner, filling it; a tile larger than the pane on
  either axis follows the view on both, as before; the minimum sizes give way to the tile; and the node places the
  panel in the rect inside the border. Unit tested in `panel.test.ts` (a sweep over tiles, zooms and views keeps every panel inside its tile).
- **A view's level removal is logged as `level: null`** (F9), as designed; the inverse of setting a first level carries
  `level: null`. `usePersonalViews` deletes the key when login is off.
- **`startPin` is a test seam.** The chip's Pin button and the view jump use the pin setter; `startPin` stays exported,
  documented as the way the tests pin without the chip.
- **A view never pins a level that hides its own target (final review I1).** `planJump` drops the level step when a
  tile of the view's level would replace the board of its board or lane target (`JumpState.replacedAt`, worked out
  with `tileOf` by `useRollUps`); the pin then follows the rule for views without a level, so a pinned tile over the
  target is lifted. This holds for views stored before and for views saved over MCP. The save form unchecks and
  disables "Pin level" ("it hides this board") for a board or lane frame whose board the shown level replaces.
- **Fit board (0) and Fit lane (⇧L) lift a pin over the board they fit (final review M1),** through `pinAfterJump`,
  as board-row and view jumps do; during a check-in walk they leave the pin alone.
- **A subscription change renders nothing while no tile reads it (final review I2).** The tracker's `onChange` calls
  `onUpdate` only while `CanvasState.watchSubscribed(true)` is set; the canvas sets it while a cut is shown or a tile
  is fading, from a layout effect. Turning it on renders once with the set as it is, before the first tiles are
  painted, so "Not live" is current from the first tile, and a
  subscription that runs out while a level is shown updates the rows at once. `ownersKey` is memoised on the boards,
  reduced motion is read once per cut change, and the tile mates' map is keyed on `replaced` (by value), so a tile's
  numbers changing leaves the subscription owners alone (final review M5, M6).
- **The `config.update` flat inverse is unaffected** by the level changes (PR 10's flat batch inverse is untouched).
- **Names and rows.** The chip and the picker's "· pins …" label list the tile groups in `groupTree` order, two at
  most then "+n" (F16); a group row reads "A, B +2"; story maps and missing boards are rows of their own kind (a story
  map is not added to the totals).
- **Frame budget.** `e2e/performance-aggregation.spec.ts` (20 boards, 5,750 cards, 19 boards of 250 and `perfa-20` of
  1,000) measured the sweep's worst p95 at 33.3 ms in development (a 150 ms worst frame, the known Far to Mid mount)
  and 16.8 ms elsewhere, with production 16.7–16.8 ms. Two 67 ms frames are the roll-up mounts at the first crossing
  into a level; they hold the sweep's p95 at 33.3 ms. The budget was never raised. The web-server start grew
  (seeding two more boards: 6.9 s to 11.3 s on files, 6.3 s to 9.7 s on SQLite), well inside the 180 s timeout.

### Known limits found while building

The limits above stand: overlapping tiles for interleaved departments, F13's owner changes, F22's picker, the Blocked
status as attention, and the 64-board "Not live" rows. Building found, or sharpened, these:

- **Owner changes reach only subscribed boards (F13).** A `board.setCluster` is read from the boards the browser holds
  live. Building confirmed there is no cheap way around it: a roll-up never subscribes a board just to learn its
  owner, which would put 20+ boards on the 64 cap at Far. A moved board's row stays in its old tile on other clients
  until that board is subscribed again (a zoom in, or a reload).
- **The picker can't remove a level (F22).** Building kept the rule that a view captures the level shown. A shared
  view's level is removed with `view.update { level: null }` over REST or MCP (`save_view level: null`); an editor who
  wants no level re-saves nothing in the picker.
- **Bounding-box tiles overlap for interleaved departments;** the later tile (tree order) lies on top.
- **Area titles show through at level 2.** The areas' own titles are not hidden by a tile.
- **Replaced (fitted tiles): no panel, no scrolling, no clamping.** **The panel isn't wheel-scrollable** (the wheel pans the canvas, F19), and **it is clamped to its tile,** so a small
  tile shows only its first rows; the last row "+ n more" and the scroll bar / keyboard are the way to the rest.
- **"Blocked" is the interim definition until S1** (call 4): unclosed cards waiting on unclosed cards by relation, and
  the Blocked status counts as attention.
- **Arrivals and roll-ups appear in no check-in summary.**
- **Browser coverage of the cluster filter over tiles and of refused subscriptions is unit-only** (`rollupCanvas.test.tsx`,
  `subscriptions.test.ts`).
- **A tile returning mid-fade restarts at opacity 0** (cosmetic: its DOM is reused).
- **Strict tile culling isn't shown on the perf canvas,** where four tiles all fit the pane; `aggregation.spec.ts`
  proves culling (F18).
