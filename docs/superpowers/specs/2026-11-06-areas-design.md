# Areas (PR 3, #11)

Status: designed on 2026-11-06 for PR 3 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 2
(`canvas/02-multi-board-canvas`). It refines the "Areas (PR 3)" section of `2026-11-05-canvas-of-boards-design.md`
and follows its "As built in PR 2". Vision: `2026-10-28-smartcards-design.md` §14. Nobody was available for
questions; every open point is decided under "Calls made" with why and what it costs if wrong, and marked
**(call N)** where it is used.

## Intent

A canvas with a dozen boards needs a way to say "these boards belong together here": the payments domain, the
platform teams, this quarter's discovery. An **area** is that: a tinted rectangle on the canvas with a title, a
description and the column look (a Lucide icon or a small logo, and a soft tint), holding one or more boards. It
decides *where* boards are, never who owns them (that is a cluster, PR 4). Moving an area carries its boards with it;
dropping a board into an area makes the area grow around it. The title stays readable when the whole canvas is in view,
so a facilitator can say "now the platform area" in a room of twenty.

Nothing inside a board changes. Lanes, cards, columns, the check-in and the meeting gestures work as before.

## The model

```ts
// src/shared/areas.ts
interface Area {
  id: Id;
  title: string;                 // 1–120 characters after trim
  description?: string;          // up to 2,000
  icon?: string;                 // one of COLUMN_ICONS; never together with image
  image?: string;                // isColumnImage: png/jpeg/webp data URL ≤ 48 KB, never SVG
  color?: ColumnTint;            // the column tints
  x: number; y: number;          // top-left, canvas pixels, integers within ±MAX_PLACEMENT
  width: number; height: number; // integers, at least AREA_MIN_W × AREA_MIN_H
}
interface AreaRect {
  areaId: Id; x: number; y: number; width: number; height: number;
  expected?: { x: number; y: number; width: number; height: number }; // inverses only: the rect the change produced
}
```

- `CanvasDoc.areas` order carries no meaning: areas never overlap, and undoing `area.remove` appends the area at the
  end (replay does the same, so the result is deterministic).

- `CanvasDoc.areas: Area[]`. `readCanvasDoc` reads a doc without `areas` as `[]`, so PR 1/2 docs open unchanged.
- A board is in at most one area: `placements[boardId].areaId`, which until now had to be `null`. An unplaced board
  (the row `placementOf` lays out) is never in an area.
- Areas don't overlap each other. A placed board outside every area (a *loose* board) doesn't overlap an area. A
  board in an area lies inside it with a margin. **(call 9)**
- Geometry **(call 10)**: `AREA_PADDING = 48` (left, right, bottom and below the title band), `AREA_TITLE_H = 64`
  (the title band at the top), `AREA_MIN_W = 480`, `AREA_MIN_H = 320`, new areas `NEW_AREA_W = 1900` ×
  `NEW_AREA_H = 1100` (one default board fits), at most `MAX_AREAS = 64` per canvas.
- **Fit.** `areaFit(rect, members)` is the smallest rectangle that contains `rect` and every member frame grown by
  `AREA_PADDING` on the left, right and bottom and by `AREA_TITLE_H + AREA_PADDING` on top. Areas grow, in the same
  change, when a board is put into them; they never shrink on their own **(call 7)**.
- **Shown rect.** A member board can grow through its own lanes, and board writes never wait on the canvas. The client
  draws an area as `areaFit(stored, current member frames)`; the stored rect catches up at the next placement into
  it or resize of it (an `area.move` carries no rect, so it doesn't). Overlap checks use stored rects and stored board sizes, as PR 2's frames do. **(call 8)**

Ids: generated on the server (`ctx.newId`, a UUID) when `area.add` names none; a given id matches
`^[A-Za-z0-9_-]{1,64}$` and is unique on the canvas **(call 23)**. Areas are per canvas, like everything in the canvas
doc.

## Commands

All are canvas commands (`CanvasCommand`), applied by `applyCanvasCommand` and logged in the canvas change log with
their actor. `CanvasApplyContext` gains `newId: () => Id`. As in PR 2, `ctx.replay` (the file backend's log replay and
the client's live replay) skips every check that depends on boards and sizes; for that, **every resolved command carries
the area rectangle it produced**, so replay applies it verbatim and never re-fits **(call 5)**.

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `area.add { area: { id?, title, description?, icon?, image?, color?, x, y, width, height }, boardIds?, boardsInside? }` | Adds the area. Title, look and size rules above; `MAX_AREAS`; a given id must be new. Each of `boardIds` must be placed and loose; they join the area and it is fitted around them. With `boardsInside: true` (the undo of `area.remove`) each of them must still have its top-left corner inside the given rect **(call 18)**. It may not overlap another area or a loose board that isn't joining. | `id` filled in, the fitted rect, `boardIds` sorted (or absent), `boardsInside` as sent | `area.remove { areaId }` |
| `area.update { areaId, patch: { title?, description?, icon?, image?, color? } }` | One area, only the touched keys; `null` clears `description`, `icon`, `image`, `color`; an icon replaces a logo and the other way round (as `zone.update`). A patch setting both an icon and a logo is refused (a look holds one, as a column does). Other keys are refused. | the applied patch (title trimmed) | `area.update` with the old values of the touched keys (`null` for absent ones, `image` included when an icon cleared it) |
| `area.move { areaId, x, y }` | Moves the area to (x, y) (rounded) and every member board by the same delta, in this one change. The moved area (stored rect) may not overlap another area or a loose board; members move unchecked **(call 17)**. | rounded | `area.move` to the old x, y |
| `area.resize { areaId, x, y, width, height }` | Sets the rectangle; members stay where they are. Refused when it wouldn't contain `areaFit` of its members, is below the minimum, or overlaps another area or a loose board. Used by "Fit to boards" and MCP. **(call 7)** | rounded | `area.resize` to the old rect |
| `area.remove { areaId }` | Removes the area; its boards stay exactly where they are, loose. Never refused for having boards. | as sent | `area.add` with the whole old area, `boardIds` = its members then and `boardsInside: true` (both absent with no members) |
| `canvas.placeBoard { boardId, x, y, areaId?, areaRects? }` (PR 2, extended) | `areaId` missing or `null`: the board is loose and may not overlap an area **(call 4)**. `areaId` set: the area exists and the frame's top-left corner (the title bar's origin, the placement's x, y) lies inside its stored rect (before growth) **(call 3)**; the area is fitted around its members including this board, and the grown area may not overlap another area or a loose board. `areaRects` (sent by undo: at most 2, one per area, distinct ids) are applied to the areas they name, whichever area the board ends in, before the board moves; a rect with `expected` is applied only while its area's rect still equals `expected`, otherwise that area keeps its current rect. Once the board has left or joined, each named area is re-fitted to its members and the target area, if it is another one, is fitted around its members. So an undo never cuts off a board that joined since and never reverts someone else's move or resize **(call 6)**. Every area that changed may not overlap another area or a loose board. Frame overlap as in PR 2. | `areaId` always present; `areaRects` = the final rect of each area that changed, sorted by id (absent when none) | the old placement with its old `areaId`, plus `areaRects` = each changed area's old rect with `expected` = its new one; or `canvas.unplaceBoard { boardId, areaRects? }` |
| `canvas.unplaceBoard { boardId, areaRects? }` (PR 2, extended) | Removes the placement (and so the membership). `areaRects` as above. | `areaRects` as above | the old placement, with its `areaId` and `areaRects` as above |

Errors are `CommandError` with stable phrases. The client maps these to its notices:

- `would overlap board "<id>"` (a board frame, or an area meeting a loose board: `area "<id>" would overlap board "<id>"`);
- `would overlap area "<id>"` (`board "<id>" would overlap area "<id>"` for a loose drop, `area "<id>" would overlap
  area "<id>"` for a move, resize, add or growth);
- `board "<id>" is not inside area "<id>"` (the top-left rule; also an undo of `area.remove` whose member has left);
- `area "<id>" must hold its boards` (a resize);
- `board "<id>" is in area "<id>"` (an `area.add` board, or the undo of `area.remove`, whose board has joined another
  area);
- `not_found` (code) for an unknown area or board: `area "<id>" not found`, `board "<id>" is not on canvas "<id>"`.

Agent- and MCP-facing phrases, shown as the server's message: `a canvas holds at most 64 areas`,
`area "<id>" already exists`, `board "<id>" has no placement`, `area "<id>": has both an icon and an image`,
`area field "<key>" cannot be patched`, `areaRects must be a list of at most 2 area rects`,
`a placement changes at most 2 areas`, and the validation messages of `areaErrors`. MCP-only phrases:
`area "<ref>" not found on canvas "<id>"`, `area "<ref>" is ambiguous; use its id`, `canvas "<id>" not found`,
`managing the canvas needs a SUPERADMIN (the server admin role)`, `title is required to create an area`, `x and y must be given together`,
`x and y are required`, `boards must be an array of board ids`, `<key> must be a number`,
`boards only applies when creating an area; use place_board`, and `send position or size (x, y, width, height) and
text (title, description, icon, image, color) in separate calls` (a `set_area` edit is one canvas command, so atomic).
`place_board` sends hand-made growth `areaRects` (with `expected`) only for the default point it computes; given x and y
outside the area get `is not inside area`.

`placementOf(doc, boards)` now starts the unplaced row `UNPLACED_GAP` right of the rightmost placed frame **or area**,
top-aligned with the topmost of both, so the row never runs through an area.

The placement names both modules use (`BoardPlacement`, `BoardFrameSize`, `MAX_PLACEMENT`, `UNPLACED_GAP`,
`frameRectOf`) move to a leaf module, `src/shared/framePlacement.ts`, that imports only `layout.ts`; `canvas.ts` and
`areas.ts` both import from it, and `areas.ts` imports `canvas.ts` for types only, so there is no runtime cycle.
Shared helpers in `src/shared/areas.ts`: `areaRectOf(area): Rect`, `areaFit(rect, members): Rect`,
`areaMembers(doc, areaId): Id[]`, `areaAt(doc, point): Area | null` (the area whose stored rect contains the point),
`areaAround(frames: Rect[]): Rect` (the fitted rect of some boards, at least the minimum), and
`freeAreaSpot(doc, frames, centre, size): { x, y }`: the rect centred on `centre` when it meets no frame (unplaced row
included) and no area, else at the left edge of everything, `UNPLACED_GAP` below the lowest frame or area
**(call 14)**. The look rules move to `lookErrors(label, look)` in `src/shared/columns.ts`, used by both columns and
areas with the column messages unchanged.

## Concurrent edits (Review Focus 1)

Card positions are relative to their lane and lanes to their board; a board's place is only its placement in the
canvas doc. An area move is a canvas change and a card drag is a board change: different documents, different queues,
so both land, always.

- **On the screen of the person dragging the card:** the `canvas.change` moves the area node; its frames are its child
  nodes and the cards are the frames' children, so the board moves under the pointer while the card stays under it
  (React Flow keeps a dragged node at the pointer and converts to the new parent position on the next move). The drop
  is computed against the board's origin at drop time, so the card lands where it was dropped *on its board*.
- **On the screen of the person moving the area:** the remote card change re-renders that card inside its frame; the
  area drag is unaffected.
- **Two canvas edits at once** (someone drops a board into an area that someone else just moved or resized) are ordered
  by the canvas queue. A drop whose frame's top-left corner is no longer inside the named area is refused (`is not inside area`),
  and that client puts the frame back with a notice. Nothing is half-applied: a canvas command is one commit.
- A remote move of an area I'm dragging is ignored on my screen until my drop answers, as PR 2 does for frames.

## Client

- **Nodes.** Each area is a React Flow node `area:<areaId>` of type `area`, at its stored x, y, sized to its shown
  rect, drawn below the frames. Member frames are its child nodes (`parentId`), positioned relative to it; loose
  frames stay top-level. Node order: areas, frames, cards. Moving an area therefore moves its boards and their cards
  with no extra work **(call 11)**.
- **Look.** A soft tint fill (the column tint tokens, never as strong as a status colour) and a light border; a title
  band 64 px high with the icon or logo (24 px) and the title; the description is the band's tooltip. Only the title
  band takes the pointer; a press anywhere else in an area pans, as on a frame's margin.
- **At every zoom the title is DOM** in the area node, so it is sharp and testable. Its font is 28 flow px, but never
  under 14 screen px: `max(28, 14 / zoom)` flow px. When that is taller than the band it is bottom-aligned to the
  band and rises above the area's top edge, so it never covers a board. Long titles end in an ellipsis at the area's
  width. **(call 12)**
- **Minimap and Fit canvas** include the areas: the minimap draws their tints under the frames, and `canvasBounds`
  covers frames and areas, so Fit canvas shows every area title.
- **Moving an area:** drag its title band (only for those who may manage the canvas, never during a check-in walk).
  Letting go sends one `area.move`: one logged change, one undo step. While the answer is out the area stays where it
  was dropped; a refusal puts it back with a 5 s notice.
- **Boards in and out:** while a board's frame is dragged, the area under its top-left corner is highlighted
  (`.area.drop-target`). Letting go sends one `canvas.placeBoard` with that `areaId` (or `null` on open canvas). The
  area grows in the same change. Dropping a board over an area with its top-left corner outside is refused before sending.
- **One rule on both sides:** the client checks every area and frame drop by running `applyCanvasCommand` on its copy
  of the doc with the stored board sizes, and sends only what passes. This replaces PR 2's own overlap loop in
  `frameDrop`. **(call 15)** Notices (5 s, the canvas toast of PR 2) **(call 16)**:
  - `would overlap board` → "Boards can't overlap";
  - `would overlap area` when the drop was loose (`areaId` null) → "Drop a board inside an area or clear of it";
  - `would overlap area` otherwise (an area move, a resize, or growth into a neighbour) → "Areas can't overlap";
  - `is not inside area` → "That area has moved";
  - anything else → the server's message.
- **"+ Area"** sits in the toolbar after the canvas switcher, for those who may manage the canvas. It adds "New area"
  (1900 × 1100) at `freeAreaSpot` around the view's centre and opens its editor with the title selected. **(call 14)**
- **Area editor:** a click (not a drag) on the title band opens a popover, not a dialog, with the column editor's look
  and parts: title, description, icon picker, logo upload or remove, tint swatches, plus "Fit to boards" (one
  `area.resize` to `areaAround` its members; disabled with none) and "Delete area" (never refused; it says "Its N
  boards stay where they are"). Every change is sent at once, so ⌘Z undoes each one. Fields being typed in keep the
  typed text; the others follow remote changes. The look fields and the badge are extracted from the column editor and
  shared (`LookFields`, `LookBadge`). **(call 13)**
- **Undo** holds area commands as canvas entries (PR 2's stack). During a check-in walk areas don't move and ⌘Z
  leaves canvas entries with PR 2's notice "Boards don't move during a check-in". **(call 24)**
- **Permissions:** without `canManageCanvas` an area has no drag, no editor and no "+ Area"; its tooltip still shows
  the description. Login off, everyone may, as for placements today. **(call 1)**
- **Not live badge:** not in this PR **(call 20)**.

## REST, MCP and storage

- **REST:** no new route. `GET /api/canvases/:id` returns `areas`; `POST /api/canvases/:id/commands` takes the new
  commands under `manageCanvas`; `GET /api/canvases/:id/changes` logs them.
  A `canvas.placeBoard` or `canvas.unplaceBoard` sent with a hand-made `areaRects` effectively resizes an area, so it
  needs `manageCanvas` as well, on REST, MCP and live alike (a plain placement keeps what placement needs); PR 5
  formalises this when `manageBoard` arrives.
- **MCP** (every tool takes an optional `canvas`; without it the tool works on `default`, or for `place_board` on the
  board's own canvas) **(call 19)**:
  - `get_canvas { canvas? }`: name, description, areas (look without the image data, `has_image` instead, plus their
    board ids) and every board's placement and area. A read tool.
  - `set_area { canvas?, area?, title?, description?, icon?, image?, color?, x?, y?, width?, height?, boards? }`:
    without `area` it creates one (title required; at `x`/`y` if given, else around `boards` if given, else at
    `freeAreaSpot` around the canvas origin), with `area` (id or exact title) it edits the look and text, and resizes
    when `x`, `y`, `width` or `height` is given.
  - `move_area { canvas?, area, x, y }`, `remove_area { canvas?, area }`.
  - `place_board { board, canvas?, area?, x?, y? }`: `area` is an area id or title, or `null` to take the board out;
    left out, the board keeps its current area. With an area and no x/y, the board goes right of the area's rightmost
    member (or at its content's top-left when empty), 96 px apart, top-aligned, and the area grows.
  - Writes need `manageCanvas` under login, like REST. The instructions text says what an area is.
  - After `is not inside area` (someone moved the area meanwhile) an agent reads `get_canvas` again and retries.
- **Storage:** none of the backends changes. Areas live in the canvas doc's JSON (`canvas.json` for files, the
  `state` column for SQLite and Postgres, Supabase being Postgres) and their commands in the canvas log, which the
  file backend replays past `canvas.json`'s version (with a `newId` that throws: resolved commands need none).
  `migrate-storage` copies canvas docs and logs verbatim, so it carries areas without a change; its test proves it.
  **(call 22)**

## Non-goals

- Known limitation: editing an existing area (its title band opens the editor) is a pointer gesture; there is no keyboard route to it. "+ Area" is a button and opens the editor of the area it adds.
- Area admins or any per-area role (stage 4 non-goal; SUPERADMIN only).
- Nested areas, areas across canvases, a board in two areas.
- A resize handle on the canvas (explicit "Fit to boards" and MCP only).
- Areas as a scope for views (PR 6) and for free linking (PR 8): this PR only gives them stable ids to point at.
- Cards across boards (still PR 9).

## Calls made

1. **Only a SUPERADMIN manages areas** (#11's proposal): until PR 5 that is `can(role, 'manageCanvas')`, the server
   `admin`; login off, everyone. *Why:* the stage-4 design lists area admins as a non-goal, and PR 5 already gives
   `manageCanvas` to SUPERADMIN alone. *Cost if wrong:* area admins need a `manageArea` action and a member list per
   area; the commands don't change.
2. **Putting a board into or out of an area is `canvas.placeBoard`**, not an area command, even though it may grow the
   area; it needs what placement needs (`manageCanvas` now, `manageBoard` from PR 5). *Why:* one drag is one command
   and one undo step. *Cost if wrong:* from PR 5 a board ADMIN could enlarge an area by dropping a board at its edge;
   PR 5 can require `manageCanvas` whenever `areaId` changes or `areaRects` is sent.
3. **Membership is decided by the frame's top-left corner** (the title bar's origin): a board belongs to the area
   that contains it, and the area then grows to fit the whole board. Checked on the client and again on the server
   against the stored rect before growth. *Why:* areas grow only to fit, so a second board placed beside the first
   has its centre outside a fitted area; the top-left corner lands inside as soon as you drop the board's title bar
   in the area, and a drop someone else's area move made stale is still refused cleanly. (Ruled after the pre-flight
   scan, finding F4; the centre rule made dropping a second board in impossible.) *Cost if wrong:* a board dropped
   with its title bar just inside an area's edge makes it grow a lot, which ⌘Z takes back in one step.
4. **`areaId` left out of `canvas.placeBoard` means loose**, one meaning for the command; MCP `place_board` keeps the
   current area when `area` is left out. *Why:* the PR 2 command and its inverses stay valid. *Cost if wrong:* a REST
   caller re-placing a board without `areaId` takes it out of its area (and is refused if it lies over the area).
5. **Resolved commands carry the area rects they produced** (`areaRects`, one per changed area: a move between areas
   can change two), and replay applies them verbatim. *Why:* growth depends on
   board sizes that change; replay (file log, live clients) must not. *Cost if wrong:* slightly larger log entries.
6. **Undoing a drop restores the area's old rect only while the area is still at the rect that drop produced**, then
   re-fits it to the members still in it; if someone has moved or resized the area since, it keeps its current rect
   and only grows to fit its members. *Why:* undo should take back the growth but never cut off a board that joined
   since, nor revert another person's edit of the area (as columns never overwrite simultaneous edits). *Cost if
   wrong:* after such a mix the area ends larger than before the drop, which is harmless.
7. **Areas never shrink on their own; `area.resize` is a fifth command** (beyond the four the roadmap names), used by
   "Fit to boards" and MCP. No resize handle. *Why:* an explicit, reversible shrink; a simple drag surface.
   *Cost if wrong:* someone wanting a bigger empty area must drop a board in or use MCP; a handle can send the same
   command later.
8. **A board growing through its own lanes doesn't grow the stored area**; the client draws the area around it and
   the stored rect catches up at the next placement into it or resize of it. *Why:* board writes never wait on the canvas
   (as PR 2 decided for frames). *Cost if wrong:* an area can be drawn over a neighbour until someone moves one.
9. **Overlap rules:** areas never overlap each other; loose placed boards never overlap an area; members lie inside.
   Unplaced boards aren't checked, but their row now starts right of every area. *Why:* the stage-4 design's rule,
   and a board must be clearly in or out. *Cost if wrong:* none known.
10. **Geometry:** padding 48 (frames use 48), title band 64, minimum 480 × 320, new 1900 × 1100, at most 64 areas,
    titles 1–120 and descriptions up to 2,000 (as canvases). *Why:* matches the frames; 64 bounds the canvas doc,
    which is rewritten on every canvas commit and may hold a 48 KB logo per area (about 3 MB worst case).
    *Cost if wrong:* a constant to change; validation reads it.
11. **Area nodes are React Flow parent nodes of their boards' frames.** *Why:* moving an area moves boards and cards
    with no code, exactly as frames carry cards. *Cost if wrong:* dragging an area full of 1,000-card boards updates
    every descendant per frame; if `performance-canvas.spec.ts` fails, the drag moves only the area node (a ghost)
    and the members follow on drop.
12. **Area titles are DOM at every zoom**, at least 14 screen px, rising above the area when larger than its band.
    *Why:* at most 64 of them; sharp text; an e2e can measure it. *Cost if wrong:* at extreme zoom-out a title can
    overlap the area above it; a cap on the font is a one-line change.
13. **The area editor reuses the column popover**, opened by a click on the title band, with the look fields
    extracted into `LookFields`/`LookBadge`; no ◀/▶; delete never refused. *Why:* the ticket asks for the column look,
    and removing an area loses nothing. *Cost if wrong:* a shared component to fork if the two looks diverge.
14. **"+ Area" sits in the toolbar after the canvas switcher** and adds at the view's centre when free, else below
    everything. *Why:* "+ Lane" and "+ Column" live there. *Cost if wrong:* the toolbar is the focused board's, so a
    canvas with no boards can't add an area from the UI (MCP and REST can).
15. **The client dry-runs `applyCanvasCommand`** before sending a drop, instead of a separate overlap loop. *Why:* one
    rule, no drift between client and server. *Cost if wrong:* none; the server still decides.
16. **Notice texts** as listed under Client, shown in PR 2's 5 s canvas toast. *Why:* short, say what to do.
17. **`area.move` checks only the area's stored rect;** members move by the delta unchecked. *Why:* members lie inside
    the area by construction. *Cost if wrong:* a member that outgrew its area may overlap a neighbour after a move
    (drawn overlapping until moved).
18. **Undoing `area.remove` re-adds the area with the boards it had**; if one of them has since joined another area
    or has left the old rect (its top-left corner outside it, `is not inside area`), the undo is refused with its
    notice; a member that only grew through its lanes comes back and the area grows around it. *Why:* undo must not
    silently drop members, nor re-add an area stretched over the canvas.
19. **MCP gets `get_canvas`, `set_area`, `move_area`, `remove_area` and `place_board`, each with an optional
    `canvas`.** *Why:* agents arrange canvases too, and the roadmap gives MCP the optional `canvas`. *Cost if wrong:*
    five more tools to maintain.
20. **The "Not live" badge for boards past the 64-subscription cap is deferred**, to PR 11 (aggregation), where 20+
    boards in view become normal. *Why:* areas don't change how many boards are in view, and PR 2's
    "Not live: <reason>" board error already covers denied boards. *Cost if wrong:* until then, a board in view past
    the cap shows no hint that it is stale. *Built in PR 11 for roll-up rows only:* a tile's rows for boards outside
    `CanvasState.subscribed` say "Not live" (aggregation design call 12); on frames the hint stays deferred.
21. **`BoardController.tsx` is split first, with no behaviour change**, and the frame-move code of `CanvasView.tsx`
    moves into `useCanvasMoves.ts`, which areas then extend. *Why:* the PR 2 review deferred it, and area moves share
    that code. *Cost if wrong:* one more refactor commit to review.
22. **No storage change:** areas ride in the canvas doc and log on every backend; `migrate-storage` is only tested.
    *Why:* PR 1 stored the doc whole. *Cost if wrong:* none.
23. **Area ids** are server UUIDs, or a given `^[A-Za-z0-9_-]{1,64}$` unique on the canvas. *Why:* as card and
    column ids. *Cost if wrong:* none.
24. **Areas don't move during a check-in walk**, as boards don't (PR 2). *Why:* the walk's camera stops are worked out
    from where boards are.

## Testing

- **Shared:** `src/shared/areas.test.ts` (fit, `areaAt`, `areaAround`, `freeAreaSpot`) and `src/shared/canvas.test.ts`
  (each command's validation, inverse undoing exactly, replay of `resolved` with no boards giving the same doc, growth,
  the top-left rule, undo after a second board joined, `areaRects` naming a different area than the target (two areas changing),
  undo after someone else moved the area,
  a refused undo of `area.remove`, `readCanvasDoc` giving `areas: []`).
- **Storage:** `describeCanvasContract` (areas survive commit and reopen on file, SQLite, Postgres); `file.test.ts`
  (a log ahead of `canvas.json` replays area commands); `migrate.buntest.ts` (areas and their log copy).
- **Server:** `app.test.ts` (commands, 400 on an overlap, a stale drop refused after an area move, 403 without
  `manageCanvas` under login), `mcp.test.ts` (the five tools).
- **e2e:** `e2e/areas.spec.ts`, including Review Focus 1 with two browser contexts; `e2e/access.spec.ts` (an editor
  sees areas but can't change them); `e2e/performance-canvas.spec.ts` with an area round two 1,000-card boards,
  dragged at Far and Mid within the 50 ms p95 budget.

## As built in PR 3

Where building decided something the sections above leave open or say differently:

- **Membership is the frame's top-left corner** (call 4, as already worded), and the area then grows to fit the board.
- **Resolved placements carry `areaRects`** (the final rects, at most 2 entries, sorted by id); their inverses carry each
  old rect with `expected` (the rect the change produced), as do MCP's hand-made growth rects (the rect as read). Replay
  sets each verbatim, so it needs no boards or sizes. An undo restores an area's old rect
  only when its current rect still equals the one the drop produced; otherwise it keeps the current rect, so an undo
  never reverts another person's move or resize. A change touching two areas (a board leaving one for another) is valid.
- **A hand-made `areaRects`** on `canvas.placeBoard` or `canvas.unplaceBoard` needs `manageCanvas`: it is an area resize
  by another name.
- **MCP `set_area` refuses a call that mixes geometry and text**, so each call is one atomic command. An explicit x/y
  outside the area is refused; `place_board` grows an area only for its computed default point.
- **Areas are React Flow parent nodes** of their frames. Area drags measured at Far and Mid: p95 16.7-16.8 ms; the
  crowd spec worst 33.3 ms. The performance specs never retry; a failing budget is fixed, not rerun.
- **"+ Area"** brings the new area into view (it pans to it) and is disabled during a check-in walk, as are area drags
  and Fit to boards. Deleting an area stays enabled (it moves and resizes nothing). `freeAreaSpot` considers every
  placement, loaded or not, and one retry goes below all placements after a server refusal.
- **Undo waits for my changes in flight.** A change joins the undo stack when its answer is handled, but the server
  commits it (and the socket echo shows it) before that. `UndoStack.track` holds every own-change send (board writes,
  frame and area drops, area edits, "+ Area") until its step is pushed, and undo and redo wait for those before they
  pick a step; the keypress never blocks. Without it, "rename an area, then ⌘Z" removed the area under load (the
  `canvas-boards.spec.ts` "+ Area, then ⌘Z takes the name back" flake). The walk lock is checked on the step taken.
- **A refused canvas undo or redo is said on the canvas**, through the drop notices: "Can't undo: That area has
  moved", "Can't redo: Areas can't overlap". Board steps keep the focused board's toolbar.
- **The toolbar stays on one line**: the board title gives way with an ellipsis and keeps its full text as a tooltip.
- **The title band takes the pointer for everyone**; viewers get the description tooltip.
- **The "Not live" badge** (PR 2's deferred item) moved to PR 11.
- **Demo:** `bun run demo areas`.

Known limitations:

- The minimap draws each area as its rectangle in its tint at 35 % opacity, under the frames (an untinted area in
  slate); no unit or e2e test covers it.
- Existing areas can't be reached by keyboard: the title band opens the editor by pointer only ("+ Area" opens the
  editor of the area it adds).
- A dotted repaint streak was seen once at Far in headless Chromium after an area drag; it clears on any repaint and did
  not appear in the recorded demo or in later runs.
- If someone moves an area while you hold a board still over it, the highlight catches up at your next pointer move;
  the drop itself is decided on the canvas as it is then.
- During a check-in walk, ⌘Z on an area's text edit is refused with "Boards don't move during a check-in", like every
  canvas step.
- Fit to boards fits the frames as this viewer draws them (lanes unfolded locally included), so it may fit looser
  than the stored sizes need; it is never refused, since a larger fit still holds its members.
- An undo waits for a send that never answers: a hung request holds ⌘Z back until it fails.
