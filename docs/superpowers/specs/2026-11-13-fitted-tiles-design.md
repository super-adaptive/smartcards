# Fitted roll-up tiles and blocking lines

Status: designed on 2026-11-13 with the owner, on main at `ecb3fd8` (user-review phase 6, board tiles, landed). It
replaces how the two kinds of roll-up tile lay out their content (the area tile of PR 11 and the board tile of UR6) and
adds blocking lines between tiles. Figures, levels, thresholds, jumps, pins and views stay as built
(`2026-11-10-aggregation-design.md`, the user-review design's "As built in UR6" under 2.5). Prototype the owner reviewed:
a private page (area tiles only; a throwaway page, not this design's code).

Marked **(owner)** below: decided by the owner in the conversation. Marked **(call)**: decided by the designer, with the
reason; the owner can overturn any of them.

## Intent and the why

The Far roll-up levels are for **higher management**: they need progress and status at a glance and, above all, where the
blockers are **(owner)**. Today both tiles draw a panel whose text is a constant 360 px wide on screen while the tile
shrinks with the zoom, so the panel is cropped and scrolls inside small tiles: an area tile at zoom 0.05 showed only
"+ 3 more", and a board tile on Meridian at 0.12 (about 70 px tall) shows two status rows. The owner called it
contrived. This design makes every tile show only what fits at its size on screen, always meaningful, never cropped, and
shows blocking between tiles as lines, so the question "who is waiting on whom" is answered without reading.

## Goals

1. Every tile's content fits inside the tile at every zoom of its level: nothing cropped, no scroll bar, no text past
   the border **(owner)**.
2. Every tile stays meaningful down to the deepest zoom: at the least, how far along it is and whether anything is
   blocked **(owner)**.
3. Area tiles show **board strips**: the area's total first (% done, number blocked), then one strip per board
   **(owner)**.
4. Blocking between tiles is drawn as **one red dotted line per pair of tiles**, never one per link, with arrowheads at
   the waiting tile that **scale with the zoom** **(owner)**, at both roll-up levels **(owner)**.

## Non-goals

- New figures, except one derived from them: **% done** (section 2). Every other number is one the tiles already compute
  (`boardTileFigures`, `areaTileFigures`, `rollUp`).
- Changing levels, thresholds, hysteresis, the level chip, pins, `View.level`, or where a click jumps.
- Filling the board tile's chart slot (still empty, as UR6 left it).
- Lines for relations inside one board, or for `relates-to` and other non-blocking link types.

## Anti-goals (a failure even if it works)

- A tile whose content is cut off, scrolls, or overlaps its neighbour.
- Lines that turn the canvas into a web: one line per link, or lines for every link type.
- Panning or zooming that gets slower: the performance budget (p95 frame time under 50 ms, `performance-aggregation`)
  holds unchanged, and a failing budget means fixing the cause.
- Hiding blockers to make things fit: blocked is the last thing a tile gives up.

## Constraints

- One React Flow canvas; tiles are nodes (`CanvasView.tsx`), read-only, `pointer-events: none` except their buttons.
- jsdom has no layout, so anything that depends on measuring the page can't be unit tested.
- The text size on screen stays constant (14 px body, as today) at every zoom; only what is shown changes.
- Up to 64 live boards (the subscription cap); a board that isn't live has no figures and no links.
- Everything in English; the performance specs never retry.

## Approaches

How a tile decides what fits:

1. **Measure in the page** (what the prototype did): render the richest layout, read `scrollHeight`/`scrollWidth`,
   step down until nothing overflows. Exact for any text, but it reads layout on every zoom step for every tile (layout
   thrash on a zoom sweep with 20+ tiles), and it can't be unit tested.
2. **A pure layout function** (chosen, **call**): each layout is a list of rows of fixed height in screen px, with a
   minimum width; text never wraps and truncates with an ellipsis. `pickLayout(kind, content, widthPx, heightPx)` returns
   the richest layout whose rows fit. No reads from the page, cheap enough to run on every zoom step, unit testable, and
   it fits by construction. Cost: row heights are fixed, so a layout can't adapt to unusually long text other than by
   truncating it.
3. **Scale the content to the tile** (a fixed layout drawn in flow units, shrinking with the zoom): fits by
   construction but the text becomes unreadable exactly when management looks at it. Rejected.

Tile shape: area tiles become **4:3 boxes** rather than the bounding box of their boards **(owner)**. Board tiles first
kept their frame's footprint (a call); on 2026-11-20 the owner changed that **(owner)**: a tall board became a tall, thin
tile with mostly white under its figures, and short boards became strips showing only a bar. Board tiles are now 4:3
boxes too, with a minimum size, and overlapping board tiles are pushed apart instead of shrunk (section 1).

## Design

### 1. Tile geometry

- **The tile replaces the area** at the Areas level, as in the prototype the owner approved: while an area's tile is
  shown, the area node (its outline, tint and title band) is hidden like the frames under it, and the tile carries the
  area's colour as its border and the area's title just above it. Areas with no tile (no placed boards) stay drawn.
- **Area tile:** a 4:3 rectangle with the same surface as today's tile rect (`tileRect`: the area's frames' bounding box
  grown by `ROLLUP_PAD`), centred on that rect's centre. A large area still reads as large.
- **Board tile (owner, 2026-11-20):** a 4:3 rectangle with the same surface as its frame, centred on the frame's
  centre, like the area tile. It is never smaller than what its title and its status counts need: the smallest layout
  that shows the Statuses section (`no-external` for a main board, `story-full` for a story map, `not-loaded` while the
  board isn't held), measured at the zoom the Board tiles level is entered at (`enterZoom(1)`, a card 27 px wide, half
  a zoom step under for the stepped zoom). A smaller tile grows about its centre, keeping 4:3, until it holds that
  layout. **(owner, 2026-11-20)**: compact tiles won over statuses at every zoom of the level. Sized for the level's
  least zoom (0.081), a small board's tile was about 7 times its frame's area and pushed far from it; so further out
  (e.g. Fit canvas on the owner's canvas at 0.12) a small tile steps down its layouts and may drop its Statuses section.
- **Overlap between board tiles (owner, 2026-11-20): pushed apart, never shrunk.** Overlapping board tiles move away
  from each other at full size along the axis that needs the shorter move, sharing it, until a gap of two borders
  (`PUSH_GAP`) is left (`pushApart` in `geometry.ts`, pairs in input order, so the same input gives the same result).
  A board tile therefore no longer always sits centred on its frame. The owner chose this over "the minimum wins and
  the overlap stays" and over "shrink to half", which on the owner's canvas left two small boards placed close together showing a
  bar only.
- **Overlap at the Areas level:** the area tiles shrink apart among themselves as before (about their centres, same
  factor, down to half; past that the later tile in tree order lies on top) **(call)**. Then each board tile of a board
  outside every area starts where it sits at the Board tiles level and is pushed clear of the area tiles (their title
  bands included) and of the other board tiles; area tiles do not give way to board tiles **(call)**, so a board tile
  keeps its size between the two levels and never grows as the zoom goes out.
- Both are computed in flow units once per layout of the canvas (frames or areas changing, and for board tiles the
  rows their minimum counts: statuses, up to two open goals, the board's kind), not per pan or zoom.

### 2. Fitted content

- The content box of a tile is its inner rectangle (inside the border). When the tile is larger than the pane, the box is
  the part of the tile in view, placed by `usePanelPlacement` as today; the layout is then picked for
  `min(tile size, pane size minus insets)`, so panning across a large tile never changes the layout.
- `pickLayout` runs on the tile's size in screen px at the stepped zoom (`ZOOM_STEP` 1.05), so a zoom sweep re-picks only
  when the step changes. The tile records the layout it picked as `data-layout="<name>"` (tests read it).
- **% done** is `done / (cards − dropped)` from the board's `Figures`, rounded down to a whole percent, in one shared
  function next to `boardFigures` **(call)**: dropped work is neither progress nor work left. An area adds its boards'
  figures first (`addFigures`, story maps apart, as its totals already do), so every card weighs the same. A tile with no
  counted cards shows "–" instead of a percentage.
- Row heights and the font are screen constant, written in flow units as `px / steppedZoom`, as today. Every row has a
  fixed height and `white-space: nowrap; overflow: hidden; text-overflow: ellipsis` on its text. `overflow: hidden` on
  the box stays as a safety net only.
- Exact row heights, minimum widths and paddings are the builder's; the layout lists, their order and what each row
  holds are not.

### 3. Area tile layouts, richest first

Every layout leads with the **area total**: % done and a red "N blocked" pill (the pill only when N > 0). Boards are
ordered by **blocked, most first, then title** **(call)**: management looks for blockers, and when rows are cut the
blocked boards are the ones left. Story maps come last and only in the two richest layouts.

1. **Full, with links:** layout 2 plus the area's Internal and External rows (UR6 B7), non-zero types only.
2. **Full:** per board its full name on one line, then "N blocked · P% done", then its status bar; a story map shows
   "R of S stories released".
3. **One line per board:** name, "N blocked", "P%" on one line, then the bar.
4. **Short:** name and a red count dot on one line, then the bar; no story maps.
5. **Bars:** one bar per board with a red dot when blocked; the header shows "P%" and a red count dot.
6. **Total:** "P%", the red count dot and one bar for the area.
7. **One bar:** the area's bar and a red dot when blocked.

- An area with one board doesn't repeat its numbers: its board row shows only the name and the bar **(call)**.
- Layouts 2 and 3 may cut rows: they show as many boards as fit, at least three, then "+ n more" **(call)**. Layouts 4
  and 5 show every board or don't fit. "Not live" (count in the header) and "Not loaded" rows stay as today in layouts
  1 to 3; below that they are dropped.
- The header jumps one level in and a board row to its board, as today (`JumpRow`, `rowTarget`).

### 4. Board tile layouts, richest first

Priority, highest first: title, % done and blocked, status bar, top goals, statuses, External, Internal, chart slot
**(call)**: the order management reads in.

1. **Full:** head (title, admin chip, Not live), summary line ("P% done · N blocked · goals O open, A achieved") and the
   status bar, top goals (up to `ROLLUP_TOP_GOALS`), Statuses rows, External (Out, In), Internal, the chart slot.
2. Layout 1 without the chart slot.
3. Layout 2 without Internal.
4. Layout 3 without External.
5. Head, summary line and bar, top goals.
6. Head, summary line and bar.
7. **Compact:** title (truncated), bar and a red count dot.
8. **Bar:** the bar and a red dot when blocked.

- A story map's tile: head, stories, released; then head and "R/S released"; then the title alone.
- `figures === null`: head and "Not loaded".
- Every row that jumps today still jumps (head and figure rows to the board, a goal to its lane).

### 5. Blocking lines

**Which links count.** A link counts when `linkBlocked` would count it: an active `blocks` or `needs` canvas link
(`waitingOn` gives the direction), both cards on held boards and neither closed (role done or dropped). A new shared
function, next to `linkBlocked` in `src/shared/rollup.ts`, returns those links as `{ blockerBoard, blockerCard,
waitingBoard, waitingCard }`, so the rule lives in one place.

**Which tiles they join.** Each end's board maps to the tile that shows it at the current level: its board tile at the
Board tiles level; at the Areas level its area's tile, or its own board tile when it is outside every area (UR6 B4).
Links whose ends map to the same tile are dropped. The rest are grouped by **unordered pair of tiles**: one line per
pair, an arrowhead at each tile that waits (both ends when they block each other) **(owner)**.

**How a line looks.**
- Red (`--blocked`), dotted, round caps, from the edge of one tile to the edge of the other along the line between their
  centres, stopping a few px short of each border.
- The stroke width and the dot spacing are screen constant (2.5 px, a dot every 6 px).
- The arrowhead is sized in flow units, so it grows and shrinks with the zoom like the tiles **(owner)**: 90 flow units
  (8 px at 0.09, 13.5 px at 0.15) with a 3 px floor on screen so it never vanishes.
- Lines are drawn in one SVG layer in flow coordinates under the tiles (and above any area or frame still drawn), so a pan moves them
  with the canvas at no cost; they fade in and out with the tiles of their level.

**What it says.** Hovering a line shows a small card: "Technology blocks Commercial (3)", then up to five "blocking card →
waiting card" pairs and "+ n more", for each direction. A line has no click action **(call)**: the two tiles it joins
already jump to their boards.

**Test ids.** `rollup-line-<tileA>--<tileB>` (tile ids sorted), with `data-waits="<tile ids>"` and `data-count`.

**Boards that aren't live.** A board past the subscription cap is still held, with figures that may be stale; its tile
says "Not live". Its links count like any other held board's (the same data as its tile's "N blocked", and what
`linkBlocked` already does) **(call)**, and the hover card adds "<board> is not live; this may be out of date". A board
the browser doesn't hold has no links, so its lines are missing.

**Limits.** A board that is a frame (not a tile) at the current level has no lines.

### 6. What goes away

- The screen-constant 360 px panel in both tiles (`PANEL_PX`), its scrolling, `MIN_WIDTH`/`MIN_HEIGHT`/`KEEP_TOP` as
  sizing rules (placement of a tile larger than the pane stays), and the aggregation design's known limit "a small tile
  shows only its first rows; the rest scroll".
- The e2e checks tied to the panel: the panel-height assertion in "a pinned level zoomed in keeps the panel in the
  viewport" (the head-in-view part stays), and the panel parts of the UR6 board-tile layout tests.

## Testing

- **Unit:** `pickLayout` for both kinds across sizes (every layout reachable; the richest that fits is chosen; nothing
  picked is taller or wider than its box); the area tile geometry (4:3, same surface, centred; the overlap shrink and its
  floor); the blocking-links function (blocks and needs directions, inactive, closed and deleted cards, boards not held)
  and the grouping per tile pair at both levels, including a board outside every area.
- **e2e (access project):** at several zooms of each level on a seeded world, every tile's content box has no overflow
  (`scrollHeight <= clientHeight`, `scrollWidth <= clientWidth`), and `data-layout` steps down as the zoom goes out; the
  lines expected for the world exist with the right `data-waits`, at both levels, and disappear when the blocking card is
  set done. Update `aggregation.spec.ts` and `board-tiles.spec.ts` for the removed panel.
- **Performance:** `performance-aggregation.spec.ts` keeps its budgets with the lines drawn (seed it with cross-board
  blocking links) and counts no extra tile mounts per crossing.
- `bun run demo aggregation` and `bun run demo board-tiles` record the new look.

## Left to the builder

Row heights, minimum widths, paddings, the hover card's component and styling (existing tokens), the exact shrink
algorithm (as long as it is deterministic and keeps centres), how layouts are declared in code, and the plan's task
split. The roadmap entry for this work (a phase between UR6 and UR7 highlighting) is added with the plan.

## As built

Built on `feat/area-tile-strips` (tasks 1 to 10 of `docs/superpowers/plans/2026-11-13-fitted-tiles.md`). Figures,
levels, thresholds, jumps, pins and views are as before.

**What changed from the design as written.**

- Empty board-tile sections are left out instead of reading "None". The layout size does not measure them, so a tile
  with nothing to say in a section gets a richer layout.
- Area tiles carry no goals and no 12-row cap. The layouts in section 3 hold neither. Rows are cut by what fits, and the
  last line reads "+ n more".
- `RollUpInput.areas` and `RollUpTile` gained `color`. The area tile's border takes the area's colour, and nothing else
  supplied it.
- The bar layout gives way in a tile smaller than it measures (`barFit`): the padding and bar height shrink with the box.
- The admin chip in a board tile's head row has line-height 1.3, so it fits the 22 px row.
- Fit canvas fits what will be drawn at the zoom it lands on (`planFit`, `src/client/rollup/canvasFit.ts`). It fits
  what the level shown draws (at a roll-up level its tiles, plus any frame or area no tile replaces); when that fit lands
  at a coarser level (from Boards or Board tiles to Areas) it fits that level's tiles instead, under a ceiling just below
  the zoom that enters the level, so the hysteresis cannot keep the finer one. At the level shown the ceiling is just
  below the zoom that leaves it, so Fit canvas cannot take you back to Boards. Two steps at most, no loop. A pinned level
  has no ceiling and fits what it draws. Opening a canvas by link (`?canvas=`) is the same fit, at once. The area level's
  geometry is one pure function (`areaLevelLayout` in `tiles.ts`), worked out whatever level is shown, so the tiles and
  the fit cannot diverge. At the area level the fit keeps the title's height on screen free at the top of the pane
  (`fitTopPx`), so the top title stays in view. e2e: `aggregation.spec.ts`, "a link open and Fit canvas, from any level, fit the tiles of the level they land at".
- The area's title above its tile is part of the overlap rule: of two stacked tiles, the lower one's title band (13 px
  text at line height 1.25 and a 3 px gap, `AREA_TITLE` in `geometry.ts`) must clear the upper one too. The band never
  shrinks, and it is sized in flow units for the least zoom a tile is drawn at (`MIN_ZOOM`, half a zoom step under for
  the stepped zoom), so it is clear at every zoom of the level and the shrink still runs once per layout. Stacked tiles
  shrink a little more for it. e2e: "an area’s title above its tile stays clear of the tile stacked above it".
- In the `line` layout a board's row leaves "Not live" to the header's count, as section 3's "Not live (count in the
  header)" reads; the full layouts, whose figures sit on their own line, keep the row mark. The header's % done never
  shrinks: its not-live count truncates first. `MIN_W.line` is 200, measured in Chromium for the worst case ("100% done"
  with a three-digit pill in the header; a name stub, "123 blocked" and "100%" in a row; `fit.test.ts`). `full` and
  `full-links` share that header, so their minimum is 200 too (they were 160 and 180, which cut a three-digit blocked
  pill in a one-board area: blocked is the last thing a tile gives up).
- In the bar layout, a board tile's jump button and an area tile's total button hold only the bar, so the board's or the
  area's title is their accessible name and tooltip.

**Departures in the tests.** The e2e zooms below 0.05 are replaced, because 0.05 is the least zoom the canvas allows.
The cross-area pair in e2e is Product and Acme's board tile, not two area tiles, because the world allows no other.

**Known limits.**

- On the `perfa` canvas the tiles need about 810 px at the least zoom of 0.05 in a 720 px pane, so the top ones are cut.
- A board tile in the compact or bar layout does not say "Not live". The spec ranks content by priority and says nothing
  for the smallest layouts. This is an open question for the owner.
- A tile larger than the pane in one direction only keeps its box at its own edge in the other.
- The minimum width of each layout (`MIN_W`) ignores content.


## As built: board tile shape (2026-11-20)

Built on `fix/board-tile-shape` after the owner looked at a real canvas at the Board tiles level (section 1 holds the rules).

- Geometry: `boardTileRect` (4:3, grown to the minimum), `BOARD_TILE_MIN_ZOOM`, `pushApart` and `PUSH_GAP` in
  `src/client/rollup/geometry.ts`; `boardMinLayout` in `fit.ts`; `boardMinContent`, `boardTileMin`,
  `boardTileLevelLayout` and the reworked `areaLevelLayout` in `tiles.ts`. The minimum is read from the board itself
  (its statuses, up to two open goals, story map or brainstorm), not from its figures, so a card changing status never
  moves a tile.
- `useRollUps` exposes `boardTileLevel` beside `areaLevel`; Fit canvas fits it at the Board tiles level (it used to fit
  the frames there, when the tiles sat on them). A second fit that lands one level coarser than it fitted is kept.
- Area tiles no longer shrink against board tiles: board tiles are pushed clear of them instead.
- Seen on a copy of that canvas: a large board is a 4:3 tile with every section, and two small ones, whose frames
  nearly touch, are pushed apart instead of shrunk to a bar.
- Known limit (unchanged): Fit canvas fills the pane edge to edge, so the floating toolbar can cover the top tile's
  title row at the Board tiles level.
- Tests: `geometry.test.ts` (`pushApart`), `tiles.test.ts` (board tile geometry, minimum, both levels),
  `useRollUps.test.tsx`; e2e `aggregation.spec.ts` checks Acme's board tile after a re-fit (at 0.5 it is now off
  screen) and zooms to 1 for "a tile larger than the pane".
