# Burn-down Bars Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A lane widget of kind `burndown` that draws a goal's or a lane's history as one bar per day (top falls with
work done, bottom sinks with work added), two dotted trend lines and their crossing as the estimate.

**Architecture:** Derived from the burn-up series (`Burnup.points`) by one pure shared function, `burndownBars`; the
widget reuses the burn-up fetch, MCP `get_burndown` wraps the same function. Nothing new is stored, no new route.

**Tech Stack:** TypeScript, React (SVG, no chart library), Vitest, bun test, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-15-burn-down-bars-design.md` (extends section 11 of
`docs/superpowers/specs/2026-11-14-lane-widgets-design.md`).

## Global Constraints

- One bar per **UTC calendar day**, weekends included; a day's bar is the state after its last change; days without a
  change repeat the previous bar; today's bar is the state now.
- Day one = the first day the scope had a card; `original` = the scope at the end of day one.
- `top = original − done`, `bottom = original − scope` (so `top − bottom = remaining`).
- Trend lines: least squares over the days of the last `weeks × 7` days (default 4 weeks), at least 2 days.
- At most the last **60** days are returned and drawn; values are never re-based.
- A crossing in the past while work remains is reported as today.
- UI copy, exact: `All done`, `Done around 3 Dec` (the existing `formatDay`), `No end in sight: scope grows as fast as
  work gets done`, `No estimate yet: less than two days of history`, `N left · +A added since day one`,
  `No linked cards yet` / `No cards yet`; kind name `Burn-down`; chart `aria-label="Burn-down chart"`.
- Everything in English, 24-hour times; Conventional Commits with emoji, no Co-Authored-By.

## Review Focus

- **A goal younger than one day** (everything happened today): one bar, status `too-short`, no lines drawn, no crash.
  Pinned in Task 1 (`one day of history`).
- **No progress at all in the window** (flat tops, flat bottoms): slopes equal, must say no end, not divide by zero.
  Pinned in Task 1 (`flat lines never converge`).
- **More cards removed than added** (bottom above zero): bars still draw from bottom to top, `added` may be negative and
  reads `+-1`; render `−1` instead. Pinned in Task 1 (`added is net`) and Task 4 (`added since day one reads a minus`).
- **History longer than 60 days**: lines are fitted on true day indexes and drawn relative to the first returned day.
  Pinned in Task 1 (`only the last 60 days`).
- **Old local widgets of kind `burndown`** (burn-ups from before the rename): they load as burn-downs with no error.
  Pinned in Task 2 (`a stored burndown widget validates`).

---

### Task 1: `burndownBars` in shared code

**Files:**
- Create: `src/shared/burndown.ts`
- Test: `src/shared/burndown.test.ts`

**Interfaces:**
- Consumes: `Burnup`, `BurnupPoint` from `src/shared/burnup.ts`.
- Produces:
  ```ts
  export interface BurndownDay { day: string /* YYYY-MM-DD, UTC */; top: number; bottom: number }
  /** value(x) = intercept + slope · x, x in days since `days[0]`. */
  export interface TrendLine { slope: number; intercept: number }
  export type BurndownStatus = 'done' | 'estimate' | 'no-end' | 'too-short' | 'empty';
  export interface BurndownBars {
    days: BurndownDay[];          // at most MAX_DAYS, oldest first
    original: number;
    added: number;                // scope now − original (net)
    remaining: number;
    top: TrendLine | null;        // null unless status is 'estimate' or 'no-end'
    bottom: TrendLine | null;
    status: BurndownStatus;
    estimate: string | null;      // YYYY-MM-DD when status is 'estimate'
  }
  export const MAX_DAYS = 60;
  export function burndownBars(b: Burnup): BurndownBars;
  ```

- [x] **Step 1: Write the failing tests** (build `Burnup` objects by hand with a helper `burnupOf(points, now, weeks = 4)`
  filling the other fields):
  - `bars per UTC day, carried over, today's from now`: points day 0 09:00 (scope 4, remaining 4), day 0 15:00 (5,5),
    day 2 10:00 (5,4), now = day 3 12:00 → days `[d0 {top 5, bottom 0}, d1 {5,0}, d2 {4,0}, d3 {4,0}]`, original 5.
  - `added cards sink the bottom, dropped ones lift it`: after day one scope 5 → 7 on day 1 → 6 on day 2 → bottoms
    `0, -2, -1`; `added` = 1.
  - `a reopened card raises the top`: remaining 3 → 2 → 3 gives tops `…, 3, 2, 3`.
  - `converging lines give the crossing day`: tops 10, 9, 8, 7, 6 and bottoms 0, 0, 0, 0, 0 over days 0–4, now day 4 →
    status `estimate`, `top.slope` = -1, `estimate` = day 10.
  - `flat lines never converge`: tops 5, 5, 5 and bottoms 0, 0, 0 → status `no-end`, `estimate` null, lines present.
  - `scope growing as fast as work is done never converges`: tops 10, 9, 8 and bottoms 0, -1, -2 → `no-end`.
  - `one day of history`: all points on one day → status `too-short`, `top` null, one bar.
  - `the fit uses only the last weeks`: weeks = 1, a steep drop 3 weeks ago then flat for 8 days → `no-end`.
  - `a crossing in the past while work remains is today`: lines that met yesterday (remaining 1) → `estimate` = today.
  - `all done`: remaining 0 now → status `done`, `estimate` null.
  - `no points`: status `empty`, no days.
  - `only the last 60 days`: 90 days of history → 60 days, `days[0]` is day 30, original still day one's scope.
  - `added is net`: scope 5 on day one, 4 now → `added` = -1.

- [x] **Step 2: Run them, expect failures:** `bunx vitest run src/shared/burndown.test.ts` → FAIL (module not found).

- [x] **Step 3: Implement `burndownBars` in `src/shared/burndown.ts`.** Bucket points by `at.slice(0, 10)` (UTC), last
  point per day wins; fill every day from day one to `now`'s day with carry-over, today taking the burn-up's
  `scope`/`remaining`. Fit both lines with ordinary least squares over the full days within the window, x = day index
  since day one; then shift the intercepts to the first returned day after the 60-day cut. Crossing:
  `x = (bottom.intercept − top.intercept) / (top.slope − bottom.slope)`, converging only when
  `top.slope − bottom.slope < 0` (with a 1e-9 tolerance); estimate day = `days[0] + ceil(x)`, never before today.

- [x] **Step 4: Run the tests:** `bunx vitest run src/shared/burndown.test.ts` → PASS.

- [x] **Step 5: Commit** `✨ feat(widgets): burn-down bars derived from the burn-up series`.

### Task 2: the `burndown` widget kind

**Files:**
- Modify: `src/shared/widgets.ts`, `src/shared/widgets.test.ts`, `src/server/store.ts:31,203,598`,
  `src/server/storage/contract.ts` (the legacy-kind case)

**Interfaces:**
- Produces: `WIDGET_KINDS = ['statusCounts', 'burnup', 'burndown']`, `WIDGET_KIND_NAMES.burndown = 'Burn-down'`,
  `export const CHART_KINDS: readonly WidgetKind[] = ['burnup', 'burndown']` (kinds that follow a goal or lane and have
  weeks). `LEGACY_KINDS`, `kindOf` and `upgradeWidgets` are removed.

- [x] **Step 1: Change the tests:** replace the two legacy tests with `a stored burndown widget validates and adds as a
  burn-down` (`validateBoard` of a board with `{ kind: 'burndown' }` is `[]`; `widget.add` keeps `kind: 'burndown'`) and
  `a burn-down takes weeks and a goal like a burn-up` (`weeks: 13` refused with /weeks/, a `valueCardId` on
  `statusCounts` refused); delete the contract case `a burn-up stored under its old kind "burndown"…`.
- [x] **Step 2: Run:** `bunx vitest run src/shared/widgets.test.ts` → FAIL on the burn-down kind.
- [x] **Step 3: Implement:** the kinds above; `widgetErrors` applies the burn-up rules to every `CHART_KINDS` kind
  (messages: `only a burn-up or burn-down follows a value card`, `only a burn-up or burn-down has weeks`); remove the
  legacy code and both `upgradeWidgets` calls in `store.ts`.
- [x] **Step 4: Run:** `bunx vitest run src/shared src/server/storage` and `bun run typecheck` → PASS.
- [x] **Step 5: Commit** `✨ feat(widgets): a burndown widget kind`.

### Task 3: MCP `get_burndown`

**Files:**
- Modify: `src/server/mcp/widgetTools.ts`, `src/server/mcp/widgetSchema.ts`, `src/server/mcp.ts`,
  `src/server/mcp/schema.ts` (read tools), `src/server/mcp.widgets.test.ts`, `src/server/mcp.test.ts` (catalogue)

**Interfaces:**
- Consumes: `burnup()`, `burndownBars()`.
- Produces: tool `get_burndown { board, lane | value_card, weeks? }` returning
  `{ valueCardId, laneId, title, now, weeks, ...BurndownBars }`; `set_widget` accepts `kind: 'burndown'`.

- [x] **Step 1: Test** `get_burndown reads a goal or a lane as daily bars`: after the same cards as the
  `get_burnup` test, `get_burndown { board: 'b1', value_card: 'Launch' }` matches
  `{ valueCardId: 'v1', original: 3, remaining: 2, status: 'too-short' }` and has `days` of length 1; neither or both of
  `lane`/`value_card` is refused with /lane or value_card/; `get_burndown` is in `READ_TOOLS`.
- [x] **Step 2: Run:** `bunx vitest run src/server/mcp.widgets.test.ts` → FAIL.
- [x] **Step 3: Implement** `getBurndown(ctx, a, principal)` beside `getBurnup`, sharing the scope parsing (extract a
  `burnupOf(ctx, a, principal): Burnup` helper); schema text says the bars' meaning in one sentence.
- [x] **Step 4: Run** the MCP tests → PASS.
- [x] **Step 5: Commit** `✨ feat(mcp): get_burndown`.

### Task 4: the widget in the lane header

**Files:**
- Modify: `src/client/canvas/LaneWidgets.tsx`, `src/client/canvas/LaneWidgets.css`,
  `src/client/canvas/LaneWidgets.test.tsx`, `src/client/canvas/menus.test.ts`

**Interfaces:**
- Consumes: `fetchBurnup`, `burndownBars`, `CHART_KINDS`, `formatDay`.
- Produces: `export function BurndownView({ data }: { data: Burnup })`; a shared fetch hook
  `useBurnup(board, widget): Fetched` used by both chart kinds; `widgetChoices` adds `burndown-lane`
  (`Burn-down · whole lane`) and `burndown-<goal>` after the burn-up entries.

- [x] **Step 1: Tests:**
  - `a burn-down draws one bar per day and its estimate` (mock `fetchBurnup` with 5 days of converging points):
    `getByRole('img', { name: 'Burn-down chart' })` has 5 `rect.lw-bar`; `widget-left` reads `2 left · +1 added since
    day one`; `widget-estimate` reads `Done around …`; 2 `line.lw-trend`.
  - `added since day one reads a minus when scope shrank`: `1 left · −1 added since day one`.
  - `no end and too short read in words` (the two copy strings).
  - `+ widget adds a burn-down` (kind `burndown`, whole lane by default); title `Burn-down · Lane A`.
  - `widgetChoices` lists `Cards per status`, `Burn-up · whole lane`, `Burn-up · Launch`, `Burn-down · whole lane`,
    `Burn-down · Launch`.
- [x] **Step 2: Run:** `bunx vitest run src/client/canvas/LaneWidgets.test.tsx` → FAIL.
- [x] **Step 3: Implement:** the hook; `BurndownView` with `useMemo(() => burndownBars(data))`; an SVG of 200×64 whose
  y-scale runs from `min(0, min bottom)` to `max top`, a zero axis line, one `rect.lw-bar` per day from bottom to top,
  and the two `line.lw-trend` from x = 0 to the crossing (or the chart's end), dotted; the form's kind select gains
  `Burn-down` and shows the "Of" and "Weeks" fields for every chart kind; titles via `widgetTitle` for both kinds.
- [x] **Step 4: Run** the client tests → PASS.
- [x] **Step 5: Commit** `✨ feat(widgets): draw the burn-down bars`.

### Task 5: seed, e2e, docs

**Files:**
- Modify: `src/server/seed/meridian.ts` (`WidgetSeed.kind?: 'burnup' | 'burndown'`, default burn-up), `src/server/seed/org.ts`,
  `src/server/seed/org.buntest.ts`, `e2e/widgets.spec.ts`, `CLAUDE.md`, both design docs ("As built")

- [x] **Step 1: Seed test** `the seeded burn-downs project an end`: for `SEED_NOW` and a later end, every `burndown`
  widget on the boards has `status: 'estimate'`, `added > 0` for the goal one, and at least 14 days.
- [x] **Step 2: Run:** `bun test ./src/server/seed/org.buntest.ts` → FAIL (no burn-downs).
- [x] **Step 3: Seed** a burn-down of `g-pe-partners` on `partner-api` and one of the whole `data` lane.
- [x] **Step 4: e2e:** in `e2e/widgets.spec.ts`, add a lane burn-down to the burn-up test and assert the
  `Burn-down chart` image and `No estimate yet: less than two days of history`.
- [x] **Step 5: Gate:** `bunx biome check src scripts e2e docs`, `bun run typecheck`,
  `TEST_POSTGRES_URL=postgres://postgres:test@localhost:54329/sa_test bun run test`,
  `E2E_PORT_OFFSET=300 bunx playwright test e2e/widgets.spec.ts --project=access` → all pass.
- [x] **Step 6: Docs and commit** `✨ feat(seed): burn-downs in the Meridian seed` (CLAUDE.md W paragraph, "As built" in
  the burn-down design).
