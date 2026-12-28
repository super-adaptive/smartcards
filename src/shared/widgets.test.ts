import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { createBoard } from './defaults';
import { initStoryMap } from './storyMap';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';
import { validateBoard } from './validate';
import { laneWidgets, MAX_LANE_WIDGETS, type Widget, widgetsOf } from './widgets';

const write = (): ApplyContext => ({ actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true });
const run = (board: Board, command: Command) => applyCommand(board, command, write());

function refusal(board: Board, command: Command) {
  try {
    run(board, command);
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a refusal');
}

function withGoal(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [{ id: 'v1', title: 'Launch', target: null, achieved: null }];
  return b;
}

const counts = (laneId = 'lane-a') => ({ type: 'widget.add', widget: { laneId, kind: 'statusCounts' } }) as const;

describe('widget commands', () => {
  test('widget.add appends to the lane, fills the id and is undone by widget.remove', () => {
    const r = run(withGoal(), counts());
    expect(widgetsOf(r.board)).toEqual([{ id: 'id-1', laneId: 'lane-a', kind: 'statusCounts' }]);
    expect(r.resolved).toEqual({
      type: 'widget.add',
      widget: { id: 'id-1', laneId: 'lane-a', kind: 'statusCounts' },
      index: 0,
    });
    expect(r.inverse).toEqual({ type: 'widget.remove', widgetId: 'id-1' });
    expect(r.cardIds).toEqual([]);
    expect(widgetsOf(run(r.board, r.inverse!).board)).toEqual([]);
  });

  test('a board without widgets has none; widgetsOf never returns undefined', () => {
    expect(widgetsOf(makeBoard())).toEqual([]);
    expect(makeBoard().widgets).toBeUndefined();
  });

  test('widget.add places at an index among the lane widgets only', () => {
    let b = withGoal();
    b = run(b, { type: 'widget.add', widget: { id: 'a1', laneId: 'lane-a', kind: 'statusCounts' } }).board;
    b = run(b, { type: 'widget.add', widget: { id: 'b1', laneId: 'lane-b', kind: 'statusCounts' } }).board;
    b = run(b, {
      type: 'widget.add',
      widget: { id: 'a0', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', weeks: 6 },
      index: 0,
    }).board;
    expect(laneWidgets(b, 'lane-a').map((w) => w.id)).toEqual(['a0', 'a1']);
    expect(laneWidgets(b, 'lane-b').map((w) => w.id)).toEqual(['b1']);
    expect(refusal(b, { type: 'widget.add', widget: { laneId: 'lane-a', kind: 'statusCounts' }, index: 3 }).code).toBe(
      'invalid',
    );
  });

  test('widget.add refuses an unknown lane, a duplicate id and a bad shape', () => {
    const b = run(withGoal(), {
      type: 'widget.add',
      widget: { id: 'w', laneId: 'lane-a', kind: 'statusCounts' },
    }).board;
    expect(refusal(b, counts('nope')).code).toBe('not_found');
    expect(refusal(b, { type: 'widget.add', widget: { id: 'w', laneId: 'lane-a', kind: 'statusCounts' } }).code).toBe(
      'conflict',
    );
    const bad = (widget: object) => refusal(withGoal(), { type: 'widget.add', widget } as unknown as Command).message;
    expect(bad({ laneId: 'lane-a', kind: 'pie' })).toMatch(/kind/);
    expect(bad({ laneId: 'lane-a', kind: 'burnup', valueCardId: '' })).toMatch(/value card/);
    expect(bad({ laneId: 'lane-a', kind: 'statusCounts', valueCardId: 'v1' })).toMatch(/value card/);
    expect(bad({ laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', weeks: 13 })).toMatch(/weeks/);
    expect(bad({ laneId: 'lane-a', kind: 'statusCounts', weeks: 4 })).toMatch(/weeks/);
    expect(bad({ laneId: 'lane-a', kind: 'statusCounts', title: 'x'.repeat(81) })).toMatch(/title/);
  });

  test(`a lane holds at most ${MAX_LANE_WIDGETS} widgets`, () => {
    let b = withGoal();
    const add = (id: string, laneId = 'lane-a'): Command => ({
      type: 'widget.add',
      widget: { id, laneId, kind: 'statusCounts' },
    });
    for (let i = 0; i < MAX_LANE_WIDGETS; i++) b = run(b, add(`w${i}`)).board;
    expect(refusal(b, add('more')).message).toMatch(/at most 6 widgets/);
    // Another lane still has room.
    expect(widgetsOf(run(b, add('more', 'lane-b')).board)).toHaveLength(MAX_LANE_WIDGETS + 1);
  });

  test('widget.update changes only what it names; its inverse puts back only that', () => {
    let b = run(withGoal(), {
      type: 'widget.add',
      widget: { id: 'w', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', title: 'Old' },
    }).board;
    const r = run(b, { type: 'widget.update', widgetId: 'w', patch: { weeks: 8 } });
    expect(widgetsOf(r.board)[0]).toEqual({
      id: 'w',
      laneId: 'lane-a',
      kind: 'burnup',
      valueCardId: 'v1',
      title: 'Old',
      weeks: 8,
    });
    expect(r.inverse).toEqual({ type: 'widget.update', widgetId: 'w', patch: { weeks: null } });
    b = run(r.board, { type: 'widget.update', widgetId: 'w', patch: { title: 'New' } }).board;
    b = run(b, r.inverse!).board;
    expect(widgetsOf(b)[0]).toEqual({ id: 'w', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', title: 'New' });
    const cleared = run(b, { type: 'widget.update', widgetId: 'w', patch: { title: null } });
    expect(widgetsOf(cleared.board)[0]!.title).toBeUndefined();
    expect(cleared.inverse).toEqual({ type: 'widget.update', widgetId: 'w', patch: { title: 'New' } });
  });

  test('a burn-up without a goal follows its lane; clearing the goal turns a goal burn-up into a lane one', () => {
    let b = run(withGoal(), { type: 'widget.add', widget: { id: 'w', laneId: 'lane-a', kind: 'burnup' } }).board;
    expect(widgetsOf(b)[0]).toEqual({ id: 'w', laneId: 'lane-a', kind: 'burnup' });
    b = run(b, { type: 'widget.update', widgetId: 'w', patch: { valueCardId: 'v1' } }).board;
    const r = run(b, { type: 'widget.update', widgetId: 'w', patch: { valueCardId: null } });
    expect(widgetsOf(r.board)[0]).toEqual({ id: 'w', laneId: 'lane-a', kind: 'burnup' });
    expect(r.inverse).toEqual({ type: 'widget.update', widgetId: 'w', patch: { valueCardId: 'v1' } });
  });

  test('widget.update refuses the kind, an unknown widget and a goal on a status-counts widget', () => {
    const b = run(withGoal(), {
      type: 'widget.add',
      widget: { id: 'w', laneId: 'lane-a', kind: 'statusCounts' },
    }).board;
    expect(refusal(b, { type: 'widget.update', widgetId: 'w', patch: { kind: 'burnup' } } as never).message).toMatch(
      /"kind" cannot be patched/,
    );
    expect(refusal(b, { type: 'widget.update', widgetId: 'x', patch: {} }).code).toBe('not_found');
    expect(refusal(b, { type: 'widget.update', widgetId: 'w', patch: { valueCardId: 'v1' } }).code).toBe('invalid');
  });

  test('widget.move reorders and moves across lanes; its inverse puts it back', () => {
    let b = withGoal();
    for (const id of ['w1', 'w2', 'w3']) {
      b = run(b, { type: 'widget.add', widget: { id, laneId: 'lane-a', kind: 'statusCounts' } }).board;
    }
    const up = run(b, { type: 'widget.move', widgetId: 'w3', laneId: 'lane-a', index: 0 });
    expect(laneWidgets(up.board, 'lane-a').map((w) => w.id)).toEqual(['w3', 'w1', 'w2']);
    expect(up.inverse).toEqual({ type: 'widget.move', widgetId: 'w3', laneId: 'lane-a', index: 2 });
    expect(laneWidgets(run(up.board, up.inverse!).board, 'lane-a').map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
    const across = run(b, { type: 'widget.move', widgetId: 'w2', laneId: 'lane-b', index: 0 });
    expect(laneWidgets(across.board, 'lane-a').map((w) => w.id)).toEqual(['w1', 'w3']);
    expect(laneWidgets(across.board, 'lane-b').map((w) => w.id)).toEqual(['w2']);
    const back = run(across.board, across.inverse!).board;
    expect(laneWidgets(back, 'lane-a').map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
    expect(refusal(b, { type: 'widget.move', widgetId: 'w1', laneId: 'lane-a', index: 3 }).code).toBe('invalid');
    expect(refusal(b, { type: 'widget.move', widgetId: 'w1', laneId: 'nope', index: 0 }).code).toBe('not_found');
  });

  test('widget.remove is undone at the same place, whole', () => {
    let b = withGoal();
    for (const id of ['w1', 'w2']) {
      b = run(b, {
        type: 'widget.add',
        widget: { id, laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', weeks: 2, title: id },
      }).board;
    }
    const r = run(b, { type: 'widget.remove', widgetId: 'w1' });
    expect(r.inverse).toEqual({
      type: 'widget.add',
      widget: { id: 'w1', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1', weeks: 2, title: 'w1' },
      index: 0,
    });
    expect(run(r.board, r.inverse!).board.widgets).toEqual(b.widgets);
    // The last widget going leaves no empty list behind.
    expect(run(r.board, { type: 'widget.remove', widgetId: 'w2' }).board.widgets).toBeUndefined();
  });

  test('a burn-up keeps working after its goal goes, and can be restored without it', () => {
    let b = run(withGoal(), {
      type: 'widget.add',
      widget: { id: 'w', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1' },
    }).board;
    b = run(b, { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' }).board;
    const removed = run(b, { type: 'widget.remove', widgetId: 'w' });
    expect(widgetsOf(run(removed.board, removed.inverse!).board)).toHaveLength(1);
  });

  test('a lane with widgets cannot be deleted', () => {
    const b = run(withGoal(), counts('lane-b')).board;
    expect(refusal(b, { type: 'lane.delete', laneId: 'lane-b' })).toEqual({
      code: 'conflict',
      message: 'lane "lane-b" still has 1 widget',
    });
  });

  test('widget commands touch no card and replay without the board types', () => {
    const b = withGoal();
    b.cards = [cardFixture()];
    const r = run(b, counts());
    const replayed = applyCommand(b, r.resolved, { actor: asPerson, ...ctx() });
    expect(replayed.board.widgets).toEqual(r.board.widgets);
  });

  test('a story map refuses widgets', () => {
    const main = createBoard('main', 'Main');
    main.lanes = [{ id: 'l1', title: 'Lane 1', height: 240, valueCards: [] }];
    const map = initStoryMap(createBoard('map', 'Map'), { linked: main });
    if (Array.isArray(map)) throw new Error(map.join('; '));
    map.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
    const lane = map.lanes[0]!.id;
    expect(refusal(map, counts(lane)).message).toMatch(/does not allow "widget.add"/);
  });

  test('validateBoard reports widgets on missing lanes and duplicate ids', () => {
    const b = withGoal();
    b.widgets = [
      { id: 'w', laneId: 'lane-a', kind: 'statusCounts' },
      { id: 'w', laneId: 'gone', kind: 'statusCounts' },
    ];
    const errors = validateBoard(b);
    expect(errors).toContain('duplicate widget id "w"');
    expect(errors.some((e) => e.includes('unknown lane "gone"'))).toBe(true);
  });

  test('a stored burndown widget validates and adds as a burn-down', () => {
    const widget: Widget = { id: 'w', laneId: 'lane-a', kind: 'burndown', valueCardId: 'v1', weeks: 2 };
    expect(validateBoard({ ...withGoal(), widgets: [widget] })).toEqual([]);
    const r = run(withGoal(), { type: 'widget.add', widget });
    expect(widgetsOf(r.board)).toEqual([widget]);
  });

  test('a burn-down takes weeks and a goal like a burn-up', () => {
    const bad = (widget: object) => refusal(withGoal(), { type: 'widget.add', widget } as unknown as Command).message;
    expect(bad({ laneId: 'lane-a', kind: 'burndown', weeks: 13 })).toMatch(/weeks/);
    expect(bad({ laneId: 'lane-a', kind: 'burndown', valueCardId: '' })).toMatch(/value card/);
    expect(bad({ laneId: 'lane-a', kind: 'statusCounts', valueCardId: 'v1' })).toMatch(/burn-up or burn-down/);
    expect(bad({ laneId: 'lane-a', kind: 'statusCounts', weeks: 2 })).toMatch(/burn-up or burn-down has weeks/);
  });
});
