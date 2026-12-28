# Burn-down bars: a lane widget that keeps progress and scope apart

Extends `2026-11-14-lane-widgets-design.md` (section 11: the burn-up of a goal or a whole lane). Short design: a small
change on data the burn-up already has.

## Intent

The burn-up shows done against scope. A burn-down in bars shows the same history so that new work never hides progress:
each day is a bar whose **top** falls only when cards are done and whose **bottom** sinks below zero when cards are
added. Two dotted trend lines, one through the tops and one through the bottoms, meet where everything is projected to
be done. The facilitator can say "we're finishing work, but scope keeps coming in" with one look.

## Goals, non-goals, anti-goals

- **Goals**: a widget kind `burndown` for a goal or a whole lane (the burn-up's scope rules), one bar per day, two trend
  lines and their crossing as the estimate; an MCP read tool for agents; seeded examples.
- **Non-goals**: working days or holidays (calendar days only); story points (a card counts as one); a configurable bar
  period.
- **Anti-goals**: a second log walk or anything stored beyond the widget's configuration; a chart that can disagree with
  the burn-up; any widget DOM at Far.

## Approaches

1. **Derive from the burn-up series (picked by the owner).** The burn-up already returns, per change, the scope and the
   cards remaining. One shared function turns that into days, fits the lines and finds the crossing. No new route; the
   widget fetches the burn-up endpoint. Picked because it is the least to get wrong and the two charts can never
   disagree.
2. A separate server walk and route returning daily bars: more code, a second walk of the log. Not picked.

## What it shows (decided with the owner)

- **One bar per calendar day** (owner), from the first day the scope had cards up to today, weekends included.
- **Top** = the scope at the end of day one (the original plan) minus the cards done so far. It moves only with
  progress (a reopened card raises it again).
- **Bottom** = the scope at the end of day one minus the scope now: cards added push it below zero, cards dropped or
  unlinked pull it back up (the classic rule; the bar's height is always the cards remaining).
- **Trend lines**: a least-squares line through the tops and one through the bottoms, over the days of the last N weeks
  (N is the widget's `weeks`, default 4), drawn dotted across the chart and on to their crossing.
- **Estimate**: the day the lines cross. None when nothing remains ("All done"), when fewer than 2 days are in the
  window, or when the lines don't converge ("No end in sight: scope grows as fast as work gets done").
- **The kind is `burndown`**, with the burn-up's fields (`valueCardId` optional: absent is the whole lane; `weeks`).
  The legacy alias from section 11 (`burndown` read as `burnup`) goes: burn-up widgets stored before that rename, only
  in local stores, become burn-downs.

## Calls made by Claude (please check)

1. **Days are UTC days**, so the browser and MCP give the same bars. A day's bar is the state after its last change;
   days without a change repeat the previous bar; today's bar is the state now.
2. **Day one** is the first day the scope had a card; its end-of-day scope is the original plan.
3. **At most the last 60 days are drawn** (about 3 px a bar in the 200-unit chart); bars keep their true values, so
   only the view is cut, never the baseline.
4. **A crossing in the past** while work remains is shown as today, never earlier.
5. **Read-out**: "N left · +A added since day one" (A = cards added minus removed), then the estimate line, as the
   burn-up's ("Done around 3 Dec", "All done", or the no-end text).
6. **Code**: `src/shared/burndown.ts` (`burndownBars(burnup)`: days, lines, estimate), tested with Vitest; the widget
   in `LaneWidgets.tsx` reuses the burn-up fetch; MCP `get_burndown { board, lane | value_card, weeks? }` returns the
   days `[{ day, top, bottom }]`, both lines and the estimate. Lane menu and form offer "Burn-down" next to "Burn-up".
7. **Seed**: the Partner API lane gets a burn-down of "Partners integrated" beside its burn-up, and Data Platform's
   data lane a burn-down of the whole lane, so both scopes show bars with added work below zero.
8. **Tests**: the shared function (days, carry-over, added and dropped cards, convergence, no convergence, the 60-day
   cut), the widget (bars and read-out), MCP, the seed test (each seeded burn-down has an estimate), and the e2e widget
   spec.

## As built

Built as designed, on the branch of the burn-up rename. Plan: `docs/superpowers/plans/2026-11-15-burn-down-bars.md`.

- `src/shared/burndown.ts`: `burndownBars(burnup)` returns `days` (`{ day, top, bottom }`, at most 60), `original`,
  `added` (net), `remaining`, the `top` and `bottom` lines (`{ slope, intercept }` per day from the first day returned),
  a `status` (`done`, `estimate`, `no-end`, `too-short`, `empty`) and the `estimate` day. Tests: `burndown.test.ts`.
- `src/shared/widgets.ts`: kind `burndown`; `CHART_KINDS` (`burnup`, `burndown`) share the goal-or-lane and weeks rules.
  The legacy alias of section 11 is gone.
- MCP `get_burndown { board, lane | value_card, weeks? }` (`src/server/mcp/widgetTools.ts`), a read tool.
- `src/client/canvas/LaneWidgets.tsx`: one fetch serves both charts (`ChartWidget`); `BurndownView` draws the bars
  (`rect.lw-bar`), the two trend lines (`line.lw-trend`) on to their crossing (at most as far again as the bars) and the
  read-out (`widget-left`, `widget-estimate`). Lane menu and form offer "Burn-down" for the lane and each goal.
- Seed: burn-downs of "Partners integrated" (Partner Ecosystem) and "NIS2 controls in place" (Finance & Risk, a 2-week
  window). Seed cards can carry `planned`: their goal is linked at a planning moment after they were made, so day one
  holds a real plan (4 and 3 cards) and only later work shows as added.

**Decisions made while building**
- Call 7 above named a burn-down of Data Platform's whole data lane; it became the NIS2 goal. A lane can't be planned
  by linking, so its day one held one card and nearly everything read as added work.
- A top can fall below zero: completing added work lowers it too (the classic chart's rule). The bar still spans the
  cards remaining.
- The seed test bounds each seeded estimate to 90 days after the seed's end, so a tweak to the seed can't leave a
  projection years away.

**After the final review**
- A crossing more than 365 days out (`HORIZON_DAYS`), or one that isn't a finite number, is `no-end`: the estimate shows
  a day without a year, so a date years away read as next month.
- A window where the top did not fall is `stalled` ("No estimate: nothing done in N days", N = the days fitted,
  `fitDays`), not "scope grows as fast as work gets done".
- Known limits: the trend lines are drawn back over the whole history shown though fitted on the last weeks (a steep
  line can flatten the bars); the top also moves when a done card is unlinked or moved out of the lane, because it is
  derived from scope minus remaining (the bar's height stays right).
