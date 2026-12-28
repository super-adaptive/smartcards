# Lane widgets and the burn-down per business goal

Extends `2026-10-28-smartcards-design.md`, which stays the source of truth for board behaviour. Builds on the value
cards of the lanes (§ lanes and value cards there) and on `2026-11-02-value-card-links-design.md` (cards linked to a
value card, "N/M cards", dropped left out).

Tickets: #2 (widgets on lanes) and #3 (burn-down widget per business goal).
Roadmap: side stack W in `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`; Phase F of
`docs/superpowers/plans/2026-11-14-open-tickets.md`. Plan: `docs/superpowers/plans/2026-11-14-lane-widgets.md`.

**Revised 2026-11-15 (section 11):** the burn-down is a burn-up of a goal or of the whole lane, named `burnup` in
code, storage, REST and MCP. Sections 1 to 10 keep the names they were written with.

The owner asked for this to go ahead without the design interview. Every choice the owner would normally make is listed
in section 9, "Decisions taken without the owner". Please review that list first.

## 1. Intent

A lane is a business theme, and its value cards are its goals. The board shows the cards and the goals, but not how a
goal is going over time. A widget is a small read-out that sits on a lane and says something about it. The first one
counts the lane's cards per status. The second one, the reason for the tickets, is a burn-down for one goal: how many of
its linked cards are left, how that changed, and when the goal will likely be done at the current pace.

## 2. Goals and non-goals

**Goals**
- A widget model that a later widget can join without a new command: a lane holds an ordered list of widgets.
- Add, edit, reorder, move to another lane and remove a widget, one at a time, each one change in the log with an
  actor and one undo step, through REST, MCP and the board.
- W1: a "Cards per status" widget for the lane.
- W2: a "Burn-down" widget for one value card of the lane, worked out from the board's change log.

**Non-goals**
- Widgets placed freely in the lane's card area (they sit in the lane header column, section 3).
- Widgets on the canvas, on areas or across boards.
- Story points or other estimates per card: a card counts as one.
- Widgets on story maps.
- Data sources outside the board (issue trackers come with side stack T).

**Anti-goals**
- Anything stored for a widget beyond its configuration. The burn-down is always derived from the log.
- A widget that costs frame time at 1,000 cards, or any widget DOM at Far.

## 3. Where a widget lives

A widget belongs to a lane and is drawn in the lane's header column, under the value cards and the lane's status bar.
That column already holds the lane's goals, so a goal's burn-down sits next to the goal. The card area stays the
cards' own: no widget takes a card's place, and placement, tidy-up and the story map's slots don't change.

The board keeps the widgets in one list, `Board.widgets` (absent means none, read through `widgetsOf(board)`). Each
widget names its lane (`laneId`). A lane's widgets are the list's widgets of that lane, in list order. Keeping them on
the board, not on the lane, leaves the lane's shape alone, so nothing that builds or copies lanes has to change.

```ts
type WidgetKind = 'statusCounts' | 'burndown';
interface Widget {
  id: Id;
  laneId: Id;
  kind: WidgetKind;
  title?: string;        // a label; absent shows the kind's default ("Cards per status", the goal's title)
  valueCardId?: Id;      // burndown only, required there
  weeks?: number;        // burndown only: the velocity window, 1 to 12 weeks, absent means 4
}
```

A lane holds at most 6 widgets. A lane with widgets can't be deleted ("lane … still has 2 widgets"), as a lane with
value cards can't: `lane.create` can't bring them back on undo.

## 4. Commands

All four are board commands applied by the shared `applyCommand`, so the client's optimistic apply, the server, replay
and undo use the same code.

- `widget.add { widget: { id?, laneId, kind, title?, valueCardId?, weeks? }, index? }`: `index` is the place among the
  lane's widgets, absent means last. Inverse `widget.remove`.
- `widget.update { widgetId, patch: { title?, valueCardId?, weeks? } }`: `title: null` clears the label. The kind never
  changes. The inverse puts back only the keys this edit touched.
- `widget.move { widgetId, laneId, index }`: reorders within a lane or moves to another lane. Inverse: the old lane and
  index.
- `widget.remove { widgetId }`: inverse `widget.add` with the whole widget and its index.

Validation (`validateBoard`): ids unique, the lane exists, a known kind, a title of at most 80 characters, `weeks` an
integer from 1 to 12, `valueCardId` set exactly on a burn-down, at most 6 widgets per lane. The goal a burn-down names is
**not** required to exist: removing a value card must not be refused because of a widget, and an undo must be able to
bring a widget back after its goal went. Such a widget shows "Goal removed". New writes through MCP and the board only
offer goals that exist.

Roles: every widget command needs `write` on the board (a board editor), like value cards and columns: setting up a
lane's read-outs is meeting work. Board types: the commands are `core`. `main` allows them; the story map does not
list them, so a story map refuses them with the usual board-type message.

## 5. W1: cards per status

The lane's cards counted per status, in status order, each with its colour and name: "Not started 3 · In progress 2 ·
Done 5". Statuses with no cards are left out, and a lane with no cards reads "No cards". Linked clones are not counted:
the card lives on its own board. Worked out in the browser from the board the client already holds (a filter over the
cards, once per board change).

## 6. W2: burn-down per business goal

### 6.1 What it measures
- **Scope**: the cards linked to the goal (`card.valueCardIds`), dropped cards left out. The same count as the goal's
  "N/M cards".
- **Done**: linked cards whose status has the role `done`.
- **Remaining**: scope minus done.
- A card counts as one. Status roles are read from the board's statuses as they are now.

### 6.2 Where the numbers come from
Nothing is stored. The server walks the board's change log backwards from the board as it is now. For each logged step
it reads the step's inverse, which says what a card was before: its status (`card.setStatus`), its goal links
(`card.update` with `valueCardIds`), or that it did not exist (`card.delete` after a create, `card.depart` after an
arrival) or did (`card.restore` after a delete, the cards a move took away). Only a small map of card id to status and
links is kept, so a walk costs one pass over the log. Walking backwards means a board that started with cards before
its log did still has a correct start.

### 6.3 The series
One point per log entry that changed scope or remaining, plus a first point where the goal first had a linked card and a
last point at "now". The chart draws remaining as a step line and scope as a thin dashed step line, so scope changes
(cards linked or unlinked later) show as steps in the scope line, apart from the work done. Above 400 points the series
keeps the last point of each hour.

### 6.4 Velocity and the estimate
- The unit is a week (7 days back from now), because daily throughput at this scale is mostly zero.
- Velocity: completions per week over the last N weeks (the widget's `weeks`, default 4). A completion is a linked card
  turning done; a linked card leaving done counts minus one. When the goal is younger than N weeks, only its own weeks
  count (at least one).
- Mean velocity = completions in the window / weeks counted.
- Estimated completion = now + remaining / mean. The range runs from remaining / fastest week to remaining / slowest
  week. When the slowest week had no completions, the range has no late end ("or later").
- No estimate when nothing was completed in the window, or when nothing remains ("Done").
- Scope change in the window: cards linked (added) and unlinked or dropped (removed), shown as "+3 −1 scope".

### 6.5 Computed on the server, per request
`GET /api/boards/:id/value-cards/:valueCardId/burndown?weeks=N` (read access) and MCP `get_burndown` return the series,
the totals, the weekly completions, the velocity, the scope change and the estimate. The server holds the whole log;
the client holds only the board and the changes since it loaded, so working it out in the browser would need the log
sent to every viewer. Card history is worked out the same way (`src/shared/history.ts`). The pure function lives in
`src/shared/burndown.ts` and is tested with Vitest. The widget fetches when it mounts and again when the board's
version moves, at most once a second.

## 7. Rendering per zoom level

- **Close and Mid**: the widget in full in the lane header (title, the read-out, and for an editor a small tool row:
  move up, move down, edit, remove).
- **Far**: nothing. The Far layer draws no lane headers, so widgets cost nothing there and the 1,000-card budget is
  untouched.
- **Closed (collapsed) lanes**: no widgets; a closed lane shows one row per goal.
- The burn-down is one small SVG (two polylines and a dotted projection), no chart library.

## 8. MCP and REST

- REST: the commands go through `POST /api/boards/:id/commands` like every board command; the burn-down through the
  route in 6.5.
- MCP `set_widget`: without `widget`, adds one (`lane`, `kind`, and `value_card` for a burn-down; `title`, `weeks`,
  `index` optional); with `widget`, edits it (`title`, `value_card`, `weeks`) and moves it when `lane` or `index` is
  given, in one change. A goal is checked to exist on the board.
- MCP `remove_widget { board, widget }`.
- MCP `get_burndown { board, value_card, weeks? }` (`value_card` takes an id or an exact title).
- `get_board` shows `widgets` like any other board field.

## 9. Decisions taken without the owner

Please review these. Each is a recommendation; changing one is a small change unless said.

1. **Where a widget lives**: in the lane header column, under the goals, not freely placed in the card area. Free
   placement would compete with cards for room, placement and tidy-up. (A larger change to undo.)
2. **Storage**: `Board.widgets` with a `laneId` per widget, not `Lane.widgets`, so lanes keep their shape.
3. **Who may add widgets**: anyone who may edit the board (`write`), not only a board admin.
4. **W1 widget**: cards per status in the lane, linked clones not counted. The lane's thin status bar stays as it is.
5. **Data source**: the board's change log, walked backwards from the board as it is now; nothing stored but the
   widget's configuration.
6. **What counts as done**: status role `done`; `dropped` cards leave the scope (as in "N/M cards"); `attention` and
   `open` are remaining. Roles are read from the statuses as they are now, not as they were.
7. **A card counts as one**: no story points or estimates.
8. **Time unit**: the week. Velocity is the mean of completions over the last N weeks (N = 4 by default, 1 to 12 per
   widget); reopened cards count minus one.
9. **The estimate's range**: from the fastest week to the slowest week of the window; an empty slowest week leaves the
   late end open.
10. **Scope changes**: drawn as a separate dashed scope line, and counted as "+added −removed" for the window.
11. **Computed on the server per request**, not stored and not in the browser.
12. **Zoom**: full at Close and Mid, nothing at Far, nothing in a closed lane.
13. **A burn-down whose goal is gone** stays and says "Goal removed"; the goal is not required to exist.
14. **Limits**: at most 6 widgets per lane; a lane with widgets can't be deleted.
15. **Story maps** don't take widgets.
16. **MCP**: `set_widget`, `remove_widget`, `get_burndown`.

## 10. As built

W1 and W2 are built on one branch, as designed above.

**Where things are**
- Model and commands: `src/shared/widgets.ts` (`Widget`, `widgetsOf`, `laneWidgets`, `widgetErrors`,
  `applyWidgetCommand`), wired into `types.ts`, `commands.ts` (`lane.delete` refuses a lane with widgets),
  `validate.ts`, `permissions.ts` (`write`) and `boardTypes/registry.ts` (`core`). Tests: `src/shared/widgets.test.ts`.
- Burn-down: `src/shared/burndown.ts`, tests in `src/shared/burndown.test.ts`. REST
  `GET /api/boards/:id/value-cards/:valueCardId/burndown?weeks=N` in `src/server/app.ts`.
- MCP: `src/server/mcp/widgetSchema.ts`, `src/server/mcp/widgetTools.ts` (`set_widget`, `remove_widget`,
  `get_burndown`, a read tool). Tests: `src/server/mcp.widgets.test.ts`.
- Storage: the board doc is stored as JSON on every backend, so nothing changed there. A storage contract case and a
  `migrate-storage` case prove widgets survive a reopen and a copy.
- Client: `src/client/canvas/LaneWidgets.tsx` (+ `.css`), drawn by `LaneHeader` under the goals and the status bar;
  the lane menu's `Add widget ▸` (`menus.ts`). Tests: `LaneWidgets.test.tsx`, `menus.test.ts`.
- e2e: `e2e/widgets.spec.ts` (access project). The generated 1,000-card boards (`seedDemo` with `cards`) carry a
  cards-per-status widget on every lane and a burn-down of each lane's first goal, so `e2e/performance.spec.ts` measures
  the budget with widgets present, unchanged.

**Decisions made while building**
- The "Delete lane" link and the menu's "Remove lane" are hidden for a lane with widgets, as for a lane with goals.
- `set_widget` on an existing widget sends its edit and its move as one batch: one change, one undo step.
- A lane menu entry adds a widget at once (no form); "+ widget" opens a small form with the kind, the goal, the weeks
  and a title. Editing and reordering use the widget's own tool row (↑ ↓ ✎ ✕); there is no drag.
- The velocity window is rolling: N periods of 7 days back from now, not calendar weeks. An event on the window's
  first instant counts.
- An undone arrival (`card.depart`) is read as cards that were here without goal links. That holds because links never
  cross boards and the undo of a move or a release is refused once a card changed on its new board.
- The burn-down widget refetches when the board's version moves, at most once a second; it shows "Loading…" only on
  its first fetch.

**Known limits**
- A burn-down is computed per request by one pass over the whole board log. That is cheap at today's sizes (thousands
  of entries); a board with a very long log would want a cut-off or a cache.
- Status roles are read as they are now: a status whose role changed later changes the past of the chart too.
- A burn-down's goal is not checked over REST (only MCP and the board check it); a wrong id shows "Goal removed".
- Widgets are drawn in light colours only, as the rest of the board.

## 11. Revision 2026-11-15: a burn-up, of a goal or of the whole lane

The owner's review of the built widget: what it draws is a burn-up, not a burn-down (scope and progress over time,
with scope changes visible), and its scope should be a goal or the whole lane. The seed gave the widget nothing to show.

**What changed**
- **A burn-up.** The chart draws *done* (scope minus remaining) as the solid step line climbing towards the dashed
  *scope* line; the dotted projection runs from today's done to the scope at the estimated date. The read-out says
  "N of M done". It is a burn-up in every name too: the kind is `burnup`, the code `src/shared/burnup.ts` (`burnup()`,
  `Burnup`, `BurnupScope`), the REST routes end in `/burnup` and the MCP tool is `get_burnup`. Sections 1 to 10 above
  keep the old names as they were written.
- **The old kind still loads** (superseded the same day: `burndown` became the kind of the burn-down bars,
  `2026-11-15-burn-down-bars-design.md`, and the alias went). Boards, snapshots and logs written before the rename hold kind `burndown`. Validation
  accepts it as a legacy name (`LEGACY_KINDS` in `widgets.ts`), `widget.add` lands it as `burnup` (so replaying an old
  entry or undoing an old removal works), and `BoardStore.open` and `snapshot` rename it in memory (`upgradeWidgets`);
  the board doc is written with the new name at its next change. That is a representation upgrade, not a change, so
  nothing is logged; logged entries stay as written. The old REST routes and `get_burndown` are gone (nothing outside
  this repository called them).
- **Scope: a goal or the whole lane.** `valueCardId` is optional on a burn-up: absent, the widget follows **every card
  of its lane** (`card.laneId`), dropped ones left out, linked clones not counted (they are not the lane's cards). It
  follows the widget's lane, so moving the widget moves its scope. `widget.update { patch: { valueCardId: null } }`
  turns a goal's burn-up into the lane's, with a goal it turns back. The form's "Of" picker offers "Whole lane" first,
  then the lane's goals; the lane menu's `Add widget ▸` offers "Burn-up · whole lane" and one per goal. A lane burn-up
  is titled `Burn-up · <lane title>`. With no goals on the lane, a burn-up can still be added.
- **The walk tracks lanes.** Each card's state in the backwards walk now carries its lane: `card.move` says the lane
  before through its inverse, and cards created, restored, arrived or moved in whole carry theirs. An undone arrival
  (`card.depart`) now restores the cards as they arrived (read from the latest `card.arrive` of those cards before it,
  found in one forward pass), so a lane's scope counts them between the arrival and its undo. `burnup(board, changes,
  scope, opts)` takes `{ valueCardId }` or `{ laneId }`; its result has `valueCardId: null` for a lane, `laneId` and
  `title` the lane's.
- **REST and MCP.** `GET /api/boards/:id/value-cards/:valueCardId/burnup?weeks=N` and
  `GET /api/boards/:id/lanes/:laneId/burnup?weeks=N`. MCP `get_burnup` takes `lane` or `value_card` (exactly one); `set_widget` adds a lane burn-up without `value_card` and clears a goal
  with `value_card: null`.
- **The seed.** The Meridian Freight seed (`bun run seed --org`, and `bun run dev` on an empty store) puts a burn-up on
  every board: goal burn-ups for onboarding (Customer Experience), partners integrated (Partner Ecosystem), domains on
  the platform (Data Platform, 6-week window) and NIS2 controls (Finance & Risk), and lane burn-ups for the carrier
  marketplace (Partner Ecosystem) and routing (Network & Fleet). Twelve cards were added and ten existing goal cards
  now reach done, so each burn-up has several completions spread over the weeks, work left and an estimate. The
  board cap of 16 cards holds; the room's total cap in the seed test went from 80 to 90.
- **The seed ends when it runs.** Velocity counts back from the real now, so a history that ended on the fixed
  `SEED_NOW` (2 Nov 2026) left the window empty within weeks. `seedOrg(factory, end?)` takes an end; the dev seed and
  `bun run seed --org` pass the start of the current hour (`seedEndNow`), the tests keep `SEED_NOW`. Events the
  seed puts later on the end's day than the end are clamped to it, as before.

**Decisions taken without the owner** (please review)
1. "Whole lane" means every card in the lane, not the cards linked to any of its goals: a lane is a theme, and work
   in it that is not linked to a goal is still its work.
2. Renamed throughout on the owner's word (2026-11-15), with the old kind still read; no migration writes old
   boards, they take the new name at their next change.
3. A new burn-up defaults to the whole lane in the "+ widget" form.
4. The dev seed's history moves with the date it runs (deterministic per hour); tests stay on `SEED_NOW`.
