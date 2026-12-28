import { describe, expect, test } from 'vitest';
import { stripRegistry } from './boardTypes/fixture';
import { boardTypeOf } from './boardTypes/registry';
import {
  applyCanvasCommand,
  type CanvasApplyContext,
  type CanvasCommand,
  type CanvasDoc,
  createCanvasDoc,
  type LoggedBy,
  readCanvasDoc,
  validateCanvasDoc,
} from './canvas';
import { applyCommand, CommandError } from './commands';
import { DEFAULT_RELATION_TYPES } from './defaults';
import { noNewId } from './ids';
import {
  type CanvasLink,
  consentingEnd,
  edgeLabel,
  hasInverse,
  INCOMING_LINKS,
  incomingLinksOf,
  inverseNameOf,
  isSymmetric,
  LINK_TYPES,
  linkErrors,
  linkOutcome,
  linkSentence,
  MAX_LINKS,
  relationPhrase,
  relationReading,
  resolveLink,
} from './links';
import { asAgentSelf, asPerson, cardFixture, makeBoard } from './testing';
import type { Board, Id, RelationTypeDef } from './types';

const NOW = '2026-11-08T10:00:00.000Z';
const LATER = '2026-11-08T11:00:00.000Z';

function board(id: Id, cardIds: Id[], over: Partial<Board> = {}): Board {
  const b = { ...makeBoard(), id, title: id, ...over };
  b.cards = cardIds.map((c) => cardFixture({ id: c }));
  return b;
}

const worldOf = (): Record<Id, Board> => ({
  a: board('a', ['a1', 'a2']),
  b: board('b', ['b1', 'b2']),
  c: board('c', ['c1']),
  s: board('s', ['s1'], { type: 'test-strip' }),
  s2: board('s2', ['t1'], { type: 'test-strip' }),
});

const empty = (): CanvasDoc => createCanvasDoc('ops', 'Ops', '', null);

/** A context over `world`: every board of it is on the canvas; ids are handed out in order. */
function ctx(world: Record<Id, Board>, over: Partial<CanvasApplyContext> = {}, ids = ['l1', 'l2', 'l3', 'l4']) {
  const queue = [...ids];
  return {
    actor: asPerson,
    now: NOW,
    boardCount: Object.keys(world).length,
    boards: [],
    lanesOf: () => null,
    newId: () => {
      const id = queue.shift();
      if (!id) throw new Error('no more ids');
      return id;
    },
    linkBoard: (boardId: Id) => {
      const b = Object.hasOwn(world, boardId) ? world[boardId] : undefined;
      return b
        ? {
            type: boardTypeOf(b),
            incomingLinks: incomingLinksOf(b),
            hasCard: (c: Id) => b.cards.some((x) => x.id === c),
          }
        : null;
    },
    mayWrite: () => true,
    ...over,
  } satisfies CanvasApplyContext;
}

const ref = (boardId: Id, cardId: Id) => ({ boardId, cardId });
const addCmd = (over: Record<string, unknown> = {}, via: 'from' | 'to' = 'from'): CanvasCommand => ({
  type: 'link.add',
  link: { typeId: 'needs', from: ref('a', 'a1'), to: ref('b', 'b1'), ...over },
  via,
});

function fail(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a CommandError');
}

const run = (doc: CanvasDoc, cmd: CanvasCommand, c: CanvasApplyContext) => applyCanvasCommand(doc, cmd, c);

/** A doc holding one active link `l1` from a1 to b1, asked from a. */
function withLink(world = worldOf()) {
  const { doc } = run(empty(), addCmd(), ctx(world));
  return doc;
}

const stamp = (by: typeof asPerson, at = NOW) => ({ by, at });
const link = (over: Record<string, unknown> = {}): CanvasLink => ({
  id: 'l1',
  typeId: 'needs',
  from: ref('a', 'a1'),
  to: ref('b', 'b1'),
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: stamp(asPerson),
  decidedBy: null,
  ...over,
});
const docWith = (...links: unknown[]): CanvasDoc => ({ ...empty(), links: links as CanvasLink[] });

describe('linkErrors', () => {
  test('a good link and an empty list are fine', () => {
    expect(linkErrors(docWith())).toEqual([]);
    expect(linkErrors(docWith(link()))).toEqual([]);
    expect(linkErrors(docWith(link({ state: 'pending', approval: 'admin' })))).toEqual([]);
    expect(linkErrors(docWith(link({ state: 'rejected', approval: 'editor', decidedBy: stamp(asPerson) })))).toEqual(
      [],
    );
  });

  test('refuses bad and duplicate ids, a 501st link, an unknown type, ends on one board, a bad state, askedFrom or approval, approval null with a pending state, decidedBy on a pending link, and a missing createdBy', () => {
    const problems = (l: unknown) => linkErrors(docWith(l)).join('; ');
    expect(problems(link({ id: 'no spaces' }))).toMatch(/id must match/);
    expect(problems(link({ id: 'x'.repeat(129) }))).toMatch(/id must match/);
    expect(linkErrors(docWith(link(), link())).join('; ')).toMatch(/duplicate id/);
    const many = Array.from({ length: MAX_LINKS + 1 }, (_, i) => link({ id: `k${i}` }));
    expect(linkErrors(docWith(...many)).join('; ')).toMatch(/at most 500 links/);
    expect(linkErrors(docWith(...many.slice(0, MAX_LINKS)))).toEqual([]);
    expect(problems(link({ typeId: 'owns' }))).toMatch(/type "owns" is not known/);
    expect(problems(link({ to: ref('a', 'a2') }))).toMatch(/two boards/);
    expect(problems(link({ from: ref('A B', 'a1') }))).toMatch(/board id/);
    expect(problems(link({ to: { boardId: 'b' } }))).toMatch(/to must be/);
    expect(problems(link({ from: null }))).toMatch(/from must be/);
    expect(problems(link({ state: 'done' }))).toMatch(/state must be/);
    expect(problems(link({ askedFrom: 'up' }))).toMatch(/askedFrom must be/);
    expect(problems(link({ approval: 'owner' }))).toMatch(/approval must be/);
    expect(problems(link({ state: 'pending', approval: null }))).toMatch(/only an active link/);
    expect(problems(link({ state: 'rejected', approval: null }))).toMatch(/only an active link/);
    expect(problems(link({ state: 'pending', approval: 'editor', decidedBy: stamp(asPerson) }))).toMatch(/decidedBy/);
    expect(problems(link({ decidedBy: stamp(asPerson) }))).toMatch(/decidedBy/);
    expect(problems(link({ state: 'active', approval: 'editor', decidedBy: null }))).toMatch(/decidedBy/);
    expect(problems(link({ createdBy: undefined }))).toMatch(/createdBy/);
    expect(problems('nope')).toMatch(/must be an object/);
  });

  test('refuses a missing or non-list links (PR8-F28), and readCanvasDoc fills the list', () => {
    const { links: _links, ...rest } = empty();
    expect(linkErrors(rest as unknown as CanvasDoc).join('; ')).toMatch(/links must be a list/);
    expect(validateCanvasDoc(rest as unknown as CanvasDoc).join('; ')).toMatch(/links must be a list/);
    expect(linkErrors({ links: {} } as unknown as CanvasDoc).join('; ')).toMatch(/links must be a list/);
    const read = readCanvasDoc(rest);
    expect(read.links).toEqual([]);
    expect(validateCanvasDoc(read)).toEqual([]);
    // A link command works on a doc read this way.
    const { doc } = run(read, addCmd(), ctx(worldOf()));
    expect(doc.links).toHaveLength(1);
  });
});

describe('link types and settings', () => {
  test('LINK_TYPES are the three default relation types and frozen', () => {
    expect(LINK_TYPES.map((t) => t.id)).toEqual(['blocks', 'needs', 'relates-to']);
    expect(Object.isFrozen(LINK_TYPES)).toBe(true);
    expect(INCOMING_LINKS).toEqual(['open', 'editor', 'admin']);
  });

  test('incomingLinksOf defaults to editor', () => {
    expect(incomingLinksOf({})).toBe('editor');
    expect(incomingLinksOf({ incomingLinks: 'admin' })).toBe('admin');
  });

  test("linkOutcome follows the other board's setting", () => {
    expect(linkOutcome(true, 'admin')).toEqual({ state: 'active', approval: null });
    expect(linkOutcome(false, 'open')).toEqual({ state: 'active', approval: null });
    expect(linkOutcome(false, 'editor')).toEqual({ state: 'pending', approval: 'editor' });
    expect(linkOutcome(false, 'admin')).toEqual({ state: 'pending', approval: 'admin' });
  });

  test("consentingEnd is the end that isn't askedFrom", () => {
    expect(consentingEnd({ askedFrom: 'from' })).toBe('to');
    expect(consentingEnd({ askedFrom: 'to' })).toBe('from');
  });
});

describe('config.update incomingLinks', () => {
  const c = { actor: asPerson, now: NOW, newId: () => 'x' };

  test('applies, and undoing the first setting on an old board restores the editor behaviour (PR8-F3, F4)', () => {
    const b = board('a', []);
    expect(b.incomingLinks).toBeUndefined();
    const set = applyCommand(b, { type: 'config.update', patch: { incomingLinks: 'admin' } }, c);
    expect(set.board.incomingLinks).toBe('admin');
    expect(set.inverse).toEqual({ type: 'config.update', patch: { incomingLinks: 'editor' } });
    const undone = applyCommand(set.board, set.inverse!, c);
    expect(incomingLinksOf(undone.board)).toBe('editor');
  });

  test('refuses a value outside the three', () => {
    const r = fail(() =>
      applyCommand(board('a', []), { type: 'config.update', patch: { incomingLinks: 'any' as never } }, c),
    );
    expect(r.message).toBe('incomingLinks must be one of open, editor, admin');
  });
});

describe('link.add', () => {
  test('fills the whole link and its inverse removes it through the via end', () => {
    const r = run(empty(), addCmd(), ctx(worldOf()));
    expect(r.doc.links).toEqual([link({ decidedBy: null })]);
    expect(r.resolved).toEqual({ type: 'link.add', link: link(), via: 'from' });
    expect(r.inverse).toEqual({ type: 'link.remove', linkId: 'l1', boardId: 'a' });
    const to = run(empty(), addCmd({ id: 'mine' }, 'to'), ctx(worldOf()));
    expect(to.doc.links[0]).toMatchObject({ id: 'mine', askedFrom: 'to', state: 'active', approval: null });
    expect(to.inverse).toEqual({ type: 'link.remove', linkId: 'mine', boardId: 'b' });
  });

  test("stamps the actor and now, not the sender's", () => {
    const r = run(empty(), addCmd(), ctx(worldOf(), { actor: asAgentSelf, now: LATER }));
    expect(r.doc.links[0]?.createdBy).toEqual({ by: asAgentSelf, at: LATER });
  });

  test("is pending when the asker can't write the other board and it asks first", () => {
    const world = worldOf();
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'admin' });
    const r = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    expect(r.doc.links[0]).toMatchObject({ state: 'pending', approval: 'admin', askedFrom: 'from', decidedBy: null });
    // The default is "editor", open takes it at once, and writing both boards takes it at once.
    world.b = board('b', ['b1', 'b2']);
    expect(run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' })).doc.links[0]).toMatchObject({
      state: 'pending',
      approval: 'editor',
    });
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'open' });
    expect(run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' })).doc.links[0]?.state).toBe('active');
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'admin' });
    expect(run(empty(), addCmd(), ctx(world)).doc.links[0]).toMatchObject({ state: 'active', approval: null });
  });

  test("the consenting board is the end that isn't via, whichever way the link runs", () => {
    const world = worldOf();
    world.a = board('a', ['a1', 'a2'], { incomingLinks: 'admin' });
    const r = run(empty(), addCmd({}, 'to'), ctx(world, { mayWrite: (id) => id !== 'a' }));
    expect(r.doc.links[0]).toMatchObject({ state: 'pending', approval: 'admin', askedFrom: 'to' });
  });

  test('without mayWrite (login off) every link is active at once', () => {
    const world = worldOf();
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'admin' });
    const { mayWrite: _m, ...bare } = ctx(world);
    expect(run(empty(), addCmd(), bare).doc.links[0]?.state).toBe('active');
  });

  test('refuses each bad request with its phrase and code', () => {
    const world = worldOf();
    const c = ctx(
      world,
      {},
      Array.from({ length: 40 }, (_, i) => `n${i}`),
    );
    const refuse = (cmd: CanvasCommand, over: Partial<CanvasApplyContext> = {}, doc = empty()) =>
      fail(() => run(doc, cmd, { ...c, ...over }));
    expect(refuse(addCmd({}, 'up' as never))).toEqual({ code: 'invalid', message: 'via must be "from" or "to"' });
    expect(refuse(addCmd({ to: ref('a', 'a2') }))).toEqual({
      code: 'invalid',
      message: 'a link joins two boards: use relation.add on one board',
    });
    expect(refuse(addCmd({ to: ref('zz', 'b1') }))).toEqual({
      code: 'not_found',
      message: 'board "zz" is not on canvas "ops"',
    });
    expect(refuse(addCmd(), { linkBoard: (id) => (id === 'a' ? null : c.linkBoard(id)) })).toEqual({
      code: 'not_found',
      message: 'board "a" is not on canvas "ops"',
    });
    expect(refuse(addCmd({ to: ref('b', 'nope') }))).toEqual({
      code: 'not_found',
      message: 'card "nope" is not on board "b"',
    });
    expect(refuse(addCmd({ typeId: 'owns' }))).toEqual({ code: 'invalid', message: 'link type "owns" is not known' });
    expect(
      refuse(addCmd({ from: ref('s', 's1'), to: ref('s2', 't1') }, 'from'), { boardTypes: stripRegistry }).message,
    ).toBe('a "test-strip" board can\'t link to a "test-strip" board');
    const withOne = withLink(world);
    expect(refuse(addCmd(), {}, withOne)).toEqual({ code: 'conflict', message: 'an equal link already exists: "l1"' });
    expect(refuse(addCmd({ id: 'l1', typeId: 'blocks' }), {}, withOne)).toEqual({
      code: 'conflict',
      message: 'link "l1" already exists',
    });
    const full = {
      ...empty(),
      links: Array.from({ length: MAX_LINKS }, (_, i) => link({ id: `k${i}`, typeId: 'blocks' })),
    };
    expect(refuse(addCmd(), {}, full)).toEqual({ code: 'invalid', message: 'a canvas holds at most 500 links' });
    const { linkBoard: _l, ...unchecked } = c;
    expect(fail(() => run(empty(), addCmd(), unchecked))).toEqual({
      code: 'invalid',
      message: "link ends can't be checked here",
    });
    expect(refuse({ type: 'link.add', link: null, via: 'from' } as never).code).toBe('invalid');
    expect(refuse(addCmd({ from: ref('a', 5 as never) })).code).toBe('invalid');
    expect(refuse(addCmd({ id: 'no spaces' })).code).toBe('invalid');
  });

  test('a main board can link to a main board under the registry', () => {
    const r = run(empty(), addCmd(), ctx(worldOf(), { boardTypes: stripRegistry }));
    expect(r.doc.links).toHaveLength(1);
    const strip = run(empty(), addCmd({ from: ref('s', 's1') }), ctx(worldOf(), { boardTypes: stripRegistry }));
    expect(strip.doc.links).toHaveLength(1);
  });

  test("a rejected link doesn't block a new request with the same ends and type", () => {
    const world = worldOf();
    world.b = board('b', ['b1', 'b2']);
    const asked = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    const rejected = run(asked.doc, { type: 'link.decide', linkId: 'l1', state: 'rejected' }, ctx(world));
    const again = run(rejected.doc, addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }, ['l2']));
    expect(again.doc.links.map((l) => [l.id, l.state])).toEqual([
      ['l1', 'rejected'],
      ['l2', 'pending'],
    ]);
  });

  test('the reverse direction is a different link', () => {
    const doc = withLink();
    const reverse = run(doc, addCmd({ from: ref('b', 'b1'), to: ref('a', 'a1') }), ctx(worldOf(), {}, ['l2']));
    expect(reverse.doc.links).toHaveLength(2);
  });

  test('a sent state outside a restore is refused (PR8-RF1, RF5)', () => {
    const phrase = 'a whole link may be sent only by the undo of a removal of link "l1"';
    const world = worldOf();
    for (const key of ['state', 'askedFrom', 'approval', 'createdBy', 'decidedBy'] as const) {
      const sent = { id: 'l1', [key]: link()[key] };
      expect(fail(() => run(empty(), addCmd(sent), ctx(world)))).toEqual({ code: 'invalid', message: phrase });
    }
    // Even with undo, when nothing was removed under that id.
    expect(fail(() => run(empty(), addCmd({ ...link() }), ctx(world, { undo: true })))).toEqual({
      code: 'invalid',
      message: phrase,
    });
  });
});

describe('the restore rule', () => {
  /** A removal of l1 through a, as the log holds it: the inverse is what removedLinks serves. */
  function removed(over: Partial<CanvasLink> = {}, world = worldOf()) {
    const base = { ...empty(), links: [link(over)] };
    const r = run(base, { type: 'link.remove', linkId: 'l1', boardId: 'a' }, ctx(world));
    const inv = r.inverse as Extract<CanvasCommand, { type: 'link.add' }>;
    return { world, removedDoc: r.doc, inv, removedLinks: () => [{ link: inv.link as CanvasLink, via: inv.via }] };
  }

  test('with undo and the removal logged, the logged copy is stored (an extra key is not)', () => {
    const { world, removedDoc, inv, removedLinks } = removed({ state: 'pending', approval: 'admin' });
    const sent = { ...inv, link: { ...inv.link, extra: 'x' } } as CanvasCommand;
    const r = run(removedDoc, sent, ctx(world, { undo: true, removedLinks }));
    expect(r.doc.links).toEqual([link({ state: 'pending', approval: 'admin' })]);
    expect(r.resolved).toEqual({ type: 'link.add', link: link({ state: 'pending', approval: 'admin' }), via: 'from' });
    expect(r.inverse).toEqual({ type: 'link.remove', linkId: 'l1', boardId: 'a' });
  });

  test('refused when the sent link differs from the logged one, or without undo', () => {
    const { world, removedDoc, inv, removedLinks } = removed();
    const phrase = 'a whole link may be sent only by the undo of a removal of link "l1"';
    const withUndo = ctx(world, { undo: true, removedLinks });
    const differ = { ...inv, link: { ...inv.link, decidedBy: stamp(asAgentSelf) } } as CanvasCommand;
    expect(fail(() => run(removedDoc, differ, withUndo))).toEqual({ code: 'invalid', message: phrase });
    const stateChanged = { ...inv, link: { ...inv.link, state: 'rejected' } } as CanvasCommand;
    expect(fail(() => run(removedDoc, stateChanged, withUndo)).code).toBe('invalid');
    expect(fail(() => run(removedDoc, inv, ctx(world, { removedLinks }))).message).toBe(phrase);
    expect(fail(() => run(removedDoc, inv, ctx(world, { undo: true }))).message).toBe(phrase);
  });

  test('a restore through the other end is refused (PR8-F7)', () => {
    const { world, removedDoc, inv, removedLinks } = removed();
    const other = { ...inv, via: 'to' } as CanvasCommand;
    expect(fail(() => run(removedDoc, other, ctx(world, { undo: true, removedLinks })))).toEqual({
      code: 'invalid',
      message: 'a whole link may be sent only by the undo of a removal of link "l1"',
    });
    // Through the end it left by it works.
    expect(run(removedDoc, inv, ctx(world, { undo: true, removedLinks })).doc.links).toHaveLength(1);
  });

  test('a restore of a link whose card is gone succeeds, dangling, and keeps its logged state', () => {
    const { world, removedDoc, inv, removedLinks } = removed();
    world.b = board('b', ['b2']);
    const r = run(removedDoc, inv, ctx(world, { undo: true, removedLinks }));
    expect(r.doc.links).toEqual([link()]);
  });

  test('a restore keeps the duplicate, id and cap checks', () => {
    const { world, inv, removedLinks } = removed();
    const c = ctx(world, { undo: true, removedLinks });
    const twin = { ...empty(), links: [link({ id: 'other' })] };
    expect(fail(() => run(twin, inv, c))).toEqual({
      code: 'conflict',
      message: 'an equal link already exists: "other"',
    });
    const taken = { ...empty(), links: [link({ typeId: 'blocks' })] };
    expect(fail(() => run(taken, inv, c))).toEqual({ code: 'conflict', message: 'link "l1" already exists' });
    const full = {
      ...empty(),
      links: Array.from({ length: MAX_LINKS }, (_, i) => link({ id: `k${i}`, typeId: 'blocks' })),
    };
    expect(fail(() => run(full, inv, c)).message).toBe('a canvas holds at most 500 links');
  });
});

describe('link.decide', () => {
  /** A pending editor-level link l1 asked from a. */
  function pending(world = worldOf()) {
    const { doc } = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    return { world, doc };
  }

  test('moves through active, rejected and pending, and its inverse restores the previous state', () => {
    const { world, doc } = pending();
    const decide = (d: CanvasDoc, state: CanvasLink['state'], c = ctx(world, { now: LATER })) =>
      run(d, { type: 'link.decide', linkId: 'l1', state }, c);
    const approved = decide(doc, 'active');
    expect(approved.doc.links[0]).toMatchObject({ state: 'active', decidedBy: { by: asPerson, at: LATER } });
    expect(approved.inverse).toEqual({ type: 'link.decide', linkId: 'l1', state: 'pending', decidedBy: null });
    const rejected = decide(approved.doc, 'rejected');
    expect(rejected.doc.links[0]?.state).toBe('rejected');
    expect(rejected.inverse).toEqual({
      type: 'link.decide',
      linkId: 'l1',
      state: 'active',
      decidedBy: stamp(asPerson, LATER),
    });
    const reopened = decide(rejected.doc, 'pending');
    expect(reopened.doc.links[0]).toMatchObject({ state: 'pending', decidedBy: null });
  });

  test('refuses a missing link, a link that was active at once, the state it already has, and a bad state', () => {
    const { world, doc } = pending();
    const c = ctx(world);
    const decide = (d: CanvasDoc, linkId: string, state: unknown) =>
      fail(() => run(d, { type: 'link.decide', linkId, state: state as never }, c));
    expect(decide(doc, 'nope', 'active')).toEqual({ code: 'not_found', message: 'link "nope" not found' });
    expect(decide(withLink(world), 'l1', 'rejected')).toEqual({
      code: 'invalid',
      message: 'link "l1" was active at once: there is nothing to decide',
    });
    expect(decide(doc, 'l1', 'pending')).toEqual({ code: 'conflict', message: 'link "l1" is already pending' });
    expect(decide(doc, 'l1', 'done').code).toBe('invalid');
  });

  test('approving a dangling link is refused (PR8-RF2) and rejecting it is not', () => {
    const { world, doc } = pending();
    world.b = board('b', ['b2']);
    expect(fail(() => run(doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world)))).toEqual({
      code: 'invalid',
      message: 'link "l1" can\'t be approved: card "b1" is gone from board "b"',
    });
    delete world.a;
    expect(fail(() => run(doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world))).message).toMatch(
      /can't be approved: .*"a"/,
    );
    expect(run(doc, { type: 'link.decide', linkId: 'l1', state: 'rejected' }, ctx(world)).doc.links[0]?.state).toBe(
      'rejected',
    );
  });

  test('approving without linkBoard fails closed on a new write', () => {
    const { world, doc } = pending();
    const { linkBoard: _l, ...unchecked } = ctx(world);
    expect(fail(() => run(doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, unchecked))).toEqual({
      code: 'invalid',
      message: "link ends can't be checked here",
    });
  });

  test('resolved carries both ends, and a sent ends is ignored (PR8-F27)', () => {
    const { world, doc } = pending();
    const sent = {
      type: 'link.decide',
      linkId: 'l1',
      state: 'active',
      ends: { from: ref('z', 'z'), to: ref('y', 'y') },
    };
    const r = run(doc, sent as CanvasCommand, ctx(world));
    expect(r.resolved).toEqual({
      type: 'link.decide',
      linkId: 'l1',
      state: 'active',
      ends: { from: ref('a', 'a1'), to: ref('b', 'b1') },
      decidedBy: stamp(asPerson),
    });
    // Replay takes the resolved command, ends included, as logged.
    const replayed = run(doc, r.resolved, { ...ctx(world), replay: true, newId: noNewId });
    expect(replayed.doc).toEqual(r.doc);
  });
});

describe('link.remove', () => {
  test("refuses a board that isn't an end, and a missing link", () => {
    const doc = withLink();
    const c = ctx(worldOf());
    expect(fail(() => run(doc, { type: 'link.remove', linkId: 'l1', boardId: 'c' }, c))).toEqual({
      code: 'conflict',
      message: 'link "l1" doesn\'t touch board "c"',
    });
    expect(fail(() => run(doc, { type: 'link.remove', linkId: 'zz', boardId: 'a' }, c))).toEqual({
      code: 'not_found',
      message: 'link "zz" not found',
    });
  });

  test('its inverse restores the whole link through that end', () => {
    const doc = withLink();
    const r = run(doc, { type: 'link.remove', linkId: 'l1', boardId: 'b' }, ctx(worldOf()));
    expect(r.doc.links).toEqual([]);
    expect(r.resolved).toEqual({ type: 'link.remove', linkId: 'l1', boardId: 'b' });
    expect(r.inverse).toEqual({ type: 'link.add', link: doc.links[0], via: 'to' });
  });
});

describe('inverses undo exactly', () => {
  const world = worldOf();

  test('link.add', () => {
    const start = empty();
    const added = run(start, addCmd(), ctx(world));
    expect(run(added.doc, added.inverse!, ctx(world)).doc).toEqual(start);
  });

  test('link.remove, of the last link', () => {
    const start = withLink(world);
    const removed = run(start, { type: 'link.remove', linkId: 'l1', boardId: 'a' }, ctx(world));
    const inv = removed.inverse as Extract<CanvasCommand, { type: 'link.add' }>;
    const back = run(
      removed.doc,
      inv,
      ctx(world, { undo: true, removedLinks: () => [{ link: inv.link as CanvasLink, via: inv.via }] }),
    );
    expect(back.doc).toEqual(start);
  });

  test("link.remove, of a link that isn't last, comes back at the end (order isn't semantic)", () => {
    const first = withLink(world);
    const both = run(first, addCmd({ typeId: 'blocks' }), ctx(world, {}, ['l2'])).doc;
    const removed = run(both, { type: 'link.remove', linkId: 'l1', boardId: 'a' }, ctx(world));
    const inv = removed.inverse as Extract<CanvasCommand, { type: 'link.add' }>;
    const back = run(
      removed.doc,
      inv,
      ctx(world, { undo: true, removedLinks: () => [{ link: inv.link as CanvasLink, via: inv.via }] }),
    );
    expect(back.doc.links.map((l) => l.id)).toEqual(['l2', 'l1']);
    expect([...back.doc.links].sort((a, b) => a.id.localeCompare(b.id))).toEqual(both.links);
  });

  test('link.decide from pending', () => {
    const { doc: start } = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    const decided = run(start, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world));
    expect(run(decided.doc, decided.inverse!, ctx(world)).doc).toEqual(start);
  });

  describe('undoing a decision (M2)', () => {
    const decided = () => {
      const { doc: pending } = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
      const active = run(pending, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world, { now: NOW })).doc;
      const rejected = run(
        active,
        { type: 'link.decide', linkId: 'l1', state: 'rejected' },
        ctx(world, { now: LATER }),
      );
      // What the canvas log holds for l1: both stamps.
      const decidedStamps = () => [
        { state: 'active' as const, decidedBy: stamp(asPerson, NOW) },
        { state: 'rejected' as const, decidedBy: stamp(asPerson, LATER) },
      ];
      return { active, rejected, decidedStamps };
    };
    const undoCtx = (decidedStamps?: ReturnType<typeof decided>['decidedStamps']) =>
      ctx(world, { actor: asAgentSelf, now: LATER, undo: true, ...(decidedStamps ? { decidedStamps } : {}) });

    test('a genuine undo puts back who decided before, never the undoer; redo and replay agree', () => {
      const { rejected, decidedStamps } = decided();
      const undone = run(rejected.doc, rejected.inverse!, undoCtx(decidedStamps));
      expect(undone.doc.links[0]).toMatchObject({ state: 'active', decidedBy: { by: asPerson, at: NOW } });
      const redone = run(undone.doc, undone.inverse!, undoCtx(decidedStamps));
      expect(redone.doc.links[0]).toMatchObject({ state: 'rejected', decidedBy: { by: asPerson, at: LATER } });
      const replayed = run(rejected.doc, undone.resolved, ctx(world, { actor: asAgentSelf, replay: true }));
      expect(replayed.doc.links[0]).toMatchObject({ state: 'active', decidedBy: { by: asPerson, at: NOW } });
    });

    test('a stamp the log does not hold is never taken: the actor is stamped', () => {
      const { rejected, decidedStamps } = decided();
      const forged = (decidedBy: ReturnType<typeof stamp>) => ({ ...rejected.inverse, decidedBy }) as CanvasCommand;
      for (const decidedBy of [stamp(asAgentSelf, NOW), stamp(asPerson, '2026-01-01T00:00:00.000Z')]) {
        const r = run(rejected.doc, forged(decidedBy), undoCtx(decidedStamps));
        expect(r.doc.links[0]?.decidedBy).toEqual(stamp(asAgentSelf, LATER));
      }
      // A genuine stamp, given for the other state: rejecting with the approval's stamp.
      const wrongState = {
        type: 'link.decide',
        linkId: 'l1',
        state: 'active',
        decidedBy: stamp(asPerson, LATER),
      } as CanvasCommand;
      const mixed = run(rejected.doc, wrongState, undoCtx(decidedStamps));
      expect(mixed.doc.links[0]?.decidedBy).toEqual(stamp(asAgentSelf, LATER));
      // No log to check against: the same.
      const unchecked = run(rejected.doc, rejected.inverse!, undoCtx());
      expect(unchecked.doc.links[0]?.decidedBy).toEqual(stamp(asAgentSelf, LATER));
      // Without the undo flag a sent stamp is ignored too.
      const plain = run(
        rejected.doc,
        forged(stamp(asPerson, NOW)),
        ctx(world, { actor: asAgentSelf, now: LATER, decidedStamps }),
      );
      expect(plain.doc.links[0]?.decidedBy).toEqual(stamp(asAgentSelf, LATER));
    });
  });
});

describe('replay', () => {
  test('of resolved gives the same doc and skips the existence, consent, role and duplicate checks', () => {
    const world = worldOf();
    const steps: CanvasCommand[] = [
      addCmd(),
      { type: 'link.decide', linkId: 'l1', state: 'rejected' },
      { type: 'link.remove', linkId: 'l1', boardId: 'a' },
    ];
    let live = empty();
    let replayed = empty();
    // A replay is made with the logged entry's actor and time: a decision's stamp comes from them.
    const replayCtx: CanvasApplyContext = {
      actor: asPerson,
      now: NOW,
      boardCount: 0,
      boards: [],
      lanesOf: () => null,
      newId: noNewId,
      replay: true,
    };
    // l1 is asked pending so that it can be decided.
    const asked = ctx(world, { mayWrite: (id) => id !== 'b' });
    for (const step of steps) {
      const r = run(live, step, asked);
      live = r.doc;
      replayed = run(replayed, r.resolved, replayCtx).doc;
      expect(replayed).toEqual(live);
    }
  });

  test('accepts a duplicate and an end that is gone, as logged', () => {
    const doc = docWith(link());
    const again = { type: 'link.add', link: link({ id: 'l2' }), via: 'from' } as CanvasCommand;
    const r = run(doc, again, { ...ctx({}), replay: true, newId: noNewId });
    expect(r.doc.links.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  test('still refuses a shape that validateCanvasDoc refuses', () => {
    const bad = { type: 'link.add', link: link({ typeId: 'owns' }), via: 'from' } as CanvasCommand;
    expect(fail(() => run(empty(), bad, { ...ctx({}), replay: true, newId: noNewId })).code).toBe('invalid');
  });
});

describe('resolveLink', () => {
  const l = link();
  const lookup = (world: Record<Id, Board>) => (id: Id) => (Object.hasOwn(world, id) ? world[id] : undefined);

  test('reports card-gone and board-gone and never throws (PR8-RF2)', () => {
    const world = worldOf();
    const whole = resolveLink(l, lookup(world));
    expect(whole.dangling).toBe(false);
    expect(whole.from).toMatchObject({ kind: 'card' });
    expect(whole.to).toMatchObject({ kind: 'card' });

    const deleted = applyCommand(
      world.b!,
      { type: 'card.delete', cardId: 'b1' },
      { actor: asPerson, now: NOW, newId: noNewId },
    );
    const gone = resolveLink(l, lookup({ ...world, b: deleted.board }));
    expect(gone.to).toEqual({ kind: 'card-gone', boardId: 'b', cardId: 'b1' });
    expect(gone.from).toMatchObject({ kind: 'card' });
    expect(gone.dangling).toBe(true);

    const missing = resolveLink(l, lookup({ a: world.a! }));
    expect(missing.to).toEqual({ kind: 'board-gone', boardId: 'b', cardId: 'b1' });
    expect(missing.dangling).toBe(true);
    expect(resolveLink(l, () => undefined).from).toEqual({ kind: 'board-gone', boardId: 'a', cardId: 'a1' });

    // Undoing the deletion makes it whole again, with no change to the link.
    const restored = applyCommand(deleted.board, deleted.inverse!, { actor: asPerson, now: NOW, newId: noNewId });
    expect(resolveLink(l, lookup({ ...world, b: restored.board })).dangling).toBe(false);
  });
});

describe('at most one live link per type and ends (call 12)', () => {
  const world = worldOf();
  const asked = () => ctx(world, { mayWrite: (id) => id !== 'b' }, ['l2', 'l3']);
  const live = (state: CanvasLink['state']) =>
    link({ id: 'l1', state, approval: 'editor', decidedBy: state === 'pending' ? null : stamp(asPerson) });
  const twinMessage = (id: string) => ({ code: 'conflict', message: `an equal link already exists: "${id}"` });

  test('reopening a rejected link while a pending twin exists is refused', () => {
    const doc = docWith(live('rejected'), link({ id: 'l2', state: 'pending', approval: 'editor' }));
    expect(fail(() => run(doc, { type: 'link.decide', linkId: 'l1', state: 'pending' }, ctx(world)))).toEqual(
      twinMessage('l2'),
    );
  });

  test('approving while an active twin exists is refused, and rejecting is not', () => {
    const doc = docWith(live('pending'), link({ id: 'l2' }));
    expect(fail(() => run(doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world)))).toEqual(
      twinMessage('l2'),
    );
    expect(run(doc, { type: 'link.decide', linkId: 'l1', state: 'rejected' }, ctx(world)).doc.links[0]?.state).toBe(
      'rejected',
    );
  });

  test('a rejected link is restorable while a pending twin exists, and a live one is not', () => {
    const restore = (state: CanvasLink['state']) => {
      const gone = live(state);
      const cmd = { type: 'link.add', link: gone, via: 'from' } as CanvasCommand;
      const base = docWith(link({ id: 'l2', state: 'pending', approval: 'editor' }));
      return () => run(base, cmd, ctx(world, { undo: true, removedLinks: () => [{ link: gone, via: 'from' }] }));
    };
    expect(restore('rejected')().doc.links.map((l) => l.id)).toEqual(['l2', 'l1']);
    expect(fail(restore('pending'))).toEqual(twinMessage('l2'));
  });

  test('a link is not its own twin when decided', () => {
    const doc = docWith(live('pending'));
    expect(run(doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, asked()).doc.links[0]?.state).toBe(
      'active',
    );
  });
});

describe('replaying a decision beside an equal live link', () => {
  test('is not refused as a twin, since a replay never refuses a logged change', () => {
    const doc = docWith(
      link({ id: 'l1', state: 'pending', approval: 'editor' }),
      link({ id: 'l2', state: 'active', approval: null }),
    );
    const decide: CanvasCommand = { type: 'link.decide', linkId: 'l1', state: 'active' };
    const replay = { ...ctx({}), replay: true, newId: noNewId };
    expect(fail(() => run(doc, decide, ctx(worldOf()))).code).toBe('conflict');
    expect(run(doc, decide, replay).doc.links.map((l) => l.state)).toEqual(['active', 'active']);
  });
});

describe('link meaning', () => {
  test('built-in types read both ways', () => {
    const [blocks, needs, relates] = DEFAULT_RELATION_TYPES as [RelationTypeDef, RelationTypeDef, RelationTypeDef];
    expect(relationPhrase(blocks, 'from')).toBe('Blocks');
    expect(relationPhrase(blocks, 'to')).toBe('Blocked by');
    expect(relationPhrase(needs, 'to')).toBe('Needed by');
    expect(relationPhrase(relates, 'to')).toBe('Relates to');
  });
  test('a custom type without an inverse uses its own name', () => {
    expect(inverseNameOf({ id: 'dep', name: 'Depends on' })).toBe('Depends on');
  });
  test('a renamed built-in falls back to its own name; an explicit inverse wins', () => {
    expect(inverseNameOf({ id: 'blocks', name: 'Stops' })).toBe('Stops');
    expect(inverseNameOf({ id: 'blocks', name: 'Stops', inverse: '  ' })).toBe('Stops');
    expect(inverseNameOf({ id: 'dep', name: 'Depends on', inverse: 'Depended on by' })).toBe('Depended on by');
  });
  test('only an explicit or default built-in inverse counts as an inverse', () => {
    const [blocks, , relates] = DEFAULT_RELATION_TYPES as [RelationTypeDef, RelationTypeDef, RelationTypeDef];
    expect(hasInverse(blocks)).toBe(true);
    expect(hasInverse({ id: 'blocks', name: 'Stops' })).toBe(false);
    expect(hasInverse({ id: 'dep', name: 'Depends on' })).toBe(false);
    expect(hasInverse({ id: 'dep', name: 'Depends on', inverse: '  ' })).toBe(false);
    expect(hasInverse({ id: 'dep', name: 'Depends on', inverse: 'Needed for' })).toBe(true);
    expect(isSymmetric(relates)).toBe(true);
    expect(isSymmetric(blocks)).toBe(false);
    expect(isSymmetric({ id: 'dep', name: 'Depends on' })).toBe(false);
    expect(isSymmetric({ id: 'pair', name: 'Pairs with', inverse: 'Pairs with' })).toBe(true);
  });
  test('without an inverse the target reads the sentence with the other card as subject', () => {
    const dep = { id: 'dep', name: 'Depends on' };
    expect(relationReading(dep, 'from', 'B')).toBe('Depends on B');
    expect(relationReading(dep, 'to', 'A')).toBe('A depends on this card');
    expect(relationReading({ ...dep, inverse: 'Needed for' }, 'to', 'A')).toBe('Needed for A');
    expect(relationReading(DEFAULT_RELATION_TYPES[0] as RelationTypeDef, 'to', 'A')).toBe('Blocked by A');
  });
  test('a link reads as a sentence and labels its line', () => {
    const blocks = DEFAULT_RELATION_TYPES[0] as RelationTypeDef;
    expect(linkSentence(blocks, 'B', 'A')).toBe('B blocks A');
    expect(edgeLabel(blocks, true)).toBe('blocks (pending)');
    expect(edgeLabel(blocks, false)).toBe('blocks');
  });
  test('LINK_TYPES carry the inverse names', () => {
    expect(inverseNameOf(LINK_TYPES[0] as RelationTypeDef)).toBe('Blocked by');
    expect(LINK_TYPES.map((t) => t.inverse)).toEqual(['Blocked by', 'Needed by', 'Relates to']);
  });
});

describe('link.reverse', () => {
  type Reverse = Extract<CanvasCommand, { type: 'link.reverse' }>;
  const reverse = (via: 'from' | 'to' = 'from', linkId = 'l1'): CanvasCommand => ({
    type: 'link.reverse',
    linkId,
    via,
  });
  /** What the canvas log serves for l1 after these applied reversals: each result and each inverse. */
  const logOf =
    (...steps: { resolved: CanvasCommand; inverse: CanvasCommand | null }[]) =>
    () =>
      steps.flatMap(({ resolved, inverse }) =>
        [resolved, inverse].map((c) => {
          const r = c as Reverse;
          return { expected: r.expected as CanvasLink, link: r.link as CanvasLink, via: r.via };
        }),
      );
  const swapped = (l: CanvasLink) => ({ ...l, from: l.to, to: l.from });
  const conflict = { code: 'conflict', message: 'link "l1" changed since it was reversed' };

  test('an editor of both boards reverses an active link and it stays active', () => {
    const doc = withLink();
    const before = doc.links[0]!;
    const r = run(doc, reverse('from'), ctx(worldOf(), { now: LATER }));
    const after = { ...swapped(before), createdBy: stamp(asPerson, LATER) };
    expect(r.doc.links).toEqual([after]);
    expect(r.doc.links[0]).toMatchObject({ id: 'l1', state: 'active', approval: null, askedFrom: 'from' });
    // Logged once, with the link as it was and as it is; its inverse puts the first back through the other end.
    expect(r.resolved).toEqual({ type: 'link.reverse', linkId: 'l1', via: 'from', expected: before, link: after });
    expect(r.inverse).toEqual({ type: 'link.reverse', linkId: 'l1', via: 'to', expected: after, link: before });
  });

  test('reversing towards a board with incomingLinks "admin" makes the link pending there', () => {
    const world = worldOf();
    world.a = board('a', ['a1', 'a2'], { incomingLinks: 'admin' });
    const doc = withLink(world);
    // Asked from b, which becomes the source; a now consents.
    const r = run(doc, reverse('from'), ctx(world, { mayWrite: (id) => id !== 'a' }));
    expect(r.doc.links[0]).toMatchObject({
      from: ref('b', 'b1'),
      to: ref('a', 'a1'),
      state: 'pending',
      approval: 'admin',
      askedFrom: 'from',
      decidedBy: null,
    });
    // Asked through the end that becomes the target, the other end consents.
    const world2 = worldOf();
    const r2 = run(withLink(world2), reverse('to'), ctx(world2, { mayWrite: (id) => id !== 'b' }));
    expect(r2.doc.links[0]).toMatchObject({
      from: ref('b', 'b1'),
      state: 'pending',
      approval: 'editor',
      askedFrom: 'to',
    });
  });

  test('undo restores the original link with its state and decider', () => {
    const world = worldOf();
    const { doc: pending } = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    const decided = run(pending, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world)).doc;
    const original = decided.links[0]!;
    expect(original).toMatchObject({ state: 'active', approval: 'editor', decidedBy: stamp(asPerson) });
    const reversed = run(decided, reverse('to'), ctx(world, { now: LATER }));
    expect(reversed.doc.links[0]).toMatchObject({ state: 'active', approval: null, decidedBy: null });

    const undoCtx = ctx(world, { actor: asAgentSelf, now: LATER, undo: true, reversedLinks: logOf(reversed) });
    const undone = run(reversed.doc, reversed.inverse!, undoCtx);
    expect(undone.doc.links).toEqual([original]);
    // Redo brings the reversal back as it was, and replay agrees with both.
    const redone = run(undone.doc, undone.inverse!, ctx(world, { undo: true, reversedLinks: logOf(reversed, undone) }));
    expect(redone.doc.links).toEqual(reversed.doc.links);
    const replay = { ...ctx({}), replay: true, newId: noNewId };
    expect(run(decided, reversed.resolved, replay).doc).toEqual(reversed.doc);
    expect(run(reversed.doc, undone.resolved, replay).doc).toEqual(undone.doc);
  });

  test('undo after the other board decided the reversed link is refused', () => {
    const world = worldOf();
    const doc = withLink(world);
    const reversed = run(doc, reverse('from'), ctx(world, { mayWrite: (id) => id !== 'a' }));
    expect(reversed.doc.links[0]?.state).toBe('pending');
    const approved = run(reversed.doc, { type: 'link.decide', linkId: 'l1', state: 'active' }, ctx(world)).doc;
    const undo = ctx(world, { undo: true, reversedLinks: logOf(reversed) });
    expect(fail(() => run(approved, reversed.inverse!, undo))).toEqual(conflict);
    expect(approved.links[0]).toMatchObject({ from: ref('b', 'b1'), state: 'active' });
    // Removed since: refused the same way.
    const removed = run(reversed.doc, { type: 'link.remove', linkId: 'l1', boardId: 'b' }, ctx(world)).doc;
    expect(fail(() => run(removed, reversed.inverse!, undo))).toEqual(conflict);
  });

  test('a put-back is taken only as the undo of a logged reversal, through the end it names', () => {
    const world = worldOf();
    const reversed = run(withLink(world), reverse('from'), ctx(world));
    const inv = reversed.inverse as Reverse;
    const invalid = {
      code: 'invalid',
      message: 'a reversed link may be put back only by the undo of its reversal (link "l1")',
    };
    const log = logOf(reversed);
    expect(fail(() => run(reversed.doc, inv, ctx(world, { reversedLinks: log })))).toEqual(invalid);
    expect(fail(() => run(reversed.doc, inv, ctx(world, { undo: true })))).toEqual(invalid);
    const otherEnd = { ...inv, via: 'from' } as CanvasCommand;
    expect(fail(() => run(reversed.doc, otherEnd, ctx(world, { undo: true, reversedLinks: log })))).toEqual(invalid);
    const forged = { ...inv, link: { ...(inv.link as CanvasLink), state: 'pending', approval: 'admin' } };
    expect(
      fail(() => run(reversed.doc, forged as CanvasCommand, ctx(world, { undo: true, reversedLinks: log }))),
    ).toEqual(invalid);
  });

  test('reversing into a live opposite twin is refused', () => {
    const opposite = (state: CanvasLink['state']) =>
      link({
        id: 'l2',
        from: ref('b', 'b1'),
        to: ref('a', 'a1'),
        state,
        approval: state === 'active' ? null : 'editor',
        decidedBy: state === 'rejected' ? stamp(asPerson) : null,
      });
    expect(fail(() => run(docWith(link(), opposite('active')), reverse(), ctx(worldOf())))).toEqual({
      code: 'conflict',
      message: 'an equal link already exists: "l2"',
    });
    expect(fail(() => run(docWith(link(), opposite('pending')), reverse(), ctx(worldOf()))).code).toBe('conflict');
    // A rejected one is not live.
    expect(run(docWith(link(), opposite('rejected')), reverse(), ctx(worldOf())).doc.links[0]?.from).toEqual(
      ref('b', 'b1'),
    );
  });

  test('refuses a missing link, a rejected link, a bad via, and an end that is gone', () => {
    expect(fail(() => run(withLink(), reverse('from', 'nope'), ctx(worldOf())))).toEqual({
      code: 'not_found',
      message: 'link "nope" not found',
    });
    const rejected = docWith(link({ state: 'rejected', approval: 'editor', decidedBy: stamp(asPerson) }));
    expect(fail(() => run(rejected, reverse(), ctx(worldOf())))).toEqual({
      code: 'invalid',
      message: 'link "l1" was rejected: there is nothing to reverse',
    });
    const badVia = { type: 'link.reverse', linkId: 'l1', via: 'x' } as unknown as CanvasCommand;
    expect(fail(() => run(withLink(), badVia, ctx(worldOf()))).code).toBe('invalid');
    const world = worldOf();
    const doc = withLink(world);
    world.b = board('b', ['b2']);
    expect(fail(() => run(doc, reverse(), ctx(world)))).toEqual({
      code: 'not_found',
      message: 'card "b1" is not on board "b"',
    });
  });
});

describe('link.retype', () => {
  type Retype = Extract<CanvasCommand, { type: 'link.retype' }>;
  const retype = (typeId = 'blocks', via: 'from' | 'to' = 'from', linkId = 'l1'): CanvasCommand => ({
    type: 'link.retype',
    linkId,
    typeId,
    via,
  });
  const logOf =
    (...steps: { resolved: CanvasCommand; inverse: CanvasCommand | null }[]) =>
    () =>
      steps.flatMap(({ resolved, inverse }) =>
        [resolved, inverse].map((c) => {
          const r = c as Retype;
          return { expected: r.expected as CanvasLink, link: r.link as CanvasLink, via: r.via };
        }),
      );
  const conflict = { code: 'conflict', message: 'link "l1" changed since it was retyped' };

  test('an editor of both boards retypes an active link and it stays active and in place', () => {
    const doc = withLink();
    const before = doc.links[0]!;
    const r = run(doc, retype('blocks'), ctx(worldOf(), { now: LATER }));
    const after = { ...before, typeId: 'blocks', createdBy: stamp(asPerson, LATER) };
    expect(r.doc.links).toEqual([after]);
    expect(r.resolved).toEqual({
      type: 'link.retype',
      linkId: 'l1',
      typeId: 'blocks',
      via: 'from',
      expected: before,
      link: after,
    });
    expect(r.inverse).toEqual({
      type: 'link.retype',
      linkId: 'l1',
      typeId: before.typeId,
      via: 'from',
      expected: after,
      link: before,
    });
  });

  test('link.retype re-asks consent: an editor of one end only leaves it pending', () => {
    const world = worldOf();
    world.b = board('b', ['b1', 'b2', 'b3'], { incomingLinks: 'admin' });
    const r = run(withLink(world), retype('blocks'), ctx(world, { mayWrite: (id) => id !== 'b' }));
    expect(r.doc.links[0]).toMatchObject({ typeId: 'blocks', state: 'pending', approval: 'admin', decidedBy: null });
  });

  test('retype to the same type, an unknown type or a rejected link is invalid; a twin is a conflict', () => {
    const doc = withLink();
    const same = doc.links[0]!.typeId;
    expect(fail(() => run(doc, retype(same), ctx(worldOf())))).toEqual({
      code: 'invalid',
      message: `link "l1" already has type "${same}"`,
    });
    expect(fail(() => run(doc, retype('nope'), ctx(worldOf())))).toEqual({
      code: 'invalid',
      message: 'link type "nope" is not known',
    });
    const rejected = docWith(link({ state: 'rejected', approval: 'editor', decidedBy: stamp(asPerson) }));
    expect(fail(() => run(rejected, retype(), ctx(worldOf())))).toEqual({
      code: 'invalid',
      message: 'link "l1" was rejected: there is nothing to retype',
    });
    expect(fail(() => run(doc, retype('blocks', 'from', 'nope'), ctx(worldOf()))).code).toBe('not_found');
    const twin = link({ id: 'l2', typeId: 'blocks' });
    expect(fail(() => run(docWith(link(), twin), retype('blocks'), ctx(worldOf()))).code).toBe('conflict');
  });

  test('undo restores the old link; a put-back must be logged; replay agrees', () => {
    const world = worldOf();
    const doc = withLink(world);
    const original = doc.links[0]!;
    const done = run(doc, retype('blocks'), ctx(world, { now: LATER }));
    const undo = ctx(world, { undo: true, retypedLinks: logOf(done) });
    const undone = run(done.doc, done.inverse!, undo);
    expect(undone.doc.links).toEqual([original]);
    const redone = run(undone.doc, undone.inverse!, ctx(world, { undo: true, retypedLinks: logOf(done, undone) }));
    expect(redone.doc.links).toEqual(done.doc.links);
    const replay = { ...ctx({}), replay: true, newId: noNewId };
    expect(run(doc, done.resolved, replay).doc).toEqual(done.doc);
    const invalid = {
      code: 'invalid',
      message: 'a retyped link may be put back only by the undo of its retyping (link "l1")',
    };
    expect(fail(() => run(done.doc, done.inverse!, ctx(world, { undo: true })))).toEqual(invalid);
    expect(fail(() => run(done.doc, done.inverse!, ctx(world, { retypedLinks: logOf(done) })))).toEqual(invalid);
    // Changed since: refused.
    const decided = { ...done.doc, links: [{ ...done.doc.links[0]!, state: 'rejected' as const }] };
    expect(fail(() => run(decided, done.inverse!, undo))).toEqual(conflict);
  });
});

describe('a put-back asks consent again (#37)', () => {
  type Rewrite = Extract<CanvasCommand, { type: 'link.reverse' | 'link.retype' }>;
  /** What the canvas log serves for l1 after these applied steps: each result and each inverse. */
  const logOf =
    (...steps: { resolved: CanvasCommand; inverse: CanvasCommand | null; by?: LoggedBy }[]) =>
    () =>
      steps.flatMap(({ resolved, inverse, by }) =>
        [resolved, inverse].map((c) => {
          const r = c as Rewrite;
          return { expected: r.expected as CanvasLink, link: r.link as CanvasLink, via: r.via, ...(by ? { by } : {}) };
        }),
      );
  /** Ann: an editor of a only, signed in as u-ann. */
  const ann = { actor: asAgentSelf, principal: 'u-ann', now: LATER, mayWrite: (id: Id) => id !== 'b' };
  const byAnn: LoggedBy = { actor: asAgentSelf, principal: 'u-ann' };
  const byErin: LoggedBy = { actor: asPerson, principal: 'u-erin' };

  /** An active l1 from a1 to b1 removed through a by an editor of both; `restore` is its logged undo. */
  function removedActive(world = worldOf()) {
    const r = run(withLink(world), { type: 'link.remove', linkId: 'l1', boardId: 'a' }, ctx(world));
    const restore = r.inverse as Extract<CanvasCommand, { type: 'link.add' }>;
    return { world, doc: r.doc, restore, removedLinks: () => [{ link: restore.link as CanvasLink, via: restore.via }] };
  }

  test("a restore by an editor of one end only comes back pending at the other board's level", () => {
    const { world, doc, restore, removedLinks } = removedActive();
    const r = run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks }));
    expect(r.doc.links).toEqual([
      link({
        state: 'pending',
        approval: 'editor',
        askedFrom: 'from',
        createdBy: stamp(asAgentSelf, LATER),
        decidedBy: null,
      }),
    ]);
    // Logged as stored, so replay agrees.
    const replay = { ...ctx({}), replay: true, newId: noNewId };
    expect(run(doc, r.resolved, replay).doc).toEqual(r.doc);
    // The admin level is copied.
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'admin' });
    const admin = run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks }));
    expect(admin.doc.links[0]).toMatchObject({ state: 'pending', approval: 'admin' });
  });

  test('a restore stays as logged for an editor of both ends, towards an open board, and when not active', () => {
    const { world, doc, restore, removedLinks } = removedActive();
    expect(run(doc, restore, ctx(world, { undo: true, removedLinks })).doc.links).toEqual([link()]);
    world.b = board('b', ['b1', 'b2'], { incomingLinks: 'open' });
    expect(run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks })).doc.links).toEqual([link()]);
    // A pending or rejected link comes back as it was: nothing becomes active.
    for (const over of [
      { state: 'pending', approval: 'admin' },
      { state: 'rejected', approval: 'editor', decidedBy: stamp(asPerson) },
    ] as Partial<CanvasLink>[]) {
      const base = { ...empty(), links: [link(over)] };
      const removed = run(base, { type: 'link.remove', linkId: 'l1', boardId: 'a' }, ctx(worldOf()));
      const inv = removed.inverse as Extract<CanvasCommand, { type: 'link.add' }>;
      const logged = () => [{ link: inv.link as CanvasLink, via: inv.via }];
      const back = run(removed.doc, inv, ctx(worldOf(), { ...ann, undo: true, removedLinks: logged }));
      expect(back.doc.links).toEqual([link(over)]);
    }
  });

  test("the sender's own step is put back as logged; another's is asked again, judged by principal", () => {
    const { world, doc, restore } = removedActive();
    const logged = (by: LoggedBy) => () => [{ link: restore.link as CanvasLink, via: restore.via, by }];
    // Ann removed Erin's active link herself: her undo brings it back active, though she writes a only.
    const own = run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks: logged(byAnn) }));
    expect(own.doc.links).toEqual([link()]);
    // Erin's removal: Ann's restore waits for b.
    const other = run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks: logged(byErin) }));
    expect(other.doc.links[0]).toMatchObject({ state: 'pending', approval: 'editor' });
    // The same actor named under another login is not the same person.
    const named = run(
      doc,
      restore,
      ctx(world, { ...ann, undo: true, removedLinks: logged({ ...byErin, actor: asAgentSelf }) }),
    );
    expect(named.doc.links[0]).toMatchObject({ state: 'pending' });
    // Without login the actor decides.
    const { principal: _, ...noLogin } = ann;
    const loginOff = run(
      doc,
      restore,
      ctx(world, { ...noLogin, undo: true, removedLinks: logged({ actor: asAgentSelf }) }),
    );
    expect(loginOff.doc.links).toEqual([link()]);
  });

  test("the undo of one's own reversal of another person's active link puts it back active", () => {
    const world = worldOf();
    // Ann reverses Erin's active link through a: b must consent, so it waits.
    const reversed = run(withLink(world), { type: 'link.reverse', linkId: 'l1', via: 'to' }, ctx(world, ann));
    expect(reversed.doc.links[0]).toMatchObject({ state: 'pending', approval: 'editor' });
    // Her own undo puts Erin's active link back exactly.
    const log = logOf({ ...reversed, by: byAnn });
    const undone = run(reversed.doc, reversed.inverse!, ctx(world, { ...ann, undo: true, reversedLinks: log }));
    expect(undone.doc.links).toEqual(withLink(world).links);
  });

  test('a restore towards a board that is gone comes back pending', () => {
    const { world, doc, restore, removedLinks } = removedActive();
    delete world.b;
    const r = run(doc, restore, ctx(world, { ...ann, undo: true, removedLinks }));
    expect(r.doc.links[0]).toMatchObject({ state: 'pending', approval: 'editor' });
  });

  test("a redo of another person's reversal by an editor of one end only comes back pending", () => {
    const world = worldOf();
    // Erin, an editor of both, reverses a1→b1 through a (the end it will point to) and undoes it.
    const reversed = run(withLink(world), { type: 'link.reverse', linkId: 'l1', via: 'to' }, ctx(world));
    expect(reversed.doc.links[0]).toMatchObject({ from: ref('b', 'b1'), state: 'active' });
    const undone = run(reversed.doc, reversed.inverse!, ctx(world, { undo: true, reversedLinks: logOf(reversed) }));
    // Ann sends the logged redo through a.
    const log = logOf(reversed, undone);
    const redone = run(undone.doc, undone.inverse!, ctx(world, { ...ann, undo: true, reversedLinks: log }));
    expect(redone.doc.links[0]).toMatchObject({
      from: ref('b', 'b1'),
      to: ref('a', 'a1'),
      state: 'pending',
      approval: 'editor',
      askedFrom: 'to',
      createdBy: stamp(asAgentSelf, LATER),
      decidedBy: null,
    });
    // Logged as stored: replay agrees, and Ann's own undo of it is taken.
    const replay = { ...ctx({}), replay: true, newId: noNewId };
    expect(run(undone.doc, redone.resolved, replay).doc).toEqual(redone.doc);
    const back = run(
      redone.doc,
      redone.inverse!,
      ctx(world, { ...ann, undo: true, reversedLinks: logOf(reversed, undone, { ...redone, by: byAnn }) }),
    );
    expect(back.doc.links).toEqual(undone.doc.links);
    // An editor of both redoes it as logged.
    const erin = run(undone.doc, undone.inverse!, ctx(world, { undo: true, reversedLinks: log }));
    expect(erin.doc.links).toEqual(reversed.doc.links);
  });

  test("a redo of another person's retyping that made a pending link active comes back pending", () => {
    const world = worldOf();
    const { doc: pending } = run(empty(), addCmd(), ctx(world, { mayWrite: (id) => id !== 'b' }));
    const retype = { type: 'link.retype', linkId: 'l1', typeId: 'blocks', via: 'from' } as CanvasCommand;
    // Erin, an editor of both, retypes it: the new ask is active at once.
    const done = run(pending, retype, ctx(world));
    expect(done.doc.links[0]).toMatchObject({ typeId: 'blocks', state: 'active' });
    const undone = run(done.doc, done.inverse!, ctx(world, { undo: true, retypedLinks: logOf(done) }));
    expect(undone.doc.links[0]).toMatchObject({ typeId: 'needs', state: 'pending' });
    const redone = run(
      undone.doc,
      undone.inverse!,
      ctx(world, { ...ann, undo: true, retypedLinks: logOf(done, undone) }),
    );
    expect(redone.doc.links[0]).toMatchObject({ typeId: 'blocks', state: 'pending', approval: 'editor' });
  });
});
