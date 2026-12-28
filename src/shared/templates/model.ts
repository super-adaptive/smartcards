import { createBoard } from '../defaults';
import { isObject } from '../json';
import type { Actor, Board, Id } from '../types';
import { validateBoard } from '../validate';
import type { Widget } from '../widgets';

export const TEMPLATE_MAX_BYTES = 256 * 1024;
export const BUILT_IN_PREFIX = 'builtin-';
const NAME_MAX = 80;
const DESCRIPTION_MAX = 2000;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** What a template sets on a board: its configuration and lanes, never its content. */
export type TemplateSetup = Pick<
  Board,
  'description' | 'statuses' | 'doneStatusId' | 'types' | 'fields' | 'relationTypes' | 'zones'
> & {
  lanes: { id: Id; title: string; height: number }[];
  /** Missing on templates stored before layouts were carried: the new board keeps its default. */
  layout?: Board['layout'];
  widgets?: Widget[];
  incomingLinks?: Board['incomingLinks'];
};

export interface BoardTemplate {
  id: Id;
  name: string;
  description: string;
  boardType: 'main';
  version: number;
  setup: TemplateSetup;
  builtIn?: true;
  updatedAt?: string;
  updatedBy?: Actor;
}

/** The template a board was made from (or last re-applied), as the board remembers it. */
export type TemplateRef = { id: Id; version: number; name: string };

/** The setup a board has now: configuration and lanes without goals; widgets that follow a goal are left out. */
export function setupFromBoard(board: Board): TemplateSetup {
  const b = structuredClone(board);
  const widgets = (b.widgets ?? []).filter((w) => w.valueCardId === undefined);
  return {
    description: b.description,
    statuses: b.statuses,
    doneStatusId: b.doneStatusId,
    types: b.types,
    fields: b.fields,
    relationTypes: b.relationTypes,
    zones: b.zones,
    lanes: b.lanes.map((l) => ({ id: l.id, title: l.title, height: l.height })),
    ...(b.layout ? { layout: b.layout } : {}),
    ...(widgets.length ? { widgets } : {}),
    ...(b.incomingLinks !== undefined ? { incomingLinks: b.incomingLinks } : {}),
  };
}

/** The board with the template's setup laid over it; pure. */
export function applyTemplate(board: Board, t: BoardTemplate): Board {
  const s = structuredClone(t.setup);
  const next: Board = {
    ...structuredClone(board),
    description: s.description,
    statuses: s.statuses,
    doneStatusId: s.doneStatusId,
    types: s.types,
    fields: s.fields,
    relationTypes: s.relationTypes,
    zones: s.zones,
    lanes: s.lanes.map((l) => ({ ...l, valueCards: [] })),
    template: { id: t.id, version: t.version, name: t.name },
  };
  if (s.layout) next.layout = s.layout;
  if (s.widgets) next.widgets = s.widgets;
  else delete next.widgets;
  if (s.incomingLinks !== undefined) next.incomingLinks = s.incomingLinks;
  else delete next.incomingLinks;
  return next;
}

/** Human-readable problems with a template; `others` are the templates it must not clash with (not itself). */
export function templateErrors(t: BoardTemplate, others: BoardTemplate[]): string[] {
  const errors: string[] = [];
  const name = typeof t.name === 'string' ? t.name.trim() : '';
  if (!name) errors.push('name is required');
  else if (name.length > NAME_MAX) errors.push(`name must be at most ${NAME_MAX} characters`);
  else if (others.some((o) => o.name.trim().toLowerCase() === name.toLowerCase())) {
    errors.push(`a template named "${name}" already exists`);
  }
  if (typeof t.description !== 'string' || t.description.length > DESCRIPTION_MAX) {
    errors.push(`description must be text of at most ${DESCRIPTION_MAX} characters`);
  }
  if (typeof t.id !== 'string' || !ID_RE.test(t.id)) errors.push('id must be lower-case letters, digits and dashes');
  else if (t.id.startsWith(BUILT_IN_PREFIX) && t.builtIn !== true)
    errors.push(`ids starting "${BUILT_IN_PREFIX}" are reserved`);
  if (t.boardType !== 'main') errors.push('boardType must be "main"');
  if (!Number.isInteger(t.version) || t.version < 1) errors.push('version must be a whole number from 1');
  if (!isObject(t.setup)) return [...errors, 'setup must be an object'];
  if (JSON.stringify(t.setup).length > TEMPLATE_MAX_BYTES) {
    errors.push(`setup must be at most ${TEMPLATE_MAX_BYTES / 1024} KB`);
    return errors;
  }
  try {
    errors.push(...validateBoard(applyTemplate(createBoard('template-check', 'x'), t)).map((e) => `setup: ${e}`));
  } catch (e) {
    errors.push(`setup is not usable: ${(e as Error).message}`);
  }
  return errors;
}

/** A stored template, as the backends read it back; throws a plain Error naming `what`. */
export function parseBoardTemplate(value: unknown, what = 'a stored template'): BoardTemplate {
  if (!isObject(value)) throw new Error(`${what} is not an object`);
  for (const k of ['id', 'name', 'description', 'boardType']) {
    if (typeof value[k] !== 'string') throw new Error(`${what} has an invalid "${k}"`);
  }
  if (typeof value.version !== 'number') throw new Error(`${what} has an invalid "version"`);
  const s = value.setup;
  if (!isObject(s)) throw new Error(`${what} has an invalid "setup"`);
  for (const k of ['statuses', 'types', 'fields', 'relationTypes', 'zones', 'lanes']) {
    if (!Array.isArray(s[k])) throw new Error(`${what} has an invalid setup "${k}"`);
  }
  if (typeof s.description !== 'string' || typeof s.doneStatusId !== 'string') {
    throw new Error(`${what} has an invalid setup`);
  }
  return value as unknown as BoardTemplate;
}

/** The lane and type names a template makes, for pickers. */
export function templateOutline(t: BoardTemplate): { lanes: string[]; types: string[] } {
  return { lanes: t.setup.lanes.map((l) => l.title), types: t.setup.types.map((x) => x.name) };
}

/** The outline as one line for a tooltip or a row: `Lanes: a, b · Types: x, y`, a part with nothing in it left out. */
export function outlineText(outline: { lanes: string[]; types: string[] }): string {
  return [
    outline.lanes.length ? `Lanes: ${outline.lanes.join(', ')}` : '',
    outline.types.length ? `Types: ${outline.types.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
