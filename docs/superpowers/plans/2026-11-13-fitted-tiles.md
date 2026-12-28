# Fitted Roll-up Tiles and Blocking Lines Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Both roll-up tile kinds show only what fits their size on screen (never cropped), area tiles become 4:3 board strips that replace their area, and blocking between tiles is drawn as one red dotted line per pair of tiles.

**Architecture:** Two pure modules decide everything: `src/client/rollup/fit.ts` picks a tile's layout from its content and its box in screen px (fixed row heights, minimum widths), and `src/client/rollup/lines.ts` groups blocking links into one line per pair of tiles. `useRollUps` computes tile rects (4:3, shrunk apart) and lines; the tile components render the picked layout with fixed-height rows; `CanvasView` hides area nodes under their tiles and draws lines in one SVG layer in flow coordinates.

**Tech Stack:** TypeScript, React, `@xyflow/react`, Vitest (jsdom), Playwright, bun.

**Spec:** `docs/superpowers/specs/2026-11-13-fitted-tiles-design.md`

## Global Constraints

- Text on a tile is screen constant (14 px body, as today), written in flow units as `px / steppedZoom`; the stepped zoom uses `ZOOM_STEP` 1.05.
- Every tile's content fits its box at every zoom of its level: nothing cropped, no scroll bar, no text past the border. Text never wraps; it truncates with an ellipsis.
- % done = `floor(100 * done / (cards − dropped))`; "–" when `cards − dropped` is 0. An area adds its boards' figures first (story maps apart).
- Lines: red `--blocked`, dotted, round caps, stroke 2.5 px and a dot every 6 px on screen, stopping 6 px short of each tile's border; arrowheads 90 flow units with a 3 px floor on screen, at each waiting tile.
- Lines count only active `blocks`/`needs` links with both cards on held boards and neither closed (role done or dropped), one line per unordered pair of tiles; links inside one tile are dropped.
- Area tile overlap: shrink about their centres, never below 0.5 of their size; board tiles never shrink.
- Performance: p95 frame time under 50 ms in `performance-aggregation.spec.ts`; the performance specs never retry; a failing budget means fixing the cause.
- Keep existing test ids where the element still exists (`rollup-tile-`, `rollup-totals-`, `rollup-row-board-`, `rollup-goal-`, `board-tile-*`).
- Everything in English; commits are Conventional Commits with emoji, body explains why, ending with the session's `Claude-Session:` line, no Co-Authored-By.

## Review Focus

- A 60-character board or area name with no spaces: truncated with an ellipsis, the tile keeps its layout (Task 4, Task 5 tests).
- An area with 15 boards: the bar layouts don't fit (every board or nothing), the cut layouts show at least three boards and "+ n more", and a tiny tile falls back to the area total (Task 3 test).
- A board with no cards, or only dropped cards: "–", never "NaN%" or "0%" (Task 1 test).
- Two areas blocking each other both ways, plus a link inside one area: one line with two arrowheads, nothing for the inner link (Task 7 test).
- The window resized while a level is shown: tiles re-pick their layout for the new pane (Task 4 test).

---

### Task 1: % done and blocking links in the shared roll-up

**Files:**
- Modify: `src/shared/rollup.ts` (next to `linkBlocked` and `boardFigures`)
- Test: `src/shared/rollup.test.ts`

**Interfaces:**
- Produces: `pctDone(f: Figures): number | null`; `interface BlockingLink { linkId: Id; blockerBoard: Id; blockerCard: Id; waitingBoard: Id; waitingCard: Id }`; `blockingLinks(links: readonly CanvasLink[], boardOf: (id: Id) => Board | undefined): BlockingLink[]`. `linkBlocked` is rewritten on top of `blockingLinks` with unchanged output.

- [x] **Step 1: Write the failing tests** in a `describe('pctDone')` and a `describe('blockingLinks')`:
  - `pctDone({...ZERO_FIGURES, cards: 14, done: 3})` → `21`; `{cards: 10, done: 2, dropped: 2}` → `25`; `{cards: 3, dropped: 3}` → `null`; `ZERO_FIGURES` → `null`; `{cards: 3, done: 2}` → `66` (floor, not round).
  - `blockingLinks`: a `blocks` link A→B with both cards open gives `{blockerBoard: A, waitingBoard: B}`; a `needs` link A→B gives `{blockerBoard: B, waitingBoard: A}`; pending, rejected, `relates-to`, a closed blocker, a closed waiting card, a deleted card and a board `boardOf` doesn't return each give `[]`.
  - Existing `linkBlocked` tests stay green unchanged.
- [x] **Step 2: Run** `bunx vitest run src/shared/rollup.test.ts` — expect the new tests to FAIL (`pctDone is not a function`).
- [x] **Step 3: Implement** `pctDone` and `blockingLinks` (reuse `waitingOn` and `isClosedStatus`); make `linkBlocked` map `blockingLinks` output to `Map<waitingBoard, Set<waitingCard>>`.
- [x] **Step 4: Run** `bunx vitest run src/shared/` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): % done and the blocking links behind blocked counts`.

### Task 2: 4:3 area tiles, shrunk apart

**Files:**
- Create: `src/client/rollup/geometry.ts`, `src/client/rollup/geometry.test.ts`
- Modify: `src/client/rollup/useRollUps.ts` (where `RollUpTile.rect` is set from `tileRect`), `src/client/rollup/useRollUps.test.tsx`

**Interfaces:**
- Consumes: `tileRect(boardIds, frames): Rect | null` (`tiles.ts`), board tile rects (`BoardTile.rect`, the frame).
- Produces: `areaTileRect(base: Rect): Rect`; `shrinkApart(items: readonly { id: string; rect: Rect; fixed: boolean }[], minScale = 0.5): Map<string, Rect>`; `RollUpTile.rect` is now the 4:3, shrunk rect; new `RollUps.tileRects: ReadonlyMap<string, Rect>` keyed by tile node id (`rollup:<areaId>`, `board-tile:<boardId>`) for every tile of the current level.

- [x] **Step 1: Write the failing tests** in `geometry.test.ts`:
  - `areaTileRect({x: 0, y: 0, w: 1200, h: 300})`: `w / h` = 4/3, `w * h` = 360000, centre (600, 150).
  - `shrinkApart` with two overlapping shrinkable rects: no overlap after; each keeps its centre; both scaled by the same factor; a rect that doesn't overlap is returned unchanged; a `fixed` rect never changes and the shrinkable one moves off it by shrinking only; two rects with the same centre stop at `minScale` 0.5 (overlap accepted); the result is identical for the same input (deterministic).
  - In `useRollUps.test.tsx`: at the area level, an area tile's rect is 4:3 and `tileRects` holds it under `rollup:<areaId>`, and the board tile of a board outside every area under `board-tile:<boardId>`.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup/geometry.test.ts src/client/rollup/useRollUps.test.tsx` — expect FAIL.
- [x] **Step 3: Implement** `areaTileRect`, `shrinkApart` (any deterministic algorithm that keeps centres; iterate pairs in input order until stable), and use them in `useRollUps` for the area level's tiles with the level's board tiles as `fixed` items. Compute rects once per change of frames or areas, not per zoom.
- [x] **Step 4: Run** `bunx vitest run src/client/rollup/` — expect PASS (update `tiles.test.ts` only where it asserted the old area tile rect).
- [x] **Step 5: Commit** `✨ feat(rollup): area tiles are 4:3 boxes, shrunk apart instead of overlapping`.

### Task 3: The layout picker

**Files:**
- Create: `src/client/rollup/fit.ts`, `src/client/rollup/fit.test.ts`

**Interfaces:**
- Produces:
  - `interface Box { w: number; h: number }` (screen px).
  - `type AreaLayout = 'full-links' | 'full' | 'line' | 'short' | 'bars' | 'total' | 'bar'` (richest first, as in the spec's section 3).
  - `type BoardLayout = 'full' | 'no-chart' | 'no-internal' | 'no-external' | 'goals' | 'summary' | 'compact' | 'bar'`; `type StoryLayout = 'story-full' | 'story-line' | 'story-title'` (spec section 4).
  - `interface AreaFitContent { boards: number; storyMaps: number; linkRows: number; solo: boolean }`; `interface BoardFitContent { loaded: boolean; story: boolean; topGoals: number; statuses: number; externalRows: number; internalRows: number }`.
  - `AREA_LAYOUTS: readonly AreaLayout[]`, `BOARD_LAYOUTS: readonly BoardLayout[]`, `STORY_LAYOUTS: readonly StoryLayout[]`.
  - `ROW_PX` (exported constants, values the builder's: head, summary, line, bar, goal, status, section head, more, chart slot = 96, padding, gap) and `MIN_W` per layout.
  - `areaLayoutSize(layout: AreaLayout, c: AreaFitContent, rows: number): Box`; `pickAreaLayout(c: AreaFitContent, box: Box): { layout: AreaLayout; rows: number }` (`rows` = boards shown; `full` and `line` may cut to `>= 3` rows plus a "+ n more" row; `short` and `bars` show every board or don't fit; story maps only in `full-links`, `full`).
  - `boardLayoutSize(layout: BoardLayout | StoryLayout, c: BoardFitContent): Box`; `pickBoardLayout(c: BoardFitContent, box: Box): BoardLayout | StoryLayout | 'not-loaded'`.

- [x] **Step 1: Write the failing tests:**
  - Sweep `w` 40–600 and `h` 30–450 in steps of 10 for three area contents (`{boards: 1, solo: true}`, `{boards: 2, storyMaps: 1, linkRows: 4}`, `{boards: 15, linkRows: 6}`): the picked layout's `areaLayoutSize` is `<=` the box in both dimensions, and the next richer layout (when there is one) does not fit at any `rows` it allows. Same sweep for board contents `{statuses: 5, topGoals: 2, externalRows: 3, internalRows: 2}`, a story map and `loaded: false`.
  - Every layout in `AREA_LAYOUTS` and `BOARD_LAYOUTS` is picked somewhere in the sweep; `{w: 1, h: 1}` picks `'bar'` for both kinds.
  - 15 boards: `'short'` and `'bars'` are never picked when their full size doesn't fit; a picked `'full'` or `'line'` has `rows >= 3`; a box too small for 3 rows of `'line'` and for every board in `'bars'` picks `'total'` or `'bar'`.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup/fit.test.ts` — expect FAIL.
- [x] **Step 3: Implement** `fit.ts`: sizes are sums of `ROW_PX` rows plus padding and gaps; pickers walk the layouts richest first.
- [x] **Step 4: Run** `bunx vitest run src/client/rollup/fit.test.ts` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): pick a tile's layout from what fits its box`.

### Task 4: The fitted box and the area tile

**Files:**
- Modify: `src/client/rollup/panel.ts` (`usePanelPlacement` → `useFitBox`; drop `PANEL_PX` as a width), `src/client/rollup/RollUpNode.tsx`, `src/client/rollup/RollUp.css`
- Test: `src/client/rollup/panel.test.ts`, `src/client/rollup/RollUpNode.test.tsx`

**Interfaces:**
- Consumes: `pickAreaLayout`, `ROW_PX`, `Box` (Task 3); `pctDone` (Task 1); `RollUpTile.rect` (Task 2).
- Produces: `useFitBox(rect: Rect, panel: RefObject<HTMLElement | null>): { zoom: number; box: Box }` — `zoom` the stepped zoom; `box` = `min(inner tile size, pane size minus the insets)` in px at the stepped zoom, so it changes only on a zoom step or a pane resize; the panel element is still placed imperatively with `panelPlacement` for a tile larger than the pane, its width the inner tile width (no 360 px cap). `BoardTileNode` uses it too (Task 5).

- [x] **Step 1: Write the failing tests:**
  - `panel.test.ts`/`RollUpNode.test.tsx`: a tile of 200×150 px at the step renders `box` 194×144 (inner, 3 px border each side); a tile larger than the pane gives `box` = pane minus insets and stays the same across a pan (no render, as the existing "follows the viewport without a render" test); a pane resize changes `box`.
  - `RollUpNode.test.tsx`: the node carries `data-layout` equal to `pickAreaLayout(...)` for its box; layout `full` shows `rollup-totals-<areaId>` with "21% done" and "8 blocked", one `rollup-row-board-<id>` per board ordered most blocked first then title, and the story map row last; `bars` shows no board titles; a solo area's row has no "blocked" text; a board with 60 characters and no spaces renders inside an element with `text-overflow: ellipsis` and the same `data-layout`; the area title renders above the tile; an area whose boards have only dropped cards shows "–" where the percentage goes; in `full` and `line` a not-live board adds "N boards not live" to the header and a board not held shows a "Not loaded" row.
  - Remove assertions tied to the old panel (font steps of the 360 px panel, `maxHeight (800-56-72)/0.5`).
- [x] **Step 2: Run** `bunx vitest run src/client/rollup/panel.test.ts src/client/rollup/RollUpNode.test.tsx` — expect FAIL.
- [x] **Step 3: Implement** `useFitBox` and the area tile: render the rows of the picked layout with heights from `ROW_PX` (in flow units `px / zoom`), the tile border in the area's colour, the title above. Header jumps one level in, rows to their board, as today.
- [x] **Step 4: Run** `bunx vitest run src/client/rollup/` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): the area tile shows board strips fitted to its box`.

### Task 5: The board tile

**Files:**
- Modify: `src/client/rollup/BoardTileNode.tsx`, `src/client/rollup/ShareBars.tsx` (only if rows need fixed heights), `src/client/rollup/RollUp.css`
- Test: `src/client/rollup/BoardTileNode.test.tsx`

**Interfaces:**
- Consumes: `useFitBox` (Task 4), `pickBoardLayout`, `ROW_PX` (Task 3), `pctDone` (Task 1).

- [x] **Step 1: Write the failing tests:** `data-layout` equals `pickBoardLayout(...)` for the box; `full` renders, in order, the head (title, admin chip, Not live), the summary "P% done · N blocked · goals O open, A achieved" with the bar, top goals, Statuses, External (Out, In), Internal, `board-tile-chart-<id>`; `summary` renders only head and summary; `compact` renders the title, bar and a red count dot; a story map renders `story-full`/`story-line`/`story-title`; `figures === null` renders "Not loaded"; jump buttons keep their test ids. Replace the old `translate(9px, 53px)` assertion with the inner-rect placement from `useFitBox`.
- [x] **Step 2: Run** `bunx vitest run src/client/rollup/BoardTileNode.test.tsx` — expect FAIL.
- [x] **Step 3: Implement** the layouts with fixed-height rows from `ROW_PX`.
- [x] **Step 4: Run** `bunx vitest run src/client/rollup/` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): the board tile shows what fits, blockers before detail`.

### Task 6: The tile replaces its area

**Files:**
- Modify: `src/client/rollup/useRollUps.ts` (new `RollUps.areasReplacedNow: ReadonlySet<Id>`: areas whose tile has finished fading in), `src/client/canvas/CanvasView.tsx` (`areaNodes` get `hidden: true` for those areas)
- Test: `src/client/canvas/rollupCanvas.test.tsx`, `src/client/rollup/useRollUps.test.tsx`

**Interfaces:**
- Consumes: `RollUps.replacedNow` timing (same fade rule), `RollUpTile.areaId`.
- Produces: `RollUps.areasReplacedNow`.

- [x] **Step 1: Write the failing tests:** at the area level, after the fade, the area node of an area with a tile is hidden and its title is not rendered twice; an area with no placed boards stays drawn; leaving the level shows the area again.
- [x] **Step 2: Run** `bunx vitest run src/client/canvas/rollupCanvas.test.tsx src/client/rollup/useRollUps.test.tsx` — expect FAIL.
- [x] **Step 3: Implement** `areasReplacedNow` alongside `replacedNow` and hide the area nodes in `CanvasView`.
- [x] **Step 4: Run** `bunx vitest run src/client/` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): an area's tile replaces the area while it shows`.

### Task 7: Blocking lines

**Files:**
- Create: `src/client/rollup/lines.ts`, `src/client/rollup/lines.test.ts`, `src/client/rollup/BlockingLines.tsx`
- Modify: `src/client/rollup/useRollUps.ts` (new `RollUps.lines: TileLine[]`), `src/client/canvas/CanvasView.tsx` (render `BlockingLines` in a `ViewportPortal` below the tile nodes), `src/client/rollup/RollUp.css`
- Test: `src/client/rollup/lines.test.ts`, `src/client/canvas/rollupCanvas.test.tsx`

**Interfaces:**
- Consumes: `blockingLinks`, `BlockingLink` (Task 1); `RollUps.replaced` (board → tile node id) and `RollUps.tileRects` (Task 2).
- Produces: `interface TileLine { id: string; a: string; b: string; waits: string[]; links: BlockingLink[] }` (`a < b`, node ids; `id` = `${a}--${b}`); `tileLines(blocking: readonly BlockingLink[], tileOf: (boardId: Id) => string | undefined): TileLine[]`; `lineEnds(a: Rect, b: Rect, gap: number): { x1: number; y1: number; x2: number; y2: number }`; `ARROW_FLOW = 90`.

- [x] **Step 1: Write the failing tests** in `lines.test.ts`:
  - Three links Technology → Commercial and one Commercial → Finance give two lines; `waits` is `['rollup:commercial']` and `['rollup:finance-risk']`; `links.length` 3 and 1.
  - Links both ways between Operations and Technology give one line with `waits` holding both ids.
  - A link between two boards of the same area gives no line; a board with no tile (`tileOf` undefined) gives no line.
  - `lineEnds` of two side-by-side rects starts 6 units right of the left rect's right edge and ends 6 units left of the right rect's left edge, on the centre line.
  - `rollupCanvas.test.tsx`: at the area level a `rollup-line-rollup:<a>--rollup:<b>` element exists with `data-waits` and `data-count`; at the board-tiles level the line joins `board-tile:` ids; the arrowhead's marker size is `max(3 / zoom, 90)` flow units; hovering the line shows "Technology blocks Commercial (3)" with at most five card pairs and "+ n more", and a not-live board adds "<board> is not live; this may be out of date".
- [x] **Step 2: Run** `bunx vitest run src/client/rollup/lines.test.ts src/client/canvas/rollupCanvas.test.tsx` — expect FAIL.
- [x] **Step 3: Implement** `tileLines`, `lineEnds`, `RollUps.lines` (computed from `blockingLinks(links, boardOf)` and `replaced`, only while a level is shown), and `BlockingLines`: one SVG in flow units; per line a dotted path (`stroke-width` and `stroke-dasharray` divided by the zoom so they stay screen constant), a transparent wide hit path, and `marker-start`/`marker-end` arrowheads at waiting tiles with `markerUnits="userSpaceOnUse"`; fades with the tiles; the hover card is an absolutely placed element in the pane. No click action.
- [x] **Step 4: Run** `bunx vitest run src/client/` — expect PASS.
- [x] **Step 5: Commit** `✨ feat(rollup): one red dotted line per pair of tiles that block each other`.

### Task 8: Browser tests

**Files:**
- Modify: `e2e/aggregation.spec.ts`, `e2e/board-tiles.spec.ts` (and their world builders if the world needs links)

- [x] **Step 1: Write the failing tests:**
  - For each of zooms 0.13, 0.11, 0.09 (board tiles) and 0.075, 0.06, 0.045, 0.035 (areas): every `[data-layout]` tile's content box has `scrollHeight <= clientHeight` and `scrollWidth <= clientWidth`, and `data-layout` never gets richer as the zoom goes out.
  - The world has a cross-area `blocks` link and one each way between two other areas: at the area level `rollup-line-…` exist with the expected `data-waits`; at the board-tiles level the board-pair lines exist; setting the blocking card to done removes the line.
  - A board with a 60-character name keeps its tile free of overflow.
  - Replace the panel-height assertion in "a pinned level zoomed in keeps the panel in the viewport" with: the head is in view and the tile's content does not overflow; drop board-tile assertions tied to the 360 px panel.
- [x] **Step 2: Run** `E2E_PORT_OFFSET=100 bunx playwright test e2e/aggregation.spec.ts e2e/board-tiles.spec.ts` — expect the new tests to FAIL before Tasks 4–7 are in (if run on top of them, expect PASS and check one fails when `pickAreaLayout` is forced to `'full'`).
- [x] **Step 3: Fix** what the browser shows (row heights that differ from `ROW_PX` are the usual cause).
- [x] **Step 4: Run** the same command — expect all PASS.
- [x] **Step 5: Commit** `✅ test(rollup): tiles fit at every zoom and blocking lines in the browser`.

### Task 9: Performance

**Files:**
- Modify: `e2e/performance-aggregation.spec.ts` and its seeding (`scripts/seed-demo.ts --boards` or the spec's own setup) to add cross-board blocking links between areas.

- [x] **Step 1:** Seed blocking links so lines are drawn during the measured gestures; keep the tile-mount count assertion per crossing.
- [x] **Step 2: Run** `bun run build && E2E_PORT_OFFSET=100 bunx playwright test e2e/performance-aggregation.spec.ts --project performance` — expect every gesture p95 under 50 ms and the mount counts unchanged. A failure is fixed at its cause (e.g. memoise `tileLines`, avoid re-picking layouts per frame), never by raising a number.
- [x] **Step 3: Commit** `✅ test(rollup): measure the area level with blocking lines drawn`.

### Task 10: Docs and demos

**Files:**
- Modify: `docs/superpowers/specs/2026-11-13-fitted-tiles-design.md` (an "As built" section: departures, known limits), `docs/superpowers/specs/2026-11-10-aggregation-design.md` (mark the 360 px panel and "a small tile scrolls" limit as replaced, pointing to the new design), `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (a "Phase 6b · Fitted tiles and blocking lines" entry between phase 6 and phase 7, checkboxes ticked as built), `CLAUDE.md` (the PR 11 paragraph: fitted layouts, 4:3 area tiles that replace the area, blocking lines), `README.md` if it describes the roll-up panel.

- [x] **Step 1:** Write the docs above.
- [x] **Step 2: Run** `bun run demo aggregation` and `bun run demo board-tiles` — expect both videos to record without errors; look at one frame of each at the area level.
- [x] **Step 3: Run** the full gate: `bun run lint && bun run typecheck && bun run test` — expect all green.
- [x] **Step 4: Commit** `📝 docs(rollup): fitted tiles and blocking lines, as built`.
