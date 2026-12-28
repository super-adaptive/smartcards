import { afterEach, expect, test, vi } from 'vitest';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { decodeTextFrame, encodeAck, type ServerMessage, TextFrame, type TextFrameData } from '../../shared/live';
import { openCardText } from './cardText';
import type { LiveConnection, LiveState } from './connection';
import { TextDoc } from './textDoc';

function fake(state: LiveState = 'open') {
  const sent: TextFrameData[] = [];
  const json: unknown[] = [];
  const listeners = {
    state: new Set<(s: LiveState) => void>(),
    message: new Set<(m: ServerMessage) => void>(),
    frame: new Set<(f: TextFrameData | null) => void>(),
  };
  const self = {
    state,
    send(m: unknown) {
      json.push(m);
      return self.state === 'open';
    },
    sendFrame(b: Uint8Array) {
      if (self.state !== 'open') return false;
      const frame = decodeTextFrame(b);
      if (!frame) throw new Error('a bad frame');
      sent.push(frame);
      return true;
    },
    on(event: keyof typeof listeners, fn: never) {
      (listeners[event] as Set<unknown>).add(fn);
      return () => (listeners[event] as Set<unknown>).delete(fn);
    },
  };
  return {
    connection: self as unknown as LiveConnection,
    sent,
    json,
    setState(s: LiveState) {
      self.state = s;
      for (const fn of listeners.state) fn(s);
    },
    message(m: ServerMessage) {
      for (const fn of listeners.message) fn(m);
    },
    frame(
      f: Omit<TextFrameData, 'boardId' | 'cardId' | 'field'> & { cardId?: string; field?: TextFrameData['field'] },
    ) {
      for (const fn of listeners.frame) fn({ boardId: 'b1', cardId: 'c1', field: 'description', ...f });
    },
    updatesSent: () => sent.filter((f) => f.kind === TextFrame.Update),
  };
}

/** The server's side of one field. */
function server(seed: string) {
  const doc = new Y.Doc();
  if (seed) doc.getText('text').insert(0, seed);
  return doc;
}
type Fake = ReturnType<typeof fake>;
function join(f: Fake, s: Y.Doc, epoch = 'e1') {
  const saved = { title: 'T', description: s.getText('text').toString() };
  f.message({ t: 'text.joined', b: 'b1', cardId: 'c1', epochs: { title: 't', description: epoch }, saved });
  f.frame({ kind: TextFrame.SyncVector, payload: Y.encodeStateVector(s) });
  f.frame({ kind: TextFrame.SyncUpdate, payload: Y.encodeStateAsUpdate(s) });
}
const open: TextDoc[] = [];
function make(f: Fake, field: TextFrameData['field'] = 'description') {
  const doc = new TextDoc({
    connection: f.connection,
    boardId: 'b1',
    cardId: 'c1',
    field,
    me: { name: 'Dylan', color: '#2b6cb0' },
  });
  open.push(doc);
  return doc;
}
afterEach(() => {
  for (const doc of open.splice(0)) doc.destroy();
});

test('starts syncing, and is live with the server state once joined', () => {
  const f = fake();
  const doc = make(f);
  const onStatus = vi.fn();
  doc.on('status', onStatus);
  expect(doc.status).toBe('syncing');
  expect(f.json).toEqual([]); // the card's owner joins, not the field
  join(f, server('Hello'));
  expect(doc.status).toBe('live');
  expect(doc.text.toString()).toBe('Hello');
  expect(onStatus).toHaveBeenCalled();
});

test('never seeds: nothing of its own goes out before or after the sync', () => {
  const f = fake();
  make(f);
  join(f, server('Hello'));
  expect(f.updatesSent()).toEqual([]);
  const answer = f.sent.find((x) => x.kind === TextFrame.SyncUpdate);
  const check = new Y.Doc();
  Y.applyUpdate(check, answer?.payload as Uint8Array);
  expect(check.getText('text').toString()).toBe('');
});

test('sends its own updates, each once', () => {
  const f = fake();
  const doc = make(f);
  const s = server('Hello');
  join(f, s);
  doc.text.insert(5, '!');
  expect(f.updatesSent()).toHaveLength(1);
  Y.applyUpdate(s, f.updatesSent()[0]?.payload as Uint8Array);
  expect(s.getText('text').toString()).toBe('Hello!');
  expect(f.updatesSent()[0]?.field).toBe('description');
});

test('a server frame is merged and not echoed', () => {
  const f = fake();
  const doc = make(f);
  const s = server('Hello');
  join(f, s);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(s));
  remote.getText('text').insert(0, 'Oh ');
  f.frame({ kind: TextFrame.Update, payload: Y.encodeStateAsUpdate(remote, Y.encodeStateVector(s)) });
  expect(doc.text.toString()).toBe('Oh Hello');
  expect(f.updatesSent()).toEqual([]);
});

test('ignores frames and messages of another field or card', () => {
  const f = fake();
  const doc = make(f);
  const onError = vi.fn();
  doc.on('error', onError);
  join(f, server('Hello'));
  const other = server('Other');
  f.frame({ kind: TextFrame.Update, field: 'title', payload: Y.encodeStateAsUpdate(other) });
  f.frame({ kind: TextFrame.Update, cardId: 'c2', payload: Y.encodeStateAsUpdate(other) });
  f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'title', message: 'no' });
  f.message({ t: 'text.error', b: 'b1', cardId: 'c2', field: 'description', message: 'no' });
  expect(doc.text.toString()).toBe('Hello');
  expect(onError).not.toHaveBeenCalled();
});

test('answers a SyncVector at any time with what the server lacks', () => {
  const f = fake();
  const doc = make(f);
  const s = server('');
  join(f, s);
  doc.text.insert(0, 'held back');
  f.sent.length = 0;
  f.frame({ kind: TextFrame.SyncVector, payload: Y.encodeStateVector(s) });
  expect(f.sent.map((x) => x.kind)).toEqual([TextFrame.SyncUpdate]);
  Y.applyUpdate(s, f.sent[0]?.payload as Uint8Array);
  expect(s.getText('text').toString()).toBe('held back');
});

test('text.error emits error', () => {
  const f = fake();
  const doc = make(f);
  const onError = vi.fn();
  doc.on('error', onError);
  f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'description', message: 'Not saved yet' });
  expect(onError).toHaveBeenCalledWith('Not saved yet');
});

test('text.saved moves the ancestor: a word saved and then gone from the board stays gone', async () => {
  const f = fake();
  const doc = make(f);
  join(f, server(''));
  doc.text.insert(0, 'word');
  f.message({ t: 'text.saved', b: 'b1', cardId: 'c1', field: 'description', text: 'word' });
  f.message({ t: 'text.saved', b: 'b1', cardId: 'c1', field: 'title', text: 'other field' });
  f.message({ t: 'text.saved', b: 'b1', cardId: 'c2', field: 'description', text: 'other card' });
  f.setState('connecting');
  expect((await doc.pendingEdit())?.('')).toBe('');
});

test('a dropped socket keeps the text, and the same epoch merges what was typed offline', () => {
  const f = fake();
  const doc = make(f);
  const s = server('Hello');
  join(f, s);
  f.setState('connecting');
  expect(doc.status).toBe('reconnecting');
  doc.text.insert(5, ' offline');
  expect(f.updatesSent()).toEqual([]);

  f.setState('open');
  f.sent.length = 0;
  join(f, s);
  expect(doc.status).toBe('live');
  const answer = f.sent.find((x) => x.kind === TextFrame.SyncUpdate);
  Y.applyUpdate(s, answer?.payload as Uint8Array);
  expect(s.getText('text').toString()).toBe('Hello offline');
  // Acks still arrive, and don't matter here.
  f.frame({ kind: TextFrame.Ack, payload: encodeAck(1) });
  expect(doc.text.toString()).toBe('Hello offline');
});

test('a new epoch swaps the document and replays only my unconfirmed typing', () => {
  const f = fake();
  const doc = make(f);
  join(f, server('Hello'));
  f.frame({ kind: TextFrame.Ack, payload: encodeAck(1) });
  f.setState('connecting');
  doc.text.insert(0, 'mine ');
  const onReplaced = vi.fn();
  doc.on('replaced', onReplaced);
  const before = doc.text;

  f.setState('open');
  f.sent.length = 0;
  const fresh = server('Hello and more');
  f.message({
    t: 'text.joined',
    b: 'b1',
    cardId: 'c1',
    epochs: { title: 't', description: 'e2' },
    saved: { title: 'T', description: 'Hello and more' },
  });
  expect(onReplaced).not.toHaveBeenCalled(); // the editor keeps working until there's something to show
  f.frame({ kind: TextFrame.SyncVector, payload: Y.encodeStateVector(fresh) });
  f.frame({ kind: TextFrame.SyncUpdate, payload: Y.encodeStateAsUpdate(fresh) });
  // It offers its text first, and swaps on the answer. The session's text comes back as the session's.
  expect(onReplaced).not.toHaveBeenCalled();
  expect(f.json).toContainEqual({
    t: 'text.recover',
    b: 'b1',
    cardId: 'c1',
    field: 'description',
    text: 'mine Hello and more',
  });
  fresh.getText('text').insert(0, 'mine ');
  f.frame({ kind: TextFrame.Update, payload: Y.encodeStateAsUpdate(fresh) });
  f.message({ t: 'text.recovered', b: 'b1', cardId: 'c1', field: 'description', restored: true });
  expect(onReplaced).toHaveBeenCalledTimes(1);
  expect(doc.text).not.toBe(before);
  expect(doc.text.toString()).toBe('mine Hello and more');
  expect(f.updatesSent()).toEqual([]);
});

test('a new epoch with nothing unconfirmed takes the new text as it is', () => {
  const f = fake();
  const doc = make(f);
  join(f, server('Hello'));
  f.frame({ kind: TextFrame.Ack, payload: encodeAck(1) });
  f.setState('connecting');
  f.setState('open');
  f.sent.length = 0;
  join(f, server('Different'), 'e2');
  expect(doc.text.toString()).toBe('Different');
  expect(f.updatesSent()).toEqual([]);
});

test('carets: tells the server who I am, with a colour, and shows who else is there', () => {
  const f = fake();
  const doc = make(f);
  join(f, server(''));
  expect(f.sent.filter((x) => x.kind === TextFrame.Awareness).length).toBeGreaterThan(0);
  expect(doc.awareness.getLocalState()?.user).toMatchObject({ name: 'Dylan', color: '#2b6cb0' });

  const otherDoc = new Y.Doc();
  const other = new Awareness(otherDoc);
  other.setLocalStateField('user', { name: 'Ana', color: '#d33f49' });
  const before = f.sent.length;
  f.frame({ kind: TextFrame.Awareness, payload: encodeAwarenessUpdate(other, [otherDoc.clientID]) });
  expect(doc.awareness.getStates().get(otherDoc.clientID)?.user).toMatchObject({ name: 'Ana' });
  expect(f.sent.length).toBe(before); // not echoed
  other.destroy();
});

test('picks up what the card already received, then asks for what it skipped', async () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  const s = server('Early');
  join(f, s);
  s.getText('text').insert(5, ' and later');
  f.frame({ kind: TextFrame.Update, payload: Y.encodeStateAsUpdate(s) });
  const doc = make(f);
  await Promise.resolve();
  expect(doc.status).toBe('live');
  expect(doc.text.toString()).toBe('Early');
  const ask = f.sent.filter((x) => x.kind === TextFrame.SyncVector);
  expect(ask).toHaveLength(1);
  f.frame({ kind: TextFrame.SyncUpdate, payload: Y.encodeStateAsUpdate(s, ask[0]?.payload) });
  expect(doc.text.toString()).toBe('Early and later');
});

test('a document thrown away in the same tick sends nothing, so held state is answered once', async () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  join(f, server('Held'));
  const first = make(f);
  first.destroy();
  const second = make(f);
  await Promise.resolve();
  expect(second.text.toString()).toBe('Held');
  expect(f.sent.filter((x) => x.kind === TextFrame.SyncUpdate)).toHaveLength(1);
});

test('destroy removes my caret from the server and stops listening', () => {
  const f = fake();
  const doc = make(f);
  const s = server('Hello');
  join(f, s);
  open.pop();
  f.sent.length = 0;
  doc.destroy();
  expect(f.sent.map((x) => x.kind)).toEqual([TextFrame.Awareness]);
  f.sent.length = 0;
  f.frame({ kind: TextFrame.SyncVector, payload: Y.encodeStateVector(s) });
  expect(f.sent).toEqual([]);
});
