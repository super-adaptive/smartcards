// The MCP batch tool (#51): many single-board write calls as one change, one log entry and one undo step.
//
// Each item runs through its own tool, unchanged, against a working copy of the board: a store whose `apply` applies
// the command to the copy with the shared apply and records what it resolved to, writing nothing. `$KEY` arguments
// name what an earlier item made. The recorded steps then go to the real store as one batch, through the normal
// guard, so the queue turn checks every step again and a change in between cannot shift what was planned.

import { applyCommand, CommandError } from '../../shared/commands';
import type { Board, ChangeEntry, Command, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import { ensureOnRoster } from '../auth/roster';
import type { ToolContext } from '../mcp';
import type { Applied, BoardStore } from '../store';
import { type Args, actorOf, type Json, ToolError } from './args';
import { boardTool, boardWriter } from './boardTools';
import { boardArg } from './canvasTools';
import { applyBoardCommandTool } from './commandTools';
import { createLane, setLane } from './laneTools';
import { removeWidget, setWidget } from './widgetTools';

type Handler = (ctx: ToolContext, a: Args, principal: Principal) => Promise<Json>;
const board =
  (name: string): Handler =>
  (ctx, a, principal) =>
    boardTool(ctx, name, a, principal);
/** The single-board write tools a batch may hold. */
const TOOLS: Record<string, Handler> = {
  create_card: board('create_card'),
  update_card: board('update_card'),
  set_status: board('set_status'),
  move_card: board('move_card'),
  add_note: board('add_note'),
  set_column: board('set_column'),
  add_value_card: board('add_value_card'),
  add_relation: board('add_relation'),
  remove_relation: board('remove_relation'),
  retype_relation: board('retype_relation'),
  reverse_relation: board('reverse_relation'),
  create_lane: createLane,
  set_lane: setLane,
  set_widget: setWidget,
  remove_widget: removeWidget,
  apply_command: applyBoardCommandTool,
};
export const BATCH_TOOLS = Object.keys(TOOLS);
export const MAX_BATCH_ITEMS = 500;

/** Arguments that take an id, where a `$KEY` must name an earlier item. */
const ID_ARGS = new Set([
  'card',
  'from',
  'to',
  'lane',
  'column',
  'zone',
  'after',
  'move_cards_to',
  'widget',
  'relation',
]);
const ID_LISTS = new Set(['value_cards', 'related_to']);
const KEY = /^\$[A-Za-z0-9_.:-]+$/;

/** The store the items see: the copy for the batch's board, the real store for everything else. */
function workingStore(real: BoardStore, boardId: Id, copy: { board: Board }, steps: Command[]): BoardStore {
  return new Proxy(real, {
    get(target, key) {
      if (key === 'get') return (id: Id) => (id === boardId ? structuredClone(copy.board) : target.get(id));
      if (key === 'peek') {
        return (id: Id) => (id === boardId ? { board: copy.board, changes: [] } : target.peek(id));
      }
      if (key === 'apply') {
        return async (id: Id, command: Command, actor: ChangeEntry['actor']): Promise<Applied> => {
          if (id !== boardId) throw new ToolError('a batch item may only change the batch board');
          const result = applyCommand(copy.board, command, {
            actor,
            now: target.now(),
            newId: target.newId,
            settle: true,
            boardTypes: target.boardTypes,
          });
          copy.board = result.board;
          steps.push(...(result.resolved.type === 'batch' ? result.resolved.commands : [result.resolved]));
          const change = { seq: 0, at: target.now(), actor, command: result.resolved, inverse: result.inverse };
          return { board: structuredClone(result.board), change: change as ChangeEntry };
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Every id the board holds, so what an item made can be found. */
function idsOf(b: Board): Id[] {
  return [
    ...b.cards.map((c) => c.id),
    ...b.lanes.map((l) => l.id),
    ...b.zones.map((z) => z.id),
    ...b.lanes.flatMap((l) => l.valueCards.map((v) => v.id)),
    ...(b.widgets ?? []).map((w) => w.id),
    ...b.relations.map((r) => r.id),
  ];
}

/** The item's arguments with `$KEY`s swapped for ids; a key no earlier item set is refused where an id belongs. */
function withKeys(args: Args, keys: Map<string, Id>, later: Set<string>): Args {
  const swap = (name: string, v: unknown): unknown => {
    if (typeof v !== 'string' || !KEY.test(v)) return v;
    const id = keys.get(v.slice(1));
    if (id !== undefined) return id;
    if (later.has(v.slice(1))) throw new ToolError(`${v} names a later item: an item can only use keys set before it`);
    if (ID_ARGS.has(name) || ID_LISTS.has(name)) throw new ToolError(`${v} names no item of this batch`);
    return v;
  };
  return Object.fromEntries(
    Object.entries(args).map(([name, v]) => [name, Array.isArray(v) ? v.map((x) => swap(name, x)) : swap(name, v)]),
  );
}

type Item = { tool: string; args: Args; key?: string };

function itemsOf(a: Args): Item[] {
  const items = a.items;
  if (!Array.isArray(items) || items.length === 0) throw new ToolError('items must be a non-empty list');
  if (items.length > MAX_BATCH_ITEMS) throw new ToolError(`a batch holds at most ${MAX_BATCH_ITEMS} items`);
  const keys = new Set<string>();
  return items.map((raw, i) => {
    const where = `item ${i + 1}`;
    if (typeof raw !== 'object' || raw === null) throw new ToolError(`${where}: must be { tool, args, key? }`);
    const { tool, args = {}, key } = raw as Record<string, unknown>;
    if (typeof tool !== 'string' || !(tool in TOOLS)) {
      throw new ToolError(
        `${where}: tool "${String(tool)}" is not allowed in a batch (allowed: ${BATCH_TOOLS.join(', ')})`,
      );
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args))
      throw new ToolError(`${where}: args must be an object`);
    if (key !== undefined) {
      if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]+$/.test(key))
        throw new ToolError(`${where}: key must be letters, digits and _ . : -`);
      if (keys.has(key)) throw new ToolError(`${where}: key "${key}" is used twice`);
      keys.add(key);
    }
    return { tool, args: args as Args, ...(key !== undefined && { key: key as string }) };
  });
}

export async function batchTool(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  if (a.undo !== undefined) throw new ToolError('undo is not available over MCP');
  const items = itemsOf(a);
  // The write right and the roster join first, on the real board, so no item's plan carries the join.
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  await ensureOnRoster(ctx.store, boardId, principal.user);
  const actor = actorOf(a, principal);
  const copy = { board: ctx.store.get(boardId) };
  const steps: Command[] = [];
  const working = { ...ctx, store: workingStore(ctx.store, boardId, copy, steps) };
  const keys = new Map<string, Id>();
  const later = new Set(items.flatMap((it) => (it.key ? [it.key] : [])));
  for (const [i, item] of items.entries()) {
    if (item.key) later.delete(item.key);
    const label = `item ${i + 1}${item.key ? ` (key ${item.key})` : ''}`;
    try {
      if (item.args.board !== undefined && item.args.board !== boardId) {
        throw new ToolError(`board must be the batch's board, "${boardId}"`);
      }
      const before = new Set(idsOf(copy.board));
      const args = {
        ...withKeys(item.args, keys, later),
        board: boardId,
        agent_id: actor.kind === 'agent' ? actor.agentId : a.agent_id,
        initiative: a.initiative,
      };
      await TOOLS[item.tool]!(working, args, principal);
      if (item.key) {
        const made = idsOf(copy.board).find((id) => !before.has(id));
        if (made === undefined) throw new ToolError('it made nothing a key could name');
        keys.set(item.key, made);
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof CommandError) throw new CommandError(e.code, `${label}: ${reason}`);
      throw new ToolError(`${label}: ${reason}`);
    }
  }
  if (steps.length === 0) return { keys: Object.fromEntries(keys), change: null, url: ctx.urlFor(boardId) };
  const applied = await apply({ type: 'batch', commands: steps });
  return {
    keys: Object.fromEntries(keys),
    change: { seq: applied.change.seq, at: applied.change.at, steps: steps.length },
    url: ctx.urlFor(boardId),
  };
}
