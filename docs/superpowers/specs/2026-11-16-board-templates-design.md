# Board templates and the Act & Respond routine — design

Date: 2026-11-16. Status: draft for the owner's approval.

## 1. Intent

Several management teams, each with its own board, run Obeya's **Act & Respond** routine (Leading with Obeya, routine card
V03-23): 30 minutes, 2 or 3 times a week, MT plus a facilitator. Agenda: **Check-in** (everyone present? what do we do
better this time, see last retro) → **Inbox** (new problems and requests, hung up before the session; each owner explains
their own card; every card ends in an action or a decision) → **Ongoing actions** (an update per person) → **Important
context** → **Closure** (list your own actions and decisions and make sure they are on the board; what should others know
and how do we tell them; one retro point). Rule at the wall: no more than 2 minutes of content per item.

Nothing in that routine needs board rules that today's `main` board lacks, so **no new board type**. The decision taken
with the owner: **board types define behaviour and constraints; templates sit on top of a board type and preset a board's
setup** (lanes, columns, statuses, card types, fields, settings). A template is copied once into a new board.

What is missing, and what this design adds:

1. **Board templates**, stored per organisation, with built-in ones shipped in code; Act & Respond is the first.
2. **Required fields** per card type, a board setting the server enforces.
3. **A due-date field** per board and an **Overdue** mark.
4. **A configurable check-in walk**: an opening stop, lanes walked card by card or **one stop per person**, a closing
   stop, and a soft **timebox** per step.
5. **Owners from the organisation's accounts**: anyone with an account can own a card; the board's people list grows
   with them.
6. **The outcome strip**: in the walk, one key turns an Inbox card into an Action or a Decision, recording the outcome
   text and the owner, without a dialog.

Everything except the template content is generic: any board can use required fields, a due date, a walk setting or
outcome keys.

## 2. Goals, non-goals, anti-goals

**Goals**
- An MT gets a working Act & Respond board in one step, and every MT starts from the same setup.
- An MT that refines its board can turn it into a template for the next team (organisation admin).
- In the room, every Inbox card can end in an action or a decision whose text and owner are recorded, by keyboard, in
  seconds, as one undo step.
- An Action or Decision without an owner and an outcome cannot be made, from any surface (UI, REST, MCP).
- The ongoing-actions round takes one stop per person.

**Non-goals**
- A new board type. Escalation between MTs (they sit side by side; clones and cross-board links already serve, subject to
  roles). Templates that stay linked to their boards (copy on create; we only record the source). A shared walk
  position (the walk stays local to each client, as today). A meeting scheduler or a cadence on the board. Templates for
  story maps and brainstorm boards (v1 is `main` only: `initBrainstorm` replaces lanes and columns, so a brainstorm
  template needs its own merge rules).

**Anti-goals** (failure even if it works)
- Anything in the room that needs a dialog or the mouse (rule: meeting interactions never need a dialog).
- Existing boards walking, validating or looking different because this shipped. Absent settings mean today's
  behaviour.
- A template change silently altering existing boards.
- Required-field rules that break a running board when switched on, or refuse an undo.
- Breaking the 1,000-card budget (the Overdue and Incomplete marks are new card marks).

## 3. Constraints

- The server is the only writer; every change lands in a log with an actor. Templates are organisation data: their
  changes go to the **organisation log** (`src/shared/org.ts`), written in one backend call with the record, like
  tracker connections.
- All four storage backends and `migrate-storage` carry templates (`exportAll`/`importAll`).
- One guard (`src/server/auth/authorize.ts`) for REST, MCP and the socket.
- Nothing on a card's front shows on its back: new marks add a variant of `expectNoFrontOnBack`.
- English UI, 24-hour times.

## 4. Approaches considered

1. **Templates stored in the organisation** (chosen by the owner): built-ins in code, organisation templates in accounts
   storage with the organisation log; managed by the organisation admin; usable from REST, MCP and the "+ Board" flow.
   Most work (migration on every backend, a screen, MCP tools), but MTs can evolve their own setup without a deploy.
2. **Templates as files on disk** (`--templates <dir>`, like `--card-types`): no storage migration, no management UI, but
   only someone with server access adds one, and "Save as template" becomes "export JSON, ask ops".
3. **"New board like this one"** (copy another board's setup): least work, but a fresh organisation has nothing to start
   from, there is no catalogue, and the source is accidental.

Also rejected earlier: an **Act & Respond board type** (its rules are `main`'s; a type would split filters, roll-ups and
sync for nothing), and **linked templates** (merge work on every board; copy on create keeps it possible later because
the board records its source).

## 5. Design

### 5.1 Templates

**Record** (`src/shared/templates.ts`):

```ts
interface BoardTemplate {
  id: Id;                 // org templates: 'tpl-…' generated; built-ins: fixed ids, reserved (see below)
  name: string;           // 1–80 chars, unique per organisation, case-insensitive (built-ins included)
  description: string;    // ≤ 2,000 chars
  boardType: 'main';      // v1: main only (brainstorm's init replaces lanes and columns; later)
  version: number;        // 1 on create, +1 on each setup replacement
  setup: TemplateSetup;
  builtIn?: true;         // set only on built-ins, never stored
  updatedAt: string; updatedBy: Actor;   // org templates only
}
type TemplateSetup = {
  description: string;                       // the new board's description
  statuses; doneStatusId; types; fields; relationTypes;   // as on Board
  zones: Zone[];                             // columns, with their icons and tints
  lanes: { id: Id; title: string; height: number }[];     // no value cards (they are goals, content)
  widgets?: Widget[];                        // only those without valueCardId
  incomingLinks?; requiredFields?; dueFieldId?; walk?; outcomes?;   // settings, sections 5.2–5.5
};
```

Not in a template: cards, relations, value cards, people and agents (team-specific), access (the creator becomes board
admin, as today), views, tracker connections, `clones`, check-in state. **No starting cards** (owner-approved call: the
agenda and the 2-minute rule go in the board description).

**Ids.** Lane, zone, type, status and field ids in a template are kept as they are on the new board; settings refer to
them, so nothing needs remapping. (These ids are unique per board, not globally; the builder confirms this holds for
lanes and zones, and remaps with one id map if it does not.)

**Built-ins** live in `src/shared/templates/` (`actAndRespond.ts`, section 6) and are listed before organisation
templates. Their ids start with `builtin-`; an organisation template can never take such an id. A built-in's `version`
changes when its content changes in code.

**Board provenance.** `Board.template?: { id, version, name }`, set once at creation, never changed by any command
(`config.update` refuses it). Board creation writes no log entry, so the provenance is shown from `Board.template` in Board settings (see "As built in PR 1").

**Creating a board from a template.** `POST /api/boards` takes `template: <id>` (and `type` must then be absent or
equal to the template's `boardType`). `BoardStore.create` builds `createBoard(id, title)`, overlays `setup`, then runs
the type's `init` and `validateBoard` plus the type's `validate` as today; a template whose setup no longer validates
answers 400 `template "<name>" is invalid: …`. Same authorisation as today (`createBoard` policy on the canvas). Board
creation writes no log entry; provenance is `Board.template` (see "As built in PR 1").

**Saving a template.** From a board: `POST /api/templates { fromBoard, name, description }` copies the board's setup
(the fields of `TemplateSetup`, widgets without a value card) into a new organisation template. **Organisation admin
only** (403 otherwise); the board must be a `main` board. Replace: `PUT /api/templates/:id { fromBoard }`
(version +1). Rename / describe: `PATCH /api/templates/:id { name?, description? }`. Delete: `DELETE /api/templates/:id`.
No undo (organisation data, like tracker connections); every change writes an organisation log line:
`template.set { templateId, name, version }` and `template.remove { templateId, name }`. Built-ins answer 409 to every
write. `GET /api/templates` (anyone signed in) lists built-ins then organisation templates, each with `name`,
`description`, `boardType`, `version` and a short outline (lane titles, type names); `GET /api/templates/:id` returns
the setup.

**Storage.** New record kind following tracker connections: `AccountStorage.getTemplate/listTemplates/putTemplate(t,
log)/deleteTemplate(id, log)`; migration 8 `board_templates(id PK, state TEXT JSON)` for SQLite and Postgres (Supabase
rides on Postgres); `templates.json` in the file backend; `AccountsExport.templates`; contract tests in
`accounts-contract.ts`; `migrate-storage` through the export. `template.set`/`template.remove` added to `OrgEvent` and
`EVENT_TYPES`.

**MCP.** `list_templates`, `get_template`, `save_template { board, name, description }` (organisation admin),
`remove_template`, and a new generic **`create_board { title, canvas, template?, type? }`** (today only
`create_story_map` and `create_brainstorm` create boards).

**Client.**
- `NewBoardForm` (`src/client/toolbar/NewBoardButton.tsx`), used by "+ Board" and "New board here", gets a template
  choice: **Blank** (default) and the templates, each with its outline on hover/focus.
- Overview gets a **Templates** tab for the organisation admin (next to Users, `/?tab=templates`): list, rename,
  describe, delete (with a confirm, no undo). Replace is done from Board settings (see "As built in PR 1").
- Board settings: **Save as template…** for the organisation admin (name, description; or "Replace <template>").

### 5.2 Required fields

**Setting.** `Board.requiredFields?: Record<typeId, RequiredKey[]>`, `RequiredKey = 'owner' | 'field:<fieldId>'`;
read through `requiredFieldsOf(board)`. Patchable through `config.update` (`manageBoard`, like other settings).
Validation: the type and field exist; removing a field or type that a rule names is refused (`field "Outcome" is
required on "Action"; remove the rule first`), mirroring `checkConfigReferences`.

**Check** (new writes only: the `ctx.settle` branch of `applyCommand`, never replay), **once per command as sent**: a
`batch` is judged as a whole, comparing the board before the batch with the board after it, so a batch that creates an
Action and then fills its fields passes. For each card the command creates or changes:
- created as, or changed into, a type with rules → every required key must be filled (`owner` not null; the field not
  null, not blank after trimming);
- otherwise → no required key that was filled before may be emptied.

Refusal: `invalid` (400): `an "Action" card needs Owner, Outcome and Due date`. Role checks answer first.

**Exempt** (written anyway; the card shows Incomplete): inverse steps (undo and redo never fail on this rule), server-only
arrivals (`card.arrive` from a move or a story-map release), and tracker runs (one unassigned issue must not refuse a
whole sync; **my call, a change from what was said in the conversation**, where tracker sync was listed as checked).

**Incomplete mark.** A card of a type with rules and a missing required value shows `incomplete-mark-<cardId>` (a small
"Incomplete" chip naming the missing keys on hover) on its front at Close and Mid; nothing at Far. Switching a rule on
therefore never breaks a board: old cards are marked, not refused, until someone fills them.

**UI.** In Board settings → Types, each type gets "Required: Owner, <fields…>" as checkboxes. The card editor marks
required inputs and refuses Save with the server's sentence.

### 5.3 Due date and Overdue

`Board.dueFieldId?: Id` names a `date` field (validated). A card is **overdue** when its status role is `open` or
`attention` and its due date is before today (the viewer's local date). Mark `overdue-mark-<cardId>` ("Overdue", in the
attention colour) on the front at Close and Mid; nothing at Far. Board settings → Fields: "Due date field" select. Not in
this design: an Overdue filter (left for later).

### 5.4 The check-in walk

**Setting.** `Board.walk?: WalkStep[]`, read through `walkOf(board)`; absent means today's walk (every open lane, card by
card, in lane order) so existing boards don't change.

```ts
type WalkStep =
  | { kind: 'opening'; latestFrom?: Id /* laneId */; timeboxSec?: number }
  | { kind: 'lane'; laneId: Id; by: 'card' | 'owner'; timeboxSec?: number /* per stop */ }
  | { kind: 'closing'; shareFieldId?: Id; retroLaneId?: Id; retroTypeId?: Id };
```

At most one opening (first) and one closing (last); a lane at most once; lanes not listed are not walked; a closed lane
in the list is skipped as today. Validated in `validateBoard`; deleting a listed lane drops it from the walk in the same
change (the builder may instead refuse it like widgets do; either is fine, state which).

**Stops.** `WalkPos` grows: `{ kind: 'opening' } | { kind: 'lane', laneId, cardId | null } | { kind: 'person', laneId,
ownerId | null } | { kind: 'closing' }`. `checkin.ts` keeps one stop model for all (`allStops`, `nextStop`, `prevStop`,
`resolveStop`, `walkProgress`), with `checkInOrder` unchanged for card-by-card lanes.

- **Opening**: a panel in the check-in bar: "Last retro point: <title>" (the newest card of `latestFrom`), and the
  question "What do we do better this session?".
- **By person**: one stop per owner with open cards in the lane, ordered by the board's people order then name; a final
  **Unowned** stop if any. The stop reads `Dana · 4 actions · 1 overdue` and dims the lane's other cards (the existing
  dim treatment) with hers ordered overdue first. **↓ / Enter** steps into her cards (card stops in `checkInOrder`), **↑
  / Esc** back to her stop; **→ / Space** goes to the next person.
- **Closing**: a panel with (1) **Agreed this session**, per owner: the cards whose type changed into an outcome type
  (5.5) or that were created as one since the session started, read from the change log the way the summary is; (2)
  **Tell others**: cards changed this session whose `shareFieldId` is filled; (3) a one-line **Retro point** input that
  creates a card of `retroTypeId` in `retroLaneId` (Enter; one undo step). Then **End check-in** shows today's summary.

**Timebox.** Per stop, if `timeboxSec` is set: a small timer in the check-in bar starting when the stop is entered;
amber at the limit, never advancing by itself. Local to the client, like the walk. On a by-person lane the time is per
person: stepping into that person's cards keeps the person's timer running and they are not timed separately.

**UI.** Board settings gets a **Check-in** tab: the steps as an ordered list (add opening/lane/closing, by card or by
person, timebox), and the outcome keys (5.5).

### 5.5 The outcome strip

**Setting.** `Board.outcomes?: OutcomeDef[]` (at most 4):

```ts
interface OutcomeDef { key: string /* one letter */; label: string; typeId: Id; laneId: Id; statusId?: Id;
                       textFieldId: Id; dueDays?: number[] /* chips, first preselected */ }
```

Keys must not clash with each other, with status keys, or with the walk's own keys (the builder lists the keys in use
during a check-in and refuses those in settings).

**Behaviour.** During a check-in, on the walked card (a card stop), pressing an outcome key opens a strip **inside the
card** (rendered by `CardNode`, the pattern of the front chips, not a floating pop-up), with:
- the outcome text (`textFieldId`), focused, one line;
- **Owner**: **Tab** moves to it; typing filters the owner candidates by name (type-ahead), ↑/↓ choose, Enter or Tab
  picks; prefilled with the card's owner if any (letters typed in the text input never pick an owner);
- **Due** (only when the target type requires `dueFieldId`): chips from `dueDays` (`+2d`, `+1w`, `+2w` for Act &
  Respond, keys 1–3, `+1w` preselected) plus typing a date;
- exactly the inputs the target type's required keys need, so the strip and the server rule never disagree. **Enter**
  is disabled until they are filled; **Esc** closes and writes nothing.

Enter sends **one batch** (one log entry, one undo step): `card.update { typeId, owner, fields }`, `card.move` to
`laneId` (placed with `defaultPlace`), and `card.setStatus` when `statusId` is set. The card keeps its title (the
problem). History must read as one line, e.g. `Action agreed: "Renegotiate Rotterdam lane rates" · owner Dana · due
26 Nov`: the batch carries an optional `label` for history (the builder adds it if batches have no such field; else
`describeEntry` recognises the pattern). The check-in summary counts it as a status change as today.

Outside a check-in the keys do nothing (the card editor and menus already change type, lane and fields).

### 5.6 Owners from the organisation's accounts

Owner's decision: anyone with an account in the organisation can be made owner, without having opened the board.

- **Server.** A new write that sets `owner: { kind: 'person', id }` to an account not yet in `board.people` adds that
  person to `board.people` (`id`, name from the account, initials derived as on sign-in) **in the same change**, on new
  writes only (the settle pass), so undo removes both. Allowed when the account exists and is not disabled; any kind
  (member or viewer: owning an action is not editing). Anything else stays refused by `checkRosterEdit` as today:
  adding a person by hand to the roster, renaming one, or an invented id. Applies to REST, MCP and the socket alike, and
  to every board, not only templated ones.
- **Client.** The owner pickers (the card editor, the outcome strip) offer the board's people first, then every other
  account from `GET /api/people` (`usePeople`, `src/client/settings/PeoplePicker.tsx`), by name.
- **MCP.** The card tools accept an account id (or e-mail, resolved through `list_people`) as owner.
- **The person round** lists everyone holding an open card in the lane, so assignees appear without ever opening the
  board.

## 6. The Act & Respond template (built-in, `builtin-act-and-respond`, board type `main`)

- **Description**: the agenda, the rhythm (30 minutes, 2–3× a week) and the 2-minute rule, in a few lines.
- **Lanes**: Inbox · Actions · Decisions · Context · Retro.
- **Statuses**: New (open, key 1), Ongoing (open, 2), Blocked (attention, 3), Done (done, 5).
- **Card types**: Problem, Request, Action, Decision, Context, Retro point.
- **Fields**: Due date (date), Outcome (text), Share with (text).
- **Required**: Action → Owner, Outcome, Due date. Decision → Owner, Outcome.
- **Due date field**: Due date.
- **Walk**: Opening (latest from Retro) → Inbox by card, 120 s → Actions by person, 120 s → Context by card → Closing
  (share: Share with; retro: Retro lane, Retro point type). Decisions and Retro are not walked.
- **Outcomes**: `A` Action → Actions, Ongoing, due chips +2d/+1w/+2w; `D` Decision → Decisions, Done.
- **Columns, widgets**: none.

## 7. Delivery (stacked PRs)

1. **Templates**: record, storage on every backend + migration 8 + migrate-storage, organisation log, REST, MCP
   (`create_board` included), "+ Board" picker, Templates tab, Save as template; Act & Respond v1 with what exists then
   (lanes, statuses, types, fields, description).
2. **Required fields + Incomplete mark + owners from the organisation's accounts** (+ Act & Respond v2 with its rules).
3. **Due date + Overdue mark** (v3).
4. **The walk setting**: opening, by person, closing, timebox, Check-in tab (v4).
5. **The outcome strip** (v5), then `bun run demo act-and-respond`.

Each PR keeps existing boards unchanged. PRs 2, 3 and 5 touch the card front (card-faces mirror variants for each new
mark) and PRs 2–5 the client's rendering, so they run the `performance` project.

## 8. Tests

- Unit: template setup copy and validation, built-in validity (every built-in builds a valid board), required-field
  rule (create, retype, clear, exemptions, undo), `walkOf` default equals today's walk, stops for each step kind,
  overdue predicate, outcome batch and its inverse, history lines.
- Storage: accounts contract tests for templates on file, SQLite and Postgres; `migrate-storage` carries them.
- REST/MCP: authorisation (organisation admin for template writes; 409 on built-ins), `create_board` with a template.
- e2e (access project): `e2e/templates.spec.ts` (create from template, save as template, Templates tab),
  `e2e/act-and-respond.spec.ts` (a full session by keyboard: opening, an Inbox card to an Action and one to a Decision,
  the person round, closing with a retro point, undo of an outcome), card-faces variants for Incomplete and Overdue.

## 9. Left to the builder

File layout inside these modules; the exact look of chips, the strip and the panels (follow the existing card and
check-in bar styles); how the template picker shows outlines; id remapping if lane/zone ids prove global; whether
deleting a walked lane drops or is refused; the batch `label` mechanism; key choice for stepping in and out of a person
stop if ↓/↑ already mean something in check-in.

## 10. Calls made without the owner (check these)

- No starting cards in templates; the agenda lives in the board description.
- Templates carry lanes but not value cards, people, views or access.
- Organisation templates are written only by the organisation admin; anyone who may create a board may use one.
- Tracker runs, server-only arrivals and undo are exempt from required fields (marked Incomplete instead).
- Overdue uses the viewer's local date; no Overdue filter yet.
- The person order in the round is the board's people order.
- Due chips +2d/+1w/+2w with +1w preselected.
- Any account kind (member or viewer, not disabled) can be made owner.
- Story-map and brainstorm templates are out of v1.
- Required fields are checked once per command as sent (a batch as a whole).
- Owner in the strip: Tab, then type-ahead by name (not one-key initials as first sketched: letters would clash with
  the text input and initials collide in a team).
- On a by-person lane the timebox is per person.

## As built in PR 1

- Board creation writes no log entry, so provenance is `Board.template` only, shown in Board settings as
  `Created from template "<name>" (v<n>)`. Section 5.1's mention of a history entry is superseded by this.
- `POST /api/boards` checks the `createBoard` policy before resolving the template, so a caller who may not create
  boards gets 403 before any 404 for an unknown template.
- Replace is done from the board's "Save as template..." dialog (Board settings), not from the Templates tab.
- Template writes record the actor like board writes: a personal-token call is an agent on its owner's request.
- MCP `create_board` has no `type`; ids default to the title's slug with `-2`, `-3`... on a clash.
- Templates also carry the board's `layout` (header and content width); a template stored without one leaves the new
  board's default layout.
- Template writes (save, replace, update, remove) are serialised in the service through one promise-chain queue, so
  overlapping writes cannot write a version backwards or take the same name twice; a failed write does not block later ones.
- Storage never keeps `builtIn`; the template size limit counts JSON characters.
