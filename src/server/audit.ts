import { type CanvasChangeEntry, type CanvasDoc, canvasOf, DEFAULT_CANVAS_ID } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import type { OrgLogEntry } from '../shared/org';
import type { Board, ChangeEntry, Id } from '../shared/types';
import type { AccountStorage, LoadedBoard, LoadedCanvas } from './storage/backend';
import type { BoardStore } from './store';

/** Milliseconds since the epoch; `since` is inclusive, `until` exclusive. */
export interface AuditFilter {
  since?: number;
  until?: number;
  canvasId?: Id;
  boardId?: Id;
}

function parseDate(name: 'since' | 'until', value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  // A date-time without an offset is UTC, like a date-only value; a space before the time reads like `T`.
  const v = value.replace(/^(\d{4}-\d\d-\d\d) (?=\d\d:\d\d)/, '$1T');
  const ms = Date.parse(/T\d\d:\d\d/.test(v) && !/(Z|[+-]\d\d:?\d\d)$/i.test(v) ? `${v}Z` : v);
  if (Number.isNaN(ms)) throw new CommandError('invalid', `"${name}" is not a date`);
  return ms;
}

/** Throws CommandError('invalid', …) for a date `Date.parse` refuses. A date-only value is midnight UTC. */
export function parseAuditFilter(q: { since?: string; until?: string; canvas?: string; board?: string }): AuditFilter {
  const filter: AuditFilter = {};
  const since = parseDate('since', q.since);
  const until = parseDate('until', q.until);
  if (since !== undefined) filter.since = since;
  if (until !== undefined) filter.until = until;
  if (q.canvas) filter.canvasId = q.canvas;
  if (q.board) filter.boardId = q.board;
  return filter;
}

export interface AuditSource {
  boards(): Iterable<{ board: Board; changes: readonly ChangeEntry[] }>;
  canvases(): Iterable<{ doc: CanvasDoc; changes: readonly CanvasChangeEntry[] }>;
  orgLog(): Promise<readonly OrgLogEntry[]>;
}

type Ref =
  | { log: 'org'; entry: OrgLogEntry }
  | { log: 'canvas'; canvasId: Id; entry: CanvasChangeEntry }
  | { log: 'board'; canvasId: Id; boardId: Id; entry: ChangeEntry };

interface Key {
  at: number;
  rank: number;
  id: Id;
  seq: number;
  ref: Ref;
}

const RANK = { org: 0, canvas: 1, board: 2 } as const;

function line(ref: Ref): string {
  switch (ref.log) {
    case 'org':
      return `${JSON.stringify({ log: 'org', ...ref.entry })}\n`;
    case 'canvas':
      return `${JSON.stringify({ log: 'canvas', canvasId: ref.canvasId, ...ref.entry })}\n`;
    case 'board':
      return `${JSON.stringify({ log: 'board', canvasId: ref.canvasId, boardId: ref.boardId, ...ref.entry })}\n`;
  }
}

/**
 * Checks the ids (404 / 400) before the first line, then yields one JSON line each in time order: by `at`, then org,
 * canvas, board, then id, then seq. Only the sort keys are held; an entry is serialised when its line is yielded.
 */
export async function auditLines(source: AuditSource, filter: AuditFilter): Promise<AsyncIterable<string>> {
  const { canvasId, boardId } = filter;
  const canvases = [...source.canvases()];
  const boards = [...source.boards()];

  if (canvasId !== undefined && canvasId !== DEFAULT_CANVAS_ID && !canvases.some((c) => c.doc.id === canvasId)) {
    throw new CommandError('not_found', `no canvas "${canvasId}"`);
  }
  if (boardId !== undefined) {
    const found = boards.find((b) => b.board.id === boardId);
    if (!found) throw new CommandError('not_found', `no board "${boardId}"`);
    if (canvasId !== undefined && canvasOf(found.board) !== canvasId) {
      throw new CommandError('invalid', `board "${boardId}" is not on canvas "${canvasId}"`);
    }
  }

  const inRange = (iso: string): number | undefined => {
    const at = Date.parse(iso);
    if (filter.since !== undefined && at < filter.since) return undefined;
    if (filter.until !== undefined && at >= filter.until) return undefined;
    return at;
  };

  const keys: Key[] = [];
  const push = (iso: string, log: keyof typeof RANK, id: Id, seq: number, ref: Ref) => {
    const at = inRange(iso);
    if (at !== undefined) keys.push({ at, rank: RANK[log], id, seq, ref });
  };

  for (const { board, changes } of boards) {
    const cid = canvasOf(board);
    if (boardId !== undefined ? board.id !== boardId : canvasId !== undefined && cid !== canvasId) continue;
    for (const entry of changes) {
      push(entry.at, 'board', board.id, entry.seq, { log: 'board', canvasId: cid, boardId: board.id, entry });
    }
  }
  if (boardId === undefined) {
    for (const { doc, changes } of canvases) {
      if (canvasId !== undefined && doc.id !== canvasId) continue;
      for (const entry of changes) {
        push(entry.at, 'canvas', doc.id, entry.seq, { log: 'canvas', canvasId: doc.id, entry });
      }
    }
    if (canvasId === undefined) {
      for (const entry of await source.orgLog()) push(entry.at, 'org', '', entry.seq, { log: 'org', entry });
    }
  }

  keys.sort((a, b) => a.at - b.at || a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.seq - b.seq);

  return (async function* () {
    for (const k of keys) yield line(k.ref);
  })();
}

/** A running store's logs, read in place without copies. */
export function storeAuditSource(store: BoardStore): AuditSource {
  return {
    boards: () => store.peekAll(),
    canvases: () => store.canvases.peekAll(),
    orgLog: () => store.accounts.listOrgLog(),
  };
}

/** A backend that was opened (boards and canvases loaded) but is not served, for the CLI. */
export function backendAuditSource(
  loaded: LoadedBoard[],
  canvases: LoadedCanvas[],
  accounts: AccountStorage,
): AuditSource {
  return {
    boards: () => loaded,
    canvases: () => canvases,
    orgLog: () => accounts.listOrgLog(),
  };
}
