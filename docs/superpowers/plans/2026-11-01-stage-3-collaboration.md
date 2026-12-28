# Stage 3: Real-Time Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** About 20 signed-in people on one board with smooth live pointers, presence (people and agents), and Google Docs-style typing in a card's title and description, proven with simulated users and a 20-user performance test.

**Architecture:** A WebSocket beside the existing REST and SSE connects each browser to an in-memory room per board on the one server process. Pointers and presence never reach the change log. Shared text lives in server-side Yjs documents only while a card is open, and is saved as plain text through `store.apply`, so storage backends don't change. A separate pointer layer draws outside React state.

**Tech Stack:** Bun 1.3 (`Bun.serve` websockets), TypeScript, Hono, Yjs, `y-protocols`, CodeMirror 6, `y-codemirror.next`, React, React Flow, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-01-stage-3-collaboration-design.md` (read it first; it holds the reasons).

## As built: where the rulings differed from this plan

The plan is kept as written. These are the decisions taken while building it that differ from it (the spec records them where
the code moved):

- Task 3: a refused upgrade reaches the browser as close 1006, and the client backs off by doubling to the 30 s cap.
- Task 4: the pointer clock offset is slewed with 2 s of kept samples, plus a 40 ms exponential easing of the drawn position
  (`SMOOTH_MS`), not the plan's plain minimum over a window, which stair-steps under jitter. The gap test allows a 30% maximum
  step per frame rather than 25%. A pointer fades after a pause over 1 s only when it moved over 200 board px (`JUMP_DISTANCE`).
- Task 5: simulated draggers write as agent `sim-NN` while their pointers say person `sim-NN`, as the store refuses non-member people.
- Task 6: the 20-browser test runs its Chromium at low priority and adds an unclamped round-trip check; the performance tests
  switch off React's development-only tracks (`console.timeStamp`), and a production-build run proves the budget without that.
- Land all phases together at the end, not per phase: `ship-it` removes the branch and worktree this session runs in.
- Task 9: `mergeOutsideEdit` is a word-level three-way merge, with theirs-then-ours kept on a true conflict; shared prefix and
  suffix are dropped on whole words only; a line-level fallback applies before one hunk past the limits; `ensurePersonKnown`
  stays with login off.
- Task 10: no key buffering before a card's text arrives. The stand-in looks busy and can't take focus, and the chunk preloads
  when idle.
- Task 11: when a true conflict keeps both versions, one space is added where two non-whitespace characters would touch.
  Recovery was redesigned: the server sends `text.saved`, `held` is the last one heard, and every client offers
  `merge(held, seed, doc)`, which the server merges against the seed. This replaced the plan's one restorer, eligibility, covers
  and acked tracking. Closing while disconnected sends `merge(held, latest board, mine)` per attempt for at most 5 minutes, not
  last-write-wins. A closed `EventSource` is reopened with backoff. Remaining duplicates after a crash or an adversarial
  in-flight order are accepted: nothing is lost.
- Task 12: the modal backdrop's blur is removed (it pushed the p95 to 33 to 50 ms with typists). Board undo of a shared-text save
  is skipped, with a notice, when the field changed since that save.

## Global Constraints

- `bun run dev` with no configuration keeps working, with no login. The board works over REST and SSE when the socket doesn't.
- The server is the only writer of board data. Every saved text goes through `store.apply` and lands in the change log with an actor. Pointers and presence are never stored.
- `e2e/performance.spec.ts` budget stays: p95 frame time under 50 ms. A failing budget means fixing the cause, never raising the number.
- No dialog in any meeting interaction. All UI text, docs and comments are in English. Times are 24-hour.
- No host-specific code, Dockerfile or deployment work. One server process only.
- Each phase is one feature branch in its own git worktree, landing through the project `/ship-it`. `main` works after every phase.
- Commits: `emoji type(scope): subject` with a body explaining why; no Co-Authored-By trailers.
- New constants (`src/shared/live.ts`): `POINTER_INTERVAL_MS = 66`, `MAX_POINTER_RATE = 30` per second, `MAX_FRAME_BYTES = 1_048_576`, `MAX_TITLE = 500`, `MAX_DESCRIPTION = 100_000`, `RENDER_DELAY_MS = 100`, `POINTER_GAP_MS = 1000`, `POINTER_IDLE_MS = 5000`, `SAVE_PAUSE_MS = 2000`, `SAVE_MAX_MS = 10_000`, `SESSION_GRACE_MS = 60_000`, `AGENT_WRITE_TTL_MS = 30_000`, `AGENT_SET_TTL_MS = 60_000`, `MAX_DOING = 80`.

## Review Focus

Each line has its test in the task named.

1. One stalled browser in the room (laptop lid half shut, bad Wi-Fi): its pointer frames are dropped rather than queued without limit, and everyone else is unaffected (Task 2).
2. A pointer anchored to a lane the viewer doesn't have yet, or one that was just deleted: that pointer hides until the next sample, with no error or jump (Tasks 1, 4).
3. Pasting more text than a field allows: the paste is refused with an inline reason, the socket stays up, and nothing typed earlier is touched. Without this, an oversized frame would close the socket and the reconnect would resend it forever (Task 10).
4. A laptop asleep for an hour with a card open while others kept editing: on wake it replays only its own unacknowledged typing and doesn't overwrite their work with stale text (Task 11).
5. The same person with the same card open in two tabs, typing in both: they appear once in presence, the text merges, and the log shows one person (Tasks 2, 9).

---

## Phase 1: Live connection and pointers (branch `feat/live-pointers`)

### Task 1: Wire protocol and lane anchors

**Files:**
- Create: `src/shared/live.ts`, `src/shared/live.test.ts`

**Interfaces:**
- Consumes: `laneTops(board, closedLaneIds): Map<Id, { top, height }>` from `src/shared/layout.ts`.
- Produces, in `src/shared/live.ts`, the constants above and:

```ts
export interface PointerAnchor { laneId: Id; x: number; dy: number } // dy: offset from the lane's top; may be outside it
export type TextField = 'title' | 'description';
export interface PresenceEntry {
  key: string;            // actorKey(actor): one per person or agent, however many tabs
  name: string;
  kind: 'person' | 'agent';
  cardIds: Id[];          // cards open, or being worked on
  doing?: string;         // agents only
}
export type ClientMessage =
  | { t: 'hello'; actor: Actor; name: string }           // login off only; with login on it's refused
  | { t: 'pointer'; a: PointerAnchor }
  | { t: 'pointerGone' }
  | { t: 'text.join'; cardId: Id }
  | { t: 'text.leave'; cardId: Id };
export type ServerMessage =
  | { t: 'welcome'; connectionId: string; presence: PresenceEntry[] }
  | { t: 'presence'; presence: PresenceEntry[] }
  | { t: 'pointers'; at: number; moved: { id: string; key: string; name: string; a: PointerAnchor }[]; gone: string[] }
  | { t: 'text.joined'; cardId: Id; epochs: Record<TextField, string> }
  | { t: 'text.closed'; cardId: Id; reason: 'deleted'; by: string }
  | { t: 'text.error'; cardId: Id; field: TextField; message: string };
export function actorKey(actor: Actor): string;   // "person:<id>" or "agent:<id>"
export function toAnchor(p: { x: number; y: number }, tops: LaneTops): PointerAnchor | null; // null when the board has no lanes
export function fromAnchor(a: PointerAnchor, tops: LaneTops, folded: ReadonlySet<Id>): { x: number; y: number } | null; // null for an unknown lane; dy clamped into the lane only when it's folded
export function parseClientMessage(raw: string): ClientMessage | null; // null when malformed
// Binary frames: [kind][field][cardId length][cardId utf-8][payload]
export const TextFrame = { SyncVector: 0, SyncUpdate: 1, Update: 2, Ack: 3, Awareness: 4 } as const;
export type TextFrameKind = (typeof TextFrame)[keyof typeof TextFrame];
export function encodeTextFrame(f: { kind: TextFrameKind; field: TextField; cardId: Id; payload: Uint8Array }): Uint8Array;
export function decodeTextFrame(b: Uint8Array): { kind: TextFrameKind; field: TextField; cardId: Id; payload: Uint8Array } | null;
```

- [x] **Step 1: Write the failing tests** in `src/shared/live.test.ts`:

```ts
test('toAnchor picks the lane under the point, and fromAnchor returns it', () => {
  const tops = laneTops(boardWithLanes([100, 200]), new Set());
  expect(toAnchor({ x: 50, y: 150 }, tops)).toEqual({ laneId: 'l2', x: 50, dy: 50 });
  expect(fromAnchor({ laneId: 'l2', x: 50, dy: 50 }, tops, new Set())).toEqual({ x: 50, y: 150 });
});
test('the same card stays under the pointer for a viewer with a lane above it folded', () => {
  const b = boardWithLanes([100, 200]);
  const a = toAnchor({ x: 50, y: 150 }, laneTops(b, new Set()))!;
  const folded = laneTops(b, new Set(['l1']));
  expect(fromAnchor(a, folded, new Set(['l1']))!.y).toBe(folded.get('l2')!.top + 50);
});
test('inside a folded lane the pointer clamps to its compact header', () => {
  const b = boardWithLanes([100, 200]);
  const folded = laneTops(b, new Set(['l2']));
  const { y } = fromAnchor({ laneId: 'l2', x: 0, dy: 180 }, folded, new Set(['l2']))!;
  expect(y).toBeLessThanOrEqual(folded.get('l2')!.top + folded.get('l2')!.height);
});
test('above and below all lanes use the nearest lane with an offset outside it', () => {
  const tops = laneTops(boardWithLanes([100]), new Set());
  expect(toAnchor({ x: 0, y: -40 }, tops)).toEqual({ laneId: 'l1', x: 0, dy: -40 });
  expect(toAnchor({ x: 0, y: 140 }, tops)).toEqual({ laneId: 'l1', x: 0, dy: 140 });
});
test('an unknown lane resolves to null', () => {
  expect(fromAnchor({ laneId: 'gone', x: 0, dy: 0 }, new Map(), new Set())).toBeNull();
});
test('parseClientMessage refuses non-JSON, unknown types and non-finite coordinates', () => { /* null for each */ });
test('text frames round-trip, and a truncated frame decodes to null', () => { /* … */ });
```

- [x] **Step 2: Run** `bunx vitest run src/shared/live.test.ts`. Expected: FAIL, module not found.
- [x] **Step 3: Implement `src/shared/live.ts`.** The clamp is `Math.min(Math.max(dy, 0), height - 1)` when `folded` has the lane, and no clamp otherwise.
- [x] **Step 4: Run** the same tests. Expected: PASS.
- [x] **Step 5: Commit** as `✨ feat(live): add the wire protocol and lane-relative pointer anchors`.

### Task 2: Socket endpoint and room

**Files:**
- Create: `src/server/guards.ts`, `src/server/live/room.ts`, `src/server/live/room.test.ts`, `src/server/live/hub.ts`, `src/server/live/socket.buntest.ts`
- Modify: `src/server/app.ts:68-74,78-86` (use `guards.ts`), `src/server/main.ts:38-43` (upgrade and `websocket` handler), `vite.config.ts:8` (`'/api': { target, ws: true }`), `package.json` (`test` script adds `./src/server/live/socket.buntest.ts`)

**Interfaces:**
- Consumes: `Auth`, `Principal`, `auth.connections.track(userId, tokenId, close)`, Task 1's types.
- Produces:

```ts
// src/server/guards.ts
export interface Guards { hostAllowed(host: string | null): boolean; originAllowed(origin: string | null): boolean }
export function createGuards(opts: { port: number; publicUrl?: string }): Guards;
// src/server/live/room.ts
export interface LivePeer { send(data: string | Uint8Array): void; close(code: number, reason: string): void; buffered(): number }
export class Room {
  constructor(opts: { now?: () => number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout });
  join(peer: LivePeer, who: { actor: Actor; name: string; role: Role | null }): string; // connection id; sends welcome
  leave(connectionId: string): void;
  pointer(connectionId: string, a: PointerAnchor): void;
  pointerGone(connectionId: string): void;
  setCards(connectionId: string, cardIds: Id[]): void; // Task 7
  get size(): number;
}
// src/server/live/hub.ts
export class LiveHub {
  constructor(store: BoardStore, opts: { auth?: Auth; guards: Guards });
  /** undefined: not a live URL. A Response: refused. */
  upgrade(req: Request, server: Bun.Server): Promise<Response | undefined>;
  readonly websocket: Bun.WebSocketHandler<LiveSocketData>; // maxPayloadLength: MAX_FRAME_BYTES
  /** Saves every dirty session (Task 9). */
  close(): Promise<void>;
}
```

- [x] **Step 1: Write the failing room tests** in `src/server/live/room.test.ts` with fake peers and a fake clock:

```ts
test('a moved pointer reaches others once per interval, batched, and not its sender', () => { /* two pointers, one tick: one frame with both */ });
test('traffic stays linear: 20 peers moving yields one frame per peer per tick', () => { /* 20 peers, tick: each receives exactly one 'pointers' frame */ });
test('pointer messages over MAX_POINTER_RATE per second are dropped', () => { /* 40 in a second: at most 30 applied */ });
test('a stalled peer gets no pointer frames over the buffered limit, and others still do', () => { /* buffered() returns 2 MiB */ });
test('leaving sends gone to the others and presence once', () => { /* … */ });
test('two connections of one actor appear once in presence', () => { /* one entry, key 'person:p1' */ });
test('the timer stops while nothing moves', () => { /* no timer scheduled after an idle tick */ });
```

- [x] **Step 2: Write the failing socket tests** in `src/server/live/socket.buntest.ts` against a real `Bun.serve` on a free port:

```ts
test('login off: hello then pointer reaches a second socket', async () => { /* … */ });
test('a foreign Origin is refused on upgrade', async () => { /* 403, also with login on */ });
test('with login on, a missing Origin is refused', async () => { /* 403 */ });
test('with login on, no session is refused, and a personal token is refused', async () => { /* 401 for both */ });
test('hello is refused with login on: the session decides who you are', async () => { /* the actor stays the session's */ });
test('disabling a user closes their socket', async () => { /* auth.connections.closeUser */ });
test('a malformed frame closes that connection only', async () => { /* the other socket keeps receiving */ });
test('a frame over MAX_FRAME_BYTES closes that connection only', async () => { /* … */ });
test('an unknown board is refused with 404', async () => { /* … */ });
```

- [x] **Step 3: Run** `bunx vitest run src/server/live/room.test.ts && bun test ./src/server/live/socket.buntest.ts`. Expected: FAIL.
- [x] **Step 4: Implement.** Route `GET /api/boards/:id/live` in `main.ts` before `app.fetch`: `fetch(req, server) { return (await live.upgrade(req, server)) ?? app.fetch(req) }`. With login on, authenticate with `auth.authenticate`, require `via === 'session'` and register with `auth.connections.track`. With login off, a connection isn't in the room until its `hello`; messages before it are ignored. Stalled peers: skip `pointers` frames while `buffered() > 1_048_576`, sending their next batch in full. `createApp` takes `guards` so REST and sockets share one rule. SIGINT and SIGTERM call `await live.close()` before `store.close()`.
- [x] **Step 5: Run** the same tests and `bun run test`. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(live): add a per-board room over a guarded WebSocket`.

### Task 3: Client connection

**Files:**
- Create: `src/client/live/connection.ts`, `src/client/live/connection.test.ts`

**Interfaces:**
- Consumes: Task 1's messages.
- Produces:

```ts
export type LiveState = 'connecting' | 'open' | 'closed';
export class LiveConnection {
  constructor(opts: { url: string; hello?: { actor: Actor; name: string }; WebSocketImpl?: typeof WebSocket; random?: () => number; setTimer?: typeof setTimeout });
  readonly state: LiveState;
  on(event: 'state', fn: (s: LiveState) => void): () => void;
  on(event: 'message', fn: (m: ServerMessage) => void): () => void;
  on(event: 'frame', fn: (f: ReturnType<typeof decodeTextFrame>) => void): () => void;
  send(m: ClientMessage): boolean;       // false when not open; nothing queues
  sendFrame(b: Uint8Array): boolean;
  close(): void;
}
```

- [x] **Step 1: Write the failing tests** with a fake WebSocket:

```ts
test('reconnects with a delay doubling from 1 s to 30 s, with jitter', () => { /* random fixed at 1: 1000, 2000, … 30000, 30000 */ });
test('a successful open resets the delay', () => { /* … */ });
test('hello is sent first on every open', () => { /* after a reconnect too */ });
test('close() stops reconnecting', () => { /* … */ });
test('a 401 or 403 upgrade failure keeps retrying at the maximum delay without throwing', () => { /* … */ });
```

- [x] **Step 2: Run** `bunx vitest run src/client/live/connection.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** Jitter multiplies the delay by 0.5 + 0.5·random. `binaryType = 'arraybuffer'`.
- [x] **Step 4: Run** the same test. Expected: PASS.
- [x] **Step 5: Commit** as `✨ feat(live): add a self-reconnecting client connection`.

### Task 4: Pointer layer

**Files:**
- Create: `src/client/live/pointerBuffer.ts`, `src/client/live/pointerBuffer.test.ts`, `src/client/live/PointerLayer.tsx`, `src/client/live/PointerLayer.css`, `src/client/live/useLive.ts`, `src/client/live/color.ts`
- Modify: `src/client/canvas/BoardCanvas.tsx` (mount `<PointerLayer>` inside the flow wrapper; add `data-board-version={board.version}` to the canvas root), `src/client/App.tsx:53` (create the connection, pass `live`)

**Interfaces:**
- Consumes: `fromAnchor`, `toAnchor`, `LiveConnection`, `rf.getViewport()`, `rf.screenToFlowPosition()`, and `closed` lanes from `BoardCanvas`.
- Produces:

```ts
export class PointerBuffer {
  constructor(opts?: { delay?: number; gap?: number; idle?: number }); // RENDER_DELAY_MS, POINTER_GAP_MS, POINTER_IDLE_MS
  push(at: number, a: PointerAnchor): void; // `at` is the batch's server time
  /** Position to draw at client time `now`, or null when hidden; `opacity` covers both fades. */
  sample(now: number, resolve: (a: PointerAnchor) => { x: number; y: number } | null): { x: number; y: number; opacity: number } | null;
}
export function useLive(opts: { boardId: Id; me: Actor; name: string }): LiveHandle;
export interface LiveHandle { connection: LiveConnection; pointers: Map<string, { key: string; name: string; buffer: PointerBuffer }> } // Task 7 adds presence: PresenceStore
```

`PointerLayer` is `pointer-events: none`, renders one element per connection with `data-testid="pointer-<connection id>"`, and its root carries `data-pointer-count` (all tracked pointers, on-screen or not).

- [x] **Step 1: Write the failing buffer tests:**

```ts
test('draws RENDER_DELAY_MS in the past, interpolating between the samples around that moment', () => {
  const b = new PointerBuffer(); const r = (a) => ({ x: a.x, y: a.dy });
  b.push(1000, at(0)); b.push(1066, at(66));
  expect(b.sample(1133, r)!.x).toBeCloseTo(33, 0); // 1133 - 100 = 1033
});
test('past the newest sample it holds still and never extrapolates', () => { /* sample(5000…) x stays at the newest */ });
test('samples more than POINTER_GAP_MS apart fade out then in at the new spot, never animating between', () => {
  /* for t across the gap: x is either the old or the new position, and opacity dips to 0 between */
});
test('after POINTER_IDLE_MS with no movement it fades to hidden', () => { /* null or opacity 0 */ });
test('a sample landing out of order is ignored', () => { /* … */ });
test('an anchor resolving to null hides the pointer without throwing', () => { /* null */ });
test('positions re-resolve at sample time, so a fold moves it with the board', () => { /* different resolve, shifted y */ });
test('a batch time ahead of or behind the client clock changes nothing: the clock offset is learned', () => { /* at + 1 h */ });
```

- [x] **Step 2: Run** `bunx vitest run src/client/live/pointerBuffer.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement the buffer.** Offset: `min(clientReceipt - at)` over the last 50 batches, so delivery jitter doesn't reach the drawn time.
- [x] **Step 4: Implement the layer and hook.** One `requestAnimationFrame` loop in `PointerLayer` reads `rf.getViewport()` and writes `transform` and `opacity` directly on each element. No React state on movement; React state only when the set of connections changes. The loop stops when no pointer is moving or fading. Elements have a constant on-screen size at every zoom, with the name beside the arrow; off-screen ones get `display: none`. Sending: at most every `POINTER_INTERVAL_MS`, only when the anchor changed, also when the viewport moves under a still mouse; `pointerGone` on leaving the window. Colour is a hash of `key` into a fixed palette in `color.ts`. If the modal is open, send `pointerGone` and stop sending.
- [x] **Step 5: Run** `bun run test`, `bun run typecheck` and `bunx playwright test e2e/performance.spec.ts --project=chromium`. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(live): draw other people's pointers gliding above the canvas`.

### Task 5: Simulator and smoothness check

**Files:**
- Create: `scripts/simulate-lib.ts`, `scripts/simulate.ts`, `e2e/pointers.spec.ts`
- Modify: `package.json` (`"simulate": "bun scripts/simulate.ts"`), `e2e/helpers.ts` (add `identifyAs(page, boardId, personId)`)

**Interfaces:**
- Consumes: `/api/boards/:id/live`, Task 1's messages, REST commands.
- Produces:

```ts
export interface CrowdOptions {
  baseUrl: string; board: Id;
  roamers: number;   // pointers sweeping across lanes, as someone panning and zooming would
  draggers: number;  // pointer carries a card along a path, then POSTs card.move on drop
  typists?: { cardId: Id; field: TextField; count: number }; // Task 12
  jitterMs?: number; // random extra send delay
  fixedPath?: { speed: number }; // one straight line at constant board speed, for the smoothness check
}
export interface Crowd { stop(): Promise<void>; stats(): { connected: number; moves: number; writes: number; errors: string[] } }
export function startCrowd(o: CrowdOptions): Promise<Crowd>; // works under Bun and Node (global WebSocket)
```

Bots connect with `hello` as `{ kind: 'person', personId: 'sim-NN' }`, name `Sim NN`, and move on smooth paths sampled at `POINTER_INTERVAL_MS`. Draggers work on separate cards, moving each by ±20 px within its lane and dropping about every 2 s. REST takes any well-formed actor with login off (`toActor`). The CLI: `bun run simulate --url http://localhost:4020 --board demo --users 19 [--draggers 5] [--typing <cardId>]`.

- [x] **Step 1: Write the failing `e2e/pointers.spec.ts`:**

```ts
test('another browser sees my pointer on the same card with different folds', async ({ browser }) => {
  // Two contexts, lane 1 folded in the second. Hover a card in lane 2 in the first.
  // In the second, the pointer element's screen position lies inside that card's box.
});
test('pointers glide: a constant-speed pointer with jittery delivery never jumps', async ({ page }) => {
  const crowd = await startCrowd({ baseUrl: API, board, roamers: 0, draggers: 0, fixedPath: { speed: 300 }, jitterMs: 150 });
  // Record the pointer's translate per animation frame for 5 s, then:
  const steps = frameSteps(trace).filter((s) => s > 0);
  expect(Math.max(...steps)).toBeLessThanOrEqual(median(steps) * 4); // tune from measurement, then pin
  expect(backwardSteps(trace)).toBe(0);
});
test('a reconnect fades the pointer back in instead of flying across the board', async ({ page }) => {
  // Kill the bot's socket, teleport its path, reconnect. No frame moves it between the two spots with opacity above 0.1.
});
test('a pointer stops showing 5 s after it stops moving, and a modal hides it', async ({ browser }) => { /* … */ });
```

- [x] **Step 2: Run** `bunx playwright test e2e/pointers.spec.ts --project=chromium`. Expected: FAIL, no simulator.
- [x] **Step 3: Implement `simulate-lib.ts` and the CLI.**
- [x] **Step 4: Run** the spec. Measure the step ratio on three runs. If 4× is wrong, set the limit just above the worst of the three and note the measurement in a comment. Expected: PASS.
- [x] **Step 5: Commit** as `✅ test(live): add a crowd simulator and guard pointer smoothness`.

### Task 6: Crowd performance: 20 simultaneous users

The owner's requirement: the end-to-end performance test also covers 20 simultaneous users while dragging, panning and zooming. Two tests, because each answers something the other can't. Frame budgets are only meaningful where the measured browser has a CPU core to itself, and only real browsers prove that 20 real clients work.

**Files:**
- Create: `e2e/performance-helpers.ts`, `e2e/performance-crowd.spec.ts`
- Modify: `e2e/performance.spec.ts` (move its gesture helpers to the new file; add card drags), `playwright.config.ts:28-33` (seed a second board: `--board crowd --cards 1000`, both storage branches)

**Interfaces:**
- Consumes: `startCrowd`, `data-pointer-count`, `data-board-version`, `identifyAs`.
- Produces, in `e2e/performance-helpers.ts`, the existing `preset`, `frameTimes`, `scroll`, `shiftScroll`, `dragPan`, `zoomSweep`, `p95`, plus `dragCard(page: Page): Promise<{ times: number[]; cardId: Id }>` (presses a card fully in view, moves it 10 steps of 5 px, drops, asserts the drop reached the server).

- [x] **Step 1: Add card drags to the solo test in `e2e/performance.spec.ts`,** after the existing checks so its "measuring moved nothing" assertion still holds: `times['mid card drag']`, `times['close card drag']`, then assert the version grew by exactly 2 and the budget covers them.

- [x] **Step 2: Write the failing `e2e/performance-crowd.spec.ts`:**

```ts
test.describe.configure({ retries: 1 }); // same reason as performance.spec.ts

test('one measured user among 19 others stays within the budget while everyone pans, zooms and drags', async ({ page, request }) => {
  test.setTimeout(180_000);
  const crowd = await startCrowd({ baseUrl: API, board: 'crowd', roamers: 14, draggers: 5 });
  try {
    await identifyAs(page, 'crowd', 'p-dylan');
    await page.goto('/?board=crowd');
    await expect.poll(() => pointerCount(page)).toBe(19);
    const before = (await getBoard(request, 'crowd')).version;
    const writesBefore = crowd.stats().writes;
    // Far: zoom sweep, scroll, shift-scroll, drag pan. Mid and Close: scroll, shift-scroll, drag pan, card drag.
    // Every entry: p95 under 50 ms, with all frame times in the failure message, as in performance.spec.ts.
    for (const [gesture, ms] of Object.entries(times)) expect(p95(ms), gesture).toBeLessThan(50);
    const { writes, errors } = crowd.stats();
    expect(errors).toEqual([]);
    expect(writes - writesBefore, 'the drags really ran during the measurement').toBeGreaterThan(20);
    expect((await getBoard(request, 'crowd')).version).toBeGreaterThanOrEqual(before + writes - writesBefore);
  } finally { await crowd.stop(); }
});

test('twenty real browsers pan, zoom and drag at once, and all end up agreeing', async ({ browser, request }) => {
  test.setTimeout(300_000);
  // 20 contexts, each identified as its own person, each opening the board at Mid.
  // Every page: expect.poll pointerCount toBe 19.
  // Concurrently in all 20, three rounds of: dragPan, zoom sweep Mid-Close-Mid, dragCard on a card in its own lane.
  // Meanwhile a probe POSTs a harmless note.add once a second, recording round trips.
  // Then:
  //  - the server's version grew by exactly the sum of drags plus probes, and each dragged card sits at its dropped position;
  //  - every page's data-board-version equals the final version within 5 s;
  //  - no page logged a console error or a pageerror;
  //  - the round trip p95 is under 500 ms;
  //  - frame times per page are logged but not asserted: 20 renderers share one machine's CPU, so a budget here would measure the laptop.
});
```

- [x] **Step 3: Run** `bunx playwright test e2e/performance-crowd.spec.ts --project=chromium`. Expected: FAIL until the board is seeded and helpers exist.
- [x] **Step 4: Move the helpers and seed the board.** With `E2E_STORAGE`, the existing "drop the schema first" guidance covers both boards.
- [x] **Step 5: Run** both performance specs. Expected: PASS. **If the budget fails with 19 others but passes solo, that's a finding to fix, not to tune.** Start with what incoming drops re-render, since one drop goes through SSE to every client. Record the worst p95 per gesture in the commit body.
- [x] **Step 6: Run the first test against Postgres too** (`E2E_STORAGE`, per the README). Expected: PASS.
- [x] **Step 7: Commit** as `✅ test(perf): hold the budget with 20 users panning, zooming and dragging`.

**Phase close-out:** `/ship-it`.

---

## Phase 2: Presence (branch `feat/live-presence`)

### Task 7: People's presence on the board and cards

**Files:**
- Create: `src/client/live/PresenceStore.ts`, `src/client/live/PresenceStore.test.ts`, `src/client/live/PresenceBar.tsx`, `src/client/live/PresenceBar.test.tsx`, `src/client/live/CardPresence.tsx`
- Modify: `src/client/canvas/CardNode.tsx` (show `<CardPresence cardId>` at Mid and Close), `src/client/canvas/FarLayer.tsx` (prop `presenceCardIds: ReadonlySet<Id>`; draw a marker in the canvas, no DOM), `src/client/canvas/CardEditor.tsx:220` (avatars in the header), `src/client/canvas/BoardCanvas.tsx` (mount `PresenceBar`)

**Interfaces:**
- Consumes: `presence` messages, `LiveHandle`.
- Produces:

```ts
export class PresenceStore {
  apply(entries: PresenceEntry[]): void;
  /** For useSyncExternalStore: stable references, changing only when that card's list changes. */
  forCard(cardId: Id): readonly PresenceEntry[];
  all(): readonly PresenceEntry[];
  cardsWithPresence(): ReadonlySet<Id>;
  subscribe(fn: () => void): () => void;
}
```

- [x] **Step 1: Write the failing tests:**

```ts
test('forCard returns the same reference when another card changes, so only that card re-renders', () => { /* … */ });
test('PresenceBar: round for people, square for agents, collapses past 8 to +N', () => { /* 10 entries: 8 avatars and "+2" */ });
test('PresenceBar leaves out me', () => { /* … */ });
test('an agent shows its "doing" text in its tooltip', () => { /* … */ });
```

- [x] **Step 2: Run** `bunx vitest run src/client/live`. Expected: FAIL.
- [x] **Step 3: Implement.** Opening the modal sends `text.join` and closing it sends `text.leave`. In this phase the server only records them through `Room.setCards`; Task 9 gives them text behaviour. The room's `presence` broadcast goes out at most every 250 ms.
- [x] **Step 4: Add to `e2e/pointers.spec.ts`:** two contexts; opening a card in one shows an avatar on that card in the other, at Close; at Far the card DOM count stays 0.
- [x] **Step 5: Run** `bun run test` and the spec. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(presence): show who is on the board and in each card`.

### Task 8: Agents as a live presence

**Files:**
- Modify: `src/server/live/hub.ts` (agent presence with expiry; subscribes to the store), `src/server/app.ts` (`POST /api/boards/:id/presence`; `AppOptions.live`), `src/server/mcp.ts:58` (tool), `src/server/mcp.ts:232` (`callTool`; `createMcpHandler` takes `live`), `src/server/main.ts`, `src/client/live/CardPresence.tsx` (pulse on agents, `prefers-reduced-motion` respected)
- Test: `src/server/live/agents.test.ts`, `src/server/app.test.ts`, `src/server/mcp.test.ts`

**Interfaces:**
- Consumes: `store.subscribe`, `tokenActor`, `toActor`, `may('write')`, the room's presence broadcast.
- Produces: `LiveHub.setAgentPresence(boardId: Id, actor: AgentActor, cardId: Id | null, doing?: string): void`; REST body `{ actor, cardId: string | null, doing?: string }`; MCP tool `set_presence` with `board`, `card` (id or null), `doing`, plus the existing agent arguments.

- [x] **Step 1: Write the failing tests:**

```ts
test('an agent write marks it on the touched cards for 30 s', () => { /* fake clock: present at 29 s, gone at 31 s */ });
test('a person write does not', () => { /* … */ });
test('set_presence lasts 60 s and renewing extends it; null clears it', () => { /* … */ });
test('doing over 80 characters is refused as invalid', () => { /* 400 */ });
test('an unknown card is not_found', () => { /* 404 */ });
test('REST: a viewer token is refused, and a person actor is refused', () => { /* 403, 400 */ });
test('MCP: set_presence shows in the room, and tools/list includes it', () => { /* … */ });
test('nothing about presence reaches the change log', () => { /* store.changes unchanged in length */ });
```

- [x] **Step 2: Run** `bunx vitest run src/server/live/agents.test.ts src/server/app.test.ts src/server/mcp.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** `doing` is rendered as text only. Name: from `board.agents`, otherwise the agent id. Expiry sweeps on a timer only while any agent is present, so an idle server does nothing. A new socket's `welcome` includes current agents.
- [x] **Step 4: Run** the same tests. Expected: PASS.
- [x] **Step 5: Commit** as `✨ feat(presence): show agents working on cards, on write or by set_presence`.

**Phase close-out:** `/ship-it`.

---

## Phase 3: Shared typing (branch `feat/shared-text`)

### Task 9: Text sessions on the server

**Files:**
- Create: `src/shared/mergeEdit.ts`, `src/shared/mergeEdit.test.ts`, `src/server/live/textSession.ts`, `src/server/live/textSession.test.ts`
- Modify: `src/shared/types.ts:225-234` (`ChangeEntry` gets `coEditors?: Actor[]` and `via?: 'shared-text'`), `src/server/store.ts:22-27,192-201` (`ApplyOptions` gets the same two, copied onto the entry), `src/server/live/hub.ts` (frames, `text.join`, `text.leave`, shutdown), `package.json` (add `yjs`, `y-protocols`)

**Interfaces:**
- Consumes: `store.apply`, `store.subscribe`, `loginWrite(user)`, `ensureOnRoster`, `auth.accounts.getUser(id)`, `can(role, 'write')`, Task 1's frames.
- Produces:

```ts
// src/shared/mergeEdit.ts
export function mergeOutsideEdit(base: string, ours: string, theirs: string): string;
export function applyTextChange(text: Y.Text, next: string, origin: unknown): void; // minimal prefix/suffix edit
// src/server/live/textSession.ts
export class TextSession {
  constructor(opts: { cardId: Id; card: Pick<Card, 'title' | 'description'>; save: SaveFn; now?; setTimer?; clearTimer?; sessionGraceMs?: number });
  readonly epochs: Record<TextField, string>;
  join(connectionId: string, who: { actor: Actor; canWrite: () => Promise<boolean> }, send: (frame: Uint8Array) => void): void;
  leave(connectionId: string): Promise<void>;           // saves when someone leaves
  receive(connectionId: string, frame: DecodedFrame): Promise<void>;
  outsideEdit(field: TextField, text: string): void;
  flush(): Promise<void>;
  readonly dirty: boolean;
}
export type SaveFn = (patch: Partial<Record<TextField, string>>, actor: Actor, coEditors: Actor[]) => Promise<void>;
```

Each card has two Yjs documents and two awarenesses, one per field, which is why `epochs` is per field. `y-codemirror.next` keeps one caret per awareness, so a shared one would have two editors fighting over it.

- [x] **Step 1: Write the failing `mergeOutsideEdit` tests:**

```ts
test('nothing of ours: theirs wins', () => expect(mergeOutsideEdit('abc', 'abc', 'abXc')).toBe('abXc'));
test('apart: both apply', () => expect(mergeOutsideEdit('hello world', 'hello brave world', 'hello world!')).toBe('hello brave world!'));
test('overlapping: both survive, theirs then ours', () => expect(mergeOutsideEdit('abcd', 'aXd', 'aYd')).toBe('aYXd'));
test('same edit on both sides is not doubled', () => expect(mergeOutsideEdit('ab', 'abX', 'abX')).toBe('abX'));
test('empty base', () => expect(mergeOutsideEdit('', 'mine', 'theirs')).toBe('theirsmine'));
```

- [x] **Step 2: Write the failing session tests,** using real `Y.Doc` clients and a fake clock:

```ts
test('two clients typing converge, with no duplicated seed', () => { /* … */ });
test('saves 2 s after a pause, at most 10 s after the first unsaved edit', () => { /* typing every second: a save at 10 s */ });
test('leaving and closing save at once', () => { /* … */ });
test('actor is the last typist, others in coEditors; a sole typist has none', () => { /* … */ });
test('two tabs of one person: one actor, no coEditors', () => { /* … */ });
test('a blank title is not saved, and text.error says why', () => { /* … */ });
test('a newline in a title becomes a space in the document and at save', () => { /* … */ });
test('over the limit is not saved and reported; under it again saves', () => { /* 500 and 100,000 */ });
test('a failed save retries with backoff and stays dirty', () => { /* … */ });
test('a viewer update is refused and not merged; a demotion applies to the next one', () => { /* canWrite false */ });
test('an outside edit merges into the document and shows to clients', () => { /* … */ });
test('its own save is not treated as an outside edit', () => { /* … */ });
test('a queued save overtaking an outside write converges in one more save', () => { /* … */ });
test('an empty session saves, lives SESSION_GRACE_MS, then ends; rejoining inside it keeps the epoch', () => { /* … */ });
test('every update is acknowledged after it is merged', () => { /* Ack with the update counter */ });
```

Plus in `socket.buntest.ts`: `text.join` for an unknown card is refused, `card.delete` sends `text.closed` with `by`, and SIGTERM-style `live.close()` saves dirty text before the store closes.

- [x] **Step 3: Run** `bunx vitest run src/shared/mergeEdit.test.ts src/server/live/textSession.test.ts`. Expected: FAIL.
- [x] **Step 4: Implement.** The hub's `SaveFn` calls `ensureOnRoster` then `store.apply(boardId, { type: 'card.update', cardId, patch }, actor, { ...loginWrite, coEditors, via: 'shared-text' })`. Outside edits: the hub's store subscriber sends any `card.update` touching a field to `outsideEdit`, unless it has `via: 'shared-text'` and this session's in-flight text. Per-connection frames run in a queue, as `canWrite` awaits `getUser` per update. A saved text identical to `lastSaved` is skipped. `store.close()` runs after `live.close()`.
- [x] **Step 5: Run** the tests, `bun run test`, and the storage suites with the new entry keys. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(text): merge shared typing on the server and save it as plain text`.

### Task 10: Shared fields in the modal

**Files:**
- Create: `src/client/live/textDoc.ts`, `src/client/live/textDoc.test.ts`, `src/client/canvas/SharedField.tsx`, `src/client/canvas/SharedField.css`, `e2e/shared-text.spec.ts`
- Modify: `src/client/canvas/CardEditor.tsx:234-244,368-376` (title and description), `src/client/canvas/CardModal.tsx:38-43` (initial focus and passing `sharedText`), `src/client/canvas/BoardCanvas.tsx:854` (passes it to the modal), `package.json` (add `@codemirror/state`, `@codemirror/view`, `y-codemirror.next`)

**Interfaces:**
- Consumes: `LiveConnection`, `decodeTextFrame`, `mergeOutsideEdit`, Task 9's frames.
- Produces:

```ts
export class TextDoc {  // client side of one field: Y.Doc, Awareness, frames
  constructor(opts: { connection: LiveConnection; cardId: Id; field: TextField; me: { name: string; color: string } });
  readonly text: Y.Text; readonly awareness: Awareness;
  readonly acked: string; readonly lastSaved: string;
  status: 'syncing' | 'live' | 'reconnecting';
  on(e: 'replaced' | 'status' | 'error', fn: (...a: never[]) => void): () => void;
  destroy(): void;
}
// CardEditor gets one new optional prop:
sharedText?: { connection: LiveConnection; me: { name: string; color: string } };
```

`SharedField` is lazy-loaded (`React.lazy`), so CodeMirror stays out of the first load. Its Suspense fallback is the existing `Commit` field, read-only. **Solo mode (spec 6.5):** when `sharedText` is absent or the connection isn't `open` when the modal opens, `CardEditor` renders today's `Commit` fields, with an indicator "Live editing unavailable". All existing `CardEditor` tests keep passing unchanged.

- [x] **Step 1: Write the failing `TextDoc` tests** with a fake connection: joins and syncs; never seeds locally; sends only its own updates; a server frame doesn't echo; `acked` follows `Ack`; `text.error` emits `error`.

- [x] **Step 2: Write the failing `e2e/shared-text.spec.ts`:**

```ts
test('two people in one description see each other typing live, carets included', async ({ browser }) => {
  // Two contexts type at different spots. Both show the same merged text within 1 s, and each shows the other's caret with a name.
});
test('a third person outside the card sees the text after the pause, without a reload', async ({ browser }) => { /* … */ });
test('the same in the title: Enter leaves the field, and no newline is added', async ({ browser }) => { /* … */ });
test('a viewer sees live typing and cannot type', async () => { /* access project: contenteditable false; server refuses too */ });
test('an agent write merges into a description while someone types', async ({ browser, request }) => { /* both texts survive */ });
test('pasting over the limit is refused inline, the socket stays up and earlier text is untouched', async ({ page }) => {
  // Paste 150,000 characters into the description: inline reason; connection state still open; the text unchanged; typing still merges.
});
test('with the socket blocked, the card edits and saves in solo mode', async ({ page }) => {
  // page.routeWebSocket closes the live URL. The indicator shows, and an edit saves on blur via REST.
});
test('deleting a card closes the modal for someone else in it, with a toast naming who', async ({ browser }) => { /* … */ });
```

- [x] **Step 3: Run** `bunx vitest run src/client/live/textDoc.test.ts && bunx playwright test e2e/shared-text.spec.ts --project=chromium`. Expected: FAIL.
- [x] **Step 4: Implement `TextDoc` and `SharedField`.** Own thin provider over the shared socket (not `y-websocket`, which needs a socket of its own). `yCollab(ytext, awareness, { undoManager })` with plain text only. A `transactionFilter` refuses an insert past `MAX_TITLE` or `MAX_DESCRIPTION` and shows the reason inline; the title also turns pasted newlines into spaces, and Enter blurs. `aria-label` stays `Title` and `Description` on `contentDOM`, so existing tests' `getByLabel` selectors find them. `readOnly` for viewers. Modal focus: `SharedField` focuses itself with the caret at the end; `CardModal`'s `initialFocus` handles only the fallback textarea. On close, leaving the session saves, as blur did. Update `e2e/modal.spec.ts` selectors only if `fill` can't work on `contentDOM`.
- [x] **Step 5: Run** the spec, `bun run test` and `bunx playwright test --project=chromium`. Expected: PASS.
- [x] **Step 6: Check the first load.** `bun run build`, and confirm CodeMirror and Yjs sit in a chunk the main bundle doesn't import statically.
- [x] **Step 7: Commit** as `✨ feat(text): edit titles and descriptions together in the card modal`.

### Task 11: Reconnecting without losing or duplicating text

**Files:**
- Modify: `src/client/live/textDoc.ts`, `src/server/live/textSession.ts`, `src/shared/live.ts` (`ClientMessage` gains `{ t: 'text.recover'; cardId: Id; field: TextField; text: string; lastSaved: string }`), `src/client/canvas/SharedField.tsx` (indicator), `src/client/canvas/CardModal.tsx` (close while disconnected)
- Test: `src/client/live/textDoc.test.ts`, `src/server/live/textSession.test.ts`, `e2e/shared-text-recovery.spec.ts`, `e2e/recovery-server.ts`

**Interfaces:**
- Consumes: `mergeOutsideEdit`, `acked`, `lastSaved`, `epochs`.
- Produces: `TextSession.recover(field, text, lastSaved): boolean` (true only for the first caller whose `lastSaved` equals the seed; marks the session recovered). `e2e/recovery-server.ts` starts the API on its own port with a control endpoint that restarts it by SIGTERM or `kill -9` on request, as `e2e/access-server.ts` does for its own needs.

- [x] **Step 1: Write the failing unit tests** per spec 6.4:

```ts
test('same epoch: offline edits merge by normal sync', () => { /* … */ });
test('new epoch, own unacknowledged typing: replayed onto the new text, once', () => { /* … */ });
test('new epoch, two clients: the first eligible one restores acknowledged text; the second replays only its own', () => {
  // A and B share acked 'XY'. Crash. Seed ''. Both return. Final text contains XY exactly once, plus each one's unacked typing.
});
test('a client whose lastSaved differs from the seed does not restore', () => { /* … */ });
test('an hour asleep while others edited: only own unacknowledged typing is replayed, never stale text', () => {
  // acked 'old', others saved 'old plus work', client typed ' mine' offline: 'old plus work mine'.
});
test('the card deleted meanwhile: the document closes and nothing is written', () => { /* … */ });
```

- [x] **Step 2: Write the failing `e2e/shared-text-recovery.spec.ts`,** two people typing throughout, asserting all acknowledged text appears exactly once:

```ts
test('survives a dropped socket', /* page.routeWebSocket closes it; typing continues; reconnects */);
test('survives a clean server restart (SIGTERM)', /* … */);
test('survives kill -9', /* the saved text plus recovery; no duplicates */);
test('closing the modal while disconnected sends the text over REST', /* … */);
test('reconnecting shows only the small indicator: no dialog, and typing never blocks', /* … */);
```

- [x] **Step 3: Run** `bunx vitest run src/client/live/textDoc.test.ts src/server/live/textSession.test.ts && bunx playwright test e2e/shared-text-recovery.spec.ts --project=chromium`. Expected: FAIL.
- [x] **Step 4: Implement** as spec 6.4. Replacing a document rebuilds the CodeMirror state and keeps the caret by offset. `acked` is kept as a map from the update counter to text, cleared on each ack.
- [x] **Step 5: Run** the same tests. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(text): recover typing after drops, restarts and crashes`.

### Task 12: Undo, and typists in the crowd test

**Files:**
- Modify: `src/client/canvas/BoardCanvas.tsx:377-383` (push qualifying saves), `src/client/live/textDoc.ts` (expose which cards I typed in), `scripts/simulate-lib.ts` (typists), `e2e/performance-crowd.spec.ts`, `e2e/shared-text.spec.ts`

**Interfaces:**
- Consumes: `useBoard`'s `onChange`, `UndoStack.push(entry)`, `ChangeEntry.via`, `ChangeEntry.coEditors`, `sameActor`.
- Produces: `startCrowd`'s `typists` option now works, typing at about 5 characters per second through the real socket.

- [x] **Step 1: Write the failing tests** in `e2e/shared-text.spec.ts`:

```ts
test('⌘Z in a field undoes only my typing', async ({ browser }) => { /* A and B type; A's ⌘Z removes A's text only */ });
test('after closing, board ⌘Z steps back a save I made alone', async ({ page }) => { /* … */ });
test('a save with coEditors is not on my undo stack', async ({ browser }) => { /* ⌘Z does not touch it */ });
test('undo arriving while someone else is in the card merges for them', async ({ browser }) => { /* … */ });
```

- [x] **Step 2: Extend the crowd tests:** the measured test adds `typists: { cardId, field: 'description', count: 2 }` (taken from the roamers, so 19 stays 19), keeps the same budget, and also measures an open modal with those typists running: the local user types into the same card, and every typist's text arrives. Stats report no errors. The twenty-browser test: two contexts type in one shared card during the rounds, and that text is exact at the end. Its exact version count now leaves out entries with `via: 'shared-text'`, read from `/changes`.

- [x] **Step 3: Run** `bunx playwright test e2e/shared-text.spec.ts e2e/performance-crowd.spec.ts --project=chromium`. Expected: FAIL.
- [x] **Step 4: Implement.** In `BoardCanvas`, via `onChange`: an entry with `via === 'shared-text'`, `sameActor(entry.actor, me)`, no `coEditors`, on a card this tab typed in, goes to `undo.push`. The undo manager's scope is the local Yjs origin.
- [x] **Step 5: Run** the same tests and `bun run test`. Expected: PASS.
- [x] **Step 6: Commit** as `✨ feat(text): undo own typing, and hold the budget with typists in the crowd`.

**Phase close-out:** `/ship-it`.

---

## Phase 4: Proof with login, and docs (branch `docs/stage-3-close`)

### Task 13: Access in a browser, and the record

**Files:**
- Modify: `e2e/access.spec.ts`, `README.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-10-28-smartcards-design.md`, `docs/superpowers/specs/2026-11-01-stage-3-collaboration-design.md`, `docs/superpowers/plans/2026-11-01-stage-3-roadmap.md`

**Interfaces:** consumes everything above; produces nothing new.

- [x] **Step 1: Write the failing `e2e/access.spec.ts` additions** against the fake provider:

```ts
test('a signed-in viewer appears with a pointer and in presence, and sees typing, but cannot type', /* … */);
test('demoting an editor mid-typing stops their next update; they see why inline', /* … */);
test('disabling a user removes their pointer and presence from everyone', /* … */);
test('the live URL refuses no session and a foreign Origin', /* … */);
test('names come from the signed-in user, not the client', /* no hello accepted */);
```

- [x] **Step 2: Run** `bunx playwright test e2e/access.spec.ts --project=access`. Expected: FAIL only where a gap remains; fix those in the owning code.
- [x] **Step 3: Run the owner's check.** `bun run dev` and `bun run simulate --url http://localhost:4020 --board demo --users 19 --draggers 5 --typing <card>` with a browser open. Report what it looks like to the owner, since "jumping pointers" is their judgement to make, not only a test's.
- [x] **Step 4: Docs.** README: `bun run simulate`, how to see 20 users, MCP `set_presence`, the socket's Origin rule, that a host needs one long-running process. `CLAUDE.md`: Status, commands, the crowd tests in the budget note. Main design: mark stage 3 built. Stage 3 design: note anything that changed. Keep the roadmap's checkboxes current.
- [x] **Step 5: Run the full gate** `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e`, and with `TEST_POSTGRES_URL` set. Expected: PASS.
- [x] **Step 6: Commit** as `📝 docs(stage-3): record what shipped and how to see 20 users`.

**Phase close-out:** `/ship-it`.
