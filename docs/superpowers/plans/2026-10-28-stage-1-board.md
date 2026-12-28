# Smartcards — Stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local, presenter-driven Smartcards: infinite canvas of flippable status cards on business-value
swimlanes, typed relations, filters, check-in mode and animations, written to by people (UI) and agents (REST + MCP).

**Architecture:** One TypeScript package. `src/shared` holds the domain types and a pure, deterministic command reducer
(`applyCommand`) used by both server and client. The server (Hono on Bun) is the only writer: it applies commands,
appends them to a per-board change log, writes the materialised board atomically, and pushes resolved changes over SSE;
the client re-applies the same reducer to stay in sync. The client is React + Vite with React Flow for the canvas, a
separate canvas layer for the far zoom level, and an HTML lane layer rendered in flow coordinates.

**Tech Stack:** Bun (package manager + server runtime), TypeScript, Hono, React, Vite, `@xyflow/react`, `canvas-confetti`,
Vitest (+ jsdom, @testing-library/react), Playwright, Biome.

**Spec:** `docs/superpowers/specs/2026-10-28-smartcards-design.md` — read it before any task.

## Global Constraints

- TypeScript throughout; package manager **bun**; dependencies at latest stable (`bun add <pkg>` without pins).
- Canvas on React Flow `@xyflow/react` (MIT, free version). No paid add-ons.
- The server is the only writer of board data. Every change goes through `applyCommand` and lands in the change log
  with an actor. No support for hand-edited board files.
- Writes are validated and atomic (write temp file, then rename). Ids are stable strings.
- Server binds to `127.0.0.1` only (default port **4020**); reject a foreign `Host`, a foreign `Origin` on writes, and
  non-`application/json` bodies on POST/PUT/PATCH (same rules as `../depgraph/server.mjs:139-148`).
- Errors are JSON `{ "ok": false, "error": "…" }` with status 400 (invalid), 404 (not found), 409 (conflict), 415.
- Colours are plain `#rrggbb`. Everything in English; times displayed 24-hour.
- Must stay fluid at ~1,000 cards: cull off-screen elements; far zoom uses one canvas, not one DOM node per card.
- Meeting interactions never open a dialog: ⌥-click toggles Done, ⌃-click opens the status pop-up (one key sets the
  status), **N** creates a card at the pointer, ⌘Z / ⇧⌘Z undo/redo. No `window.alert/confirm/prompt` anywhere.
- Commits: Conventional Commits with emoji (`✨ feat(scope): …`, `✅ test`, `🔧 chore` …), body explains why, no
  Co-Authored-By trailers; end each message with
  `Claude-Session: <session url>`.

## Review Focus

1. **⌃-click on macOS fires `contextmenu`, not `click`.** It must open the status pop-up and suppress the browser menu
   (Task 11, e2e test `ctrl-click opens status popup without context menu`).
2. **Undo after someone else changed the same card.** Undoing my status change must not revert an agent's later title
   change (Task 3, test `inverse of card.update only touches patched fields`; Task 11 e2e `undo keeps agent edit`).
3. **Config edits that orphan data.** Removing a status/type/zone/person still referenced by cards, or a Done status
   without role `done`, must be refused with 409, never silently break cards (Task 4, `config.update rejects…` tests).
4. **Crash mid-write / truncated change log.** A half-written last line in `changes.jsonl` or a stale `board.json` must
   load cleanly (Task 6, `recovers from truncated log` and `replays entries newer than board.version`).
5. **Typing in an input while shortcuts are live.** Pressing N, F, digits or ⌘Z while editing a title or field must type
   text, not create cards or set statuses (Task 11, test `shortcuts ignored inside editable elements`).

---

## File Structure

```
package.json, tsconfig.json, vite.config.ts, vitest.config.ts, playwright.config.ts, biome.json, index.html
src/shared/
  types.ts          domain types (Board, Card, Lane, ValueCard, Actor, Command, ChangeEntry, FilterState …)
  defaults.ts       default statuses/types/relation types, createBoard()
  validate.ts       validateBoard(): structural + referential checks
  layout.ts         geometry constants, laneTops(), laneAt(), zoneAt(), cardRect()
  placement.ts      placeCard(), tidyLane()
  commands.ts       applyCommand() reducer, CommandError
  derive.ts         status roles, laneRollup, lane closed/readyToClose, relationChain, changedCardIds
  filters.ts        cardVisibility(), relationVisible()
  checkin.ts        checkInOrder(), walk step functions, summarizeCheckIn()
  celebrate.ts      celebrationFor()
  testing.ts        makeBoard() and actor helpers for tests
src/server/
  store.ts          BoardStore: files, change log, recovery, snapshots, subscribe
  app.ts            Hono app: guards, REST, SSE
  mcp.ts            MCP JSON-RPC handler (tools → commands)
  main.ts           entry: args, Bun.serve, static dist in production
src/client/
  main.tsx, App.tsx, styles.css
  api.ts            REST + SSE client; useBoard()
  identity.ts       current person (localStorage)
  BoardPicker.tsx, IdentityPicker.tsx
  canvas/BoardCanvas.tsx, canvas/CardNode.tsx, canvas/CardBack.tsx, canvas/LaneLayer.tsx,
  canvas/LaneHeader.tsx, canvas/FarLayer.tsx, canvas/RelationEdge.tsx, canvas/zoom.ts, canvas/ZoomControls.tsx
  interaction/undo.ts, interaction/useShortcuts.ts, interaction/StatusPopup.tsx, interaction/gestures.ts
  toolbar/FilterBar.tsx, toolbar/ViewsMenu.tsx
  settings/BoardSettings.tsx
  checkin/useCheckIn.ts, checkin/CheckInBar.tsx, checkin/Summary.tsx
  effects/useCelebrations.ts, effects/celebrations.css
scripts/seed-demo.ts
e2e/*.spec.ts
```

Unit tests are colocated as `*.test.ts(x)`. Client component tests start with `// @vitest-environment jsdom`.

---

## Phase 1: Shared domain logic

### Task 1: Scaffold, domain types, defaults and validation

**Files:**
- Create: `package.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `src/shared/types.ts`,
  `src/shared/defaults.ts`, `src/shared/validate.ts`, `src/shared/testing.ts`
- Test: `src/shared/validate.test.ts`

**Interfaces:**
- Produces (`src/shared/types.ts`) — exact shapes, used everywhere:

```ts
export type Id = string;
export type StatusRole = 'open' | 'attention' | 'done' | 'dropped';
export interface StatusDef { id: Id; name: string; color: string; badge: string; key: string; role: StatusRole }
export interface CardTypeDef { id: Id; name: string; icon: string }
export type FieldKind = 'text' | 'longtext' | 'link' | 'date' | 'number' | 'person';
export interface FieldDef { id: Id; name: string; kind: FieldKind }
export interface RelationTypeDef { id: Id; name: string; color: string; line: 'solid' | 'dashed' | 'dotted' }
export interface ZoneDef { id: Id; name: string; x: number; width: number } // x relative to lane content area
export interface Person { id: Id; name: string; initials: string }
export interface AgentDef { id: Id; name: string }
export type Actor =
  | { kind: 'person'; personId: Id }
  | { kind: 'agent'; agentId: Id; initiative: 'request'; onBehalfOf: Id }
  | { kind: 'agent'; agentId: Id; initiative: 'self' };
export type Stamp = { by: Actor; at: string }; // at = ISO timestamp
export interface OwnerRef { kind: 'person' | 'agent'; id: Id }
export interface Note { id: Id; text: string; by: Actor; at: string }
export type Priority = 1 | 2 | 3 | 4 | null;
export interface Card {
  id: Id; laneId: Id; zoneId: Id | null; x: number; y: number; // x/y relative to the lane content area
  title: string; typeId: Id | null; statusId: Id; previousStatusId: Id | null; priority: Priority;
  owner: OwnerRef | null; description: string; fields: Record<Id, string | number | null>;
  notes: Note[]; link: string | null; createdBy: Stamp; updatedAt: string;
}
export interface ValueCard {
  id: Id; title: string; target: { current: number; target: number; unit: string } | null; achieved: Stamp | null;
}
export interface Lane { id: Id; title: string; height: number; valueCards: ValueCard[] } // order = index in Board.lanes
export interface Relation { id: Id; typeId: Id; from: Id; to: Id }
export type Baseline = { kind: 'lastCheckIn' } | { kind: 'window'; hours: number };
export interface CheckInSession { id: Id; startedAt: string; startedBy: Actor; baseline: Baseline }
export interface FilterState {
  hiddenStatusIds: Id[]; hiddenTypeIds: Id[]; priorities: Priority[] | null; ownerIds: Id[] | null;
  laneIds: Id[] | null; zoneIds: Id[] | null; provenance: ('person' | 'request' | 'self')[] | null;
  changedOnly: boolean; hiddenRelationTypeIds: Id[]; mode: 'hide' | 'dim';
}
export type ViewportPreset = 'far' | 'mid' | 'close' | 'fitBoard';
export interface SavedView { id: Id; name: string; filter: FilterState; viewport: ViewportPreset | null }
export interface Board {
  id: Id; title: string; description: string; version: number; // version = seq of last applied change
  statuses: StatusDef[]; doneStatusId: Id; types: CardTypeDef[]; fields: FieldDef[];
  relationTypes: RelationTypeDef[]; zones: ZoneDef[]; people: Person[]; agents: AgentDef[];
  lanes: Lane[]; cards: Card[]; relations: Relation[]; views: SavedView[];
  activeCheckIn: CheckInSession | null; lastCheckIn: { id: Id; endedAt: string } | null;
}
export interface ChangeEntry {
  seq: number; at: string; actor: Actor; checkInId: Id | null;
  command: Command;          // resolved: all generated ids and positions filled in, so re-applying is deterministic
  inverse: Command | null;   // null for commands that cannot be undone (checkIn.*)
  cardIds: Id[];             // cards touched, for "changed since"
}
// Command union: defined in this file, documented in Task 3.
```

- Produces: `defaults.ts` → `DEFAULT_STATUSES`, `DEFAULT_TYPES`, `DEFAULT_RELATION_TYPES`, `EMPTY_FILTER: FilterState`,
  `createBoard(id: Id, title: string): Board` (no lanes/people, version 0, `doneStatusId: 'done'`).
- Produces: `validate.ts` → `validateBoard(board: Board): string[]` (empty = valid).
- Produces: `testing.ts` → `makeBoard(): Board` (defaults + lanes `lane-a`, `lane-b` height 240, zones `must` x 0 w 900
  and `nice` x 900 w 500, person `p-dylan` "Dylan"/"DV", agent `a-bot` "feeds-bot"), `asPerson: Actor` (p-dylan),
  `asAgentSelf: Actor`, `asAgentFor: Actor` (on behalf of p-dylan), `ctx(n = 0)` returning
  `{ now: '2026-10-28T09:00:0n.000Z', newId: () => 'id-<counter>' }`.

Default values (copy exactly):

| Status id | name | color | badge | key | role |
|---|---|---|---|---|---|
| `not-started` | Not started | `#8a94a6` | ○ | 1 | open |
| `in-progress` | In progress | `#e0a100` | ⧗ | 2 | open |
| `blocked` | Blocked | `#d64545` | ✕ | 3 | attention |
| `needs-decision` | Needs decision | `#8a5cd6` | ? | 4 | attention |
| `done` | Done | `#2e9e5b` | ✓ | 5 | done |

Types: `integration` ⬡, `migration` ◆, `decision` ◇, `capability` ▣, `risk` ⚠.
Relation types: `blocks` `#d64545` dashed, `needs` `#555555` solid, `relates-to` `#8a94a6` dotted.

- [x] **Step 1: Scaffold.** `bun init -y`; set `"type": "module"`; `bun add -d typescript vitest jsdom @testing-library/react
  @testing-library/user-event @biomejs/biome @types/react @types/react-dom`; scripts `test: "vitest run"`,
  `typecheck: "tsc --noEmit"`, `lint: "biome check ."`. `tsconfig`: strict, `moduleResolution: "bundler"`,
  `jsx: "react-jsx"`, `noUncheckedIndexedAccess: true`. Vitest default environment `node`.

- [x] **Step 2: Write the failing tests** in `src/shared/validate.test.ts`:

```ts
test('default board is valid', () => expect(validateBoard(makeBoard())).toEqual([]));
test('rejects card with unknown status', () => {
  const b = makeBoard(); b.cards.push({ ...cardFixture(), statusId: 'nope' });
  expect(validateBoard(b)).toContain('card c1: unknown status "nope"');
});
test('rejects done status without role done', () => {
  const b = makeBoard(); b.doneStatusId = 'blocked';
  expect(validateBoard(b)).toContain('doneStatusId "blocked" must have role "done"');
});
test('rejects duplicate status keys and bad colours', () => {
  const b = makeBoard(); b.statuses[1] = { ...b.statuses[1]!, key: '1', color: 'red' };
  expect(validateBoard(b)).toEqual(expect.arrayContaining(['duplicate status key "1"', 'status in-progress: color must be #rrggbb']));
});
test('rejects relation to missing card and self-relation', () => { /* two relations → two messages */ });
test('rejects references to unknown lane, zone, type, owner and requester', () => { /* one message each */ });
```

  (`cardFixture()` lives in `testing.ts`: card `c1` in `lane-a`, zone `must`, status `not-started`, created by `asPerson`.)

- [x] **Step 3: Run** `bun run test src/shared` → FAIL (module not found).
- [x] **Step 4: Implement** `types.ts`, `defaults.ts`, `testing.ts`, `validate.ts`. Validation covers: unique ids per
  collection, `#rrggbb` colours, single-character unique status keys, `doneStatusId` exists with role `done`, every
  reference (card → lane/zone/type/status/owner, relation → type/cards, stamps → people/agents, `onBehalfOf` → people),
  no self-relations, at most one relation per `(typeId, from, to)`.
- [x] **Step 5: Run** `bun run test src/shared && bun run typecheck && bun run lint` → all pass.
- [x] **Step 6: Commit** `✨ feat(shared): domain types, defaults and board validation`.

---

### Task 2: Layout geometry and card placement

**Files:**
- Create: `src/shared/layout.ts`, `src/shared/placement.ts`
- Test: `src/shared/placement.test.ts`

**Interfaces:**
- Consumes: `Board`, `Card`, `Lane`, `ZoneDef` (Task 1).
- Produces (`layout.ts`): `HEADER_WIDTH = 260`, `CARD_W = 200`, `CARD_H = 130`, `GAP = 20`, `COLLAPSED_LANE_H = 64`,
  `DEFAULT_LANE_H = 240`; `laneTops(board: Board, closedLaneIds: Set<Id>): Map<Id, { top: number; height: number }>`
  (lanes stacked in array order, closed lanes use `COLLAPSED_LANE_H`); `laneAt(board, closed, flowY: number): Id | null`;
  `zoneAt(board, contentX: number): Id | null`; `cardRect(card, tops): { x: number; y: number; w: number; h: number }`
  in flow coordinates (`x = HEADER_WIDTH + card.x`, `y = top + card.y`). Card footprint is the same at every zoom level.
- Produces (`placement.ts`): `placeCard(board: Board, laneId: Id, zoneId: Id | null, relatedCardIds: Id[]): { x: number; y: number }`;
  `tidyLane(board: Board, laneId: Id): { cardId: Id; x: number; y: number }[]`.

- [x] **Step 1: Write the failing tests:**

```ts
test('first card goes to the top-left slot of its zone', () =>
  expect(placeCard(makeBoard(), 'lane-a', 'nice', [])).toEqual({ x: 900 + GAP, y: GAP }));
test('skips occupied slots', () => { /* card at {GAP,GAP} in must → next slot x = GAP*2 + CARD_W */ });
test('places near a related card when given', () => { /* related card at x=600 → result's slot is the free slot closest to it */ });
test('grows into a new row when the zone row is full', () => { /* fill the row → y = GAP*2 + CARD_H */ });
test('tidyLane orders attention first, then priority, then title, row-major per zone', () => { /* exact positions */ });
test('laneAt/zoneAt map flow coordinates, closed lanes are collapsed', () => { /* lane-a closed → lane-b top = COLLAPSED_LANE_H */ });
```

- [x] **Step 2: Run** `bun run test src/shared/placement` → FAIL.
- [x] **Step 3: Implement.** Slots form a grid of pitch `(CARD_W+GAP, CARD_H+GAP)` starting at `(zone.x + GAP, GAP)`,
  row width = zone width (whole content width 1400 when no zones). A slot is free if no card rect in that lane
  intersects it. With related cards, pick the free slot with the smallest distance to the related cards' centroid,
  searching rows up to `maxRow + 1`. `tidyLane` uses the same grid; ordering uses `statusRole` (Task 4 needs the same
  helper: define `statusRole(board, statusId): StatusRole` here in `layout.ts` and re-export from `derive.ts`).
- [x] **Step 4: Run** → PASS. **Step 5: Commit** `✨ feat(shared): lane geometry and card placement`.

---

### Task 3: Command reducer — cards, notes, relations, undo inverses

**Files:**
- Modify: `src/shared/types.ts` (add `Command` union)
- Create: `src/shared/commands.ts`
- Test: `src/shared/commands.test.ts`

**Interfaces:**
- Consumes: `placeCard` (Task 2), `validateBoard` (Task 1).
- Produces:

```ts
export type CardInput = { id?: Id; laneId: Id; title: string; zoneId?: Id | null; typeId?: Id | null; statusId?: Id;
  priority?: Priority; owner?: OwnerRef | null; description?: string; fields?: Card['fields']; link?: string | null;
  x?: number; y?: number; relatedTo?: Id[] };
export type CardPatch = Partial<Pick<Card, 'title' | 'typeId' | 'priority' | 'owner' | 'description' | 'fields' | 'link'>>;
export type Command =
  | { type: 'card.create'; card: CardInput }
  | { type: 'card.update'; cardId: Id; patch: CardPatch }
  | { type: 'card.setStatus'; cardId: Id; statusId: Id }
  | { type: 'card.toggleDone'; cardId: Id }
  | { type: 'card.move'; cardId: Id; laneId: Id; zoneId: Id | null; x: number; y: number }
  | { type: 'card.delete'; cardId: Id }
  | { type: 'card.restore'; card: Card; relations: Relation[] }
  | { type: 'note.add'; cardId: Id; text: string; noteId?: Id }
  | { type: 'note.remove'; cardId: Id; noteId: Id }
  | { type: 'note.restore'; cardId: Id; note: Note; index: number }
  | { type: 'relation.add'; relation: { id?: Id; typeId: Id; from: Id; to: Id } }
  | { type: 'relation.remove'; relationId: Id }
  | { type: 'lane.create'; lane: { id?: Id; title: string; index?: number; height?: number } }
  | { type: 'lane.update'; laneId: Id; patch: { title?: string; height?: number } }
  | { type: 'lane.reorder'; laneIds: Id[] }
  | { type: 'lane.delete'; laneId: Id }
  | { type: 'valueCard.add'; laneId: Id; valueCard: { id?: Id; title: string; target?: ValueCard['target'] }; index?: number }
  | { type: 'valueCard.update'; laneId: Id; valueCardId: Id; patch: { title?: string; target?: ValueCard['target'] } }
  | { type: 'valueCard.setAchieved'; laneId: Id; valueCardId: Id; achieved: boolean }
  | { type: 'valueCard.remove'; laneId: Id; valueCardId: Id }
  | { type: 'config.update'; patch: Partial<Pick<Board, 'title' | 'description' | 'statuses' | 'doneStatusId' | 'types'
      | 'fields' | 'relationTypes' | 'zones' | 'people' | 'agents' | 'views'>> }
  | { type: 'checkIn.start'; baseline: Baseline }
  | { type: 'checkIn.end' };

// commands.ts
export class CommandError extends Error { constructor(public code: 'invalid' | 'not_found' | 'conflict', message: string) }
export interface ApplyContext { actor: Actor; now: string; newId: () => Id }
export interface ApplyResult { board: Board; resolved: Command; inverse: Command | null; cardIds: Id[] }
export function applyCommand(board: Board, command: Command, ctx: ApplyContext): ApplyResult; // never mutates input
```

  This task implements the `card.*`, `note.*`, `relation.*` commands; Task 4 adds the rest.

- [x] **Step 1: Write the failing tests** (`makeBoard`, `ctx`, actors from `testing.ts`):

```ts
test('card.create fills id, position, defaults and provenance', () => {
  const r = applyCommand(makeBoard(), { type: 'card.create', card: { laneId: 'lane-a', title: 'NOVA → CKB' } }, { actor: asAgentFor, ...ctx() });
  const c = r.board.cards[0]!;
  expect(c).toMatchObject({ id: 'id-1', statusId: 'not-started', zoneId: 'must', x: GAP, y: GAP, priority: null,
    createdBy: { by: asAgentFor, at: '2026-10-28T20:00:00.000Z' } });
  expect(r.resolved).toEqual({ type: 'card.create', card: expect.objectContaining({ id: 'id-1', x: GAP, y: GAP, zoneId: 'must' }) });
  expect(r.inverse).toEqual({ type: 'card.delete', cardId: 'id-1' });
});
test('re-applying the resolved command reproduces the same board', () => { /* apply resolved with a newId that throws */ });
test('card.setStatus records previousStatusId; inverse restores old status', () => {});
test('card.toggleDone: open → done, done → previous, done without previous → first status', () => {});
test('inverse of card.update only touches patched fields', () => {
  // update title by person, then agent updates description, then apply inverse of first → description kept
});
test('card.delete removes its relations; card.restore brings both back', () => {});
test('relation.add rejects duplicates (conflict), self-relations and unknown cards (invalid / not_found)', () => {});
test('card.move into another lane and zone', () => {});
test('note.add / note.remove with restore at original index', () => {});
test('agent actor not in roster is auto-registered; unknown person is invalid', () => {
  // actor { kind:'agent', agentId:'a-new', initiative:'self' } → board.agents gains { id:'a-new', name:'a-new' }
});
test('cardIds lists touched cards (both ends for relations)', () => {});
test('result board always passes validateBoard', () => {});
```

- [x] **Step 2: Run** `bun run test src/shared/commands` → FAIL.
- [x] **Step 3: Implement** `applyCommand` with a `switch` over `command.type`, working on a `structuredClone` of the
  board. Rules: `card.create` fills `id` (input id or `newId()`), `zoneId` (input, else `zoneAt(x)` when x given, else
  first zone or null), `statusId` (input, else first status), position (input, else `placeCard`; `relatedTo` only
  steers placement and creates no relations). Every card change sets `updatedAt = ctx.now`. Unknown
  agent ids are appended to `board.agents`; unknown person ids (actor, `onBehalfOf`, owner) throw `invalid`. After
  applying, run `validateBoard`; any error → `CommandError('invalid', errors.join('; '))`. `version` is not touched
  here (the store owns it).
- [x] **Step 4: Run** → PASS. **Step 5: Commit** `✨ feat(shared): command reducer for cards, notes and relations`.

---

### Task 4: Lanes, value cards, config and derived state

**Files:**
- Modify: `src/shared/commands.ts`
- Create: `src/shared/derive.ts`
- Test: `src/shared/commands.lanes.test.ts`, `src/shared/derive.test.ts`

**Interfaces:**
- Consumes: `applyCommand`, `CommandError` (Task 3), `statusRole` (Task 2).
- Produces (`derive.ts`): `statusRole` (re-export), `isClosedStatus(board, statusId): boolean` (role done|dropped),
  `laneCards(board, laneId): Card[]`, `laneRollup(board, laneId): { statusId: Id; count: number }[]` (status order,
  zero counts omitted), `isLaneClosed(lane): boolean` (≥1 value card and all achieved), `closedLaneIds(board): Set<Id>`,
  `isReadyToClose(board, laneId): boolean` (not closed, ≥1 card, all cards closed),
  `relationChain(board, cardId): Set<Id>` (transitive upstream ∪ downstream incl. itself),
  `changedCardIds(changes: ChangeEntry[], sinceIso: string): Set<Id>`,
  `baselineTime(board, baseline: Baseline, nowIso: string): string | null` (lastCheckIn → `lastCheckIn.endedAt` or null).

- [x] **Step 1: Write the failing tests:**

```ts
test('valueCard.setAchieved stamps who/when; un-achieving clears it; inverse flips back', () => {});
test('lane closes only when every value card is achieved', () => {
  // two value cards; achieve one → isLaneClosed false; achieve both → true; un-achieve one → false
});
test('isReadyToClose when all cards are done or dropped but goals not achieved', () => {});
test('lane.delete refuses a lane that still has cards (conflict)', () => {});
test('lane.reorder must contain exactly the existing lane ids (invalid)', () => {});
test('config.update rejects removing a status that cards use', () => {
  expect(() => applyCommand(boardWithCardIn('blocked'), { type: 'config.update', patch: { statuses: withoutBlocked } }, c))
    .toThrow(new CommandError('conflict', 'status "blocked" is used by 1 card'));
});
test('config.update rejects removing a type, zone, field, person or agent still referenced (conflict)', () => {});
test('config.update inverse restores the previous values of patched keys only', () => {});
test('checkIn.start sets activeCheckIn; a second start conflicts; checkIn.end sets lastCheckIn and clears active', () => {});
test('laneRollup counts per status in status order', () => {});
test('relationChain follows both directions transitively and stops at cycles', () => {});
test('changedCardIds collects cardIds from entries after the given time', () => {});
```

- [x] **Step 2: Run** → FAIL.
- [x] **Step 3: Implement** the remaining commands and `derive.ts`. Referential conflicts in `config.update` are checked
  before generic validation so the message names the culprit. `checkIn.*` return `inverse: null`; `checkIn.end`
  throws `conflict` when no check-in is active.
- [x] **Step 4: Run** → PASS. **Step 5: Commit** `✨ feat(shared): lanes, value cards, config commands and derived state`.

---

### Task 5: Filters, check-in walk and celebrations (pure logic)

**Files:**
- Create: `src/shared/filters.ts`, `src/shared/checkin.ts`, `src/shared/celebrate.ts`
- Test: `src/shared/filters.test.ts`, `src/shared/checkin.test.ts`, `src/shared/celebrate.test.ts`

**Interfaces:**
- Consumes: `derive.ts` (Task 4).
- Produces:
  - `cardVisibility(board: Board, card: Card, filter: FilterState, changed: Set<Id>): 'visible' | 'dimmed' | 'hidden'`
    (a card failing any filter is `hidden` in mode hide, `dimmed` in mode dim).
  - `relationVisible(relation, filter, cardVis: Map<Id, 'visible'|'dimmed'|'hidden'>): boolean` (type not hidden, both ends not hidden).
  - `provenanceKind(actor: Actor): 'person' | 'request' | 'self'`.
  - `checkInOrder(board, laneId): Id[]` — open cards only (role open|attention): attention first (in status order),
    then priority 1→4, then null; ties by `y`, then `x`.
  - `type WalkPos = { laneId: Id; cardId: Id | null }` (`cardId: null` = the lane header stop).
  - `firstStop(board): WalkPos | null`, `nextStop(board, pos): WalkPos | null`, `prevStop(board, pos): WalkPos | null`,
    `resolveStop(board, pos): WalkPos | null` (after live changes: keep `pos` if the card is still open in that lane,
    else the next stop after where it was). Walk visits open (not closed) lanes top-down; each lane yields its header
    stop, then `checkInOrder` cards.
  - `summarizeCheckIn(board, changes: ChangeEntry[], checkInId: Id): CheckInSummary` with
    `CheckInSummary = { statusChanges: { cardId: Id; from: Id; to: Id; byAgent: boolean }[]; newCards: { cardId: Id; byAgent: boolean }[];
    goalsAchieved: { laneId: Id; valueCardId: Id }[]; stillBlocked: Id[]; byPeople: number; byAgents: number }`
    (statusChanges collapse multiple changes of one card to first-from → last-to; `stillBlocked` = cards with role
    attention at the end).
  - `celebrationFor(before: Board, after: Board, change: ChangeEntry): 'none' | 'cardDone' | 'goalAchieved' | 'laneClosed'`
    — card entered the Done status → `cardDone`; value card became achieved → `goalAchieved`, or `laneClosed` when that
    closed the lane; any agent actor caps the result at `cardDone`.

- [x] **Step 1: Write the failing tests:**

```ts
test('hide mode hides filtered statuses; dim mode dims them', () => {});
test('changedOnly hides unchanged cards; provenance filter matches self-initiated agent cards', () => {});
test('relation hidden when its type is hidden or either end is hidden, shown when an end is only dimmed', () => {});
test('checkInOrder: blocked, needs-decision, P1, P2, none; done cards excluded', () => {
  expect(checkInOrder(b, 'lane-a')).toEqual(['blocked-p3', 'decide-p1', 'open-p1', 'open-p2', 'open-none']);
});
test('walk skips closed lanes and stops at each lane header first', () => {
  expect(firstStop(b)).toEqual({ laneId: 'lane-b', cardId: null }); // lane-a closed
});
test('resolveStop keeps the focused card when others reorder, moves on when it becomes done', () => {});
test('summarizeCheckIn collapses status changes and splits people/agents', () => {});
test('celebrationFor: card done → cardDone; last goal by person → laneClosed; by agent → cardDone at most', () => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(shared): filters, check-in walk and celebration rules`.

---

## Phase 2: Server — store, REST + live updates, MCP

### Task 6: Board store — files, change log, recovery, snapshots

**Files:**
- Create: `src/server/store.ts`
- Test: `src/server/store.test.ts` (uses a fresh `mkdtemp` directory per test)

**Interfaces:**
- Consumes: `applyCommand`, `CommandError`, `createBoard`, `validateBoard`, `summarizeCheckIn`.
- Produces:

```ts
export interface BoardSummary { id: Id; title: string; cards: number; lanes: number; version: number }
export interface Applied { board: Board; change: ChangeEntry; summary?: CheckInSummary } // summary only for checkIn.end
export class BoardStore {
  static open(dataDir: string): Promise<BoardStore>;
  list(): BoardSummary[];
  get(boardId: Id): Board;                                   // throws CommandError('not_found')
  create(id: Id, title: string): Promise<Board>;             // id must match /^[a-z0-9][a-z0-9-]{0,62}$/; exists → conflict
  apply(boardId: Id, command: Command, actor: Actor): Promise<Applied>;
  changes(boardId: Id, opts?: { afterSeq?: number; sinceIso?: string }): ChangeEntry[];
  snapshot(boardId: Id, checkInId: Id): Board;               // throws not_found
  subscribe(boardId: Id, fn: (a: Applied) => void): () => void;
}
```

  Layout on disk: `<dataDir>/<boardId>/board.json`, `<dataDir>/<boardId>/changes.jsonl`,
  `<dataDir>/<boardId>/snapshots/<checkInId>.json`. Change entries carry `checkInId` = the active check-in's id (for
  `checkIn.end` itself: the id being ended). Clock: `new Date().toISOString()`; ids: `crypto.randomUUID()`; both
  injectable via `open(dataDir, { now?, newId? })` for tests.

- [x] **Step 1: Write the failing tests:**

```ts
test('create + apply persists board.json and one changes.jsonl line with seq 1', async () => {});
test('apply bumps version to the change seq and notifies subscribers', async () => {});
test('applies are serialised per board (10 concurrent card.create → seq 1..10, all cards present)', async () => {});
test('invalid command leaves files untouched and rejects with the CommandError', async () => {});
test('recovers from truncated log', async () => {
  // append half a JSON line to changes.jsonl, reopen → loads, last full entry kept, next apply gets the next seq
});
test('replays entries newer than board.version', async () => {
  // write a stale board.json (version 1) next to a log with 3 entries, reopen → version 3, card states match
});
test('checkIn.end writes snapshots/<id>.json and returns a summary', async () => {});
test('changes() filters by afterSeq and sinceIso', async () => {});
```

- [x] **Step 2: Run** `bun run test src/server/store` → FAIL.
- [x] **Step 3: Implement.** Per-board write queue (promise chain). Order per apply: run `applyCommand` → set
  `board.version = seq` → append the entry line (`fs.appendFile`) → write `board.json` atomically (`.tmp` + `rename`)
  → for `checkIn.end` write the snapshot atomically and compute the summary from this check-in's entries → notify.
  On open: load each board directory, read the log, drop an unparsable final line (truncate the file to the last full
  line), replay entries with `seq > board.version` via `applyCommand(board, entry.command, { actor: entry.actor,
  now: entry.at, newId: () => { throw new Error('resolved command needs no ids') } })`.
- [x] **Step 4: Run** → PASS. **Step 5: Commit** `✨ feat(server): board store with change log, recovery and snapshots`.

---

### Task 7: HTTP API and live events

> Shipped note: a security task 6b (patch allowlists, file-name-safe lowercase check-in ids, exclusive snapshot writes) was inserted before this task. Only the `start` script landed here; `dev`/`build` (and `concurrently`) move to Task 9, where Vite arrives.

**Files:**
- Create: `src/server/app.ts`, `src/server/main.ts`
- Test: `src/server/app.test.ts` (uses `app.request()`, no network)

**Interfaces:**
- Consumes: `BoardStore` (Task 6).
- Produces: `createApp(store: BoardStore, opts: { port: number; mcp?: (req: Request) => Promise<Response> }): Hono`.
  Routes (all JSON):

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/boards` | | `BoardSummary[]` |
| POST | `/api/boards` | `{ id, title }` | `Board` (201) |
| GET | `/api/boards/:id` | | `Board` |
| POST | `/api/boards/:id/commands` | `{ command: Command, actor: Actor }` | `{ board, change, summary? }` |
| GET | `/api/boards/:id/changes` | `?afterSeq=` or `?since=<iso>` | `ChangeEntry[]` |
| GET | `/api/boards/:id/snapshots/:checkInId` | | `Board` |
| GET | `/api/boards/:id/events` | | SSE: `event: change`, `data: ChangeEntry` per applied change; `: ping` every 25 s |

  `CommandError` codes map to 400/404/409. `main.ts`: `bun src/server/main.ts [--port 4020] [--data ./data]`, binds
  `127.0.0.1`, serves `dist/` (built client) for non-API paths when it exists, mounts `/mcp` (Task 8).
  `package.json` scripts: `dev` (`concurrently "bun --watch src/server/main.ts" "vite"`), `build` (`vite build`),
  `start` (`bun src/server/main.ts`). Add deps: `hono`, `concurrently` (dev).

- [x] **Step 1: Write the failing tests:**

```ts
test('POST command returns the change and GET board reflects it', async () => {});
test('command errors map to 400/404/409 with { ok:false, error }', async () => {});
test('rejects a foreign Host (403), a foreign Origin on POST (403) and non-JSON bodies (415)', async () => {});
test('events stream emits a change event after a command', async () => {
  // open /events via app.request, read the stream until "event: change", assert data.seq === 1
});
test('changes endpoint honours afterSeq and since', async () => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement** (Hono `streamSSE` for events; guards as middleware: allowed hosts
  `127.0.0.1:<port>`, `localhost:<port>`, plus the Vite dev origin `localhost:5173`). **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(server): REST API with live change events`.

---

### Task 8: MCP endpoint for agents

**Files:**
- Create: `src/server/mcp.ts`
- Modify: `src/server/main.ts` (mount at `POST /mcp`)
- Test: `src/server/mcp.test.ts`

**Interfaces:**
- Consumes: `BoardStore`. Follow the structure of `../depgraph/lib/mcp.mjs` (Streamable HTTP, plain JSON responses,
  protocol versions `2025-06-18`, `2025-03-26`; methods `initialize`, `notifications/initialized`, `tools/list`,
  `tools/call`, `ping`).
- Produces: `createMcpHandler(store: BoardStore, opts: { baseUrl: string }): (req: Request) => Promise<Response>`.
- Every write tool takes actor arguments `agent_id` (required), `initiative: 'request' | 'self'` (required) and
  `on_behalf_of` (person id, required when initiative is `request`) and maps to `Actor`. Tools:
  `list_boards`, `get_board` (args `board`, `compact?: boolean` — compact returns lanes with value cards and cards as
  `{ id, title, status, lane, zone, priority, owner }`), `get_changes` (`board`, `after_seq?`, `since?`),
  `list_people`, `create_card` (`board`, `lane`, `title`, `zone?`, `type?`, `status?`, `priority?`, `owner?`,
  `description?`, `fields?`, `link?`, `related_to?`), `update_card` (`board`, `card`, `changes`), `set_status`
  (`board`, `card`, `status`), `move_card` (`board`, `card`, `lane`, `zone?`), `add_relation` (`board`, `type`,
  `from`, `to`), `remove_relation` (`board`, `relation`), `add_note` (`board`, `card`, `text`), `create_lane`
  (`board`, `title`), `add_value_card` (`board`, `lane`, `title`, `target?`). `move_card` without explicit position
  uses `placeCard`. Write tools return `{ card | relation | lane, url }` where `url = <baseUrl>/?board=<id>&card=<cardId>`.
  The server `instructions` string explains: status ids, that agents must state whether they act on request or on
  their own initiative, and that cards appear on the board immediately.

- [x] **Step 1: Write the failing tests:**

```ts
test('initialize negotiates protocol version and returns instructions', async () => {});
test('tools/list lists all tools with input schemas', async () => {});
test('create_card on request records provenance with on_behalf_of', async () => {
  // → board card.createdBy.by == { kind:'agent', agentId:'claude-1', initiative:'request', onBehalfOf:'p-dylan' }
});
test('initiative request without on_behalf_of is a tool error (isError: true), nothing written', async () => {});
test('set_status with unknown status returns isError with the reducer message', async () => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(server): MCP tools for agents`.

---

## Phase 3: Canvas — live sync, semantic zoom, meeting gestures

### Task 9: Client shell — board sync, identity, canvas with lanes and cards

**Files:**
- Create: `index.html`, `vite.config.ts` (React plugin; proxy `/api` and `/mcp` to `http://127.0.0.1:4020`),
  `src/client/main.tsx`, `App.tsx`, `styles.css`, `api.ts`, `identity.ts`, `BoardPicker.tsx`, `IdentityPicker.tsx`,
  `canvas/BoardCanvas.tsx`, `canvas/CardNode.tsx`, `canvas/LaneLayer.tsx`
- Create: `playwright.config.ts` (webServer: `bun src/server/main.ts --port 4021 --data <tmp>` plus `vite --port 5174`;
  a global setup creates an empty temp data dir), `e2e/helpers.ts`
- Test: `src/client/api.test.ts`, `e2e/canvas.spec.ts`

**Interfaces:**
- Consumes: REST + SSE (Task 7), `applyCommand`, `laneTops`, `cardRect`, `laneAt`, `zoneAt`, `closedLaneIds`.
- Produces:
  - `api.ts`: `fetchBoards()`, `createBoard(id, title)`, `sendCommand(boardId, command, actor): Promise<{ board; change; summary? }>`
    (throws `ApiError { status; message }`), `fetchChanges(boardId, opts)`,
    `useBoard(boardId: Id): { board: Board | null; changes: ChangeEntry[]; send: (c: Command) => Promise<ChangeEntry>; error: string | null }`.
    `useBoard` loads the board, subscribes to `/events`, applies each incoming entry with `applyCommand(board,
    entry.command, { actor: entry.actor, now: entry.at, newId: throwing })` when `entry.seq === board.version + 1`,
    ignores `seq <= version`, refetches on a gap. Keeps `changes` (entries since load plus those fetched for baselines).
    Also exposes `onChange(fn: (before: Board, after: Board, entry: ChangeEntry) => void)` for celebrations.
  - `identity.ts`: `useIdentity(board): { me: Actor | null; setMe(personId: Id): void }` (localStorage key
    `sab.person.<boardId>`; wrap storage access in try/catch).
  - Routing by query string: `/?board=<id>` (no board → `BoardPicker`, which lists boards and creates one).
    `IdentityPicker` ("Who's driving?") lists `board.people` and can add a person (`config.update` people).
  - `BoardCanvas` props `{ board; me: Actor; send; changes }`. React Flow with `onlyRenderVisibleElements`,
    `minZoom 0.05`, `maxZoom 2`, `<MiniMap>` and `<Background>`; card nodes of type `card` at `cardRect` positions
    with `data: { card, board }`; draggable; on drag stop compute `laneAt` / `zoneAt` from the node centre and send
    `card.move` with lane-relative x/y (snap back if dropped outside any lane). `LaneLayer` renders inside
    `<ViewportPortal>`: lane bands (alternating background), zone separators and zone titles, lane header column of
    `HEADER_WIDTH` (title only for now; Task 14 fills it). Toolbar has "+ Lane" (`lane.create`).
  - `CardNode` renders the **close** look from the mockup (`.superpowers/brainstorm/*/content/cards-and-lanes.html`,
    section 1): type icon + name, priority marker when set, title, owner avatar (round = person, square = agent),
    status badge; card background tint = status colour at 18% opacity, 6px top border in the status colour.
    `data-testid="card-<id>"`, `data-status="<statusId>"`.

- [x] **Step 1: Write the failing tests:**

```ts
// api.test.ts (jsdom, mocked fetch/EventSource)
test('useBoard applies sequential change events and refetches on a gap', async () => {});
test('useBoard ignores events it already has', async () => {});
```

```ts
// e2e/canvas.spec.ts
test('create board, pick identity, add lane, card created by agent appears live', async ({ page, request }) => {
  // UI: create board "demo", add person Dylan, "+ Lane"; then POST a card.create via REST as agent → card visible
});
test('drag a card into the other lane moves it and survives reload', async ({ page }) => {});
```

- [x] **Step 2: Run** `bun run test src/client` and `bunx playwright test e2e/canvas.spec.ts` → FAIL.
- [x] **Step 3: Implement** (`bun add react react-dom @xyflow/react` and `bun add -d vite @vitejs/plugin-react
  @playwright/test`; `bunx playwright install chromium`).
- [x] **Step 4: Run** both → PASS. **Step 5: Commit** `✨ feat(client): live board canvas with lanes, zones and cards`.

---

### Task 10: Semantic zoom, far layer, presets and culling

**Files:**
- Create: `src/client/canvas/zoom.ts`, `canvas/FarLayer.tsx`, `canvas/ZoomControls.tsx`
- Modify: `canvas/CardNode.tsx`, `canvas/BoardCanvas.tsx`
- Test: `src/client/canvas/zoom.test.ts`, `e2e/zoom.spec.ts`

**Interfaces:**
- Consumes: React Flow `useStore` (transform), `useReactFlow` (`setViewport`, `fitBounds`, `getViewport`).
- Produces:
  - `type Lod = 'far' | 'mid' | 'close'`; `lodFor(zoom: number, prev: Lod): Lod`. On-screen card width
    `w = CARD_W * zoom`: far below 60 px, mid below 140 px, close otherwise; to leave the current level the width must
    pass the threshold by 10% (hysteresis), e.g. far → mid needs `w ≥ 66`, mid → far needs `w < 54`.
  - `PRESET_ZOOM = { far: 0.2, mid: 0.5, close: 1 }`; `zoomKeepingCentre(vp: Viewport, size: { width; height }, zoom: number): Viewport`.
  - `ZoomControls`: buttons Far / Mid / Close (keep centre), Fit board, Fit lane (selected card's lane, else the lane
    under the viewport centre). Keyboard (digits stay reserved for status keys): `⇧1`/`⇧2`/`⇧3` for
    Far/Mid/Close, `⇧0` fit board, `⇧L` fit lane. Transitions animate (`duration: 300`).
  - `CardNode` reads the current `Lod` from a context and renders: **mid** = tinted card with title (2 lines max) and
    a status dot; **close** = full front. Crossfade 150 ms between looks (`opacity` transition). Footprint unchanged.
  - **far**: card nodes are hidden (`hidden: true`) and `FarLayer` draws, on one `<canvas>` sized to the pane, every
    card as a rounded tile in its status colour (filtered cards per Task 13 use alpha 0.15) plus straight lines for
    visible relations, and lane bands; redraw on transform/board change via `requestAnimationFrame`.

- [x] **Step 1: Write the failing tests:**

```ts
test('lodFor thresholds with hysteresis', () => {
  expect(lodFor(0.2, 'mid')).toBe('far');   // 40 px
  expect(lodFor(0.31, 'far')).toBe('far');  // 62 px < 66
  expect(lodFor(0.34, 'far')).toBe('mid');  // 68 px
  expect(lodFor(0.68, 'mid')).toBe('mid');  // 136 px
  expect(lodFor(0.78, 'mid')).toBe('close');// 156 px ≥ 154
});
test('zoomKeepingCentre keeps the flow point under the viewport centre', () => {});
```

```ts
// e2e/zoom.spec.ts
test('Far preset keeps centre and shows the far canvas, no card DOM nodes', async ({ page }) => {});
test('Fit lane frames the lane under the centre', async ({ page }) => {});
test('Mid look shows title and status dot only', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): semantic zoom with far canvas layer and presets`.

---

### Task 11: Status gestures, quick create, undo/redo, flip

**Files:**
- Create: `src/client/interaction/undo.ts`, `interaction/useShortcuts.ts`, `interaction/StatusPopup.tsx`,
  `interaction/gestures.ts`, `canvas/CardBack.tsx` (read-only back for now; Task 12 makes it editable)
- Modify: `canvas/CardNode.tsx`, `canvas/BoardCanvas.tsx`
- Test: `src/client/interaction/undo.test.ts`, `interaction/StatusPopup.test.tsx`,
  `interaction/useShortcuts.test.tsx`, `e2e/gestures.spec.ts`

**Interfaces:**
- Consumes: `useBoard().send`, `ChangeEntry.inverse/resolved command`.
- Produces:
  - `class UndoStack { push(entry: ChangeEntry): void; undo(send): Promise<void>; redo(send): Promise<void>;
    drop(seq: number): void; canUndo; canRedo }` — only the local user's own changes are pushed; `undo` sends
    `entry.inverse` and moves the entry (with the new change's inverse) to the redo stack; `redo` sends the stored
    redo command. Entries with `inverse: null` are not pushed. A failed undo (e.g. 409/404) shows a toast
    "Can't undo: <message>" and drops that entry.
  - `gestures.ts`: `cardPointerAction(e: { altKey; ctrlKey; metaKey; button; type: 'click' | 'contextmenu' }): 'toggleDone' | 'statusPopup' | 'flip' | 'none'`
    — `contextmenu` with `ctrlKey` → `statusPopup` (caller must `preventDefault`), click with `altKey` →
    `toggleDone`, plain left click → `flip` (React Flow already suppresses clicks after a drag).
  - `StatusPopup` props `{ board; at: { x; y }; current: Id; onPick(statusId: Id): void; onClose(): void }` — lists
    statuses with badge, colour and key; `keydown` of a status key picks it; Esc or outside click closes.
  - `useShortcuts({ onNewCard, onFlip, onUndo, onRedo, onEscape })` — ignores events whose target is an `input`,
    `textarea`, `select` or `[contenteditable]`. Keys: `n` new card, `f` flip selected, `⌘Z` undo, `⇧⌘Z` redo, Esc.
  - New card: the canvas tracks the pointer (`screenToFlowPosition`); N sends `card.create` with a client-generated
    `id` (`crypto.randomUUID()`), `laneId = laneAt(y)`, zone from `zoneAt`, x/y = pointer minus half the card, then
    puts that card's title in edit mode (inline `<input>` on the front). Enter/blur saves (`card.update`); Esc with an
    empty title sends `card.delete` and drops both entries from the undo stack. Pointer outside any lane → nothing.
  - Flip: 400 ms Y-rotation like the mockup; `CardBack` shows description, fields (schema order), provenance chain
    ("Created by feeds-bot on behalf of Dylan · 29 Oct 09:00" / "… on its own initiative ✦"), relations list, notes,
    link. Provenance marker on the front: square agent avatar, plus "for DV" chip (request) or ✦ (self).

- [x] **Step 1: Write the failing tests:**

```ts
test('undo sends the inverse and redo re-applies', async () => {});
test('failed undo drops the entry and reports the message', async () => {});
test('StatusPopup: pressing "3" picks blocked; Esc closes without picking', async () => {});
test('shortcuts ignored inside editable elements', async () => {
  // render an <input>, type "n" and press ⌘Z inside it → onNewCard/onUndo not called
});
test('cardPointerAction maps modifiers', () => {
  expect(cardPointerAction({ type: 'contextmenu', ctrlKey: true, altKey: false, metaKey: false, button: 0 })).toBe('statusPopup');
});
```

```ts
// e2e/gestures.spec.ts
test('alt-click toggles done and back to the previous status', async ({ page }) => {});
test('ctrl-click opens status popup without context menu; key 3 sets Blocked', async ({ page }) => {});
test('N creates a card at the pointer in the lane under it; Esc on empty title removes it', async ({ page }) => {});
test('undo keeps agent edit', async ({ page, request }) => {
  // I set status; agent changes the title via REST; ⌘Z → status restored, agent title kept
});
test('click flips a card and shows provenance on the back', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): meeting gestures, quick create, undo/redo and card flip`.

---

## Phase 4: Board features — editing, relations, filters, lane goals, settings

### Task 12: Card editing and typed relations

**Files:**
- Modify: `canvas/CardBack.tsx`, `canvas/BoardCanvas.tsx`, `canvas/CardNode.tsx`
- Create: `canvas/RelationEdge.tsx`
- Test: `src/client/canvas/CardBack.test.tsx`, `e2e/relations.spec.ts`

**Interfaces:**
- Consumes: commands `card.update`, `note.add/remove`, `card.delete`, `relation.add/remove`; `relationChain`.
- Produces:
  - `CardBack` becomes editable: title, type, priority (none/P1–P4), owner (people + agents), description, schema
    fields (input per `FieldKind`; `person` = select), link, notes (add / remove). Each control sends one
    `card.update` on change/blur. Delete uses an inline two-step "Delete → Confirm" (no browser dialog).
  - Relations: cards get one source handle (right) and one target handle (left) visible at close LOD. Connecting
    opens a small inline picker of relation types (also keyboard: first letter) and sends `relation.add`.
    `RelationEdge` draws per type colour and line style (dashed `5 3`, dotted `1 3`) with an arrow at `to`;
    selecting an edge and pressing Backspace sends `relation.remove`.
  - Focus mode: while a card is selected, cards outside `relationChain(board, id)` and their edges render at 25%
    opacity; Esc or clicking the pane clears it.

- [x] **Step 1: Write the failing tests:**

```ts
test('editing a field sends a single card.update with only that field', async () => {});
test('delete needs the confirm step and never calls window.confirm', async () => {});
```

```ts
// e2e/relations.spec.ts
test('drag from handle to card and pick "blocks" draws a dashed red edge', async ({ page }) => {});
test('selecting a card dims everything outside its dependency chain', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): card editing and typed relations with focus mode`.

---

### Task 13: Filters, changed markers and saved views

**Files:**
- Create: `src/client/toolbar/FilterBar.tsx`, `toolbar/ViewsMenu.tsx`
- Modify: `canvas/BoardCanvas.tsx`, `canvas/CardNode.tsx`, `canvas/FarLayer.tsx`, `api.ts`
- Test: `src/client/toolbar/FilterBar.test.tsx`, `e2e/filters.spec.ts`

**Interfaces:**
- Consumes: `cardVisibility`, `relationVisible`, `changedCardIds`, `baselineTime`, `fetchChanges`, `EMPTY_FILTER`.
- Produces:
  - Filter state lives in the client (`useState<FilterState>`, persisted per board in localStorage, try/catch).
  - `FilterBar`: chips per status (toggle hidden), type, priority, owner, lane, zone, provenance (Person / Agent on
    request / Agent self-initiated), relation types (show/hide), "Changed only", Hide/Dim switch, baseline select
    (Last check-in / Last 24 h / Last 7 days). Chip style as the mockup toolbar (struck-through = hidden).
  - Changed marker: blue dot on cards in `changedCardIds(changes, baselineTime(...))` (fetch `changes?since=` when
    the baseline changes). Shown at mid and close LOD; at far LOD a small blue corner on the tile.
  - Hidden cards are not rendered (node `hidden`), dimmed cards get opacity 0.25; same in `FarLayer`.
  - `ViewsMenu`: save current filter + preset as a named view (`config.update` views), apply, delete.

- [x] **Step 1: Write the failing tests:**

```ts
test('toggling the Done chip adds done to hiddenStatusIds', async () => {});
test('baseline change refetches changes with the new since', async () => {});
```

```ts
// e2e/filters.spec.ts
test('hide Done + show only blocks relations, then switch to dim', async ({ page }) => {});
test('changed-since marker appears on a card an agent changed after the last check-in', async ({ page, request }) => {});
test('saved view restores filter and zoom preset after reload', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): stackable filters, changed markers and saved views`.

---

### Task 14: Lane headers — value cards, roll-up, achieve, closed lanes, reorder

**Files:**
- Create: `src/client/canvas/LaneHeader.tsx`
- Modify: `canvas/LaneLayer.tsx`, `canvas/BoardCanvas.tsx`
- Test: `src/client/canvas/LaneHeader.test.tsx`, `e2e/lanes.spec.ts`

**Interfaces:**
- Consumes: `laneRollup`, `isLaneClosed`, `isReadyToClose`, `closedLaneIds`, `laneTops`; commands `lane.update`,
  `lane.reorder`, `lane.delete`, `valueCard.*`.
- Produces: `LaneHeader` props `{ board; lane; closed: boolean; me: Actor; send }` rendering, inside the
  `HEADER_WIDTH` column:
  - Value cards as in the mockup: goal card (blue, `#dbe7fb` / border `#2f5fb3`) and target card (purple,
    `#e9e2f8` / `#6b46c1`) with `current → target unit` and a progress bar `clamp(current / target)`. Inline edit of
    title/target. "+ value card".
  - "Mark achieved" per value card → `valueCard.setAchieved`; when achieved shows "✓ Achieved by Marieke · 29 Oct
    10:42" and an "Undo achieved" link.
  - Roll-up bar (180 × 8 px) from `laneRollup` in status colours, with counts in a tooltip.
  - "Ready to close?" hint when `isReadyToClose`.
  - Closed lane: collapsed to `COLLAPSED_LANE_H`, faded, cards hidden, header shows the goals and achieved stamps.
  - "Tidy up" button: sends one `card.move` per card from `tidyLane` (only cards whose position changes).
    (The spec's optional dependency-graph layout is deferred; not in stage 1.)
  - Drag handle to reorder lanes (`lane.reorder`); lane height resize handle on the bottom edge (`lane.update height`,
    min 160); lane title inline edit; delete lane only when empty (inline confirm).

- [x] **Step 1: Write the failing tests:**

```ts
test('progress bar width reflects current/target, clamped to 100%', () => {});
test('Mark achieved sends setAchieved for that value card only', async () => {});
test('ready-to-close hint shows when all cards are closed and goals are not achieved', () => {});
```

```ts
// e2e/lanes.spec.ts
test('achieving the last value card collapses the lane and its cards disappear', async ({ page }) => {});
test('reordering lanes by drag persists', async ({ page }) => {});
test('Tidy up arranges blocked cards first in a grid', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): lane headers with value cards, roll-up and closing`.

---

### Task 15: Board settings — statuses, types, fields, relation types, zones, people and agents

**Files:**
- Create: `src/client/settings/BoardSettings.tsx`
- Modify: `App.tsx` (settings button opens a side panel)
- Test: `src/client/settings/BoardSettings.test.tsx`, `e2e/settings.spec.ts`

**Interfaces:**
- Consumes: `config.update`, `validateBoard` (client-side pre-check), `ApiError`.
- Produces: a side panel with tabs Statuses (name, colour picker, badge, key, role select, "Done status" radio,
  reorder by drag, add/remove), Types (name, icon), Fields (name, kind), Relation types (name, colour, line), Zones
  (name, x, width), People & agents (name, initials; agents name only). Each save sends one `config.update` with the
  whole edited list; server errors (409 "status "blocked" is used by 3 cards") are shown inline next to the tab.

- [x] **Step 1: Write the failing tests:**

```ts
test('removing a used status shows the server conflict inline and keeps the list', async () => {});
test('validation blocks duplicate keys before sending', async () => {});
```

```ts
// e2e/settings.spec.ts
test('renaming a status and changing its colour updates cards live', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): board settings for statuses, types, fields, zones and roster`.

---

## Phase 5: Check-in mode and animations

### Task 16: Check-in mode

**Files:**
- Create: `src/client/checkin/useCheckIn.ts`, `checkin/CheckInBar.tsx`, `checkin/Summary.tsx`
- Modify: `App.tsx`, `canvas/BoardCanvas.tsx`
- Test: `src/client/checkin/useCheckIn.test.tsx`, `e2e/checkin.spec.ts`

**Interfaces:**
- Consumes: `checkIn.start` / `checkIn.end`, `firstStop`, `nextStop`, `prevStop`, `resolveStop`, `checkInOrder`,
  `CheckInSummary`, zoom framing from Task 10.
- Produces:
  - `useCheckIn(board, send): { active: boolean; pos: WalkPos | null; start(baseline: Baseline): Promise<void>;
    next(): void; prev(): void; end(): Promise<CheckInSummary> }`. On every board change `pos = resolveStop(board, pos)`.
    Cards that appeared after the check-in started get a "new" flag.
  - Starting a check-in: "▶ Start check-in" button opens a small inline baseline choice (Last check-in / 24 h /
    7 days) and sends `checkIn.start`; filter mode switches to dim with Done statuses dimmed for the duration.
  - Walking: on each stop, fit the lane (header stop) or centre the card at Mid zoom (card stop) and highlight it
    with an outline; →/Space next, ← previous; the card can be flipped (F) and edited with all Task 11 gestures.
  - `CheckInBar` (bottom): lane title, "card 3 of 7 · lane 2 of 5", prev/next, "End check-in".
  - Ending sends `checkIn.end`; `Summary` overlay lists status changes (from → to badges), new cards, goals achieved,
    still blocked, and "12 changes by people · 5 by agents"; closing it returns to normal mode.
  - If another client already has an active check-in (`board.activeCheckIn` set), the button shows "Join check-in"
    and the walk starts at `firstStop`.

- [x] **Step 1: Write the failing tests:**

```ts
test('next/prev walk lanes and cards in order and skip closed lanes', async () => {});
test('focused card stays focused when an agent reorders the lane', async () => {});
test('focused card marked done moves focus to the next stop', async () => {});
```

```ts
// e2e/checkin.spec.ts
test('full check-in: start, walk, alt-click done, N new card, end → summary and snapshot exists', async ({ page, request }) => {
  // after end: GET /api/boards/demo/snapshots/<id> is 200; next start's changed markers use that end time
});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): check-in mode with lane walk, snapshots and summary`.

---

### Task 17: Animations

**Files:**
- Create: `src/client/effects/useCelebrations.ts`, `effects/celebrations.css`
- Modify: `canvas/CardNode.tsx`, `canvas/LaneHeader.tsx`, `App.tsx` (settings toggle)
- Test: `src/client/effects/useCelebrations.test.tsx`, `e2e/animations.spec.ts`

**Interfaces:**
- Consumes: `useBoard().onChange`, `celebrationFor`. `bun add canvas-confetti` (+ `@types/canvas-confetti`).
- Produces: `useCelebrations(board, onChange, opts: { enabled: boolean })` that, per change:
  - `cardDone` → adds class `sab-done-pop` to the card for 500 ms (scale 1 → 1.08 → 1 stamp, badge drop-in) and a
    small confetti burst (`particleCount: 24`, `spread: 50`, origin at the card's screen centre). At far LOD: tile
    flash only.
  - `goalAchieved` → value card glow (800 ms) and a medium burst at the header.
  - `laneClosed` → 2.5 s: value cards glow, confetti sweep across the lane's screen rect, then the lane collapses,
    banner "🎉 <goal title> — achieved by <name>" for 2.5 s at the top of the screen.
  - Disabled when `opts.enabled` is false (toggle "Animations" in the toolbar, localStorage `sab.animations`) or
    `matchMedia('(prefers-reduced-motion: reduce)')` matches; the state changes still apply instantly.

- [x] **Step 1: Write the failing tests:**

```ts
test('agent completing a card triggers only the small effect', () => {});
test('reduced motion disables all effects', () => {});
```

```ts
// e2e/animations.spec.ts
test('alt-click done adds the pop class; reduced-motion emulation does not', async ({ page }) => {});
```

- [x] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [x] **Step 5: Commit** `✨ feat(client): done and goal-achieved celebrations`.

---

## Phase 6: Demo board and performance

### Task 18: Demo board, 1,000-card performance check, README

**Files:**
- Create: `scripts/seed-demo.ts`, `e2e/performance.spec.ts`
- Modify: `README.md`, `CLAUDE.md` (Status + Running sections), `package.json` (`seed` script)
- Test: `e2e/performance.spec.ts`

**Interfaces:**
- Consumes: `BoardStore` (writes through `apply`, so the log is real).
- Produces: `bun scripts/seed-demo.ts --data <dir> --board demo [--cards N]` creating a board shaped like the crisis
  board: 8 lanes with goal (and some target) value cards, zones Must do / Nice-to-have, statuses mostly done with a
  few blocked/in progress/needs decision, relations of each type, cards by people, agents on request and agents on
  their own initiative, one finished check-in. `--cards 1000` spreads 1,000 cards over 10 lanes.

- [x] **Step 1: Write the failing test:**

```ts
test('1,000 cards: far preset renders without card DOM nodes and pan stays responsive', async ({ page }) => {
  // seed --cards 1000; open board; Far preset → 0 [data-testid^=card-] elements;
  // Close preset → fewer than 150 card elements in the DOM (culling);
  // pan 20 steps with mouse wheel and measure frame time via requestAnimationFrame: p95 < 50 ms
});
```

- [x] **Step 2: Run** `bunx playwright test e2e/performance.spec.ts` → FAIL (no seed script).
- [x] **Step 3: Implement** the seed script; if the frame-time assertion fails, profile and fix in the canvas
  (memoised node/edge arrays, `React.memo` on `CardNode`, stable callbacks) rather than loosening the threshold.
- [x] **Step 4: Run** the full suite: `bun run test && bun run typecheck && bun run lint && bunx playwright test` → all pass.
- [x] **Step 5: Update** `README.md` (install, `bun run dev`, seed, MCP setup: `claude mcp add --transport http
  smartcards http://127.0.0.1:4020/mcp`, keyboard/gesture cheat sheet) and `CLAUDE.md` Status.
- [x] **Step 6: Commit** `✨ feat: demo board seed and 1,000-card performance check`.
