# Phase 1 · Card faces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing on a card's front shows mirrored on its back; clones and their source cards carry one compact,
clickable location chip (link icon + where), on the front and the back.

**Architecture:** The flip keeps its two faces, but the front face is hidden once the card is turned, and every mark
lives inside the face that shows it (no more chips hanging 9 px outside the card). One chip component serves the
clone's location and the source's "where else", on both faces; its location is a button that asks a canvas-level
jump function (a React context provided by `CanvasView`) to bring the other card into view.

**Tech Stack:** React, React Flow (`@xyflow/react`), `lucide-react` (`Link` icon), Vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md`, section 2.2 "Clone marks". Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (phase 1).

## Global Constraints

- Nothing rendered on the front of a card may be shown, mirrored or not, while the card shows its back (owner).
- Every change to a card's design runs the mirror guard (`e2e/card-faces.spec.ts`); `CLAUDE.md` says so.
- Meeting gestures stay: ⌥-click toggles Done, ⌃-click opens the status pop-up, on a clone and on its chip too.
- Marks never take a click except the location button itself (PR9-RF6 keeps holding for everything else).
- Jumps animate 400 ms, instant with reduced motion (as view jumps do).
- p95 frame time < 50 ms in `e2e/performance-clones.spec.ts` and `e2e/performance.spec.ts`, first attempt.
- Keep the test ids other specs use: `clone-mark-<cardId>` (the clone's chip), `also-on-<cardId>` (the source's chip),
  `clone-foot-<cardId>` is retired (its text moves into the chip).
- UI text in English.

## Review Focus

1. **Long titles** ("Network & Fleet Modernisation · Warehouse automation") — the chip truncates with an ellipsis inside
   the card width and carries the full text in its `title`; test in Task 2.
2. **A location whose other end isn't drawn** (board outside the 64 live subscriptions, or the clone's host frame far
   away) — the jump still brings the board's frame into view and focuses it, it never does nothing; test in Task 4.
3. **Modifier clicks on the chip** — ⌥-click and ⌃-click on the location reach the card's gestures, only a plain click
   jumps; test in Task 4.
4. **Mid zoom** — at Mid the chip shows the link icon only (no text, no button), at Close the full chip; a clone stays
   recognisable at both; test in Task 2.
5. **Many clones** (source cloned onto 4 boards) — the source chip reads `🔗 <first> +3`, opens a small list on click
   that Esc closes and that never needs a dialog; test in Task 4.

---

### Task 1: Hide the front face when flipped, and guard it

**Files:**
- Modify: `src/client/styles.css:772-802` (flip rules), `src/client/styles.css:1563-1600` (`.clone-mark`, `.also-on`)
- Create: `e2e/card-faces.spec.ts`
- Test: `e2e/card-faces.spec.ts`, existing `e2e/visuals.spec.ts` ("a flipped card shows an opaque back…")

**Interfaces:**
- Produces: `e2e/card-faces.spec.ts` with an exported-in-file helper `expectNoFrontOnBack(page, cardTestId)` that later
  tasks' tests and future card changes reuse; the variants seeded at the top of the spec (Task 2–4 add assertions there).

- [x] **Step 1: Write the failing guard**

`e2e/card-faces.spec.ts` (chromium project, no login, seeded through REST like the no-login tests in
`e2e/clones.spec.ts`): one canvas with two boards `owner` and `host`; on `owner` a plain card, a value card, a card of a
custom type if the fixture type is available (else skip that variant with a reason), a card cloned onto `host`; on
`host` the clone, and a clone whose source is deleted (placeholder). For each variant:

```ts
test.describe('nothing on the front shows on the back', () => {
  for (const variant of VARIANTS) {
    test(variant.name, async ({ page }) => {
      await openCanvas(page);
      await page.getByTestId(variant.front).click();            // flips
      await expect(page.getByTestId(variant.back)).toBeVisible();
      await expectNoFrontOnBack(page, variant.front);
    });
  }
});
```

`expectNoFrontOnBack` waits for the flip to end (poll until `.card-inner.flipped` has no running animation, no fixed
sleep), then asserts:
- `getComputedStyle(front).visibility === 'hidden'` and no descendant of the front face has computed visibility
  `visible`;
- sampling `document.elementFromPoint` on a 12 × 8 grid over the card's box grown by 12 px on every side, no hit is the
  front face or inside it.

The placeholder variant has no back (it doesn't flip); its test asserts that clicking it does not flip and is listed
as such.

- [x] **Step 2: Run it to see it fail**

Run: `bunx playwright test e2e/card-faces.spec.ts --project=chromium`
Expected: FAIL on the clone and source variants (front visibility is `visible`; hits on the overhanging chips).

- [x] **Step 3: Implement the fix in `src/client/styles.css`**

The front face gets `visibility: hidden` when `.card-inner.flipped`, switched at the flip's midpoint (transition delay
200 ms of the 400 ms turn, both ways); reduced motion switches at once. `.clone-mark` and `.also-on` no longer hang
outside the card (`top: -9px` / `bottom: -9px` go; Task 2 and 3 give them their new place inside the face).

- [x] **Step 4: Run the guard and the existing visual test**

Run: `bunx playwright test e2e/card-faces.spec.ts e2e/visuals.spec.ts --project=chromium`
Expected: PASS. The visuals test still finds `card-back-b` at the centre.

- [x] **Step 5: Commit**

```bash
git add src/client/styles.css e2e/card-faces.spec.ts
git commit -m "🐛 fix(client): a flipped card never shows its front, mirrored or not"
```

### Task 2: The clone's location chip, on both faces

**Files:**
- Create: `src/client/canvas/CloneChip.tsx`
- Modify: `src/client/canvas/clones.ts:224-232` (`cloneMarkText`), `src/client/canvas/CardNode.tsx:155-161` (back),
  `:323-340` (mark), `:381` (foot), `src/client/canvas/CardBack.tsx:25`, `src/client/styles.css` (chip styles)
- Test: `src/client/canvas/CardNode.test.tsx`, `src/client/canvas/clones.test.ts`, `e2e/card-faces.spec.ts`

**Interfaces:**
- Consumes: `CloneNodeData` (`ownerTitle`, `laneTitle`, `of: { boardId, cardId }`) from `CardNode.tsx:61`.
- Produces:
  - `cloneMarkText(view): { title: string; location: string }` — `location` is `"<owner> · <lane>"`, or `"<owner>"`
    when the lane is unknown (replaces `footer`).
  - `CloneLocationChip({ cardId, location, title, target, side, detail }: { cardId: Id; location: string; title:
    string; target: CardTarget; side: 'front' | 'back'; detail: 'icon' | 'full' })` in `CloneChip.tsx`; test id
    `clone-mark-<cardId>` on the front, `clone-mark-<cardId>-back` on the back. Task 4 makes `target` clickable.
  - `CardTarget = { boardId: Id; cardId: Id }` (exported from `CloneChip.tsx` until Task 4 moves it).
  - `CardBack` takes an optional `marks?: ReactNode`, rendered at the bottom of the back.

- [x] **Step 1: Write the failing tests**

`clones.test.ts`:
```ts
test('a clone location names the board and lane, or the board alone', () => {
  expect(cloneMarkText({ ownerTitle: 'SmartCards', laneTitle: 'Publish' }).location).toBe('SmartCards · Publish');
  expect(cloneMarkText({ ownerTitle: 'SmartCards', laneTitle: null }).location).toBe('SmartCards');
});
```
`CardNode.test.tsx` (close zoom, clone data as in the existing clone tests at `:120`):
```ts
test('a clone shows the link icon in front of its location, inside the card', () => {
  const chip = screen.getByTestId('clone-mark-k1');
  expect(chip.textContent).toBe('Payments · Lane A');
  expect(chip.querySelector('svg.lucide-link')).not.toBeNull();     // icon first
  expect(chip.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  expect(screen.queryByTestId('clone-foot-k1')).toBeNull();
});
test('at mid zoom a clone shows the icon only', () => { /* lod 'mid': chip has the svg and no text */ });
test('a long location keeps its full text in the title', () => {
  /* ownerTitle 'Network & Fleet Modernisation', laneTitle 'Warehouse automation':
     chip.getAttribute('title') contains both, chip has class 'clone-chip' (ellipsis in CSS) */
});
test('a flipped clone shows the same chip on its back', () => { /* flipped: getByTestId('clone-mark-k1-back') */ });
```
`e2e/card-faces.spec.ts`: in the clone variant, after the flip, `clone-mark-<id>-back` is visible and its text equals
the front chip's; `expectNoFrontOnBack` still passes.

- [x] **Step 2: Run them to see them fail**

Run: `bunx vitest run src/client/canvas/clones.test.ts src/client/canvas/CardNode.test.tsx`
Expected: FAIL (`location` undefined; no svg; `clone-foot-k1` present).

- [x] **Step 3: Implement**

`cloneMarkText` returns `location`. `CloneLocationChip` renders `<Link aria-hidden size={11}/>` then the text (text
only when `detail === 'full'`), class `clone-chip`, single line with ellipsis, full text in `title`, inside the face at
the bottom-left (where `clone-foot` was). `CardNode` renders it in place of both the `⧉` mark and `clone-foot`
(`detail` follows `showClose`), and passes it to `LiveCardBack` → `CardBack marks`. The released and gone-placeholder
marks keep their text but move inside the face as well.

- [x] **Step 4: Run the tests**

Run: `bunx vitest run src/client/canvas` then `bunx playwright test e2e/card-faces.spec.ts e2e/clones.spec.ts --project=chromium --project=access`
Expected: PASS (update assertions in `e2e/clones.spec.ts` that read the old `⧉` or `clone-foot` text).

- [x] **Step 5: Commit**

```bash
git add src/client/canvas/CloneChip.tsx src/client/canvas/clones.ts src/client/canvas/clones.test.ts src/client/canvas/CardNode.tsx src/client/canvas/CardNode.test.tsx src/client/canvas/CardBack.tsx src/client/styles.css e2e/card-faces.spec.ts e2e/clones.spec.ts
git commit -m "✨ feat(client): a clone's location chip, link icon first, on both faces"
```

### Task 3: The source card's chip replaces "Also on…"

**Files:**
- Modify: `src/client/canvas/CloneChip.tsx`, `src/client/canvas/CardNode.tsx:173-181` (`AlsoOn` goes), `src/client/canvas/clones.ts`
- Test: `src/client/canvas/clones.test.ts`, `src/client/canvas/CardNode.test.tsx`, `e2e/card-faces.spec.ts`

**Interfaces:**
- Consumes: `ClonedOn { boardId; cloneId }` (`clones.ts:27`), `LinksContext.boardTitleOf`.
- Produces:
  - `clonedOnText(titles: readonly string[]): string` in `clones.ts` — `'Test'`, `'Test +2'` (first title in the
    order given, which is the hosts' order from `clonedOnMap`).
  - `ClonedOnChip({ cardId, hosts, side, detail }: { cardId: Id; hosts: readonly ClonedOn[]; side: 'front' | 'back';
    detail: 'icon' | 'full' })`; test ids `also-on-<cardId>` / `also-on-<cardId>-back`; `title` lists every board
    (`"Also on Test, Ops, Finance"`).

- [x] **Step 1: Write the failing tests**

```ts
test('the source chip names one host, or the first and how many more', () => {
  expect(clonedOnText(['Test'])).toBe('Test');
  expect(clonedOnText(['Test', 'Ops', 'Finance'])).toBe('Test +2');
});
test('a source card shows a link chip, not an "Also on" bar', () => {
  /* clonedOn = [{boardId:'test',cloneId:'x'}], titles: test -> 'Test':
     getByTestId('also-on-c1').textContent === 'Test', has svg.lucide-link, title === 'Also on Test' */
});
test('a flipped source card shows the chip on its back', () => { /* also-on-c1-back */ });
```
`e2e/card-faces.spec.ts` source variant: `also-on-<id>-back` visible after the flip, guard passes.

- [x] **Step 2: Run them to see them fail**

Run: `bunx vitest run src/client/canvas/clones.test.ts src/client/canvas/CardNode.test.tsx`
Expected: FAIL (`clonedOnText` not exported; text is "Also on Test").

- [x] **Step 3: Implement** `clonedOnText` and `ClonedOnChip` (same look and placement as `CloneLocationChip`), used on
the front and passed into the back's `marks`; remove `AlsoOn` and `.also-on`'s bar styles.

- [x] **Step 4: Run the tests**

Run: `bunx vitest run src/client/canvas` then `bunx playwright test e2e/card-faces.spec.ts e2e/clones.spec.ts --project=chromium --project=access`
Expected: PASS (update `e2e/clones.spec.ts` assertions on "Also on …" text to the chip text or its `title`).

- [x] **Step 5: Commit**

```bash
git add src/client/canvas/CloneChip.tsx src/client/canvas/clones.ts src/client/canvas/clones.test.ts src/client/canvas/CardNode.tsx src/client/canvas/CardNode.test.tsx src/client/styles.css e2e/card-faces.spec.ts e2e/clones.spec.ts
git commit -m "✨ feat(client): source cards carry the same link chip as their clones"
```

### Task 4: Click a location to jump there

**Files:**
- Create: `src/client/canvas/cardJump.ts`, `src/client/canvas/cardJump.test.ts`
- Modify: `src/client/canvas/CloneChip.tsx`, `src/client/canvas/CanvasView.tsx` (provide the context; reuse its view
  jump animation and `setCenter` path near `:1473`)
- Test: `src/client/canvas/cardJump.test.ts`, `src/client/canvas/CardNode.test.tsx`, `e2e/card-faces.spec.ts`

**Interfaces:**
- Consumes: `CardTarget` (Task 2), `ClonedOn` (Task 3), the frames' rects and node positions `CanvasView` already holds.
- Produces:
  - `CardJumpContext = createContext<(target: CardTarget) => void>(() => {})` in `cardJump.ts` (`CardTarget` moves here).
  - `planCardJump(target: CardTarget, where: { cardCentre: XY | null; frame: Rect | null }, zoom: number):
    { type: 'center'; x: number; y: number; zoom: number } | { type: 'fit'; rect: Rect } | null` — centre on the card
    at `max(zoom, PRESET_ZOOM.close)` (`src/client/canvas/zoom.ts:7`) when its node position is known; else fit the board's frame; `null` when the board
    isn't on the canvas.
  - Clone → source: `target = clone.of`. Source → clone: `target = { boardId: host.boardId, cardId: host.cloneId }`;
    with several hosts the chip opens a list (one button per host) first.

- [x] **Step 1: Write the failing tests**

`cardJump.test.ts`:
```ts
test('a known card is centred, at least at close zoom', () => {
  expect(planCardJump(t, { cardCentre: { x: 500, y: 300 }, frame: r }, 0.3))
    .toEqual({ type: 'center', x: 500, y: 300, zoom: PRESET_ZOOM.close });
});
test('a card that is not drawn brings its board frame into view', () => {
  expect(planCardJump(t, { cardCentre: null, frame: r }, 1)).toEqual({ type: 'fit', rect: r });
});
test('a board that is not on the canvas plans nothing', () => {
  expect(planCardJump(t, { cardCentre: null, frame: null }, 1)).toBeNull();
});
```
`CardNode.test.tsx` (with a `CardJumpContext` spy):
```ts
test('a plain click on a clone location jumps to its source', () => { /* spy called with {boardId:'owner',cardId:'c9'} */ });
test('an ⌥-click or ⌃-click on the location reaches the card, not the jump', () => {
  /* fireEvent.click(chipButton, { altKey: true }) -> spy not called, run called with the done toggle */
});
test('a source with several clones lists them, and Esc closes the list', () => { /* 4 hosts: 'Test +3', click -> 4 buttons, Escape -> none */ });
```
`e2e/card-faces.spec.ts`: clicking the clone's location centres the source card (its box is within the viewport and
the owner board is focused); clicking the source chip centres the clone; with reduced motion the jump is instant.

- [x] **Step 2: Run them to see them fail**

Run: `bunx vitest run src/client/canvas/cardJump.test.ts src/client/canvas/CardNode.test.tsx`
Expected: FAIL (module not found; no button).

- [x] **Step 3: Implement** `planCardJump` and the context; in `CloneChip` the location becomes a
`<button className="nodrag nopan">` (the rest of the chip keeps `pointer-events: none`) that on a click without
⌥/⌃/⌘/⇧ calls the jump and stops propagation, and otherwise lets the event through; `CanvasView` provides the context,
focuses the target board, selects the card and runs the planned move with the view-jump animation.

- [x] **Step 4: Run the tests**

Run: `bunx vitest run src/client/canvas` then `bunx playwright test e2e/card-faces.spec.ts e2e/clones.spec.ts e2e/gestures.spec.ts --project=chromium --project=access`
Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/client/canvas/cardJump.ts src/client/canvas/cardJump.test.ts src/client/canvas/CloneChip.tsx src/client/canvas/CanvasView.tsx src/client/canvas/CardNode.test.tsx e2e/card-faces.spec.ts
git commit -m "✨ feat(client): click a clone's location to jump to the other card"
```

### Task 5: Docs, demo and gate

**Files:**
- Modify: `CLAUDE.md` ("Rules": the mirror rule; "Status": phase 1 built),
  `docs/superpowers/specs/2026-11-09-linked-clones-design.md` (an "As built in UR1" section: chips, jump, mirror fix),
  `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (tick phase 1)
- Create: `e2e/demo/card-faces.demo.ts`

- [x] **Step 1:** Add to `CLAUDE.md` "Rules": "Nothing on a card's front may show on its back: every change to a card's
  design runs `e2e/card-faces.spec.ts`, and a new card mark adds its variant there."
- [x] **Step 2:** Write the demo (pattern of `e2e/demo/clones.demo.ts`): flip a source and a clone, show the chips on
  both faces, jump clone → source → clone. Run `bun run demo card-faces`; expected: a 1440×1080 video in the demo
  output folder.
- [x] **Step 3:** Full gate: `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e`, then
  the production perf check from `CLAUDE.md`. Expected: all green, performance specs first attempt.
- [x] **Step 4: Commit**

```bash
git add CLAUDE.md docs/superpowers e2e/demo/card-faces.demo.ts
git commit -m "📝 docs: card faces as built, mirror rule, demo"
```
