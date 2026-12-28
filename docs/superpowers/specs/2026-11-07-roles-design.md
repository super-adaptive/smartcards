# Roles (PR 5, #13)

> **Superseded in phase 3b (2026-11-11).** Roles no longer follow group membership: board admins, named editors and canvas admins replace it, and the canvas access list is gone. Kept for the history and for the migration, which reads this data. The
> roles that apply now are in `2026-11-10-user-review-design.md` (2.4 and its "As built in UR3b").

Status: designed on 2026-11-07 for PR 5 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 4
(`canvas/04-groups`). It refines "Roles (PR 5)" in `2026-11-05-canvas-of-boards-design.md`, which stays binding, and
builds on the groups design (`2026-11-06-groups-design.md`) and its "As built in PR 4". Vision:
`2026-10-28-smartcards-design.md` §14. Nobody was available for questions; every open point is decided under
"Calls made" with why and what it costs if wrong, and marked **(call N)** where it is used.

## Intent

Until now a signed-in user has one server-wide role (`viewer`, `editor`, `admin`) that applies to every board. A canvas
of boards owned by many teams needs roles that follow team membership. This PR makes four roles real:

- **SUPERADMIN**: an account flag. May do everything on every canvas: canvases, areas, groups, canvas access, users.
- **ADMIN**: per cluster. An ADMIN member of a group, or of any group above it, is ADMIN on that group's boards: board
  settings, placing the board, the group's members, new boards in the group, moving a board between groups they ADMIN.
- **EDITOR**: per cluster, the same way. Cards, relations, notes, lanes, columns, value cards and check-ins on the
  group's boards. A meeting runs exactly as it does today.
- **VIEWER**: the canvas-wide baseline. Being on the canvas access list, or a member of any group of the canvas, lets you
  read the whole canvas and every board on it. There is no per-board override, and no private board.

Without access to a canvas you can't tell it exists. With login off nothing changes: there are no accounts and everyone
may do everything.

The roles are enforced by one guard on every REST route, MCP tool and live-socket message. The client hides, per
board, what your role there can't do, the meeting gestures included. Data from before this PR is migrated once at open
(idempotent), so everyone keeps the access they had.

## The model

```ts
// src/shared/accounts.ts
interface User { /* stage 2 fields */ role: Role; superadmin?: boolean }   // `role` stays stored, never read again
// src/shared/canvas.ts (the slot PR 1 reserved)
interface CanvasAccess { userId: Id; grantedBy: Stamp | null }              // the migration's grant is stamped by the migration agent
interface CanvasDoc { /* … */ access: CanvasAccess[] }                      // sorted by userId, one entry per user
// src/shared/permissions.ts
type EffectiveRole = 'superadmin' | 'admin' | 'editor' | 'viewer';
type Account = Pick<User, 'id' | 'disabled' | 'superadmin'>;
```

- `superadmin` is missing on every stage-2 account until the migration writes it; `true` or `false` after. Only
  `superadmin === true` makes a SUPERADMIN (`isSuperadmin(user)`). The `role` field is read once more, by the
  migration, and never after **(call 12)**.
- `CanvasDoc.access`: `readCanvasDoc` reads a doc without it as `[]`, so docs written by PRs 1–4 open unchanged.
  `validateCanvasDoc` checks: user ids match `GROUP_ID` (account ids do), sorted, unique, at most
  `MAX_CANVAS_ACCESS = 2000` entries **(call 16)**, `grantedBy` a valid stamp or null (the migration stamps its agent; null stays valid).
- The doc stores user ids only, as groups do (PR 4 call 10).

### `effectiveRole`

```ts
function canvasRole(account: Account, canvas: Pick<CanvasDoc, 'groups' | 'access'>): 'superadmin' | 'viewer' | null;
function groupRole(account: Account, canvas: Pick<CanvasDoc, 'groups' | 'access'>, groupId: Id): EffectiveRole | null;
function effectiveRole(account: Account, canvas: Pick<CanvasDoc, 'groups' | 'access'>, board: Pick<Board, 'clusterId'> | null): EffectiveRole | null;
```

1. A disabled account has no role (`null`) **(call 12)**. Disabling already ends sessions and revokes tokens; this is the
   second guard.
2. `superadmin: true` gives `superadmin`.
3. With a board, `groupRole` of `clusterOf(board)`; with a group, `memberRole(groups, groupId, account.id)` from the
   groups helpers: the highest role held along the group's chain to the top (`admin` over `editor`), so a department's
   ADMIN is ADMIN on every team board below it. `groupChain` stops at a missing parent and at a group already seen, so
   the walk ends on any data.
4. Otherwise `viewer` when the account is on `access` or a member of any group of the canvas.
5. Otherwise `null`.

`effectiveRole(account, canvas, null)` is `canvasRole`. All three are pure, in `src/shared/permissions.ts`, and are the
only place a role is worked out; the server, the migration's tests and `/api/me` use them.

### Actions

`can(role: EffectiveRole | null, action: Action): boolean` keeps its shape; `null` may do nothing.

| Action | Least role | What |
|---|---|---|
| `read` | viewer | the canvas doc, its boards, logs, snapshots, live updates, pointers and presence |
| `write` | editor | cards, relations, notes, lanes, value cards, columns, check-ins, lane and column widths, agent presence |
| `manageBoard` | admin | `config.update` beyond widths (title, statuses, types, fields, relation types, people, agents, saved views), placing the board on the canvas |
| `createBoard` | admin | a new board in a group |
| `manageCluster` | admin | a group's members; moving a board out of or into a group |
| `approveLink` | admin | stage 5; used by PR 8 to decide a link whose board asks for ADMIN approval |
| `manageCanvas` | superadmin | canvases, areas, the group tree, canvas access |
| `manageUsers` | superadmin | the users screen: the SUPERADMIN flag, disabling, other users' tokens |

### What each command needs

A command needs one or more **needs**, each an action on a target. The target is the command's own board, the canvas, a
named board, or a named group:

```ts
type Need = { action: Action; on: 'board' | 'canvas' | { boardId: Id } | { groupId: Id } };
function boardCommandAction(command: Command): Action;          // the action on the command's own board
function boardCommandNeeds(command: Command): Need[];           // boardCommandAction on 'board', plus the target group of board.setCluster
function canvasCommandNeeds(command: CanvasCommand): Need[];
```

Both tables are records over every command type, so a new type without a line is a type error, and both fail closed: a
type they don't list (a client can send anything, `constructor` included) needs `manageCanvas` on the canvas, as
`boardCommandAction` already does.

| Board command | Needs |
|---|---|
| `card.*`, `note.*`, `relation.*`, `lane.*`, `valueCard.*`, `zone.*`, `checkIn.*` | `write` |
| `config.update` whose patch has only `layout` | `write` (lane and column widths are meeting work) **(call 5)** |
| `config.update` with any other key | `manageBoard` |
| `batch` | the strongest action among its steps (`write` < `manageBoard`); an empty or malformed batch: `write`, and `applyCommand` refuses it |
| `board.setCluster { clusterId }` | `manageCluster` on the board (its current group) and `manageCluster` on `{ groupId: clusterId }` **(call 3)** |

| Canvas command | Needs |
|---|---|
| `canvas.update / delete / restore`, `area.*`, `group.add / update / remove`, `access.grant / revoke` | `manageCanvas` on the canvas |
| `canvas.placeBoard { boardId }`, `canvas.unplaceBoard { boardId }` | `manageBoard` on `{ boardId }`, an area named in the placement included **(call 6)** |
| `group.setMember / removeMember { groupId }` | `manageCluster` on `{ groupId }` **(call 4)** |

"ADMIN of a group" is always the role along the group's chain, so a department ADMIN may move a board between two of its
teams and manage the teams' members, and a team ADMIN can't touch the department **(call 2)**. A group ADMIN may make
others ADMIN of the group and may remove themselves; a SUPERADMIN can always repair a group.

## The guard

`src/server/auth/authorize.ts`, made once per server from the store: `createAuthorize(store): Authorize`.

```ts
type Scope = { canvasId: Id; boardId?: Id; groupId?: Id };
interface Authorize {
  roleOn(user: User, scope: Scope): EffectiveRole | null;                      // from memory, synchronous
  authorize(principal: Principal | undefined, scope: Scope, action: Action): void;  // throws CommandError
  boardCommand(user: User, board: Board, command: Command): void;              // every need of boardCommandNeeds
  canvasCommand(user: User, doc: CanvasDoc, command: CanvasCommand): void;     // every need of canvasCommandNeeds
  readableCanvases(principal: Principal | undefined): (canvasId: Id) => boolean;
}
```

- **No principal means login off**: everything is allowed, as today.
- **No role answers 404** with exactly the message of a missing canvas or board (`canvas "<id>" not found`,
  `board "<id>" not found`), so canvases you can't see stay unseen. **A role that is too low answers 403** with
  `ROLE_DENIED` (`your role does not allow this`) over REST, and over MCP with a message that names the role needed
  (`deniedMessage(need)`) **(call 8)**.
- **Checked twice for every write** **(call 1)**: once before anything happens (the route or tool asks `authorize`, so a
  refused write never joins a roster or waits in a queue), and again **inside the document's queue turn**, just before
  the command applies, against the canvas doc as it is then. The second check rides the existing `check` hook:
  `loginWrite(user)` (REST, MCP, the live socket's text saves) gains `authorize.boardCommand`, and `CanvasStore.apply`
  gains the same `check` option, filled by `loginCanvasWrite(user)`. A demotion committed while a write waited in a
  queue therefore refuses that write, and nothing of it lands. The board check reads the canvas doc through
  `CanvasStore` getters, which the lock order allows (a board turn never waits on a canvas queue); `board.setCluster`
  already runs inside its canvas turn, so membership can't change under it.
- **The user is read on every request**, as in stage 2 (`authenticate` and `authenticateToken` read the account), so a
  token carries its owner's current roles. The live socket keeps the user of its session and refreshes it (Live below).
- Internal writes (the roster join, the migration, the seed, card type reactions) pass no user and aren't checked.

## Canvas access

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `access.grant { userId }` | Puts the user on the access list. The user must exist in accounts storage (checked inside the queue turn, as for group members); refused when already on the list: `user "<id>" already has access to canvas "<id>"` (conflict); `a canvas lists at most 2000 users`. | `grantedBy` filled from the actor and time (`grantedBy` may be sent only by an undo) | `access.revoke { userId }` |
| `access.revoke { userId }` | Takes the user off the list; refused when not on it: `user "<id>" has no access to canvas "<id>"` (not_found). Group membership is untouched: a member still reads the canvas. | as sent | `access.grant { userId, grantedBy }` with the old stamp |

One user per command, so two people editing access never overwrite each other, as with members. Both are logged in the
canvas log with their actor. MCP gets no access tools: granting access is a SUPERADMIN's job on the users screen
**(call 16)**.

## The SUPERADMIN flag and accounts

- `AccessPatch` becomes `{ superadmin?, disabled? }`. `describeChange` writes `superadmin off -> on` or
  `superadmin on -> off` in the role history. `decideAccess`'s last-admin rule counts SUPERADMINs that aren't disabled:
  `the last superadmin cannot be removed or disabled`. `countAdmins` counts SUPERADMINs; `promoteFirstAdmin` sets
  `superadmin: true` (the `--admin` setting still names who).
- `PATCH /api/admin/users/:id` takes `superadmin` and `disabled`. A body with `role` is refused: `role is no longer
  used: set superadmin, or add the user to a group` **(call 15)**. After a change of `superadmin` the server tells that
  user's open sockets (`connections.refresh(userId)`, Live below).
- Revoking another user's token needs `manageUsers` (`isSuperadmin`), as it needed `admin`.
- New on every backend: `markMigrated(id: Id, superadmin: boolean, stamp: AccessStamp): Promise<User | null>`. As one
  unit: when the user has no `superadmin` field, writes it and adds the role history line `migrated: <summary>`; when the
  field is set, changes nothing. Returns the stored user, null when missing **(call 13)**.

## The migration (Review Focus 5)

`migrateRoles(store)` in `src/server/migrateRoles.ts`, called at the end of `BoardStore.open` once the canvases are
open, so the server, the seed and every test store get it **(call 13)**. Users are taken in id order; each user without
a `superadmin` field is migrated by `migrateUser(store, user, actor)`:

- `role: 'admin'`: no canvas write; `markMigrated(id, true)`.
- `role: 'editor'`: `group.setMember { groupId: 'default', userId, role: 'editor' }` on the default canvas, unless they
  are already a member of the default group with either role; then `markMigrated(id, false)`.
- `role: 'viewer'`: `access.grant { userId }` on the default canvas, unless already on the list; then
  `markMigrated(id, false)`.

The canvas writes are logged with the actor `{ kind: 'agent', agentId: 'migration', initiative: 'self' }`. Disabled users
are migrated like everyone else, so re-enabling them gives back what they had. The flag is written last, so a crash part
way repeats only the canvas write, and that write is skipped because it is present. A second open finds every user
migrated and writes nothing. The default canvas and its default group stay virtual until a migration write (or any
other) needs them.

- **New sign-ins (call 14):** a new account is created as today (`role: 'viewer'`, no flag) and goes through the same
  `migrateUser` with the actor `{ kind: 'agent', agentId: 'sign-in', initiative: 'self' }`: VIEWER on the default
  canvas, flag `false`. Then the `--admin` rule may promote them. A sign-in by a user who still lacks the flag (a crash
  between the two) migrates them the same way. So the crash argument holds for sign-ins too.
- **`migrate-storage`** copies accounts and canvases verbatim, as before; it never migrates. A rerun before the target
  was opened is a no-op, as both sides read the same. The first open of the target migrates. A rerun after the target
  was opened finds accounts that differ (the flag and role history lines) and is refused before anything is copied, as
  for any target in use since: nothing is doubled **(call 18)**.

## REST

Every route asks the guard; no route decides on its own. `may(action)` becomes `guard(action, scopeOf)`, a middleware
that builds the scope from the route parameters (a board's scope is `{ canvasId: canvasOf(board), boardId }`).

| Route | Needs |
|---|---|
| `GET /api/me` | signed in. Answers `{ auth: 'oidc', user: { id, name, superadmin } }`; with `?canvas=<id>` also `roles: Record<boardId, EffectiveRole>` for every board of that canvas and `groups: Record<groupId, EffectiveRole>` (404 without read) |
| `GET /api/canvases`, MCP `list_canvases` | lists only canvases the caller can read **(call 26)** |
| `POST /api/canvases` | `manageCanvas` |
| `GET /api/canvases/:id`, `/changes`, `/live` | `read` on the canvas |
| `POST /api/canvases/:id/commands` | every need of `canvasCommandNeeds`, then again in the queue turn |
| `GET /api/canvases/:id/people` (new) | SUPERADMIN, or ADMIN of any group of the canvas: `[{ id, name, email, disabled }]` of every account, for the Groups screen **(call 17)** |
| `GET /api/boards` (`?canvas=`) | lists only boards of readable canvases |
| `POST /api/boards { id, title, canvasId?, clusterId? }` | `createBoard` on `{ canvasId, groupId: clusterId ?? 'default' }`; the board is created owned by that group in the same canvas turn **(call 7)** |
| `GET /api/boards/:id`, `/changes`, `/snapshots/:checkInId`, `/events` | `read` on the board; opening a board joins its roster only with `write` there |
| `POST /api/boards/:id/commands` | every need of `boardCommandNeeds`, then again in the queue turn |
| `POST /api/boards/:id/presence` | `write` on the board |
| `/api/admin/*` | `manageUsers` (a SUPERADMIN), browser session only, as today |

The SSE stream `/api/boards/:id/events` also closes when its user loses read on the board's canvas (checked on each
canvas change, from memory) **(call 27)**.

## MCP

- Every tool asks the guard. Read tools (`get_board`, `get_changes`, `list_people`, `get_canvas`, `list_groups`) need
  `read` and, without it, answer the tool error of a missing board or canvas. `list_canvases` and `list_boards` list only
  what the token's owner can read.
- Write tools need what their command needs, asked before the command is built, and again in the queue turn through
  `loginWrite`. The blanket gates go: the "read-only token" check over every write tool and the `CANVAS_TOOLS` check
  become the command's own needs, so `place_board` needs `manageBoard`, `set_group_member` and `remove_group_member`
  `manageCluster` on the group, `set_board_owner` the owner rule, and `set_area`, `move_area`, `remove_area`,
  `set_group`, `remove_group` `manageCanvas`.
- Refusals say which role is needed (`deniedMessage`): `you can read board "<id>" but not change it: that needs EDITOR in
  its group`, `that needs ADMIN of the group that owns board "<id>"`, `that needs ADMIN of group "<id>"`, `creating a
  board needs ADMIN of group "<id>"`, `that needs a SUPERADMIN`. The instructions text gains a paragraph on the four roles.

## Live

- **Upgrade:** `read` on the canvas, else 404 `canvas "<id>" not found`, as for REST.
- **Subscribe:** `read` on the board, else `{ t: 'denied', b, reason: 'no access' }`. Since VIEWER is canvas-wide, a
  board is readable whenever its canvas is; the rule is kept as a second guard.
- **Pointers and presence:** `read` (viewers show up and point, as today).
- **Text updates and recoveries:** `write` on the board, asked for every update with the user read again from storage,
  as today; the save then goes through `loginWrite`, so it is checked in the queue turn too.
- **Re-evaluation (call 10):** each socket keeps its user. On every change of its canvas the hub works out its canvas
  role again from memory; on each 60 s recheck it reads the user again (flag, disabled) as well; and
  `connections.refresh(userId)` (after an admin changes the flag) does the same at once. Then:
  - no role on the canvas: the socket closes with code 4403 and the reason `access removed`; the client shows
    "You no longer have access to this canvas." with a link to the other canvases, and doesn't reconnect;
  - a changed SUPERADMIN flag: `{ t: 'access', superadmin }`, on which the client reads `/api/me?canvas=` again.
  A demotion on a board keeps the socket and the subscription: the user can still read it. The next text update is
  refused (`text.error`, "You can view this board but not edit it", as today).
- **Text that was merged but not yet saved (call 11):** when a session's save is refused because the typist lost
  `write` in the meantime, the session doesn't retry it. It puts the field back to the last saved text, tells everyone in
  the card (`text.error` with "Not saved: <name> can no longer edit this board"), and carries on. Nothing is saved under
  another person's name, and no partial write remains.
- `Who.role` (the stage-2 role) leaves the room: a role is per board and is read per write **(call 19)**.

## Client

- **Roles per board (call 9):** `SessionGate` keeps the session and gains `refresh()`. On a canvas the client reads
  `/api/me?canvas=<id>` and provides `RolesContext` (`roles`, `groups`, `superadmin`). It reads it again on every
  `canvas.change`, on every board change whose command is `board.setCluster`, on `{ t: 'access' }`, and after a 403. A new
  value replaces the context only when some role in it changed, so a canvas change that changes no role re-renders no card
  node (the frame budget).
- `useBoardAccess(boardId): { role, canWrite, canManageBoard, canManageCluster }` replaces `useSession().canWrite` in
  every board component (lane headers and resizers, columns, card nodes and their handles, the board toolbar, overlays,
  writes, handlers). With login off every flag is true.
- **What each role sees:** on a VIEWER board, ⌥-click, ⌃-click, N and dragging cards do nothing there, and the board has
  no write controls (as a stage-2 viewer). EDITOR: everything of a meeting; no Settings button, and saved views are
  read-only. ADMIN: Settings and views, the frame's title bar drags, the owner chip opens the picker listing the groups
  they ADMIN. SUPERADMIN: everything, + Area, the Groups structure and the users screen.
  `canManageCanvas`/`canManageUsers` read `superadmin`.
- **The Groups screen** opens for a SUPERADMIN and for an ADMIN of any group of the canvas. An ADMIN sees the whole
  tree, edits the members of the groups they ADMIN (names from `/api/canvases/:id/people`), and sees the rest read-only;
  names, parents, "New group" and Remove stay SUPERADMIN's.
- **The users screen:** per user, a "Superadmin" checkbox (replacing the role select), Disabled, and "Canvases": every
  canvas with a "Can view" checkbox (`access.grant`/`revoke` on that canvas) and, when the user is a group member there,
  "member of N groups" (membership lets them view regardless). The last SUPERADMIN's checkbox is refused inline.
- **The account dialog** shows a "Superadmin" tag instead of "view only".
- **New board** (canvas picker): the form shows only when the user may create a board on some canvas, and gains an
  "Owner" select of the groups they ADMIN on the chosen canvas (all groups for a SUPERADMIN).
- **Refusals:** `ROLE_CHANGED` becomes "Your role has changed: this was not saved.", since the controls follow the role
  without a refresh.

## Follow-ups carried from PR 4

- **The demotion-close test** (deferred from PR 3): with the area editor, the owner picker or the Groups screen open,
  losing the role that opened it closes it, without a refresh. Tested in `e2e/access.spec.ts`.
- **`boardCommandAction`** is extended for the new actions (above).
- **The reason a group can't be removed (call 23)** shows as text under the disabled Remove (`aria-describedby`), so
  keyboard and touch users see it, not only a tooltip.
- **The Filters popover stays open (call 20):** `filtersOpen` moves from each `BoardController` to the canvas. When
  hiding the focused board moves focus, the popover stays open on the board that receives it.
- **Focus moves to a board in view (call 21):** `focusTarget(frames, hidden, viewport)` picks, among loaded boards that
  aren't hidden, the one with the largest part of its frame in the viewport, then the one whose centre is nearest the
  viewport's, then by id; null when none is left.
- **A board with an open card stays (call 22):** while a board has its card modal, Board settings, the status pop-up or
  the relation picker open, the cluster filter doesn't hide it (it is drawn dimmed) and focus stays, as for the walk's
  board. If an owner change by someone else would hide it, the board's notice says "<board> now belongs to <group>. It
  hides when you close this." When the last of those closes, the filter applies and focus moves by the rule above.

## Storage

- Users carry `superadmin` in their stored JSON (file records, the `state` column of SQLite and Postgres): no schema
  migration. `parseUser` accepts the field missing or a boolean.
- `markMigrated` on file, SQLite and Postgres (Supabase is Postgres), with the accounts contract.
- The access list rides in the canvas doc, `access.*` in the canvas log; the file backend replays them past the
  snapshot like any canvas command.

## Non-goals

- Per-board role overrides, private boards or clusters, area admins, roles across canvases.
- Group ADMINs granting canvas access, renaming or nesting groups, or creating groups.
- Showing who has which role on a board (a roster of roles); an audit screen over the role history.
- Verifying a real Microsoft Entra sign-in (no tenant).

## Calls made

1. **One guard, asked twice per write: before, and inside the queue turn.** *Why:* "one guard, no per-route logic"; the
   in-turn check closes the window between a demotion and a write already queued (Review Focus 2), and riding the
   existing `check` hook covers REST, MCP and text saves at once. *Cost if wrong:* a role computation per write in the
   turn; it is in memory.
2. **"ADMIN of a group" is the role along its chain.** *Why:* a department ADMIN is ADMIN on its teams' boards (the
   binding design), so the same reading for members and owners keeps one rule. *Cost if wrong:* a department ADMIN can
   reorganise teams' boards and members, which a stricter organisation would reserve to team ADMINs.
3. **`board.setCluster` needs `manageCluster` on the old and on the new group.** *Why:* the design's "ADMIN of both
   groups"; SUPERADMIN passes both. *Cost if wrong:* handing a board to a group you don't ADMIN takes a SUPERADMIN or
   that group's ADMIN.
4. **Members are a group ADMIN's; the tree is the SUPERADMIN's.** *Why:* the design gives members to the group ADMIN and
   structure to SUPERADMIN; ADMINs may appoint ADMINs and leave. *Cost if wrong:* an ADMIN can lock out a co-ADMIN; a
   SUPERADMIN repairs it.
5. **`config.update` of `layout` alone is `write`; any other key `manageBoard`.** *Why:* lane and column widths are sent
   as `config.update` and are meeting work (lanes and columns stay EDITOR's); everything else in it is the settings
   dialog or saved views. *Cost if wrong:* editors can't save views until PR 6 moves views out. **Resolved by PR 6:** views left `config.update` (it refuses a non-empty `views`), editors and viewers keep personal views, and shared views are managed per scope.
6. **Placing a board needs `manageBoard` on it, joining an area included.** *Why:* placement is in the design's
   `manageBoard` row; an area growing around a dropped board is part of the drop. *Cost if wrong:* a team ADMIN can grow
   an area by dropping a board in it; moving, resizing and removing areas stays SUPERADMIN's.
7. **New boards: `createBoard` on their owning group, chosen at creation (`clusterId`, default `default`).** *Why:* the
   design's "ADMIN of the owning group"; without a choice a team ADMIN could never create a board (PR 4 call 16 left
   this to PR 5). *Cost if wrong:* one optional field on the route and a select in the form.
8. **No role answers 404 with the message of a missing object; too low a role 403.** *Why:* canvases you can't see stay
   unseen (binding); the client already words `ROLE_DENIED`; MCP agents need to know which role to ask for. *Cost if
   wrong:* none known.
9. **The client reads roles from `/api/me?canvas=`, again after each canvas change, owner change, flag change and 403;
   the context changes only when a role does.** *Why:* the binding design puts per-board roles in `/api/me`; one source of
   truth; a stable context keeps 1,000 card nodes from re-rendering. *Cost if wrong:* one small request per canvas
   change; the controls lag the server by that request.
10. **The socket re-evaluates on each canvas change, each 60 s recheck and on `connections.refresh`; canvas loss closes
    it with 4403 `access removed`; a board demotion keeps it.** *Why:* membership and access live in the canvas doc, so
    a canvas change is when they change; the flag is in accounts, so the admin route tells the sockets. *Cost if wrong:*
    a flag change made outside the route (none today) shows within 60 s.
11. **A refused save of merged text puts the field back to the last save and says so; it is never saved as someone
    else.** *Why:* "no partial write remains" (Review Focus 2) and honest provenance; it can only happen in the ~2 s
    between a merge and its save. *Cost if wrong:* a co-editor's text typed in that window is lost with it.
12. **SUPERADMIN is `superadmin === true`; `role` is read only by the migration; disabled accounts have no role.**
    *Why:* the binding design; one flag, no fallback that keeps reading stage-2 data. *Cost if wrong:* none, since the
    migration runs at open before anything is served.
13. **The migration runs in `BoardStore.open`, per user in id order, canvas write first, flag last through
    `markMigrated`, which never overwrites a flag and logs a role history line in the same unit.** *Why:* every store
    gets it; a crash repeats only no-ops; a plain `changeAccess` writes nothing when nothing visible changes. *Cost if
    wrong:* one more storage method on three backends.
14. **New sign-ins go through the same per-user migration, as the agent `sign-in`.** *Why:* one crash-safe path for
    "who gets VIEWER of the default canvas"; the log says why a grant appeared. *Cost if wrong:* a canvas log line per new
    user.
15. **The users screen sets `superadmin` and `disabled`; `role` is refused with a pointer to the flag and the groups.**
    *Why:* an editable role nobody reads would mislead. *Cost if wrong:* scripts sending `role` must change.
16. **Canvas access is one user per command, at most 2,000 per canvas, accounts checked in the queue turn, and only on
    the users screen (no MCP tool).** *Why:* as members; the doc is rewritten whole on each commit; granting access is a
    SUPERADMIN's job. *Cost if wrong:* a larger organisation raises a constant; an agent can't grant access.
17. **Group ADMINs get the Groups screen for their groups' members, with names from a new `/api/canvases/:id/people`.**
    *Why:* the design gives members to group ADMINs; the users list is SUPERADMIN-only; PR 4 call 10 foresaw this route.
    *Cost if wrong:* every account's name and e-mail are visible to group ADMINs.
18. **`migrate-storage` never migrates roles; a rerun after the target was opened is refused.** *Why:* the copy stays
    verbatim and the first open migrates once; refusing a target that has changed since is the existing rule and doubles
    nothing. *Cost if wrong:* someone who reruns after starting the server must start from an empty target.
19. **`Who.role` leaves the live room.** *Why:* nothing reads it and it would be the stale stage-2 role. *Cost if wrong:*
    none.
20. **`filtersOpen` lives on the canvas.** *Why:* PR 4 follow-up: refocus closed the popover the viewer was using.
    *Cost if wrong:* the popover opens on whichever board is focused.
21. **Refocus picks the board with most of its frame in view, then the nearest, then by id.** *Why:* PR 4 follow-up:
    the first by id could be far off screen. *Cost if wrong:* one pure function to tune.
22. **A board with an open card, settings, status pop-up or relation picker isn't hidden until they close; it says
    why.** *Why:* PR 4 follow-up: another admin's owner change made the modal vanish mid-edit; the walk's board already
    has this exemption. *Cost if wrong:* a board outside the filter stays on screen, dimmed, while you finish.
23. **The Remove reason is visible text with `aria-describedby`.** *Why:* PR 4 follow-up: a tooltip on a disabled
    button reaches neither keyboard nor touch. *Cost if wrong:* one line of text per row that can't be removed.
24. **The demo runs on the access server (login on, fake provider), with the sign-in helpers moved to
    `e2e/access-helpers.ts`.** *Why:* roles need signed-in accounts, which the login-off demo server has none of.
    *Cost if wrong:* the demo depends on the access project's server being up.
25. **On a VIEWER board the gestures do nothing, silently, as for a stage-2 viewer.** *Why:* no dialog in a meeting; the
    board shows no write controls, which says enough. *Cost if wrong:* a viewer wonders why ⌥-click did nothing.
26. **Lists show only what the caller can read; a SUPERADMIN sees all.** *Why:* the 404 rule would leak through lists
    otherwise. *Cost if wrong:* none.
27. **The SSE stream closes on canvas loss.** *Why:* it is a live path too ("every REST, MCP and live path"). *Cost if
    wrong:* none.

## Testing

- **Shared:** `src/shared/permissions.test.ts`: `effectiveRole` direct, through a parent, a 200-deep chain, a cyclic
  list, via the access list, via membership elsewhere, disabled, none; `can` for every action and role; every command
  type of both tables (a test walks the record keys), `config.update` of `layout` alone, a batch's strongest step,
  `board.setCluster`'s two needs, unknown and prototype-key types failing closed. `src/shared/canvas.test.ts`:
  `access.grant/revoke` validation, inverses, replay, `readCanvasDoc` adding `access: []`.
- **Storage:** the accounts contract (`superadmin` survives, the last-admin rule over SUPERADMINs, `promoteFirstAdmin`,
  `markMigrated` writes once and logs once); `describeCanvasContract` (the role migration: admin, editor, viewer and
  disabled users; a rerun writes nothing; a crash after the canvas write and before the flag finishes on reopen with no
  second canvas entry; Review Focus 5); `migrate.buntest.ts` (pre-PR-5 accounts copied verbatim, a rerun before opening is
  a no-op, the opened target has the access).
- **Server:** `src/server/auth/authorize.test.ts` (the guard: scopes, 404 vs 403, the in-turn check refusing a write
  queued behind a demotion); `app.test.ts` and `access.test.ts` (every route for a stranger, a viewer, an editor, an ADMIN
  through a parent and a SUPERADMIN; lists filtered; `POST /api/boards` with `clusterId`; the admin PATCH); `mcp.test.ts`
  (every tool for a stranger and per role; the messages); `socket.buntest.ts` (upgrade 404, 4403 on access loss, the
  `access` push, a demoted text update refused); `textSession.test.ts` (a refused save puts the field back).
- **e2e:** `e2e/access.spec.ts` gains cluster roles, canvas VIEWER, SUPERADMIN, demotion with an open socket while
  typing (Review Focus 2) and the demotion-close test; `e2e/cluster-filter.spec.ts` the three focus follow-ups; the
  performance specs unchanged and within budget.

## As built in PR 5

Where building decided something the sections above leave open or say differently:

- **The migration's grant is stamped, never null** (corrects the model comment): `grantedBy` is the migration agent's stamp,
  as the migration section says. The `migrated:` line in a user's role history names the agent id (`migration` or
  `sign-in`) and uses the store clock.
- **A full default-canvas access list skips the viewer grant** instead of failing: at `MAX_CANVAS_ACCESS` the migration
  (at open) and a first sign-in still write the flag, the user has no canvas until a SUPERADMIN gives one, and the role
  history and the server log say `no canvas access: the default canvas lists 2000 users, the most it can`. Before, the
  sign-in failed on every attempt and an over-full stage-2 store could not open.
- **The people route returns every account** `{ id, name, email, disabled }` to any group ADMIN of the canvas (call 17, as
  built). Adding a member means choosing someone not yet on the canvas, so the list can't be narrower; the cost is that a
  team ADMIN can read the whole account directory with e-mail addresses. Narrowing it (an exact e-mail lookup, or no
  e-mail) is a small route and Groups-screen change.
- **Every access decision sits in `authorize.ts`**, including creating a canvas (`authorizeNewCanvas`, SUPERADMIN, no
  scope) and the people route (`authorizeGroupAdmin`); no route decides on its own. One `Authorize` is built per server
  and handed to REST, MCP and the hub. The guard reads the canvas through a non-copying `CanvasStore.roleCanvas` (read
  only, never mutated), because `get()` copies up to 2,000 access entries per write inside the board turn.
- **In-turn refusals carry the needed role**, so an MCP agent refused in the race window is told which role to ask for.
  MCP board write tools ask for `write` up front and the exact command in the turn.
- **MCP `set_presence` needs `write`**, like REST `/presence`; only a person's own socket presence is a read.
- **Lists and the SSE stream** follow call 26 and 27; on a deleted canvas the in-turn check answers 403 where the guard
  answers 404.
- **Only 4403 ends the canvas socket for good.** 1008 keeps its old behaviour (retry after 30 s): the server also sends
  1008 for "too many frames", "malformed message" and "hello first", which must not read as "You no longer have access"; a
  disabled account's retried upgrade is refused anyway.
- **A refused save is reverted, not retried** (call 11) when its user has vanished too.
- **The client** reads roles with `useRoles(canvasId, accessVersion)`: the `access` push bumps the version and `/api/me?canvas=`
  is read again. A failed read says so and is retried instead of leaving the page read-only without a word.
- **An owner change is heard from every source, not only the socket:** the client never sees changes of boards it hasn't
  subscribed, so a board feed reports any change of its board's group however it arrived (socket, catch-up, refetch, own
  write) and that bumps `accessVersion`. A board's first load doesn't count; a socket owner change for a board not loaded
  yet does.
- **Call 15 as built:** the users screen sets the flag through the existing `updateUser` (no separate function); the
  Superadmin tag sits in the account dialog, not the toolbar, so a SUPERADMIN's toolbar stays one line.
- **Call 21 as built:** "most of its frame in view" is the largest overlap area with the viewport, then the nearest, then
  by id. The canvas-global `filtersOpen` follows focus on a deliberate refocus (call 20). A board holding an open card or
  dialog is kept by the filter and says why on its own toolbar, since opening one focuses its board.
- **Known limits:** a socket that just lost the canvas still receives the `canvas.change` that removed it; an `access`
  message sent before the socket opens is lost (the page reads `/api/me` on load); the Users and Canvas picker fetch every
  canvas doc (one request per canvas, SUPERADMIN and Owner-group views only).
- **Proof:** `e2e/access.spec.ts` (26 tests), the full e2e run and the performance specs within budget in development and
  on the production build; the walkthrough is `e2e/demo/roles.demo.ts` (`bun run demo roles`), which runs on the access
  server (call 24).

