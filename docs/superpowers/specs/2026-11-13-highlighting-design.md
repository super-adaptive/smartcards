# Highlighting chains: design (user-review phase 7)

Date: 2026-11-13 · Parent: `2026-11-10-user-review-design.md`, section 2.6 · Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md`, Phase 7 · Delivers side stack S1's open item from PR 8
(blocked chains across boards).

## 1. Intent

A facilitator walks 15–20 stakeholders through open items. When they select a card, the room should see at once its
whole chain (what it depends on, what depends on it), **where the chain is held up** and **what that hold-up costs**, even
when the cause sits on another board or is shown there as a clone.

Primarily for the facilitator tracing one item in the meeting (owner). An always-on "every block on the canvas" view for
management is not this phase; the Far blocking lines of phase 6b already serve that at the roll-up levels.

### Goals
- Selecting a card highlights its chain across boards, through relations, active cross-board links **and clones**.
- In that chain, root blocks get a strong red ring and impacted cards a soft red tint, at Close, Mid and on Far card
  shapes.
- A chain chip says `Chain: n cards on m boards · k root blocks` and jumps to the roots.

### Non-goals
- A canvas-wide blocked view or "impacted by a block" filter (S1's filter; later, on the same rule).
- Selecting cards at Far (Far has no card DOM; it shows a selection made closer in).
- Board and area roll-up tiles (Far roll-up levels) show nothing of the selection.
- S1's click / ⇧-click / ⇧⌘-click chain modes (up / down / full) and configurable `dependency`/`blocking` flags on
  relation types and statuses: the rule below is fixed to `blocks`, `needs` and the `blocked` status.
- Anything stored or sent: everything is derived in the browser.

### Anti-goals (a failure even if it works)
- The performance budget slips: nothing may cost anything while no card is selected, and the existing perf specs stay
  green first time.
- The ring/tint disagrees with the Far blocking lines or the tiles' blocked counts about which card waits on which.
- Meeting gestures change or need a dialog (⌥-click, ⌃-click, N, ⌘Z keep working on a highlighted chain).
- Something on a card's front shows on its back (the ring and tint are the card's outline/background, both faces, like
  selection; `e2e/card-faces.spec.ts` gets the variant).

## 2. Behaviour

### 2.1 The chain
- Root of the selection: as today, exactly one selected card on the focused board (not during a check-in walk, not a
  hidden card). Selecting a clone selects its source card's chain.
- **A clone is its source card.** Relations and links never touch a clone (linked-clones design, call 12; `cardOf` refuses
  a clone id), so the walk runs over cards only. Clones are added at the end: every clone of a chain card is marked with
  its card's mark, and its host board counts toward `m`. (Builder check: a path "through" a clone does not exist.)
- The chain is the node plus everything transitively upstream and downstream (two directed walks, as `canvasChain` does
  today; siblings are not in it). All relation types and all three link types count. Pending and rejected links don't.
  Ends on cycles.
- Marked on screen: every place a chain node is shown, i.e. the card on its owner board and every clone of it on every
  host board.
- One board or many, the same function computes it (today's single-board `relationChain` focus path moves onto it), so a
  board without cross-board links can't behave differently.

### 2.2 Roots and impact
Dependency direction comes from `waitingOn` (`src/shared/rollup.ts`): `blocks` from → to means `to` waits on `from`;
`needs` from → to means `from` waits on `to`. Relations use their `typeId` (a renamed `blocks` keeps the id and its
meaning; custom types never block). A card is **open** when its status is not closed (`isClosedStatus`).

- A **blocking edge** is an active link or relation of type `blocks`/`needs` whose blocker and waiting card are both open
  (the same rule as `blockingLinks`, so the Far lines and this agree).
- **Holds up**: an open card in the chain with status id `blocked` (only that id, not every `attention` status), or the
  blocker end of a blocking edge whose waiting end is in the chain.
- **Impacted**: every open card reachable from a holding-up card by following blocking edges from blocker to waiting,
  transitively. A closed card stops the walk (it no longer waits).
- **Root block**: a holding-up card that is not impacted. If X blocks Y and Y blocks Z: X root, Y and Z impacted. A
  `blocked` card with nothing open blocking it is a root.
- **Cycle** (owner call; per cycle is the builder-check call): each cycle of blocking edges with no root upstream of it
  gets its own roots, every open blocking card of that cycle, even when the chain has another root elsewhere (a
  strongly-connected-components pass over the chain's blocking edges). A cycle card can be root and impacted; root wins
  on screen.
- **Other blockers join the chain (owner).** After the walk, every card that holds up a chain card over a blocking edge is
  added, transitively upstream over blocking edges only (relates-to and other types are not followed here). Example: R
  blocks W and B blocks W; selecting R adds B, which is a root, and the chip says `2 root blocks`. Added cards count in
  `n` and `m` and are lit like the rest of the chain.
- Roots and impact are computed only inside this extended chain; a card outside it is never marked.
- The selected card itself can be root, impacted or neither, and shows it on top of its selection outline.

### 2.3 What it looks like
- **Root block:** strong red ring (outline outside the card, thicker than selection, status red `#d64545`).
- **Impacted:** soft red tint over the card's background (enough to read at Mid; text contrast unchanged).
- **Rest of the chain:** as today's chain focus (full strength); everything else on a board the chain reaches dims as
  today. A board the chain doesn't reach stays as it is (today's behaviour; dimming every loaded board would re-render
  thousands of nodes per click on the three-board perf canvas; builder-check call).
- **Far card shapes** (`FarLayer`): two marks beside `dimmed`: a red stroke for roots, a red fill blend for impacted;
  non-chain shapes faint. Holds while the selection carries over from Mid when zooming out.
- A clone shows its source's mark.

```
 ┌──────────┐         ┌──────────┐        ┌──────────┐
 ┃ API keys ┃ blocks  │ Billing  │ needs← │ Invoices │      ┃ ┃ = red ring (root)
 ┃ Blocked  ┃ ──────▶ │ (tinted) │ ─────  │ (tinted) │      tinted = impacted
 └━━━━━━━━━━┘         └──────────┘        └──────────┘
```

### 2.4 The chain chip
- Shown whenever a chain is active and has more than one node. Fixed on screen (top centre of the canvas pane, below the
  toolbar, clear of the board decorator), not attached to the card, so it stays while the view jumps.
- Text: `Chain: n cards on m boards · k root blocks`. n counts nodes (a card and its clones once); m counts boards the chain
  is shown on (host boards with a clone count); `1 board`, `1 card`, `1 root block` in the singular; the root part is left
  out when k = 0.
- Clicking it jumps to a root (the same animation and target as a card jump, `cardJump.ts`), a second click to the next,
  cycling in a stable order (board order on the canvas, then card position). With k = 0 the chip is not a button.
- Jumping keeps the selection (the chain stays lit). A root on a board past the 64-subscription cap shows as its board
  allows (it may be "Not live"); the chip still counts what the client has.
- Esc or clicking empty canvas clears the selection and the chip, as selection does today.

### 2.5 Interactions kept
⌥-click, ⌃-click, N, ⌘Z and drag on a highlighted chain behave as today. A change that alters the chain (status to Done,
link removed) recomputes it live. During a check-in walk there is no chain focus (as today).

## 3. Approaches

- **A. One shared function returns the chain with roots and impact (chosen).** `canvasChain` grows into a function
  returning `{ cards, roots, impacted }` (per board, card or clone ids), follows clones, uses `waitingOn`. Runs only while
  a card is selected, over the chain only. Chosen because it does no work without a selection, keeps one rule for one and
  many boards, and reuses the rule the Far lines already use.
- **B. Canvas-wide block state, cut to the chain.** S1's `blockedImpact`. Would serve an always-on management view, but
  costs a whole-canvas pass on every change with nothing selected, for a view that is secondary. Rejected for now; it can
  be built later on the same `waitingOn` rule.
- **C. Server-computed.** Rejected: chains are a browser derivation and nothing needs storing.

## 4. Constraints
- 1,000-card budget (p95 < 50 ms) holds in every existing perf spec, first attempt, no retries. Add a measurement of
  selection with a chain spanning boards in `e2e/performance-canvas.spec.ts` (or the links `perfl` describe).
- `useCanvasChain`'s memo rules stay: recomputed only when the root, links, relations, clones or card statuses change by
  value (statuses decide which edges block, so a status change off the chain can pull a blocker in); sets keep identity while equal, so unchanged cards don't re-render.
- Nothing on a card's front shows on its back: card-faces variant for ring and tint.
- English UI, no dialog.

## 5. Delivery
One branch and worktree (`worktree-feat-highlighting`), landed with the project `ship-it` skill. Tests: Vitest for the
shared function (clones, both link directions, `needs` vs `blocks`, closed cards stopping impact, cycles, a renamed
`blocks`, dangling links), `e2e/highlighting.spec.ts` on the access project (chain across two boards over a link, with a
clone of a chain card lit on a third board, ring/tint/dim at Close, Mid and Far, chip text and jump cycling), the card-faces variant, the perf measurement, and
`bun run demo highlighting`. Update the parent design's 2.6 with an "As built in UR7", the user-review roadmap Phase 7
and "After the last phase", the canvas-of-boards roadmap's S1/PR 8 open item, and `CLAUDE.md` Status.

## 6. Left to the builder
- Exact ring width, tint alpha and Far stroke widths (readable at Mid and Far; check both themes if any).
- Where `canvasChain` lives (stays in `links.ts` or a new `src/shared/chain.ts`) and the result's exact shape.
- How the Far layer receives the marks (extend `FarBoard` beside `dimmedCardIds`).
- The chip's component and test ids; the stable root order's exact tiebreak.
- How the selection survives zooming out to Far, if it doesn't already.

## As built (UR7)

Where building decided something this design leaves open or says differently. Nothing is stored; no command, storage or
migration changed.

- **One chain path.** `chainMarks(boards, links, root)` in `src/shared/chain.ts` replaces `canvasChain` (removed from
  `links.ts`). It returns `ChainMarks`: `cards` (chain cards per board), `roots`, `impacted`, `cardCount` and `rootRefs`.
  One board and many boards go through the same hook, `useCanvasChain` (`src/client/canvas/useCanvasChain.ts`), and
  `ChainContext` carries `ChainMarks | null` to every board; the per-board `relationChain` fallback in `useCardNodes` is
  gone. A clone resolves to its source card as the root, and clones of chain cards are marked under their host boards.
  Open blockers of chain cards are pulled in (a worklist, so a blocker's own blockers join too). Roots are the holders
  (status id `blocked`, or the blocking end of an active `blocks`/`needs` edge) that nothing upstream blocks; every open
  card of a cycle that nothing from outside blocks is a root, per cycle (iterative Tarjan, so a long chain cannot overflow
  the stack). Impacted is everything reachable from a holder over blocking edges whose ends are both open.
- **A lone selected card** still dims the rest of its board, as today (the hook returns marks for a one-card chain), but
  the chip hides below two cards. A pending link leaving the lone card draws faint.
- **The chain follows the focused board's selection only** (a click focuses the board). An unfocused board's own
  selection draws no chain.
- **Marks on nodes.** `nodeLook` gives the classes `chain-root` and `chain-impacted`, with the precedence focus > hidden >
  dimmed > root > impacted (a dimmed card gets no mark). Root: a 4 px `#d64545` outline at 3 px offset (the selector needs
  `.selectable` to beat React Flow's `outline: none` on a focused node); impacted: an `::after` overlay of
  `rgba(214,69,69,0.22)` with `pointer-events: none`. Both sit on the node box, so both faces carry them
  (`e2e/card-faces.spec.ts`, "a chain mark on a flipped card").
- **Far.** `FarBoard` gained `rootCardIds` and `impactedCardIds`; `drawTiles` (`FarLayer.tsx`) draws a 12-unit `#d64545`
  ring outside the tile and an `rgba(214,69,69,0.45)` tint. A dimmed tile gets neither; root wins over impacted.
- **Chip.** `src/client/canvas/ChainChip.tsx` (`data-testid="chain-chip"`), a Panel at the top centre, 36 px under the
  toolbar's measured bottom so it clears the board decorator. It reads `Chain: n cards on m boards · k root blocks`
  (text only when k is 0; hidden when there is no chain or one card). Clicking cycles the roots, sorted by the board's
  placement on the canvas (frame top, then left; unframed boards last), then card index; the cycle resets when the root
  set changes. The jump (`CardJumpContext` with `keepSelection`) moves the view but keeps the selection and the focused
  board, so the chain stays lit; the board decorator therefore stays on the selection's board after a jump.

**Known limits.**
- The Far tint reads orange on amber tiles, and the Far ring is thin: a fixed 12 units, not scaled with the zoom.
- Option-click (⌥-click) selects the card it marks Done, so the chain shown moves to that card.
- Roll-up tiles (board and area tiles) show nothing of a selection.
- There is no canvas-wide blocked view: S1's modes, flags and the "impacted by a block" filter are still open.

**Tests.** `src/shared/chain.test.ts`, `src/client/canvas/useCanvasChain.test.ts`, `ChainChip.test.tsx`,
`src/client/canvas/FarLayer.test.ts`, `boardLook.test.ts`; `e2e/highlighting.spec.ts` (access project; its world is
`e2e/highlighting-world.ts`), the card-faces variant, and the `perfl` drag-pan budget held with a selected chain card in
`e2e/performance-canvas.spec.ts`. `bun run demo highlighting` records the walkthrough.
