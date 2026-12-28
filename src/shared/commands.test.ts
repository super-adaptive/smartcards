import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { GAP } from './layout';
import { asAgentFor, asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, Command } from './types';
import { validateBoard } from './validate';

const asPersonCtx = (n = 0): ApplyContext => ({ actor: asPerson, ...ctx(n) });
const noNewId = (actor: Actor = asPerson, n = 0): ApplyContext => ({
  actor,
  now: ctx(n).now,
  newId: () => {
    throw new Error('newId must not be called when re-applying');
  },
});

function boardWith(...cards: Partial<Parameters<typeof cardFixture>[0]>[]): Board {
  const b = makeBoard();
  b.cards = cards.map((c) => cardFixture(c));
  return b;
}

function expectError(fn: () => unknown, code: CommandError['code']) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).code).toBe(code);
    return;
  }
  throw new Error(`expected CommandError(${code})`);
}

describe('applyCommand', () => {
  test('card.create fills id, position, defaults and provenance', () => {
    const r = applyCommand(
      makeBoard(),
      { type: 'card.create', card: { laneId: 'lane-a', title: 'NOVA → CKB' } },
      { actor: asAgentFor, ...ctx() },
    );
    const c = r.board.cards[0]!;
    expect(c).toMatchObject({
      id: 'id-1',
      statusId: 'not-started',
      zoneId: 'must',
      x: GAP,
      y: GAP,
      priority: null,
      createdBy: { by: asAgentFor, at: '2026-10-28T20:00:00.000Z' },
    });
    expect(r.resolved).toEqual({
      type: 'card.create',
      card: expect.objectContaining({ id: 'id-1', x: GAP, y: GAP, zoneId: 'must' }),
    });
    expect(r.inverse).toEqual({ type: 'card.delete', cardId: 'id-1' });
  });

  test('card.create derives the zone from x and rejects an unknown lane', () => {
    const r = applyCommand(
      makeBoard(),
      { type: 'card.create', card: { laneId: 'lane-a', title: 'T', x: 950, y: 40 } },
      asPersonCtx(),
    );
    expect(r.board.cards[0]).toMatchObject({ zoneId: 'nice', x: 950, y: 40 });
    expectError(
      () => applyCommand(makeBoard(), { type: 'card.create', card: { laneId: 'nope', title: 'T' } }, asPersonCtx()),
      'not_found',
    );
  });

  test('re-applying the resolved command reproduces the same board', () => {
    const start = boardWith({ id: 'c1' });
    const commands: Command[] = [
      { type: 'card.create', card: { laneId: 'lane-a', title: 'New', relatedTo: ['c1'] } },
      { type: 'note.add', cardId: 'c1', text: 'hello' },
      { type: 'relation.add', relation: { typeId: 'blocks', from: 'c1', to: 'id-1' } },
      { type: 'card.toggleDone', cardId: 'c1' },
      { type: 'card.move', cardId: 'id-1', laneId: 'lane-b', zoneId: 'nice', x: 910, y: 30 },
      { type: 'valueCard.add', laneId: 'lane-a', valueCard: { title: 'Goal' } },
      { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } },
    ];
    let live = start;
    let replay = start;
    const c = asPersonCtx();
    for (const cmd of commands) {
      const r = applyCommand(live, cmd, c);
      live = r.board;
      replay = applyCommand(replay, r.resolved, noNewId()).board;
    }
    expect(replay).toEqual(live);
  });

  test('malformed commands become CommandError(invalid), never another error', () => {
    const b = boardWith({ id: 'c1' });
    const bad: [unknown, string][] = [
      [{ type: 'card.update', cardId: 'c1' }, 'malformed command'],
      [{ type: 'card.explode' }, 'malformed command: unknown type "card.explode"'],
      [null, 'malformed command'],
      ['card.delete', 'malformed command'],
      [{ type: 'card.create' }, 'malformed command'],
      [{ type: 'card.update', cardId: 'c1', patch: { title: 5 } }, 'title must be a non-empty string'],
    ];
    for (const [cmd, message] of bad) {
      try {
        applyCommand(b, cmd as Command, asPersonCtx());
        throw new Error('expected CommandError');
      } catch (e) {
        expect(e).toBeInstanceOf(CommandError);
        expect((e as CommandError).code).toBe('invalid');
        expect((e as CommandError).message).toContain(message);
      }
    }
  });

  test('applyCommand never mutates its input', () => {
    const b = boardWith({ id: 'c1' });
    const before = structuredClone(b);
    applyCommand(b, { type: 'card.update', cardId: 'c1', patch: { title: 'X' } }, asPersonCtx());
    applyCommand(b, { type: 'card.delete', cardId: 'c1' }, asPersonCtx());
    expect(b).toEqual(before);
  });

  test('card.setStatus records previousStatusId; inverse restores old status', () => {
    const r = applyCommand(
      boardWith({ id: 'c1' }),
      { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' },
      asPersonCtx(1),
    );
    expect(r.board.cards[0]).toMatchObject({
      statusId: 'blocked',
      previousStatusId: 'not-started',
      updatedAt: '2026-10-28T20:00:01.000Z',
    });
    expect(r.inverse).toEqual({ type: 'card.setStatus', cardId: 'c1', statusId: 'not-started' });
    const undone = applyCommand(r.board, r.inverse!, asPersonCtx());
    expect(undone.board.cards[0]!.statusId).toBe('not-started');
  });

  test('card.toggleDone: open → done, done → previous, done without previous → first status', () => {
    const open = applyCommand(
      boardWith({ id: 'c1', statusId: 'in-progress' }),
      { type: 'card.toggleDone', cardId: 'c1' },
      asPersonCtx(),
    );
    expect(open.board.cards[0]).toMatchObject({ statusId: 'done', previousStatusId: 'in-progress' });
    expect(open.inverse).toEqual({ type: 'card.setStatus', cardId: 'c1', statusId: 'in-progress' });

    const back = applyCommand(open.board, { type: 'card.toggleDone', cardId: 'c1' }, asPersonCtx());
    expect(back.board.cards[0]!.statusId).toBe('in-progress');

    const noPrev = applyCommand(
      boardWith({ id: 'c1', statusId: 'done', previousStatusId: null }),
      { type: 'card.toggleDone', cardId: 'c1' },
      asPersonCtx(),
    );
    expect(noPrev.board.cards[0]!.statusId).toBe('not-started');
  });

  test('inverse of card.update only touches patched fields', () => {
    const b = boardWith({ id: 'c1', title: 'Old', description: 'first' });
    const mine = applyCommand(b, { type: 'card.update', cardId: 'c1', patch: { title: 'Mine' } }, asPersonCtx());
    expect(mine.inverse).toEqual({ type: 'card.update', cardId: 'c1', patch: { title: 'Old' } });
    const agent = applyCommand(
      mine.board,
      { type: 'card.update', cardId: 'c1', patch: { description: 'agent edit' } },
      { actor: asAgentSelf, ...ctx() },
    );
    const undone = applyCommand(agent.board, mine.inverse!, asPersonCtx());
    expect(undone.board.cards[0]).toMatchObject({ title: 'Old', description: 'agent edit' });
  });

  test('card.delete removes its relations; card.restore brings both back', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 }, { id: 'c3', x: 600 });
    b.lanes[0]!.valueCards = [
      { id: 'v1', title: 'V1', target: null, achieved: null },
      { id: 'v2', title: 'V2', target: null, achieved: null },
    ];
    b.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
      { id: 'r2', typeId: 'needs', from: 'c3', to: 'c1' },
      { id: 'r3', typeId: 'needs', from: 'c2', to: 'c3' },
    ];
    const del = applyCommand(b, { type: 'card.delete', cardId: 'c1' }, asPersonCtx());
    expect(del.board.cards.map((c) => c.id)).toEqual(['c2', 'c3']);
    expect(del.board.relations.map((r) => r.id)).toEqual(['r3']);
    expect(del.inverse).toEqual({
      type: 'card.restore',
      card: b.cards[0],
      relations: [b.relations[0], b.relations[1]],
    });

    const restored = applyCommand(del.board, del.inverse!, asPersonCtx());
    expect(restored.board.cards.find((c) => c.id === 'c1')).toEqual(b.cards[0]);
    expect(restored.board.relations.map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3']);
    expect(restored.inverse).toEqual({ type: 'card.delete', cardId: 'c1' });
    expectError(() => applyCommand(b, del.inverse!, asPersonCtx()), 'conflict');
  });

  test('relation.add rejects duplicates (conflict), self-relations and unknown cards (invalid / not_found)', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    const add = (from: string, to: string, board = b) =>
      applyCommand(board, { type: 'relation.add', relation: { typeId: 'blocks', from, to } }, asPersonCtx());
    const ok = add('c1', 'c2');
    expect(ok.board.relations).toEqual([{ id: 'id-1', typeId: 'blocks', from: 'c1', to: 'c2' }]);
    expect(ok.inverse).toEqual({ type: 'relation.remove', relationId: 'id-1' });
    expectError(() => add('c1', 'c2', ok.board), 'conflict');
    expectError(() => add('c1', 'c1'), 'invalid');
    expectError(() => add('c1', 'ghost'), 'not_found');

    const removed = applyCommand(ok.board, { type: 'relation.remove', relationId: 'id-1' }, asPersonCtx());
    expect(removed.board.relations).toEqual([]);
    expect(removed.inverse).toEqual({
      type: 'relation.add',
      relation: { id: 'id-1', typeId: 'blocks', from: 'c1', to: 'c2' },
    });
    expectError(() => applyCommand(b, { type: 'relation.remove', relationId: 'nope' }, asPersonCtx()), 'not_found');
  });

  test('reversing swaps the ends and undoing swaps them back', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    b.relations = [{ id: 'r1', typeId: 'blocks', from: 'c2', to: 'c1' }];
    const rev = applyCommand(b, { type: 'relation.reverse', relationId: 'r1' }, asPersonCtx());
    expect(rev.board.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }]);
    expect(rev.inverse).toEqual({ type: 'relation.reverse', relationId: 'r1' });
    const back = applyCommand(rev.board, rev.inverse!, asPersonCtx());
    expect(back.board.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c2', to: 'c1' }]);
    expectError(() => applyCommand(b, { type: 'relation.reverse', relationId: 'nope' }, asPersonCtx()), 'not_found');
  });

  test('reversing into an existing twin is refused', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    b.lanes[0]!.valueCards = [
      { id: 'v1', title: 'V1', target: null, achieved: null },
      { id: 'v2', title: 'V2', target: null, achieved: null },
    ];
    b.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c2', to: 'c1' },
      { id: 'r2', typeId: 'blocks', from: 'c1', to: 'c2' },
    ];
    expectError(() => applyCommand(b, { type: 'relation.reverse', relationId: 'r1' }, asPersonCtx()), 'conflict');
    expect(b.relations[0]).toMatchObject({ from: 'c2', to: 'c1' });
  });

  test('relation.retype changes the type and its inverse restores it', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    b.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const r = applyCommand(b, { type: 'relation.retype', relationId: 'r1', typeId: 'needs' }, asPersonCtx());
    expect(r.board.relations).toEqual([{ id: 'r1', typeId: 'needs', from: 'c1', to: 'c2' }]);
    expect(r.cardIds).toEqual(['c1', 'c2']);
    expect(r.inverse).toEqual({ type: 'relation.retype', relationId: 'r1', typeId: 'blocks' });
    const back = applyCommand(r.board, r.inverse!, asPersonCtx());
    expect(back.board.relations[0]?.typeId).toBe('blocks');
  });

  test('relation.retype to an unknown type, the same type or a twin is refused', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    b.lanes[0]!.valueCards = [
      { id: 'v1', title: 'V1', target: null, achieved: null },
      { id: 'v2', title: 'V2', target: null, achieved: null },
    ];
    b.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
      { id: 'r2', typeId: 'needs', from: 'c1', to: 'c2' },
    ];
    const retype = (typeId: string, relationId = 'r1') =>
      applyCommand(b, { type: 'relation.retype', relationId, typeId }, asPersonCtx());
    expect(() => retype('nope')).toThrow('relation type "nope" not found');
    expectError(() => retype('nope'), 'invalid');
    expectError(() => retype('blocks'), 'invalid');
    expectError(() => retype('needs'), 'conflict');
    expectError(() => retype('needs', 'nope'), 'not_found');
  });

  test('card.move into another lane and zone', () => {
    const r = applyCommand(
      boardWith({ id: 'c1' }),
      { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'nice', x: 920, y: 40 },
      asPersonCtx(2),
    );
    expect(r.board.cards[0]).toMatchObject({
      laneId: 'lane-b',
      zoneId: 'nice',
      x: 920,
      y: 40,
      updatedAt: '2026-10-28T20:00:02.000Z',
    });
    expect(r.inverse).toEqual({ type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 0, y: 0 });
    expectError(
      () =>
        applyCommand(
          boardWith({ id: 'c1' }),
          { type: 'card.move', cardId: 'c1', laneId: 'nope', zoneId: null, x: 0, y: 0 },
          asPersonCtx(),
        ),
      'not_found',
    );
  });

  test('note.add / note.remove with restore at original index', () => {
    let b = boardWith({ id: 'c1' });
    const c = asPersonCtx();
    for (const text of ['one', 'two', 'three']) {
      b = applyCommand(b, { type: 'note.add', cardId: 'c1', text }, c).board;
    }
    expect(b.cards[0]!.notes.map((n) => n.id)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(b.cards[0]!.notes[0]).toEqual({ id: 'id-1', text: 'one', by: asPerson, at: c.now });

    const rm = applyCommand(b, { type: 'note.remove', cardId: 'c1', noteId: 'id-2' }, asPersonCtx());
    expect(rm.board.cards[0]!.notes.map((n) => n.text)).toEqual(['one', 'three']);
    expect(rm.inverse).toEqual({ type: 'note.restore', cardId: 'c1', note: b.cards[0]!.notes[1], index: 1 });

    const back = applyCommand(rm.board, rm.inverse!, asPersonCtx());
    expect(back.board.cards[0]!.notes.map((n) => n.text)).toEqual(['one', 'two', 'three']);
    expect(back.inverse).toEqual({ type: 'note.remove', cardId: 'c1', noteId: 'id-2' });
  });

  test('agent actor not in roster is auto-registered; unknown person is invalid', () => {
    const newAgent: Actor = { kind: 'agent', agentId: 'a-new', initiative: 'self' };
    const r = applyCommand(
      makeBoard(),
      { type: 'card.create', card: { laneId: 'lane-a', title: 'T' } },
      { actor: newAgent, ...ctx() },
    );
    expect(r.board.agents).toContainEqual({ id: 'a-new', name: 'a-new' });
    expect(r.board.cards[0]!.createdBy.by).toEqual(newAgent);

    const create: Command = { type: 'card.create', card: { laneId: 'lane-a', title: 'T' } };
    expectError(
      () => applyCommand(makeBoard(), create, { actor: { kind: 'person', personId: 'p-x' }, ...ctx() }),
      'invalid',
    );
    expectError(
      () =>
        applyCommand(makeBoard(), create, {
          actor: { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'p-x' },
          ...ctx(),
        }),
      'invalid',
    );
    expectError(
      () =>
        applyCommand(
          makeBoard(),
          { type: 'card.create', card: { laneId: 'lane-a', title: 'T', owner: { kind: 'person', id: 'p-x' } } },
          asPersonCtx(),
        ),
      'invalid',
    );
  });

  test('cardIds lists touched cards (both ends for relations)', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', x: 300 });
    expect(
      applyCommand(b, { type: 'relation.add', relation: { typeId: 'needs', from: 'c1', to: 'c2' } }, asPersonCtx())
        .cardIds,
    ).toEqual(['c1', 'c2']);
    expect(applyCommand(b, { type: 'card.toggleDone', cardId: 'c2' }, asPersonCtx()).cardIds).toEqual(['c2']);
    expect(
      applyCommand(b, { type: 'card.create', card: { laneId: 'lane-a', title: 'T' } }, asPersonCtx()).cardIds,
    ).toEqual(['id-1']);
  });

  test('result board always passes validateBoard', () => {
    const b = boardWith({ id: 'c1' });
    const r = applyCommand(b, { type: 'card.update', cardId: 'c1', patch: { typeId: 'risk' } }, asPersonCtx());
    expect(validateBoard(r.board)).toEqual([]);
    expectError(
      () => applyCommand(b, { type: 'card.update', cardId: 'c1', patch: { typeId: 'nope' } }, asPersonCtx()),
      'invalid',
    );
    expectError(
      () => applyCommand(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'nope' }, asPersonCtx()),
      'invalid',
    );
  });

  test('commands for unknown cards are not_found', () => {
    expectError(() => applyCommand(makeBoard(), { type: 'card.delete', cardId: 'x' }, asPersonCtx()), 'not_found');
  });

  describe('person bootstrap', () => {
    const fresh = () => {
      const b = makeBoard();
      b.people = [];
      return b;
    };
    const me: Actor = { kind: 'person', personId: 'p-new' };
    const person = (id: string) => ({ id, name: id, initials: 'XX' });
    const addPeople = (...ids: string[]): Command => ({ type: 'config.update', patch: { people: ids.map(person) } });

    test('unknown person may add themselves via config.update', () => {
      const r = applyCommand(fresh(), addPeople('p-new'), { actor: me, ...ctx() });
      expect(r.board.people.map((p) => p.id)).toEqual(['p-new']);
    });
    test('joining may not rename or drop existing people; stale lists conflict', () => {
      const b = fresh();
      b.people = [person('p-a')];
      const run = (people: ReturnType<typeof person>[], board = b) =>
        applyCommand(board, { type: 'config.update', patch: { people } }, { actor: me, ...ctx() });
      expectError(() => run([{ ...person('p-a'), name: 'Renamed' }, person('p-new')]), 'conflict');
      expectError(() => run([person('p-new')]), 'conflict');
      expectError(() => run([person('p-new'), person('p-a')]), 'conflict');
      expect(run([person('p-a'), person('p-new')]).board.people.map((p) => p.id)).toEqual(['p-a', 'p-new']);
    });
    test('concurrent joins: the second with a stale list conflicts, a retry with the fresh list works', () => {
      const first = applyCommand(fresh(), addPeople('p-first'), {
        actor: { kind: 'person', personId: 'p-first' },
        ...ctx(),
      }).board;
      const stale = addPeople('p-new');
      expectError(() => applyCommand(first, stale, { actor: me, ...ctx() }), 'conflict');
      const retry = addPeople('p-first', 'p-new');
      expect(applyCommand(first, retry, { actor: me, ...ctx() }).board.people.map((p) => p.id)).toEqual([
        'p-first',
        'p-new',
      ]);
    });
    test('unknown person adding someone else, or doing anything else, is invalid', () => {
      expectError(() => applyCommand(fresh(), addPeople('p-other'), { actor: me, ...ctx() }), 'invalid');
      expectError(() => applyCommand(fresh(), addPeople('p-new', 'p-other'), { actor: me, ...ctx() }), 'invalid');
      expectError(
        () => applyCommand(fresh(), { type: 'lane.create', lane: { title: 'L' } }, { actor: me, ...ctx() }),
        'invalid',
      );
      expectError(
        () => applyCommand(fresh(), { type: 'config.update', patch: { title: 'T' } }, { actor: me, ...ctx() }),
        'invalid',
      );
    });
  });

  test('config.update cannot patch canvasId', () => {
    try {
      applyCommand(
        makeBoard(),
        { type: 'config.update', patch: { canvasId: 'ops' } } as unknown as Command,
        asPersonCtx(),
      );
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CommandError);
      expect((e as CommandError).code).toBe('invalid');
      expect((e as CommandError).message).toMatch(/cannot be patched/);
    }
  });

  describe('owning groups are gone', () => {
    const errorOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        expect(e).toBeInstanceOf(CommandError);
        return { code: (e as CommandError).code, message: (e as CommandError).message };
      }
      throw new Error('expected CommandError');
    };

    test('board.setCluster is refused as an unknown command', () => {
      const cmd = { type: 'board.setCluster', clusterId: 'payments' } as unknown as Command;
      const write = { ...asPersonCtx(), boardTypes: BUILT_IN_BOARD_TYPES };
      expect(errorOf(() => applyCommand(makeBoard(), cmd, write))).toEqual({
        code: 'invalid',
        message: 'malformed command: unknown type "board.setCluster"',
      });
    });

    test('board.retireLegacy drops the legacy owner; a new one is the migration’s only', () => {
      const board = { ...makeBoard(), legacyClusterId: 'payments' };
      const write = { ...asPersonCtx(), boardTypes: BUILT_IN_BOARD_TYPES };
      const retired = applyCommand(board, { type: 'board.retireLegacy' }, { ...write, migration: true });
      expect('legacyClusterId' in retired.board).toBe(false);
      expect(retired.inverse).toBeNull();
      expect(errorOf(() => applyCommand(board, { type: 'board.retireLegacy' }, write)).message).toBe(
        '"board.retireLegacy" is written by the server only',
      );
    });
  });
});

describe('cross-board move records', () => {
  const server = (over: Partial<ApplyContext> = {}): ApplyContext => ({
    ...asPersonCtx(),
    serverNote: true,
    seq: 7,
    ...over,
  });
  const place = (cardId: string, over: object = {}) => ({
    cardId,
    laneId: 'lane-a',
    zoneId: 'must',
    x: 10,
    y: 20,
    ...over,
  });
  const moved = (over: object = {}) => ({
    toSeq: 3,
    cards: [cardFixture({ id: 'c1' })],
    relations: [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }],
    valueRefs: [{ cardId: 'c2', valueCardIds: ['v1'] }],
    heights: [],
    ...over,
  });
  const source = (): Board => {
    const b = boardWith({ id: 'c1' }, { id: 'c2', valueCardIds: ['v1', 'v2'] }, { id: 'c3' });
    b.lanes[0]!.valueCards = [
      { id: 'v1', title: 'V1', target: null, achieved: null },
      { id: 'v2', title: 'V2', target: null, achieved: null },
    ];
    b.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
      { id: 'r2', typeId: 'blocks', from: 'c2', to: 'c3' },
    ];
    return b;
  };
  const moveCmd = (over: object = {}): Command =>
    ({ type: 'card.moveToBoard', to: 'b2', places: [place('c1')], moved: moved(), ...over }) as Command;

  test('card.moveToBoard removes the cards, their relations and the stripped value refs; its inverse is card.moveBack', () => {
    const r = applyCommand(source(), moveCmd(), server());
    expect(r.board.cards.map((c) => c.id)).toEqual(['c2', 'c3']);
    expect(r.board.relations.map((x) => x.id)).toEqual(['r2']);
    expect(r.board.cards.find((c) => c.id === 'c2')?.valueCardIds).toEqual(['v2']);
    expect(r.inverse).toEqual({ type: 'card.moveBack', moveSeq: 7 });
    expect(r.cardIds).toEqual(['c1']);
  });

  test('card.moveToBoard without moved is refused: it is planned by the server', () => {
    const bare = moveCmd({ moved: undefined });
    expectError(() => applyCommand(source(), bare, asPersonCtx()), 'invalid');
    expect(() => applyCommand(source(), bare, asPersonCtx())).toThrow('card.moveToBoard is planned by the server');
  });

  test('card.moveToBoard validates places: 1 to 50, unique, finite, known cards', () => {
    const bad = (places: object[]) =>
      expectError(() => applyCommand(source(), moveCmd({ places }), server()), 'invalid');
    bad([]);
    bad(Array.from({ length: 51 }, (_, i) => place(`c${i}`)));
    bad([place('c1'), place('c1')]);
    bad([place('c1', { x: Number.NaN })]);
    bad([place('c1', { y: Number.POSITIVE_INFINITY })]);
    expectError(() => applyCommand(source(), moveCmd({ places: [place('zz')] }), server()), 'not_found');
    expectError(() => applyCommand(source(), moveCmd({ to: 'b1' }), server()), 'invalid');
  });

  test('card.moveBack puts the cards, relations and value refs back, and refuses without moved', () => {
    const away = applyCommand(source(), moveCmd(), server()).board;
    const back = { type: 'card.moveBack', moveSeq: 7, moved: { ...moved(), places: [place('c1')] } } as Command;
    const r = applyCommand(away, back, server());
    expect(r.board.cards.map((c) => c.id).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(r.board.relations.map((x) => x.id).sort()).toEqual(['r1', 'r2']);
    expect(r.board.cards.find((c) => c.id === 'c2')?.valueCardIds).toEqual(['v2', 'v1']);
    expect(() => applyCommand(away, { type: 'card.moveBack', moveSeq: 7 }, asPersonCtx())).toThrow(
      'card.moveBack is planned by the server',
    );
  });

  test('neither can be batched', () => {
    expectError(() => applyCommand(source(), { type: 'batch', commands: [moveCmd()] }, server()), 'invalid');
  });

  test('card.arrive carries relations and removes clones; card.depart undoes exactly that', () => {
    const target = boardWith({ id: 'c9' });
    const k = {
      id: 'k1',
      of: { boardId: 'bx', cardId: 'c1' },
      laneId: 'lane-a',
      zoneId: 'must',
      x: 0,
      y: 0,
      createdBy: { by: asPerson, at: '2026-10-28T20:00:00.000Z' },
    };
    target.clones = [k];
    const rel = { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c9' };
    const arrive = {
      type: 'card.arrive',
      from: { boardId: 'b1', seq: 7 },
      cards: [cardFixture({ id: 'c1' })],
      heights: [],
      relations: [rel],
      removeClones: [k],
    } as Command;
    const a = applyCommand(target, arrive, { ...asPersonCtx(), serverNote: true });
    expect(a.board.relations).toEqual([rel]);
    expect(a.board.clones ?? []).toEqual([]);
    const depart = {
      type: 'card.depart',
      to: { boardId: 'b1', seq: 7 },
      cardIds: ['c1'],
      heights: [],
      relationIds: ['r1'],
      restoreClones: [k],
    } as Command;
    const d = applyCommand(a.board, depart, { ...asPersonCtx(), serverNote: true });
    expect(d.board.relations).toEqual([]);
    expect(d.board.clones).toEqual([k]);
    expect(d.board.cards.map((c) => c.id)).toEqual(['c9']);
  });
});
