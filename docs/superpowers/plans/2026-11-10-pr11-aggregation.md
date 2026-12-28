# PR 11: Aggregation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zoom-level roll-ups along the organisation structure (#20). Past a threshold below Far, the boards of each
group at the deepest roll-up cut give way to one generated, read-only roll-up tile of that group (a department), and
further out to the roll-up of the level above (the organisation). A tile shows per own board and per child group the open
business goals, a status roll-up by role, the blocked and attention counts and the goals achieved; its numbers equal the
source boards' and follow them live; a click on a row jumps to the source. Levels switch with the same 10 % hysteresis
as semantic zoom and a 200 ms fade; a view can pin a level (#20's three acceptance criteria).

**Architecture:** Pure counting in `src/shared/rollup.ts`: per-board figures (`boardFigures`, `linkBlocked`), the
aggregation tree derived from `groupTree` alone and its cuts (`aggregationTree`, `cutsFor`, `tileOf`, `tilesAt`), and
`rollUp(groupId, input)` over the figures. Nothing is stored for a roll-up and the server writes nothing new for it;
the browser works it out from the board documents and canvas doc it already holds (design call 1). The only stored
addition is `View.level` / `PersonalView.level` (`ViewLevel`), through `view.add`/`view.update`, the personal views
route and MCP `save_view`. The client gets pure helpers in `src/client/rollup/` (`levels.ts`: thresholds, hysteresis,
`exitZoom`/`enterZoom`; `tiles.ts`: tile rects, the replaced set, tile mates, jump targets clamped both ways; `pin.ts`:
the pin), a `subscribed` set on `CanvasState` for the Not live mark, a hook `useRollUps` that works lazily and caches
figures per `Board` object, a React Flow node type `rollup` (`RollUpNode`) with a CSS fade, the level chip, and the
wiring in `CanvasView` (replaced boards treated as hidden boards, the Far layer's board list and `keep` prop, `boardAt`,
subscriptions), the zoom clamps for Fit board, Fit lane and board/lane view jumps, and the level in the view picker and
jump.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono, Bun WebSocket, SQLite (`bun:sqlite`), Postgres,
Vitest, `bun test`, Playwright, ffmpeg (demo only), Biome.

**Spec:** `docs/superpowers/specs/2026-11-10-aggregation-design.md` (the source of truth for this PR, with its "Calls
made by the designer" 1–15 and "Where this design departs from #20's wording" 1–8, and the preflight's rulings F1–F24
folded in). Roadmap: `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 11 and Review Focus 4. Builds
on PR 4 (`UserGroup`, `clusterOf`, `groupTree`, `groupsKey` in `CanvasView`), PR 5 (`canvasRole`, VIEWER canvas-wide,
4403 `access removed`), PR 6 (`View`, `PersonalView`, `applyViewCommand`, `restorableView`, `sharedViewErrors`,
`VIEW_PATCHABLE`, `parsePersonalView`, `planJump`, `cameraFor`, `updateToCurrent`, `ViewPicker`, `usePersonalViews`,
`MyViewInput`, MCP `viewTools.ts`), PR 8 (`CanvasLink`, `LINK_TYPES`, active links, dangling ends), PR 9
(`Board.clones`, never in `Board.cards`), PR 10 (`Board.storyMap`, `storyMapOf`, released items are clones), PR 2
(`boardsInView` and its `ownersOf` hook, `SubscriptionTracker`, `CanvasClient.notLive`, `MAX_SUBSCRIBED_BOARDS`,
`frames`, `hiddenBoards`, `FarLayer`'s `drawnFor`, `lodFor`, `PRESET_ZOOM`, `MIN_ZOOM`), stage 1 (`statusRole`, value
cards).

## Calls made (decisions the design leaves open)

The design's calls 1–15 apply. Plan-level ones, each marked with how sure the designer is:

1. **Ports** *(sure)*: every e2e command runs with `E2E_PORT_OFFSET=480` (API 4501, web 5654, access API 4512, access
   control 4513, access web 5660); the production check uses `http://localhost:4501`.
2. **`aggregation.spec.ts` runs in the `access` project** *(sure)*: roles matter (VIEWER, EDITOR, SUPERADMIN, access
   loss, shared and personal views). `playwright.config.ts`'s `access` project `testMatch` gains `'aggregation.spec.ts'`
   and `chromium`'s `testIgnore` gains it (config :50–65). `performance-aggregation.spec.ts` runs in `chromium` (login
   off).
3. **Test ids** *(fairly sure)* the e2e uses: `rollup-tile-<groupId>` (the node's content), `rollup-totals-<groupId>`
   (the header), `rollup-row-board-<boardId>`, `rollup-row-group-<groupId>`, `rollup-row-more-<groupId>`,
   `rollup-goal-<boardId>-<valueCardId>`, `rollup-not-live-<boardId>`, `rollup-level` (the chip; `data-depth` is the
   shown cut, absent at boards), `rollup-pin`, `rollup-unpin`, and the save form's `view-save-level` checkbox. Every
   figure is a data attribute on the totals and on each board and group row (`data-cards`, `data-open`,
   `data-attention`, `data-done`, `data-dropped`, `data-blocked`, `data-goals-open`, `data-goals-achieved`; a story map
   row has `data-stories` and `data-released`), so tests never parse text. PR 2's `board-frame-<id>` and
   `far-canvas` stay.
4. **e2e helpers** *(sure)* go in `e2e/access-helpers.ts`: `seedTree(admin, canvasId, groups: { id; name; parentId? }[])`
   (`seedGroupAs` in order), `ownBoard(admin, boardId, groupId)` (`board.setCluster`), `placeAt(admin, canvasId, boardId,
   x, y)` (`canvas.placeBoard`), `figuresOf(page, testId)` (reads the data attributes into a `Figures`), and
   `expectedFigures(doc: Board, others?: Board[], links?: CanvasLink[])`, an **independent oracle** written with plain
   loops in the helper (it never imports `src/shared/rollup.ts`, or the e2e would test the code against itself; it is
   given the canvas links: F21). Zoom helpers go in `e2e/helpers.ts`: `zoomOutTo(page, below: number)` and
   `zoomInTo(page, atLeast: number)` (⌘-wheel at the pane centre, one `nextFrame` per step, then `cameraSettled`), and
   `zoomStep(page, deltaY)` for fine steps: a `deltaY` of 100 changes the zoom by about 15 % (d3-zoom, 0.002 per pixel),
   a `deltaY` of 20 by about 3 % (F17). PR 10's `boardOf` and `changesOf` stay.
5. **Literal-doc churn** *(sure)*: `View.level` and `PersonalView.level` are optional and stored only when set, so no test
   literal changes. No `Command` or `CanvasCommand` union member is added, so no exhaustive table changes.
6. **Deliberate changes to existing tests** *(sure for the first; the second is measured, F20)*:
   - In Task 2: `src/server/views.test.ts:292` expects `view patch needs at least one of name, target, filter`; it
     becomes `… name, target, filter, level` (the personal route's message at `src/server/views.ts:112`, and the shared
     one in `applyViewCommand`, both gain `level`). No other test asserts that message. MCP's tool lists don't change
     (no new tool).
   - Existing e2e specs on canvases with levels (F20): `cluster-filter.spec.ts` (Ops → Ops A, `H = 1`, opens fitted to
     everything, Fit canvas at :91 and :113) and `views.spec.ts` (Dept → Team A/B, `H = 1`, ⇧0 at :181 and :363) zoom
     out on trees that have a level. Task 5 Step 4 runs them with `groups.spec.ts` and records the zoom each one lands
     at. If one lands below 0.135 (level 1), tiles there are the designed behaviour, not a bug: that spec's setup gains a
     deliberate, named change (its boards placed closer, or `boards` pinned through the chip), listed here and in the
     commit body of Task 5. Never a looser assertion. Any other existing test that fails is a bug in the task, fixed
     there.
7. **Pre-flight lessons kept** *(sure)*: characterisation tests expected to pass at once say so; every zoom or Fit waits
   on `cameraSettled` (and a level change also on the fade: `expect(tile).toHaveCSS('opacity', '1')`, or
   `ROLLUP_FADE_MS` waited out where a tile leaves: F17); the performance specs never retry; ids in e2e are unique per
   test; new tests go in their own `describe` blocks with their own stores and ids, leaving existing blocks' setup
   untouched (F23: the accounts contract, `file.test.ts`, `migrate.buntest.ts`, `usePersonalViews.test.ts`,
   `subscriptions.test.ts`, `useCanvas.test.ts`, `FarLayer.test.ts`); the shared setup of existing suites stays
   unchanged except the two additive seed lines of Task 8.
8. **Mutation checks** *(sure)*: each test named in the Review Focus list says which one-line break of the code it
   catches ("Mutation check: …"). A test that passes with its feature removed is rewritten, not kept.
9. **Figures are cached in the browser, `rollUp` sums them** *(fairly sure)*: `boardFigures` is the only function that
   walks cards; `useRollUps` caches its result on the `Board` object (a `WeakMap`), reused while the board's
   link-blocked set is the same by value; `rollUp` is pure over `RollUpBoard` figures and the groups. Figures,
   `linkBlocked` and tiles are worked out only while a cut is shown or a tile is fading (F14).
10. **The demo runs on the access server** *(sure)*, like `clones.demo.ts` and `story-map.demo.ts`, at 1440×1080 (4:3)
    through `bun run demo aggregation`.
11. **The preflight's rulings F1–F24 are binding** *(sure)*: `.superpowers/sdd/2026-11-10-pr11-aggregation/preflight.md`,
    accepted by the controller, with F4 settled as `ROLLUP_BELOW = [30, 18, 12]` (three levels by zoom). Each task
    names the rulings it carries; the design holds the rules.
12. **Who acts in the tests** *(sure)*: the tree, ownership and placements are the admin's (SUPERADMIN under login,
    over REST). Erin is EDITOR of one team; Vic is granted view (VIEWER). Live changes come from Erin's second page or
    over REST as Erin.
13. **Seeding the perf boards** *(fairly sure, F8)*: `scripts/seed-demo.ts` gains `--boards <n>` as a separate branch
    (seeds `<board>-01` … `<board>-<n>` on `--canvas` in one store open, each with `--cards`), refused with `--x`/`--y`;
    the single-board path (lines 47–75) is unchanged. `perfa-20` (1,000 cards) is seeded by the existing single-board
    path. Twenty processes would each pay a store open and the card-type compile.
14. **Thresholds are client constants** *(sure)*: `ROLLUP_BELOW = [30, 18, 12]`, `ROLLUP_HYSTERESIS`, `ROLLUP_FADE_MS`,
    `ROLLUP_EXIT_ZOOM = PRESET_ZOOM.far`, `exitZoom`, `enterZoom` live in `src/client/rollup/levels.ts`; the shared
    module holds only counting and the tree.
15. **Names** *(sure, F12)*: the shared per-board type is `BoardFigures` (the client's `api.ts:93` already exports
    `BoardSummary`, the canvas board list).

## Global Constraints

- The server is the only writer; every change lands in a change log with an actor (person, agent on request, agent
  self-initiated) and its principal under login. A roll-up is never written: no command, no log entry, no storage.
  A view's `level` is written only through `view.add`/`view.update` (canvas log) or the personal views route (accounts
  storage), validated on write and on read, with exact resolved patches and inverses (a removal logs `level: null`).
- Roles (PR 5, unchanged): SUPERADMIN global; ADMIN and EDITOR per cluster; VIEWER canvas-wide, with no per-board
  override and no private board. A roll-up of canvas C counts only boards of C that the browser was served under `read`,
  so it never shows a board its viewer can't read; it is the same, and read-only, for every role. Saving or changing a
  view's level needs what saving that view needs (its scope). Login off: everyone may do everything.
- The tree is the canvas's group tree (SUPERADMIN's); a parent cycle can't be written (`groupErrors`). Depths, tree
  parents, children, tiles and rows all come from `groupTree`'s rows, never from `groupChain` or raw `parentId`, so a
  list with a cycle still ends and counts each board once (Review Focus 4, F3).
- Counting: only `Board.cards` count; clones never; a story map's stories and released items are shown apart and never
  added to a total; dropped cards are in the bar by role; a board the browser doesn't hold is "Not loaded" with no
  figures. Filters never change figures.
- Performance: p95 frame time under 50 ms at 1,000 cards per board with three such boards in view, with 19 simulated
  users, with 300 links, with 300 clones, with a story map beside a 1,000-card main board, and (new) on a canvas of 20
  boards (one of them 1,000 cards) zoomed out through Far into the roll-up levels. A failing budget means fixing the
  cause, never raising the number. The derived-view rules hold: constant cost on canvases without levels, lazy work,
  value identity, culling, memoised Far drawing (returning boards included).
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at the
  pointer (nothing on a tile, as at Far), ⌘Z undoes. No dialog in any roll-up flow; a modified click on a tile does
  nothing; tiles never stop the canvas panning or zooming; a check-in walk switches aggregation off on its client.
- Every storage backend and `migrate-storage` carry a view's `level`; data from before PR 11 opens unchanged and nothing
  is written at open.
- English everywhere; 24-hour times. Commits: `✨ feat(scope): …` (or `♻️ refactor`, `🐛 fix`, `✅ test`, `📝 docs`, `🔧
  chore`, `⚡ perf`), the body says why, no Co-Authored-By trailers, and every message ends with the line
  `Claude-Session: <session url>`.

## Acceptance criteria → tests

| #20 criterion | Tests |
|---|---|
| AC 1: zooming out past the threshold replaces a team's boards with its department roll-up, and further out with the organisation roll-up | Task 7 `zooming out replaces team boards with department roll-ups, then with the organisation's`; Task 1 `the height is the deepest owning group and cut H − k is level k`, `tileOf puts each board in the tile of its tree ancestor at the cut, and leaves shallower boards standing`; Task 4 `levelFor switches below 30, 18 and 12 px and only past 10 %`, `with 3 levels, MIN_ZOOM reaches level 3 and leaving it needs 13.2 px`; Task 5 `a level hides the replaced frames and card nodes and draws their tile`, `a fade keeps the boards drawn under a tile until it ends` |
| AC 2: a roll-up's numbers equal those of its source boards and update live | Task 7 `a roll-up's numbers equal its boards' and follow them live` (with a cross-department link), `a card cloned into another department and a released story card count once`; Task 1 `boardFigures counts by role, goals and blocked`, `blocked follows blocks and needs, over active links only, through relation cycles`, `rollUp sums its own boards and child groups`, `clones are never counted and story maps are shown apart`, `every board is counted at most once at every cut` (property, with cycles and unknown owners); Task 5 `a board change re-renders only its tile`, `rows of boards not subscribed say Not live`, `subscribed follows the tracker and the server's refusals`, `tile mates stay subscribed` |
| AC 3: clicking an item in a roll-up jumps to the source board | Task 7 `a click on a row jumps to its board, a goal to its lane, a group row one level in`; Task 4 `rowTarget lands a board at a zoom of at least 0.2`, `a group row lands inside the next finer level's band, clamped both ways`; Task 6 `a board row click lifts a roll-up pin and fits the board`, `a group row click lands one level in`, `a modified click on a tile does nothing` |

## Review Focus

Numbered `PR11-RF1..7` for this plan.

- **PR11-RF1: The numbers are the boards' numbers, counted once.** Expected: per board, the role counts sum to the card
  count and equal the statuses' roles; attention is the attention-role count; blocked follows `blocks`/`needs` on the
  board and over active links only, each card once, relation cycles included; goals open and achieved over every lane;
  a clone is never counted, a released card counts once on its main board, a story map's stories are apart; a group's
  totals are the sum of its rows; a board counts in exactly one tile at every cut. Tests: Task 1 (`boardFigures counts
  by role, goals and blocked`, `blocked follows blocks and needs, over active links only, through relation cycles`,
  `clones are never counted and story maps are shown apart`, `rollUp sums its own boards and child groups`, `every board
  is counted at most once at every cut`, `a missing board is a row without figures`), Task 7 (AC 2 with the
  cross-department link, the clone and story map test).
- **PR11-RF2: Access.** Expected: a roll-up only counts boards the browser was served; every role sees the same tiles and
  numbers, and nothing on a tile writes; a VIEWER's tile equals an EDITOR's; losing canvas access closes the socket and
  removes the tiles with the canvas; a view's level needs what its scope needs. Tests: Task 1 (`rollUp reads nothing but
  its input`), Task 2 (`a view's level is validated and needs the view's scope`), Task 3 (`save_view with a level is
  denied without the scope's role`), Task 5 (`a tile has no write affordance for any role`), Task 7 (`every role sees
  the same roll-up and none can change it`, `a person removed from the canvas loses its roll-ups`).
- **PR11-RF3: Trees (roadmap Review Focus 4).** Expected: deep (200 levels) and wide (200 children) trees are rolled up
  in bounded time with correct sums; a parent cycle (bypassing validation), and groups under one, end and count each
  board once, with `rollUp(g).boardIds` equal to `tilesAt`'s membership for every tile; a group without boards in its
  subtree has no tile and no row; a board whose owner is not a group stands at every cut. Tests: Task 1 (`a 200-deep
  chain rolls up at every cut`, `200 children of one parent roll up as 200 rows`, `a parent cycle ends and counts each
  board once`, `every board is counted at most once at every cut`, `empty groups have no tile and no row`, `an unknown
  owner's board stands at every cut`), Task 5 (`a parent change re-shapes the tiles live`), Task 7 (`the SUPERADMIN
  moving a team re-shapes the tiles live`).
- **PR11-RF4: Thresholds, hysteresis, fade, pins and clamps.** Expected: levels at 30, 18 and 12 px card width, only
  below `H`, all three reachable at `MIN_ZOOM`; 10 % hysteresis each way; a 200 ms fade of tiles only, instant with
  reduced motion; a pin overrides the zoom at every zoom, `boards` included; a pinned depth past the tree shows boards;
  a jump to a board or lane under a pinned tile lifts the pin; a view without a level leaves the pin; board and lane
  view jumps, Fit board and Fit lane land at 0.2 or more on a canvas with levels; a group row lands in the next finer
  band; a check-in walk switches aggregation off. Tests: Task 4 (`levelFor …`, `with 3 levels, MIN_ZOOM reaches level
  3 …`, `no level exists past the tree's height`, `the pin overrides the zoom and a depth past the tree shows boards`,
  `a jump target under a pinned tile lifts the pin`, `a group row lands inside the next finer level's band, clamped
  both ways`), Task 5 (`a fade keeps the boards drawn under a tile until it ends`, `reduced motion switches at once`),
  Task 6 (`a jump to a view with a level pins it before the camera moves`, `a board view fitted below the first
  threshold lands at 0.2 on a canvas with levels, and as before without`, `Fit lane on a canvas with levels never lands
  on a roll-up level`, `a check-in walk shows boards`), Task 7 (`a view pins a level at Close, and the pin is lifted by
  a board jump`, `a zoom hovering at a threshold doesn't flicker`).
- **PR11-RF5: The frame budget and the derived-view rules.** Expected: a canvas without levels derives nothing and keeps
  its node array; nothing is derived at Close unpinned; a change on one board re-renders only its tile; replaced boards'
  nodes stay in the list, hidden, with their identity; tiles are culled; the Far layer keeps a returning board's
  `Drawn`; the budget holds on `perfa`. Tests: Task 5 (`a canvas without levels derives nothing and keeps its nodes`,
  `nothing is derived while no cut is shown`, `a board change re-renders only its tile`, `a level hides the replaced
  frames and card nodes and draws their tile`, `a pinned level at Close hides the replaced boards' card nodes, relation
  edges and link lines`, `a board dropped for a level and passed again is not re-derived`, `tile nodes are plain nodes
  sized to their rect`), Task 7 (`a tile far off screen is not in the DOM`), Task 8.
- **PR11-RF6: Gestures and dialogs.** Expected: N over a tile does nothing; ⌥-click, ⌃-click and modified clicks on a
  tile do nothing; drag, scroll and ⌘-wheel over a tile move the canvas; rows are buttons with Enter; the pin and unpin
  are single clicks; no dialog anywhere. Tests: Task 5 (`a tile never stops the canvas moving`), Task 6 (`a modified
  click on a tile does nothing`, `N over a tile creates nothing`, `rows answer Enter`), Task 7 (`meeting gestures over a
  roll-up do nothing and open no dialog`).
- **PR11-RF7: Views with a level.** Expected: `level` validated on add, update, the personal route and on read
  (`viewErrors`, `parsePersonalView`); stored only when set (old views deep-equal after replay); `view.update` with
  `level` and `level: null` logs exact resolved patches (a removal as `level: null`), replays and undoes exactly; the
  undo of a removed view with a level brings it back whole; personal views carry it on every backend and
  `migrate-storage` copies it; login off a `null` patch deletes it; MCP saves and lists it; the level captured is the
  level shown. Tests: Task 2 (`level shape …`, `a view without a level stores no key`, `view.update sets and removes a
  level and undoes exactly`, `removing a level logs level: null, and replaying the log gives the same doc`, `a removed
  view with a level comes back whole on undo`, `a stored view with a malformed level is refused by viewErrors`, `a
  personal view keeps its level on every backend`, `a stored personal view with a malformed level is refused on read`,
  `migrate-storage copies a view's level`), Task 3, Task 6 (`saving captures the level shown only when asked`, `a level:
  null patch removes the key with login off`), Task 7 (the pin test).

---

### Task 1: Counting and the tree (shared)

**Files:**
- Create: `src/shared/rollup.ts`
- Test: `src/shared/rollup.test.ts`
- Carries: F3 (one tree from `groupTree`), F12 (`BoardFigures`), F21 (relation cycles).

**Interfaces:**
- Consumes: `Board`, `Card`, `Relation`, `Id` (`types.ts`), `statusRole` (layout.ts:130, re-exported by derive.ts:4)
  and `isClosedStatus` (derive.ts:6), `UserGroup`, `clusterOf` (groups.ts:34), `groupTree` (groups.ts:90), `CanvasLink`
  (type import from `links.ts`, which imports `commands.ts`: the type-only import keeps `rollup.ts` free of it),
  `storyMapOf` (storyMap.ts:88). `rollup.ts` imports nothing from `commands.ts` and never calls `groupChain`.
- Produces, in `src/shared/rollup.ts`:
  - `Figures` (design, "Figures"), `ZERO_FIGURES`, `addFigures(a, b): Figures`.
  - `TopGoal = { laneId: Id; valueCardId: Id; title: string }`, `ROLLUP_TOP_GOALS = 2`.
  - `BoardFigures = { figures: Figures; topGoals: TopGoal[]; storyMap: { stories: number; released: number } | null }`.
  - `cardIndex(board): ReadonlyMap<Id, Card>`, cached per `Board` object in a `WeakMap` (F14).
  - `linkBlocked(links: readonly CanvasLink[], boardOf: (id: Id) => Board | undefined): Map<Id, Set<Id>>`: board id →
    its cards blocked over active links (`blocks`: the `to` end, when the `from` card exists and is not closed; `needs`:
    the `from` end, when the `to` card exists and is not closed); pending, rejected and dangling links block nothing;
    cards are looked up through `cardIndex`, never `cards.find` per link.
  - `boardFigures(board: Board, linkBlocked: ReadonlySet<Id>): BoardFigures` (a story map gets `storyMap` filled and
    `figures` all zero).
  - `RollUpBoard = { id: Id; title: string; clusterId: Id; summary: BoardFigures | null }` (`null`: not loaded).
  - `AggregationTree = { height: number; depthOf: ReadonlyMap<Id, number>; parentOf: ReadonlyMap<Id, Id | null>;
    childrenOf: ReadonlyMap<Id, readonly Id[]>; order: readonly Id[] }`; `aggregationTree(groups: readonly UserGroup[],
    owners: readonly Id[]): AggregationTree`, all from `groupTree(groups)`'s rows (F3): `depthOf(g)` is the row's depth;
    `parentOf(g)` is `g.parentId` only when that parent's depth is `depthOf(g) − 1`, else `null`; `childrenOf` is the
    inverse of `parentOf`, in `groupTree` order; `order` is `groupTree`'s order; `owners` are each board's `clusterOf`;
    an owner not in `groups` adds depth 0 to the height; `height` is the largest owner depth, 0 without boards.
  - `cutsFor(tree): number[]` (`[H − 1, …, 0]`, level 1 first; `[]` when `H = 0`), `cutOfLevel(tree, level): number |
    null`.
  - `tileOf(tree, clusterId, cut): Id | null`: climbs `parentOf` from the owner to the ancestor at depth `cut`; `null`
    when the owner is shallower than `cut` or not a group (the board stands).
  - `tilesAt(tree, boards: readonly RollUpBoard[], cut): Map<Id, Id[]>`: tile group id → the ids of the boards it
    replaces, tiles in `order`.
  - `RollUpRow`, `RollUp` (design, "Rows and the tile"), `ROLLUP_MAX_ROWS = 12`.
  - `RollUpInput = { tree: AggregationTree; groups: readonly UserGroup[]; boards: readonly RollUpBoard[] }`;
    `rollUp(groupId: Id, input): RollUp`: rows are the group's own boards (title, `Intl.Collator(undefined, { numeric:
    true })`, then id), then one row per `childrenOf` entry with at least one board in its subtree; story map rows and
    missing rows are rows without figures; `totals` sums the board and group rows; `missing` counts the not-loaded
    boards of the subtree; `boardIds` is every board in the subtree by `tileOf`'s rule.

- [x] **Step 1: Write the failing tests** in `rollup.test.ts` (boards built with `createBoard` and the commands, groups
  as literals):
  - `boardFigures counts by role, goals and blocked` (PR11-RF1): a board with cards in each default status (two Not
    started, one In progress, one Blocked, one Needs decision, two Done, one in an added `dropped` status) → `cards: 8,
    open: 3, attention: 2, done: 2, dropped: 1`; the four sum to `cards`; three value cards over two lanes, one achieved
    → `goalsOpen: 2, goalsAchieved: 1`; `topGoals` are the first two open ones in lane order. Mutation check: counting
    `previousStatusId` or skipping the dropped role breaks the sum.
  - `blocked follows blocks and needs, over active links only, through relation cycles` (PR11-RF1, design call 4, F21):
    A `blocks` B with A open → B blocked; A Done → not; C `needs` D with D open → C blocked; a card blocked twice counts
    once; a closed card is never blocked; `E blocks F` and `F blocks E`, both open → both blocked, once each; the same
    cycle over two active links between two boards → both blocked once; `linkBlocked` over an active `blocks` link from
    an open card on another board → its target blocked; a pending, a rejected and a dangling link (card gone, board not
    held) → nothing; a relation of type `relates-to` → nothing. Mutation check: reading `needs` in the `blocks` direction
    blocks D instead of C.
  - `clones are never counted and story maps are shown apart` (PR11-RF1, design call 10): a board with 3 cards and 2
    clones → `cards: 3`; a story map with 4 own cards and 3 released clones → `storyMap: { stories: 4, released: 3 }`,
    `figures` zero; in a `rollUp` over its group with the main board, the main board's row counts the released cards
    and the totals equal the main board's figures alone. Mutation check: counting `placedItems` counts the clones.
  - `rollUp sums its own boards and child groups` (AC 2): Org → Product (own board `p0`) → Search (`s1`, `s2`), Accounts
    (`a1`); `rollUp('product', …)` has rows `p0`, then `accounts` (1 board), `search` (2) in `groupTree` order (siblings
    by name), and `totals` equal the sum of the four boards' figures; `rollUp('org', …)` has one row `product` whose
    figures equal those totals.
  - `a missing board is a row without figures`: a `RollUpBoard` with `summary: null` → a `missing` row, `missing: 1`,
    totals without it.
  - `the height is the deepest owning group and cut H − k is level k` (AC 1): the tree above with boards on teams → `height
    2`, `cutsFor` `[1, 0]`; only a board on `org` → `height 0`, `[]`; only the default group → `[]` (design call 2).
  - `tileOf puts each board in the tile of its tree ancestor at the cut, and leaves shallower boards standing` (AC 1): at
    cut 1 `s1` → `product`, `p0` → `product`, a board on `org` → `null`; at cut 0 all → `org`; a default-group board →
    `default` at cut 0.
  - `empty groups have no tile and no row` (PR11-RF3): a department without boards in its subtree is no key of `tilesAt`
    and no row of `rollUp('org')`.
  - `an unknown owner's board stands at every cut` (PR11-RF3, F3): a board whose `clusterId` names no group adds depth 0,
    is in no tile at any cut and in no `rollUp`.
  - `a 200-deep chain rolls up at every cut` (PR11-RF3): groups `g0 … g199` each the parent of the next, one board on
    `g199` → `height 199`; at each of the 199 cuts exactly one tile holds that board; `rollUp('g0')` totals equal the
    board's figures; the whole run takes under 500 ms.
  - `200 children of one parent roll up as 200 rows` (PR11-RF3): `rollUp` of the parent has 200 group rows (the tile
    draws 12: that is the client's) and totals equal the sum.
  - `a parent cycle ends and counts each board once` (PR11-RF3, F3): `a.parentId = 'b'`, `b.parentId = 'a'` and `c` under
    `a` (built by hand, bypassing validation), boards on all three → `aggregationTree` ends, with `a`, `b` and `c` at depth
    0 and no tree parent; at every cut the tiles' board sets are disjoint, and for every tile `g`, `rollUp(g).boardIds`
    equals `tilesAt(…).get(g)`; `rollUp('a')` has no `b` row. Mutation check: children by raw `parentId` (or `tileOf`
    through `groupChain`) put `b`'s boards in `a`'s tile and in `b`'s: counted twice at cut 0.
  - `every board is counted at most once at every cut` (PR11-RF1, PR11-RF3, property): 200 random trees from a seeded
    PRNG (depth ≤ 6, 1–40 groups, 1–60 boards with random figures), 10 % of them with a parent cycle and groups under it,
    and 10 % of boards with an owner that is not a group; at every cut, the boards of all tiles are disjoint, every
    tile's `rollUp(g).boardIds` equals `tilesAt(…).get(g)`, and the totals of the tiles plus the figures of the
    standing boards equal the sum over every board (story maps and missing boards aside).
  - `rollUp reads nothing but its input` (PR11-RF2): a frozen input (deep `Object.freeze`) rolls up without throwing, and
    the result names only board ids of the input.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/shared/rollup.test.ts`. Expected: FAIL
  (`src/shared/rollup.ts` missing).
- [x] **Step 3: Implement** as in the Interfaces block and the design ("The aggregation tree and its levels", "What a
  roll-up holds"). Every traversal goes through `aggregationTree`'s maps, built once per call from `groupTree`.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): roll-up counting along the group tree" -m "Zoomed out, a department's boards are to read as one roll-up, so the counting lives in one pure module: per board the cards by status role, attention, the cards blocked by a blocks or needs relation or an active link, and the goals open and achieved; per group the sum of its own boards and its child groups. Only a board's own cards count, so a linked clone is never counted twice, and a story map shows its stories and released items apart, since a released card is counted on its main board. The aggregation tree is derived from groupTree alone, depths, parents and children, so a list with a parent cycle still gives each board one path and one tile; its height is the deepest group owning a board, each cut above it is a level, and a canvas whose boards all sit on top-level groups has none. Deep, wide and cyclic trees end and count each board once."
  ```

### Task 2: A view pins a level (shared, server, storage)

**Files:**
- Modify: `src/shared/views.ts` (`ViewLevel`, `MAX_LEVEL_DEPTH = MAX_GROUPS - 1`, `levelErrors(level: unknown):
  string[]`, `cleanLevel(level: unknown): unknown`; `View.level?` and `PersonalView.level?`; `viewShapeErrors`'s
  parameter gains `level?: unknown` and checks it when present; `sharedViewErrors` (views.ts:149) checks `level` when
  present, so `viewErrors` refuses a malformed stored one; `view.add` builds `level` into its candidate view (only when
  given: never a `level: undefined` key) before `finish` and `restorableView` (views.ts:375, 404–411), so the undo of a
  removal brings it back whole; `VIEW_PATCHABLE` gains `'level'`; in `view.update` the resolved patch and the inverse are
  built from the patch's keys: a removal (`level: null`) deletes the key and logs `level: null` in the resolved patch,
  and the inverse of setting a first level carries `level: null`, never built from `structuredClone(view[key])`
  (views.ts:458, 463), which drops an absent key and would log `patch: {}`; the empty-patch message becomes `view patch
  needs at least one of name, target, filter, level`), `src/shared/accounts.ts` (`parsePersonalView` (:192) passes
  `level` to `viewShapeErrors`: F10), `src/server/views.ts` (the personal views route accepts `level` on create and
  patch with the same rules; a `level: null` patch deletes the key; the message: plan call 6)
- Carries: F9, F10, F23.
- Test: `src/shared/views.test.ts` (a new `describe('level')`), `src/shared/accounts.test.ts` (a new `describe`),
  `src/server/views.test.ts` (a new `describe`, plus the deliberate edit at :292 of plan call 6),
  `src/server/storage/accounts-contract.ts`, `src/server/storage/file.test.ts` and `src/server/storage/migrate.buntest.ts`
  (each a new `describe` with its own stores and ids: F23)

**Interfaces:**
- Consumes: `applyViewCommand`, `restorableView`, `sharedViewErrors`, `viewShapeErrors`, `cleanTarget`, `cleanFilter`,
  `isObject`, `MAX_GROUPS`, `parsePersonalView`, the personal views route and the accounts backends.
- Produces: `ViewLevel = { kind: 'boards' } | { kind: 'rollUp'; depth: number }`, `levelErrors`, `cleanLevel`,
  `MAX_LEVEL_DEPTH`; `View.level?: ViewLevel`, `PersonalView.level?: ViewLevel`. Error phrases: `view level must be {
  kind: "boards" } or { kind: "rollUp", depth }`, `view level: depth must be a whole number from 0 to 199`.

- [x] **Step 1: Write the failing tests:**
  - `level shape is checked on add, update and the personal route` (PR11-RF7): `{ kind: 'boards' }` and `{ kind:
    'rollUp', depth: 0 }` and `depth: 199` pass; `depth: -1`, `1.5`, `200`, `'1'`, a missing `kind`, `{ kind: 'zoom' }`
    give the phrases above; extra keys are cleaned away by `cleanLevel`, as `cleanTarget` does.
  - `a view without a level stores no key` (PR11-RF7): `view.add` without `level` → the stored view has no `level` key;
    a canvas doc from before PR 11 replayed through the file backend deep-equals itself. Mutation check: writing `level:
    view.level` unconditionally adds `level: undefined` and fails the deep-equal of the JSON round trip.
  - `view.update sets and removes a level and undoes exactly` (PR11-RF7): patch `{ level: { kind: 'rollUp', depth: 1 } }`
    on a view without one → inverse `{ level: null }`; applying it removes the key (deep-equal to before); patch `{ level:
    null }` on a view with one → inverse restores it. Mutation check: storing `null` instead of deleting the key fails the
    deep-equal.
  - `removing a level logs level: null, and replaying the log gives the same doc` (PR11-RF7, F9): the resolved patch of a
    removal is `{ level: null }`; replaying the canvas log (`replay: true`) and applying the logged command as a peer's
    client does (`applyCanvasCommand`) both give the stored doc. Mutation check: building `applied` from `view[key]`
    alone logs `patch: {}`, which the replay refuses.
  - `a removed view with a level comes back whole on undo` (PR11-RF7, F9): `view.remove` of a view with a level, then its
    inverse `view.add` with `createdBy` (as an undo) → accepted, the view deep-equal to before, level included. Mutation
    check: leaving `level` out of `view.add`'s candidate makes `restorableView` refuse it.
  - `a stored view with a malformed level is refused by viewErrors` (PR11-RF7, F9).
  - `a view's level is validated and needs the view's scope` (PR11-RF2, characterisation): a `view.update` with only
    `level` on a cluster view by an EDITOR of that cluster is 403 like any patch of it (`viewScopeNeed`,
    permissions.ts:236: it needs `manageCluster`); by its ADMIN it lands, logged with actor and principal.
  - In `accounts.test.ts`: `a stored personal view with a malformed level is refused on read` (F10: `parsePersonalView`
    throws `… is invalid: view level: …`).
  - In `src/server/views.test.ts`: `a personal view carries its level through create, patch and list`, `a level: null
    patch removes it`, and the edit at :292.
  - In the accounts contract: `a personal view keeps its level on every backend` (files, SQLite, Postgres when
    `TEST_POSTGRES_URL` is set), and a malformed stored level read back as an error.
  - In `file.test.ts`: `a canvas log with a level set and removed replays to the same doc`.
  - In `migrate.buntest.ts`: `migrate-storage copies a view's level` (characterisation: shared and personal; a rerun is
    identical).
- [x] **Step 2: Run and see them fail.** Run:
  `bunx vitest run src/shared/views.test.ts src/shared/accounts.test.ts src/server/views.test.ts`. Expected: FAIL
  (`level` refused as an unknown field).
- [x] **Step 3: Implement** as in the Files and Interfaces blocks and the design ("Pinning a level"). Make the
  deliberate edit of plan call 6 and name it in the commit body.
- [x] **Step 4: Run.** Run:
      `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS, the Postgres contract included.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared src/server
  git commit -m "✨ feat(views): a view can pin an aggregation level" -m "A facilitator's Department check-in has to open on the department roll-ups whatever the screen size, so a shared or personal view may now carry a level: boards, or the roll-up of the groups at one depth of the tree. It is stored only when set, so every view saved before keeps its exact shape. view.update logs a removal as level: null and the inverse of a first level the same way, since a patch built from the stored view alone would log an empty patch that replay refuses, and view.add carries the level into the view it compares, so undoing a removal brings the view back whole. A malformed level is refused on every write and when a stored view is read back. Who may change it is whoever may change the view. Personal views keep it in their stored state on every backend and migrate-storage copies it. One existing test changes on purpose: the empty-patch message now lists level among the fields a patch may name."
  ```

### Task 3: MCP views with a level

**Files:**
- Modify: `src/server/mcp/viewTools.ts` (`saveView`'s `FIELDS` (:12) gains `level`: `"boards"`, a depth (whole number)
  or `null` on an update to remove it; `viewOut` (:23) answers each view's `level` as `"boards"` or the depth, and leaves
  the key out when absent), `src/server/mcp/schema.ts` (`save_view`'s schema at :335–357 gains `level: { type: ['string',
  'integer', 'null'], description: '"boards", a depth (0 = the top), or null to remove it' }`, and its description says
  "only name, target, filter and level given change"; the sentence on levels goes in the tool's description, not a new
  instructions paragraph, so `schema.ts` (386 lines) stays under `mcp.size.test.ts`'s 400: F11)
- Carries: F11.
- Create (tests): `src/server/mcp.views.test.ts` (the `callAs` harness is local to `mcp.test.ts:1248`: build its own, as
  `mcp.clones.test.ts` did)
- Test: `src/server/mcp.views.test.ts`, `src/server/mcp.size.test.ts` (unchanged, must stay green)

**Interfaces:**
- Consumes: Task 2; `optString`, `ToolError` (`args.ts`), `deniedMessage`.
- Produces: the MCP mapping `"boards"` ↔ `{ kind: 'boards' }`, `n` ↔ `{ kind: 'rollUp', depth: n }`.

- [x] **Step 1: Write the failing tests:** `save_view stores a level and list_views shows it` (shared and personal);
  `save_view with level null removes it, and list_views leaves the key out`; `a malformed level is refused with the
  view's phrase`; `save_view with a level is denied without the scope's role` (PR11-RF2: an EDITOR's token on a cluster
  view gets `deniedMessage`); `save_view's schema lists level` (its `inputSchema.properties` has `level`); the size test
  stays green.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/mcp.views.test.ts src/server/mcp.size.test.ts`.
  Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(mcp): views with a pinned level" -m "Agents that prepare a meeting's views can now pin the aggregation level a view opens on, remove it, and see it when they list views, with the same rules as people: the level is part of the view, so whoever may change the view may change it. The tool schema names the new field and the instructions stay within the MCP files' size limit."
  ```

### Task 4: Levels, tiles and jumps worked out by pure functions (client)

**Files:**
- Create: `src/client/rollup/levels.ts`, `src/client/rollup/tiles.ts`, `src/client/rollup/pin.ts`
- Test: `src/client/rollup/levels.test.ts`, `src/client/rollup/tiles.test.ts`, `src/client/rollup/pin.test.ts`
- Carries: F1 (both bounds, `rowTarget`'s signature), F4 (`[30, 18, 12]`), F16 (labels in `groupTree` order).

**Interfaces:**
- Consumes: Task 1 (`AggregationTree`, `cutsFor`, `tilesAt`, `RollUpBoard`, `RollUpRow`), Task 2 (`ViewLevel`);
  `CARD_W`, `PRESET_ZOOM` (zoom.ts:7), `Rect`, `canvasBounds` (zoom.ts:80), `fitRect` (zoom.ts:63), `ViewTarget` and
  `cameraFor`'s input shape (client/canvas/views.ts:68).
- Produces:
  - In `levels.ts`: `ROLLUP_BELOW = [30, 18, 12]`, `ROLLUP_HYSTERESIS = 0.1`, `ROLLUP_FADE_MS = 200`,
    `ROLLUP_EXIT_ZOOM = PRESET_ZOOM.far`; `levelFor(zoom: number, prev: number, levels: number): number` (0 = boards,
    `levels = min(tree.height, ROLLUP_BELOW.length)`); `exitZoom(level: number): number` (the zoom that leaves `level`
    for a finer one: `ROLLUP_BELOW[level − 1] × 1.1 / CARD_W`); `enterZoom(level: number): number` (the zoom below which
    `level` is entered from a finer one: `ROLLUP_BELOW[level − 1] × 0.9 / CARD_W`, for `level ≥ 1`);
    `levelLabel(cut: number | null, tiles: readonly { name: string }[]): string` (`"Boards"`, or two names in the tiles'
    `groupTree` order then `+n`).
  - In `pin.ts`: `type Pin = ViewLevel | null`; `shownCut(tree, zoomLevel: number, pin: Pin, walking: boolean): number |
    null` (`null` = boards; a walk → `null`; `boards` → `null`; `rollUp` with `depth ≥ height` → `null`; else the pin's
    depth, or `cutOfLevel` of the zoom level); `pinAfterJump(pin, target: ViewTarget, replaced: (boardId) => boolean):
    Pin` (lifts a roll-up pin when the target board or lane is replaced); `pinOneIn(pin, tree): Pin` (`depth + 1`, or
    `boards` past `height − 1`); `shownLevel(pin, cut): ViewLevel` (the level shown, for saving: F22).
  - In `tiles.ts`: `ROLLUP_PAD = 48`; `tileRect(boardIds, frames: ReadonlyMap<Id, Rect>): Rect | null` (bounding box
    grown by the pad); `replacedBy(tiles: Map<Id, Id[]>): Map<Id, Id>` (board → tile group); `tileMates(region:
    readonly Id[], replaced: ReadonlyMap<Id, Id>, tiles: Map<Id, Id[]>): Id[]` (every board sharing a tile with a region
    board, not in the region); `rowTarget(row: RollUpRow | { kind: 'goal'; boardId: Id; laneId: Id } | { kind: 'tile';
    groupId: Id }, ctx: { level: number; frames: ReadonlyMap<Id, Rect>; tiles: Map<Id, Id[]>; boardsOf: (groupId: Id) =>
    readonly Id[] }): { target: ViewTarget | Rect; minZoom: number; maxZoom: number }` (F1):
    - a board row: `{ kind: 'board', id }`, `minZoom: ROLLUP_EXIT_ZOOM`, `maxZoom: Infinity`;
    - a goal: `{ kind: 'lane', boardId, laneId }`, the same bounds;
    - a group row, the header and "+ n more" (`{ kind: 'tile' }`) at level `k`: the bounding box of the group's boards'
      frames, `minZoom: exitZoom(k) × 1.01`, `maxZoom: k − 1 === 0 ? Infinity : enterZoom(k − 1) × 0.99`. The caller
      centres the rect at its fit zoom clamped into `[minZoom, maxZoom]`.

- [x] **Step 1: Write the failing tests:**
  - `levelFor switches below 30, 18 and 12 px and only past 10 %` (AC 1, PR11-RF4): with 3 levels, from 0 at `w = 27.1`
    (zoom 0.1355) stays 0, at `w = 26.9` → 1; from 1 at `w = 32.9` stays 1, at `w = 33.1` → 0; from 1 at `w = 16.1` → 2;
    from 2 at `w = 19.7` stays 2, at `w = 19.9` → 1; from 2 at `w = 10.7` → 3; a jump from `w = 50` to `w = 10` goes
    straight to 3, and from `w = 10` to `w = 50` straight to 0. Mutation check: dropping the hysteresis makes `w = 28`
    from 0 return 1 and `w = 32` from 1 return 0, failing the "stays" cases.
  - `with 3 levels, MIN_ZOOM reaches level 3 and leaving it needs 13.2 px` (PR11-RF4, F4): `levelFor(0.05, 2, 3)` → 3
    (`w = 10 < 10.8`); from 3 at `w = 13.1` stays 3, at `w = 13.3` → 2; and every band's exit lies below the next band's
    entry (`ROLLUP_BELOW[k] × 1.1 < ROLLUP_BELOW[k − 1] × 0.9` for k = 1, 2). Mutation check: `[30, 18, 10.8]` never
    reaches 3 at 0.05.
  - `no level exists past the tree's height` (PR11-RF4): `levels = 0` → always 0; `levels = 1` → never 2.
  - `the pin overrides the zoom and a depth past the tree shows boards` (PR11-RF4): `shownCut` at zoom level 0 with pin
    `{ rollUp, depth: 1 }` → 1; at zoom level 2 with pin `boards` → `null`; pin depth 5 on height 2 → `null`; walking →
    `null` whatever the pin.
  - `a jump target under a pinned tile lifts the pin` (PR11-RF4): a board target replaced → `null`; a lane target on a
    standing board → unchanged; a viewport target → unchanged.
  - `pinOneIn goes one depth down, then to boards`; `shownLevel is the pin when set, else boards at level 0, else the
    cut` (F22).
  - `tileRect is the frames' bounding box grown by 48`, `null` without frames.
  - `tileMates adds the boards sharing a tile with the region, once`.
  - `rowTarget lands a board at a zoom of at least 0.2` (AC 3), `a goal on its lane`.
  - `a group row lands inside the next finer level's band, clamped both ways` (AC 3, PR11-RF4, F1): at level 2, Product's
    small block (four boards that fit at 0.3 on a 1280 px pane) → `maxZoom = 0.135 × 0.99`, so its landing zoom is
    0.13365, which `levelFor` from 2 maps to level 1; a huge group that fits at 0.04 → its landing is `minZoom = 0.099 ×
    1.01`, level 1 again; at level 1, `maxZoom` is `Infinity` and `minZoom = 0.165 × 1.01` (boards). Mutation check:
    dropping the upper bound lands Product's row at boards.
  - `levelLabel names two groups in groupTree order, then +n` (F16): Product and Platform → "Platform, Product".
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/rollup`. Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): roll-up levels, tiles and jumps worked out by pure functions" -m "Which level a zoom shows, with the same 10 % hysteresis as Far, Mid and Close, how a pinned level overrides it, where a tile sits, which boards must stay subscribed with a tile in view and where a click on a row lands are pure functions, so the drawing stays thin and every rule is tested without a browser. The thresholds are 30, 18 and 12 px of on-screen card width, so the canvas's 0.05 minimum zoom reaches the third level. A board or goal row lands at a zoom where the board is drawn; a group row lands inside the next finer level's band, clamped from both sides, so a small department doesn't skip straight to its boards and a large one doesn't stay put; a jump that would land under a pinned tile lifts the pin."
  ```

### Task 5: Drawing roll-ups on the canvas

**Files:**
- Create: `src/client/rollup/useRollUps.ts`, `src/client/rollup/RollUpNode.tsx`, `src/client/rollup/RollUp.css`
- Modify:
  - `src/client/live/subscriptions.ts` (`SubscriptionTracker` gains an `onChange(current: ReadonlySet<Id>)` callback,
    called when its current set, lingering boards included, changes: F2),
  - `src/client/live/useCanvas.ts` (`CanvasState` gains `subscribed: ReadonlySet<Id>`: the tracker's current set minus
    the boards in `CanvasClient.notLive`, a new set only when it changes (F2); and keeps the canvas board list from
    `fetchCanvasBoards` (id, title, clusterId) as `known` if it doesn't already (F12)),
  - `src/client/canvas/CanvasView.tsx`: `groupsKey` and `groupList` move above the `nodes` memo (:664), next to `frames`
    (:484), a pure move with no change (F15); `nodeTypes` gains `rollup: RollUpNode`; `useRollUps(…)` is called once,
    before `nodes`, `updateRegion` (:741) and `boardAt` (:789), with the loaded boards, `known`, the canvas doc's groups
    and links, `frames`, the zoom level, the pin and the walk flag; its `replacedNow` (the replaced boards whose tile has
    finished fading in) is merged into `hiddenBoards` (:515), so a replaced board is treated as a board the cluster
    filter hides everywhere the canvas reads it: its frame and card nodes stay in the list with `hidden: true` (cached per
    node, as `lookFrame` and `decorated` do), its relation edges (`edges`, :722) and link edges (`drawables`, :816) are
    dropped at every zoom, `boardAt` ignores it, it is left out of `farBoards` (:1413) and of `farLinkList`; Fit canvas
    still fits it and the cluster filter's notices never mention it (F6); the tile nodes join the node list, which stays
    the same array when there are no levels; `updateRegion`'s `ownersOf` adds `tileMates`, and its dependencies gain the
    shown cut and the tiles, as they hold `clonedOnMap` (F13); the minimap is unchanged,
  - `src/client/canvas/FarLayer.tsx` (the cache carries entries over and prunes only ids not in a new `keep: ReadonlySet<Id>`
    prop, the canvas's board ids, instead of `cache.current = next` (:208), so a board dropped for a level and passed
    again unchanged is not re-derived: F7)
- Carries: F2, F6, F7, F12, F13, F14, F15, F18, F19, F20.
- Test: `src/client/rollup/useRollUps.test.tsx`, `src/client/rollup/RollUpNode.test.tsx`,
  `src/client/live/subscriptions.test.ts` and `src/client/live/useCanvas.test.ts` (each a new `describe`),
  `src/client/canvas/FarLayer.test.ts` (a new `describe`), `src/client/canvas/rollupCanvas.test.tsx` (new: the
  `CanvasView` wiring, with the mocked React Flow harness of `cardNodeIdentity.test.tsx` (:12–60) copied into it, since
  that one is local to its file)

**Interfaces:**
- Consumes: Tasks 1, 4; `useSameValue`, `sameValue`, `prefersReducedMotion` (effects/useCelebrations.ts:78), `looks`
  (CanvasView.tsx:514), `hiddenBoards`, PR 4's `groupsKey`.
- Produces: `CanvasState.subscribed`, `CanvasState.known` (if new), `SubscriptionTracker`'s `onChange`, `FarLayer`'s
  `keep` prop; `useRollUps(input: { boards: readonly Board[]; known: readonly { id: Id; title: string; clusterId: Id }[];
  groups: readonly UserGroup[]; groupsKey: string; links: readonly CanvasLink[]; frames: ReadonlyMap<Id, Rect>;
  zoomLevel: number; pin: Pin; walking: boolean; subscribed: ReadonlySet<Id> }): { levels: number; cut: number | null;
  tiles: RollUpTile[]; replaced: ReadonlyMap<Id, Id>; replacedNow: ReadonlySet<Id> }`; `RollUpTile = { groupId; rect:
  Rect; rollUp: RollUp; notLive: number; look: 'shown' | 'dimmed' | 'hidden'; fading: 'in' | 'out' | null }`; the node
  `rollup:<groupId>` (a plain node with its rect as position, width and height; `draggable`, `selectable`,
  `connectable`, `focusable` false; `zIndex` above frames; no `nopan`, `nodrag` or `nowheel` class: F19); `RollUpNode`
  drawing the design's header and rows with the test ids of plan call 3.
- Laziness and identity (F14): figures, `linkBlocked` and tiles are worked out only while `cut !== null` or a tile is
  fading; figures are cached per `Board` in a `WeakMap`, reused while the link-blocked set is the same by value; tiles
  keep their identity through a ref map by group id, each new tile compared with the previous one by `sameValue`, with
  rects compared by value (`frames` is a new map on every scope change).

- [x] **Step 1: Write the failing tests:**
  - `a canvas without levels derives nothing and keeps its nodes` (PR11-RF5): with only the default group (and again with
    a tree whose boards are all on top-level groups), a spy on `boardFigures` is never called, `tiles` is empty and the
    node array passed to React Flow is the same object as before a zoom change. Mutation check: working out figures
    before checking `height` calls the spy.
  - `nothing is derived while no cut is shown` (PR11-RF5, F14): on a canvas with levels at Close, unpinned, the spy is
    never called; zooming to level 1 calls it once per board; back at Close, after the fade, no further call. Mutation
    check: deriving whenever `height > 0` calls it at Close.
  - `a level hides the replaced frames and card nodes and draws their tile` (AC 1, PR11-RF5, F6): Org → Product → Search,
    Accounts with four boards at zoom level 1 → one node `rollup:product`; the four boards' `frame:` nodes and card nodes
    are still in the list with `hidden: true`, each the same object across a second render and across leaving and
    re-entering the level when its board didn't change; the Far layer's board list holds only the standing boards.
    Mutation check: filtering the card nodes out of the list changes their identity across a level change.
  - `a pinned level at Close hides the replaced boards' card nodes, relation edges and link lines` (PR11-RF5, F6): pinned
    at depth 1 at zoom 1, no visible card node, relation edge or link edge of a replaced board; `boardAt` over one answers
    `null`; Fit canvas still fits every frame.
  - `a fade keeps the boards drawn under a tile until it ends` (PR11-RF4): entering the level, the tile mounts with class
    `fading-in` and the frames are still shown; after `ROLLUP_FADE_MS` (fake timers) they are hidden; going back, frames
    return at once and the tile fades out, then unmounts. `reduced motion switches at once` (both ways, no class).
  - `a board change re-renders only its tile` (PR11-RF5): two tiles; a change on a board of tile A gives tile B's
    `RollUp` the same identity and a render counter on B's node stays put; A's re-renders once; a scope change that gives
    `frames` a new map with the same rects re-renders neither. Mutation check: building figures without the `WeakMap`
    cache re-renders both.
  - `a canvas change that only edits a view or an area changes no tile` (PR11-RF5).
  - `a parent change re-shapes the tiles live` (PR11-RF3): moving `accounts` under another department moves its board into
    that department's tile in the next render.
  - `subscribed follows the tracker and the server's refusals` (AC 2, F2, in `subscriptions.test.ts` and
    `useCanvas.test.ts`): past `MAX_SUBSCRIBED_BOARDS` a board is not in `subscribed`; a lingering board still is; a
    `denied` takes a board out; a later `welcome` brings it back; the set's identity changes only when its content does.
  - `rows of boards not subscribed say Not live` (AC 2, F2): a board missing from `subscribed` → its row has
    `rollup-not-live-<id>` and the header says "1 board not live"; `liveOf` is not read. Mutation check: reading `liveOf`
    leaves the row live (it answers a handle for every board while the socket lives).
  - `tile mates stay subscribed` (AC 2, F13): with a tile partly in the region, `updateRegion` asks for every board of it,
    in the owners tier with the clone owners, nearest first, within `MAX_SUBSCRIBED_BOARDS`; a pin click that changes the
    shown cut without a camera move runs `updateRegion` again.
  - `RollUpNode shows totals, rows and top goals with their figures` (AC 2): data attributes as plan call 3; at most 12
    rows then `+ n more`; a story map row with `data-stories`/`data-released`; a missing row says "Not loaded".
  - `a tile has no write affordance for any role` (PR11-RF2): rendered under each role context, the node holds no
    input, no element with a write handler, and its only buttons are the rows, the goals, the header and `+ n more`.
  - `a tile never stops the canvas moving` (PR11-RF6, F19): the node and its content carry no `nopan`, `nodrag` or
    `nowheel` class.
  - `the panel's font follows the zoom in 5 % steps` (PR11-RF5): a render counter on the node changes once while the zoom
    moves within one 5 % step.
  - `a board dropped for a level and passed again is not re-derived` (PR11-RF5, F7, in `FarLayer.test.ts`): a `drawnFor`
    spy: render with all boards, then without two (as at a level), then with all again, inputs unchanged → no call for
    the two returning boards; a board no longer in `keep` is pruned. Mutation check: today's `cache.current = next` calls
    `drawnFor` for both.
  - `tile nodes are plain nodes sized to their rect` (PR11-RF5, F18): each tile node's position, width and height are its
    rect's (the culling itself is proven in the browser in Task 7: jsdom's mocked React Flow can't show it).
  - `the cluster filter dims a tile only when all its boards are dimmed`.
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/client/rollup src/client/live/subscriptions.test.ts src/client/live/useCanvas.test.ts src/client/canvas/FarLayer.test.ts src/client/canvas/rollupCanvas.test.tsx`.
  Expected: FAIL.
- [x] **Step 3: Implement** as in the Files block and the design ("Where a roll-up is drawn", "Thresholds, hysteresis
  and crossfade", "Live", "Performance"). The fade is a CSS opacity transition of `ROLLUP_FADE_MS` on `.rollup-tile`
  driven by a class set when the node mounts or is about to unmount; `useRollUps` keeps a leaving tile for
  `ROLLUP_FADE_MS` and holds back `replacedNow` until an entering tile's fade ends. The panel font is `14 / zoom` from a
  zoom quantised to 5 % steps (`useStore` with a selector that returns the step).
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS. Then run the existing
  specs on canvases with levels (F20, plan call 6):
  `E2E_PORT_OFFSET=480 bunx playwright test e2e/cluster-filter.spec.ts e2e/groups.spec.ts --project=chromium` and
  `E2E_PORT_OFFSET=480 bunx playwright test e2e/views.spec.ts --project=access`. Expected: PASS. Record in the commit body
  the zoom each Fit canvas or ⇧0 of `cluster-filter.spec.ts` (:91, :113) and `views.spec.ts` (:181, :363) lands at. If
  one lands below 0.135, make that spec's deliberate, named setup change of plan call 6 here and list it in the commit
  body.
- [x] **Step 5: Commit**
  ```bash
  git add src/client e2e
  git commit -m "✨ feat(client): draw a group's boards as one roll-up past a zoom threshold" -m "Zoomed out past Far, each group at the level's depth is drawn as one tile over its boards' frames: its totals, then a row per own board and per child group with the status bar by role, attention, blocked and goals, and a board's two most important open goals. The tile fades in over the boards for 200 ms; then they are treated as boards the cluster filter hides, so their nodes keep their identity, hidden, and their edges and link lines go, at any zoom a pin holds. Figures are worked out only while a level is shown and cached on each board document, so a change re-renders only the tile that holds the board; a canvas whose groups form no levels derives nothing; tiles never stop the canvas panning; the Far layer keeps a replaced board's drawing for when it returns. Every board of a tile in view stays subscribed, and a row whose board isn't subscribed, past the socket's 64-board cap or refused, says it is not live, read from the subscription tracker. Zooms of the existing specs on canvases with levels: <recorded>."
  ```

### Task 6: Acting on roll-ups: jumps, the level chip and views with a level

**Files:**
- Create: `src/client/rollup/LevelChip.tsx`
- Modify: `src/client/rollup/RollUpNode.tsx` (row, goal, header and `+ n more` buttons call the canvas's `jumpToSource`
  through a context; a click with ⌥, ⌃, ⇧ or ⌘ held does nothing), `src/client/canvas/CanvasView.tsx` (`jumpToSource`
  from `rowTarget`: unpinned it centres the target at its fit zoom clamped into `[minZoom, maxZoom]`; pinned, a group
  target moves the pin with `pinOneIn` and fits unclamped, a board or goal target lifts the pin; focus moves to the
  board for board and goal targets; the pin state (`useState<Pin>`), lifted by `pinAfterJump` on every board or lane
  jump; `LevelChip` beside `ZoomControls`, shown when `levels > 0`), `src/client/canvas/ZoomControls.tsx` (on a canvas
  with levels Fit board (:106, through `rf.fitBounds`, which takes no minimum zoom) and Fit lane land at a zoom no lower
  than `ROLLUP_EXIT_ZOOM`, centred on the target; unchanged otherwise: F5), `src/client/canvas/views.ts` (`cameraFor`'s
  board and lane fits take an optional `minZoom`; `planJump` passes `ROLLUP_EXIT_ZOOM` on a canvas with levels for board
  and lane targets, fitted or with a zoom preset (F5), and gains a `{ kind: 'level', level }` step before the camera when
  the view has a level; `updateToCurrent` re-captures the level only for a view that has one; `ViewCapture` gains
  `level`, the level shown (`shownLevel`: F22)), `src/client/canvas/ViewPicker.tsx` (the save form's "Pin level: <label>"
  checkbox `view-save-level`, on by default while a pin is active; rows say "· pins <label>" in `groupTree` order: F16;
  no control removes a shared view's level: F22), `src/client/canvas/usePersonalViews.ts` (login-off storage keeps
  `level`; a `level: null` patch deletes the key instead of storing `null`, since `{ ...old, ...change }` (:117) would
  keep it and the next read through `viewShapeErrors` would drop the view: F10), `src/client/api.ts` (`MyViewInput`
  (:149) gains `level`: F10)
- Carries: F1, F5, F10, F16, F22, F23.
- Test: `src/client/rollup/LevelChip.test.tsx`, `src/client/rollup/RollUpNode.test.tsx` (a new `describe`),
  `src/client/canvas/views.test.ts` (a new `describe`), `src/client/canvas/ViewPicker.test.tsx` (a new `describe`),
  `src/client/canvas/usePersonalViews.test.ts` (a new `describe` with its own storage: F23),
  `src/client/canvas/rollupCanvas.test.tsx` (a new `describe`)

**Interfaces:**
- Consumes: Tasks 4–5; `cameraFor`, `fitRect`, `VIEW_JUMP_MS`, `prefersReducedMotion`, the walk flag.
- Produces: `LevelChip({ label, depth, pinned, onPin, onUnpin })`; `JumpStep` `{ kind: 'level'; level: ViewLevel }`;
  `cameraFor(target, geometry, screen, opts?: { minZoom?: number })`; `MyViewInput.level`.

- [x] **Step 1: Write the failing tests:**
  - `a board row click lifts a roll-up pin and fits the board` (AC 3): pinned at depth 1, a click on
    `rollup-row-board-s1` → pin `null`, the camera lands on `s1` at a zoom ≥ 0.2, `s1` is focused.
  - `a goal click lands on its lane`.
  - `a group row click lands one level in` (AC 3, F1): unpinned at level 2, a click on `rollup-row-group-product` lands at
    a zoom in `[0.099 × 1.01, 0.135 × 0.99]` and the next render shows level 1 with `rollup:product`; at level 1 it lands
    at ≥ `0.165 × 1.01` (boards); pinned at depth 0, the pin moves to depth 1 and the camera fits Product unclamped. The
    header and `+ n more` land the same way on the tile's own group.
  - `a modified click on a tile does nothing` (PR11-RF6): ⌥-, ⌃-, ⇧- and ⌘-click on a row → no camera move, no command
    sent (the board scopes' `run` spies untouched).
  - `N over a tile creates nothing` (PR11-RF6): the pointer over a replaced board's frame area, `n` → no command, no
    editor.
  - `rows answer Enter` (PR11-RF6): focus a row button, Enter → the same jump as a click.
  - `the chip pins the current level and unpins it in one click each` (PR11-RF4): at zoom level 1, `rollup-pin` → chip
    "Pinned: Platform, Product", `data-depth` 1; zooming in to Close keeps the tiles; `rollup-unpin` → boards at Close.
  - `a jump to a view with a level pins it before the camera moves` (PR11-RF4): `planJump` yields `level` before
    `camera`; a view without a level yields no `level` step and the pin stays; a view whose board target is replaced
    under the pin lifts it (`pinAfterJump`).
  - `a board view fitted below the first threshold lands at 0.2 on a canvas with levels, and as before without`
    (PR11-RF4, F5, in `views.test.ts` and `rollupCanvas.test.tsx`): a board target whose fit is 0.08 lands at 0.2,
    centred on the board, with levels; at 0.08 without levels; a lane target likewise; a viewport and an area target are
    unchanged. Mutation check: no clamp lands on the tile.
  - `Fit lane on a canvas with levels never lands on a roll-up level` (F5), and `Fit board on a canvas with levels never
    lands on a roll-up level`; `Fit board and Fit lane without levels are unchanged` (characterisation: the same viewport
    as before PR 11).
  - `saving captures the level shown only when asked` (PR11-RF7, F22): the checkbox off → `view.add` without `level`; on →
    the pin when one is set, else `{ kind: 'boards' }` at level 0, else `{ kind: 'rollUp', depth: cut }`; on by default
    while pinned; "Update to current" on a view with a level re-captures it, on one without leaves it out; the row of a
    view with a level reads "· pins Platform, Product".
  - `a level: null patch removes the key with login off` (PR11-RF7, F10): a personal view with a level patched with
    `level: null` is stored without the key and is still listed after a reload. Mutation check: the spread keeps
    `level: null`, and the next read drops the view.
  - `a check-in walk shows boards` (PR11-RF4): with a walk running, level 1's zoom and a pin → no tile; the walk ends →
    the tile is back.
- [x] **Step 2: Run and see them fail.** Run:
      `bunx vitest run src/client/rollup src/client/canvas/views.test.ts src/client/canvas/ViewPicker.test.tsx src/client/canvas/usePersonalViews.test.ts src/client/canvas/rollupCanvas.test.tsx`.
  Expected: FAIL.
- [x] **Step 3: Implement** as in the design ("Pinning a level", "Clicking: jumping to the source", "Meeting gestures and
  the check-in walk").
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): jump from a roll-up to its source and pin a level" -m "A click on a board row or a goal lands on that board or lane at a zoom where it is drawn, and a group row lands inside the next finer level's band, so a facilitator walks from the organisation down to a card without a dialog; a click with a modifier does nothing, so meeting gestures never act on a tile. On a canvas with levels, Fit board, Fit lane and a view's board or lane target never land on a roll-up level, so a view always shows what it names. The level chip pins the level shown, at any zoom, and unpins it in one click; a view may save the level shown and a jump to it pins it first, and a jump that would land under a pinned tile lifts the pin. Login off, removing a personal view's level deletes it rather than storing a value that would drop the view. A check-in walk always shows boards."
  ```

### Task 7: e2e for aggregation

**Files:**
- Create: `e2e/aggregation.spec.ts`
- Modify: `e2e/access-helpers.ts` and `e2e/helpers.ts` (plan call 4), `playwright.config.ts` (plan call 2)
- Carries: F1 (AC 3), F16 (chip text), F17 (wheel steps), F18 (culling), F21 (a cross-department link).
- Test: `e2e/aggregation.spec.ts`

**Interfaces:**
- Consumes: Tasks 1–6; the access server (`--admin admin@example.com`); `makeMember`, `grantView`, `revokeView`,
  `seedGroupAs`, `post`, `signIn`, `canvasCommand`, `addView`, `myViews`, `openPicker`, `jump`, `cameraSettled`,
  `cardNode`, `boardOf`, `changesOf`, `makeStoryMap`, `addStoryColumn`, `addStory`, `nextFrame`.
- Produces: no app code.

- [x] **Step 1: Write the tests**, each in its own `test.describe` with its own canvas, groups and boards (unique ids;
  boards made with `post(admin, '/api/boards', …)`): a tree "Acme" → "Product" → "Search", "Accounts" and "Acme" →
  "Platform" → "Infra"; boards `search-1`, `search-2` (Search), `accounts-1` (Accounts), `product-0` (Product),
  `infra-1` (Infra), `acme-0` (Acme), each with two lanes, two or three value cards (one achieved), 6–10 cards over the
  default statuses, one `blocks` relation; one active `blocks` link from an open card of `infra-1` to a card of
  `search-1` (F21); placed by department (Product's four in a 2×2 block, Platform's to its right, `acme-0` below), one
  area per department. Erin EDITOR of "Search"; Vic granted view.
  - `zooming out replaces team boards with department roll-ups, then with the organisation's` (AC 1): Vic at Fit canvas
    sees frames; `zoomOutTo(page, 0.13)`: `rollup-tile-product` and `rollup-tile-platform` are visible (opacity 1), the
    frames of the five department boards are hidden, `board-frame-acme-0` is still shown; `zoomOutTo(page, 0.075)`:
    `rollup-tile-acme` alone, no frame; `zoomInTo(page, 0.2)`: frames back, no tile (after `ROLLUP_FADE_MS`). The chip
    reads "Platform, Product" then "Acme" then "Boards" (F16).
  - `a roll-up's numbers equal its boards' and follow them live` (AC 2, F21): at level 1, each board row's `figuresOf`
    equals `expectedFigures(boardOf(…), others, links)`, with `search-1`'s `data-blocked` counting the card the link
    blocks; the group rows (`rollup-row-group-search`) equal the sums, and the totals equal the department sums; then
    Erin, on her own page at Close on `search-1`, ⌥-clicks a card to Done and sets another to Blocked with ⌃-click and a
    key: Vic's `rollup-row-board-search-1` shows `data-done` +1 and `data-attention` +1 without a reload, and
    `rollup-totals-product` too; the link's blocker set to Done on `infra-1` over REST takes one off `search-1`'s
    `data-blocked`; an agent's `valueCard.achieve` over REST moves `data-goals-achieved`.
  - `a card cloned into another department and a released story card count once` (AC 2, PR11-RF1): a card of `infra-1`
    cloned onto `search-2` (`clone.add` as the admin): Product's totals don't change, Platform's still hold it; a story map
    for `search-1` with two stories released (`makeStoryMap`, `addStoryColumn`, `addStory`, release over REST): its row
    shows `data-stories`/`data-released`, Product's totals grow by exactly the two released cards (on `search-1`'s row).
  - `a click on a row jumps to its board, a goal to its lane, a group row one level in` (AC 3, F1): at level 2 a click on
    `rollup-row-group-product` → the zoom lands in `[0.1, 0.134]`, the chip's `data-depth` is 1 and `rollup-tile-product`
    is in view (not boards: Product's block alone would fit at about 0.3); a click on `rollup-row-board-search-1` →
    `board-frame-search-1` in view at zoom ≥ 0.2, focused; back at level 1, a click on a goal → that lane centred.
  - `a tile far off screen is not in the DOM` (PR11-RF5, F18): at level 1, centred far to the right of Product's tile →
    `rollup-tile-product` has count 0; panning back mounts it.
  - `every role sees the same roll-up and none can change it` (PR11-RF2): Vic (VIEWER), Erin (EDITOR) and the admin
    (SUPERADMIN) at level 1: the same data attributes on every row; on Erin's page ⌥-click, ⌃-click and N over
    `rollup-tile-product` change no board (`changesOf` lengths unchanged) and open no dialog.
  - `a person removed from the canvas loses its roll-ups` (PR11-RF2): `revokeView(admin, vic, canvas)` while Vic is at
    level 1 → Vic's page shows the 4403 reason and no `rollup-tile-…`.
  - `the SUPERADMIN moving a team re-shapes the tiles live` (PR11-RF3): the admin moves "Accounts" under "Platform"
    (`group.update`): Vic's `rollup-row-group-accounts` leaves Product's tile and appears in Platform's; the totals follow.
  - `a view pins a level at Close, and the pin is lifted by a board jump` (PR11-RF4, PR11-RF7): the admin saves a shared
    canvas view "Department check-in" (Fit canvas, "Pin level" on at level 1) through the picker; Vic jumps to it from
    Close: tiles at once, chip "Pinned: Platform, Product"; ⇧0 and zooming in keep them; a click on a board row lifts the
    pin and shows the board. Vic saves a personal view pinning `boards`; jumping to it, `zoomOutTo(page, 0.075)` still
    shows frames and no tile; after a reload `myViews` holds its `level` and the jump pins it again. The canvas log has
    the `view.add` with its `level` and the admin as actor and principal.
  - `a zoom hovering at a threshold doesn't flicker` (PR11-RF4, F17): from zoom 0.13 (level 1), 20 `zoomStep(page, ±20)`
    steps (about 3 % each) moving the zoom up and down between 0.137 and 0.16 (inside the hysteresis band), with the zoom
    asserted at each end → the tile never unmounts (a `MutationObserver` counter on `rollup-tile-product` stays at 0
    removals); then `zoomInTo(page, 0.17)` → boards.
  - `meeting gestures over a roll-up do nothing and open no dialog` (PR11-RF6): covered with the roles test for Erin; plus
    ⌘Z after a card change on Erin's own page at level 1 undoes it (the tile follows).
- [x] **Step 2: Run.** Run:
      `E2E_PORT_OFFSET=480 bunx playwright test e2e/aggregation.spec.ts e2e/views.spec.ts e2e/access.spec.ts --project=access`.
  Expected: PASS. A failure is a bug in the task that built the behaviour; fix it there in its own commit.
- [x] **Step 3: Run the rest of the suite.** Run: `E2E_PORT_OFFSET=480 bun run e2e`. Expected: PASS (every existing spec
  unchanged, apart from any deliberate setup change made and named in Task 5: plan call 6).
- [x] **Step 4: Commit**
  ```bash
  git add e2e playwright.config.ts
  git commit -m "✅ test(e2e): roll-ups under login, live numbers, jumps and pinned levels" -m "Proves #20 in a browser: zooming out replaces the team boards with department roll-ups and then with the organisation's; the numbers equal those of the boards, worked out by an oracle of the test's own and including a card blocked across departments, and follow an editor's changes live; a clone and a released story card count once; a click on a row jumps to its board or its lane, and a group row lands exactly one level in. It also proves that every role sees the same read-only roll-up, that losing the canvas removes it, that a SUPERADMIN's tree change re-shapes it live, that a view pins a level at any zoom, that off-screen tiles are culled, and that a zoom at a threshold doesn't flicker."
  ```

### Task 8: The frame budget on a canvas of 20 boards zoomed out

**Files:**
- Create: `e2e/performance-aggregation.spec.ts`
- Modify: `scripts/seed-demo.ts` (`--boards <n>` as a separate branch: plan call 13), `playwright.config.ts` (both main
  web-server command lines (:87–88) gain two seeds before the server starts: `--board perfa --boards 19 --canvas perfa
  --cards 250` (one process, `perfa-01` … `perfa-19`) and `--board perfa-20 --canvas perfa --cards 1000`; nothing else
  changes; the `timeout: 180_000` (:93) stays; the comment above them names the new seeds)
- Carries: F8, F17.
- Test: `e2e/performance-aggregation.spec.ts`

**Interfaces:**
- Consumes: `performance-helpers.ts` (`expectWithinBudget`, `frameTimes`, `scroll`, `shiftScroll`, `dragPan`,
  `withoutReactDevTracks`, `centreOn`, `nextFrame`), `canvasCommand`, `seedGroup`, `setOwner`, `command`, `zoomStep`
  (`e2e/helpers.ts`), `boardFrameSize` (layout.ts:141), `UNPLACED_GAP` (framePlacement.ts:5); Tasks 1–6. `zoomSweep` goes
  to Close and back, so the sweep through the levels is the spec's own.
- Produces: no app code.

- [x] **Step 1: Write the spec.** `test.describe.configure({ retries: 0 })`. `beforeAll` (login off, idempotent on a
  rerun against the same storage): the tree `perfa-org` → `perfa-d1` … `perfa-d4` → two teams each (`perfa-t1` …
  `perfa-t8`), added when missing; boards `perfa-01` … `perfa-16` two per team, `perfa-17` … `perfa-20` one per
  department (`perfa-20`, the 1,000-card board, owned by `perfa-d4`), owners set when they differ; boards placed in four
  department columns (each department's five boards stacked, `UNPLACED_GAP` apart, sizes from `boardFrameSize` of each
  doc) when not already there; a `blocks` link between two departments. The spec states in a comment, and asserts once,
  that `perfa` holds 20 boards and 5,750 cards (19 × 250 + 1,000). Tests, each under `withoutReactDevTracks` and
  `expectWithinBudget` (p95 < 50 ms, every frame time in the message):
  - `a ⌘-wheel sweep from Mid through Far into both roll-up levels and back` (the tree has `H = 2`, so two levels
    show: asserts `rollup-tile-perfa-d1` at the first level and `rollup-tile-perfa-org` at the second on the way out,
    the zoom reaching `MIN_ZOOM`, and frames on the way back);
  - `scroll, ⇧-scroll and drag pan at the department level` and `… at the organisation level`;
  - `drag pan at the department level while an agent changes cards on six boards` (a request loop toggles Done on cards of
    six boards, `perfa-20` among them, every 250 ms for the measured span; the test asserts at least 8 landed, at least
    one on `perfa-20`, and that `perfa-20`'s row's `data-done` changed);
  - `drag pan at zoom 0.1 with boards pinned, all 20 drawn on the Far layer` (pin `boards` through the chip; asserts
    `far-canvas` and no tile);
  - `crossing the first threshold back and forth` (F17: five passes, each taking the zoom from 0.18 to 0.12 with
    `zoomStep(page, 100)` steps and back, with `zoomStep(page, ±20)` steps inside the 0.135–0.165 band on each pass; at
    each end it asserts the zoom and waits out `ROLLUP_FADE_MS` (a tile still fading out is reused when the level comes
    back); asserts the chip's `data-depth` read 1 exactly five times, once per crossing out, and that the tile mounted
    five times, never inside the band).
- [x] **Step 2: Run.** Run:
      `E2E_PORT_OFFSET=480 bunx playwright test e2e/performance-aggregation.spec.ts e2e/performance-canvas.spec.ts e2e/performance.spec.ts e2e/performance-crowd.spec.ts e2e/performance-clones.spec.ts e2e/performance-story-map.spec.ts --project=chromium`.
  Expected: PASS within budget, the existing specs unchanged. A failure is fixed at its cause in a `⚡ perf(client)`
  commit (figures rebuilt per render or while no cut is shown, a tile's `RollUp` losing its identity, the panel
  re-rendering on every zoom frame, the replaced boards' `hidden` flags rebuilt per frame, the Far layer re-deriving a
  returning board), never a raised number or a retry.
- [x] **Step 2b: Measure the web-server start** with the two new seeds: time from `bunx playwright test` launch to the
  main API answering, on files and once with `E2E_STORAGE=sqlite:…`, before and after the config change. Record both
  numbers in the commit body. If the start comes within 30 s of the 180 s timeout on any backend, make the seed cheaper
  (fewer cards on the 19, never on `perfa-20`; stated in the design's call 15) in this task; never raise the timeout.
- [x] **Step 3: Commit**
  ```bash
  git add scripts/seed-demo.ts playwright.config.ts e2e/performance-aggregation.spec.ts
  git commit -m "✅ test(perf): the frame budget on a canvas of 20 boards zoomed out into roll-ups" -m "Aggregation is for canvases of many boards, so the 50 ms p95 budget is measured on its own canvas of 20 boards in a three-level tree: 19 of 250 cards and one of 1,000, since the 1,000-card rule is per board and a board's figures are worked out again on each of its changes. It measures a zoom sweep from Mid through Far into the department and organisation levels, scrolling and panning at each level, panning while an agent changes cards on six boards including the 1,000-card one, panning with all 20 boards pinned at Far, and a zoom crossing the first threshold back and forth. The 19 boards are seeded by one process with seed-demo's new --boards option and the 1,000-card one by the existing path; no existing suite reads the new canvas and their setups are untouched. The web-server start with these seeds was measured at <files: n s, SQLite: n s> against the unchanged 180 s timeout (fill in the measured numbers)."
  ```

### Task 9: Feature demo video

**Files:**
- Create: `e2e/demo/aggregation.demo.ts`
- Carries: F24.

**Interfaces:**
- Consumes: `caption`, `showCursor` (`e2e/demo/captions.ts`); Task 7's helpers; the `demo` project and `bun run demo
  <slug>` (1440×1080, 4:3); the access server, so the test sets `test.use({ baseURL: \`http://localhost:${5180 +
  OFFSET}\` })`, like `e2e/demo/story-map.demo.ts`.
- Produces: `demo-output/aggregation.mp4` (not committed; `demo-output/` is ignored).

- [x] **Step 1: Write the demo** `aggregation.demo.ts`, one test, `test.setTimeout(240_000)`, one recorded page and a
  second unrecorded page. It creates everything it shows itself, over REST as the admin, with explicit ids and titles:
  1. Seed: canvas `demo-agg` ("Acme canvas"); the tree "Acme" → "Product" → "Search", "Accounts" and "Acme" → "Platform"
     → "Infra", "Data"; seven boards with lanes, value cards (some achieved) and 8–12 cards in mixed statuses with a few
     `blocks` relations, placed by department with an area each; Dana VIEWER, Erin EDITOR of "Search". Sign the recorded
     page in as Dana, open `?canvas=demo-agg`, Fit canvas at Far. `showCursor(page)`.
  2. Dana ⌘-wheels out: the department tiles fade in over the boards: `caption("Zoomed out, a department's boards become
     one roll-up")` (AC 1).
  3. Further out: the organisation tile: `caption('Further out, the whole organisation')`.
  3b. From the organisation tile Dana clicks the Product row and lands on the department tiles: `caption('A group row
     goes one level in')` (F24: the walk-down a facilitator makes).
  4. From the second page Erin moves two cards to Done and one to Blocked on "Search": the numbers change on Dana's tile:
     `caption('Live: the numbers are the boards\' numbers')` (AC 2).
  5. Dana clicks the "Search" board row: the camera lands on the board: `caption('Click a row to jump to its board')`
     (AC 3); she zooms back out.
  6. Dana clicks Pin on the level chip and zooms in to Close: the tiles stay: `caption('Pin a level to keep it at any
     zoom')`; she unpins.
  7. Dana ⌥-clicks and presses N over a tile: nothing changes: `caption('A roll-up is read-only: nothing on it can be
     edited')`.
  8. Close the page and `await page.video()?.saveAs('demo-output/aggregation.webm')`.
- [x] **Step 2: Record.** Run: `E2E_PORT_OFFSET=480 bun run demo aggregation`. Expected: `demo-output/aggregation.mp4`
  exists; `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 demo-output/aggregation.mp4`
  prints `h264,1440,1080,yuv420p`. Watch it once: every caption readable, the tiles' text readable at the demo's zoom,
  the fade visible, every change arriving without a reload.
- [x] **Step 3: Check it stays out of the suite.** Run:
      `E2E_PORT_OFFSET=480 bunx playwright test --list | grep -c '\.demo\.ts'`.
  Expected: `0` (grep then exits 1, which is the pass).
- [x] **Step 4: Commit**
  ```bash
  git add e2e/demo/aggregation.demo.ts
  git commit -m "🔧 chore(demo): recorded walkthrough of zoom-level roll-ups" -m "Reviewers and stakeholders see aggregation in two minutes without setting up a canvas: the department roll-ups fading in on zooming out, the organisation further out, a group row walking back down one level, numbers following an editor's changes live, a row jumping to its board, a pinned level held at Close, and a tile on which nothing can be edited. It runs against the login server through Playwright and never with the e2e suite."
  ```

### Task 10: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status: a paragraph "PR 11 built: aggregation": roll-ups worked out in the browser by
  `src/shared/rollup.ts` (`boardFigures`, `linkBlocked`, `aggregationTree`, `rollUp`), levels as cuts of the group tree
  below Far at 30/18/12 px card width with 10 % hysteresis and a 200 ms fade, tiles over their boards' frames, rows
  jumping to the source, the level chip and `View.level`, MCP `save_view`'s `level`, counting rules (clones never, story
  maps apart), `e2e/aggregation.spec.ts` on the access project, `e2e/performance-aggregation.spec.ts` on `perfa` (seeded
  with `seed-demo.ts --boards` and one 1,000-card board), `bun run demo aggregation`; every line wrapped at 120
  characters), `README.md` (roll-ups for users: what a tile shows and how it counts, the levels and the tree, jumping,
  pinning a level and saving it in a view; what agents may do), `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`
  (tick PR 11's three items, with a "Built as" line under PR 11 like PR 10's, naming the demo command),
  `docs/superpowers/specs/2026-11-10-aggregation-design.md` ("As built in PR 11" for every call or rule that changed
  while building, with "Known limits found while building"; it records at least: F4's thresholds `[30, 18, 12]` and
  their reachability arithmetic (the smallest card at `MIN_ZOOM` is 10 px, level 3 is entered below 10.8 px and left at
  13.2 px; the first draft's 10.8 px threshold needed 9.72 px), F13's limit (an owner change reaches a client only for a
  subscribed board) and F22's limit (the picker can't remove a shared view's level), with what building found about
  each), `docs/superpowers/specs/2026-11-06-areas-design.md` (call 20: the "Not live" hint is built for roll-up rows in
  PR 11, read from `CanvasState.subscribed`; on frames it stays deferred), `docs/superpowers/specs/2026-11-07-views-design.md`
  ("As built in PR 6" gains a PR 11 note: `level`, logged as `level: null` on removal), `docs/superpowers/specs/2026-10-28-smartcards-design.md`
  §5 (stage 6: "PR 11 built: aggregation")
- Carries: edit 19 of the preflight (F4, F13, F22 in "As built").

- [x] **Step 1: Update the docs** as listed. Where building changed a call of this plan or the design, update both in
  this commit and say so in the body.
- [x] **Step 2: Run the full gate.**
  Run:
  `bun run lint && bun run typecheck && TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run build && E2E_PORT_OFFSET=480 bun run e2e`.
  Expected: all PASS, the Postgres contracts and the performance specs included.
- [x] **Step 3: Run the e2e on SQLite** (views with a level in personal storage): `E2E_PORT_OFFSET=480
  E2E_STORAGE=sqlite:$(mktemp -d)/e2e.db bunx playwright test e2e/aggregation.spec.ts e2e/views.spec.ts --project=access`.
  Expected: PASS.
- [x] **Step 4: Check the production client** with the React tracks on, as CLAUDE.md asks for rendering changes: serve
  `bun run build` from the API and run
  `E2E_PORT_OFFSET=480 E2E_BASE_URL=http://localhost:4501 E2E_REACT_TRACKS=on bunx playwright test e2e/performance.spec.ts e2e/performance-canvas.spec.ts e2e/performance-crowd.spec.ts e2e/performance-clones.spec.ts e2e/performance-story-map.spec.ts e2e/performance-aggregation.spec.ts --project=chromium`.
  Expected: PASS within the 50 ms p95 budget. A failure is fixed at its cause in a `⚡ perf(client)` commit, never a
  raised number.
- [x] **Step 5: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs: zoom-level roll-ups (PR 11)" -m "Records what PR 11 built: zoomed out past Far, the boards of each group at a level's depth give way to a read-only roll-up worked out in the browser, with per board and per child group the open goals, the status roll-up by role, the blocked and attention counts and the goals achieved, live and counted once; a click jumps to the source; a view can pin a level. It records why the thresholds are 30, 18 and 12 px, that an owner change reaches only subscribed boards, and that the picker can't remove a shared view's level. The areas design's deferred Not live hint now marks roll-up rows."
  ```

---

## Self-review

- **Spec coverage:** counting, the tree from `groupTree` alone, cuts, tiles and `rollUp`, with deep, wide and cyclic
  trees and unknown owners (Task 1); `View.level` in the doc with exact logged patches, the undo of a removal, the read
  checks, the personal route, storage and migration (Task 2); MCP and its schema (Task 3); thresholds, reachability,
  hysteresis, the pin, tile geometry, tile mates and jump targets clamped both ways (Task 4); drawing, the fade,
  replaced boards as hidden boards, laziness and identity, `subscribed` and Not live, the Far layer's `keep`,
  subscriptions, the existing specs' zooms (Task 5); jumps, modified clicks, N, the chip, views with the level shown,
  the board and lane clamps, login-off removal and the walk (Task 6); e2e with culling and a cross-department link
  (Task 7); the budget with a 1,000-card board (Task 8); the demo with the walk-down (Task 9); docs, gate, SQLite e2e and
  the production budget (Task 10).
- **Roadmap PR 11 items:** `rollUp(group, boards): RollUp` in `src/shared/rollup.ts` with open goals, status roll-up,
  blocked and attention counts, goals achieved, deep and wide trees tested, Review Focus 4 (Task 1: `rollUp(groupId,
  input)`, design departure 4); the generated, read-only roll-up layer replacing a group's boards below a threshold,
  with crossfade and hysteresis, click jumping to the source (Tasks 4–7); views pinning a level (Tasks 2, 3, 6, 7); a
  performance spec with a canvas of 20 boards zoomed out (Task 8).
- **Acceptance criteria:** each of #20's three maps to named tests (the table above), at shared, client and e2e level.
- **Review Focus:** each of PR11-RF1..7 has named tests in its owning tasks, with mutation checks; the roadmap's Review
  Focus 4 (a user-group parent cycle in aggregation; deep and wide trees) is PR11-RF3: Task 1 `a parent cycle ends and
  counts each board once`, `every board is counted at most once at every cut` (with cycles), `a 200-deep chain rolls up
  at every cut`, `200 children of one parent roll up as 200 rows`, and relation cycles in `blocked follows blocks and
  needs, over active links only, through relation cycles`; Review Focus 2 (access lost mid-session) is exercised again
  by Task 7 `a person removed from the canvas loses its roll-ups`.
- **Preflight rulings (`.superpowers/sdd/2026-11-10-pr11-aggregation/preflight.md`):**
  - F1 (group rows clamped both ways): design "Clicking" and call 13; Task 4 `rowTarget`'s signature and `a group row
    lands inside the next finer level's band, clamped both ways`; Task 6 `a group row click lands one level in`; Task 7
    AC 3 (`data-depth` 1, zoom in `[0.1, 0.134]`).
  - F2 (`subscribed`): design "Live"; Task 5 Files (`useCanvas.ts`, `subscriptions.ts`), `subscribed follows the
    tracker and the server's refusals`, `rows of boards not subscribed say Not live`.
  - F3 (one tree): design "The aggregation tree"; Task 1 `aggregationTree`, `tileOf`, `a parent cycle ends and counts each
    board once`, the property test with cycles and unknown owners, `an unknown owner's board stands at every cut`.
  - F4 (`[30, 18, 12]`, three levels): design "Thresholds" with the arithmetic, call 8, Known limits; Task 4 `with 3
    levels, MIN_ZOOM reaches level 3 and leaving it needs 13.2 px`; Task 10's "As built".
  - F5 (board and lane jumps, Fit lane): design "Pinning a level"; Task 6 `a board view fitted below the first threshold
    lands at 0.2 …`, `Fit lane on a canvas with levels never lands on a roll-up level`.
  - F6 (replaced = hidden): design "Performance"; Task 5 Files, `a level hides …` (nodes kept hidden with identity), `a
    pinned level at Close hides the replaced boards' card nodes, relation edges and link lines`.
  - F7 (Far `keep`): design "Performance"; Task 5 `a board dropped for a level and passed again is not re-derived`.
  - F8 (`perfa-20` at 1,000): design call 15; Task 8 seeds, counts (5,750) and writer target.
  - F9 (log, replay, undo of a level): design "Pinning a level"; Task 2 `removing a level logs level: null, and replaying
    the log gives the same doc`, `a removed view with a level comes back whole on undo`, `a stored view with a malformed
    level is refused by viewErrors`.
  - F10 (read path, login off): Task 2 `src/shared/accounts.ts` and `a stored personal view with a malformed level is
    refused on read`; Task 6 `src/client/api.ts` and `a level: null patch removes the key with login off`.
  - F11 (MCP schema): Task 3 Files and `save_view's schema lists level`.
  - F12 (`BoardFigures`, `known`): plan call 15; Tasks 1 and 5.
  - F13 (owners tier, `updateRegion`, owner changes): design "Live" and Known limits; Task 5 `tile mates stay
    subscribed`; Task 10's "As built".
  - F14 (laziness, index, identity): design "Performance"; Task 1 `cardIndex`; Task 5 `nothing is derived while no cut is
    shown`, `a board change re-renders only its tile`.
  - F15 (hook order): Task 5 Files.
  - F16 (chip order): design "The level chip"; Tasks 4, 6, 7 ("Platform, Product").
  - F17 (wheel steps, fade in tests): plan calls 4 and 7; Task 7 flicker test; Task 8 crossing test.
  - F18 (culling in jsdom): Task 5 `tile nodes are plain nodes sized to their rect`; Task 7 `a tile far off screen is not
    in the DOM`.
  - F19 (tiles never stop pan or zoom): design "Performance"; Task 5 `a tile never stops the canvas moving`.
  - F20 (existing specs with levels): plan call 6; Task 5 Step 4.
  - F21 (relation cycles, a cross-department link): Task 1 `blocked follows … through relation cycles`; Task 7 setup and
    AC 2.
  - F22 (the level shown; no picker removal): design "Pinning a level" and Known limits; Task 4 `shownLevel`; Task 6
    `saving captures the level shown only when asked`; Task 10's "As built".
  - F23 (own describe blocks): plan call 7; Tasks 2 and 6.
  - F24 (the demo's walk-down): Task 9 step 3b.
- **The controller's constraints:** roles and VIEWER (design "Access", PR11-RF2, Task 7's roles tests); the frame budget
  never raised (Task 8, Global Constraints); the server the only writer and roll-ups computed in the browser, with why
  (design call 1, "Computed in the browser"); meeting gestures without a dialog (PR11-RF6); English and 24-hour times;
  the derived-view rules (PR11-RF5, Task 5); story maps and clones counted once (design call 10, Task 1 `clones are
  never counted and story maps are shown apart`, Task 7 `a card cloned into another department and a released story
  card count once`).
- **Departures from #20** (design, "Where this design departs from #20's wording" 1–8) are carried by Tasks 1, 4–6 and
  named for the controller.
- **Type consistency:** `Figures`, `ZERO_FIGURES`, `addFigures`, `TopGoal`, `ROLLUP_TOP_GOALS`, `BoardFigures`,
  `cardIndex`, `linkBlocked`, `boardFigures`, `RollUpBoard`, `AggregationTree`, `aggregationTree`, `cutsFor`,
  `cutOfLevel`, `tileOf`, `tilesAt`, `RollUpRow`, `RollUp`, `ROLLUP_MAX_ROWS`, `RollUpInput`, `rollUp`, `ViewLevel`,
  `MAX_LEVEL_DEPTH`, `levelErrors`, `cleanLevel`, `ROLLUP_BELOW`, `ROLLUP_HYSTERESIS`, `ROLLUP_FADE_MS`,
  `ROLLUP_EXIT_ZOOM`, `levelFor`, `exitZoom`, `enterZoom`, `levelLabel`, `Pin`, `shownCut`, `shownLevel`,
  `pinAfterJump`, `pinOneIn`, `ROLLUP_PAD`, `tileRect`, `replacedBy`, `tileMates`, `rowTarget`, `useRollUps`,
  `replacedNow`, `RollUpTile`, `RollUpNode`, `LevelChip`, `CanvasState.subscribed`, `CanvasState.known`, `keep`,
  `seedTree`, `ownBoard`, `placeAt`, `figuresOf`, `expectedFigures`, `zoomOutTo`, `zoomInTo`, `zoomStep` are named the
  same wherever used.
- **Values match the spec:** thresholds 30, 18 and 12 px card width (zoom 0.15, 0.09, 0.06; entered below 0.135, 0.081
  and 0.054, left at 0.165, 0.099 and 0.066), 10 % hysteresis, a 200 ms fade, the exit zoom 0.2, the 1 % landing
  margin, pad 48, 12 rows, 2 top goals, depth up to 199, `perfa` with 19 boards of 250 cards and one of 1,000 (5,750),
  offset 480.
- **Proportion:** interfaces, rules and assertions only; no function bodies.
