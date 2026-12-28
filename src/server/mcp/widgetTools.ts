// Lane widget tools of the MCP server: adding, editing, moving and removing widgets, and reading a goal's or a lane's
// burn-up.

import { burndownBars } from '../../shared/burndown';
import { type Burnup, type BurnupScope, burnup } from '../../shared/burnup';
import type { Board, Command, Id } from '../../shared/types';
import { laneWidgets, type WidgetKind, type WidgetPatch, widgetsOf } from '../../shared/widgets';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type Args, laneId, optString, reqString, ToolError } from './args';
import { boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

/** A value card of the board by id, else by exact (case-insensitive) title; the goal must exist. */
export function valueCardId(b: Board, value: string): Id {
  const all = b.lanes.flatMap((l) => l.valueCards);
  const byId = all.find((v) => v.id === value);
  if (byId) return byId.id;
  const named = all.filter((v) => v.title.toLowerCase() === value.toLowerCase());
  if (named.length === 1) return named[0]!.id;
  throw new ToolError(
    named.length ? `value card "${value}" is ambiguous: use its id` : `value card "${value}" not found`,
  );
}

function weeksArg(a: Args): number | null | undefined {
  const w = a.weeks;
  if (w === undefined || w === null) return w;
  if (!Number.isInteger(w)) throw new ToolError('weeks must be a whole number');
  return w as number;
}

export async function setWidget(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply, board } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const b = board();
  const ref = optString(a, 'widget');
  const title = a.title;
  if (title !== undefined && title !== null && typeof title !== 'string') throw new ToolError('title must be text');
  const weeks = weeksArg(a);
  const goal = optString(a, 'value_card');
  const index = a.index;
  if (index !== undefined && !Number.isInteger(index)) throw new ToolError('index must be a whole number');
  let id: Id;
  if (ref === undefined) {
    const kind = reqString(a, 'kind') as WidgetKind;
    const lane = laneId(b, reqString(a, 'lane'));
    const applied = await apply({
      type: 'widget.add',
      widget: {
        laneId: lane,
        kind,
        ...(typeof title === 'string' && { title }),
        ...(goal !== undefined && { valueCardId: valueCardId(b, goal) }),
        ...(typeof weeks === 'number' && { weeks }),
      },
      ...(index !== undefined && { index: index as number }),
    });
    const cmd = applied.change.command;
    id = cmd.type === 'widget.add' ? (cmd.widget.id as Id) : '';
  } else {
    const widget = widgetsOf(b).find((w) => w.id === ref);
    if (!widget) throw new ToolError(`widget "${ref}" not found`);
    id = widget.id;
    const patch: WidgetPatch = {
      ...(title !== undefined && { title: title as string | null }),
      ...(goal !== undefined && { valueCardId: valueCardId(b, goal) }),
      ...(a.value_card === null && { valueCardId: null }),
      ...(weeks !== undefined && { weeks }),
    };
    const steps: Command[] = [];
    if (Object.keys(patch).length) steps.push({ type: 'widget.update', widgetId: id, patch });
    const lane = optString(a, 'lane');
    if (lane !== undefined || index !== undefined) {
      const to = lane !== undefined ? laneId(b, lane) : widget.laneId;
      const others = laneWidgets(b, to).filter((w) => w.id !== id).length;
      steps.push({ type: 'widget.move', widgetId: id, laneId: to, index: (index as number | undefined) ?? others });
    }
    if (steps.length === 0) throw new ToolError('nothing to change: give title, value_card, weeks, lane or index');
    await apply(steps.length === 1 ? steps[0]! : { type: 'batch', commands: steps });
  }
  return { widget: widgetsOf(board()).find((w) => w.id === id), url: ctx.urlFor(boardId) };
}

export async function removeWidget(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const widgetId = reqString(a, 'widget');
  await apply({ type: 'widget.remove', widgetId });
  return { removed: widgetId, url: ctx.urlFor(boardId) };
}

/** The burn-up the tool's arguments name: `lane` or `value_card`, exactly one. */
function burnupOf(ctx: ToolContext, a: Args, principal: Principal): Burnup {
  const { boardId } = boardArg(ctx, a, principal);
  const held = ctx.store.peek(boardId);
  if (!held) throw new ToolError(`board "${boardId}" not found`);
  const weeks = weeksArg(a);
  const goal = optString(a, 'value_card');
  const lane = optString(a, 'lane');
  if ((goal === undefined) === (lane === undefined)) throw new ToolError('give either lane or value_card');
  const scope: BurnupScope =
    goal !== undefined ? { valueCardId: valueCardId(held.board, goal) } : { laneId: laneId(held.board, lane!) };
  return burnup(held.board, held.changes, scope, {
    now: new Date().toISOString(),
    ...(typeof weeks === 'number' && { weeks }),
  });
}

export function getBurnup(ctx: ToolContext, a: Args, principal: Principal) {
  return burnupOf(ctx, a, principal);
}

export function getBurndown(ctx: ToolContext, a: Args, principal: Principal) {
  const b = burnupOf(ctx, a, principal);
  return {
    valueCardId: b.valueCardId,
    laneId: b.laneId,
    title: b.title,
    now: b.now,
    weeks: b.weeks,
    ...burndownBars(b),
  };
}
