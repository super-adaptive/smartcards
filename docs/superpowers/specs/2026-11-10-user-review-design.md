# User review of the canvas of boards: design

Date: 2026-11-10 · Source: the owner's review · Status: draft for approval

The owner ran an all-in-one review of the canvas-of-boards delivery (stages 4–6, PRs 1–11). This design turns its
findings, and the follow-up interview, into decided behaviour. Items marked **(owner)** were decided by the owner;
items marked **(call)** were settled by the designer and can be overruled while reading.

## 1. Intent

Smartcards is an **Obeya room** (owner): one literal canvas where everyone in the organisation puts their boards, so
that status, dependencies and progress across teams and departments are visible at a glance. That canvas is what sets
it apart from Miro (boards per team) and Jira (links across projects, but no shared room). Value lanes instead of
to-do/doing/done exist to avoid the single-team trap; the team level is deliberately not central.

The review found that the room works, but is hard to *find your way around* (no overview, global toolbar, no context
menus), hard to *read* (link meaning, cramped clone marks, an empty zoomed-out view), and built on an access model that
doesn't fit the room (sign-in can be off; groups own boards). The goal: a room a newcomer can operate and read without
being told how, open by default, with every change recorded.

### Goals
1. A real overview at `/`: canvases, and for the organisation admin, users. Boards are created on a canvas.
2. Board actions sit on the focused board (a decorator), and every object has a right-click menu.
3. Cards move freely within and between boards; a linked clone is a conscious choice.
4. Links read as sentences, with a visible name on the line and arrows that agree with the sentence.
5. Sign-in is always on, with stored users and passwords. Boards belong to people; everyone may edit unless a board is
   restricted; every change is recorded and auditable.
6. Zoomed fully out, every board is a summary card with figures.
7. Selecting a card highlights its whole chain, clones included, and shows the root block and what it impacts.

### Non-goals
- Multi-tenant SaaS in this delivery. The model names the organisation so it can be added later without reshaping
  roles (owner: "ultimately SaaS and self-hosted"); this delivery runs one organisation per install (call).
- A canvas of canvases (owner: deferred).
- Charts on the board tile (burn-down, progress, created vs resolved). A slot is reserved; charts come later.
- Groups or teams of any kind (see 2.4). An in-app audit browser beyond a card's history.
- E-mail flows (invitations, password-reset mails), self-registration, password policies beyond a minimum length.
- Changing how blocking is computed: `blocks` keeps "the `to` end waits", `needs` keeps "the `from` end waits"
  (`waitingOn` in `src/shared/rollup.ts`). Only presentation changes; stored links are untouched.
- A real Microsoft Entra sign-in (still unverified, unchanged).

### Anti-goals (a failure even if it works)
- A modal dialog in a meeting gesture. Pop-ups are small, keyboard-driven menus like today's status pop-up.
- Anything on the front of a card shown mirrored on its back.
- A frame-budget regression: p95 < 50 ms at 1,000 cards and in the crowd test still holds; never raise the number.
- Anyone gaining or losing rights on an existing board through the migration.
- A change that isn't in a log with its actor.

## 2. Findings and decisions

### 2.1 Navigation: overview, board creation, decorator, context menus

**Overview at `/` (owner).** Replaces today's `CanvasPicker` page.
- Lists canvases as cards (name, number of boards, last change). Clicking one opens it (`?canvas=`).
- Creating a canvas follows the organisation policy (2.4); its creator becomes canvas admin.
- The organisation admin has a **Users** tab here (2.4).
- No board creation on the overview (owner).
- Every canvas view has a way back: a breadcrumb `Overview › <canvas> › <focused board>` at the left of the global
  toolbar replaces the `CanvasSwitcher` select (call).

**Board creation on the canvas (owner).** Anyone allowed by policy (default: every member) creates a board on the
current canvas: "+ Board" in the global toolbar and "New board here" in the canvas context menu (placed at the pointer,
free-space rule as today). The form asks only for a name; the creator becomes board admin. The board type stays `main`;
story maps keep their own entry.

**Board decorator (owner).** Board-specific actions leave the global toolbar and attach to the focused board's frame,
as a compact bar just above the frame (call; UR4 moved it off the title bar): + Lane, + Column, Story map, Filters (board filter), Settings (including
Access, 2.4), Requests, Check-in, and the board-scoped views. The global toolbar keeps the canvas-wide items:
breadcrumb, + Board, + Area, Views (canvas scope), Animations, presence, account. The decorator is rendered for the
focused board only, in screen space so it stays readable at Mid; at Far it is hidden and the board's context menu is
the way in (call). Actions a role can't do stay hidden (and `boardAllows` for board types). As built (UR4 N9), it sits
just above the frame, left-aligned with it and kept inside the pane, and stays docked under the canvas toolbar while its
frame is on the pane, instead of hiding when the frame's top is off-screen.

**Context menus (owner).** Right-click opens a small menu (keyboard navigable, Esc closes, actions the role can't do
are hidden):

| Target | Actions |
|---|---|
| Canvas background | New board here, New area here, Fit canvas, Save view… |
| Board frame / title | Rename, + Lane, + Column, Settings, Access…, Start check-in, Fit board, Remove from canvas |
| Area | Rename/edit, Fit area, Remove |
| Lane header | Rename, New card here, Remove lane |
| Card | Open, History, Set status ▸, Toggle done, Highlight chain, Move to board ▸, Clone to board ▸, Delete |
| Clone | Go to source, Move clone, Remove clone |
| Link line | Change type ▸, Reverse direction, Remove (pending: Approve/Reject when allowed) |

On macOS a ⌃-click also fires `contextmenu`. The meeting gesture wins: ⌃-click (ctrlKey, primary button) on a card or
link keeps opening the status/type pop-up; only a secondary-button click opens the context menu.

### 2.2 Moving cards and linked clones

**Free movement (owner).** A card can be dragged anywhere: within its board as today, and onto another board.
- **Plain drop on another board** shows a small pop-up at the drop point: `Move here (M)`, `Clone here (C)`, `Cancel
  (Esc)`. No dialog.
- **⌥-drag** (owner): while ⌥ is held over another board, the dragged card shows a link adornment; releasing makes a
  linked clone directly, without the pop-up. Within the card's own board, ⌥ changes nothing. ⌥-click keeps toggling
  Done (a click and a drag are told apart as today).
- Story maps keep refusing cross-board drops; their release flow is unchanged. A card released from a story map can't
  be moved off its main board (refused through the board type's `vetoLinked`; call).

**Move semantics (owner: relations become links).** A move is one change and one undo step across both boards:
- The card keeps its id, history, type data, status and comments; it lands in the target lane at the drop point.
  Status, type and fields map by id as the story-map release does; the card's owner (a person) is copied into the
  target board's people when missing (call).
- Each relation between the moved card and a card on the board it left becomes an active cross-board link of the same
  type and direction (owner). Relations of a custom type (not in `LINK_TYPES`) become `relates-to` links and the log
  entry names the original type (call). A cross-board link that would now join two cards of the same board turns back
  into a relation (call).
- Value-card links (same lane only) are dropped; undo restores them (call).
- If the target board holds a clone of the card, that clone is removed in the same step; clones on third boards keep
  pointing at the card, now on its new owner (call).
- Needs edit rights on both boards (2.4) and both board types must allow it. Refusals show in the toolbar's error span.
- Built on the server as a canvas-queue command over `commitMany` (the story-map release already moves whole cards with
  `card.depart`/`card.arrive`); the command's exact shape is left to the builder, but it is logged on both boards with
  the actor, and MCP gets `move_card_to_board`.

**Clone marks (owner, from the screenshot).**
- On a clone: a link icon in front of the source location (`🔗 SmartCards · Publish`), on the front *and* the back.
- On the source card: the long "Also on Test" bar becomes the same compact chip: link icon + location(s), e.g.
  `🔗 Test` or `🔗 Test +2`.
- Every location label is clickable: it pans and focuses the other board on that card (clone → source, source → clone;
  with several clones the chip opens a small list).
- **No mirroring (owner).** Nothing from the front may show through on the back. Fix the cause (the front face stays
  visible behind the back; chips that hang outside the card escape the back's cover): hide the front face when flipped
  and keep overhanging marks inside the face that owns them. Add an e2e guard that flips every card variant (plain,
  clone, source of clones, value card, custom type, placeholder) and asserts no front element is visible on the back.
  A rule in `CLAUDE.md`: every change to a card's design runs that guard.

#### As built in UR5 (move vs clone)

Where building decided something this section leaves open or says differently. M-numbers are the rulings of
`docs/superpowers/plans/2026-11-12-ur5-move-or-clone.md`; letters are the rulings made while building it
(`.superpowers/sdd/2026-11-12-ur5-move-or-clone/progress.md`).

- **M1, D (the command).** `card.moveToBoard { to, places }` is sent to the board the cards leave; `places` holds 1 to
  `MAX_MOVE` (50) cards of that board, none a clone, each `{ cardId, laneId, zoneId, x, y }` in the target's coordinates.
  Its undo is `card.moveBack { moveSeq }` and the undo of that is the same `card.moveToBoard` (redo). `card.move` stays
  the in-board position command. The logged form carries `moved` (the cards, relations, value links and lane heights the
  move took), filled by the server.
- **B, F, J (forged records).** The shared apply refuses a `card.moveToBoard` or `card.moveBack` without `moved` ("planned
  by the server") and a fresh one without the server's note (400, `is written by the server only`); the store refuses a client-sent `moved` (400) and builds
  its own (a `card.moveBack`'s from the logged move it names). Tests of a forged `moved` go through REST and `store.apply`
  only (I): MCP has no generic write tool and the live socket carries no commands. A client batch holding a move step is 400; the batch form is accepted only as a logged entry put back by
  undo (the settle pass can wrap a move in a batch).
- **M2, M3 (the other entries).** One `commitMany` writes the source's `card.moveToBoard`, the target's `card.arrive`
  (with `relations` and `removeClones`) or, on undo, `card.depart` (with `relationIds` and `restoreClones`), one
  `clone.repoint` on every third board that shows a clone of a moved card, and one `link.rehome` on the canvas. All carry
  the same actor, principal, time and override; the server-only ones answer 403 to every role, as `clone.noted` does.
  The store holds the canvas queue, then the source, target and host queues in id order.
- **E (record details).** `card.moveBack.moved` carries the target (`to`). Lane heights are restored by raising a lane to
  its old height, never by shrinking one. `clone.repoint` is allowed on a story-map host (a released clone there follows
  the card). Neither `card.moveToBoard` nor `card.moveBack` is batchable (see J for the logged batch an undo puts back).
- **M4, C, H (relations and links).** A relation to a card that stays becomes an active link of the same type and direction;
  a type outside `LINK_TYPES` becomes `relates-to`, named in `link.rehome.retyped`. A link to a card on the target becomes
  a relation there (active or pending); a rejected one, or one whose card on the target is gone, is removed and comes back
  on undo. A link to a third board is re-pointed. A relation already on the target with the same type and ends is not
  made twice. A relation type missing on the target is read as `relates-to`, refused when that is missing too.
- **M5, G (value links).** Value cards live on lanes and never move with a card, so the plan's Review Focus 1 ("a moved
  value card") can't happen. What a move does: the moved card's own `valueCardIds` go, kept in `moved.valueRefs`, and
  come back on undo; the settle pass runs on both boards as on any new write.
- **M6, M7.** An owner off the target's roster is added to its people or agents. A clone of the card on the target is
  removed in the same step and restored by the undo.
- **M8, A (refusals).** Both boards' types must allow `card.moveToBoard` (only `main` does): a story map's cards reach
  main by a release (`Cards reach the main board by releasing a slice`), a story map takes none (`A story map takes no
  cards from other boards`). The planner asks every story map that shows a released clone of a moved card through its
  `vetoLinked`: `"<card>" was released from <map>: it stays on <main>`; the store has no second path for that rule. A
  third host that can't show a clone of a card on the target refuses; so does a closed or unknown lane or column, in the
  planner's own words (`lane "<id>" not found`, `lane "<title>" on <target> is closed`, `column "<id>" not found`).
  Rights: `write` on both boards, checked again in the queue turn (a 403 names the board).
- **M9, G, H (undo).** `card.moveBack` is planned again when it runs and refused (409) with `Can't undo the move:
  <reason>` when a moved card changed on the target since (`"<card>" changed on <target> since`), a link the move made
  or re-pointed changed or went, a link made after the move names a moved card, a source lane is gone, a relation's
  staying card or its type is gone, the source now shows a clone of a moved card, or either board is gone. Otherwise every
  clone that now points at a moved card is re-pointed back, also one made after the move. The client says the server's
  words as they are (a refusal that starts with `Can't undo` is not prefixed again). **Ruling P supersedes the
  plan's Review Focus 4** ("the undo stack keeps the step", plan wording, not spec): as every refused undo step is
  (`src/client/interaction/undo.ts`, the app-wide rule tested in `undo.test.ts`), a refused move-back is dropped from the
  stack, so the next ⌘Z carries on to the step before it; the edit on the target and the card stay where they are.
  Keeping it would need an `UndoStack` change, which touches every undo.
- **M10.** A plain drop on another board snaps the cards home and opens `DropChoice` (`src/client/canvas/DropChoice.tsx`)
  at the drop point: `Move here (M)` / `Clone here (C)` / `Cancel (Esc)`, only the choices the viewer may make
  (`dropChoices` in `cloneActing.ts`). No backdrop; Esc or a press outside cancels and sends nothing. With neither choice
  the toolbar notice says why. Cards of a move that no open lane takes stay home: `<n> card(s) didn't fit a lane on
  <host>`. A refusal from the server is said in the toolbar's `span.error`.
- **M11, M (⌥-drag).** `src/client/canvas/dragMode.ts`: ⌥ is read from each drag event and from Alt's keydown/keyup
  during the drag, so the mark follows the key without a pointer move, and the drop does what the mark showed. The mark is
  class `drag-clone` on the card face (`[data-testid="card-<id>"]`) and `span.drag-clone-mark` (a Lucide Link) inside the
  front face; it overhangs the card's top edge and inherits the front's hidden visibility (the `e2e/card-faces.spec.ts`
  variant flips a card while the mark shows). Each card subscribes to its own mark only. An ⌥-drop is no ⌥-click: Done is
  not toggled.
- **M12, N, O (menus and MCP).** The menu's targets come from the canvas's placed boards (`CanvasToolsContext.placedBoards`);
  in a submenu inside a submenu only the deepest open panel takes the focus (a `ContextMenu` fix). The card menu has `Move to board ▸ <board> ▸ <lane>` and `Clone to board ▸ …` over the
  other placed boards of the canvas, built from the same `dropChoices` as a drop; hidden when empty and during a check-in
  walk. The card lands at `defaultPlace(board, laneId)` (`src/shared/placement.ts`), which returns `{ x, y, zoneId }`: the
  lane's inner top-left, in the column that point falls in, as a drop works it out. MCP `move_card_to_board { board, card,
  to_board, lane, column?, x?, y? }` uses it when no point is given (an explicit point without `column` gets its column
  the same way), checks `write` on the target and refuses a target on another canvas (L), and never forwards `moved`.
- **K (history).** A moved card's history on the target reads `Moved here from <source>` and continues with its entries
  on the source (the follow-back works for any `card.arrive.from`); the source's entry reads `Moved to <target>`, an undo
  `Moved back to <source>` (named after the board it is logged on), a retyped relation `Relation "<type>" became a
  relates-to link` (the type's name on the source, else its id).

Known limits (kept from review):
- Records are checked for shape, not against each other: `card.moveToBoard`'s `moved.cards`/`relations` are not
  cross-checked with `places`; `card.arrive`/`card.depart`'s `restoreClones` has no duplicate-id check; `card.moveBack`
  doesn't check a restored relation's ends; `link.rehome.retyped` is only shape-checked. Only the server writes them (B, F).
- A clone added on an uninvolved board while the move commits can keep pointing at the source; Remove heals it (the same
  race as `card.delete`).
- The places of a drop are worked out when the cards are let go; they can go stale while the pop-up is open (the server
  validates them). The pop-up stays at its screen point while the canvas pans under it. Drag marks can linger after an
  interrupted drag until the next drag.
- MCP's `defaultPlace` is read from the target as it was before the move's queue turn (the store validates the place).
- MCP `move_card_to_board`'s test of a target the agent may only read can't tell the tool's own write check (L) from the
  store's refusal: both answer the same.
- The storage contract's moved-card reopen test was written after the code (kept as a regression guard).
- The card menu's Move to board and Clone to board have no component click-through test; `e2e/move-card.spec.ts` clicks
  through them.
- Tests: `src/shared/cardMove.test.ts`, `src/server/cardMove.test.ts`, `src/server/mcp.move.test.ts`, the client's
  `cloneActing`, `dragMode`, `DropChoice` and `menus` tests, `e2e/move-card.spec.ts` (access project) and the drag-mark
  variant in `e2e/card-faces.spec.ts`; `bun run demo move-or-clone` records the walkthrough.
- Gate (Task 7, 2026-11-12): `bun run lint` (553 files) and `bun run typecheck` clean; `bun run test` 3,203 Vitest tests in
  189 files and 700 `bun test` tests in 14 files with `TEST_POSTGRES_URL` set (none skipped); `bun run build`; `bun run e2e`
  378 passed, 1 failed of 379 (access 91, chromium 223 + 1, performance 20 on the first attempt, recovery 15,
  card-types-removed 1, setup 28). The failure, `e2e/pointers.spec.ts` "pointers glide" (fastest 2.77x against a 2.75x
  cap, under the full suite's load), passed 10 of 10 alone on this branch (fastest 2.65x) and runs at the same speeds on
  main's code (20 of 20, fastest 2.62x); this phase does not touch pointers. A re-run of the chromium project passed it
  and failed `e2e/canvas-boards.spec.ts` "a board created by someone else appears" instead, a flake on main: 6 of 20
  fail on main's code, 3 of 20 on this branch. Both are reported, not fixed here.

### 2.3 Link meaning and labels

**Sentence model (owner).** A link is a sentence: *source* `verb` *target*. The drag goes from subject to object.
- The type menu after a drag shows the full sentences with the card titles: `B blocks A`, `B needs A`,
  `B relates to A`, with the existing keys (B, N, R).
- The arrow always points from source to target, so it follows the sentence (it already does; the labels change).
- Each relation type gets an **inverse name**: Blocks / Blocked by, Needs / Needed by, Relates to / Relates to. Custom
  relation types in board settings get an inverse-name field (default: the forward name). Cross-board `LINK_TYPES`
  carry the same pair.
- Card backs and the card editor read from that card's side: source says `Blocks A`, target says `Blocked by B`. No
  bare `←`/`→` glyphs.
- **Visible name on the line (owner).** Each link and relation shows its verb at the midpoint of the line, in the
  type's colour, at Close and Mid zoom; not drawn at Far. Pending cross-board links read `blocks (pending)`. Labels are
  culled with their edges so the 1,000-card budget holds.
- The link context menu gains **Reverse direction**, one undo step. For a cross-board link it is a removal plus a new
  link, so the consent rule runs again for the board that now receives it (call).

**Built (phase 2).** As specified, with these calls made while building: Reverse is one command (`link.reverse`, ends
swapped under the same id) and not a removal plus a new link, so it is one undo step and the id, and so the label and
any chain highlighting, stay put; relations get `relation.reverse` likewise. The inverse name applies only while a
built-in type keeps its default name. Ruling G9: a type with no inverse reads "A depends on this card" on its target
card instead of repeating the forward name, and Reverse is hidden for symmetric types such as Relates to. Details and limits: the cross-board design's "As built in UR2"
(`2026-11-08-cross-board-relations-design.md`).

### 2.4 Sign-in, roles, ownership and audit

**Sign-in is always on (owner).** `--auth none` and the identity picker are removed. Every REST, MCP and socket call
needs a session or a personal token, as today under login. Agents act with their token owner's rights.

**Accounts (owner: stored users with passwords; OIDC stays optional).** An account holds an e-mail (unique, the sign-in
name), a display name, a password hash (`Bun.password`, argon2id), an account kind (below) and a disabled flag. Stored by
every backend (`file:`, `sqlite:`, `postgres://`, `supabase://`) in the accounts storage and copied by
`migrate-storage`.
- Sign-in page: e-mail + password; "Sign in with <provider>" when OIDC is configured. An OIDC sign-in whose verified
  e-mail matches a local account signs into it; otherwise it creates a member account as today (call).
- The organisation admin creates users (e-mail, name, initial password, kind), resets passwords and disables users on
  the overview's Users tab. A user changes their own password from the account badge. Minimum length 10 (call).
- Bootstrap: `--admin <email>` with `SMARTCARDS_ADMIN_PASSWORD` creates the first organisation admin on a store with
  no admin; without a password the server prints a one-time password once (call).
- Failed sign-ins are rate-limited per e-mail and per address: 10 per 15 minutes (call).

**Roles (owner, from the interview).** Rights are delegated downwards; the organisation keeps control through policy
and an audited override, not by being admin everywhere.

| Role | Who | May |
|---|---|---|
| Organisation admin | account flag (replaces SUPERADMIN) | users and passwords, organisation policies, emergency override; *not* automatically admin of boards or canvases |
| Member | account kind (default) | see every canvas and board, create boards (and canvases, per policy), edit every board that isn't restricted |
| Viewer | account kind | see everything, change nothing (stakeholders at a check-in; call, from the review's VIEWER) |
| Canvas admin | creator of the canvas + whoever they add | areas, layout of boards, canvas-wide views, canvas settings, add/remove canvas admins (call) |
| Board admin | creator of the board (owner) + whoever they add (owner) | board settings, lanes, columns, editing rule, named editors, board admins; delete the board |
| Named editor | listed by a board admin | edit a restricted board |

- **Ownership (owner).** A board belongs to a person: its creator, who becomes board admin and can make others board
  admins. No team or group owns a board. A board always keeps at least one board admin; if the last one is disabled, the
  organisation admin can appoint a new one through the override.
- **Editing is open by default (owner).** Every member may edit every board's cards unless a board admin sets the
  board's editing rule to **named editors only**. A restricted board stays visible to everyone (call: hiding work
  defeats the room). Board admins always edit their board.
- **Cross-board links** keep PR 8's rule, read through the new roles: someone who may edit both boards links directly;
  otherwise the receiving board's `incomingLinks` setting decides (`editor` approval means anyone who may edit that
  board, `admin` means a board admin).
- **Organisation policies** (call, the minimum the owner's "retain some control" needs): who may create canvases
  (default: organisation admins), who may create boards (default: every member).
- **Emergency override** (call): the organisation admin can act as board or canvas admin after switching it on for
  themselves; it expires after an hour and every use is logged with a reason.
- Every role check still goes through `src/server/auth/authorize.ts` for REST, MCP and the socket, re-checked inside
  the queue turn; `effectiveRole` and the actions in `src/shared/permissions.ts` are rewritten for this table.

**Groups are removed (owner: "the team level itself is not so important").** `CanvasDoc.groups`, the group commands,
`Board.clusterId`, the Groups screen, the cluster filter, cluster-scoped views and the MCP group tools go. The roll-ups
(2.5) group boards by **area** instead (the department walls of the room). Migration, once at open, idempotent,
log-and-keep, so nobody gains or loses rights:
- a group's ADMINs become board admins, and its EDITORs named editors, of the boards it owned (directly or through the
  owner chain);
- a board owned by a group with EDITORs is restricted to named editors; a board in the default group stays open;
- the creator of a board (first `board.create` actor) is added as board admin if known; a board with no admin gets the
  organisation admin;
- SUPERADMIN becomes organisation admin; a canvas VIEWER becomes a Viewer account if they hold no other right, else a
  member; cluster views become board views of their first board, or are dropped with a log entry (call).

**Audit (owner).** Every change is recorded with actor and time (as today, in the board and canvas logs, now also for
account and access changes in an organisation log).
- **A card's history is opened from the card** (owner): a History tab in the card editor and "History" in the card
  context menu list every change to that card, newest first, with actor, time and what changed, including moves and
  clone changes across boards.
- **Everything else is reviewed outside the app by an admin** (owner): `bun run audit-export [--since] [--until]
  [--canvas] [--board]` writes the logs as JSON lines from any backend, and an organisation-admin-only
  `GET /api/audit` streams the same (call on the shape).

**Test seed (owner: roles from the review, plus a sufficient set of realistic data).** The seed is a believable
organisation's Obeya room, not a demo of one team. Boards are **not team-scoped** (owner): each spans several teams and
departments and holds **high-level work** (initiatives, capabilities, decisions, risks, integrations, migrations,
outcomes), never user stories or tasks. The organisation, people and content are fictional (call: a mid-size logistics
company, "Meridian Freight"; any fictional domain with cross-department work would do).

*Accounts*, with fixed, documented test passwords (call on names; the mix of roles is the owner's):

| Account | Kind | Role in the seed |
|---|---|---|
| `admin@example.test` | organisation admin | runs the install; canvas admin of the Obeya canvas |
| `ann@example.test` (Ann Visser, Chief Customer Officer) | member | board admin of *Customer Experience 2027* and *Partner Ecosystem* |
| `bob@example.test` (Bob Jansen, COO) | member | board admin of *Network & Fleet Modernisation* (restricted) |
| `carol@example.test` (Carol de Wit, fleet programme lead) | member | named editor on Bob's restricted board |
| `dana@example.test` (Dana Peters, CTO) | member | board admin of *Data & Platform*; second canvas admin |
| `erik@example.test` (Erik Smit, CFO) | member | board admin of *Finance, Risk & Compliance* |
| `frank@example.test`, `grace@example.test` | member | edit open boards; no admin rights anywhere |
| `viewer@example.test` (Hannah Bakker, supervisory board) | viewer | sees everything, changes nothing |
| a personal token "Planning agent" owned by Dana | agent | made some of the changes, so logs show agent actors |

*Canvas "Obeya 2027"* with four areas as department walls: **Commercial**, **Operations**, **Technology**,
**Finance & Risk**; plus a small second canvas "Sandbox" (empty but for one board) so the overview lists more than one.

*Boards* (lanes are business-value lanes, each with a value card carrying a measurable goal; columns where they help):

| Board (area, admin) | Value lanes (examples) | Columns |
|---|---|---|
| Customer Experience 2027 (Commercial, Ann) | Self-service onboarding (time to first shipment 9 → 2 days); Real-time shipment visibility (tracking coverage 60 → 95 %); Customer satisfaction (NPS 32 → 45) | Now / Next / Later |
| Partner Ecosystem (Commercial, Ann) | Carrier marketplace; Partner API programme | none |
| Network & Fleet Modernisation (Operations, Bob, restricted) | Fleet electrification (40 % electric vans); Warehouse automation (pick rate +30 %); Route optimisation (fuel −12 %) | Q1–Q4 2027 |
| Data & Platform (Technology, Dana) | Data platform; Identity & access; Cloud migration (data centre exit) | Explore / Commit / Deliver |
| Finance, Risk & Compliance (Finance & Risk, Erik) | CSRD reporting; Cyber resilience (NIS2); Cost transparency | none |

Each board has 10–16 cards (about 70 in all), using the default statuses and card types, with titles at initiative
level, for example "Launch customer portal v2", "Decide telematics vendor" (decision), "Migrate TMS to the cloud"
(migration), "Integrate carrier booking APIs" (integration), "Battery supply shortage" (risk), "Single customer
identity" (capability). Every status appears; a few cards are done and some value cards are achieved.

*Connections that make the room worth looking at* (the seed must cover each, so every feature in this design has
something to show; exact cards are left to the builder):
- relations within boards of all three types, with readable sentences (e.g. "Single customer identity *blocks*
  Launch customer portal v2");
- active cross-board links between all four areas, inbound and outbound, plus one **pending** link into Bob's
  restricted board and one rejected link;
- at least one **blocked chain across three boards** with a root block (e.g. the card "Decide telematics vendor" in
  status Blocked → "Real-time tracking events" on Data & Platform → "Live tracking in the portal" on Customer
  Experience), so root-and-impact highlighting has a real case;
- **linked clones**: "Single customer identity" (owned by Data & Platform) cloned onto Customer Experience and Partner
  Ecosystem; one clone whose source was deleted (placeholder);
- one **story map** beside Customer Experience with a few columns, some released, so story-map tiles and the release
  path have data;
- one card moved between boards, so a card history shows a move;
- history with several actors and times spread over the past six weeks (seeded changes back-dated through the normal
  apply path with a seed-only clock, call), so card histories and the audit export look real.

*How it's run* (call): `bun run seed --org` writes the accounts, canvases and boards through the server's apply path
(so every change is logged with its actor), refusing a store that already has accounts; the e2e servers and
`bun run dev` run it on an empty store. Ids are fixed so tests can address them. The 1,000-card performance seeds stay
separate (`--cards`, `--boards`) and sign in with the seeded members. `bun run demo` walkthroughs use this seed.

**Tests move to signed-in (consequence).** The 30 specs on the no-login `chromium` project sign in as a seeded member
through a Playwright setup project and saved storage state (one sign-in per role, not per test). The fake OIDC provider
stays for the OIDC specs. The performance specs sign in the same way; their budget must hold unchanged.

#### As built in UR3a (accounts and sign-in always on)

Where building decided something this section leaves open or says differently. R-numbers are the rulings of
`docs/superpowers/plans/2026-11-10-ur3a-accounts.md`. Roles stay as built in PR 5 until 3b (R1): new accounts get
VIEWER as before, and the no-login specs sign in as the organisation admin, which behaves as no-login did.

**Sign-in routes and pages (R5).** The pages are server-rendered HTML (`src/server/auth/signInPage.ts`, `oidc.ts`),
so they work before the SPA loads.
- `GET /auth/login` shows the sign-in page (e-mail, password, and "Sign in with <provider>" when OIDC is on). It no
  longer redirects. The client's 401 redirect stays `/auth/login?returnTo=`.
- `POST /auth/password` checks the password and opens a session. `GET /auth/oidc` starts the provider flow that
  `/auth/login` used to start; `/auth/callback` is unchanged. `POST /auth/logout` ends the session and the client
  lands on `/auth/signed-out`.
- `/auth/change-password` is the page for a forced change (below). `POST /api/me/password { current, next }` is the
  same change from the account menu.
- Every `/auth/*` response carries `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, so
  no other site can frame the password forms.

**Passwords (R9, R10, R14).** 10 to 200 characters (the cap bounds argon2 work). Hashed with `Bun.password` argon2id.
`passwordHash` never leaves the server: every user in a response goes through `publicUser`. Changing your own
password ends your other sessions; an admin reset ends all of that user's sessions; neither touches personal tokens.

**Rate limit (R7).** In memory, per process, one limiter owned by `createAuth` and shared with
`/api/me/password`. A failure counts against the lower-case e-mail and against the client address
(`server.requestIP`). Ten failures in a sliding 15 minutes on either answer 429 with "Too many failed sign-ins. Try
again in N minutes." A success clears that e-mail's count. Loopback peers are counted per e-mail only (behind a local
reverse proxy every client is loopback); a trusted-proxy setting is needed before hosting. (Closed by #41, see "Hosting
hardening (#41)" below.)

**Answers that give nothing away (R8).** A wrong e-mail, a wrong password and an account without a password all say
"E-mail or password is wrong." An unknown e-mail is still verified against a fixed dummy hash, so timing does not
tell. A disabled account shows the DISABLED page, only after a correct password.

**Forced change (R6).** A password set by someone else (the admin's initial password or a reset, the printed
bootstrap password) sets `mustChangePassword`. The next password sign-in lands on `/auth/change-password`, and every
`/api` call under that session answers 403 `password change required`. Passwords from `SMARTCARDS_ADMIN_PASSWORD`
or the seed do not set it. It applies to password sign-ins only: an OIDC sign-in into a flagged local account skips
it. A session records how it was opened by an `o.` prefix on the OIDC session secret (hashed with it); older sessions
read as password sessions. No schema change on any backend.

**OIDC e-mail rules.** An OIDC account stores an e-mail only when `email_verified === true`; otherwise `email` is
null, also on later sign-ins. A stored e-mail is never erased. A verified e-mail signs into the matching account only
when that account is local (`issuer: 'local'`) and not an organisation admin (`isSuperadmin`); it never links onto
another OIDC subject. A verified e-mail equal to a local admin's makes a new member with `email: null`, as for any
other holder (R4), so a provider account can't gain admin rights by its address; matching by subject is unchanged. An OIDC user whose e-mail
would collide with another account is stored with `email: null` (R4). The `--admin <email>` match at sign-in needs
`email_verified` (or `preferred_username`), so an Entra admin may have to be matched by `preferred_username`.

**Accounts (R2, R3, R4).** Local accounts have `issuer: 'local'`, `subject` the lower-case e-mail and id
`userIdFor('local', email)` unless the seed gives a fixed id. E-mail is unique, case-insensitive, among non-null
e-mails. In an existing store with duplicates, the earliest account per normalised e-mail is indexed and later ones
get no e-mail key (the store never refuses to open over legacy data; they can still sign in by OIDC subject).
`User.kind` is `'member' | 'viewer'`, read through `accountKindOf` (absent means member; nothing written to old
accounts). A viewer's `effectiveRole` is capped at `viewer` and SUPERADMIN is refused for a viewer. An organisation admin is never a
viewer on any path: `isSuperadmin` is false for a viewer-kind account whatever its stored flag (so the admin routes,
new canvases, `countAdmins` and the client agree), and `promoteFirstAdmin` (`decidePromotion`, shared by every
backend) refuses one, so an OIDC `--admin` match on a viewer signs in without promotion or history line. A kind change
is pushed live like a flag change: the hub sends `{t:'access'}` on the open socket and the client reads its roles again;
the next write of a viewer is refused. `User.superadmin`
keeps its name; the UI says "Organisation admin" and server error texts keep "superadmin" until 3b.

**Who may reset.** Only local accounts have a password to set or reset. The admin creates users, resets passwords and
sets the kind on the Users screen (`PATCH` refuses `kind` mixed with other fields: 400 `send kind on its own`). Each
creation, reset, forced change and kind change writes a history line, after its change and not atomic with it.

**`--auth` is removed (R11).** Any `--auth` value fails: "--auth is gone: sign-in is always on (OIDC turns on when
SMARTCARDS_OIDC_* are set)". OIDC is on when all three `SMARTCARDS_OIDC_*` variables are set and refused when
only some are. The loopback/https rule that applied to `--auth oidc` applies always: a non-loopback host needs an
https `--public-url`.

**Bootstrap (R12).** While no account is a superadmin and `--admin <email>` is given: an existing account with that
e-mail becomes SUPERADMIN, otherwise a local member is created with the password from `SMARTCARDS_ADMIN_PASSWORD`
or a generated 20-character one-time password printed once to stdout (which sets the forced change). A store with no
accounts and neither `--admin` nor OIDC refuses to start: "No one can sign in: start with --admin <email>". Without
OIDC, when no non-disabled SUPERADMIN has a password after that, the start goes on (members may still sign in) with one
line: "warning: no organisation admin can sign in with a password; set the OIDC variables or start with --admin <email>
and SMARTCARDS_ADMIN_PASSWORD". `--admin <email>` with `SMARTCARDS_ADMIN_PASSWORD` sets that password on the
matched local SUPERADMIN when it has none (never replacing one, never on a member or an OIDC account).

**`/api/me` (R13).** `{ user: { id, name, email, superadmin, kind, mustChangePassword, hasPassword }, oidc: { label } | null,
roles?, groups? }`. There is no `auth` mode left. The account badge is one name button with a menu (My tokens, Users,
Change password, Sign out); Change password shows only for an account with a password.

**The seed (R15, R18).** `bun run seed --org` writes the Meridian Freight organisation (`src/server/seed/`) through
the apply path with a seed-only clock (`StoreOptions.now`): changes are back-dated over the six weeks before
`SEED_NOW = 2026-11-02T09:00:00Z`, so histories are the same on every run. Account ids are fixed (`u-admin`, `u-ann`,
…, `u-viewer`) and every seeded password is `meridian-2027!`. Until 3b, groups give the board admins their boards: one
group per board-admin set, with Carol as EDITOR in Bob's. It refuses a store that already has accounts, not one that
has boards. `bun run dev` runs it when the store has no accounts, and only on `file:` and `sqlite:` stores: for any
other URL it prints "run bun run seed --org explicitly", so known passwords never land on a shared store by accident.

**e2e and simulate (R16, R17).** One Playwright `setup` project signs in once per role (admin, member = Ann, viewer =
Hannah) on every e2e server, through the sign-in page on the web origin and `POST /auth/password` on the API origin,
and saves `e2e/.auth/<server>-<role>.json` (the main server's are `<role>.json`) and a personal token `.token` for REST
calls that must carry an agent actor. Sessions are per server, hence per-server files. The e2e servers run `seed
--org` on their empty store before the API starts. `bun run simulate` signs in as `--email`/`--password` (default the
seeded admin), creates `sim-<n>@example.test` accounts through the admin API, gives them canvas access and editor
rights, and uses a temporary admin token for the dragger's drops, revoked on stop. Running it on a shared store
leaves those accounts with edit rights.

**Hosting hardening (#41).** The four sign-in limits kept for hosting are closed (`src/server/auth/address.ts`,
`gate.ts`, `passwords.ts`):
- **Trusted proxy.** `--trusted-proxy <list>` or `SMARTCARDS_TRUSTED_PROXIES` names the reverse proxies: addresses
  and CIDR ranges, IPv4 or IPv6, separated by commas (for example `127.0.0.1,10.0.0.0/8`). When the peer is one of them,
  the client is the rightmost `X-Forwarded-For` entry that is not itself a trusted proxy, so a client can't choose its
  address by writing the header; when every entry is trusted, the leftmost. From any other peer the header is ignored.
  A loopback client still counts by e-mail only, so without the setting nothing changes behind a local proxy.
- **argon2 concurrency.** Every password check and hash passes one gate: as many at once as there are cores (at least
  two; `SMARTCARDS_PASSWORD_CONCURRENCY` changes it). Sixteen per slot may wait, each for up to five seconds. Past
  that the sign-in answers 503 with `Retry-After: 5`, and the attempt is taken back off the limiter, since no password
  was checked. More checks at once would only queue in Bun's thread pool and hold 64 MiB each.
- **IPv6 /64.** The per-address count is per /64 for IPv6. An IPv4-mapped address counts as its IPv4 address.
- **`Retry-After`.** Every 429 from the sign-in routes (`/auth/password`, `/auth/change-password`,
  `/api/me/password`) says in seconds when the oldest failure that matters leaves the window, at least 1. The page
  text still says it in minutes.

**Known limits (for an operator).**
- With a proxy in front, set `--trusted-proxy` to it; without it the proxy's address is the client's. Only
  `X-Forwarded-For` is read, not `Forwarded` (RFC 7239).
- The gate's numbers other than the cap (queue of sixteen per slot, five seconds) are fixed.
- History lines are written after their change, not atomically with it; a crash can lose one line. 3b's organisation
  log replaces them.
- An admin-set initial password stays usable through OIDC until its first password sign-in.
- A real Microsoft Entra sign-in is still unverified.

#### As built in UR3b (roles; groups removed)

Where building decided something this section leaves open or says differently. R-numbers are the rulings of
`docs/superpowers/plans/2026-11-11-ur3b-roles.md`; T-numbers are the controller's rulings during building
(`.superpowers/sdd/2026-11-11-ur3b-roles/progress.md`), F-numbers its rulings on the final review
(`.superpowers/sdd/2026-11-11-ur3b-roles/final-findings.md`). 3c (card history, `bun run audit-export`, `GET /api/audit`) is built after it; see "As built in UR3c".

**Scope (R1).** Roles, groups removed, the migration, link consent, policies, the override and the organisation log.

**Accounts (R7).** `User.superadmin` is `User.orgAdmin`; `parseUser` reads a stored `superadmin` as `orgAdmin` when
`orgAdmin` is absent and rewrites nothing until the account is next written. `isOrgAdmin` is false for a viewer-kind
account. `/api/me` says `orgAdmin`; every error text says "organisation admin". `migrateUser` reads `orgAdmin !== undefined`.

**Roles (R14, R15, T3-a, T4-a).** On a board `admin | editor | viewer`, on a canvas `admin | member | viewer`, both null
for a disabled account. A viewer-kind account is `viewer` everywhere. Board: a listed admin is `admin`; a listed editor, or
any account when `editing === 'everyone'`, is `editor`; otherwise `viewer`. Canvas: a listed admin is `admin`, otherwise
`member`. An organisation admin has the role any account would get from the lists and the editing rule (T3-a: "not
automatically admin" is not "cannot edit"), and with an active override is `admin` on every board and canvas. A canvas
admin is not board admin of that canvas's boards. Actions (`Need.on` is `'board' | 'canvas' | { boardId }`): on a board
`read` viewer, `write` editor, `manageBoard` and `approveLink` admin; on a canvas `read` viewer, `manageCanvas` admin,
`createBoard` member under the `members` policy or admin under `canvasAdmins`; `arrangeBoard` (`canvas.placeBoard`,
`unplaceBoard`) is met by the board's admin or a canvas admin; `createCanvas` and `manageOrg` are the organisation level
(`manageOrg` ignores the override); `serverOnly` is never met. Lanes, columns and value cards stay `write` (T4-a): editors
edit them today, the migration must not take that away and meeting work needs them; a few table lines move to
`manageBoard` if the owner prefers the spec's table. Canvas admin commands, areas, canvas update, delete and restore and
area or canvas views need `manageCanvas`. Everyone signed in reads every canvas and board (R16); `access.grant/revoke`
and `CanvasDoc.access` are gone.

**Access commands (R11, R12, R13, T3-b).** `Board.access?: { admins, editors, editing }` (absent reads as no admins, no
editors, `everyone`), commands `board.addAdmin/removeAdmin/addEditor/removeEditor { userId }` and `board.setEditing`;
`CanvasDoc.admins` with `canvas.addAdmin/removeAdmin`. One change each, at most 500 ids. Refusals are 400 `invalid`: "a
board keeps at least one board admin", "a canvas keeps at least one canvas admin", `"<id>" is already a board admin` (and
named editor, canvas admin), `"<id>" is not a board admin` (and the others), "a viewer can't be a board admin" (and named
editor, canvas admin) and `no user "<id>"`. A disabled account keeps its entries, counts toward the at-least-one rule and
has no role; a board whose only admins are disabled is rescued by the override. The at-least-one rule holds for inverses
too (T3-b): undoing the first `addAdmin` of an admin-less legacy board or canvas is refused.

**Creation (R4, R17).** `POST /api/boards` and MCP make the creator the board's only admin inside the creating write; a
story map copies its main board's access and adds its creator. `POST /api/canvases` makes the creator its only canvas
admin. Policies: `createCanvas: 'orgAdmins' | 'members'` (default `orgAdmins`), `createBoard: 'members' | 'canvasAdmins'`
(default `members`; `canvasAdmins` means the target canvas's admins), set only by the organisation admin on the Users
screen (`PUT /api/org/policies`). The story map button follows `createBoard` too.

**Override (R3, T2-a, T2-b).** `POST /api/org/override { reason }` (1 to 500 characters after trimming), `DELETE
/api/org/override`; one hour (`OVERRIDE_MS`), ended at `until` or by Stop. One override per organisation admin (T2-a: a
second start by the same admin is 409; two admins can each hold one). The `/api/org/*` routes need a browser session of an
organisation admin, not a personal token (T2-b), so an agent holding an admin's token cannot start an override or change
policy. Start and end push `{t:'access'}` to that user's sockets. Every board and canvas log entry written under it
carries `override: <override id>`; the organisation log holds the start with the reason and the end. Removing the
account's `orgAdmin`, disabling it or changing its kind ends its override at once with its own `override.end` line, `why`
`admin-removed`, `disabled` or `kind-changed`, by whoever made the change (F-c; `OrgState.accountChanged`), and an open
over an account changed meanwhile ends it at open; the organisation state's `overrideOf` is the one answer the guard, the
log stamp and `/api/me` read, so a demoted admin's writes carry no `override` and the flag coming back brings none back.
The end is out of force at once but forgotten only after its line is written, in the organisation queue: a failed
line keeps it out of force and is tried again after 5 s, and an open ends every override whose account's change line
after its start records the loss, even if the right came back. A start reads the account in its queue turn and is 403
without the right, so a start and a demotion never race. An expiry timer that fires early is set again for the rest. The client banner
(`Override on until HH:MM` and Stop, fixed bottom-right above the minimap) refreshes the session at `until`.

**Organisation log (R8, R9, R10).** Backend calls `appendOrgLog`, `listOrgLog({since, until})`, `readPolicies`,
`writePolicies`; `addRoleChange`/`listRoleChanges` are gone. An account change and its line are written by one backend
call: SQL in one transaction (migration 6: `org_log`, `org_settings`, the old `role_changes` copied as `legacy` events), the
file backend appends the line first and then replaces the accounts file, so a crash may leave a line without its change
and never a change without its line. A torn last line of `org-log.jsonl` is cut on open. `migrate-storage` carries the log and
the policies. Lock order: organisation changes run in their own in-process queue (`OrgQueue`); authorization reads
policies and active overrides through in-memory getters and never awaits it; board and canvas turns never await it and it
never awaits them (comment on `CanvasStore.withCanvas`).

**Guard and surfaces (R18, R19, T4-b, T4-c).** `ApplyContext.mayWrite(boardId)` is `write` on that board. A cross-board
link decision at `editor` level needs `write` on the consenting board, at `admin` level `approveLink`; the setting labels
read "Anyone who may edit this board" and "A board admin". A viewer-kind account is refused over MCP with "you can read
board "<board>" but not change it: viewer accounts change nothing" (T4-b); REST says only `your role does not allow this`.
Deleted canvases are visible only to their canvas admins, an organisation admin through the override (T4-c). `GET
/api/people` (any signed-in account) returns `{ id, name, email, kind, disabled }` for every account and replaces
`GET /api/canvases/:id/people`; `/api/me?canvas=` carries `orgAdmin`, `override`, `policies`, a role per board and the canvas role.

**Migration (R5, R20, R21, R22, T5-a, T5-b, T5-c, T6-a, T6-c, F-a, F-b).** `migrateGroups` runs in `BoardStore.open`,
idempotent and log-and-keep, and only on a store that holds pre-3b data (F-b): a stored `groups` or `access` (even empty),
a board's owning group, a cluster view, or a migration begun and not yet retired. A fresh install, or a stage-2 store that
never stored a group, is never touched, so an organisation admin who appears later is added nowhere. The old data is read from `CanvasDoc.legacyGroups`, `legacyAccess` and `Board.legacyClusterId` and stays
until the server-only `canvas.retireLegacy` and `board.retireLegacy` (logged by the migration actor, no inverse). Per board
the owning group is `legacyClusterId ?? 'default'`; board admins are every ADMIN along the chain, else every SUPERADMIN
when the board has no admin of its own (F-b; admins the migration gave it don't count, so a rerun after a crash still
finishes); named editors every EDITOR along the chain who is not an admin; the editing rule is `named` when the
group is not `default` and the chain holds an EDITOR, otherwise `everyone`. Canvas admins are the canvas's creator plus
every SUPERADMIN. A SUPERADMIN keeps `orgAdmin`; every account that is not an organisation admin, in no group and named on
none of the new lists becomes kind `viewer`, whether an access list named it or it had no right at all (F-a). The creator
counts only from an explicit creation record (T5-c): a canvas's `createdBy`, never whoever wrote first; a board records no
creator, so a board gets none. A cluster view becomes a board view of the first board the group, or a group
below it, owned (T5-b), or is dropped with a log line. Deleted canvases are skipped. A stored view's `filter.cluster` is
dropped silently when read (T6-a) and a surviving shared `cluster` scope is skipped; the file backend replays pre-3b
group, access and owner commands onto the legacy fields so an old store still opens (T6-c). A property test over 200
seeded group trees (R22) holds: old `write` implies new `write`, old `manageBoard` implies new `manageBoard` or the
account was SUPERADMIN (T5-a: such an account is judged with the override on, since restricted boards now need it), and
new `write` without old `write` only on an `everyone` board and never for a viewer-kind account. The oracle also checks the
account kinds exactly and each board's editing rule from PR 5's own chain.

**Roll-ups (R2, T7-a).** One level, the area level, until phase 6; see the aggregation design's "As built in PR 11". A
stored `{ kind: 'rollUp', depth }` of any depth, 0 included, reads as the area level and saving writes `depth: 1`.

**Client (R6, R23, T9-a, T9-b).** Board settings has an Access tab (editing rule, board admins, named editors, each change
sent at once; the last admin's Remove is disabled with the reason); the toolbar's Groups button became **Canvas admins**; the
Users screen has **Policies**; the account menu has **Emergency override...**. The frame's owner chip shows the first board
admin's name plus `+N`, as text. The cluster filter, chip and owner picker are gone; a leftover cluster scope or filter in
a stored view reads without failing (label "Group", section Elsewhere). Refusals name the board ("Read-only: you may not
edit X"). Specs and demos sign in as the seeded member who holds the right (Ann on her boards, Dana as second canvas
admin of `obeya`) and as `admin` only for organisation work (T9-a: with every account reading every canvas, the "removed
from the canvas" cases became "account disabled", or the board turned to named editors where the point was losing write).
`bun run demo access` replaced `demo roles`; `demo groups` is gone. MCP: `set_board_access`, `set_canvas_admin`,
`list_people`; `list_groups`, `set_group`, `remove_group`, `set_group_member`, `remove_group_member` and `set_board_owner`
are gone. Key files: `src/shared/roles.ts`, `src/shared/org.ts`, `src/server/org.ts`, `src/server/migrateGroups.ts`,
`src/server/legacyGroups.ts`, `src/server/mcp/accessTools.ts`, `src/client/settings/` (`BoardAccessSection`,
`CanvasAdmins`, `Policies`, `Override`, `PeoplePicker`); tests `e2e/access.spec.ts`, `e2e/board-access.spec.ts`.

**Known limits.**
- The last-board-admin check runs outside the board queues, so a concurrent `board.addAdmin` can race it; and
  `checkAccessUsers` runs before the guard in the turn, so a demoted caller may read "no user" or "a viewer can't" instead of 403.
- The `HH:MM` in the 409 text uses the server's time zone.
- The `arrangeBoard` refusal says "needs a board admin" though a canvas admin also qualifies.
- Deleted canvases are visible only to their canvas admins; an organisation admin needs the override to find one.
- The toolbar for an admin can wrap between roughly 1070 and 1150 px window width (the "Canvas admins" label is wider).
- A deleted canvas restored after the migration migrates then, with account kinds already done, so accounts whose only
  rights were on it stay members.
- Corrupt stored legacy groups throw a raw error from the migration instead of a clear open error.
- A failed cluster-view conversion logs "dropped" again on every open until the legacy data is retired.
- A malformed `override.start` entry in the organisation log throws later in `activeOverrides`. (Legacy role-change lines
  keep a person actor only for a `u-` writer; `bootstrap`, `migration` and `sign-in` become self-initiated agents.)
- Roll-ups have one level; a deeper tree waits for phase 6.
- A real Microsoft Entra sign-in is still unverified.

#### As built in UR3c (card history and the audit export)

Where building decided something this section leaves open or says differently. C-numbers are the rulings of
`docs/superpowers/plans/2026-11-12-ur3c-audit.md`; nothing new is stored: history and the export are read from the
board, canvas and organisation logs that already exist.

- **C1.** The History tab is in the card editor (Details / History, `CardHistory.tsx`). The card context menu's "History"
  entry comes with phase 4's context-menu component and opens the editor on this tab.
- **C2.** The cross-board move a history shows is the story-map release: `card.arrive` leads back to the story-map item,
  whose earlier life is shown with ` · on <story map title>`. The seed's delete-and-create stays; phase 5's move command
  will bring its own line.
- **C3.** `GET /api/audit` is for an organisation admin with a browser session or a personal token. Anyone else gets 403
  `ROLE_DENIED` ("your role does not allow this"), the text of every `orgAdminOnly` route (the plan first wrote "that needs
  an organisation admin"; one guard, one text). The CLI opens storage itself, takes the single-writer lock and runs only
  while no server holds that store.
- **C4.** Items are worked out on the server on each request, with no cache. `GET /api/boards/:id/cards/:cardId/history`
  needs `read` on the board; the id may be a card, a clone or a deleted card; 404 only when no log entry ever named it.
- **C5.** The history of a clone is its card's history, clone changes included.
- **C6.** `clone.noted` entries are never items: each repeats an owner change that already is one.
- **C7.** `authorLabel` lives in `src/shared/authors.ts`; names come from the roster of the board whose log holds the entry
  (a canvas-log item uses the card's owner board), falling back to the id.
- **C8.** Audit lines are `{"log":"board"|"canvas"|"org", …entry}` as stored, actors as ids, ordered by `at`, then
  `org` < `canvas` < `board`, then id, then `seq`.
- **C9.** Filters `since` (inclusive), `until` (exclusive), `canvas`, `board`; a date is midnight UTC, and a date-time
  without an offset is also read as UTC (so every operator reads the same, whatever the server's zone); a bad value is 400,
  an unknown id 404; the organisation log is included only without `canvas` and `board`; deleted boards and canvases are
  included.
- **C10.** `bun run audit-export [--since d] [--until d] [--canvas id] [--board id] [--out file] [--data dir | --storage url]`;
  a store held by a server prints `the store is in use by a running server; stop it or use GET /api/audit` and exits 1.
- **C11.** MCP `get_card_history { board, card }` returns the same items as REST.
- **Wording (controller rulings).** A non-batch command that names the card never yields no line: a type-data patch reads
  `Type data changed`, a `card.update` with no listed key `Card updated`. A reversed relation reads
  `Relation reversed with “<other title>”` without a direction (the current state cannot tell it), or `Relation reversed`
  when the relation is gone. A done toggle derives from the logged command and its inverse, never from the current status;
  toggled off Done it reads `Status: <Done> → not done`, and with no logged inverse `Status: unknown → <Done>`. `link.decide` takes the link's type from the canvas log
  (`TitleLookup.linkType`) and falls back to a line without the verb.
- **Editor.** The Details body and footer stay mounted but hidden while History shows, so in-progress edits are never lost;
  History is mounted only while shown; it refetches when the board's version or the canvas's links change. A date-time
  `--since`/`--until` with a space before the time ("2026-11-01 00:00") reads like `T`: UTC when it has no offset.
- **Tests.** `e2e/card-history.spec.ts` (access project, the seeded Meridian organisation): a released story-map card says
  `Moved here from …` and keeps its map history, the identity clone says `Cloned onto Customer Experience 2027` beside the
  Data & Platform items, a viewer reads the tab, and `/api/audit` is ndjson for the admin and 403 for a member.
  `bun run demo card-history` records the walkthrough.

**Known limits.**
- The audit export sorts every entry at once, so a very large store pauses the server briefly while the export starts.
- An export that fails mid-stream ends cleanly, so a consumer cannot tell a truncated export from a complete one.
- The CLI decides that a store is in use by matching the text `in use by` in the lock error (all backends match today).
- Items of equal timestamp across logs are ordered by `seq` across logs, which has no meaning between them.
- Reading a relation's other card (for the reverse line) uses the board as it is now, so a title changed later shows.
- A removed note with no logged inverse reads just `Note removed`, and a done toggle with no logged inverse reads `Status: unknown → <Done>`.
- The history is not paged; a card with thousands of entries renders them all.

#### As built in UR4 (navigation: the Overview, the breadcrumb, the decorator and the right-click menus)

Where building decided something this section leaves open or says differently. N-numbers are the rulings of
`docs/superpowers/plans/2026-11-12-ur4-navigation.md`; the stored records are unchanged except for two new commands.

- **N1.** Change type is a command per kind: `relation.retype` (board, `write`; its inverse is the same command with the
  old type) and `link.retype` (canvas, built like `link.reverse`: consent is asked again through `via`, so an active link may
  turn pending; a put-back must match a retype the log holds; a twin is 409, a rejected link can't be retyped). One undo
  step, same id. MCP `retype_relation` and `retype_link`.
- **N2.** The frame's "Remove from canvas" reads **Move to unplaced row** and sends `canvas.unplaceBoard`; nothing is deleted.
- **N3.** Rename board is `config.update { title }`, edited in place on the frame's title (Enter commits, Esc cancels).
- **N4.** "New board here" sends `POST /api/boards` with `at` in flow coordinates; the frame's top-left lands there when
  it meets no placed frame, otherwise in the unplaced-row slot (and in the area the corner falls in). "+ Board" sends no `at`.
- **N5.** The Overview's cards read name, `N boards` and `Changed <time>` (`CanvasSummary.changedAt`, computed from the canvas and
  board logs). A canvas admin renames and deletes (Undo in a notice for 10 s); the `default` canvas has no Delete. A canvas
  with boards can't be deleted. Create asks for a name only; a taken slug retries as `-2`, `-3`, like story maps.
- **N6.** Users moved from the Account dialog to the Overview's Users tab (`/?tab=users`), for the organisation admin only.
- **N7.** The breadcrumb's canvas name opens a menu of the other canvases (replacing `CanvasSwitcher`); the board segment fits the board.
- **N8.** The canvas toolbar keeps breadcrumb, + Board, + Area, Canvas admins, Views, Animations, presence, account and the
  notice; the decorator carries + Lane, + Column, story column, Story map, Filters, Settings, Requests, Check-in and Board views.
- **N9.** The decorator is placed in screen space just above the focused frame: its bottom on the frame's top edge, its left
  on the frame's left edge, kept 8 px off the pane's left edge while the frame runs past it but never past its own frame (as a
  sticky header: when the frame shows less of itself than the bar is wide, the bar leaves with it, and near the pane's right
  edge it is cut off, rather than covering a neighbour; 2026-11-15, it was kept inside the pane at both sides),
  28 px tall at every zoom; it renders nothing at Far or
  while the frame is off the pane. Only its buttons take the pointer. Post-plan: it stays docked under the canvas toolbar
  (the toolbar's measured bottom, and the Filters bar's while it is open, so neither covers it) while the frame is on the
  pane but its top is above that, instead of hiding (the literal rule left the board's actions unreachable after Fit, Close or a walk). The final
  review moved it off the title bar: right-aligned there, at Mid it covered a narrow frame's title and owner chip, ran off
  the pane's left edge and caught clicks meant for a neighbour's title. It follows the camera from React Flow's store
  subscription, writing its own transform, never by a render. A board opens 28 px lower than before, its lanes below the
  docked bar, so the bar covers none of the lanes' titles.
- **N10.** Only a secondary-button `contextmenu` opens a menu; `button 0` with ctrl (macOS ⌃-click) keeps the status or type
  pop-up. Every other target's `contextmenu` calls `preventDefault`; a menu with no items is not shown.
- **N11.** Entries as in the table above, minus phase 5's Move/Clone to board. Hidden: what the role or `boardAllows`
  refuses; during a check-in walk New area here, Save view… and jumps are hidden. Post-plan: the frame menu also offers
  **Join check-in** when one runs (Join moved to the decorator, which Far hides); a viewer's canvas menu keeps Save view
  (personal views never answer 403).
- **N12.** Card Delete from the menu is immediate (⌘Z undoes); History opens the editor on its History tab; Highlight
  chain selects the card (a viewer's too: it reads, never writes); Move clone ▸ sends `clone.move` to the lane's top.
- Final review: an open menu owns the keyboard (`data-no-shortcuts`), so N, Delete, ⌘Z, F, V, card-type keys and a walk's
  → / ← / Space stay out of the board and Space or Enter press the focused entry; the frame's Rename is one undo step; a
  dangling link's menu has no Change type or Reverse (the server refuses them); + Board and New board here leave a check-in
  walk's camera alone, and a board that arrives after the canvas opened no longer sends it back to "Loading…".

Known limits (kept from review, user-visible):
- The decorator sits in the 28 px above its frame: where the gap to a frame or an area's title band above is smaller than
  that (frames stacked close, or zoomed out at Mid), it overlaps the bottom of the frame above or the area's title band. Its
  ~590 px can also run past a narrow frame's right edge over the space above a neighbour (never over its title bar, which
  is at the neighbour's own top).
- Docked under the canvas toolbar (Fit board, Fit lane, Close, a check-in walk's lane focus), the decorator covers the
  first lane's title at the frame's left; only the opening view leaves room for it.
- The decorator can show over a board that a pinned roll-up tile replaces.
- Move clone ▸ can land the clone on a card at the lane's top.
- Highlight chain leaves another board's selection in place.
- The Overview fetches roles per canvas, so admin actions appear after the last answer; a second delete within 10 s loses the
  first Undo; a rename blurred away is cancelled.
- The breadcrumb's canvas menu is empty with one canvas.
- Tests: `e2e/menus.spec.ts`, `e2e/overview-menus.spec.ts`, `e2e/canvas.spec.ts`; `bun run demo navigation` records the walkthrough.

### 2.5 Zoomed out: board summary tiles

**Board tile (owner: replaces the miniature).** Past a zoom threshold inside Far, each board's frame drawing gives way to
a read-only summary card of the same footprint (title and admin on top). Zoomed out further, boards in the same area
give way to an **area tile** with the same figures summed (replaces PR 11's group levels, call). This also fixes the
empty view of the screenshot: board tiles need no hierarchy.

Figures per board (owner), worked out in the browser like `rollUp` (nothing stored):
- Cards per **status** (the board's statuses, not only roles): count and % of the board's cards, as a bar each.
- **Internal dependencies** (relations within the board) per type: count and % of all internal relations.
- **External dependencies** (active cross-board links) per type, split **inbound** (other board → this board) and
  **outbound**: count and % of all external links of that board.
- Kept from PR 11: blocked count and the top open goals.
- Clones are never counted (as today); a story map's tile shows stories and released, as today.
- A reserved, empty chart area at the bottom, for later.

Thresholds (call): the board-tile level begins where level 1 begins today (card width 30 px), the area level at 18 px,
both reachable at `MIN_ZOOM`, with the same 10 % hysteresis and 200 ms fade. A pinned level and `View.level` keep working
with the new levels (old saved levels are mapped, left to the builder). Clicking a figure row jumps to the board.

#### As built in UR6 (board tiles)

Where building decided something this section leaves open or says differently. B-numbers are the rulings of
`docs/superpowers/plans/2026-11-13-ur6-board-tiles.md`; nothing is stored, no command, storage or migration changed.

- **B1.** `ROLLUP_BELOW = [30, 18]` px of card width (`src/client/rollup/levels.ts`): board tiles are entered below zoom
  0.135 and left at 0.165, the areas entered below 0.081 and left at 0.099 (10 % hysteresis, 200 ms fade); `MIN_ZOOM`
  0.05 reaches both.
- **B2.** A third view level kind, `{ kind: 'boardTiles' }` (`BOARD_TILE_LEVEL`), beside `boards` and `rollUp`, so every
  stored `rollUp` (any depth, 0 included) keeps meaning Areas with no migration; saving Areas still writes depth 1. MCP
  `save_view.level` takes `"boards"`, `"tiles"` or a number (Areas) and reads back the same. A `boardTiles` level sent with
  extra keys is cleaned to its kind, like `boards`.
- **B3.** A canvas has 0 levels with no drawn board, 1 with boards but none in an area, 2 once an area holds one; the zoom
  never passes them. A pin deeper than the canvas's levels (an Areas pin, or a view's Areas level, on a canvas without
  areas) is capped for display, so the chip reads `Pinned: Board tiles`, and the pin itself is kept: once an area holds a
  board again it takes effect. Removing the last area while Areas shows falls back to board tiles with the usual fade.
- **B4.** At the area level a board outside every area keeps its board tile; below 30 px no frame is drawn unless the
  Boards level is pinned.
- **B5.** Every board with a frame rect gets a tile, the unplaced row included. A tile is read-only, like the area tile:
  only its buttons take the pointer, gestures and keys over it reach the canvas.
- **B6.** A board tile (`src/client/rollup/BoardTileNode.tsx`, figures from `boardTileFigures` in `src/shared/rollup.ts`)
  shows every status in the board's order (zero included) with its count and share of the cards; relations per type with
  a count, shares of all relations; active links with one end on a card it holds, Out (`from` here, the type's name,
  `Blocks`) and In (`to` here, the inverse, `Blocked by`), shares of the board's in plus out; a link whose card at either
  end is gone from a board the browser holds is skipped on both boards' tiles and on area tiles (`liveLinks`); an end
  on a board not held can't be checked and still counts (Blocked skips it too, as it can't tell whether the card is
  open, so every link that blocks is counted).
  `pct` is `Math.round(100 * count / total)`. Blocked, goals open and achieved and the top goals are PR 11's. A story
  map's tile shows Stories and Released only. Clones are never counted.
- **B7.** The area tile keeps its rows per board and its totals by status role, and adds Internal (relations inside each
  board plus active links between two boards of the area) and External Out / In (active links with exactly one end in
  the area), from `areaTileFigures`.
- **B8.** The board tile's panel is the area panel's: screen-sized, at most 360 px and never wider than the tile on
  screen, kept in view by `usePanelPlacement` (`src/client/rollup/panel.ts`, shared by both tiles). Head (title, first
  admin `+N`), Statuses, Blocked and goals, Internal, External, then an empty 96 px chart slot (`board-tile-chart-<id>`,
  `aria-hidden`). A board the browser doesn't hold reads `Not loaded`; a board past the 64-board subscription cap reads
  `Not live` beside its last synced figures (PR 11 F2), and becomes live when the view comes near it.
- **B9.** A board tile's head and its Statuses, Internal, External and Blocked rows jump to the board, landing at 0.2
  with frames drawn (a `boardTile` jump row); a goal row jumps to its lane. A story map's Stories and Released rows and
  the area tile's summed Internal and External rows are plain text: they have no single board to jump to. The area tile's head now lands inside the board-tile band (just above 0.099, clamped
  below 0.135), so it steps in one level; a pinned level steps in with it (`pinOneIn`: Areas → Board tiles → Boards), and a
  jump to a board a pinned tile replaces lifts the pin.
- **B10.** The level chip reads `Boards`, `Board tiles` or `Areas` (`Pinned: …` when pinned); `data-depth` is 1 or 2,
  absent at Boards.
- **B11.** Every canvas with a board now has board tiles below 0.135: specs and demos that drew frames there pin Boards
  or stay at 0.165 or above. `e2e/aggregation.spec.ts` and the aggregation demo moved their area-level zoom to 0.075;
  the link and clone performance specs (`perfl`, `perfc`, whose Fit canvas lands below 0.135) pin Boards at Mid before
  they fit, as the three-board one already did. The world of the aggregation specs is shared in `e2e/aggregation-world.ts`.
- A change between the two tile levels keeps every replaced board hidden (no frame flash) and mounts each tile once per
  crossing. A frame under its tile leaves the DOM once the tile has faded in and comes back once per pass; its Far-layer
  drawing is kept meanwhile (`deriveDrawn`'s `keep`), so nothing is worked out again (`e2e/performance-aggregation.spec.ts`
  counts the mounts).
- Tile nodes (area and board) carry `measured` and an empty `handles` list: without them every new node object of a tile
  (a fade ending, a figure changing) made React Flow mount it once even far off screen, to measure it, and cull it in the
  next frame (found by the crossing test: 16 mounts of an off-screen tile for five crossings).
- The rollupCanvas unit tests for a canvas with no levels were removed: every canvas with a board has board tiles now.

Known limits:
- Each board tile follows the camera from React Flow's store to keep its panel in view, so a pan does work per mounted
  tile; React Flow culls tiles off screen, and the 20-board `perfa` canvas stays inside the frame budget at both levels.
- The chart slot is empty.
- Tests: `e2e/board-tiles.spec.ts`, `e2e/aggregation.spec.ts` (access project), `e2e/performance-aggregation.spec.ts`;
  `bun run demo board-tiles` records the walkthrough on Meridian Freight's `obeya` canvas.

### 2.6 Highlighting chains

**Selection (owner).** Selecting a card (click, as today) highlights the card, everything upstream and downstream over
relations and active cross-board links, **and its clones**: a clone counts as its source card, so selecting a clone
highlights the source's chain and every clone of any card in the chain lights up too.

**Root block and impact (owner).** In the chain, a **root block** is the most upstream card that holds things up: a
card in status `blocked` (call: only that status id, not every `attention` status), or an open card at the blocking end
of an active `blocks` or `needs` link (the end `waitingOn` names as `blocker`). Every card downstream of a root block
over `blocks`/`needs` is **impacted**. Roots get a strong red ring, impacted cards a soft red tint; the rest of the
chain is highlighted normally and everything else dims, as today. In a cycle, every open card of the cycle that blocks
is a root (call).

**Off-screen chain (call).** A small chip near the selection says `Chain: 7 cards on 3 boards · 1 root block` with a
jump to the root block(s), since a root on another board would otherwise be invisible.

Blocked chains across boards were deferred to "side stack S1" in PR 8; this delivers them.

#### As built in UR7 (highlighting chains)

Built as specified, with the departures and known limits listed in the highlighting design's "As built (UR7)"
(`docs/superpowers/specs/2026-11-13-highlighting-design.md`): `chainMarks` in `src/shared/chain.ts` replaced
`canvasChain`, roots and impact are marked at Close, Mid and Far, the chain chip jumps between root blocks and keeps the
selection, and nothing is stored. Demo: `bun run demo highlighting`; tests: `e2e/highlighting.spec.ts`.

## 3. Constraints

- The server is the only writer; every change is logged with an actor; writes are validated and atomic; ids are stable.
- Role checks go through `src/server/auth/authorize.ts` for REST, MCP and the socket, re-checked inside the queue turn.
- Lock order stays: a canvas turn may hold several board queues of its canvas; a board turn never awaits the canvas
  queue. The organisation log (accounts, policies, overrides) must slot in without a cycle.
- All four storage backends and `migrate-storage` carry every new record.
- Meeting gestures never need a dialog; UI text in English; 24-hour times.
- Performance budgets hold first time (no retries) for the existing perf specs, including edge labels and board tiles.

## 4. Delivery

One plan, seven phases, each on its own branch and worktree, landed through the project's `ship-it` skill (call on
order: smallest and most visible first, the access model before anything that depends on roles):

1. **Card faces:** mirror fix and its guard, clone chips, clickable locations.
2. **Link meaning:** sentence menu, inverse names, edge labels, reverse direction.
3. **Access model:** accounts with passwords, no-login removal, organisation/canvas/board roles, open editing and
   restriction, groups removed and migrated, audit log, export, card history, test seed, e2e moved to signed-in.
4. **Navigation:** overview (canvases, Users tab), breadcrumb, + Board on the canvas, board decorator, context menus.
5. **Move vs clone:** cross-board move command, drop pop-up, ⌥-drag clone, context-menu entries, MCP.
6. **Board tiles:** summary tiles and area tiles at Far, figures, level change.
7. **Highlighting:** chains through clones, root block and impact, chain chip.

Phase 3 is the largest and the riskiest (it removes PR 4/5 code and touches every e2e spec); the plan may split it into
3a (accounts, sign-in always on, tests signed in) and 3b (roles, groups removed, audit). Each phase updates the
matching design's "As built" section, `CLAUDE.md`, and records a 4:3 demo with `bun run demo`.

## 5. Left to the builder

Component structure, the exact command and log shapes (move, organisation log, access settings), the decorator's
visual style within the existing look, the context-menu component, edge-label placement, the audit export format
details and test file layout, as long as the behaviour above and the constraints hold.
