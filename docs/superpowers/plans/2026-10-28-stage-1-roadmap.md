# Smartcards — Stage 1 Roadmap

Phase view of the stage 1 build. Task details, interfaces and tests live in the implementation plan
[`2026-10-28-stage-1-board.md`](2026-10-28-stage-1-board.md); the design is
[`../specs/2026-10-28-smartcards-design.md`](../specs/2026-10-28-smartcards-design.md).
Every phase is built on its own branch and worktree and lands on `main` through `/ship-it`.

## Phase 1: Shared domain logic

- [x] Task 1: Scaffold, domain types, defaults and validation
- [x] Task 2: Layout geometry and card placement
- [x] Task 3: Command reducer — cards, notes, relations, undo inverses
- [x] Task 4: Lanes, value cards, config and derived state
- [x] Task 5: Filters, check-in walk and celebrations (pure logic)

## Phase 2: Server — store, REST + live updates, MCP

- [x] Task 6: Board store — files, change log, recovery, snapshots
- [x] Task 6b: Security hardening — patch allowlists and check-in snapshot ids
- [x] Task 7: HTTP API and live events
- [x] Task 8: MCP endpoint for agents

## Phase 3: Canvas — live sync, semantic zoom, meeting gestures

- [x] Task 9: Client shell — board sync, identity, canvas with lanes and cards
- [x] Task 10: Semantic zoom, far layer, presets and culling
- [x] Task 11: Status gestures, quick create, undo/redo, flip
- [x] Hotfix: opaque cards, lanes behind cards

## Phase 4: Board features — editing, relations, filters, lane goals, settings

- [x] Task 12: Card editing and typed relations
- [x] Task 13: Filters, changed markers and saved views
- [x] Task 14: Lane headers — value cards, roll-up, achieve, closed lanes, reorder
- [x] Task 15: Board settings — statuses, types, fields, relation types, zones, people and agents

## Phase 4b: Card modal and canvas navigation

- [x] Read-only card back, content scaled to fit the card
- [x] ⌘-click opens the card in a large modal with the full editor
- [x] Miro-style navigation: scroll pans vertically, ⇧-scroll horizontally, ⌘-scroll zooms
- [x] Card modal redesign and clear priority badges (P1 corner mark at far zoom)
- [x] Resizable lanes (height, shared width) and value column; 50% drop rule with lane growth
- [x] Scroll / ⇧-scroll / ⌘-scroll work over all board content

## Phase 5: Check-in mode and animations

- [x] Task 16: Check-in mode
- [x] Task 17: Animations

## Phase 6: Demo board and performance

- [x] Task 18: Demo board, 1,000-card performance check, README
