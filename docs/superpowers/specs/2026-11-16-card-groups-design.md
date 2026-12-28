# Card groups (#50)

A card can carry a **group**: a short free-text theme such as "Calendar" or "Search". Cards of one group are placed
together in their lane and column, people edit and filter by it, and a tidy can sort by it. Ticket #50 holds the
requirements; this records the design and the decisions taken without the owner (marked **D**).

## Data

- `Card.group?: string`: trimmed, 1–60 characters, compared exactly. Absent means no group; nothing is written to
  existing cards and no storage migration is needed (boards are JSON on every backend).
- Set by `card.create` (`CardInput.group`) and `card.update` (`CardPatch.group`, added to `PATCHABLE`). A patch of
  `""` or `null` clears it (the key is removed); its inverse puts the old value back, `""` when there was none.
- `validateBoard`: a present group must be a trimmed string of 1–60 characters (`invalid` otherwise). **D1:** the server
  does not trim on its own; the MCP tools and the card editor trim before sending, so the log holds what was stored.
- History: `Group: none → Calendar`, `Group: Calendar → none` (in `describeUpdate`).

## Placement

`placeCard(board, laneId, zoneId, relatedCardIds, group?)`:

1. `relatedTo` given → as today (nearest the related cards' centroid); it wins over the group.
2. The group has cards in this lane and column → the first free slot after the last of them on that card's row.
   **D4:** when that row has no free slot after it, the group continues on the first completely empty row, not in the
   next free slot. The ticket's "next free slot" put cards of two groups on one row as soon as they were created
   interleaved, so neither stayed together; this way a row never holds two groups.
3. The group is new there → the first slot of the first completely empty row.
4. No group → the first free slot, as today. Other cards never move.

A logged `card.create` carries its resolved x and y, so replay never re-places a card.

## Where it shows

- **MCP:** `group` on `create_card`, `update_card` and `move_card` (a move without x/y lands after its group in the
  target lane; **D2:** a move without `group` keeps the card's own group as the hint). Card outputs carry `group`.
- **Card editor:** a "Group" text input on the Details tab with a datalist of the lane's groups; saved on blur through
  `card.update`. Not drawn on card faces.
- **Filters:** `FilterState.groups?: string[] | null` (optional, so stored filters and views load unchanged); a card
  passes when its group is in the list (**D3:** `""` in the list stands for "no group"). The board's Filters popover
  gets a Group section listing the board's groups.
- **Tidy:** sort `group`: groups in order of first appearance in the default order, ungrouped last, then the default
  order; `tidy_lane { sort: "group" }` and `tidyLane(…, 'group')`.
- **Story maps:** a released story keeps its group (the release carries the whole card); placement on a story map is
  unchanged. **Brainstorm stickies** take no group (`STICKY_CREATE_KEYS` stays as it is).

## Out of scope

Groups on card faces or as lane sub-headers, insert-and-push placement, group colours, renaming a group across cards.
