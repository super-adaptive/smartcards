# Cross-board relations (PR 8, #17)

Status: designed on 2026-11-08 for PR 8 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 7
(`canvas/07-board-types`). It fills the `links` slot that `2026-11-05-canvas-of-boards-design.md` left empty, and builds
on the roles design (`2026-11-07-roles-design.md`, its "As built in PR 5" included) for who may do what, the views design
(`2026-11-07-views-design.md`, "As built in PR 6") for how a canvas-doc command, its needs and its undo work, and the board
types design (`2026-11-08-board-types-design.md`, call 14 and "As built in PR 7") for cross-board consent. Ticket: #17.
Nobody was available for questions; every open point is decided under "Calls made by the designer" with why and what it
costs if wrong, and marked **(call N)** where it is used.

## Intent

Today a relation joins two cards of one board. Teams on one canvas depend on each other: Payments' card "Refund API"
needs Platform's card "Idempotency keys". PR 8 lets a typed relation run between cards on two boards of the same canvas.
Inside your own team it works as a relation does today. Towards another team's board, that board decides: links are taken
at once, or wait for one of its EDITORs, or for one of its ADMINs. A waiting link is drawn dashed; the board it waits on
lists it as a request; approving or rejecting it is logged and arrives live everywhere.

Nothing about relations inside one board changes: `Relation`, `relation.add/remove`, the board's own relation types and
the board log stay as they are. A cross-board relation is called a **link** in code and in this design; the UI calls it a
"link to another board" where the difference matters and a relation everywhere else.

## The model

```ts
// src/shared/links.ts
interface CardRef { boardId: Id; cardId: Id }                     // the roadmap's shared reference shape
type LinkState = 'active' | 'pending' | 'rejected';
type IncomingLinks = 'open' | 'editor' | 'admin';                 // a board's setting (call 5)
interface CanvasLink {
  id: Id;
  typeId: Id;                                                      // one of LINK_TYPES (call 2)
  from: CardRef;
  to: CardRef;
  state: LinkState;
  /** The end of the person who asked, where they may write; the other end is the one that consents (call 4). */
  askedFrom: 'from' | 'to';
  /** What the consenting board asked for when the link was made; null when it was active at once (call 6). */
  approval: 'editor' | 'admin' | null;
  createdBy: Stamp;                                                // the actor and time of its link.add
  decidedBy: Stamp | null;                                         // the latest link.decide; null while pending
}
const LINK_TYPES: readonly RelationTypeDef[];                      // blocks, needs, relates-to (call 2)
const LINK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_LINKS = 500;                                             // per canvas, every state (call 13)
function incomingLinksOf(board: Pick<Board, 'incomingLinks'>): IncomingLinks;   // board.incomingLinks ?? 'editor'

// src/shared/canvas.ts
interface CanvasDoc { /* … */ links: CanvasLink[] }                // in the order they were added
// src/shared/types.ts
interface Board { /* … */ incomingLinks?: IncomingLinks }          // absent: 'editor'
```

- `LINK_TYPES` is a frozen copy of `DEFAULT_RELATION_TYPES` (same ids, names, colours and lines), so a "Blocks" link looks
  like a "Blocks" relation on a board that kept the defaults. It is not stored and no command edits it **(call 2)**.
- `readCanvasDoc` reads a doc without `links` as `[]`, so every doc PRs 1–7 wrote opens unchanged; `createCanvasDoc` writes
  `links: []`. The `CanvasLink = never` placeholder of the stage-4 design is replaced by the type above.
- `validateCanvasDoc` appends `linkErrors(doc)`: ids match `LINK_ID` and are unique; at most `MAX_LINKS`; `typeId` is one of
  `LINK_TYPES`; each `CardRef` has string ids, the board id matching the board id rule; `from.boardId !== to.boardId`;
  `state`, `askedFrom` and `approval` are of their enums; `approval === null` only with `state: 'active'`; `decidedBy` is
  null when `pending` or when `approval` is null, and a stamp otherwise; `createdBy` is a stamp. Whether an end's board or
  card exists is **not** an invariant of the doc: it is checked when a link is asked for and when it is approved, never
  after **(call 16)**.
- `validateBoard` accepts `incomingLinks` absent or one of the three values. `config.update` may patch it (the `Pick` of
  its patch gains `incomingLinks`); like every non-`layout` key it needs `manageBoard`, so it is the board ADMIN's
  **(call 5)**. Absent means `'editor'`; nothing rewrites stored boards.

### Ends that are gone

```ts
type LinkEnd =
  | { kind: 'card'; board: Board; card: Card }
  | { kind: 'card-gone'; boardId: Id; cardId: Id }                 // the board is on the canvas, the card isn't
  | { kind: 'board-gone'; boardId: Id; cardId: Id };               // the board isn't on this canvas (or doesn't exist)
function linkEnd(ref: CardRef, boardOf: (boardId: Id) => Board | undefined): LinkEnd;
function resolveLink(link: CanvasLink, boardOf: (boardId: Id) => Board | undefined):
  { from: LinkEnd; to: LinkEnd; dangling: boolean };
```

The resolver is the one place that decides whether an end exists; the server (MCP output, approving) and the client
(edges, marks, the card's link list, the request list) all use it, and it never throws (Review Focus 3).

A card can disappear (`card.delete`, `lane.delete`); a board can't leave its canvas (`canvasId` is immutable) and no flow
deletes a board, so `board-gone` only arises from storage that lacks a board; it is covered by the resolver's unit test and
MCP, like the views design's "board not on this canvas". Nothing cascades from a board change into the canvas doc: a
deleted card leaves its links in place, dangling, and undoing the deletion (`card.restore` brings the card back under the
same id) makes them whole again without touching the link **(call 16)**.

## Commands

Three canvas commands in `src/shared/links.ts`, routed by `applyCanvasCommand`, each in the canvas log with its actor and
undone exactly. One link per command; nothing replaces the list.

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `link.add { link: { id?, typeId, from, to }, via: 'from' \| 'to' }` | Adds a link asked for by someone who may write on the `via` end's board. Refused: `via` not `from`/`to` (`via must be "from" or "to"`, invalid); ends on one board (`a link joins two boards: use relation.add on one board`, invalid); a board not on this canvas (`board "<id>" is not on canvas "<id>"`, not_found); a card the board lacks (`card "<cardId>" is not on board "<boardId>"`, not_found); an unknown type (`link type "<id>" is not known`, invalid); board types that don't consent (`a "<from type>" board can't link to a "<to type>" board`, invalid; call 15); an active or pending link with the same type, `from` and `to` (`an equal link already exists: "<id>"`, conflict; call 12); a 501st link (`a canvas holds at most 500 links`, invalid); an id that exists (`link "<id>" already exists`, conflict); a sent `state`, `askedFrom`, `approval`, `createdBy` or `decidedBy` outside a restore (below). | the whole `CanvasLink`: `id`, `state`, `askedFrom` (= `via`), `approval` and `createdBy` filled, `decidedBy: null` | `link.remove { linkId, boardId: <via end's board> }` |
| `link.decide { linkId, state }` | Sets the state of a link that asked for approval: `active` (approve), `rejected` (reject) or `pending` (reopen). Refused: a missing link (`link "<id>" not found`, not_found); a link with `approval: null` (`link "<id>" was active at once: there is nothing to decide`, invalid); the state it already has (`link "<id>" is already <state>`, conflict); approving while an end's card or board is gone (`link "<id>" can't be approved: card "<cardId>" is gone from board "<boardId>"`, invalid; call 16). | as sent, plus `ends: { from, to }` (call 1) | `link.decide` with the previous state |
| `link.remove { linkId, boardId }` | Removes the link, for someone who may write on `boardId`, which must be one of its ends. Refused: missing (`link "<id>" not found`, not_found); a board that isn't an end (`link "<id>" doesn't touch board "<boardId>"`, conflict). | as sent | `link.add { link: <the whole stored link>, via: <the end on boardId> }` |

**The state of a new link (call 3, call 4):** `link.add` is the only place a state is chosen, by the server, never by the
sender:

```ts
function linkOutcome(writesOther: boolean, other: IncomingLinks):
  { state: 'active'; approval: null } | { state: 'pending'; approval: 'editor' | 'admin' };
```

- `writesOther` is whether the person asking may also write on the other end's board (`ctx.mayWrite(otherBoardId)`, from
  the in-turn guard; call 18). EDITOR or ADMIN on both boards: `active`, `approval: null` (#17's first rule).
- Otherwise the other board's `incomingLinksOf`: `open` → `active`, `approval: null`; `editor` → `pending`, `approval:
  'editor'`; `admin` → `pending`, `approval: 'admin'` (#17's second rule).
- The person must always be able to write on the `via` end: that is the command's need (below). Someone who is only
  VIEWER of both boards can't ask for a link **(call 3)**.
- **"Incoming" means asked by someone who isn't EDITOR of this board**, whichever way the relation runs: the consenting
  board is the end that isn't `via` **(call 4)**. The approval level is copied onto the link when it is asked, so changing
  the setting later doesn't move links that already wait **(call 6)**.

**Restoring a removed link (call 10):** a `link.add` whose `link` carries `state`, `askedFrom`, `approval`, `createdBy` or
`decidedBy` is accepted only as an undo (`CanvasApplyOptions.undo`, which the canvas route sets from the client's undo
flag) and only when the sent link, cleaned, equals whole (key order aside) one of `ctx.removedLinks(linkId)`, the links
this canvas's log removed under that id (each `link.remove`'s inverse). The logged copy is what is stored. A restore skips
the existence and type-consent checks (a link may come back dangling, as it left), keeps the duplicate and cap checks,
and never runs `linkOutcome`: its state is the logged one (changed for #37: a restore of someone else's removal may ask
again, see ruling G8 under "As built in UR2"). Anything else carrying those fields is refused with `a whole
link may be sent only by the undo of a removal of link "<id>"` (invalid). This is the views design's rule for
`createdBy`, for the same reason: state and attribution are shown to every reader. Replay accepts the resolved link of a
logged `link.add` as it is.

- **Replay** (`ctx.replay`, the file backend and the client's `useCanvas`) skips every existence, consent, role and
  duplicate check; the shape checks and `validateCanvasDoc` stay. Resolved commands carry everything replay needs.
- **Redo** of an undone `link.add` sends the inverse of its inverse: a restore of the whole link with `undo: true`, which
  the log's `link.remove` entry makes valid. Redo of a `link.decide` sends the decided state again.
- An undo of a `link.add` after the other board approved it removes the now-active link: the asker could remove it anyway
  (they may write on an end). An undo of a decision after the link was removed answers `not found`, as any undo of a
  removed object does.

`CanvasApplyContext` gains, all optional so the client's replay context and older tests need nothing:

```ts
/** The board of a link end as it is now, for link.add and approving; null when it isn't on this canvas. */
linkBoard?: (boardId: Id) => { type: BoardTypeId; incomingLinks: IncomingLinks; hasCard: (cardId: Id) => boolean } | null;
/** Whether the person asking may write on this board; absent (login off) means every board (call 18). */
mayWrite?: (boardId: Id) => boolean;
/** The board types, for crossBoard('link', …); absent means every pair consents (only replay and tests leave it out). */
boardTypes?: BoardTypeRegistry;
/** The links this canvas's log removed under this id, with the end each was removed through; a restore must equal one whole. */
removedLinks?: (linkId: Id) => readonly { link: CanvasLink; via: 'from' | 'to' }[];
```

A new write without `linkBoard` refuses `link.add` and approving with `link ends can't be checked here` (invalid), so a
caller that forgets the context fails closed.

## Who may do what

| What | Needs |
|---|---|
| See links, pending and rejected ones included | `read` on the canvas: every reader sees every link **(call 17)** |
| `link.add` (and its restore) | `write` on `{ boardId: link[via].boardId }`; a missing or malformed `via` or end needs `manageCanvas` (fails closed) |
| `link.decide` on a link with `approval: 'editor'` | `write` on the consenting board (EDITOR and up of its cluster) |
| `link.decide` on a link with `approval: 'admin'` | `approveLink` on the consenting board (ADMIN and up of its cluster) **(call 7)** |
| `link.decide` on a link that is missing or was active at once | `read` on the canvas; the apply then refuses it (`not found` or `nothing to decide`) |
| `link.remove { linkId, boardId }` | `write` on `{ boardId }`; the apply refuses a board that isn't an end **(call 9)** |
| The board's "incoming links" setting | `manageBoard` (`config.update`) |

- `CANVAS_COMMAND_NEEDS` gains `link.add`, `link.decide`, `link.remove` with a new `on: 'link'`; the need is worked out
  by `linkNeed(command: unknown, linkOf?: (linkId: Id) => CanvasLink | undefined): Need` in `src/shared/permissions.ts`.
  `canvasCommandNeeds(command, onCanvas?, linkOf?)` passes `linkOf` through. Unlike a view's scope, a decision's need
  depends on the stored link, which the sender must not be the one to name **(call 7)**: the guard's in-turn check
  (`authorize.canvasCommand(user, doc, command)`) builds `linkOf` from the doc the command will apply to, so it can't race;
  the REST route and MCP build it from `CanvasStore.link(canvasId, linkId)` (a getter, no copy) for the early answer.
  Without `linkOf` a `link.decide` has no board to name, so it fails closed to `manageCanvas`.
- `approveLink` already exists (roles design: admin and up, "used by nothing" until now); PR 8 uses it, unchanged.
- The asker's role on the other board is read in the same in-turn check: `loginCanvasWrite(authorize, user)` also returns
  `mayWrite: (boardId) => can(authorize.roleOn(user, { canvasId, boardId }), 'write')`, and `CanvasStore.applyNow` hands
  it to the apply as `ctx.mayWrite`. So the state is decided against the roles of the turn the link is written in.
- `deniedMessage` already words these needs ("you can read board "<id>" but not change it: that needs EDITOR in its
  group", "that needs ADMIN of the group that owns board "<id>""). MCP's `add_link` adds the case where the token owner
  can write on neither end: `a link needs EDITOR on one of its two boards`.
- **Who sees what (call 17).** Since PR 5, VIEWER is canvas-wide: whoever reads one board of a canvas reads all of them.
  So there is no "viewer of the source who can't see the target board": anyone who sees one end sees the other, its
  title and its card. The canvas doc, links included, goes whole to every reader over `GET /api/canvases/:id` and the
  canvas room, as views do. Private boards are a roles non-goal; if they come, those two paths filter links whose either
  end the reader can't see, and the resolver reports such an end as `board-gone` (no data change).
- **Login off:** everyone may do everything, as today: `mayWrite` is absent, so every link is active at once and the
  setting has no effect until login is on **(call 18)**.

## The log and live

- Every link step is one canvas change entry with its actor and principal. The canvas log is the one record: a board's own
  log gets no entry **(call 1)**. A board is named by each entry anyway: `link.add` and `link.remove`'s inverse carry the
  whole link with both ends, and the resolved `link.decide` carries `ends: { from, to }`, so whoever reads the canvas log
  (`GET /api/canvases/:id/changes`) sees both boards of every step, even after the link is gone.
- Live: the canvas socket already sends `{ t: 'canvas.change', change }` to every reader; the client replays it into its
  doc (replay context) and every board's edges follow. Approving or rejecting is live on both boards with no new message.
- Link steps don't light the changed-since dots of their cards: those come from board logs **(call 24)**.

## Client

### Drawing (calls 19, 22)

- **Edges.** Each link whose two ends resolve to cards is a React Flow edge `link:<linkId>` of type `link` between the two
  card nodes (`nodeId(boardId, cardId)`), drawn by `LinkEdge` (`src/client/canvas/LinkEdge.tsx`), which reuses
  `RelationEdge`'s path and arrow: active links in their type's colour and line; pending links dashed (`6 4`) at 0.5
  opacity in their type's colour, whatever its line; rejected links aren't drawn. Edges sit at `zIndex: 1` with the
  relation edges, above frames and under cards.
- **Culled like the rest.** They go into the one `edges` array of `CanvasView`, so `onlyRenderVisibleElements` culls them
  with every other edge. No edges at Far (as for relations); the Far layer draws each drawable link as a straight line
  between the two card centres (active solid, pending dashed), in the same pass that draws relations, at no DOM cost.
- **Hidden with their ends.** A link edge is left out when either end is hidden: a card filtered out in hide mode or in a
  folded or closed lane, a board hidden by the cluster filter's Hide, or the link's type in either end board's
  `hiddenRelationTypeIds`. It is dimmed when either end is dimmed (a filter's dim mode, the cluster filter's Dim, a value
  card's focus) or the chain highlight is on and doesn't hold both ends.
- **Derivation** is `linkEdges(links, boardOf, look)` in `src/client/canvas/links.ts`, a pure function, memoised in
  `CanvasView` on `doc.links` and the boards' cards, lanes and filters. It keeps an edge object when its link, its ends'
  visibility and its look are unchanged (a `Map` by link id), so a board change that touches no link end keeps every link
  edge's identity. Links never enter a board's `useCardNodes` card derivation, except the dangling mark below.
- **Dangling ends** (Review Focus 3). A link with one end gone draws no edge. The live end's card shows a small
  broken-link mark on its front at Mid and Close (`link-dangling-<boardId>/<cardId>`, title "Linked card was deleted" or
  "Linked board isn't on this canvas"), from a per-board `danglingCards: ReadonlySet<Id>` passed to `useCardNodes` whose
  identity changes only when that set does, so only marked cards get new node data. The card modal's "Links to other
  boards" list shows the link with the reason and Remove. Nothing at Far.

### Creating, removing and deciding (calls 20, 21, 28)

- **Creating.** At Close, a drag from a card's handle on a board one may write to a card on another board of the canvas
  (its handle, or its body as today's `onConnectEnd` allows) no longer stops at "a relation never joins two boards":
  `isValidConnection` accepts two boards when the start board is writable (`useBoardAccess`), and `relate` opens the
  existing `RelationPicker` with `LINK_TYPES` instead of the board's types, plus one line under the types saying what will
  happen: nothing (active), "Waits for an EDITOR of <board>" or "Waits for an ADMIN of <board>" (`linkOutcome` with the
  roles of `/api/me` and the other board's `incomingLinksOf`). One key or click picks the type and sends `link.add` with
  `via: 'from'` (the drag's start end, where the person may write). It goes on the canvas undo stack (`kind: 'canvas'`).
  No dialog.
- **Removing.** Clicking a link edge selects it (as relation edges are); Delete or Backspace removes it with `link.remove`,
  `boardId` the first end the person may write (`from` first); undoable with ⌘Z. A viewer's selection removes nothing.
- **The card's links.** The card modal (`CardEditor.tsx`) gains "Links to other boards" under its relations: each link of
  the card with its type, the other card's title and board, its state ("Waiting for <board>", "Rejected by <name>"), and
  Remove for those who may.
- **The request list.** The board toolbar of the focused board gets a "Requests" button (`link-requests-button`) with the
  number of links waiting on that board, shown when the board has links waiting on it or sent from it. It opens
  `LinkRequests` (`src/client/canvas/LinkRequests.tsx`), a popover mounted only while open, with two sections:
  "Asked of this board" (pending links whose consenting board this is: Approve and Reject, enabled for those who may decide
  that link's level, read-only for the rest, with "Needs an ADMIN" when its level is admin) and "Sent from this board"
  (pending and rejected links asked from this board: Withdraw or Dismiss, which is `link.remove` through this board).
  Rows show type, both cards and boards, who asked and when (24-hour). Decisions go on the undo stack. It lives in the
  toolbar, not the settings dialog, because the settings dialog is ADMIN-only and EDITORs approve editor-level links
  **(call 21)**; #17 asks for no meeting gesture for it, so there is none.
- **The setting.** `BoardSettings` gains "Links from other teams": Open, Needs EDITOR approval (default), Needs ADMIN
  approval, sent as `config.update { incomingLinks }`.
- Refusals show where the action was taken (the picker's or the request list's notice line, `errorText`), as the drop
  notices do.

### Chain highlighting across boards (call 23)

- Today one selected card dims everything on its board outside `relationChain(board, cardId)`. With links, the chain is
  `canvasChain(boards, links, root): Map<boardId, Set<Id>>` in `src/shared/links.ts`: a walk over node keys
  `<boardId>/<cardId>` through each board's relations and every **active** link, both directions, as `relationChain`
  walks today. A seen set makes it terminate on any cycle, across boards too (Review Focus 4).
- The root is the single selected card of the focused board (today's focus rule, unchanged). `CanvasView` computes the
  chain once and hands each board its set through a `ChainContext`; a board the chain reaches dims its other cards; a
  board it doesn't reach stays as it is. On the root's board the set equals today's `relationChain` when no link leaves
  it. Pending and rejected links don't carry the chain.
- **Blocked chains** (side stack S, PR S1) haven't landed on `main`; per the roadmap PR 8 leaves "blocked chains follow
  links" for a follow-up once S1 lands. `canvasChain` is shaped so S1's direction-aware walk can take the same inputs.

## MCP

New tools in `src/server/mcp/linkTools.ts` (so `mcp.ts` stays at most 300 lines and each `src/server/mcp/` file at most
400), schemas in `src/server/mcp/schema.ts`:

- `list_links { canvas?, board?, state? }` (needs `read`): the canvas's links, those touching `board` when given, of
  `state` when given; each with `id`, `type` (name), `from` and `to` as `{ board, card, title }` (title null when gone),
  `state`, `asked_from`, `approval`, `created_by`, `decided_by`, and `dangling: { from, to }` each `null`, `"card"` or
  `"board"` (from `resolveLink`).
- `add_link { canvas?, from: { board, card }, to: { board, card }, type, via? }`: `type` by id or name from `LINK_TYPES`;
  `canvas` defaults to the canvas of `from.board`; `via` defaults to the first end the token owner may write (`from`
  first), and with login off to `from`; neither writable answers `a link needs EDITOR on one of its two boards`. Answers
  the link, and when it is pending, `waiting for: "EDITOR of board "<id>""` or `"ADMIN of board "<id>""`.
- `decide_link { canvas?, link, decision: 'approve' | 'reject' | 'reopen' }` → `link.decide` with `active`, `rejected`,
  `pending`.
- `remove_link { canvas?, link, board? }`: `board` defaults to the first end the token owner may write.
- All go through `canvasApply` with the guard up front and in the queue turn (`loginCanvasWrite`); refusals use
  `deniedMessage`. The instructions text gains a paragraph: what a link is, the rule for pending links, that an agent
  acts with its owner's roles, and that `list_links { state: "pending", board }` is a board's request list.
- The board setting has no MCP tool: it is a board ADMIN's settings choice, made over REST or in the settings dialog
  **(call 25)**.

REST needs no new route: links are canvas commands on `POST /api/canvases/:id/commands` (which passes `linkOf`) and part
of `GET /api/canvases/:id`; the setting is `config.update` on `POST /api/boards/:id/commands`.

## Server

- `BoardStore` gains `get boardTypes(): BoardTypeRegistry` (the registry was private; board types "As built" left it
  reachable only inside `BoardStore`, PR 8 exposes it read-only, M3) and `linkBoard(canvasId, boardId)`, the getter behind
  `ctx.linkBoard`, reading the live board without copying it (`type` via `boardTypeOf`, `incomingLinksOf`, a `hasCard`
  closure).
- `CanvasStore.applyNow` fills `linkBoard`, `boardTypes`, `removedLinks` (from its log, like `removedViews`) and
  `mayWrite` (from `opts.mayWrite`); `CanvasApplyOptions` gains `mayWrite?`. `CanvasStore.link(canvasId, linkId)`
  returns the live link without copying, for the needs.
- Lock order unchanged: the canvas turn reads boards through synchronous getters and never waits on a board queue for a
  link. A card deleted on a board while its link is being asked for in the canvas queue is a race the resolver absorbs:
  the link lands dangling and shows so.

## Storage and migration

- No schema change and no data migration: links ride the canvas doc (`canvas.json`, the SQL `canvases.state`), and
  `incomingLinks` rides the board document. `readCanvasDoc` and `incomingLinksOf` give the defaults for data written
  before PR 8, which opens unchanged on every backend; nothing is written at open.
- `migrate-storage` copies canvas docs and their logs verbatim, so links and their history come along; its "identical
  target" rule covers them. The canvas contract (`describeCanvasContract`) gains "links survive commit and reopen" and a
  file-backend replay of `link.add`, `link.decide` and `link.remove` giving the same doc.

## Performance

- Link edges are React Flow edges in the one `edges` array and culled with it; at most 500 per canvas (call 13). At Far
  they are lines on the Far layer's canvas (no DOM).
- `linkEdges` keeps edge identity per link, so a card drag on a board, a remote change or a pointer move that touches no
  link end creates no new edge; a moved end card makes React Flow redraw that edge's path, as for relations.
- Links don't enter the card nodes' derivation; only the dangling mark does, through a set whose identity changes only
  when it changes. A `canvas.change` that only touches links changes no card node's identity (a render test proves it,
  as PR 6's did for views).
- `canvasChain` runs only while one card is selected, once per canvas, not per board.
- Proven by a new describe in `e2e/performance-canvas.spec.ts` on its own canvas `perfl` with two 1,000-card boards
  (`perfl-a`, `perfl-b`, seeded by `playwright.config.ts` like `perf3`) and 300 links between them, added by the describe
  over REST: scroll, ⇧-scroll and drag pan at Close and Mid with links in view, a ⌘-wheel sweep through Far, and a drag
  pan with a selected card whose chain crosses to the other board, each under the p95 50 ms budget. The existing perf
  specs and the crowd spec are unchanged and must stay green: they run the link code with an empty list **(call 26)**.

## Non-goals

- Linked clones (PR 9), story maps and transfers (PR 10), blocked chains across boards (after S1).
- Editing the set of link types, per-canvas vocabularies, or mapping board relation types onto link types (call 2).
- Links across canvases (the roadmap's "nothing across canvases").
- Changing a link's type or ends in place (call 9), a meeting gesture for approving (#17 doesn't ask for one), notifying
  approvers outside the app.
- A per-board log entry for link steps (call 1); changed-since dots for links (call 24).

## Calls made by the designer

**Least sure (decide these first if they are wrong):** call 1 (link steps are in the canvas log only, never in the two
boards' logs, although #17's scope says "both boards' change logs"), call 2 (a fixed built-in set of link types, not a
stored per-canvas set), call 3 (asking for a link needs EDITOR on at least one end; a VIEWER of both boards can't ask).

1. **Link steps are logged once, in the canvas log; each entry names both boards (resolved `link.decide` carries
   `ends`).** *Why:* a link lives in the canvas doc, and writing the same step into two board logs is a multi-document
   commit, which is PR 9's; one entry naming both ends answers "logged on both boards" for anyone reading the log, and
   live delivery reaches both boards through the canvas room. *Cost if wrong:* if each board's own log must hold the
   step, PR 9's `commitMany` adds a board-side entry (`link.noted`) per end; the canvas entries stay. *Update:* PR 9
   built `commitMany` but added no `link.noted`; links are still logged once, in the canvas log. `linkEnd` now also
   resolves clones, so a link end naming a clone's card follows the clone to its card.
2. **The relation types across boards are `LINK_TYPES`, a fixed copy of the three default relation types, the same on
   every canvas, not stored, with no commands.** *Why:* #17 proposes a canvas-level set; a fixed set is canvas-wide by
   construction, keeps the three types whose meaning chains and S1 rely on, and needs no commands, settings screen or
   migration. Boards keep their own vocabularies inside. *Cost if wrong:* a canvas that wants its own link types waits
   for a follow-up adding `CanvasDoc.linkTypes` (read as `LINK_TYPES` when absent, so no migration) and
   `linkType.add/update/remove`; stored links keep their ids.
3. **Asking for a link needs EDITOR (or ADMIN) on at least one of its boards, the `via` end; the other end's setting
   then decides.** *Why:* #17's "towards boards of other clusters, being VIEWER is enough" describes the far end; a
   link with consent needed on both ends would need two approvals, which nothing in #17 describes. *Cost if wrong:* a
   pure VIEWER can't ask; two-sided approval is a second `approval` slot and a second decision.
4. **"Incoming" means asked by someone who isn't EDITOR of this board, whichever way the relation runs; the consenting
   board is the end that isn't `via`.** *Why:* "A needs B" asked by B's team still puts a claim on A. *Cost if wrong:*
   a board whose setting is strict could receive outgoing-direction links without asking, if direction was meant.
5. **The setting is `Board.incomingLinks`, edited by the board ADMIN through `config.update`; absent means "Needs EDITOR
   approval".** *Why:* #17 calls it a board setting, settings are the ADMIN's since PR 5, and asking first is the safe
   default for data that predates it (open would let any canvas EDITOR draw on every board). *Cost if wrong:* a team
   that wanted open links flips one setting.
6. **The approval level is copied onto the link when it is asked.** *Why:* the request then says what it needs for its
   whole life, and an ADMIN who tightens the setting doesn't strand or loosen waiting links. *Cost if wrong:* after a
   setting change, links already waiting still follow the old level.
7. **Editor-level links are decided by EDITOR and up of the consenting board's cluster (`write`), admin-level ones by
   ADMIN and up (`approveLink`); the need is read from the stored link, in the queue turn.** *Why:* #17's three
   settings; the level is the link's, so the sender must not name it, and the in-turn check sees the doc the decision
   applies to. *Cost if wrong:* none known; `canvasCommandNeeds` takes one more argument.
8. **One `link.decide { linkId, state }` with active, rejected and pending; its inverse is the previous state;
   `decidedBy` is the latest decider.** *Why:* approve, reject, reopen and their undos are one command and one need; an
   undo restamps `decidedBy` instead of forging the earlier decider. *Cost if wrong:* after an undo the stamp shows who
   undid, not who decided before; the log has both.
9. **`link.remove { linkId, boardId }` by anyone who may write on that end; no update command.** *Why:* each team can
   cut a claim touching its board, and the asker withdraws through their own end with no principal matching; a type or
   end change is a remove and an add. *Cost if wrong:* two undo steps and a new id to change a type.
10. **A whole link (state, stamps) may be sent only by the undo of a logged removal, and must equal it.** *Why:* the
    views rule for `createdBy`: otherwise anyone could write an "approved by" link. *Cost if wrong:* none known; any
    EDITOR of an end can restore a link removed through that end, exactly as it was.
11. **Rejected links stay in the doc, undrawn and outside chains, until someone removes them; they don't block a new
    request with the same ends and type.** *Why:* the asker sees the answer in "Sent from this board", and can ask
    again. *Cost if wrong:* rejected links take room under the cap until dismissed.
12. **An active or pending link with the same type, `from` and `to` refuses a new one; the reverse direction is a
    different link.** *Why:* doubles draw on top of each other; reverse links are as allowed as reverse relations.
    *Cost if wrong:* none known.
13. **At most 500 links per canvas, every state counted.** *Why:* the canvas doc is rewritten whole on each commit, and
    500 edges is far above what one canvas shows at once. *Cost if wrong:* a constant to raise, with the perf spec.
14. **Both ends must exist, on two different boards of this canvas, when a link is asked; one board means
    `relation.add`.** *Why:* a link to nothing can't be approved, and in-board relations keep their own types. *Cost if
    wrong:* none known.
15. **Board types are asked through `crossBoard(registry, 'link', fromType, toType)` on `link.add` only, never on
    decide, restore or replay; `BoardStore.boardTypes` becomes a read-only getter.** *Why:* board types call 14; a type
    rule checked when written, like every type rule; the registry was unreachable outside `BoardStore` (M3). *Cost if
    wrong:* none in PR 8: `main` consents to `any`.
16. **Nothing cascades: a deleted card leaves its links dangling, shown as such; undoing the deletion makes them whole;
    approving a dangling link is refused, rejecting and removing aren't.** *Why:* cards live in board docs and links in
    the canvas doc (a cascade is a multi-document commit), and undo then needs nothing (Review Focus 3). *Cost if
    wrong:* dangling links stay until someone removes them from the card's list or the request list.
17. **Every canvas reader sees every link, pending and rejected included.** *Why:* VIEWER is canvas-wide, so no reader
    sees one end without the other. *Cost if wrong:* if private boards arrive, the doc route and canvas room filter
    links (one rule, no data change).
18. **Without login every link is active at once; the asker's role on the other board is read in the canvas queue
    turn.** *Why:* login off means everyone may do everything; reading the role in the turn means a demotion between
    the click and the write is honoured. *Cost if wrong:* the setting has no effect on a server without login.
19. **Active links are drawn in their type's look, pending ones dashed at 0.5 opacity, rejected ones not at all; at Far
    as lines on the Far layer; hidden or dimmed with either end.** *Why:* #17's "pending drawn dashed"; one look rule
    for both ends. *Cost if wrong:* a type whose own line is dashed reads like pending at a glance (opacity tells them
    apart).
20. **A link is drawn as a relation is: a drag at Close from a writable board's card to a card on another board, the
    same picker with the link types and an outcome line; `via` is the drag's start.** *Why:* no new gesture and no
    dialog; the person learns before choosing whether it will wait. *Cost if wrong:* someone who can only write on the
    target board drags from the other way round.
21. **The request list is a toolbar popover of the focused board, not the settings dialog.** *Why:* settings are
    ADMIN-only and EDITORs approve editor-level links; mounted only while open for the budget. *Cost if wrong:* one more
    toolbar button.
22. **A dangling end is shown as a broken-link mark on the live card's front at Mid and Close and in the card's link list
    with its reason; nothing at Far.** *Why:* "shown as dangling, never a crash" (Review Focus 3) where people look, at
    no Far cost. *Cost if wrong:* nobody notices a dangling link while zoomed out.
23. **Chain highlighting follows active links across boards; boards the chain doesn't reach stay undimmed; blocked
    chains wait for S1.** *Why:* the roadmap item, without dimming unrelated boards; S1 is not on `main`. *Cost if
    wrong:* a follow-up when S1 lands (the roadmap line stays open for it).
24. **Link steps don't light changed-since dots.** *Why:* the dots come from board logs (call 1). *Cost if wrong:* a
    facilitator walking "changed since last check-in" doesn't see a new link as a change.
25. **MCP gets `list_links`, `add_link`, `decide_link`, `remove_link`; no tool for the setting.** *Why:* #17 asks for
    creating and approving over MCP; the setting is an ADMIN's choice in settings. *Cost if wrong:* a small tool later.
26. **The budget is proven on a new two-board, 300-link canvas in its own describe; existing perf and crowd setups stay
    as they are.** *Why:* new tests in their own stores; the crowd spec already runs the link code with no links. *Cost
    if wrong:* the crowd budget with many links is unmeasured.
27. **`links.spec.ts` and the demo run on the access server (login on); a login-off describe on the main suite proves
    links are active at once there.** *Why:* the approval rule only exists under login (call 18). *Cost if wrong:* none.
28. **A selected link edge is removed with Delete or Backspace through the first end the person may write.** *Why:*
    relations are removed that way. *Cost if wrong:* none known.

## Testing

- **Shared:** `src/shared/links.test.ts`: `linkErrors` (ids, the cap, types, ends on one board, state/approval/stamp
  combinations); `link.add` validation with the design's phrases, `linkOutcome` for every role and setting, the restore
  rule (refused outside undo, refused when not equal, the logged copy stored), the duplicate rule (rejected doesn't
  block), inverses undoing exactly, replay of resolved skipping existence; `link.decide` (every transition, nothing to
  decide, already, approving a dangling link refused); `link.remove` (not an end refused); `resolveLink` for card-gone,
  board-gone and whole (Review Focus 3); `canvasChain` across boards, through pending (not carried) and with a cycle
  A→B→A across boards (Review Focus 4). `src/shared/permissions.test.ts`: each link command's need, malformed ones failing
  closed, a decision's need read from the stored link, the record still covering every canvas command type.
  `src/shared/validate.test.ts`: `incomingLinks` values.
- **Storage:** the canvas contract (links survive commit and reopen; file replay of the three commands);
  `migrate.buntest.ts` (links copied, a rerun identical).
- **Server:** `src/server/links.test.ts` over REST: the rule per role and setting, deciding per level, removing per end,
  the restore only as undo, login off active at once, a demotion before the turn honoured; `mcp.test.ts`: the four
  tools per role, dangling ends reported, `via` defaulting.
- **Client:** `src/client/canvas/links.test.ts` (`linkEdges` looks, hiding and dimming, identity kept, dangling sets,
  request sections, outcome text); `LinkRequests.test.tsx`; `RelationPicker.test.tsx` (link types and the outcome line);
  `BoardSettings.test.tsx` (the setting); a render test that a link-only canvas change keeps the card nodes' identity.
- **e2e:** `e2e/links.spec.ts` on the access project, one test per acceptance criterion, Review Focus 3, chains across
  boards, undo and redo, plus a login-off describe; the new performance describe; the existing performance specs unchanged
  and within budget.

## As built in PR 8

Where building decided something the sections above leave open or say differently. The 28 calls stand; the rulings
below qualify or complete them. The F-numbers are the findings of the preflight scan of the plan against the code.

### Rulings that changed a call

- **`removedLinks` returns `{ link, via }[]`, not `CanvasLink[]` (F7).** A restore (the inverse of a logged
  `link.remove`) must equal the logged link and be sent through the end it was removed through. A restore that matches
  the link but names the other end is refused, so a person cannot get back a link through a board they may not write.
- **Equal links (call 12) is one rule.** At most one live link (pending or active) exists for the same ends and type.
  `link.add`, and `link.decide` to pending or active, refuse a live twin. A rejected link is not live. A restore is
  refused only when the restored link is live and a live twin exists. Replay never checks twins.
- **`link.decide` ignores sent ends (F27).** The server recomputes the ends from the stored link. Replay accepts the
  ends it finds in the log.
- **`linkNeed` takes `onCanvas` (F31).** Under login, a link that names a board off the canvas, or absent from it, is
  refused with 403 for a person below SUPERADMIN (their role is too low for a board they cannot see on this canvas).
  A SUPERADMIN gets the apply's `board "x" is not on canvas`, so they can still clean up a stale link.
- **Failing closed.** An unknown `incomingLinks` level on a stored link means `manageCanvas` for deciding it (an
  `editor` level needs `write`, an `admin` level needs `approveLink`). Without `linkBoard` or `mayWrite` in the context,
  a new write refuses (`link ends can't be checked here`), and every caller under login passes `mayWrite` and
  `boardTypes` on REST, MCP and the guard. The decision's need is computed again inside the canvas queue turn, because
  a client-chosen link id can be removed and added again between the guard and the apply.
- **Three new phrases:** approving a link whose end board is gone; a bad `link.decide` state; a malformed end.
- **`config.update` can set `incomingLinks` (F3).** It is added to `CONFIG_PATCHABLE`. Its inverse records
  `incomingLinksOf(board)` for a board stored without the key (F4), so undo restores the default rather than doing
  nothing.
- **`link.*` canvas changes do not bump `accessVersion` (F29).** The bump lives in `src/client/live/useCanvas.ts`; links
  change no role, so nothing needs to be re-read.
- **Link edges are values (F15, F20).** `linkEdges` keeps edge identity by link value, and `danglingCards` takes its
  previous result and returns the same sets while they are equal. A link-only change keeps every card node's identity.
  The client resolver caches card-id sets per board by `board.cards` identity (F16), and treats a listed-but-not-loaded
  board as "not drawable", never as `board-gone` (F19). The dangling reason travels with the mark
  (`Map<board, Map<card, 'card' | 'board'>>`).
- **Chains (call 23, F8, F17, F30).** `canvasChain` does relation chain's two directed walks across boards. The
  `ChainContext` is a constant null unless an active link takes the chain off the root's board. Each board publishes its
  focus root, and the canvas uses the focused board's. `LinkLook.typeHidden` uses each board's effective filter, which
  only applies on the focused board (F32).
- **Far zoom (call 19, F18).** `FarLayer` strokes links in a second pass in canvas coordinates, including to boards that
  are off screen and to a frame being dragged.
- **Link lines are solid while the view moves (call 19, a ruling after the final review).** A pending link is told
  apart by its dashes at rest; during a pan or zoom the SVG link lines at Mid and Close, pending or not, look solid, and
  the dashes come back when the view rests (the Far layer's canvas-drawn links and in-board relation lines keep theirs). A
  drag held still for 200 ms shows the dashes again until the next move. The browser dashes a whole path, not only what is on screen, and a link is a bezier across
  boards thousands of pixels long. Over one ⌘-wheel sweep of the 300-link canvas, raster took 2,105 ms with the dashes
  against 668 ms without (production build). Commits waited 34–37 ms on raster at the Mid ↔ Close card crossfade, so
  `links zoom far-mid-close-mid-far` sat at p95 49.9–50 in about 5 of 6 dev runs. The canvas element carries
  `view-moving` from React Flow's `onMove` until `onMoveEnd`, or until 200 ms without a move for a move that never
  sends its end (`viewMotion.ts`). It is set only while links are drawn, and it is a DOM class, so no edge re-renders.
  With it the sweep's p95 is 16.8–33.4 in 6 of 6 dev runs. Dashing only the visible part of each line was built and
  measured first: it still failed about half the runs, because the dashes on screen kept the cost, and it made the
  mid drag worse.
- **The request list and the setting (calls 5, 21).** The setting is in a "Links" tab of the board settings, labelled
  "Links from other teams" (the tab was a review ruling; a tab is cheap to move). Requests are a toolbar popover that
  owns Escape and focus while it is open. `LinksContext` carries links, board titles and `sendLink`, which puts link
  changes on the canvas undo stack (F21).
- **`isValidConnection` is defence in depth (Task 8).** A board the person may not write has its handles switched off
  (`pointer-events: none`), so no pointer can start a connection from it. `isValidConnection`, `draw()` and the server's
  check still refuse one. The e2e asserts the behaviour around the check.
- **MCP.** The link schemas are in `src/server/mcp/linkSchema.ts` and the tools in `linkTools.ts` (F14). `list_links`
  with an unknown board answers `board "x" not found`; `add_link` with a canvas that does not hold the `from` board is
  refused early, before the queue.
- **Performance (call 26, F25).** The new `perfl` describe in `e2e/performance-canvas.spec.ts` seeds two boards of
  1,000 cards and 300 links. The main web server gets `timeout: 180_000` to start (it seeds the extra canvas), a
  shared-setup change recorded here. The describe asserts that link edges mount (at least 20 at Mid and Close), that the
  Far layer strokes link lines, and that a chain crosses to the other board.
- **The roadmap's "canvas-level set" of relation types is not built (call 2).** `LINK_TYPES` is fixed. Nothing stored
  depends on it, so an editable set can come later.
- **Skipped on purpose:** extracting a hook from `CanvasView` (a review suggestion, a refactor beyond the task).

### Known limits and follow-ups

- **Crowd with links is unmeasured.** The 19-user crowd setup is unchanged and has no links. The frame budget with
  links is proven on a canvas without a crowd.
- **Blocked chains across boards** wait for side stack S1; the roadmap item stays open. Chain highlighting does follow
  active links.
- **A decider who acted only over REST shows as a user id** in "Rejected by …", because the name roster joins when a
  board is opened. A canvas-level name roster would fix it.
- **A link edge over a card** takes a plain click (it selects the link), but not the meeting gestures: ⌥-click and
  ⌃-click on a line are routed to the card beneath it (fixed after the final review, I2). A plain click on the card
  part under a line still selects the link; flip the card where no line crosses it.
- **Fixed after the final review:** a check-in walk refuses only steps that move boards (`canvas.placeBoard`,
  `area.*`), so link steps undo and redo during a walk (I1); undoing a decision puts back the previous `decidedBy`
  (the inverse and the logged result carry the stamp) instead of stamping the undoer (M2). The undo flag is set by the
  client, so a carried stamp is kept only when its `{ state, decidedBy }` pair equals one the canvas log recorded for
  this link (`ctx.decidedStamps`); otherwise the actor is stamped. A client can never restore a stamp the server didn't
  give, or reuse one for another state.
- **A stamp from an earlier link with a reused id** passes that check, because `decidedStamps` matches by id only.
  Only someone who may decide the link anyway can do it, and the log entry still names the real actor. Follow-up:
  take only pairs logged since the link's current `createdBy`.
- **Rejected links count towards `MAX_LINKS` (500)** and stay until someone dismisses them, and a rejected link can be
  asked again. EDITORs of one board can fill the canvas's 500 slots with requests, after which new links are refused
  for every team. Either end's EDITOR can clean them up.
- **A link drag must start on the outer half of the source handle;** the inner half lies under the card face.
- **The dangling mark is 12 px,** small at Mid zoom.
- **Backspace on a selected card does nothing** by design: a card is deleted from its modal. Delete and Backspace remove
  a selected relation or link.
- **The demo's red ring is video-only;** the product draws no ring.
- **The product text for a gone card is "The other card was deleted".**

## As built in UR2

User-review phase 2 (link meaning; design `2026-11-10-user-review-design.md`, section 2.3).

- **Inverse names.** `RelationTypeDef.inverse?` holds the name read from the target's side. The built-ins carry Blocked
  by / Needed by / Relates to, but only while the built-in keeps its default name; a renamed type, or a custom type
  without an inverse, reads its own name both ways. `LINK_TYPES` carries the same pairs. Board settings have an
  "Inverse name" input, and validation rejects a blank or non-string inverse. No migration: absent means the type's
  own name. Helpers in `src/shared/links.ts`: `inverseNameOf`, `relationPhrase`, `linkSentence`, `edgeLabel`,
  `phraseForTypeId`.
- **Sentences.** Cards read from their own side: the back says "Blocks A" or "Blocked by B", with no arrows; the editor
  groups relations per phrase (type and side); a cross-board link row reads "<phrase> <title> (<board>)"; link
  requests read as sentences. The picker after a drag offers the sentence it will make ("B blocks A", keys B, N, R),
  for relations and links alike; long titles ellipsize and the key stays visible.
- **Labels on the lines.** SVG text inside `RelationEdge` and `LinkEdge` (`EdgeLabel.tsx`): the verb in lower case, in
  the type colour, at the midpoint, with "(pending)" on a pending link. Close and Mid only, culled and dimmed with the
  edge, `pointer-events: none`. Lines between the same two cards, in either direction, take offset positions
  (`labelFractions`). The font is 11 px at Close and grows in whole steps as the view zooms out (`labelScale`, up to 4 times), so it
  stays readable at Mid (see the limits).
- **`link.reverse { linkId, via }`.** A canvas command: the ends swap under the same id and the consent is worked out
  again as for a new link asked from `via` (an active link may become pending). `createdBy` is re-stamped with the
  reverser, and an undo restores it. A rejected link can't be reversed (400); a live reversed twin answers 409. The
  logged step carries `{ expected, link, via }`; an undo or redo is accepted only when that exact triple is in the
  canvas log and the link is unchanged, otherwise 409 `link "<id>" changed since it was reversed` (shown in the canvas
  notice). Roles: `write` on the `via` board (`linkNeed`). The editor has "Reverse link"; MCP `reverse_link`.
- **`relation.reverse { relationId }`** (board command, same id; its inverse is itself; 409 on a reversed twin; allowed
  where `relation.add` is, role `write`); the editor has "Reverse relation", MCP `reverse_relation`. ⌘Z inside the open
  card modal stays the modal's own undo, so close it first.
- **Ruling G9: a type with no inverse never turns around.** When a type has no effective inverse (`hasInverse`: no
  explicit `inverse`, and not a built-in under its default name) the target card reads the sentence with the other card
  as subject, "A depends on this card" (`relationReading`), on the card back and in cross-board link rows; the editor
  groups those rows under "<Name> this card". A fallback to the forward name is never taken as symmetric. Only a type
  whose explicit or built-in inverse equals its name (`isSymmetric`, "Relates to") hides Reverse, on relations and
  links, since reversing it only moves the arrow head.
- **Ruling G8 (changed for #37): a put-back of someone else's step asks again.** A put-back is the logged undo or redo of
  a `link.remove` (the `link.add` restore), a `link.reverse` or a `link.retype`. The undo or redo of the sender's own
  step comes back as logged. "Own" means the log entry holding the pair has the sender's principal (the signed-in
  user, not the actor a token names); without login, the same actor. Anyone else's put-back that would leave the link
  active runs the consent rule again for the sender through `via` (`linkOutcome`, as `link.add`): when the sender
  can't write the other board and it doesn't take links openly, the link is stored pending at that board's level,
  `askedFrom` is `via`, `createdBy` is the sender, `decidedBy` is null. A board that is gone counts as asking at the
  editor level. A pending or rejected link always comes back as logged. Only new writes are judged; replay takes the
  logged result. The log pairs carry who wrote them (`by` in `removedLinks`, `reversedLinks`, `retypedLinks`), and the
  store passes the principal (`CanvasApplyContext.principal`). *Why not ask again on every put-back, as the plan
  proposed:* a person's own undo would then turn a link someone else made active into a pending one (Bea undoing her
  own reversal of an approved link; Ann undoing her own removal of a link Bea approved). *Why not refuse others'
  put-backs:* asking again gives a one-end editor the same outcome as a fresh `link.add`, and refuses nothing. MCP
  never sends the undo flag, so it never puts back. Code: `putBack` in `src/shared/links.ts`; tests in
  `src/shared/links.test.ts`, `src/server/links.test.ts`, `src/server/mcp.links.test.ts` and `e2e/links.spec.ts`.
  *Known limit:* someone who lost write on the other board still puts their own step back as logged, as before.

### Known limits

- **Labels are scaled against the zoom.** The label is 11 px at full size and is drawn `ceil(1/zoom - 0.25)` times
  larger (at most 4, `labelScale`), so at Mid zoom it stays about 11 to 16 px on screen. Only whole steps change, so few
  zoom ticks redraw a label. Larger labels on close cards can touch each other.

