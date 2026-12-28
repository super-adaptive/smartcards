# Phase 2 · Link meaning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every relation and cross-board link reads as a sentence — `B blocks A` — on the line itself, in the picker,
on the card back and in the card editor, read from each card's side (`Blocks A` / `Blocked by B`), and can be reversed.

**Architecture:** A relation type gains an optional inverse name, read through one helper with built-in defaults, so
stored boards need no migration. Two pure helpers in `src/shared/links.ts` produce every phrase and sentence; every
surface uses them. Edge labels are SVG text inside the existing edge components, so React Flow's culling hides them with
their edge. Reversing is one new board command for relations and one new canvas command for links, each one undo step.

**Tech Stack:** TypeScript, React, React Flow (`@xyflow/react`), Vitest, Playwright, bun.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md`, section 2.3. Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (phase 2). Stacked on branch `ur/1-card-faces`.

## Global Constraints

- The arrow points from source to target and the sentence reads source → target: drag B onto A, pick Blocks →
  `B blocks A`, arrow head at A (owner). Stored relations and links keep their `from`/`to`; no data migration.
- Blocking semantics unchanged: `blocks` → the `to` end waits; `needs` → the `from` end waits (`waitingOn`,
  `src/shared/rollup.ts`).
- Built-in inverse names: Blocks / **Blocked by**, Needs / **Needed by**, Relates to / **Relates to**. A custom type
  without an inverse name uses its forward name.
- No bare `←` / `→` glyphs in card or editor text.
- Edge labels: the type's forward name in lower case at the line's midpoint, in the type's colour, at Close and Mid only
  (edges don't exist at Far); a pending link reads `blocks (pending)`.
- Reversing: one undo step; for a cross-board link the consent rule runs again for the board that now receives it.
- The server is the only writer; every change logged with an actor; role checks via `src/server/auth/authorize.ts`.
- p95 frame time < 50 ms in `e2e/performance.spec.ts`, `e2e/performance-canvas.spec.ts` (incl. "with 300 links") and
  `e2e/performance-crowd.spec.ts`, first attempt; never raise a number. (The crowd relation-drop assertion at
  `performance-crowd.spec.ts:80` is a known pre-existing flake — ledger F10 of phase 1; a failure of *that* assertion is
  reported, not "fixed" by retrying.)
- Every change to a card's design runs `e2e/card-faces.spec.ts` (CLAUDE.md rule).
- E2E runs in this worktree use `E2E_PORT_OFFSET=500`. Commit messages end with the `Claude-Session:` trailer.
- UI text in English.

## Review Focus

1. **A board's renamed or custom relation type** ("Depends on" without an inverse) — card text reads `Depends on A` /
   `Depends on B` from the other side; nothing shows `undefined`; test in Task 1 and Task 2.
2. **Long card titles in the picker** — sentences truncate with an ellipsis inside the picker's width and keep their key
   hint visible; test in Task 3.
3. **Overlapping labels** on two lines between the same pair of cards (B blocks A and A relates to B) — labels don't sit
   on top of each other (offset along the path or per direction); test in Task 4.
4. **Reversing into an existing twin** (B blocks A exists and A blocks B exists; reverse one) — refused with a clear
   409 message, nothing changes; test in Task 5 and Task 6.
5. **Undo after the reversed link was decided by the other board** — the undo is refused with a visible notice instead
   of silently overwriting the decision; test in Task 6.

---

### Task 1: Inverse names and sentence helpers

**Files:**
- Modify: `src/shared/types.ts:35-40` (`RelationTypeDef`), `src/shared/defaults.ts:21-23`, `src/shared/links.ts:38-40`
  (`LINK_TYPES`), `src/shared/validate.ts:~94` (relation type checks),
  `src/client/settings/BoardSettings.tsx:546-596` (`RelationTypesTab`)
- Test: `src/shared/links.test.ts`, `src/shared/validate.test.ts`, `src/client/settings/BoardSettings.test.tsx`

**Interfaces:**
- Produces:
  - `RelationTypeDef.inverse?: string`
  - `inverseNameOf(type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>): string` in `src/shared/links.ts` —
    `type.inverse` if set and non-blank; else the built-in inverse for ids `blocks`/`needs`/`relates-to` *only when the
    name is the default name* (a renamed built-in falls back to its own name); else `type.name`.
  - `relationPhrase(type, side: 'from' | 'to'): string` — `type.name` for the source side, `inverseNameOf(type)` for the
    target side (e.g. `Blocks`, `Blocked by`).
  - `linkSentence(type, fromTitle: string, toTitle: string): string` — `` `${fromTitle} ${type.name.toLowerCase()} ${toTitle}` ``.
  - `edgeLabel(type, pending: boolean): string` — `type.name.toLowerCase()` plus ` (pending)` when pending.

- [x] **Step 1: Write the failing tests**

```ts
test('built-in types read both ways', () => {
  const [blocks, needs, relates] = DEFAULT_RELATION_TYPES;
  expect(relationPhrase(blocks, 'from')).toBe('Blocks');
  expect(relationPhrase(blocks, 'to')).toBe('Blocked by');
  expect(relationPhrase(needs, 'to')).toBe('Needed by');
  expect(relationPhrase(relates, 'to')).toBe('Relates to');
});
test('a custom type without an inverse uses its own name', () => {
  expect(inverseNameOf({ id: 'dep', name: 'Depends on' })).toBe('Depends on');
});
test('a renamed built-in falls back to its own name; an explicit inverse wins', () => {
  expect(inverseNameOf({ id: 'blocks', name: 'Stops' })).toBe('Stops');
  expect(inverseNameOf({ id: 'dep', name: 'Depends on', inverse: 'Depended on by' })).toBe('Depended on by');
});
test('a link reads as a sentence and labels its line', () => {
  expect(linkSentence(DEFAULT_RELATION_TYPES[0], 'B', 'A')).toBe('B blocks A');
  expect(edgeLabel(DEFAULT_RELATION_TYPES[0], true)).toBe('blocks (pending)');
});
test('LINK_TYPES carry the inverse names', () => { /* inverseNameOf(LINK_TYPES[0]) === 'Blocked by' */ });
```
`validate.test.ts`: a relation type with `inverse: '   '` or a non-string inverse is invalid (`invalid` message names the
type); `inverse` absent is valid. Settings test: the Relation types tab shows an "Inverse name" input per type; typing
"Depended on by" and saving sends `config.update` with `relationTypes[i].inverse === 'Depended on by'`; an emptied input
removes the key.

- [x] **Step 2: Run them to see them fail**

Run: `bunx vitest run src/shared/links.test.ts src/shared/validate.test.ts src/client/settings`
Expected: FAIL (helpers not exported; no inverse field).

- [x] **Step 3: Implement** the field, the defaults (`inverse` on the three built-ins), `LINK_TYPES` (copied from the
defaults, so it carries them), the validation, the helpers, and the settings input (placeholder: the forward name).

- [x] **Step 4: Run the tests** — `bunx vitest run src/shared src/client/settings` — Expected: PASS.

- [x] **Step 5: Commit** — `✨ feat(shared): relation types read both ways`

### Task 2: Cards read from their own side

**Files:**
- Modify: `src/client/canvas/CardBack.tsx:58,108-122`, `src/client/canvas/CardEditor.tsx:~290-340` (links section),
  `:735-790` (relations section), `src/client/canvas/LinkRequests.tsx` (its `typeName` → sentence)
- Test: `src/client/canvas/CardBack.test.tsx`, `src/client/canvas/CardEditor.test.tsx`,
  `src/client/canvas/LinkRequests.test.tsx`, `e2e/relations.spec.ts`, `e2e/card-faces.spec.ts`

**Interfaces:**
- Consumes: `relationPhrase`, `linkSentence` (Task 1).

- [x] **Step 1: Write the failing tests**

```ts
test('the back says what this card does and what is done to it', () => {
  /* board: B blocks A. Back of B: 'Blocks A'. Back of A: 'Blocked by B'. textContent has no '←' or '→'. */
});
test('a custom type without inverse reads its own name from both sides', () => { /* 'Depends on A' / 'Depends on B' */ });
test('the editor groups relations and links by phrase from this card’s side', () => {
  /* editor of A lists 'Blocked by' → B (row has the other card's title and status dot, Remove still works);
     the cross-board link row reads 'Blocked by <title> · <board>'; no '.cm-rel-dir' arrow glyphs remain */
});
test('a link request reads as a sentence', () => { /* 'Plan blocks Launch' with board titles as today */ });
```
`e2e/relations.spec.ts`: after drawing B → A and picking Blocks, A's back reads `Blocked by B` and B's back `Blocks A`.
`e2e/card-faces.spec.ts`: the guard still passes (the back text changed).

- [x] **Step 2: Run them to see them fail** — `bunx vitest run src/client/canvas` — Expected: FAIL on the new texts.

- [x] **Step 3: Implement** with the helpers; the editor's per-type fieldsets become per-phrase groups ("Blocks",
"Blocked by", …) so a card that both blocks and is blocked shows two groups.

- [x] **Step 4: Run** `bunx vitest run src/client/canvas` and
`E2E_PORT_OFFSET=500 bunx playwright test e2e/relations.spec.ts e2e/card-faces.spec.ts e2e/links.spec.ts --project=chromium --project=access`
— Expected: PASS (update older assertions that read `← Blocks` / `Blocks →`).

- [x] **Step 5: Commit** — `✨ feat(client): cards read their relations as sentences from their own side`

### Task 3: The picker offers sentences

**Files:**
- Modify: `src/client/canvas/RelationPicker.tsx`, `src/client/canvas/BoardOverlays.tsx:143-152`,
  `src/client/canvas/useLinkActions.ts:23-100`, `src/client/styles.css` (picker row ellipsis)
- Test: `src/client/canvas/RelationPicker.test.tsx`, `src/client/canvas/useLinkActions.test.tsx`, `e2e/relations.spec.ts`,
  `e2e/links.spec.ts`

**Interfaces:**
- Consumes: `linkSentence` (Task 1).
- Produces: `RelationPicker` props gain `fromTitle: string` and `toTitle: string` (required); each option's label is
  `linkSentence(type, fromTitle, toTitle)`; keys from `pickerKeys` unchanged.

- [x] **Step 1: Write the failing tests**

```ts
test('each option is the sentence the link will make', () => {
  /* fromTitle 'B', toTitle 'A': buttons read 'B blocks A', 'B needs A', 'B relates to A' with kbd B, N, R */
});
test('a long title is cut with an ellipsis and the key stays visible', () => {
  /* fromTitle 60 chars: option has class with text-overflow ellipsis, the kbd element is present, title attr = full sentence */
});
```
e2e: in `relations.spec.ts` the picker after B → A shows `B blocks A`; in `links.spec.ts` the cross-board picker shows the
sentence with both titles.

- [x] **Step 2: Run them to see them fail** — `bunx vitest run src/client/canvas/RelationPicker.test.tsx` — FAIL.
- [x] **Step 3: Implement**; both callers pass the cards' titles (the relation picker from the board's cards, the link
picker from both boards' cards).
- [x] **Step 4: Run** the unit tests and
`E2E_PORT_OFFSET=500 bunx playwright test e2e/relations.spec.ts e2e/links.spec.ts --project=chromium --project=access` — PASS.
- [x] **Step 5: Commit** — `✨ feat(client): the link picker offers the sentence it will make`

### Task 4: Labels on the lines

**Files:**
- Create: `src/client/canvas/EdgeLabel.tsx`
- Modify: `src/client/canvas/RelationEdge.tsx`, `src/client/canvas/LinkEdge.tsx`, `src/client/styles.css`
- Test: `src/client/canvas/RelationEdge.test.tsx` (create), `src/client/canvas/LinkEdge.test.tsx`,
  `e2e/relations.spec.ts`, `e2e/links.spec.ts`, performance specs

**Interfaces:**
- Consumes: `edgeLabel` (Task 1); `getBezierPath`'s `[path, labelX, labelY]`.
- Produces: `EdgeLabel({ x, y, text, color, testId }: { x: number; y: number; text: string; color: string; testId: string })`
  — an SVG `<text>` (no HTML portal), centred, with a background halo (`paint-order: stroke` and a white stroke) so it
  reads over lines and lanes; `pointer-events: none`. Test ids `relation-label-<relationId>` and `link-label-<linkId>`.

- [x] **Step 1: Write the failing tests**

```ts
test('a relation line carries its verb at the midpoint in the type colour', () => {
  /* render RelationEdge with blocks: getByTestId('relation-label-r1') text 'blocks', fill '#d64545', x/y equal labelX/labelY */
});
test('a pending link reads "(pending)"', () => { /* LinkEdge pending: 'blocks (pending)' */ });
test('two lines between the same two cards keep their labels apart', () => {
  /* B blocks A and A relates to B: the two labels' y (or x) differ by at least the label height */
});
```
e2e: `relations.spec.ts` — after B → A Blocks, `relation-label-*` reads `blocks` and is visible at Close and Mid, and no
label is in the DOM at Far. `links.spec.ts` — a pending link's label reads `… (pending)`.

- [x] **Step 2: Run them to see them fail** — FAIL (no label element).
- [x] **Step 3: Implement** `EdgeLabel` and render it inside both edges' `<g>`; separate labels of parallel or opposite
lines between the same pair by offsetting along the path (e.g. at 40 % / 60 % instead of 50 %) — the edge data gets a
`labelAt` fraction computed where edges are built (`useCardNodes.ts:333-350`, `src/client/canvas/links.ts`).
- [x] **Step 4: Run** the unit tests, the e2e above, then the budgets:
`E2E_PORT_OFFSET=500 bunx playwright test e2e/performance.spec.ts e2e/performance-canvas.spec.ts e2e/performance-crowd.spec.ts --project=chromium`
— Expected: PASS, p95 < 50 ms first attempt; report the worst p95 per spec, before and after (run once on the task's base
for the "before").
- [x] **Step 5: Commit** — `✨ feat(client): every line says what it means`

### Task 5: Reverse a relation

**Files:**
- Modify: `src/shared/types.ts:241-242` (commands), `src/shared/commands.ts:600-628`,
  `src/shared/boardTypes/main.ts` (allowed commands) and `COMMAND_OWNER` in `src/shared/boardTypes/registry.ts`, `src/shared/permissions.ts` (`boardCommandAction`: `write`),
  `src/client/canvas/CardEditor.tsx` (relation rows), `src/server/mcp/schema.ts:207-225`, `src/server/mcp/boardTools.ts:271-286`
- Test: `src/shared/commands.test.ts`, `src/shared/permissions.test.ts`, `src/client/canvas/CardEditor.test.tsx`,
  `src/server/mcp.test.ts`, `e2e/relations.spec.ts`

**Interfaces:**
- Produces: board command `{ type: 'relation.reverse'; relationId: Id }` — swaps `from` and `to` of that relation, same
  id and type; its inverse is the same command; 404 for an unknown relation; 409 `conflict` when a relation of the same
  type already runs the other way. MCP tool `reverse_relation { board, relation }` returning `{ relation, url }`.

- [x] **Step 1: Write the failing tests**

```ts
test('reversing swaps the ends and undoing swaps them back', () => {
  /* B blocks A → apply relation.reverse → A blocks B (same id); apply the logged inverse → B blocks A */
});
test('reversing into an existing twin is refused', () => { /* A blocks B exists too: 409, board unchanged */ });
test('a viewer may not reverse', () => { /* boardCommandAction('relation.reverse') === 'write' */ });
test('the editor offers Reverse on each relation row', () => { /* click 'Reverse' → run called with relation.reverse */ });
test('MCP reverse_relation reverses and returns the relation', () => { /* … */ });
```
e2e (`relations.spec.ts`): reverse from the editor → the arrow head moves to the other card, the label stays `blocks`,
A's back now reads `Blocks B`; ⌘Z restores.

- [x] **Step 2: Run them to see them fail** — FAIL (unknown command).
- [x] **Step 3: Implement** the command in the shared apply (both board types that allow relations allow it), the role
mapping, the editor button (`Reverse`, beside Remove, hidden when the role can't write) and the MCP tool.
- [x] **Step 4: Run** `bunx vitest run src/shared src/client/canvas src/server` and
`E2E_PORT_OFFSET=500 bunx playwright test e2e/relations.spec.ts --project=chromium` — PASS.
- [x] **Step 5: Commit** — `✨ feat: reverse a relation in one step`

### Task 6: Reverse a cross-board link

**Files:**
- Modify: `src/shared/canvas.ts:90-108` (canvas commands), `src/shared/links.ts` (`applyLinkCommand`, `checkNew`,
  consent), `src/shared/permissions.ts`, `src/server/auth/authorize.ts` (if link commands are mapped there),
  `src/client/canvas/CardEditor.tsx` (link rows), `src/server/mcp/linkSchema.ts`, `src/server/mcp/linkTools.ts`
- Test: `src/shared/links.test.ts`, `src/server/links.test.ts`, `src/server/mcp.links.test.ts`,
  `src/client/canvas/CardEditor.test.tsx`, `e2e/links.spec.ts` (access project)

**Interfaces:**
- Produces: canvas command `{ type: 'link.reverse'; linkId: Id; via: 'from' | 'to' }` — the link's ends swap and the
  consent rule runs as for a new link asked from `via` (same id kept; `state`, `approval`, `askedFrom`, `decidedBy`
  recomputed exactly as `checkNew` would for the swapped link; an active link may become pending). Needs: the actor may
  write the board at `via`. Refused 409 when a live link of the same type already runs the other way. Its logged inverse
  restores the original link exactly (ends, state, approval, askedFrom, decidedBy) and is refused 409 if the link
  changed since (decided, removed) — the same "expected" guard the PR 3/8 undo paths use. MCP `reverse_link { canvas?, link, via? }`.

- [x] **Step 1: Write the failing tests**

```ts
test('an editor of both boards reverses an active link and it stays active', () => { /* … */ });
test('reversing towards a board with incomingLinks "admin" makes the link pending there', () => {
  /* state 'pending', approval 'admin', askedFrom === via */
});
test('undo restores the original link with its state and decider', () => { /* … */ });
test('undo after the other board decided the reversed link is refused', () => { /* 409; link unchanged */ });
test('reversing into a live opposite twin is refused', () => { /* 409 */ });
test('a viewer of the via board may not reverse', () => { /* 403 */ });
```
Editor: each link row has `Reverse` (hidden without write on the card's board). e2e (`links.spec.ts`, access project):
reverse a link between two boards; its label and arrow flip on both boards live; the other board sees a pending request
when its setting asks for approval; ⌘Z restores; after the other board approves, ⌘Z shows the refusal in the canvas notice.

- [x] **Step 2: Run them to see them fail** — FAIL.
- [x] **Step 3: Implement** in the shared link apply, logged once in the canvas log like other link steps, live on both
boards; editor button; MCP tool.
- [x] **Step 4: Run** `bunx vitest run src/shared src/client/canvas`, `bun test` for the touched server suites, and
`E2E_PORT_OFFSET=500 bunx playwright test e2e/links.spec.ts --project=access` — PASS.
- [x] **Step 5: Commit** — `✨ feat: reverse a cross-board link, asking again where needed`

### Task 7: Docs, demo and gate

**Files:**
- Modify: `CLAUDE.md` ("Status": phase 2 built, one paragraph wrapped at ~120 columns),
  `docs/superpowers/specs/2026-11-08-cross-board-relations-design.md` ("As built in UR2": inverse names, sentences,
  labels, `link.reverse` and its consent rule), `docs/superpowers/specs/2026-11-10-user-review-design.md` (mark 2.3
  built, note any call made during the phase), `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (tick phase 2)
- Create: `e2e/demo/link-meaning.demo.ts`

- [x] **Step 1:** Demo (pattern of `e2e/demo/links.demo.ts`): draw B → A, picker sentences, the label on the line, both
  card backs, reverse, a cross-board link going pending after reversal. `E2E_PORT_OFFSET=500 bun run demo link-meaning`
  → `demo-output/link-meaning.mp4` (1440×1080).
- [x] **Step 2:** Full gate: `bun run lint && bun run typecheck && TEST_POSTGRES_URL=postgres://postgres@localhost:55432/sa_test bun run test && bun run build && E2E_PORT_OFFSET=500 bun run e2e`, then the production perf check as in phase 1 (`performance`, `performance-canvas`, `performance-crowd`). Expected: green; worst p95 reported; the known crowd flake (F10) reported separately if it fires.
- [x] **Step 3: Commit** — `📝 docs: link meaning as built, demo`
