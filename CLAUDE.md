# Smartcards

Visual-management board (information radiator) for agent-driven work: an infinite canvas of flippable cards on
business-value swimlanes. Status is colour + badge, never columns. Built for a facilitator walking 15–20 stakeholders
through open items in a daily/weekly check-in, with agents creating and updating cards through REST/MCP.

**The design is the source of truth:** `docs/superpowers/specs/2026-10-28-smartcards-design.md`. Read it
before changing behaviour; update it when a decision changes.

## Status
Stage 1 is complete (all 18 tasks). Plan: `docs/superpowers/plans/2026-10-28-stage-1-board.md`; phase view (keep its
checkboxes current): `docs/superpowers/plans/2026-10-28-stage-1-roadmap.md`. Built: shared domain logic (`src/shared/`),
the server (`src/server/`: store, REST + SSE, MCP, demo seeding) and the client (`src/client/`: live sync, semantic zoom,
meeting gestures, undo, card editing, typed relations, filters and saved views, lane headers, board settings, check-in
mode with lane walk and summary, celebrations). `e2e/performance.spec.ts` guards the 1,000-card budget (no card DOM at
Far, culling at Close, p95 frame time < 50 ms for scroll, ⇧-scroll and drag pan at each zoom level and for a ⌘-wheel zoom
sweep); its board is seeded by `playwright.config.ts` before the API starts.

Stage 2 (design: `docs/superpowers/specs/2026-10-31-stage-2-backends-and-access-design.md`) is built for storage and
access: storage backends `file:`, `sqlite:`, `postgres://` and `supabase://` (verified TLS against a pinned root, session
pooler only tested; port 6543 refused), `migrate-storage`, OIDC login (optional since UR3a), viewer/editor/admin roles, personal tokens for REST
and MCP, and the user and token screens. `e2e/access.spec.ts` proves them in a browser against a fake provider
(`e2e/access-server.ts`, its own Playwright project on ports 4032/4033/5180; `e2e/recovery-server.ts` likewise for the recovery spec, on 4034/4035/5181). **Not done:** a real Microsoft Entra
sign-in, which has not been verified (no tenant available). Hosted deployment is not done yet.

Stage 3 (real-time collaboration) is built: a live socket (since stage 4 PR 2 one per canvas, `/api/canvases/:id/live`, same Host and Origin rule as REST,
session always required since UR3a), smooth pointers anchored to lanes, presence (people and agents), shared typing in the card
modal (Yjs, merged and saved on the server as plain text, recovered after drops, restarts and crashes, solo mode without a
socket), `bun run simulate` for any number of simulated users (20 is what's measured), and crowd tests. `e2e/access.spec.ts` also proves viewers, demotion,
disabling and the socket's refusals under login. **Not done:** the hosted deployment (no host chosen; it needs one long-running
process that accepts WebSockets) and a real Microsoft Entra sign-in, still unverified. Design: `docs/superpowers/specs/2026-11-01-stage-3-collaboration-design.md`; plan:
`docs/superpowers/plans/2026-11-01-stage-3-collaboration.md`; phase view (keep its checkboxes current): `docs/superpowers/plans/2026-11-01-stage-3-roadmap.md`.

Stage 4 (canvas of boards) PR 1 is built: canvases on the server. A canvas (`src/shared/canvas.ts`, `src/server/canvasStore.ts`) has its own version and change log; boards carry `canvasId` and existing boards sit on a virtual `default` canvas (never deleted). All four storage backends and `migrate-storage` carry canvases; REST `/api/canvases*`, MCP `list_canvases` and `list_boards { canvas }`; creation follows the `createCanvas` policy, and rename, delete and restore need a canvas admin (action `manageCanvas`); changed in 3b (it was the server `admin` role). Design: `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md`; roadmap (keep its checkboxes current): `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`.

Stage 4 PR 2 is built: several boards on one canvas, each in a frame with a title bar on one React Flow canvas. Placements are canvas commands (`canvas.placeBoard`/`unplaceBoard`; frames never overlap; unplaced boards sit in a row). One socket per canvas, `/api/canvases/:id/live`, replaces the per-board one: the client subscribes to the boards near the view (at most 64, the server's cap; a `denied` board shows "Not live: <reason>"). Board chrome follows the focused board; `0` Fit board, `⇧0` Fit canvas; `?canvas=` and `?board=`. Key files: `src/client/canvas/CanvasView.tsx`, `BoardController.tsx`, `src/client/live/useCanvas.ts`, `src/server/live/hub.ts`. Tests: `e2e/canvas-boards.spec.ts`, `e2e/performance-canvas.spec.ts` (three 1,000-card boards). Decisions and known limits: the design's "As built in PR 2" section.

Stage 4 PR 5 is built: roles (**replaced by phase 3b's roles below: group membership, `isSuperadmin`, the canvas access list and `/api/canvases/:id/people` are gone; what stays is the one guard, the double check in the queue turn, 404 for no role and the live `{t:'access'}` push**). `superadmin` is a flag on the account (`isSuperadmin`; the stage-2 `role` is stored but read once, by the migration). ADMIN and EDITOR come from group membership along the owner chain (a department's ADMIN is ADMIN on its teams' boards), canvas VIEWER from the canvas access list (`access.grant/revoke`, one user per command, at most 2,000) or from membership; `effectiveRole` and the actions are in `src/shared/permissions.ts`. One guard, `src/server/auth/authorize.ts`, serves every REST route, MCP tool and live-socket message and is checked again inside the queue turn, so a write queued behind a demotion is refused. No role answers 404, a too low role 403 naming the role needed. `migrateRoles` runs in `BoardStore.open` (idempotent: admin to SUPERADMIN, editor to EDITOR of the default group, viewer to the access list; new sign-ins get VIEWER the same way). `/api/me?canvas=` carries `superadmin` and a role per board, re-read on every `{t:'access'}` push, canvas change, owner change of a board (over the socket, a catch-up or a refetch), reconnect and 403, so roles change live; `GET /api/canvases/:id/people` gives group ADMINs account names for the Groups screen (every account's id, name, e-mail and disabled flag; see the design). The socket closes 4403 `access removed` when the canvas is lost, and a board demotion keeps it; lists and the SSE stream follow the same rules. The client hides per board what the role can't do (the meeting gestures included); the users screen sets SUPERADMIN, disabled and canvas access, and the Groups screen is open to group ADMINs. Also built: the PR 4 focus follow-ups (the cluster filter keeps your popover, view and open card; refocus picks the board in view; the Remove reason is visible text). Tests: `e2e/access.spec.ts` and `e2e/board-access.spec.ts` (phase 3b's roles; the PR 5 cases on cluster roles and the canvas access list went with them). `bun run demo access` records the walkthrough (it replaced `demo roles`). Decisions: the roles design's "As built in PR 5" (`docs/superpowers/specs/2026-11-07-roles-design.md`). **Not done:** a real Microsoft Entra sign-in is still unverified.

Stage 4 PR 6 is built: views. `View` (a name, a target: exact viewport, board, area or lane, an optional filter and a
scope) lives in the canvas doc as `CanvasDoc.views` with `view.add/update/remove`, one at a time; shared scopes are
board (a board admin) and area and canvas (a canvas admin; changed in 3b, it was board and cluster by ADMIN and area and canvas by SUPERADMIN, and a leftover cluster scope is skipped), and every reader of the canvas sees them
(`viewScopeNeed`, a leftover board view needs `manageCanvas`). Personal views are one record each in accounts storage on
every backend and in `migrate-storage`, edited over `/api/canvases/:id/my-views` (per-owner in-process queue, not
logged, no undo; the old no-login localStorage copy `sab.views.<canvasId>` is migrated once and dropped). A view whose board, area, group or
lane is gone is unavailable: hidden from most, shown with its reason to whoever manages it. The stage-1 saved views
migrate once at open into shared board views (`migrateViews`; log-and-keep, ids `<boardId>.<savedId>`, dotted ids only
through the `migration` apply option) and `config.update` refuses a non-empty `views`. The toolbar picker and `V` jump
with a 400 ms animation (instant with reduced motion); `v` is reserved so card types can't take it. MCP `list_views`,
`save_view`, `remove_view`. An undone `view.add` carrying `createdBy` is accepted only as the exact logged removal.
Tests: `e2e/views.spec.ts` on the access project (the stage-1 fixture is the `legacy-views` canvas in
`e2e/access-server.ts`). `bun run demo views` records the walkthrough. Decisions and known limits: the design's "As
built in PR 6" section (`docs/superpowers/specs/2026-11-07-views-design.md`).

Stage 5 PR 7 is built: board types. `Board.type` (read through `boardTypeOf`; absent means `main`, nothing is written to
existing boards, and a stored `main` is invalid) names the rules a board runs under. Types are built in, not loaded:
`src/shared/boardTypes/` holds the contract (`api.ts`), the registry (`boardTypeRegistry`, `BUILT_IN_BOARD_TYPES`,
`COMMAND_OWNER`, `typeAllows`, `frameSizeOf`, `crossBoard`), `main` (today's board: every core command, value-card
link checks and the settle passes as its hooks) and the test-only `test-strip` (`fixture.ts`, never registered by the
server). The shared apply asks the type on new writes only, never on replay: sent, logged and inverse steps are checked
against its allowed commands, then `checkWrite`, `settle` and `validate` run. A refusal is `invalid` (400): `board
"<id>" is a "<type>" board, which does not allow "<command>"`; role checks answer first. A stored board of an unknown
type stops the server from opening (`StoreOptions.boardTypes` replaces the registry in tests). `POST /api/boards` takes
an optional `type`; `BoardSummary.type` is in the board lists and MCP `list_boards`. No user-visible change and no demo:
only `main` exists. Decisions and known limits: the design's "As built in PR 7"
(`docs/superpowers/specs/2026-11-08-board-types-design.md`).

Stage 5 PR 8 is built: cross-board links. `CanvasLink` (a typed link between a card on one board and a card on another
board of the same canvas; `src/shared/links.ts`) lives in the canvas doc as `CanvasDoc.links`, changed by `link.add`,
`link.decide` and `link.remove`, one link at a time. The rule: an EDITOR of both boards makes the link active at once;
otherwise the other board's `incomingLinks` setting (`open`, `editor`, `admin`; absent means `editor`) decides: `open`
makes it active, `editor` and `admin` make it pending with that approval level copied onto it. Pending links are decided
by an EDITOR (`write`) or an ADMIN (`approveLink`) of the consenting board. (Before UR3a, without login every link was active at once; sign-in is always on now.)
Pending links are drawn dashed, rejected ones not at all. A link whose card or board is gone stays and is shown
dangling; undoing the deletion makes it whole. Chain highlighting follows active links across boards (blocked chains
across boards is built, UR7). `LINK_TYPES` is a fixed copy of blocks, needs and relates-to. Link steps are
logged once, in the canvas log, and arrive live on both boards. MCP `list_links`, `add_link`, `decide_link` and
`remove_link`. Tests: `e2e/links.spec.ts` on the access project and the `perfl` describe in
`e2e/performance-canvas.spec.ts` (two boards of 1,000 cards, 300 links). `bun run demo links` records the walkthrough.
Decisions and known limits: the design's "As built in PR 8"
(`docs/superpowers/specs/2026-11-08-cross-board-relations-design.md`).

Stage 5 PR 9 is built: linked clones. One card shown on two boards of a canvas: it lives on its owning board; a host
board holds a clone (`Board.clones`: where the card sits there, `clone.add`/`clone.move`/`clone.remove`/`clone.restore`,
one at a time). A change to the card goes to the owner and is logged there with the owner's roles; each host's log gets
a reference entry `clone.noted`, written by the server only (refused with 403 for every role, organisation admin included; a
forged `clone.restore` gets 409). Both land as one through the new `StorageBackend.commitMany` (all-or-nothing on files
through a `_commits/` journal, SQLite and Postgres; `migrate-storage` copies clones). A write on a cloned card is
retried in the canvas queue, and while it waits every later write on that board follows it there; the lock order is now: a canvas turn may hold several board queues of its canvas, and a
board turn never awaits the canvas queue. Roles: EDITOR of the owner changes the card, EDITOR of the host moves or
removes the clone. A card deleted on its owner leaves a greyed placeholder on the host; the owner's undo heals it. Marks:
`clone-mark-<clone id>` on the clone, `also-on-<cardId>` on the owner's card; a refused action shows in the
toolbar's `span.error`. Dropping a card on another board's lane makes a clone. MCP `clone_card` and `remove_clone`; the
card tools follow a clone to its card. `e2e/clones.spec.ts` (access project), `e2e/performance-clones.spec.ts` (canvas
`perfc`), `bun run demo clones`. Decisions and known limits: the design's "As built in PR 9"
(`docs/superpowers/specs/2026-11-09-linked-clones-design.md`).

Stage 5 PR 10 is built: the story map, the first board type besides `main` (`Board.type` `story-map`, `Board.storyMap`).
Columns run across the top, each feeding one lane of its main board (chosen when the column is made); cards sit in
invisible slots, top to bottom, and a drop into a taken slot pushes the cards below down (insert-and-push). The slice
line marks how many slot rows are above it; Release slice is one `commitMany` of `storyMap.release` on the map and the
server-only `card.arrive` on main (403 for every role): each card above the line moves whole to its column's lane on
main and leaves a linked clone (PR 9) in its slot, marked released. Its undo, `storyMap.unrelease` with `card.depart`,
is one step on both boards and is refused after a main board edit of a released card. The board-type contract gained
`apply` (the type's own commands, on replay too), `init` and `vetoLinked`, so deleting a main lane that a column feeds
is refused; the client hides what a type refuses through `boardAllows`. A story map is made beside its main board
("Story map" on the board decorator, for whoever may edit the main board and may create a board on its canvas under the `createBoard` policy). MCP `create_story_map`, `add_story_column`, `place_story`, `set_slice`
and `release_slice`. `e2e/story-map.spec.ts` (access project), `e2e/performance-story-map.spec.ts` (`perfs`), `bun run
demo story-map`. Decisions and known limits: the design's "As built in PR 10"
(`docs/superpowers/specs/2026-11-09-story-map-design.md`).

Stage 6 PR 11 is built: zoom-level roll-ups, cut by area since phase 3b (task 7), with board tiles since user-review phase 6.
Zoomed out within Far there are two levels, worked out in the browser (`src/shared/rollup.ts`: `boardFigures`,
`boardTileFigures`, `areaTileFigures`, `linkBlocked`, `areaTiles`, `rollUp`; nothing is stored). Below a card width of 30 px
(zoom 0.135, left at 0.165) every board's frame gives way to its read-only **board tile** (`src/client/rollup/BoardTileNode.tsx`:
title and admin, cards per status, blocked and top goals, internal relations per type, external links per type Out and In,
counts and %, and an empty chart slot); below 18 px (0.081, left at 0.099) the boards of each area (`placement.areaId`) give
way to one **area tile** (rows per board, totals by status role, Internal and External summed), and a board outside every
area keeps its board tile. A canvas with boards but no area has only the board-tile level. 10 % hysteresis, a 200 ms fade;
frames stay hidden under their tiles. The level chip (`rollup-level`) reads `Boards` / `Board tiles` / `Areas` and pins a
level for the viewer; `View.level` saves it in a view (`{ kind: 'boardTiles' }`, or `rollUp` of any depth, 0 included, read as
Areas and saved at depth 1; `level: null` removes it; MCP `save_view` takes `"boards"`, `"tiles"` or a number). Clones are
never counted and story maps show stories and released. A board tile's head or figure row jumps to the board, a goal to its
lane, an area tile's head one level in (clamped so the target is shown). Boards past the 64-subscription cap say "Not live",
read from `CanvasState.subscribed`. `e2e/board-tiles.spec.ts` and `e2e/aggregation.spec.ts` (access project),
`e2e/performance-aggregation.spec.ts` (canvas `perfa`, seeded with `seed-demo.ts --boards` and one 1,000-card board),
`bun run demo board-tiles` and `bun run demo aggregation`. Decisions and known limits: the design's "As built in PR 11"
(`docs/superpowers/specs/2026-11-10-aggregation-design.md`) and the user-review design's "As built in UR6"
(`docs/superpowers/specs/2026-11-10-user-review-design.md`, under 2.5).

Fitted tiles (phase 6b) changed how those tiles look: the 360 px panel is gone. Both kinds of tile pick the richest
layout that fits their box (`pickAreaLayout`, `pickBoardLayout` in `src/client/rollup/fit.ts`), so nothing is cropped or scrolled; an area tile is a 4:3 box that replaces its area (shrunk about
its centre, never below half, when two overlap), with a strip per board and no goals, and a board tile leaves out empty
sections. Since 2026-11-20 a board tile is a 4:3 box with its frame's surface, grown to hold its title and status counts at
the level's entry zoom, and overlapping board tiles are pushed apart, never shrunk (`boardTileRect`, `pushApart` in
`geometry.ts`; `boardTileLevelLayout`, `areaLevelLayout` in `tiles.ts`); area tiles don't give way to them. Red dotted **blocking lines** join tiles whose cards block each other (active `blocks`/`needs` links, neither
card closed), one per pair of tiles at both levels, with a hover card (`src/client/rollup/BlockingLines.tsx`). Fit canvas
and a `?canvas=` open fit what the level they land at draws (`planFit` in `src/client/rollup/canvasFit.ts`). Guard: `e2e/aggregation.spec.ts`, `e2e/board-tiles.spec.ts`,
`e2e/performance-aggregation.spec.ts`. Decisions and known limits: the design's "As built"
(`docs/superpowers/specs/2026-11-13-fitted-tiles-design.md`).

User-review phase 1 (card faces) is built: the front face is hidden once a card is flipped (at the flip's midpoint, at
once with reduced motion; on unflip the face shows at once and the opaque back covers it) and the clone chip sits in the
close look's layout flow (an absolute icon only at Mid); the New flag and the story map's "Now in" note still overhang
the card, safe because they inherit the front's hidden visibility; clones and sources carry one chip look
(`src/client/canvas/CloneChip.tsx`: Lucide Link icon, then the location; `CloneLocationChip` "Owner · Lane" on a
clone, `ClonedOnChip` "Test" / "Test +2" on the source, on both faces; icon only at Mid, clickable text at Close), and
a plain click on it jumps to the other card (`src/client/canvas/cardJump.ts`; several clones open a small list;
modifier clicks still reach the card's gestures; ignored during a check-in walk). Guard: `e2e/card-faces.spec.ts`;
`bun run demo card-faces` records the walkthrough. Design: `docs/superpowers/specs/2026-11-10-user-review-design.md`;
roadmap (keep its checkboxes current): `docs/superpowers/plans/2026-11-10-user-review-roadmap.md`; decisions: the
linked-clones design's "As built in UR1".

User-review phase 2 (link meaning) is built: a relation type has an optional inverse name (`RelationTypeDef.inverse`;
the built-ins read Blocked by / Needed by / Relates to while they keep their default name, a renamed or custom type
without one reads its own name both ways; board settings have an "Inverse name" input; helpers `linkSentence`,
`relationPhrase` and `edgeLabel` in `src/shared/links.ts`). Cards read a line from their own side ("Blocks A" / "Blocked
by B", no arrows), the picker after a drag offers the sentence it will make ("B blocks A", keys B, N, R), and every line
shows its verb in the type colour at its midpoint at Close and Mid (SVG text in `RelationEdge`/`LinkEdge`, culled with
the edge; "(pending)" on a pending link; the size follows the zoom in whole steps, `labelScale`, so it reads at Mid).
Since 2026-11-14 a line at Mid and Close draws only on demand (`src/client/canvas/lineReveal.ts`): a card of it hovered
(lingers 400 ms, held while on the line) or selected, the walk's card, both ends in the shown chain, or the line selected;
e2e specs call `revealLines(card)` from `e2e/helpers.ts` before acting on a line.
`relation.reverse` (board) and `link.reverse` (canvas, one undo step; the consent is asked again from the reversing
side, so an active link may turn pending; a rejected link can't be reversed) are reachable from the card editor and MCP
`reverse_relation` / `reverse_link`. Guard: `e2e/links.spec.ts`, `e2e/relations.spec.ts`; `bun run demo link-meaning`
records the walkthrough. Design: the user-review design's 2.3; decisions: the cross-board design's "As built in UR2".

User-review phase 3a (accounts and sign-in) is built: sign-in is always on. Local accounts with an e-mail and an
argon2id password (`Bun.password`, 10 to 200 characters) live in the accounts storage of every backend and in
`migrate-storage`; `User.kind` is member or viewer (a viewer is capped at viewer). The server-rendered sign-in page
(`GET /auth/login`, `POST /auth/password`, `/auth/change-password`; `GET /auth/oidc` starts the provider) replaces
`--auth none` and the identity picker; ten failures in 15 minutes per e-mail and per address (IPv6 per /64) answer 429 with `Retry-After` (loopback peers are
counted per e-mail only; behind a proxy set `--trusted-proxy`, #41); a password set
by someone else forces a change at the next password sign-in (403 `password change required` until then). The account
badge is a menu (My tokens, Users, Change password, Sign out); the admin creates users, resets passwords and sets
kinds on the Users screen. Bootstrap: `--admin <email>` with `SMARTCARDS_ADMIN_PASSWORD`, or a printed one-time
password. `bun run seed --org` writes the Meridian Freight organisation (`src/server/seed/`) with a seed-only clock;
Playwright's `setup` project (`e2e/auth.setup.ts`, `e2e/auth.ts`) signs in once per role and server (admin, member Ann,
viewer Hannah; `e2e/.auth/`, git-ignored), and every spec and demo starts from those states. Roles were PR 5's
until 3b. Key files: `src/server/auth/` (`passwords`, `bootstrap`, `signInPage`, `oidc`, `admin-routes`),
`src/client/settings/Account.tsx`, `Users.tsx`, `ChangePassword.tsx`. Tests: `src/server/auth/*.buntest.ts`,
`src/server/seed/org.buntest.ts`, `e2e/access.spec.ts`. `bun run demo sign-in` records the walkthrough. Decisions and
known limits: the design's "As built in
UR3a" (`docs/superpowers/specs/2026-11-10-user-review-design.md`, under 2.4). **Not done:** a real Microsoft Entra sign-in.

User-review phase 3b (roles; groups removed) is built, in the user-review design's 2.4 and its "As built in UR3b". Roles
follow the place: an organisation admin (`User.orgAdmin`, was `superadmin`), a member and a viewer-kind account, and
per canvas a canvas admin (`CanvasDoc.admins`, `canvas.addAdmin/removeAdmin`), per board a board admin, named editors
and an editing rule (`Board.access`: `admins`, `editors`, `editing` `everyone` or `named`; `board.addAdmin`,
`removeAdmin`, `addEditor`, `removeEditor`, `setEditing`; read through `boardAccessOf`). At least one board admin and one
canvas admin always remain. Everyone signed in reads every canvas and board. Roles are `src/shared/roles.ts` and
`src/shared/permissions.ts` (actions and `Need`), still one guard (`src/server/auth/authorize.ts`) checked again in the
queue turn. Groups are removed (`CanvasDoc.groups`, group commands, `Board.clusterId`, the Groups screen, the cluster
filter and cluster views, MCP group tools): `migrateGroups` converts a store once at open, log-and-keep (the old data stays
as `legacyGroups`/`legacyAccess`/`legacyClusterId` until `canvas.retireLegacy`/`board.retireLegacy`), and
`src/server/legacyGroups.ts` keeps its read-only parts. An **organisation log** (`src/shared/org.ts`; accounts, policies,
overrides) is written in one backend call with the account change on every backend and `migrate-storage`; the stage-3a
role-change lines were copied into it as `legacy` events. Policies (`createCanvas`, `createBoard`) are set by the
organisation admin on the Users screen. The **emergency override** (account menu, a required reason, one hour) gives an
organisation admin board admin everywhere and canvas admin on every canvas; entries written under it carry `override`,
the organisation log holds its start and end, and a banner shows `Override on until HH:MM`. Roll-ups are cut by area
(the area level; board tiles came in UR6, see PR 11). Client: Access tab in Board settings, Canvas admins dialog in the canvas toolbar, Policies on the Users
screen (`src/client/settings/`: `BoardAccessSection`, `CanvasAdmins`, `Policies`, `Override`, `PeoplePicker`). MCP
`set_board_access`, `set_canvas_admin`, `list_people` (`src/server/mcp/accessTools.ts`); the group tools and
`set_board_owner` are gone. Tests: `e2e/access.spec.ts`, `e2e/board-access.spec.ts`; the migration has a property test
over 200 generated group trees. `bun run demo access` records the walkthrough (`demo groups` is gone). Decisions and known
limits: the design's "As built in UR3b" (`docs/superpowers/specs/2026-11-10-user-review-design.md`, under 2.4). **Not
done:** a real Microsoft Entra sign-in.

User-review phase 3c (card history and the audit export) is built: nothing new is stored, both read the board, canvas and
organisation logs. The card editor has Details / History tabs (`CardHistory.tsx`; items are `li.cm-history-item`, a head
line `<by> · <time>` with ` · on <board>` for another board and ` · under emergency override`). History is worked out on
the server per request (`src/shared/history.ts`: `describeEntry`), follows a clone to its card and a released card back to
its story-map item (`Moved here from …`), skips `clone.noted`, and is open to everyone who can read the board: REST
`GET /api/boards/:id/cards/:cardId/history`, MCP `get_card_history`. The audit export (`src/server/audit.ts`) is one JSON
line per log entry, `{"log":"board"|"canvas"|"org", …entry}`, as stored, ordered by time: `bun run audit-export` (a stopped
store) and `GET /api/audit` (organisation admin, session or personal token; anyone else 403 `ROLE_DENIED`;
`application/x-ndjson`, streamed), both with `since`, `until`, `canvas`, `board`. Tests: `e2e/card-history.spec.ts` (access
project), `bun run demo card-history`. The card context menu's History entry is built (phase 4). Decisions and known limits
(a failed export ends cleanly mid-stream; an export sorts every entry at once): the design's "As built in
UR3c" (`docs/superpowers/specs/2026-11-10-user-review-design.md`).

User-review phase 4 (navigation) is built: the Overview at `/` lists canvases as cards (name, `N boards`, `Changed <time>`;
create per the `createCanvas` policy, rename, delete with Undo for canvas admins; Users is a tab for the organisation admin,
`/?tab=users`), a breadcrumb `Overview › canvas › board` replaces `CanvasPicker` and `CanvasSwitcher` (`src/client/overview/`,
`src/client/toolbar/Breadcrumb.tsx`), "+ Board" in the canvas toolbar and "New board here" in the canvas menu
(`POST /api/boards` takes `at`), and the board decorator (`src/client/canvas/BoardDecorator.tsx`) carries the focused board's
actions (+ Lane, + Column, Story map, Filters, Settings, Requests, Check-in, Board views) just above its frame, left-aligned
and never past its own frame (sticky inside it), docked under the toolbar's measured bottom, hidden at Far; it follows frame and area drags. Right-click menus (`src/client/canvas/menus.ts`, the keyboard-driven `ContextMenu` component) exist for
the canvas, frames, areas, lanes, cards, clones and link lines; only a secondary click opens one, ⌃-click (button 0) keeps the
status and type pop-ups. New commands `relation.retype` and `link.retype` (Change type, one undo step; MCP `retype_relation`,
`retype_link`); the frame's "Move to unplaced row" replaces "Remove from canvas". Tests: `e2e/menus.spec.ts`,
`e2e/overview-menus.spec.ts`, `e2e/canvas.spec.ts`; `bun run demo navigation` records the walkthrough. Decisions and known
limits (the decorator overlaps a frame or area title band closer above than its 28 px): the design's "As built in UR4"
(`docs/superpowers/specs/2026-11-10-user-review-design.md`, under 2.1); plan: `docs/superpowers/plans/2026-11-12-ur4-navigation.md`.

User-review phase 5 (move vs clone) is built: a card can move to another board of its canvas, not only be cloned there.
`card.moveToBoard { to, places }` (sent to the board the cards leave, 1 to 50 real cards; its undo `card.moveBack { moveSeq }`)
is planned by `src/shared/cardMove.ts` (`planMove`, `planUnmove`) and written by `BoardStore.applyMove` as one `commitMany`
in the canvas queue: the source's move, the target's server-only `card.arrive`/`card.depart` (extended), a server-only
`clone.repoint` on every third board showing a clone (clones follow the card) and `link.rehome` on the canvas. Relations
to cards that stay become active links (custom types `relates-to`), links to target cards become relations, the card's
value links go and come back on undo, a target clone is removed, the owner is copied; `write` on both boards, both board
types must allow it (story maps refuse, and a card released from a story map stays on its main board). Undo is refused
(409, `Can't undo the move: …`) once a moved card changed on the target. A plain drop on another board asks `Move here (M)`
/ `Clone here (C)` / `Cancel (Esc)` (`src/client/canvas/DropChoice.tsx`); ⌥-drag marks the card (`drag-clone`,
`src/client/canvas/dragMode.ts`) and clones at once; the card menu has Move to board ▸ and Clone to board ▸ (lanes land at
`defaultPlace`, `src/shared/placement.ts`); MCP `move_card_to_board`; history reads `Moved here from …` / `Moved to …`.
Tests: `e2e/move-card.spec.ts` (access project; the world is `e2e/clone-world.ts`, shared with `e2e/clones.spec.ts`), the
drag-mark variant in `e2e/card-faces.spec.ts`; `bun run demo move-or-clone`. Decisions and known limits: the design's "As
built in UR5" (`docs/superpowers/specs/2026-11-10-user-review-design.md`, under 2.2); plan:
`docs/superpowers/plans/2026-11-12-ur5-move-or-clone.md`.

User-review phase 7 (highlighting chains) is built: nothing is stored. `chainMarks(boards, links, root)` in `src/shared/chain.ts`
(it replaced `canvasChain`) walks relations and active cross-board links from the selected card, follows clones (a clone is
its source card; clones of chain cards light up on their boards), pulls in the open blockers of chain cards, and marks
**root blocks** (status `blocked`, or the blocking end of an active `blocks`/`needs` edge, not itself impacted; per cycle in a
cycle) and **impacted** cards (everything reachable from a holder over blocking edges). One path serves one board and many
(`useCanvasChain`, `ChainContext` carries `ChainMarks`); the chain follows the focused board's selection only, and a lone
selected card still dims the rest of its board. Roots get a red ring (`chain-root`), impacted cards a soft red tint
(`chain-impacted`; precedence focus > hidden > dimmed > root > impacted), at Far a 12-unit `#d64545` ring and an
`rgba(214,69,69,0.45)` tint on the shapes. The chip `chain-chip` (`src/client/canvas/ChainChip.tsx`) reads `Chain: n cards
on m boards · k root blocks` and cycles the roots (sorted by board placement, then card index); the jump keeps the
selection and the focused board. Known limits: the Far tint reads orange on amber tiles and the Far ring is thin (not
zoom-scaled); ⌥-click selects the card it marks Done, so the shown chain moves to it; roll-up tiles show nothing of a
selection; no canvas-wide blocked view (S1, below, added the modes, flags and a board filter). Tests:
`src/shared/chain.test.ts`, `useCanvasChain.test.ts`, `ChainChip.test.tsx`, `FarLayer.test.ts`, `e2e/highlighting.spec.ts`
(access project; world in `e2e/highlighting-world.ts`), a card-faces variant, the `perfl` drag-pan budget with a selection
held; `bun run demo highlighting` records the walkthrough. Design: `docs/superpowers/specs/2026-11-13-highlighting-design.md`
("As built (UR7)") and the user-review design's 2.6.

Side stack S1 (chain modes, blocking flags, the blocked filter; #18, #19) is built on UR7: nothing new is stored on
existing boards. ⇧-click shows a card's upstream chain and ⇧⌘-click its downstream one (checked before ⌘-click; ⌥ and ⌃
keep the meeting gestures); the mode is kept next to the card it was chosen for (`src/client/canvas/chainMode.ts`), so
another root shows the full chain again, and the chip reads `Chain:`, `Upstream:` or `Downstream:`.
`chainMarks(boards, links, root, mode)` walks each type's dependency in up and down. `RelationTypeDef.dependency`
(`to-depends`, `from-depends`, `none`) and `blocking`, and `StatusDef.blocking`, are read only through
`src/shared/blocking.ts`, whose defaults are UR7's rule (`blocks`, `needs`, status `blocked`); links keep the fixed
`LINK_TYPES` meaning; tile counts follow the relation flags; Board settings edit them ("Depends", "Blocks"); a blocking
type needs a direction. `FilterState.blockedOnly` ("Impacted by a block" in the board's Filters) reads `blockImpact`
through `BlockImpactStore` (`src/client/canvas/blockImpactStore.ts`), computed only while a board has the filter on.
No canvas-wide toggle (left for the owner). Tests: `src/shared/blocking.test.ts`, `chain.test.ts`, `e2e/highlighting.spec.ts`,
the `perfl` drag pan with the filter on. Design: `docs/superpowers/specs/2026-11-14-chain-modes-design.md` ("As built
(S1)", with the decisions taken without the owner); plan: `docs/superpowers/plans/2026-11-14-chain-modes.md`.

Side stack W (lane widgets, #2 and #3) is built, without the design interview (the design's section 9 lists the
decisions for the owner to review). A widget is a small read-out in a lane's header, under its goals: `Board.widgets`
(absent means none, read through `widgetsOf`; each names its `laneId`), changed by `widget.add/update/move/remove`, one
at a time, undoable, `write` on the board; a story map refuses them, a lane holds at most 6, and a lane with widgets
can't be deleted (`src/shared/widgets.ts`). Kinds: `statusCounts` (the lane's cards per status) and `burnup` (done
climbing to a dashed scope line, dropped out of scope) of one value card's linked cards or, without `valueCardId`, of
every card of its lane, and `burndown` (since 2026-11-15: one bar per UTC day whose top falls with work done and
whose bottom sinks with work added, two dotted least-squares lines and their crossing as the estimate; derived from the
burn-up series by `burndownBars` in `src/shared/burndown.ts`, MCP `get_burndown`; design
`docs/superpowers/specs/2026-11-15-burn-down-bars-design.md`). Burn-ups stored before the rename as `burndown` now load
as burn-downs. Neither is stored: `src/shared/burnup.ts` walks the board log backwards from the board as it is now, served
per request at `GET /api/boards/:id/value-cards/:valueCardId/burnup?weeks=N` or `/lanes/:laneId/burnup` and MCP
`get_burnup` (`value_card` or `lane`); the Meridian seed puts one on every board and ends its history at the hour it
runs (`seedEndNow`; tests keep `SEED_NOW`). Velocity is completions per week
over the last N weeks (default 4), the estimate a date with a fastest-to-slowest-week range. Drawn at Close and Mid
(`src/client/canvas/LaneWidgets.tsx`; lane menu `Add widget ▸`, "+ widget"), nothing at Far. MCP `set_widget`,
`remove_widget`. The generated 1,000-card boards carry widgets, so `e2e/performance.spec.ts` measures with them. Tests:
`src/shared/widgets.test.ts`, `burnup.test.ts`, `e2e/widgets.spec.ts` (access project). Design:
`docs/superpowers/specs/2026-11-14-lane-widgets-design.md`; plan: `docs/superpowers/plans/2026-11-14-lane-widgets.md`.

Side stack T, PR T1 (issue tracker import/export, #21) is built: a board connects to an issue tracker (GitHub first)
and imports issues as cards or exports cards as issues; running either again updates what it made and never duplicates,
because a card keeps its issue in `card.external` (`src/shared/trackers.ts`), set only by the server's runs through
`card.setExternal` (a request may only clear it; undo and redo may put back a link the log recorded) and unique per
provider and key on a board. The connection (provider, `owner/repo`, mapping of statuses, types and people, and the
secret) is one record per board in accounts storage on every backend (`tracker_connections`, migration 7; copied by
`migrate-storage`), written with a `tracker.set`/`tracker.remove` organisation log line; the secret never leaves the
server, and is kept on a save only for the same provider and repository. Board admins connect; editors run. A run is one
batch through `store.apply` as the agent `tracker-<provider>` on request of the user. Server: `src/server/trackers/`
(`api.ts`, `fake.ts` used by every test, `github.ts` over `fetch` with its base URL from `SMARTCARDS_GITHUB_API_URL`,
`plan.ts`, `service.ts`, `routes.ts`); REST `/api/boards/:id/tracker` (GET, PUT, DELETE, `/import`, `/export`; 502 on a
tracker failure); MCP `get_tracker_connection`, `set_tracker_connection`, `remove_tracker_connection`, `import_issues`,
`export_cards`. Client: the Tracker tab in Board settings, `ext-mark-<id>` on the front and `ext-back-<id>` on the back.
Tests: `src/server/trackers/*.test.ts`, `src/server/mcp.trackers.test.ts`, `e2e/trackers.spec.ts` (access project) and
a card-faces variant, both against `e2e/fake-github.ts` (port 4038 + offset, started by `playwright.config.ts`). The GitHub
adapter was checked by hand against a real throwaway repository on 2026-11-14 (owner approved; the design's "Verified
against GitHub (2026-11-14)"); no automated test calls GitHub. Design (all three levels,
decisions taken without the owner, "As built in T1"): `docs/superpowers/specs/2026-11-14-issue-trackers-design.md`;
plan: `docs/superpowers/plans/2026-11-14-issue-trackers.md`.

T2 (one-way sync, #22) is built on `trackers/02-sync`: a connection may sync by itself (`sync: { direction: 'in' |
'out', everyMinutes }`, default 5, at least 2). The runner (`src/server/trackers/sync.ts`, started in `main.ts`, injected
clock in tests) polls each synced connection, pushes a sync out 3 s after a board change that isn't its own, never
overlaps runs of a board (the service's per-board lock), backs off on failure (doubling, at most an hour) and stops when
the connection goes or the server closes. A run is one batch as `tracker-<provider>` on its own initiative for the
account that saved the connection. With direction `in` the shared apply refuses title, description, status (type and
owner when mapped) and the link of linked cards for everyone but the run (`ApplyContext.syncLock`, from
`BoardStore.setSyncLock`; a batch is judged at its start and as it goes), and the card editor shows them read-only.
Health (`{ connection, health }` on `GET /api/boards/:id/tracker`, `POST …/tracker/sync`, MCP `sync_tracker_now`, the
Tracker tab) is kept in memory. Every issue the board writes carries a hidden card marker in its body, so an export
adopts an issue whose link was lost instead of creating a second. Tests: `src/server/trackers/sync.test.ts`, two sync
tests in `e2e/trackers.spec.ts` (`SMARTCARDS_TRACKER_MINUTE_MS=500` on the e2e servers). Webhooks wait for hosting (#45).

T3 (bidirectional sync, #23) is built on the same branch: `direction: 'both'` needs a reversible status mapping
(`reversibleProblem`; 400 otherwise) and locks nothing. A run (`planTwoWayCard`, `src/server/trackers/twoWay.ts`) settles
each linked card field by field against hashes of the values both sides last agreed on (`external.base`): the side that
changed wins; both changed, the later change wins (the change log's time for that field against the issue's
`updated_at`), and the losing value goes into the run's batch as `card.syncMarks` with a note (the run's alone) that
history reads, plus a mark on the card (`sync-mark-<id>` on the front, `sync-back-<id>` on the back; card-faces variant)
cleared by opening its History. What a run writes is what both sides agree on, so nothing echoes. A value with no
mapping is never written across: flagged on the card once and listed in every run's health. Tests: the two-way describe
in `src/server/trackers/sync.test.ts`, `src/shared/trackers.twoWay.test.ts`, the two-way test in `e2e/trackers.spec.ts`.

Board columns are built: zones grew into general-purpose columns (team, domain, phase…) with a name, description, icon
(any Lucide icon by name, or `<pack>:<name>` from Tabler, Phosphor, Material Design or Simple Icons, served by the
server from Iconify's JSON packages: `src/server/icons.ts`, `/api/icons/*`, MCP `search_icons`) or uploaded logo
(inline, ≤ 48 KB raster, never SVG) and a soft tint; a header row above the top lane, resizing and a
popover editor on the board, "+ Column" on the board decorator, MCP `set_column`, and cards that move with their column (inside
the shared apply; `zone.add`/`zone.update`/`zone.move`/`zone.remove` edit one column at a time so simultaneous edits never overwrite). Stored names stay `zones`/`zoneId`; the UI says "column".
Design: `docs/superpowers/specs/2026-11-02-board-columns-design.md`; plan: `docs/superpowers/plans/2026-11-02-board-columns.md`
(`e2e/columns.spec.ts`).

Value-card links are built: a card links to value cards of its own lane (`card.valueCardIds`, editor picker and MCP `value_cards`); a linked value card shows "N/M cards" (dropped excluded) and is achieved, or un-achieved when it was achieved automatically, inside the same change by the server-side settle pass (`src/shared/settle.ts`, `ApplyContext.settle`, never on replay). Design: `docs/superpowers/specs/2026-11-02-value-card-links-design.md` (`e2e/value-card-links.spec.ts`).

Custom card types (ticket #8; design: `docs/superpowers/specs/2026-11-02-custom-card-types-design.md`, plan:
`docs/superpowers/plans/2026-11-02-custom-card-types.md`) are built: `--card-types <dir>` / `SMARTCARDS_CARD_TYPES` points at
folders of `type.json` + `behavior.ts` (+ `face.tsx`), compiled by the server with Bun and served at `/api/card-types`; type data is
`card.typeData` (merged per type and per field), validated on every new write, reactions are folded into the command and never re-run on
undo (the client flags undo/redo; the flag skips reactions only, never validation). `card-types/risk` is the reference type;
`src/shared/cardTypes/fixture.ts` is a test-only type. `e2e/card-types.spec.ts`, `e2e/card-types-removed.spec.ts` (own server,
`e2e/card-types-server.ts`). `E2E_PORT_OFFSET=100` shifts the e2e ports so a second checkout can run beside another.

Brainstorm board is built: the third board type (`Board.type` `brainstorm`, `Board.brainstorm`, `Board.archived`, `Card.gathered`) for big
idea-gathering sessions such as PI planning. One lane of stickies without status; the **own-sticky rule**
(`src/server/auth/ownSticky.ts`, `mayWriteCard`) lets a board viewer who is a member add and edit only their own
stickies (viewer-kind accounts add none), still through the one guard. An agent proposes a theme (`brainstorm.propose`: the
stickies gather under a dashed outline); Enter accepts it into a theme card, Escape rejects, Tab cycles, "Break open" spreads
a theme again, all undoable. The facilitator (a board admin) sends a theme or sticky to a main board or story map by drag or
"Send to board ▸": UR5's move plus a linked clone left behind, marked "Sent · now on <board> / <lane>", and the link follows
the card when a story map releases it (a release of such a card can't be undone). Close session (a popover, "Archive with N
unsent") archives the board (hidden from the canvas, lists and roll-ups; its undo restores the withdrawn proposals); Archived
boards in the canvas menu shows a read-only list of one's stickies and themes and restores it into a free spot. Editing,
moving or deleting a theme is the board admin's. MCP `create_brainstorm`, `propose_theme`,
`withdraw_proposal`, `close_session` (accept, reject and break open are the room's, not MCP's). `e2e/brainstorm.spec.ts`
(access project), brainstorm variants in `e2e/card-faces.spec.ts`, `e2e/performance-brainstorm.spec.ts` (canvas `perfb`), `bun
run demo brainstorm`. Decisions and known limits: the design's "As built"
(`docs/superpowers/specs/2026-11-10-brainstorm-board-design.md`).

The Todo tickets #46–#57 (agent-built boards, 2026-11-16) are built, in four waves; roadmap and wave e2e results:
`docs/superpowers/plans/2026-11-16-todo-tickets-roadmap.md`. Card writes grow their lane and the content width in the
same change (#46, `growToFit` in `src/shared/placement.ts`, capped at 50,000). Every write answers the layout problems
it added as `warnings` (#47, `layoutProblems`/`newLayoutProblems` in `src/shared/layout.ts`, REST and MCP). MCP
`apply_command`/`apply_canvas_command` reach every command behind the HTTP routes' own checks
(`src/server/commandWrites.ts`, #57); `set_lane`/`delete_lane` and lane positions (#48); `get_board` `view: "layout"`,
filters, `fields` and paging (#55); `fit_board`/`tidy_lane` with goal, dependency and group sorts, and Tidy up as one
undo step (#49); `Card.group` placed together, edited, filtered (#50); `Card.key`, `upsert_card` and `ext:KEY`
references (#52); `batch` of up to 500 write calls as one change with `$key`s (#51); `GET /api/boards/:id/render` and
MCP `render_board` (SVG/PNG via resvg-wasm, #56); document import into a board or a new board, REST/MCP/dialog (#54),
with `board.delete`/`board.restore` (soft delete, board or canvas admin, MCP `delete_board`/`restore_board`); Linear
as a tracker provider (#53, `src/server/trackers/linear.ts`, verified against a real Linear team on 2026-11-16, see
the spec's "Verified against Linear"; `src/server/trackers/linear.live.test.ts` repeats the check when `LINEAR_API_KEY`
and `LINEAR_TEAM` are set, and is skipped otherwise). Specs: `docs/superpowers/specs/2026-11-16-*.md` (each lists the decisions taken without the owner).

Board templates (PR 1 of the Act & Respond stack) are built: a template is a named, versioned board setup (lanes, statuses, types, fields, description) that a new board starts from; `Board.template` (`{ id, version, name }`, set once, never changed by a command) remembers where it came from and Board settings shows `Created from template "<name>" (v<n>)` (board creation writes no log entry). Shared model `src/shared/templates/` (`model.ts`, `builtIn.ts`, `actAndRespond.ts`); storage on every backend and in `migrate-storage` (migration 8 `board_templates`, `templates.json`, org events `template.set`/`template.remove`; `builtIn` is never stored); `src/server/templates/` (`service.ts`, `routes.ts`): REST `GET/POST/PUT/PATCH/DELETE /api/templates` and `POST /api/boards { template }` (the `createBoard` policy is checked before the template is resolved); MCP `list_templates`, `get_template`, `save_template`, `remove_template`, `create_board` (`src/server/mcp/templateTools.ts`). Client: a template select in the "+ Board" form, the Overview Templates tab (`/?tab=templates`, `src/client/overview/Templates.tsx`) and "Save as template..." in Board settings (`src/client/settings/SaveAsTemplate.tsx`, also where Replace lives). Tests: `src/shared/templates/*.test.ts`, the storage contract, `src/server/templates/routes.test.ts`, `src/server/app.test.ts`, `src/server/mcp.templates.test.ts`, `e2e/templates.spec.ts` (access project). Design: `docs/superpowers/specs/2026-11-16-board-templates-design.md` ("As built in PR 1"); plan: `docs/superpowers/plans/2026-11-16-board-templates.md`. PRs 2-5 (required fields, due date, walk, outcome strip) are planned.

The creation toolbar is built (Card tool; shapes and stickers come later, inside areas): a bottom-centre bar (`src/client/canvas/CreationToolbar.tsx`, `creationTool.ts`) holds Select and Card next to the zoom buttons. A plain click on Card places one card with the next click on a lane (the N path, `newCardAt` now returns `NewCardOutcome`); ⇧-click keeps it armed until Esc; outside a lane the notice reads `Click inside a lane`. Off at Far, during a walk and on boards one can't write; modified clicks pass through to the meeting gestures; no drags or double-click zoom while armed. N stays. Tests: `e2e/creation-tool.spec.ts` (access project). Design: `docs/superpowers/specs/2026-11-20-creation-toolbar-design.md` ("As built"); plan: `docs/superpowers/plans/2026-11-20-creation-toolbar.md`.

The Docker image is built: `Dockerfile` (multi-stage, non-root, read-only root filesystem works, `/data` volume, `HEALTHCHECK`), `GET /healthz` (before the Host guard, no account), `SMARTCARDS_LISTEN_HOST`, `SMARTCARDS_LISTEN_PORT` and `SMARTCARDS_PUBLIC_URL` beside the flags, a loopback public URL allowed on a network bind (with a warning), and a data directory lock that also works between containers (`src/server/lock.ts`: origin plus a heartbeat). Terraform examples in `deploy/terraform/` (`docker-host`, `kubernetes`, `aws-ecs`; the shared `common.tf` is copied, keep the copies equal). `.github/workflows/image.yml` publishes to GHCR on a `v*` tag; the image carries `LICENSE` and `THIRD_PARTY_LICENSES.md`. User guide: `docs/deployment.md`; design: `docs/superpowers/specs/2026-12-24-docker-image-design.md`.

Planned (not built): stages 4–7 turn one board into a canvas of boards (canvases, areas, roles and views are built (clusters were removed in 3b); board types, cross-board links, the brainstorm board and issue-tracker import, export and sync (T1–T3) are built too; still planned: tracker webhooks, #45, once hosted; and PRs 2-5 of the Act & Respond stack). Vision: §5 and §14 of the design doc; tickets #5–#7 and #11–#23. Roadmap (stacked PRs, keep its checkboxes current):
`docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`.

Stage 4 PR 3 is built: areas. `CanvasDoc.areas` (`src/shared/areas.ts`, `src/shared/framePlacement.ts`) with `area.add/update/move/resize/remove`; a board is in at most one area (`placement.areaId`, set by `canvas.placeBoard { areaId }`), decided by the frame's top-left corner, and the area then grows to fit and never shrinks on its own. Resolved placements carry `areaRects` (the final rects, at most 2, sorted by id), so replay needs no boards; their inverses carry each old rect with `expected`, so an undo never reverts another person's area move; a hand-made `areaRects` needs `manageCanvas`. Moving an area moves its boards in one change and one undo step. Areas are React Flow parent nodes of the frames, titles stay readable at Far, "+ Area" (brings the new area into view) and a popover editor reuse the column look. "+ Area", area drags and Fit to boards are disabled during a check-in walk. MCP `get_canvas`, `set_area` (refuses a call mixing geometry and text), `move_area`, `remove_area`, `place_board` (grows an area only for its computed default point). Tests: `e2e/areas.spec.ts`; the performance specs never retry (area drags at Far and Mid measure p95 16.7–16.8 ms). `bun run demo areas` records the walkthrough. Decisions and known limits: the design's "As built in PR 3" section (`docs/superpowers/specs/2026-11-06-areas-design.md`). ⌘Z waits for my own changes still in flight (`UndoStack.track`) before it picks a step; a refused canvas undo is said in the canvas notice. Not done: the "Not live" badge (PR 11).

Stage 4 PR 4 is built: user groups and clusters (**removed in phase 3b**: board access and canvas admins replaced groups, `Board.clusterId`, the Groups screen, the cluster filter and the group MCP tools; the history below is kept for the migration). `CanvasDoc.groups` (`src/shared/groups.ts`, `src/shared/groupCommands.ts`) with `group.add/update/remove/setMember/removeMember`; a virtual `default` group ("Default group", undeletable) owns every board without a `clusterId`. `Board.clusterId` changes only through `board.setCluster`, a board command that `BoardStore.apply` runs in the canvas queue, with the lock order written down (canvas queue, then board). Until PR 5 every group command and `board.setCluster` needs `manageCanvas` (editors get 403 over REST): `boardCommandAction` in `src/shared/permissions.ts` maps unknown board commands to `manageCanvas` (fail closed). The frame shows an owner chip and, for admins, an owner picker (⌘Z undoes it); a Groups screen in the toolbar; a Cluster filter with Dim and Hide modes (per viewer, localStorage; a canvas chip "Cluster: <name> ✕" is the way back when every board is hidden, and when the focused board is hidden focus moves to the first visible board so the toolbar stays). MCP `list_groups`, `set_group`, `remove_group`, `set_group_member`, `remove_group_member`, `set_board_owner`; `src/server/mcp.ts` stays the entry point; its tools live in `src/server/mcp/` (`schema`, `args`, `boardTools`, `canvasTools`, `groupTools`). Its spec, demo and cluster-filter measurement went with groups in phase 3b (`e2e/board-access.spec.ts` and `bun run demo access` cover what replaced them). Roles from membership are PR 5's. Decisions: the design's "As built in PR 4" section (`docs/superpowers/specs/2026-11-06-groups-design.md`).

Commands: `bun run dev` (API :4020 + Vite :5173; seeds an empty `file:`/`sqlite:` store with `seed --org`, sign in as `admin@example.test`; sets `SMARTCARDS_DEV_QUICK_SIGN_IN=1`, so the sign-in page lists one-click sign-ins for the seeded accounts that exist, each posting its seed password to `/auth/password`; refused off loopback, `src/server/seed/quickSignIn.ts`), `bun run start [--port 4020] [--data ./data | --storage <url>] [--card-types ./card-types] [--trusted-proxy <ip-or-cidr,…>]` (`file:<dir>`, `sqlite:<file>`, `postgres://…` or `supabase://…`; also `SMARTCARDS_STORAGE`; `SMARTCARDS_GITHUB_API_URL` points the GitHub tracker adapter elsewhere, default `https://api.github.com`;
sign-in is always on (`--auth` is gone and fails; OIDC turns on when `SMARTCARDS_OIDC_ISSUER`/`_CLIENT_ID`/`_CLIENT_SECRET` are all set), `--public-url`, `--admin <email>` with `SMARTCARDS_ADMIN_PASSWORD` (or `SMARTCARDS_ADMIN` as the e-mail; without a password a one-time one is printed once); `--trusted-proxy` (or `SMARTCARDS_TRUSTED_PROXIES`) names the reverse proxies whose `X-Forwarded-For` gives the client address for the sign-in limit, and `SMARTCARDS_PASSWORD_CONCURRENCY` caps password checks at once (default: the cores, at least 2; past it 503 with `Retry-After`)),
`bun run migrate-storage --from <url> --to <url> [--skip-existing]` (servers stopped),
`bun run audit-export [--since d] [--until d] [--canvas id] [--board id] [--out file] [--data dir | --storage url]` (server stopped; or `GET /api/audit` on a running one),
`bun run seed --org [--storage <url>]` (the Meridian Freight organisation, accounts with password `meridian-2027!`; refuses a store that has accounts), `bun run seed --data ./data [--board demo] [--cards 1000] [--canvas <id> [--x N --y N]]` (refused while a server holds that data dir's `.lock`), `bun run demo <name>` (records a feature walkthrough video, e.g. `areas`, to the main checkout's `demo-output/<name>.mp4` even from a worktree), `bun run build`,
`bun run test` (Vitest, then the `*.buntest.ts` backend suites and the OIDC test under `bun test`; set
`TEST_POSTGRES_URL=postgres://…` to run the Postgres ones, otherwise they're skipped with a warning; against Supabase add `?sslmode=verify-full` and `TEST_POSTGRES_TLS=supabase`), `bun run e2e` (Playwright;
`E2E_STORAGE=<url>` runs it on another backend), `bun run typecheck`, `bun run lint` (Biome).

Renamed from Super Adaptive (2026-12-28), ahead of the open-source release: the app is Smartcards, variables are `SMARTCARDS_*` (an old `SUPER_ADAPTIVE_*` one is refused at start, `src/server/storage/url.ts`), a Postgres schema `super_adaptive` is renamed at open (`PostgresBackend.renameOldSchema`), and the old `super-adaptive:card` issue marker is still read, never written. The GitHub organisation keeps its name, and so do the internal prefixes `sab_session` and `sab.*`. Upgrade notes: `docs/deployment.md`.

The project is open source under AGPL-3.0-only, copyright AppLab.nl, with a CLA (`CLA.md`, accepted in the pull request template). `bun run licenses` rewrites `THIRD_PARTY_LICENSES.md` after a dependency change (CI checks it). The account menu links to the source (`SOURCE_URL` in `Account.tsx`). `.github/workflows/ci.yml` runs lint, typecheck, tests and e2e on pull requests and on main, on Bun 1.3.5; the performance project stays a local run.

## Stack
- TypeScript throughout; package manager **bun**.
- Frontend: React + Vite, canvas on React Flow (`@xyflow/react`, MIT, free version).
- Backend: small server on Bun, REST + MCP, live push to the browser; storage
  behind one interface (files, SQLite, Postgres, Supabase), password sign-in always on, optional OIDC login.
- Stage 3 (real-time collaboration) is built; the live socket (one per canvas) is Bun's WebSocket on the one server process.
- Tests: Vitest (unit), Playwright (e2e).

## Rules
- Never work directly on main: each plan phase gets its own feature branch in its own git worktree and lands on main only via the project /ship-it skill.
- The server is the only writer of board data. Every change goes through the API and lands in the change log with an
  actor (person, agent on request, agent self-initiated). No hand edits of board files.
- Writes are validated and atomic; ids are stable. Don't make stage-1 choices that block hosted (stage 2) or
  real-time collaborative (stage 3) use.
- Must stay fluid at ~1,000 cards: cull off-screen cards/edges; far zoom uses a lightweight rendering. The budget (p95 frame
  time under 50 ms) also holds with 19 simulated users moving pointers, dropping cards and typing around one measured browser
  (`e2e/performance-crowd.spec.ts`); a failing budget means fixing the cause, never raising the number, and the performance specs never retry (a first-attempt failure fails the run). The performance specs
  (`e2e/performance*.spec.ts`) run in their own Playwright project, `performance`, on the production client: the main e2e
  API serves `bun run build` (made before it starts) on its own origin, and nothing is switched off. React's development
  build costs several times more per mounted card (a zoom-level switch: ~170 ms of script in dev, ~33 ms in production),
  so it is not what the budget measures.
- Run the `performance` project only for changes that might affect performance: the client's rendering, canvas,
  culling, zoom levels, roll-ups, live sync or gestures (`src/client/**`), shared logic the client runs per frame or per
  change (`src/shared/**`: apply, chain, roll-ups, layout), the live socket and hub, the seeding the specs use,
  `e2e/performance*.spec.ts`, `playwright.config.ts`, `vite.config.ts`, and dependency bumps (`package.json`,
  `bun.lock`). Otherwise leave it out: `bunx playwright test --project chromium --project access --project recovery
  --project card-types-removed` (server-only REST, MCP, auth, storage or tracker changes, other e2e specs, docs). When
  unsure, run it.
- e2e specs import `test` and `expect` from `e2e/fixtures.ts`, never from `@playwright/test`: its auto fixture closes every browser context a test opened, which would otherwise stay open for the whole one-worker run and time out later tests' trace setup.
- Nothing on a card's front may show on its back: every change to a card's design runs `e2e/card-faces.spec.ts`, and a new card mark adds its variant of the mirror guard `expectNoFrontOnBack` (`e2e/helpers.ts`) in the spec whose world has the mark (card-faces for most; `e2e/story-map.spec.ts` for "Now in", `e2e/card-types.spec.ts` for custom faces, where a test also proves the guard fails on an overhanging mark).
- Meeting interactions must never need a dialog: ⌥-click toggles Done, ⌃-click opens the status pop-up (one key sets
  status), N creates a card at the pointer, ⌘Z undoes.
- Everything in English: UI text, docs, code comments. Times are 24-hour.

## Git
Conventional Commits with emoji: `✨ feat(scope): …`, `🐛 fix`, `♻️ refactor`, `✅ test`, `📝 docs`, `🔧 chore`.
Body explains the why. No Co-Authored-By trailers.
