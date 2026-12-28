import { afterEach, describe, expect, test, vi } from 'vitest';
import { encodeAck } from '../../shared/live';
import { board, type Person, person, settleAll } from './recoveryTesting';

// `TextDoc` has no input from SSE at all, so which of socket and stream comes back first can't change any of this.

const people: Person[] = [];
function someone(id: string, canWrite = true) {
  const p = person(id, canWrite);
  people.push(p);
  return p;
}
afterEach(() => {
  for (const p of people.splice(0)) p.doc.destroy();
});

async function inCard(place: ReturnType<typeof board>, ...them: Person[]) {
  for (const p of them) {
    p.enter(place.session);
    await p.settle();
  }
}

const count = (text: string, word: string) => text.split(/\s+/).filter((w) => w === word).length;

describe('a client back in a new session', () => {
  test('same epoch: offline edits merge by normal sync', async () => {
    const place = board('Hello');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    await place.session.leave('a');
    a.type(' offline');
    await inCard(place, a);
    expect(a.offered).toEqual([]);
    expect(place.session.dirty).toBe(true);
    await settleAll(place, [a]);
    expect(place.text).toBe('Hello offline');
  });

  test('R1: a deletion saved while I was away stays deleted, with me typing nothing', async () => {
    const place = board('keep this secret part');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    place.text = 'keep this';
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('keep this');
    expect(a.text()).toBe('keep this');
  });

  test('R1b: and with my own unsaved word, which stays too', async () => {
    const place = board('keep this secret');
    const a = someone('a');
    await inCard(place, a);
    a.type(' mine');
    await a.settle();
    a.drop();
    place.text = 'keep this';
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('keep this mine');
  });

  test('R2: a word saved while I was away stays, and so does all I had', async () => {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.type(' and then we talk about boats');
    await a.settle();
    a.drop();
    place.text = 'seed bob';
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    for (const word of ['bob', 'and', 'then', 'we', 'talk', 'about', 'boats']) expect(count(place.text, word)).toBe(1);
  });

  test('R3: my acknowledged word stays when someone saved words with the same letters', async () => {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.type(' mine');
    await a.settle();
    a.drop();
    place.start();
    const c = someone('c');
    await inCard(place, c);
    c.type(' my bin extra');
    await settleAll(place, [c]);
    await inCard(place, a);
    await settleAll(place, [a, c]);
    for (const word of ['mine', 'my', 'bin', 'extra']) expect(count(place.text, word)).toBe(1);
    expect(c.text()).toBe(place.text);
  });

  test('a word my frame got saved with, before I heard so, comes out once', async () => {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.type(' mine');
    await a.pump(); // merged, not yet heard back
    await place.session.flush();
    expect(place.text).toBe('seed mine');
    a.drop();
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('seed mine');
    expect(a.offered).toEqual([]);
  });

  test('unacknowledged typing arrives once, on the new text', async () => {
    const place = board('Hello');
    const a = someone('a');
    await inCard(place, a);
    a.type(' lost');
    a.drop();
    a.type(' more');
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('Hello lost more');
  });

  test('two people with the same unsaved text: it arrives once, with what each typed since', async () => {
    const place = board('seed');
    const a = someone('a');
    const b = someone('b');
    await inCard(place, a, b);
    a.type(' shared words here');
    await a.settle();
    await b.settle();
    a.type(' from anna');
    b.doc.text.insert(4, ' from bo');
    a.drop();
    b.drop();

    place.start();
    a.enter(place.session);
    b.enter(place.session);
    await settleAll(place, [a, b]);
    for (const word of ['shared', 'words', 'here', 'anna', 'bo']) expect(count(place.text, word)).toBe(1);
    expect(a.text()).toBe(place.text);
    expect(b.text()).toBe(place.text);
  });

  test('whoever is back first, the one who has more loses nothing', async () => {
    const place = board('S');
    const a = someone('a');
    const b = someone('b');
    await inCard(place, a, b);
    a.type(' one');
    await a.settle();
    await b.settle();
    a.drop();
    await place.session.leave('a');
    b.type(' two');
    await b.settle();
    b.drop();

    place.start();
    await inCard(place, a);
    expect(a.text()).toBe('S one');
    await inCard(place, b);
    await settleAll(place, [a, b]);
    expect(place.text).toBe('S one two');
  });

  test('an hour asleep while others edited: my typing joins theirs, nothing older returns', async () => {
    const place = board('old');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    a.type(' mine');
    place.text = 'old plus work';
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('old mine plus work');
  });

  test('a save heard in the old session moves the ancestor: a later deletion of it stays', async () => {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.type(' gone');
    await settleAll(place, [a]);
    expect(place.text).toBe('seed gone');
    a.drop();
    place.text = 'seed';
    place.start();
    await inCard(place, a);
    await settleAll(place, [a]);
    expect(place.text).toBe('seed');
  });

  test('joining a session late, what it has not saved is not part of the ancestor', async () => {
    const place = board('seed');
    const a = someone('a');
    const b = someone('b');
    await inCard(place, a);
    a.type(' unsaved');
    await a.settle();
    await inCard(place, b); // holds `unsaved`, not as saved
    a.drop();
    b.drop();
    place.start();
    await inCard(place, b);
    await settleAll(place, [b]);
    expect(place.text).toBe('seed unsaved');
  });
});

describe('while it waits for the answer', () => {
  async function asked() {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.type(' mine');
    await a.settle();
    a.drop();
    place.start();
    a.enter(place.session);
    a.recv();
    return { place, a };
  }

  test('typing goes on in the old document and comes along', async () => {
    const { place, a } = await asked();
    const onReplaced = vi.fn();
    a.doc.on('replaced', onReplaced);
    expect(a.offered).toHaveLength(1);
    const before = a.doc.text;
    a.type(' more');
    expect(a.doc.text).toBe(before);
    expect(a.connection.frames.filter((f) => f.field === 'description' && f.kind === 2)).toEqual([]);
    await a.settle();
    expect(onReplaced).toHaveBeenCalledTimes(1);
    await settleAll(place, [a]);
    expect(place.text).toBe('seed mine more');
  });

  test('a lost socket starts over, and the old document never syncs into the new session', async () => {
    const { place, a } = await asked();
    a.drop();
    await place.session.leave('a');
    await inCard(place, a); // the same new epoch again
    await settleAll(place, [a]);
    expect(place.text).toBe('seed mine');
  });
});

describe('an offer the server can not take', () => {
  test('too large for one message: my text still goes, in edits', async () => {
    const place = board('seed');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    a.type(` ${'word '.repeat(220_000)}`);
    place.start();
    await inCard(place, a);
    expect(a.offered).toEqual([]);
    expect(a.text().length).toBeGreaterThan(1_000_000);
  });

  test('a viewer brings nothing, and sends nothing', async () => {
    const place = board('seed');
    const writer = someone('w');
    const viewer = someone('v', false);
    await inCard(place, writer, viewer);
    writer.type(' words');
    await writer.settle();
    await viewer.settle();
    viewer.drop();
    writer.drop();
    place.start();
    viewer.enter(place.session);
    await viewer.settle();
    expect(viewer.text()).toBe('seed');
    expect(place.session.dirty).toBe(false);
    expect(viewer.connection.frames.filter((f) => f.field === 'description' && f.kind === 2)).toEqual([]);
  });

  test('refused for its length: it stays here, to be edited down', async () => {
    const place = board('T');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    a.type(` ${'z'.repeat(100_001)}`);
    place.start();
    await inCard(place, a);
    expect(a.text().length).toBeGreaterThan(100_000);
  });
});

test('the card deleted meanwhile: the document closes and nothing is written', async () => {
  const place = board('Hello');
  const a = someone('a');
  await inCard(place, a);
  a.drop();
  a.type(' offline');
  expect(await a.doc.pendingEdit()).not.toBeNull();

  a.connection.setState('open');
  a.connection.emit('message', { t: 'text.closed', b: 'b1', cardId: 'c1', reason: 'deleted', by: '' });
  expect(await a.doc.pendingEdit()).toBeNull();
  a.type(' more');
  expect(a.connection.frames).toEqual([]);
  a.connection.emit('message', {
    t: 'text.joined',
    b: 'b1',
    cardId: 'c1',
    epochs: { title: 't', description: 'e9' },
    saved: { title: 'T', description: 'New' },
  });
  expect(a.connection.messages).toEqual([]);
});

describe('closing while disconnected', () => {
  test('crash plus close: my acknowledged word is not read as deleted by the board', async () => {
    const place = board('S');
    const a = someone('a');
    await inCard(place, a);
    a.type(' X');
    await a.settle();
    a.drop();
    const edit = await a.doc.pendingEdit();
    expect(edit?.('S')).toBe('S X');
  });

  test('adds to what others saved, and overwrites none of it', async () => {
    const place = board('S');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    a.type(' Aoffline');
    expect((await a.doc.pendingEdit())?.('S Bwork')).toBe('S Aoffline Bwork');
  });

  test('nothing to add when I have only what the board has, or typed nothing', async () => {
    const place = board('S Bwork');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    const edit = await a.doc.pendingEdit();
    expect(edit?.('S Bwork')).toBe('S Bwork');
    expect(edit?.('S Bwork and more')).toBe('S Bwork and more');
  });

  test('a normal close: everything confirmed, nothing to send', async () => {
    const place = board('S');
    const a = someone('a');
    await inCard(place, a);
    a.type(' live');
    await a.settle();
    expect(await a.doc.pendingEdit()).toBeNull();
  });

  test('confirmed just after closing, even with the document destroyed: nothing to send', async () => {
    vi.useFakeTimers();
    try {
      const place = board('S');
      const a = person('a');
      await inCard(place, a);
      a.type(' live');
      const pending = a.doc.pendingEdit();
      a.doc.destroy();
      await a.settle();
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('frames unconfirmed 1.5 s after closing: my text goes, once, and later ones do not count', async () => {
    vi.useFakeTimers();
    try {
      const place = board('S');
      const a = someone('a');
      await inCard(place, a);
      a.type(' void');
      const onDone = vi.fn();
      const pending = a.doc.pendingEdit();
      void pending.then(onDone);
      await vi.advanceTimersByTimeAsync(1499);
      expect(onDone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending)?.('S')).toBe('S void');
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('an Ack that skips numbers confirms everything before it', async () => {
    const place = board('S');
    const a = someone('a');
    await inCard(place, a);
    a.type(' one');
    a.type(' two');
    const pending = a.doc.pendingEdit();
    const frame = { kind: 3 as const, field: 'description' as const, boardId: 'b1', cardId: 'c1' };
    a.connection.emit('frame', { ...frame, payload: encodeAck(99) });
    expect(await pending).toBeNull();
  });

  test('back online but not yet in the session, it still goes', async () => {
    const place = board('S');
    const a = someone('a');
    await inCard(place, a);
    a.drop();
    a.type(' offline');
    a.connection.setState('open');
    expect((await a.doc.pendingEdit())?.('S')).toBe('S offline');
  });

  test('nothing from a document already destroyed', async () => {
    const place = board('S');
    const a = person('a');
    await inCard(place, a);
    a.drop();
    a.type(' offline');
    a.doc.destroy();
    expect(await a.doc.pendingEdit()).toBeNull();
  });
});
