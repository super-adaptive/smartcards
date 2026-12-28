# User review: roadmap

> **For agentic workers:** this is the phase view. Each phase gets its own detailed plan
> (`docs/superpowers/plans/2026-11-10-ur<N>-<name>.md`), written at the start of the phase against the code as it is
> then, and executed with superpowers:subagent-driven-development. Keep the checkboxes here current.

**Goal:** Address the owner's review of the canvas of boards: navigation, move vs clone, link
meaning, an access model fit for an organisation-wide Obeya room, zoomed-out board tiles and chain highlighting.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md` (section numbers below refer to it).

**Branching:** one branch and worktree per phase (`ur/<N>-<name>`), each landed on main through the project's `ship-it`
skill before the next phase's plan is written. Phases run in order; the only cross-phase dependencies are listed.

## Global constraints (every phase)

- The server is the only writer; every change is logged with an actor; writes are validated and atomic; ids are stable.
- Role checks go through `src/server/auth/authorize.ts` (REST, MCP, socket), re-checked inside the queue turn.
- Lock order: a canvas turn may hold several board queues of its canvas; a board turn never awaits the canvas queue.
- All four storage backends and `migrate-storage` carry every new record.
- Meeting gestures never need a dialog; ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card, ⌘Z undoes.
- p95 frame time < 50 ms in every performance spec, first attempt, never raised.
- Nothing on a card's front shows mirrored on its back (the guard from phase 1 runs on every card-design change).
- UI text, docs and comments in English; 24-hour times.
- Gate per phase: `bun run lint`, `bun run typecheck`, `bun run test` (with `TEST_POSTGRES_URL` set), `bun run build`,
  `bun run e2e`, and the production perf check (CLAUDE.md, "Rules"). Demo: `bun run demo <name>` at 1440×1080 (4:3).

## Phase 1 · Card faces (spec 2.2 "Clone marks") — plan: `2026-11-10-ur1-card-faces.md`

- [x] T1 Mirror fix: front face hidden when flipped; overhanging marks kept inside their face; e2e guard over every card variant
- [x] T2 Clone location chip (link icon + `<board> · <lane>`) on the clone's front and back
- [x] T3 Source chip `🔗 <board>` / `🔗 <board> +N` replaces "Also on…", on front and back
- [x] T4 Clickable locations: clone → source card, source → clone (list when several); modifier clicks still reach the card
- [x] T5 Docs (`CLAUDE.md` mirror rule, linked-clones design "As built"), demo `card-faces`, gate

## Phase 2 · Link meaning (spec 2.3)

- [x] T1 `RelationType.inverseName` (shared types, defaults Blocked by / Needed by / Relates to, validation, settings field, `LINK_TYPES`)
- [x] T2 `linkSentence(type, from, to, side)` in `src/shared/links.ts`, used by `CardBack.tsx` and `CardEditor.tsx` (no bare ←/→)
- [x] T3 Relation picker after a drag lists full sentences with card titles (`B blocks A`), same keys
- [x] T4 Edge labels at the midpoint for relations and links, Close and Mid only, culled with edges; `(pending)` suffix; perf specs green
- [x] T5 Reverse direction: relation (one board command, one undo step); cross-board link (one `link.reverse` command, ends swapped under the same id, consent re-run); MCP
- [x] T6 Docs, demo `link-meaning`, gate

## Phase 3 · Access model (spec 2.4) — the largest phase; its plan splits it in 3a and 3b

3a · Accounts and sign-in always on
- [x] Password accounts on every backend (`passwordHash` via `Bun.password` argon2id, kind member/viewer, `isOrgAdmin`), `migrate-storage`
- [x] Sign-in page (e-mail + password, OIDC button when configured, verified-e-mail match), rate limit 10 / 15 min, change own password
- [x] Bootstrap `--admin` + `SMARTCARDS_ADMIN_PASSWORD` or a one-time password; `--auth none` and `IdentityPicker` removed
- [x] Realistic organisation seed (`bun run seed --org`, spec 2.4 "Test seed") through the apply path with a seed-only clock
- [x] Playwright setup project signs in per role (storage state); all 30 no-login specs and the perf specs move to it, budgets green

3b · Roles, ownership, groups removed
- [x] `src/shared/permissions.ts` rewritten: organisation admin, member, viewer, canvas admin, board admin, named editor; open editing with `editing: 'everyone' | 'named'`
- [x] Board and canvas access commands (add/remove board admin, named editor, editing rule; canvas admins), ≥ 1 board admin kept
- [x] Organisation log (accounts, policies, overrides) slotted into the lock order; policies (create canvas / create board); emergency override (1 h, reason logged)
- [x] Migration from groups (spec 2.4 "Groups are removed"), idempotent, log-and-keep, no right gained or lost (property test over generated group trees)
- [x] Groups removed: `CanvasDoc.groups`, group commands, `Board.clusterId`, Groups screen, cluster filter, cluster views, MCP group tools
- [x] Cross-board link consent read through the new roles
- [x] Docs (roles design superseded, CLAUDE.md), demo `access`, gate

3c · Card history and audit (reads the organisation log that 3b writes)
- [x] Card history (editor tab + context entry, across boards and moves; the context entry is phase 4's)
- [x] `bun run audit-export` and `GET /api/audit` (org admin)

## Phase 4 · Navigation (spec 2.1) — needs phase 3 (roles decide what the menus show)

- [x] Overview at `/` (canvas cards, create/rename/delete canvas per policy, Users tab for the org admin), replaces `CanvasPicker`
- [x] Breadcrumb `Overview › canvas › board` replaces `CanvasSwitcher`
- [x] "+ Board" on the canvas and in the canvas context menu (name only, creator is board admin, free-space placement)
- [x] Board decorator on the focused frame (board actions out of the global toolbar), hidden at Far
- [x] Context-menu component and menus for canvas, frame, area, lane, card, clone, link; ⌃-click keeps the meeting pop-ups (card menu: History opens the editor on its History tab, 3c C1)
- [x] Docs, demo `navigation`, gate

## Phase 5 · Move vs clone (spec 2.2) — needs phases 3 (edit rights) and 4 (context menu)

- [x] Shared move planner: relations → links (custom types → `relates-to`), links → relations, value links dropped, target clone removed, status/type/field mapping, owner copied
- [x] Server command over `commitMany` in the canvas queue, logged on both boards, one undo step; story-map veto for released cards; MCP `move_card_to_board`
- [x] Drop pop-up `Move here (M)` / `Clone here (C)` / `Cancel (Esc)`; ⌥-drag link adornment and direct clone
- [x] Context-menu entries Move to board ▸ / Clone to board ▸
- [x] Docs, demo `move-or-clone`, gate

## Phase 6 · Board tiles (spec 2.5) — needs phase 3 (groups gone, areas carry the hierarchy)

- [x] `boardTileFigures` in `src/shared/rollup.ts`: per status, internal relations per type, external links per type in/out, counts and %
- [x] Board tile replaces the frame drawing past the board-tile threshold; area tiles above; levels re-cut (30 px board, 18 px area), `View.level` mapped
- [x] Reserved chart slot; row click jumps to the board; perf `performance-aggregation` green
- [x] Docs, demo `board-tiles`, gate

## Phase 6b · Fitted tiles and blocking lines — design `2026-11-13-fitted-tiles-design.md`, plan `2026-11-13-fitted-tiles.md`

- [x] `pctDone` and `blockingLinks` in `src/shared/rollup.ts`; area tiles are 4:3 boxes that replace their area, shrunk apart instead of overlapping
- [x] `pickAreaLayout` and `pickBoardLayout`: the richest layout that fits the box; rows sized for their text
- [x] Area tile with board strips and board tile with blockers first, both fitted at every zoom of their level (no panel, no scrolling)
- [x] Red dotted blocking lines between tiles at both levels, with a hover card; Fit canvas fits the tiles at a roll-up level
- [x] e2e of fit and lines, `performance-aggregation` green with the lines drawn
- [x] Docs, demos `aggregation` and `board-tiles`, gate

## Phase 7 · Highlighting (spec 2.6) — needs phase 2 (sentence semantics) and phase 5 (moves keep chains)

- [x] `canvasChain` follows clones (a clone is its source card) and returns root blocks and impacted cards
- [x] Root ring and impact tint on cards (Close, Mid, Far tiles); chain chip `Chain: n cards on m boards · k root blocks` with jump
- [x] Docs, demo `highlighting`, gate

## After the last phase

- [x] Update `CLAUDE.md` "Status" and the canvas-of-boards roadmap; publish the demos on the demo page artifact
