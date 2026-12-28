// Schema and instructions of import_document in the MCP server (#54).

export const IMPORT_INSTRUCTIONS = `

import_document turns a Markdown document into cards in one change (one undo step): each "##" heading is a lane, a
"###" heading or a line that is only **bold** is a sub-heading (a goal of the lane, or a card group with subheadings
"group"), and each row of a pipe table is a card. Columns are found by header name (Key/Ticket/ID, Title, Description,
Status, Link/URL, After/Depends on/Needs) or named in columns. "After" lists keys the card needs. Cards are matched by
key, so importing again changes only what differs. Use dry_run: true first to see the plan and its warnings.`;

const str = { type: 'string' };
const header = { type: ['string', 'null'], description: 'A table header name (any case), or null for none' };

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** import_document as [name, description, schema], built with the catalogue's own helpers. */
export function importTools(h: { write: Schema; board: unknown; canvasProp: unknown }) {
  return [
    [
      'import_document',
      'Import a Markdown document as cards: into board, or as a new board on canvas (with title, or the document\'s "#" ' +
        'heading). Answers the plan: lanes, goals or groups, cards new/updated/unchanged, relations, warnings, the ' +
        "board's keyed cards missing from the document (they stay) and applied. At most 1 MB and 1,000 cards.",
      h.write(
        {
          board: h.board,
          canvas: h.canvasProp,
          title: { type: 'string', description: 'The new board title (with canvas)' },
          markdown: str,
          columns: {
            type: 'object',
            properties: {
              key: header,
              title: header,
              description: header,
              status: header,
              link: header,
              after: header,
            },
          },
          subheadings: { type: 'string', enum: ['goal', 'group'], description: 'Default "goal"' },
          dry_run: { type: 'boolean', description: 'Plan only; write nothing' },
        },
        ['markdown'],
      ),
    ],
  ] as const;
}
