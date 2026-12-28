import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  AGENT_SET_TTL_MS,
  AGENT_WRITE_TTL_MS,
  MAX_DOING,
  MAX_ID_LENGTH,
  MAX_NAME,
  type ServerMessage,
} from '../../shared/live';
import { asPerson } from '../../shared/testing';
import type { Actor } from '../../shared/types';
import { createAuthorize } from '../auth/authorize';
import { createGuards } from '../guards';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { testAuth } from '../testing/auth';
import { LiveHub } from './hub';
import { type LivePeer, MAX_SOCKETLESS_AGENTS } from './room';

const agent = (id: string): Actor => ({ kind: 'agent', agentId: id, initiative: 'request', onBehalfOf: 'p-dylan' });

class FakePeer implements LivePeer {
  frames: ServerMessage[] = [];
  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.frames.push(JSON.parse(data));
  }
  close() {}
  buffered() {
    return 0;
  }
  presences() {
    return this.frames.flatMap((f) => (f.t === 'presence' ? [f.presence] : []));
  }
}

/** A fake clock whose timers fire only when the test advances it. */
function clock() {
  let now = 1000;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: ((fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    }) as unknown as typeof setTimeout,
    clearTimer: ((id: number) => void timers.delete(id)) as unknown as typeof clearTimeout,
    pending: () => timers.size,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

let dir: string;
let store: BoardStore;
let hub: LiveHub;
let c: ReturnType<typeof clock>;

beforeEach(async () => {
  c = clock();
  dir = await mkdtemp(join(tmpdir(), 'sab-agents-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.create('b1', 'Board');
  await store.apply(
    'b1',
    { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
    asPerson,
  );
  await store.apply('b1', { type: 'config.update', patch: { agents: [{ id: 'bot', name: 'Robo' }] } }, asPerson);
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'A' } }, asPerson);
  await store.apply('b1', { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'One' } }, asPerson);
  await store.apply('b1', { type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'Two' } }, asPerson);
  hub = new LiveHub(store, {
    auth: testAuth(store),
    guards: createGuards({ port: 4020 }),
    authorize: createAuthorize(store),
    room: { now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer },
  });
});
afterEach(async () => {
  await hub.close();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const here = () => hub.presenceOf('b1');
const rename = (cardId: string) =>
  store.apply('b1', { type: 'card.update', cardId, patch: { title: `T ${c.now()}` } }, agent('bot'));
const watch = () => {
  const peer = new FakePeer();
  hub.room('b1').join(peer, { actor: asPerson, name: 'Dylan' });
  return peer;
};

describe('agents as a presence', () => {
  test('an agent write marks it on the touched cards for 30 s', async () => {
    await rename('c1');
    expect(here()).toEqual([
      expect.objectContaining({ key: 'agent:bot', name: 'Robo', kind: 'agent', cardIds: ['c1'] }),
    ]);
    c.advance(AGENT_WRITE_TTL_MS - 1000);
    expect(here()[0]?.cardIds).toEqual(['c1']);
    c.advance(2000);
    expect(here()).toEqual([]);
  });

  test('a write renews the mark, and each card expires on its own', async () => {
    await rename('c1');
    c.advance(20_000);
    await rename('c2');
    c.advance(15_000); // c1 is 35 s old, c2 15 s
    expect(here()[0]?.cardIds).toEqual(['c2']);
  });

  test('a person write does not', async () => {
    await store.apply('b1', { type: 'card.update', cardId: 'c1', patch: { title: 'x' } }, asPerson);
    expect(here()).toEqual([]);
  });

  test('an agent not on the board is named by its id', async () => {
    await store.apply('b1', { type: 'card.update', cardId: 'c1', patch: { title: 'x' } }, agent('other'));
    expect(here()[0]?.name).toBe('other');
  });

  test('set_presence lasts 60 s and renewing extends it; null clears it', () => {
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'Reading the plan');
    expect(here()[0]).toMatchObject({ cardIds: ['c1'], doing: 'Reading the plan' });
    c.advance(AGENT_SET_TTL_MS - 1000);
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'Still reading');
    c.advance(AGENT_SET_TTL_MS - 1000);
    expect(here()[0]).toMatchObject({ cardIds: ['c1'], doing: 'Still reading' });
    c.advance(2000);
    expect(here()).toEqual([]);
    hub.setAgentPresence('b1', agent('bot'), 'c2');
    hub.setAgentPresence('b1', agent('bot'), null);
    expect(here()).toEqual([]);
  });

  test('a write keeps what the agent said it is doing', async () => {
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'Drafting');
    await rename('c2');
    expect(here()[0]).toMatchObject({ cardIds: expect.arrayContaining(['c1', 'c2']), doing: 'Drafting' });
  });

  test('doing over 80 characters is refused as invalid; 80 is fine', () => {
    expect(() => hub.setAgentPresence('b1', agent('bot'), 'c1', 'x'.repeat(MAX_DOING + 1))).toThrow(
      expect.objectContaining({ code: 'invalid' }),
    );
    hub.setAgentPresence('b1', agent('bot'), 'c1', '😀'.repeat(MAX_DOING));
    expect(here()[0]?.doing).toBe('😀'.repeat(MAX_DOING));
  });

  test('an unknown card or board is not_found', () => {
    expect(() => hub.setAgentPresence('b1', agent('bot'), 'nope')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
    expect(() => hub.setAgentPresence('zz', agent('bot'), 'c1')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
  });

  test('a person actor is refused', () => {
    expect(() => hub.setAgentPresence('b1', asPerson, 'c1')).toThrow(expect.objectContaining({ code: 'invalid' }));
  });

  test('a changed description with the same cards is broadcast', () => {
    const peer = watch();
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'First');
    c.advance(300);
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'Second');
    c.advance(300);
    const last = peer.presences().at(-1);
    expect(last?.find((p) => p.kind === 'agent')?.doing).toBe('Second');
  });

  test('a new socket is welcomed with the agents already working', async () => {
    await rename('c1');
    const peer = watch();
    const welcome = peer.frames[0];
    expect(welcome?.t === 'welcome' && welcome.presence.map((p) => p.key)).toContain('agent:bot');
  });

  test('expiry is announced, and no timer runs while no agent is present', async () => {
    const peer = watch();
    c.advance(1000);
    const idle = c.pending();
    await rename('c1');
    expect(c.pending()).toBeGreaterThan(idle);
    c.advance(AGENT_WRITE_TTL_MS + 500);
    expect(
      peer
        .presences()
        .at(-1)
        ?.some((p) => p.kind === 'agent'),
    ).toBe(false);
    expect(c.pending()).toBe(idle);
  });

  test('a write to a card already marked costs no broadcast', async () => {
    const peer = watch();
    await rename('c1');
    c.advance(300);
    const sent = peer.presences().length;
    for (let i = 0; i < 20; i++) await rename('c1');
    c.advance(300);
    expect(peer.presences()).toHaveLength(sent);
  });

  test('nothing about presence reaches the change log', () => {
    const before = store.changes('b1').length;
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'Thinking');
    hub.setAgentPresence('b1', agent('bot'), null);
    expect(store.changes('b1')).toHaveLength(before);
  });

  test('an agent id over the limit is invalid, and a long name is cut for display', async () => {
    expect(() => hub.setAgentPresence('b1', agent('x'.repeat(MAX_ID_LENGTH + 1)), 'c1')).toThrow(
      expect.objectContaining({ code: 'invalid' }),
    );
    const long = 'n'.repeat(MAX_NAME + 20);
    await store.apply('b1', { type: 'config.update', patch: { agents: [{ id: 'bot', name: long }] } }, asPerson);
    hub.setAgentPresence('b1', agent('bot'), 'c1');
    expect(here()[0]?.name).toBe('n'.repeat(MAX_NAME));
  });

  test('newlines in doing become spaces', () => {
    hub.setAgentPresence('b1', agent('bot'), 'c1', 'one\r\ntwo\nthree');
    expect(here()[0]?.doing).toBe('one two three');
  });

  test('socketless agents are limited per room: set_presence conflicts, writes skip, known agents still renew', async () => {
    for (let i = 0; i < MAX_SOCKETLESS_AGENTS; i++) hub.setAgentPresence('b1', agent(`a${i}`), 'c1');
    expect(() => hub.setAgentPresence('b1', agent('late'), 'c1')).toThrow(
      expect.objectContaining({ code: 'conflict' }),
    );
    await store.apply('b1', { type: 'card.update', cardId: 'c1', patch: { title: 'y' } }, agent('late2'));
    expect(here()).toHaveLength(MAX_SOCKETLESS_AGENTS);
    expect(here().some((p) => p.key === 'agent:late2')).toBe(false);
    hub.setAgentPresence('b1', agent('a0'), 'c2', 'renewed');
    expect(here().find((p) => p.key === 'agent:a0')?.cardIds).toEqual(['c2']);
  });

  test('an agent that reads as a person is refused, and nothing shows', () => {
    expect(() => hub.setAgentPresence('b1', agent('Dylan'), 'c1')).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
    expect(() => hub.setAgentPresence('b1', agent('u-someone'), 'c1')).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
    hub.setAgentPresence('b1', agent('bot'), 'c1');
    expect(here().map((p) => p.key)).toEqual(['agent:bot']);
  });

  test('after close, a write neither makes a room nor arms a timer', async () => {
    await hub.close();
    const idle = c.pending();
    await rename('c1');
    hub.setAgentPresence('b1', agent('bot'), 'c1');
    expect(here()).toEqual([]);
    expect(c.pending()).toBe(idle);
  });
});
