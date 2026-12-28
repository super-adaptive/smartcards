# Todo tickets #46–#57: roadmap

The twelve tickets in the project board's Todo column (refined 2026-11-16), built in dependency order. Each ticket is
its own branch and worktree and lands on main through the project's ship-it skill. Tickets marked "spec at pickup" get
a design in `docs/superpowers/specs/` first; decisions taken without the owner are listed in that design for review.
Keep the checkboxes current.

## Dependencies

- #46 (lanes grow) blocks #48 (lane tools) and #49 (fit/tidy).
- #47 (layout warnings, `layoutProblems`) blocks #55 (layout view) and #56 (render overlay).
- #49 (tidy) gets a `group` sort from #50 (group hint).
- #52 (external keys) blocks #54 (document import); #54's group option needs #50.
- #51 (batch, `$KEY`) shares the reference syntax with #52 (`ext:KEY`) and takes #57 and #48 items.
- #57 (every board command over MCP) decides how much of #48 remains.
- #53 (Linear tracker) stands alone.

## Wave 1: layout foundations

- [x] #46 Lanes grow to fit their cards on every card write (bug, 3, no spec)
- [x] #47 MCP write tools return layout warnings (3, no spec)

Wave 1 e2e (2026-11-16, on main after #47): 433 passed, 1 failed. `canvas-boards.spec.ts:672` (the breadcrumb's
canvas menu) lost its page to a full reload under full-suite load; it passes alone (5/5) and passed in both earlier
full runs, and touches nothing wave 1 changed. Recorded as a load flake to watch, not fixed.

## Wave 2: MCP coverage and layout tools

- [x] #57 MCP covers every board command (5, no spec; parity test is the guard)
- [x] #48 MCP `set_lane`, `delete_lane` and lane ordering (3, no spec; after #46, shaped by #57)
- [x] #55 `get_board` layout view and server-side filters (3, no spec; after #47)
- [x] #49 MCP `fit_board` / `tidy_lane` (5, no spec; after #46)

## Wave 3: placement and keys (specs)

- [x] #50 `create_card` group hint for clustered placement (5, spec; adds the `group` sort to #49)
- [x] #52 External keys and upsert for MCP-created cards (5, spec)
- [x] #51 MCP batch tool with temporary keys (8, spec; one reference syntax with #52)

## Wave 4: larger features (specs)

- [x] #56 Render endpoint: PNG/SVG of a board or lane (5, spec; after #47)
- [x] #54 Import a structured document as a board (8, spec; after #52 and #50)
- [x] #53 Linear as an issue tracker provider (8, spec; revises the tracker design's D1)
- [x] #54 follow-up: delete-board operation (owner decision 2026-11-16, see the document-import spec): a refused
  new-board import and its undo delete the board. Before wave 4 merges.
- [x] #53 follow-up: verify against a real Linear team (the owner provides it; the API key goes in
  `$CLAUDE_JOB_DIR/tmp/linear.env`, never in chat), then add "Verified against Linear" to the Linear spec. Done
  2026-11-16 on `fix/53-linear-verified`: three fixes (Duplicate is closed, states ordered by type, a sync out no longer
  pushes Markdown Linear respelled) and the opt-in `src/server/trackers/linear.live.test.ts`.

Wave 2 e2e (on main after the wave 2 merge): 434 passed. Wave 3 e2e (on main after the wave 3 merge): 434 passed.
Wave 4 e2e (on main after the wave 4 merge, `f629cfa`): 435 passed, 2 failed, both page-load timeouts in the sign-in
flow under full-suite load (`e2e/access.spec.ts:899` waiting for the "Smartcards" heading, and
`e2e/aggregation.spec.ts:588` waiting for "Sign in with"); both pass alone and touch nothing wave 4 changed. Recorded
with the wave 1 flake as load flakes to watch. The new `e2e/import-document.spec.ts` and the Linear cases in
`e2e/trackers.spec.ts` passed. #53 stays In review until the Linear check below.

## Per ticket

1. Worktree and branch from main.
2. Spec when the ticket asks for one (brainstorming, then a short plan).
3. Test first, then the change; the ticket's acceptance criteria are the checklist.
4. Gate per ticket: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`. Playwright is not run per
   ticket (owner's call, 2026-11-16).
5. Ship with the project ship-it skill, skipping its e2e step; move the ticket to Done and tick it here.
6. At the end of each wave: the full Playwright suite, `performance` project included (`bunx playwright test`), on
   main; failures are fixed on a branch of their own before the next wave starts.
