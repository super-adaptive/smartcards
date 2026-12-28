# PR 8: Cross-Board Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Typed relations run between cards on two boards of one canvas. EDITOR (or ADMIN) of both boards' clusters makes
them active at once; anyone who may write on one end asks towards the other, whose "incoming links" setting (open,
editor approval, admin approval) decides whether the link is active or waits. Waiting links are drawn dashed, listed as
requests on the board they wait on, and approved or rejected by an EDITOR or ADMIN of that board's cluster; every step is
logged and live on both boards (#17's three acceptance criteria). Links are culled like other edges, chain highlighting
follows them across boards, and a link whose card is gone is shown dangling, never a crash; undo restores it (roadmap
Review Focus 3).

**Architecture:** Pure link logic in `src/shared/links.ts` (types, `LINK_TYPES`, validation, `link.add/decide/remove`,
`linkOutcome`, the resolver, `canvasChain`), routed by `applyCanvasCommand`; the needs join the fail-closed
`CANVAS_COMMAND_NEEDS` in `src/shared/permissions.ts` through `linkNeed`, which reads a decision's level from the stored
link, so the PR 5 guard checks it up front and again in the canvas queue turn. The canvas store hands the apply the end
boards (`BoardStore.linkBoard`), the board types (the registry, now a read-only getter: board types M3), the log's removed
links and the asker's write role from the in-turn guard. No storage change: links ride the canvas doc, the setting rides
the board doc. MCP gets `src/server/mcp/linkTools.ts`. The client gets pure derivation (`src/client/canvas/links.ts`),
`LinkEdge`, link lines on the Far layer, a cross-board drag into the existing `RelationPicker`, a "Links to other boards"
list in the card modal, the toolbar's `LinkRequests` popover and the setting in `BoardSettings`.

**Tech Stack:** TypeScript, bun, React + Vite, `@xyflow/react`, Hono, Bun WebSocket, Vitest, `bun test`, Playwright,
ffmpeg (demo only), Biome.

**Spec:** `docs/superpowers/specs/2026-11-08-cross-board-relations-design.md` (the source of truth for this PR, with its
"Calls made by the designer" 1–28). Roadmap: `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, PR 8,
Review Focus 3 and 4. Builds on PR 5 (`CANVAS_COMMAND_NEEDS`, `deniedMessage`, `createAuthorize`, `loginCanvasWrite`,
`approveLink`, `useBoardAccess`, `RolesContext`, `e2e/access-helpers.ts`), PR 6 (the `removedViews` restore rule, the
canvas route's `undo` flag, `canvasApply` in MCP, the canvas undo stack's `kind: 'canvas'`), PR 7 (`crossBoard`,
`boardTypeOf`, `BoardStore`'s registry) and PR 2 (`nodeId`, `CanvasView`'s one `edges` array, `FarLayer`).

## Calls made (decisions the design leaves open)

The design's calls 1–28 apply. Plan-level ones:

1. **Ports:** every e2e command runs with `E2E_PORT_OFFSET=340` (API 4361, web 5514, access API 4372, access control
   4373, access web 5520); the production check uses `http://localhost:4361`.
2. **`links.spec.ts` runs in the `access` project.** `playwright.config.ts`: the `access` project's `testMatch` becomes
   `['access.spec.ts', 'views.spec.ts', 'links.spec.ts']` and `chromium`'s `testIgnore` gains `links.spec.ts`. Its
   login-off describe uses `test.use({ baseURL: \`http://localhost:${5174 + OFFSET}\` })`, the main suite's web server.
3. **Test ids** the e2e uses: `link-edge-<linkId>` (the edge's path group), `link-picker-outcome` (the outcome line in
   `RelationPicker`), `link-requests-button` (its text ends with the waiting count), `link-requests`,
   `link-request-<linkId>`, `link-approve-<linkId>`, `link-reject-<linkId>`, `link-withdraw-<linkId>`,
   `link-requests-notice`, `card-links` (the card modal's section), `card-link-<linkId>`, `card-link-remove-<linkId>`,
   `link-dangling-<boardId>/<cardId>` (the front mark), `settings-incoming-links` (the select).
4. **Literal docs in tests** gain `links: []` where a full `CanvasDoc` is written out (found by `bun run typecheck`), as
   PR 6 did for `views`.
5. **e2e helpers** go in `e2e/access-helpers.ts`: `addLink(page, canvasId, link, via)` (a `link.add` over REST as the
   signed-in page, answering the change), `decideLink(page, canvasId, linkId, state)`, `linksOf(page, canvasId)` (the
   doc's `links`), `setIncoming(page, boardId, mode)` (`config.update`), and `dragLink(page, from, to)` (a handle drag at
   Close from node `<boardId>/<cardId>` to another node, as `relations.spec.ts` drags within a board).
6. **Pre-flight lessons kept:** characterisation tests expected to pass at once say so; every zoom or Fit waits on
   `cameraSettled`; the performance specs never retry; ids in e2e are unique per test; a failing e2e is a bug in the task
   that built the behaviour, fixed in its own commit there, never a looser assertion.

## Global Constraints

- The server is the only writer; every link step lands in the canvas log with an actor (person, agent on request, agent
  self-initiated) and its principal under login. Writes are validated and atomic; ids are stable. The state of a new link
  is decided by the server, never sent.
- Roles (PR 5): `link.add` needs `write` on its `via` end; deciding an editor-level link `write` on the consenting board,
  an admin-level one `approveLink` there; `link.remove` `write` on the board it names; the setting `manageBoard`.
  `CANVAS_COMMAND_NEEDS` stays a record over every canvas command type and fails closed to `manageCanvas`. No role answers
  404 with the missing object's message. Login off: everyone may do everything, so every link is active at once.
- One link per command; nothing replaces the list. Nothing cascades from a board change into the canvas doc.
- Every storage backend and `migrate-storage` carry links (inside the canvas doc); data from before PR 8 opens unchanged
  and nothing is written at open.
- Lock order unchanged: a canvas queue turn may wait on a board queue, never the reverse; the canvas apply context reads
  boards through synchronous `BoardStore` getters.
- Performance: p95 frame time under 50 ms at 1,000 cards per board with three such boards in view, separately with 19
  simulated users, and (new) with two 1,000-card boards and 300 links. A failing budget means fixing the cause, never
  raising the number.
- Meeting gestures never change meaning: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card at the
  pointer, ⌘Z undoes. No dialog in any link flow.
- New tests go in their own describe blocks and stores; the shared setup of existing suites stays unchanged.
- English everywhere; 24-hour times. Commits: `✨ feat(scope): …` (or `♻️ refactor`, `🐛 fix`, `✅ test`, `📝 docs`,
  `🔧 chore`, `⚡ perf`), the body says why, no Co-Authored-By trailers, and every message ends with the line
  `Claude-Session: <session url>`.

## Acceptance criteria → tests

| #17 criterion | Tests |
|---|---|
| AC 1: as EDITOR of both boards' clusters, a cross-board relation is created at once and drawn between the boards | Task 8 `an EDITOR of both clusters links two boards at once and every reader sees it drawn`; Task 3 `the rule per role and setting` |
| AC 2: as VIEWER of the target, the relation follows the target board's setting (active, pending for editor, pending for admin) | Task 8 `towards another team's board the setting decides: open, editor approval, admin approval`; Task 1 `linkOutcome follows the other board's setting`; Task 3 `the rule per role and setting` |
| AC 3: approving or rejecting a pending relation is logged and live on both boards | Task 8 `an EDITOR approves and an ADMIN rejects; both are logged and live on both boards`; Task 3 `deciding needs the link's level on the consenting board`; Task 4 `decide_link per role` |

## Review Focus

Numbered `PR8-RF1..5` for this plan; the roadmap's Review Focus 3 is PR8-RF2 and its Review Focus 4 is PR8-RF3.

- **PR8-RF1: The approval rule, and who may decide.** Expected: the state is the server's (`linkOutcome` against the
  in-turn roles and the other board's setting, copied as the link's level); a sent state is refused; an EDITOR can't
  decide an admin-level link; naming a board you manage never decides another board's request; malformed commands fail
  closed. Tests: Task 1 (`linkOutcome …`, `a sent state outside a restore is refused`), Task 2 (`each link command's
  need`, `a decision's need is read from the stored link`, `malformed link commands need manageCanvas`), Task 3 (`a
  demotion before the turn is honoured`, `deciding needs the link's level on the consenting board`), Task 8 (AC 2, AC 3).
- **PR8-RF2: Dangling ends** (roadmap Review Focus 3). Expected: a link whose card is deleted (or whose board isn't on the
  canvas) draws no edge, marks the live card, lists the reason, never throws; approving it is refused; undoing the
  deletion draws it again with no link change. Tests: Task 1 (`resolveLink reports card-gone and board-gone and never
  throws`, `approving a dangling link is refused`), Task 4 (`list_links reports dangling ends`), Task 5 (`linkEdges leaves
  out dangling links and marks their live cards`), Task 8 (`a link whose card is deleted shows dangling, and undo draws it
  again`).
- **PR8-RF3: Cycles across boards** (roadmap Review Focus 4). Expected: `canvasChain` terminates on A→B→A across boards and
  on a cycle mixing relations and links; pending and rejected links don't carry the chain. Tests: Task 1 (`canvasChain
  walks relations and active links across boards`, `canvasChain terminates on a cycle across boards`), Task 8 (`chain
  highlighting follows links across boards`).
- **PR8-RF4: Culling and the frame budget.** Expected: link edges are culled with the rest, keep their identity when no
  end changes, never enter card derivation except the dangling set, the request list is mounted only while open, and the
  budgets hold. Tests: Task 5 (`linkEdges keeps edge identity when no end changes`), Task 6 (`a link-only canvas change
  keeps the card nodes' identity`), Task 9 (the new perf describe), Task 11 (the full and production budgets).
- **PR8-RF5: Undo, redo and restore.** Expected: every step is undone exactly; redo of an undone `link.add` restores the
  same link; a whole link is accepted only as the undo of a logged removal and only when equal; replay gives the same
  doc. Tests: Task 1 (`inverses undo exactly`, `the restore rule`, `replay of resolved gives the same doc`), Task 3 (`the
  restore only as undo over REST`), Task 8 (`undo and redo of a link and a decision`).

---

### Task 1: Links in the canvas doc, their commands, the resolver and the chain (shared)

**Files:**
- Create: `src/shared/links.ts`
- Modify: `src/shared/canvas.ts` (`CanvasDoc.links`, the `CanvasCommand` union gains `link.add/decide/remove`,
  `createCanvasDoc` and `readCanvasDoc` add `links: []`, `validateCanvasDoc` appends `linkErrors`, `applyCanvasCommand`
  routes `link.*`, `CanvasApplyContext` gains `linkBoard?`, `mayWrite?`, `boardTypes?`, `removedLinks?`),
  `src/shared/types.ts` (`Board.incomingLinks?`, `config.update`'s patch `Pick` gains `incomingLinks`),
  `src/shared/validate.ts` (`incomingLinks` values), test literal docs (plan call 4)
- Test: `src/shared/links.test.ts`, `src/shared/canvas.test.ts`, `src/shared/validate.test.ts`

**Interfaces:**
- Consumes: `CommandError`, `Stamp`, `Board`, `Card`, `RelationTypeDef`, `DEFAULT_RELATION_TYPES`, `BOARD_ID` (from
  `ids.ts`), `CanvasApplyContext` (`actor`, `now`, `replay`, `undo`, `newId`), `crossBoard`, `BoardTypeRegistry`,
  `BoardTypeId`.
- Produces, in `src/shared/links.ts`: `CardRef`, `LinkState`, `IncomingLinks`, `CanvasLink` (design, The model);
  `LINK_TYPES` (frozen copy of `DEFAULT_RELATION_TYPES`), `LINK_ID = /^[A-Za-z0-9_-]{1,128}$/`, `MAX_LINKS = 500`,
  `INCOMING_LINKS = ['open', 'editor', 'admin'] as const`; `incomingLinksOf(board): IncomingLinks` (`?? 'editor'`);
  `linkErrors(doc): string[]`; `linkOutcome(writesOther: boolean, other: IncomingLinks)`; `consentingEnd(link): 'from' |
  'to'` (the end that isn't `askedFrom`); `applyLinkCommand(doc, command, ctx)` returning `{ resolved, inverse }` with the
  design's phrases, resolved and inverses; `LinkEnd`, `linkEnd(ref, boardOf)`, `resolveLink(link, boardOf)`;
  `canvasChain(boards: ReadonlyMap<Id, Board>, links: readonly CanvasLink[], root: CardRef): Map<Id, Set<Id>>`.

- [x] **Step 1: Write the failing tests.** In `links.test.ts`, each on its own small doc and two or three boards made with
  `createBoard`:
  - `linkErrors refuses bad and duplicate ids, a 501st link, an unknown type, ends on one board, a bad state, askedFrom or
    approval, approval null with a pending state, decidedBy on a pending link, and a missing createdBy`.
  - `linkOutcome follows the other board's setting` (PR8-RF1): `(true, 'admin')` → active, null; `(false, 'open')` →
    active, null; `(false, 'editor')` → pending, `'editor'`; `(false, 'admin')` → pending, `'admin'`.
  - `link.add fills the whole link and its inverse removes it through the via end`: with `mayWrite` true for both boards
    the resolved link is `active`, `approval: null`, `askedFrom: 'from'`, `createdBy` from the actor and `now`,
    `decidedBy: null`, and the inverse is `link.remove { linkId, boardId: from.boardId }`; with `mayWrite` false for
    `to.boardId` and `incomingLinks: 'admin'` on that board it is `pending`, `'admin'`.
  - `link.add refuses` each of: `via: 'up'`, both ends on one board, a board not on the canvas (`linkBoard` → null), a
    missing card, `typeId: 'owns'`, a type pair `crossBoard` refuses (with `stripRegistry`, a `test-strip` board linking
    to a type it doesn't name), an equal pending link, a 501st link, an existing id, and no `linkBoard` on a new write
    (`link ends can't be checked here`), each with the design's phrase and code.
  - `a rejected link doesn't block a new request with the same ends and type`; `the reverse direction is a different link`.
  - `a sent state outside a restore is refused` (PR8-RF1, PR8-RF5): a `link.add` carrying `state: 'active'` without
    `undo` → `a whole link may be sent only by the undo of a removal of link "<id>"`.
  - `the restore rule` (PR8-RF5): with `undo` and `removedLinks` holding the link, the logged copy is stored (an extra key
    in the sent link is not); with `undo` but a `decidedBy` that differs, refused; without `undo`, refused; a restore of a
    link whose card is gone succeeds (dangling) and keeps its logged state.
  - `link.decide moves through active, rejected and pending, and its inverse restores the previous state`; `refuses a
    missing link, a link that was active at once, and the state it already has`; `approving a dangling link is refused`
    (PR8-RF2) and rejecting it isn't; `resolved carries both ends`.
  - `link.remove refuses a board that isn't an end, and its inverse restores the whole link through that end`.
  - `inverses undo exactly` (PR8-RF5): apply then the inverse (with `undo` and `removedLinks` from the first step) gives a
    doc deep-equal to the start for each command.
  - `replay of resolved gives the same doc and skips the existence, consent, role and duplicate checks`.
  - `resolveLink reports card-gone and board-gone and never throws` (PR8-RF2): a deleted card (applied with `card.delete`
    on its board) → `card-gone`; a board absent from the lookup → `board-gone`; whole → both `card`; `dangling` true when
    either end is gone; after `card.restore` it is whole again.
  - `canvasChain walks relations and active links across boards` (PR8-RF3): A1→A2 (relation on A), A2→B1 (active link),
    B1→B2 (relation on B), A1→C1 (pending link): root A1 gives `{ A: {A1, A2}, B: {B1, B2} }` and no C.
  - `canvasChain terminates on a cycle across boards` (PR8-RF3): A1→B1 and B1→A1 as links, plus B1→B2→B1 as relations.
  In `canvas.test.ts`: `readCanvasDoc adds an empty links list` and `a doc without links validates`. In
  `validate.test.ts`: `incomingLinks accepts open, editor and admin and refuses anything else`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/shared/links.test.ts src/shared/canvas.test.ts src/shared/validate.test.ts`.
  Expected: FAIL (`src/shared/links.ts` missing).
- [x] **Step 3: Implement** as in the Interfaces block. The apply never mutates its inputs and turns any thrown non-
  `CommandError` into `malformed command`, as `applyCanvasCommand` already does.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): cross-board links in the canvas doc" -m "A relation between cards on two boards can't live in either board, so links live in the canvas doc, one per command: link.add, link.decide and link.remove, each undone exactly. The server, not the sender, chooses a new link's state from the asker's roles and the other board's incoming-links setting, and copies the approval level onto the link; a whole link is accepted only as the undo of a logged removal. Ends are checked when asked and when approved, never after, so a deleted card leaves its link dangling and undoing the deletion makes it whole. canvasChain walks relations and active links across boards and ends on any cycle."
  ```

### Task 2: The needs of link commands (shared)

**Files:**
- Modify: `src/shared/permissions.ts` (`CANVAS_COMMAND_NEEDS` gains `'link.add'`, `'link.decide'`, `'link.remove'` with
  `on: 'link'`; `linkNeed`; `canvasCommandNeeds(command, onCanvas?, linkOf?)`)
- Test: `src/shared/permissions.test.ts`

**Interfaces:**
- Consumes: Task 1's `CanvasLink`, `consentingEnd`; `Need`.
- Produces: `linkNeed(command: unknown, linkOf?: (linkId: Id) => CanvasLink | undefined): Need`:
  `link.add` → `write` on `{ boardId: link[via].boardId }`; `link.remove` → `write` on `{ boardId }`; `link.decide` with a
  stored link whose `approval` is `'editor'` → `write` on the consenting end's board, `'admin'` → `approveLink` there,
  `null` or no such link → `read` on the canvas; `link.decide` without `linkOf` → `manageCanvas`; any malformed `via`,
  end, `boardId` or `linkId` → `manageCanvas` on the canvas.

- [x] **Step 1: Write the failing tests:** `each link command's need` (PR8-RF1) for the three commands;
  `a decision's need is read from the stored link` (editor level → `write`, admin level → `approveLink`, both on the
  consenting board, whichever end asked; missing or at-once link → `read`); `malformed link commands need manageCanvas`
  (`via: 'up'`, `link: null`, `from` without `boardId`, `boardId: 7`, `linkId` missing, `link.decide` without `linkOf`);
  `every board and canvas command type has a need` (existing, now covering `link.*`, passes once the record lines exist).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/shared/permissions.test.ts`. Expected: FAIL
  (`linkNeed` missing).
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/shared
  git commit -m "✨ feat(shared): who may ask for, decide and remove a link" -m "Asking needs EDITOR on the end you act for, removing needs EDITOR on the end you name, and deciding needs what the link itself asked for when it was made: an EDITOR of the consenting board for editor approval, an ADMIN for admin approval. That level is read from the stored link, never from the command, and anything malformed still needs a SUPERADMIN, so the guard's table keeps failing closed."
  ```

### Task 3: The server: context, guard and REST

**Files:**
- Modify: `src/server/store.ts` (`get boardTypes()`, `linkBoard(canvasId, boardId)`), `src/server/canvasStore.ts`
  (`CanvasApplyOptions.mayWrite?`, `loginCanvasWrite` returns `mayWrite`, `applyNow` fills `linkBoard`, `boardTypes`,
  `mayWrite`, `removedLinks`; `link(canvasId, linkId)` getter; `removedLinks(changes, linkId)` beside `removedViews`),
  `src/server/auth/authorize.ts` (`canvasCommand` passes `linkOf` from the doc; `Authorize` type for `loginCanvasWrite`
  widened to `Pick<Authorize, 'canvasCommand' | 'roleOn'>`), `src/server/app.ts` (the canvas commands route passes
  `linkOf` from `store.canvases.link`), `src/server/storage/canvas-contract.ts`, `src/server/storage/migrate.buntest.ts`
- Create: `src/server/links.test.ts`
- Test: `src/server/links.test.ts`, the canvas contract, `migrate.buntest.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `createAuthorize`, `can`, `giveRole`-style test helpers already used by `src/server/views.test.ts`.
- Produces: `BoardStore.boardTypes: BoardTypeRegistry` (read-only); `BoardStore.linkBoard(canvasId, boardId): { type;
  incomingLinks; hasCard(cardId): boolean } | null` (null for a board missing or on another canvas; no copy);
  `CanvasStore.link(canvasId, linkId): CanvasLink | undefined` (no copy); `loginCanvasWrite(authorize, user)` →
  `{ principal, check, mayWrite }`.

- [x] **Step 1: Write the failing tests** in `links.test.ts` (its own stores, users and canvas per test, login on through
  the same harness as `views.test.ts`; groups `team-a` owning board `a`, `team-b` owning `b`):
  - `the rule per role and setting` (AC 1, AC 2): EDITOR of both → `active`; EDITOR of `a` only, `b` set to `open`,
    `editor`, `admin` in turn (`config.update` by `b`'s ADMIN) → `active`, `pending`/`editor`, `pending`/`admin`; a board
    stored without `incomingLinks` acts as `editor`; VIEWER of both → 403 `your role does not allow this`.
  - `a demotion before the turn is honoured` (PR8-RF1): Erin is EDITOR of both; she is removed from `team-b` while her
    `link.add` waits behind a slow canvas write; it lands `pending`.
  - `deciding needs the link's level on the consenting board` (AC 3, PR8-RF1): an editor-level link is approved by an
    EDITOR of `team-b` and the change has her as actor and principal; an admin-level one gets 403 from that EDITOR and
    is rejected by `team-b`'s ADMIN; an ADMIN of `team-a` gets 403 for both; `GET /api/canvases/:id/changes` lists the
    decisions with `ends` naming both boards.
  - `removing needs write on the board it names`: the asker withdraws through `a`; a `team-b` EDITOR removes through
    `b`; naming `c` (not an end) → 409 `link "<id>" doesn't touch board "c"`.
  - `the restore only as undo over REST` (PR8-RF5): remove, then POST the inverse without `undo` → 400; with `undo: true`
    → restored with its logged state and stamps; a forged `decidedBy` with `undo: true` → 400.
  - `login off: every link is active at once`, whatever the setting.
  - `the incoming-links setting needs ADMIN`: an EDITOR's `config.update { incomingLinks: 'open' }` → 403.
  In the canvas contract: `links survive commit and reopen` (characterisation, may pass at once) and `file replay of
  link.add, link.decide and link.remove gives the same doc`. In `migrate.buntest.ts`: `links are copied with their canvas
  and a rerun is identical` (characterisation).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/links.test.ts src/server/storage`. Expected:
  FAIL (`link ends can't be checked here`, since the store doesn't fill `linkBoard` yet).
- [x] **Step 3: Implement** as in the Interfaces block.
- [x] **Step 4: Run.** Run: `TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run typecheck && bun run lint`.
  Expected: PASS, the Postgres canvas contract included.
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(server): links over REST, decided against the roles of the queue turn" -m "The canvas store now hands the link apply what it can't know on its own: the two end boards as they are (read through getters, never a board queue), the board types (the registry becomes a read-only getter of BoardStore), the links its log removed, and whether the asker may also write on the other board, taken from the guard inside the canvas queue turn so a demotion between click and write is honoured. The canvas route passes the stored link to the need check, so a decision is judged by the level the link asked for."
  ```

### Task 4: MCP link tools

**Files:**
- Create: `src/server/mcp/linkTools.ts`
- Modify: `src/server/mcp/schema.ts` (the four tools' schemas), `src/server/mcp.ts` (registers them; the instructions
  gain the links paragraph)
- Test: `src/server/mcp.test.ts` (a new `describe('link tools')` with its own store)

**Interfaces:**
- Consumes: Tasks 1–3; `canvasApply`, `canvasArg`, `demandCanvas` (`canvasTools.ts`), `optString`, `reqString`,
  `ToolError` (`args.ts`), `deniedMessage`, `resolveLink`, `LINK_TYPES`.
- Produces: `list_links`, `add_link`, `decide_link`, `remove_link` exactly as in the design's MCP section; `add_link`
  answers `{ link, waiting_for? }` with `waiting_for` `EDITOR of board "<id>"` or `ADMIN of board "<id>"`.

- [x] **Step 1: Write the failing tests:** `add_link per role` (AC 1, AC 2: both editor → active; one end → pending with
  `waiting_for`; neither → `a link needs EDITOR on one of its two boards`); `add_link takes the type by name and the canvas
  from the from board`; `via defaults to the first writable end`; `decide_link per role` (AC 3: approve, reject, reopen;
  an EDITOR on an admin-level link gets `that needs ADMIN of the group that owns board "<id>"`); `remove_link names a
  writable end by default`; `list_links filters by board and state`; `list_links reports dangling ends` (PR8-RF2: after a
  `card.delete`, `dangling: { from: null, to: "card" }` and `title: null`); `mcp.ts stays at most 300 lines and each
  src/server/mcp file at most 400` (existing size test, unchanged).
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/server/mcp.test.ts`. Expected: FAIL (unknown tool).
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/server
  git commit -m "✨ feat(mcp): list, add, decide and remove cross-board links" -m "Agents prepare check-ins and file dependencies between teams, so they get the same link operations people have, with their owner's roles: add_link says when a link waits and for whom, decide_link approves, rejects or reopens, remove_link withdraws through a board the owner may write, and list_links is also a board's request list and reports ends that are gone."
  ```

### Task 5: Link derivation helpers (client)

**Files:**
- Create: `src/client/canvas/links.ts`
- Test: `src/client/canvas/links.test.ts`

**Interfaces:**
- Consumes: Task 1's `CanvasLink`, `resolveLink`, `linkOutcome`, `incomingLinksOf`, `consentingEnd`, `LINK_TYPES`;
  `nodeId`; `FilterState`.
- Produces:
  - `LinkEdgeData = { link: CanvasLink; type: RelationTypeDef; pending: boolean; dimmed: boolean }`, `LinkFlowEdge =
    Edge<LinkEdgeData, 'link'>`, `linkEdgeId(linkId) = \`link:${linkId}\``, `parseLinkEdgeId(id): Id | null`.
  - `LinkLook = { hidden(ref: CardRef): boolean; dimmed(ref: CardRef): boolean; typeHidden(boardId, typeId): boolean;
    chain: ReadonlyMap<Id, ReadonlySet<Id>> | null }`.
  - `linkEdges(links, boardOf, look, previous?: ReadonlyMap<Id, LinkFlowEdge>): { edges: LinkFlowEdge[]; byId:
    Map<Id, LinkFlowEdge> }`: rejected and dangling links left out; hidden by either end or either end board's type
    filter; dimmed by either end or a chain that doesn't hold both; `zIndex: 1`; the previous object kept when the link
    object, `pending` and `dimmed` are unchanged.
  - `farLinks(links, boardOf, look): { from: CardRef; to: CardRef; pending: boolean }[]`.
  - `danglingCards(links, boardOf): Map<Id, Set<Id>>` (per board, the live ends of dangling links).
  - `linkRequests(links, boardId): { asked: CanvasLink[]; sent: CanvasLink[] }` (asked: pending with this consenting
    board; sent: pending or rejected asked from this board; each newest first by `createdBy.at`).
  - `outcomeText(outcome, otherBoardTitle): string | null` (`null`, `Waits for an EDITOR of <title>`, `Waits for an
    ADMIN of <title>`); `stateText(link, boardTitle, personName): string` (`Active`, `Waiting for <board>`,
    `Rejected by <name>`).

- [x] **Step 1: Write the failing tests:** `linkEdges draws active and pending links and leaves out rejected ones`;
  `linkEdges leaves out dangling links and marks their live cards` (PR8-RF2, with `danglingCards`); `a link is hidden
  when either end is hidden or its type is hidden on either board`; `a link is dimmed when either end is dimmed or the
  chain doesn't hold both ends`; `linkEdges keeps edge identity when no end changes` (PR8-RF4: a second call with a new
  board object whose cards changed elsewhere returns the same edge objects); `farLinks gives the drawable links with
  their state`; `linkRequests splits asked and sent, newest first`; `outcomeText and stateText word every case`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/canvas/links.test.ts`. Expected: FAIL (module
  missing).
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client/canvas/links.ts src/client/canvas/links.test.ts
  git commit -m "✨ feat(client): derive link edges, requests and dangling marks" -m "Everything the canvas draws for links is worked out by pure functions over the canvas doc and the loaded boards: which links are edges and how they look under filters and chains, which cards carry a dangling mark, what a board's request list holds and how outcomes are worded. Edge objects are kept across calls when nothing about their link changed, so board edits elsewhere never redraw them."
  ```

### Task 6: Drawing links: edges, the Far layer, dangling marks and the chain

**Files:**
- Create: `src/client/canvas/LinkEdge.tsx`
- Modify: `src/client/canvas/CanvasView.tsx` (`edgeTypes` gains `link`; link edges join `edges` after the relation
  edges; `ChainContext` provider with `canvasChain` for the focused board's single selected card; `danglingCards` per
  board; `onEdgeClick` handles `parseLinkEdgeId`), `src/client/canvas/boardContexts.ts` (`ChainContext`),
  `src/client/canvas/useCardNodes.ts` (reads the board's set from `ChainContext` instead of `relationChain` when the
  chain is the canvas's; takes `danglingCards`), `src/client/canvas/CardNode.tsx` (the dangling mark at Mid and Close),
  `src/client/canvas/FarLayer.tsx` (a `links` prop drawn after relations: solid for active, `setLineDash([6, 4])` for
  pending), `src/client/canvas/RelationEdge.tsx` (the path and arrow helpers exported for `LinkEdge`)
- Test: `src/client/canvas/LinkEdge.test.tsx`, `src/client/canvas/cardNodeIdentity.test.tsx` (a new `describe`),
  `src/client/canvas/CardNode.test.tsx` (a new `describe`)

**Interfaces:**
- Consumes: Task 5; `canvasChain`; `RolesContext`; the scopes' boards and filters; `useSelectedCards`.
- Produces: `LinkEdge` (React Flow edge type `link`, `data-testid="link-edge-<linkId>"`, pending dashed `6 4` at opacity
  0.5); `ChainContext: Context<ReadonlyMap<Id, ReadonlySet<Id>> | null>`; `FarBoard`-level unchanged, `FarLayer`'s new
  `links?: FarLink[]`.

- [x] **Step 1: Write the failing tests:** `LinkEdge draws a pending link dashed and an active one in its type's line`;
  `a link-only canvas change keeps the card nodes' identity` (PR8-RF4: adding, deciding and removing a link between two
  boards leaves every card node object the same); `a dangling link marks only its live card` (the other
  cards' node objects are unchanged); `CardNode shows the dangling mark at Mid and Close, not at Far`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/canvas/LinkEdge.test.tsx src/client/canvas/cardNodeIdentity.test.tsx src/client/canvas/CardNode.test.tsx`.
  Expected: FAIL.
- [x] **Step 3: Implement.** Chain: the root is the focused board's single selected card when not walking (today's
  rule); `canvasChain` runs once in `CanvasView`, memoised on the root, `doc.links` and the boards' relations; boards it
  doesn't reach get `null` from the context and keep today's per-board behaviour.
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): draw links between boards, culled like every edge" -m "Links become React Flow edges in the canvas's one edge list, so the viewport culling that keeps 1,000-card boards fluid covers them too; at Far they are lines on the Far layer's canvas. A waiting link is dashed and faint, a rejected one isn't drawn, and a link with a deleted end draws nothing but marks the card that is left. Selecting a card now highlights its chain through active links on every board it reaches, and leaves other boards alone."
  ```

### Task 7: Asking, removing and deciding in the client; the setting

**Files:**
- Create: `src/client/canvas/LinkRequests.tsx`
- Modify: `src/client/canvas/CanvasView.tsx` (`isValidConnection` and `relate` accept two boards when the start board is
  writable; a cross-board `relate` opens `RelationPicker` with `LINK_TYPES` and the outcome line, and sends `link.add`
  with `via: 'from'` on the canvas undo stack; Delete on a selected link edge sends `link.remove`),
  `src/client/canvas/RelationPicker.tsx` (an optional `types` and `outcome` prop), `src/client/canvas/CardEditor.tsx`
  ("Links to other boards", `card-links`), `src/client/canvas/BoardToolbar.tsx` (the Requests button, mounted popover only
  while open), `src/client/settings/BoardSettings.tsx` ("Links from other teams", `settings-incoming-links`)
- Test: `src/client/canvas/LinkRequests.test.tsx`, `src/client/canvas/RelationPicker.test.tsx` (a new `describe`),
  `src/client/settings/BoardSettings.test.tsx` (a new `describe`), `src/client/canvas/CardEditor.test.tsx` (a new
  `describe`)

**Interfaces:**
- Consumes: Tasks 5–6; `useBoardAccess`, `RolesContext`, the canvas undo stack (`kind: 'canvas'`), `errorText`,
  `canvasCommand` in `src/client/api.ts`.
- Produces: `LinkRequests({ boardId })` with sections "Asked of this board" and "Sent from this board", buttons enabled
  per `linkNeed` against the viewer's roles; the toolbar button's count is `linkRequests(links, boardId).asked.length`.

- [x] **Step 1: Write the failing tests:** `RelationPicker offers the link types and says when the link will wait`;
  `LinkRequests enables Approve and Reject only for those who may decide that level` (EDITOR: editor-level yes,
  admin-level no with "Needs an ADMIN"; VIEWER: read-only); `Withdraw and Dismiss send link.remove through this board`;
  `LinkRequests shows a refusal in its notice line`; `BoardSettings sends config.update with incomingLinks and shows Needs
  EDITOR approval for a board without the setting`; `the card's links list each link with its state and a dangling reason,
  and Remove only for those who may`.
- [x] **Step 2: Run and see them fail.** Run: `bunx vitest run src/client/canvas/LinkRequests.test.tsx src/client/canvas/RelationPicker.test.tsx src/client/settings/BoardSettings.test.tsx src/client/canvas/CardEditor.test.tsx`.
  Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run.** Run: `bun run test && bun run typecheck && bun run lint`. Expected: PASS.
- [x] **Step 5: Commit**
  ```bash
  git add src/client
  git commit -m "✨ feat(client): ask for, remove and decide links without a dialog" -m "A link is drawn the way a relation is: drag at Close from a card on a board you may write to a card on another board, and pick the type in the same picker, which now says whether the link will wait and for whom. A selected link goes with Delete and comes back with undo. Each board's toolbar lists the requests waiting on it and those it sent, approvable by whoever the link's level asks for, the card modal lists a card's links with their state, and board ADMINs choose in settings how links from other teams arrive."
  ```

### Task 8: e2e for links

**Files:**
- Create: `e2e/links.spec.ts`
- Modify: `e2e/access-helpers.ts` (plan call 5), `playwright.config.ts` (plan call 2)
- Test: `e2e/links.spec.ts`

**Interfaces:**
- Consumes: Tasks 1–7; the access server (`--admin admin@example.com`); `makeMember`, `grantView`, `seedGroupAs`, `post`,
  `signIn`, `cameraSettled`.
- Produces: no app code.

- [x] **Step 1: Write the tests**, each with its own canvas, boards and groups (unique ids; boards made with
  `post(admin, '/api/boards', { id, title, canvasId, clusterId })`, never `addBoard`), two boards side by side with two
  lanes and a few cards each:
  - `an EDITOR of both clusters links two boards at once and every reader sees it drawn` (AC 1): Erin, EDITOR of `team-a`
    and `team-b`, drags from `a/c1` to `b/c1` at Close, the picker shows no outcome line, she picks Blocks;
    `link-edge-<id>` is visible and not dashed on her page and, without a reload, on Vic's (granted view). The canvas log's
    last entry is a `link.add` with her as principal.
  - `towards another team's board the setting decides: open, editor approval, admin approval` (AC 2): Dana, EDITOR of
    `team-a` only, links `a/c1` to `b/c1`, `b/c2`, `b/c3` while `b`'s ADMIN sets `incomingLinks` to `open`, then
    `editor`, then `admin` before each: the picker shows no line, "Waits for an EDITOR of B", "Waits for an ADMIN of B";
    the first edge is solid, the other two dashed; B's Requests button reads 2; dashed edges are visible to Vic.
  - `an EDITOR approves and an ADMIN rejects; both are logged and live on both boards` (AC 3): Erin (EDITOR of `team-b`)
    opens B's requests: Approve is enabled on the editor-level request and disabled with "Needs an ADMIN" on the
    admin-level one; she approves: the edge turns solid on Dana's page live. `b`'s ADMIN rejects the other: its edge
    disappears on every page, Dana's A Requests shows it under "Sent from this board" as "Rejected by <name>" with
    Dismiss. `/api/canvases/:id/changes` has both `link.decide` entries with `ends` naming `a` and `b`.
  - `a link whose card is deleted shows dangling, and undo draws it again` (PR8-RF2): with an active link `a/c1 → b/c1`,
    Erin deletes `b/c1`; no page error is logged; the edge is gone, `link-dangling-a/c1` is visible, the card modal of
    `a/c1` lists the link as "Linked card was deleted"; ⌘Z restores the card and the edge is visible again.
  - `chain highlighting follows links across boards` (PR8-RF3): relations `a/c1 → a/c2`, `b/c1 → b/c2`, an active link
    `a/c2 → b/c1`, a pending link `a/c1 → b/c3`: selecting `a/c1` dims `a/c3`, `b/c3` and nothing else of the chain;
    `b/c2` is not dimmed.
  - `undo and redo of a link and a decision` (PR8-RF5): Erin adds a link, ⌘Z removes it, ⇧⌘Z brings it back with the same
    id; Erin approves a request, ⌘Z makes it pending (dashed) again.
  - `login off: links are active at once` (a describe on the main suite's web server, plan call 2): with `b` set to
    `admin`, a drag from `a` to `b` is solid at once.
- [x] **Step 2: Run.** Run: `E2E_PORT_OFFSET=340 bunx playwright test e2e/links.spec.ts e2e/access.spec.ts e2e/views.spec.ts --project=access`.
  Expected: PASS. A failure is a bug in the task that built the behaviour; fix it there in its own commit.
- [x] **Step 3: Run the rest of the suite.** Run: `E2E_PORT_OFFSET=340 bun run e2e`. Expected: PASS (`relations.spec.ts`
  unchanged: in-board relations behave as before).
- [x] **Step 4: Commit**
  ```bash
  git add e2e playwright.config.ts
  git commit -m "✅ test(e2e): cross-board links under login, approval, dangling ends and chains" -m "Proves #17 in a browser: an EDITOR of both teams links two boards at once and every reader sees it, towards another team's board the setting makes a link active or waiting for an EDITOR or an ADMIN, and decisions are logged and arrive live on both boards. It also proves that a deleted card leaves a dangling link that undo makes whole, that chain highlighting follows active links across boards, and that undo and redo work on links and decisions."
  ```

### Task 9: The frame budget with links

**Files:**
- Modify: `playwright.config.ts` (both web-server command lines seed two more boards before the server starts:
  `--board perfl-a --canvas perfl --cards 1000` and `--board perfl-b --canvas perfl --cards 1000`),
  `e2e/performance-canvas.spec.ts` (a new `test.describe('with 300 links between two boards')`; the existing describe and
  its setup unchanged)
- Test: `e2e/performance-canvas.spec.ts`

**Interfaces:**
- Consumes: `performance-helpers.ts` (`expectWithinBudget`, `frameTimes`, `scroll`, `shiftScroll`, `dragPan`,
  `zoomSweep`, `withoutReactDevTracks`, `centreOn`), `canvasCommand` (`e2e/helpers.ts`), Tasks 1–6.
- Produces: no app code.

- [x] **Step 1: Write the describe.** `beforeAll`: when the `perfl` canvas has fewer than 300 links, add the missing
  ones over REST (login off, so active), `link.add` from card `i` of `perfl-a` to card `(i * 7) % 1000` of `perfl-b` for
  `i = 0..299`, alternating Blocks, Needs and Relates to (a rerun on the same storage finds them there). Tests, each under
  `withoutReactDevTracks` and `expectWithinBudget` (p95 < 50 ms, every frame time in the message):
  - `scroll, ⇧-scroll and drag pan at Close with links in view` and `… at Mid` (centred between the two boards' facing
    edges, where most links cross);
  - `a ⌘-wheel sweep through Far with link lines`;
  - `drag pan with a selected card whose chain crosses to the other board` (select card 0 of `perfl-a`, whose link reaches
    `perfl-b`).
- [x] **Step 2: Run.** Run: `E2E_PORT_OFFSET=340 bunx playwright test e2e/performance-canvas.spec.ts e2e/performance.spec.ts e2e/performance-crowd.spec.ts --project=chromium`.
  Expected: PASS within budget, the existing describes unchanged. A failure is fixed at its cause in a `⚡ perf(client)`
  commit (link edges recreated on every change, the chain recomputed per board, the request popover mounted while
  closed), never a raised number or a retry.
- [x] **Step 3: Commit**
  ```bash
  git add playwright.config.ts e2e/performance-canvas.spec.ts
  git commit -m "✅ test(perf): the frame budget with 300 links between two full boards" -m "Links add edges that cross board frames, lines on the Far layer and a chain that spans boards, so the 50 ms p95 budget is measured again on its own canvas with two 1,000-card boards and 300 links: scrolling and panning at Close and Mid, a sweep through Far, and panning with a cross-board chain highlighted. The existing perf and crowd setups are untouched and still run the link code with no links."
  ```

### Task 10: Feature demo video

**Files:**
- Create: `e2e/demo/links.demo.ts`

**Interfaces:**
- Consumes: `caption`, `showCursor` (`e2e/demo/captions.ts`); Task 8's helpers; the `demo` project and `bun run demo
  <slug>` (1440×1080, 4:3); the access server, so the test sets `test.use({ baseURL: \`http://localhost:${5180 + OFFSET}\` })`
  (design call 27), like `e2e/demo/views.demo.ts`.
- Produces: `demo-output/links.mp4` (not committed; `demo-output/` is ignored).

- [x] **Step 1: Write the demo** `links.demo.ts`, one test, `test.setTimeout(240_000)`, one recorded page and a second
  unrecorded page. It creates everything it shows itself, over REST as the admin, with explicit ids and titles (never
  `addBoard`'s titling):
  1. Seed: canvas `demo-links` ("Delivery canvas"); groups "Payments team" and "Platform team"; boards `demo-links-pay`
     ("Payments", owned by Payments team) and `demo-links-plat` ("Platform", owned by Platform team), side by side, three
     lanes and 6–8 cards each (one Payments card "Refund API", Platform cards "Idempotency keys", "Rate limits",
     "Audit log"); Dana EDITOR of Payments team; Pat ADMIN of Platform team; Platform set to "Needs EDITOR approval";
     Vic granted view. Each person signs in once. Sign the recorded page in as Dana, open `?canvas=demo-links`, Fit
     canvas, zoom to Close on the two boards' facing edges. `showCursor(page)`.
  2. Dana drags from "Refund API" to "Idempotency keys"; the picker shows "Waits for an EDITOR of Platform"; she picks
     Needs: `caption('Link a card to another team\'s board: their setting decides')`. The edge is dashed:
     `caption('Waiting links are dashed until Platform answers')`.
  3. Sign the recorded page in as Pat, focus Platform, open Requests: `caption('Platform sees the request on its own
     board')`; Approve: the edge turns solid: `caption('Approved, logged and live on both boards')`.
  4. Pat selects "Refund API": cards outside its chain dim on both boards: `caption('Chains follow links across boards')`.
  5. From the second page Dana deletes "Idempotency keys" over REST; the recorded page shows the broken-link mark on
     "Refund API": `caption('A deleted card leaves the link visibly dangling')`; the second page restores it
     (`card.restore` with the deletion's inverse) and the edge returns: `caption('Undo brings the link back')`.
  6. Close the page and `await page.video()?.saveAs('demo-output/links.webm')`.
- [x] **Step 2: Record.** Run: `E2E_PORT_OFFSET=340 bun run demo links`. Expected: `demo-output/links.mp4` exists;
  `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 demo-output/links.mp4`
  prints `h264,1440,1080,yuv420p`. Watch it once: every caption readable, the dashed and solid edges distinguishable, the
  approval arrives without a reload.
- [x] **Step 3: Check it stays out of the suite.** Run: `E2E_PORT_OFFSET=340 bunx playwright test --list | grep -c '\.demo\.ts'`.
  Expected: `0` (grep then exits 1, which is the pass).
- [x] **Step 4: Commit**
  ```bash
  git add e2e/demo/links.demo.ts
  git commit -m "🔧 chore(demo): recorded walkthrough of cross-board links" -m "Reviewers and stakeholders see cross-board links in two minutes without setting up a canvas: a team linking to another team's board, the link waiting dashed, the other team approving it from its own request list, the chain following it across boards, and a deleted card leaving the link dangling until undo. It runs against the login server through Playwright and never with the e2e suite."
  ```

### Task 11: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Status: a paragraph "PR 8 built: cross-board links": `CanvasLink` in the canvas doc with
  `link.add/decide/remove`, the rule (EDITOR of both → active, else the other board's `incomingLinks`: open / EDITOR
  approval / ADMIN approval), who decides, dangling ends, chains across boards, `LINK_TYPES`, MCP `list_links`,
  `add_link`, `decide_link`, `remove_link`, `e2e/links.spec.ts` on the access project, the `perfl` perf describe,
  `bun run demo links`; every line wrapped at 120 characters), `README.md` (links for users: drawing one, the setting,
  the request list; what agents may do), `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (tick PR 8's
  first three items; the fourth stays open for blocked chains after S1, with a "Built as" line under PR 8 like PR 6's and
  PR 7's, and no demo link), `docs/superpowers/specs/2026-11-05-canvas-of-boards-design.md` (the `CanvasLink` sketch points
  to the cross-board relations design; the non-goal "cross-board relations (only the empty `links` slot)" says built in
  PR 8), `docs/superpowers/specs/2026-11-07-roles-design.md` (`approveLink` used by PR 8),
  `docs/superpowers/specs/2026-11-08-board-types-design.md` (M3: `BoardStore.boardTypes` is a getter; `crossBoard` asked
  for `link.add`), `docs/superpowers/specs/2026-11-08-cross-board-relations-design.md` ("As built in PR 8" for every call
  or rule that changed while building, and known limits), `docs/superpowers/specs/2026-10-28-smartcards-design.md` §5
  (stage 5: "PR 8 built: cross-board links")

- [x] **Step 1: Update the docs** as listed. Where building changed a call of this plan or the design, update both in
  this commit and say so in the body. No demo link: nothing here publishes the video, and `demo-output/` is git-ignored.
- [x] **Step 2: Run the full gate.**
  Run: `bun run lint && bun run typecheck && TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run build && E2E_PORT_OFFSET=340 bun run e2e`.
  Expected: all PASS, the Postgres contracts and the performance specs included.
- [x] **Step 3: Check the production client** with the React tracks on, as CLAUDE.md asks for rendering changes:
  serve `bun run build` from the API and run
  `E2E_PORT_OFFSET=340 E2E_BASE_URL=http://localhost:4361 E2E_REACT_TRACKS=on bunx playwright test e2e/performance.spec.ts e2e/performance-canvas.spec.ts e2e/performance-crowd.spec.ts --project=chromium`.
  Expected: PASS within the 50 ms p95 budget, the links describe included. A failure is fixed at its cause in a
  `⚡ perf(client)` commit, never a raised number.
- [x] **Step 4: Commit**
  ```bash
  git add CLAUDE.md README.md docs
  git commit -m "📝 docs: cross-board links (PR 8)" -m "Records what PR 8 built: typed links between cards on two boards of a canvas, active at once inside a team and otherwise following the other board's incoming-links setting, decided by that board's EDITORs or ADMINs, logged in the canvas log and live on both boards, culled like other edges, followed by chain highlighting, and shown dangling when an end is gone. Blocked chains across boards stay open on the roadmap until side stack S lands."
  ```

---

## Self-review

- **Spec coverage:** the model, `linkErrors`, `link.*` with resolved, inverses, the restore rule and replay, the
  outcome rule, the resolver and `canvasChain` (Task 1); the needs (Task 2); the store context, the guard, REST, storage
  and `migrate-storage` (Task 3); MCP (Task 4); derivation (Task 5); drawing, Far, dangling marks and chains (Task 6);
  asking, removing, deciding, the card's links, the request list and the setting (Task 7); the e2e (Task 8); the budget
  (Task 9); the demo (Task 10); docs, gate and the production budget (Task 11).
- **Roadmap PR 8 items:** `link.*` with `CardRef` ends, a canvas-level type set and three states (Task 1); the
  incoming-links setting and #17's rule (Tasks 1, 3, 7); edges culled, pending dashed, the request list, MCP (Tasks 4–7,
  9); chain highlighting across boards and dangling ends with e2e (Tasks 1, 6, 8); blocked chains left open until S1
  (Task 11, design call 23).
- **Acceptance criteria:** each of #17's three maps to named tests (the table above).
- **Review Focus:** each of PR8-RF1..5 has a named test in its owning task; the roadmap's 3 and 4 are PR8-RF2 and RF3.
- **Type consistency:** `CardRef`, `LinkState`, `IncomingLinks`, `CanvasLink`, `LINK_TYPES`, `LINK_ID`, `MAX_LINKS`,
  `INCOMING_LINKS`, `incomingLinksOf`, `linkErrors`, `linkOutcome`, `consentingEnd`, `applyLinkCommand`, `LinkEnd`,
  `linkEnd`, `resolveLink`, `canvasChain`, `linkNeed`, `linkBoard`, `mayWrite`, `boardTypes`, `removedLinks`,
  `CanvasStore.link`, `loginCanvasWrite`, `linkEdgeId`, `parseLinkEdgeId`, `LinkEdgeData`, `LinkFlowEdge`, `LinkLook`,
  `linkEdges`, `farLinks`, `danglingCards`, `linkRequests`, `outcomeText`, `stateText`, `LinkEdge`, `ChainContext`,
  `LinkRequests`, `addLink`, `decideLink`, `linksOf`, `setIncoming`, `dragLink` are named the same wherever used.
- **Values match the spec:** 500 links per canvas, ids `^[A-Za-z0-9_-]{1,128}$`, the three link types with the board
  defaults' ids, absent setting = `editor`, pending dashed `6 4` at opacity 0.5, the refusal phrases of the design, 300
  links on `perfl`.
- **Proportion:** interfaces, rules and assertions only; no function bodies.
