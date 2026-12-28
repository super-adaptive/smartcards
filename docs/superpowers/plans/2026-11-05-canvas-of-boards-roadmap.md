# Canvas of Boards (Stages 4–7) Implementation Roadmap

> **For agentic workers:** this is the master plan for a stack of pull requests, not a single task list. Each PR below
> starts with its own design and step-level plan (superpowers:brainstorming, then superpowers:writing-plans), executed
> with superpowers:subagent-driven-development or superpowers:executing-plans. Keep the checkboxes here current.

**Goal:** Build the whole canvas-of-boards vision (tickets #2, #3, #5–#7, #11–#23) as a stack of reviewable PRs, each
of which leaves `main` working.

**Architecture:** Boards stay as they are: one document each, with its own write queue, version, change log and live
room. A new **canvas document** per canvas holds everything that is not inside one board: board placements, areas, user
groups/clusters, canvas access, shared views and cross-board relations, with its own write queue and change log. Commands
that touch two documents (a linked clone's release, undo across boards) go through one new multi-document commit. The
client renders a whole canvas in one React Flow instance, with each board offset by its placement, and one live socket
per canvas that multiplexes the board rooms in view.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono server with REST + MCP + Bun WebSocket, storage
backends `file:` / `sqlite:` / `postgres://` / `supabase://`, Vitest, `bun test`, Playwright, Biome.

**Status (2026-11-10):** the main stack has landed. PRs 0–11 are all merged into `main` (#24–#35). PR 8's blocked chains across boards were delivered by user-review phase 7 (`chainMarks`, root blocks and impact across
links; see the highlighting design's "As built (UR7)"); S1's modes, flags and filter are still open. None of the side stacks (S, T, W) has
started yet: there is no branch, worktree or design for them.

**Spec:** `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5 (stages 4–7) and §14 (vision), plus the
tickets. Each PR adds its own design under `docs/superpowers/specs/` before code.

## Global Constraints

- The server is the only writer; every change, canvas-level ones included, lands in a change log with an actor (person,
  agent on request, agent self-initiated).
- Writes are validated and atomic; ids are stable. Cross-document references use `CardRef = { boardId: Id; cardId: Id }`.
- Each board keeps its own write queue, version and change log; a canvas composes boards, it is never one big board.
- Performance: p95 frame time under 50 ms at 1,000 cards per board, now with several boards in view, and with 19
  simulated users (`e2e/performance.spec.ts`, `e2e/performance-crowd.spec.ts`). A failing budget means fixing the
  cause, never raising the number.
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at
  the pointer, ⌘Z undoes. No dialog in a meeting flow.
- Roles: SUPERADMIN (global), ADMIN and EDITOR (per cluster, through user-group membership), VIEWER (everyone with
  access to a canvas). No per-board overrides. Stored names may stay old (`zones`, `editor`); the UI uses the new words.
- Nothing is shared or linked across canvases.
- Every storage backend and `migrate-storage` carry every new entity; existing data opens unchanged in a default canvas.
- English everywhere; 24-hour times; Conventional Commits with emoji, body explains why, no Co-Authored-By trailers.

## Review Focus

1. **Concurrent canvas and board edits:** someone moves an area or board while another drags a card on that board.
   Expected: both land, and the card stays where it was dropped relative to its board. Test: PR 3, a two-client e2e that
   moves an area during a card drag.
2. **Access lost mid-session:** a user is removed from a canvas, or demoted from EDITOR, while their canvas socket is
   open and they are typing in a card. Expected: their next write is refused, the socket drops the canvas, the client
   says why, and no partial write remains. Test: PR 5, in `e2e/access.spec.ts`.
3. **Dangling cross-board references:** a relation or linked clone whose card or board is deleted (and the deletion
   then undone). Expected: shown as dangling, never a crash; undo restores the link. Test: PRs 8 and 9, a unit test on
   the reference resolver and one e2e.
4. **Cycles:** relation cycles (A→B→A, across boards too) in chain highlighting and blocked propagation, and a user-group
   parent cycle in aggregation. Expected: traversal terminates; a group cycle is refused when written. Tests: PR S1
   (derive tests with a cycle), PR 4 (group validation), PR 11 (roll-up with a deep tree).
5. **Migration rerun:** `migrate-storage` or the default-canvas migration run twice, or on data from before stage 4.
   Expected: idempotent, nothing doubled, same access as before. Test: PR 1 (canvas migration), PR 5 (role migration),
   both in the storage contract suites.

## Working method

**Worktree.** All PRs of the main stack are built in one worktree, `.claude/worktrees/canvas` (created with
superpowers:using-git-worktrees), with one branch per PR. The side stacks (S, T, W) each get their own worktree
(`.claude/worktrees/chains`, `…/trackers`, `…/widgets`), since they don't depend on the main stack.

**Stacked branches.** Branch `canvas/NN-slug` is created from the branch below it; PR 0 is based on `main`.
- Open each PR as a draft with `gh pr create --draft --base <branch below>`; its description names its position
  ("3/11, on top of #…") and its tickets ("Closes #11").
- After a fix lower in the stack: check out the top branch, run `git rebase --update-refs <fixed branch>`, then
  `git push --force-with-lease` each moved branch.
- Land bottom-up, one PR at a time, only when its gate is green: merge with a merge commit into `main`, then retarget
  the next PR to `main` (`gh pr edit <n> --base main`) and rebase the stack onto `main`. Never merge a PR whose base is
  not `main`.
- This replaces the local ship-it skill's "merge locally, no PRs" step for these stacks. The rest of ship-it still runs
  per PR before it is marked ready: sync spec and plan, update README/CLAUDE.md, the full gate. Dependency refresh runs
  once after each stage lands.

**Commits per PR.** Logical, each one green under `bun run typecheck` and the unit tests it touches. The usual order:
1. `📝 docs(<scope>): <feature> design and plan`: the PR's spec and step plan.
2. `✨ feat(shared): …`: types, validation, commands, derive functions, with their Vitest tests.
3. `✨ feat(storage): …`: backend support across file/sqlite/postgres, contract tests, migration.
4. `✨ feat(server): …`: REST, MCP tools, live protocol, guards.
5. `✨ feat(client): …`: UI, one commit per coherent piece.
6. `✅ test(e2e): …`: the Playwright spec(s).
7. `📝 docs: …`: spec/roadmap checkboxes, CLAUDE.md status, README.
TDD inside each commit: the failing test is written first (superpowers:test-driven-development).

**Gate per PR** (before it leaves draft): `bun run lint`, `bun run typecheck`, `bun run test` (with
`TEST_POSTGRES_URL` set when storage changed), `bun run build`, `bun run e2e`. When the PR changes rendering or live
sync, the performance specs too.

**Ticket flow.** A ticket moves to In progress when its PR's design starts, In review when the PR leaves draft, and Done
when the PR lands on `main`.

## Shared decisions (fixed here so the PRs fit together)

- `Canvas { id, name, description }`; `Board` gains `canvasId`, `clusterId` (owning user group, from PR 4) and
  `type` (from PR 7, default `'main'`). Card positions stay relative to their board.
- `CanvasDoc` (one per canvas, own version and change log): `placements: Record<boardId, {x, y}>`, `areas`,
  `groups` (user groups = clusters), `access` (accounts with VIEWER access), `views` (shared), `links` (cross-board
  relations). Commands: `canvas.*`, `area.*`, `group.*`, `view.*`, `link.*`, applied by a `CanvasStore` that mirrors
  `BoardStore` (`src/server/canvasStore.ts`), through the same `ApplyContext` style as `src/shared/commands.ts`.
- `StorageBackend` gains `openCanvases()`, `createCanvas()`, `commitCanvas(canvasId, change, doc)`, and, in PR 9,
  `commitMany(writes)`: several board/canvas commits as one unit, resolved means all committed.
- REST: `/api/canvases`, `/api/canvases/:id` (doc), `/api/canvases/:id/commands`, `/api/canvases/:id/live`. Board
  routes stay; each checks the board's canvas access. MCP tools get an optional `canvas` argument.
- Live: one socket per canvas; the client subscribes to the board rooms it has in view (`subscribe`/`unsubscribe`
  messages), and the canvas room carries canvas-doc changes. The existing per-board socket stays until PR 2 moves the
  client over; then it is removed.
- Roles: `effectiveRole(account, canvas, board): Role | null` in `src/shared/permissions.ts`; `can(role, action)` keeps
  its shape, gaining actions `manageCanvas`, `manageCluster`, `approveLink`. SUPERADMIN is an account flag.
- Personal views are stored per account (accounts storage); shared views in the canvas doc.

## The stack

Each line is one PR. "Design:" means the PR's first commit writes that spec.

### PR 0: `docs/canvas-vision`, vision and this roadmap (landed, #24)
- [x] Vision in the design doc (§5, §14), tickets #5–#7 and #11–#23, roles revised
- [x] This roadmap

### Stage 4: canvas of boards (main stack)

**PR 1 `canvas/01-canvas-domain`, canvases on the server (#5, server side). Landed: #25.** Design: `…-canvas-of-boards-design.md`
(the whole stage-4 model: canvas doc, commands, storage, live, migration).
- [x] `Canvas`, `CanvasDoc` and `canvas.*` commands in `src/shared/canvas.ts`, with validation
- [x] `CanvasStore` with write queue, version and change log; boards get `canvasId`
- [x] Storage on all backends + contract tests; `migrate-storage` copies canvases; existing boards go to a default canvas (idempotent)
- [x] REST `/api/canvases*` and MCP `list_canvases`; SUPERADMIN-only create/rename/delete (temporarily: server `admin`)

**PR 2 `canvas/02-multi-board-canvas`, several boards on one canvas (#6, #5 UI). Landed: #26.**
- [x] Board placement in the canvas doc (`canvas.placeBoard`, no overlap); `src/shared/layout.ts` gains board origins
- [x] Canvas socket multiplexing board rooms; client subscribes by viewport; old per-board socket removed
- [x] One React Flow canvas for all boards: frames with titles, culling and Far layer across boards, Fit board / Fit canvas, canvas switcher, `?canvas=` URL
- [x] Moving a board is one undo step, logged; e2e `canvas-boards.spec.ts`; performance spec with three 1,000-card boards in view

**PR 3 `canvas/03-areas`, areas (#11). Landed: #27.**
- [x] `area.add/update/move/remove`; a board in at most one area; moving an area moves its boards in one change
- [x] Area layer (title readable at Far; icon/logo and tint reused from columns), drag boards in and out
- [x] e2e `areas.spec.ts`, including Review Focus 1
  Built as: `area.add/update/move/resize/remove`; design "As built in PR 3" in `docs/superpowers/specs/2026-11-06-areas-design.md`; demo `bun run demo areas`.

**PR 4 `canvas/04-groups`, user groups and clusters (#12). Landed: #28.**
- [x] `group.*` commands: name, parent (cycle refused, Review Focus 4), members with ADMIN or EDITOR
- [x] `Board.clusterId`; existing boards owned by a default group; ownership change logged
- [x] Group management screen (SUPERADMIN); the frame shows the owning group; filter "boards of cluster"
  Built as: `group.add/update/remove/setMember/removeMember`; `board.setCluster` in the canvas queue; Dim/Hide cluster filter; MCP `list_groups`, `set_group`, `remove_group`, `set_group_member`, `remove_group_member`, `set_board_owner`; design "As built in PR 4" in `docs/superpowers/specs/2026-11-06-groups-design.md`; demo `bun run demo groups`. Group admins managing members and the owner rule "ADMIN of both groups" are PR 5's.

**PR 5 `canvas/05-roles`, roles (#13). Landed: #29.**
- [x] `effectiveRole` + new actions; enforced on every REST, MCP and live path (one guard, no per-route logic)
- [x] SUPERADMIN account flag; canvas access list (VIEWER); migration admin → SUPERADMIN, editor → EDITOR of the default group, viewer → VIEWER (idempotent, Review Focus 5)
- [x] Client hides what the role can't do per board; accounts screen updated
- [x] `e2e/access.spec.ts`: cluster roles, canvas VIEWER, SUPERADMIN, demotion with an open socket (Review Focus 2)
  Built as: `effectiveRole` and `src/server/auth/authorize.ts` (one guard, asked again in the queue turn); `access.grant/revoke`; the `superadmin` flag and `migrateRoles` in `BoardStore.open`; `/api/me?canvas=`, `/api/canvases/:id/people`; 4403 `access removed`; per-board hiding in the client; users and Groups screens; the PR 4 focus follow-ups; design "As built in PR 5" in `docs/superpowers/specs/2026-11-07-roles-design.md`; demo `bun run demo roles`.

**PR 6 `canvas/06-views`, views as saved viewports (#14). Landed: #30.**
- [x] `View { id, name, target: {x, y, zoom} | {board|area|lane: Id}, filter?, scope }`; shared in the canvas doc, personal in accounts storage
- [x] Per-board `SavedView`s migrate to shared board-scope views; edits are per view, not whole-list
- [x] View picker + shortcut, animated jump; e2e `views.spec.ts`
  Built as: `view.add/update/remove` in the canvas doc (one at a time, scope decides who manages); personal views in accounts storage on every backend with `/api/canvases/:id/my-views`; `migrateViews` in `BoardStore.open`; `views` refused in `config.update`; MCP `list_views`, `save_view`, `remove_view`; the toolbar picker and `V` with the animated jump; design "As built in PR 6" in `docs/superpowers/specs/2026-11-07-views-design.md`; demo `bun run demo views`.

### Stage 5: connected boards (main stack, continued)

**PR 7 `canvas/07-board-types`, board types (#15). Landed: #31.** Design: `…-board-types-design.md` (built-in vs loaded, the
contract: layout, allowed commands, validation, settle hooks, clone/transfer rules).
- [x] `Board.type` with a type registry; `main` is today's behaviour, unchanged (the existing suites prove it)
- [x] Commands not allowed by a type refused server-side; a test-only second type proves the contract
  Built as: built-in types in `src/shared/boardTypes/` (`main`, test-only `test-strip`); `Board.type` read through `boardTypeOf`, never written for `main`; the shared apply refuses sent, logged and inverse steps a type doesn't allow (`invalid`, 400) and runs the type's `checkWrite`, `settle` and `validate` on new writes only; a stored unknown type stops the server from opening; `POST /api/boards` takes `type`, `BoardSummary.type` and MCP `list_boards` show it; no demo (nothing user-visible changed); design "As built in PR 7" in `docs/superpowers/specs/2026-11-08-board-types-design.md`.

**PR 8 `canvas/08-cross-board-links`, relations across boards (#17). Landed: #32.** Design: `…-cross-board-relations-design.md`.
- [x] `link.*` commands in the canvas doc: `CardRef` ends, relation type from the fixed `LINK_TYPES` (a canvas-level set: deferred), state active / pending / rejected
- [x] Board setting "incoming links" (open / editor approval / admin approval); the rule from #17
- [x] Edges between boards (culled like the rest), pending dashed, request list on the target board, MCP tools
- [x] Chain highlighting and blocked chains (side stack S) follow links; dangling ends shown (Review Focus 3); e2e (built by UR7 and S1: `chainMarks` follows active links across boards; `e2e/highlighting.spec.ts`)
  Built as: `CanvasDoc.links` with `link.add/decide/remove` (one link at a time); `LINK_TYPES` is fixed to blocks, needs and relates-to, not a canvas-level set; `Board.incomingLinks` set through `config.update`; the rule (EDITOR of both ends: active, else the other board's setting: open, EDITOR approval or ADMIN approval) in `linkOutcome` and `linkNeed`; link edges culled like other edges, pending dashed, a Requests popover on the focused board and a "Links" settings tab; chain highlighting follows active links across boards and dangling ends are shown. Blocked chains across boards: delivered by UR7 (`chainMarks`); S1's modes, flags and filter still open. MCP `list_links`, `add_link`, `decide_link`, `remove_link`; `e2e/links.spec.ts` and the `perfl` perf describe; design "As built in PR 8" in `docs/superpowers/specs/2026-11-08-cross-board-relations-design.md`.

**PR 9 `canvas/09-linked-clones`, one card on two boards (#16). Landed: #33.** Design: `…-linked-clones-design.md`.
- [x] `StorageBackend.commitMany` on all backends (all-or-nothing contract test)
- [x] Placement references: one owning board, others hold `{ cardRef, lane/column/position }`; edits through a reference go to the owner
- [x] Clone marker on the card; read-only without EDITOR on the owner's cluster; deleted placeholder and undo (Review Focus 3); e2e
  Built as: `Board.clones` with `clone.add/move/remove/restore` (named clones, not placement references) and the server-only reference entry `clone.noted` on each host's log (403 for every role); `StorageBackend.commitMany` on files (a `_commits/` journal rolled forward on open), SQLite and Postgres, copied by `migrate-storage`; writes on a cloned card go to the owner and are retried in the canvas queue (new lock order: a canvas turn may hold several board queues of its canvas); EDITOR of the owner changes the card, EDITOR of the host moves or removes the clone; clone mark, "Also on", greyed placeholder healed by the owner's undo, a cross-board drop makes a clone; MCP `clone_card`, `remove_clone` and card tools that follow a clone; `e2e/clones.spec.ts` and the `perfc` perf describe; design "As built in PR 9" in `docs/superpowers/specs/2026-11-09-linked-clones-design.md`. No demo link.

**PR 10 `canvas/10-story-map`, the story map board type (#7). Landed: #34.** Design: `…-story-map-design.md`.
- [x] Story-map type: columns linked to main-board lanes, slots, insert-and-push
- [x] Slice line and release as one `commitMany`; undo across both boards, refused after a main-board edit
- [x] Linked-lane delete refused; placed next to its main board; e2e `story-map.spec.ts` covering every #7 criterion
  Built as: `Board.type` `story-map` with `Board.storyMap` (columns linked to main lanes, slots, insert-and-push); a release is one `commitMany` of `storyMap.release` and the server-only `card.arrive` that leaves linked clones (PR 9) in the slots, and its undo `storyMap.unrelease` with `card.depart` is refused after a main-board edit of a released card; the board-type contract gained `apply`, `init` and `vetoLinked` (a lane a column feeds can't be deleted); the story map is placed beside its main board; MCP `create_story_map`, `add_story_column`, `place_story`, `set_slice`, `release_slice`; `e2e/story-map.spec.ts` and `e2e/performance-story-map.spec.ts`; design "As built in PR 10" in `docs/superpowers/specs/2026-11-09-story-map-design.md`. Demo: `bun run demo story-map`.
  Constraint from PR 9: a moved card's clones stay on the owner's canvas, so every host stays on the owner's canvas (the lock order relies on it).

**Brainstorm board, the third board type (after PR 10).** Design: `…-brainstorm-board-design.md`; plan: `2026-11-10-brainstorm-board.md`.
- [x] Brainstorm type with stickies (own-sticky rule), agent proposals, themes, break open
- [x] Send to a main board or story map (UR5's move plus a linked clone; the link follows a release)
- [x] Close session, archive and restore; e2e `brainstorm.spec.ts`, `performance-brainstorm.spec.ts`
  Built as: see "As built" in `docs/superpowers/specs/2026-11-10-brainstorm-board-design.md`. Demo: `bun run demo brainstorm`.

### Stage 6: aggregation (main stack, continued)

**PR 11 `canvas/11-aggregation`, zoom-level roll-ups (#20). Landed: #35.** Design: `…-aggregation-design.md` (roll-up contents,
thresholds, pinning a level in a view).
- [x] `rollUp(group, boards): RollUp` in `src/shared/rollup.ts`: open goals, status roll-up, blocked and attention counts, goals achieved; deep and wide trees tested (Review Focus 4)
- [x] Generated, read-only roll-up layer replacing a group's boards below a threshold, with crossfade/hysteresis; click jumps to the source
- [x] Views can pin a level; performance spec with a canvas of 20 boards zoomed out
  Built as: `rollUp(groupId, input)` and its helpers (`boardFigures`, `linkBlocked`, `aggregationTree`) in `src/shared/rollup.ts`, worked out in the browser from the boards it already holds and stored nowhere; levels are cuts of the group tree below Far, entered at card widths of 30, 18 and 12 px with 10 % hysteresis and a 200 ms fade, drawn as read-only tiles over their boards' frames; rows jump to their source and rows past the 64-subscription cap say "Not live" (the areas design's deferred hint); a level chip pins a level for the viewer and `View.level` saves it in a view (MCP `save_view` `level`); `e2e/aggregation.spec.ts` and `e2e/performance-aggregation.spec.ts` (canvas `perfa`, 20 boards); design "As built in PR 11" in `docs/superpowers/specs/2026-11-10-aggregation-design.md`. Demo: `bun run demo aggregation`.

### Side stack S: chains (off `main`, can land at any time)

**PR S1 `chains/01-chain-modes`, chain highlighting modes (#18) and blocked chains (#19).** Built. (Cross-board root blocks and impact came early with UR7.) Design:
`docs/superpowers/specs/2026-11-14-chain-modes-design.md` (modifiers, blocking flags, dependency direction per relation type; "As built (S1)").
- [x] Relation types gain `dependency: 'from-depends' | 'to-depends' | 'none'` and a `blocking` flag; statuses gain `blocking`; defaults: `blocks` blocking with the target depending, `needs` with the source depending, Blocked status blocking (read through `src/shared/blocking.ts`, nothing written to stored boards)
- [x] `chainMarks(boards, links, root, mode: 'full' | 'up' | 'down')` and `blockImpact(boards, links)` in `src/shared/chain.ts` (one path for one board and many, replacing the planned `relationChain`/`blockedImpact` in `derive.ts`); cycles tested in every mode
- [x] Gestures click / ⇧-click / ⇧⌘-click; blocked marks at Far, Mid and Close (UR7); filter "Impacted by a block"; performance spec still green (the `perfl` drag pan with the filter on)

### Side stack T: issue trackers (off `main`)

**PR T1 `trackers/01-import-export`, import/export (#21).** Design: `…-issue-trackers-design.md` (all three levels,
adapter interface, mapping, credentials, conflict rule).
- [x] `TrackerAdapter` interface + fake provider for tests; `card.external`
- [x] Idempotent import and export through the API as an agent actor; per-board mapping in settings
- [x] GitHub adapter checked against a real repo (2026-11-14, owner approved, a throwaway repository; see the issue-trackers design's "Verified against GitHub (2026-11-14)")

**PR T2 `trackers/02-sync`, one-way sync (#22).**
- [x] Poll runner on the server; direction per connection; synced fields read-only on the receiving side; health in settings
- [x] Webhooks (once hosted; they only trigger a run sooner): deferred until hosting, tracked in #45

**PR T3 `trackers/02-sync` (after T2's commits), bidirectional sync (#23).**
- [x] Echo suppression by agreed hashes and the run's own actor; per-field last-write-wins with the overwritten value in the change log and a mark on the card; reversible status mapping enforced; unmappable changes flagged

### Side stack W: lane widgets (off `main`)

**PR W1 `widgets/01-lane-widgets`, widgets on lanes (#2).** Design: `2026-11-14-lane-widgets-design.md`; plan:
`2026-11-14-lane-widgets.md`. W1 and W2 were built together on one branch, without the design interview: the design's
section 9 lists the decisions for the owner to review.
- [x] Widget model on a lane, placement and rendering at each zoom level, one simple widget to prove it

**PR W2 `widgets/02-burn-down`, burn-down per business goal (#3).**
- [x] Burn-down from the change log of a value card's linked cards, estimated completion from velocity

## Order and dependencies

```
main ─ PR0 ─ PR1 ─ PR2 ─ PR3 ─ PR4 ─ PR5 ─ PR6 ─ PR7 ─ PR8 ─ PR9 ─ PR10 ─ PR11   (all landed)
main ─ S1                    (not started; PR8's open item follows once S1 lands)
main ─ T1 ─ T2 ─ T3
main ─ W1 ─ W2
```

PR 8 needs S1 on `main` to extend chains across boards. S1 hadn't landed when PR 8 did, so that one item is left for a
follow-up after S1.
Not in this roadmap: the hosted deployment and a verified Entra sign-in (stage 2/3 leftovers).
