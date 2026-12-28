import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { CommandError } from '../../shared/commands';
import {
  decodeAck,
  decodeTextFrame,
  encodeTextFrame,
  MAX_DESCRIPTION,
  MAX_TITLE,
  SAVE_MAX_MS,
  SAVE_PAUSE_MS,
  SESSION_GRACE_MS,
  type ServerMessage,
  type TextField,
  TextFrame,
  type TextFrameKind,
} from '../../shared/live';
import { ROLE_DENIED } from '../../shared/permissions';
import type { Actor } from '../../shared/types';
import { BadFrameError, type SaveFn, TextSession } from './textSession';

const CARD = 'c1';
const BOARD = 'b1';
const ann: Actor = { kind: 'person', personId: 'ann' };
const bo: Actor = { kind: 'person', personId: 'bo' };

/** Timers that run only when the test moves the clock. */
function fakeClock() {
  let time = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => time,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    pending: () => timers.size,
    async advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await settle();
      }
      time = end;
      await settle();
    },
  };
}

const settle = () => new Promise<void>((r) => setImmediate(r));

interface Saved {
  patch: Partial<Record<TextField, string>>;
  actor: Actor;
  coEditors: Actor[];
}

function harness(card = { title: 'Title', description: 'Text' }) {
  const clock = fakeClock();
  const saves: Saved[] = [];
  const save = vi.fn<SaveFn>(async (patch, actor, coEditors) => {
    saves.push({ patch, actor, coEditors });
  });
  const onEnd = vi.fn();
  const session = new TextSession({
    boardId: BOARD,
    cardId: CARD,
    card,
    save,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onEnd,
  });
  return { clock, saves, save, session, onEnd };
}

/** One connection with a real Y.Doc per field, as a browser would have. */
class Client {
  readonly docs: Record<TextField, Y.Doc> = { title: new Y.Doc(), description: new Y.Doc() };
  readonly json: ServerMessage[] = [];
  readonly acks: Record<TextField, number[]> = { title: [], description: [] };
  /** What the server's document held when each ack arrived. */
  readonly ackedText: string[] = [];
  readonly awareness: Record<TextField, Awareness>;
  writable = true;
  /** Answers the server's vectors at once, as the real client does. Off to test what happens before the answer. */
  answerVectors = true;
  readonly vectors: Uint8Array[] = [];
  private joined = false;

  constructor(
    private readonly session: TextSession,
    readonly id: string,
    actor: Actor,
    name = id,
  ) {
    this.awareness = { title: new Awareness(this.docs.title), description: new Awareness(this.docs.description) };
    session.join(id, { actor, name, canWrite: async () => this.writable }, (f) => this.deliver(f));
    this.joined = true;
  }

  /** Publishes this client's caret state, as y-codemirror.next would set it. */
  caret(field: TextField, state: Record<string, unknown>) {
    const awareness = this.awareness[field];
    awareness.setLocalState(state);
    return this.sendFrame(TextFrame.Awareness, field, encodeAwarenessUpdate(awareness, [awareness.clientID]));
  }

  text(field: TextField): string {
    return this.docs[field].getText('text').toString();
  }

  private deliver(raw: Uint8Array | string) {
    if (typeof raw === 'string') {
      const message = JSON.parse(raw);
      // Every message a session sends names its board.
      if (message.b !== BOARD) throw new Error(`a ${message.t} without its board`);
      this.json.push(message);
      return;
    }
    const frame = decodeTextFrame(raw);
    if (!frame) throw new Error('the server sent a bad frame');
    if (frame.boardId !== BOARD) throw new Error('a frame without its board');
    if (frame.kind === TextFrame.Ack) {
      this.acks[frame.field].push(decodeAck(frame.payload));
    } else if (frame.kind === TextFrame.SyncVector) {
      // The server asks for what it lacks. At join there's nothing yet, and this client has no text of its own.
      if (this.joined) {
        this.vectors.push(frame.payload);
        if (this.answerVectors) void this.answer(frame.field);
      }
    } else if (frame.kind === TextFrame.Awareness) {
      applyAwarenessUpdate(this.awareness[frame.field], frame.payload, 'server');
    } else if (frame.kind === TextFrame.SyncUpdate || frame.kind === TextFrame.Update) {
      Y.applyUpdate(this.docs[frame.field], frame.payload, 'server');
    }
  }

  /** Answers the latest vector. Before any, answers as a client with nothing to add would. */
  answer(field: TextField) {
    const vector = this.vectors.at(-1) ?? Y.encodeStateVector(this.docs[field]);
    return this.sendFrame(TextFrame.SyncUpdate, field, Y.encodeStateAsUpdate(this.docs[field], vector));
  }

  /** Makes an edit here and sends its update, as the client would. */
  async edit(field: TextField, change: (t: Y.Text) => void) {
    const doc = this.docs[field];
    const before = Y.encodeStateVector(doc);
    doc.transact(() => change(doc.getText('text')));
    await this.sendFrame(TextFrame.Update, field, Y.encodeStateAsUpdate(doc, before));
  }

  sendFrame(kind: TextFrameKind, field: TextField, payload: Uint8Array) {
    const frame = decodeTextFrame(encodeTextFrame({ kind, field, boardId: BOARD, cardId: CARD, payload }));
    if (!frame) throw new Error('bad frame');
    return this.session.receive(this.id, frame);
  }

  type(field: TextField, at: number, s: string) {
    return this.edit(field, (t) => t.insert(at, s));
  }

  /** Replaces the whole field. */
  set(field: TextField, s: string) {
    return this.edit(field, (t) => {
      t.delete(0, t.length);
      t.insert(0, s);
    });
  }

  errors(field: TextField): string[] {
    return this.json.flatMap((m) => (m.t === 'text.error' && m.field === field ? [m.message] : []));
  }
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe('joining', () => {
  test('the first frames say who the session is, and give the seed once', () => {
    const a = new Client(h.session, 'a', ann);
    const joined = a.json[0];
    expect(joined).toEqual({
      t: 'text.joined',
      b: BOARD,
      cardId: CARD,
      epochs: h.session.epochs,
      saved: { title: 'Title', description: 'Text' },
    });
    expect(h.session.epochs.title).not.toBe(h.session.epochs.description);
    expect(a.text('title')).toBe('Title');
    expect(a.text('description')).toBe('Text');
    expect(h.session.dirty).toBe(false);
  });

  test('a client vector is answered with what the client lacks', async () => {
    const a = new Client(h.session, 'a', ann);
    const fresh = new Y.Doc();
    const frames: Uint8Array[] = [];
    h.session.join('z', { actor: ann, name: 'Z', canWrite: async () => true }, (f) => {
      if (typeof f !== 'string') frames.push(f);
    });
    frames.length = 0;
    await h.session.receive('z', {
      kind: TextFrame.SyncVector,
      field: 'title',
      boardId: BOARD,
      cardId: CARD,
      payload: Y.encodeStateVector(fresh),
    });
    const reply = decodeTextFrame(frames[0] as Uint8Array);
    expect(reply?.kind).toBe(TextFrame.SyncUpdate);
    Y.applyUpdate(fresh, reply?.payload as Uint8Array);
    expect(fresh.getText('text').toString()).toBe(a.text('title'));
  });
});

describe('merging', () => {
  test('two clients typing converge, with no duplicated seed', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await Promise.all([a.type('description', 0, 'A: '), b.type('description', 4, ' :B')]);
    expect(a.text('description')).toBe('A: Text :B');
    expect(b.text('description')).toBe('A: Text :B');
    expect(a.text('title')).toBe('Title');
  });

  test('every update is acknowledged after it is merged', async () => {
    const a = new Client(h.session, 'a', ann);
    const other = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    expect(a.acks.description).toEqual([1]);
    expect(other.text('description')).toBe('xText');
    await a.type('description', 0, 'y');
    await a.type('title', 0, 'z');
    expect(a.acks.description).toEqual([1, 2]);
    expect(a.acks.title).toEqual([1]);
    expect(other.acks.description).toEqual([]);
  });

  test('a sender does not get its own update back', async () => {
    const a = new Client(h.session, 'a', ann);
    const applied = vi.fn();
    a.docs.description.on('update', (_u, origin) => {
      if (origin === 'server') applied();
    });
    await a.type('description', 0, 'x');
    expect(applied).not.toHaveBeenCalled();
  });

  test('a malformed Yjs update is rejected with BadFrameError and leaves the document alone', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await expect(a.sendFrame(TextFrame.Update, 'description', new Uint8Array([255, 255, 255]))).rejects.toThrow(
      BadFrameError,
    );
    expect(b.text('description')).toBe('Text');
    await b.type('description', 0, 'ok');
    expect(b.acks.description).toEqual([1]);
  });

  test('a malformed vector or awareness frame is rejected too', async () => {
    const a = new Client(h.session, 'a', ann);
    await expect(a.sendFrame(TextFrame.SyncVector, 'title', new Uint8Array([255]))).rejects.toThrow(BadFrameError);
    await expect(a.sendFrame(TextFrame.Awareness, 'title', new Uint8Array([1, 2]))).rejects.toThrow(BadFrameError);
    await expect(a.sendFrame(TextFrame.Ack, 'title', new Uint8Array())).rejects.toThrow(BadFrameError);
  });
});

describe('saving', () => {
  test('saves 2 s after a pause', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    expect(h.session.dirty).toBe(true);
    await h.clock.advance(SAVE_PAUSE_MS - 1);
    expect(h.saves).toEqual([]);
    await h.clock.advance(1);
    expect(h.saves.map((s) => s.patch)).toEqual([{ description: 'xText' }]);
    expect(h.session.dirty).toBe(false);
  });

  test('typing every second saves at 10 s after the first unsaved edit', async () => {
    const a = new Client(h.session, 'a', ann);
    for (let i = 0; i < 10; i++) {
      await a.type('description', 0, 'x');
      expect(h.saves).toEqual([]);
      await h.clock.advance(i === 9 ? 0 : 1000);
    }
    await h.clock.advance(SAVE_MAX_MS - 9000);
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]?.patch).toEqual({ description: `${'x'.repeat(10)}Text` });
  });

  test('leaving and closing save at once', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    await h.session.leave('a');
    expect(h.saves.map((s) => s.patch)).toEqual([{ description: 'xText' }]);
    await b.type('title', 0, 'y');
    await h.session.flush();
    expect(h.saves.map((s) => s.patch)).toEqual([{ description: 'xText' }, { title: 'yTitle' }]);
    expect(h.session.dirty).toBe(false);
  });

  test('saves only changed fields, and both together in one patch', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('title', 0, 'y');
    await a.type('description', 0, 'x');
    await h.session.flush();
    expect(h.saves.map((s) => s.patch)).toEqual([{ title: 'yTitle', description: 'xText' }]);
  });

  test('text back to what was saved is not saved', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('title', 0, 'y');
    await a.edit('title', (t) => t.delete(0, 1));
    await h.clock.advance(SAVE_MAX_MS);
    expect(h.saves).toEqual([]);
    expect(h.session.dirty).toBe(false);
  });

  test('actor is the last typist, others in coEditors; a sole typist has none', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    await h.session.flush();
    expect(h.saves[0]).toMatchObject({ actor: ann, coEditors: [] });
    await a.type('description', 0, 'y');
    await b.type('title', 0, 'z');
    await h.session.flush();
    expect(h.saves[1]).toMatchObject({ actor: bo, coEditors: [ann] });
    await b.type('description', 0, 'q');
    await a.type('description', 0, 'r');
    await b.type('description', 0, 's');
    await h.session.flush();
    expect(h.saves[2]).toMatchObject({ actor: bo, coEditors: [ann] });
  });

  test('two tabs of one person: one actor, no coEditors', async () => {
    const tab1 = new Client(h.session, 'a', ann);
    const tab2 = new Client(h.session, 'b', ann);
    await tab1.type('description', 0, 'x');
    await tab2.type('description', 0, 'y');
    await h.session.flush();
    expect(h.saves[0]).toMatchObject({ actor: ann, coEditors: [] });
  });

  test('a blank title is not saved, and text.error says why; a valid title clears the way', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('title', '   ');
    await a.type('description', 0, 'x');
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.saves.map((s) => s.patch)).toEqual([{ description: 'xText' }]);
    expect(a.errors('title')).toEqual(['A card needs a title']);
    await a.set('title', 'New');
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.saves[1]?.patch).toEqual({ title: 'New' });
  });

  test('a blank title does not hold the session open past its grace', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('title', '');
    await h.session.leave('a');
    await h.clock.advance(SESSION_GRACE_MS);
    expect(h.onEnd).toHaveBeenCalledOnce();
    expect(h.saves).toEqual([]);
  });

  test('a newline in a title becomes a space in the document and at save', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.set('title', 'one\ntwo\r\nthree');
    expect(a.text('title')).toBe('one two three');
    expect(b.text('title')).toBe('one two three');
    await h.session.flush();
    expect(h.saves[0]?.patch).toEqual({ title: 'one two three' });
  });

  test('a newline in a description stays', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('description', 'one\ntwo');
    await h.session.flush();
    expect(h.saves[0]?.patch).toEqual({ description: 'one\ntwo' });
  });

  test('over the limit is not saved and reported; under it again saves', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('title', 'x'.repeat(MAX_TITLE + 1));
    await a.set('description', 'y'.repeat(MAX_DESCRIPTION + 1));
    await h.session.flush();
    expect(h.saves).toEqual([]);
    expect(a.errors('title')).toEqual(['A title can be at most 500 characters']);
    expect(a.errors('description')).toEqual(['A description can be at most 100,000 characters']);
    await a.set('title', 'x'.repeat(MAX_TITLE));
    await a.set('description', 'y'.repeat(MAX_DESCRIPTION));
    await h.session.flush();
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]?.patch.title).toHaveLength(MAX_TITLE);
    expect(h.saves[0]?.patch.description).toHaveLength(MAX_DESCRIPTION);
  });

  test('the limit counts characters, not UTF-16 units', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('title', '😀'.repeat(MAX_TITLE));
    await h.session.flush();
    expect(h.saves).toHaveLength(1);
    expect(a.errors('title')).toEqual([]);
  });

  test('someone joining a field in error is told at once', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.set('title', '');
    await h.session.flush();
    const b = new Client(h.session, 'b', bo);
    expect(b.errors('title')).toEqual(['A card needs a title']);
  });

  test('a failed save retries with backoff up to 30 s and stays dirty', async () => {
    const failing = vi.fn<SaveFn>(async () => {
      throw new Error('storage down');
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const clock = fakeClock();
    const session = new TextSession({
      boardId: BOARD,
      cardId: CARD,
      card: { title: 'T', description: '' },
      save: failing,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const a = new Client(session, 'a', ann);
    await a.type('description', 0, 'x');
    await clock.advance(SAVE_PAUSE_MS);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(session.dirty).toBe(true);
    expect(a.errors('description')).toHaveLength(1); // once per failing streak, however many retries
    await clock.advance(999);
    expect(failing).toHaveBeenCalledTimes(1);
    await clock.advance(1);
    expect(failing).toHaveBeenCalledTimes(2);
    await clock.advance(2000);
    expect(failing).toHaveBeenCalledTimes(3);
    await clock.advance(4000 + 8000 + 16_000);
    expect(failing).toHaveBeenCalledTimes(6);
    await clock.advance(29_999); // capped at 30 s, not 32 s
    expect(failing).toHaveBeenCalledTimes(6);
    await clock.advance(1);
    expect(failing).toHaveBeenCalledTimes(7);
    expect(a.errors('description')).toHaveLength(1);

    failing.mockImplementation(async () => {});
    await clock.advance(30_000);
    expect(session.dirty).toBe(false);
    expect(failing.mock.lastCall?.[0]).toEqual({ description: 'x' });
    expect(failing.mock.lastCall?.[1]).toEqual(ann);
    await clock.advance(120_000);
    expect(failing).toHaveBeenCalledTimes(8);
    session.dispose();
    quiet.mockRestore();
  });

  test('typing during a backoff does not save sooner than the backoff', async () => {
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush(); // fails: the next try is 1 s away
    expect(h.save).toHaveBeenCalledTimes(1);
    await a.type('description', 0, 'y');
    await h.clock.advance(999);
    expect(h.save).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });

  test('someone joining during a failing streak sees "not saved yet", until a save works', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush();
    const late = new Client(h.session, 'late', bo);
    expect(late.errors('description')).toEqual(['Not saved yet: retrying']);
    await h.session.flush();
    expect(h.session.dirty).toBe(false);
    const later = new Client(h.session, 'later', bo);
    expect(later.errors('description')).toEqual([]);
    quiet.mockRestore();
  });

  test('a failed save keeps who typed for the retry', async () => {
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    await b.type('description', 0, 'y');
    await h.session.flush();
    await h.clock.advance(1000);
    expect(h.saves[0]).toMatchObject({ actor: bo, coEditors: [ann] });
    quiet.mockRestore();
  });

  test('saves run one at a time', async () => {
    let release: () => void = () => {};
    h.save.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    const first = h.session.flush();
    await settle();
    await a.type('description', 0, 'y');
    const second = h.session.flush();
    await settle();
    expect(h.save).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save.mock.calls[1]?.[0]).toEqual({ description: 'yxText' });
    expect(h.session.dirty).toBe(false);
  });
});

describe('roles', () => {
  test('a viewer update is refused and not merged; a demotion applies to the next one', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    expect(b.text('description')).toBe('xText');
    a.writable = false;
    await a.type('description', 0, 'y');
    expect(b.text('description')).toBe('xText');
    expect(a.acks.description).toEqual([1]);
    expect(a.errors('description')).toEqual(['You can view this board but not edit it']);
    await h.session.flush();
    expect(h.saves[0]?.patch).toEqual({ description: 'xText' });
    a.writable = true;
    await a.sendFrame(TextFrame.Update, 'description', Y.encodeStateAsUpdate(a.docs.description));
    await settle(); // the frame sent a vector, and the client answered it
    expect(a.acks.description).toEqual([1, 4]); // the counter counts the refused frame too
    expect(b.text('description')).toBe('yxText');
  });

  test('a refused save puts the field back and says why', async () => {
    const a = new Client(h.session, 'a', ann, 'Ann');
    const b = new Client(h.session, 'b', bo, 'Bo');
    await a.type('description', 4, ' more');
    await b.type('title', 5, '!');
    h.save.mockImplementationOnce(async () => {
      throw new CommandError('forbidden', ROLE_DENIED);
    });
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0]?.[0]).toEqual({ title: 'Title!', description: 'Text more' });
    // Nothing partial remains: every field of the refused save is back at the last save, for everyone in the card.
    expect(h.session.dirty).toBe(false);
    for (const c of [a, b]) {
      expect(c.text('description')).toBe('Text');
      expect(c.text('title')).toBe('Title');
      expect(c.errors('description')).toEqual(['Not saved: Bo can no longer edit this board']);
      expect(c.errors('title')).toEqual(['Not saved: Bo can no longer edit this board']);
    }
    // Not retried, under that name or any other.
    await h.clock.advance(120_000);
    expect(h.save).toHaveBeenCalledTimes(1);
    // The next allowed edit saves normally.
    await a.type('description', 0, 'A ');
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.saves).toEqual([{ patch: { description: 'A Text' }, actor: ann, coEditors: [] }]);
    expect(b.text('description')).toBe('A Text');
  });

  test('a viewer answering a sync with nothing to add is not told off', async () => {
    const v = new Client(h.session, 'v', bo);
    v.writable = false;
    await v.sendFrame(
      TextFrame.SyncUpdate,
      'title',
      Y.encodeStateAsUpdate(v.docs.title, Y.encodeStateVector(v.docs.title)),
    );
    expect(v.errors('title')).toEqual([]);
    expect(v.acks.title).toEqual([1]);
  });

  test('a viewer receives live typing', async () => {
    const a = new Client(h.session, 'a', ann);
    const viewer = new Client(h.session, 'v', bo);
    viewer.writable = false;
    await a.type('title', 0, 'x');
    expect(viewer.text('title')).toBe('xTitle');
  });

  test('demoted, typing, promoted, typing: nothing is lost, and the ack is accurate', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'A');
    expect(a.acks.description).toEqual([1]);
    a.writable = false;
    await a.type('description', 1, 'B'); // refused: the server never has this
    a.writable = true;
    await a.type('description', 2, 'C'); // can't merge yet: it follows what was refused
    await settle(); // the client answers the server's vector
    expect(b.text('description')).toBe('ABCText');
    expect(a.acks.description).toEqual([1, 4]); // never 3, which couldn't merge when it came
    await h.session.flush();
    expect(h.saves.at(-1)?.patch).toEqual({ description: 'ABCText' });
    expect(h.saves.at(-1)?.actor).toEqual(ann);
  });

  test('an answer refused by a second demotion does not leave the client stuck', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    a.answerVectors = false;
    await a.type('description', 0, 'A');
    a.writable = false;
    await a.type('description', 1, 'B');
    a.writable = true;
    await a.type('description', 2, 'C');
    expect(a.vectors).toHaveLength(1);
    a.writable = false;
    await a.answer('description'); // refused
    a.writable = true;
    await a.type('description', 3, 'D');
    expect(a.vectors).toHaveLength(2);
    await a.type('description', 4, 'E');
    await a.type('description', 5, 'F');
    expect(a.vectors).toHaveLength(2);
    expect(a.acks.description).toEqual([1]);
    await a.answer('description');
    expect(a.text('description')).toBe('ABCDEFText');
    expect(b.text('description')).toBe('ABCDEFText');
    expect(a.acks.description).toEqual([1, 8]);
    await a.type('description', 0, 'G');
    expect(a.acks.description).toEqual([1, 8, 9]);
  });

  test('a delete-only frame is not acknowledged while earlier text is held', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    a.answerVectors = false;
    a.writable = false;
    await a.type('description', 0, 'B');
    a.writable = true;
    await a.type('description', 1, 'C');
    await a.edit('description', (t) => t.delete(4, 1)); // the x
    expect(a.acks.description).toEqual([]);
    await a.answer('description');
    expect(a.text('description')).toBe('BCTet');
    expect(b.text('description')).toBe('BCTet');
    expect(a.acks.description).toEqual([4]);
  });

  test('a refused delete comes back through the vector, once promoted', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    a.writable = false;
    await a.edit('description', (t) => t.delete(0, 2));
    a.writable = true;
    await a.type('description', 0, 'Z');
    await settle();
    expect(a.text('description')).toBe('Zxt');
    expect(b.text('description')).toBe('Zxt');
    expect(a.acks.description).toEqual([3]);
    await h.session.flush();
    expect(h.saves.at(-1)?.patch).toEqual({ description: 'Zxt' });
  });

  test('typing while waiting for the answer is acknowledged only by the answer', async () => {
    const a = new Client(h.session, 'a', ann);
    a.answerVectors = false;
    a.writable = false;
    await a.type('description', 0, 'B');
    a.writable = true;
    await a.type('description', 1, 'C');
    await a.type('description', 2, 'D');
    expect(a.acks.description).toEqual([]);
    await a.answer('description');
    expect(a.acks.description).toEqual([4]);
  });

  test('a held frame at leaving stays unmerged, and is not acknowledged', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    a.answerVectors = false;
    a.writable = false;
    await a.type('description', 0, 'B');
    a.writable = true;
    await a.type('description', 1, 'C');
    await h.session.leave('a');
    expect(a.acks.description).toEqual([]);
    expect(b.text('description')).toBe('Text');
  });

  test('a viewer answering a vector after someone deleted is not told off', async () => {
    const a = new Client(h.session, 'a', ann);
    const v = new Client(h.session, 'v', bo);
    v.writable = false;
    await a.edit('description', (t) => t.delete(0, 1));
    expect(v.text('description')).toBe('ext');
    await v.answer('description'); // carries the whole delete set
    expect(v.errors('description')).toEqual([]);
    expect(v.acks.description).toEqual([1]);
  });

  test('a viewer who joined after the delete answers without complaint too', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.edit('description', (t) => t.delete(0, 1));
    const v = new Client(h.session, 'v', bo);
    v.writable = false;
    await v.answer('description');
    expect(v.errors('description')).toEqual([]);
  });

  test('a real delete or insert from a viewer is still refused', async () => {
    const a = new Client(h.session, 'a', ann);
    const v = new Client(h.session, 'v', bo);
    v.writable = false;
    await v.edit('description', (t) => t.delete(0, 1));
    expect(v.errors('description')).toHaveLength(1);
    expect(a.text('description')).toBe('Text');
    const fresh = new Client(h.session, 'w', bo);
    fresh.writable = false;
    await fresh.type('title', 0, 'x');
    expect(fresh.errors('title')).toHaveLength(1);
    expect(a.text('title')).toBe('Title');
  });

  test('a gap held for one person does not hold back acks for another', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    a.writable = false;
    await a.type('description', 0, 'x');
    a.writable = true;
    // A frame that stays behind the gap, with the client not answering yet.
    const doc = a.docs.description;
    const vector = Y.encodeStateVector(doc);
    doc.getText('text').insert(0, 'y');
    const held = a.sendFrame(TextFrame.Update, 'description', Y.encodeStateAsUpdate(doc, vector));
    await b.type('description', 0, 'z');
    expect(b.acks.description).toEqual([1]);
    await held;
    await settle();
    expect(b.text('description')).toContain('x');
    expect(b.text('description')).toContain('y');
    expect(b.text('description')).toContain('z');
  });

  test('an update that fails partway still credits what merged, and cleans a title', async () => {
    const a = new Client(h.session, 'a', ann);
    const doc = a.docs.title;
    const vector = Y.encodeStateVector(doc);
    doc.getText('text').insert(0, 'x\ny ');
    const update = Y.encodeStateAsUpdate(doc, vector);
    // The inserts read first; the broken delete set behind them throws.
    const broken = update.slice();
    broken[broken.length - 1] = 5;
    const b = new Client(h.session, 'b', bo);
    await expect(a.sendFrame(TextFrame.Update, 'title', broken)).rejects.toThrow(BadFrameError);
    expect(a.acks.title).toEqual([]);
    expect(b.text('title')).toBe('x y Title');
    await h.session.flush();
    expect(h.saves[0]).toMatchObject({ patch: { title: 'x y Title' }, actor: ann });
  });

  test('a write check that fails rejects, without merging', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    h.session.join('e', { actor: ann, name: 'E', canWrite: () => Promise.reject(new Error('storage down')) }, () => {});
    const doc = new Y.Doc();
    doc.getText('text').insert(0, 'nope');
    await expect(
      h.session.receive('e', {
        kind: TextFrame.Update,
        field: 'title',
        boardId: BOARD,
        cardId: CARD,
        payload: Y.encodeStateAsUpdate(doc),
      }),
    ).rejects.toThrow('storage down');
    expect(b.text('title')).toBe(a.text('title'));
    expect(b.text('title')).toBe('Title');
  });

  test('a frame from someone not in the session is ignored', async () => {
    const a = new Client(h.session, 'a', ann);
    const doc = new Y.Doc();
    doc.getText('text').insert(0, 'nope');
    await h.session.receive('ghost', {
      kind: TextFrame.Update,
      field: 'title',
      boardId: BOARD,
      cardId: CARD,
      payload: Y.encodeStateAsUpdate(doc),
    });
    expect(a.text('title')).toBe('Title');
  });
});

describe('outside edits', () => {
  test('an outside edit merges into the document and shows to clients', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 4, ' mine');
    h.session.outsideEdit('description', 'Agent: Text');
    expect(a.text('description')).toBe('Agent: Text mine');
    await h.session.flush();
    expect(h.saves[0]?.patch).toEqual({ description: 'Agent: Text mine' });
  });

  test('with nothing of ours it just shows, and needs no save', async () => {
    const a = new Client(h.session, 'a', ann);
    h.session.outsideEdit('description', 'Agent text');
    expect(a.text('description')).toBe('Agent text');
    expect(h.session.dirty).toBe(false);
    await h.clock.advance(SAVE_MAX_MS);
    expect(h.saves).toEqual([]);
  });

  test('an outside title with a newline is shown with a space, and needs no save', async () => {
    const a = new Client(h.session, 'a', ann);
    h.session.outsideEdit('title', 'one\ntwo');
    expect(a.text('title')).toBe('one two');
    expect(h.session.dirty).toBe(false);
  });

  test('its own save is not treated as an outside edit', async () => {
    h.save.mockImplementation(async (patch) => {
      // As the store does: subscribers hear of a save before the save's promise resolves.
      if (patch.description !== undefined) h.session.outsideEdit('description', patch.description);
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush();
    expect(a.text('description')).toBe('xText');
    expect(h.session.dirty).toBe(false);
    await h.clock.advance(SAVE_MAX_MS);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test('a queued save overtaking an outside write converges in one more save', async () => {
    let commit: () => void = () => {};
    h.save.mockImplementationOnce(
      (patch) =>
        new Promise<void>((resolve) => {
          commit = () => {
            h.session.outsideEdit('description', patch.description as string);
            resolve();
          };
        }),
    );
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 4, ' mine');
    const saving = h.session.flush();
    await settle();
    // The outside write lands in the store first; the queued save then overwrites it.
    h.session.outsideEdit('description', 'Agent: Text');
    expect(a.text('description')).toBe('Agent: Text mine');
    commit();
    await saving;
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save.mock.calls[1]?.[0]).toEqual({ description: 'Agent: Text mine' });
    expect(h.session.dirty).toBe(false);
  });

  test('an outside write right after its own save uses that save as the base', async () => {
    let finish: () => void = () => {};
    h.save.mockImplementationOnce((patch) => {
      h.session.outsideEdit('description', patch.description as string); // committed, not yet resolved
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    const saving = h.session.flush();
    await settle();
    h.session.outsideEdit('description', 'xText!');
    finish();
    await saving;
    expect(a.text('description')).toBe('xText!');
    expect(h.session.dirty).toBe(false);
    await h.clock.advance(SAVE_MAX_MS);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test('a merged save with nobody typing since is credited to the last typist', async () => {
    let commit: () => void = () => {};
    h.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          commit = resolve;
        }),
    );
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 4, ' mine');
    const saving = h.session.flush();
    await settle();
    h.session.outsideEdit('description', 'Agent: Text');
    commit();
    await saving;
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.save.mock.calls[1]?.[1]).toEqual(ann);
    expect(h.save.mock.calls[1]?.[2]).toEqual([]);
  });
});

describe('awareness', () => {
  const cursor = { anchor: { type: null, tname: 'text', item: null, assoc: 0 }, head: { assoc: 0 } };

  test('is relayed to others, and a leaving client is removed for them', async () => {
    const a = new Client(h.session, 'a', ann, 'Ann');
    const b = new Client(h.session, 'b', bo);
    const id = a.awareness.description.clientID;
    await a.caret('description', { user: { name: 'Ann', color: '#123456' }, cursor });
    expect(b.awareness.description.getStates().get(id)).toEqual({
      user: { name: 'Ann', color: '#123456' },
      cursor,
    });
    expect(b.awareness.title.getStates().has(id)).toBe(false);

    // Someone joining later hears who is already here.
    const c = new Client(h.session, 'c', bo);
    expect(c.awareness.description.getStates().has(id)).toBe(true);

    await h.session.leave('a');
    expect(b.awareness.description.getStates().has(id)).toBe(false);
    expect(c.awareness.description.getStates().has(id)).toBe(false);
  });

  test('the server decides the name, whatever the client claims', async () => {
    const v = new Client(h.session, 'v', bo, 'Vic');
    v.writable = false;
    const a = new Client(h.session, 'a', ann);
    await v.caret('title', { user: { name: 'The Boss', color: '#ff0000', colorLight: '#ff000033' }, cursor: null });
    expect(a.awareness.title.getStates().get(v.awareness.title.clientID)).toEqual({
      user: { name: 'Vic', color: '#ff0000', colorLight: '#ff000033' },
      cursor: null,
    });
  });

  test('no user at all still gets the name; unknown keys and a colour with CSS in it are dropped', async () => {
    const v = new Client(h.session, 'v', bo, 'Vic');
    const a = new Client(h.session, 'a', ann);
    await v.caret('title', { evil: 'x'.repeat(100), user: { color: 'red;background:url(x)' } });
    expect(a.awareness.title.getStates().get(v.awareness.title.clientID)).toEqual({
      user: { name: 'Vic' },
      cursor: null,
    });
  });

  test('a client id belongs to the first connection claiming it', async () => {
    const owner = new Client(h.session, 'a', ann, 'Ann');
    const thief = new Client(h.session, 'b', bo, 'Bo');
    const watcher = new Client(h.session, 'c', bo, 'Cy');
    const id = owner.awareness.title.clientID;
    await owner.caret('title', { user: { name: 'Ann', color: '#111111' }, cursor: null });

    const fake = new Awareness(new Y.Doc());
    fake.clientID = id;
    fake.setLocalState({ user: { name: 'Ann', color: '#ffffff' }, cursor: null });
    fake.meta.set(id, { clock: 99, lastUpdated: 0 });
    await thief.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(fake, [id]));
    expect(watcher.awareness.title.getStates().get(id)).toMatchObject({ user: { color: '#111111' } });

    // A removal of someone else's id, or of an id nobody claimed, is refused too.
    fake.setLocalState(null);
    fake.meta.set(id, { clock: 100, lastUpdated: 0 });
    await thief.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(fake, [id]));
    expect(watcher.awareness.title.getStates().has(id)).toBe(true);
    fake.destroy();

    // The owner may remove its own, and the id stays its own until it leaves.
    await h.session.leave('a');
    expect(watcher.awareness.title.getStates().has(id)).toBe(false);
    const fresh = new Awareness(new Y.Doc());
    fresh.clientID = id;
    fresh.setLocalState({ user: { color: '#222222' }, cursor: null });
    fresh.meta.set(id, { clock: 200, lastUpdated: 0 });
    await thief.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(fresh, [id]));
    expect(watcher.awareness.title.getStates().get(id)).toMatchObject({ user: { name: 'Bo', color: '#222222' } });
    fresh.destroy();
  });

  test('a client removes its own caret', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    const id = a.awareness.title.clientID;
    await a.caret('title', { user: { color: '#111111' }, cursor: null });
    a.awareness.title.setLocalState(null);
    await a.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(a.awareness.title, [id]));
    expect(b.awareness.title.getStates().has(id)).toBe(false);
  });

  test('a state over 4 KiB is refused', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    const id = a.awareness.title.clientID;
    await a.caret('title', { user: { color: '#111111' }, cursor: { pad: 'x'.repeat(4097) } });
    expect(b.awareness.title.getStates().has(id)).toBe(false);
  });

  test('one connection can only claim a few client ids', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    for (let id = 1; id <= 20; id++) {
      const fake = new Awareness(new Y.Doc());
      fake.clientID = id;
      fake.setLocalState({ cursor: null });
      fake.meta.set(id, { clock: 1, lastUpdated: 0 }); // a brand new client's clock would not count as news
      await a.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(fake, [id]));
      fake.destroy();
    }
    expect(b.awareness.title.getStates().size).toBe(8 + 1); // and b's own
  });

  test('claiming and removing does not free the cap: ids stay owned until leaving', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    const sendCaret = async (id: number, clock: number, state: Record<string, unknown> | null) => {
      const fake = new Awareness(new Y.Doc());
      fake.clientID = id;
      fake.setLocalState(state);
      fake.meta.set(id, { clock, lastUpdated: 0 });
      await a.sendFrame(TextFrame.Awareness, 'title', encodeAwarenessUpdate(fake, [id]));
      fake.destroy();
    };
    for (let id = 1; id <= 8; id++) {
      await sendCaret(id, 1, { cursor: null });
      await sendCaret(id, 2, null);
    }
    await sendCaret(9, 1, { cursor: null });
    expect(b.awareness.title.getStates().has(9)).toBe(false);
    await sendCaret(1, 3, { cursor: null }); // one it owns may come back
    expect(b.awareness.title.getStates().has(1)).toBe(true);

    await h.session.leave('a');
    const again = new Client(h.session, 'a2', ann);
    await again.caret('title', { cursor: null });
    expect(b.awareness.title.getStates().has(again.awareness.title.clientID)).toBe(true);
  });

  test('a viewer may share a caret', async () => {
    const a = new Client(h.session, 'a', ann);
    const v = new Client(h.session, 'v', bo, 'V');
    v.writable = false;
    const id = v.awareness.title.clientID;
    await v.caret('title', { user: { color: '#333333' }, cursor: null });
    expect(a.awareness.title.getStates().get(id)).toMatchObject({ user: { name: 'V' } });
  });
});

describe('ending', () => {
  test('an empty session saves, lives SESSION_GRACE_MS, then ends; rejoining inside it keeps the epoch', async () => {
    const a = new Client(h.session, 'a', ann);
    const epochs = h.session.epochs;
    await a.type('description', 0, 'x');
    await h.session.leave('a');
    expect(h.saves).toHaveLength(1);

    await h.clock.advance(SESSION_GRACE_MS - 1);
    expect(h.onEnd).not.toHaveBeenCalled();
    const back = new Client(h.session, 'a2', ann);
    expect(back.json[0]).toMatchObject({ epochs });
    expect(back.text('description')).toBe('xText');
    await h.clock.advance(SESSION_GRACE_MS * 2);
    expect(h.onEnd).not.toHaveBeenCalled();

    await h.session.leave('a2');
    await h.clock.advance(SESSION_GRACE_MS - 1);
    expect(h.onEnd).not.toHaveBeenCalled();
    await h.clock.advance(1);
    expect(h.onEnd).toHaveBeenCalledOnce();
    expect(h.session.ended).toBe(true);
    expect(h.clock.pending()).toBe(0);
  });

  test('a session that cannot save outlives its grace until it can', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementation(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.leave('a');
    await h.clock.advance(SESSION_GRACE_MS * 3);
    expect(h.onEnd).not.toHaveBeenCalled();
    expect(h.session.dirty).toBe(true);

    h.save.mockImplementation(async () => {});
    await h.clock.advance(SESSION_GRACE_MS * 2);
    expect(h.session.dirty).toBe(false);
    expect(h.onEnd).toHaveBeenCalledOnce();
    expect(h.clock.pending()).toBe(0);
    quiet.mockRestore();
  });

  test('shutdown tries three times, 200 ms apart, then says which card is left', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementation(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    let done = false;
    void h.session.finish().then(() => {
      done = true;
    });
    await settle();
    expect(h.save).toHaveBeenCalledTimes(1);
    await h.clock.advance(199);
    expect(h.save).toHaveBeenCalledTimes(1);
    await h.clock.advance(1);
    expect(h.save).toHaveBeenCalledTimes(2);
    await h.clock.advance(200);
    expect(h.save).toHaveBeenCalledTimes(3);
    await settle();
    expect(done).toBe(true);
    expect(h.session.ended).toBe(true);
    expect(
      quiet.mock.calls.some((c) => String(c[0]).includes(`card "${CARD}"`) && String(c[0]).includes('shutdown')),
    ).toBe(true);
    await h.clock.advance(120_000);
    expect(h.save).toHaveBeenCalledTimes(3);
    quiet.mockRestore();
  });

  test('shutdown during a failing streak tries again at once, and a success is enough', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush(); // the streak: its retry is 1 s away
    quiet.mockClear();
    await h.session.finish();
    expect(h.saves.map((s) => s.patch)).toEqual([{ description: 'xText' }]);
    expect(h.session.ended).toBe(true);
    expect(quiet).not.toHaveBeenCalled();
    quiet.mockRestore();
  });

  test('deleting tells everyone in it who did, and no save follows', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    h.session.closeDeleted('Bo');
    expect(a.json.at(-1)).toEqual({ t: 'text.closed', b: BOARD, cardId: CARD, reason: 'deleted', by: 'Bo' });
    expect(h.onEnd).toHaveBeenCalledOnce();
    await h.clock.advance(SAVE_MAX_MS);
    expect(h.saves).toEqual([]);
    expect(h.clock.pending()).toBe(0);
  });

  test('after it ends nothing is attempted, even a retry that was waiting', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    h.session.dispose();
    await h.clock.advance(120_000);
    await h.session.flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.clock.pending()).toBe(0);
    quiet.mockRestore();
  });

  test('a save finishing after the session ended starts no retry', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail: (e: Error) => void = () => {};
    h.save.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    const saving = h.session.flush();
    await settle();
    h.session.dispose();
    fail(new Error('card gone'));
    await saving;
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(120_000);
    expect(h.save).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});

describe('what clients are told was saved', () => {
  const savedOf = (c: Client, field: TextField) =>
    c.json.flatMap((m) => (m.t === 'text.saved' && m.field === field ? [m.text] : []));

  test('joining says what the session has saved, not what it holds', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'unsaved ');
    const b = new Client(h.session, 'b', bo);
    expect(b.json[0]).toEqual({
      t: 'text.joined',
      b: BOARD,
      cardId: CARD,
      epochs: h.session.epochs,
      saved: { title: 'Title', description: 'Text' },
    });
  });

  test('a committed save is told to everyone in the session, after the updates that made it', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    await a.type('description', 0, 'x');
    expect(savedOf(b, 'description')).toEqual([]);
    expect(b.text('description')).toBe('xText');
    await h.session.flush();
    expect(savedOf(a, 'description')).toEqual(['xText']);
    expect(savedOf(b, 'description')).toEqual(['xText']);
    expect(savedOf(a, 'title')).toEqual([]);
  });

  test('a save that failed is not told', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementationOnce(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'x');
    await h.session.flush();
    expect(savedOf(a, 'description')).toEqual([]);
    quiet.mockRestore();
  });

  test('a write from outside is told too, after its merge has gone out', async () => {
    const a = new Client(h.session, 'a', ann);
    h.session.outsideEdit('description', 'Text from outside');
    expect(a.text('description')).toBe('Text from outside');
    expect(savedOf(a, 'description')).toEqual(['Text from outside']);
  });
});

describe('an offer after a crash', () => {
  test('merges in and is saved, on record as whoever offered it', async () => {
    const a = new Client(h.session, 'a', ann);
    const b = new Client(h.session, 'b', bo);
    expect(h.session.recover('description', 'Text XY', 'a')).toBe(true);
    expect(h.session.dirty).toBe(true);
    expect(a.text('description')).toBe('Text XY');
    expect(b.text('description')).toBe('Text XY');
    await h.clock.advance(SAVE_PAUSE_MS);
    expect(h.saves).toEqual([{ patch: { description: 'Text XY' }, actor: ann, coEditors: [] }]);
  });

  test('every offer is heard, from the seed: what they share is kept once, and a longer one keeps the longer', () => {
    const a = new Client(h.session, 'a', ann);
    expect(h.session.recover('description', 'Text one', 'a')).toBe(true);
    expect(h.session.recover('description', 'Text one', 'a')).toBe(true);
    expect(a.text('description')).toBe('Text one');
    expect(h.session.recover('description', 'Text one two', 'a')).toBe(true);
    expect(a.text('description')).toBe('Text one two');
    expect(h.session.recover('description', 'Text one', 'a')).toBe(true);
    expect(a.text('description')).toBe('Text one two');
  });

  test('different words offered at one spot are both kept', () => {
    const a = new Client(h.session, 'a', ann);
    h.session.recover('description', 'Text one', 'a');
    h.session.recover('description', 'Text two', 'a');
    expect(a.text('description')).toBe('Text two one');
  });

  test('each field goes on its own', () => {
    const a = new Client(h.session, 'a', ann);
    expect(h.session.recover('title', 'Title XY')).toBe(true);
    expect(h.session.recover('description', 'Text XY')).toBe(true);
    expect(a.text('title')).toBe('Title XY');
    expect(a.text('description')).toBe('Text XY');
  });

  test('what others typed in the new session meanwhile stays', async () => {
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 0, 'New ');
    expect(h.session.recover('description', 'Text more', 'a')).toBe(true);
    expect(a.text('description')).toBe('New Text more');
  });

  test('a title stays on one line', () => {
    const a = new Client(h.session, 'a', ann);
    expect(h.session.recover('title', 'Title two\nthree', 'a')).toBe(true);
    expect(a.text('title')).toBe('Title two three');
  });

  test('one that could not be saved is refused, by itself or merged with what is there', async () => {
    const a = new Client(h.session, 'a', ann);
    expect(h.session.recover('title', '   ', 'a')).toBe(false);
    expect(h.session.recover('title', 'x'.repeat(MAX_TITLE + 1), 'a')).toBe(false);
    expect(h.session.recover('description', 'y'.repeat(MAX_DESCRIPTION + 1), 'a')).toBe(false);
    expect(a.text('title')).toBe('Title');
    expect(a.text('description')).toBe('Text');
    await a.type('description', 4, ` ${'z'.repeat(MAX_DESCRIPTION - 10)}`);
    expect(h.session.recover('description', `Text ${'y '.repeat(100)}`, 'a')).toBe(false);
    expect(a.text('description').includes('y')).toBe(false);
  });

  test('a connection not in the session offers nothing, and neither does an ended session', () => {
    const a = new Client(h.session, 'a', ann);
    expect(h.session.recover('description', 'Text XY', 'stranger')).toBe(false);
    expect(a.text('description')).toBe('Text');
    h.session.dispose();
    expect(h.session.recover('description', 'Text XY', 'a')).toBe(false);
  });

  test('a clean shutdown whose saves all fail: logged by card, and the next session takes the offer', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.save.mockImplementation(async () => {
      throw new Error('storage down');
    });
    const a = new Client(h.session, 'a', ann);
    await a.type('description', 4, ' typed');
    const finished = h.session.finish();
    await settle();
    await h.clock.advance(200);
    await h.clock.advance(200);
    await finished;
    expect(h.save).toHaveBeenCalledTimes(3);
    expect(quiet).toHaveBeenCalledWith(`board "${BOARD}", card "${CARD}": shared text not saved at shutdown`);
    quiet.mockRestore();

    const next = harness();
    const again = new Client(next.session, 'a', ann);
    expect(next.session.recover('description', 'Text typed', 'a')).toBe(true);
    expect(again.text('description')).toBe('Text typed');
    await next.clock.advance(SAVE_PAUSE_MS);
    expect(next.saves.map((s) => s.patch)).toEqual([{ description: 'Text typed' }]);
  });
});
