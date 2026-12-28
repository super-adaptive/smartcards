import { describe, expect, test } from 'vitest';
import { blockImpact, type ChainMarks, chainMarks } from './chain';
import type { Clone } from './clones';
import { relationChain } from './derive';
import type { CanvasLink, CardRef } from './links';
import { asPerson, cardFixture, makeBoard } from './testing';
import type { Board, Id } from './types';

const STAMP = { by: asPerson, at: '2026-11-14T10:00:00.000Z' };

/** A board with cards given as `id` or `id:status`. */
function board(id: Id, cards: string[], over: Partial<Board> = {}): Board {
  const b = { ...makeBoard(), id, title: id, ...over };
  b.cards = cards.map((spec) => {
    const [cardId, statusId = 'not-started'] = spec.split(':');
    return cardFixture({ id: cardId, statusId });
  });
  return b;
}
const relate = (b: Board, typeId: Id, from: Id, to: Id) =>
  b.relations.push({ id: `${from}-${typeId}-${to}`, typeId, from, to });
const ref = (boardId: Id, cardId: Id): CardRef => ({ boardId, cardId });
const link = (typeId: Id, from: CardRef, to: CardRef, over: Partial<CanvasLink> = {}): CanvasLink => ({
  id: `${from.boardId}.${from.cardId}-${to.boardId}.${to.cardId}`,
  typeId,
  from,
  to,
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: STAMP,
  decidedBy: null,
  ...over,
});
const clone = (id: Id, of: CardRef): Clone => ({
  id,
  of,
  laneId: 'lane-a',
  zoneId: null,
  x: 0,
  y: 0,
  createdBy: STAMP,
});
const worldOf = (...boards: Board[]) => new Map(boards.map((b) => [b.id, b]));
const sorted = (m: Map<Id, Set<Id>>) => Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()]));
const marks = (m: ChainMarks) => ({ cards: sorted(m.cards), roots: sorted(m.roots), impacted: sorted(m.impacted) });

describe('chainMarks', () => {
  test('one board, relates-to only: cards equal relationChain, no roots, no impact', () => {
    const a = board('a', ['a1', 'a2', 'a3', 'x']);
    relate(a, 'relates-to', 'a1', 'a2');
    relate(a, 'relates-to', 'a2', 'a3');
    relate(a, 'relates-to', 'x', 'a3');
    for (const root of ['a1', 'a2', 'a3', 'x']) {
      const m = chainMarks(worldOf(a), [], ref('a', root));
      expect(sorted(m.cards)).toEqual({ a: [...relationChain(a, root)].sort() });
      expect(m.roots.size).toBe(0);
      expect(m.impacted.size).toBe(0);
      expect(m.rootRefs).toEqual([]);
    }
  });

  test('blocks X→Y→Z: roots {X}, impacted {Y,Z}', () => {
    const a = board('a', ['x', 'y', 'z']);
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'blocks', 'y', 'z');
    const m = chainMarks(worldOf(a), [], ref('a', 'y'));
    expect(marks(m)).toEqual({ cards: { a: ['x', 'y', 'z'] }, roots: { a: ['x'] }, impacted: { a: ['y', 'z'] } });
    expect(m.cardCount).toBe(3);
    expect(m.rootRefs).toEqual([ref('a', 'x')]);
  });

  test('needs Y→X: X is root, Y impacted', () => {
    const a = board('a', ['x', 'y']);
    relate(a, 'needs', 'y', 'x');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'y')))).toEqual({
      cards: { a: ['x', 'y'] },
      roots: { a: ['x'] },
      impacted: { a: ['y'] },
    });
  });

  test('a blocked-status card with nothing open upstream is a root', () => {
    const a = board('a', ['x:blocked', 'y', 'd:done']);
    relate(a, 'relates-to', 'x', 'y');
    relate(a, 'blocks', 'd', 'x');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'y')))).toEqual({
      cards: { a: ['d', 'x', 'y'] },
      roots: { a: ['x'] },
      impacted: {},
    });
  });

  test('a closed card stops impact: X blocks Y(done) blocks Z → roots {}, impacted {}', () => {
    const a = board('a', ['x', 'y:done', 'z']);
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'blocks', 'y', 'z');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'x')))).toEqual({
      cards: { a: ['x', 'y', 'z'] },
      roots: {},
      impacted: {},
    });
  });

  test('cross-board active blocks link: root on A, impacted on B; cards has both boards', () => {
    const a = board('a', ['a1']);
    const b = board('b', ['b1']);
    const m = chainMarks(worldOf(a, b), [link('blocks', ref('a', 'a1'), ref('b', 'b1'))], ref('b', 'b1'));
    expect(marks(m)).toEqual({ cards: { a: ['a1'], b: ['b1'] }, roots: { a: ['a1'] }, impacted: { b: ['b1'] } });
    expect(m.cards.size).toBe(2);
  });

  test('pending and rejected links are not followed', () => {
    const a = board('a', ['a1']);
    const b = board('b', ['b1']);
    const links = [
      link('blocks', ref('a', 'a1'), ref('b', 'b1'), { state: 'pending', approval: 'editor' }),
      link('needs', ref('b', 'b1'), ref('a', 'a1'), { state: 'rejected', approval: 'editor', decidedBy: STAMP }),
    ];
    expect(marks(chainMarks(worldOf(a, b), links, ref('a', 'a1')))).toEqual({
      cards: { a: ['a1'] },
      roots: {},
      impacted: {},
    });
  });

  test('other blockers join: R→W and B→W (blocks), root R → cards ⊇ {R,W,B}, roots {R,B}', () => {
    const a = board('a', ['r', 'w', 'b']);
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'blocks', 'b', 'w');
    const m = chainMarks(worldOf(a), [], ref('a', 'r'));
    expect(marks(m)).toEqual({ cards: { a: ['b', 'r', 'w'] }, roots: { a: ['b', 'r'] }, impacted: { a: ['w'] } });
    expect(m.cardCount).toBe(3);
  });

  test('blockers are pulled transitively: C→B→W, B and C off R’s line', () => {
    const a = board('a', ['r', 'w', 'b']);
    const c = board('c', ['c1']);
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'blocks', 'b', 'w');
    // C blocks B across boards, as `needs` from the waiting end.
    const links = [link('needs', ref('a', 'b'), ref('c', 'c1'))];
    expect(marks(chainMarks(worldOf(a, c), links, ref('a', 'r')))).toEqual({
      cards: { a: ['b', 'r', 'w'], c: ['c1'] },
      roots: { a: ['r'], c: ['c1'] },
      impacted: { a: ['b', 'w'] },
    });
  });

  test('a closed or waiting-closed blocker is not pulled', () => {
    const a = board('a', ['r', 'w', 'b:done', 'v:done', 'u']);
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'blocks', 'b', 'w'); // closed blocker
    relate(a, 'relates-to', 'r', 'v');
    relate(a, 'blocks', 'u', 'v'); // waiting end closed
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'r')).cards)).toEqual({ a: ['r', 'v', 'w'] });
  });

  test('relates-to off the chain is not pulled in by the blocker pass', () => {
    const a = board('a', ['r', 'w', 'b', 'x', 'y']);
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'blocks', 'b', 'w');
    relate(a, 'relates-to', 'x', 'w'); // upstream of W, a sibling of R
    relate(a, 'relates-to', 'y', 'b'); // upstream of a pulled blocker
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'r')).cards)).toEqual({ a: ['b', 'r', 'w'] });
  });

  test('clones are marked: W cloned on H as k1', () => {
    const a = board('a', ['r', 'w']);
    relate(a, 'blocks', 'r', 'w');
    const h = board('h', ['h1'], { clones: [clone('k1', ref('a', 'w')), clone('k2', ref('a', 'zz'))] });
    const m = chainMarks(worldOf(a, h), [], ref('a', 'r'));
    expect(marks(m)).toEqual({
      cards: { a: ['r', 'w'], h: ['k1'] },
      roots: { a: ['r'] },
      impacted: { a: ['w'], h: ['k1'] },
    });
    expect(m.cardCount).toBe(2);
    expect(m.rootRefs).toEqual([ref('a', 'r')]);
  });

  test('a clone root is its source card', () => {
    const a = board('a', ['r', 'w']);
    relate(a, 'blocks', 'r', 'w');
    const h = board('h', ['h1'], { clones: [clone('k1', ref('a', 'w'))] });
    const world = worldOf(a, h);
    expect(chainMarks(world, [], ref('h', 'k1'))).toEqual(chainMarks(world, [], ref('a', 'w')));
  });

  test('two-card cycle X⇄Y (blocks both ways), both open → roots {X,Y}', () => {
    const a = board('a', ['x', 'y']);
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'blocks', 'y', 'x');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'x')))).toEqual({
      cards: { a: ['x', 'y'] },
      roots: { a: ['x', 'y'] },
      impacted: { a: ['x', 'y'] },
    });
  });

  test('a cycle with a root upstream of it gets no roots of its own', () => {
    const a = board('a', ['r', 'p', 'q']);
    relate(a, 'blocks', 'r', 'p');
    relate(a, 'blocks', 'p', 'q');
    relate(a, 'blocks', 'q', 'p');
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'r')).roots)).toEqual({ a: ['r'] });
  });

  test('a cycle gets its own roots beside another root', () => {
    const a = board('a', ['r', 'w', 'p', 'q']);
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'relates-to', 'w', 'p');
    relate(a, 'blocks', 'p', 'q');
    relate(a, 'blocks', 'q', 'p');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'r')))).toEqual({
      cards: { a: ['p', 'q', 'r', 'w'] },
      roots: { a: ['p', 'q', 'r'] },
      impacted: { a: ['p', 'q', 'w'] },
    });
  });

  test('a renamed blocks type still blocks; a custom type id never does', () => {
    const a = board('a', ['x', 'y', 'u', 'v']);
    a.relationTypes = a.relationTypes.map((t) => (t.id === 'blocks' ? { ...t, name: 'Holds back' } : t));
    a.relationTypes.push({ id: 'custom', name: 'Blocks', color: '#000000', line: 'solid' });
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'custom', 'u', 'v');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'x')))).toEqual({
      cards: { a: ['x', 'y'] },
      roots: { a: ['x'] },
      impacted: { a: ['y'] },
    });
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'u')))).toEqual({
      cards: { a: ['u', 'v'] },
      roots: {},
      impacted: {},
    });
  });

  test('dangling links are ignored', () => {
    const a = board('a', ['a1']);
    const b = board('b', ['b1']);
    const links = [
      link('blocks', ref('a', 'a1'), ref('b', 'gone')),
      link('blocks', ref('zz', 'z1'), ref('a', 'a1')),
      link('relates-to', ref('a', 'a1'), ref('zz', 'z2')),
    ];
    const m = chainMarks(worldOf(a, b), links, ref('a', 'a1'));
    expect(marks(m)).toEqual({ cards: { a: ['a1'] }, roots: {}, impacted: {} });
    expect(m.cards.has('zz')).toBe(false);
  });

  test('rootRefs order: boards map order, then card index', () => {
    const a = board('a', ['a1', 'a2']);
    const b = board('b', ['b2', 'b1', 'b3']);
    relate(a, 'blocks', 'a2', 'a1');
    relate(b, 'blocks', 'b1', 'b3');
    relate(b, 'blocks', 'b2', 'b3');
    const links = [link('blocks', ref('b', 'b3'), ref('a', 'a1'))];
    const m = chainMarks(worldOf(b, a), links, ref('a', 'a1'));
    expect(m.rootRefs).toEqual([ref('b', 'b2'), ref('b', 'b1'), ref('a', 'a2')]);
    expect(m.cardCount).toBe(5);
  });
});

/** The walk itself, as `canvasChain` did it before `chainMarks` replaced it. */
describe('chainMarks walk', () => {
  const needs = (b: Board, from: Id, to: Id) => relate(b, 'needs', from, to);

  test('walks relations and active links across boards (PR8-RF3)', () => {
    const a = board('a', ['a1', 'a2']);
    const b = board('b', ['b1', 'b2']);
    const c = board('c', ['c1']);
    needs(a, 'a1', 'a2');
    needs(b, 'b1', 'b2');
    const links = [
      link('needs', ref('a', 'a2'), ref('b', 'b1')),
      link('needs', ref('a', 'a1'), ref('c', 'c1'), { state: 'pending', approval: 'editor' }),
      link('needs', ref('a', 'a1'), ref('c', 'c1'), { state: 'rejected', approval: 'editor', decidedBy: STAMP }),
    ];
    expect(sorted(chainMarks(worldOf(a, b, c), links, ref('a', 'a1')).cards)).toEqual({
      a: ['a1', 'a2'],
      b: ['b1', 'b2'],
    });
  });

  test('walks upstream and downstream as two directed walks, so siblings are excluded (PR8-F8)', () => {
    const a = board('a', ['a1', 'a2', 'a3', 'x']);
    const b = board('b', ['b1']);
    const c = board('c', ['c1']);
    needs(a, 'x', 'a2'); // a sibling: another card that a2 also needs
    needs(a, 'a1', 'a2');
    needs(a, 'a3', 'a1'); // upstream of the root
    expect(sorted(chainMarks(worldOf(a, b, c), [], ref('a', 'a1')).cards)).toEqual({ a: ['a1', 'a2', 'a3'] });
    const links = [link('needs', ref('a', 'a2'), ref('b', 'b1')), link('needs', ref('c', 'c1'), ref('b', 'b1'))];
    expect(sorted(chainMarks(worldOf(a, b, c), links, ref('a', 'a1')).cards)).toEqual({
      a: ['a1', 'a2', 'a3'],
      b: ['b1'],
    });
  });

  test('terminates on a cycle across boards (PR8-RF3)', () => {
    const a = board('a', ['a1']);
    const b = board('b', ['b1', 'b2']);
    needs(b, 'b1', 'b2');
    needs(b, 'b2', 'b1');
    const links = [link('needs', ref('a', 'a1'), ref('b', 'b1')), link('needs', ref('b', 'b1'), ref('a', 'a1'))];
    expect(sorted(chainMarks(worldOf(a, b), links, ref('a', 'a1')).cards)).toEqual({ a: ['a1'], b: ['b1', 'b2'] });
  });

  test('a root on a board the map lacks is just itself', () => {
    const m = chainMarks(new Map(), [], ref('q', 'q1'));
    expect(marks(m)).toEqual({ cards: { q: ['q1'] }, roots: {}, impacted: {} });
    expect(m.cardCount).toBe(1);
  });
});

const ids = (m: ChainMarks) => sorted(m.cards);
const withTypes = (b: Board, patch: (t: Board['relationTypes'][number]) => Board['relationTypes'][number]) => {
  b.relationTypes = b.relationTypes.map(patch);
};

describe('chainMarks modes (chain-modes design 2.3)', () => {
  // p blocks x, x blocks y, z needs y (z depends on y), y relates-to s (drawn y→s), other blocks z.
  function world() {
    const a = board('a', ['p', 'x', 'y', 'z', 's', 'other']);
    relate(a, 'blocks', 'p', 'x');
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'needs', 'z', 'y');
    relate(a, 'relates-to', 'y', 's');
    relate(a, 'blocks', 'other', 'z');
    return a;
  }

  test('full is the UR7 walk and the default', () => {
    const a = world();
    const full = chainMarks(worldOf(a), [], ref('a', 'y'));
    expect(full.mode).toBe('full');
    expect(marks(chainMarks(worldOf(a), [], ref('a', 'y'), 'full'))).toEqual(marks(full));
    // Drawn z→y makes z upstream of y; `other` blocks z and joins as a blocker.
    expect(ids(full)).toEqual({ a: ['other', 'p', 's', 'x', 'y', 'z'] });
  });

  test('up follows dependency: y depends on x and x on p; z needs y, so z is not upstream', () => {
    const m = chainMarks(worldOf(world()), [], ref('a', 'y'), 'up');
    expect(m.mode).toBe('up');
    expect(ids(m)).toEqual({ a: ['p', 'x', 'y'] });
    expect(sorted(m.roots)).toEqual({ a: ['p'] });
    expect(sorted(m.impacted)).toEqual({ a: ['x', 'y'] });
  });

  test('down follows dependants; a second blocker of a dependant is not pulled in', () => {
    const m = chainMarks(worldOf(world()), [], ref('a', 'y'), 'down');
    expect(ids(m)).toEqual({ a: ['s', 'y', 'z'] });
    // x (and p) hold y up from upstream: not shown, but y is impacted, not a root; z waits on y.
    expect(m.cardCount).toBe(3);
    expect(m.roots.size).toBe(0);
    expect(m.rootRefs).toEqual([]);
    expect(sorted(m.impacted)).toEqual({ a: ['y', 'z'] });
    const fromX = chainMarks(worldOf(world()), [], ref('a', 'x'), 'down');
    expect(ids(fromX)).toEqual({ a: ['s', 'x', 'y', 'z'] });
    // p blocks x from upstream: x is impacted too, and the chip has no root to jump to.
    expect(fromX.roots.size).toBe(0);
    expect(sorted(fromX.impacted)).toEqual({ a: ['x', 'y', 'z'] });
    const fromP = chainMarks(worldOf(world()), [], ref('a', 'p'), 'down');
    expect(ids(fromP)).toEqual({ a: ['p', 's', 'x', 'y', 'z'] });
    expect(sorted(fromP.roots)).toEqual({ a: ['p'] });
  });

  test('modes cross boards over links in their fixed direction and follow clones', () => {
    const a = board('a', ['w']);
    const b = board('b', ['x']);
    const h = board('h', [], { clones: [clone('k1', ref('a', 'w'))] });
    const links = [link('needs', ref('b', 'x'), ref('a', 'w'))];
    const up = chainMarks(worldOf(a, b, h), links, ref('b', 'x'), 'up');
    expect(ids(up)).toEqual({ a: ['w'], b: ['x'], h: ['k1'] });
    expect(sorted(up.roots)).toEqual({ a: ['w'], h: ['k1'] });
    const down = chainMarks(worldOf(a, b, h), links, ref('h', 'k1'), 'down');
    expect(ids(down)).toEqual({ a: ['w'], b: ['x'], h: ['k1'] });
    expect(ids(chainMarks(worldOf(a, b, h), links, ref('h', 'k1'), 'up'))).toEqual({ a: ['w'], h: ['k1'] });
  });

  test('every mode terminates on cycles, on one board and across boards', () => {
    const a = board('a', ['x', 'y', 'z']);
    const b = board('b', ['q']);
    relate(a, 'blocks', 'x', 'y');
    relate(a, 'blocks', 'y', 'z');
    relate(a, 'relates-to', 'z', 'x');
    const links = [link('blocks', ref('a', 'z'), ref('b', 'q')), link('blocks', ref('b', 'q'), ref('a', 'x'))];
    for (const mode of ['full', 'up', 'down'] as const) {
      const m = chainMarks(worldOf(a, b), links, ref('a', 'y'), mode);
      expect(ids(m)).toEqual({ a: ['x', 'y', 'z'], b: ['q'] });
      expect(sorted(m.roots)).toEqual({ a: ['x', 'y', 'z'], b: ['q'] });
    }
  });
});

describe('chainMarks flags (chain-modes design 3)', () => {
  test('a custom type made blocking with a direction blocks; turning blocks off stops it', () => {
    const a = board('a', ['x', 'y', 'z']);
    a.relationTypes = [...a.relationTypes, { id: 'waits', name: 'Waits for', color: '#000000', line: 'solid' }];
    relate(a, 'waits', 'y', 'x');
    relate(a, 'blocks', 'y', 'z');
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'y')).roots)).toEqual({ a: ['y'] });
    withTypes(a, (t) => (t.id === 'waits' ? { ...t, dependency: 'from-depends', blocking: true } : t));
    const m = chainMarks(worldOf(a), [], ref('a', 'y'));
    expect(sorted(m.roots)).toEqual({ a: ['x'] });
    expect(sorted(m.impacted)).toEqual({ a: ['y', 'z'] });
    withTypes(a, (t) => (t.id === 'blocks' ? { ...t, blocking: false } : t));
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'y')).impacted)).toEqual({ a: ['y'] });
  });

  test('a reversed dependency on needs turns its walk and its blocking around', () => {
    const a = board('a', ['x', 'y']);
    relate(a, 'needs', 'y', 'x');
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'y')).roots)).toEqual({ a: ['x'] });
    withTypes(a, (t) => (t.id === 'needs' ? { ...t, dependency: 'to-depends' } : t));
    const m = chainMarks(worldOf(a), [], ref('a', 'y'));
    expect(sorted(m.roots)).toEqual({ a: ['y'] });
    expect(sorted(m.impacted)).toEqual({ a: ['x'] });
    expect(ids(chainMarks(worldOf(a), [], ref('a', 'x'), 'up'))).toEqual({ a: ['x', 'y'] });
  });

  test('status flags: a custom blocking status holds up; blocked turned off does not', () => {
    const a = board('a', ['x:needs-decision', 'y']);
    relate(a, 'relates-to', 'x', 'y');
    expect(chainMarks(worldOf(a), [], ref('a', 'x')).roots.size).toBe(0);
    a.statuses = a.statuses.map((s) => (s.id === 'needs-decision' ? { ...s, blocking: true } : s));
    expect(sorted(chainMarks(worldOf(a), [], ref('a', 'x')).roots)).toEqual({ a: ['x'] });
    const b = board('b', ['x:blocked']);
    expect(sorted(chainMarks(worldOf(b), [], ref('b', 'x')).roots)).toEqual({ b: ['x'] });
    b.statuses = b.statuses.map((s) => (s.id === 'blocked' ? { ...s, blocking: false } : s));
    expect(chainMarks(worldOf(b), [], ref('b', 'x')).roots.size).toBe(0);
  });

  test('links keep the fixed meaning whatever the boards say', () => {
    const a = board('a', ['x']);
    const b = board('b', ['y']);
    for (const bd of [a, b]) withTypes(bd, (t) => ({ ...t, blocking: false }));
    const m = chainMarks(worldOf(a, b), [link('blocks', ref('a', 'x'), ref('b', 'y'))], ref('a', 'x'));
    expect(sorted(m.roots)).toEqual({ a: ['x'] });
    expect(sorted(m.impacted)).toEqual({ b: ['y'] });
  });

  test('explicit fields equal to the defaults change nothing, in every mode', () => {
    const plain = board('a', ['x:blocked', 'y', 'z', 'w']);
    relate(plain, 'blocks', 'x', 'y');
    relate(plain, 'needs', 'z', 'y');
    relate(plain, 'relates-to', 'z', 'w');
    const explicit = structuredClone(plain);
    explicit.relationTypes = explicit.relationTypes.map((t) => ({
      ...t,
      dependency: t.id === 'blocks' ? 'to-depends' : t.id === 'needs' ? 'from-depends' : 'none',
      blocking: t.id !== 'relates-to',
    }));
    explicit.statuses = explicit.statuses.map((s) => ({ ...s, blocking: s.id === 'blocked' }));
    for (const mode of ['full', 'up', 'down'] as const) {
      for (const root of ['x', 'y', 'z', 'w']) {
        expect(marks(chainMarks(worldOf(explicit), [], ref('a', root), mode))).toEqual(
          marks(chainMarks(worldOf(plain), [], ref('a', root), mode)),
        );
      }
    }
  });
});

describe('blockImpact (chain-modes design 4)', () => {
  test('holders and impacted on every board, clones included; nothing else', () => {
    const a = board('a', ['r', 'w', 'free', 'solo:blocked', 'done:done']);
    const b = board('b', ['x', 'y']);
    const h = board('h', [], { clones: [clone('k1', ref('a', 'w')), clone('k2', ref('a', 'free'))] });
    relate(a, 'blocks', 'r', 'w');
    relate(a, 'blocks', 'done', 'free');
    relate(b, 'relates-to', 'x', 'y');
    const links = [link('blocks', ref('a', 'w'), ref('b', 'x'))];
    expect(sorted(blockImpact(worldOf(a, b, h), links))).toEqual({ a: ['r', 'solo', 'w'], b: ['x'], h: ['k1'] });
  });

  test('equals the union of roots and impacted over every card’s full chain', () => {
    const a = board('a', ['p', 'q:blocked', 'r', 's', 't', 'u:done', 'v']);
    relate(a, 'blocks', 'p', 'r');
    relate(a, 'needs', 's', 'r');
    relate(a, 'blocks', 'q', 't');
    relate(a, 'blocks', 'u', 'v');
    relate(a, 'blocks', 't', 'q');
    const w = worldOf(a);
    const union = new Set<Id>();
    for (const c of a.cards) {
      const m = chainMarks(w, [], ref('a', c.id));
      for (const id of m.roots.get('a') ?? []) union.add(id);
      for (const id of m.impacted.get('a') ?? []) union.add(id);
    }
    expect([...(blockImpact(w, []).get('a') ?? [])].sort()).toEqual([...union].sort());
  });

  test('3,000 cards in long blocking lines take one quick pass', () => {
    const boards = ['a', 'b', 'c'].map((id) =>
      board(
        id,
        Array.from({ length: 1000 }, (_, i) => `${id}${i}`),
      ),
    );
    for (const bd of boards) for (let i = 1; i < 1000; i++) relate(bd, 'blocks', `${bd.id}${i - 1}`, `${bd.id}${i}`);
    const t0 = performance.now();
    const out = blockImpact(worldOf(...boards), []);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(out.get('c')?.size).toBe(1000);
  });
});
