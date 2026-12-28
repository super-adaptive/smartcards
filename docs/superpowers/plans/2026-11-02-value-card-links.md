# Value Card Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cards link to their lane's value cards; value cards show linked progress and are achieved (and un-achieved)
automatically within the same change.

**Architecture:** Links live on the card (`card.valueCardIds`). After a new write, the server runs one settle pass that
compares each value card's linked progress with its state and appends `valueCard.setAchieved` steps with `auto: true`.
The pass also drops links that are no longer valid. Its results are folded into the change as a `batch`. Replay and the
browser apply the stored change and never settle again.

**Tech Stack:** TypeScript, shared command reducer, React, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-02-value-card-links-design.md` (ticket #4)

## Global Constraints

- One change per user action: the card change and its value-card effects form one change-log entry, one undo step and one actor.
- Progress excludes dropped cards from both sides; with total 0 the value card never auto-achieves.
- A card links only to value cards of its own lane.
- A value card un-achieves automatically only when it was achieved automatically. Achieving by hand never changes card statuses.
- Settle runs only on new writes in `BoardStore.apply`, never on replay or when applying live entries.
- p95 frame time < 50 ms at 1,000 cards, also with the crowd; never raise the number.
- Everything in English; Conventional Commits with emoji, no Co-Authored-By.

## Review Focus

1. ⌥-click Done on the last linked card, then ⌘Z: the card reopens and the value card un-achieves in one step (Task 2 `undo of the last done un-achieves`).
2. A batch that marks two linked cards done at once: the value card is achieved once, not twice (Task 2 `a batch settles once at the end`).
3. A value card achieved by hand, then a linked card reopened: it stays achieved (Task 2 `manual achieve is left alone`).
4. Undo of removing a value card that had links: the links come back and `checkRestore` accepts the batch inverse (Task 3 `undo of a value-card removal restores links`).
5. An agent links to another lane's value card through MCP: refused with a message naming the lane (Task 4 `refuses a link across lanes`).

---

### Task 1: Links on cards and linked progress

**Files:**
- Modify: `src/shared/types.ts` (`Card.valueCardIds?: Id[]`, `CardInput.valueCardIds?`, `CardPatch` gains `valueCardIds`; `ValueCard.auto?: boolean`; the `valueCard.setAchieved` command gains `auto?: boolean`)
- Modify: `src/shared/commands.ts` (`PATCHABLE`; `valueCard.setAchieved` sets `auto` on achieve, clears it when achieving by hand, and its inverse carries the previous `auto`)
- Modify: `src/shared/validate.ts` (each id in `valueCardIds` is a value card of the card's lane; no duplicates)
- Modify: `src/shared/derive.ts` (progress helper)
- Test: `src/shared/derive.test.ts`, `src/shared/validate.test.ts`, `src/shared/commands.lanes.test.ts`

**Interfaces:**
- Produces:
  - `linkedProgress(board: Board, laneId: Id, valueCardId: Id): { done: number; total: number } | null`. Returns `null` when nothing is linked; dropped cards are excluded from both counts.
  - `linkedCardIds(board: Board, valueCardId: Id): Id[]`.

- [x] **Step 1: Write failing tests.**
  - `linkedProgress excludes dropped cards`: 3 done, 1 dropped, 1 open → `{done: 3, total: 4}`.
  - `linkedProgress is null without links`.
  - `all dropped gives 0/0`.
  - `rejects a link to another lane's value card` (validate).
  - `setAchieved by hand clears auto, and its inverse restores it`.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/shared/derive.test.ts src/shared/validate.test.ts src/shared/commands.lanes.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** Read `valueCardIds` as `card.valueCardIds ?? []`, so stored boards without it stay valid.
- [x] **Step 4: Run the tests and see them pass; then run `bun run typecheck`.** Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(shared): link cards to their lane's value cards`

### Task 2: Settle: auto-achieve and un-achieve in the same change

**Files:**
- Create: `src/shared/settle.ts`
- Modify: `src/shared/commands.ts` (`ApplyContext.settle?: boolean`; in `applyCommand`, after `apply()` and before validation, when `ctx.settle` is set, fold the settle steps into `resolved` and `inverse`)
- Modify: `src/server/store.ts` (pass `settle: true` from `BoardStore.apply`; replay in `src/server/storage/file.ts` and `src/client/api.ts` don't)
- Test: `src/shared/settle.test.ts`

**Interfaces:**
- Consumes: `linkedProgress` (Task 1).
- Produces:
  - `settleSteps(before: Board, after: Board): Command[]`. Commands to apply in order: `card.update {valueCardIds}` for each link that is no longer valid, then `valueCard.setAchieved {auto: true}` where the state should change.
  - Folding: `resolved` becomes `{type: 'batch', commands: [resolved, ...steps]}`, or the steps are appended when `resolved` already is a batch. `inverse` becomes the steps' inverses in reverse, followed by the original inverse. (If #8 has landed, reuse its fold helper in `applyCommand` instead of writing a second one.)

- [x] **Step 1: Write failing tests** in `settle.test.ts`, running through `applyCommand` with `settle: true`:
  - `the last done achieves, in one change`: `resolved.type === 'batch'`, the value card is `achieved` with `auto: true`, and its stamp's actor is the actor of the change.
  - `undo of the last done un-achieves`: apply the `inverse` without `settle`; the card and the value card return exactly to how they were.
  - `reopening un-achieves only an automatic achieve`.
  - `linking an open card un-achieves an automatic achieve`.
  - `undropping a linked card un-achieves an automatic achieve`.
  - `manual achieve is left alone`: achieve by hand, then reopen a linked card; the value card is still achieved.
  - `a batch settles once at the end`: a batch marking two cards done yields one `setAchieved`.
  - `0/0 never achieves`.
  - `the lane closes on its last value card`: `isLaneClosed` becomes true, and `celebrationFor(before, after, actor)` reports the lane closing.
  - `an agent's auto-achieve is an agent achieve`: `celebrationFor` gives the downgraded celebration for an agent actor.
  - `no settle without the flag`.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/shared/settle.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement `settleSteps`.** Compute the state per value card from `after`. An achieved value card with `auto` un-achieves when `done < total`. An unachieved one achieves when `total > 0 && done === total`. Value cards that aren't linked are never touched.
- [x] **Step 4: Run the tests and see them pass; then run `bun run test`.** Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(shared): auto-achieve value cards from their linked cards`

### Task 3: Moves, deletes, removals and the check-in summary

**Files:**
- Modify: `src/shared/settle.ts` (drops links to value cards that aren't in the card's current lane, or that no longer exist; this covers `card.move` and `valueCard.remove`)
- Modify: `src/shared/commands.ts` (`card.restore` drops ids of value cards removed since)
- Modify: `src/server/store.ts` (`checkRestore` accepts a `valueCard.add` that sits inside the batch inverse of a settled `valueCard.remove`)
- Modify: `src/shared/checkin.ts` only if the tests show folded steps aren't counted. `loggedSteps` already walks batch steps.
- Test: `src/shared/settle.test.ts`, `src/shared/checkin.test.ts`, `src/server/app.test.ts`

- [x] **Step 1: Write failing tests.**
  - `moving a card to another lane drops its old links, and undo restores them`.
  - `a move away can auto-achieve the old value card`: the remaining linked cards are all done.
  - `undo of a value-card removal restores links`: through `BoardStore.apply` in `app.test.ts`, so `checkRestore` runs.
  - `restore drops links to removed value cards`.
  - `the summary counts a folded auto-achieve` (checkin).
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/shared src/server/app.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run the tests and see them pass; then run `bun run test`.** Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(shared): keep value-card links right through moves, deletes and removals`

### Task 4: Editor picker, linked bar, highlight and MCP

**Files:**
- Modify: `src/client/canvas/CardEditor.tsx` (a "Value cards" picker: one toggle per value card of the card's lane, which sends `card.update {valueCardIds}`; hidden when the lane has no value cards)
- Modify: `src/client/canvas/LaneHeader.tsx` (`ValueCardView` and `CompactValueCard` show "N/M cards" from `linkedProgress` instead of the target bar when it isn't `null`; hovering or selecting reports the value card id)
- Modify: `src/client/canvas/BoardCanvas.tsx`, `src/client/canvas/CardNode.tsx`, `src/client/canvas/FarLayer.tsx` (a highlight set from `linkedCardIds`, memoised; cards outside it get a dimmed class at Mid/Close and lower alpha at Far)
- Modify: `src/server/mcp.ts` (`update_card` accepts value-card links by value-card title or id; the lanes output lists each value card's linked progress)
- Test: `src/client/canvas/CardEditor.test.tsx`, `src/client/canvas/LaneHeader.test.tsx`, `src/server/mcp.test.ts`, `e2e/value-card-links.spec.ts`

- [x] **Step 1: Write failing tests.**
  - `picker toggles send valueCardIds` (editor).
  - `linked bar replaces the target bar and reads "3/4 cards"` (lane header).
  - `the target bar shows without links` (lane header).
  - `refuses a link across lanes` (MCP, with the server's message).
  - E2E `link three cards, done one by one, achieve, ⌘Z un-achieves`.
  - E2E `hovering a value card dims unlinked cards`.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/client/canvas src/server/mcp.test.ts && bunx playwright test e2e/value-card-links.spec.ts`. Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run the full gate.** Run: `bun run test && bun run typecheck && bun run lint && bun run e2e`. Expected: PASS, with the performance specs within budget.
- [x] **Step 5: Commit** `✨ feat(client): value-card picker, linked progress and highlight`
