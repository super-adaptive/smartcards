# Smartcards — Design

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
   *Built:* storage behind the same API (files, SQLite, Postgres, Supabase) and access (login, roles, tokens). *Not
   built:* a verified real Entra sign-in, and the hosted deployment.
3. **Stage 3 — real-time collaborative.** Many simultaneous editors, live presence. Design:
   `2026-11-01-stage-3-collaboration-design.md`. *Built:* a live socket per board with smooth pointers, presence, shared
   typing in the card modal (merged and saved on the server, recovered after drops and restarts), simulated users and a
   20-user performance proof. *Not built:* the hosted deployment (no host chosen) and a verified real Entra sign-in.

The later stages turn one board into a **canvas of boards** for a whole organisation (vision: §14; tickets in the
[GitHub project](https://github.com/super-adaptive/smartcards/issues)). Planned, not built:

4. **Stage 4 — canvas of boards.** *PR 1 built: canvases on the server. PR 2 built: several boards on one canvas. PR 3 built: areas. PR 4 built: user groups and clusters. PR 5 built: roles. PR 6 built: views.* Canvases as the top-level container (#5), several boards on one canvas in frames (#6),
   areas (#11), clusters and user groups (#12), roles: SUPERADMIN, cluster ADMIN/EDITOR, canvas VIEWER (#13), views as saved viewports (#14).
5. **Stage 5 — connected boards.** *PR 7 built: board types. PR 8 built: cross-board links. PR 9 built: linked clones. PR 10 built: the story map. Brainstorm board built.* Board types (#15), linked clones (#16), the story map (#7), cross-board relations with
   approval (#17). Chain highlighting with modifiers (#18) and blocked chains (#19) work on one board first, so they can be
   built at any time, and extend across boards once #17 exists.
6. **Stage 6 — aggregation.** *PR 11 built: aggregation.* Zoom-level roll-ups along the organisation structure (#20).
7. **Stage 7 — issue trackers.** Import/export (#21), one-way sync (#22), bidirectional sync (#23).

Lane widgets (#2) and a burn-down per business goal (#3) are not tied to a stage. Implementation order, as a stack of
pull requests: `../plans/2026-11-05-canvas-of-boards-roadmap.md`.

Stages 2 and 3 are not specified in detail here; stage 1 must not make choices that block them (stable ids, an explicit
change log, server-authoritative writes). Stage 2 storage and access: `2026-10-31-stage-2-backends-and-access-design.md`.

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
- **Card types** (configurable): name + icon. Default set provided. Richer **code types** (own fields, look, behaviour), written by developers and loaded at runtime: `2026-11-02-custom-card-types-design.md`.
- **Card field schema** (configurable): extra fields shown on the card back (e.g. text, link, date, number, person).
- **Relation types** (configurable, with defaults): at least `blocks`, `needs`, `relates-to`; each with a line style
  and colour. Relations are directed.
- **Columns** (stored as zones; optional, default one implicit column): vertical regions spanning all lanes for any
  grouping — team, domain, phase, "Must do" / "Nice-to-have". Columns are not statuses. Column membership is **stored
  on the card** (not derived from x position); dragging a card into another column updates it. Agents may set the
  column; if omitted, the card goes in the first column. Each column has a name, an optional description, icon or
  uploaded logo, and tint; it is resized and edited on the board, and its cards move with it. Details:
  `2026-11-02-board-columns-design.md`.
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
  A closed lane collapses to a compact header with one line per value card (title, who achieved it, Undo achieved);
  achieved value cards are tinted green.
- A closed lane can be **unfolded** to look at it again: a click on its title (marked ▸ folded / ▾ unfolded, a
  disclosure button with `aria-expanded`; Enter or Space too; the chevron is not faded with the lane) unfolds or folds
  it at once. A double-click undoes its first click's toggle, so it never folds. For 600 ms after a pointer fold, the second click of a double-click is swallowed anywhere but on the title, so it never presses a control that moved under the pointer. Unfolded, it is laid out at its full
  height with its cards (usable) and full value cards with Undo achieved; there is no "+ value card". A double-click
  or F2 on a closed lane's title renames it (`aria-keyshortcuts` and a description say so); open lanes keep single-click renaming. Fold state is per-viewer view
  state like zoom and filters: no command, no change-log entry, kept per board in localStorage. The lane stays closed:
  check-in still skips it. A lane closes folded: an unfold belongs to the closing it was made in (the time its last
  value card was achieved), so reopening and closing again starts folded, and entries for reopened or deleted lanes
  are dropped. Card positions, drop targets, far zoom, fitting and culling all use one set of collapsed lanes:
  closed, minus the ones still in their closing celebration, minus the ones this viewer unfolded.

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
- **Relations:** drag from a card handle to another card, choose type. The relation runs from where the drag started
  to where it ended, whichever dot it started on, and its line joins the sides of the cards that face each other.
  Show/hide each relation type independently.
  **Lines on demand (2026-11-14):** at Mid and Close a relation or cross-board link line is drawn only when someone
  looks at it: one of its cards is hovered or selected (or is the check-in walk's card), both its cards are in the
  highlighted chain, or the line itself is selected. Drawing every line cluttered the board. Far keeps its own light
  strokes. The rule is `lineShown` in `src/client/canvas/lineReveal.ts`; hover sits in a small store outside React
  state, so moving the pointer over cards re-renders only the lines that appear or go.
  At Close, either end of a relation can be dragged, from where its line meets the card: onto another card it reattaches
  there (same id and type, one undo step), onto empty board it detaches, which removes the relation since a relation
  always has both ends (⌘Z restores it). A drop on its own card or other end, on a panel or outside the board changes
  nothing.
  **Focus mode:** selecting a card highlights its upstream/downstream chain and dims the rest. Planned: a modifier
  picks upstream, downstream or the full chain (#18), and a chain with a block is marked blocked downstream of it (#19).

### Fast status changes (meeting-critical)
- **⌥-click** a card: toggle between its current status and Done. ⌥-click on a Done card restores its previous status.
- **⌃-click** a card: open a small status pop-up at the pointer; a single key press (the status's shortcut, shown in the
  pop-up) sets that status and closes it. Esc / click elsewhere cancels.
- **⌘Z / ⇧⌘Z** undo/redo for all edits.

### Shortcut legend
A help panel for people not yet used to the board. A **?** button (bottom left, above React Flow's zoom controls, on screen whenever the canvas is, even with no focused board), or the **?** key, toggles it; Esc
(which closes the legend before anything else), **?** again, the button or its ✕ close it. It is a floating,
non-modal panel (no backdrop, no focus trap, and opening it does not move the focus; it is a labelled region the button points to with `aria-controls`): panning, zooming, clicks and meeting gestures keep working while it is
open, in line with "meeting interactions never need a dialog". **?** typed in a field, inside the card modal or the settings dialog, or while the status pop-up, a picker or the
check-in summary is open, types normally or does nothing, and the legend hides (it is not closed) while either is open. It lists every key and
gesture in groups (during a meeting, cards, getting around, check-in walk, board); ⌘ reads Ctrl off macOS where
Ctrl works (⌘Z, ⌘,); ⌥ and ⌃ read Alt and Ctrl, and ⌘-click / ⌘-scroll read Meta (the Windows or Super key, in a tooltip). For viewers the keys that change the board show greyed out with "(editors only)", and Board settings with "(admins only)" for anyone who cannot manage the board. The text lives in
one list, `src/client/help/shortcuts.ts`, and a test fails when `useShortcuts` or the zoom keys gain a key the list
lacks. Keys added by custom card types are not listed. Nothing is rendered while it is closed except the button.

### Quick card creation
- Driver presses a shortcut key (default **N**): a new card appears at the mouse pointer, in the lane under the pointer,
  with its title in edit mode. Esc on an empty title discards it.

### Filters & views
- Stackable filters: status, type, priority, owner, lane, zone, provenance, relation type, "changed since baseline".
- Filtered cards are either **hidden** or **dimmed** (user toggle), so the layout can stay recognisable.
- **Saved views** (named filter + zoom/framing combos), e.g. "Weekly stakeholder", "Blockers only". Planned: views
  become saved viewports on the canvas, shared per scope or personal (§14, #14).
- Priority, owner and zone filters include an explicit "None" / "Nobody" / "No zone" option, so hiding one value never
  hides cards that have no value.
- Stage 1 limitation: board configuration and saved views are edited as whole lists (last write wins); undoing a
  settings or view change restores the whole previous list.

### Board settings
- The board's vocabulary (statuses, types, fields, relation types, zones, people and agents) is edited in a **Board
  settings dialog**, opened with the toolbar's Settings button or **⌘,** (Ctrl+, off macOS; never while typing in a
  field). It looks like the card modal: a section list on the left (a vertical tablist, arrow keys move), the active
  section on the right with its title and a row list (colour swatch or icon, name, the section's fields, a role chip
  for statuses, row actions to move up / down / remove). The dialog keeps one size; only the list scrolls.
- Each section saves on its own (Save / Revert), as one whole-list `config.update`. All sections stay mounted, so an
  unsaved edit survives switching sections; a dot in the section list marks sections with unsaved edits.
- Esc, ✕ or a backdrop click close it. With unsaved edits an inline bar asks first ("Unsaved changes in … — Discard /
  Keep editing"), never a browser confirm. Focus is trapped inside and returns to the Settings button; board shortcuts
  (N, F, zoom keys, ⌘Z) are inert while it is open.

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
   Status changes and goals count by their net change over the meeting: a goal achieved and undone again is left
   out, and a goal achieved before the meeting and undone during it is listed under "Goals no longer achieved".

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

Planned in three levels, each building on the previous (stage 7): **import/export**, idempotent: a card keeps its external
key, so running it again updates instead of duplicating (#21); **one-way sync**, continuous, tracker → board or board →
tracker, with the synced fields read-only on the receiving side (#22); **bidirectional sync**, with a per-field conflict
rule (#23). Providers: Jira, GitHub, Linear and others behind one adapter interface. Sync runs through the API as an agent
actor, so every change lands in the change log.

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
- A data directory is locked to one process: a pid lock file is written at start, a stale lock is taken over, and a
  second process is refused with the holder's pid.
- The offline seed (demo board) writes through `BoardStore`, not the HTTP API; every change is still logged with an
  actor.
- Stages 2–3: storage moves to Postgres behind the same API. Stage 2's storage backends and access are built as specified
  in `2026-10-31-stage-2-backends-and-access-design.md`. Stage 3 is built (`2026-11-01-stage-3-collaboration-design.md`),
  with live collaboration on one long-running server process, not on the storage backend; deployment is not done yet.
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
- Vision (§14), proposed on 2026-11-05 and not yet confirmed: existing roles migrate as admin → SUPERADMIN, editor →
  EDITOR of a default cluster owning the existing boards, viewer → VIEWER of the default canvas; SUPERADMIN manages areas;
  a cluster ADMIN approves incoming links and defines shared views for the cluster; a status or relation type can be flagged "blocking", and each
  relation type declares which end depends on the other; chain modifiers are click = full chain, ⇧-click = upstream,
  ⇧⌘-click = downstream; cross-board relations use a canvas-level set of relation types; a roll-up shows per child board
  its open goals, status roll-up and blocked/attention counts; GitHub is the first tracker adapter; bidirectional sync
  resolves conflicts per field, last write wins, with the overwritten value kept in the change log.

## 13. Left to the builder

- Exact visual styling, icons, animation implementation.
- Zoom threshold values and preset levels.
- Tidy-up / graph layout algorithms.
- JSON file format details, API shape, MCP tool names (following DepGraph conventions where sensible).
- Undo/redo implementation.

## 14. Vision: the canvas of boards (stages 4–7, planned)

From the product owner's notes of 2026-11-05, with their answers to the open questions. Each item has a ticket; detailed
designs are written per stage, before it is built.

**Containers.** From large to small:
- **Canvas**: the highest-level container, one infinite canvas (zoom, pan, scroll). An organisation can create several;
  everything below belongs to exactly one canvas, and for now nothing is shared or linked across canvases (#5).
- **Area** (region, section): a physical container on the canvas with a title, description and look, holding one or more
  boards (#11). Areas decide *where* boards are.
- **Board**: as today, now placed on the canvas in a frame (#6). Many user groups share a canvas, each with several boards,
  which is what makes cross-department collaboration and linking possible.
- **Cluster**: the boards owned by one user group or team (#12). Clusters decide *who owns* boards, never where they are:
  a cluster's boards may sit in different areas. User groups nest (team → department → organisation).

**Access.** Four roles (#13). **SUPERADMIN** is global and manages canvases, areas, user groups, accounts and global
settings. **ADMIN** and **EDITOR** are granted per cluster, through membership of its user group, and apply to every board
of that cluster; an ADMIN also runs the cluster's boards (settings, placement, membership, shared views, link approvals).
**VIEWER** is the canvas-wide baseline: everyone with access to a canvas can view every board on it. There are no per-board
overrides. The server enforces the effective role on REST, MCP and the live socket.

**Views.** Named, saved viewport configurations for navigating: a location and zoom level, optionally with a filter, to
jump to in one step (#14). Shared views are defined by an admin for a scope (canvas, area, cluster, board) and available to
everyone in it; personal views are available to their owner only.

**Board types.** Each board has a type with its own behaviour and business logic (#15): its layout, rules, and how its
cards relate to cards on boards of other types. Today's board is the `main` type; the story map (#7) is the first other and the brainstorm board (an idea-gathering session with agent-proposed themes, sent on to a main board or story map, then archived) the second.

**Linked clones.** One card shown in two places, on boards of different types: a card on the backlog-preparation or story
board and its linked clone on the implementation board are the same card, so their state is always the same (#16). One
board owns the card; the other holds a placement referencing it.

**Relations across boards.** A person who is EDITOR or ADMIN of both boards' clusters
links cards freely. Towards other boards being VIEWER is enough, and the target board's setting decides whether the
relation is active at once or a request an EDITOR or ADMIN of its cluster approves (#17).

**Chains.** Clicking or selecting a card highlights it and its chain of linked cards; a modifier picks upstream,
downstream or the full chain (#18). When a chain holds a blocked card or a blocking relation, the chain is marked blocked
from the blocked item downstream to every impacted item (#19). Both work on one board first and follow cross-board
relations once those exist.

**Aggregation by zoom.** The zoom level decides the aggregation level: zoomed out far enough, a team's boards collapse
into a generated department roll-up, and departments into an organisation roll-up (#20). The levels follow the user-group
tree, so each audience gets the view that fits it. Roll-ups are generated and read-only, never edited directly, and live;
clicking an item jumps to its source board.

**Issue trackers.** Three levels: import/export, one-way sync, bidirectional sync (§10; #21, #22, #23).

**Constraints that carry over.** The server stays the only writer and every change lands in a change log with an actor;
each board keeps its own write queue, version and change log (a canvas composes boards, it is not one big board); the
1,000-card performance budget holds per board with several boards in view; meeting gestures (⌥-click, ⌃-click, N, ⌘Z)
never change meaning.
