# Side stack W · Lane widgets and the burn-down Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Widgets on lanes (#2) with one simple widget, then a burn-down per business goal (#3).

**Architecture:** `Board.widgets` (optional, read through `widgetsOf`) holds every widget with its `laneId`. Four core
board commands (`widget.add/update/move/remove`) in the shared apply, `write` for each, refused by board types that don't
list them (the story map). The burn-down is a pure function over the board and its change log
(`src/shared/burndown.ts`), served per request by REST and MCP. The client draws widgets in the lane header at Close and
Mid, nothing at Far.

**Tech Stack:** TypeScript, Bun, Hono, React, `@xyflow/react`, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-14-lane-widgets-design.md`. Roadmap: side stack W in
`docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`.

## W1 · Widgets on lanes (#2)

- [x] **1. Model and commands.** `src/shared/widgets.ts`: `Widget`, `WidgetKind`, `widgetsOf`, `laneWidgets`,
  `widgetErrors` (validation), `applyWidgetCommand`. `types.ts`: `Board.widgets`, the four commands.
  `permissions.ts` (`write`), `boardTypes/registry.ts` (`core`), `validate.ts` (calls `widgetErrors`), `lane.delete`
  refuses a lane with widgets. Tests first: `src/shared/widgets.test.ts` (add with index, update and its partial
  inverse, move within and across lanes, remove and undo, limits, bad shapes, story map refuses, replay).
- [x] **2. Storage round trip.** The board doc is stored as JSON on every backend; one storage contract case proves
  `widgets` survive a reopen and `migrate-storage`.
- [x] **3. MCP.** `src/server/mcp/widgetTools.ts` and `widgetSchema.ts`: `set_widget`, `remove_widget`. Tests in
  `src/server/mcp.widgets.test.ts` (add, edit, move, remove, unknown goal refused, viewer refused).
- [x] **4. Client.** `src/client/canvas/LaneWidgets.tsx`: the lane's widgets in the lane header (not in a closed lane),
  the status-counts read-out, a tool row for editors (up, down, edit, remove) and "+ widget" (a small form: kind, and
  the goal for a burn-down). The lane menu gets "Add widget ▸". Tests: `LaneWidgets.test.tsx`, `menus.test.ts`.
- [x] **5. e2e.** `e2e/widgets.spec.ts` (access project): an editor adds a status-counts widget from the lane menu, it
  counts, ⌘Z removes it, a viewer sees it without tools; nothing drawn at Far.
- [x] **6. Performance.** Widgets on the 1,000-card board; `e2e/performance.spec.ts` stays green, no budget change.

## W2 · Burn-down per business goal (#3)

- [x] **7. The computation.** `src/shared/burndown.ts`: `burndown(board, changes, valueCardId, { now, weeks })`, the
  backward walk over the log, the series (capped at 400 points), weekly completions, mean velocity, the estimate and its
  range, the scope change. Tests first: `src/shared/burndown.test.ts` (linking, done and undone, dropped, delete and
  restore, a batch, a card that started before the log, a move away, the estimate and range, no velocity, complete).
- [x] **8. REST and MCP.** `GET /api/boards/:id/value-cards/:valueCardId/burndown?weeks=N` (read), MCP `get_burndown`.
  Tests in `src/server/app.test.ts` style and `mcp.widgets.test.ts`.
- [x] **9. Client.** The burn-down widget: fetch on mount and on version change (at most once a second), the SVG chart
  (remaining, scope, projection), the read-out lines, "Goal removed". Tests in `LaneWidgets.test.tsx`.
- [x] **10. e2e.** In `e2e/widgets.spec.ts`: a burn-down for a goal with linked cards shows remaining and moves when a
  card is marked done.

## Close-out

- [x] Design "As built", CLAUDE.md paragraph, roadmap W checkboxes, open-tickets Phase F.
- [x] `bun run lint && bun run typecheck && bun run test`; e2e: `widgets`, `card-faces`, `performance`
  (`E2E_PORT_OFFSET=600`).
