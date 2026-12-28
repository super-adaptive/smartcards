// Schemas and instructions of the lane tools of the MCP server (#48).

export const LANE_INSTRUCTIONS = `

Lanes: create_lane adds one (at the bottom, or at index or after another lane); set_lane creates one (without lane) or
renames, resizes and moves one (lane = id or exact title), all of a call as one undo step; delete_lane deletes an empty
lane, or with move_cards_to moves its cards to that lane first (one undo step). A lane with value cards, widgets or
linked clones is never deleted: remove or move them first.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The lane tools as [name, description, schema], built with the catalogue's own helpers. */
export function laneTools(h: { write: Schema; board: unknown }) {
  const { write, board } = h;
  const str = { type: 'string' };
  const lane = { type: 'string', description: 'Lane id or exact title' };
  const place = {
    index: { type: 'integer', description: 'Position from the top, 0 first; or give after' },
    after: { type: 'string', description: 'The lane (id or exact title) it goes directly below; or give index' },
  };
  const height = { type: 'number', description: 'Lane height in board units (default 240 for a new lane)' };
  return [
    [
      'create_lane',
      'Create a lane: at the bottom of the board, or at index, or directly below the lane named by after.',
      write({ board, title: str, height, ...place }, ['board', 'title']),
    ],
    [
      'set_lane',
      'Create a lane (omit lane; title required) or edit one (lane = id or exact title): title, height, and its ' +
        'place (index or after). The changes of one call are one undo step. Answers the lane and a url.',
      write({ board, lane, title: str, height, ...place }, ['board']),
    ],
    [
      'delete_lane',
      'Delete a lane. An empty lane goes at once; a lane with cards needs move_cards_to (a lane id or title): its ' +
        'cards move there, into free slots of their own column, and the lane goes, as one undo step. A lane with value ' +
        'cards, widgets or linked clones is refused. Answers the deleted lane id and the moved card ids.',
      write({ board, lane, move_cards_to: lane }, ['board', 'lane']),
    ],
  ] as const;
}
