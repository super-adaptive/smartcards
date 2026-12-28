// Schemas and instructions of the generic command tools of the MCP server (#57).

export const COMMAND_INSTRUCTIONS = `

Write results may carry "warnings" (layout problems the write added; "warnings_truncated" past 20): fix them first.

Prefer the dedicated tools: they find ids by name and answer the item they made. When none fits (a lane's height or
deletion, the board's layout, notes, value cards, check-ins, columns' order), apply_command sends any board command
and apply_canvas_command any canvas command, as JSON in the shapes of src/shared/types.ts (Command) and
src/shared/canvas.ts (CanvasCommand), e.g. { "type": "lane.update", "laneId": "…", "patch": { "height": 600 } }. They
are checked exactly as the HTTP command routes are, with your token's owner's roles; commands the server writes itself
are refused. A batch ({ "type": "batch", "commands": [...] }) is one change and one undo step. Undo is not offered.

To build or change much of one board at once, the batch tool runs up to 500 calls of the board's write tools (create_card,
update_card, add_relation, create_lane, set_column, add_value_card, apply_command, …) as one change and one undo step:
items [{ tool, args, key? }]; a later item names what an earlier one made as "$key" (a card, lane, column, goal,
widget or relation). Any failing item writes nothing and the error names it.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The generic command tools as [name, description, schema], built with the catalogue's own helpers. */
export function commandTools(h: { write: Schema; board: unknown; canvasProp: unknown }) {
  const { write, board, canvasProp } = h;
  const command = (shape: string) => ({
    type: 'object',
    description: `A ${shape} as JSON: an object with a string "type" and that command's fields`,
  });
  return [
    [
      'apply_command',
      'Apply any board command (see src/shared/types.ts, Command), with the same checks as the HTTP command route. ' +
        'Answers the logged change (its resolved command and inverse), the board version and a url.',
      write({ board, command: command('board Command') }, ['board', 'command']),
    ],
    [
      'apply_canvas_command',
      'Apply any canvas command (see src/shared/canvas.ts, CanvasCommand), with the same checks as the HTTP canvas ' +
        'command route. Answers the logged change and the canvas version.',
      write({ canvas: canvasProp, command: command('CanvasCommand') }, ['canvas', 'command']),
    ],
    [
      'delete_board',
      'Delete a board (its board admin or a canvas admin): it leaves every list, the canvas and the roll-ups, and ' +
        'takes no writes. Refused while it has a story map or its cards show as linked clones elsewhere. ' +
        'restore_board brings it back. Answers the change.',
      write({ board }, ['board']),
    ],
    [
      'restore_board',
      'Restore a deleted board (its board admin or a canvas admin), placed on its canvas again (its old spot while ' +
        'free). Answers the change and a url.',
      write({ board }, ['board']),
    ],
    [
      'batch',
      'Run up to 500 single-board write tool calls on one board as one change (one log entry, one undo step). Each ' +
        "item is { tool, args, key? }; args are the tool's own, without board. A later item names what an earlier " +
        'item made as "$key". All or nothing: a failing item writes nothing, and the error names the item and its key. ' +
        'Answers keys (each key with the id it got), the change and a url.',
      write(
        {
          board,
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: { tool: { type: 'string' }, args: { type: 'object' }, key: { type: 'string' } },
              required: ['tool'],
            },
          },
        },
        ['board', 'items'],
      ),
    ],
  ] as const;
}
