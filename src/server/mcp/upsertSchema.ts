// Schema and instructions of upsert_card and card keys in the MCP server (#52), and of import_document (#54), which
// matches cards by key.

export { IMPORT_INSTRUCTIONS, importTools } from './importSchema';

export const KEY_INSTRUCTIONS = `

A card may carry a key of your choosing (create_card or update_card key, e.g. "MEM-482"), unique on its board. Wherever
a tool takes a card id you may write ext:MEM-482 instead. upsert_card { key, … } creates the card when the key is new
and otherwise changes only what differs; its outcome says created, updated or unchanged (unchanged writes nothing), so
an import can be run again safely.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** upsert_card as [name, description, schema], built with the catalogue's own helpers. */
export function upsertTools(h: { write: Schema; board: unknown }) {
  const { write, board } = h;
  const str = { type: 'string' };
  return [
    [
      'upsert_card',
      'Create or update a card by its key. A new key creates the card (lane and title required); a known key changes ' +
        'only the fields given that differ, and moves it only when lane or column differ. Answers the card, a url and ' +
        'outcome: created, updated or unchanged.',
      write(
        {
          board,
          key: { type: 'string', description: 'The card key, e.g. MEM-482 (1 to 64 characters, no spaces)' },
          lane: str,
          column: str,
          title: str,
          description: str,
          status: str,
          type: str,
          priority: { type: ['integer', 'null'], enum: [1, 2, 3, 4, null] },
          owner: str,
          link: str,
          value_cards: { type: 'array', items: str },
          group: str,
        },
        ['board', 'key'],
      ),
    ],
  ] as const;
}
