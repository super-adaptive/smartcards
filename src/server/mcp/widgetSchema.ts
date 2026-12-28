// Schemas and instructions of the lane widget tools of the MCP server (lane widgets design, MCP).

import { MAX_LANE_WIDGETS, MAX_WEEKS, WIDGET_KINDS } from '../../shared/widgets';

export const WIDGET_INSTRUCTIONS = `A lane can hold widgets (at most ${MAX_LANE_WIDGETS}), small read-outs drawn under its value
cards: "statusCounts" counts the lane's cards per status, "burndown" draws daily bars of the remaining cards (added work below zero) with their trend lines, "burnup" shows the cards done against
the scope over time and when the rest will likely be done, for one value card (a business goal: its linked cards) or,
without a value card, for the whole lane (every card in it). get_board lists them under widgets. set_widget adds or
edits one, remove_widget removes one. get_burnup reads a goal's or a lane's burn-up and get_burndown its burn-down in daily bars, worked out from the board's
change log (scope and remaining over time, completions per week, velocity, the scope change and an estimated completion
with a range); it needs no widget.`;

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

/** The widget tools as [name, description, schema], built with the catalogue's own helpers. */
export function widgetTools(h: { read: Schema; write: Schema; board: unknown }) {
  const { read, write, board } = h;
  const valueCard = { type: 'string', description: 'Value card (goal) id or exact title on this board' };
  const widgetGoal = {
    type: ['string', 'null'],
    description:
      'Value card (goal) id or exact title on this board; omit (or null on an edit) to follow the whole lane',
  };
  const weeks = {
    type: ['integer', 'null'],
    description: `Velocity window, 1 to ${MAX_WEEKS} weeks; null: the default 4`,
  };
  return [
    [
      'set_widget',
      'Add a widget to a lane (omit widget; lane and kind required; a burnup follows value_card, or the whole lane ' +
        'without one) or edit one (widget = its id; title, value_card and weeks change, null clears title, weeks or ' +
        'value_card). With lane or index, an edited widget ' +
        'also moves (index: its place among the lane widgets, 0 first). One change, one undo step.',
      write(
        {
          board,
          widget: { type: 'string', description: 'Widget id to edit; omit to add' },
          lane: { type: 'string', description: 'Lane id or name' },
          kind: { type: 'string', enum: [...WIDGET_KINDS] },
          title: { type: ['string', 'null'], description: 'A label, at most 80 characters' },
          value_card: widgetGoal,
          weeks,
          index: { type: 'integer' },
        },
        ['board'],
      ),
    ],
    [
      'remove_widget',
      'Remove a widget from its lane.',
      write({ board, widget: { type: 'string' } }, ['board', 'widget']),
    ],
    [
      'get_burnup',
      'The burn-up of a value card (its linked cards) or of a lane (every card in it; give one of the two): points ' +
        '[{ at, scope, remaining }], scope, done, remaining, weekly completions (oldest first), velocity (cards per ' +
        'week), added and removed (scope change in the window) and estimate ({ at, earliest, latest } or null; latest ' +
        'null means no late end). Dropped cards are out of scope.',
      read({ board, value_card: valueCard, lane: { type: 'string', description: 'Lane id or name' }, weeks }, [
        'board',
      ]),
    ],
    [
      'get_burndown',
      'The burn-down in daily bars of a value card or a lane (give one of the two): days [{ day, top, bottom }] (UTC, ' +
        'at most 60), where top is the original plan (scope at the end of day one) minus cards done and bottom the ' +
        'original minus the scope now (below zero when cards were added); original, added (net), remaining; the ' +
        'least-squares lines top and bottom ({ slope, intercept } per day from the first day returned) over the last ' +
        'weeks; status (done, estimate, stalled: nothing done in the window, no-end: the lines never meet or only more than a ' +
        'year out, too-short, empty) and estimate (the day the lines cross).',
      read({ board, value_card: valueCard, lane: { type: 'string', description: 'Lane id or name' }, weeks }, [
        'board',
      ]),
    ],
  ];
}
