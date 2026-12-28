// Issue trackers (design: docs/superpowers/specs/2026-11-14-issue-trackers-design.md): what a card keeps of the issue
// it is linked to, the per-board mapping, and the connection as it may leave the server (never with its secret).

import { CommandError } from './commands';
import { isObject } from './json';
import type { Board, Id } from './types';

/** The issue a card is linked to. Set only through `card.setExternal`; at most one card per provider and key on a board. */
export interface CardExternal {
  provider: string;
  key: string;
  url: string;
  /** The issue version the last import read; null before any import. */
  importedVersion: string | null;
  /** The issue version the last export wrote; null before any export. */
  exportedVersion: string | null;
  /** The last import or export that touched the link. */
  syncedAt: string;
  /**
   * Two-way sync (T3): a hash of each synced field's value as both sides last agreed on it. A side whose value no longer
   * hashes to it changed since; set only by a two-way run.
   */
  base?: Partial<Record<SyncedField, string>>;
}

/** A field a two-way run could not settle the plain way: a conflict, or a value with no mapping. */
export interface SyncMark {
  kind: 'conflict' | 'unmapped';
  field: SyncedField;
  at: string;
}
export const MAX_SYNC_MARKS = 20;
export const MAX_SYNC_VALUE = 2000;

/** What a two-way run records in the change log with a mark (design D12): the value that lost, or what can't be mapped. */
export type SyncNote =
  | {
      kind: 'conflict';
      field: SyncedField;
      /** The side whose change was overwritten, its value and when it was made. */
      lost: { side: 'board' | 'tracker'; value: string; at: string };
      kept: { side: 'board' | 'tracker'; at: string };
    }
  | { kind: 'unmapped'; field: SyncedField; detail: string };

/**
 * An issue's state as its tracker names it (Linear design D1, revising the tracker design's D1): GitHub's "open" and
 * "closed", a Linear workflow state such as "In Progress". Compared without regard to case (`sameState`).
 */
export type IssueState = string;
/** The coarse role every state has, for whatever needs only open or closed (an import's filter, a fallback status). */
export type StateRole = 'open' | 'closed';
export const STATE_ROLES: readonly StateRole[] = ['open', 'closed'];
/** A state a tracker lists for a target: its name and its role. */
export interface TrackerState {
  name: IssueState;
  role: StateRole;
}
export const sameState = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** How board values read as tracker values and back (design D7). */
export interface TrackerMapping {
  /** Where imported cards land; null means the board's first lane. */
  laneId: Id | null;
  /** `state` is one the provider lists for the target; `label` an optional label that tells statuses apart (GitHub). */
  statuses: { statusId: Id; state: IssueState; label: string | null }[];
  types: { typeId: Id; label: string }[];
  people: { personId: Id; login: string }[];
}

export const EMPTY_MAPPING: TrackerMapping = { laneId: null, statuses: [], types: [], people: [] };

/** A board's connection as stored on the server. `secret` never leaves it. */
export interface TrackerConnection {
  boardId: Id;
  provider: string;
  target: string;
  mapping: TrackerMapping;
  /** Sync by itself, on a timer (T2); null or absent: import and export run only when someone asks (T1). */
  sync?: TrackerSync | null;
  secret: string;
  updatedAt: string;
  /** The account that last saved it: the principal a sync run writes for. */
  updatedBy: Id;
}

/**
 * Which way a sync runs: `in` the tracker is the source (its fields are read-only on the board), `out` the board is
 * the source (tracker-side edits are overwritten on the next change).
 */
export type SyncDirection = 'in' | 'out' | 'both';
export const SYNC_DIRECTIONS: readonly SyncDirection[] = ['in', 'out', 'both'];
export interface TrackerSync {
  direction: SyncDirection;
  /** How often the runner polls; at least `MIN_SYNC_MINUTES`. */
  everyMinutes: number;
}
export const MIN_SYNC_MINUTES = 2;
export const MAX_SYNC_MINUTES = 24 * 60;
export const DEFAULT_SYNC_MINUTES = 5;

/** A card field a sync owns. Title, description and status always; type and owner when the mapping has rows for them. */
export type SyncedField = 'title' | 'description' | 'status' | 'type' | 'owner';
export const SYNCED_FIELDS: readonly SyncedField[] = ['title', 'description', 'status', 'type', 'owner'];

/** A short, stable hash of a field value (cyrb53, hex): what `CardExternal.base` keeps instead of the value. */
export function syncHash(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * Why a status mapping can't run both ways, or null (design, T3): every board status needs exactly one row, and no two
 * rows may read the same on the tracker (state and label, without regard to case).
 */
export function reversibleProblem(
  statuses: readonly { id: Id; name: string }[],
  mapping: Pick<TrackerMapping, 'statuses'>,
): string | null {
  const name = (id: Id) => statuses.find((s) => s.id === id)?.name ?? id;
  for (const s of statuses) {
    const rows = mapping.statuses.filter((r) => r.statusId === s.id);
    if (rows.length === 0) return `two-way sync needs every status mapped: "${s.name}" has no state`;
    if (rows.length > 1) return `two-way sync needs one row per status: "${s.name}" has ${rows.length}`;
  }
  const seen = new Map<string, Id>();
  for (const r of mapping.statuses) {
    const key = `${r.state.toLowerCase()}\n${(r.label ?? '').toLowerCase()}`;
    const other = seen.get(key);
    if (other !== undefined) {
      return `two-way sync needs each status to read as its own state and label: "${name(other)}" and "${name(r.statusId)}" both read as ${r.state}${r.label ? ` + ${r.label}` : ''}`;
    }
    seen.set(key, r.statusId);
  }
  return null;
}

export function syncedFields(mapping: TrackerMapping): SyncedField[] {
  return [
    'title',
    'description',
    'status',
    ...(mapping.types.length ? (['type'] as const) : []),
    ...(mapping.people.length ? (['owner'] as const) : []),
  ];
}

/**
 * What a sync from the tracker locks on the board (design, T2): the synced fields of every card linked to an issue of
 * this provider and target. Set by the server's runner, passed to the shared apply for new writes.
 */
export interface SyncLock {
  provider: string;
  target: string;
  fields: SyncedField[];
}

/** The lock a connection puts on its board: only a sync from the tracker locks anything. */
export function syncLockOf(c: Pick<TrackerConnection, 'provider' | 'target' | 'mapping' | 'sync'>): SyncLock | null {
  if (c.sync?.direction !== 'in') return null;
  return { provider: c.provider, target: c.target, fields: syncedFields(c.mapping) };
}

/** Whether a card is one the lock covers: linked to an issue of the lock's provider and target. */
export const lockedCard = (card: { external?: CardExternal }, lock: SyncLock | null | undefined): boolean =>
  !!lock && card.external?.provider === lock.provider && ownsIssueKey(lock.provider, lock.target, card.external.key);

/** The board-side name of a synced field, as the editor and the refusal say it. */
export const SYNCED_FIELD_NAME: Record<SyncedField, string> = {
  title: 'title',
  description: 'description',
  status: 'status',
  type: 'type',
  owner: 'owner',
};

/** A sync setting as a request sends it; null turns sync off. */
export function parseSync(value: unknown): TrackerSync | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw invalid('sync must be an object or null');
  const s = value as Record<string, unknown>;
  if (!SYNC_DIRECTIONS.includes(s.direction as SyncDirection)) {
    throw invalid(`sync.direction must be ${SYNC_DIRECTIONS.map((d) => `"${d}"`).join(' or ')}`);
  }
  const every = s.everyMinutes ?? DEFAULT_SYNC_MINUTES;
  if (!Number.isInteger(every) || (every as number) < MIN_SYNC_MINUTES || (every as number) > MAX_SYNC_MINUTES) {
    throw invalid(`sync.everyMinutes must be a whole number from ${MIN_SYNC_MINUTES} to ${MAX_SYNC_MINUTES}`);
  }
  return { direction: s.direction as SyncDirection, everyMinutes: every as number };
}

/** A connection's sync health (design, T2): kept by the runner in memory, never with a secret or a response body. */
export interface SyncHealth {
  lastRun: {
    at: string;
    ok: boolean;
    error?: string;
    created: number;
    updated: number;
    /** What the run left out and why (at most 20): a card whose issue is gone, an unreadable marker. */
    skipped: { cardId?: Id; key?: string; reason: string }[];
  } | null;
  /** When the next run is due; null when sync is off. */
  nextRunAt: string | null;
  running: boolean;
  /** Failed runs in a row; the wait doubles with each (backoff), at most an hour. */
  failures: number;
}

/** A connection as anyone who reads the board may see it: everything but the secret. */
export type PublicConnection = Omit<TrackerConnection, 'secret'> & { hasSecret: boolean };

export function publicConnection(c: TrackerConnection): PublicConnection {
  const { secret, ...rest } = c;
  return { ...structuredClone(rest), hasSecret: secret !== '' };
}

export const PROVIDER_ID = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_KEY = 200;
const MAX_URL = 2000;
const MAX_VERSION = 200;
const MAX_LABEL = 100;
const MAX_ROWS = 200;
export const MAX_SECRET = 1000;
export const MAX_TARGET = 200;

interface ProviderInfo {
  label: string;
  /** The mark before the issue number on a card's front; empty: the key alone is the mark ("MEM-482"). */
  mark: string;
  /** What a target is: a repository ("owner/repo") or a team, optionally with a project ("TEAM/Project"). */
  target: 'repository' | 'team';
  /** Whether the provider's states are fixed ("open", "closed", told apart by labels) or listed per target. */
  states: 'fixed' | 'listed';
  /** The prefix every issue key of a target starts with (design: ownership, Linear D3). */
  keyPrefix: (target: string) => string;
}

const repoPrefix = (target: string) => `${target}#`;
const PROVIDERS: Record<string, ProviderInfo> = {
  github: { label: 'GitHub', mark: 'GH', target: 'repository', states: 'fixed', keyPrefix: repoPrefix },
  linear: {
    label: 'Linear',
    mark: '',
    target: 'team',
    states: 'listed',
    keyPrefix: (target) => `${(target.split('/')[0] ?? '').toUpperCase()}-`,
  },
  fake: { label: 'Fake tracker', mark: 'FK', target: 'repository', states: 'fixed', keyPrefix: repoPrefix },
};

/** "GitHub", or the provider id itself for one this build has no name for. */
export const providerLabel = (provider: string) => PROVIDERS[provider]?.label ?? provider;

/** How the Tracker tab asks for a provider's target and states; a provider this build doesn't know reads as a repository. */
export const providerForm = (provider: string): Pick<ProviderInfo, 'target' | 'states'> => ({
  target: PROVIDERS[provider]?.target ?? 'repository',
  states: PROVIDERS[provider]?.states ?? 'fixed',
});

/**
 * Whether an issue key belongs to a connection's target: "acme/web#12" to GitHub's "acme/web", "MEM-482" to Linear's
 * "MEM" or "MEM/Roadmap" (a team's issues, in a project or not). The adapters' `owns` and the sync lock both read it.
 */
export function ownsIssueKey(provider: string, target: string, key: string): boolean {
  const prefix = (PROVIDERS[provider]?.keyPrefix ?? repoPrefix)(target);
  return key.startsWith(prefix) && key.length > prefix.length;
}

/** The issue's short reference: "#12" for "acme/web#12", the key itself for "MEM-482". */
export const issueRef = (key: string) => {
  const hash = key.lastIndexOf('#');
  return hash >= 0 ? key.slice(hash) : key;
};

/** The short mark on a card's front: "GH #12", or "MEM-482" for a provider whose keys name themselves. */
export function externalMark(ext: Pick<CardExternal, 'provider' | 'key'>): string {
  const mark = PROVIDERS[ext.provider]?.mark ?? ext.provider.slice(0, 2).toUpperCase();
  return mark === '' ? issueRef(ext.key) : `${mark} ${issueRef(ext.key)}`;
}

/** "GitHub owner/repo#12". */
export const externalName = (ext: Pick<CardExternal, 'provider' | 'key'>) =>
  `${providerLabel(ext.provider)} ${ext.key}`;

const isString = (v: unknown): v is string => typeof v === 'string';
const isUrl = (v: string) => {
  try {
    const { protocol } = new URL(v);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};
const version = (v: unknown) => v === null || (isString(v) && v.length <= MAX_VERSION);

/** Problems with one card's `external`; empty when it is well formed. */
export function externalErrors(value: unknown, where: string): string[] {
  if (!isObject(value)) return [`${where}: external must be an object`];
  const e = value as Record<string, unknown>;
  const errors: string[] = [];
  const keys = ['provider', 'key', 'url', 'importedVersion', 'exportedVersion', 'syncedAt', 'base'];
  for (const k of Object.keys(e)) if (!keys.includes(k)) errors.push(`${where}: external has an unknown key "${k}"`);
  if (!isString(e.provider) || !PROVIDER_ID.test(e.provider)) errors.push(`${where}: external provider is invalid`);
  if (!isString(e.key) || e.key.trim() === '' || e.key.length > MAX_KEY) {
    errors.push(`${where}: external key must be 1 to ${MAX_KEY} characters`);
  }
  if (!isString(e.url) || e.url.length > MAX_URL || !isUrl(e.url)) {
    errors.push(`${where}: external url must be an http(s) URL`);
  }
  if (!version(e.importedVersion)) errors.push(`${where}: external importedVersion must be a string or null`);
  if (!version(e.exportedVersion)) errors.push(`${where}: external exportedVersion must be a string or null`);
  if (!isString(e.syncedAt) || e.syncedAt.length > 64) errors.push(`${where}: external syncedAt must be a time`);
  if (e.base !== undefined) {
    const base = e.base;
    if (
      !isObject(base) ||
      Object.entries(base).some(([k, v]) => !SYNCED_FIELDS.includes(k as SyncedField) || !isString(v) || v.length > 32)
    ) {
      errors.push(`${where}: external base must map synced fields to hashes`);
    }
  }
  return errors;
}

/** Problems with one card's sync marks; empty when they are well formed. */
export function syncMarkErrors(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_SYNC_MARKS) {
    return [`${where}: syncMarks must be a list of at most ${MAX_SYNC_MARKS}`];
  }
  return value.flatMap((m, i) =>
    isObject(m) &&
    Object.keys(m).every((k) => ['kind', 'field', 'at'].includes(k)) &&
    (m.kind === 'conflict' || m.kind === 'unmapped') &&
    SYNCED_FIELDS.includes(m.field as SyncedField) &&
    isString(m.at) &&
    m.at.length <= 64
      ? []
      : [`${where}: syncMarks[${i}] is invalid`],
  );
}

/** A note as the command carries it: refuses anything malformed. */
export function syncNoteErrors(value: unknown): string[] {
  if (!isObject(value)) return ['note must be an object'];
  const field = SYNCED_FIELDS.includes(value.field as SyncedField);
  const text = (v: unknown, max: number) => isString(v) && v.length <= max;
  const side = (v: unknown) => v === 'board' || v === 'tracker';
  if (value.kind === 'unmapped') return field && text(value.detail, 500) ? [] : ['note is invalid'];
  if (value.kind !== 'conflict' || !field) return ['note is invalid'];
  const { lost, kept } = value as Record<string, unknown>;
  const ok =
    isObject(lost) &&
    side(lost.side) &&
    text(lost.value, MAX_SYNC_VALUE) &&
    text(lost.at, 64) &&
    isObject(kept) &&
    side(kept.side) &&
    text(kept.at, 64);
  return ok ? [] : ['note is invalid'];
}

/** The board-wide rule that makes import idempotent: no two cards of a board link the same issue. */
export function externalBoardErrors(board: Pick<Board, 'cards'>): string[] {
  const seen = new Map<string, Id>();
  const errors: string[] = [];
  for (const c of board.cards) {
    if (c.external === undefined) continue;
    errors.push(...externalErrors(c.external, `card ${c.id}`));
    if (!isObject(c.external)) continue;
    const k = JSON.stringify([c.external.provider, c.external.key]);
    const other = seen.get(k);
    if (other !== undefined) errors.push(`card ${c.id}: ${c.external.key} is already linked to card ${other}`);
    else seen.set(k, c.id);
  }
  for (const c of board.cards)
    if (c.syncMarks !== undefined) errors.push(...syncMarkErrors(c.syncMarks, `card ${c.id}`));
  return errors;
}

const invalid = (message: string) => new CommandError('invalid', message);

function rows<T>(value: unknown, name: string, row: (r: Record<string, unknown>, i: number) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS) {
    throw invalid(`mapping.${name} must be a list of at most ${MAX_ROWS} rows`);
  }
  return value.map((r, i) => {
    if (!isObject(r)) throw invalid(`mapping.${name}[${i}] must be an object`);
    return row(r as Record<string, unknown>, i);
  });
}

const label = (v: unknown, where: string): string => {
  if (!isString(v) || v.trim() === '' || v.length > MAX_LABEL) {
    throw invalid(`${where} must be 1 to ${MAX_LABEL} characters`);
  }
  return v.trim();
};
const id = (v: unknown, where: string): Id => {
  if (!isString(v) || v.trim() === '') throw invalid(`${where} must be an id`);
  return v;
};

/** A mapping as a request sends it, made canonical (extra keys dropped); refuses anything malformed. */
export function parseMapping(value: unknown): TrackerMapping {
  if (value === undefined || value === null) return structuredClone(EMPTY_MAPPING);
  if (!isObject(value)) throw invalid('mapping must be an object');
  const m = value as Record<string, unknown>;
  const laneId = m.laneId === undefined || m.laneId === null ? null : id(m.laneId, 'mapping.laneId');
  return {
    laneId,
    // Any state name here: the server checks it against the states the provider lists for the target when it is saved.
    statuses: rows(m.statuses, 'statuses', (r, i) => {
      return {
        statusId: id(r.statusId, `mapping.statuses[${i}].statusId`),
        state: label(r.state, `mapping.statuses[${i}].state`),
        label:
          r.label === undefined || r.label === null || r.label === ''
            ? null
            : label(r.label, `mapping.statuses[${i}].label`),
      };
    }),
    types: rows(m.types, 'types', (r, i) => ({
      typeId: id(r.typeId, `mapping.types[${i}].typeId`),
      label: label(r.label, `mapping.types[${i}].label`),
    })),
    people: rows(m.people, 'people', (r, i) => ({
      personId: id(r.personId, `mapping.people[${i}].personId`),
      login: label(r.login, `mapping.people[${i}].login`),
    })),
  };
}

/** A stored connection, as the backends read it back; throws a plain Error naming `what`. */
export function parseTrackerConnection(value: unknown, what = 'a stored tracker connection'): TrackerConnection {
  if (!isObject(value)) throw new Error(`${what} is not an object`);
  const c = value as Record<string, unknown>;
  for (const k of ['boardId', 'provider', 'target', 'secret', 'updatedAt', 'updatedBy']) {
    if (!isString(c[k])) throw new Error(`${what} has an invalid "${k}"`);
  }
  try {
    return {
      ...(c as unknown as TrackerConnection),
      mapping: parseMapping(c.mapping),
      ...(c.sync !== undefined ? { sync: parseSync(c.sync) } : {}),
    };
  } catch (e) {
    throw new Error(`${what} is invalid: ${(e as Error).message}`);
  }
}
