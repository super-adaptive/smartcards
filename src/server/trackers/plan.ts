// What an import or an export means for a board, worked out without writing anything: pure, so it is tested alone.

import { statusRole } from '../../shared/layout';
import { type CardExternal, type IssueState, sameState, type TrackerMapping } from '../../shared/trackers';
import type { Board, Card, CardPatch, Command, Id, OwnerRef } from '../../shared/types';
import { type IssueDraft, mergeLabels, stateMatches, type TrackerIssue } from './api';

/**
 * Every issue the board writes carries a hidden marker naming its card (an HTML comment, invisible in GitHub's view):
 * if the board write that records a new issue's key is lost, the next export finds the issue by it and adopts it
 * instead of creating a second one (the T1 known gap). Imports strip it, so it never reaches a card. Issues written
 * before the app was renamed carry `super-adaptive:card`; that marker is still read and stripped, never written.
 */
const MARKER = /\s*<!-- (?:smartcards|super-adaptive):card [^>]*-->\s*/g;
export const cardMarker = (boardId: Id, cardId: Id) =>
  `<!-- smartcards:card ${encodeURIComponent(boardId)}/${encodeURIComponent(cardId)} -->`;
export const stripMarker = (body: string) => body.replace(MARKER, '\n').trim();
/** The body an export writes: the card's description, then its marker. */
export const bodyWithMarker = (description: string, boardId: Id, cardId: Id) =>
  description.trim() === '' ? cardMarker(boardId, cardId) : `${description}\n\n${cardMarker(boardId, cardId)}`;
/** The board and card a body's marker names; 'malformed' for a marker that can't be read (tracker text is anyone's). */
export function readMarker(body: string): { boardId: Id; cardId: Id } | 'malformed' | null {
  if (!/<!-- (?:smartcards|super-adaptive):card /.test(body)) return null;
  const m = body.match(
    /<!-- (?:smartcards|super-adaptive):card ([A-Za-z0-9%._~!*'()-]+)\/([A-Za-z0-9%._~!*'()-]+) -->/,
  );
  if (!m) return 'malformed';
  try {
    return { boardId: decodeURIComponent(m[1]!), cardId: decodeURIComponent(m[2]!) };
  } catch {
    return 'malformed';
  }
}

/** The card of this board an issue's marker names, or null. */
export function markedCard(body: string, boardId: Id): Id | null {
  const m = readMarker(body);
  return m && m !== 'malformed' && m.boardId === boardId ? m.cardId : null;
}

/** The mapping rows that still name something on the board; the others are skipped (design D7). */
export function usableMapping(board: Board, mapping: TrackerMapping): TrackerMapping {
  const statuses = new Set(board.statuses.map((s) => s.id));
  const types = new Set(board.types.map((t) => t.id));
  const people = new Set(board.people.map((p) => p.id));
  return {
    laneId: mapping.laneId !== null && board.lanes.some((l) => l.id === mapping.laneId) ? mapping.laneId : null,
    statuses: mapping.statuses.filter((r) => statuses.has(r.statusId)),
    types: mapping.types.filter((r) => types.has(r.typeId)),
    people: mapping.people.filter((r) => people.has(r.personId)),
  };
}

const lower = (labels: readonly string[]) => new Set(labels.map((l) => l.toLowerCase()));

/** The mapping row an issue's state (and labels) read as: a labelled row of its state, then an unlabelled one. */
export function rowOfIssue(mapping: Pick<TrackerMapping, 'statuses'>, issue: Pick<TrackerIssue, 'state' | 'labels'>) {
  const labels = lower(issue.labels);
  const rows = mapping.statuses.filter((r) => sameState(r.state, issue.state));
  return rows.find((r) => r.label !== null && labels.has(r.label.toLowerCase())) ?? rows.find((r) => r.label === null);
}

/** The board status an issue reads as: its mapping row, then open or done by its state's role. */
export function statusOfIssue(board: Board, mapping: TrackerMapping, issue: TrackerIssue): Id {
  const hit = rowOfIssue(mapping, issue);
  if (hit) return hit.statusId;
  if (issue.stateRole === 'closed') return board.doneStatusId;
  return (board.statuses.find((s) => s.role === 'open') ?? board.statuses[0])!.id;
}

function typeOfIssue(mapping: TrackerMapping, issue: TrackerIssue): Id | undefined {
  const labels = lower(issue.labels);
  return mapping.types.find((r) => labels.has(r.label.toLowerCase()))?.typeId;
}

function ownerOfIssue(mapping: TrackerMapping, issue: TrackerIssue): OwnerRef | undefined {
  for (const login of issue.assignees) {
    const row = mapping.people.find((r) => r.login.toLowerCase() === login.toLowerCase());
    if (row) return { kind: 'person', id: row.personId };
  }
  return undefined;
}

export interface ImportPlan {
  commands: Command[];
  created: number;
  updated: number;
  unchanged: number;
}

/**
 * The steps that make the board show these issues: a new card per unknown key (then its link), and for a linked card
 * only the mapped fields that differ and its link when the issue's version moved. Position, lane, notes and relations
 * are never touched.
 */
export function planImport(
  board: Board,
  raw: TrackerMapping,
  provider: string,
  issues: readonly TrackerIssue[],
  opts: { laneId?: Id; now: string; newId: () => Id },
): ImportPlan {
  const mapping = usableMapping(board, raw);
  const byKey = new Map<string, Card>();
  for (const c of board.cards) if (c.external?.provider === provider) byKey.set(c.external.key, c);
  const laneId = opts.laneId ?? mapping.laneId ?? board.lanes[0]?.id;
  const plan: ImportPlan = { commands: [], created: 0, updated: 0, unchanged: 0 };
  const seen = new Set<string>();
  for (const issue of issues) {
    if (seen.has(issue.key)) continue;
    seen.add(issue.key);
    const statusId = statusOfIssue(board, mapping, issue);
    const typeId = typeOfIssue(mapping, issue);
    const owner = ownerOfIssue(mapping, issue);
    const card = byKey.get(issue.key);
    if (!card) {
      if (laneId === undefined) throw new Error('the board has no lane to import into');
      const id = opts.newId();
      plan.commands.push(
        {
          type: 'card.create',
          card: {
            id,
            laneId,
            title: issue.title.trim() === '' ? `Issue ${issue.key}` : issue.title,
            description: stripMarker(issue.body),
            statusId,
            ...(typeId !== undefined ? { typeId } : {}),
            ...(owner !== undefined ? { owner } : {}),
          },
        },
        {
          type: 'card.setExternal',
          cardId: id,
          external: link(issue, provider, opts.now, { importedVersion: issue.version, exportedVersion: null }),
        },
      );
      plan.created++;
      continue;
    }
    const patch: CardPatch = {};
    if (issue.title.trim() !== '' && card.title !== issue.title) patch.title = issue.title;
    const body = stripMarker(issue.body);
    if (card.description !== body) patch.description = body;
    if (typeId !== undefined && card.typeId !== typeId) patch.typeId = typeId;
    if (owner !== undefined && (card.owner?.kind !== owner.kind || card.owner?.id !== owner.id)) patch.owner = owner;
    const steps: Command[] = [];
    if (Object.keys(patch).length) steps.push({ type: 'card.update', cardId: card.id, patch });
    if (card.statusId !== statusId) steps.push({ type: 'card.setStatus', cardId: card.id, statusId });
    const ext = card.external as CardExternal;
    if (steps.length || ext.importedVersion !== issue.version || ext.url !== issue.url) {
      steps.push({
        type: 'card.setExternal',
        cardId: card.id,
        external: link(issue, provider, opts.now, {
          importedVersion: issue.version,
          exportedVersion: ext.exportedVersion,
        }),
      });
    }
    if (steps.length) {
      plan.commands.push(...steps);
      plan.updated++;
    } else plan.unchanged++;
  }
  return plan;
}

function link(
  issue: Pick<TrackerIssue, 'key' | 'url'>,
  provider: string,
  now: string,
  versions: Pick<CardExternal, 'importedVersion' | 'exportedVersion'>,
): CardExternal {
  return { provider, key: issue.key, url: issue.url, ...versions, syncedAt: now };
}

/**
 * The issue a card exports as: its title and description, its status's state and label (a status without a row: the
 * role word of its role, for the adapter to read as any state of that role), its type's label, its owner.
 */
export function draftOf(board: Board, raw: TrackerMapping, card: Card): IssueDraft {
  const mapping = usableMapping(board, raw);
  const row = mapping.statuses.find((r) => r.statusId === card.statusId);
  const role = statusRole(board, card.statusId);
  const state: IssueState = row?.state ?? (role === 'done' || role === 'dropped' ? 'closed' : 'open');
  const typeLabel = mapping.types.find((r) => r.typeId === card.typeId)?.label;
  const login =
    card.owner?.kind === 'person' ? mapping.people.find((r) => r.personId === card.owner?.id)?.login : undefined;
  const managed = [
    ...mapping.statuses.flatMap((r) => (r.label ? [r.label] : [])),
    ...mapping.types.map((r) => r.label),
  ];
  return {
    title: card.title,
    body: bodyWithMarker(card.description, board.id, card.id),
    state,
    labels: [row?.label, typeLabel].filter((l): l is string => typeof l === 'string'),
    managedLabels: [...new Set(managed)],
    ...(login !== undefined ? { assignees: [login] } : {}),
  };
}

/** The link an export records: the issue it made or updated, with the version it wrote. */
export function exportedLink(card: Card, issue: TrackerIssue, provider: string, now: string): CardExternal {
  return link(issue, provider, now, {
    importedVersion: card.external?.importedVersion ?? null,
    exportedVersion: issue.version,
  });
}

/** Whether an issue already reads as the draft would leave it: nothing to send (a sync out skips it). */
export function issueMatches(issue: TrackerIssue, draft: IssueDraft): boolean {
  if (issue.title !== draft.title || !stateMatches(issue, draft.state)) return false;
  if (stripMarker(issue.body) !== stripMarker(draft.body)) return false;
  const set = (l: readonly string[]) => [...new Set(l.map((x) => x.toLowerCase()))].sort().join('\n');
  if (set(mergeLabels(issue.labels, draft)) !== set(issue.labels)) return false;
  if (draft.assignees && set(draft.assignees) !== set(issue.assignees)) return false;
  return true;
}
