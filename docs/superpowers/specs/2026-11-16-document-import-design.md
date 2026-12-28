# Document import (#54)

A person turns a structured Markdown document (a roadmap, a backlog export) into a board without an agent: "Import
document…" takes pasted or uploaded Markdown, previews the board it builds and applies it in one change that one undo
reverses. Importing the same document again updates the cards it made. Agents get the same import as MCP
`import_document`. Ticket #54 holds the requirements; this records the design and the decisions taken without the owner
(marked **D**), for review.

## Convention

- `##` heading: a lane, matched by exact (trimmed) title on the board, else created. `#` is the document's title (a new
  board's default title); `####` and deeper are ignored.
- `###` heading, or a line that is only `**bold**` (or `__bold__`, a trailing colon dropped): a sub-heading of the lane.
  A new `##` clears it.
- A GitHub pipe table (header row, `|---|` delimiter row with as many cells, rows up to a blank line or a line without a
  pipe): each row is a card in the lane. `\|` is a pipe inside a cell; cells are trimmed; short rows are filled with
  empty cells, long rows cut to the header. Inline marks are read as plain text (link text kept, `**`, `` ` `` and `*`
  dropped, `<br>` a line break).
- Everything else is ignored, fenced code (```` ``` ```` / `~~~`) whole, tables in it too.
- **D1** Our own small reader (`src/server/import/parse.ts`, about 130 lines), no dependency: the convention is fixed
  and narrow, and a full Markdown lexer would add a dependency for three constructs.
- **D2** Rows before the first `##` go to a lane named `Imported`. Lanes and goals are only made for sections and
  sub-headings that hold at least one row, so a `## Context` or `**Note:**` without a table makes nothing.

## Columns

Roles: key, title (required), description, status, link and after. Defaults by header name, any case: `Key`/`Ticket`/
`ID`/`Issue`, `Title`/`Name`/`Summary`, `Description`/`Details`, `Status`/`State`, `Link`/`URL`,
`After`/`Depends on`/`Needs`/`Dependencies`. `columns` names a header per role (any case) or `null` for none; a named
header a table lacks is a warning for that table.

- **D3** Without a title column the description column is the title (the 2026-11-15 roadmap has Ticket / Description /
  After / Status), and failing that the first column no other role reads.
- Key: plain text of the cell; one that `validKey` refuses (spaces, over 64 characters, `ext:`/`$`) is a warning and
  the card gets no key. A key twice in the document: the later row is skipped, with a warning naming both lines.
- Link: a Markdown link's target, an autolink or a bare `http(s)` URL; any other text is a warning and no link.
- After: keys separated by commas (or semicolons, line breaks), each resolved in the document first, then on the board.

## Mapping and idempotence

- Sub-headings map per option `subheadings`: `goal` (default) or `group` (#50).
  - Goal: a value card of the lane, matched by title (exact, then any case), made when missing; the card's
    `valueCardIds` holds it. **D4** The import owns the links to the goals its document names in that lane: a re-import
    swaps them, and any other value card of the lane the card was linked to by hand stays.
  - Group: the card's group, the sub-heading cut to 60 characters. A row without a sub-heading leaves a card's group as
    it is.
- Status: matched by name (any case), then by id. **D5** An unknown status is a warning; a new card gets the board's
  first status, a known card keeps its own (a re-import never resets a status by hand to the first one).
- "After": `needs` relations, from the row's card to each named card (the board's built-in `needs`, `from-depends`:
  "this card needs X"). An unknown key or the card itself is a warning and no relation; without a `needs` relation type
  on the board, "After" is left out with a warning. **D6** The import owns the `needs` relations between two cards of
  the document: one the document no longer names is removed, any other relation (another type, or to a card outside
  the document) is never touched.
- Cards are matched by key (#52). A known key changes only what differs: title, description (when a column is read),
  status, link (when a column is read; an empty cell clears it), lane (`card.move` to a free slot of the new lane, its
  column kept), goal or group, and its relations. An unknown key creates the card (placed by `card.create` in the lane's
  first column, near its group). Rows without a key always create, and the preview warns per table.
- Cards of the board whose key is not in the document stay and are listed as `missing`.

## Plan, preview and apply

`planDocument(board, doc, { columns, subheadings, newId })` (`src/server/import/plan.ts`) is pure: commands for one
batch (new lanes, new goals, then per row a move, an update, a status, the new cards, and last the relations) and the
summary:

```
{ boardId, headers, columns, subheadings, lanes: [{ title, new, cards }], goals | groups, cards: { new, updated,
  unchanged, items: [{ key, title, lane, outcome, changes? }] }, relations: { new, removed, unchanged }, warnings,
  missing: [{ key, title, lane }], applied }
```

- Preview is `dry_run: true`: the server plans on the board as it is and writes nothing. Confirm sends the same request
  without it; the server plans again on the board as it then is (the same plan unless someone changed the board in
  between) and applies it as one `batch` through the normal guarded write (`writeBoardCommand`): one log entry, one
  undo step. A plan with no commands writes nothing (`applied: false`).
- **D7** No per-board lock between plan and apply: the batch is checked again in the board's queue turn, so a board that
  changed in between either still takes it or refuses it whole (a key taken meanwhile is a 409).
- Limits: at most 1 MB of Markdown (UTF-8 bytes) and 1,000 table rows, refused as 400 with the counts
  (`the document has 1,001 rows; at most 1,000 cards`, `the document is 1.1 MB (1,153,434 bytes); at most 1 MB …`).

## Into a board, or a new board

- Into a board: `POST /api/boards/:id/import`, MCP `import_document { board }`. `read`, then `write` on the board, for
  the preview too (a viewer gets 403). Main boards only (a story map or brainstorm board is refused as 400).
- New board: `POST /api/canvases/:id/import` (201 when made), MCP `import_document { canvas, title? }`. `read` on the
  canvas, then the `createBoard` policy, asked again in the canvas turn. The title is `title`, else the document's `#`
  heading; the id its slug (`-2`, `-3`… when taken). The importer is its board admin, as for any board they create.
- **D8** A refused import leaves no board. The plan is first checked by the shared apply (`applyCommand`, with the
  board types and the settle pass, exactly the checks of the real write) on the empty board the store would create,
  with the importer on its people, before anything exists, so a refusal it can see (or a refused policy) answers before
  the board is made. What can still fail after creation is outside the plan (a storage error, the importer losing their
  role in the moment between the two writes): then the server deletes the board it made (`board.delete`, as the
  importer, with no role check, its clean-up of its own creation) and answers the error.
- **D9** A new board's log holds two entries: the importer joining the board's people (as every first write by a person
  does, `ensureOnRoster`) and the import. The import is one entry, and the REST answer's undo for it is
  `{ "type": "board.delete" }`: one undo step deletes the whole board; its redo (`board.restore`) brings it back as the
  import left it. An import into an existing board keeps the batch's own inverse.
- **Owner decision on D8/D9 (2026-11-16): add a delete-board operation.** The owner reviewed D8 and D9 and chose to add
  board deletion rather than accept a leftover empty board: a refused import into a new board deletes that board, and
  undoing a new-board import deletes the board too (one undo step for the whole import). Board deletion is a new
  command with its own roles (board admin, or canvas admin) and its own undo (restore). Built: see
  `2026-11-16-delete-board-design.md`; D8 and D9 above describe it.
- The REST answer adds `change: { seq, inverse } | null`, which the client puts on its undo stack; MCP adds `url`.
  Otherwise REST and MCP answer the same plan (a test compares them).
- Actor: the person for REST, the agent (on request or its own initiative, with the token's owner) for MCP.

## Client

`ImportDocument` (`src/client/import/ImportDocument.tsx`), a modal dialog (never needed by a meeting gesture): target
heading, board title (new board only), a Markdown area, a `.md` upload that fills it, sub-headings as Goals or Groups,
the column picker (shown after the first preview, with the headers it found and the roles' defaults; a change makes the
preview stale), Preview (the summary, the warnings and the missing cards) and Confirm import (enabled only for a fresh
preview that writes something). Reached from the canvas menu ("Import document…", for whoever may create a board; at
the pointer), a main board's frame menu and the board decorator ("Import…", for whoever may write). After a confirmed
import the board is focused and shown, and the change joins the undo stack, so ⌘Z undoes it.

## Tests

`src/server/import/parse.test.ts`, `plan.test.ts` (the roadmap fixture `roadmapFixture.ts`: 7 waves, 32 bold themes,
159 keyed rows, 42 "After"), `routes.test.ts` (REST and MCP: the acceptance criteria, the policy, a refusal that leaves
no board, the undo that deletes the board and its redo, an import refused after its board was made), `src/client/import/ImportDocument.test.tsx`, `src/client/canvas/menus.test.ts`, and
`e2e/import-document.spec.ts` (access project: paste, preview, confirm, the board appears; again from the decorator).

## Out of scope

Other formats, dropping cards missing from the document, columns (zones) from the document, saving a mapping per board.
