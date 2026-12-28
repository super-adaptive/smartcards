# The MCP batch tool (#51)

`batch { board, items: [{ tool, args, key? }] }` runs up to 500 calls of the board's single-board write tools as one
change: one log entry and one undo step. Ticket #51 holds the requirements; this records the design and the decisions
taken without the owner (marked **D**).

## How it works

**D1: a recording store instead of splitting every tool into build and apply.** The ticket proposed splitting each
tool handler into a build half (parse, resolve, return steps) and an apply half. The batch instead runs each item
through its tool exactly as a single call does, against a store whose `apply` applies the command to a working copy of
the board with the shared apply (`settle` on, the board's type rules on) and records the resolved steps, writing
nothing; `get` and `peek` answer the working copy for the batch's board. So a lane, column or goal an earlier item
made resolves by name or `$key` in a later one, and every single-call tool stays exactly as it was.

The recorded steps (a tool that sends a batch contributes its inner steps) then go to the real store as one `batch`
through the normal guarded write, so the queue turn checks every step again (`loginWrite`), and a change landing in
between cannot shift what was planned: the logged steps carry their ids and places.

- The write right is asked and the roster joined first, on the real board, so no item's plan carries the join.
- `$KEY` (letters, digits, `_ . : -`) in any argument is swapped for the id the keyed item made (the first new card,
  lane, column, goal, widget or relation of that item, **D2**). A `$KEY` naming a later item is refused; one naming no
  item is refused where an id belongs (`card`, `from`, `to`, `lane`, `column`, `after`, `value_cards`, `related_to`,
  …) and left as text elsewhere, so a title may start with `$`.
- Allowed tools: `create_card`, `update_card`, `set_status`, `move_card`, `add_note`, `set_column`, `add_value_card`,
  the relation tools, `create_lane`, `set_lane`, `set_widget`, `remove_widget` and `apply_command`; anything else is
  refused before anything runs, naming the item.
- All or nothing: a failing item stops the batch with nothing written; the error reads `item N (key K): reason`.
- The answer: `keys` (each key and its id), `change` (seq, time, step count) and a `url`; `warnings` (#47) come with the
  one real write.
