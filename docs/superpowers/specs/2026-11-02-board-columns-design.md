# Board columns (zones grown up)

Status: approved for build on 2026-11-02 (the owner said "continue" on the playback and left the build to Claude).
Calls made by Claude, not by the owner, are marked **(call)**.

## Intent

Sometimes a facilitator needs to show which **team**, **domain** or **project phase** a card belongs to: anything
that's a group, never a status. Columns cross the business-value lanes, so the board becomes a grid with **value as
the rows and the chosen grouping as the columns**. Status stays colour plus badge and never becomes a column.

The check-in still walks **lane by lane, top to bottom**, as it does now (owner). Columns don't change the walk.

## Decisions

- **Zones become columns.** Zones were already vertical regions across all lanes, with membership stored on the
  card, and the owner wants to keep that. There is one concept, and the UI calls it **column** everywhere: settings
  tab, filter group, card editor, MCP descriptions. **(call)** Stored data and commands keep their names
  (`board.zones`, `ZoneDef`, `card.zoneId`, `config.update { zones }`), so existing boards, change logs, saved
  views and agents keep working without a migration.
- **Default is one column.** A board with no zones behaves exactly as today: a single implicit column and no header
  row. Adding the first column shows the header row.
  **(call)** When a board goes from no columns to some, every card without a column gets the column under its
  centre. Otherwise the cards would sit inside a column but count as "No column".
- **Each column has:**
  - `name` (required);
  - an optional `description`, shown as the header's tooltip and in the column editor;
  - an optional **icon**, a name from a bundled set;
  - an optional **image**, an uploaded logo;
  - an optional **background colour**, from a fixed set of soft tints.
  A column has an icon or an image, never both.
- **Icons (call):** every [Lucide](https://lucide.dev) icon (ISC licence, `lucide-react`), stored by its component
  name (`ShoppingCart`, `Building2`). Changed 2026-11-15; it was a fixed set of 62. The server checks a name against
  Lucide's own list (`isColumnIcon` in `src/shared/columns.ts`, built from `lucide-react/dynamic`), so agents can set
  any icon by name. The 62 earlier icons stay the **common set** (`COMMON_COLUMN_ICONS`): imported one by one, so a
  board that uses them draws them at once, and shown in the picker before anything is typed. Any other icon is
  loaded on demand the first time it is drawn (an empty box of the same size until then). Typing in the picker
  searches all icons by the words of their names (`store`, `chart bar`), at most 120 at a time with a note to narrow
  the search past that. Lucide ships no search tags, so there are no synonyms. Board settings' icon list offers the
  common set plus the column's own icon.
- **Icon packs (call, 2026-11-15):** besides Lucide, four packs from [Iconify](https://iconify.design)'s JSON
  packages, bundled with the server so nothing is fetched from outside: Tabler (`tabler`, MIT), Phosphor (`ph`,
  MIT, every weight), Material Design Icons (`mdi`, Apache 2.0) and Simple Icons (`simple-icons`, brand logos,
  CC0; the brands are their owners' trademarks). About 32,000 icons in all.
  - **Stored as** `<pack>:<name>`, the Iconify id (`tabler:building-store`); a bare name is still Lucide.
  - **Checked:** the board's validation, which also runs in the browser, checks only the form (a known pack, a
    kebab-case name), because the name lists are too big to ship to the browser. The server holds the packs: MCP's
    `set_column`, `set_area` and `add_story_column` refuse an icon that doesn't exist, and the new read tool
    `search_icons` finds them. A well-formed id that names nothing, sent over REST, is stored and draws as nothing.
  - **Served:** `GET /api/icons/search?q=&pack=&limit=` (names, ranked exact, then starting with the query, then
    holding it; all four packs when no pack is given; an empty query with a pack lists that pack A to Z) and
    `GET /api/icons/<pack>/<name>.svg` (cached for a day, `Content-Security-Policy: default-src 'none'`). The
    server reads a pack's JSON the first time it is asked for.
  - **Drawn** as a CSS mask over the text colour, so pack icons take the header's colour like Lucide's do (brand
    logos too: one colour, not the brand's).
  - **Picker:** a pack selector next to the search, "All packs" by default. With All packs, a search shows the
    Lucide matches first (at once), then the packs' (from the server, after a 150 ms pause in typing). Choosing a
    pack with nothing typed lists that pack.
- **Images (call):**
  - **Formats and limits.** PNG, JPEG or WebP. SVG is refused because it can carry script.
  - **Downscaling.** The browser scales the upload to at most 96 px on the longest side and re-encodes it as WebP
    (PNG if WebP encoding isn't available).
  - **Storage.** The result is stored inline as a `data:` URL on the column. That avoids new blob storage in four
    backends, and it travels with the board through `migrate-storage`, snapshots and undo.
  - **Server validation.** The server accepts only `data:image/(png|jpeg|webp);base64,` with at most 48 KB of
    base64 per image, and it validates on every write.
  - **Superseded.** This replaces "scaled down on the server" from the conversation.
- **Background tints (call):** `none | slate | blue | teal | green | amber | orange | rose | violet`, drawn at low
  strength across every lane. On this board status *is* colour, so a strong column fill would fight the status
  colours. That is the anti-goal: a column tint must never be confused with a status.
- **Cards follow their column (call).** When a `config.update` changes the zones, every card in a column whose `x`
  moved shifts by the same amount, in every lane. Resizing a column then moves the columns to its right together
  with their cards, and reordering columns moves their cards along. The shift is computed by the shared `apply`, so
  replay, undo (the inverse moves them back) and live clients agree. Moved cards don't count as changed: there are
  no `cardIds` and no `updatedAt` bump. A layout change isn't news for the check-in.
- **Resizable on the canvas.** Drag a column's right edge in the header row. The columns to its right shift, and so
  does the content width when it is needed. The minimum width is 160, and also the width that keeps every card of
  that column inside it. One release sends one `zone.update { width }`, so it is one undo step. While dragging, a guide line
  shows the new edge, and the change lands on release **(call: no live re-layout of cards during the drag)**.
- **No strip without a column (found by the owner in use).** The last column always reaches the lanes' right edge
  (`columnBands`): it is drawn, dropped into and placed into that wide. Its own edge is the lanes' edge, so dragging it
  narrower narrows the lanes in the same undo step, and widening the lanes widens it. A card that has no column (left
  over from an older board) joins the column under it at the next column change.
- **Editing on the board.**
  - A click on a column's header opens a small column editor (a popover, not a dialog) with: name, description,
    icon picker, logo upload or remove, tint swatches, move left or right, and delete.
  - **(call)** Reordering uses the editor's ◀/▶ buttons, not dragging the header, so it stays exact and keyboard
    friendly.
  - Delete is refused while cards are in the column, as now, and the editor names how many.
  - **"+ Column" sits in the toolbar next to "+ Lane"**, for editors only. It was built this way because anything
    above the top lane hides under the toolbar. It appends a 400-wide column at the right, and a board's first column
    spans the whole lane width so every card falls inside it. Adding the first column pans the view down by the
    header row's height, and a board with columns opens with room for it.
  - Board settings ▸ Columns keeps the full list editor (name, description, x and width, icon, colour).
- **Header row.** It is drawn above the top lane, in flow coordinates (y < 0), like today's zone titles. Each column
  header shows its icon or logo (20 px), then its name, on its tint. At Far zoom the canvas draws the tints and the
  column names (no icons), so the room can still see which team is where.
- **Filters.** The "Zone" group becomes "Column", and "No zone" becomes "No column". Nothing else changes.
- **Agents.**
  - `create_card` and `move_card` accept `column` as well as `zone`, by id or exact name.
  - A new MCP tool `set_column` creates or edits a column: id, name, description, icon, image, colour and width.
    A new column is appended at the right.
  - **Per-column commands (added after review):** `zone.add`, `zone.update` (null clears; an icon replaces a logo and the other way round; undo restores only the touched fields), `zone.move` and `zone.remove` are applied to the board as the server has it, so edits made at the same time never overwrite each other. The canvas, the editor and MCP use them; `config.update { zones }` still works (the settings list saves that way). REST covers all of them through the commands endpoint.

## Non-goals

- Columns as statuses, or more than one column dimension per board (teams *and* phases at once).
- Per-lane columns. Columns always span all lanes.
- Uploading arbitrary files, or images above the size limit. The UI downscales automatically instead of refusing.

## Constraints

- The 1,000-card budget must hold. Tints are one absolutely positioned element per column. At Far zoom they add
  a few rectangles to the existing canvas pass.
- Meeting gestures are unchanged. N still creates a card in the column under the pointer.
- English UI. No dialogs for meeting interactions. The column editor is a popover and not part of a meeting gesture.

## Left to the builder

- The exact list of icons, the tint colours, and the popover's placement and styling.
- Where the shared shift logic lives in `commands.ts`.
