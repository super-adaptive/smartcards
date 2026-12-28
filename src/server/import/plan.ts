// What importing a document means for a board (#54), worked out without writing anything: pure, so it is tested alone.
// The plan is a list of commands for one batch plus the summary the preview shows; running it again on the board it
// produced finds nothing to do, because cards are matched by their key (#52).

import { MAX_GROUP_LENGTH } from '../../shared/cardGroups';
import { cardWithKey, validKey } from '../../shared/cardKeys';
import { CommandError } from '../../shared/commands';
import {
  COLUMN_ROLES,
  type ColumnRole,
  type Columns,
  type ImportPlan,
  type PlanCard,
  type Subheadings,
} from '../../shared/documentImport';
import { placeCard } from '../../shared/placement';
import type { Board, Card, CardPatch, Command, Id } from '../../shared/types';
import { type DocTable, type ParsedDoc, plainText, urlOf } from './parse';

export const MAX_IMPORT_CARDS = 1000;
/** Rows outside every `##` section go to a lane of this name. */
export const UNSECTIONED_LANE = 'Imported';
/** The relation type an "After" column makes: "this card needs X" (from the row's card to X). */
export const NEEDS = 'needs';

export { COLUMN_ROLES, type ColumnRole, type Columns, type ImportPlan, type PlanCard, type Subheadings };

/** Header names each role takes by default, compared in lower case. */
const DEFAULT_HEADERS: Record<ColumnRole, string[]> = {
  key: ['key', 'ticket', 'id', 'issue'],
  title: ['title', 'name', 'summary'],
  description: ['description', 'details'],
  status: ['status', 'state'],
  link: ['link', 'url'],
  after: ['after', 'depends on', 'needs', 'dependencies'],
};

export interface Planned {
  plan: ImportPlan;
  commands: Command[];
}

interface Row {
  key: string | null;
  title: string;
  description?: string;
  status?: string;
  /** undefined: no link column; null: an empty cell. */
  link?: string | null;
  after: string[];
  lane: string;
  sub: string | null;
  line: number;
}

const lower = (s: string) => s.trim().toLowerCase();
const fmt = (n: number) => n.toLocaleString('en-US');

/** The column each role reads in one table: index, or -1. */
function tableColumns(t: DocTable, columns: Columns, warn: (w: string) => void): Record<ColumnRole, number> {
  const headers = t.headers.map(lower);
  const out = {} as Record<ColumnRole, number>;
  const used = new Set<number>();
  for (const role of COLUMN_ROLES) {
    const asked = columns[role];
    let at = -1;
    if (asked === null) at = -1;
    else if (asked !== undefined) {
      at = headers.indexOf(lower(asked));
      if (at < 0) warn(`the table at line ${t.line} has no column "${asked}" for ${role}`);
    } else at = headers.findIndex((h, i) => !used.has(i) && DEFAULT_HEADERS[role].includes(h));
    out[role] = at;
    if (at >= 0) used.add(at);
  }
  // No title column: the description becomes the title; failing that, the first column nothing else reads.
  if (out.title < 0 && columns.title === undefined) {
    if (out.description >= 0 && columns.description === undefined) {
      out.title = out.description;
      out.description = -1;
    } else out.title = t.headers.findIndex((_, i) => !used.has(i));
  }
  return out;
}

/** The document's rows with their roles read, in order; skipped rows say why in the warnings. */
function readRows(doc: ParsedDoc, columns: Columns, warn: (w: string) => void) {
  const rows: Row[] = [];
  const chosen = Object.fromEntries(COLUMN_ROLES.map((r) => [r, null])) as Record<ColumnRole, string | null>;
  const seen = new Map<string, number>();
  for (const t of doc.tables) {
    const at = tableColumns(t, columns, warn);
    for (const role of COLUMN_ROLES) if (chosen[role] === null && at[role] >= 0) chosen[role] = t.headers[at[role]]!;
    if (at.title < 0) {
      warn(`the table at line ${t.line} has no title column: its rows are skipped`);
      continue;
    }
    if (at.key < 0 && t.rows.length) {
      warn(`the table at line ${t.line} has no key column: importing it again creates its cards again`);
    }
    const lane = t.lane?.trim() || UNSECTIONED_LANE;
    for (const { cells, line } of t.rows) {
      const cell = (role: ColumnRole) => (at[role] >= 0 ? cells[at[role]]! : undefined);
      const title = plainText(cell('title') ?? '');
      if (title === '') {
        warn(`line ${line}: no title, the row is skipped`);
        continue;
      }
      let key: string | null = at.key >= 0 ? plainText(cell('key')!) || null : null;
      if (key !== null && !validKey(key)) {
        warn(`line ${line}: "${key}" can't be a key (1 to 64 characters, no spaces), so the card gets none`);
        key = null;
      }
      if (key !== null) {
        const first = seen.get(key);
        if (first !== undefined) {
          warn(`duplicate key "${key}" on lines ${first} and ${line}: the later row is skipped`);
          continue;
        }
        seen.set(key, line);
      }
      const rawLink = cell('link');
      const link = rawLink === undefined ? undefined : rawLink.trim() === '' ? null : urlOf(rawLink);
      if (rawLink !== undefined && rawLink.trim() !== '' && link === null) {
        warn(`line ${line}: "${plainText(rawLink)}" is not a link, so it is left out`);
      }
      const after = plainText(cell('after') ?? '')
        .split(/[,;\n]/)
        .map((k) => k.trim())
        .filter((k) => k !== '' && k !== '-' && k !== '—');
      rows.push({
        key,
        title,
        ...(at.description >= 0 ? { description: plainText(cell('description')!) } : {}),
        ...(at.status >= 0 ? { status: plainText(cell('status')!) } : {}),
        ...(link !== undefined ? { link } : {}),
        after: [...new Set(after)],
        lane,
        sub: t.subheading?.trim() || null,
        line,
      });
    }
  }
  return { rows, chosen };
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * The steps that make the board show the document, and the summary of them. Lanes are matched by exact title, goals by
 * title within their lane, cards by key; a known card changes only where it differs. Throws `invalid` past the limits.
 */
export function planDocument(
  board: Board,
  doc: ParsedDoc,
  opts: { columns?: Columns; subheadings?: Subheadings; newId: () => Id },
): Planned {
  const subheadings = opts.subheadings ?? 'goal';
  const total = doc.tables.reduce((n, t) => n + t.rows.length, 0);
  if (total > MAX_IMPORT_CARDS) {
    throw new CommandError('invalid', `the document has ${fmt(total)} rows; at most ${fmt(MAX_IMPORT_CARDS)} cards`);
  }
  const warnings: string[] = [];
  const warn = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const { rows, chosen } = readRows(doc, opts.columns ?? {}, warn);
  const commands: Command[] = [];

  // Lanes, in document order: an existing one by exact title, else a new one.
  const laneIds = new Map<string, Id>();
  const lanes: ImportPlan['lanes'] = [];
  for (const r of rows) {
    if (laneIds.has(r.lane)) continue;
    const held = board.lanes.find((l) => l.title.trim() === r.lane);
    const id = held?.id ?? opts.newId();
    if (!held) commands.push({ type: 'lane.create', lane: { id, title: r.lane } });
    laneIds.set(r.lane, id);
    lanes.push({ title: r.lane, new: !held, cards: 0 });
  }
  for (const r of rows) lanes.find((l) => l.title === r.lane)!.cards++;

  // Goals: a value card per sub-heading of a lane, matched by title (exact, then any case), made when missing.
  const goalIds = new Map<string, Id>();
  const goals: NonNullable<ImportPlan['goals']> = [];
  const docGoalsOfLane = new Map<Id, Set<Id>>();
  if (subheadings === 'goal') {
    for (const r of rows) {
      if (r.sub === null) continue;
      const laneId = laneIds.get(r.lane)!;
      const k = `${laneId}\n${r.sub}`;
      if (!goalIds.has(k)) {
        const lane = board.lanes.find((l) => l.id === laneId);
        const held =
          lane?.valueCards.find((v) => v.title.trim() === r.sub) ??
          lane?.valueCards.find((v) => lower(v.title) === lower(r.sub!));
        const id = held?.id ?? opts.newId();
        if (!held) commands.push({ type: 'valueCard.add', laneId, valueCard: { id, title: r.sub } });
        goalIds.set(k, id);
        goals.push({ lane: r.lane, title: r.sub, new: !held, cards: 0 });
        docGoalsOfLane.set(laneId, (docGoalsOfLane.get(laneId) ?? new Set()).add(id));
      }
      goals.find((g) => g.lane === r.lane && g.title === r.sub)!.cards++;
    }
  }
  const groups: NonNullable<ImportPlan['groups']> = [];
  const groupOf = (r: Row) => (r.sub === null ? undefined : r.sub.slice(0, MAX_GROUP_LENGTH).trim());
  if (subheadings === 'group') {
    for (const r of rows) {
      const g = groupOf(r);
      if (g === undefined) continue;
      const held = groups.find((x) => x.lane === r.lane && x.title === g);
      if (held) held.cards++;
      else groups.push({ lane: r.lane, title: g, cards: 1 });
    }
  }

  // Statuses by name (any case), then by id; an unknown one is the first status for a new card and left alone on a known.
  const statusOf = (r: Row): Id | undefined => {
    if (r.status === undefined || r.status === '') return undefined;
    const hit =
      board.statuses.find((s) => lower(s.name) === lower(r.status!)) ?? board.statuses.find((s) => s.id === r.status);
    if (!hit) warn(`unknown status "${r.status}": new cards get "${board.statuses[0]?.name}", known cards keep theirs`);
    return hit?.id;
  };

  // Cards: which board card each row is (by key), or a new id.
  const cardIdOf = new Map<Row, Id>();
  const held = new Map<Row, Card>();
  for (const r of rows) {
    const card = r.key !== null ? cardWithKey(board, r.key) : undefined;
    if (card) held.set(r, card);
    cardIdOf.set(r, card?.id ?? opts.newId());
  }
  const byKey = new Map(rows.flatMap((r) => (r.key !== null ? [[r.key, cardIdOf.get(r)!] as const] : [])));
  const docCardIds = new Set(cardIdOf.values());

  // Relations: "After" keys, in the document or on the board; the import owns `needs` between two document cards.
  const hasNeeds = board.relationTypes.some((t) => t.id === NEEDS);
  if (!hasNeeds && rows.some((r) => r.after.length))
    warn(`the board has no "${NEEDS}" relation type: "After" is left out`);
  const wanted = new Map<Id, Set<Id>>();
  for (const r of rows) {
    if (!hasNeeds) break;
    const from = cardIdOf.get(r)!;
    for (const k of r.after) {
      const to = byKey.get(k) ?? cardWithKey(board, k)?.id;
      if (to === undefined) warn(`line ${r.line}: "After" names "${k}", which is not in the document or on the board`);
      else if (to === from) warn(`line ${r.line}: a card can't come after itself ("${k}")`);
      else wanted.set(from, (wanted.get(from) ?? new Set()).add(to));
    }
  }

  const items: PlanCard[] = [];
  const counts = { new: 0, updated: 0, unchanged: 0 };
  const relationCounts = { new: 0, removed: 0, unchanged: 0 };
  const relationSteps: Command[] = [];
  for (const r of rows) {
    const id = cardIdOf.get(r)!;
    const laneId = laneIds.get(r.lane)!;
    const goal = r.sub !== null ? goalIds.get(`${laneId}\n${r.sub}`) : undefined;
    const group = subheadings === 'group' ? groupOf(r) : undefined;
    const statusId = statusOf(r);
    const card = held.get(r);
    const changes: string[] = [];
    // Relations of this card: add what the document wants, drop the import's own that it no longer names.
    const want = wanted.get(id) ?? new Set<Id>();
    const have = card ? board.relations.filter((x) => x.typeId === NEEDS && x.from === id && docCardIds.has(x.to)) : [];
    for (const x of have) {
      if (want.has(x.to)) relationCounts.unchanged++;
      else {
        relationSteps.push({ type: 'relation.remove', relationId: x.id });
        relationCounts.removed++;
      }
    }
    for (const to of want) {
      if (have.some((x) => x.to === to)) continue;
      relationSteps.push({ type: 'relation.add', relation: { typeId: NEEDS, from: id, to } });
      relationCounts.new++;
    }
    if (want.size !== have.length || have.some((x) => !want.has(x.to))) changes.push('relations');

    if (!card) {
      commands.push({
        type: 'card.create',
        card: {
          id,
          laneId,
          title: r.title,
          ...(r.description ? { description: r.description } : {}),
          statusId: statusId ?? board.statuses[0]?.id,
          ...(r.link ? { link: r.link } : {}),
          ...(r.key !== null ? { key: r.key } : {}),
          ...(goal !== undefined ? { valueCardIds: [goal] } : {}),
          ...(group !== undefined ? { group } : {}),
        },
      });
      counts.new++;
      items.push({ key: r.key, title: r.title, lane: r.lane, outcome: 'new' });
      continue;
    }

    const steps: Command[] = [];
    if (laneId !== card.laneId) {
      const without = { ...board, cards: board.cards.filter((c) => c.id !== card.id) };
      const { x, y } = placeCard(without, laneId, card.zoneId, [], group ?? card.group);
      steps.push({ type: 'card.move', cardId: card.id, laneId, zoneId: card.zoneId, x, y });
      changes.push('lane');
    }
    const patch: CardPatch = {};
    if (r.title !== card.title) {
      patch.title = r.title;
      changes.push('title');
    }
    if (r.description !== undefined && r.description !== card.description) {
      patch.description = r.description;
      changes.push('description');
    }
    if (r.link !== undefined && r.link !== card.link) {
      patch.link = r.link;
      changes.push('link');
    }
    if (subheadings === 'goal') {
      // The document's goals of the target lane are the import's; any other goal of that lane the card keeps.
      const laneGoals = new Set(board.lanes.find((l) => l.id === laneId)?.valueCards.map((v) => v.id) ?? []);
      const own = docGoalsOfLane.get(laneId) ?? new Set<Id>();
      const kept = (card.valueCardIds ?? []).filter((v) => laneGoals.has(v) && !own.has(v));
      const next = goal !== undefined ? [...kept, goal] : kept;
      if (!sameSet(next, card.valueCardIds ?? [])) {
        patch.valueCardIds = next;
        changes.push('goal');
      }
    }
    if (group !== undefined && group !== card.group) {
      patch.group = group;
      changes.push('group');
    }
    if (Object.keys(patch).length) steps.push({ type: 'card.update', cardId: card.id, patch });
    if (statusId !== undefined && statusId !== card.statusId) {
      steps.push({ type: 'card.setStatus', cardId: card.id, statusId });
      changes.push('status');
    }
    commands.push(...steps);
    const outcome = changes.length ? 'updated' : 'unchanged';
    counts[outcome]++;
    items.push({ key: r.key, title: r.title, lane: r.lane, outcome, ...(changes.length ? { changes } : {}) });
  }
  // Relations last: every card they name exists by then.
  commands.push(...relationSteps);

  const inDoc = new Set(byKey.keys());
  const laneTitle = (id: Id) => board.lanes.find((l) => l.id === id)?.title ?? '';
  const missing = board.cards
    .filter((c) => c.key !== undefined && !inDoc.has(c.key))
    .map((c) => ({ key: c.key!, title: c.title, lane: laneTitle(c.laneId) }));
  if (missing.length) warn(`${fmt(missing.length)} card(s) of the board are not in the document anymore; they stay`);

  return {
    commands,
    plan: {
      boardId: board.id,
      headers: [...new Set(doc.tables.flatMap((t) => t.headers))],
      columns: chosen,
      subheadings,
      lanes,
      ...(subheadings === 'goal' ? { goals } : { groups }),
      cards: { ...counts, items },
      relations: relationCounts,
      warnings,
      missing,
      applied: false,
    },
  };
}
