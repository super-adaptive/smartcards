# Creation toolbar (card tool) — design

Short design (a small change), approved by the owner on 2026-11-20.

## Intent

Miro and Mural let you pick a tool from a toolbar and place an object with a click. The owner wants the same here,
to experiment with: first a Card tool, later shapes and stickers (which would live anywhere inside an area). This
change builds only the toolbar and its Card tool.

## Goals

- A bottom-centre creation toolbar with Select (default) and Card.
- Plain click on Card: one-shot. The next click on a lane creates a card there, then the tool returns to Select.
- Shift-click on Card: persistent (button shows a lock). Each click creates another card; Esc leaves the mode.

## Non-goals

- Shapes and stickers (later; they will need their own data model, probably canvas-level inside areas).
- Replacing N: it is a meeting gesture the project rules require, so it stays.

## Constraints

- A card must sit in a lane (`laneId` is required; the server refuses an unknown lane).
- Cards can't be created at Far zoom.
- Must stay fluid at ~1,000 cards; the performance specs run.

## Approaches

1. **Tool mode on the existing N path (chosen).** Client-only state in `CanvasView`; a click while armed goes through
   the same `boardAt` → `focus` → `newCardAt` path N uses, which sends `card.create`. No new command, no server change.
2. A separate overlay capturing clicks for creation: duplicates the board and lane resolution for no gain. Dropped.

Only one sensible way, said so to the owner, who approved it with the design.

## Design

- **Toolbar:** one bar at bottom centre. Select and Card on the left, a divider, then the existing Far/Mid/Close
  zoom buttons (`ZoomControls`) merged into the same bar. Shape and Sticker buttons appear only once they work.
- **Armed (one-shot):** crosshair cursor. The next click on a lane creates a card centred on the click and opens its
  title for typing, exactly as N does; the tool returns to Select.
- **Persistent (shift-click):** each click commits the title being typed and creates the next card. Esc first ends
  title editing; a second Esc leaves the mode.
- **Click outside a lane:** nothing is created, the mode stays armed, a short notice reads "Click inside a lane".
- **While armed:** clicks don't select or drag cards; panning with scroll or Space still works.
- **Availability:** the bar's creation tools are hidden for people who can't write on the board; Card is disabled at Far
  and during a check-in walk.

## Left to the builder

The tool-state hook's shape, the notice's look and duration, icons (Lucide), and how the crosshair cursor is applied.

## Tests

`e2e/creation-tool.spec.ts` (one-shot, persistent, Esc, outside-a-lane notice, disabled at Far, hidden for a viewer),
plus the `performance` project.

## As built

Decisions taken while building and in the final review:

- Frame and area drags are off while the Card tool is armed (`nodesDraggable={!creating}`), and double-click zoom is off too.
- A pointer-down that focuses a board you can't write disarms the tool, sticky included.
- A click with Alt, Ctrl, Meta or Shift is not a creation click: it passes through to the meeting gestures (Done, status
  pop-up, chain modes), and the tool stays armed.
- Esc disarms the tool before a selected brainstorm proposal's reject: while armed, the proposal keys are off.
- The spec lives on the `access` Playwright project (the viewer-kind account and the brainstorm board are there).
