# Brainstorm board: design

Date: 2026-11-10. Status: built (see "As built" at the end). Third board type after `main` and `story-map` (PR 10), built on the
board-type contract (`src/shared/boardTypes/api.ts`), linked clones (PR 9) and the story map's release pattern.

## 1. Intent

A board for large idea-gathering sessions, first of all a SAFe PI planning session: stakeholders from every team,
higher management and facilitators in one (physical or remote) room. Everyone puts sticky notes with ideas for
features or work on the board, and can open a sticky to add a description, because it is a digital card.

An agent facilitates alongside the human facilitator. It reads the stickies and proposes groupings: a new card with
its broad interpretation of a set of stickies, with those stickies gathered underneath it. The facilitator approves
or rejects each proposal **for the room**: there is no voting in the app. On approval the stickies leave the board
and live on inside the single card that replaced them, so nothing anyone wrote is lost. Approved cards can be broken
open again.

From the brainstorm board, cards go on to where the work is planned: a story map or a regular (`main`) board. When
the session ends the board is archived, so brainstorm boards don't clutter the canvas, while the record of what was
sent where is kept.

Why it fits the product: the board is an information radiator for a facilitator walking a room through work, with
agents creating and updating cards over REST/MCP. A brainstorm is the step before: it produces that work.

## 2. Terms

When this design was written, **cluster** meant a group-owned set of boards. Phase 3b removed groups and clusters
(only the internal `legacyClusterId` remains), so the clash is gone; the user chose to keep "Theme" (§13). This
feature uses:

- **Sticky**: a card on a brainstorm board, written by a participant.
- **Theme**: an approved card that replaced a set of stickies and holds them inside (`gathered`).
- **Proposal**: a pending theme suggested by the agent (or an editor), not yet approved.
- **Facilitator**: a board admin of the brainstorm board (`Board.access.admins`; the creator to begin with).
- **Session**: the life of one brainstorm board, from creation to archive.

The UI says "Theme" and "Proposal". (Builder's note: the user spoke of "cluster cards"; the rename is to avoid the
clash above, see §12.)

## 3. Goals, non-goals, anti-goals

Goals
- Many people add and edit stickies at once, live, at PI-planning scale (up to ~1,000 stickies). The room may be 50+
  people; what is measured is the existing crowd setup of 20 simulated users (§11). *(My call: 50 is a goal, not a
  proven number in this version.)*
- An outside agent over MCP proposes themes; the proposal is visible on the board and gathers its stickies.
- The facilitator accepts or rejects a proposal without a dialog; ⌘Z undoes either.
- An accepted theme keeps its stickies (text, description, author, notes) and can be broken open again.
- Themes and single stickies are sent to a story map or a main board on the same canvas, leaving a linked clone.
- Ending the session archives the board: off the canvas, read-only, restorable.

Non-goals (this version)
- The server calling a model itself. The agent is an outside MCP client, like every agent today. (User: "for now".)
- Voting, dot-voting, timers, anonymity.
- Themes of themes (nesting).
- Sending across canvases.

Anti-goals (would be a failure even if it works)
- Anyone's sticky silently lost: deleted, overwritten or left behind with no trace.
- The facilitator needing a dialog to accept, reject or send in front of the room.
- The board stuttering under a full room (the 1,000-card p95 < 50 ms budget applies, as everywhere).
- Finished brainstorm boards piling up on the canvas.

## 4. The board

- `Board.type = 'brainstorm'`, registered in `BUILT_IN_BOARD_TYPES` beside `main` and `story-map`, with its state in
  `Board.brainstorm` (proposals, archive record; §7).
- Layout: a free surface. The board has exactly one lane (made by `init`, its header hidden) and no columns; stickies
  are placed freely by x/y. Lane and column commands are not in the type's allowed commands.
- Sticky look: a square note in sticky yellow, title as the main text, author's name small underneath, a description
  marker when there is one. A theme is a larger white card with an accent border, its title, its interpretation
  (description) and "N stickies".
- Created like any board, under the organisation's `createBoard` policy, through `POST /api/boards { type:
  'brainstorm', at? }`: from "+ Board" in the canvas toolbar (a Board / Brainstorm choice) or "New brainstorm here" in
  the canvas menu. The creator becomes its only board admin, the facilitator; more facilitators are added on the
  Access tab as for any board. Its editing rule starts as `everyone` (every member an editor), as for any new board.
  Placed on the canvas like any board (not beside a main board; it isn't tied to one). *(My call; revised after 3b.)*
- Excluded from the zoom-level roll-ups (§PR 11) and from check-in walks. *(My call.)*

## 5. Who may do what

The facilitator is a board admin. Roles are phase 3b's (`src/shared/roles.ts`, `boardRole`): every signed-in user
reads every board; a board admin is `admin`; with editing `everyone` every member is `editor`, with `named` only the
listed editors are; everyone else is `viewer`, and a viewer-kind account is always `viewer`. The rule, as agreed:

| Action | Who |
|---|---|
| See the board | everyone signed in |
| Add a sticky; edit, move or delete **own** sticky; pointer | board `viewer` and up (see below) |
| Edit, move or delete anyone's sticky | `editor` and up |
| Propose a theme, withdraw a proposal | `editor` and up (the agent acts with its token's role) |
| Accept, reject, break open, edit a theme, send, close the session, restore | board admin (facilitator) |

With the default editing rule every member is already an editor. The own-sticky rule matters when the facilitator
sets editing to `named` (so that only named editors can move other people's stickies). Viewer-kind accounts are
**not** included: phase 3b's "viewer accounts change nothing" stands (user's decision, §13). It is done by the board type, not by changing roles: the type declares
which of its commands a board `viewer` may run and on whose cards (`createdBy.by` is that person), and the one guard
(`src/server/auth/authorize.ts`) asks the type for that relaxation, again inside the queue turn. Everything else on
the board needs the normal action. Someone writing a sticky is added to the board's roster as today's writers are.
Sign-in is always on (UR3a). An organisation admin under the emergency override is board admin here as everywhere.

## 6. Proposals (the agent's part)

A proposal is made with `brainstorm.propose { title, description, cardIds, at? }` (MCP `propose_theme`).

- It **gathers** its stickies: in the same change, the member stickies are moved into a tidy block under the
  proposal's card at `at` (or a free spot the server picks near their centre). Their original positions are stored
  in the proposal, so a reject can put them back. (User's choice: option C of the mockups.)
- The proposal is drawn as a white card with a dashed outline around it and its members, marked "Proposed by
  <actor> · N stickies", with the keys to accept and reject on it.
- A sticky is in at most one proposal. Proposing a sticky already in another proposal is refused (400), naming it.
- At least two stickies; themes and sent cards can't be members. *(My call: a proposal of one adds nothing.)*
- While pending, everyone keeps working: members can be edited. Dragging a member **out of the dashed outline**
  removes it from the proposal (it stays where it was dropped). If fewer than two members remain, the proposal is
  withdrawn in the same change. Dragging a sticky into an outline does not add it. *(My calls.)*
- Several proposals may be pending at once; they never overlap: the server places a new proposal's block clear of
  other proposals' outlines.
- `brainstorm.withdraw` (board editor, MCP `withdraw_proposal`) removes a proposal and puts its members back, like reject.

The agent decides when to propose; the board gives it what it needs to read: MCP `get_board` on a brainstorm board
lists stickies (with author and description), proposals and themes, and the board's change stream already lets an
agent follow new stickies. No server-side model, no timer.

## 7. Accept, reject, break open

Meeting gestures, no dialog (the rule in CLAUDE.md):

- The facilitator **selects** a proposal by clicking its card (or Tab cycles through pending proposals, nearest the
  view centre first). Then **Enter accepts** and **Esc rejects**. *(My call on keys; Esc must not also be eaten by
  the selection clearing, see §12.)* Buttons on the proposal card do the same for mouse users.
- **Accept** (`brainstorm.accept { proposalId, title?, description? }`): in one change, a theme card is created where
  the proposal card was, and the member stickies are removed from the board and stored inside it as
  `gathered: Card[]` (full card records: title, description, author, notes, created time). The facilitator can edit
  the theme's title and interpretation like any card, before or after accepting.
- **Reject** (`brainstorm.reject { proposalId }`): the proposal goes, and members still at their gathered spot go
  back to their original positions; a member someone moved meanwhile stays where they put it.
- **Break open** (`brainstorm.breakOpen { themeId }`, board admin): the theme card is removed and its gathered stickies are
  put back on the board as cards with their own ids, laid out around where the theme was.
- A board viewer's own sticky in a proposal: they may drag it out or delete it; the sticky leaves the proposal (and a
  proposal left with fewer than two members is withdrawn) inside that same card change, as part of the card
  command's settle, so a board viewer never runs a proposal command. *(My call.)*
- Every one of these is one undo step for ⌘Z, through the command's inverse, like every other board change.
- Ids stay stable: a sticky keeps its id inside a theme and when broken out again.
- A sticky someone is typing in when it is gathered: the server saves the shared text first (the stage-3 merge),
  then the accept runs; the open card editor closes with a notice "Gathered into theme <title>". *(My call.)*

The theme's card editor shows the gathered stickies as a read-only list (title, author, description, notes).

## 8. Sending to a story map or a main board

The facilitator (a board admin of the brainstorm board) sends a theme or a single sticky. Sending also needs `write`
on the target board, today's rule for cross-board writes. (User's decision: keep it. A facilitator who can't edit a
team board is made an editor there before the session, or a team lead sends.)

- **Send is UR5's move, leaving a clone.** Since UR5 a card can move to another board of its canvas
  (`card.moveToBoard`, planned by `src/shared/cardMove.ts`, written by `BoardStore.applyMove` as one `commitMany`,
  with the target's server-only `card.arrive`, `clone.repoint` on third boards, `link.rehome`, and the undo
  `card.moveBack`). A send is exactly that move from a brainstorm board, plus one thing: the brainstorm board keeps a
  **linked clone** with the card's id where the card was, marked "Sent · now on <board> / <lane>". The undo removes
  the clone and is refused once the card changed on the target, with UR5's message (`Can't undo the move: …`).
  *(Revised after UR5: no second cross-board path.)*
- **To a main board**: drag it onto a lane of a main board on the same canvas, or the card menu's "Send to board ▸"
  (or MCP `move_card_to_board` from a brainstorm board, which sends). From a brainstorm board a drop sends at once:
  no Move / Clone choice is shown (a brainstorm card is never cloned elsewhere), and ⌘Z undoes it.
- **To a story map**: drag it into a column slot; the story map's insert-and-push applies. UR5 refuses moves onto a
  story map (`NO_CARDS_ONTO_STORY_MAP`); a move from a brainstorm board is the one exception, landing in a slot.
- The card **moves whole** (a theme carries its `gathered` stickies along; the target shows them read-only in the card
  editor).
- **The link follows the card.** (User's decision.) When a card sent to a story map is later released to main
  (Release slice), the brainstorm board's clone is repointed to the card's new home on main with UR5's server-only
  `clone.repoint`, in the release's own `commitMany`, so the brainstorm record always points at the live card (archived
  boards too). After that, `planUnrelease`'s existing refusal of a card shown on another board applies; its message
  reads "sent on from brainstorm <board>; its link now points at <main>" when that board is a brainstorm board. *(The
  refusal is my call: it keeps undo simple and honest.)*
- Sent cards are capped by `MAX_CLONES` (500 per board), like released story-map items. *(My call: after themes,
  a session sends dozens of cards, not hundreds.)*
- A theme's gathered stickies are read-only on the target; they can't be broken open there. *(My call.)*
- A sent card can't be proposed, accepted into a theme or broken open on the brainstorm board.
- Board-type consent: brainstorm `transferTo: ['main', 'story-map']`, `cloneFrom: ['main', 'story-map']`,
  `cloneTo: []`; main's consent is `'any'` already; the story map gains `transferFrom: ['brainstorm']` and `cloneTo:
  ['brainstorm']`, and allows `card.arrive`/`card.depart` into a slot.
- A sticky arrives on main with `typeId` null (the plain card) and the board's first status, title and description
  kept. *(My call.)*

## 9. Ending the session: archive

- **Close session** (board decorator, board admin; MCP `close_session`): first shows, in a popover (not a modal), what
  is still on the board unsent: stickies, themes and pending proposals, with a count. The facilitator either sends
  more, or confirms "Archive with N unsent". Pending proposals are withdrawn on archive.
- **Archive** is a new, hidden state, not "unplaced" (unplaced boards are still drawn in a row on the canvas): a
  board-level tombstone `Board.archived: Stamp | null` (`brainstorm.archive` / `brainstorm.restore`, board admin). An
  archived board is not drawn on the canvas (placed or unplaced), is left out of the board lists, the Overview's
  "N boards", MCP `list_boards` (unless asked with `archived: true`), the roll-ups and the 64-board live subscription,
  and is listed under "Archived boards" in the canvas menu, where anyone opens it read-only and its board admin
  restores it (placed again in a free spot). Read-only means for every role, the emergency override included; the
  server's own entries (`clone.noted`, `clone.repoint`, dangling placeholders) still land. *(Builder check.)*
- The archived board keeps its linked clones: it is the record of what was sent where. The owning card's "Also on"
  mark leaves archived boards out. *(My call.)*
- Archive is general enough for any board type, but this design only offers it on brainstorm boards. *(My call:
  keeps the change small; other types can adopt it later.)*

## 10. MCP

One `brainstormSchema.ts` + `brainstormTools.ts` pair, as for the story map:
`create_brainstorm`, `propose_theme`, `withdraw_proposal`, `close_session` (sending is UR5's `move_card_to_board`,
which sends when the source is a brainstorm board), and `get_board` gains a
brainstorm section (stickies, proposals with members, themes with their gathered stickies). Accept, reject and break
open are **not** MCP tools: approval is the facilitator's, in the room. *(My call; the user said the agent proposes,
the group approves.)* Agents can't pass for people (`passesForPerson`), as everywhere.

## 11. Constraints

- The server is the only writer; every change is logged with an actor; writes validated and atomic; ids stable.
- New writes are checked by the type (`checkWrite`, `settle`, `validate`); replay runs `apply` only.
- Performance: 1,000 stickies with proposals pending, 20 people adding and dragging, p95 frame < 50 ms at every zoom
  level; a `perfb` performance spec, never retried. Far zoom uses the light rendering as elsewhere.
- Everything on the four storage backends and through `migrate-storage` (`Board.brainstorm`, `Board.archived`,
  `Card.gathered`).
- English, 24-hour times.

## 12. Left to the builder

- Data shapes of `Board.brainstorm`, the proposal record and `Card.gathered`, and whether `gathered` is allowed on
  main and story-map cards through the contract or core.
- How the board type declares the own-sticky rule to `authorize.ts`, keeping one guard and the in-turn re-check.
- Gathering layout (block shape, spacing) and the free-spot search for proposals and broken-open themes.
- Enter/Esc wiring against existing shortcuts (Esc closes popovers today); if they clash, pick other single keys and
  show them on the proposal card.
- Tests: unit tests for the commands and inverses; `e2e/brainstorm.spec.ts` on the access project (a board viewer writes
  own sticky only, propose → accept → break open → undo, send to main and to a story map, close and restore);
  `bun run demo brainstorm`.
- Whether this lands as one PR or two (board, proposals and themes; then send and archive).
- History lines for the new commands (`src/shared/history.ts`) and the new card marks' variants in
  `e2e/card-faces.spec.ts` (the card-faces rule).

## 13. Questions answered after rebasing onto UR1–UR5

1. Viewer-kind accounts (phase 3a/3b: "viewer accounts change nothing") may **not** add stickies on a brainstorm
   board. (User's decision, 2026-11-13.)
2. The UI keeps "Theme", although clusters are gone. (User's decision, 2026-11-13.)

## As built

Where building decided something the sections above leave open or say differently. The calls above stand; the rulings
below qualify or complete them. R-numbers are the plan's review rulings.

### Rulings that changed a call or a rule

- **The own-sticky rule lives in `src/server/auth/ownSticky.ts`** as `mayWriteCard` (R1), reached through the board
  type, so `authorize.ts` stays the one guard and the in-turn re-check still catches a demotion. The actor is optional
  on it; MCP writes need `write` (no own-sticky path for an agent); an undo of an own sticky's delete that had relations
  needs `write`. The own-sticky path is narrow (R6): `card.update` with keys inside {title, description}; create and
  move only in lane `ideas`, in no column, with no relations.
- **Stickies carry no status (R10, the user's decision).** The type has no `card.setStatus` and no `card.toggleDone`;
  ⌥-click and ⌃-click do nothing on a sticky. A sent sticky arrives with the target board's first status and a null
  `typeId`.
- **Look and size.** A sticky and a theme are classes on the card face (R7: `.card.face.sticky`, `.card.face.theme`).
  A theme keeps the normal card size (R8, §4 said "larger"); a white face with an accent border marks it. A brainstorm
  board has no value column: its header width is 0 and the header has no resize edge.
- **Proposal keys (R9).** Enter accepts and Escape rejects the selected proposal; Tab cycles the proposals only when
  one is selected or the canvas pane has focus, so it never takes Tab from a text field.
- **A send prunes before it moves (R11).** The send is logged as `[prune…, move]`, so ⌘Z restores the proposals the
  send trimmed. The undo matches its restores against that send's own logged inverse (R12, `sendRestores`): a proposal
  comes back only if it is still exactly as the send left it, otherwise only the card comes back. Undoing a send onto a
  story map puts the pushed stories back, top first per column, stopping at the first story moved since (a text edit
  does not stop it). Redo of a reject's undo is logged as a withdraw.
- **Every board showing a released story as a clone is repointed** when the story map releases it (§8 names the
  brainstorm boards; in practice only they can hold such a clone).
- **Archive (R13).** An archived board leaves the canvas and frees its spot; a restore places it again, in its old spot
  if that is free, else at the end of the unplaced row and outside every area, with a server-built `canvas.placeBoard`
  in the same commit. A bare restore from the canvas menu only lifts the archive; ⌘Z of an archive also restores the
  proposals it withdrew and must match the logged archive. `?archived=1` and MCP `list_boards { archived: true }` list
  archived boards beside live ones; a canvas delete still counts them.
- **"Archive with N unsent"** counts stickies plus themes; pending proposals are listed as withdrawn but not counted.
- **Opening an archived board** shows a read-only list of its stickies and themes in the Archived boards popover, not
  the board itself. *(Open for the user to rule on.)*
- **Roll-ups.** A brainstorm board keeps its own board tile with zero figures and adds nothing to area rows, totals or
  the other roll-ups. Canvas commands (place, unplace, areas, views) are not refused for an archived board; a view
  that targets one reads "unavailable".
- **Performance.** A card is a 3D box only once it has been flipped (the first flip builds the back): each hidden
  backface was its own compositor layer. This is what keeps 1,000 stickies inside the budget on `perfb`.
- **Archive and restore stand alone (R14).** `brainstorm.archive` and `brainstorm.restore` are refused inside a new
  batch (`cannot be part of a batch`), so a restore always goes through the store's re-placement and two frames never
  share a spot. Replay still takes a logged entry as it is.
- **A send's undo and a withdrawn proposal (R14).** The undo restores a proposal the send trimmed only while every
  member that remained is still inside the proposal's outline; otherwise it is the bare `card.moveBack`, so the settle
  pass never appends a prune to it and the logged entry keeps a shape replay accepts.
- **A viewer's own-sticky undo restores a pruned proposal (R14).** A board viewer who drags their own sticky out of a
  pending proposal, or deletes it, gets the settle pass's prune with it; the ⌘Z of that is `[restoreProposal, card.move]`
  (or `card.restore`). The own-sticky rule admits such a restore only when the latest logged removal of that proposal
  is a `brainstorm.prune` in an entry written by that person, and every sticky it pruned is one of their own that the
  same batch moves or restores (R15: a withdraw, a reject, or anyone else's prune is never theirs to reverse). The
  restore moves nothing, keeps the proposal's present members, and any other member it adds back is still inside the
  outline (one that stayed when the prune withdrew the proposal); the payload stays pinned to that prune's logged
  inverse. The guard reads the board's log for this (`mayWrite`'s `changes`). Their redo of it needs `write`. Agents
  and viewer-kind accounts still never get the rule.
- **Themes are the board admin's (R14, §5).** `card.update`, `card.move` and `card.delete` of a theme, and the
  `card.restore` that undoes a deletion of one, batches included, need `manageBoard` (the type's `adminWrites` hook,
  `themeWrite`, asked before the queue and in the turn); shared typing in a theme's card modal asks the same. The client
  does not let a non-admin drag a theme, hides its Delete and opens its modal read-only.

### Where it lives

Type: `src/shared/boardTypes/` (the `brainstorm` type; `Board.brainstorm`, `Board.archived`, `Card.gathered`);
commands `brainstorm.propose`, `withdraw`, `reject`, `restoreProposal`, `prune`, `accept`, `unaccept`, `breakOpen`,
`regather`, `archive`, `restore` (`src/shared/brainstorm.ts`; `prune` is the settle pass's, the restores and
`unaccept`/`regather` are undos matched against the log). Client: the proposal outline and
card, theme count and break-open menu entry, "Send to board ▸" (the story map's columns stand where lanes would),
`close-session`, the Archived boards list in the canvas menu and the `sent-<cardId>` mark ("Sent · now on <board> /
<lane>"). MCP: `create_brainstorm`, `propose_theme`, `withdraw_proposal`, `close_session`; `get_board` shows the
brainstorm section; sending is `move_card_to_board`. Tests: `e2e/brainstorm.spec.ts` (access project), the brainstorm
variants of `e2e/card-faces.spec.ts`, `e2e/performance-brainstorm.spec.ts` (canvas `perfb`, 1,000 stickies); `bun run
demo brainstorm` records the walkthrough (`e2e/demo/brainstorm.demo.ts`).

### Known limits

- A client that is not subscribed to a board when it is archived keeps its frame until the board comes into view (past
  the 64-board cap: until a reload).
- Redo right after ⌘Z of an archive can race the board's remount (the REST fallback covers only restore).
- About 300 overlapping mounted cards in a Mid view still sit near 50 ms p95 on a ⌘-wheel zoom, on any board type.
- The archived refusal is the type's `checkWrite`, which is skipped for commands without an inverse (today only the
  server-written ones, which §9 wants to land anyway).
- The Postgres backend tests were not run during development (no `TEST_POSTGRES_URL`).
- Pre-existing on main (UR5): the file store's log replay refuses a settle batch holding `card.moveToBoard` (for
  example together with `valueCard.setAchieved`).
