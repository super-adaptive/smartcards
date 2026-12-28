/**
 * Lane widgets (side stack W): small read-outs drawn in a lane's header column, under its value cards. The board keeps
 * them in one list, `Board.widgets`, each naming its lane; a lane's widgets are those of the list, in list order. See
 * the lane widgets design.
 */
import { type ApplyContext, CommandError, laneOf, type Outcome, UNSAFE_KEYS } from './commands';
import { isObject } from './json';
import type { Board, Command, Id } from './types';

export const WIDGET_KINDS = ['statusCounts', 'burnup', 'burndown'] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

/** What a kind is called where nothing else names it. */
export const WIDGET_KIND_NAMES: Record<WidgetKind, string> = {
  statusCounts: 'Cards per status',
  burnup: 'Burn-up',
  burndown: 'Burn-down',
};

/** The chart kinds: they follow a goal of their lane, or the whole lane, over a window of weeks. */
export const CHART_KINDS: readonly WidgetKind[] = ['burnup', 'burndown'];

export interface Widget {
  id: Id;
  laneId: Id;
  kind: WidgetKind;
  /** A label; absent shows the kind's default (or the goal's title). */
  title?: string;
  /**
   * Burn-up only: the value card it follows; absent, it follows every card of its lane. May
   * name a goal that is gone ("Goal removed").
   */
  valueCardId?: Id;
  /** Burn-up only: the velocity window in weeks; absent means `DEFAULT_WEEKS`. */
  weeks?: number;
}

/**
 * One widget's changes: null clears a title, the weeks (back to the default) or a burn-up's goal (it then follows its
 * lane). The kind never changes.
 */
export interface WidgetPatch {
  title?: string | null;
  valueCardId?: Id | null;
  weeks?: number | null;
}

export type WidgetCommand = Extract<Command, { type: `widget.${string}` }>;

export const MAX_LANE_WIDGETS = 6;
export const MAX_WIDGET_TITLE = 80;
export const DEFAULT_WEEKS = 4;
export const MAX_WEEKS = 12;

const PATCHABLE: (keyof WidgetPatch)[] = ['title', 'valueCardId', 'weeks'];

/** The board's widgets; a board stored without any has none. */
export function widgetsOf(board: Board): Widget[] {
  return board.widgets ?? [];
}

/** One lane's widgets, in order. */
export function laneWidgets(board: Board, laneId: Id): Widget[] {
  return widgetsOf(board).filter((w) => w.laneId === laneId);
}

/** Problems with the board's widgets (shapes, lanes, limits); an empty array means they are fine. */
export function widgetErrors(board: Board): string[] {
  if (board.widgets === undefined) return [];
  if (!Array.isArray(board.widgets)) return ['widgets must be a list'];
  const errors: string[] = [];
  const lanes = new Set(board.lanes.map((l) => l.id));
  const perLane = new Map<Id, number>();
  for (const w of board.widgets as unknown[]) {
    if (!isObject(w) || typeof w.id !== 'string' || w.id === '') {
      errors.push('a widget needs an id');
      continue;
    }
    const who = `widget "${w.id}"`;
    for (const key of Object.keys(w)) {
      if (!['id', 'laneId', 'kind', 'title', 'valueCardId', 'weeks'].includes(key)) {
        errors.push(`${who}: unknown field "${key}"`);
      }
    }
    if (typeof w.laneId !== 'string' || !lanes.has(w.laneId)) errors.push(`${who}: unknown lane "${String(w.laneId)}"`);
    else perLane.set(w.laneId, (perLane.get(w.laneId) ?? 0) + 1);
    if (!(WIDGET_KINDS as readonly unknown[]).includes(w.kind)) {
      errors.push(`${who}: kind must be one of ${WIDGET_KINDS.join(', ')}`);
    }
    if (w.title !== undefined && !(typeof w.title === 'string' && w.title.length <= MAX_WIDGET_TITLE)) {
      errors.push(`${who}: title must be text of at most ${MAX_WIDGET_TITLE} characters`);
    }
    const chart = (CHART_KINDS as readonly unknown[]).includes(w.kind);
    if (chart && w.valueCardId !== undefined && !(typeof w.valueCardId === 'string' && w.valueCardId !== '')) {
      errors.push(`${who}: a chart's value card must be an id`);
    }
    if (!chart && w.valueCardId !== undefined) errors.push(`${who}: only a burn-up or burn-down follows a value card`);
    if (w.weeks !== undefined) {
      if (!chart) errors.push(`${who}: only a burn-up or burn-down has weeks`);
      else if (!(Number.isInteger(w.weeks) && (w.weeks as number) >= 1 && (w.weeks as number) <= MAX_WEEKS)) {
        errors.push(`${who}: weeks must be a whole number from 1 to ${MAX_WEEKS}`);
      }
    }
  }
  for (const [laneId, n] of perLane) {
    if (n > MAX_LANE_WIDGETS) errors.push(`lane "${laneId}" may hold at most ${MAX_LANE_WIDGETS} widgets`);
  }
  return errors;
}

function widgetOf(board: Board, widgetId: Id): Widget {
  const widget = widgetsOf(board).find((w) => w.id === widgetId);
  if (!widget) throw new CommandError('not_found', `widget "${widgetId}" not found`);
  return widget;
}

/** Puts `widget` at `index` among its lane's widgets (the list order of the others is kept). */
function insert(board: Board, widget: Widget, index: number | undefined): number {
  const list = widgetsOf(board);
  const lane = list.filter((w) => w.laneId === widget.laneId);
  const at = index ?? lane.length;
  if (!Number.isInteger(at) || at < 0 || at > lane.length) {
    throw new CommandError('invalid', `widget index ${at} is out of range`);
  }
  // Before the lane's widget now at `at`, or right after the lane's last one (else at the end of the list).
  const before = lane[at];
  const last = lane[lane.length - 1];
  const pos = before ? list.indexOf(before) : last ? list.indexOf(last) + 1 : list.length;
  board.widgets = [...list.slice(0, pos), widget, ...list.slice(pos)];
  return at;
}

/** Takes the widget out of the list; answers its index among its lane's widgets. */
function take(board: Board, widget: Widget): number {
  const index = laneWidgets(board, widget.laneId).indexOf(widget);
  const rest = widgetsOf(board).filter((w) => w !== widget);
  if (rest.length) board.widgets = rest;
  else delete board.widgets;
  return index;
}

/** The four widget commands, applied to the board copy in place. */
export function applyWidgetCommand(board: Board, cmd: WidgetCommand, ctx: ApplyContext): Outcome {
  switch (cmd.type) {
    case 'widget.add': {
      if (!isObject(cmd.widget)) throw new CommandError('invalid', 'widget.add needs a widget');
      const { id: given, ...rest } = cmd.widget;
      laneOf(board, rest.laneId);
      const id = given ?? ctx.newId();
      if (widgetsOf(board).some((w) => w.id === id))
        throw new CommandError('conflict', `widget "${id}" already exists`);
      const widget: Widget = { id, ...structuredClone(rest) };
      const index = insert(board, widget, cmd.index);
      return {
        resolved: { type: 'widget.add', widget: { ...widget }, index },
        inverse: { type: 'widget.remove', widgetId: id },
        cardIds: [],
      };
    }
    case 'widget.update': {
      const widget = widgetOf(board, cmd.widgetId);
      if (!isObject(cmd.patch)) throw new CommandError('invalid', 'widget.update needs a patch');
      for (const key of Object.keys(cmd.patch)) {
        if (UNSAFE_KEYS.includes(key) || !(PATCHABLE as string[]).includes(key)) {
          throw new CommandError('invalid', `widget field "${key}" cannot be patched`);
        }
      }
      const old: WidgetPatch = {};
      for (const key of PATCHABLE) {
        const value = cmd.patch[key];
        if (value === undefined) continue;
        (old as Record<string, unknown>)[key] = widget[key] ?? null;
        if (value === null) delete widget[key];
        else (widget as unknown as Record<string, unknown>)[key] = value;
      }
      return { resolved: cmd, inverse: { type: 'widget.update', widgetId: widget.id, patch: old }, cardIds: [] };
    }
    case 'widget.move': {
      const widget = widgetOf(board, cmd.widgetId);
      laneOf(board, cmd.laneId);
      const from = { laneId: widget.laneId, index: take(board, widget) };
      widget.laneId = cmd.laneId;
      insert(board, widget, cmd.index);
      return {
        resolved: cmd,
        inverse: { type: 'widget.move', widgetId: widget.id, laneId: from.laneId, index: from.index },
        cardIds: [],
      };
    }
    case 'widget.remove': {
      const widget = widgetOf(board, cmd.widgetId);
      const index = take(board, widget);
      return { resolved: cmd, inverse: { type: 'widget.add', widget, index }, cardIds: [] };
    }
  }
}
