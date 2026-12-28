// Schemas and instructions of the link tools of the MCP server (cross-board links, design: MCP).

export const LINK_INSTRUCTIONS = `A link relates a card on one board to a card on another board of the same canvas: it
blocks it, needs it or relates to it. list_links shows a canvas's links (with board, only those touching that board;
with state "pending", the requests waiting for a board); add_link, decide_link and remove_link change them. Someone who
may change both boards gets an active link at once. Someone who may change only one end gets a pending link when the
other board asks for approval (add_link then says who it waits for): anyone who may edit that board approves, or a
board admin of it when that board asks for that, with decide_link (approve, reject or reopen). remove_link withdraws a link through a board you may change.
retype_link changes a link's type the same way. reverse_link swaps a link's ends (B blocks A becomes A blocks B) and asks again, as add_link would, so an active link
may wait for the other board's approval.
An agent acts with its owner's roles. A link whose card is gone is listed as dangling.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The link tools as [name, description, schema], built with the catalogue's own helpers. */
export function linkTools(h: { read: Schema; write: Schema; canvasProp: unknown }) {
  const { read, write, canvasProp } = h;
  const end = (what: string) => ({
    type: 'object',
    description: `${what}: { board: board id, card: card id }`,
    properties: { board: { type: 'string' }, card: { type: 'string' } },
    required: ['board', 'card'],
  });
  const link = { type: 'string', description: 'Link id (see list_links)' };
  return [
    [
      'list_links',
      'List the links of a canvas: id, type (name), from and to as { board, card, title } (title null when the card is ' +
        'gone), state (active, pending, rejected), asked_from, approval (editor, admin or null), created_by, decided_by ' +
        'and dangling ({ from, to }, each null, "card" or "board"). With board only links touching it, with state only ' +
        'those in that state; "pending" with a board is its request list.',
      read(
        {
          canvas: canvasProp,
          board: { type: 'string', description: 'Only links with an end on this board' },
          state: { type: 'string', enum: ['active', 'pending', 'rejected'] },
        },
        [],
      ),
    ],
    [
      'add_link',
      'Link a card to a card of another board. type is a link type id or name (blocks, needs, relates-to). via is the ' +
        'end you ask from, default the first end your owner may change. Answers the link, and waiting_for when it waits ' +
        'for approval.',
      write(
        {
          canvas: canvasProp,
          from: end('The card the link starts at'),
          to: end('The card the link points at'),
          type: { type: 'string' },
          via: { type: 'string', enum: ['from', 'to'] },
        },
        ['from', 'to', 'type'],
      ),
    ],
    [
      'decide_link',
      'Approve, reject or reopen a link that asked for approval, as the board that is asked.',
      write({ canvas: canvasProp, link, decision: { type: 'string', enum: ['approve', 'reject', 'reopen'] } }, [
        'link',
        'decision',
      ]),
    ],
    [
      'remove_link',
      'Remove a link through one of its boards (board; default the first end your owner may change).',
      write({ canvas: canvasProp, link, board: { type: 'string', description: 'An end of the link' } }, ['link']),
    ],
    [
      'reverse_link',
      'Swap the ends of a link, keeping its id and type, and ask again as add_link would. via is the end of the ' +
        'reversed link you ask from, default the first end your owner may change. Answers the link, and waiting_for ' +
        'when it now waits for approval.',
      write({ canvas: canvasProp, link, via: { type: 'string', enum: ['from', 'to'] } }, ['link']),
    ],
    [
      'retype_link',
      'Change the type of a link (blocks, needs, relates-to), keeping its id and ends, and ask again as add_link ' +
        'would. via is the end of the link you ask from, default the first end your owner may change. Answers the ' +
        'link, and waiting_for when it now waits for approval.',
      write({ canvas: canvasProp, link, type: { type: 'string' }, via: { type: 'string', enum: ['from', 'to'] } }, [
        'link',
        'type',
      ]),
    ],
  ] as [string, string, unknown][];
}
