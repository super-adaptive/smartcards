import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../boardTypes/registry';
import { type ApplyContext, applyCommand, CommandError } from '../commands';
import { createBoard } from '../defaults';
import { initStoryMap } from '../storyMap';
import { asPerson, cardFixture, ctx, makeBoard } from '../testing';
import type { Board, Command } from '../types';
import { fixtureType, registryOf } from './fixture';

const registry = registryOf(fixtureType);
const withTypes = (n = 0): ApplyContext => ({ actor: asPerson, ...ctx(n), cardTypes: registry });
const plain = (): ApplyContext => ({ actor: asPerson, ...ctx() });

function board(): Board {
  const b = makeBoard();
  b.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
  b.cards.push(
    cardFixture({
      id: 'c1',
      typeId: 'fx',
      laneId: 'lane-a',
      typeData: { fixture: { v: '1', data: { count: 2 } } },
    }),
    cardFixture({ id: 'c2', laneId: 'lane-b', x: 300 }),
    cardFixture({ id: 'c3', laneId: 'lane-b', x: 600 }),
  );
  return b;
}

const moveToLaneB: Command = { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 10, y: 10 };

function expectRefusal(fn: () => unknown, pattern: RegExp) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).message).toMatch(pattern);
    return;
  }
  throw new Error('expected a refusal');
}

describe('card type validation on write', () => {
  test('validates fields on write', () => {
    const b = board();
    const update = (count: unknown): Command => ({
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { fixture: { v: '1', data: { count } as never } } },
    });
    expectRefusal(() => applyCommand(b, update(12), withTypes()), /count/);
    expectRefusal(() => applyCommand(b, update(2.5), withTypes()), /whole number/);
    expect(applyCommand(b, update(5), withTypes()).board.cards[0]!.typeData?.fixture?.data.count).toBe(5);
  });

  test('refuses unknown fields', () => {
    expectRefusal(
      () =>
        applyCommand(
          board(),
          { type: 'card.update', cardId: 'c1', patch: { typeData: { fixture: { v: '1', data: { nope: 1 } } } } },
          withTypes(),
        ),
      /unknown field "nope"/,
    );
  });

  test('refuses type data for an unavailable type', () => {
    const b = board();
    const ghost: Command = {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { ghost: { v: '1', data: {} } } },
    };
    expectRefusal(() => applyCommand(b, ghost, withTypes()), /card type ghost is unavailable/);
    // The type is loaded but no board type enables it.
    const bare = board();
    bare.types = bare.types.filter((t) => t.codeType !== 'fixture');
    expectRefusal(
      () =>
        applyCommand(
          bare,
          { type: 'card.update', cardId: 'c1', patch: { typeData: { fixture: { v: '1', data: { count: 1 } } } } },
          withTypes(),
        ),
      /card type fixture is unavailable/,
    );
  });

  test('skips reactions and type validation without a registry', () => {
    const r = applyCommand(
      board(),
      { type: 'card.update', cardId: 'c1', patch: { typeData: { fixture: { v: '1', data: { count: 12 } } } } },
      plain(),
    );
    expect(r.board.cards[0]!.typeData?.fixture?.data.count).toBe(12);
    const moved = applyCommand(board(), moveToLaneB, plain());
    expect(moved.resolved.type).toBe('card.move');
  });

  test('an unrelated change ignores stale type data', () => {
    const b = board();
    b.cards[0]!.typeData = { fixture: { v: '0', data: { count: 12 } } };
    const r = applyCommand(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'in-progress' }, withTypes());
    expect(r.board.cards[0]!.statusId).toBe('in-progress');
  });

  test("an unavailable type doesn't block moves", () => {
    const b = board();
    b.cards[0]!.typeData = { fixture: { v: '1', data: { count: 0 } } };
    const r = applyCommand(b, { type: 'card.toggleDone', cardId: 'c1' }, { ...withTypes(), cardTypes: registryOf() });
    expect(r.board.cards[0]!.statusId).toBe('done');
    expect(r.resolved.type).toBe('card.toggleDone');
  });
});

describe('card type reactions', () => {
  test('folds a reaction into the same change', () => {
    const r = applyCommand(board(), moveToLaneB, withTypes());
    expect(r.resolved.type).toBe('batch');
    const card = r.board.cards[0]!;
    expect(card.laneId).toBe('lane-b');
    expect(card.typeData?.fixture?.data.moves).toBe(1);
    expect(card.typeData?.fixture?.data.count).toBe(2);
    expect(card.typeData?.fixture?.v).toBe('1');
    expect(r.cardIds).toContain('c1');
  });

  test('reads the board', () => {
    const r = applyCommand(board(), moveToLaneB, withTypes());
    expect(r.board.cards[0]!.typeData?.fixture?.data.mates).toBe(2);
  });

  test('undo restores a reacted change exactly', () => {
    const before = board();
    const r = applyCommand(before, moveToLaneB, withTypes());
    expect(r.inverse?.type).toBe('batch');
    const undone = applyCommand(r.board, r.inverse!, plain());
    const strip = (b: Board) => ({ ...b.cards[0]!, updatedAt: '' });
    expect(strip(undone.board)).toEqual(strip(before));
  });

  test('replaying the stored command gives the same board and runs no reaction twice', () => {
    const r = applyCommand(board(), moveToLaneB, withTypes());
    const replayed = applyCommand(board(), r.resolved, plain());
    expect(replayed.board.cards[0]!.typeData?.fixture?.data.moves).toBe(1);
  });

  test("refuses with the type's message", () => {
    const b = board();
    b.cards[0]!.typeData = { fixture: { v: '1', data: { count: 0 } } };
    expectRefusal(() => applyCommand(b, { type: 'card.toggleDone', cardId: 'c1' }, withTypes()), /count first/);
    expect(b.cards[0]!.statusId).toBe('not-started');
  });

  test('sees zone moves with from and to', () => {
    const r = applyCommand(
      board(),
      { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'nice', x: 1000, y: 10 },
      withTypes(),
    );
    expect(r.board.cards[0]!.typeData?.fixture?.data.zone).toBe('must>nice');
  });

  test('a column that moves its cards is not a zone change', () => {
    const r = applyCommand(board(), { type: 'zone.move', zoneId: 'must', step: 1 }, withTypes());
    expect(r.board.cards[0]!.typeData?.fixture?.data.zone).toBeUndefined();
    expect(r.resolved.type).toBe('zone.move');
  });

  test('a reaction that throws counts as a refusal', () => {
    const boom = registryOf({
      manifest: fixtureType.manifest,
      behavior: {
        react() {
          throw new Error('kaboom');
        },
      },
    });
    expectRefusal(
      () => applyCommand(board(), moveToLaneB, { ...withTypes(), cardTypes: boom }),
      /card type fixture failed: kaboom/,
    );
  });

  test('a reaction cannot write data that fails validation', () => {
    const bad = registryOf({
      manifest: fixtureType.manifest,
      behavior: { react: () => ({ patch: { data: { count: 99 } } }) },
    });
    expectRefusal(() => applyCommand(board(), moveToLaneB, { ...withTypes(), cardTypes: bad }), /count/);
  });
});

describe('card type validation on a story map add', () => {
  const map = (): Board => {
    const main = makeBoard();
    main.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
    const made = initStoryMap(createBoard('map', 'Map'), { linked: main });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
    made.zones = [{ id: 'a', name: 'A', x: 0, width: 240 }];
    made.storyMap!.columns = { a: 'l1' };
    return made;
  };
  const add = (count: number, slot = 0): Command => ({
    type: 'storyMap.add',
    card: { id: 'n', title: 'N', typeId: 'fx', typeData: { fixture: { v: '1', data: { count } } } },
    zoneId: 'a',
    slot,
  });
  const fresh = (): ApplyContext => ({ ...withTypes(), boardTypes: BUILT_IN_BOARD_TYPES });

  test('refuses what card.create refuses, with the same message, and accepts valid data', () => {
    const create = (count: number): Command => ({
      type: 'card.create',
      card: { id: 'n', laneId: 'lane-a', title: 'N', typeId: 'fx', typeData: { fixture: { v: '1', data: { count } } } },
    });
    const withFx = board();
    withFx.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
    let wanted = '';
    try {
      applyCommand(withFx, create(99), withTypes());
    } catch (e) {
      wanted = (e as Error).message;
    }
    expect(wanted).toMatch(/count/);
    expectRefusal(
      () => applyCommand(map(), add(99), fresh()),
      new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
    expect(applyCommand(map(), add(5), fresh()).board.cards[0]!.typeData?.fixture?.data.count).toBe(5);
  });

  test('replay applies the logged entry without looking at the type data', () => {
    const logged = applyCommand(map(), add(5), fresh()).resolved;
    const edited = JSON.parse(JSON.stringify(logged));
    edited.card.typeData.fixture.data.count = 99;
    expect(applyCommand(map(), edited, plain()).board.cards[0]!.typeData?.fixture?.data.count).toBe(99);
  });

  test('a push fires no reaction on the pushed card', () => {
    // Characterisation: runReactions skips new cards, and a pushed card changes slot only, not lane or column.
    const start = applyCommand(map(), add(3), fresh()).board;
    const pushed = applyCommand(
      start,
      { ...add(4), card: { ...(add(4) as { card: object }).card, id: 'm' } } as Command,
      fresh(),
    );
    expect(pushed.resolved.type).toBe('storyMap.add');
    expect(pushed.board.cards.find((c) => c.id === 'n')!.typeData?.fixture?.data).toEqual({ count: 3 });
  });
});
