import type { AccountKind } from './accounts';
import type { Actor, Id } from './types';

/** What the organisation lets its members do without an organisation admin; only an organisation admin sets them. */
export interface Policies {
  /** Who may create a canvas. */
  createCanvas: 'orgAdmins' | 'members';
  /** Who may create a board on a canvas; `canvasAdmins` means the admins of the target canvas. */
  createBoard: 'members' | 'canvasAdmins';
}

export const DEFAULT_POLICIES: Policies = { createCanvas: 'orgAdmins', createBoard: 'members' };

/** The values each policy takes, for the parser and for whoever sets one. */
export const POLICY_VALUES: { [K in keyof Policies]: readonly Policies[K][] } = {
  createCanvas: ['orgAdmins', 'members'],
  createBoard: ['members', 'canvasAdmins'],
};

/** A stored policy setting, or why it is not one; a policy the record lacks has its default. */
export function parsePolicies(value: unknown, what = 'policies'): Policies {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`);
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = { ...DEFAULT_POLICIES };
  for (const key of Object.keys(POLICY_VALUES) as (keyof Policies)[]) {
    const v = record[key];
    if (v === undefined) continue;
    if (!(POLICY_VALUES[key] as readonly unknown[]).includes(v)) throw new Error(`${what} has an invalid "${key}"`);
    out[key] = v;
  }
  return out as unknown as Policies;
}

/** How long an emergency override lasts. */
export const OVERRIDE_MS = 3_600_000;
export const MAX_OVERRIDE_REASON = 500;

/** One emergency override of an organisation admin: board admin everywhere until `until` or until it is stopped. */
export interface Override {
  id: Id;
  userId: Id;
  reason: string;
  startedAt: string;
  until: string;
}

/**
 * Why an override ended: Stop, its hour ran out, or an account change took away the right to hold one: the flag removed,
 * the account disabled, or its kind changed (Ruling F-c).
 */
export type OverrideEndCause = 'stopped' | 'expired' | 'admin-removed' | 'disabled' | 'kind-changed';

export type OrgEvent =
  | { type: 'account.create'; userId: Id; email: string | null; name: string; kind: AccountKind }
  /** `change` is `describeChange`'s text, e.g. `kind member -> viewer`. */
  | { type: 'account.change'; userId: Id; change: string }
  | { type: 'account.password'; userId: Id; by: 'self' | 'admin' | 'bootstrap' }
  | { type: 'policy.set'; policy: keyof Policies; from: string; to: string }
  | { type: 'override.start'; override: Override }
  | { type: 'override.end'; overrideId: Id; why: OverrideEndCause }
  /** A board's tracker connection was saved; `secret` says whether its credential was replaced. Never the credential. */
  | { type: 'tracker.set'; boardId: Id; provider: string; target: string; secret: 'set' | 'kept' }
  | { type: 'tracker.remove'; boardId: Id }
  /** An organisation board template was saved (created or replaced by a new version). */
  | { type: 'template.set'; templateId: Id; name: string; version: number }
  | { type: 'template.remove'; templateId: Id; name: string }
  /** A line of the stage-2 role history, copied once when the organisation log began. */
  | { type: 'legacy'; userId: Id; change: string };

/** One line of the organisation log: who did what to the organisation's accounts and settings, and when. */
export interface OrgLogEntry {
  seq: number;
  at: string;
  actor: Actor;
  /** The account the actor was acting for, when that is not the actor. */
  principal?: Id;
  event: OrgEvent;
}

/** An entry as a caller offers it: the backend gives it its `seq` in the same unit as the change. */
export type OrgLogDraft = Omit<OrgLogEntry, 'seq'>;

/** Who makes a change and when; a backend turns it and the event of the change into the log line. */
export type OrgStamp = Pick<OrgLogEntry, 'at' | 'actor' | 'principal'>;

export const orgDraft = (stamp: OrgStamp, event: OrgEvent): OrgLogDraft => ({
  at: stamp.at,
  actor: stamp.actor,
  ...(stamp.principal !== undefined && { principal: stamp.principal }),
  event,
});

/** Every override that has a start, no end, and an `until` after `now`. */
export function activeOverrides(entries: OrgLogEntry[], now: string): Override[] {
  const ended = new Set<Id>();
  for (const e of entries) if (e.event.type === 'override.end') ended.add(e.event.overrideId);
  const active: Override[] = [];
  for (const e of entries) {
    if (e.event.type === 'override.start' && !ended.has(e.event.override.id) && e.event.override.until > now) {
      active.push(e.event.override);
    }
  }
  return active;
}

const EVENT_TYPES = [
  'account.create',
  'account.change',
  'account.password',
  'policy.set',
  'override.start',
  'override.end',
  'tracker.set',
  'tracker.remove',
  'template.set',
  'template.remove',
  'legacy',
];

/** A stored log entry, as the file backend keeps it and as the SQL backends rebuild it from their columns. */
export function parseOrgLogEntry(value: unknown, what = 'organisation log entry'): OrgLogEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`);
  const e = value as Record<string, unknown>;
  if (typeof e.seq !== 'number') throw new Error(`${what} has an invalid "seq"`);
  if (typeof e.at !== 'string') throw new Error(`${what} has an invalid "at"`);
  if (typeof e.actor !== 'object' || e.actor === null) throw new Error(`${what} has an invalid "actor"`);
  if (e.principal !== undefined && typeof e.principal !== 'string') {
    throw new Error(`${what} has an invalid "principal"`);
  }
  const event = e.event as { type?: unknown } | null;
  if (typeof event !== 'object' || event === null || !EVENT_TYPES.includes(event.type as string)) {
    throw new Error(`${what} has an invalid "event"`);
  }
  return value as OrgLogEntry;
}
