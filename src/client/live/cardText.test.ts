import { expect, test } from 'vitest';
import { type ServerMessage, TextFrame, type TextFrameData } from '../../shared/live';
import { attachTextField, openCardText } from './cardText';
import type { LiveConnection } from './connection';

function fake() {
  const sent: unknown[] = [];
  const messages = new Set<(m: ServerMessage) => void>();
  const frames = new Set<(f: TextFrameData | null) => void>();
  const connection = {
    state: 'open',
    send: (m: unknown) => {
      sent.push(m);
      return true;
    },
    on: (event: string, fn: never) => {
      const set = (event === 'message' ? messages : event === 'frame' ? frames : new Set()) as Set<unknown>;
      set.add(fn);
      return () => set.delete(fn);
    },
  } as unknown as LiveConnection;
  return {
    connection,
    sent,
    message: (m: ServerMessage) => {
      for (const fn of messages) fn(m);
    },
    frame: (f: TextFrameData) => {
      for (const fn of frames) fn(f);
    },
    listeners: () => messages.size + frames.size,
  };
}

const frame = (kind: TextFrameData['kind'], field: TextFrameData['field'] = 'title', cardId = 'c1'): TextFrameData => ({
  kind,
  field,
  boardId: 'b1',
  cardId,
  payload: new Uint8Array([kind]),
});
const saved = { title: 'T', description: 'D' };
const joined: ServerMessage = {
  t: 'text.joined',
  b: 'b1',
  cardId: 'c1',
  epochs: { title: 'e1', description: 'e2' },
  saved,
};

test('joins once, again on each welcome, and leaves once', () => {
  const f = fake();
  const close = openCardText(f.connection, 'b1', 'c1');
  expect(f.sent).toEqual([{ t: 'text.join', b: 'b1', cardId: 'c1' }]);
  f.message({ t: 'welcome', b: 'b1', connectionId: 'x', presence: [] });
  expect(f.sent).toHaveLength(2);
  close();
  expect(f.sent[2]).toEqual({ t: 'text.leave', b: 'b1', cardId: 'c1' });
  expect(f.listeners()).toBe(0);
  f.message({ t: 'welcome', b: 'b1', connectionId: 'y', presence: [] });
  expect(f.sent).toHaveLength(3);
});

test('the same card id on another board of the canvas is another card', () => {
  const f = fake();
  const close = openCardText(f.connection, 'b1', 'c1');
  openCardText(f.connection, 'b2', 'c1');
  f.sent.length = 0;
  // A welcome to b2 rejoins only b2's card.
  f.message({ t: 'welcome', b: 'b2', connectionId: 'x', presence: [] });
  expect(f.sent).toEqual([{ t: 'text.join', b: 'b2', cardId: 'c1' }]);
  f.message({ ...joined, b: 'b2' });
  f.frame({ ...frame(TextFrame.SyncUpdate), boardId: 'b2' });
  expect(attachTextField(f.connection, 'b1', 'c1', 'title').events).toEqual([]);
  expect(attachTextField(f.connection, 'b2', 'c1', 'title').events).toHaveLength(2);
  // Closing b1's card leaves b2's held.
  close();
  expect(attachTextField(f.connection, 'b2', 'c1', 'description').events).toEqual([
    { message: { ...joined, b: 'b2' } },
  ]);
});

test('what arrives before a field attaches is handed over, for that field and card only', () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  f.frame(frame(TextFrame.SyncVector));
  f.frame(frame(TextFrame.SyncUpdate));
  f.frame(frame(TextFrame.SyncUpdate, 'description'));
  f.frame(frame(TextFrame.SyncUpdate, 'title', 'other'));
  f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'title', message: 'no' });
  f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'description', message: 'nope' });

  const { events, missed } = attachTextField(f.connection, 'b1', 'c1', 'title');
  expect(missed).toBe(false);
  expect(events).toEqual([
    { message: joined },
    { frame: frame(TextFrame.SyncVector) },
    { frame: frame(TextFrame.SyncUpdate) },
    { message: { t: 'text.error', b: 'b1', cardId: 'c1', field: 'title', message: 'no' } },
  ]);
});

test('an attached field holds nothing more: its document gets the events itself', () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  const first = attachTextField(f.connection, 'b1', 'c1', 'title');
  expect(first.events).toEqual([]);
  f.message(joined);
  f.frame(frame(TextFrame.SyncUpdate));
  first.detach();
  expect(attachTextField(f.connection, 'b1', 'c1', 'title').events).toEqual([]);
});

test('a field attached before the card opens stays attached', () => {
  const f = fake();
  attachTextField(f.connection, 'b1', 'c1', 'title');
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  expect(attachTextField(f.connection, 'b1', 'c1', 'title').events).toEqual([]);
});

test("a detached field hands the same state to the next document (StrictMode's second mount)", () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  const first = attachTextField(f.connection, 'b1', 'c1', 'title');
  first.detach();
  expect(first.events).toEqual([{ message: joined }]);
  expect(attachTextField(f.connection, 'b1', 'c1', 'title').events).toEqual(first.events);
});

test('stays bounded while nobody attaches: updates only leave a mark, carets keep the latest', () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  f.frame(frame(TextFrame.SyncUpdate));
  for (let i = 0; i < 1000; i++) {
    f.frame(frame(TextFrame.Update));
    f.frame(frame(TextFrame.Awareness));
  }
  const { events, missed } = attachTextField(f.connection, 'b1', 'c1', 'title');
  expect(missed).toBe(true);
  expect(events.length).toBeLessThan(40);
});

test('only the latest error of a field is held', () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  for (const message of ['one', 'two', 'three'])
    f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'title', message });
  f.message({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'description', message: 'other' });
  expect(attachTextField(f.connection, 'b1', 'c1', 'title').events).toEqual([
    { message: joined },
    { message: { t: 'text.error', b: 'b1', cardId: 'c1', field: 'title', message: 'three' } },
  ]);
});

test('a re-join starts over: what the old connection sent is not handed over', () => {
  const f = fake();
  openCardText(f.connection, 'b1', 'c1');
  f.message(joined);
  f.frame(frame(TextFrame.SyncUpdate));
  f.frame(frame(TextFrame.Update));
  f.message({ t: 'welcome', b: 'b1', connectionId: 'x', presence: [] });
  const again: ServerMessage = {
    t: 'text.joined',
    b: 'b1',
    cardId: 'c1',
    epochs: { title: 'e9', description: 'e8' },
    saved,
  };
  f.message(again);
  const { events, missed } = attachTextField(f.connection, 'b1', 'c1', 'title');
  expect(events).toEqual([{ message: again }]);
  expect(missed).toBe(false);
});
