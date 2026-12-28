# Creation Toolbar (Card tool) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bottom-centre creation toolbar whose Card tool places a card with a click (one-shot, or persistent with shift-click).

**Architecture:** Client-only tool state in `CanvasView`. While the Card tool is armed, a capture-phase click handler on the
`.canvas` div swallows the click and runs the same path N uses (`boardAt` → `focus` → `handlers.newCardAt`). `newCardAt`
learns to report whether it placed a card, so the tool can say "Click inside a lane". The zoom buttons move into the same bar.

**Tech Stack:** React, React Flow (`@xyflow/react`), Lucide icons, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-20-creation-toolbar-design.md`

## Global Constraints

- N keeps working exactly as before (meeting gesture rule).
- No new command and no server change; cards go through `card.create` (or `storyMap.add` on a story map) as with N.
- UI text in English: notice copy is exactly `Click inside a lane`.
- p95 frame time under 50 ms at 1,000 cards; the `performance` project runs (client change).

## Review Focus

- Shift-click persistent mode, then the title editor is open and the user clicks a second lane: the first title commits (blur) and a second card is created — test in Task 3.
- Esc with a title open in persistent mode ends the edit only; the tool stays armed until a second Esc — test in Task 3.
- Zoom to Far while armed: the tool drops back to Select and Card is disabled — test in Task 3.
- Space-drag pan while armed must pan, not create a card (click after a drag must not fire creation) — test in Task 3.
- A board-viewer member on a brainstorm board (`canWriteOwn`) may use Card; a viewer-kind account sees no Card button — test in Task 3.

---

### Task 1: `newCardAt` reports its outcome

**Files:**
- Modify: `src/client/canvas/useBoardHandlers.ts:105-131` (and `newStoryCardAt`)
- Modify: the handlers type that declares `newCardAt` (same file or its `scope` type)
- Test: `src/client/canvas/useBoardHandlers.test.ts` (create if absent; follow neighbouring `*.test.ts` mocks)

**Interfaces:**
- Produces: `newCardAt(client: Point): NewCardOutcome` with `type NewCardOutcome = 'created' | 'no-lane' | 'not-allowed'` exported from `useBoardHandlers.ts`. `'created'` means a write was sent (its failure still goes to `writes.say`); `'not-allowed'` covers no write right and Far; `'no-lane'` covers outside the lanes / header column / no free story slot.

- [x] **Step 1:** Write failing tests: `newCardAt returns 'no-lane' left of the lane header`, `returns 'created' and sends card.create inside a lane`, `returns 'not-allowed' at far`.
- [x] **Step 2:** Run `bunx vitest run src/client/canvas/useBoardHandlers.test.ts` — expect FAIL.
- [x] **Step 3:** Return the outcome from each exit of `newCardAt` and `newStoryCardAt`; the N handler in `CanvasView` ignores it (behaviour unchanged).
- [x] **Step 4:** Run the test — expect PASS; `bun run typecheck` clean.
- [x] **Step 5:** Commit `♻️ refactor(canvas): newCardAt says whether it placed a card`.

### Task 2: Creation tool state and toolbar

**Files:**
- Create: `src/client/canvas/creationTool.ts` — `useCreationTool`
- Create: `src/client/canvas/CreationToolbar.tsx`
- Modify: `src/client/canvas/ZoomControls.tsx:293-322` — render its buttons inside the shared bar instead of its own `Panel`
- Modify: `src/client/canvas/CanvasView.tsx` — render the bar, capture-phase click, cursor class
- Test: `src/client/canvas/creationTool.test.ts`

**Interfaces:**
- Produces: `type CreationTool = 'select' | 'card'`; `useCreationTool({ disabled: boolean }): { tool: CreationTool; sticky: boolean; arm(tool: CreationTool, sticky: boolean): void; placed(): void; escape(): boolean; }`. `placed()` returns to `select` unless sticky. `escape()` returns true if it disarmed. `disabled` turning true forces `select`.
- `CreationToolbar` props: `{ tool, sticky, onArm(tool, sticky), cardDisabled: boolean, cardHidden: boolean, children /* zoom buttons */ }`. Buttons: `data-testid="tool-select"`, `data-testid="tool-card"` with `aria-pressed`, and `data-sticky="true"` plus a Lucide `Lock` icon when sticky. Card title: `Card (shift-click to keep)`.
- The bar is one `<Panel position="bottom-center" className="creation-toolbar">`: tools, a divider, the zoom buttons.

- [x] **Step 1:** Write failing hook tests: `plain arm is one-shot`, `sticky arm survives placed()`, `escape disarms and returns true; second escape returns false`, `disabled forces select`.
- [x] **Step 2:** Run `bunx vitest run src/client/canvas/creationTool.test.ts` — expect FAIL.
- [x] **Step 3:** Implement the hook and the toolbar; move the zoom buttons into it.
- [x] **Step 4:** In `CanvasView`: `disabled` = focused board's `lod === 'far'` or `anyWalking`; `cardHidden` when no visible board allows `write` or own-sticky writing. While `tool === 'card'`, add class `creating` to `.canvas` (CSS `cursor: crosshair` on it and its descendants) and an `onClickCapture` that ignores clicks inside the toolbar/panels and clicks ending a drag (pointer moved > 4 px since pointerdown), then `stopPropagation`, resolves `boardAt(click)`, `focus(id)`, calls `newCardAt`; on `'created'` call `placed()`, on `'no-lane'` (or no board) `focusedNotice('Click inside a lane')` / `setCanvasNotice` when no board. Esc: a window keydown listener that runs after the title editor's own Esc (the editor stops propagation when it handles it), calling `escape()`.
- [x] **Step 5:** Run the hook test, `bun run typecheck`, `bun run lint` — clean.
- [x] **Step 6:** Commit `✨ feat(canvas): creation toolbar with a card tool`.

### Task 3: End-to-end proof

**Files:**
- Create: `e2e/creation-tool.spec.ts` (chromium project; reuse `e2e/helpers.ts` and the setup sign-in states)

- [x] **Step 1:** Tests:
  - `one-shot: click Card, click a lane, a card appears with its title editing, tool back to Select` (`tool-select` has `aria-pressed=true`).
  - `persistent: shift-click Card, click three lanes, three cards; title of the first committed; Esc ends editing, tool still armed; Esc again, Select`.
  - `outside a lane: no card, notice "Click inside a lane", tool still armed`.
  - `while armed, clicking an existing card creates beside it and does not select it`.
  - `Space-drag pan while armed creates nothing`.
  - `at Far, Card is disabled; zooming to Far while armed returns to Select`.
  - `a viewer-kind account sees no Card button`; `a member on a brainstorm board can place a sticky with Card`.
  - `N still creates a card at the pointer`.
- [x] **Step 2:** Run `bunx playwright test e2e/creation-tool.spec.ts --trace off` — expect PASS (fix code, not tests, on failure).
- [x] **Step 3:** Run the specs that touch the zoom buttons: `bunx playwright test e2e/canvas.spec.ts e2e/canvas-boards.spec.ts --trace off` — PASS.
- [x] **Step 4:** Run `bunx playwright test --project performance --trace off` — PASS within budget.
- [x] **Step 5:** Commit `✅ test(canvas): creation tool end to end`.
