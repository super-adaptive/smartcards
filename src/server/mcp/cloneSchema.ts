// Schemas and instructions of the linked clone tools of the MCP server (design: MCP).

export const CLONE_INSTRUCTIONS = `A linked clone shows a card of another board of the same canvas on this board: the card lives and
changes on its owning board, and the clone only holds where it sits here. clone_card places one on a board (of: the
card's board and id) and remove_clone takes it off again. get_board lists a board's clones with their card's title and
status (title and status are null and gone says "card" or "board" when the card is gone), and a card shows cloned_on, the
boards that show it. update_card, set_status and add_note given a clone's id change the owning card on its own board,
with your owner's roles on that board (the answer says which board that was), and the host's log holds a clone.noted per
change. move_card given a clone's id moves the clone on its board. Relations and links take the card itself.
move_card_to_board moves a card to another board of the same canvas (the card keeps its id; relations to cards that stay
become cross-board links); it needs editing rights on both boards, and a refusal says why.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The clone tools as [name, description, schema], built with the catalogue's own helpers. */
export function cloneTools(h: { write: Schema; board: unknown }) {
  const { write, board } = h;
  const point = { type: 'number', description: 'Position in the lane; default: the next free place' };
  return [
    [
      'clone_card',
      'Show a card of another board of this canvas on a board as a linked clone. of is { board, card }. Answers the ' +
        'clone (id, of, lane, column, x, y) with its card title and status, and a url.',
      write(
        {
          board,
          lane: { type: 'string', description: 'Lane id or name on the board that shows the clone' },
          column: { type: ['string', 'null'], description: 'Column id or name; default the one at x, else the first' },
          of: {
            type: 'object',
            description: 'The card to show: { board: its board id, card: its card id }',
            properties: { board: { type: 'string' }, card: { type: 'string' } },
            required: ['board', 'card'],
          },
          x: point,
          y: point,
        },
        ['board', 'lane', 'of'],
      ),
    ],
    [
      'remove_clone',
      'Take a linked clone off the board that shows it; its card is untouched.',
      write({ board, clone: { type: 'string', description: 'Clone id (see get_board clones)' } }, ['board', 'clone']),
    ],
    [
      'move_card_to_board',
      'Move a card to another board of the same canvas. Without x and y it lands at the next free place of the lane (and ' +
        'column). From a brainstorm board this sends the card: it moves and the brainstorm board keeps a linked clone; ' +
        'only a send may go to a story map, into a column slot (give column and slot, not lane). Answers the card on ' +
        'its new board, that board and a url.',
      write(
        {
          board,
          card: { type: 'string', description: 'Card id on the board it is on now' },
          to_board: { type: 'string', description: 'Id of the board the card moves to' },
          lane: {
            type: 'string',
            description: 'Lane id or name on the target board; required unless it is a story map',
          },
          column: {
            type: ['string', 'null'],
            description: 'Column id or name on the target board; default none. Required on a story map',
          },
          slot: {
            type: 'integer',
            description:
              'Story map only: the slot in the column, 0 at the top; the cards from there down move one down. ' +
              'Default: the first slot below the lowest card of the column',
          },
          x: point,
          y: point,
        },
        ['board', 'card', 'to_board'],
      ),
    ],
  ] as [string, string, unknown][];
}
