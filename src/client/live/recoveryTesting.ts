// For tests only: real TextDocs talking to a real TextSession, with a test deciding when each message moves, and a fuzz of
// everything that can go wrong around a restart. Ordinary words on purpose: `car` and `card` share letters, not a word.
import { TextSession } from '../../server/live/textSession';
import { type ClientMessage, decodeTextFrame, type ServerMessage, type TextFrameData } from '../../shared/live';
import type { LiveConnection, LiveState } from './connection';
import { TextDoc } from './textDoc';

type Listener = (value: never) => void;

function fakeConnection() {
  const listeners: Record<string, Set<Listener>> = { state: new Set(), message: new Set(), frame: new Set() };
  const emit = (event: string, value: unknown) => {
    for (const fn of listeners[event] as Set<Listener>) fn(value as never);
  };
  const self = {
    state: 'open' as LiveState,
    frames: [] as TextFrameData[],
    messages: [] as ClientMessage[],
    send(m: ClientMessage) {
      if (self.state !== 'open') return false;
      self.messages.push(m);
      return true;
    },
    sendFrame(b: Uint8Array) {
      if (self.state !== 'open') return false;
      const frame = decodeTextFrame(b.slice());
      if (frame) self.frames.push(frame);
      return true;
    },
    on(event: string, fn: Listener) {
      listeners[event]?.add(fn);
      return () => listeners[event]?.delete(fn);
    },
    setState(s: LiveState) {
      self.state = s;
      emit('state', s);
    },
    emit,
  };
  return self;
}

/** A person with the card open: what the server sends waits in `inbox` for `recv`, what they send waits for `pump`. */
export function person(id: string, canWrite = true) {
  const connection = fakeConnection();
  const doc = new TextDoc({
    connection: connection as unknown as LiveConnection,
    boardId: 'b1',
    cardId: 'c1',
    field: 'description',
    me: { name: id, color: '#123456' },
  });
  let session: TextSession | null = null;
  let generation = 0;
  const inbox: (Uint8Array | string)[] = [];
  const self = {
    id,
    doc,
    connection,
    /** Connects to a session. Nothing has arrived yet. */
    enter(next: TextSession) {
      session = next;
      const mine = ++generation;
      connection.setState('open');
      next.join(id, { actor: { kind: 'person', personId: id }, name: id, canWrite: async () => canWrite }, (raw) => {
        if (mine === generation) inbox.push(raw);
      });
    },
    /** The next `n` things the server sent arrive. */
    recv(n = Number.POSITIVE_INFINITY) {
      for (let left = n; left > 0 && inbox.length > 0; left--) {
        const raw = inbox.shift() as Uint8Array | string;
        if (typeof raw === 'string') connection.emit('message', JSON.parse(raw) as ServerMessage);
        else connection.emit('frame', decodeTextFrame(raw));
      }
    },
    /** The server takes the next `n` things sent, in order, and answers as the hub does. */
    async pump(n = Number.POSITIVE_INFINITY) {
      for (let left = n; left > 0; left--) {
        const frame = connection.frames.shift();
        const message = connection.messages.shift();
        if (!frame && !message) return;
        if (frame) await session?.receive(id, frame);
        if (message?.t !== 'text.recover') continue;
        const { b, cardId, field, text } = message;
        const answer: ServerMessage = canWrite
          ? { t: 'text.recovered', b, cardId, field, restored: !!session?.recover(field, text, id) }
          : { t: 'text.recovered', b, cardId, field, restored: false, denied: true };
        inbox.push(JSON.stringify(answer));
      }
    },
    /** Everything sent so far goes through, both ways. */
    async settle() {
      for (let i = 0; i < 8; i++) {
        self.recv();
        await self.pump();
      }
    },
    /** Types where it says, or at the end. */
    type(words: string, at = doc.text.length) {
      doc.text.insert(at, words);
    },
    /** Removes this much from where it says. */
    remove(at: number, length: number) {
      doc.text.delete(at, length);
    },
    text: () => doc.text.toString(),
    /** The socket is gone: what wasn't taken or received never will be. */
    drop() {
      generation++;
      inbox.length = 0;
      connection.frames.length = 0;
      connection.messages.length = 0;
      connection.setState('connecting');
    },
    /** What was offered in `text.recover`, so far. */
    get offered() {
      return connection.messages;
    },
  };
  return self;
}
export type Person = ReturnType<typeof person>;

/** The board's text and the one session at a time on it. Timers never fire: a test saves by `session.flush`. */
export function board(initial: string) {
  const self = {
    text: initial,
    saves: [] as string[],
    session: null as unknown as TextSession,
    /** A new session from what the board holds: after a restart, or when one expired. */
    start() {
      const session: TextSession = new TextSession({
        boardId: 'b1',
        cardId: 'c1',
        card: { title: 'Title', description: self.text },
        save: async (patch) => {
          await Promise.resolve();
          if (patch.description === undefined) return;
          self.text = patch.description;
          self.saves.push(self.text);
          session.outsideEdit('description', self.text);
        },
        setTimer: () => 0,
        clearTimer: () => {},
      });
      self.session = session;
      return session;
    },
  };
  self.start();
  return self;
}

/** Everyone settles and a save goes through, until nothing is left moving. */
export async function settleAll(place: ReturnType<typeof board>, people: Person[]) {
  for (let i = 0; i < 4; i++) {
    for (const p of people) await p.settle();
    await place.session.flush();
    for (const p of people) await p.settle();
  }
}

const VOCABULARY = (
  't the them then there these a an and any ant in into inn it its car card cards care cat cats catch do dog door done ' +
  'on one once only or order other our out over plan plans plant part party past pay people place point put road room ' +
  'run sat save saved say see seed send set she show side small so some soon start stop table take tell than that time ' +
  'to too top try two under up us use very wait walk want war ward warm was way we week well went were what when where ' +
  'which who why will win wind window with word words work world year yes yet you your'
).split(' ');

function randomOf(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export interface FuzzConfig {
  name: string;
  /** Typing anywhere, or only at the end. */
  middle: boolean;
  /** Everyone's messages have gone through when the crash comes. */
  calm: boolean;
  /** Someone's network dies silently some time before it. */
  earlyDrop: boolean;
  /** Clean: everything merged is saved first. */
  term: boolean;
}

export interface FuzzResult {
  /** Nowhere in the end. */
  lost: string[];
  /** All its letters there, but run together with another word by two edits meeting at one spot. Three letters or more. */
  glued: string[];
  /** Removed, the removal saved, and back in the end. */
  returned: string[];
  doubled: string[];
  diverged: boolean;
  final: string;
  log: string[];
}

const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
const countIn = (text: string, word: string) => tokens(text).filter((t) => t === word).length;

export async function fuzz(seed: number, config: FuzzConfig): Promise<FuzzResult> {
  const random = randomOf(seed + 1);
  const pick = (n: number) => Math.floor(random() * n);
  const place = board('seed');
  const people = ['a', 'b', 'c'].slice(0, 2 + pick(2)).map((id) => person(id));
  const log: string[] = [];
  const unused = [...VOCABULARY].filter((w) => w !== 'seed').sort(() => random() - 0.5);
  const typed: string[] = [];
  const removed = new Set<string>();
  const onBoard = new Set<string>();
  const savedOut = new Set<string>();

  const typeWord = (p: Person) => {
    const word = unused.pop();
    if (!word) return;
    const text = p.text();
    const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
    const at = config.middle && spaces.length && random() < 0.5 ? (spaces[pick(spaces.length)] as number) : text.length;
    p.type(` ${word}`, at);
    typed.push(word);
    log.push(`${p.id} types ${word} at ${at}`);
  };
  const removeWord = (p: Person) => {
    const text = p.text();
    const mine = typed.filter((w) => countIn(text, w) === 1 && !removed.has(w));
    const word = mine[pick(mine.length)];
    if (word === undefined) return;
    const at = ` ${text} `.indexOf(` ${word} `);
    if (at <= 0) return;
    p.remove(at - 1, word.length + 1);
    removed.add(word);
    log.push(`${p.id} removes ${word}`);
  };
  const save = async () => {
    await place.session.flush();
    for (const word of typed) {
      if (countIn(place.text, word) > 0) onBoard.add(word);
      else if (removed.has(word) && onBoard.has(word)) savedOut.add(word);
    }
    log.push(`saved ${JSON.stringify(place.text)}`);
  };
  const steps = async (count: number, among: Person[]) => {
    for (let i = 0; i < count; i++) {
      const p = among[pick(among.length)] as Person;
      const roll = random();
      if (roll < 0.35) typeWord(p);
      else if (roll < 0.42) removeWord(p);
      else if (roll < 0.62) await p.pump(1 + pick(3));
      else if (roll < 0.85) p.recv(1 + pick(4));
      else await save();
    }
  };

  for (const p of people) {
    p.enter(place.session);
    await p.settle();
  }
  await steps(4 + pick(14), people);
  const calmDown = async (among: Person[]) => {
    if (!config.calm) return;
    for (let i = 0; i < 3; i++) for (const p of among) await p.settle();
  };
  await calmDown(people);
  let early: Person | null = null;
  if (config.earlyDrop) {
    early = people[pick(people.length)] as Person;
    early.drop();
    log.push(`${early.id} drops silently`);
    const rest = people.filter((p) => p !== early);
    await steps(3 + pick(8), rest);
    await calmDown(rest);
  }
  if (config.term) await save();
  log.push(
    `CRASH board=${JSON.stringify(place.text)} ${people.map((p) => `${p.id}=${JSON.stringify(p.text())}`).join(' ')}`,
  );
  for (const p of people) if (p !== early) p.drop();
  for (const p of people) if (random() < 0.5) typeWord(p);

  place.start();
  const order = [...people].sort(() => random() - 0.5);
  log.push(`back: ${order.map((p) => p.id)}`);
  const back: Person[] = [];
  for (const p of order) {
    p.enter(place.session);
    back.push(p);
    log.push(`${p.id} back`);
    await steps(pick(5), back);
    if (random() < 0.6) await p.settle();
  }
  await settleAll(place, people);

  const final = place.text;
  const missing = typed.filter((w) => !removed.has(w) && countIn(final, w) === 0);
  const isGlued = (w: string) => w.length >= 3 && tokens(final).some((t) => t.includes(w));
  return {
    final,
    log,
    lost: missing.filter((w) => !isGlued(w)),
    glued: missing.filter(isGlued),
    returned: [...savedOut].filter((w) => countIn(final, w) > 0),
    doubled: typed.filter((w) => countIn(final, w) > 1),
    diverged: people.some((p) => p.text() !== final),
  };
}

export const FUZZ_CONFIGS: FuzzConfig[] = [
  { name: 'kill calm, at end', middle: false, calm: true, earlyDrop: false, term: false },
  { name: 'kill calm, middle', middle: true, calm: true, earlyDrop: false, term: false },
  { name: 'kill in flight, at end', middle: false, calm: false, earlyDrop: false, term: false },
  { name: 'kill in flight, middle', middle: true, calm: false, earlyDrop: false, term: false },
  { name: 'term in flight, at end', middle: false, calm: false, earlyDrop: false, term: true },
  { name: 'term in flight, middle', middle: true, calm: false, earlyDrop: false, term: true },
  { name: 'kill calm, early silent drop, at end', middle: false, calm: true, earlyDrop: true, term: false },
  { name: 'kill calm, early silent drop, middle', middle: true, calm: true, earlyDrop: true, term: false },
];
