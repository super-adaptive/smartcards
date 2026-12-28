# PR 2: Several Boards on One Canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A canvas shows all of its boards at once: each board in a frame with a title, placed without overlap
(`canvas.placeBoard`), moved by dragging its title bar as one logged undo step, rendered in one React Flow instance
with culling and the Far layer across boards, kept live by one socket per canvas that multiplexes the board rooms in
view, with Fit board / Fit canvas, a canvas switcher and `?canvas=` URLs (`?board=` still works). The per-board socket
is removed.

**Architecture:** Placement lives in the canvas doc (`placements`); `src/shared/layout.ts` gains frame geometry and
`src/shared/canvas.ts` gains `placementOf` and the placement commands. The live hub moves to
`/api/canvases/:id/live`: one socket joins each subscribed board's `Room` as one peer, every board message carries
`b: boardId`, board change entries and canvas change entries ride the same socket. On the client, `CanvasView` owns the
one React Flow instance; each board becomes a frame node (React Flow parent node) whose children are that board's
cards, and a `BoardController` per board (what `BoardCanvas`'s inner component is today, minus the `<ReactFlow>`)
publishes its nodes, edges and handlers into a per-board scope registry.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react` (sub-flows via `parentId`), Bun WebSocket, Hono,
Vitest, `bun test`, Playwright, ffmpeg (demo only), Biome.

**Spec:** `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (sections "Commands" row
`canvas.placeBoard`, "Live: one socket per canvas (PR 2)", "Client: several boards on one canvas (PR 2)", "Testing").
Roadmap: `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 2. Builds on PR 1
(`docs/superpowers/plans/2026-11-05-pr1-canvas-domain.md`): `CanvasDoc`, `CanvasCommand`, `applyCanvasCommand`,
`readCanvasDoc`, `CanvasStore` (`store.canvases`), REST `/api/canvases*`.

## Calls made (decisions the design leaves open)

1. **Frames are React Flow parent nodes.** Each board is a node `frame:<boardId>` of type `board` at its placement;
   its cards are child nodes (`parentId`) whose positions stay board-relative. Dragging the frame (handle: the title
   bar, `.board-frame-title`) moves the cards with it for free, and the lane bands, lane headers and column headers
   render *inside* the frame node (LaneLayer leaves `ViewportPortal`), so an off-screen board's lane DOM is culled
   too. The frame node has `pointer-events: none` except its title bar and the interactive lane parts, so dragging
   on a lane still pans.
2. **Node and edge ids are namespaced:** `nodeId(boardId, cardId) = "<boardId>/<cardId>"`, edges
   `"<boardId>/<relationId>"`. Board ids can't contain `/`, so `parseNodeId` splits at the first `/`. Frame ids
   (`frame:<id>`) never contain `/`. Two boards may hold the same card id.
3. **Board change entries ride the canvas socket** (`{ t: 'change', b, change }` for each subscribed board), and the
   client stops opening one `EventSource` per board: with several boards a browser's six HTTP/1.1 connections per
   origin would run out. The SSE route `/api/boards/:id/events` stays for API consumers.
4. **Binary text frames carry the board id:** `[kind][field][boardIdLen][boardId utf-8][cardIdLen][cardId utf-8][payload]`.
5. **The focused board.** Board-level chrome (toolbar title, + Lane, + Column, Filters, Settings, Views, Check-in,
   presence bar, celebrations, the "changed since" baseline) belongs to one focused board at a time: the board of the
   last pointer-down on a frame or card; at open the `?board=` board, else the first board by id. While the focused
   board has a check-in walk active, focus doesn't move. Card gestures (click, ⌥-click, ⌃-click, drag, relation drag)
   work on any board and focus it first. **N** goes to the board under the pointer; on empty canvas it does nothing.
   Filters dim and hide on the focused board only; other boards are drawn unfiltered with their own lane folds.
6. **`?board=<id>` opens with today's view of that board:** zoom 0.7, the board's top-left at the same screen point a
   single board opens at today (`defaultViewport` shifted by the board's origin). Old links and every existing spec
   keep their coordinates; **0** (Fit board) fits it. `?canvas=<id>` opens fitted to all frames (Fit canvas). No
   parameter shows the picker, now listing canvases with their boards. The URL isn't rewritten on open.
7. **Placement permission until PR 5:** `canvas.placeBoard`/`canvas.unplaceBoard` need `manageCanvas` like every
   canvas command (server role `admin`; everyone with login off). PR 5 narrows it to `manageBoard`. The client only
   makes the title bar draggable when the session may (`useSession().canManageCanvas`).
8. **Overlap rule:** frames overlap when their rectangles intersect with positive area (shared edges are fine). The
   check compares the moved board with every *placed* board; the unplaced row is laid out to the right of all placed
   frames, so it can't overlap them. Frame sizes for the rule use the board as stored, closed lanes collapsed
   (`closedLaneIds`), never a viewer's unfolds. Positions are integers within ±1,000,000.
9. **Unplaced row details:** it starts 400 px right of the rightmost placed frame (x = 0 with none), top-aligned with
   the topmost placed frame (y = 0 with none). Placing a board can shift that row; that is accepted.
10. **`createBoard` places the board** in the same canvas queue (`canvas.placeBoard` at its `placementOf` slot, actor =
    the creator). If that placement fails, the board stays (unplaced, still drawn in the row) and the error is logged.
11. **`CanvasApplyContext` gains only `boards: BoardFrameSize[]`.** `newId` waits for areas (PR 3); placement needs none.
12. **Login-off identity is per canvas.** Stored as `sab.person.canvas.<canvasId>` (`{ personId, name }` JSON); the
    picker lists the people of every board of the canvas (deduplicated by id). The first write to a board whose
    roster lacks me appends me there first (`config.update people`, as joining does today). The socket's `hello` is
    sent once per socket. The old per-board key `sab.person.<boardId>` is read as a fallback for the `?board=` board.
13. **Socket rules:** at most 64 subscribed boards per socket (`MAX_SUBSCRIBED_BOARDS`); more, a board not on this
    canvas, or (login off) an agent `onBehalfOf` someone not on that board's roster answers
    `{ t: 'denied', b, reason }` for that board. With login off, `subscribe` before `hello` closes 1008
    `hello first`. Each subscribe answers `{ t: 'welcome', b, connectionId, presence }`.
14. **Pointers:** sent only for the board under the pointer, anchored to its lanes as today; moving from board A to B
    sends `pointerGone` to A first; empty canvas sends `pointerGone`. Pointer layers draw per board, offset by origin.
15. **Cards don't cross boards in stage 4:** a card dropped outside its own board's lanes snaps back, as a drop
    outside any lane does today. A relation can only be drawn between cards of one board. A selection dragged across
    two boards is planned per board: one batch per board, so one undo step per board (cross-document atomicity waits
    for `commitMany`, PR 9).
16. **Undo:** one `UndoStack` per canvas view, holding board and canvas entries; each item names its target.
17. **Fit canvas** is a button in the zoom controls and **⇧0**. Frame titles stay readable at Far: the Far layer draws
    them at ≥ 14 screen px.
18. **The e2e suite gives each test board its own canvas** (`seedBoard` creates canvas `<boardId>` first), so a test
    never loads another test's boards; `seed-demo.ts --canvas <id>` does the same for `perf`, `crowd` and the
    three-board `perf3` canvas.
19. **No MCP change:** no MCP tool creates or places boards yet, so none gains `canvas` in this PR.

## Global Constraints

- The server is the only writer; every placement lands in the canvas change log with an actor (person, agent on
  request, agent self-initiated). Writes are validated and atomic; ids are stable.
- Each board keeps its own write queue, version and change log; a canvas composes boards, it is never one big board.
  Card positions stay relative to their lane, lanes relative to their board.
- Frames: 48 px margin (left, right, bottom), 56 px title bar above the top lane (above the column header row when the
  board has columns). Unplaced boards: a row in id order, 400 px apart, top-aligned.
- Live subscriptions: the boards whose frame meets the viewport grown by half a viewport on each side; a board is
  unsubscribed 10 s after it left that region. On subscribing, the client catches up from
  `/api/boards/:id/changes?afterSeq=<its version>`. Opening a canvas loads the canvas doc and every board over REST.
- Performance: p95 frame time under 50 ms at 1,000 cards per board with three such boards in view, and with 19
  simulated users. A failing budget means fixing the cause, never raising the number.
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at
  the pointer, ⌘Z undoes. No dialog in a meeting flow.
- The socket keeps the board socket's Host, Origin and session rules, rechecks, rate limits and frame limits.
- English everywhere; 24-hour times. Commits: `✨ feat(scope): …`, the body says why, no Co-Authored-By trailers, and
  every message ends with the line `Claude-Session: <session url>`.
- Gate before the PR leaves draft: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`,
  `bun run e2e` (performance specs included).

## Review Focus

1. **Two people move boards into the same spot at once.** Expected: the second `canvas.placeBoard` is refused
   (overlap, 400), that client's frame snaps back with a notice, nothing half-applied. Test: Task 1 (overlap against
   a placed board), Task 7 (`two clients moving boards into one spot: the second snaps back`).
2. **The same card id on two boards.** Expected: ⌥-click, drag and the modal act only on the board under the pointer.
   Test: Task 7 (`same card id on two boards: a gesture touches only its own board`).
3. **A board changed while out of view.** Expected: when it comes back into the region it catches up, never shows a
   stale card, never loses an entry. Tests: Task 4 (`a board resubscribed catches up from its version`), Task 7
   (`a board changed while unsubscribed catches up when panned back`).
4. **The socket drops with several boards subscribed.** Expected: on reconnect every board in the region is
   subscribed again and caught up; text sessions rejoin per board. Tests: Task 3 (`a reconnect starts with no
   subscriptions`), Task 4 (`reopening resubscribes every board and catches up`).
5. **A card dragged onto another board's frame.** Expected: snaps back, no write on either board. Test: Task 7
   (`a card dropped on another board snaps back`).

---

### Task 1: Placement and frame geometry (shared)

**Files:**
- Modify: `src/shared/layout.ts`, `src/shared/canvas.ts`
- Test: `src/shared/layout.test.ts` (create if missing; else add to it), `src/shared/canvas.test.ts`

**Interfaces:**
- Consumes: PR 1's `CanvasDoc`, `CanvasCommand`, `applyCanvasCommand`, `readCanvasDoc`, `validateCanvasDoc`,
  `CanvasApplyContext`; `boardLayout`, `laneTops`, `boardTop` (layout.ts).
- Produces, in `src/shared/layout.ts`:
  - `FRAME_MARGIN = 48`, `FRAME_TITLE_H = 56`
  - `interface BoardPlacement { x: number; y: number; areaId: Id | null }` (exported from `canvas.ts`, see below;
    layout takes `{ x: number; y: number }`)
  - `boardFrameSize(board: Board, collapsed: ReadonlySet<Id>): { width: number; height: number }`: width
    `2 * FRAME_MARGIN + headerWidth + contentWidth`; height `FRAME_TITLE_H - boardTop(board) + Σ lane heights + FRAME_MARGIN`
  - `boardOrigin(placement: { x: number; y: number }, board: Board): { x: number; y: number }`:
    `{ x: p.x + FRAME_MARGIN, y: p.y + FRAME_TITLE_H - boardTop(board) }`, the canvas point of board point (0, 0)
  - `rectsOverlap(a: Rect, b: Rect): boolean` (positive-area intersection only)
- Produces, in `src/shared/canvas.ts`:
  - `CanvasDoc.placements: Record<Id, BoardPlacement>`; `readCanvasDoc` fills `{}` when missing; `validateCanvasDoc`
    checks each placement (integer `x`/`y` within ±1,000,000, `areaId === null`)
  - `UNPLACED_GAP = 400`, `MAX_PLACEMENT = 1_000_000`
  - `interface BoardFrameSize { id: Id; width: number; height: number }`
  - `CanvasApplyContext` gains `boards: BoardFrameSize[]` (the boards on this canvas)
  - `CanvasCommand` gains `{ type: 'canvas.placeBoard'; boardId: Id; x: number; y: number; areaId?: Id | null }` and
    `{ type: 'canvas.unplaceBoard'; boardId: Id }`
  - `placementOf(doc: Pick<CanvasDoc, 'placements'>, boards: BoardFrameSize[]): Map<Id, BoardPlacement>`: every
    board in `boards` gets a placement; stored ones as stored, the rest in the row (Calls 8–9)
  - `frameRectOf(placement: BoardPlacement, size: BoardFrameSize): Rect`

- [x] **Step 1: Write the failing layout tests** in `layout.test.ts`:
  - `boardFrameSize wraps the lanes with margin and title bar`: a board with two lanes of 240 and the default layout
    gives `{ width: 48 + 260 + 1400 + 48, height: 56 + 480 + 48 }`; with one column, `height` grows by 44
    (`COLUMN_HEAD_H`); with lane 1 in `collapsed`, it uses `collapsedLaneHeight`.
  - `boardOrigin is below the title bar and column header row`: placement `{ x: 100, y: 200 }` gives `{ x: 148, y: 256 }`
    without columns and `{ x: 148, y: 300 }` with one.
  - `rectsOverlap ignores shared edges`: `{0,0,10,10}` and `{10,0,10,10}` give false; `{0,0,10,10}` and `{9,9,10,10}` true.
- [x] **Step 2: Write the failing canvas tests** in `canvas.test.ts`:
  - `placeBoard places a board and its inverse unplaces it`: on a doc with no placements and
    `boards: [{ id: 'a', width: 500, height: 400 }]`, `{ boardId: 'a', x: 10.4, y: -3.6 }` gives
    `placements.a = { x: 10, y: -4, areaId: null }`, `resolved` has the rounded numbers and `areaId: null`, `inverse`
    equals `{ type: 'canvas.unplaceBoard', boardId: 'a' }`.
  - `moving a placed board inverts to its previous placement`: from `{ x: 0, y: 0 }` to `{ x: 900, y: 0 }`, `inverse`
    equals `{ type: 'canvas.placeBoard', boardId: 'a', x: 0, y: 0, areaId: null }`.
  - `placeBoard refuses an overlap with a placed board`: `a` at (0,0) 500×400, placing `b` (500×400) at (499, 0) throws
    `CommandError` code `invalid` with a message containing `overlap`; at (500, 0) it succeeds.
  - `placeBoard refuses what isn't on the canvas or out of range`: unknown `boardId` gives code `not_found`;
    `x: Infinity`, `x: 1_000_001` and `areaId: 'z'` give `invalid`.
  - `unplaceBoard removes the placement and inverts to it`; unplacing a board with no placement gives `invalid`.
  - `placementOf lays out unplaced boards in a row`: `a` placed at (100, 50) 500 wide; unplaced `c` (300 wide) and `b`
    give `b` at (100 + 500 + 400, 50) and `c` at (b.x + b.width + 400, 50) (id order); with nothing placed the row
    starts at (0, 0).
  - `readCanvasDoc gives old docs an empty placements map`: a PR-1 doc without `placements` reads with `{}` and
    validates.
- [x] **Step 3: Run and see them fail.** Run: `bunx vitest run src/shared/layout.test.ts src/shared/canvas.test.ts`.
  Expected: FAIL (missing exports).
- [x] **Step 4: Implement** as in the Interfaces block. Every existing call of `applyCanvasCommand` gains
  `boards: []` in its context until Task 2 passes real sizes.
- [x] **Step 5: Run.** Run: `bunx vitest run src/shared && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 6: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): board placements and frame geometry" -m "Several boards share one canvas, so each needs a place that never overlaps another. Placement is canvas data, not board data, so moving a board and dragging a card never touch the same document. Unplaced boards (every board of the default canvas after the migration) are laid out by the same function the server checks with."
  ```

### Task 2: The server places boards

**Files:**
- Modify: `src/server/canvasStore.ts`, `src/server/store.ts`, `src/server/app.ts` (`POST /api/boards`),
  `src/server/seed.ts`, `scripts/seed-demo.ts`
- Test: `src/server/storage/canvas-contract.ts` (store block), `src/server/app.test.ts`, `src/server/seed.test.ts`

**Interfaces:**
- Consumes: Task 1's `placementOf`, `boardFrameSize`, `BoardFrameSize`, `closedLaneIds` (`src/shared/derive.ts`).
- Produces:
  - `BoardStore.framesOnCanvas(canvasId: Id): BoardFrameSize[]` (stored layout, closed lanes collapsed), passed as
    `ctx.boards` by `CanvasStore.applyNow`
  - `CanvasStore.createBoard(canvasId: Id, id: Id, title: string, actor: Actor, opts?: { principal?: Id }): Promise<Board>`:
    creates, then applies `canvas.placeBoard` at the board's `placementOf` slot inside the same queue turn (call
    `applyNow` directly: `apply` would queue behind itself). A failed placement is logged with `console.error`, the
    board is still returned (Call 10).
  - `POST /api/boards` passes the request actor (same rule as `POST /api/canvases`: `requestActor`, else `ANONYMOUS`
    without login) and principal.
  - `seedDemo(store, opts)` gains `canvasId?: Id` and creates through `store.canvases.createBoard`; `seed-demo.ts` gains
    `--canvas <id>` (created with name = id when missing) and `--x`/`--y` (optional explicit placement after seeding).

- [x] **Step 1: Write the failing tests.** In the `canvas store` block of `describeCanvasContract`:
  - `createBoard places new boards in a row`: on canvas `ops`, create `b1` then `b2`; `get('ops').placements` has
    `b1` at (0, 0) and `b2` at (b1 frame width + 400, 0); `changes('ops')` holds two `canvas.placeBoard` entries with
    the creator as actor; both survive a reopen.
  - `placement uses current frame sizes`: after `b1` gets a third lane, placing `b2` at `(10, 10)` is refused
    (overlap) and `(b1 width, 0)` is accepted.
  - `placing a board of another canvas is refused`: `b9` on `default`, `canvas.placeBoard { boardId: 'b9' }` on `ops`
    gives `not_found`.
  In `app.test.ts`: `POST /api/boards places the board, logged as the creator`: the canvas changes show
  `canvas.placeBoard` with the actor from the body; `a canvas command that overlaps answers 400`.
  In `seed.test.ts`: `seedDemo on a canvas places the board there`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/app.test.ts src/server/seed.test.ts` and
  `bun test ./src/server/storage/sqlite.buntest.ts`. Expected: FAIL.
- [x] **Step 3: Implement** as in the Interfaces block. Existing callers of `createBoard` pass an actor.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server scripts/seed-demo.ts
  git commit -m "✨ feat(server): boards are placed on their canvas" -m "A new board gets a spot next to the others in the canvas queue, so two boards created at once can't land on each other. The overlap check reads the boards' current frame sizes, so a placement is checked against what is really there."
  ```

### Task 3: One live socket per canvas (protocol and server)

**Files:**
- Modify: `src/shared/live.ts`, `src/server/live/hub.ts`, `src/server/live/room.ts`, `src/server/live/textSession.ts`,
  `src/server/main.ts` (only if the upgrade wiring changes), `scripts/simulate-lib.ts`, `scripts/simulate.ts`
- Test: `src/shared/live.test.ts`, `src/server/live/room.test.ts`, `src/server/live/textSession.test.ts`,
  `src/server/live/socket.buntest.ts` (port every test to the canvas URL)

**Interfaces:**
- Consumes: `store.canvases.subscribe`, `store.canvases.get`, `canvasOf`, `store.subscribe(boardId, fn)`.
- Produces, in `src/shared/live.ts`:
  - `MAX_SUBSCRIBED_BOARDS = 64`
  - `ClientMessage` gains `{ t: 'subscribe'; boards: Id[] }`, `{ t: 'unsubscribe'; boards: Id[] }`; `pointer`,
    `pointerGone`, `text.join`, `text.leave`, `text.recover` gain `b: Id`. `hello` and `ping` stay socket-level.
  - `ServerMessage`: `welcome`, `presence`, `pointers`, `text.joined`, `text.closed`, `text.error`, `text.recovered`,
    `text.saved` gain `b: Id`; new `{ t: 'change'; b: Id; change: ChangeEntry }`,
    `{ t: 'canvas.change'; change: CanvasChangeEntry }`, `{ t: 'denied'; b: Id; reason: string }`.
  - `TextFrameData` gains `boardId: Id`; the frame layout is Call 4; `fitsTextFrame(boardId: Id, cardId: Id): boolean`.
  - `parseClientMessage` refuses a `subscribe`/`unsubscribe` whose `boards` isn't an array of ids, or is longer than
    `MAX_SUBSCRIBED_BOARDS`.
- Produces, on the server:
  - Path `/^\/api\/canvases\/([^/]+)\/live$/`; the board path is gone (its URL answers 404 like any unknown route).
    An unknown or deleted canvas answers 404 at the upgrade.
  - `LiveSocketData` replaces `boardId` with `canvasId: Id` and `boards: Map<Id, { connectionId: string; off: () => void }>`;
    `textCards` holds `sessionKey(boardId, cardId)`.
  - `RoomOptions.boardId: Id`: the room puts `b` in every message it sends. `TextSessionOptions.boardId: Id`: frames
    and messages it sends carry it.
  - Subscribing joins the board's room (as today's `join`) and starts forwarding `store.subscribe(boardId)` entries as
    `change`; the canvas's `store.canvases.subscribe(canvasId)` is forwarded to every socket on that canvas as
    `canvas.change`. A send that returns 0 (dropped) closes the socket 1013 `too far behind`, as text frames do.
  - Unsubscribing (or closing) leaves the room, stops forwarding and leaves that board's text sessions after the queue,
    exactly as `close` does today per board.
  - Rechecks, rate limits and the per-connection queue are per socket, unchanged.
- Produces, in `scripts/simulate-lib.ts`: `CrowdOptions.canvas?: Id` (default: the board's `canvasId` from
  `GET /api/boards/:id`); each bot opens the canvas socket, sends `hello`, then `subscribe` its one board, and puts
  `b` on every board message and the board id in binary frames.

- [x] **Step 1: Write the failing shared tests** in `live.test.ts`: `a text frame round-trips with its board id`
  (`decodeTextFrame(encodeTextFrame(f))` deep-equals `f` with `boardId: 'ops'`); `a frame whose board id runs past the
  end is null`; `subscribe parses a list of ids` and refuses `boards: 'x'`, `[1]` and 65 ids; `pointer without b is
  null`.
- [x] **Step 2: Port and extend `socket.buntest.ts`.** Every existing test opens `/api/canvases/<canvas>/live` and
  subscribes to its board before what it did; expectations gain `b`. New tests:
  - `one socket sees two boards' pointers apart`: a socket subscribed to `a` and `b` gets `pointers` with `b: 'a'` from
    a peer on `a` only.
  - `board changes and canvas changes arrive on the socket`: after a REST `card.create` on `a` the socket gets
    `{ t: 'change', b: 'a' }` with that seq; after a `canvas.placeBoard`, `{ t: 'canvas.change' }`.
  - `unsubscribe stops a board's messages and leaves its room`: presence on `a` drops the connection.
  - `denied`: a board of another canvas, and the 65th board, each answer `{ t: 'denied', b }`.
  - `hello first`: login off, `subscribe` before `hello` closes 1008.
  - `the board socket URL is gone`: `/api/boards/a/live` answers 404.
  - `a reconnect starts with no subscriptions`: a new socket gets no `pointers` until it subscribes.
  - `text frames for one card on two boards stay apart`: the same card id on `a` and `b`, typed into on `a`, saves
    only on `a`.
- [x] **Step 3: Run and see them fail.** Run: `bunx vitest run src/shared/live.test.ts src/server/live` and
  `bun test ./src/server/live/socket.buntest.ts`. Expected: FAIL.
- [x] **Step 4: Implement** the protocol, then the hub, room and text session changes, as in the Interfaces block.
- [x] **Step 5: Port the simulator** as in the Interfaces block; `simulate.ts` prints the canvas it joined.
- [x] **Step 6: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS. (The browser
  client still opens the old URL until Task 4; e2e is not run here.)
- [x] **Step 7: Commit**
  ```bash
  git add src/shared/live.ts src/shared/live.test.ts src/server/live scripts/simulate-lib.ts scripts/simulate.ts
  git commit -m "✨ feat(server): one live socket per canvas, multiplexing board rooms" -m "A canvas shows several boards, and one socket per board would multiply connections and handshakes. One socket now joins the room of each board in view; every board message names its board, so pointers, presence and shared typing work per board unchanged. Board and canvas changes ride the same socket, since one SSE stream per board would exhaust the browser's connections per origin."
  ```

### Task 4: Client data and live layer for a canvas

**Files:**
- Create: `src/client/live/boardFeed.ts`, `src/client/live/boardFeed.test.ts`, `src/client/live/subscriptions.ts`,
  `src/client/live/subscriptions.test.ts`, `src/client/live/useCanvas.ts`, `src/client/live/useCanvas.test.ts`
- Modify: `src/client/api.ts` (remove `useBoard`; add `fetchCanvases`, `fetchCanvas`, `fetchCanvasBoards`,
  `sendCanvasCommand`), `src/client/api.test.ts` (its `useBoard` tests move to `boardFeed.test.ts`),
  `src/client/live/connection.ts`, `src/client/live/connection.test.ts`, `src/client/live/useLive.ts`,
  `src/client/live/textDoc.ts`, `src/client/canvas/SharedField.tsx`, `src/client/live/CardPresence.tsx` (open-card
  messages carry `b`)

**Interfaces:**
- Consumes: Task 3's protocol; Task 1's `placementOf`, `boardFrameSize`, `frameRectOf`.
- Produces:
  - `class BoardFeed` (`boardFeed.ts`): today's `useBoard` ordering as a class, one per board.
    `constructor(boardId: Id, opts: { fetchBoard, fetchChanges, onUpdate: () => void, onError: (m: string | null) => void })`;
    `board(): Board | null`; `changes(): ChangeEntry[]`; `syncTick(): number`; `load(): Promise<void>`;
    `receive(entry: ChangeEntry, live: boolean, soon: boolean): boolean`; `catchUp(): Promise<void>`;
    `apply(command, actor, opts?): Promise<{ change; summary? }>`; `onChange(fn: ChangeListener): () => void`;
    `dispose(): void`. Rendering still batches per animation frame.
  - `subscriptionRegion(viewport: Viewport, pane: { width: number; height: number }, frames: Map<Id, Rect>): Id[]`
    (`subscriptions.ts`): ids of frames meeting the viewport grown by half a pane on each side.
  - `class SubscriptionTracker` (`subscriptions.ts`): `constructor(opts: { subscribe: (ids: Id[]) => void; unsubscribe: (ids: Id[]) => void; lingerMs?: number; setTimer?; clearTimer? })`
    (`lingerMs` default `10_000`); `setRegion(ids: Id[]): void`; `subscribed(): Id[]`; `dispose(): void`.
  - `LiveConnection` gains `subscribe(ids: Id[])` and `unsubscribe(ids: Id[])`, which keep the set and send it again
    after every reopen (after `hello`); `liveUrl(canvasId)` targets `/api/canvases/:id/live`.
  - `useCanvas(canvasId: Id, me: Actor | null, name: string, login: boolean): CanvasState`:
    ```ts
    interface CanvasState {
      doc: CanvasDoc | null;
      boards: ReadonlyMap<Id, BoardFeed>;          // every board of the canvas, loaded over REST
      version: number;                             // bumped when any board or the doc changes (for rendering)
      error: string | null;
      live: CanvasLive | null;                     // null until the socket exists; boards work over REST without it
      setInView(ids: Id[]): void;                  // feeds the SubscriptionTracker
      sendCanvas(command: CanvasCommand, actor: Actor, opts?: { undo?: boolean }): Promise<CanvasChangeEntry>;
    }
    interface CanvasLive { connection: LiveConnection; board(boardId: Id): LiveHandle }   // LiveHandle as today, per board
    ```
    A `canvas.change` naming a board the client doesn't hold fetches that board and adds it. On subscribe, the feed
    catches up from its version (`catchUp`); a `change` for a board is passed to its feed's `receive(entry, true, true)`.
  - `useLive` is replaced by `CanvasLive.board(boardId)`; `applyPointers` stays exported from `useLive.ts`.
  - `TextDoc` and `SharedField` take `boardId` and send `b` / encode it in frames.

- [x] **Step 1: Write the failing tests.**
  - `boardFeed.test.ts`: every `useBoard` test of `api.test.ts` (sequential entries, refetch on a gap, dedupe, catch up,
    echo before/after the POST, stale refetch, gap during refetch, throwing listener, lost/recovered error) ported to the
    class, fed through `receive` instead of an `EventSource`; plus `a board resubscribed catches up from its version`.
  - `subscriptions.test.ts`: `subscriptionRegion` (a frame one half-pane outside the viewport is in, one beyond is out,
    at zoom 0.2 and 1); tracker with fake timers: `setRegion(['a','b'])` subscribes both once; `setRegion(['a'])` then
    9,999 ms unsubscribes nothing, 10,000 ms unsubscribes `b`; `b` coming back within 10 s cancels its unsubscribe and
    sends nothing.
  - `connection.test.ts`: `reopening resubscribes every board and catches up` (after a drop, the new socket gets
    `hello`, then one `subscribe` with every board still subscribed).
  - `useCanvas.test.ts` (fake socket, mocked fetch): loads the doc and three boards; a `change` for `b` reaches only
    `b`'s feed; a `canvas.change` placing an unknown board fetches it; messages with `b` reach that board's
    `LiveHandle` only.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/live src/client/api.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement** as in the Interfaces block. `App.tsx` and `BoardCanvas.tsx` are moved over in Task 5; in
  this task keep them compiling by wrapping one board: `BoardView` uses `useCanvas(canvasOf(board))` and passes that
  board's feed and live handle (a temporary bridge, removed in Task 5).
- [x] **Step 4: Run.** Run: `bunx vitest run src/client && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Run the live e2e specs** against the new socket: `bunx playwright test e2e/pointers.spec.ts
  e2e/shared-text.spec.ts --project=chromium`, after porting their raw sockets (`connectBot` in `pointers.spec.ts`:
  canvas URL, `hello`, `subscribe`, `b` on pointer messages). Expected: PASS.
- [x] **Step 6: Commit**
  ```bash
  git add src/client e2e/pointers.spec.ts
  git commit -m "✨ feat(client): canvas data and one live socket for all boards in view" -m "The client now loads a canvas with all its boards and keeps the ones near the viewport live over one socket, catching up from each board's version when it subscribes, so panning back to a board never shows it stale. Boards farther away stay as loaded until they come back, which keeps a large canvas cheap."
  ```

### Task 5: One React Flow canvas for all boards

**Files:**
- Create: `src/client/canvas/CanvasView.tsx`, `src/client/canvas/BoardFrame.tsx` (frame node), `src/client/canvas/BoardFrame.css`,
  `src/client/canvas/scopes.ts` (+ `scopes.test.ts`), `src/client/canvas/nodeIds.ts` (+ `nodeIds.test.ts`),
  `src/client/CanvasPicker.tsx` (replaces `BoardPicker.tsx`)
- Modify: `src/client/App.tsx`, `src/client/canvas/BoardCanvas.tsx` (becomes `BoardController`, file renamed
  `BoardController.tsx`), `src/client/canvas/CardNode.tsx`, `src/client/canvas/RelationEdge.tsx`,
  `src/client/canvas/LaneLayer.tsx`, `src/client/canvas/FarLayer.tsx`, `src/client/live/PointerLayer.tsx`,
  `src/client/identity.ts`, `src/client/IdentityPicker.tsx`, `src/client/effects/useCelebrations.ts`,
  `src/client/interaction/undo.ts`, `src/client/interaction/undo.test.ts`, the unit tests that render `BoardCanvas` or
  `CardNode`
- Modify (e2e port): `e2e/helpers.ts`, `e2e/access.spec.ts`, `e2e/shared-text-recovery.spec.ts`,
  `e2e/card-types-removed.spec.ts`, `e2e/performance-helpers.ts`, every spec selecting `.react-flow__node[data-id=…]`
  (`filters`, `checkin`, `relations`, `value-card-links`, `access`), `playwright.config.ts` (seed `perf` and `crowd`
  with `--canvas perf` / `--canvas crowd`)

**Interfaces:**
- Consumes: Task 4's `useCanvas`, `BoardFeed`, `CanvasLive`; Task 1's `placementOf`, `boardOrigin`, `boardFrameSize`.
- Produces:
  - `nodeIds.ts`: `nodeId(boardId: Id, cardId: Id): string`, `edgeId(boardId: Id, relationId: Id): string`,
    `frameId(boardId: Id): string` (`frame:<id>`), `parseNodeId(id: string): { boardId: Id; id: Id } | null`.
  - `scopes.ts`: the per-board registry that CardNode, RelationEdge and the frame read instead of today's single-board
    contexts:
    ```ts
    interface BoardScope {
      board: Board; boardRef: { current: Board | null }; lookups: CardLookups; ui: CardUi;
      celebrating: Pick<CelebrationState, 'popIds' | 'glowIds' | 'closingLaneIds'>; vcFocus: ValueCardFocus;
      presence: PresenceStore | null; lane: LaneLayerProps;   // what LaneLayer took as props
      nodes: CardFlowNode[]; edges: RelationFlowEdge[]; far: FarBoard;   // published for CanvasView
      handlers: BoardHandlers;   // onDrop, onNodeClick, onNodeContextMenu, onConnect…, newCardAt, gesture, keys
    }
    class ScopeRegistry { set(id: Id, s: BoardScope): void; delete(id: Id): void; get(id: Id): BoardScope | undefined;
      subscribe(id: Id, fn: () => void): () => void; subscribeAll(fn: () => void): () => void }
    function useBoardScope(boardId: Id): BoardScope   // useSyncExternalStore on that board only
    ```
    A change on board A re-renders only A's subscribers.
  - `CardNodeData = { boardId: Id; card: Card }`; card nodes have `parentId: frameId(boardId)`, positions
    board-frame-relative (`boardOrigin - placement + cardRect`), `extent` unset.
  - `BoardFrame` (node type `board`): size from `boardFrameSize(board, viewer's collapsed)`, title bar
    `.board-frame-title` with the board title and `data-testid="board-frame-<boardId>"` on the frame; renders
    `LaneLayer` (no longer wrapped in `ViewportPortal`) at `(FRAME_MARGIN, FRAME_TITLE_H - boardTop)` at Mid and Close;
    `dragHandle: '.board-frame-title'`, `draggable: false` until Task 6 wires dragging (Call 7).
  - `BoardController` (`BoardController.tsx`): props `{ feed: BoardFeed; live: LiveHandle | null; me: Actor; focused: boolean; registry: ScopeRegistry; undo: CanvasUndo; origin: { x; y } }`.
    It keeps all of today's `BoardCanvas` logic and state; it renders as a child of `<ReactFlow>` (so `Panel` and RF
    hooks work), publishes its scope on every render that changes it (layout effect), and renders the focused-only
    UI (toolbar panel, filter bar, settings, modal, pop-up, picker, check-in bar, summary, celebration banner) only
    when `focused`. The `PointerLayer` and lane props render for every board.
  - `CanvasView` (`CanvasView.tsx`): props `{ canvasId: Id; boardId?: Id }`. Owns `ReactFlowProvider`, the one
    `<ReactFlow>` (all props today's canvas sets: `onlyRenderVisibleElements`, pan/zoom settings, wheel handler,
    `Background`, `MiniMap`, `Controls`, `ZoomControls`), the merged `nodes` (frames first, then each board's cards) and
    `edges`, React Flow's node state (`onNodesChange`), the focused board id, the hovered board id (frame hit test of
    the pointer in flow coordinates), `useShortcuts` (routing per Call 5: N → hovered board's `newCardAt`; type
    gestures → the board of the card under the pointer; F, Esc, Delete, check-in keys, ⌘, → focused board; ⌘Z/⇧⌘Z →
    canvas undo), the canvas-level `UndoStack`, and one `FarLayer` for all boards at Far. Drag stop groups dragged card
    nodes by board and calls each board's `handlers.onDrop` (Call 15). Viewport changes call `setInView` with
    `subscriptionRegion(...)`.
  - `FarLayer` props become `{ boards: FarBoard[] }` where `FarBoard` is today's props plus `origin` and `frame: Rect`;
    it skips boards whose frame is off-screen, draws each frame outline and its title at ≥ 14 screen px, and reads a
    frame's live position from the React Flow store while it is being dragged.
  - `UndoStack` items gain `target: { kind: 'board'; boardId: Id } | { kind: 'canvas' }`; `push(entry, target, safe?)`;
    `Send = (target, command, opts) => Promise<{ seq: number; command; inverse }>`.
  - `useIdentity(canvasId: Id, people: Person[], legacyBoardId?: Id)` per Call 12; `IdentityPicker` takes `people` and
    `onJoin(name)`, storing the new person per canvas; `BoardController` appends me to a roster before my first write
    on a board that lacks me.
  - `App`: `?canvas=` → `CanvasView`; `?board=` → `CanvasView` with the board's `canvasId` (from
    `GET /api/boards/:id`) and `boardId`; neither → `CanvasPicker` (canvases with their boards as links; the create
    form gains a canvas select, defaulting to `default`).
  - e2e: `seedBoard` first `POST /api/canvases { id: boardId, name: boardId }`, then the board with
    `canvasId: boardId`; `identifyAs(page, canvasId, personId)` writes `sab.person.canvas.<canvasId>` with the person's
    name; `cardNode(page, boardId, cardId)` returns `.react-flow__node[data-id="<boardId>/<cardId>"]`; every spec using
    `data-id` goes through it.

- [x] **Step 1: Write the failing unit tests.**
  - `nodeIds.test.ts`: `parseNodeId(nodeId('ops', 'a/b'))` gives `{ boardId: 'ops', id: 'a/b' }`;
    `parseNodeId('frame:ops')` gives null.
  - `scopes.test.ts`: `useBoardScope('a')` re-renders when `a` is set and not when `b` is.
  - `undo.test.ts`: `undo sends each item to its own target` (a board entry then a canvas entry: ⌘Z sends the canvas
    inverse to the canvas, the next ⌘Z the board inverse to that board); the existing tests pass a board target.
  - `CardNode.test.tsx` and the other tests rendering cards provide a registry scope instead of the old contexts.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client`. Expected: FAIL.
- [x] **Step 3: Implement** in this order, keeping `bun run typecheck` green between them: `nodeIds`, `scopes`,
  `CardNode`/`RelationEdge`/`LaneLayer` reading the scope, `BoardController` from `BoardCanvas`, `BoardFrame`,
  `FarLayer`, `CanvasView`, `App`, identity, picker. Delete `BoardPicker.tsx` and the Task 4 bridge.
- [x] **Step 4: Run the unit suite.** Run: `bunx vitest run src/client && bun run typecheck && bun run lint`.
  Expected: PASS.
- [x] **Step 5: Port the e2e helpers and selectors** as in the Interfaces block, and the raw sockets in
  `access.spec.ts` (`rawSocket` and the upgrade status test use `/api/canvases/<boardId>/live`; `rawSocket` sends
  `subscribe` and puts `b` on its messages and the board id in its frames) and the board creations in
  `access.spec.ts`, `shared-text-recovery.spec.ts`, `card-types-removed.spec.ts` (canvas first, as `seedBoard`).
- [x] **Step 6: Run the whole e2e suite.** Run: `bun run e2e`. Expected: PASS: every spec opens a one-board canvas
  through `?board=` and sees the board where it saw it before (Call 6). The performance specs must pass unchanged.
- [x] **Step 7: Commit**
  ```bash
  git add src/client e2e playwright.config.ts
  git commit -m "✨ feat(client): one React Flow canvas for all boards" -m "Every board of a canvas is now drawn at once, each in a frame whose children are its cards, so culling, the minimap and the Far layer work across boards in canvas coordinates. Each board keeps its own controller with today's behaviour; the board-level toolbar follows the focused board, so one board still works exactly as before, and gestures work on whichever board is under the pointer."
  ```

### Task 6: Moving boards and navigating the canvas

**Files:**
- Modify: `src/client/canvas/CanvasView.tsx`, `src/client/canvas/BoardFrame.tsx`, `src/client/canvas/ZoomControls.tsx`,
  `src/client/canvas/zoom.ts`, `src/client/toolbar/` (canvas switcher; create `CanvasSwitcher.tsx` there),
  `src/client/session.tsx` (`canManageCanvas`)
- Test: `src/client/canvas/zoom.test.ts`, `src/client/canvas/frameDrag.test.ts` (create), `src/client/toolbar/CanvasSwitcher.test.tsx` (create)

**Interfaces:**
- Consumes: Tasks 1, 4, 5 (`placementOf`, `frameRectOf`, `rectsOverlap`, `sendCanvas`, `UndoStack` targets, `frameId`).
- Produces:
  - `useSession().canManageCanvas: boolean` (login off: true; else `can(role, 'manageCanvas')`); the frame is
    `draggable` only when it is true.
  - `frameDrop(doc: CanvasDoc, sizes: BoardFrameSize[], boardId: Id, at: { x: number; y: number }): CanvasCommand | 'overlap' | null`
    (`src/client/canvas/frameDrag.ts`): the `canvas.placeBoard` to send (rounded), `'overlap'` when the server would
    refuse, null when the board didn't move.
  - Frame drag stop: on a command, `sendCanvas` and push the entry with target `canvas` onto the undo stack; on
    `'overlap'` or a refusal, the frame node goes back to its placement and the notice `Boards can't overlap` shows for
    5 s. A `canvas.change` from someone else moves the frame (React Flow node position from the doc), unless I'm
    dragging that frame.
  - `canvasBounds(frames: Rect[]): Rect | null` (`zoom.ts`).
  - `useViewportPresets(...)` gains `fitCanvas()` and `fitBoard(boardId)`; `KEY_ACTIONS` gains `'fit-canvas'` on
    ⇧ + `Digit0`. Fit board fits the board under the pointer, else the focused one. A "Fit canvas" button joins the
    zoom controls (`data-testid="fit-canvas"`).
  - Initial viewport: `?board=` per Call 6; `?canvas=` fits the canvas without animation once all frames are known.
  - `CanvasSwitcher`: a `<select aria-label="Canvas">` in the toolbar listing `fetchCanvases()`; choosing one sets
    `window.location.search = '?canvas=<id>'`.
  - The toolbar shows the focused board's title (as today) after the canvas switcher.

- [x] **Step 1: Write the failing tests.**
  - `frameDrag.test.ts`: `a moved board gives one placeBoard` (rounded), `a drop onto another frame is 'overlap'`,
    `no move is null`, `the first move of an unplaced board places it where it is drawn plus the delta`.
  - `zoom.test.ts`: `canvasBounds is the union of the frames`; `null without frames`.
  - `CanvasSwitcher.test.tsx`: lists canvases by name and marks the current one selected.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/canvas src/client/toolbar`. Expected: FAIL.
- [x] **Step 3: Implement** as in the Interfaces block.
- [x] **Step 4: Run.** Run: `bunx vitest run src/client && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): move boards, fit the canvas, switch canvases" -m "A facilitator arranges boards by dragging their title bars; each move is one logged canvas change and one undo step, refused before sending when it would overlap. Fit canvas shows every board at once, Fit board the one under the pointer, and the switcher moves between canvases."
  ```

### Task 7: e2e for the canvas and the performance budget with three boards

**Files:**
- Create: `e2e/canvas-boards.spec.ts`, `e2e/performance-canvas.spec.ts`
- Modify: `playwright.config.ts` (seed canvas `perf3` with boards `perf3-a`, `perf3-b`, `perf3-c`, 1,000 cards each,
  placed in a row by `createBoard`), `e2e/helpers.ts` (`seedCanvas(request, canvasId, boardIds): Promise<void>`,
  `frame(page, boardId)`), `e2e/performance-helpers.ts` (`dragFrame(page, boardId): Promise<number[]>`, a drag of the
  title bar 200 px right and back, measured like `dragPan`), `e2e/performance-crowd.spec.ts` (only if Task 5 left it
  failing; it opens `?board=crowd`)

**Interfaces:**
- Consumes: everything above; `seed-demo.ts --canvas`.
- Produces: no code for later tasks.

- [x] **Step 1: Write `canvas-boards.spec.ts`** (each test seeds its own canvas with `seedCanvas`):
  - `a canvas shows every board in its frame`: three boards; `?canvas=<id>` shows three `board-frame-*` frames with
    their titles, none overlapping (bounding boxes).
  - `?board= opens the board's canvas at that board`: `?board=<second>` shows the second board's lanes at the screen
    point a single board opens at (viewport x/y/zoom from `viewport(page)` match `16 - originX * 0.7`,
    `56 - originY * 0.7` give or take a pixel, zoom 0.7); all three frames exist in the DOM or the Far layer.
  - `dragging a title bar moves the board as one, logged, and ⌘Z puts it back`: drag board B's title bar 300 px down;
    its cards move by the same screen delta; `GET /api/canvases/<id>/changes` ends with one `canvas.placeBoard` naming
    Dylan; ⌘Z restores the old placement (one more change, the inverse).
  - `two clients moving boards into one spot: the second snaps back` (Review Focus 1): page 1 moves A onto an empty
    spot; page 2, which still drew the spot empty, drops C there; C returns to its placement and `Boards can't
    overlap` shows; both pages end with the same placements.
  - `same card id on two boards: a gesture touches only its own board` (Review Focus 2): boards A and B both hold
    card `c1`; ⌥-click on B's `c1` makes B's Done and leaves A's open (REST).
  - `a card dropped on another board snaps back` (Review Focus 5): drag a card of A onto B's lanes; both boards'
    versions are unchanged and the card is back.
  - `N creates on the board under the pointer, and does nothing between boards`.
  - `a board changed while unsubscribed catches up when panned back` (Review Focus 3): at Close, pan so board C is more
    than half a viewport away, wait 11 s, add a card to C over REST, pan back; the card shows.
  - `Fit canvas shows every frame; Fit board fits the board under the pointer`: after ⇧0 all three frames are inside
    the pane; after 0 with the pointer over B, B's frame fills the pane width or height.
  - `the canvas switcher opens another canvas`.
  - `a board created by someone else appears`: a REST `POST /api/boards` on the open canvas shows a fourth frame
    without a reload.
- [x] **Step 2: Write `performance-canvas.spec.ts`**, modelled on `performance.spec.ts`, on `?canvas=perf3`: check the
  three boards hold 1,000 cards each; Fit canvas (all three in view, Far: no card DOM); measure zoom sweep, scroll,
  ⇧-scroll and drag pan at Far; then at Mid and Close centred on the boundary between `perf3-a` and `perf3-b` (so two
  boards' nodes are in the culling window): scroll, ⇧-scroll, drag pan, and at Close fewer than 300 card nodes in the
  DOM; then `dragFrame` at Far and Mid (each one real write, so the canvas version grows by exactly two per measured
  drag there and back). `expectWithinBudget(times)`. Same retry rule as `performance.spec.ts`.
- [x] **Step 3: Run.** Run: `bunx playwright test e2e/canvas-boards.spec.ts e2e/performance-canvas.spec.ts --project=chromium`.
  Expected: PASS. A failure is a bug in Tasks 1–6 (fix it in its own commit there, scope named after the code), never
  a looser assertion or budget.
- [x] **Step 4: Run the crowd budget and the whole suite.** Run: `bun run e2e`. Expected: PASS, including
  `performance.spec.ts` and `performance-crowd.spec.ts`.
- [x] **Step 5: Commit**
  ```bash
  git add e2e playwright.config.ts
  git commit -m "✅ test(e2e): several boards on one canvas, and the budget with three full boards" -m "Proves the canvas end to end: frames, ?board= links, moving a board as one logged undo step, concurrent moves refused cleanly, gestures on the right board when card ids repeat, cards not crossing boards, and catch-up after being out of view. The performance spec holds the 50 ms p95 budget with three 1,000-card boards in view, panning across a board boundary and dragging a frame."
  ```

### Task 8: Feature demo video

**Files:**
- Create: `e2e/demo/canvas-boards.demo.ts`, `e2e/demo/captions.ts`, `scripts/demo.ts`
- Modify: `playwright.config.ts` (project `demo`), `package.json` (script `demo`), `.gitignore` (`demo-output/`)

**Interfaces:**
- Consumes: `seedCanvas`, `seedBoard`, `command`, `identifyAs` from `e2e/helpers.ts`.
- Produces:
  - Playwright project `demo`, added to `projects` only when `process.env.DEMO === '1'`, so `bun run e2e` never runs
    it: `{ name: 'demo', testDir: 'e2e/demo', testMatch: '*.demo.ts', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1080 }, video: { mode: 'on', size: { width: 1440, height: 1080 } } } }`.
  - `captions.ts`: `caption(page: Page, text: string, ms = 2200): Promise<void>` injects (or replaces) a fixed,
    `pointer-events: none` caption bar at the bottom centre (dark translucent background, 28 px white text) and waits
    `ms`; `showCursor(page: Page): Promise<void>` adds a 20 px dot that follows `mousemove` (Playwright's video shows no
    cursor), via `page.addInitScript`.
  - `scripts/demo.ts <name>`: runs `DEMO=1 bunx playwright test --project=demo e2e/demo/<name>.demo.ts`, then
    `ffmpeg -y -i demo-output/<name>.webm -c:v libx264 -pix_fmt yuv420p -movflags +faststart -crf 20 demo-output/<name>.mp4`,
    prints the mp4 path; exits non-zero with a clear message when ffmpeg is missing or the test failed.
    `package.json`: `"demo": "bun scripts/demo.ts"`, so `bun run demo canvas-boards` works.

- [x] **Step 1: Write the demo** `canvas-boards.demo.ts`, one test, `test.setTimeout(180_000)`:
  1. Seed canvas `demo-canvas` ("Delivery canvas") with three boards (`Payments`, `Onboarding`, `Platform`), each with
     three lanes and 8–12 cards spread over statuses and lanes (REST commands), and a second canvas `demo-other`
     ("Research canvas") with one board. Identify as Dylan on both canvases.
  2. `?canvas=demo-canvas`; `caption('A canvas holds many boards')`; press ⇧0, `caption('Fit canvas: every board at once')`.
  3. Zoom into `Onboarding` with 0 over its frame; `caption('Zoom into one board')`; ⌥-click one card,
     `caption('Meeting gestures work on any board')`.
  4. ⇧0, then drag `Platform`'s title bar to a free spot in slow steps (`mouse.move` with `steps: 40`);
     `caption('Drag a board: it moves as one object')`; ⌘Z, `caption('One undo step puts it back')`.
  5. Choose `Research canvas` in the switcher; `caption('Switch canvas')`.
  6. `page.goto('/?board=<payments id>')`; `caption('?board= still opens a board, on its canvas')`.
  7. Close the page and `await page.video()?.saveAs('demo-output/canvas-boards.webm')`.
- [x] **Step 2: Write `captions.ts`, `scripts/demo.ts`, the config project, the script and the ignore entry.**
- [x] **Step 3: Record.** Run: `bun run demo canvas-boards`. Expected: `demo-output/canvas-boards.mp4` exists;
  `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 demo-output/canvas-boards.mp4`
  prints `h264,1440,1080,yuv420p`. Watch it once: every caption readable, the board drag visibly moves the whole board.
- [x] **Step 4: Check it stays out of the suite.** Run: `bunx playwright test --list | grep -c demo`. Expected: `0`.
- [x] **Step 5: Commit**
  ```bash
  git add e2e/demo scripts/demo.ts playwright.config.ts package.json .gitignore
  git commit -m "🔧 chore(demo): recorded walkthrough of several boards on one canvas" -m "Reviewers and stakeholders see the feature in a minute without running it: fit canvas, zoom into a board, move one, switch canvas and open a ?board= link, with captions. The recording runs through Playwright against the real app, so it can be redone after every change; it never runs with the e2e suite."
  ```

### Task 9: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status, stage 4 paragraph: PR 2 built: placements, the canvas socket at
  `/api/canvases/:id/live` replacing the per-board one, one canvas view with frames, Fit canvas, switcher,
  `?canvas=`; `e2e/canvas-boards.spec.ts`, `e2e/performance-canvas.spec.ts`; `bun run demo <name>`; the
  Commands line gains `seed --canvas`), `README.md` (the live socket URL and messages; `?canvas=`; moving boards;
  `bun run demo`), `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (tick PR 2's four items),
  `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (record Calls 3, 4, 5, 6, 7, 12 and 13 where the
  design is silent or differs: board changes on the socket, the frame format, the focused board, `?board=` opening
  at zoom 0.7, placement permission until PR 5, login-off identity per canvas, the socket rules),
  `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5 (stage 4: "PR 2 built: several boards on one canvas")

- [x] **Step 1: Update the docs** as listed. Where building changed a call of this plan, update this plan and the
  design in the same commit and say so in the body.
- [x] **Step 2: Run the full gate.**
  Run: `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e`.
  Expected: all PASS (Postgres suites skipped without `TEST_POSTGRES_URL`; this PR adds no storage change).
- [x] **Step 3: Check the production client** with the React tracks on, as CLAUDE.md asks for rendering changes:
  serve `bun run build` from the API and run
  `E2E_BASE_URL=http://localhost:4021 E2E_REACT_TRACKS=on bunx playwright test e2e/performance-canvas.spec.ts --project=chromium`.
  Expected: PASS.
- [x] **Step 4: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs: several boards on one canvas (PR 2)" -m "Records what PR 2 built and the decisions it made where the stage-4 design was silent: board changes on the canvas socket, board ids in text frames, the focused board, ?board= links keeping their view, and placement rights until roles arrive."
  ```

---

## Self-review

- **Spec coverage:** placement with no overlap (Task 1, 2); board origins in layout (Task 1); unplaced row (Task 1);
  new boards placed by their creator (Task 2); canvas socket with subscribe/unsubscribe, `b`, canvas room (Task 3);
  viewport subscription with half-viewport margin and 10 s linger, catch-up on subscribe, all boards loaded over REST
  (Task 4); old socket removed, every spec and the simulator ported (Tasks 3, 4, 5); one React Flow instance, frames
  with titles, culling and Far layer across boards (Task 5); Fit board / Fit canvas, switcher, `?canvas=`, `?board=`
  (Task 6); a board move is one undo step, logged (Task 6, proven in Task 7); N on the board under the pointer,
  nothing on empty canvas (Task 5 routing, Task 7 test); `canvas-boards.spec.ts` and the three-board performance spec
  (Task 7); demo (Task 8). The `denied` message for role loss and the 4403 close are PR 5's; only the `denied` shape
  is introduced here (Call 13).
- **Type consistency:** `BoardFrameSize`, `placementOf`, `boardOrigin`, `boardFrameSize`, `frameRectOf`,
  `nodeId`/`parseNodeId`/`frameId`, `BoardFeed`, `SubscriptionTracker`, `useCanvas`/`CanvasState`/`CanvasLive`,
  `ScopeRegistry`/`useBoardScope`, `UndoStack` targets and `frameDrop` are named the same wherever used.
- **Review Focus:** each of the five lines has a named test in its owning task.
- **Proportion:** interfaces and test assertions only; no function bodies besides the frame layout and command shapes
  the design fixes.

## Changed while building

- Plain `0` is Fit board and `⇧0` Fit canvas; both are inert during a check-in walk, and the `0` key is reserved against card-type gestures.
- Frames are dragged by the title bar only, never during a walk; an overlap shows the 5 s toast "Boards can't overlap".
- At Far the card nodes are hidden and the minimap is the app's own `CanvasMinimap`, drawn from the boards.
- Changed-since dots stay on every board; filters apply only to the focused board.
