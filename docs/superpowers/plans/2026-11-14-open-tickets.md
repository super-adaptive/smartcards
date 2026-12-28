# Open tickets: plan to close them all

**Written:** 2026-11-14 (updated the same day after UR7 landed), from the 15 open issues on the repository.

**Goal:** Close every open ticket, in an order where each step makes the next one safer. Fixes come first: the e2e
gate should be green on the first run before any feature work starts.

**Rules that apply to every phase** (CLAUDE.md): each phase gets its own branch in its own worktree and lands on
`main` through the project `/ship-it` skill. Behaviour changes go through Superpowers (brainstorming, then a spec in
`docs/superpowers/specs/`, then a plan in `docs/superpowers/plans/`). Flaky tests are fixed at the cause, never with
retries or by raising a budget. A new card mark adds its variant to the mirror guard.

## The tickets

| # | Title | Kind | Board column | Phase |
|---|-------|------|--------------|-------|
| 42 | e2e fails in a fresh checkout: two specs read setup tokens at module load | bug, e2e | Backlog | A |
| 44 | Flaky e2e: "a board created by someone else appears" (canvas-boards) | bug, e2e | Backlog | A |
| 40 | links.spec.ts:579 (reversing a link): pending state sometimes not seen within 5 s | bug, e2e | none | A |
| 43 | Flaky e2e: pointers glide exceeds the 2.75x speed cap under full-suite load | bug, e2e | Backlog | A |
| 37 | Link restore and redo can bypass the receiving board's consent | bug, access | none | B |
| 39 | Mirror guard: cover check-in New flag, story-map Now in, and custom card types | test coverage | none | C |
| 41 | Hosting hardening for sign-in: trusted proxy, argon2 concurrency, IPv6 /64, Retry-After | hardening | none | D |
| 18 | Chain highlighting: upstream, downstream or full chain | feature, full chain built (UR7) | Backlog | E (S1) |
| 19 | Blocked chains: mark everything downstream of a block | feature, mostly built (UR7) | Backlog | E (S1) |
| 2 | Widgets on lanes | feature | Backlog | F (W1) |
| 3 | Burn-down widget per business goal | feature | Backlog | F (W2) |
| 21 | Issue tracker import/export (idempotent) | feature | Backlog | G (T1) |
| 22 | Issue tracker one-way sync | feature | Backlog | G (T2) |
| 23 | Issue tracker bidirectional sync | feature | Backlog | G (T3) |
| 5 | Canvases: the top-level container | feature | In review | close |

## #5: close, nothing to build

Stage 4 PR 1 (canvases on the server, every backend, `migrate-storage`, the virtual `default` canvas), PR 2 (one
socket per canvas, `?canvas=`) and UR4 (the Overview: create per `createCanvas` policy, rename, delete with Undo) meet
every acceptance criterion. Links and clones are limited to one canvas (PR 8, PR 9). The ticket's wording is older than
UR3b: "SUPERADMIN" is now the organisation admin and clusters are gone. Before closing, check that a board move or link
across canvases is refused (`card.moveToBoard` and `link.add` validate the canvas), and link the PRs (#24, #25, the
UR4 merge) in the closing comment.

## Phase A: a reliable e2e gate (#42, #44, #40, #43)

**Built** (branch `fix/e2e-reliability`): #42 (setup tokens read lazily, plus a Vitest guard against module-level
`authHeaders`/`tokenFor`/`sessionCookieFor` calls under `e2e/`), #44 (frame nodes carry their size as `measured` and no
handles, so React Flow culls an off-screen frame without mounting it; 30/30), #43 (a pointer message carries the
sender's clock and the glide catches up by elapsed time; the 2.75x cap stays; 30/30 under load). **#40 was not
reproduced** (0 failures in 60 runs, plain and under CPU load): only diagnostics landed (the poll names the link as
the server last held it, the doc's version and the canvas log's last steps; a failed proxied read reports its status
and body). **#40 cause found and fixed** (branch `fix/e2e-loopback-lookup`): not the app, the OS resolver. Playwright's
Node-side requests (`page.request`, the `request` fixture) resolve `localhost` with two family-specific getaddrinfo
calls and wait for both; on macOS either one now and then stalls for exactly one 5 s resolver timeout before
/etc/hosts answers. Measured during a full run: an independent probe (localhost every 50 ms) saw 164 stalls of
5,001–5,009 ms in ~60,000 lookups, and the Playwright worker itself had 6 of its own `localhost` AAAA lookups take
5,001–5,004 ms; a request inside a 5 s poll that dials a new socket then gets nothing back (the `linksOf` poll here,
`access.spec.ts:191` in the gate runs, whose trace showed 5,005 ms of DNS). Chromium answers `localhost` itself, so
browser requests never stalled. Fix: `e2e/loopback.ts`, imported first by `playwright.config.ts`, answers `localhost`
in the runner and every worker with the RFC 6761 loopback addresses (::1, 127.0.0.1, which is what /etc/hosts says
and what Vite and the APIs bind) and never asks the OS; URLs, cookies, Host and Origin are unchanged. No retries, no
longer timeouts. Verified: with the fix, 0 `localhost` lookups reached the OS from any runner or worker process over a
full run and the load runs below, while the probe beside them still saw 148 and 189 stalls; full run 432/432;
`links.spec.ts` 130/130 and `access.spec.ts:191` 10/10 with `--repeat-each=10` on one worker beside six busy CPU loops.
(Three access tests, `:211`, `:283` and `:510`, are not repeatable on one server: revoked tokens and a disabled
account stay from the previous repeat. They pass their first repeat. `--workers=4` is not possible for these files:
they share canvases and accounts.)

One branch, `fix/e2e-reliability`. No spec flow (test-only unless a cause turns out to be in the app; if so, note it
in the relevant design's "As built" section).

1. **#42** (small). Turn `HEADERS` into a function or read it in `beforeAll` in `e2e/shared-text-recovery.spec.ts:21`
   and `e2e/card-types-removed.spec.ts:12`. Add a check that nothing under `e2e/` calls `authHeaders`/`tokenFor` at
   module level (a grep in a Vitest test, or a lint note). Acceptance: `rm -rf e2e/.auth && bunx playwright test`
   in a new worktree. Doing this first matters: every later phase runs the suite in a new worktree.
2. **#44** (medium). Reproduce with `--repeat-each=30` on chromium. Look at the order of: the board's canvas change,
   the client's `subscribe` for boards near the view (`src/client/live/useCanvas.ts`), and the hub's reply
   (`src/server/live/hub.ts`). Likely suspects: a new board placed outside the subscribed area until the next view
   change, or a snapshot that races the canvas change. Fix the cause, in the app if it is a real live-sync gap.
   Acceptance: 30/30.
3. **#40** (medium). First make it readable: print the received link in the poll's message and keep the trace
   (`trace: 'retain-on-failure'` for that file is fine). Then repeat until it fails. Suspects: `link.reverse` on
   an active link arriving before the consent re-ask is applied, or the REST read seeing the canvas doc before the
   queue turn commits. Fix the cause.
4. **#43** (medium). Measure where the ratio comes from: frame timing (`requestAnimationFrame` deltas under load),
   the interpolation's catch-up rule, or the measurement window. Likely fix: make the glide's catch-up speed a
   function of real elapsed time rather than frames, or measure over the same clock the glide uses. The cap
   (`MAX_SPEED_RATIO = 2.75`) stays. Acceptance: 30/30 inside a full run.

Size: 2–3 days. Good fit for `/nightshift` (all four have acceptance criteria), but #44, #40 and #43 need
investigation, so expect partial results for those.

## Phase B: link consent on restore and redo (#37)

Branch `fix/link-consent-restore`. Spec flow: a short addendum to the cross-board design's "As built in UR2"
(ruling G8 changes).

Recommended rule: **run the consent rule again** whenever a restored or redone link would be active and the sender
cannot write the other board, instead of checking the actor of the logged step. Reasons: it is the same rule
`link.add` uses (`linkOutcome`), it works for MCP and REST callers that have no undo stack, and it never refuses a
person's own undo (if they could make the link active then, they still can, unless they lost a role, in which case
pending is the right answer).

- `src/shared/links.ts`: in the restore of removed links and in `applyReverse`'s put-back/redo, compute the outcome
  with `linkOutcome` for the sender; if it is pending, store it pending with the approval level copied.
- Tests: shared (Vitest, both commands, own undo still active), REST and MCP (`bun test`), and one e2e case in
  `e2e/links.spec.ts`.

Size: 1–2 days.

**Built** (branch `fix/link-consent-restore`), with a changed rule (ruling G8 in the cross-board design's "As built in
UR2"): the undo or redo of the sender's **own** logged step (the log entry has the sender's principal) comes back as
logged; a put-back of **someone else's** step that would leave the link active runs the consent rule again for the
sender (`linkOutcome`, as `link.add`) and is stored pending when the sender can't write the other board and it doesn't
take links openly. Pending and rejected links always come back as logged. Asking again on every put-back, as proposed
above, was dropped: a person's own undo would turn a link someone else approved into a pending one. Code: `putBack` in
`src/shared/links.ts`.

## Phase C: mirror guard coverage (#39)

Branch `test/mirror-guard`. Test-only. Do it before phases E, F and G, because each of them adds a card mark.

- Move `expectNoFrontOnBack` from `e2e/card-faces.spec.ts` to `e2e/helpers.ts`.
- Variants: the check-in "New" flag (start a check-in so `.new-flag` shows), the story-map "Now in" mark
  (`.story-moved`), and a custom card type face on the card-types server (`e2e/card-types-server.ts`).
- Prove it bites: a test face with a deliberately overhanging mark fails the guard (use `test.fail()` or assert the
  guard throws).

Size: 1 day.

**Built** (branch `test/mirror-guard`): `expectNoFrontOnBack` lives in `e2e/helpers.ts` (it takes a test id or a
locator); variants for the check-in New flag (`e2e/card-faces.spec.ts`), the story map's "Now in" mark
(`e2e/story-map.spec.ts`) and the risk type's custom face at Mid and Close (`e2e/card-types.spec.ts`), plus a proof
that the guard throws on an overhanging mark with its own visibility. No front-on-back leak was found.

## Phase D: sign-in hardening for hosting (#41)

Branch `feat/signin-hardening`. Spec flow: update "As built in UR3a" → Known limits in
`docs/superpowers/specs/2026-11-10-user-review-design.md`.

1. `--trusted-proxy <cidr,…>` / `SMARTCARDS_TRUSTED_PROXIES`; read the rightmost untrusted address from
   `X-Forwarded-For` only when the peer is trusted; otherwise ignore the header.
2. A small semaphore around `Bun.password.verify` (default cap from CPU count, e.g. 2× cores); beyond the cap, wait
   with a short timeout, then answer 503 with `Retry-After`.
3. IPv6 addresses bucketed per /64 (normalise, then mask); IPv4 unchanged.
4. `Retry-After` on every sign-in 429, from the oldest failure in the window.

Tests in `src/server/auth/*.buntest.ts`. Size: 2 days. Order is flexible: it blocks only hosting, which has no host
yet. Do it before the hosted deployment, whenever that is scheduled.

**Built** (branch `feat/signin-hardening`): all four. `--trusted-proxy` / `SMARTCARDS_TRUSTED_PROXIES` (addresses
and CIDR ranges, IPv4 and IPv6; the rightmost untrusted `X-Forwarded-For` entry from a trusted peer), one gate around
every password verify and hash (cores, at least 2; `SMARTCARDS_PASSWORD_CONCURRENCY`; past the wait a 503 with
`Retry-After`, the attempt refunded), IPv6 counted per /64, and `Retry-After` on every sign-in 429. Recorded in "As
built in UR3a" of the user-review design.

## Phase E: chains, side stack S1 (#18, #19), the rest after UR7

**Already built by UR7** (user-review phase 7, on `main` since 2026-11-13; design
`docs/superpowers/specs/2026-11-13-highlighting-design.md`, "As built (UR7)"): selecting a card highlights its full
chain across boards, through relations, active links and clones (`chainMarks` in `src/shared/chain.ts`, one path for
one board and many via `useCanvasChain`). Root blocks get a red ring (`chain-root`) and impacted cards a red tint
(`chain-impacted`) at Close, Mid and on Far card shapes. The chain chip counts the roots and jumps to them, and the
mirror guard has its variant. That covers most of #19 (blocked marks downstream, across boards, at every zoom, within
the budget) and the full-chain part of #18. The item PR 8 left open, blocked chains across boards, is done.

**Built by S1** (2026-11-14; design `docs/superpowers/specs/2026-11-14-chain-modes-design.md`, "As built (S1)"; plan
`docs/superpowers/plans/2026-11-14-chain-modes.md`): the three items below. Chain modes on ⇧-click and ⇧⌘-click with the
mode kept next to the selected card, the `dependency`/`blocking` flags with UR7's defaults and links fixed, and the
"Impacted by a block" board filter. Left for the owner: a canvas-wide toggle (decision 8 of the design).

**Were open**, per UR7's non-goals and known limits:
1. **Chain modes (#18):** upstream only, downstream only, full. The ticket proposes click = full, ⇧-click = upstream,
   ⇧⌘-click = downstream. Check ⇧-click against multi-select. UR7 follows the focused board's selection, and ⌥-click
   selects the card it marks Done, so the mode has to live with the selection (e.g. stored next to it), not only in the
   click. The chip should name the mode.
2. **Configurable flags (#19):** UR7's rule is fixed to `blocks`, `needs` and the `blocked` status. Add `dependency`
   (`from-depends` / `to-depends` / none) and `blocking` on `RelationTypeDef`, and `blocking` on statuses, as board
   settings whose defaults reproduce UR7 exactly. `chainMarks` reads the flags instead of the fixed ids. Cross-board
   links keep the fixed `LINK_TYPES`, so decide whether a link's blocking follows the source board's flags or stays
   fixed.
3. **"Impacted by a block" filter and a canvas-wide blocked view (#19):** the same rule with every holder as a root,
   with no selection needed. It becomes a filter in the board's Filters, and possibly a canvas toggle. Watch the
   1,000-card budget: one pass over all holders, not one walk per card.

Spec flow: a short design (`<date>-chain-modes-design.md`) that extends the highlighting design rather than replacing
it. Its anti-goals still apply. Tests extend `src/shared/chain.test.ts` (modes, flags, cycles) and
`e2e/highlighting.spec.ts` (gestures; meeting gestures unchanged). The `perfl` budget is held with the filter on.

Size: about 1 week (was 1–1.5 weeks before UR7).

## Phase F: widgets, side stack W (#2, #3)

Branches `widgets/01-lane-widgets` and `widgets/02-burn-down`. Both need a brainstorm first; the tickets are one
line each.

Open questions to settle in the brainstorm:
- Where a widget lives: on a lane (a lane slot beside the cards, or a header area) or on the value card it measures.
  #3 says "per business goal", which in this model is a value card, so a widget probably targets a value card or a
  lane.
- The data source: the board's change log is the obvious one (status changes of the value card's linked cards over
  time). History is already worked out from the logs (`src/shared/history.ts`), so the burn-down can be derived, not
  stored.
- What "done" counts as (status roles), the time unit, scope changes (cards added later), and how velocity and the
  estimated date are computed (e.g. the mean of the last N weeks, with a range).
- Rendering at each zoom level and the performance budget; who may add a widget (board EDITOR?); MCP tools.

W1 proves the model with one simple widget (e.g. a counter of cards per status in the lane); W2 adds the burn-down.
Size: W1 1 week, W2 1 week, after the brainstorm.

**Status: built, waiting for the owner's review.** The owner asked for this to go ahead without the brainstorm. The
questions above are answered in `docs/superpowers/specs/2026-11-14-lane-widgets-design.md` (section 9 lists each
decision taken without the owner); plan `docs/superpowers/plans/2026-11-14-lane-widgets.md`. In short: a widget lives
in the lane header under the goals (`Board.widgets`, four undoable `widget.*` commands, `write`); W1 counts the lane's
cards per status; W2's burn-down is derived from the board log on the server per request (done = role `done`, dropped
out of scope, a card counts as one, velocity per week over the last N = 4 weeks, a fastest-to-slowest-week range); full
at Close and Mid, nothing at Far; MCP `set_widget`, `remove_widget`, `get_burndown`. Both shipped on one branch.

## Phase G: issue trackers, side stack T (#21, #22, #23)

Branches `trackers/01-import-export`, `trackers/02-one-way-sync`, `trackers/03-two-way-sync`, stacked. One design for
all three levels: `<date>-issue-trackers-design.md`.

Decisions for the brainstorm:
- First adapter: GitHub (we use it), then Linear and Jira. A fake provider for all tests.
- Credentials: per board connection, stored server-side in accounts storage on every backend and in
  `migrate-storage`, never sent to the client; who may create a connection (board admin).
- `card.external` (provider, key, URL, versions) and its marker on the front (mirror guard variant).
- The sync runner (T2): polling first (no public URL until hosting), webhooks once hosted. The server stays the only
  writer: sync changes go through the API as an agent actor.
- T3's conflict rule: per-field last write wins, the overwritten value in the change log and a marker on the card.

Status 2026-11-14: design for all three levels written (`docs/superpowers/specs/2026-11-14-issue-trackers-design.md`,
with the decisions taken without the owner); T1 (#21) built on `trackers/01-import-export` (see its "As built in T1").
T2 (#22) and T3 (#23) built on `trackers/02-sync` (see "As built in T2" and "As built in T3"; webhooks wait for
hosting).

Verification: done 2026-11-14. The GitHub adapter was checked against the throwaway repository
a throwaway repository (the owner's own account, approved by the owner): import, export, pull requests,
sync in, sync out and two-way sync all passed, with no code change. Results and GitHub's quirks: the design's "Verified
against GitHub (2026-11-14)". Size: T1 1.5 weeks, T2 1 week, T3 1 week.

## Order

```
A  e2e reliability (#42 first, then #44, #40, #43)
B  link consent (#37)          ─┐ can run in parallel with C
C  mirror guard (#39)          ─┘ must land before E, F, G
D  sign-in hardening (#41)        any time before hosting
E  S1 chains (#18, #19): modes, flags, filter (UR7 built the rest)
F  W1, W2 widgets (#2, #3)        brainstorm can start any time
G  T1 → T2 → T3 trackers (#21, #22, #23)
#5 close now
```

Why this order: A makes every later gate trustworthy and lets a new worktree run e2e at all. B is a real access hole
in shipped code. C has to land before any phase that adds a card mark. E is the smallest feature, and UR7 has already
done most of it. F and G are the largest and need the most product decisions, so their brainstorms can start while
A–E are built.

Total, roughly: 6–7.5 weeks of work. A–D are about 1.5 weeks together.

## Bookkeeping

- Move #42, #44, #43, #37, #39 and #41 to Ready (they have acceptance criteria) so `/nightshift` can take them; add
  #37, #39, #40 and #41 to project board 11 (they have no column yet).
- Give #2 and #3 acceptance criteria after the W brainstorm; until then they stay in Backlog.
- When S1, W and T land, tick their boxes in `docs/superpowers/plans/2026-11-05-canvas-of-boards-roadmap.md`.
