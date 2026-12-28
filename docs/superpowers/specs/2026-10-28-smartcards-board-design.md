# Smartcards Board — Design

Date: 2026-10-28 · Status: draft for approval

## 1. Intent

A visual-management board (information radiator) for a way of working where most execution is done by agents and work
items are high-level and abstract. It must let one facilitator walk a large group of stakeholders (15–20 people:
engineering managers acting as tech leads, sometimes senior engineers, 3–4 product managers, 6–8 product owners)
through the status of all open work in a daily or weekly check-in, in one glance and quickly.

It is a Miro/Mural-like **infinite canvas of physical-style cards**. Status is shown by **colour and badge, never by
columns**. Cards sit on **horizontal swimlanes**, each opened by one or more **value cards** stating the business value
the lane must achieve. Cards can be **flipped** to show details, and can be connected by **typed relations**
(dependencies) like the user's existing tool DepGraph.

Inspiration: a crisis board built ad hoc in a whiteboard tool (green cards with ✓ / ✕ / ⧗ / ? badges, value cards on
the left of each lane, a "Must Do" vs "Nice-to-Have" split). It worked well because the state of everything was visible
from across the room. That glanceability is the thing to preserve; the ad hoc layout is not to be copied literally.

## 2. Goals

- One-glance status of all high-level work, readable on a meeting-room screen.
- A check-in mode that moves a large group through open items fast.
- Agents are first-class writers: they create and update cards and relations through an API/MCP; humans see it live.
- Flexible per board: statuses, types and card fields are configurable.

## 3. Non-goals (for now)

- Column-based Kanban flow.
- Voting, per-item timers, separate meeting-notes documents (the board is the record).
- Freehand drawing / general whiteboarding.
- Time tracking, estimation, sprints.

## 4. Anti-goals (would be failure even if it works)

- Needing to open dialogs or flip cards to change status during a meeting.
- A board that is unreadable when zoomed out to show everything.
- Agents changing the board in ways people cannot see or attribute.

## 5. Rollout stages

Design the data model and API so each stage builds on the previous, not a rewrite.

1. **Stage 1 — local, presenter-driven (build this first).** One driver (a person) plus agents edit; others watch a
   shared screen. Runs locally, like DepGraph.
2. **Stage 2 — hosted, read-mostly.** A URL stakeholders open to browse and filter themselves; few editors.
3. **Stage 3 — real-time collaborative.** Many simultaneous editors, live presence.

Stages 2 and 3 are not specified in detail here; stage 1 must not make choices that block them (stable ids, an explicit
change log, server-authoritative writes).

**Scale:** a board holds up to ~1,000 cards. Rendering must stay fluid at that size: cull off-screen cards and edges,
and use a lightweight rendering for the far zoom level (e.g. a single canvas layer of colour tiles rather than one DOM
node per card).

## 6. Domain model

### Board
- Title, description.
- **Status set** (configurable, ordered): each status has name, colour, badge glyph, shortcut key (1–9 by default, or an
  assigned letter), and a **role**: `open`, `attention` (needs help — sorted first in check-in), `done`, or `dropped`
  (terminal but not achieved, e.g. "Won't do"). Exactly one status is the board's Done status (the ⌥-click target);
  any `done`/`dropped` status counts as closed for dimming, roll-ups and "ready to close?". A sensible default set:
  Not started (open), In progress (open), Blocked (attention), Needs decision (attention), Done (done).
- **People roster**: people known to the board, with stable ids, name and initials (mappable to real accounts in
  stage 2). Agents are registered too, with stable ids. Owners, requesters, "achieved by" and change-log actors
  reference these ids. Agents may own cards.
  A person not yet on the roster may add only themselves (appending to the current list); everything else
  requires a known person or agent.
- **Card types** (configurable): name + icon. Default set provided.
- **Card field schema** (configurable): extra fields shown on the card back (e.g. text, link, date, number, person).
- **Relation types** (configurable, with defaults): at least `blocks`, `needs`, `relates-to`; each with a line style
  and colour. Relations are directed.
- **Zones** (optional): vertical scope regions spanning all lanes, e.g. "Must do" / "Nice-to-have". Zones are not
  statuses. Zone membership is **stored on the card** (not derived from x position); dragging a card into another zone
  updates it. Agents may set the zone; if omitted, the card goes in the first zone.
- **Lanes**: ordered top to bottom. **Lane order is business-value priority** (top = most important). Reorder by
  dragging.

### Lane
- Title, order.
- One or more **value cards** in the lane header. A value card has a goal statement and optionally a measurable target
  (current value, target value, unit) shown with a progress bar. More value-card kinds may come later; keep it
  extensible.
- **Achieved is per value card**: each value card is marked achieved explicitly by a person (usually product),
  recording who and when. Never set automatically, except through linked cards: see `2026-11-02-value-card-links-design.md`. Achieving a value card gets its own (small/medium) celebration.
- **The lane closes when its last value card is achieved**; that triggers the big "business goal achieved" animation.
  When all cards in a lane are closed but not all value cards are achieved, show a "ready to close?" hint.
- Status roll-up bar in the header (share of cards per status).
- A closed lane is visually collapsed/faded and skipped by check-in mode. Un-achieving a value card reopens the lane.

### Card (work item)
- Front: title, type icon, owner, status (card colour + badge), priority marker (only when set), provenance marker.
- Back: description, fields from the board schema, provenance chain, relations list, notes, check-in log entries,
  optional external link (e.g. agent run/session URL).
- **Priority**: none, or P1–P4.
- **Position**: free x/y inside its lane (and optionally a zone). Position is the one thing that is primarily human.
- **Notes**: small sticky-note annotations attached to a card (like "waiting for infra lead" in the crisis board).
- **Previous status** remembered, so ⌥-click can toggle back out of Done.

### Provenance (who created / changed what)
Every card records how it was created, one of:
- **person** — created by a human (name/initials).
- **agent on request** — created by agent X on behalf of person Y.
- **agent self-initiated** — created by agent X on its own initiative.

The API requires agents to declare which of the two agent kinds applies (and the requesting person when on request).
Every change (status, fields, relations, lane, notes) is recorded in a change log with actor and kind, so "what changed"
and attribution work everywhere. Provenance is filterable (e.g. "self-initiated agent cards since last check-in").

### Check-in snapshot
A snapshot of the full board state saved **at the end** of a check-in. The latest snapshot is the default baseline for
"changed since last check-in".

## 7. Canvas & interaction

- Infinite canvas: continuous ("stepless") pan and zoom via mouse wheel, trackpad, pinch; minimap.
- **Semantic zoom:** zoom is continuous, but cards switch between three discrete representations at thresholds
  (as in the mockup at `.superpowers/brainstorm/*/content/cards-and-lanes.html`):
  1. **Far** — colour tile only (status colour). Whole board fits; red stands out.
  2. **Mid** — tinted card with title + status dot. Default for check-ins on a big screen.
  3. **Close** — full card front (type, priority, title, owner, badge, provenance).
- **Zoom presets:**
  - Zoom-level presets (Far / Mid / Close): change zoom only, **keep the current centre**.
  - Framing presets (**Fit board**, **Fit lane** — lane under view centre or selected lane): zoom and pan to fit.
- **Flip** a card: click (or F with card selected) to show the back; flip animation.
- **Lane geometry is resizable by hand.** Lane height: drag the lane's bottom edge (per lane). Lane width: drag the
  right edge of any lane — **all lanes share one width**, so zones stay aligned across lanes. The value column (lane
  header with the value cards) is also horizontally resizable, one width for the whole board. Minimum sizes never
  cut off a card or a zone.
- **Dropping a card uses a 50% rule.** The card belongs to the lane that holds at least half of it (its centre). If
  less than half sticks out of that lane, the lane grows to fit it: at the bottom (taller), at the right (the shared
  width grows) or at the top (the lane grows upward and its other cards shift down with it, so their relative
  positions stay). A card can never sit in the value column. One drop is one undo step.
- **Drag** cards freely within and between lanes; **Tidy up** button auto-arranges a lane (grid by priority/status),
  plus an optional dependency-graph layout on demand.
- **Relations:** drag from a card handle to another card, choose type. Show/hide each relation type independently.
  **Focus mode:** selecting a card highlights its upstream/downstream chain and dims the rest.

### Fast status changes (meeting-critical)
- **⌥-click** a card: toggle between its current status and Done. ⌥-click on a Done card restores its previous status.
- **⌃-click** a card: open a small status pop-up at the pointer; a single key press (the status's shortcut, shown in the
  pop-up) sets that status and closes it. Esc / click elsewhere cancels.
- **⌘Z / ⇧⌘Z** undo/redo for all edits.

### Quick card creation
- Driver presses a shortcut key (default **N**): a new card appears at the mouse pointer, in the lane under the pointer,
  with its title in edit mode. Esc on an empty title discards it.

### Filters & views
- Stackable filters: status, type, priority, owner, lane, zone, provenance, relation type, "changed since baseline".
- Filtered cards are either **hidden** or **dimmed** (user toggle), so the layout can stay recognisable.
- **Saved views** (named filter + zoom/framing combos), e.g. "Weekly stakeholder", "Blockers only".
- Priority, owner and zone filters include an explicit "None" / "Nobody" / "No zone" option, so hiding one value never
  hides cards that have no value.
- Stage 1 limitation: board configuration and saved views are edited as whole lists (last write wins); undoing a
  settings or view change restores the whole previous list.

### Animations
- **Card marked Done:** short (~0.5 s), subtle — stamp/pop as it turns Done colour, badge lands, small particle burst.
  Must not get tiresome when marking several in a row.
- **Business goal achieved:** bigger (~2–3 s) — value card glows, confetti across the lane, lane collapses to closed,
  brief banner with the goal and who marked it.
- Changes arriving from agents in the background get at most the small animation, never the big one.
- Setting to disable animations; respect OS "reduce motion".

## 8. Check-in mode (core feature)

Flow, driven by one facilitator:

1. **Start check-in.** Baseline = end snapshot of the previous check-in (or a time window: last 24 h / 7 days,
   selectable). Cards changed since the baseline show a "changed" marker (blue dot in the mockup).
2. **Walk lanes top to bottom** (business-value order). **Closed (achieved) lanes are skipped.**
3. Per open lane: frame the lane, dim Done cards, step through open cards. Order within a lane: Blocked first, then
   Needs decision, then by priority P1→P4, then no priority. Next/previous with arrow keys or space; the current card is
   highlighted and can be flipped. The purpose per card: does anyone need help, is it blocked?
4. During the walk the driver updates statuses (⌥/⌃-click), adds cards (N), marks lanes achieved.
   Changes by agents during the walk apply live: the current lane's order updates, but the card currently in focus
   never jumps away; newly arrived cards are flagged as new.
   A check-in is a session: every change-log entry made while it runs is tagged with that session.
5. **End check-in:** saves the snapshot (the new baseline) and shows a short summary of what changed during the meeting
   (status changes, new cards, goals achieved, still-blocked items), split into changes by people and by agents.

## 9. Agent integration

- Agents read and write via **REST API and an MCP server** (same pattern as DepGraph): create cards, update status and
  fields, add/remove relations, add notes, move cards between lanes, read the board and recent changes.
- Agent-created cards appear **immediately as real cards** (no proposal/approval state), clearly marked with provenance.
- Agents specify the lane, not the position; the server places the card in the first free spot in that lane, near
  related cards if relations are given. Humans may move it afterwards.
- The canvas redraws live when the board changes (push over WebSocket/SSE).

## 10. External trackers (optional)

A Jira/Linear connection is **optional per board**. When enabled, the board configures which issue types are mirrored as
cards and the sync direction/level (into the board, out of the board, or both). The board remains the source of truth for
native cards. Not required for stage 1.

## 11. Technical decisions (builder's call, accepted by the user)

- TypeScript throughout.
- Frontend: React + Vite; canvas built on **React Flow (`@xyflow/react`, MIT, free version)** with custom card nodes
  that pick their representation from the current zoom, custom edges per relation type, and lanes/zones as background
  layers.
- Stage 1 backend: small Node server (DepGraph-style): REST API + MCP server; live updates pushed to the browser.
  **The server is the only writer** (unlike DepGraph, hand edits of board files are not supported): every change goes
  through the API so it lands in the change log with an actor. Model as an append-only change log plus materialised
  board state, written validated and atomically; the files are readable and may be committed to a repo. Snapshots are
  stored next to the board. This maps directly onto Postgres tables in stage 2.
- Stages 2–3: storage moves to Supabase/Postgres (realtime for stage 3) behind the same API.
- Testing: Vitest (unit), Playwright (e2e).

## 12. Calls made by the designer (not explicitly decided by the user — check these)

- Default status set and colours (Not started grey, In progress amber, Blocked red, Needs decision purple, Done green).
- Crossfade + hysteresis when cards change representation at zoom thresholds; thresholds may adapt to screen size.
- New-card shortcut is **N**; Esc on empty title discards.
- ⌥-click on a Done card with no recorded previous status goes to the board's first status.
- Lanes with all cards Done but not marked achieved show a "ready to close?" hint.
- Check-in ordering within a lane (Blocked, Needs decision, P1→P4, none).
- End-of-check-in summary.
- Agent-created cards: agent declares lane, server picks position.
- Provenance markers on the card front: round avatar = person; square avatar + "on behalf of" = agent on request;
  square avatar + ✦ = agent self-initiated.
- Jira/Linear sync is out of scope for stage 1.
- Status **roles** (open / attention / done / dropped) so configurable statuses still drive check-in order, dimming and
  roll-ups.
- A per-board **people & agents roster** with stable ids; agents may own cards.
- Zone membership stored on the card; agents may set it, default first zone.
- Agent changes during a check-in apply live without yanking the focused card; check-in tags its change-log entries.

## 13. Left to the builder

- Exact visual styling, icons, animation implementation.
- Zoom threshold values and preset levels.
- Tidy-up / graph layout algorithms.
- JSON file format details, API shape, MCP tool names (following DepGraph conventions where sensible).
- Undo/redo implementation.
