# Link cards to value cards: progress and auto-achieve

Extends `2026-10-28-smartcards-design.md`, which stays the source of truth for board behaviour. This design replaces
its rule that a value card is "never set automatically": with linked cards, a value card can now be achieved (and
un-achieved) automatically, as described here.

Ticket: #4. The owner skipped the design conversation; everything below was decided in the
refinement interview except what is marked **(call)**, decided by the designer. Check those while reading.

## 1. Intent

A lane's value cards are its business goals. Today their progress is a number someone types (`target.current`), and
achieving one is always a manual click. Linking the lane's cards to the value cards they serve makes progress follow the
work itself, and lets a goal be achieved the moment its last card is done.

## 2. Goals and non-goals

**Goals**
- A card links to one or more value cards of **its own lane**.
- A value card with links shows progress as done linked / all linked, with dropped cards left out of both sides.
- Auto-achieve when every remaining linked card is done; auto-un-achieve when that stops being true, but only for value
  cards that were achieved automatically.
- Links survive undo, delete and restore, and are dropped cleanly when a card leaves its lane.

**Non-goals**
- Linking across lanes.
- Dragging a card onto a value card, or adding links from the value card's side.
- Weights per link.
- Achieving a value card by hand ever changing a card's status.

**Anti-goals**
- An automatic achieve that isn't in the change log with an actor, or that needs its own undo step.
- Progress or highlighting that costs frame time at 1,000 cards.

## 3. Behaviour (decided)

### 3.1 Links
- Edited only in the card editor (`src/client/canvas/CardEditor.tsx`): a "Value cards" picker that lists the card's lane's
  value cards as toggles. Agents link through MCP (`src/server/mcp.ts`).
- A card's links live on the card, e.g. `card.valueCardIds` **(call: storage on the card, so card.update, delete and
  restore carry them with no new command)**.

### 3.2 Progress
- `progress = done / total` over the value card's linked cards, where dropped cards (status role `dropped`) are excluded
  from both. Example: 3 done, 1 dropped, 1 open reads **3/4**.
- Once a value card has at least one linked card, the linked bar ("3/4 cards") **replaces** the manual target bar. With
  no links, the target bar shows as today.
- A value card whose linked cards are all dropped has total 0: it shows "0/0 cards" with an empty bar and never
  auto-achieves **(call)**.

### 3.3 Auto-achieve and un-achieve
- When a change makes every remaining linked card of a value card done (total > 0), the value card is achieved in the
  **same change**: one change-log entry, one undo step, the same actor as the change. If an agent did it, it's an agent
  achieve with the usual toned-down celebration (`src/shared/celebrate.ts`). The lane closes when its last value card is
  achieved, as today.
- The value card records that it was achieved automatically **(call: a flag next to the `achieved` stamp)**.
- An **automatically** achieved value card un-achieves in the same change when a linked card is reopened, or a not-done
  card is linked to it, or a linked card stops being dropped. The lane reopens if it had closed.
- A value card **achieved by hand** stays achieved whatever its cards do. Marking it achieved by hand clears the
  automatic flag; "Undo achieved" works as today.
- Achieving or un-achieving by hand never changes card statuses.
- Undo of the change that auto-achieved restores the value card too, because it was part of that change.

### 3.4 Moves, deletes and removed value cards
- Moving a linked card to another lane drops its links to the old lane's value cards in the same change; undo brings them
  back. The old value cards' progress updates and may auto-achieve.
- Deleting a card removes it from progress; restoring it brings its links back, minus any value card removed since
  **(call)**.
- Removing a value card drops every link to it in the same change; undoing the removal brings them back **(call)**.

### 3.5 Showing links
- The bar carries the count ("3/4 cards").
- Hovering or selecting a value card highlights its linked cards on the board and dims the rest. No list.
- At Far the dimming is drawn by `FarLayer` from a precomputed set, so no extra work runs per frame **(call)**.

### 3.6 Check-in summary
- Achieves and un-achieves folded into another change count in the summary's "goals achieved" exactly like manual ones
  (`src/shared/checkin.ts`).

## 4. Constraints

- The server is the only writer; every change is a command with an actor and an inverse; compound effects are one
  `batch`.
- Automatic achieve/un-achieve is worked out only when the server applies a new write. Replay and the browser applying
  live entries never work it out again, because the stored change already holds it **(call)**.
- Meeting gestures are unchanged: ⌥-click toggling Done on the last linked card is what achieves the goal.
- p95 frame time < 50 ms at 1,000 cards, also with the crowd.

## 5. Left to the builder

- The exact command shapes, as long as one change holds the card change and its value-card effects.
- Picker layout in the editor and the highlight styling.

## 6. How we know it works

- Unit tests for progress (dropped excluded, 0/0), auto-achieve on the last done, folded into one change with one
  inverse; un-achieve on reopen, on linking an open card and on undrop, only when automatic; manual achieve untouched by
  card changes; lane move dropping links with undo; delete/restore and value-card removal carrying links; the check-in
  summary counting folded achieves.
- E2E: link three cards in the editor, ⌥-click them done one by one, watch "3/3 cards" achieve the goal with its
  celebration, ⌘Z un-achieves it; hovering the value card dims the unlinked cards.
- Performance specs still within budget.
