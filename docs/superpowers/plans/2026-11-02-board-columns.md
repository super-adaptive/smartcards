# Board Columns Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn zones into general-purpose columns: each has a name, a description, an icon or uploaded logo and a
tint, can be resized and edited on the board, and its cards move with it.

**Architecture:** The data keeps the `zones` / `zoneId` names. `ZoneDef` gains optional fields, and they are
validated in `validateBoard`. The shared `apply` for `config.update { zones }` shifts cards that follow their
column, so undo, replay and live clients all agree. A new `ColumnHeaders` component draws the header row, tints,
resize handles, "+ Column" button and editor popover in `LaneLayer`. `FarLayer` paints the tints and names.

**Tech Stack:** TypeScript, React, @xyflow/react, lucide-react (new), Vitest, Playwright, bun.

**Spec:** `docs/superpowers/specs/2026-11-02-board-columns-design.md`

## Global Constraints

- Stored names stay `zones`, `ZoneDef`, `zoneId`. The UI text says "column" / "Column" / "No column".
- Tints: `none | slate | blue | teal | green | amber | orange | rose | violet`, at low strength.
- Image: `data:image/(png|jpeg|webp);base64,…`, at most 48 KB of base64, downscaled in the browser to ≤ 96 px. SVG
  is never accepted.
- Minimum column width is 160. A new column is 400 wide and appended at the right.
- p95 frame-time budget at 1,000 cards is unchanged (`e2e/performance.spec.ts` must pass).
- English UI, 24-hour times, no dialogs for meeting gestures.

## Review Focus

- Shrinking a column below its widest card is clamped, so no card ends up in a neighbour's band. Task 4 tests the
  clamp.
- Undoing a column resize puts every card back at its exact `x`. Task 2 tests that the inverse restores positions.
- An image or icon string that a hostile agent sends is refused: an SVG data URL, an oversize data URL,
  `javascript:`, or an unknown icon name. Task 1 tests these.
- Adding the first column to a board full of `zoneId: null` cards assigns them a column, so the "No column" filter
  doesn't swallow the whole board. Task 2 tests this.
- Deleting a column that still holds cards gives an understandable refusal in the editor. Task 4 tests it.

---

### Task 1: Column fields and validation

**Files:** Modify `src/shared/types.ts` (ZoneDef), `src/shared/validate.ts`. Create `src/shared/columns.ts`.
Test `src/shared/validate.test.ts`.

**Interfaces (produces):**
- `ZoneDef` gains `description?: string`, `icon?: string`, `image?: string` and `color?: ColumnTint`.
- `columns.ts` exports:
  - `COLUMN_TINTS: readonly ColumnTint[]`
  - `COLUMN_ICONS: readonly string[]` (Lucide component names, for example `'Users'`)
  - `MAX_IMAGE_CHARS = 48 * 1024`
  - `MIN_COLUMN_W = 160`
  - `NEW_COLUMN_W = 400`
  - `isColumnImage(s: string): boolean`

- [x] Test `column fields are validated`. Each of these produces one error:
  - an unknown icon;
  - a `data:image/svg+xml` image;
  - an image over the limit;
  - icon and image both set;
  - an unknown colour.
  A column with `{icon:'Users', color:'blue', description:'x'}` validates.
- [x] Implement it, then run `bunx vitest run src/shared/validate.test.ts` and expect PASS.

### Task 2: Cards follow their column

**Files:** Modify `src/shared/commands.ts` (`config.update` case). Test `src/shared/commands.test.ts`.

- [x] Tests:
  - **`moving a zone moves its cards`.** With zones a(0,400) and b(400,400) and a card in b at x 450, patching b to
    x 600 puts the card at 650, and applying the inverse puts it back at 450.
  - **`resizing keeps unrelated cards`.** Cards with `zoneId` null don't move.
  - **`the first columns adopt cards`.** A board with no zones and cards at x 100 and 900 gets zones a(0,600) and
    b(600,600), and the cards get a and b.
  - **No card change.** The result's `cardIds` is `[]`, and no card's `updatedAt` changes.
- [x] Implement it inside `config.update`, before the patch is assigned:
  - For each zone id in both the old and the new list where `dx = new.x - old.x ≠ 0`, add `dx` to the `x` of every
    card with that `zoneId`.
  - If the old list was empty and the new one isn't, set each null-zone card's `zoneId` to
    `zoneAt(next, card.x + CARD_W / 2)`.
  - The inverse stays `config.update` with the old zones. That shifts the cards back, but it doesn't un-adopt them,
    which is acceptable: a removal is refused while cards still use the column, so the undo of the adopt must
    include them. To handle that, when cards were adopted, the inverse is a `batch` of `card.move`s back to `null`
    followed by the zones restore.
- [x] Run `bunx vitest run src/shared` and expect PASS.

### Task 3: Agents

**Files:** Modify `src/server/mcp.ts`. Test `src/server/mcp.test.ts`.

- [x] Tests:
  - `create_card` with `column: 'Team A'` resolves the column by name.
  - `set_column {name:'Team B', icon:'Users'}` appends a column at x = the right edge, 400 wide.
  - `set_column {id, color:'teal'}` updates only that field.
  - An invalid icon makes the tool return an error.
- [x] Implement it:
  - Add `column` as an alias of `zone` on `create_card` and `move_card`, through the existing zone resolver.
  - Add the `set_column` tool. It sends one `config.update { zones }` (and `layout` when the content must grow).
  - Use "column" wording in the descriptions.
- [x] Run `bunx vitest run src/server/mcp.test.ts` and expect PASS.

### Task 4: Column header row on the canvas

**Files:**
- Create `src/client/canvas/ColumnHeaders.tsx`, `src/client/canvas/ColumnEditor.tsx`,
  `src/client/canvas/columnIcon.tsx` (name → Lucide component) and `src/client/canvas/imageUpload.ts`
  (`downscaleImage(file: File): Promise<string>`).
- Modify `src/client/canvas/LaneLayer.tsx`, which replaces the `zone-line` / `zone-title` markup with
  `<ColumnHeaders>`.
- Modify `src/client/styles.css`.
- Test `src/client/canvas/ColumnHeaders.test.tsx`.

**Interfaces:** `ColumnHeaders({ board, headerWidth, total, send, getZoom })`.

- [x] Tests (RTL), each by test id:
  1. Every zone renders its name, `title` = its description, and its icon or `<img>`.
  2. With no zones, editors see "+ Column" and viewers see nothing.
  3. "+ Column" sends `config.update` with the new zone appended (x = right edge, width 400).
  4. Dragging a zone's right edge by +100 at zoom 1 sends that zone's width +100 and the next zone's x +100.
  5. Dragging the edge by -1000 clamps to `max(160, widest card extent)`.
  6. The editor's ▶ swaps the order and recomputes x positions in sequence.
  7. Deleting a column with 3 cards shows "Move its 3 cards out first" and sends nothing.
- [x] Implement it:
  - The header row sits at `top: -48px`, 40 px tall.
  - Each tint is a full-height `.column-tint.tint-<color>` at z-index below the cards.
  - The resize handle reuses `useAxisDrag` and shows a guide while dragging.
  - The editor is a popover anchored to the header.
- [x] Run `bunx vitest run src/client/canvas` and expect PASS.

### Task 5: Far zoom, settings, filters and wording

**Files:** Modify:
- `src/client/canvas/FarLayer.tsx` (the `drawLanes` tints and names)
- `src/client/settings/BoardSettings.tsx` (tab "Columns": description, icon and colour inputs)
- `src/client/toolbar/FilterBar.tsx` ("Column" / "No column")
- `src/client/canvas/CardEditor.tsx` (label)
- the related tests

- [x] Update the tests that assert "Zone" / "No zone" text so they expect the new words, then make them pass.
- [x] Run `bun run test` and expect PASS.

### Task 6: End to end and docs

**Files:** Create `e2e/columns.spec.ts`. Modify `docs/superpowers/specs/2026-10-28-smartcards-design.md`
(the Zones section now points to the columns spec), `README.md` if it mentions zones, and `CLAUDE.md` status.

- [x] e2e: on a seeded board, add a column through "+ Column", rename it, pick an icon and a tint, drag a column's
  edge wider (cards in the column to its right move with it), undo with ⌘Z (they move back), then reload and it
  persists.
- [x] Run `bun run e2e` and expect PASS, including `performance.spec.ts`.
