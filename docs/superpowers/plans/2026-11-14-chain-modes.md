# Chain modes, flags and the blocked filter: plan (side stack S1)

Design: `docs/superpowers/specs/2026-11-14-chain-modes-design.md`. Tickets #18, #19. Test-first: each task starts with
the failing test.

## Tasks

- [x] **1. Flags and defaults.** `src/shared/blocking.ts`: `relationDependency`, `relationBlocks`, `statusBlocks`,
  `linkWaitingOn`, `relationWaitingOn` (board, relation). `RelationTypeDef.dependency`/`blocking`,
  `StatusDef.blocking`. Tests: defaults equal UR7 for `blocks`, `needs`, `relates-to`, a custom type, `blocked` and
  other statuses; explicit fields win.
- [x] **2. Validation.** `validateBoard`: dependency values, boolean blocking on types and statuses, a blocking type
  needs a direction. Tests in `validate.test.ts`.
- [x] **3. `chainMarks` reads the flags.** Holders from `statusBlocks`, relation blocking edges from the board's
  flags, links from the fixed defaults. `boardFigures` uses the same relation helper. Tests: every UR7 case unchanged;
  a custom blocking type; `blocks` turned off; a custom blocking status; `blocked` turned off.
- [x] **4. Modes.** `chainMarks(boards, links, root, mode = 'full')`, `ChainMarks.mode`. Tests: up and down on
  `blocks` and `needs` chains, across a link, through a clone, undirected types, cycles terminate in every mode, full
  equals UR7.
- [x] **5. `blockImpact(boards, links)`.** Holders plus impacted per board. Tests: equals the union of `chainMarks`
  roots and impacted from every card on sample worlds; cycles; closed cards stop it; 3,000 cards under a few ms.
- [x] **6. Gestures and the mode in the canvas.** `cardPointerAction` returns `chainUp`/`chainDown`; `CanvasView`
  keeps `{ root, mode }`; `useCanvasChain` takes the mode; the chip names it. Unit tests for gestures, the hook and the
  chip label.
- [x] **7. Filter.** `FilterState.blockedOnly?`, `normalizeFilter`, `filterStateErrors`, `cardVisibility`,
  `activeFilterCount`, the "Blocks" group in `FilterBar`, the shared impact store in the canvas. Unit tests.
- [x] **8. Settings.** "Depends" and "Blocks" on relation types, "Blocks" on statuses. `BoardSettings.test.tsx`.
- [x] **9. e2e.** `e2e/highlighting.spec.ts`: ⇧-click and ⇧⌘-click chains and chip text, ⌘-click still opens, ⌥-click
  and ⌃-click unchanged, the filter. `e2e/card-faces.spec.ts` stays green. `perfl` with the filter on.
- [x] **10. Docs.** "As built (S1)" in the design, `CLAUDE.md`, the canvas-of-boards roadmap S1 and the open-tickets
  plan Phase E.
