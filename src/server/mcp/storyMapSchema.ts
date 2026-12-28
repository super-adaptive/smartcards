// Schemas and instructions of the story map tools of the MCP server (design: MCP).

import { COLUMN_TINTS } from '../../shared/columns';

export const STORY_MAP_INSTRUCTIONS = `A story map is a board next to a main board, for preparing a backlog: its columns each feed one lane of
the main board, and its cards sit in numbered slots (0 is the top) in priority order. create_story_map makes the main
board's story map (one per main board), add_story_column adds a column linked to a main board lane, place_story creates
a card in a slot or moves one (a taken slot is inserted into and the cards below it move down), set_slice moves the
slice line (the number of slot rows above it) and release_slice moves every card above the line to its column's lane on
the main board, leaving a linked clone in the slot. Releasing needs the right to edit both boards. get_board on a story map adds
story_map (main board, slice, columns with their lane) and each card's and clone's slot; released is true for a clone.
Use place_story instead of create_card and move_card on a story map. A released slot is a clone: update_card, set_status
and add_note given its id change the main board's card.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The story map tools as [name, description, schema], built with the catalogue's own helpers. */
export function storyMapTools(h: { write: Schema; board: unknown }) {
  const { write, board } = h;
  const slot = { type: 'integer', minimum: 0, description: 'Slot in the column; 0 is the top' };
  return [
    [
      'create_story_map',
      'Make and place the story map of a main board (one per main board). Answers its board id. Needs the right to create a board on the canvas and to edit the main board. The story map is shared as the main board is, and you become a board admin of it.',
      write(
        {
          main_board: { type: 'string', description: 'Id of the main board the story map feeds (see list_boards)' },
          title: { type: 'string', description: 'Default: "<main board title> story map"' },
        },
        ['main_board'],
      ),
    ],
    [
      'add_story_column',
      'Add a column to a story map, feeding one lane of its main board (chosen now, never changed). Needs the right to edit both boards.',
      write(
        {
          board,
          name: { type: 'string' },
          lane: { type: 'string', description: 'Lane id or name on the main board' },
          color: { type: 'string', enum: [...COLUMN_TINTS] },
          icon: {
            type: 'string',
            description:
              'A Lucide component name (Users, ShoppingCart) or a pack icon id (tabler:building-store, ph:storefront, mdi:store, simple-icons:github); find them with search_icons',
          },
        },
        ['board', 'name', 'lane'],
      ),
    ],
    [
      'place_story',
      'Create a card in a slot of a story map column (title), or move a card or released item there (card). A taken ' +
        'slot is inserted into and the cards below move down. Without slot: the first empty slot below the lowest ' +
        'other item of the column; a card that is already the lowest stays where it is. Answers the item, its slot and the cards that moved down.',
      write(
        {
          board,
          column: { type: 'string', description: 'Column id or name' },
          slot,
          card: { type: 'string', description: 'Card or released item to move (see get_board)' },
          title: { type: 'string', description: 'Title of the card to create' },
        },
        ['board', 'column'],
      ),
    ],
    [
      'set_slice',
      "Move a story map's slice line: slice is the number of slot rows above it (0 = nothing above).",
      write({ board, slice: { type: 'integer', minimum: 0, description: 'Slot rows above the line' } }, [
        'board',
        'slice',
      ]),
    ],
    [
      'release_slice',
      "Release the cards above the slice line to their columns' lanes on the main board, leaving a linked clone in each " +
        'slot. Needs the right to edit both boards. Answers each released card with its id on the main board and its lane.',
      write(
        {
          board,
          cards: {
            type: 'array',
            items: { type: 'string' },
            description: 'Release only these cards; default all above the line',
          },
        },
        ['board'],
      ),
    ],
  ] as [string, string, unknown][];
}
