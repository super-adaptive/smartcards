# Canvas of boards (stage 4)

Status: designed on 2026-11-05 for PRs 1–6 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`. The vision is
`2026-10-28-smartcards-design.md` §14; the tickets are #5, #6, #11, #12, #13 and #14. Every decision the vision and
the tickets leave open is listed under "Calls made by the designer" and marked **(call)** where it is made.

## Intent

Today the app is one board at a time. An organisation needs one infinite canvas with many boards on it, owned by
different teams, grouped in areas, with roles that follow team membership, and saved places to jump to. Stage 4 builds
that container. It changes nothing about how one board works: lanes, cards, columns, check-in and the meeting gestures
stay exactly as they are.

## The model

Three kinds of stored document:

- **Board**: as today, one document with its own write queue, version, change log, snapshots and live room. It gains
  two fields, both optional so every stored board stays valid:
  - `canvasId?: Id`: the canvas it belongs to. Missing means the default canvas (`canvasOf(board)`). It is set when the
    board is created and never changes: no command can patch it, so moving a board to another canvas is refused by
    construction. **(call)**
  - `clusterId?: Id` (PR 4): the user group that owns it. Missing means the canvas's default group.
- **Canvas document** (`CanvasDoc`), one per canvas, with its own write queue, version and change log. It holds
  everything that is not inside one board.
- **Accounts** (stage 2): users, sessions, tokens, role history. PR 5 adds a SUPERADMIN flag; PR 6 adds personal views.

```ts
interface Canvas { id: Id; name: string; description: string }
interface CanvasDoc extends Canvas {
  version: number;                          // seq of the last applied canvas change
  createdBy: Stamp | null;                  // null: the default canvas, made by the migration
  deleted: Stamp | null;                    // a deleted canvas is a tombstone (see Commands)
  placements: Record<Id, BoardPlacement>;   // PR 2
  areas: Area[];                            // PR 3
  groups: UserGroup[];                      // PR 4
  access: CanvasAccess[];                   // PR 5
  views: View[];                            // PR 6 (shared views; personal ones live in accounts storage)
  links: CanvasLink[];                      // stage 5 (PR 8, built; shape in 2026-11-08-cross-board-relations-design.md)
}
interface BoardPlacement { x: number; y: number; areaId: Id | null }      // top-left of the frame, canvas pixels
interface Area {
  id: Id; title: string; description?: string; icon?: string; image?: string; color?: ColumnTint;
  x: number; y: number; width: number; height: number;
}
interface UserGroup { id: Id; name: string; parentId: Id | null; members: GroupMember[] }
interface GroupMember { userId: Id; role: 'admin' | 'editor' }
interface CanvasAccess { userId: Id; grantedBy: Stamp | null }            // null: granted by the migration
interface View {
  id: Id; name: string;
  target: { kind: 'viewport'; x: number; y: number; zoom: number }
        | { kind: 'board' | 'area'; id: Id; zoom?: ViewportPreset }
        | { kind: 'lane'; boardId: Id; laneId: Id };
  filter: FilterState | null;
  scope: { kind: 'canvas' } | { kind: 'area'; areaId: Id } | { kind: 'cluster'; groupId: Id } | { kind: 'board'; boardId: Id };
}
type CanvasLink = never;                    // the slot PR 8 fills; validation requires an empty list until then
```

Each PR adds its own collection to the type. A stored doc that lacks a collection is read with an empty one
(`readCanvasDoc(raw)`, like `boardLayout(board)` today), so docs written by PR 1 open unchanged in PR 6. **(call)**

Card positions stay relative to their lane, and lanes relative to their board. A board's place on the canvas is only
its placement, so a canvas edit (moving a board or an area) and a board edit (dragging a card) touch different
documents and never conflict (Review Focus 1).

## The default canvas and the migration

- The default canvas has id `default` and the name "Default canvas". **(call)**
- It is **virtual until written** **(call)**: when storage holds no `default` canvas, the canvas store keeps one in
  memory at version 0 with `createdBy: null`. Its first command writes it (`createCanvas`, then the commit) inside its
  queue. Opening storage therefore never writes, a rerun can't double anything, and `migrate-storage` never sees a
  canvas nobody used. Pre-stage-4 data opens with every board on `default` and nothing rewritten.
- The default canvas can be renamed but never deleted. **(call)**
- A board whose `canvasId` names a canvas that storage doesn't hold refuses the open, naming the board, like an invalid
  board does today. Starting without it would silently hide the board. **(call)**
- From PR 4 every canvas has a group with id `default` ("Default group"). `readCanvasDoc` adds it to a doc that has
  none, so it too is virtual until written, and it can't be removed. A board without `clusterId` belongs to it. **(call)**

## Commands

Canvas commands are a separate union, `CanvasCommand`, applied by `applyCanvasCommand(doc, command, ctx)` in
`src/shared/canvas.ts`. The shape mirrors `applyCommand`: it never mutates its inputs, throws `CommandError`, validates
the result with `validateCanvasDoc`, and returns `{ doc, resolved, inverse }`. `resolved` has every generated id filled
in, so replay is deterministic; `inverse` is the command that undoes it. The context is `{ actor, now, boardCount }`
in PR 1, where `boardCount` is the number of boards on the canvas, for the delete rule. PR 2 adds `newId` and
`boards`, which lists the canvas's boards with their frame sizes, so commands that place boards can check overlap
without reading board documents.

| Command | PR | Effect and validation | Inverse |
|---|---|---|---|
| `canvas.update { patch: { name?, description? } }` | 1 | Name 1–120 characters after trim, description up to 2,000. Other keys are refused. | `canvas.update` with the old values of the touched keys |
| `canvas.delete {}` | 1 | Sets `deleted`. Refused for `default` and while any board is on the canvas. | `canvas.restore {}` |
| `canvas.restore {}` | 1 | Clears `deleted`; refused when it isn't deleted. | `canvas.delete {}` |
| `canvas.placeBoard { boardId, x, y, areaId? }` | 2/3 | The board must be on this canvas; its frame may not overlap another frame. `areaId` puts it in that area, which grows to contain it. | the previous placement, or `canvas.unplaceBoard` |
| `area.add / update / move / resize / remove` | 3 | Look as columns (Lucide icon or inline raster logo ≤ 48 KB, never SVG; one tint). Areas don't overlap each other. `move { areaId, x, y }` moves the area's boards by the same delta in the same change. `resize` is an explicit rect (Fit to boards, MCP). A resolved `canvas.placeBoard`/`unplaceBoard` carries `areaRects` (the final rects, at most 2, sorted by id) so replay needs no boards; its inverse carries each old rect with `expected`. `remove` leaves its boards where they are, outside any area. | the matching opposite; an undo never reverts another person's area move |
| `group.add / update / remove` | 4 | `parentId` must name a group of this canvas; `group.update` renames and/or moves a group under another parent, and a parent that is the group or any group below it is refused (Review Focus 4). `default` is virtual, never stored, and `remove` is refused for it, while the group owns a board, or while it has child groups. | the matching opposite |
| `group.setMember { groupId, userId, role }`, `group.removeMember` | 4 | One member at a time, so two admins editing a group never overwrite each other. | the previous membership |
| `access.grant { userId }`, `access.revoke { userId }` | 5 | The canvas VIEWER list. | the opposite |
| `view.add / update / remove` | 6 | One view at a time, never the whole list. Targets and scopes must exist when written. | the matching opposite |

Undo follows the boards: the client keeps one undo stack per canvas session, and each entry is either a board change
or a canvas change, undone by sending its stored inverse to the document it came from. **(call)** A board's
`config.update` can't patch `canvasId` or `clusterId`; ownership changes through `board.setCluster { clusterId }` (PR 4),
a board command whose `check` hook runs in the canvas queue, so a group can't be removed while a board is being moved
into it.

Canvas creation is not a command, like board creation: `CanvasStore.create(id, name, description, actor)` writes a
version-0 doc whose `createdBy` records who and when. Canvas ids follow the board id rule (`^[a-z0-9][a-z0-9-]{0,62}$`),
so they are safe as directory names. Canvases and boards have separate id spaces.

A deleted canvas is a tombstone, not removed from storage **(call)**: its log keeps the deletion and who made it, it is
hidden from lists, its routes answer 404, its id stays taken, and `canvas.restore` brings it back. Since a canvas with
boards can't be deleted, nothing on a deleted canvas is lost.

## The canvas store

`CanvasStore` (`src/server/canvasStore.ts`) mirrors `BoardStore`: every canvas in memory, one promise queue per canvas,
`apply(canvasId, command, actor, opts)` that validates, commits through the backend and then updates memory and tells
subscribers, `changes(canvasId, { afterSeq })`, `subscribe(canvasId, fn)`. Change entries mirror board entries without
the card fields:

```ts
interface CanvasChangeEntry {
  seq: number; at: string; actor: Actor; command: CanvasCommand; inverse: CanvasCommand | null; principal?: Id;
}
```

- `BoardStore.open(backend)` opens both stores, so every existing caller gets canvases without a change; the canvas
  store is `boardStore.canvases`. **(call)**
- Work that must not race a canvas write runs in that canvas's queue through `withCanvas(canvasId, fn)`. Creating a
  board on a canvas (`canvases.createBoard(canvasId, id, title)`) and, from PR 4, `board.setCluster` do; that is how
  `canvas.delete` can safely count the boards on a canvas.
- Canvas change entries name no card. Their actor is a person or an agent, as on boards. Under login it is the signed-in
  user, and without login the request's actor. A canvas has no roster: actors aren't registered anywhere. **(call)**

## Storage

`StorageBackend` gains, on every backend:

```ts
interface LoadedCanvas { doc: CanvasDoc; changes: CanvasChangeEntry[] }
openCanvases(): Promise<LoadedCanvas[]>;                      // after open(), under the same lock; ordered by id
createCanvas(doc: CanvasDoc): Promise<void>;                   // refuses an id that exists
commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void>;  // resolved means committed
importCanvas(data: LoadedCanvas): Promise<void>;               // for migrate-storage: all or nothing, refuses an existing id
```

`importCanvas` isn't in the roadmap's list; `migrate-storage` needs it, as boards need `importBoard`. **(call)**

- **Files:** `<dataDir>/_canvases/<canvasId>/canvas.json` plus `changes.jsonl`. The log line is the commit point. On
  open, entries past `canvas.json`'s version are replayed with `applyCanvasCommand`, as boards are. The leading
  underscore keeps the board scan from taking it for a board, as with `_accounts`.
- **SQLite and Postgres:** schema migration 3 adds `canvases (id, version, state)` and
  `canvas_changes (canvas_id, seq, entry)`. A commit is one transaction over both tables.
- **Supabase:** the Postgres backend, unchanged.
- **`migrate-storage`** copies canvases with their logs before the boards (so every partial state stays openable), with the board rules: an id the target
  already holds stops the run before anything is copied, unless `--skip-existing`; a target canvas that is
  deep-equal to the source's counts as already copied, so a rerun is a no-op (Review Focus 5). Since the default
  canvas is virtual until written, a target that a server has opened but nobody used holds no canvas to clash with.

From PR 9 the backends gain `commitMany`. Stage 4 needs no write that spans two documents: each command touches one
board or one canvas. **(call)** `commitMany` was built in PR 9 on files (with a `_commits/` journal), SQLite and Postgres;
see "As built in PR 9" in `2026-11-09-linked-clones-design.md`.

**Lock order, from PR 9.** A write to a cloned card is retried in the canvas queue of its canvas. A canvas turn may hold
several board queues of its canvas (the owner's, then each host's); a board turn never awaits the canvas queue (it
enqueues on it synchronously and gives up its turn), so there is no cycle.

## REST and MCP

| Route | PR | Who (stage 4 end state) |
|---|---|---|
| `GET /api/canvases`: `CanvasSummary[]` (`id, name, description, version, boards`), deleted ones left out | 1 | canvases the caller can read |
| `POST /api/canvases { id, name, description? }`: 201 with the doc | 1 | SUPERADMIN |
| `GET /api/canvases/:id`: the doc | 1 | VIEWER of the canvas |
| `POST /api/canvases/:id/commands { command, actor, undo? }`: `{ doc, change }` | 1 | per command (`canvasCommandNeeds`; `config.update` of `layout` alone is `write`, any other key `manageBoard`) |
| `GET /api/canvases/:id/changes?afterSeq=`: the canvas log | 1 | VIEWER |
| `GET /api/canvases/:id/live`: the canvas socket | 2 | VIEWER (4403 `access removed` when the canvas is lost) |
| `GET /api/me?canvas=<id>`: the account with `superadmin` and a role per board of that canvas | 5 | the caller |
| `GET /api/canvases/:id/people`: `{ id, name, email, disabled }` of every account | 5 | ADMIN of any group of the canvas, or SUPERADMIN |
| `POST /api/boards { id, title, canvasId?, clusterId? }`: no `canvasId` means `default`, no `clusterId` the default group | 1 | ADMIN of the owning group |
| `GET /api/boards?canvas=<id>`: summaries gain `canvasId` | 1 | VIEWER |

Until PR 5, "SUPERADMIN" meant the server role `admin` (a new action `manageCanvas`, granted to `admin`), and every
canvas command needs it. MCP gains `list_canvases`, and `list_boards` takes an optional `canvas`. From PR 2 the tools
that place or create boards take `canvas`; the card tools need no canvas, since board ids are unique across canvases.

## Live: one socket per canvas (PR 2)

- `GET /api/canvases/:id/live` upgrades with the same Host, Origin and session rules as the board socket today.
- The client sends `{ t: 'subscribe', boards: Id[] }` and `{ t: 'unsubscribe', boards: Id[] }`. The socket joins each
  subscribed board's existing `Room` as one peer. Every board message keeps its current shape plus `b: boardId`, so
  pointers, presence and shared typing work unchanged per board. The canvas itself is one more room, which carries
  `{ t: 'canvas.change', change }`.
- **Subscriptions (call):** the client subscribes to the boards whose frame meets the viewport grown by half a viewport
  on each side, and unsubscribes a board 10 s after it left that region, so panning back and forth doesn't churn. On
  subscribing, the client fetches `/api/boards/:id/changes?afterSeq=<its version>` to catch up.
- **Loading (call):** opening a canvas loads the canvas doc and every board document of it over REST. Frames and the
  Far layer need every board's shape. Boards outside the subscribed region stay at the version they were loaded or
  last synced at until they come back into view.
- The per-board socket is removed in PR 2, once the client uses the canvas socket.
- With login, the socket's periodic recheck (60 s today) also rechecks the role on each subscribed board. A board the
  user can no longer read is unsubscribed with `{ t: 'denied', b, reason }`. Losing the canvas closes the socket with
  code 4403 and a reason that the client shows (Review Focus 2).

## Client: several boards on one canvas (PR 2)

- One React Flow instance per canvas. `src/shared/layout.ts` gains a board origin: every lane, column and card
  position is offset by its board's placement (`boardOrigin(placement)`), and culling and the Far layer work in canvas
  coordinates across all boards. The 1,000-cards-per-board budget holds with three full boards in view.
- **Unplaced boards (call):** a board with no placement (every board of the default canvas after the migration) is laid
  out by `placementOf(doc, boards)`: placed boards stay put, unplaced ones follow in a row to the right of them, in id
  order, 400 px apart, top-aligned. The server's overlap check uses the same function. A new board is placed at that
  spot in the same canvas queue, as a `canvas.placeBoard` by its creator.
- **Frames (call):** each board is drawn in a frame with a 48 px margin and a 56 px title bar above the top lane (the
  board title, and from PR 4 the owning group). Dragging the title bar moves the board (one `canvas.placeBoard`, one
  undo step, logged). Frames may not overlap when a placement is written. A board that later grows into a neighbour
  through its own lanes isn't refused, since board writes never wait on the canvas; the frames are then drawn
  overlapping until someone moves one.
- **Navigation:** Fit board fits the board under the pointer or the focused board. Fit canvas (new) fits every frame.
  A canvas switcher sits in the toolbar. The URL is `?canvas=<id>` and `?board=<id>` still works: it opens that
  board's canvas (superseded on how: it opens at the board's old view, not fitted to it; see As built, Call 6).
- Meeting gestures work on whatever board is under the pointer. N creates a card on the board and lane under the
  pointer; on empty canvas it does nothing. **(call)**

## As built in PR 2

Where building the first multi-board client decided something the sections above leave open or say differently:

- **Board changes on the socket (Call 3).** Board change entries ride the canvas socket as `{ t: 'change', b, change }`
  for each subscribed board; the client opens no `EventSource` per board (six HTTP/1.1 connections per origin would run
  out). The SSE route `/api/boards/:id/events` stays for API consumers. The per-board socket is gone and answers 404.
- **Frame format (Call 4).** Binary text frames carry the board id:
  `[kind][field][boardIdLen][boardId][cardIdLen][cardId][payload]`. Node ids are `"<boardId>/<cardId>"` and a frame is
  the node `frame:<boardId>`; two boards may hold the same card id.
- **The focused board (Call 5).** Board-level chrome (title, + Lane, + Column, Filters, Settings, Views, Check-in,
  presence, celebrations) belongs to the board of the last pointer-down on a frame or card; at open the `?board=` board,
  else the first by id. During a check-in walk focus doesn't move, Fit board / Fit canvas (keys and buttons) do nothing,
  and ⌘Z / ⇧⌘Z leave a board's placement on the stack with the notice "Boards don't move during a check-in". Filters act on
  the focused board only; the changed-since dots stay on every board (the baseline is canvas-wide state).
- **`?board=` (Call 6).** It opens with the old view of that board (zoom 0.7, its top-left where a lone board used to
  open), so old links and specs keep their coordinates. `?canvas=` opens fitted to all frames. Plain `0` is Fit board
  and `⇧0` is Fit canvas; the `0` key is reserved, so a card type whose gesture uses it loads as unavailable.
- **Placement permission (Call 7).** `canvas.placeBoard` and `canvas.unplaceBoard` need `manageCanvas` like every
  canvas command until PR 5 narrows them to `manageBoard`. The title bar is only draggable when the session may place.
  It is the only drag handle, it doesn't work during a check-in walk, and an overlap is refused with the 5 s canvas
  toast "Boards can't overlap".
- **Login-off identity (Call 12).** It is stored per canvas (`sab.person.canvas.<canvasId>`) and checked against every
  board's roster on the canvas; the first write to a board whose roster lacks the person appends them there first.
- **Socket rules (Call 13).** At most 64 subscribed boards per socket. Beyond that, a board not on the canvas, or (login
  off) an agent acting for someone not on that board's roster, is answered with `{ t: 'denied', b, reason }`. Each
  subscribe is answered with `{ t: 'welcome', b, connectionId, presence }`. The role-loss `denied` and the 4403 close are PR 5.
  The client never asks for more than 64: past that, the boards with a card open come first, then those nearest the
  view's centre, and boards waiting out their 10 s linger are let go early to make room. A `denied` board is dropped
  from the client's set (no new socket asks for it) and shows the board error "Not live: <reason>" until it leaves the
  view; coming back, it is asked for again.
- **Far.** The card nodes are hidden at Far, and the minimap is the app's own `CanvasMinimap`, drawn from the boards.

**Known limitations (PR 2).** Entering Far with three full boards has one worst frame of about 0.25 s (p95 stays within
budget). The minimap's card rectangles move on drop, not during a drag. Fit canvas can't fit full 1,000-card boards
vertically at the minimum zoom of 0.05. Placements and the overlap check use the stored board sizes, so a lane you
unfold locally can make its frame overlap the board below, in your view only.

## Areas (PR 3)

- An area is a rectangle with a title, description, icon or logo and tint, the column look reused. A board is in at
  most one area (`placement.areaId`). Dropping a board with its top-left corner inside an area puts it in that area, and the area
  grows, in the same change, to keep a 48 px margin around its boards. Areas never shrink on their own. **(call)**
- Areas don't overlap each other. A board outside every area may not overlap an area. **(call)**
- Moving an area moves its boards in one change, so one undo step. Concurrent card drags are unaffected (Review Focus 1).
- At Far zoom the area's tint and title are drawn on the Far layer. The title is scaled so it stays at least 14 screen
  pixels high. **(call)**
- Only a SUPERADMIN manages areas (as #11 proposes). **(call)**

Full design: `docs/superpowers/specs/2026-11-06-areas-design.md` (as built: its "As built in PR 3" section). Where it
says something different from the lines above (top-left membership, `area.resize`, `areaRects`), the areas design wins.

## User groups and clusters (PR 4)

- Groups live in the canvas doc and are per canvas: nothing crosses canvases. A group has a name, an optional parent
  and members, each `admin` or `editor`. The cluster of a group is the set of boards whose `clusterId` is that group.
- A SUPERADMIN creates, nests and removes groups. A group's ADMIN manages its members. Changing a board's owning group
  is `board.setCluster`, in the board's log, by a SUPERADMIN or by an ADMIN of both the old and the new group (**PR 5's**:
  in PR 4 only `manageCanvas` may do it). **(call)**
- Full design: `docs/superpowers/specs/2026-11-06-groups-design.md` (as built: its "As built in PR 4" section). Where it
  differs from the lines here, the groups design wins.
- The frame shows the owning group's name. The filter gains "Boards of cluster", which dims or hides other boards'
  frames.

## Roles (PR 5)

Built in PR 5; the details and the calls made are in `2026-11-07-roles-design.md`.

```ts
type EffectiveRole = 'superadmin' | 'admin' | 'editor' | 'viewer';
function effectiveRole(account: Account, canvas: CanvasDoc, board: Board | null): EffectiveRole | null;
```

1. `account.superadmin` gives `superadmin`, which may do everything.
2. With a board: look at the owning group, then each ancestor up to the root. The highest role the account holds as a
   member along that chain (`admin` over `editor`) is its role, so a department's ADMIN is ADMIN on every team board
   below it.
3. Otherwise, being on the canvas access list, or a member of any group of the canvas, gives `viewer`. **(call)**
4. Otherwise `null`: the canvas and its boards answer 404, never 403, so canvases you can't see stay unseen. **(call)**

The cycle check on group parents guarantees the walk ends. The walk also stops at a group it has already seen, as a
second guard.

`can(role, action)` keeps its shape:

| Action | Allowed |
|---|---|
| `read` | viewer and up |
| `write`: cards, relations, notes, check-ins, lanes, value cards, columns | editor and up |
| `manageBoard`: `config.update` (a `layout` patch alone is `write`), placing the board, shared views of the board | admin and up |
| `createBoard`, `manageCluster` (members, shared views of the cluster), `approveLink` (stage 5) | admin and up |
| `manageCanvas`: canvases, areas, groups, access, canvas- and area-scope views | superadmin |
| `manageUsers` | superadmin |

Lanes, columns and value cards stay EDITOR work, so a meeting runs exactly as today; only the settings dialog
(`config.update`) needs ADMIN. **(call)**

- **One guard:** `authorize(principal, { canvasId, boardId? }, action)` in `src/server/auth/authorize.ts`, used by
  the REST middleware, every MCP tool and the live socket. The action of a command comes from
  `boardCommandAction(command)` and `canvasCommandNeeds(command)`, both in `src/shared/permissions.ts`. A batch needs
  the strongest action among its commands. Tokens carry their owner's current roles, read on each request, as in
  stage 2.
- **Migration (idempotent, Review Focus 5):** at open, each user that has no `superadmin` field yet is migrated:
  - `admin` gets `superadmin: true`;
  - `editor` becomes an `editor` member of the default group of the default canvas;
  - `viewer` is put on the default canvas's access list.
  The canvas writes are logged with the actor `{ kind: 'agent', agentId: 'migration', initiative: 'self' }` **(call)**
  and are no-ops when already present. Writing `superadmin` last marks the user done, so a crash part way repeats only
  writes that are already no-ops. The stage-2 `role` field stays stored but is no longer read. `countAdmins` and the
  last-admin rule now count SUPERADMINs.
- **New sign-ins (call):** a new account gets VIEWER on the default canvas, which keeps today's behaviour (a new user
  can read). Other canvases need a grant. The first account still becomes SUPERADMIN (`promoteFirstAdmin`).
- **Client:** it reads `/api/me` (now with `superadmin` and a role per board of the open canvas, refreshed with each
  canvas change) and hides per board what the role can't do, the meeting gestures included: on a board where the user
  is VIEWER, ⌥-click, ⌃-click, N and drag do nothing there. The accounts screen gains the SUPERADMIN flag and canvas
  access. Group membership lives on the group screen.

## Views (PR 6)

- Shared views live in the canvas doc. They are edited one at a time (`view.add / update / remove`), and who may edit
  depends on the scope: board or cluster scope needs `manageBoard` or `manageCluster`; canvas or area scope needs
  `manageCanvas`. Everyone who can read the scope sees them.
- Personal views live in accounts storage (`listViews(userId, canvasId)`, `putView`, `deleteView` on every backend and
  in `migrate-storage`), shaped as `View` without `scope`, plus `ownerId` and `canvasId`. They aren't board data, so
  they aren't logged, like sessions. **(call)** Without login they are kept in the browser's localStorage. **(call)**
- **A jump** animates the viewport (400 ms ease; instant with reduced motion) to the target and applies the filter.
  A `board`, `area` or `lane` target is resolved when used, so it follows the object when it moves. A view whose target
  or scope no longer exists is hidden from the picker (`visibleViews(doc, boards, views)`), never broken.
- **Picker:** a toolbar menu plus `V`, which opens it with focus in its search field; `1`–`9` inside it jump to the
  first nine. **(call)** Never while typing in a field, and inert in the settings dialog, like the other shortcuts.
- **Migration (idempotent):** each board's `SavedView` becomes a shared board-scope view with id `<boardId>.<viewId>`,
  the target `{ kind: 'board', id: boardId, zoom: <preset> }` (`fitBoard` maps to no `zoom`), and the same filter.
  It runs at open: add the views missing from the canvas doc, then empty `board.views` with a `config.update`. Both are
  logged as the migration agent. A rerun skips views that exist and still empties the board list. From PR 6 a
  `config.update` that sets a non-empty `views` is refused. **(call)**

## Non-goals

- Anything across canvases: moving, linking or sharing boards, groups or views.
- Per-board role overrides, private clusters, area admins.
- Deleting boards (no flow deletes a board today), and a canvas-wide undo that spans documents.
- Stage 5 and later: linked clones, cross-board relations (built in PR 8, see `2026-11-08-cross-board-relations-design.md`), roll-ups.
- Board types are built (PR 7): `Board.type`, absent meaning `main`, is the one shared board-shape decision of stage 5; see
  `docs/superpowers/specs/2026-11-08-board-types-design.md`.

## Calls made by the designer

- The role calls (the guard asked twice, the migration, the people route, the client's roles) are in the roles design, "Calls made" and "As built in PR 5".
- The area calls (membership, growth, overlap, titles at Far, who manages) are in the areas design, "Calls made".
- The view calls (scopes and who manages, personal views, the filter rule, the picker, `V` and the jump, the migration) are in the views design, "Calls made by the designer" and "As built in PR 6".
- The group calls (the default group, `board.setCluster` in the canvas queue and the lock order, who may change what until
  PR 5, the filter's Dim and Hide) are in the groups design, "Calls made".

- `canvasId` on the board is optional (missing = `default`), set at creation and immutable; no board data is rewritten.
- The default canvas is virtual until its first write; it can be renamed, not deleted.
- A board naming a missing canvas refuses the open.
- Missing doc collections read as empty (`readCanvasDoc`), so later PRs need no data migration of their own for new
  fields.
- Canvas deletion is a tombstone with `canvas.restore`, refused while boards are on it.
- Canvas names are 1–120 characters, descriptions up to 2,000.
- `importCanvas` joins the storage interface; `commitMany` waits for PR 9.
- `BoardStore.open` opens the canvas store too (`boardStore.canvases`).
- Board creation and `board.setCluster` run in the canvas queue (`withCanvas`).
- Canvas change entries have no roster; actors are as on boards.
- Undo is one stack per canvas session, holding board and canvas entries.
- Live subscriptions: viewport plus half a viewport, 10 s before unsubscribing; all board docs load over REST.
- Unplaced boards: a row to the right, in id order, 400 px apart; frames have a 48 px margin and a 56 px title bar;
  growing a board isn't refused when it would overlap.
- N on empty canvas does nothing.
- Areas grow to fit and never shrink on their own; areas don't overlap; loose boards don't overlap areas; titles stay
  ≥ 14 px at Far; SUPERADMIN only.
- Every canvas has an undeletable `default` group; changing a board's owner needs ADMIN of both groups (PR 5's rule; PR 4 needs `manageCanvas`).
- Group membership implies VIEWER on the canvas; no access answers 404.
- Lanes, columns and value cards stay EDITOR work; only `config.update` and placement need ADMIN.
- Migration actor `migration` (an agent, self-initiated); new sign-ins get VIEWER on the default canvas.
- Personal views aren't logged; without login they live in localStorage.
- The view picker is `V`, `1`–`9` jump; saved board views migrate to `<boardId>.<viewId>`.

## Testing

- **Shared (Vitest):** `src/shared/canvas.test.ts` covers every canvas command: validation, the inverse undoing exactly,
  replay of `resolved` giving the same doc, `readCanvasDoc` defaults. From PR 2–6, tests for placement overlap
  (`placementOf`), area growth and moves, group cycles (A→B→A refused), `effectiveRole` (direct, through a parent, a
  deep tree, no access) and `visibleViews`.
- **Storage contract:** `src/server/storage/canvas-contract.ts` (`describeCanvasContract`) runs on file, SQLite and
  Postgres (Postgres only when `TEST_POSTGRES_URL` is set). It covers create, commit, reopen, a failed commit, import
  all-or-nothing, the default canvas staying virtual over reopens, and the migration rerun. PR 5 adds the role
  migration rerun and PR 6 the personal views.
- **`migrate-storage`:** `src/server/storage/migrate.buntest.ts` covers copying canvases, pre-stage-4 sources, reruns
  and clashes.
- **Server:** `src/server/app.test.ts` and `src/server/mcp.test.ts` cover the canvas routes and tools. From PR 5
  `src/server/auth/authorize.test.ts` covers the guard on REST, MCP and live; `src/server/live/socket.buntest.ts` covers
  subscribe, unsubscribe and denied.
- **e2e:** `canvas-boards.spec.ts` (PR 2), `areas.spec.ts` with Review Focus 1 (PR 3), `access.spec.ts` with cluster
  roles, canvas VIEWER, SUPERADMIN and demotion on an open socket (PR 5), and `views.spec.ts` (PR 6). The performance
  specs run with three 1,000-card boards in view from PR 2 on.
