// Two-way sync (T3 of the issue-trackers design), worked out without writing anything: per linked card and synced field,
// which side changed since the two last agreed (the hashes in `external.base`), who wins (the side that changed; both:
// the later change, design D12), and what can't be mapped (flagged, never dropped). Pure, so it is tested alone.

import {
  type CardExternal,
  issueRef,
  type SyncedField,
  type SyncNote,
  syncedFields,
  syncHash,
  type TrackerMapping,
} from '../../shared/trackers';
import type { Board, Card, CardPatch, Command, Id } from '../../shared/types';
import type { IssueDraft, TrackerIssue } from './api';
import { bodyWithMarker, rowOfIssue, stripMarker, usableMapping } from './plan';

/** A value a field has no mapping for on one side: never written to the other. */
const UNMAPPED = Symbol('unmapped');
type Value = string | typeof UNMAPPED;

const lower = (labels: readonly string[]) => new Set(labels.map((l) => l.toLowerCase()));

/** A card's synced field as a plain string ('' for no type or no owner), or why it has no mapping. */
function boardValue(board: Board, m: TrackerMapping, card: Card, f: SyncedField): Value {
  switch (f) {
    case 'title':
      return card.title;
    case 'description':
      return card.description;
    case 'status':
      return m.statuses.some((r) => r.statusId === card.statusId) ? card.statusId : UNMAPPED;
    case 'type':
      if (card.typeId === null) return '';
      return m.types.some((r) => r.typeId === card.typeId) ? card.typeId : UNMAPPED;
    case 'owner':
      if (card.owner === null) return '';
      return card.owner.kind === 'person' && m.people.some((r) => r.personId === card.owner?.id)
        ? card.owner.id
        : UNMAPPED;
  }
  void board;
}

/** An issue's synced field in board terms, or why it has no mapping. */
function trackerValue(m: TrackerMapping, issue: TrackerIssue, f: SyncedField): Value {
  const labels = lower(issue.labels);
  switch (f) {
    case 'title':
      return issue.title;
    case 'description':
      return stripMarker(issue.body);
    case 'status':
      return rowOfIssue(m, issue)?.statusId ?? UNMAPPED;
    case 'type':
      return m.types.find((r) => labels.has(r.label.toLowerCase()))?.typeId ?? '';
    case 'owner': {
      if (issue.assignees.length === 0) return '';
      for (const login of issue.assignees) {
        const row = m.people.find((r) => r.login.toLowerCase() === login.toLowerCase());
        if (row) return row.personId;
      }
      return UNMAPPED;
    }
  }
}

function unmappedDetail(board: Board, card: Card, issue: TrackerIssue, f: SyncedField, side: 'board' | 'tracker') {
  const number = issueRef(issue.key);
  if (side === 'tracker') {
    if (f === 'status') {
      const labels = issue.labels.length ? ` with labels ${issue.labels.join(', ')}` : ' without labels';
      return `status: issue ${number} is ${issue.state}${labels}, which no status maps to`;
    }
    return `owner: no person is mapped to ${issue.assignees.map((a) => `"${a}"`).join(', ')}`;
  }
  if (f === 'status')
    return `status: "${board.statuses.find((s) => s.id === card.statusId)?.name ?? card.statusId}" has no state`;
  if (f === 'type') return `type: "${board.types.find((t) => t.id === card.typeId)?.name ?? card.typeId}" has no label`;
  const owner = card.owner;
  const name =
    owner?.kind === 'person' ? (board.people.find((p) => p.id === owner.id)?.name ?? owner.id) : (owner?.id ?? '');
  return `owner: "${name}" has no login`;
}

export interface TwoWayCard {
  cardId: Id;
  /** The board side's steps for the fields the tracker won (applied in the run's batch). */
  steps: Command[];
  /** The issue as the board wants it, when the board won any field; null leaves the issue alone. */
  push: IssueDraft | null;
  /** The agreed hashes after this run. */
  base: Partial<Record<SyncedField, string>>;
  /** Conflicts settled and values that can't be mapped. */
  notes: SyncNote[];
  /** Whether anything about the card or its link changes (a write is needed). */
  changed: boolean;
}

/** When the board last changed a field of a card, as the change log says (not counting the runner); null for never. */
export type BoardTimes = (cardId: Id, field: SyncedField) => string | null;

/**
 * One linked card against its issue. Per field: equal values agree; else the side whose value no longer hashes to the
 * agreed one changed and wins; both changed: the later change wins (the change log's time against the issue's version
 * time; a tie goes to the tracker) and the other value goes into a note. A link without hashes yet (made before T3) takes
 * the tracker's values when the issue moved since the last run, the board's otherwise.
 */
export function planTwoWayCard(
  board: Board,
  raw: TrackerMapping,
  card: Card,
  issue: TrackerIssue,
  times: BoardTimes,
): TwoWayCard {
  const m = usableMapping(board, raw);
  const ext = card.external as CardExternal;
  const fields = syncedFields(m);
  const moved = issue.version !== ext.importedVersion && issue.version !== ext.exportedVersion;
  const merged = new Map<SyncedField, string>();
  const base: Partial<Record<SyncedField, string>> = { ...ext.base };
  const notes: SyncNote[] = [];
  let boardWon = false;
  const patch: CardPatch = {};
  let statusId: Id | null = null;
  for (const f of fields) {
    const b = boardValue(board, m, card, f);
    const t = trackerValue(m, issue, f);
    if (b === UNMAPPED || t === UNMAPPED) {
      const side = t === UNMAPPED ? 'tracker' : 'board';
      if (!card.syncMarks?.some((x) => x.kind === 'unmapped' && x.field === f)) {
        notes.push({ kind: 'unmapped', field: f, detail: unmappedDetail(board, card, issue, f, side) });
      }
      continue;
    }
    if (b === t) {
      merged.set(f, b);
      base[f] = syncHash(b);
      continue;
    }
    const agreed = ext.base?.[f];
    const boardChanged = agreed !== undefined ? syncHash(b) !== agreed : !moved;
    const trackerChanged = agreed !== undefined ? syncHash(t) !== agreed : moved;
    let winner: 'board' | 'tracker' = trackerChanged ? 'tracker' : 'board';
    if (boardChanged && trackerChanged) {
      const boardAt = times(card.id, f) ?? ext.syncedAt;
      const later = Date.parse(boardAt) > Date.parse(issue.version);
      winner = later ? 'board' : 'tracker';
      notes.push({
        kind: 'conflict',
        field: f,
        lost: {
          side: winner === 'board' ? 'tracker' : 'board',
          value: (winner === 'board' ? t : b).slice(0, 2000),
          at: winner === 'board' ? issue.version : boardAt,
        },
        kept: { side: winner, at: winner === 'board' ? boardAt : issue.version },
      });
    }
    const value = winner === 'board' ? b : t;
    merged.set(f, value);
    base[f] = syncHash(value);
    if (winner === 'board') {
      boardWon = true;
      continue;
    }
    if (f === 'title') patch.title = value;
    else if (f === 'description') patch.description = value;
    else if (f === 'type') patch.typeId = value === '' ? null : value;
    else if (f === 'owner') patch.owner = value === '' ? null : { kind: 'person', id: value };
    else if (f === 'status') statusId = value;
  }
  const steps: Command[] = [];
  if (Object.keys(patch).length) steps.push({ type: 'card.update', cardId: card.id, patch });
  if (statusId !== null) steps.push({ type: 'card.setStatus', cardId: card.id, statusId });
  const push = boardWon ? draftFor(board, m, card, issue, merged) : null;
  const baseChanged = JSON.stringify(sortKeys(base)) !== JSON.stringify(sortKeys(ext.base ?? {}));
  return {
    cardId: card.id,
    steps,
    push,
    base,
    notes,
    changed: steps.length > 0 || push !== null || notes.length > 0 || baseChanged || moved,
  };
}

const sortKeys = (o: object) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/**
 * The issue as the merged values read: a field without a merged value (one side can't be mapped) keeps the issue's own,
 * so nothing unmappable is ever written across.
 */
function draftFor(
  board: Board,
  m: TrackerMapping,
  card: Card,
  issue: TrackerIssue,
  merged: Map<SyncedField, string>,
): IssueDraft {
  const statusLabels = m.statuses.flatMap((r) => (r.label ? [r.label] : []));
  const typeLabels = m.types.map((r) => r.label);
  const has = (list: string[]) => {
    const set = lower(list);
    return issue.labels.filter((l) => set.has(l.toLowerCase()));
  };
  const status = merged.get('status');
  const row = status === undefined ? undefined : m.statuses.find((r) => r.statusId === status);
  const type = merged.get('type');
  const typeLabel =
    type === undefined ? null : type === '' ? '' : (m.types.find((r) => r.typeId === type)?.label ?? '');
  const owner = merged.get('owner');
  const login = owner ? m.people.find((r) => r.personId === owner)?.login : undefined;
  return {
    title: merged.get('title') ?? issue.title,
    body: bodyWithMarker(merged.get('description') ?? stripMarker(issue.body), board.id, card.id),
    state: row?.state ?? issue.state,
    labels: [
      ...(row ? (row.label ? [row.label] : []) : has(statusLabels)),
      ...(typeLabel === null ? has(typeLabels) : typeLabel ? [typeLabel] : []),
    ],
    managedLabels: [...new Set([...statusLabels, ...typeLabels])],
    ...(owner === undefined ? {} : { assignees: login ? [login] : [] }),
  };
}

/** The hashes a new link agrees on: every field whose values map, as they are on the side that made the other. */
export function baseOfCard(board: Board, raw: TrackerMapping, card: Card): Partial<Record<SyncedField, string>> {
  const m = usableMapping(board, raw);
  const base: Partial<Record<SyncedField, string>> = {};
  for (const f of syncedFields(m)) {
    const v = boardValue(board, m, card, f);
    if (v !== UNMAPPED) base[f] = syncHash(v);
  }
  return base;
}

export function baseOfIssue(
  board: Board,
  raw: TrackerMapping,
  issue: TrackerIssue,
): Partial<Record<SyncedField, string>> {
  const m = usableMapping(board, raw);
  const base: Partial<Record<SyncedField, string>> = {};
  for (const f of syncedFields(m)) {
    const v = trackerValue(m, issue, f);
    if (v !== UNMAPPED) base[f] = syncHash(v);
  }
  return base;
}

/** The synced fields a logged command wrote on a card: what the board's side of a conflict is timed by. */
export function fieldsWritten(command: Command, cardId: Id): SyncedField[] {
  if (command.type === 'batch') return command.commands.flatMap((c) => fieldsWritten(c, cardId));
  if (command.type === 'card.create') {
    return command.card.id === cardId ? ['title', 'description', 'status', 'type', 'owner'] : [];
  }
  if ((command.type === 'card.setStatus' || command.type === 'card.toggleDone') && command.cardId === cardId) {
    return ['status'];
  }
  if (command.type !== 'card.update' || command.cardId !== cardId) return [];
  const map: Record<string, SyncedField> = {
    title: 'title',
    description: 'description',
    typeId: 'type',
    owner: 'owner',
  };
  return Object.keys(command.patch).flatMap((k) => (map[k] ? [map[k]] : []));
}
