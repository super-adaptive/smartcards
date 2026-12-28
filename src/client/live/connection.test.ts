// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { encodeTextFrame, TextFrame } from '../../shared/live';
import { LiveConnection, liveUrl, SUBSCRIBE_CHUNK } from './connection';

class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = '';
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(d: unknown) {
    this.sent.push(d);
  }
  close() {
    this.onclose?.({ code: 1000 });
  }
  open() {
    this.onopen?.();
  }
  drop(code = 1006, reason = '') {
    this.onclose?.({ code, reason });
  }
}

function setup(random = () => 1) {
  FakeSocket.all = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const setTimer = ((fn: () => void, ms: number) => {
    const t = { fn, ms, cleared: false };
    timers.push(t);
    return t;
  }) as unknown as typeof setTimeout;
  const clearTimer = ((t: { cleared: boolean }) => {
    t.cleared = true;
  }) as unknown as typeof clearTimeout;
  const conn = new LiveConnection({
    url: 'ws://x/live',
    WebSocketImpl: FakeSocket as never,
    random,
    setTimer,
    clearTimer,
  });
  const fire = () => {
    const t = timers.filter((x) => !x.cleared).pop();
    if (!t) throw new Error('no timer');
    t.cleared = true;
    t.fn();
    return t.ms;
  };
  return { conn, timers, fire, last: () => FakeSocket.all[FakeSocket.all.length - 1] as FakeSocket };
}

describe('LiveConnection', () => {
  test('timers run without the connection as `this`, which a browser would refuse', () => {
    FakeSocket.all = [];
    const seen: unknown[] = [];
    const setTimer = function (this: unknown) {
      seen.push(this);
      return 1;
    } as unknown as typeof setTimeout;
    const clearTimer = function (this: unknown) {
      seen.push(this);
    } as unknown as typeof clearTimeout;
    const conn = new LiveConnection({
      url: 'ws://x/live',
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      setTimer,
      clearTimer,
    });
    FakeSocket.all[0]?.drop();
    conn.close();
    expect(seen).toEqual([undefined, undefined]);
  });

  test('reconnects with a delay doubling from 1 s to 30 s, with jitter', () => {
    const { fire, last } = setup();
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      last().drop();
      delays.push(fire());
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  test('jitter scales the delay by 0.5 + 0.5 * random', () => {
    const { last, timers } = setup(() => 0);
    last().drop();
    expect(timers[0]?.ms).toBe(500);
  });

  test('close() stops reconnecting', () => {
    const { conn, timers, last } = setup();
    last().drop();
    conn.close();
    expect(timers.every((t) => t.cleared)).toBe(true);
    expect(conn.state).toBe('closed');
    expect(FakeSocket.all).toHaveLength(1);
    expect(conn.send({ t: 'pointerGone', b: 'b1' })).toBe(false);
  });

  test('a 401 upgrade failure or a 1008 policy close keeps retrying at the maximum delay without throwing', () => {
    const { conn, fire, last } = setup();
    const refused: unknown[] = [];
    conn.on('refused', (r) => refused.push(r));
    for (const code of [4401, 1008, 4401]) {
      expect(() => last().drop(code, 'too many frames')).not.toThrow();
      expect(fire()).toBe(30000);
    }
    expect(FakeSocket.all).toHaveLength(4);
    expect(refused).toEqual([]);
  });

  test.each([4403])('a %i close is final: it says why and never reconnects', (code) => {
    const { conn, timers, last } = setup();
    const refused: unknown[] = [];
    conn.on('refused', (r) => refused.push(r));
    last().open();
    last().drop(code, 'access removed');
    expect(refused).toEqual([{ code, reason: 'access removed' }]);
    expect(conn.state).toBe('closed');
    expect(timers.filter((t) => !t.cleared)).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
  });

  test('send and sendFrame return false unless open; message events are parsed', () => {
    const { conn, last } = setup();
    const states: string[] = [];
    const msgs: unknown[] = [];
    conn.on('state', (s) => states.push(s));
    conn.on('message', (m) => msgs.push(m));
    expect(conn.send({ t: 'pointerGone', b: 'b1' })).toBe(false);
    expect(conn.sendFrame(new Uint8Array([1]))).toBe(false);
    last().open();
    expect(last().binaryType).toBe('arraybuffer');
    expect(conn.sendFrame(new Uint8Array([1]))).toBe(true);
    conn.subscribe(['b1']);
    last().onmessage?.({ data: JSON.stringify({ t: 'presence', b: 'b1', presence: [] }) });
    last().onmessage?.({ data: 'not json' });
    expect(msgs).toEqual([{ t: 'presence', b: 'b1', presence: [] }]);
    expect(states).toEqual(['open']);
  });
});

describe('subscriptions', () => {
  const sentOf = (s: FakeSocket) => s.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d as string));

  test('liveUrl targets the canvas socket', () => {
    expect(liveUrl('ops/1')).toBe(`ws://${window.location.host}/api/canvases/ops%2F1/live`);
  });

  test('reopening resubscribes every board and catches up', () => {
    const { conn, fire, last } = setup();
    conn.subscribe(['a', 'b']);
    last().open();
    expect(sentOf(last())).toEqual([{ t: 'subscribe', boards: ['a', 'b'] }]);
    conn.subscribe(['c']);
    conn.unsubscribe(['a']);
    last().drop();
    fire();
    last().open();
    // The new socket: one subscribe with every board still subscribed.
    expect(sentOf(last())).toEqual([{ t: 'subscribe', boards: ['b', 'c'] }]);
    expect(conn.subscribed()).toEqual(['b', 'c']);
  });

  test('a board already subscribed is not subscribed again, and one not subscribed is not unsubscribed', () => {
    const { conn, last } = setup();
    last().open();
    conn.subscribe(['a']);
    conn.subscribe(['a']);
    conn.unsubscribe(['z']);
    expect(sentOf(last())).toEqual([{ t: 'subscribe', boards: ['a'] }]);
  });

  test('while closed nothing is sent; the set goes out when it opens', () => {
    const { conn, last } = setup();
    conn.subscribe(['a', 'b']);
    conn.unsubscribe(['a']);
    expect(last().sent).toEqual([]);
    last().open();
    expect(sentOf(last())).toEqual([{ t: 'subscribe', boards: ['b'] }]);
  });

  test(`many boards go out in messages of at most ${SUBSCRIBE_CHUNK}, each under the server's 16 KB`, () => {
    const { conn, last } = setup();
    last().open();
    const ids = Array.from({ length: 64 }, (_, i) => `${i}`.padStart(255, 'x'));
    conn.subscribe(ids);
    conn.unsubscribe(ids);
    const sent = last().sent as string[];
    expect(sent).toHaveLength(8);
    for (const raw of sent) {
      expect(new TextEncoder().encode(raw).length).toBeLessThan(16 * 1024);
      expect(JSON.parse(raw).boards.length).toBeLessThanOrEqual(SUBSCRIBE_CHUNK);
    }
    const subscribed = sent.slice(0, 4).flatMap((raw) => JSON.parse(raw).boards);
    expect(subscribed).toEqual(ids);
    expect(sent.slice(4).flatMap((raw) => JSON.parse(raw).boards)).toEqual(ids);
  });

  test('board messages and frames for a board not subscribed are dropped', () => {
    const { conn, last } = setup();
    const msgs: unknown[] = [];
    const frames: unknown[] = [];
    conn.on('message', (m) => msgs.push(m));
    conn.on('frame', (f) => frames.push(f));
    conn.subscribe(['a', 'b']);
    last().open();
    conn.unsubscribe(['b']);
    // The server may go on sending b's messages until its leave runs.
    const frame = (boardId: string) =>
      encodeTextFrame({
        kind: TextFrame.Update,
        field: 'title',
        boardId,
        cardId: 'c1',
        payload: new Uint8Array([0, 0]),
      }).buffer;
    for (const b of ['a', 'b']) {
      last().onmessage?.({ data: JSON.stringify({ t: 'presence', b, presence: [] }) });
      last().onmessage?.({ data: frame(b) });
    }
    last().onmessage?.({ data: JSON.stringify({ t: 'pong' }) });
    last().onmessage?.({ data: JSON.stringify({ t: 'canvas.change', change: {} }) });
    expect(msgs).toEqual([{ t: 'presence', b: 'a', presence: [] }, { t: 'pong' }, { t: 'canvas.change', change: {} }]);
    expect(frames.map((f) => (f as { boardId: string }).boardId)).toEqual(['a']);
  });
});

describe('heartbeat and backoff', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function live() {
    vi.useFakeTimers();
    FakeSocket.all = [];
    const conn = new LiveConnection({
      url: 'ws://x/live',
      WebSocketImpl: FakeSocket as never,
      random: () => 1,
    });
    const latest = () => FakeSocket.all.at(-1) as FakeSocket;
    latest().open();
    const pings = () => latest().sent.filter((m) => m === JSON.stringify({ t: 'ping' })).length;
    const pong = () => latest().onmessage?.({ data: JSON.stringify({ t: 'pong' }) });
    return { conn, latest, pings, pong };
  }

  test('pings every 25 s, and a pong keeps it open however long', () => {
    const { conn, pings, pong } = live();
    vi.advanceTimersByTime(24_999);
    expect(pings()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(pings()).toBe(1);
    for (let i = 0; i < 20; i++) {
      pong();
      vi.advanceTimersByTime(25_000);
    }
    expect(conn.state).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
    conn.close();
  });

  test('any message counts as hearing from the server', () => {
    const { conn, latest } = live();
    vi.advanceTimersByTime(25_000);
    latest().onmessage?.({ data: JSON.stringify({ t: 'presence', b: 'b1', presence: [] }) });
    vi.advanceTimersByTime(20_000);
    expect(conn.state).toBe('open');
    conn.close();
  });

  test('nothing back for 45 s: it closes the socket itself and reconnects', () => {
    const { conn } = live();
    const states: string[] = [];
    conn.on('state', (s) => states.push(s));
    const first = FakeSocket.all[0] as FakeSocket;
    vi.advanceTimersByTime(44_999);
    expect(conn.state).toBe('open');
    vi.advanceTimersByTime(1);
    expect(states).toEqual(['connecting']);
    expect(first.onmessage).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    conn.close();
  });

  test('close stops every timer, as does a drop', () => {
    const { conn, latest } = live();
    latest().drop();
    vi.advanceTimersByTime(1000);
    latest().open();
    conn.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('the backoff restarts only after a connection stayed up for 5 s', () => {
    const { conn, latest } = live();
    // Accepted and closed at once: the waits go on doubling.
    latest().drop();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    latest().open();
    latest().drop();
    vi.advanceTimersByTime(1999);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(3);
    // Up for 5 s: the next drop waits 1 s again.
    latest().open();
    vi.advanceTimersByTime(5000);
    latest().drop();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(4);
    conn.close();
  });
});
