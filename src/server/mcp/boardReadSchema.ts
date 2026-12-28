// The schema of get_board, the MCP server's board read (#55).

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** get_board as [name, description, schema], built with the catalogue's own helpers. */
export function getBoardTool(h: { read: Schema; board: unknown }) {
  const { read, board } = h;
  const by = (what: string) => ({ type: 'string', description: `Only cards of this ${what} (id or name)` });
  return [
    'get_board',
    'Read one board. view "full" (the default) is everything; "compact" (or compact=true) gives lanes with value cards ' +
      'and cards as { id, title, status, lane, zone, priority, owner }; "layout" gives lanes with heights and card ' +
      "counts, column bands, the layout widths, cards as { id, lane, column, x, y, title } and the board's layout " +
      'problems. lane, column, status, type and value_card narrow the cards (any view); fields keeps only those card ' +
      'keys; limit (default 200, at most 1000) and offset page the cards, in lane order then top to bottom, with ' +
      'total and next_offset. Narrowing without a view gives the compact view.',
    read(
      {
        board,
        view: { type: 'string', enum: ['full', 'compact', 'layout'] },
        compact: { type: 'boolean', description: 'The same as view "compact"' },
        lane: by('lane'),
        column: by('column'),
        status: by('status'),
        type: by('card type'),
        value_card: by('value card (cards linked to it)'),
        fields: { type: 'array', items: { type: 'string' }, description: 'Card keys to keep, e.g. ["id","title"]' },
        limit: { type: 'integer', description: 'Cards per page, 1 to 1000 (default 200)' },
        offset: {
          type: 'integer',
          description: 'Cards to skip (default 0); next_offset says where the next page starts',
        },
      },
      ['board'],
    ),
  ] as const;
}

/** render_board as [name, description, schema]. */
export function renderTool(h: { read: Schema; board: unknown }) {
  return [
    'render_board',
    'See a board, or one lane of it, as a PNG image (lanes, columns, cards in their status colours, relations). ' +
      'problems: true outlines the layout problems in red. scale 0.25 to 2 (default 0.5); the longer side is capped at ' +
      '4000 px.',
    h.read(
      {
        board: h.board,
        lane: { type: 'string', description: 'Only this lane (id or title)' },
        scale: { type: 'number', description: 'From 0.25 to 2 (default 0.5)' },
        problems: { type: 'boolean' },
      },
      ['board'],
    ),
  ] as const;
}

/** The board read tools: get_board and render_board. */
export const boardReadTools = (h: { read: Schema; board: unknown }) => [getBoardTool(h), renderTool(h)];
