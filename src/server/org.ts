import { randomUUID } from 'node:crypto';
import { accountKindOf, type User } from '../shared/accounts';
import { CommandError } from '../shared/commands';
import {
  activeOverrides,
  MAX_OVERRIDE_REASON,
  type OrgLogEntry,
  OVERRIDE_MS,
  type Override,
  type OverrideEndCause,
  POLICY_VALUES,
  type Policies,
} from '../shared/org';
import { ROLE_DENIED } from '../shared/permissions';
import type { Actor, Id } from '../shared/types';
import type { AccountStorage } from './storage/backend';

/** Organisation changes, one at a time (R10). Nothing else waits on it, and it waits on no board or canvas queue. */
export class OrgQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => {});
    return result;
  }
}

/** Who makes an organisation change; any account record will do. */
export interface OrgPrincipal {
  id: Id;
}

/** What an override change tells its listeners: whose access changed. */
export interface OrgChange {
  userId: Id;
}

/**
 * The organisation's policies and active overrides, in memory. Reads are synchronous and never wait on the queue
 * (R10), so the guard can ask on every request; writes go to storage first, then to memory.
 */
export interface OrgState {
  policies(): Policies;
  /**
   * The override in force for the user (Ruling F-c), the one answer the guard, the log stamp and `/api/me` all read:
   * started, not ended, `until` after now, and held by an account that may still hold one. An account change that takes
   * that right away ends it at once (`accountChanged`); a start reads the account in its queue turn and is refused
   * without the right; and an open ends every override whose account lost the right after it began (its change line
   * in the log), even if the right came back.
   */
  overrideOf(userId: Id): Override | null;
  setPolicy(principal: OrgPrincipal, policy: keyof Policies, value: string): Promise<void>;
  startOverride(principal: OrgPrincipal, reason: string): Promise<Override>;
  stopOverride(principal: OrgPrincipal): Promise<void>;
  /**
   * Called with an account as stored after a change to it. When it can no longer hold an override (its flag removed,
   * disabled, or its kind changed) its override is out of force at once; then, in the organisation queue (so a start
   * already in its turn is ended too), the end line naming the cause, by `actor`, is written, and only then is the
   * override forgotten. A failed write keeps it out of force and is tried again until it is written.
   */
  accountChanged(user: User, actor: Actor): Promise<void>;
  /** Called after an override starts or ends, with the user it concerns; returns how to stop listening. */
  onChange(listener: (change: OrgChange) => void): () => void;
  /** Stops the expiry timers. */
  close(): void;
}

/** Timers for the expiry of an override; tests bring their own. */
export interface OrgTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: OrgTimers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const personActor = (personId: Id): Actor => ({ kind: 'person', personId });

/** How long a failed end line waits before it is tried again. */
export const RETRY_MS = 5_000;

/**
 * The loss of the right an `account.change` line records, if it records one: the flag removed, the account disabled or
 * its kind changed (`describeChange`'s parts).
 */
function lossIn(entry: OrgLogEntry, userId: Id): OverrideEndCause | null {
  if (entry.event.type !== 'account.change' || entry.event.userId !== userId) return null;
  const parts = entry.event.change.split(', ');
  if (parts.includes('disabled')) return 'disabled';
  if (parts.some((p) => p.startsWith('kind '))) return 'kind-changed';
  if (parts.includes('orgAdmin on -> off')) return 'admin-removed';
  return null;
}

/** Why this account can't hold an override, if it can't. */
function lostRight(user: User): OverrideEndCause | null {
  if (user.disabled) return 'disabled';
  if (accountKindOf(user) === 'viewer') return 'kind-changed';
  if (user.orgAdmin !== true) return 'admin-removed';
  return null;
}

/** HH:MM, 24-hour, in the server's time zone. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const OVERRIDE_REASON_TEXT = `give a reason of 1 to ${MAX_OVERRIDE_REASON} characters`;

export async function createOrgState(
  accounts: AccountStorage,
  now: () => string,
  timers: OrgTimers = realTimers,
): Promise<OrgState> {
  const queue = new OrgQueue();
  let policies = await accounts.readPolicies();
  // Every start without an end, whether or not it ran out while the server was off.
  const open = new Map<Id, Override>();
  const log = await accounts.listOrgLog();
  for (const o of activeOverrides(log, '0000-01-01T00:00:00.000Z')) open.set(o.id, o);
  /**
   * Open overrides that are no longer in force but whose end line isn't written yet: a write failed, and is tried again.
   * Never in force again, whatever the account does meanwhile.
   */
  const revoked = new Set<Id>();
  const handles = new Map<Id, unknown>();
  const listeners = new Set<(change: OrgChange) => void>();
  let closed = false;

  const notify = (userId: Id) => {
    for (const l of [...listeners]) {
      try {
        l({ userId });
      } catch (e) {
        console.error('an organisation listener failed', e);
      }
    }
  };

  const forget = (o: Override) => {
    open.delete(o.id);
    revoked.delete(o.id);
    if (handles.has(o.id)) timers.clear(handles.get(o.id));
    handles.delete(o.id);
  };

  /** Runs `expireDue` after `ms`, unless the override already has a timer. */
  const schedule = (o: Override, ms: number) => {
    if (handles.has(o.id)) return;
    handles.set(
      o.id,
      timers.set(() => {
        handles.delete(o.id);
        if (closed) return;
        queue.run(expireDue).catch((e) => console.error('could not end an override', e));
      }, ms),
    );
  };

  /**
   * Writes `override.end` for every open override that has run out, and sets a timer for every other one that has none,
   * so one that fires early is set again for the rest. A line that can't be written is tried again after `RETRY_MS`.
   * Runs in the queue.
   */
  const expireDue = async () => {
    for (const o of [...open.values()]) {
      if (o.until > now()) {
        schedule(o, Math.max(0, Date.parse(o.until) - Date.parse(now())));
        continue;
      }
      try {
        await accounts.appendOrgLog({
          at: now(),
          actor: personActor(o.userId),
          event: { type: 'override.end', overrideId: o.id, why: 'expired' },
        });
      } catch (e) {
        console.error('could not write the end of an override; trying again', e);
        schedule(o, RETRY_MS);
        continue;
      }
      forget(o);
      notify(o.userId);
    }
  };

  const retries = new Set<unknown>();
  /**
   * Ends an override that lost its right: out of force at once (`revoked`), then the end line is written and only then
   * is it forgotten, so storage never holds an open start that memory has dropped. A failed write leaves it revoked and
   * is tried again after `RETRY_MS`. Runs in the queue.
   */
  const end = async (o: Override, why: OverrideEndCause, actor: Actor): Promise<void> => {
    if (!open.has(o.id)) return;
    if (!revoked.has(o.id)) {
      revoked.add(o.id);
      notify(o.userId);
    }
    try {
      await accounts.appendOrgLog({ at: now(), actor, event: { type: 'override.end', overrideId: o.id, why } });
    } catch (e) {
      console.error('could not write the end of an override; trying again', e);
      if (closed) return;
      const handle = timers.set(() => {
        retries.delete(handle);
        if (!closed) queue.run(() => end(o, why, actor)).catch((x) => console.error('could not end an override', x));
      }, RETRY_MS);
      retries.add(handle);
      return;
    }
    forget(o);
  };

  await queue.run(async () => {
    await expireDue();
    // An override whose account lost the right since it began ends now, even when the right came back meanwhile: the
    // account's change line after the start says so (a crash, or a failed end line, left it open). An account changed
    // outside any log line ends it too.
    for (const o of [...open.values()]) {
      const startSeq = log.find((e) => e.event.type === 'override.start' && e.event.override.id === o.id)?.seq ?? 0;
      const logged = log
        .filter((e) => e.seq > startSeq)
        .map((e) => lossIn(e, o.userId))
        .find((w) => w !== null);
      const user = await accounts.getUser(o.userId);
      const why = logged ?? (user ? lostRight(user) : null);
      if (why) await end(o, why, personActor(o.userId));
    }
  });

  /** The override in force: open, not revoked, and not run out. */
  const overrideOf = (userId: Id) =>
    [...open.values()].find((o) => o.userId === userId && !revoked.has(o.id) && o.until > now()) ?? null;

  return {
    policies: () => policies,
    overrideOf,
    setPolicy: (principal, policy, value) =>
      queue.run(async () => {
        const allowed = POLICY_VALUES[policy] as readonly string[] | undefined;
        if (!allowed?.includes(value)) throw new CommandError('invalid', `"${value}" is not a value of "${policy}"`);
        if (policies[policy] === value) return;
        const next = { ...policies, [policy]: value } as Policies;
        await accounts.writePolicies(next, {
          at: now(),
          actor: personActor(principal.id),
          event: { type: 'policy.set', policy, from: policies[policy], to: value },
        });
        policies = next;
      }),
    startOverride: (principal, reason) =>
      queue.run(async () => {
        const text = reason.trim();
        if (text.length < 1 || text.length > MAX_OVERRIDE_REASON) {
          throw new CommandError('invalid', OVERRIDE_REASON_TEXT);
        }
        await expireDue();
        // The account as stored now, in the turn: a change that took the right away is never raced by a start.
        const account = await accounts.getUser(principal.id);
        if (!account || lostRight(account)) throw new CommandError('forbidden', ROLE_DENIED);
        const existing = overrideOf(principal.id);
        if (existing) {
          throw new CommandError('conflict', `an override is already on until ${clockTime(existing.until)}`);
        }
        const startedAt = now();
        const override: Override = {
          id: `ov-${randomUUID()}`,
          userId: principal.id,
          reason: text,
          startedAt,
          until: new Date(Date.parse(startedAt) + OVERRIDE_MS).toISOString(),
        };
        await accounts.appendOrgLog({
          at: startedAt,
          actor: personActor(principal.id),
          event: { type: 'override.start', override },
        });
        open.set(override.id, override);
        schedule(override, OVERRIDE_MS);
        notify(principal.id);
        return override;
      }),
    stopOverride: (principal) =>
      queue.run(async () => {
        await expireDue();
        const mine = [...open.values()].find((o) => o.userId === principal.id);
        if (!mine) return;
        await accounts.appendOrgLog({
          at: now(),
          actor: personActor(principal.id),
          event: { type: 'override.end', overrideId: mine.id, why: 'stopped' },
        });
        forget(mine);
        notify(principal.id);
      }),
    accountChanged(user, actor) {
      const why = lostRight(user);
      if (!why) return Promise.resolve();
      const mine = () => [...open.values()].filter((o) => o.userId === user.id);
      // Out of force now, before the queue turn; the turn then ends every override of theirs, one started meanwhile too.
      for (const o of mine()) {
        if (revoked.has(o.id)) continue;
        revoked.add(o.id);
        notify(user.id);
      }
      return queue.run(async () => {
        for (const o of mine()) await end(o, why, actor);
      });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      for (const h of handles.values()) timers.clear(h);
      handles.clear();
      for (const h of retries) timers.clear(h);
      retries.clear();
    },
  };
}
