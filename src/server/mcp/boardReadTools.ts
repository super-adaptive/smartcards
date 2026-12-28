// get_board, the MCP server's board read (#55): the full board, a compact one, or a layout view, with server-side card
// filters, a field projection and paging, so a large board fits in one tool result.

import { allLinkedProgress } from '../../shared/derive';
import { cardVisibility, normalizeFilter } from '../../shared/filters';
import { boardLayout, columnBands, layoutProblems, minContentWidth } from '../../shared/layout';
import type { Board, Card, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import {
  type Args,
  columnArg,
  type Json,
  laneId,
  optNumber,
  optString,
  statusId,
  ToolError,
  typeId,
  zoneId,
} from './args';
import { brainstormSection } from './brainstormTools';
import { boardArg } from './canvasTools';
import { clonesView } from './cloneTools';
import { storyMapSection } from './storyMapTools';
import { valueCardId } from './widgetTools';

type View = 'full' | 'compact' | 'layout';
const VIEWS: readonly View[] = ['full', 'compact', 'layout'];
const LAYOUT_CARD_KEYS = ['id', 'lane', 'column', 'x', 'y', 'title'];
const COMPACT_CARD_KEYS = ['id', 'title', 'status', 'lane', 'zone', 'priority', 'owner'];
const FULL_CARD_KEYS = ['id', 'laneId', 'zoneId', 'x', 'y', 'title', 'typeId', 'statusId', 'priority', 'owner'];
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

/** The cards the filters let through: lane, column, status, type and value card, by id or name. */
function filteredCards(b: Board, a: Args): Card[] {
  const lane = optString(a, 'lane');
  const column = columnArg(a);
  const status = optString(a, 'status');
  const type = optString(a, 'type');
  const goal = optString(a, 'value_card');
  const wantType = type === undefined ? undefined : typeId(b, type);
  const wantGoal = goal === undefined ? undefined : valueCardId(b, goal);
  // The client's own filter for lane, column and status; type and value card are exact matches it can't say.
  const filter = normalizeFilter({
    laneIds: lane === undefined ? null : [laneId(b, lane)],
    zoneIds: column === undefined ? null : [zoneId(b, column)],
    hiddenStatusIds: status === undefined ? [] : b.statuses.map((s) => s.id).filter((id) => id !== statusId(b, status)),
  });
  return b.cards.filter(
    (c) =>
      cardVisibility(b, c, filter, new Set()) === 'visible' &&
      (wantType === undefined || c.typeId === wantType) &&
      (wantGoal === undefined || (c.valueCardIds ?? []).includes(wantGoal)),
  );
}

/** Lane order, then top to bottom, then left to right: a stable order to page through. */
function inBoardOrder(b: Board, cards: Card[]): Card[] {
  const rank = new Map(b.lanes.map((l, i) => [l.id, i]));
  return [...cards].sort(
    (p, q) => (rank.get(p.laneId) ?? 0) - (rank.get(q.laneId) ?? 0) || p.y - q.y || p.x - q.x || (p.id < q.id ? -1 : 1),
  );
}

function pageArgs(a: Args): { limit: number; offset: number } {
  const limit = optNumber(a, 'limit') ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ToolError(`limit must be a whole number, 1 to ${MAX_LIMIT}`);
  }
  const offset = optNumber(a, 'offset') ?? 0;
  if (!Number.isInteger(offset) || offset < 0) throw new ToolError('offset must be a whole number, 0 or more');
  return { limit, offset };
}

/** Keeps the asked keys of each card; an unknown key is refused, naming the ones there are. */
function projected(cards: Record<string, unknown>[], a: Args, base: readonly string[]): Record<string, unknown>[] {
  const fields = a.fields;
  if (fields === undefined) return cards;
  if (!Array.isArray(fields) || fields.length === 0 || !fields.every((f) => typeof f === 'string')) {
    throw new ToolError('fields must be a non-empty list of card keys');
  }
  const allowed = new Set([...base, ...cards.flatMap((c) => Object.keys(c))]);
  const unknown = fields.filter((f) => !allowed.has(f));
  if (unknown.length) {
    throw new ToolError(`unknown field ${unknown.map((f) => `"${f}"`).join(', ')}: use ${[...allowed].join(', ')}`);
  }
  return cards.map((c) => Object.fromEntries(fields.filter((f) => f in c).map((f) => [f, c[f]])));
}

const NARROWING = ['lane', 'column', 'zone', 'status', 'type', 'value_card', 'fields', 'limit', 'offset'];

export async function getBoard(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  const { boardId } = boardArg(ctx, a, principal);
  const b = ctx.store.get(boardId);
  const narrowed = NARROWING.some((k) => a[k] !== undefined);
  const asked = optString(a, 'view');
  if (asked !== undefined && !VIEWS.includes(asked as View))
    throw new ToolError('view must be full, compact or layout');
  // Narrowing a board is for reading less of it: then the compact view is the default.
  const view: View = (asked as View | undefined) ?? (a.compact === true || narrowed ? 'compact' : 'full');
  const clones = clonesView(ctx, b);
  const { clonedOn } = clones;
  const story = storyMapSection(b, ctx.store);
  const mark = (id: Id) => story?.mark(id) ?? {};

  // Only a narrowed read or the layout view pages: get_board without the new options answers as before.
  const paging = narrowed || view === 'layout';
  const all = paging ? inBoardOrder(b, filteredCards(b, a)) : b.cards;
  const { limit, offset } = paging ? pageArgs(a) : { limit: all.length, offset: 0 };
  const page = all.slice(offset, offset + limit);
  const paged = paging
    ? { total: all.length, ...(offset + limit < all.length && { next_offset: offset + limit }) }
    : {};

  if (view === 'layout') {
    const counts = new Map<Id, number>();
    for (const c of b.cards) counts.set(c.laneId, (counts.get(c.laneId) ?? 0) + 1);
    const cards = page.map((c) => ({ id: c.id, lane: c.laneId, column: c.zoneId, x: c.x, y: c.y, title: c.title }));
    return {
      id: b.id,
      title: b.title,
      version: b.version,
      layout: { ...boardLayout(b), minContentWidth: minContentWidth(b) },
      lanes: b.lanes.map((l) => ({ id: l.id, title: l.title, height: l.height, cards: counts.get(l.id) ?? 0 })),
      columns: columnBands(b).map((z) => ({ id: z.id, name: z.name, x: z.x, width: z.width })),
      cards: projected(cards, a, LAYOUT_CARD_KEYS),
      ...paged,
      problems: layoutProblems(b),
    };
  }

  const markedClones = clones.clones.map((k) => ({ ...k, ...mark(k.id) }));
  const codeTypes = b.types
    .filter((t) => t.codeType)
    .map((t) => {
      const type = ctx.opts.cardTypes?.get(t.codeType as Id);
      return { type: t.id, codeType: t.codeType, available: type !== undefined, fields: type?.manifest.fields ?? [] };
    });
  if (view === 'full') {
    const full = markedClones.length ? { ...b, clones: markedClones } : b;
    const cards = page.map((c) => ({ ...c, ...clonedOn(c.id), ...mark(c.id) }));
    return {
      ...full,
      ...(story && { story_map: story.story_map }),
      ...brainstormSection(b),
      cards: projected(cards, a, FULL_CARD_KEYS),
      ...paged,
      ...(codeTypes.length && { codeTypes }),
    };
  }
  const progress = allLinkedProgress(b);
  const cards = page.map((c) => ({
    ...clonedOn(c.id),
    ...mark(c.id),
    id: c.id,
    title: c.title,
    status: c.statusId,
    lane: c.laneId,
    zone: c.zoneId,
    priority: c.priority,
    owner: c.owner?.id ?? null,
  }));
  return {
    ...(codeTypes.length ? { codeTypes } : {}),
    id: b.id,
    title: b.title,
    version: b.version,
    ...(story && { story_map: story.story_map }),
    ...brainstormSection(b),
    lanes: b.lanes.map((l) => ({
      id: l.id,
      title: l.title,
      valueCards: l.valueCards.map((v) => ({ ...v, linked: progress.get(v.id) ?? null })),
    })),
    ...(markedClones.length && { clones: markedClones }),
    cards: projected(cards, a, COMPACT_CARD_KEYS),
    ...paged,
  };
}
