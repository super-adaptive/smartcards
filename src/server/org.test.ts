import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../shared/accounts';
import { OVERRIDE_MS } from '../shared/org';
import type { Actor } from '../shared/types';
import { createOrgState, type OrgState, type OrgTimers } from './org';
import type { AccountStorage } from './storage/backend';
import { FileBackend } from './storage/file';

const T10 = '2026-11-11T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(T10) + ms).toISOString();
const MIN = 60_000;
const admin = { id: 'u-admin' };
const CHIEF: Actor = { kind: 'person', personId: 'u-chief' };
const stored = (over: Partial<User> = {}): User => ({
  id: 'u-admin',
  issuer: 'local',
  subject: 'admin@example.com',
  email: 'admin@example.com',
  name: 'Admin',
  role: 'viewer',
  disabled: false,
  createdAt: T10,
  lastLoginAt: T10,
  orgAdmin: true,
  kind: 'member',
  ...over,
});

/** Timers that run only when the test says so. */
function fakeTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const timers: OrgTimers = {
    set(fn, ms) {
      pending.set(next, { fn, ms });
      return next++;
    },
    clear(h) {
      pending.delete(h as number);
    },
  };
  /** Runs every pending timer once; a timer set while they run waits for the next fire. */
  const fire = () => {
    const due = [...pending.entries()];
    for (const [h] of due) pending.delete(h);
    for (const [, t] of due) t.fn();
  };
  return { timers, pending, fire };
}

let dir: string;
let backend: FileBackend;
let clock: string;
let state: OrgState | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-org-'));
  backend = new FileBackend(dir);
  await backend.open();
  // The organisation admins the tests start overrides for: a start reads the account in its turn.
  await backend.accounts.putUser(stored());
  await backend.accounts.putUser(stored({ id: 'u-two', email: 'two@example.com', subject: 'two@example.com' }));
  await backend.accounts.putUser(stored({ id: 'u-chief', email: 'chief@example.com', subject: 'chief@example.com' }));
  clock = T10;
});
afterEach(async () => {
  state?.close();
  await backend.close();
  await rm(dir, { recursive: true, force: true });
});

const lines = async (type: string) => (await backend.accounts.listOrgLog()).filter((e) => e.event.type === type);

describe('overrides', () => {
  test('one started at 10:00 is active at 10:59 and not at 11:00', async () => {
    const { timers } = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, timers);
    const o = await state.startOverride(admin, '  Fire drill ');
    expect(o).toMatchObject({ userId: 'u-admin', reason: 'Fire drill', startedAt: T10, until: at(OVERRIDE_MS) });
    clock = at(59 * MIN);
    expect(state.overrideOf('u-admin')?.id).toBe(o.id);
    expect(state.overrideOf('u-other')).toBeNull();
    clock = at(60 * MIN);
    expect(state.overrideOf('u-admin')).toBeNull();
  });

  test('the timer at until writes exactly one override.end, and tells the listeners', async () => {
    const f = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, f.timers);
    const heard: string[] = [];
    state.onChange((c) => heard.push(c.userId));
    await state.startOverride(admin, 'why');
    expect([...f.pending.values()].map((t) => t.ms)).toEqual([OVERRIDE_MS]);
    clock = at(60 * MIN);
    f.fire();
    await state.stopOverride(admin); // queued behind the timer's turn: finds nothing left to stop
    const ends = await lines('override.end');
    expect(ends).toHaveLength(1);
    expect(ends[0]?.event).toMatchObject({ why: 'expired' });
    expect(heard).toEqual(['u-admin', 'u-admin']);
  });

  test('a restart at 11:05 over an open start writes the end at open', async () => {
    const f = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, f.timers);
    const o = await state.startOverride(admin, 'why');
    state.close();
    clock = at(65 * MIN);
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    expect(state.overrideOf('u-admin')).toBeNull();
    const ends = await lines('override.end');
    expect(ends.map((e) => e.event)).toEqual([{ type: 'override.end', overrideId: o.id, why: 'expired' }]);
  });

  test('a restart inside the hour keeps it, and a second state writes no end', async () => {
    const f = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, f.timers);
    const o = await state.startOverride(admin, 'why');
    state.close();
    clock = at(30 * MIN);
    const g = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, g.timers);
    expect(state.overrideOf('u-admin')?.id).toBe(o.id);
    expect([...g.pending.values()].map((t) => t.ms)).toEqual([30 * MIN]);
    expect(await lines('override.end')).toHaveLength(0);
  });

  test('a second start by the same admin is refused while theirs runs; another admin may start, and the first again after Stop', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    await state.startOverride(admin, 'one');
    await expect(state.startOverride(admin, 'again')).rejects.toMatchObject({ code: 'conflict' });
    await expect(state.startOverride({ id: 'u-two' }, 'two')).resolves.toMatchObject({ userId: 'u-two' });
    await state.stopOverride(admin);
    expect(state.overrideOf('u-admin')).toBeNull();
    expect(state.overrideOf('u-two')).not.toBeNull();
    expect((await lines('override.end'))[0]?.event).toMatchObject({ why: 'stopped' });
    await expect(state.startOverride(admin, 'three')).resolves.toMatchObject({ userId: 'u-admin' });
  });

  test('a blank or over-long reason is invalid', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    await expect(state.startOverride(admin, '  ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(state.startOverride(admin, 'x'.repeat(501))).rejects.toMatchObject({ code: 'invalid' });
    await expect(state.startOverride(admin, 'x'.repeat(500))).resolves.toBeDefined();
  });
});

describe('an override ends with the right to hold it (Ruling F-c)', () => {
  for (const [what, over, why] of [
    ['the flag removed', { orgAdmin: false }, 'admin-removed'],
    ['the account disabled', { disabled: true }, 'disabled'],
    ['the kind changed', { kind: 'viewer' }, 'kind-changed'],
  ] as const) {
    test(`${what}: gone at once, its own end line naming the cause, the listeners told`, async () => {
      state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
      const heard: string[] = [];
      state.onChange((c) => heard.push(c.userId));
      const o = await state.startOverride(admin, 'why');
      const ending = state.accountChanged(stored(over), CHIEF);
      expect(state.overrideOf('u-admin')).toBeNull();
      await ending;
      const ends = await lines('override.end');
      expect(ends.map((e) => [e.event, e.actor])).toEqual([[{ type: 'override.end', overrideId: o.id, why }, CHIEF]]);
      expect(heard).toEqual(['u-admin', 'u-admin']);
      // The flag back within the hour brings nothing back, and a restart neither.
      await state.accountChanged(stored(), CHIEF);
      expect(state.overrideOf('u-admin')).toBeNull();
      state.close();
      state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
      expect(state.overrideOf('u-admin')).toBeNull();
      expect(await lines('override.end')).toHaveLength(1);
    });
  }

  test('a change that leaves the right, or to another account, ends nothing', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    const o = await state.startOverride(admin, 'why');
    await state.accountChanged(stored({ name: 'Renamed' }), CHIEF);
    await state.accountChanged(stored({ id: 'u-other', orgAdmin: false }), CHIEF);
    expect(state.overrideOf('u-admin')?.id).toBe(o.id);
    expect(await lines('override.end')).toHaveLength(0);
  });

  for (const [what, over, why] of [
    ['without the flag', { orgAdmin: false }, 'admin-removed'],
    ['disabled', { disabled: true }, 'disabled'],
  ] as const) {
    test(`a restart over an open override of an account now ${what} ends it at open`, async () => {
      await backend.accounts.putUser(stored());
      state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
      const o = await state.startOverride(admin, 'why');
      state.close();
      // Changed behind the state's back, as a crash between the change and its end line would leave it.
      await backend.accounts.putUser(stored(over));
      state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
      expect(state.overrideOf('u-admin')).toBeNull();
      expect((await lines('override.end')).map((e) => e.event)).toEqual([
        { type: 'override.end', overrideId: o.id, why },
      ]);
    });
  }
});

describe('an override start and a loss of the right, in either order (security review)', () => {
  for (const [what, over] of [
    ['without the flag', { orgAdmin: false }],
    ['disabled', { disabled: true }],
    ['viewer-kind', { kind: 'viewer' }],
  ] as const) {
    test(`a start by an account now ${what} is refused in its turn, and writes nothing`, async () => {
      state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
      await backend.accounts.putUser(stored(over));
      await expect(state.startOverride(admin, 'why')).rejects.toMatchObject({ code: 'forbidden' });
      expect(state.overrideOf('u-admin')).toBeNull();
      expect(await lines('override.start')).toHaveLength(0);
    });
  }

  test('a start already in its turn when the flag goes is ended by the change, never left running', async () => {
    // The start's line is held on its way to storage: the start has read the account, the flag on, and waits.
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const accounts = new Proxy(backend.accounts, {
      get(target, key) {
        if (key === 'appendOrgLog') {
          return async (draft: Parameters<AccountStorage['appendOrgLog']>[0]) => {
            if (draft.event.type === 'override.start') await held;
            return target.appendOrgLog(draft);
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    state = await createOrgState(accounts, () => clock, fakeTimers().timers);
    const starting = state.startOverride(admin, 'why');
    await vi.waitFor(async () => expect((await backend.accounts.getUser('u-admin'))?.orgAdmin).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    await backend.accounts.changeAccess('u-admin', { orgAdmin: false }, { at: clock, actor: CHIEF });
    const changed = state.accountChanged(stored({ orgAdmin: false }), CHIEF);
    release();
    await starting;
    await changed;
    expect(state.overrideOf('u-admin')).toBeNull();
    expect((await lines('override.end')).map((e) => e.event)).toMatchObject([{ why: 'admin-removed' }]);
  });

  test('a start that landed before the change is ended by it in the queue', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    // The start is in the queue first and reads the account before the flag goes.
    const starting = state.startOverride(admin, 'why');
    const changed = (async () => {
      await starting;
      await backend.accounts.changeAccess('u-admin', { orgAdmin: false }, { at: clock, actor: CHIEF });
    })();
    // The change is reported while the start's turn may still be running.
    const reported = changed.then(() => state!.accountChanged(stored({ orgAdmin: false }), CHIEF));
    await reported;
    expect(state.overrideOf('u-admin')).toBeNull();
    expect((await lines('override.end')).map((e) => e.event)).toMatchObject([{ why: 'admin-removed' }]);
  });
});

describe('an end that could not be written never lets the override back (security review)', () => {
  const failing = () => {
    const control = { fail: true };
    const accounts = new Proxy(backend.accounts, {
      get(target, key) {
        if (key === 'appendOrgLog') {
          return (draft: Parameters<AccountStorage['appendOrgLog']>[0]) =>
            control.fail && draft.event.type === 'override.end'
              ? Promise.reject(new Error('disk full'))
              : target.appendOrgLog(draft);
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return { control, accounts };
  };

  test('not in force at once, tried again until written, and written once', async () => {
    const { control, accounts } = failing();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeTimers();
    state = await createOrgState(accounts, () => clock, f.timers);
    await state.startOverride(admin, 'why');
    await state.accountChanged(stored({ orgAdmin: false }), CHIEF);
    expect(state.overrideOf('u-admin')).toBeNull();
    expect(await lines('override.end')).toHaveLength(0);
    // The flag back while the end is unwritten brings nothing back.
    await state.accountChanged(stored(), CHIEF);
    expect(state.overrideOf('u-admin')).toBeNull();
    control.fail = false;
    f.fire();
    await vi.waitFor(async () => expect(await lines('override.end')).toHaveLength(1));
    f.fire();
    expect(await lines('override.end')).toHaveLength(1);
    errors.mockRestore();
  });

  test('a restart after the flag went and came back, its end never written, writes the end and keeps it off', async () => {
    const { accounts } = failing();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    state = await createOrgState(accounts, () => clock, fakeTimers().timers);
    const o = await state.startOverride(admin, 'why');
    await backend.accounts.changeAccess('u-admin', { orgAdmin: false }, { at: clock, actor: CHIEF });
    await state.accountChanged(stored({ orgAdmin: false }), CHIEF);
    await backend.accounts.changeAccess('u-admin', { orgAdmin: true }, { at: clock, actor: CHIEF });
    state.close();
    errors.mockRestore();
    // Back within the hour, with the flag on again: the change line after the start still ends it.
    clock = at(10 * MIN);
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    expect(state.overrideOf('u-admin')).toBeNull();
    expect((await lines('override.end')).map((e) => e.event)).toEqual([
      { type: 'override.end', overrideId: o.id, why: 'admin-removed' },
    ]);
  });
});

describe('the end of an override is written on time', () => {
  test('a timer that fires early is set again for the rest, and the end comes at until', async () => {
    const f = fakeTimers();
    state = await createOrgState(backend.accounts, () => clock, f.timers);
    const heard: string[] = [];
    state.onChange((c) => heard.push(c.userId));
    await state.startOverride(admin, 'why');
    clock = at(59 * MIN);
    f.fire();
    await vi.waitFor(() => expect([...f.pending.values()].map((t) => t.ms)).toEqual([MIN]));
    expect(await lines('override.end')).toHaveLength(0);
    clock = at(60 * MIN);
    f.fire();
    await vi.waitFor(async () => expect(await lines('override.end')).toHaveLength(1));
    expect(heard).toEqual(['u-admin', 'u-admin']);
  });

  test('a failed end line is tried again, and written once', async () => {
    let fail = true;
    const accounts = new Proxy(backend.accounts, {
      get(target, key) {
        if (key === 'appendOrgLog') {
          return (draft: Parameters<AccountStorage['appendOrgLog']>[0]) =>
            fail && draft.event.type === 'override.end'
              ? Promise.reject(new Error('disk full'))
              : target.appendOrgLog(draft);
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeTimers();
    state = await createOrgState(accounts, () => clock, f.timers);
    const heard: string[] = [];
    state.onChange((c) => heard.push(c.userId));
    await state.startOverride(admin, 'why');
    clock = at(60 * MIN);
    f.fire();
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    await vi.waitFor(() => expect(f.pending.size).toBe(1));
    expect(await lines('override.end')).toHaveLength(0);
    fail = false;
    f.fire();
    await vi.waitFor(async () => expect(await lines('override.end')).toHaveLength(1));
    expect(heard).toEqual(['u-admin', 'u-admin']);
    errors.mockRestore();
  });
});

describe('policies', () => {
  test('start at the defaults; a change is kept in memory and in the log, a repeat is not', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    expect(state.policies()).toEqual({ createCanvas: 'orgAdmins', createBoard: 'members' });
    await state.setPolicy(admin, 'createBoard', 'canvasAdmins');
    await state.setPolicy(admin, 'createBoard', 'canvasAdmins');
    expect(state.policies().createBoard).toBe('canvasAdmins');
    expect((await lines('policy.set')).map((e) => e.event)).toEqual([
      { type: 'policy.set', policy: 'createBoard', from: 'members', to: 'canvasAdmins' },
    ]);
    state.close();
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    expect(state.policies().createBoard).toBe('canvasAdmins');
  });

  test('a bad policy or value is invalid and writes nothing', async () => {
    state = await createOrgState(backend.accounts, () => clock, fakeTimers().timers);
    await expect(state.setPolicy(admin, 'createBoard', 'nobody')).rejects.toMatchObject({ code: 'invalid' });
    await expect(state.setPolicy(admin, 'nope' as 'createBoard', 'members')).rejects.toMatchObject({ code: 'invalid' });
    expect(await lines('policy.set')).toHaveLength(0);
  });
});
