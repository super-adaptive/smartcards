import { describe, expect, test } from 'vitest';
import { type LaneTops, laneTops } from './layout';
import {
  accessMessage,
  actorKey,
  decodeAck,
  decodeTextFrame,
  encodeAck,
  encodeTextFrame,
  fitsTextFrame,
  fromAnchor,
  MAX_ID_LENGTH,
  MAX_NAME,
  MAX_SUBSCRIBED_BOARDS,
  parseAccessMessage,
  parseClientMessage,
  TextFrame,
  toAnchor,
} from './live';
import { asAgentFor, asAgentSelf, asPerson, makeBoard } from './testing';
import type { Board } from './types';

function boardWithLanes(heights: number[]): Board {
  const board = makeBoard();
  board.lanes = heights.map((height, i) => ({ id: `l${i + 1}`, title: `Lane ${i + 1}`, height, valueCards: [] }));
  return board;
}

describe('lane-relative pointer anchors', () => {
  test('toAnchor picks the lane under the point, and fromAnchor returns it', () => {
    const tops = laneTops(boardWithLanes([100, 200]), new Set());
    expect(toAnchor({ x: 50, y: 150 }, tops)).toEqual({ laneId: 'l2', x: 50, dy: 50 });
    expect(fromAnchor({ laneId: 'l2', x: 50, dy: 50 }, tops, new Set())).toEqual({ x: 50, y: 150 });
  });
  test('the same card stays under the pointer for a viewer with a lane above it folded', () => {
    const b = boardWithLanes([100, 200]);
    const a = toAnchor({ x: 50, y: 150 }, laneTops(b, new Set()))!;
    const folded = laneTops(b, new Set(['l1']));
    expect(fromAnchor(a, folded, new Set(['l1']))!.y).toBe(folded.get('l2')!.top + 50);
  });
  test('inside a folded lane the pointer clamps to its compact header', () => {
    const b = boardWithLanes([100, 200]);
    const folded = laneTops(b, new Set(['l2']));
    const { y } = fromAnchor({ laneId: 'l2', x: 0, dy: 180 }, folded, new Set(['l2']))!;
    expect(y).toBeLessThanOrEqual(folded.get('l2')!.top + folded.get('l2')!.height);
  });
  test('above and below all lanes use the nearest lane with an offset outside it', () => {
    const tops = laneTops(boardWithLanes([100]), new Set());
    expect(toAnchor({ x: 0, y: -40 }, tops)).toEqual({ laneId: 'l1', x: 0, dy: -40 });
    expect(toAnchor({ x: 0, y: 140 }, tops)).toEqual({ laneId: 'l1', x: 0, dy: 140 });
  });
  test('a board without lanes has no anchor', () => {
    expect(toAnchor({ x: 0, y: 0 }, new Map() as LaneTops)).toBeNull();
  });
  test('an unknown lane resolves to null', () => {
    expect(fromAnchor({ laneId: 'gone', x: 0, dy: 0 }, new Map(), new Set())).toBeNull();
  });
});

describe('actorKey', () => {
  test('is one key per person or agent, whatever the initiative', () => {
    expect(actorKey(asPerson)).toBe('person:p-dylan');
    expect(actorKey(asAgentSelf)).toBe('agent:a-bot');
    expect(actorKey(asAgentFor)).toBe('agent:a-bot');
  });
});

describe('parseClientMessage', () => {
  test('accepts the valid messages', () => {
    expect(parseClientMessage('{"t":"pointer","b":"ops","a":{"laneId":"l1","x":1,"dy":-2}}')).toEqual({
      t: 'pointer',
      b: 'ops',
      a: { laneId: 'l1', x: 1, dy: -2 },
    });
    expect(parseClientMessage('{"t":"pointerGone","b":"ops"}')).toEqual({ t: 'pointerGone', b: 'ops' });
    expect(parseClientMessage('{"t":"text.join","b":"ops","cardId":"c1"}')).toEqual({
      t: 'text.join',
      b: 'ops',
      cardId: 'c1',
    });
    expect(parseClientMessage('{"t":"text.leave","b":"ops","cardId":"c1"}')).toEqual({
      t: 'text.leave',
      b: 'ops',
      cardId: 'c1',
    });
    const recover = { t: 'text.recover', b: 'ops', cardId: 'c1', field: 'title', text: 'x' };
    expect(parseClientMessage(JSON.stringify(recover))).toEqual(recover);
    const hello = { t: 'hello', actor: asPerson, name: 'Dylan' };
    expect(parseClientMessage(JSON.stringify(hello))).toEqual(hello);
  });
  test('pointer without b is null, and so is every other board message without one', () => {
    expect(parseClientMessage('{"t":"pointer","a":{"laneId":"l1","x":1,"dy":-2}}')).toBeNull();
    expect(parseClientMessage('{"t":"pointerGone"}')).toBeNull();
    expect(parseClientMessage('{"t":"text.join","cardId":"c1"}')).toBeNull();
    expect(parseClientMessage('{"t":"text.leave","b":"","cardId":"c1"}')).toBeNull();
    expect(parseClientMessage('{"t":"text.recover","b":7,"cardId":"c1","field":"title","text":""}')).toBeNull();
  });
  test('subscribe parses a list of ids', () => {
    expect(parseClientMessage('{"t":"subscribe","boards":["a","b"]}')).toEqual({ t: 'subscribe', boards: ['a', 'b'] });
    expect(parseClientMessage('{"t":"unsubscribe","boards":[]}')).toEqual({ t: 'unsubscribe', boards: [] });
    const most = Array.from({ length: MAX_SUBSCRIBED_BOARDS }, (_, i) => `b${i}`);
    expect(parseClientMessage(JSON.stringify({ t: 'subscribe', boards: most }))).toEqual({
      t: 'subscribe',
      boards: most,
    });
  });
  test('subscribe refuses boards that are not a list of ids, or more than MAX_SUBSCRIBED_BOARDS', () => {
    expect(MAX_SUBSCRIBED_BOARDS).toBe(64);
    expect(parseClientMessage('{"t":"subscribe","boards":"x"}')).toBeNull();
    expect(parseClientMessage('{"t":"subscribe","boards":[1]}')).toBeNull();
    expect(parseClientMessage('{"t":"unsubscribe"}')).toBeNull();
    const many = Array.from({ length: MAX_SUBSCRIBED_BOARDS + 1 }, (_, i) => `b${i}`);
    expect(parseClientMessage(JSON.stringify({ t: 'subscribe', boards: many }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'unsubscribe', boards: many }))).toBeNull();
  });
  test('refuses non-JSON, unknown types and non-finite coordinates', () => {
    expect(parseClientMessage('not json')).toBeNull();
    expect(parseClientMessage('42')).toBeNull();
    expect(parseClientMessage('{"t":"nope"}')).toBeNull();
    expect(parseClientMessage('{"t":"pointer","a":{"laneId":"l1","x":"1","dy":0}}')).toBeNull();
    expect(parseClientMessage('{"t":"pointer","a":{"laneId":"l1","x":1e999,"dy":0}}')).toBeNull();
    expect(parseClientMessage('{"t":"pointer","a":{"laneId":"","x":1,"dy":0}}')).toBeNull();
    expect(parseClientMessage('{"t":"pointer"}')).toBeNull();
    expect(parseClientMessage('{"t":"text.join"}')).toBeNull();
    expect(parseClientMessage('{"t":"hello","actor":{"kind":"robot"},"name":"x"}')).toBeNull();
  });
});

describe('text frames', () => {
  test('round-trip, including a multi-byte card id', () => {
    const f = {
      kind: TextFrame.Update,
      field: 'description' as const,
      boardId: 'bord-ü',
      cardId: 'kaart-é',
      payload: new Uint8Array([1, 2, 3]),
    };
    expect(decodeTextFrame(encodeTextFrame(f))).toEqual(f);
    const empty = {
      kind: TextFrame.Ack,
      field: 'title' as const,
      boardId: 'b',
      cardId: 'c1',
      payload: new Uint8Array(),
    };
    expect(decodeTextFrame(encodeTextFrame(empty))).toEqual(empty);
  });
  test('a text frame round-trips with its board id', () => {
    const f = {
      kind: TextFrame.SyncUpdate,
      field: 'title' as const,
      boardId: 'ops',
      cardId: 'c1',
      payload: new Uint8Array([4, 5]),
    };
    const bytes = encodeTextFrame(f);
    expect([...bytes.subarray(0, 9)]).toEqual([TextFrame.SyncUpdate, 0, 3, 111, 112, 115, 2, 99, 49]);
    expect(decodeTextFrame(bytes)).toEqual(f);
  });
  test('a frame whose board id runs past the end is null', () => {
    expect(decodeTextFrame(new Uint8Array([TextFrame.Ack, 0, 5, 111, 112]))).toBeNull();
    // The board id fits, the card id length byte is missing.
    expect(decodeTextFrame(new Uint8Array([TextFrame.Ack, 0, 2, 111, 112]))).toBeNull();
    expect(decodeTextFrame(new Uint8Array([TextFrame.Ack, 0, 0, 1, 99]))).toBeNull();
  });
  test('ids over MAX_ID_LENGTH, and a blank or long hello name, are rejected', () => {
    const long = 'x'.repeat(MAX_ID_LENGTH + 1);
    const ok = 'x'.repeat(MAX_ID_LENGTH);
    expect(parseClientMessage(JSON.stringify({ t: 'pointer', b: 'a', a: { laneId: long, x: 1, dy: 1 } }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'pointer', b: 'a', a: { laneId: ok, x: 1, dy: 1 } }))).not.toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'text.join', b: 'a', cardId: long }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'text.join', b: long, cardId: 'c1' }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'subscribe', boards: [long] }))).toBeNull();
    const hello = (actor: unknown, name: string) => parseClientMessage(JSON.stringify({ t: 'hello', actor, name }));
    expect(hello({ kind: 'person', personId: long }, 'A')).toBeNull();
    expect(hello({ kind: 'agent', agentId: long, initiative: 'self' }, 'A')).toBeNull();
    expect(hello({ kind: 'agent', agentId: 'a', initiative: 'request', onBehalfOf: long }, 'A')).toBeNull();
    expect(hello(asPerson, '   ')).toBeNull();
    expect(hello(asPerson, 'x'.repeat(MAX_NAME + 1))).toBeNull();
    expect(hello(asPerson, 'x'.repeat(MAX_NAME))).not.toBeNull();
  });
  test('a frame with an empty card id decodes to null', () => {
    expect(decodeTextFrame(new Uint8Array([TextFrame.Ack, 0, 1, 98, 0]))).toBeNull();
  });
  test('a truncated or invalid frame decodes to null', () => {
    const b = encodeTextFrame({
      kind: TextFrame.SyncVector,
      field: 'title',
      boardId: 'b1',
      cardId: 'card-1',
      payload: new Uint8Array([9]),
    });
    expect(decodeTextFrame(b.slice(0, 2))).toBeNull();
    expect(decodeTextFrame(b.slice(0, 5))).toBeNull();
    expect(decodeTextFrame(b.slice(0, 8))).toBeNull();
    expect(decodeTextFrame(new Uint8Array())).toBeNull();
    expect(decodeTextFrame(new Uint8Array([99, 0, 0]))).toBeNull();
    expect(decodeTextFrame(new Uint8Array([0, 7, 0]))).toBeNull();
  });
});

describe('acks and frame limits', () => {
  test('an ack round-trips its count, also from inside a larger buffer', () => {
    expect(decodeAck(encodeAck(70_000))).toBe(70_000);
    const frame = encodeTextFrame({
      kind: TextFrame.Ack,
      field: 'title',
      boardId: 'b1',
      cardId: 'c1',
      payload: encodeAck(3),
    });
    expect(decodeAck(decodeTextFrame(frame)?.payload as Uint8Array)).toBe(3);
  });

  test('an id fits a frame by its bytes, not its length, for the board as for the card', () => {
    expect(fitsTextFrame('b1', 'x'.repeat(255))).toBe(true);
    expect(fitsTextFrame('b1', '\u00e9'.repeat(200))).toBe(false);
    expect(fitsTextFrame('x'.repeat(255), 'c1')).toBe(true);
    expect(fitsTextFrame('\u00e9'.repeat(200), 'c1')).toBe(false);
  });
});

describe('the access message', () => {
  test('parse and build the access message', () => {
    expect(accessMessage(true)).toEqual({ t: 'access', orgAdmin: true });
    expect(parseAccessMessage(JSON.parse(JSON.stringify(accessMessage(false))))).toEqual({
      t: 'access',
      orgAdmin: false,
    });
    for (const bad of [null, 'access', { t: 'access' }, { t: 'access', orgAdmin: 'yes' }, { t: 'pong' }]) {
      expect(parseAccessMessage(bad)).toBeNull();
    }
  });
});
