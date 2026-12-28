# Card keys (#52)

A card can carry a **key** chosen by whoever makes it (`MEM-482`), unique among its board's cards, so an agent can
re-run an import without duplicates and name cards without tracking ids. Ticket #52 holds the requirements and the edge
rulings; this records the design and the decisions taken without the owner (marked **D**).

## Data

- `Card.key?: string`: 1–64 characters, no whitespace, not starting with `ext:` or `$` (those prefixes are references,
  #51 and below). Separate from `card.external`, which stays a tracker run's alone.
- Set by `card.create` and `card.update` (`PATCHABLE`; `""` or null clears, as for groups); anyone who may write the
  card may set it.
- Uniqueness: a create, update or `card.restore` that would give a key a second card is refused as `conflict`, naming
  the card holding it. `validateBoard` also refuses two cards with one key, naming both, which covers what arrives
  from elsewhere: `card.moveToBoard`, a story-map release and their undos (the key travels with the card).
- History: `Key: none → MEM-482`, `Key: MEM-482 → none`.

## References

`ext:KEY` names the card with that key on the tool's board. One resolver (`cardIdArg` in `src/server/mcp/args.ts`) is
used wherever an MCP tool takes a card id: `card` of the card tools, `from`/`to` of relations, `related_to`, the
history, the clone tools' `of.card` and `card`, and link ends (on the end's own board). An unknown key is refused,
naming it. A linked clone has no key: **D1** `ext:` finds cards only, and the card tools follow a clone to its card as
before.

## upsert_card

`upsert_card { board, key, lane?, column?, title?, description?, status?, type?, priority?, owner?, link?,
value_cards?, group? }`: an unknown key creates the card (lane and title required); a known key updates only the
fields given whose value differs, and moves the card only when `lane` or `column` differ from where it is. The answer
carries `outcome`: `created`, `updated` or `unchanged`; `unchanged` writes nothing. **D2:** the update and the move are
one batch, so one undo step.

## Card editor

A "Key" input on the Details tab; the server's refusal of a duplicate is shown under it. Not drawn on card faces.
