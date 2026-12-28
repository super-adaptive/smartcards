// Schemas and instructions of the brainstorm tools of the MCP server (design: brainstorm board, MCP).

export const BRAINSTORM_INSTRUCTIONS = `A brainstorm board is a wall of stickies for a workshop. create_brainstorm makes one on a canvas and makes your
token's owner its board admin. People (and agents) put stickies on it with create_card; propose_theme suggests a theme
that would gather two or more stickies under a title and a description, and withdraw_proposal takes your suggestion
back. Whether a proposal becomes a theme is the facilitator's call in the room: there is no tool to accept, reject or
break open a theme. get_board on a brainstorm board adds brainstorm (stickies with their author, the pending
proposals, and the themes with the stickies they gathered). close_session ends the session: it archives the board (read-only,
left out of list_boards unless asked with archived: true) and says what was left unsent.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The brainstorm tools as [name, description, schema], built with the catalogue's own helpers. */
export function brainstormTools(h: { write: Schema; board: unknown; canvasProp: unknown }) {
  const { write, board, canvasProp } = h;
  return [
    [
      'create_brainstorm',
      'Make a brainstorm board on a canvas. Answers its board id. Needs the right to create a board on the canvas, and you become a board admin of it. Its id is made from the title.',
      write(
        {
          canvas: canvasProp,
          title: { type: 'string', description: 'The name of the board' },
          at: {
            type: 'object',
            description: "Where the frame's top-left corner should go on the canvas: { x, y }",
            properties: { x: { type: 'number' }, y: { type: 'number' } },
            required: ['x', 'y'],
          },
        },
        ['title'],
      ),
    ],
    [
      'propose_theme',
      'Propose a theme on a brainstorm board: it gathers the listed stickies (at least two, none already in a proposal or a theme) under a title. The facilitator accepts or rejects it in the room. Answers the proposal.',
      write(
        {
          board,
          title: { type: 'string', description: "The theme's title" },
          description: { type: 'string', description: 'Why these stickies belong together' },
          card_ids: { type: 'array', items: { type: 'string' }, description: 'Ids of the stickies to gather' },
          at: {
            type: 'object',
            description: 'Where the proposal sits on the board: { x, y }; default beside the stickies',
            properties: { x: { type: 'number' }, y: { type: 'number' } },
            required: ['x', 'y'],
          },
        },
        ['board', 'title', 'description', 'card_ids'],
      ),
    ],
    [
      'withdraw_proposal',
      'Take back a pending proposal on a brainstorm board; its stickies go back to where they were.',
      write({ board, proposal: { type: 'string', description: 'Proposal id (see get_board)' } }, ['board', 'proposal']),
    ],
    [
      'close_session',
      "Close a brainstorm session: archive the board, withdrawing its pending proposals. Answers how many stickies and themes were left on it unsent. An archived board is read-only and left out of list_boards (unless archived is true); it keeps its links to what was sent. Needs board admin of the brainstorm board; a board admin restores it from the canvas's Archived boards.",
      write({ board }, ['board']),
    ],
  ] as [string, string, unknown][];
}
