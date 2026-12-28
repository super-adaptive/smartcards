# User groups and clusters (PR 4, #12)

> **Superseded in phase 3b (2026-11-11).** Groups, clusters, the owner picker, the Groups screen, the cluster filter and the group MCP tools are removed. Kept for the history and for the migration, which reads this data. The
> roles that apply now are in `2026-11-10-user-review-design.md` (2.4 and its "As built in UR3b").

Status: designed on 2026-11-06 for PR 4 of `../plans/2026-11-05-canvas-of-boards-roadmap.md`, on top of PR 3
(`canvas/03-areas`). It refines the "User groups and clusters (PR 4)" section of `2026-11-05-canvas-of-boards-design.md`
and follows the areas design (`2026-11-06-areas-design.md`) and its "As built in PR 3". Vision:
`2026-10-28-smartcards-design.md` §14. The roles that membership gives are #13 (PR 5). Nobody was available for
questions; every open point is decided under "Calls made" with why and what it costs if wrong, and marked **(call N)**
where it is used.

## Intent

A canvas with boards from many teams needs to say who owns each one. A **user group** is a team, a department or the
whole organisation: a name, an optional parent group, and members who are each ADMIN or EDITOR. The **cluster** of a
group is the set of boards it owns. Every board has exactly one owning group, shown on its frame. Ownership says
nothing about where a board is: a cluster's boards can sit in different areas, and an area can hold boards of several
clusters. The parent tree models the organisation (team → department → organisation); PR 5 gives members their roles
down that tree and PR 11 rolls boards up along it.

This PR builds the groups, the ownership and the screens. It does not enforce what membership allows: until PR 5,
managing groups and owners is SUPERADMIN work, which today means the server `admin` role (everyone with login off), as
for areas **(call 1)**. Nothing inside a board changes: lanes, cards, columns, the check-in and the meeting gestures work
as before.

## The model

```ts
// src/shared/groups.ts
type GroupRole = 'admin' | 'editor';
interface GroupMember { userId: Id; role: GroupRole }
interface UserGroup {
  id: Id;
  name: string;            // 1–120 characters after trim; unique on the canvas, case-insensitively
  parentId: Id | null;     // a group of the same canvas, or null at the top
  members: GroupMember[];  // sorted by userId, one entry per user
}
```

- `CanvasDoc.groups: UserGroup[]`. Its order carries no meaning: screens and pickers show `groupTree(groups)`.
- **The default group** **(call 4)**: every canvas has a group with id `default` and the name "Default group".
  `createCanvasDoc` starts with it, and `readCanvasDoc` puts it first in a doc whose `groups` is missing or lacks it, so
  it is virtual until written, as the default canvas is. It can be renamed and nested, never removed.
- `Board.clusterId?: Id`: the owning group. Missing means `default` (`clusterOf(board)`), so every board stored before
  this PR is owned by the default group of its canvas without a byte of board data rewritten. It is set only by
  `board.setCluster`, and it is stored only when it isn't `default`: setting it back to `default` removes the field
  **(call 4)**. `config.update` can't patch it, and new boards start without it **(call 16)**.
- The cluster of group G is the boards whose `clusterOf(board)` is G. A board's owning group is always a group of the
  board's own canvas: boards never change canvas, and a group is never removed while it owns a board.
- Limits **(call 6)**: at most `MAX_GROUPS = 200` groups per canvas and `MAX_GROUP_MEMBERS = 500` members per group;
  names at most `MAX_GROUP_NAME = 120` characters. Ids: generated on the server (`ctx.newId`) when `group.add` names
  none; a given id matches `GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/` (in `src/shared/ids.ts`, beside `CANVAS_ID` and
  `DEFAULT_GROUP_ID`) and is new on the canvas, as area ids **(call 5)**.
  Member `userId`s match the same pattern; account ids (`u-` and 32 hex digits) do.
- **Members are accounts** **(call 9)**: a `userId` is the id of a user in accounts storage. The doc stores ids only,
  never names or e-mail addresses **(call 10)**. With login off there are no accounts, so groups have no members, which
  matches today: without login everyone may do everything.

Shared helpers in `src/shared/groups.ts`, also the interface PR 5 and PR 11 build on. It is a leaf module (it imports
only `ids.ts` and types), so `commands.ts` and `validate.ts` can use `clusterOf` without an import cycle; the command
logic is in `src/shared/groupCommands.ts` **(call 23)**:

- `clusterOf(board: Pick<Board, 'clusterId'>): Id`: `board.clusterId ?? DEFAULT_GROUP_ID`.
- `defaultGroup(): UserGroup`: `{ id: 'default', name: 'Default group', parentId: null, members: [] }`.
- `groupChain(groups, groupId): UserGroup[]`: the group, then its parent, and so on up to the top. It stops at a
  missing parent and at a group it has already seen, so it ends on any list, even one that bypassed validation.
- `memberRole(groups, groupId, userId): GroupRole | null`: the highest role (`admin` over `editor`) the user holds as a
  member of any group in `groupChain(groups, groupId)`. PR 5's `effectiveRole` is this for `clusterOf(board)`, under
  the SUPERADMIN and VIEWER rules. It is written and tested here; nothing calls it for access until PR 5.
- `groupDescendants(groups, groupId): Set<Id>`: the group and every group below it (the same seen-guard).
- `groupTree(groups): { group: UserGroup; depth: number }[]`: depth first from the top-level groups, siblings by name
  (`localeCompare`, case-insensitive), so a list that has a cycle still lists every group once (a group on a cycle,
  unreachable from the top, comes last at depth 0).
- `groupErrors(doc): string[]`: count, unique ids matching `GROUP_ID`, exactly one `default`, trimmed names within the
  limit and unique case-insensitively, known parents, no cycle (`groups form a cycle through "<id>"`), members sorted,
  unique, with a valid `userId` and role, at most `MAX_GROUP_MEMBERS`. `validateCanvasDoc` appends it, so a cycle is
  refused on every write even if a command's own check missed it **(call 7)**.

## Commands

Group commands are canvas commands, applied by `applyCanvasCommand` (through `applyGroupCommand` in
`groupCommands.ts`) and
logged in the canvas change log with their actor, one group or one member at a time so two people editing groups never
overwrite each other. `CanvasApplyContext` gains `clusters: Record<Id, Id>`: every board of the canvas mapped to
`clusterOf(board)`, for the remove rule **(call 11)**. Under `ctx.replay` that rule is skipped; every other check is
about the doc alone, so it holds on replay too.

| Command | Effect and validation | Resolved | Inverse |
|---|---|---|---|
| `group.add { group: { id?, name, parentId? }, members? }` | Adds a group. Name rules; `MAX_GROUPS`; a given id must be new; `parentId` (default `null`) must name a group of this canvas, never the new group itself (checked before the parent lookup, so a given id naming itself says `would be its own ancestor`). `members` (sent by the undo of `group.remove`) must be valid members, each user once. | `id` filled in, name trimmed, `parentId` always present, `members` sorted (absent when none) | `group.remove { groupId }` |
| `group.update { groupId, patch: { name?, parentId? } }` | Renames and/or moves the group under another parent (`null`: to the top). A parent that is the group itself or any group below it is refused: `group "<id>" would be its own ancestor` (Review Focus 4). Other keys are refused, and so is a patch that changes nothing (empty, or only the current values; a change of case is a rename). | the applied patch (name trimmed) | `group.update` with the old values of the touched keys |
| `group.remove { groupId }` | Removes the group with its members. Refused for `default`, while it owns a board (`ctx.clusters`, skipped on replay) and while it has sub-groups. | as sent | `group.add` with the whole old group, its `members` included (absent when none) |
| `group.setMember { groupId, userId, role }` | Adds the user as a member with that role, or changes their role. Refused when the user already has that role. | as sent | `group.setMember` with the old role, or `group.removeMember` when they weren't a member |
| `group.removeMember { groupId, userId }` | Removes the member; refused when the user isn't one. | as sent | `group.setMember` with their old role |
| `board.setCluster { clusterId }` (a **board** command) | Sets the board's owning group, logged in the **board's** change log. The group must exist on the board's canvas; the same owner again is refused. Not allowed inside a `batch`. | as sent | `board.setCluster` with the old `clusterOf(board)` |

Errors are `CommandError` with stable phrases (MCP and the screens show them as the server's message):

- `group "<id>" not found` (code `not_found`); for `board.setCluster`, `group "<id>" not found on canvas "<id>"`;
- `group "<id>" already exists`, `a group named "<name>" already exists` (code `conflict`);
- `group "<id>" would be its own ancestor` (the cycle refusal);
- `the default group cannot be removed`, `group "<id>" still owns 1 board` / `… <n> boards`,
  `group "<id>" still has 1 sub-group` / `… <n> sub-groups`;
- `a canvas holds at most 200 groups`, `a group holds at most 500 members`, `group field "<key>" cannot be patched`,
  `group name must not be empty`, `group name must be at most 120 characters`, `role must be "admin" or "editor"`;
- `user "<id>" is already an admin of group "<id>"` / `… an editor of …`,
  `user "<id>" is not a member of group "<id>"`, and `user "<id>" is already a member of group "<id>"` for a
  `group.add` whose `members` name a user twice (code `conflict`);
- `group "<id>": nothing to change`, for a `group.update` whose patch is empty or sets only the current values;
- `user "<id>" not found` (code `not_found`, from the server's account check below);
- `board "<id>" is already owned by group "<id>"` (code `conflict`), `board.setCluster cannot be part of a batch`;
- `board field "clusterId" cannot be patched` (the existing `config.update` message for an unknown key).

## The server: queues, accounts and the lock order

- **`board.setCluster` runs in the canvas queue** **(call 2)**. `BoardStore.apply` sends it through
  `canvases.withCanvas(canvasOf(board), …)`, and inside that turn applies it in the board's queue through a private,
  non-routing `applyToBoard` (the public `apply` would route again and wait on its own turn), with a check that the
  group exists in the canvas doc (`CanvasStore.hasGroup(canvasId, groupId)`). The cost: a `board.setCluster` enters the
  board queue only when its canvas turn starts, so board commands sent after it may land before it while the canvas
  queue is busy. `group.remove` runs in the same canvas
  queue and counts owners from `ctx.clusters`, so a group can't be removed while a board is being moved into it, and
  the counted owners are never stale. Because the routing is inside `BoardStore.apply`, REST, MCP, undo and the seed all
  get it, with no route doing it by hand.
- **The lock order** (the doc PR 1 parked) **(call 3)**, written on `withCanvas` and here: *a canvas queue turn may
  wait on a board queue; a board queue turn never waits on a canvas queue.* Board `check` hooks are synchronous and read
  the canvas through `CanvasStore` getters (`hasGroup`), never through `apply` or `withCanvas`. Inside a `withCanvas`
  turn, a canvas command for the same canvas goes through `applyNow`, never `apply` (it would queue behind the turn it
  runs in and never start; `createBoard` already does this). No code path takes two canvas queues or two board queues at
  once.
- **Accounts check** **(call 9)**: `CanvasStore` checks, inside the command's queue turn just before applying it, that
  every user a `group.setMember`, or a `group.add` with members, names exists in accounts storage (`accounts.getUser`),
  else `user "<id>" not found`. Inside the turn, so member changes sent back to back keep their order (an `await` before
  queueing would let a later one overtake). Users are never deleted, only disabled, so the check can't go stale. A disabled user can stay or become a
  member: disabling already ends all their access.
- `BoardStore.clustersOnCanvas(canvasId): Record<Id, Id>` builds `ctx.clusters` from memory, like `framesOnCanvas`.
- `BoardSummary` (REST `GET /api/boards`, MCP `list_boards`) gains `clusterId`, always filled through `clusterOf`.

## Permissions until PR 5

> **Superseded by PR 5.** Roles from membership, the guard and the people route are in `2026-11-07-roles-design.md`; this section describes PR 4 only.

- `group.*` are canvas commands, so the canvas commands route already needs `manageCanvas`.
- `board.setCluster` arrives through the board commands route, which needs `write`. A new
  `boardCommandAction(command: Command): Action` in `src/shared/permissions.ts` says `manageCanvas` for it and `write`
  for everything else; the route checks it after `may('write')` **(call 19)**. PR 5 replaces both mappings with the
  roadmap's (`board.setCluster` by a SUPERADMIN or an ADMIN of both groups, member changes by the group's ADMIN under
  `manageCluster`), without touching a route.
- The client's `canManageCanvas` gates the Groups screen and the owner picker; everyone sees owners and can use the
  cluster filter.

## Storage and migration

- No backend changes. Groups ride in the canvas doc's JSON (`canvas.json`, the `state` column for SQLite and Postgres,
  Supabase being Postgres) and their commands in the canvas log; `clusterId` rides in the board's JSON and
  `board.setCluster` in the board log. The file backend replays both logs past their snapshots (`applyCanvasCommand`
  with `replay: true`, `newId: noNewId`, `clusters: {}`; `applyCommand` for boards) **(call 22)**.
- **Migration** (Review Focus 5): there is none to run. Pre-PR-4 canvas docs read with the default group, pre-PR-4
  boards are owned by it through `clusterOf`, and opening writes nothing. A rerun can't double anything because nothing
  ran. `migrate-storage` copies canvas docs and logs as read (`readCanvasDoc`, so the target stores the default group
  explicitly) and boards verbatim; a second run compares what both sides read, which is equal, so it is a no-op. The
  contract and migrate suites prove: pre-PR-4 data opens with every board owned by `default` and no file rewritten;
  groups, members and `clusterId` survive commit and reopen on every backend; `migrate-storage` copies them with their
  logs; a rerun copies nothing; and a source from before stage 4 (no canvases at all) still migrates.

## REST and MCP

- **REST:** no new route. `GET /api/canvases/:id` returns `groups`; `POST /api/canvases/:id/commands` takes the group
  commands; `POST /api/boards/:id/commands` takes `board.setCluster` (with `undo: true` for an undo, as any command).
  `GET /api/boards` summaries carry `clusterId`.
- **MCP** **(call 17)**. Group and owner writes join `CANVAS_TOOLS` (under a token they need `manageCanvas`, with the
  existing message `managing the canvas needs a SUPERADMIN (the server admin role)`):
  - `list_groups { canvas? }` (read): `[{ id, name, parent, members: [{ user, role }], boards: Id[] }]` in tree order;
    `parent` and `user` are ids, as `get_canvas`'s board `group` is the group id.
  - `set_group { canvas?, group?, name?, parent? }`: without `group` it creates one (`name` required, `parent` optional);
    with `group` (an id or the exact name, case-insensitive) it renames and/or moves it; `parent: null` moves it to the
    top. A call is one command, so atomic.
  - `remove_group { canvas?, group }`.
  - `set_group_member { canvas?, group, user, role }` and `remove_group_member { canvas?, group, user }`: `user` is an
    account id or an exact e-mail address (case-insensitive), resolved through accounts storage; `role` is `admin` or
    `editor`.
  - `set_board_owner { board, group }`: on the board's own canvas; one `board.setCluster`.
  - `get_canvas` lists each board's `group`; `list_boards` summaries carry `clusterId`.
  - MCP-only phrases: `group "<ref>" not found on canvas "<id>"`, `group "<ref>" is ambiguous; use its id`,
    `name is required to create a group`, `user "<ref>" not found`, `role must be "admin" or "editor"`, and the
    canvas ones from PR 3. The instructions text gains a paragraph: what a group and a cluster are, that every board has
    one owning group, that groups nest, that ownership doesn't decide where a board is.
- Before group tools are added, `src/server/mcp.ts` (1,032 lines) is split with no behaviour change **(call 18)**.

## Client

- **Owner on the frame** **(call 13)**: at Mid and Close the title bar shows the board title and, after it, the owning
  group's name in a small chip (`data-testid="frame-owner-<boardId>"`). At Far the Far layer draws the title only. The
  chip shows for every board, the default group included. Group names come from a `GroupsContext` (the doc's groups by
  id), so a rename shows on every frame at once.
- **Changing the owner** **(call 14)**: for those who may manage the canvas the chip is a button (it never starts a
  frame drag). A click opens a popover, not a dialog (`data-testid="owner-picker"`): the group tree as a list of
  options, the current one marked; choosing one sends one `board.setCluster` through the board's writes, pushed on the
  canvas undo stack as a board entry, so ⌘Z gives the board back to its old group in one step. A refusal (the group was
  removed meanwhile) shows the server's message in the board's notice. Esc or a press outside closes it. It works during
  a check-in walk: ownership moves nothing.
- **The Groups screen** **(call 15)**: a "Groups" button in the toolbar after "+ Area" (`data-testid="open-groups"`,
  for those who may manage the canvas) opens a dialog in the look of Board settings (`data-testid="groups-dialog"`):
  - the group tree, one row per group (indented by depth): its name (edited in place, saved on blur or Enter; empty
    keeps the old), a "Parent" select (top level or any group that wouldn't make a cycle: itself and the groups below it
    are left out), how many boards it owns (counted from `GET /api/boards?canvas=`, fetched when the dialog opens and
    after each change, since loaded boards out of view may be stale), and "Remove" (disabled with the reason as its tooltip: "The default group
    stays", "Owns N boards", "Has sub-groups");
  - under each row, "Members (N)" opens its members: each with name, e-mail and a Disabled tag when so, a role select
    (Admin, Editor) and "Remove"; "Add member" picks a signed-in user who isn't a member yet (disabled users left out) and
    a role. Names come from the users list, which only a SUPERADMIN can read (`/api/admin/users`);
  - with login off the members part says "Members are signed-in accounts. Sign-in is off, so groups have no members."
  - "New group": a name and "Add", added at the top level.
  Every change is its own logged canvas command, sent at once; refusals show inline under the row. The dialog follows
  remote changes (it reads the live canvas doc). Group edits are not on the undo stack: this is an admin screen, like
  Users.
- **The cluster filter** **(call 12)**: a "Cluster" select in the toolbar (`data-testid="cluster-filter"`): "All
  clusters", then the group tree. Choosing a group keeps that group's boards and those of every group below it as they
  are and dims every other board's frame and cards (the existing `.dimmed` look, and faint on the Far layer). A
  "Dim"/"Hide" toggle next to it (`data-testid="cluster-mode"`) hides them instead: their frames, cards and lines leave
  the canvas, the Far layer skips them and Fit canvas fits the boards that remain, leaving out areas whose boards are
  all hidden (empty areas stay in) **(call 24)**. The choice is per viewer and per
  canvas, kept in localStorage (`sab.cluster.<canvasId>`, wrapped in try/catch); a group that no longer exists reads as
  "All clusters". The board a check-in walk stands on is never dimmed or hidden. Where the board filter, the cluster
  filter and the walk meet on one card, one precedence holds: focus > hidden > dimmed **(call 24)**. The filter reads
  each loaded board's owner; a board out of view may show a stale owner until it is subscribed again. The filter never writes anything.
- **Permissions:** without `canManageCanvas` the chip is text, there is no "Groups" button, and the picker never opens.

## Non-goals

- Enforcing roles from membership (PR 5), private clusters, per-board overrides, group ADMINs managing their own
  members from the UI (PR 5 with `manageCluster`).
- Roll-ups along the tree (PR 11) and views scoped to a cluster (PR 6); this PR gives them `groupDescendants` and
  stable group ids.
- Groups across canvases, a board owned by two groups, choosing the owner when creating a board.
- Showing the owner at Far; a keyboard route to the owner picker (the Groups screen is keyboard-usable).

## Calls made

1. **SUPERADMIN only until PR 5:** every group command and `board.setCluster` needs `manageCanvas` (server `admin`;
   login off, everyone). *Why:* the stage-4 design gives group management to SUPERADMIN, and the finer rules (group
   ADMIN manages members; ADMIN of both groups moves a board) need `effectiveRole`, which is PR 5's. *Cost if wrong:*
   until PR 5 lands, a group ADMIN asks a server admin; PR 5 changes only the action mappings.
2. **`board.setCluster` is a board command in the board's log, routed by `BoardStore.apply` through the canvas queue**,
   with the group checked there. *Why:* the stage-4 design puts ownership in the board's log; routing in the store means
   no path can skip the queue. *Cost if wrong:* an owner change isn't in the canvas log, so a canvas-level audit reads
   board logs too; PR 11 can index them.
3. **Lock order: canvas queue, then board queue, never the reverse;** same-canvas commands inside `withCanvas` use
   `applyNow`. *Why:* the only nesting there is (`createBoard`, `board.setCluster`) goes that way; writing it down keeps
   PR 9's `commitMany` from inventing the other order. *Cost if wrong:* none known; a violation deadlocks one canvas,
   which the serialisation tests would catch.
4. **The default group is virtual and owns every board without a `clusterId`; `default` is never stored on a board.**
   It can be renamed and nested, not removed. *Why:* pre-PR-4 data opens unchanged and the migration is a no-op by
   construction (Review Focus 5); renaming lets an organisation call it what it is. *Cost if wrong:* if PR 5 needs to
   tell "never assigned" from "assigned to default", it can't; nothing planned needs that.
5. **Group names are unique per canvas, case-insensitively; ids are server UUIDs or a given `^[A-Za-z0-9_-]{1,64}$`.**
   *Why:* MCP and the pickers refer to a group by name, as areas by title; ids as areas. *Cost if wrong:* two teams
   with the same name need a suffix.
6. **At most 200 groups per canvas and 500 members per group.** *Why:* the canvas doc is rewritten on every canvas
   commit; this keeps the worst case near 6 MB and the usual one tiny. *Cost if wrong:* a constant; validation reads it.
7. **A cycle is refused three times:** by `group.add`/`group.update` with a clear message, by `validateCanvasDoc` on
   every write, and `groupChain`, `groupDescendants` and `groupTree` stop at a group already seen. *Why:* Review Focus 4
   asks for refusal at write; the traversal guards keep PR 5 and PR 11 safe on any stored data. *Cost if wrong:* none.
8. **`group.remove` is refused for the default group, while the group owns a board and while it has sub-groups;
   members don't block it** and its undo brings them back. *Why:* boards always have an owner and the tree never
   dangles; members are restorable. *Cost if wrong:* removing a department means removing or moving its teams first.
9. **Members are accounts, checked inside the queue turn; disabled users may be members; login off means no members.** One
   member per command, members sorted by user id. *Why:* roles in PR 5 are per account; users are never deleted, so the
   check can't go stale; inside the turn keeps member changes in the order they were sent (ruled after the pre-flight
   scan, F4); one per command keeps concurrent edits apart. *Cost if wrong:* login-off teams can't record
   membership until they turn sign-in on, which they need for roles anyway.
10. **The doc stores user ids only.** The Groups screen resolves names through the users list. *Why:* the canvas doc
    is readable by every VIEWER from PR 5 on; e-mail addresses don't belong there. *Cost if wrong:* PR 5 adds a small
    member-names route for group ADMINs (met by `GET /api/canvases/:id/people`).
11. **`CanvasApplyContext.clusters` is required** (board id → owning group); replay skips the owner rule. *Why:* as
    `boards` for overlap, the shared function stays pure and the server feeds it from memory; required means no caller
    forgets it. *Cost if wrong:* one more field in every context (client dry runs pass `{}`).
12. **The cluster filter includes sub-groups' boards; dim by default, hide on request; per viewer in localStorage.**
    *Why:* a department's view should show its teams' boards, as its roles will (PR 5); dimming keeps the canvas's shape
    for orientation; views (PR 6) will carry a cluster scope. *Cost if wrong:* a "this group only" option.
13. **The frame shows the owner as a chip at Mid and Close, for every board, and not at Far.** *Why:* "the frame shows
    the owning group" (#12); at Far only the title stays readable and the filter answers "whose boards are these".
    *Cost if wrong:* a canvas never using groups shows "Default group" on every frame until it is renamed.
14. **The owner is changed from the chip, in a popover, as one undoable board change.** *Why:* where the owner is
    shown is where it is changed; one command is one undo step; a popover isn't a dialog. *Cost if wrong:* a picker in
    Board settings can send the same command.
15. **The Groups screen is a dialog opened from the toolbar; its edits are not on the undo stack.** *Why:* group
    administration is not a meeting flow (as Users); every change is still logged with its inverse. *Cost if wrong:* a
    removed member is added back by hand.
16. **New boards are owned by the default group.** *Why:* creation stays as it is; PR 5 decides whether an ADMIN creates
    boards straight into their cluster (met by `clusterId` on `POST /api/boards`). *Cost if wrong:* one extra owner change per new board.
17. **MCP gets `list_groups`, `set_group`, `remove_group`, `set_group_member`, `remove_group_member` and
    `set_board_owner`; `get_canvas` and `list_boards` show owners.** *Why:* agents set up organisations as people do.
    *Cost if wrong:* six more tools to maintain.
18. **`src/server/mcp.ts` is split first, with no behaviour change** (PR 3's final review): the handler and protocol stay
    in `mcp.ts`; schemas, argument helpers, board tools and canvas tools move to `src/server/mcp/`, which the group tools
    then join. *Why:* 1,032 lines before six more tools. *Cost if wrong:* one refactor commit to review.
19. **`boardCommandAction` arrives now, minimal.** *Why:* the route needs a second action for one command, and PR 5
    names this function; adding it now means PR 5 extends rather than invents. *Cost if wrong:* none.
20. **The demo runs with login off, so it shows groups, nesting, owners and the filter, not members;** members are
    proven in `e2e/access.spec.ts`. *Why:* the demo project uses the login-off API, and members need signed-in
    accounts. *Cost if wrong:* the walkthrough doesn't show adding a member.
21. **UI words:** "Group" for a user group, "Cluster" for the filter over the boards a group owns, "Admin" and "Editor"
    for member roles (stored `admin`, `editor`). *Why:* #12's language; the roles read as in #13.
22. **No storage change;** the backends and `migrate-storage` are only tested. *Why:* PR 1 stores the canvas doc whole
    and boards are stored whole. *Cost if wrong:* none.
23. **`groups.ts` is a leaf; `GROUP_ID` and `DEFAULT_GROUP_ID` are in `ids.ts`; the command logic is in
    `groupCommands.ts`.** *Why:* `commands.ts` and `validate.ts` need `clusterOf` and `GROUP_ID`, while the command logic
    needs `CommandError` from `commands.ts`; one module would be an import cycle, as `CANVAS_ID` in `ids.ts` already
    avoids (ruled after the pre-flight scan, F6). *Cost if wrong:* one more file.
24. **Fit canvas in hide mode leaves out areas whose boards are all hidden;** the filter's looks follow focus > hidden >
    dimmed. *Why:* an area round hidden boards would keep the fit wide for nothing; one precedence rule keeps the
    board filter, the cluster filter and the walk from contradicting each other (pre-flight F14, F20). *Cost if
    wrong:* an empty-looking fit, or a dimmed card where a hidden one was meant; both are one function each.

## Testing

- **Shared:** `src/shared/groups.test.ts` (`clusterOf`, `groupChain` and `memberRole` through a parent and a 200-deep
  chain, on a cyclic list, `groupDescendants`, `groupTree` order, `groupErrors` per rule) and `src/shared/canvas.test.ts`
  (each group command's validation; the inverse undoing exactly; replay of `resolved` without boards; cycles A→B→A and
  A→B→C→A refused when written, Review Focus 4; `readCanvasDoc` adding the default group); `src/shared/commands.test.ts`
  (`board.setCluster`, its inverse, not in a batch, `config.update` can't patch `clusterId`).
- **Storage:** `describeCanvasContract` (groups survive commit and reopen; a remove and an owner change on one canvas
  are serialised; the account check; pre-PR-4 data owned by `default` with nothing rewritten), the board contract
  (`clusterId` survives), `file.test.ts` (logs ahead of their snapshots replay group commands and `board.setCluster`),
  `migrate.buntest.ts` (groups and owners copied with their logs; a rerun copies nothing; Review Focus 5).
- **Server:** `app.test.ts` (commands, 400 on a cycle, 404 for an unknown user, 403 without `manageCanvas` for group
  commands and `board.setCluster` under login, summaries with `clusterId`), `mcp.test.ts` (the six tools), and the
  split leaves `mcp.test.ts` and `mcp.cardTypes.test.ts` unchanged and green.
- **e2e:** `e2e/groups.spec.ts`; `e2e/access.spec.ts` (an admin manages members of signed-in users; an editor sees
  owners and the filter but manages nothing); `e2e/performance-canvas.spec.ts` with the cluster filter dimming two
  full boards, within the 50 ms p95 budget (the crowd budget holds on its own spec, unchanged).

## As built in PR 4

Where building decided something the sections above leave open or say differently:

- **Editors cannot change a board's cluster** (call 19, made firm). `board.setCluster` needs `manageCanvas`; over REST an
  editor gets 403. `boardCommandAction` is fail closed: any board command it does not list as plain `write` maps to
  `manageCanvas`, so a future command is guarded until PR 5 decides.
- **The cluster filter has Dim and Hide** (call 12 as worded) and a canvas chip "Cluster: <name> ✕" is the way back when
  hiding leaves no board on screen; the chip clears the filter.
- **Hiding the focused board moves focus to the first visible board**, so the toolbar and board chrome stay (commit
  03489a7).
- **The walkthrough** is `e2e/demo/groups.demo.ts` (`bun run demo groups`); it shows the boards that stay and why a group
  stays (it owns a board). The video is not published from the repo (`demo-output/` is git-ignored).
- **Proof:** `e2e/groups.spec.ts`, the access checks in `e2e/access.spec.ts`, and the frame budget with the filter
  dimming two full boards in `e2e/performance-canvas.spec.ts`.
