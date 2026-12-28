# Chain modes, blocking flags and the blocked filter: design (side stack S1)

Date: 2026-11-14 · Extends: `2026-11-13-highlighting-design.md` (UR7) · Tickets: #18, #19 · Roadmap:
`docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`, side stack S, PR S1 · Plan:
`docs/superpowers/plans/2026-11-14-chain-modes.md`.

## 1. Intent

UR7 lights the whole chain of a selected card and marks where it is held up. Three things are still open:

1. **Modes.** The facilitator wants to ask "what does this wait on?" or "what does this hold up?", not only "what is
   it linked to?".
2. **Flags.** UR7's rule is fixed to the `blocks` and `needs` relation types and the `blocked` status. A board with its
   own types ("depends on", "waits for") or its own blocked status ("On hold") can't take part.
3. **A view without a selection.** "Show me everything a block holds up on this board" as a filter.

### Goals
- Three chain modes: full (as today), upstream (what the card depends on), downstream (what depends on it). The chip
  names the mode.
- Relation types say which end depends on the other and whether the type blocks; statuses say whether they block. Board
  settings edit them. Without the fields a board reads exactly as in UR7.
- A board filter "Impacted by a block": the blocks and every card they hold up, worked out in one pass.

### Non-goals
- A canvas-wide toggle that marks every block on every board (see section 6).
- Configurable cross-board link types: links keep the fixed `LINK_TYPES` and their fixed meaning.
- An MCP tool to edit relation types or statuses: there is none today (`get_board` returns them, flags included).
- Roll-up tiles showing a selection or a mode (as in UR7).

### Anti-goals (from UR7; still a failure even if it works)
- The performance budget slips. Nothing costs anything while no card is selected and no board has the filter on.
- The ring and tint disagree with the Far blocking lines or the tiles' blocked counts about which card waits on which.
- Meeting gestures change or need a dialog: ⌥-click (Done), ⌃-click (status pop-up), N and ⌘Z stay as they are.
- Something on a card's front shows on its back.

## 2. Modes

### 2.1 Gestures
| Gesture on a card | Before S1 | With S1 |
|---|---|---|
| click | select, flip | select, flip, **full** chain |
| ⇧-click | as click | select, **upstream** chain (no flip) |
| ⇧⌘-click | as ⌘-click (opens the card) | select, **downstream** chain (no flip) |
| ⌘-click | opens the card | unchanged |
| ⌥-click, ⌃-click | Done, status pop-up | unchanged |

- ⇧-click does not collide with multi-select: the canvas sets `multiSelectionKeyCode={null}`, so no key adds to a
  selection. React Flow's ⇧-drag on the empty pane (box select) is untouched; it starts on the pane, not on a card.
- ⇧⌘-click is tested before ⌘-click, so ⌘-click still opens the card.
- ⇧ with ⌥ or ⌃ is the meeting gesture: ⌥ and ⌃ win over ⇧.

### 2.2 The mode lives with the selection
The mode is kept next to the card it was chosen for. While that card is the chain root, the mode holds; once another
card becomes the root (by any click, ⌥-click included, or the keyboard), the mode falls back to full. A plain click on
the selected card sets full again. ⌥-click and ⌃-click on the selected card keep its mode.

### 2.3 What each mode walks
- **Full:** UR7's walk, unchanged: everything transitively upstream and downstream along the drawn direction of
  relations and active links (`from` is upstream), then every open blocker of an open chain card, transitively.
- **Upstream:** the cards the root depends on, transitively. A relation or link with a dependency direction is followed
  from the depending end to the other end. A type without a direction is followed along its drawn direction (`to` to
  `from`), as the full walk does.
- **Downstream:** the reverse: from the depended-on end to the depending end, and `from` to `to` for a type without a
  direction.
- Up and down do not show other blockers. Upstream already reaches every blocker, since a blocking type always has
  a direction. Downstream answers "what does this hold up", and a second blocker of a downstream card is not part of
  that answer.
- Roots and impact use UR7's rule (2.2 of the highlighting design) over the walked chain plus the open blockers that
  UR7 pulls in. In up and down those pulled-in blockers decide the marks but are not shown or counted: a card that is
  held up from upstream stays impacted in the downstream view, never a root.
- Full is not always upstream plus downstream: full follows drawn directions, the modes follow dependency. For
  `needs` the two disagree (`A needs B` is drawn A→B, but A depends on B). This is on purpose: full stays UR7.

### 2.4 Chip
`Chain: n cards on m boards · k root blocks` in full (UR7's text), `Upstream: …` and `Downstream: …` in the modes,
the rest unchanged.

## 3. Flags

### 3.1 Fields
- `RelationTypeDef.dependency?: 'from-depends' | 'to-depends' | 'none'`: which end depends on the other.
- `RelationTypeDef.blocking?: boolean`: an open card at the depended-on end holds up the open card at the depending end.
- `StatusDef.blocking?: boolean`: an open card in this status holds up on its own.

### 3.2 Defaults (absent field)
Read only through helpers in `src/shared/blocking.ts` (`relationDependency`, `relationBlocks`, `statusBlocks`):

| Id | dependency | blocking |
|---|---|---|
| relation type `blocks` | `to-depends` | true |
| relation type `needs` | `from-depends` | true |
| any other relation type | `none` | false |
| status `blocked` | | true |
| any other status | | false |

That is exactly UR7. Nothing is written to stored boards; no migration.

### 3.3 Validation (on every write, `validateBoard`)
- `dependency`, when present, is one of the three values; `blocking`, when present, is true or false.
- A relation type that blocks needs a direction: `relation type <id>: a blocking type needs a dependency direction`.
- Status `blocking`, when present, is true or false. A closed status that blocks is allowed and has no effect (closed
  cards never hold up). No rule is added that a stored board could break.

### 3.4 Who reads the flags
- `chainMarks` (holders, blocking edges, mode walks).
- The board figures behind the tiles' blocked count (`boardFigures` in `rollup.ts`), so tiles and marks agree.
- The new filter.
- Cross-board links do **not**: a link belongs to the canvas, joins two boards whose settings may differ, and its type
  is one of the fixed `LINK_TYPES`. Its meaning follows the fixed defaults above (`blocks` and `needs` block). The Far
  blocking lines already work that way, so they keep agreeing with the marks.

### 3.5 Settings
- Relation types tab: two more columns, "Depends" (a select: "Target depends", "Source depends", "No direction") and
  "Blocks" (a checkbox, off and disabled while there is no direction).
- Statuses tab: a "Blocks" checkbox per status.
- A changed row stores both fields explicitly; an untouched row stays as stored.

## 4. The filter "Impacted by a block"

- `FilterState.blockedOnly?: boolean` (optional, so stored views and filters without it stay valid; `normalizeFilter`
  writes it only when true).
- A card passes when it holds up or is impacted, by the same rule as `chainMarks` with every holder as a root:
  `blockImpact(boards, links)` in `src/shared/chain.ts`, one pass over all cards and blocking edges of the loaded
  boards, then one walk from every holder.
- In the board's Filters, group "Blocks", a switch chip "Impacted by a block". Hide and Dim apply as for any filter;
  it counts as one filter.
- Cost: worked out only while at least one board has the filter on, once per change of a board or the links, shared by
  every board (a small store with `useSyncExternalStore`, so a board without the filter never re-renders for it).

## 5. Approaches
- **A. One blocking graph helper, three readers (chosen).** The flags are read in one module; `chainMarks`,
  `blockImpact` and `boardFigures` ask it. One rule everywhere.
- **B. Store the flags on every board at open (a migration).** Rejected: the brief says stored boards read as today
  with no writes, and a default read by a helper does that.
- **C. Link blocking from the source board's flags.** Rejected: a link's two boards can disagree, and the Far lines
  would have to read board settings to draw.

## 6. Decisions taken without the owner
These would normally be asked; each is easy to change.

1. **Gestures:** click = full, ⇧-click = upstream, ⇧⌘-click = downstream, as the ticket proposed. ⇧ and ⇧⌘ select
   without flipping the card (a plain click still flips).
2. **The mode lives with the selected card** and falls back to full when another card becomes the root, ⌥-click on
   another card included.
3. **Up and down follow the dependency direction**; types without one follow the drawn direction. Full stays UR7's
   drawn walk.
4. **Down does not show other blockers** of downstream cards; full still does (UR7). They still count for the
   marks, so a card blocked from upstream reads impacted in the downstream view.
5. **Cross-board links keep fixed blocking** (`blocks` and `needs` block, by the fixed defaults), not the boards' flags.
6. **The tiles' blocked count follows the board's relation flags**, so tiles and marks agree.
7. **The filter keeps the blocks and what they hold up** (holders and impacted), not only the impacted cards, so the
   cause stays in view.
8. **No canvas toggle in S1.** The filter is per board; a canvas-wide "mark every block" view needs a decision about
   dimming many boards at once (UR7's builder-check call), so it is left for the owner.
9. **Settings UI:** a "Depends" select and a "Blocks" checkbox on relation types; a "Blocks" checkbox on statuses.
10. **No MCP change:** no tool edits relation types or statuses today; `get_board` returns the new fields.
11. **The chip shows in up and down even for one card** (`Upstream: 1 card on 1 board`), so the mode can be read;
    full keeps UR7's rule (two cards or more).

## As built (S1)

Where building decided something this design leaves open or says differently. Nothing new is stored on existing
boards; no command, storage or migration changed (`config.update` already carries `relationTypes` and `statuses`).

- **Flags.** `src/shared/blocking.ts` holds the defaults and every read: `relationDependency`, `relationBlocks`,
  `statusBlocks`, `relationWaitingOn` (a board's relation), `linkWaitingOn` and `linkDependency` (fixed for links),
  `relationTypeFlags` and `blockingStatusIds` (cached on the identity of `relationTypes` and `statuses`).
  `rollup.waitingOn` now delegates to `linkWaitingOn`; `boardFigures` reads `relationWaitingOn`, so a board's tile
  counts follow its flags. `validateBoard` refuses a bad `dependency`, a non-boolean `blocking` on a type or a status,
  and a blocking type without a direction (`relation type <id>: a blocking type needs a dependency direction`).
- **Modes.** `chainMarks(boards, links, root, mode = 'full')`; `ChainMarks.mode`. Up and down walk each type's
  dependency (an undirected type in its drawn direction). The pulled-in blockers of step 2 run in every mode, but in up
  and down they only decide the marks: a card held up from outside a downstream walk reads impacted, not a root, and is
  not counted. A one-board, `relationChain`-equal full walk is unchanged (every UR7 test passes untouched).
- **Gestures.** `cardPointerAction` returns `chainUp` (⇧-click) and `chainDown` (⇧⌘-click, checked before ⌘-click),
  for viewers too; ⌥ and ⌃ win over ⇧. Neither flips the card. React Flow's multi-select stays off
  (`multiSelectionKeyCode={null}`), so ⇧-click selects one card as a plain click does.
- **The mode lives with the selection.** `CanvasView` keeps a `ChainPick` (`src/client/canvas/chainMode.ts`:
  `clickedChainMode`, `chainModeFor`): a plain click sets full, ⇧ up, ⇧⌘ down, other clicks keep it; the mode applies
  only while the pick's card is the chain root. `useCanvasChain` takes the mode as part of its key.
- **Chip.** `Chain:`, `Upstream:` or `Downstream:`; `chipShown` shows a one-card chain outside full mode.
- **Filter.** `FilterState.blockedOnly?` (written only when on; `filterStateErrors` accepts it absent). `cardVisibility`
  takes the board's blocked set. `blockImpact(boards, links)` in `chain.ts` marks every holder and everything reached
  from them, clones under their own ids. `BlockImpactStore` (`src/client/canvas/blockImpactStore.ts`, provided by
  `CanvasView` as `BlockImpactContext`) gets the canvas boards and links every render, computes on the first ask after
  a change, keeps each board's set while equal and tells subscribers after the commit; `useBlockImpact(boardId, on)`
  subscribes only while the filter is on. The chip "Impacted by a block" sits in its own "Blocks" group of the board's
  Filters and counts as one filter. Like every board filter it applies to the focused board only.
- **Settings.** Relation types: "Depends" (Target depends, Source depends, No direction) and "Blocks" (disabled
  without a direction; choosing No direction stores `blocking: false`). Statuses: "Blocks". A changed row stores both
  relation flags.

**Known limits.**
- No canvas-wide toggle (decision 8); the filter covers one board at a time.
- Full and up plus down can differ for `needs` (drawn and dependency directions disagree), on purpose.
- Links can't be made non-blocking or given another direction: they follow `LINK_TYPES`.

**Tests.** `src/shared/blocking.test.ts`, `chain.test.ts` (modes, flags, cycles in every mode, explicit defaults equal
UR7, `blockImpact` equal to the union of every card's roots and impact, 3,000 cards in one pass), `validate.test.ts`,
`filters.test.ts`, `src/client/canvas/chainMode.test.ts`, `blockImpactStore.test.tsx`, `useCanvasChain.test.ts`,
`ChainChip.test.tsx`, `src/client/interaction/gestures.test.ts`, `FilterBar.test.tsx`, `BoardSettings.test.tsx`;
`e2e/highlighting.spec.ts` (⇧-click, ⇧⌘-click, the meeting gestures with a mode held, the filter live across two
boards) and a `perfl` drag pan at Close and Mid with the filter on in Dim mode in `e2e/performance-canvas.spec.ts`.
`e2e/card-faces.spec.ts` needed no new variant: S1 adds no card mark (the filter uses the existing hide and dim).
