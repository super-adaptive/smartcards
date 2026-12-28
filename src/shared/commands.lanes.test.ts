import { describe, expect, test } from 'vitest';
import { mainBoardType } from './boardTypes/main';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { storyMapBoardType } from './boardTypes/storyMap';
import { IDEAS_LANE, initBrainstorm } from './brainstorm';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { createBoard } from './defaults';
import { CARD_H, CARD_W, DEFAULT_LANE_H, GAP, MAX_CONTENT_WIDTH, MAX_LANE_H, minLaneHeight } from './layout';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

const c = (n = 0): ApplyContext => ({ actor: asPerson, ...ctx(n) });
const run = (board: Board, command: Command, context = c()) => applyCommand(board, command, context);

function expectError(fn: () => unknown, code: CommandError['code'], message?: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).code).toBe(code);
    if (message) expect((e as CommandError).message).toBe(message);
    return;
  }
  throw new Error(`expected CommandError(${code})`);
}

function withGoals(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [
    { id: 'v1', title: 'Goal 1', target: null, achieved: null },
    { id: 'v2', title: 'Goal 2', target: { current: 1, target: 5, unit: 'feeds' }, achieved: null },
  ];
  return b;
}

describe('lane commands', () => {
  test('lane.create defaults index to the end and height to DEFAULT_LANE_H; inverse deletes it', () => {
    const r = run(makeBoard(), { type: 'lane.create', lane: { title: 'New' } });
    expect(r.board.lanes.map((l) => l.id)).toEqual(['lane-a', 'lane-b', 'id-1']);
    expect(r.board.lanes[2]).toMatchObject({ title: 'New', height: DEFAULT_LANE_H, valueCards: [] });
    expect(r.resolved).toEqual({
      type: 'lane.create',
      lane: { id: 'id-1', title: 'New', index: 2, height: DEFAULT_LANE_H },
    });
    expect(r.inverse).toEqual({ type: 'lane.delete', laneId: 'id-1' });
    expect(run(r.board, r.inverse!).board.lanes.map((l) => l.id)).toEqual(['lane-a', 'lane-b']);
  });

  test('lane.create honours index and rejects duplicates and out-of-range indexes', () => {
    const r = run(makeBoard(), { type: 'lane.create', lane: { id: 'x', title: 'X', index: 0, height: 200 } });
    expect(r.board.lanes.map((l) => l.id)).toEqual(['x', 'lane-a', 'lane-b']);
    expectError(() => run(r.board, { type: 'lane.create', lane: { id: 'x', title: 'again' } }), 'conflict');
    expectError(() => run(makeBoard(), { type: 'lane.create', lane: { title: 'Z', index: 5 } }), 'invalid');
    expectError(() => run(makeBoard(), { type: 'lane.create', lane: { title: 'Z', height: 0 } }), 'invalid');
  });

  test('lane.update patches title/height; inverse restores only the patched keys', () => {
    const r = run(makeBoard(), { type: 'lane.update', laneId: 'lane-a', patch: { title: 'Renamed' } });
    expect(r.board.lanes[0]).toMatchObject({ title: 'Renamed', height: 240 });
    expect(r.inverse).toEqual({ type: 'lane.update', laneId: 'lane-a', patch: { title: 'Lane A' } });
    expectError(() => run(makeBoard(), { type: 'lane.update', laneId: 'nope', patch: {} }), 'not_found');
  });

  test('lane.reorder must contain exactly the existing lane ids (invalid)', () => {
    const r = run(makeBoard(), { type: 'lane.reorder', laneIds: ['lane-b', 'lane-a'] });
    expect(r.board.lanes.map((l) => l.id)).toEqual(['lane-b', 'lane-a']);
    expect(r.inverse).toEqual({ type: 'lane.reorder', laneIds: ['lane-a', 'lane-b'] });
    expectError(() => run(makeBoard(), { type: 'lane.reorder', laneIds: ['lane-a'] }), 'invalid');
    expectError(() => run(makeBoard(), { type: 'lane.reorder', laneIds: ['lane-a', 'lane-a'] }), 'invalid');
    expectError(() => run(makeBoard(), { type: 'lane.reorder', laneIds: ['lane-a', 'nope'] }), 'invalid');
  });

  test('lane.delete refuses a lane that still has cards (conflict)', () => {
    const b = makeBoard();
    b.cards = [cardFixture()];
    expectError(() => run(b, { type: 'lane.delete', laneId: 'lane-a' }), 'conflict', 'lane "lane-a" still has 1 card');
  });

  test('lane.delete refuses a lane with value cards (conflict): lane.create cannot restore them', () => {
    expectError(
      () => run(withGoals(), { type: 'lane.delete', laneId: 'lane-a' }),
      'conflict',
      'lane "lane-a" still has 2 value cards',
    );
  });

  test('lane.delete of an empty lane inverts to lane.create at the original index', () => {
    const r = run(makeBoard(), { type: 'lane.delete', laneId: 'lane-a' });
    expect(r.board.lanes.map((l) => l.id)).toEqual(['lane-b']);
    expect(r.inverse).toEqual({ type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A', index: 0, height: 240 } });
    expect(run(r.board, r.inverse!).board.lanes.map((l) => l.id)).toEqual(['lane-a', 'lane-b']);
  });
});

describe('value cards', () => {
  test('valueCard.add generates id, appends, and inverse removes; remove inverse restores in place', () => {
    const add = run(makeBoard(), {
      type: 'valueCard.add',
      laneId: 'lane-a',
      valueCard: { title: 'G', target: { current: 0, target: 3, unit: 'x' } },
    });
    expect(add.board.lanes[0]!.valueCards).toEqual([
      { id: 'id-1', title: 'G', target: { current: 0, target: 3, unit: 'x' }, achieved: null },
    ]);
    expect(add.inverse).toEqual({ type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'id-1' });

    const b = withGoals();
    const removed = run(b, { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' });
    expect(removed.board.lanes[0]!.valueCards.map((v) => v.id)).toEqual(['v2']);
    expect(run(removed.board, removed.inverse!).board).toEqual(b);
  });

  test('removing an achieved value card is undoable with its stamp intact', () => {
    const b = withGoals();
    const achieved = run(b, {
      type: 'valueCard.setAchieved',
      laneId: 'lane-a',
      valueCardId: 'v1',
      achieved: true,
    }).board;
    const removed = run(achieved, { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' });
    expect(run(removed.board, removed.inverse!).board).toEqual(achieved);
  });

  test('valueCard.update patches title/target; inverse restores patched keys', () => {
    const r = run(withGoals(), {
      type: 'valueCard.update',
      laneId: 'lane-a',
      valueCardId: 'v2',
      patch: { target: null },
    });
    expect(r.board.lanes[0]!.valueCards[1]!.target).toBeNull();
    expect(r.inverse).toEqual({
      type: 'valueCard.update',
      laneId: 'lane-a',
      valueCardId: 'v2',
      patch: { target: { current: 1, target: 5, unit: 'feeds' } },
    });
    expectError(
      () => run(withGoals(), { type: 'valueCard.update', laneId: 'lane-a', valueCardId: 'zz', patch: {} }),
      'not_found',
    );
  });

  test('valueCard.setAchieved stamps who/when; un-achieving clears it; inverse flips back', () => {
    const on = run(
      withGoals(),
      { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: true },
      {
        actor: asAgentSelf,
        ...ctx(3),
      },
    );
    expect(on.board.lanes[0]!.valueCards[0]!.achieved).toEqual({ by: asAgentSelf, at: '2026-10-28T20:00:03.000Z' });
    expect(on.inverse).toMatchObject({ achieved: false });
    const off = run(on.board, { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: false });
    expect(off.board.lanes[0]!.valueCards[0]!.achieved).toBeNull();
    expect(run(on.board, on.inverse!).board.lanes[0]!.valueCards[0]!.achieved).toBeNull();
  });

  test('stamps do not alias ctx.actor', () => {
    const actor = { kind: 'person' as const, personId: 'p-dylan' };
    const r = run(
      withGoals(),
      { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: true },
      {
        actor,
        ...ctx(),
      },
    );
    actor.personId = 'someone-else';
    expect(r.board.lanes[0]!.valueCards[0]!.achieved!.by).toEqual(asPerson);
  });
});

describe('config.update', () => {
  const boardWithCardIn = (statusId: string) => {
    const b = makeBoard();
    b.cards = [cardFixture({ statusId })];
    return b;
  };

  test('rejects removing a status that cards use', () => {
    const b = boardWithCardIn('blocked');
    const statuses = b.statuses.filter((s) => s.id !== 'blocked');
    expectError(
      () => run(b, { type: 'config.update', patch: { statuses } }),
      'conflict',
      'status "blocked" is used by 1 card',
    );
  });

  test('rejects removing a type, zone, field, relation type, person or agent still referenced (conflict)', () => {
    const b = makeBoard();
    b.fields = [{ id: 'f1', name: 'F', kind: 'text' }];
    b.cards = [
      cardFixture({
        id: 'c1',
        typeId: 'risk',
        zoneId: 'nice',
        fields: { f1: 'x' },
        owner: { kind: 'agent', id: 'a-bot' },
      }),
      cardFixture({ id: 'c2' }),
    ];
    b.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const patches: [Partial<Board>, string][] = [
      [{ types: b.types.filter((t) => t.id !== 'risk') }, 'type "risk" is used by 1 card'],
      [{ zones: b.zones.filter((z) => z.id !== 'nice') }, 'zone "nice" is used by 1 card'],
      [{ fields: [] }, 'field "f1" is used by 1 card'],
      [
        { relationTypes: b.relationTypes.filter((t) => t.id !== 'blocks') },
        'relation type "blocks" is used by 1 relation',
      ],
      [{ people: [] }, 'person "p-dylan" is used by 2 cards'],
      [{ agents: [] }, 'agent "a-bot" is used by 1 card'],
    ];
    for (const [patch, message] of patches) {
      expectError(() => run(b, { type: 'config.update', patch }), 'conflict', message);
    }
  });

  test('a field definition whose values were cleared (null) can be removed', () => {
    const b = makeBoard();
    b.fields = [{ id: 'f1', name: 'F', kind: 'text' }];
    b.cards = [cardFixture({ id: 'c1' })];
    const set = run(b, { type: 'card.update', cardId: 'c1', patch: { fields: { f1: 'x' } } });
    expectError(
      () => run(set.board, { type: 'config.update', patch: { fields: [] } }),
      'conflict',
      'field "f1" is used by 1 card',
    );
    const undone = run(set.board, set.inverse!);
    expect(undone.board.cards[0]!.fields).toEqual({ f1: null });
    const r = run(undone.board, { type: 'config.update', patch: { fields: [] } });
    expect(r.board.fields).toEqual([]);
  });

  test('rejects a person still referenced by a value card or the active check-in', () => {
    const b = withGoals();
    b.lanes[0]!.valueCards[0]!.achieved = { by: asPerson, at: '2026-10-28T20:00:00.000Z' };
    expectError(() => run(b, { type: 'config.update', patch: { people: [] } }), 'conflict');
  });

  test('refuses a Done status without role done (conflict-free validation error surfaces as invalid)', () => {
    const b = makeBoard();
    const statuses = b.statuses.map((s) => (s.id === 'done' ? { ...s, role: 'open' as const } : s));
    expectError(() => run(b, { type: 'config.update', patch: { statuses } }), 'invalid');
  });

  test('allows removing unused entries and adding new ones', () => {
    const b = makeBoard();
    const r = run(b, { type: 'config.update', patch: { title: 'T2', types: b.types.filter((t) => t.id !== 'risk') } });
    expect(r.board.title).toBe('T2');
    expect(r.board.types.some((t) => t.id === 'risk')).toBe(false);
    expect(validateBoard(r.board)).toEqual([]);
  });

  test('inverse restores the previous values of patched keys only', () => {
    const b = makeBoard();
    const r = run(b, { type: 'config.update', patch: { title: 'T2', description: 'd' } });
    expect(r.inverse).toEqual({ type: 'config.update', patch: { title: 'Test board', description: '' } });
    expect(run(r.board, r.inverse!).board).toEqual(b);
  });
});

describe('checkIn', () => {
  test('start sets activeCheckIn; a second start conflicts; end sets lastCheckIn and clears active', () => {
    const started = run(makeBoard(), { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }, c(1));
    expect(started.board.activeCheckIn).toEqual({
      id: 'id-1',
      startedAt: '2026-10-28T20:00:01.000Z',
      startedBy: asPerson,
      baseline: { kind: 'lastCheckIn' },
    });
    expect(started.inverse).toBeNull();
    expect(started.cardIds).toEqual([]);
    expect(started.resolved).toEqual({ type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'id-1' });
    expectError(
      () => run(started.board, { type: 'checkIn.start', baseline: { kind: 'window', hours: 4 } }),
      'conflict',
    );

    const ended = run(started.board, { type: 'checkIn.end' }, c(5));
    expect(ended.board.activeCheckIn).toBeNull();
    expect(ended.board.lastCheckIn).toEqual({ id: 'id-1', endedAt: '2026-10-28T20:00:05.000Z' });
    expect(ended.inverse).toBeNull();
    expect(ended.cardIds).toEqual([]);
  });

  test('end conflicts when no check-in is active', () => {
    expectError(() => run(makeBoard(), { type: 'checkIn.end' }), 'conflict');
  });

  test('re-applying the resolved start command reuses its id', () => {
    const first = run(makeBoard(), { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } });
    const again = applyCommand(makeBoard(), first.resolved, {
      actor: asPerson,
      now: ctx().now,
      newId: () => {
        throw new Error('no newId');
      },
    });
    expect(again.board.activeCheckIn!.id).toBe('id-1');
  });
});

describe('card.update field-level undo and aliasing', () => {
  test("a person's field undo keeps an agent's later edit to another field", () => {
    const b = makeBoard();
    b.fields = [
      { id: 'a', name: 'A', kind: 'text' },
      { id: 'b', name: 'B', kind: 'text' },
    ];
    b.cards = [cardFixture({ fields: { a: 'old-a' } })];
    const person = run(b, { type: 'card.update', cardId: 'c1', patch: { fields: { a: 'new-a' } } });
    expect(person.inverse).toEqual({ type: 'card.update', cardId: 'c1', patch: { fields: { a: 'old-a' } } });
    const agent = run(
      person.board,
      { type: 'card.update', cardId: 'c1', patch: { fields: { b: 'agent-b' } } },
      {
        actor: asAgentSelf,
        ...ctx(1),
      },
    );
    expect(agent.board.cards[0]!.fields).toEqual({ a: 'new-a', b: 'agent-b' });
    expect(agent.inverse).toEqual({ type: 'card.update', cardId: 'c1', patch: { fields: { b: null } } });
    const undone = run(agent.board, person.inverse!);
    expect(undone.board.cards[0]!.fields).toEqual({ a: 'old-a', b: 'agent-b' });
  });

  test('null sets a field key to null rather than deleting it', () => {
    const b = makeBoard();
    b.fields = [
      { id: 'a', name: 'A', kind: 'text' },
      { id: 'b', name: 'B', kind: 'text' },
    ];
    b.cards = [cardFixture({ fields: { a: 'x' } })];
    const r = run(b, { type: 'card.update', cardId: 'c1', patch: { fields: { a: null } } });
    expect(r.board.cards[0]!.fields).toEqual({ a: null });
  });

  test('mutating result.resolved or result.inverse (deep) does not change result.board', () => {
    const b = makeBoard();
    b.fields = [{ id: 'a', name: 'A', kind: 'text' }];
    const created = run(b, {
      type: 'card.create',
      card: { laneId: 'lane-a', title: 'T', fields: { a: 'x' }, owner: { kind: 'person', id: 'p-dylan' } },
    });
    const snapshot = structuredClone(created.board);
    const card = (created.resolved as Extract<Command, { type: 'card.create' }>).card;
    card.fields!.a = 'mutated';
    card.owner!.id = 'mutated';
    card.title = 'mutated';
    expect(created.board).toEqual(snapshot);

    const updated = run(created.board, {
      type: 'card.update',
      cardId: 'id-1',
      patch: { owner: { kind: 'person', id: 'p-dylan' }, fields: { a: 'y' } },
    });
    const board2 = structuredClone(updated.board);
    const patch = (updated.resolved as Extract<Command, { type: 'card.update' }>).patch;
    patch.owner!.id = 'mutated';
    patch.fields!.a = 'mutated';
    (updated.inverse as Extract<Command, { type: 'card.update' }>).patch.fields!.a = 'mutated';
    expect(updated.board).toEqual(board2);
  });

  test('board does not alias the input command or ctx.actor', () => {
    const command: Command = { type: 'card.update', cardId: 'c1', patch: { owner: { kind: 'person', id: 'p-dylan' } } };
    const b = makeBoard();
    b.cards = [cardFixture()];
    const actor = { kind: 'agent' as const, agentId: 'a-bot', initiative: 'self' as const };
    const r = run(b, { type: 'note.add', cardId: 'c1', text: 'hi' }, { actor, ...ctx() });
    actor.agentId = 'changed';
    expect(r.board.cards[0]!.notes[0]!.by).toEqual(asAgentSelf);
    const r2 = run(b, command);
    (command as Extract<Command, { type: 'card.update' }>).patch.owner!.id = 'mutated';
    expect(r2.board.cards[0]!.owner).toEqual({ kind: 'person', id: 'p-dylan' });
  });
});

describe('card writes grow their lane (#46)', () => {
  const live = (n = 0): ApplyContext => ({
    actor: asPerson,
    ...ctx(n),
    settle: true,
    boardTypes: BUILT_IN_BOARD_TYPES,
  });
  const height = (b: Board, laneId: string) => b.lanes.find((l) => l.id === laneId)!.height;
  /** A full first row across the "must" column of lane-a, so the next card there goes to the second row. */
  function fullRow(): Board {
    const b = makeBoard();
    b.layout = { headerWidth: 260, contentWidth: 1400 };
    for (let i = 0; (i + 1) * (CARD_W + GAP) <= 900; i++) {
      b.cards.push(cardFixture({ id: `r${i}`, x: GAP + i * (CARD_W + GAP), y: GAP }));
    }
    return b;
  }

  test('card.create without x/y into a full lane grows it; one undo restores the height and removes the card', () => {
    const b = fullRow();
    const r = run(b, { type: 'card.create', card: { laneId: 'lane-a', zoneId: 'must', title: 'Next' } }, live());
    const made = r.board.cards.find((c) => c.title === 'Next')!;
    expect(made.y + CARD_H).toBeGreaterThan(240);
    expect(height(r.board, 'lane-a')).toBe(minLaneHeight(r.board, 'lane-a'));
    expect(height(r.board, 'lane-b')).toBe(240);
    expect(r.resolved.type).toBe('batch');
    const back = run(r.board, r.inverse!, live(5));
    expect(height(back.board, 'lane-a')).toBe(240);
    expect(back.board.cards.some((c) => c.id === made.id)).toBe(false);
  });

  test('card.create with x/y below the lane bottom (the N key) grows the lane', () => {
    const r = run(
      makeBoard(),
      { type: 'card.create', card: { laneId: 'lane-a', title: 'Low', x: 40, y: 300 } },
      live(),
    );
    expect(height(r.board, 'lane-a')).toBe(300 + CARD_H + GAP);
  });

  test('card.move into another lane grows only the target lane', () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'c1', laneId: 'lane-a', y: GAP })];
    const r = run(b, { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 20, y: 400 }, live());
    expect(height(r.board, 'lane-b')).toBe(400 + CARD_H + GAP);
    expect(height(r.board, 'lane-a')).toBe(240);
    const back = run(r.board, r.inverse!, live(5));
    expect(height(back.board, 'lane-b')).toBe(240);
    expect(back.board.cards[0]).toMatchObject({ laneId: 'lane-a', y: GAP });
  });

  test('card.move lower in its own lane grows it', () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'c1', y: GAP })];
    const r = run(b, { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 0, y: 200 }, live());
    expect(height(r.board, 'lane-a')).toBe(200 + CARD_H + GAP);
  });

  test('a write into a lane already too short for other cards grows it to fit all of them; other lanes stay', () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'deep', y: 500 }), cardFixture({ id: 'other', laneId: 'lane-b', y: 600 })];
    const r = run(b, { type: 'card.create', card: { laneId: 'lane-a', title: 'Top', x: 300, y: GAP } }, live());
    expect(height(r.board, 'lane-a')).toBe(500 + CARD_H + GAP);
    expect(height(r.board, 'lane-b')).toBe(240);
  });

  test('a card that fits leaves the command as sent', () => {
    const r = run(
      makeBoard(),
      { type: 'card.create', card: { laneId: 'lane-a', title: 'Fits', x: 0, y: GAP } },
      live(),
    );
    expect(r.resolved.type).toBe('card.create');
  });

  test('replaying the logged command rebuilds the same heights; a replay never grows on its own', () => {
    const b = fullRow();
    const r = run(b, { type: 'card.create', card: { laneId: 'lane-a', zoneId: 'must', title: 'Next' } }, live());
    const replayed = run(b, r.resolved);
    expect(replayed.board.lanes).toEqual(r.board.lanes);
    const plain = run(makeBoard(), { type: 'card.create', card: { laneId: 'lane-a', title: 'Low', x: 0, y: 300 } });
    expect(height(plain.board, 'lane-a')).toBe(240);
  });

  test('a write that would grow a lane or the content past the maximum is refused', () => {
    const deep: Command = { type: 'card.create', card: { laneId: 'lane-a', title: 'Deep', x: 0, y: MAX_LANE_H } };
    expectError(() => run(makeBoard(), deep, live()), 'invalid');
    const wide: Command = {
      type: 'card.create',
      card: { laneId: 'lane-a', title: 'Wide', x: MAX_CONTENT_WIDTH, y: 0 },
    };
    expectError(() => run(makeBoard(), wide, live()), 'invalid');
  });

  test('a card past the right edge widens the content', () => {
    const b = makeBoard();
    b.layout = { headerWidth: 260, contentWidth: 1400 };
    const r = run(b, { type: 'card.create', card: { laneId: 'lane-a', title: 'Far', x: 1300, y: GAP } }, live());
    expect(r.board.layout).toEqual({ headerWidth: 260, contentWidth: 1300 + CARD_W + GAP });
  });

  test('a sticky on a brainstorm board grows the ideas lane; a story map does not grow lanes', () => {
    const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
    if (Array.isArray(made)) throw new Error(made.join());
    made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
    const r = run(made, { type: 'card.create', card: { laneId: IDEAS_LANE, title: 'Idea', x: 40, y: 2400 } }, live());
    expect(height(r.board, IDEAS_LANE)).toBe(2400 + CARD_H + GAP);
    expect(r.board.layout).toEqual({ headerWidth: 0, contentWidth: 3200 });
    expect(mainBoardType.growsLanes).toBe(true);
    expect(storyMapBoardType.growsLanes).toBeUndefined();
  });
});
