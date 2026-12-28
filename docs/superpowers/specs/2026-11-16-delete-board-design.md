# Deleting a board (#54 follow-up)

The owner's decision on the document import's D8/D9 (2026-11-16, recorded in
`2026-11-16-document-import-design.md`): add board deletion instead of accepting a leftover empty board. A refused
import into a new board deletes that board, undoing a new-board import deletes it (one undo step for the whole import),
and board deletion is a command of its own with its own roles and its own undo. This records how it is built. Decisions
taken without the owner are marked **D**, for review.

## The commands

- `board.delete` and `board.restore`, two board commands (`src/shared/types.ts`, applied in `src/shared/commands.ts`,
  helpers in `src/shared/boardLifecycle.ts`). Each is the other's inverse, so ⌘Z after a deletion restores the board
  and redo deletes it again. Every board type allows both (`REQUIRED_COMMANDS`).
- **D1 A soft delete, as a canvas's.** `Board.deleted` holds a stamp (who, when); nothing else on the board changes.
  Storage keeps the board, its log and its snapshots on every backend (`file:`, `sqlite:`, `postgres://`, `supabase://`),
  since board state is stored whole as JSON there; `migrate-storage` and the audit export carry it like any board.
  Nothing is purged, so a restore is exact, and no storage contract or schema changes. The resolved `board.delete`
  carries its stamp, so replay recomputes nothing; a new write stamps it itself and refuses a stamp sent with it.
- Neither may sit in a batch, and neither joins the actor to the board's people: a canvas admin may delete or restore a
  board they never opened.

## Who may

- **D2** `arrangeBoard`: the board's admin or a canvas admin of its canvas, the same need as placing the board
  (`BOARD_COMMAND_ACTIONS`). A viewer or an editor gets 403, an account with no role (disabled) 404, through the one
  guard, asked again in the queue turn. The emergency override counts as board admin, as everywhere.

## What a deleted board is

- **D3** It is in no board list (`BoardStore.list`, so REST `/api/boards`, MCP `list_boards` and the client's canvas
  list), not on the canvas (`framesOnCanvas` leaves it out, so its spot is free), in no roll-up (the client never loads
  it) and in no Overview count. It takes no new write but its restore: anything else answers 404 `board "<id>" not
  found`, as a deleted canvas does. The server's own notes for the clones it holds (`clone.noted`, `clone.repoint`)
  still land, as on an archived board, so its log stays whole. It can still be read by id (`GET /api/boards/:id`,
  history, the audit export), as an archived board can: a client whose view reaches it subscribes, reads `deleted` and
  drops it. Its id stays taken, so a restore never collides (a new import of the same title gets `-2`).
- Live clients: the deletion is a board change; every client holding the board drops it as the change arrives
  (`useCanvas`, the same path as an archived board). Its placement stays in the canvas doc, unused.
- **D4 Linked clones.** A board whose cards show as linked clones on a live board can't be deleted (409 naming those
  boards): the hosts would show cards nobody can reach. The clones a deleted board holds simply go with it (as on an
  archived board). Nothing is cloned off, nor linked to, a deleted board (`cloneSource` and `linkBoard` answer as for a
  missing one).
- **Cross-board links** to its cards stay in the canvas doc and are drawn dangling, as for a deleted card; a restore
  makes them whole.
- **D5 Story maps.** A main board with a live story map can't be deleted (409: delete the story map first). A deleted
  story map feeds nothing: its main board may delete the lanes it fed and may get another story map. So a story map
  comes back only to a main board that is live, has no other story map and still holds every lane its columns feed;
  otherwise its restore is a 409 that says why.
- **D6 Archived brainstorm boards** stay read-only: deleting one is refused until it is restored.

## Restoring

- `board.restore` runs in the canvas queue holding the board's, as a brainstorm restore does (`applyRestore`): the board
  and a resolved `canvas.placeBoard` at `restoreSpot` (its old spot while free, else the end of the unplaced row) land
  as one `commitMany`, and the canvas change tells every client on the canvas that the board is back.
- **D7 Canvases.** Deleted boards never count as a canvas's boards, so a canvas whose boards are all deleted can be
  deleted. A board on a deleted canvas comes back only once its canvas does (404 for the canvas until then). The default
  canvas is never deleted; its boards are deleted like any other.

## Entry points

- REST: `POST /api/boards/:id/commands` with `{ "type": "board.delete" }` or `{ "type": "board.restore" }`.
- MCP: `delete_board { board }` and `restore_board { board }` (also reachable through `apply_command`).
- UI: "Delete board" at the end of a frame's right-click menu, for whoever arranges the board (board admin or canvas
  admin), hidden during a check-in walk; ⌘Z brings the board back.

## The document import

- A refused import into a new board deletes the board it made (`removeMadeBoard` in `src/server/import/service.ts`, as
  the importer, without a role check: it is the server's clean-up of its own creation). The plan is still checked on
  the empty board first, so what that can see refuses before any board is made.
- The REST answer's `change` for a new board is `{ seq, inverse: { type: "board.delete" } }`: the client's one undo step
  deletes the board, and its redo (`board.restore`, which the client sends directly, since the board has left the
  canvas) brings it back as the import left it.

## Tests

`src/shared/boardLifecycle.test.ts` (the apply), `src/server/boardDelete.test.ts` (roles over REST, hiding, refusals,
story maps, clones, canvases, a reopen, MCP), `src/server/import/routes.test.ts` (the import's undo and redo, an
import refused after its board was made), `src/client/canvas/menus.test.ts` (the menu entry), `src/server/mcp.test.ts`
(the tool list and the no-role sweep).

## Known limits

- A `clone.add` already prepared in the host's queue turn when the deletion commits can still land (the two boards'
  turns are not one): the host then shows a clone whose card is on a deleted board until the board is restored.
- A client that never subscribed to the board (out of view, past the 64-board cap) keeps drawing its frame until its
  view reaches it or the page reloads, as for an archived board.
