# Highlighting Chains Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Selecting a card lights its chain across boards and clones, rings root blocks red, tints impacted cards and
shows a chain chip that jumps to the roots.

**Architecture:** One shared pure function, `chainMarks` (`src/shared/chain.ts`), returns the chain with its roots and
impacted cards per board, following relations, active links, blockers of chain cards and clones. `useCanvasChain` calls
it for every selection (one board or many) and publishes it through `ChainContext`; `useCardNodes` reads cards/roots/
impacted from it, `CanvasView`'s `nodeLook` turns them into card classes, `FarLayer` draws two more tile marks, and a
`ChainChip` counts and jumps.

**Tech Stack:** TypeScript, React, React Flow (`@xyflow/react`), Vitest, Playwright, bun.

**Spec:** `docs/superpowers/specs/2026-11-13-highlighting-design.md` (parent: `2026-11-10-user-review-design.md` 2.6).

## Global Constraints

- Blocking rule is `waitingOn` (`src/shared/rollup.ts`): `blocks` from → to: `to` waits on `from`; `needs` from → to:
  `from` waits on `to`; by `typeId` only (a renamed `blocks` blocks, custom types never do). A blocking edge needs both
  ends open (`!isClosedStatus`) and, for links, `state === 'active'`.
- "Blocked" status is the status id `blocked` only.
- Nothing is stored or sent; no server change.
- Performance specs pass on the first attempt (no retries); a failing budget is fixed at its cause.
- Nothing on a card's front shows on its back: `e2e/card-faces.spec.ts` gets a ring/tint variant.
- UI text in English. Chip copy exactly: `Chain: {n} card(s) on {m} board(s) · {k} root block(s)`, singular for 1
  (`1 card`, `1 board`, `1 root block`), the `· …` part left out when k = 0.
- Colours: root ring and Far root stroke `#d64545` (the Blocked status red); impacted tint is that red at low alpha.
- E2E in a worktree: `E2E_PORT_OFFSET=100`; run `E2E_PORT_OFFSET=100 bunx playwright test --project setup` once first.
  Never stop the user's dev server on 4020/5173. Never commit bun's `bun.lock` specifier rewrite.
- Commits: `emoji type(scope): …` with a why-body, ending with
  `Claude-Session: <session url>`; no Co-Authored-By.

## Review Focus

1. **Selecting a clone** must light the same chain as selecting its source card (root resolves through `Clone.of`), with
   the host's clone marked, not a one-card "chain" of the clone. → Task 1 test `a clone root is its source card`.
2. **A link end naming a deleted card or board** (dangling) must not throw or add a phantom board to `m`. → Task 1 test
   `dangling links are ignored`.
3. **A status change off the chain** (B turns Done) must update roots/impact live while R stays selected. → Task 2 test
   `recomputes when a card status changes` and Task 6 e2e step.
4. **Filter-dimmed or hidden chain cards**: a filter's dim/hide wins over ring/tint (a hidden card draws nothing; a
   filtered card stays faint). → Task 3 test `filter dim wins over chain marks`.
5. **Selection kept while zooming to Far**: the Far marks show the selection made at Mid. → Task 6 e2e step.

---

### Task 1: `chainMarks` in shared

**Files:**
- Create: `src/shared/chain.ts`, `src/shared/chain.test.ts`
- Modify: `src/shared/rollup.ts` (export `waitingOn`), `src/shared/links.ts` (`canvasChain` delegates or is removed;
  keep its callers compiling)

**Interfaces:**
- Consumes: `waitingOn` (rollup.ts), `isClosedStatus` (derive.ts), `adjacency`-style per-board relation index already
  used by `canvasChain`, `clonesOf` (clones.ts), `CardRef`, `CanvasLink`.
- Produces:
```ts
export interface ChainMarks {
  /** Per board id: card ids on the owner board and clone ids on host boards that are in the chain. */
  cards: Map<Id, Set<Id>>;
  roots: Map<Id, Set<Id>>;     // same id space as `cards`, a subset of it
  impacted: Map<Id, Set<Id>>;  // same id space; a card in both is drawn as root
  /** Chain nodes, a card and its clones counted once. */
  cardCount: number;
  /** Root cards on their owner boards, in `boards` iteration order, then index in `board.cards`. */
  rootRefs: CardRef[];
}
export function chainMarks(boards: ReadonlyMap<Id, Board>, links: readonly CanvasLink[], root: CardRef): ChainMarks
```
  The board count for the chip is `cards.size`.

- [x] **Step 1: Write the failing tests** in `src/shared/chain.test.ts`, building boards with the existing test helpers
  (see `links.test.ts`/`derive.test.ts`). Each asserts sets as sorted arrays:
  - `one board, relates-to only: cards equal relationChain, no roots, no impact`
  - `blocks X→Y→Z: roots {X}, impacted {Y,Z}`
  - `needs Y→X: X is root, Y impacted`
  - `a blocked-status card with nothing open upstream is a root`
  - `a closed card stops impact: X blocks Y(done) blocks Z → roots {}, impacted {}`
  - `cross-board active blocks link: root on A, impacted on B; cards has both boards`
  - `pending and rejected links are not followed`
  - `other blockers join: R→W and B→W (blocks), root R → cards ⊇ {R,W,B}, roots {R,B}`
  - `blockers are pulled transitively: C→B→W, B and C off R's line → roots ⊇ {C}, impacted ⊇ {B,W}`
  - `relates-to off the chain is not pulled in by the blocker pass`
  - `clones are marked: W cloned on H as k1 → cards.get(H) has k1, impacted.get(H) has k1, cardCount counts W once`
  - `a clone root is its source card` (root `{H, k1}` gives the same marks as root W)
  - `two-card cycle X⇄Y (blocks both ways), both open → roots {X,Y}`
  - `a cycle gets its own roots beside another root` (root R→W plus cycle P⇄Q reached from W by relates-to → roots ⊇ {R,P,Q})
  - `a renamed blocks type still blocks; a custom type id never does`
  - `dangling links are ignored` (link to a missing card and to a missing board: no throw, `cards` has no missing board)
  - `rootRefs order: boards map order, then card index`

- [x] **Step 2: Run** `bunx vitest run src/shared/chain.test.ts` — expected FAIL (module missing).

- [x] **Step 3: Implement `chainMarks`.** Resolve the root through `Clone.of` when `root.cardId` is a clone on its board.
  Then:
  1. Walk: today's `canvasChain` two directed walks (relations per board + active links), over card refs only.
  2. Pull blockers: repeat until no change — for each chain card, add every open blocker of a blocking edge (relation or
     active link) whose waiting end is that chain card.
  3. Blocking graph G over the extended chain: edges blocker → waiting. Holders = cards with status id `blocked` (open)
     ∪ every blocker in G. Impacted = cards reachable from a holder by ≥ 1 G-edge (open only; closed cards have no
     G-edges by the both-open rule).
  4. Roots = holders not impacted ∪ every node of each strongly connected component of G (size > 1, or a self-loop)
     that has no incoming G-edge from outside the component (Tarjan over G; G is chain-sized).
  5. Clones: for every board's `clonesOf`, a clone whose `of` is a chain card is added to `cards` (and to `roots`/
     `impacted` when its card is) under the host board id.
  Ignore link ends whose board or card is missing. Point `canvasChain`'s callers (`useCanvasChain`, tests) at
  `chainMarks(...).cards` or delete `canvasChain` if nothing else uses it.

- [x] **Step 4: Run** `bunx vitest run src/shared` — expected PASS (including existing `links.test.ts`).

- [x] **Step 5: Commit** `✨ feat(chain): chainMarks with roots, impact, blockers and clones`.

### Task 2: One chain for one board or many

**Files:**
- Modify: `src/client/canvas/useCanvasChain.ts`, `src/client/canvas/useCanvasChain.test.ts`,
  `src/client/canvas/boardContexts.ts` (`ChainContext` type), `src/client/canvas/useCardNodes.ts` (lines ~196–245),
  `src/client/canvas/scopes.ts` (`NodeDecor`), `src/client/canvas/CanvasView.tsx` (~line 1007, the provider ~2011),
  `src/client/canvas/links.ts` (`inChain` reads `.cards`)

**Interfaces:**
- Consumes: `chainMarks`, `ChainMarks` (Task 1).
- Produces: `useCanvasChain(boards, links, root): ChainMarks | null` (null with no root or a chain of one node);
  `ChainContext: Context<ChainMarks | null>`; `NodeDecor` gains `roots?: ReadonlySet<Id>` and
  `impacted?: ReadonlySet<Id>`.

- [x] **Step 1: Update tests** in `useCanvasChain.test.ts`:
  - `computes for a board without links` (was null before; now a relation chain on one board returns marks)
  - `keeps set identity while the marks are equal` (rerender with a new but equal board → same `cards.get(id)` objects)
  - `recomputes when a card status changes` (B turns Done → B leaves `roots`)
  - `null for no root and for a lone card`
- [x] **Step 2: Run** `bunx vitest run src/client/canvas/useCanvasChain.test.ts` — expected FAIL.
- [x] **Step 3: Implement.** `useCanvasChain` recomputes when the root key, `links` or any board object changes
  (boards are replaced per command) and keeps identity per board set in all three maps (generalise `keepEqual`; return
  the previous `ChainMarks` object when everything is equal). Remove the "no active link → null" shortcut. In
  `useCardNodes`, `chain = useContext(ChainContext)?.cards.get(board.id) ?? null` (drop the `relationChain` fallback) and
  put `roots`/`impacted` for this board into `decor`. A board the chain doesn't reach gets no chain (stays undimmed).
- [x] **Step 4: Run** `bunx vitest run src/client` — expected PASS (fix tests that assumed the old null-without-links).
- [x] **Step 5: Commit** `♻️ refactor(chain): one chain path for one board and many`.

### Task 3: Ring and tint at Close and Mid

**Files:**
- Modify: `src/client/canvas/CanvasView.tsx` (`Look`, `nodeLook`, the node decoration ~line 784–833), the card CSS file
  that holds `.react-flow__node-card.dimmed` (find with `grep -rn "node-card.dimmed\|\.dimmed" src/client`), the
  `nodeLook` unit test (or add `src/client/canvas/nodeLook.test.ts` if none exists)
- Modify: `e2e/card-faces.spec.ts` (variant)

**Interfaces:**
- Consumes: `NodeDecor.roots`, `NodeDecor.impacted` (Task 2).
- Produces: card node classes `chain-root` and `chain-impacted` (root wins); e2e selectors rely on them.

- [x] **Step 1: Write failing tests**: `nodeLook` returns `'chain-root'` for a card in `decor.roots`, `'chain-impacted'`
  for one only in `decor.impacted`, `'chain-root'` for one in both; and `filter dim wins over chain marks` (a card in
  `decor.dimmed` and `decor.roots` → `'dimmed'`; in `decor.hidden` → `'hidden'`). Check-in `focus` keeps precedence.
- [x] **Step 2: Run** the test — FAIL.
- [x] **Step 3: Implement** the two looks as `className: 'chain-root'` / `'chain-impacted'` (cached like the others) and
  the CSS: root = outline `#d64545` outside the card, thicker than the selection outline, on the node box so both faces
  carry it; impacted = a `#d64545` tint over the card background at low alpha (readable at Mid, text contrast kept).
- [x] **Step 4: Card-faces variant**: in `e2e/card-faces.spec.ts`, a flipped root card and a flipped impacted card show
  the ring/tint on the back and nothing of the front. Run
  `E2E_PORT_OFFSET=100 bunx playwright test e2e/card-faces.spec.ts` and `bunx vitest run src/client` — PASS.
- [x] **Step 5: Commit** `✨ feat(chain): root ring and impact tint on cards`.

### Task 4: Far marks

**Files:**
- Modify: `src/client/canvas/FarLayer.tsx` (`FarBoard`, `TileMarks`, `drawTiles`), `src/client/canvas/useCardNodes.ts`
  (~line 404, where `dimmedCardIds` is set), `src/client/canvas/FarLayer.test.ts`

**Interfaces:**
- Consumes: `decor.roots`, `decor.impacted` (Task 2).
- Produces: `FarBoard.rootCardIds?: ReadonlySet<Id>`, `FarBoard.impactedCardIds?: ReadonlySet<Id>`.

- [x] **Step 1: Write failing test** in `FarLayer.test.ts` (same canvas-stub style as its existing tests): a root tile
  gets a `#d64545` stroke around it, an impacted tile a `#d64545` fill blended over its colour, a dimmed tile with either
  mark is drawn at `FILTERED_ALPHA`, a hidden one not at all.
- [x] **Step 2: Run** `bunx vitest run src/client/canvas/FarLayer.test.ts` — FAIL.
- [x] **Step 3: Implement** in `drawTiles` after the tile fill: impacted → fill `rgba(214,69,69,α)`; root → stroke
  `#d64545` outside the tile (width readable at Far zoom; scale by `1/zoom` like other Far strokes if they do). Pass the
  sets from `useCardNodes` beside `dimmedCardIds`.
- [x] **Step 4: Run** `bunx vitest run src/client` — PASS.
- [x] **Step 5: Commit** `✨ feat(chain): root and impact marks on Far card shapes`.

### Task 5: Chain chip

**Files:**
- Create: `src/client/canvas/ChainChip.tsx`, `src/client/canvas/ChainChip.test.tsx`, CSS beside it (or in the canvas
  toolbar's CSS)
- Modify: `src/client/canvas/CanvasView.tsx` (render it in the pane, top centre below the toolbar's measured bottom,
  clear of the decorator; reuse how the decorator reads the toolbar bottom)

**Interfaces:**
- Consumes: `ChainMarks` from `useCanvasChain` (Task 2), `CardJumpContext`/`CardTarget` (`cardJump.ts`).
- Produces: `chainLabel(m: Pick<ChainMarks,'cardCount'|'cards'|'rootRefs'>): string`;
  `<ChainChip marks={ChainMarks} />` with `data-testid="chain-chip"`.

- [x] **Step 1: Write failing tests** in `ChainChip.test.tsx`:
  - `chainLabel` → `Chain: 7 cards on 3 boards · 1 root block`; `Chain: 2 cards on 1 board` (k = 0);
    `Chain: 3 cards on 2 boards · 2 root blocks`.
  - with k = 0 the chip is not a button; with k ≥ 1 it is a `button` and clicks call the jump with `rootRefs[0]`,
    `rootRefs[1]`, then `rootRefs[0]` again (cycling); a new `marks` with different roots restarts at 0.
  - not rendered when `marks` is null.
- [x] **Step 2: Run** `bunx vitest run src/client/canvas/ChainChip.test.tsx` — FAIL.
- [x] **Step 3: Implement**; the jump is the same as a clone chip's (`CardJumpContext` with the root's board and card);
  jumping must not clear the selection (if the jump selects the target or clicks the pane, keep the original selection —
  verify in Task 6).
- [x] **Step 4: Run** `bunx vitest run src/client` and `bun run typecheck` — PASS.
- [x] **Step 5: Commit** `✨ feat(chain): chain chip with jump to root blocks`.

### Task 6: E2E, performance and demo

**Files:**
- Create: `e2e/highlighting.spec.ts` (access project), `e2e/demo/highlighting.demo.ts`
- Modify: `e2e/performance-canvas.spec.ts` (`perfl` test "drag pan with a selected card whose chain crosses…")

**Interfaces:**
- Consumes: classes `chain-root`/`chain-impacted` (Task 3), `FarBoard` marks (Task 4), `data-testid="chain-chip"`
  (Task 5); world helpers like `e2e/clone-world.ts` and the REST setup used by `e2e/links.spec.ts`.

- [x] **Step 1: Write the spec** `e2e/highlighting.spec.ts`: a world over the API with boards A, B, H: on A, R `blocks`
  W and B0 `blocks` W; an active `blocks` link W(A) → X(B); W cloned on H. Tests:
  - `selecting R rings R and B0, tints W and X and W's clone on H, dims the rest of A and B` (classes on
    `.react-flow__node-card[data-id="<board>/<card>"]`; a card on A outside the chain has `dimmed`).
  - `the chip reads "Chain: 4 cards on 3 boards · 2 root blocks" and jumps to R, then B0, keeping the selection`.
  - `selecting the clone on H lights the same chain`.
  - `turning B0 Done (⌥-click) drops its ring live and the chip says 1 root block`.
  - `zooming out to Far keeps the marks` (count `#d64545` strokes as `performance-canvas.spec.ts` does with an init
    script, before and after selection).
  Run `E2E_PORT_OFFSET=100 bunx playwright test e2e/highlighting.spec.ts` — PASS (after Tasks 1–5).
- [x] **Step 2: Perf**: in the `perfl` chain test, after the click assert at least one `.chain-root` or
  `.chain-impacted` card in view (its links are `blocks`), then keep the existing drag-pan budget. Run
  `E2E_PORT_OFFSET=100 bunx playwright test --project performance` — every spec PASS first attempt.
- [x] **Step 3: Demo** `e2e/demo/highlighting.demo.ts` in the style of `links.demo.ts` (captions from `captions.ts`):
  select R, show ring/tint across boards, click the chip twice, select the clone, mark B0 Done. Record with
  `bun run demo highlighting`.
- [x] **Step 4: Commit** `✅ test(chain): highlighting e2e, perf check and demo`.

### Task 7: Docs and gate

**Files:**
- Modify: `docs/superpowers/specs/2026-11-13-highlighting-design.md` (add "As built"), `docs/superpowers/specs/2026-11-10-user-review-design.md`
  (2.6: "As built in UR7" pointer), `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (tick Phase 7),
  `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md` (PR 8's open item and S1: cross-board blocked chains
  delivered by UR7; S1's modes/flags/filter still open), `CLAUDE.md` (Status paragraph for UR7: `chainMarks`,
  ring/tint/Far marks, chip, spec, demo)

- [x] **Step 1: Write the docs** (as-built departures and known limits from Tasks 1–6).
- [x] **Step 2: Gate**: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`, then
  `E2E_PORT_OFFSET=100 bun run e2e` — all PASS (record the counts).
- [x] **Step 3: Commit** `📝 docs(chain): as built for highlighting (UR7)`.
