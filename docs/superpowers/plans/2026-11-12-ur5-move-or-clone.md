# Phase 5 · Move vs clone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A card can go to another board of its canvas, not only be cloned there. A plain drop on another board offers
`Move here (M)` / `Clone here (C)` / `Cancel (Esc)`; ⌥-drag clones at once; the card menu has Move to board ▸ and Clone
to board ▸; MCP has `move_card_to_board`. A move is one change and one undo step across every record it touches.

**Architecture:**
- **One pure planner** (`src/shared/cardMove.ts`) works out a move from the boards and the canvas links: what leaves the
  source, what arrives on the target, which clones on third boards are re-pointed, which links are made, re-pointed or
  turned back into relations. Its undo twin `planUnmove` works out the way back, or the reason there is none.
- **One server path** (`BoardStore.applyMove`, built like `applyLinked` for the story-map release): in the canvas queue,
  holding the source, target and host board queues, it re-checks roles, plans, and commits every entry with one
  `backend.commitMany` (boards and the canvas, as the storage contract already proves). The source board logs the user's
  `card.moveToBoard`, the target the server-only `card.arrive` (reused, extended), hosts a server-only `clone.repoint`, the
  canvas a server-only `link.rehome`. All carry the same actor, principal, `at` and `override`.
- **Undo lives on the source board:** `card.moveToBoard`'s inverse is `card.moveBack { moveSeq }`, recognised by the server and
  planned again at undo time (as `storyMap.unrelease` is); its inverse is the same `card.moveToBoard` (redo).
- **Client:** the cross-board branch of `CanvasView.onNodeDragStop` asks first (`DropChoice` pop-up) or, with ⌥ held,
  clones at once; both reuse `planPlacements` for where the cards land.

**Tech Stack:** TypeScript, Bun, Hono, React, `@xyflow/react`, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md` §2.2 ("Free movement", "Move semantics"). Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md`, phase 5. Branch `ur/5-move-or-clone`, from `main` at `ae396e7`.

## Rulings (pre-flight)

| # | Ruling | Why |
|---|---|---|
| M1 | `card.moveToBoard { to: Id; places: MovePlace[] }`, `MovePlace = { cardId, laneId, zoneId: Id \| null, x, y }` (target coordinates), 1 to `MAX_MOVE = 50` cards, all of the source board, none a clone (400 `invalid`). Sent to the **source** board. The logged form adds `moved: MovedRecord` (server-filled; a client-sent `moved` is 400). | A multi-selection drag drops several cards; one command keeps it one undo step. |
| M2 | Target side reuses `card.arrive` (cards mapped by `mapCardTo`, `from: { boardId, seq }`, heights, people, agents) plus new optional `relations?: Relation[]` and `removeClones?: Clone[]`. The way back reuses `card.depart` plus `relationIds?: Id[]` and `restoreClones?: Clone[]`. Both stay server-only (`ctx.serverNote`), inverse `null`. | The release already moves whole cards this way; history already reads "Moved here from …". |
| M3 | New server-only board command `clone.repoint { from: { boardId, seq }, clones: { cloneId, of: CardRef }[] }` on every third board hosting a clone of a moved card; and canvas command `link.rehome { from: { boardId, seq }, add: CanvasLink[], remove: CanvasLink[], repoint: { linkId, from: CardRef, to: CardRef }[], retyped: { linkId, relationTypeId: Id }[] }`. Both 403 for every role when a client sends them, as `clone.noted` is. | Spec: third-board clones keep pointing at the card on its new owner; relations ↔ links in the same step. |
| M4 | Relations ↔ links: a relation between a moved card and a card staying on the source → an **active** link, same type and direction; a type not in `LINK_TYPES` → `relates-to`, listed in `retyped` with the original type id. A link between a moved card and a target card → a relation of the same type on the target (active and pending alike; the mover edits both boards). A **rejected** such link is removed (in `remove`, back on undo). A link to a third board is re-pointed. Relations among the moved cards move with them. A relation already on the target with the same type and ends is not duplicated. | Spec "Move semantics" (call); a rejection is the target's refusal, a relation must not override it. |
| M5 | Value links: the moved cards' `valueCardIds` go (`mapCardTo`); source cards that point at a moved value card lose that id. Both are kept in `moved` and restored by the undo; the settle pass runs on both boards as on any new write. | Spec: value links dropped, undo restores them. |
| M6 | The card owner (a person or agent off the target's roster) is added to `arrive.people`/`agents`, as the release does for authors, so the owner is kept. | Spec: owner copied (call). |
| M7 | A clone of a moved card on the **target** is removed (`removeClones`) and comes back on undo. | Spec. |
| M8 | Refusals (400 `invalid` unless said): either board's type does not allow `card.moveToBoard` (`typeAllows`; only `main` lists it, a story map does not): source story map → `STORY_CARDS_REACH_MAIN_BY_RELEASE`, target story map → `NO_CARDS_ONTO_STORY_MAP` (existing copy in `cloneActing.ts`, moved to `src/shared/cardMove.ts`); a story map holds a released clone of a moved card (story map `vetoLinked`, now also consulted for `card.moveToBoard`) → `"<card>" was released from <map>: it stays on <main>`; a third host whose type can't show a clone from the target (`crossBoard('clone', target, host)`) → `<host> can't show a clone of a card on <target>`; a closed or missing lane → `planPlacements`' existing words. Roles: `write` on both boards (403 names the board). | Spec: both rights, both types; story maps keep refusing. |
| M9 | Undo (`card.moveBack { moveSeq }`) is refused (409 `conflict`) with `Can't undo the move: <reason>` when: a moved card changed on the target since `toSeq` (the touched-since test `planUnrelease` uses, extracted to `touchedSince` in `src/shared/cardMove.ts`): `"<card>" changed on <target> since`; a link the move made or re-pointed has changed or gone: `a link of "<card>" changed since`; a source lane is gone: `lane "<lane>" on <source> is gone`; either board is gone: `<board> is gone`. Otherwise every clone now pointing at a moved card is re-pointed back (not only those the move re-pointed). | Same rule as the release's undo; never silently loses another person's edit. |
| M10 | Drop on another board, no ⌥: cards snap home (as today), then `DropChoice` opens at the drop point with the choices the viewer may make: `Move here (M)` (write on both, both types allow `card.moveToBoard`, at least one dropped card is not a clone), `Clone here (C)` (today's `crossDrop === 'clone'`), always `Cancel (Esc)`. Click outside or Esc cancels; it is not a modal (no backdrop, canvas keeps panning). Only Cancel left → no pop-up, today's notice. Clones in the drag snap back and are ignored. | Spec; meeting gestures need no dialog. |
| M11 | ⌥-drag: while ⌥ is held and the pointer is over another board that would take a clone, the dragged nodes get class `drag-clone` and a Lucide `Link` badge (`span.drag-clone-mark`). Releasing clones directly (no pop-up). ⌥ is read from drag events and from `keydown`/`keyup` of Alt during a drag. Over the card's own board ⌥ changes nothing. | Spec (owner). |
| M12 | Menus: card menu gains `Move to board ▸` and `Clone to board ▸` → other placed boards of the canvas the viewer may write, by title → their open lanes by name. The card lands at `defaultPlace(target, laneId)`. Hidden when nothing qualifies, and during a check-in walk. MCP `move_card_to_board { board, card, to_board, lane, column?, x?, y? }` (point absent → `defaultPlace`) returns `{ card, board, url }`. | Spec; phase 4's menu, built for these entries. |

## Global Constraints

- The server is the only writer; every entry is logged with its actor; ids are stable (a moved card keeps its id, history,
  type data, status where the target has it, notes).
- Role checks go through `src/server/auth/authorize.ts`, re-asked inside the queue turn (`opts.check`).
- Lock order: a canvas turn may hold several board queues of its canvas; a board turn never awaits the canvas queue. The
  move holds source, target and host queues in id order.
- All four storage backends and `migrate-storage` carry the new entries (they are ordinary log entries; prove a reopen).
- Meeting gestures never need a dialog: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card, ⌘Z undoes.
- p95 frame time < 50 ms in every performance spec, first attempt, never raised.
- Nothing on a card's front shows on its back: the `drag-clone` badge is a drag-time mark; add its variant to
  `e2e/card-faces.spec.ts`.
- UI text in English, 24-hour times. Exact copy: `Move here (M)`, `Clone here (C)`, `Cancel (Esc)`, `Move to board`,
  `Clone to board`.
- Gate: `bun run lint`, `bun run typecheck`, `bun run test` (with `TEST_POSTGRES_URL`), `bun run build`, `bun run e2e`.
  Demo: `bun run demo move-or-clone` at 1440×1080.

## Review Focus

1. **A moved value card:** source cards linked to it lose the link, its "N/M cards" disappears, and undo restores both
   links and the achieved state. Test in Task 2 and Task 3.
2. **Card with a link and a clone on a third board:** both point at the target after the move and back after undo; the
   third board's log gets one `clone.repoint` per step. Test in Task 3.
3. **Move back by a new move (A→B, then B→A):** links to A turn back into relations, no duplicate relation, and a clone
   of the card that A got while it was on B is removed. Test in Task 2.
4. **Someone edits the card on the target after the move:** undo is refused with the M9 words, the edit stays, and the
   undo stack keeps the step (redo not lost). Test in Task 3 (server) and Task 7 (e2e).
5. **⌥ pressed or released mid-drag without moving the mouse:** the adornment follows the key, and the drop does what
   the badge showed. Test in Task 5.

---

### Task 1: Command records and their apply

**Files:**
- Modify: `src/shared/types.ts` (Command union near :343-380), `src/shared/commands.ts` (`arriveCards` :295,
  `departCards` :347, `SERVER_BUILT` :382, `NOT_BATCHABLE` :385, apply switch :844, `touchesLayout` :1164),
  `src/shared/clones.ts` (`applyCloneCommand` :147), `src/shared/canvas.ts` (canvas command union and apply),
  `src/shared/boardTypes/registry.ts` (`COMMAND_OWNER`), `src/shared/permissions.ts` (`BOARD_COMMAND_ACTIONS`,
  `boardCommandNeeds`, canvas `linkNeed`), `src/shared/views.ts` (`SERVER_ONLY_COMMANDS` :638)
- Test: `src/shared/commands.test.ts`, `src/shared/clones.test.ts`, `src/shared/canvas.test.ts`, `src/shared/permissions.test.ts`

**Interfaces:**
- Produces: types `MovePlace`, `MovedRecord = { toSeq: number; cards: Card[]; relations: Relation[]; valueRefs: { cardId: Id; valueCardIds: Id[] }[]; heights: { laneId: Id; height: number }[] }`; commands `card.moveToBoard { to, places, moved? }`, `card.moveBack { moveSeq, moved?: MovedRecord & { places: MovePlace[] } }`, `clone.repoint`, `link.rehome` (M3); `card.arrive.relations?`/`removeClones?`, `card.depart.relationIds?`/`restoreClones?`; `MAX_MOVE = 50`.
- `boardCommandNeeds(card.moveToBoard | card.moveBack)` → `[{action:'write', on:'board'}, {action:'write', on:{boardId: command.to | moved target}}]` (for `card.moveBack` the server passes the target id, as `mainBoardId` is passed today).

- [x] **Step 1: Write failing tests.** `card.moveToBoard` with `moved` applied with `ctx.serverNote` removes the cards, the relations naming them and the stripped `valueCardIds` on source cards, and its inverse is `{ type:'card.moveBack', moveSeq: ctx.seq }`; without `serverNote` (a client) it is refused. `card.arrive` with `relations` and `removeClones` adds the relations and removes the clones; `card.depart` with `relationIds` and `restoreClones` undoes exactly that. `clone.repoint` sets `of` and refuses an unknown clone id. `link.rehome` adds, removes and re-points links in one step and refuses a `remove` whose link differs from the stored one. `boardCommandNeeds` of a `card.moveToBoard` names both boards. `typeAllows(main,'card.moveToBoard')` is true, `typeAllows(storyMap,'card.moveToBoard')` false. A client-sent `clone.repoint` / `link.rehome` maps to the server-only refusal (403).
- [x] **Step 2:** `bun run vitest run src/shared/commands.test.ts src/shared/clones.test.ts src/shared/canvas.test.ts src/shared/permissions.test.ts` → FAIL.
- [x] **Step 3: Implement.** Register `card.moveToBoard`/`card.moveBack` as `'core'` (`write`), `clone.repoint` and the arrive/depart extensions server-built and not batchable, `link.rehome` server-only on the canvas. `card.moveToBoard`/`card.moveBack` touch layout. Validation: `places` length 1..`MAX_MOVE`, unique card ids, finite x/y.
- [x] **Step 4:** rerun → PASS; `bun run typecheck` clean (the total `COMMAND_OWNER`/`BOARD_COMMAND_ACTIONS` records force every new type).
- [x] **Step 5: Commit** `✨ feat(move): card.moveToBoard records, arrive/depart extensions, clone.repoint and link.rehome`.

### Task 2: The move planner

**Files:**
- Create: `src/shared/cardMove.ts`, `src/shared/cardMove.test.ts`
- Modify: `src/shared/storyMapRelease.ts` (extract the touched-since test of `planUnrelease` :363-381 into `touchedSince`; `planUnrelease` calls it), `src/client/canvas/cloneActing.ts` (import the two refusal strings from `cardMove.ts`), `src/shared/placement.ts` (add `defaultPlace`)

**Interfaces:**
- Consumes: Task 1 types; `mapCardTo(board, card)` (`storyMapRelease.ts:83`); `planPlacements`; `crossBoard`, `typeAllows`.
- Produces:
  - `planMove(w: MoveWorld): MovePlan | { refused: string }` with `MoveWorld = { source: Board; target: Board; places: MovePlace[]; links: readonly CanvasLink[]; hosts: readonly Board[] /* boards with a clone of a moved card */; sourceSeq: number; targetSeq: number; actor: Stamp; newId: () => Id; registry?: BoardTypeRegistry }` and `MovePlan = { move: Command /* card.moveToBoard with moved */; arrive: Command; repoints: { boardId: Id; command: Command }[]; rehome: Command | null }`.
  - `planUnmove(w: UnmoveWorld): UnmovePlan | { refused: string }`, `UnmovePlan = { unmove: Command; depart: Command; repoints: { boardId: Id; command: Command }[]; rehome: Command | null }`, `UnmoveWorld = { source: Board; target: Board; moveEntry: LogEntry /* the logged card.moveToBoard */; targetChanges: readonly LogEntry[] /* target log after moved.toSeq */; links: readonly CanvasLink[]; hosts: readonly Board[]; sourceSeq: number; targetSeq: number; actor: Stamp; registry?: BoardTypeRegistry }`.
  - `touchedSince(changes: readonly LogEntry[], cardId: Id): boolean`.
  - `defaultPlace(board: Board, laneId: Id, zoneId?: Id | null): { x: number; y: number }`: the point `planPlacements` gives a card-sized rect at the lane's (or column's) inner top-left.
  - Exports `STORY_CARDS_REACH_MAIN_BY_RELEASE`, `NO_CARDS_ONTO_STORY_MAP`, `undoMoveRefusal(reason: string) => "Can't undo the move: " + reason`.

- [x] **Step 1: Write failing tests** (one per M4–M9 rule, exact refusal strings): relation `blocks` to a staying card → active `blocks` link, same direction; custom type `depends-on` → `relates-to` with `retyped: [{ linkId, relationTypeId: 'depends-on' }]`; pending link to a target card → relation; rejected one → in `rehome.remove`; link to a third board → re-pointed; relation between two moved cards moves; a moved value card strips source `valueCardIds` and `moved.valueRefs` restores them; owner off the target roster lands in `arrive.people`; a target clone of the card lands in `removeClones`; a third host gets `clone.repoint`; refusals of M8 each; Review Focus 3 (A→B then B→A: relation back, no duplicate, A's clone removed); `planUnmove` refusals of M9 each, and a clean undo re-points every current clone back (one made after the move too).
- [x] **Step 2:** `bun run vitest run src/shared/cardMove.test.ts` → FAIL.
- [x] **Step 3: Implement** `planMove`, `planUnmove`, `touchedSince`, `defaultPlace` as specified; keep `planUnrelease`'s tests green.
- [x] **Step 4:** `bun run vitest run src/shared` → PASS.
- [x] **Step 5: Commit** `✨ feat(move): the cross-board move planner and its undo`.

### Task 3: Server path over `commitMany`

**Files:**
- Modify: `src/server/store.ts` (`applyNow` :745, `isLinkedWrite` :794, `handOver` :807; add `applyMove` beside `applyLinked` :833; story-map `vetoLinked` consulted for `card.moveToBoard` beside `vetoLaneDeletion` :652), `src/server/auth/authorize.ts` (`boardCommand` :157 passes the target id for `card.moveBack`), `src/server/storage/contract.ts` (a moved-card fixture beside `releasedStoryMap` :55, reopen test)
- Test: `src/server/cardMove.test.ts` (new, modelled on `src/server/storyMap.test.ts` :421 and :608)

**Interfaces:**
- Consumes: Task 2 planners; `prepare`/`prepareEntry`, `hold`, `canvasStore.withCanvas`, `clonesOfCard`, `canvasStore.linksNaming`.
- Produces: REST/MCP/socket writes of `card.moveToBoard` and `card.moveBack` on the source board return the source board's `Applied`; the target, hosts and canvas get their entries live.

- [x] **Step 1: Write failing tests.** A move is one `commitMany` with source, target, each host and the canvas (spy as in storyMap.test.ts :421), all with the same actor, principal, `at`, `override`; a reopen of every backend shows the moved card on the target and none on the source (contract); an editor of the source only gets 403 naming the target; a viewer gets 403; a released card gets the M8 words; Review Focus 1, 2 and 4 end to end on the store (undo after a target edit → 409 with `Can't undo the move: "<card>" changed on <target> since`, the edit kept); redo after undo moves again; a demotion queued before the move turn refuses it (re-check).
- [x] **Step 2:** `bun test src/server/cardMove.test.ts` → FAIL.
- [x] **Step 3: Implement** `applyMove`: route `card.moveToBoard`/`card.moveBack` on any board type through `handOver` (count in `reroutedBoards`), hold the involved board queues in id order inside the canvas turn, `opts.check`, plan, prepare each entry (`note: true` for server-built ones), one `commitMany`, adopt, notify the target first on a move and the source first on an undo, return the source's `Applied`.
- [x] **Step 4:** `bun run test` with `TEST_POSTGRES_URL` set (Docker recipe in the hand-over) → PASS on all backends.
- [x] **Step 5: Commit** `✨ feat(move): one commit across boards, hosts and the canvas`.

### Task 4: History and MCP

**Files:**
- Modify: `src/shared/history.ts` (`describeEntry` :97, `cardHistory` :283, follow-back :372-380), `src/server/mcp/cloneSchema.ts`, `src/server/mcp/cloneTools.ts`, `src/server/mcp.ts` (:80)
- Test: `src/shared/history.test.ts`, `src/server/mcp.test.ts` (or the clone tools' test beside it)

**Interfaces:**
- Consumes: Task 3 (a real move in a test store), `defaultPlace`.
- Produces: MCP tool `move_card_to_board` (M12).

- [x] **Step 1: Write failing tests.** On the target, a moved card's history reads `Moved here from <source>` and continues with its source entries (the follow-back works for any `card.arrive.from`, not only a release); the source's `card.moveToBoard` reads `Moved to <target>`; a retyped relation reads `Relation "<type name>" became a relates-to link`; `card.moveBack` reads `Moved back to <source>`. MCP: `move_card_to_board` without a point lands at `defaultPlace`; with `column` sets the zone; a refusal returns the M8 words as the tool error; `get_card_history` after it shows the move.
- [x] **Step 2:** run the two test files → FAIL.
- [x] **Step 3: Implement**; the MCP tool follows `cloneCard`'s pattern (`boardArg`, `boardWriter`, `reqString`, `laneId`, `columnArg`, `optPoint`).
- [x] **Step 4:** rerun → PASS.
- [x] **Step 5: Commit** `✨ feat(move): history follows a moved card; MCP move_card_to_board`.

### Task 5: Drop pop-up and ⌥-drag

**Files:**
- Create: `src/client/canvas/DropChoice.tsx` (+ styles beside the `ContextMenu` look)
- Modify: `src/client/canvas/CanvasView.tsx` (`onNodeDrag` :1276, `onNodeDragStop` :1298), `src/client/canvas/cloneActing.ts` (`dropAcross` :139 returns the choices instead of acting; add `moveDrops` beside `cloneDrops` :98: real cards of the home board, including ones the host already shows as a clone), `src/client/canvas/useBoardHandlers.ts` (add `moveCards(to: Id, places: MovePlace[])` beside `placeClones` :232, sent through `run` so `undo.push` targets the source board)
- Test: `src/client/canvas/cloneActing.test.ts`, `src/client/canvas/DropChoice.test.tsx`

**Interfaces:**
- Consumes: Task 1 `card.moveToBoard`; `planPlacements`.
- Produces: `dropChoices(home, host, dropped, may: { writeHome: boolean; writeHost: boolean }, registry?): { move: boolean; clone: boolean; refused?: string }`; `DropChoice` props `{ at: { x: number; y: number }; move?: () => void; clone?: () => void; onClose: () => void }`.

- [x] **Step 1: Write failing tests.** `dropChoices` per M10 (only clone for a viewer of home, neither for a story map with its refusal words, clones in the drag ignored); `DropChoice` renders the M10 copy, `m`/`c` pick, Esc and an outside click close, and it has no backdrop; Review Focus 5: a pure `dragMode(altKey, overBoardId, homeBoardId, wouldClone)` → `'clone' | 'plain'` and the key listener flips it without a pointer move.
- [x] **Step 2:** `bun run vitest run src/client/canvas` → FAIL.
- [x] **Step 3: Implement** M10 and M11; the move sends one `card.moveToBoard` with places from `planPlacements` on the host; a refusal shows in the toolbar notice through `run`'s error path.
- [x] **Step 4:** rerun → PASS; `bun run typecheck`.
- [x] **Step 5: Commit** `✨ feat(move): Move here / Clone here on a cross-board drop, ⌥-drag clones`.

### Task 6: Menu entries

**Files:**
- Modify: `src/client/canvas/menus.ts` (`cardMenu` :122), `src/client/canvas/useBoardHandlers.ts` (`openCardMenu` :150)
- Test: `src/client/canvas/menus.test.ts`

**Interfaces:**
- Consumes: Task 2 `defaultPlace`, Task 5 `moveCards`, existing `placeClones`.
- Produces: `cardMenu` args gain `targets: { boardId: Id; title: string; lanes: { id: Id; name: string }[]; move: boolean; clone: boolean }[]` and acts `moveTo(boardId, laneId)`, `cloneTo(boardId, laneId)`.

- [x] **Step 1: Write failing tests.** `Move to board ▸ <board> ▸ <lane>` and `Clone to board ▸ …` per M12; a board the viewer can't write is absent; a story map is absent from Move; both hidden when empty and during a walk; a clone's menu is unchanged.
- [x] **Step 2:** `bun run vitest run src/client/canvas/menus.test.ts` → FAIL.
- [x] **Step 3: Implement**, building `targets` in `openCardMenu` from the canvas boards and roles.
- [x] **Step 4:** rerun → PASS.
- [x] **Step 5: Commit** `✨ feat(move): Move to board and Clone to board in the card menu`.

### Task 7: End to end, docs, demo, gate

**Files:**
- Create: `e2e/move-card.spec.ts` (access project; helpers from `e2e/clones.spec.ts` :181-200), `e2e/demo/move-or-clone.demo.ts` (modelled on `clones.demo.ts`)
- Modify: `e2e/card-faces.spec.ts` (the `drag-clone` variant), `docs/superpowers/specs/2026-11-10-user-review-design.md` ("As built in UR5" under 2.2), `docs/superpowers/specs/2026-11-09-linked-clones-design.md` (clones follow a moved card), `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (phase 5 boxes), `CLAUDE.md` (a phase 5 paragraph), `README.md` if it lists MCP tools

- [x] **Step 1: Write the e2e.** Plain drop → pop-up → `M` moves the card (gone from home, on the host, history `Moved here from …`), ⌘Z brings it back in one step; `C` clones as before; Esc cancels and nothing is sent (log lengths unchanged); ⌥-drag shows `.drag-clone-mark` and clones without a pop-up; a relation becomes a link line with its verb; the card menu's Move to board moves it; Ann (editor of home only) sees no Move here; a story-map drop keeps its refusal; Review Focus 4 in two browsers (the refusal words in `.toolbar .error`).
- [x] **Step 2:** `bun run e2e e2e/move-card.spec.ts e2e/card-faces.spec.ts` → PASS.
- [x] **Step 3: Docs and demo.** Write the "As built in UR5" section (rulings M1–M12 as built, known limits), tick the roadmap, add the CLAUDE.md paragraph; `bun run demo move-or-clone` at 1440×1080.
- [x] **Step 4: Gate.** `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e` (perf project included, first attempt) → all green; record the counts in the As built section.
- [x] **Step 5: Commit** `📝 docs(move): phase 5 as built, demo and roadmap`.
