// Importing a structured document (#54): into a board, or as a new board on a canvas. REST and MCP both come here, so
// the preview (a dry run) and the import answer the same plan. The plan is applied as one batch through the normal
// guarded write: one log entry, one undo step.

import { boardTypeOf, MAIN_BOARD_TYPE } from '../../shared/boardTypes/registry';
import { DEFAULT_CANVAS_ID } from '../../shared/canvas';
import { applyCommand, CommandError } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { BOARD_ID_MAX, slugOf } from '../../shared/ids';
import { personOf } from '../../shared/people';
import type { Actor, Board, Command, Id } from '../../shared/types';
import type { Authorize } from '../auth/authorize';
import type { Principal } from '../auth/oidc';
import { writeBoardCommand } from '../commandWrites';
import type { BoardStore } from '../store';
import { parseDocument } from './parse';
import { COLUMN_ROLES, type Columns, type ImportPlan, type Planned, planDocument, type Subheadings } from './plan';

/** At most 1 MB of Markdown (UTF-8 bytes). */
export const MAX_IMPORT_BYTES = 1024 * 1024;

export interface ImportRequest {
  markdown: string;
  /** A new board's title; the document's `#` heading when absent. */
  title?: string;
  columns?: Columns;
  subheadings: Subheadings;
  dryRun: boolean;
  /** Where a new board's frame should go on the canvas. */
  at?: { x: number; y: number };
}

export interface ImportResult {
  plan: ImportPlan;
  /** The written change, for the person's undo stack; null when nothing was written. */
  change: { seq: number; inverse: Command | null } | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = (message: string) => new CommandError('invalid', message);

/** The request as REST's body or MCP's arguments carry it: `{ markdown, title?, columns?, subheadings?, dry_run?, at? }`. */
export function parseImportRequest(raw: Record<string, unknown>): ImportRequest {
  const { markdown, title, columns, subheadings, dry_run, at } = raw;
  if (typeof markdown !== 'string') throw invalid('markdown must be a string');
  const bytes = new TextEncoder().encode(markdown).length;
  if (bytes > MAX_IMPORT_BYTES) {
    const mb = (bytes / MAX_IMPORT_BYTES).toFixed(1);
    throw invalid(
      `the document is ${mb} MB (${bytes.toLocaleString('en-US')} bytes); at most 1 MB (${MAX_IMPORT_BYTES.toLocaleString('en-US')} bytes)`,
    );
  }
  if (title !== undefined && title !== null && typeof title !== 'string') throw invalid('title must be a string');
  if (subheadings !== undefined && subheadings !== 'goal' && subheadings !== 'group') {
    throw invalid('subheadings must be "goal" or "group"');
  }
  if (dry_run !== undefined && typeof dry_run !== 'boolean') throw invalid('dry_run must be a boolean');
  const cols: Columns = {};
  if (columns !== undefined && columns !== null) {
    if (!isObject(columns)) throw invalid('columns must be an object');
    for (const [role, header] of Object.entries(columns)) {
      if (!(COLUMN_ROLES as readonly string[]).includes(role)) {
        throw invalid(`columns: "${role}" is not one of ${COLUMN_ROLES.join(', ')}`);
      }
      if (header !== null && typeof header !== 'string') throw invalid(`columns.${role} must be a header name or null`);
      if (role === 'title' && (header === null || header.trim() === '')) throw invalid('columns.title is required');
      cols[role as keyof Columns] = header;
    }
  }
  let point: { x: number; y: number } | undefined;
  if (at !== undefined && at !== null) {
    const p = at as { x?: unknown; y?: unknown };
    if (!isObject(at) || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x + p.y)) {
      throw invalid('at must be { x, y } numbers');
    }
    point = { x: p.x, y: p.y };
  }
  return {
    markdown,
    ...(typeof title === 'string' && title.trim() !== '' ? { title: title.trim() } : {}),
    ...(Object.keys(cols).length ? { columns: cols } : {}),
    subheadings: subheadings ?? 'goal',
    dryRun: dry_run === true,
    ...(point ? { at: point } : {}),
  };
}

function plan(store: BoardStore, board: Board, req: ImportRequest, doc = parseDocument(req.markdown)): Planned {
  return planDocument(board, doc, {
    ...(req.columns ? { columns: req.columns } : {}),
    subheadings: req.subheadings,
    newId: store.newId,
  });
}

const batchOf = (commands: Command[]): Command => ({ type: 'batch', commands });

/**
 * Into an existing main board: `write` on it, for the preview too. Applies the plan's commands as one batch, as `actor`,
 * guarded again in the board's queue turn; nothing is written when the board already shows the document.
 */
export async function importIntoBoard(
  store: BoardStore,
  authorize: Authorize,
  principal: Principal,
  boardId: Id,
  raw: Record<string, unknown>,
  actor: Actor,
): Promise<ImportResult> {
  const meta = store.boardMeta(boardId);
  if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
  const scope = { canvasId: meta.canvasId, boardId };
  authorize.authorize(principal, scope, 'read');
  authorize.authorize(principal, scope, 'write');
  const req = parseImportRequest(raw);
  const board = store.get(boardId);
  if (boardTypeOf(board) !== MAIN_BOARD_TYPE) {
    throw invalid(`board "${boardId}" is a "${boardTypeOf(board)}" board; a document imports into a main board`);
  }
  const planned = plan(store, board, req);
  if (req.dryRun || planned.commands.length === 0) return { plan: planned.plan, change: null };
  const applied = await writeBoardCommand(store, authorize, principal, boardId, batchOf(planned.commands), actor);
  return {
    plan: { ...planned.plan, applied: true },
    change: { seq: applied.change.seq, inverse: applied.change.inverse },
  };
}

/** A free board id for a title: its slug, then `-2`, `-3`… */
function freeId(store: BoardStore, title: string): Id {
  const slug = slugOf(title, 'board');
  let id = slug;
  for (let n = 2; store.boardMeta(id); n++) id = `${slug.slice(0, BOARD_ID_MAX - `-${n}`.length)}-${n}`;
  return id;
}

/**
 * As a new board on a canvas, under the `createBoard` policy. The plan is made and then checked by the shared apply on
 * the empty board the store would create, before anything exists, so a refusal it can see answers before the board is
 * made. What can still refuse the import after that (a storage error, a role lost meanwhile) deletes the board it made
 * (design D8). The answer's `change` undoes the whole import by deleting the board (D9). A dry run makes nothing and
 * answers `boardId: null`.
 */
export async function importNewBoard(
  store: BoardStore,
  authorize: Authorize,
  principal: Principal,
  canvasId: Id,
  raw: Record<string, unknown>,
  actor: Actor,
): Promise<ImportResult> {
  authorize.authorize(principal, { canvasId }, 'read');
  if (!store.canvases.has(canvasId)) throw new CommandError('not_found', `canvas "${canvasId}" not found`);
  const check = () => authorize.authorize(principal, { canvasId }, 'createBoard');
  check();
  const req = parseImportRequest(raw);
  const doc = parseDocument(req.markdown);
  const title = req.title ?? doc.title;
  if (!title) throw invalid('a new board needs a title (or a # heading in the document)');
  const id = freeId(store, title);
  // The board as the store will create it: defaults, its canvas, its creator as board admin.
  const empty = createBoard(id, title);
  if (canvasId !== DEFAULT_CANVAS_ID) empty.canvasId = canvasId;
  empty.access = { admins: [principal.user.id], editors: [], editing: 'everyone' };
  const planned = plan(store, empty, req, doc);
  if (planned.commands.length === 0) throw invalid('the document has no table rows to import');
  const batch = batchOf(planned.commands);
  // Refused here, before the board exists, by the same checks its write will run (after the importer joins its people,
  // as the write does first).
  applyCommand({ ...empty, people: [personOf(principal.user)] }, batch, {
    actor,
    now: store.now(),
    newId: store.newId,
    settle: true,
    boardTypes: store.boardTypes,
  });
  if (req.dryRun) return { plan: { ...planned.plan, boardId: null }, change: null };
  const made = await store.canvases.createBoard(canvasId, id, title, actor, {
    principal: principal.user.id,
    check,
    ...(req.at ? { at: req.at } : {}),
  });
  let applied: Awaited<ReturnType<typeof writeBoardCommand>>;
  try {
    applied = await writeBoardCommand(store, authorize, principal, made.id, batch, actor);
  } catch (e) {
    await removeMadeBoard(store, made.id, actor, principal.user.id);
    throw e;
  }
  return {
    plan: { ...planned.plan, boardId: made.id, applied: true },
    // One undo step for the whole import: the board goes, and its redo (`board.restore`) brings it back as it was.
    change: { seq: applied.change.seq, inverse: { type: 'board.delete' } },
  };
}

/**
 * Deletes the board a refused import just made, as the server's own clean-up of its own creation: no role is asked (the
 * importer may be the one who lost it). A failure here is logged and the import's own error is answered.
 */
async function removeMadeBoard(store: BoardStore, boardId: Id, actor: Actor, principal: Id): Promise<void> {
  try {
    await store.apply(boardId, { type: 'board.delete' }, actor, { principal });
  } catch (e) {
    console.error(`import: board "${boardId}" was made for a refused import and could not be deleted`, e);
  }
}
