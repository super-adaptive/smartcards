# Phase 6 · Board tiles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zoomed out past a card width of 30 px, every board's frame drawing gives way to a read-only **board tile** of
the same footprint (title and admin on top; cards per status, internal relations per type, external links per type in
and out, blocked and top goals, a reserved chart slot). Below 18 px the boards of an area give way to the **area tile**
with the same figures summed. Both levels are reachable at `MIN_ZOOM`, pinnable, and saved in views.

**Architecture:**
- **Shared figures** (`src/shared/rollup.ts`): `boardTileFigures` per board and `areaTileFigures` per area, pure, worked
  out in the browser like `rollUp` (nothing stored).
- **Three levels** (`src/client/rollup/levels.ts`): `ROLLUP_BELOW = [30, 18]`; level 0 Boards, 1 Board tiles, 2 Areas.
  `levelFor` already walks N thresholds with hysteresis.
- **A new view level kind** `{ kind: 'boardTiles' }` beside `{ kind: 'boards' }` and `{ kind: 'rollUp', depth }`, so every
  stored `rollUp` keeps meaning Areas with no migration.
- **`useRollUps` grows board tiles**: at level 1 every drawn board is replaced by its board tile; at level 2 boards in an
  area are replaced by the area tile and the others keep their board tile. The `replaced` map, the fade and the leaving
  tiles cover both tile kinds, so frames, cards, edges, link lines and the Far layer hide exactly as they do today.
- **`BoardTileNode`** (`src/client/rollup/BoardTileNode.tsx`), a React Flow node of type `boardTile` at the frame's rect,
  reusing `RollUpNode`'s panel placement and jump context.

**Tech Stack:** TypeScript, React, `@xyflow/react`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md` §2.5. PR 11's "As built" in
`docs/superpowers/specs/2026-11-10-aggregation-design.md` (rulings still apply unless changed here). Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md`, phase 6. Branch `ur/6-board-tiles`, from `main` at `a5e66bf`.

## Rulings (pre-flight)

| # | Ruling | Why |
|---|---|---|
| B1 | `ROLLUP_BELOW = [30, 18]` px card width. Level 1 (Board tiles) entered below 27 px (zoom 0.135), left at 33 px (0.165); level 2 (Areas) entered below 16.2 px (0.081), left at 19.8 px (0.099). `MIN_ZOOM` 0.05 = 10 px reaches both. Hysteresis 10 %, fade `ROLLUP_FADE_MS` 200 unchanged. | Spec call; no zoom belongs to two bands. |
| B2 | `ViewLevel = { kind: 'boards' } \| { kind: 'boardTiles' } \| { kind: 'rollUp'; depth: number }`. `levelNumber`: boards 0, boardTiles 1, any `rollUp` depth (0 included) 2. Saving Areas still writes `rollUp` depth 1 (`AREA_LEVEL`); saving Board tiles writes `BOARD_TILE_LEVEL = { kind: 'boardTiles' }`. MCP `save_view.level`: `"boards"`, `"tiles"` (new) or a number (Areas, as today); `levelOut` returns `'boards'`, `'tiles'` or the depth. | Old saved levels meant Areas; a new kind keeps them meaning that without a migration. |
| B3 | `levels` (how many levels the canvas has): 0 with no drawn board, 1 with boards but none in an area, 2 when `areaTiles` is non-empty. `levelFor` caps at it, so a canvas without areas never enters level 2. | Board tiles need no hierarchy (spec). |
| B4 | At level 2 a board outside every area keeps its board tile; it is never drawn as a frame below 30 px unless the Boards level is pinned. | Spec: "boards in the same area give way". |
| B5 | Board tiles cover every board with a frame rect (`frames`), the unplaced row included. A tile is read-only: no frame drag, no card gestures, no context menu other than the canvas's. | Same as area tiles today. |
| B6 | Board tile figures: **statuses** in `board.statuses` order, every status (zero included), count and `pct` of `board.cards.length`; **internal** relations per type in `board.relationTypes` order, only types with a count, `pct` of all internal relations; **external** active `CanvasLink`s with one end a card this board holds (dangling ends skipped), split **out** (`from` on this board) and **in** (`to` on this board), per type in `LINK_TYPES` order, only types with a count, `pct` of the board's external total (in + out). `pct = Math.round(100 * count / total)`, 0 when total is 0. Out rows read the type's name (`Blocks`), in rows its inverse (`relationPhrase(type, 'to')`: `Blocked by`). Blocked, goals open/achieved and top goals as `boardFigures`. Clones are never counted (they aren't in `board.cards`). A story map's tile shows stories and released only. | Spec figures; phase 2's sentence semantics. |
| B7 | Area tile "same figures summed": rows per board and totals **by status role** stay (boards' status sets differ; role is the shared ground). Added: internal per type id (relations inside each board **plus** active links between two boards of the area), external in/out per type id (active links with exactly one end in the area). A type's name comes from `LINK_TYPES`, else the first board in title order that has it. | A link between two boards of one area is internal to the area. |
| B8 | Board tile layout (screen space, like the area panel via `panelPlacement`, width `min(PANEL_PX, tile width on screen)`): head (title, first admin name `+N` as `OwnerChip`; none when no admin), Status bars, Blocked and goals, Internal, External (Out / In), then the chart slot `div.board-tile-chart` (empty, `aria-hidden`, 96 px tall). Overflow is clipped at the bottom; a section with nothing reads `None`. A not-held board shows its title and `Not loaded`; a board past the subscription cap `Not live`. | Spec layout; the chart slot is reserved for later. |
| B9 | Clicks: a board tile's head and its status, internal, external and blocked rows jump to the board (a story map's Stories/Released rows and the area tile's summed Internal/External rows are plain text, no single board to jump to; `rowTarget` `board`, lands at `ROLLUP_EXIT_ZOOM` 0.2, out of every tile level); a goal row jumps to its lane as today. Area tile head now fits its boards inside the board-tile band (`exitZoom(2) * 1.01`, clamped below `enterZoom(1)`); a pinned level steps one in (`pinOneIn`: Areas → Board tiles → Boards). Modifier clicks ignored. | Spec: a figure row jumps to the board; PR 11 F1 clamp rule. |
| B10 | Level chip labels: `Boards`, `Board tiles`, `Areas`; `data-depth` is the level number (`1`, `2`), absent at 0. | One label per level. |
| B11 | Specs and demos that test frame drawing below zoom 0.135 pin the Boards level through the chip (`rollup-pin` at level 0 is impossible, so they zoom in, pin, zoom out) or stay at ≥ 0.165. | Board tiles now appear on every canvas. |

## Global Constraints

- Nothing stored: figures are derived in the browser; no command, storage or migration changes.
- p95 frame time < 50 ms in every performance spec, first attempt, never raised; `performance-aggregation` and every
  ⌘-wheel sweep to `MIN_ZOOM` (`performance.spec.ts`, `performance-canvas.spec.ts`, `performance-clones.spec.ts`,
  `performance-story-map.spec.ts`) stay green.
- A threshold crossing mounts each tile once (PR 11's eff3908 rule) — for board tiles as for area tiles.
- During a check-in walk tiles never show (level 0), as today.
- UI text in English. Exact copy: `Board tiles`, `Statuses`, `Internal`, `External`, `Out`, `In`, `Blocked`, `None`,
  `Not loaded`, `Not live`.
- Gate: `bun run lint`, `bun run typecheck`, `bun run test` (with `TEST_POSTGRES_URL`), `bun run build`, `bun run e2e`.
  Demo: `bun run demo board-tiles` at 1440×1080.

## Review Focus

1. **A view saved before this phase with `{kind:'rollUp', depth:1}`** jumps to the Areas level, not Board tiles, and
   its chip reads `Pinned: Areas`. Test in Task 2 (unit) and Task 5 (e2e, the existing depth-3 view).
2. **A canvas with boards but no areas** zoomed to `MIN_ZOOM` shows board tiles and never an Areas chip state; a canvas
   whose last area is removed while at level 2 falls back to level 1 without a frame flash. Test in Task 3.
3. **A board whose card is linked across boards and then deleted (dangling link)**: the tile's External counts drop the
   link, the other board's tile drops it too. Test in Task 1.
4. **Crossing 0.135 five times on `perfa`**: each board tile in view mounts once per pass and frames don't re-draw on
   the way back (Far layer `keep`). Test in Task 5 (performance spec).
5. **A board tile for a board past the 64-subscription cap** shows `Not live` (not zeros), and becomes live figures
   when scrolled near. Test in Task 4 (component) and Task 5 (e2e, existing cap test extended).

---

### Task 1: Board and area tile figures

**Files:**
- Modify: `src/shared/rollup.ts`
- Test: `src/shared/rollup.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ShareRow { id: Id; name: string; color: string; count: number; pct: number }
  export interface LinkShare { total: number; out: ShareRow[]; in: ShareRow[] }
  export interface BoardTileFigures extends BoardFigures {
    statuses: ShareRow[];          // [] for a story map
    internal: { total: number; types: ShareRow[] };
    external: LinkShare;
  }
  export function boardTileFigures(board: Board, links: readonly CanvasLink[], blockedByLinks: ReadonlySet<Id>): BoardTileFigures;
  export interface AreaTileFigures { internal: { total: number; types: ShareRow[] }; external: LinkShare }
  export function areaTileFigures(boards: readonly Board[], links: readonly CanvasLink[]): AreaTileFigures;
  export function sharePct(count: number, total: number): number;
  ```
  `RollUp` gains `figures: AreaTileFigures | null` (null when any board of the area isn't held). `RollUpBoard.summary`
  becomes `BoardTileFigures | null`.

- [x] **Step 1: Write the failing tests** — `boardTileFigures`: statuses for a 4-status board with counts 3/1/0/0 give
  pct 75/25/0/0 in `board.statuses` order; two `blocks` and one `relates-to` relation give internal types
  `[{id:'blocks',count:2,pct:67},{id:'relates-to',count:1,pct:33}]`; links: one active `blocks` out, one active `needs`
  in, one pending, one rejected, one dangling (card gone) → external total 2, out `[{id:'blocks',name:'Blocks',pct:50}]`,
  in `[{id:'needs',name:'Needed by',pct:50}]`; a clone of another board's card adds nothing; a story map →
  `statuses: []`, `storyMap: {stories, released}`; an empty board → every pct 0. `areaTileFigures`: two boards A, B in
  one area with an active A→B `blocks` link and an A→C link (C outside) → internal includes the A→B link, external out
  has only the A→C one.
- [x] **Step 2: Run** `bunx vitest run src/shared/rollup.test.ts` — expect FAIL (functions not defined).
- [x] **Step 3: Implement** per B6/B7; `boardTileFigures` calls `boardFigures` for the kept fields. `rollUp` fills
  `figures` from the held boards it gets through a new optional `RollUpInput.held?: (id: Id) => Board | undefined` and
  `RollUpInput.links?`.
- [x] **Step 4: Run** the same command — expect PASS; `bun run typecheck` clean.
- [x] **Step 5: Commit** `✨ feat(rollup): board and area tile figures`.

### Task 2: Three levels and the board-tile view level

**Files:**
- Modify: `src/client/rollup/levels.ts`, `src/client/rollup/pin.ts`, `src/shared/views.ts`,
  `src/server/mcp/viewTools.ts`, `src/server/mcp/schema.ts`, `src/client/canvas/views.ts` (stale `tileOf` comment)
- Test: `src/client/rollup/levels.test.ts`, `src/client/rollup/pin.test.ts`, `src/shared/views.test.ts`, the MCP view
  tool test next to `viewTools.ts`

**Interfaces:**
- Produces: `ROLLUP_BELOW = [30, 18]`; `levelLabel(level: 0|1|2)` → `'Boards' | 'Board tiles' | 'Areas'`;
  `levelNumber(level: ViewLevel): 0|1|2`; `BOARD_TILE_LEVEL`; `shownLevelNumber(...)`: `0|1|2`;
  `shownLevel(pin, level: 0|1|2): ViewLevel` (1 → `BOARD_TILE_LEVEL`, 2 → `AREA_LEVEL`); `pinOneIn`: rollUp →
  boardTiles → boards; `normalizeLevel`, `levelErrors`, `cleanLevel`, `viewShapeErrors` accept `{kind:'boardTiles'}`
  (any extra key is an error, as for `boards`).

- [x] **Step 1: Write the failing tests** — `levelFor` with levels 2: 0.14 → 1 from 0, 0.13 → 1, 0.09 from 1 → 1,
  0.08 → 2, 0.098 from 2 → 2, 0.1 from 2 → 1, 0.17 from 1 → 0; with levels 1, 0.05 → 1. `enterZoom(2) ≈ 0.081`,
  `exitZoom(2) ≈ 0.099`. `levelNumber({kind:'rollUp',depth:1}) === 2`, `levelNumber({kind:'rollUp',depth:0}) === 2`,
  `levelNumber(BOARD_TILE_LEVEL) === 1`. `pinOneIn` steps both ways. MCP `save_view` with `level:"tiles"` stores
  `{kind:'boardTiles'}` and lists back `'tiles'`; `level:1` still stores `AREA_LEVEL`.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup src/shared/views.test.ts` and the MCP test — expect FAIL.
- [x] **Step 3: Implement** per B1, B2, B10; update the "until phase 6" comments.
- [x] **Step 4: Run** again — PASS; `bun run typecheck` shows the callers that still assume `0|1` (fixed in Task 3).
- [x] **Step 5: Commit** `✨ feat(rollup): three levels and the board-tile view level`.

### Task 3: `useRollUps` with board tiles

**Files:**
- Modify: `src/client/rollup/useRollUps.ts`, `src/client/rollup/tiles.ts`, `src/client/canvas/CanvasView.tsx` (the
  hook's call, `levelsRef`, `replaced` consumers, `tileMates` use, chip `depth`)
- Test: `src/client/rollup/useRollUps.test.tsx`, `src/client/rollup/tiles.test.ts`, `src/client/canvas/rollupCanvas.test.tsx`

**Interfaces:**
- Consumes: Task 1 `boardTileFigures`, `rollUp(... held, links)`; Task 2 levels.
- Produces: `RollUps` gains `boardTiles: BoardTile[]`, with
  `BoardTile = { boardId: Id; rect: Rect; title: string; figures: BoardTileFigures | null; notLive: boolean; look; fading }`;
  `levels: 0|1|2`, `level: 0|1|2`; `replaced: ReadonlyMap<Id, string>` maps a board id to the **node id** of the tile
  that replaces it (`boardTileId(boardId)` = `board-tile:<id>` in `src/client/canvas/nodeIds.ts`, or `rollupId(areaId)`);
  `replacedAt(level, boardId)` true at level 1 for any drawn board, at level 2 as B4. `rowTarget`'s `tile` kind lands per
  B9. `tileMates` keeps the boards of every shown tile subscribed (board tiles: the board itself).

- [x] **Step 1: Write the failing tests** — hook: levels 1 for boards without areas, 2 with one; at level 1 every board
  in `frames` has a board tile and is in `replaced`; at level 2 an area's boards map to `rollup:<areaId>` and a board
  outside every area to `board-tile:<id>`; going 1 → 2 → 1 sets leaving tiles during the cut render (each tile mounted
  once per crossing, counted as the existing test does); removing the last area at level 2 lands on level 1 with every
  board still replaced (no frame flash). `rollupCanvas.test.tsx`: `startPin={BOARD_TILE_LEVEL}` at zoom 0.5 shows board
  tiles; chip label `Pinned: Board tiles`.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup src/client/canvas/rollupCanvas.test.tsx` — expect FAIL.
- [x] **Step 3: Implement**; figures cached per board in the existing `WeakMap`, keyed also by the `links` array.
- [x] **Step 4: Run** again plus `bun run typecheck` — PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): board tiles replace frames past 30 px`.

### Task 4: `BoardTileNode` and the summed area tile

**Files:**
- Create: `src/client/rollup/BoardTileNode.tsx`, `src/client/rollup/ShareBars.tsx` (one bar row list, used by both tiles)
- Modify: `src/client/rollup/RollUpNode.tsx` (Internal and External sections from `rollUp.figures`),
  `src/client/canvas/BoardFrame.tsx` (export `OwnerChip`), `src/client/canvas/CanvasView.tsx` (`nodeTypes.boardTile`,
  board tile nodes at z `ROLLUP_Z`, row clicks through `RollUpJumpContext`), the roll-up stylesheet
- Test: `src/client/rollup/BoardTileNode.test.tsx`, `src/client/rollup/RollUpNode.test.tsx`

**Interfaces:**
- Consumes: Task 3 `BoardTile`, `JumpRow`; `PeopleContext` for the admin name.
- Produces test ids: `board-tile-<boardId>` (root, class `board-tile look-* fading-*`), `board-tile-head-<boardId>`,
  `board-tile-admin-<boardId>`, `board-tile-status-<boardId>-<statusId>`, `board-tile-internal-<boardId>-<typeId>`,
  `board-tile-out-<boardId>-<typeId>`, `board-tile-in-<boardId>-<typeId>`, `board-tile-blocked-<boardId>`,
  `board-tile-goal-<boardId>-<valueCardId>`, `board-tile-chart-<boardId>`, `board-tile-not-live-<boardId>`; every
  figure row carries `data-count` and `data-pct`. Area tile: `rollup-internal-<areaId>-<typeId>`,
  `rollup-out-<areaId>-<typeId>`, `rollup-in-<areaId>-<typeId>`.

- [x] **Step 1: Write the failing tests** — renders the B8 sections in order with the Task 1 fixture's values and
  copy; `None` for an empty section; admin `Ann +1` for two admins, no admin chip for none; a click on a status row
  calls the jump with `{kind:'board', boardId}`, a goal row with `{kind:'goal', …}`, a ⌘-click calls nothing; not
  held → `Not loaded` and no figure rows; `notLive` → `Not live`; story map → stories and released only. Area tile
  renders summed Internal/External.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup` — expect FAIL.
- [x] **Step 3: Implement**; the panel reuses `panelPlacement` and the zoom-step store read of `RollUpNode` (extract a
  shared hook `usePanelPlacement` in `src/client/rollup/panel.ts` rather than copying it).
- [x] **Step 4: Run** again, `bun run typecheck`, `bun run lint` — PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): board tile and summed area tile`.

### Task 5: End to end, performance, docs, demo, gate

**Files:**
- Create: `e2e/board-tiles.spec.ts` (access project, the aggregation world), `e2e/demo/board-tiles.demo.ts`
- Modify: `e2e/aggregation.spec.ts` (level numbers, l.229 "no other level yet", depth-3 view → `Pinned: Areas`),
  `e2e/performance-aggregation.spec.ts` (`AREA_ZOOM` 0.07, sweep depths `[null,'1','2']`, a second crossing test for
  board tiles at 0.135/0.165 counting board tile mounts, area crossing at 0.081/0.099), any other spec B11 touches;
  docs: spec §2.5 "As built in UR6", aggregation design note pointing to it, `CLAUDE.md` Status (PR 11 paragraph),
  roadmap phase 6 ticks
- Test: the above

- [x] **Step 1: Write `e2e/board-tiles.spec.ts`** — at 0.12 every board shows `board-tile-*` and no `board-frame-*`
  is visible; Acme (no area) still a board tile at 0.07 while Product's boards are one area tile; status, internal and
  external `data-count`/`data-pct` match the seeded world; a card set to Done by another session updates the tile
  live; a new cross-board link updates both boards' External; a status row click lands at zoom ≥ 0.2 on that board
  with frames visible; pin Board tiles from the chip, save a view, reload, jump → `Pinned: Board tiles`; a viewer sees
  the same tiles.
- [x] **Step 2: Run** `bunx playwright test --project=setup` then `bunx playwright test e2e/board-tiles.spec.ts
  e2e/aggregation.spec.ts` — fix until green.
- [x] **Step 3: Update the performance spec**, run `bunx playwright test --project=performance` — every spec green on
  the first attempt (no retries).
- [x] **Step 4: Demo** `bun run demo board-tiles` (zoom out over Meridian Freight: frames → board tiles → area tiles,
  a row jump back in, pin and save a view); check the video plays.
- [x] **Step 5: Docs** per Files; tick the roadmap; full gate (`lint`, `typecheck`, `test` with Postgres, `build`,
  `e2e`) green.
- [x] **Step 6: Commit** `✅ test(rollup): board tiles end to end, demo and docs`.
