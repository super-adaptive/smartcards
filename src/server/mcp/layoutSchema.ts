// Schemas and instructions of the layout tools of the MCP server (#49).

export const LAYOUT_INSTRUCTIONS = `

After a bulk change, fit_board gives every lane the height its cards need and the content the width it needs (shrinking
as well as growing), and tidy_lane re-grids one lane's cards in their columns (sort "default", "goal" or "dependency").
Each is one undo step; dry_run: true answers the plan without writing.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The layout tools as [name, description, schema], built with the catalogue's own helpers. */
export function layoutTools(h: { write: Schema; board: unknown }) {
  const { write, board } = h;
  const dryRun = { type: 'boolean', description: 'Answer the plan without writing (default false)' };
  return [
    [
      'fit_board',
      'Fit the board: every lane at exactly the height its cards and linked clones need (never below the minimum), and ' +
        'the content width at what the cards and columns need, as one undo step. Answers the plan: lanes [{ lane, ' +
        'from, to }], contentWidth { from, to } or null, and whether it was applied. Not for a story map.',
      write({ board, dry_run: dryRun }, ['board']),
    ],
    [
      'tidy_lane',
      "Re-grid a lane's cards compactly within their columns, in the sort's order: default (attention, priority, " +
        "title), goal (grouped by linked value card, in the lane's goal order), or dependency (a card others wait on " +
        'first), or group (cards of one group together). With fit (default true) the lane then gets the height it needs. One undo step. Answers the plan: ' +
        'moves [{ card, x, y }], lanes, and whether it was applied. Not for a story map.',
      write(
        {
          board,
          lane: { type: 'string', description: 'Lane id or exact title' },
          sort: { type: 'string', enum: ['default', 'goal', 'dependency', 'group'] },
          fit: { type: 'boolean', description: "Also fit the lane's height (default true)" },
          dry_run: dryRun,
        },
        ['board', 'lane'],
      ),
    ],
  ] as const;
}
