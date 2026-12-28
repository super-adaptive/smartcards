import { describe, expect, test } from 'vitest';
import {
  MAX_OPEN_CARDS,
  MAX_POINTER_RATE,
  POINTER_INTERVAL_MS,
  PRESENCE_INTERVAL_MS,
  type ServerMessage,
} from '../../shared/live';
import type { Actor } from '../../shared/types';
import { type LivePeer, Room } from './room';

class FakePeer implements LivePeer {
  frames: ServerMessage[] = [];
  closed: [number, string] | null = null;
  backlog = 0;
  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.frames.push(JSON.parse(data));
  }
  close(code: number, reason: string) {
    this.closed = [code, reason];
  }
  buffered() {
    return this.backlog;
  }
  of<T extends ServerMessage['t']>(t: T) {
    return this.frames.filter((f): f is Extract<ServerMessage, { t: T }> => f.t === t);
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
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

const person = (id: string): Actor => ({ kind: 'person', personId: id });
const A = { laneId: 'l1', x: 1, dy: 2 };

function setup() {
  const c = clock();
  const room = new Room({ boardId: 'b1', now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  const join = (id: string, name = id) => {
    const peer = new FakePeer();
    const cid = room.join(peer, { actor: person(id), name });
    return { peer, cid };
  };
  return { c, room, join };
}

describe('Room', () => {
  test('a moved pointer reaches others once per interval, batched, and not its sender', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const b = join('b');
    const watcher = join('w');
    room.pointer(a.cid, A);
    room.pointer(b.cid, { ...A, x: 9 });
    expect(watcher.peer.of('pointers')).toHaveLength(0);
    c.advance(POINTER_INTERVAL_MS);
    const frames = watcher.peer.of('pointers');
    expect(frames).toHaveLength(1);
    expect(frames[0]?.moved.map((m) => m.key).sort()).toEqual(['person:a', 'person:b']);
    expect(a.peer.of('pointers')[0]?.moved.map((m) => m.key)).toEqual(['person:b']);
    expect(b.peer.of('pointers')[0]?.moved.map((m) => m.key)).toEqual(['person:a']);
  });

  test('a late message keeps when its sender read the position (#43)', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const watcher = join('w');
    const tick = () => {
      c.advance(POINTER_INTERVAL_MS);
      return watcher.peer.of('pointers').at(-1)?.moved[0]?.at;
    };
    // The sender's clock runs 5000 ms behind the server's; the first message took 10 ms, the second 150 ms.
    room.pointer(a.cid, A, c.now() - 5000 - 10);
    expect(tick()).toBeDefined();
    const read = c.now() - 5000 - 150;
    room.pointer(a.cid, { ...A, x: 9 }, read);
    // Placed at the sender's moment plus the fastest delivery seen (10 ms), not at the late receipt.
    expect(tick()).toBe(read + 5000 + 10);
    // A sender that gives no time leaves the frame's.
    room.pointer(a.cid, { ...A, x: 10 });
    expect(tick()).toBeUndefined();
  });

  test('every message names its board', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const b = join('b');
    room.pointer(a.cid, A);
    c.advance(PRESENCE_INTERVAL_MS * 2);
    expect(b.peer.frames.map((f) => f.t).sort()).toEqual(['pointers', 'presence', 'welcome']);
    for (const f of [...a.peer.frames, ...b.peer.frames]) expect(f).toMatchObject({ b: 'b1' });
  });

  test('traffic stays linear: 20 peers moving yields one frame per peer per tick', () => {
    const { c, room, join } = setup();
    const peers = Array.from({ length: 20 }, (_, i) => join(`p${i}`));
    for (const p of peers) room.pointer(p.cid, A);
    c.advance(POINTER_INTERVAL_MS);
    for (const p of peers) {
      expect(p.peer.of('pointers')).toHaveLength(1);
      expect(p.peer.of('pointers')[0]?.moved).toHaveLength(19);
    }
  });

  test('pointer messages over MAX_POINTER_RATE per second are dropped', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const w = join('w');
    for (let i = 0; i < 40; i++) {
      room.pointer(a.cid, { ...A, x: i });
      if (i % 4 === 3) c.advance(POINTER_INTERVAL_MS); // 10 ticks, all inside one second
    }
    const seen = w.peer.of('pointers').flatMap((f) => f.moved.map((m) => m.a.x));
    expect(Math.max(...seen)).toBeLessThan(MAX_POINTER_RATE);
  });

  test('a stalled peer gets no pointer frames over the buffered limit, and others still do', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const slow = join('slow');
    const ok = join('ok');
    slow.peer.backlog = 2 * 1024 * 1024;
    room.pointer(a.cid, A);
    c.advance(POINTER_INTERVAL_MS);
    expect(slow.peer.of('pointers')).toHaveLength(0);
    expect(ok.peer.of('pointers')).toHaveLength(1);
    // Once it drains, its next batch carries every pointer, not just the ones that moved last.
    slow.peer.backlog = 0;
    const b = join('b');
    room.pointer(b.cid, A);
    c.advance(POINTER_INTERVAL_MS);
    expect(
      slow.peer
        .of('pointers')[0]
        ?.moved.map((m) => m.key)
        .sort(),
    ).toEqual(['person:a', 'person:b']);
  });

  test('leaving sends gone to the others and presence once', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const b = join('b');
    room.pointer(a.cid, A);
    c.advance(PRESENCE_INTERVAL_MS * 2);
    const before = b.peer.of('presence').length;
    room.leave(a.cid);
    c.advance(PRESENCE_INTERVAL_MS);
    expect(b.peer.of('pointers').at(-1)?.gone).toEqual([a.cid]);
    expect(b.peer.of('presence')).toHaveLength(before + 1);
    expect(
      b.peer
        .of('presence')
        .at(-1)
        ?.presence.map((p) => p.key),
    ).toEqual(['person:b']);
    expect(room.size).toBe(1);
  });

  test('two connections of one actor appear once in presence', () => {
    const { c, room, join } = setup();
    const a1 = join('a', 'Ann');
    const watcher = join('w');
    const a2 = join('a', 'Ann');
    c.advance(PRESENCE_INTERVAL_MS);
    c.advance(PRESENCE_INTERVAL_MS);
    const base = watcher.peer.of('presence').length;
    expect(watcher.peer.of('welcome')[0]?.presence.filter((p) => p.key === 'person:a')).toHaveLength(1);
    expect(a2.peer.of('welcome')[0]?.presence.filter((p) => p.key === 'person:a')).toHaveLength(1);
    // The second tab joining an actor already present changes nothing, so nobody is told again.
    room.leave(a1.cid);
    c.advance(PRESENCE_INTERVAL_MS);
    expect(watcher.peer.of('presence')).toHaveLength(base);
    room.leave(a2.cid);
    c.advance(PRESENCE_INTERVAL_MS);
    expect(watcher.peer.of('presence')).toHaveLength(base + 1);
  });

  test('welcome carries the connection id and the current presence', () => {
    const { join } = setup();
    join('a');
    const b = join('b');
    const welcome = b.peer.of('welcome')[0];
    expect(welcome?.connectionId).toBe(b.cid);
    expect(welcome?.presence.map((p) => p.key)).toEqual(['person:a', 'person:b']);
  });

  test('the timer stops while nothing moves', () => {
    const { c, room, join } = setup();
    const a = join('a');
    join('w');
    c.advance(PRESENCE_INTERVAL_MS); // the joins' own presence message
    expect(c.pending()).toBe(0);
    room.pointer(a.cid, A);
    expect(c.pending()).toBe(1);
    c.advance(POINTER_INTERVAL_MS);
    expect(c.pending()).toBe(0);
  });

  test('pointerGone removes the pointer for the others', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const w = join('w');
    room.pointer(a.cid, A);
    room.pointerGone(a.cid);
    c.advance(POINTER_INTERVAL_MS);
    expect(w.peer.of('pointers')[0]).toMatchObject({ moved: [], gone: [a.cid] });
  });

  test('setCards shows in presence, merged across connections, and tells others only on change', () => {
    const { c, room, join } = setup();
    const a1 = join('a');
    const a2 = join('a');
    const w = join('w');
    c.advance(PRESENCE_INTERVAL_MS);
    const base = w.peer.of('presence').length;
    room.setCards(a1.cid, ['c1']);
    c.advance(PRESENCE_INTERVAL_MS);
    room.setCards(a2.cid, ['c2', 'c1']);
    room.setCards(a2.cid, ['c2', 'c1']);
    c.advance(PRESENCE_INTERVAL_MS);
    c.advance(PRESENCE_INTERVAL_MS);
    const last = w.peer
      .of('presence')
      .at(-1)
      ?.presence.find((p) => p.key === 'person:a');
    expect(last?.cardIds.sort()).toEqual(['c1', 'c2']);
    expect(w.peer.of('presence')).toHaveLength(base + 2);
  });

  test('presence goes out at most every 250 ms: the first change at once, the rest as one trailing message', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const w = join('w');
    c.advance(PRESENCE_INTERVAL_MS); // the joins' own message
    c.advance(PRESENCE_INTERVAL_MS); // a quiet period
    const base = w.peer.of('presence').length;
    room.openCard(a.cid, 'c1'); // after a quiet period: at once
    expect(w.peer.of('presence')).toHaveLength(base + 1);
    room.openCard(a.cid, 'c2');
    room.closeCard(a.cid, 'c1');
    room.openCard(a.cid, 'c3');
    expect(w.peer.of('presence')).toHaveLength(base + 1);
    c.advance(PRESENCE_INTERVAL_MS);
    expect(w.peer.of('presence')).toHaveLength(base + 2);
    expect(
      w.peer
        .of('presence')
        .at(-1)
        ?.presence.find((p) => p.key === 'person:a')
        ?.cardIds.sort(),
    ).toEqual(['c2', 'c3']);
    c.advance(PRESENCE_INTERVAL_MS * 4);
    expect(w.peer.of('presence')).toHaveLength(base + 2);
  });

  test('a connection can have only so many cards open', () => {
    const { room, join } = setup();
    const a = join('a');
    for (let i = 0; i < MAX_OPEN_CARDS + 5; i++) room.openCard(a.cid, `c${i}`);
    expect(room.openCards(a.cid)).toHaveLength(MAX_OPEN_CARDS);
  });

  test('a closing room sends no late presence', () => {
    const { c, room, join } = setup();
    const a = join('a');
    const w = join('w');
    c.advance(PRESENCE_INTERVAL_MS * 2);
    room.openCard(a.cid, 'c1');
    room.openCard(a.cid, 'c2');
    room.close();
    const sent = w.peer.of('presence').length;
    c.advance(PRESENCE_INTERVAL_MS * 2);
    expect(w.peer.of('presence')).toHaveLength(sent);
    expect(c.pending()).toBe(0);
  });
});
