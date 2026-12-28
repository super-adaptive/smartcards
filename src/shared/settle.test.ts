import { describe, expect, test } from 'vitest';
import { celebrationFor } from './celebrate';
import { applyCommand, CommandError } from './commands';
import { linkedProgress } from './derive';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, ChangeEntry, Command } from './types';

function board(): Board {
  const b = makeBoard();
  b.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999999', badge: '-', key: '6', role: 'dropped' });
  b.lanes[0]!.valueCards = [{ id: 'v1', title: 'Goal', target: null, achieved: null }];
  b.cards = [
    cardFixture({ id: 'c1', valueCardIds: ['v1'] }),
    cardFixture({ id: 'c2', valueCardIds: ['v1'] }),
    cardFixture({ id: 'other', laneId: 'lane-b' }),
  ];
  return b;
}
const run = (b: Board, cmd: Command, settle = true, actor: Actor = asPerson) =>
  applyCommand(b, cmd, { actor, ...ctx(), settle });
const done = (id: string): Command => ({ type: 'card.setStatus', cardId: id, statusId: 'done' });
const vc = (b: Board) => b.lanes[0]!.valueCards[0]!;

function allDone(): Board {
  let b = board();
  b = run(b, done('c1')).board;
  return run(b, done('c2')).board;
}

describe('settle', () => {
  test('the last done achieves, in one change', () => {
    let b = run(board(), done('c1')).board;
    expect(vc(b).achieved).toBeNull();
    const r = run(b, done('c2'), true, asAgentSelf);
    b = r.board;
    expect(r.resolved.type).toBe('batch');
    expect(vc(b).achieved).not.toBeNull();
    expect(vc(b).auto).toBe(true);
    expect(vc(b).achieved!.by).toEqual(asAgentSelf);
  });

  test('undo of the last done un-achieves', () => {
    const b1 = run(board(), done('c1')).board;
    const r = run(b1, done('c2'));
    const back = run(r.board, r.inverse!).board;
    expect(back.cards.find((c) => c.id === 'c2')!.statusId).toBe('not-started');
    expect(vc(back).achieved).toBeNull();
    expect(vc(back).auto).toBeUndefined();
  });

  test('reopening un-achieves only an automatic achieve', () => {
    const reopened = run(allDone(), { type: 'card.setStatus', cardId: 'c1', statusId: 'not-started' }).board;
    expect(vc(reopened).achieved).toBeNull();
  });

  test('manual achieve is left alone', () => {
    let b = board();
    b = run(b, { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: true }).board;
    expect(vc(b).auto).toBeUndefined();
    b = run(b, done('c1')).board;
    b = run(b, done('c2')).board;
    expect(vc(b).auto).toBeUndefined();
    b = run(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'not-started' }).board;
    expect(vc(b).achieved).not.toBeNull();
  });

  test('linking an open card un-achieves an automatic achieve', () => {
    let b = allDone();
    b.cards.push(cardFixture({ id: 'c3' }));
    b = run(b, { type: 'card.update', cardId: 'c3', patch: { valueCardIds: ['v1'] } }).board;
    expect(vc(b).achieved).toBeNull();
  });

  test('undropping a linked card un-achieves an automatic achieve', () => {
    let b = board();
    b = run(b, done('c1')).board;
    b = run(b, { type: 'card.setStatus', cardId: 'c2', statusId: 'dropped' }).board;
    expect(vc(b).achieved).not.toBeNull();
    expect(linkedProgress(b, 'lane-a', 'v1')).toEqual({ done: 1, total: 1 });
    b = run(b, { type: 'card.setStatus', cardId: 'c2', statusId: 'not-started' }).board;
    expect(vc(b).achieved).toBeNull();
  });

  test('a batch settles once at the end', () => {
    const r = run(board(), { type: 'batch', commands: [done('c1'), done('c2')] });
    const achieves = (r.resolved as { commands: Command[] }).commands.filter((c) => c.type === 'valueCard.setAchieved');
    expect(achieves).toHaveLength(1);
    expect(vc(r.board).achieved).not.toBeNull();
  });

  test('0/0 never achieves', () => {
    let b = board();
    b = run(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'dropped' }).board;
    b = run(b, { type: 'card.setStatus', cardId: 'c2', statusId: 'dropped' }).board;
    expect(linkedProgress(b, 'lane-a', 'v1')).toEqual({ done: 0, total: 0 });
    expect(vc(b).achieved).toBeNull();
  });

  test('the lane closes on its last value card, with a celebration', () => {
    const b1 = run(board(), done('c1')).board;
    const r = run(b1, done('c2'));
    expect(celebrationFor(b1, r.board, { actor: asPerson } as ChangeEntry)).toBe('laneClosed');
    expect(celebrationFor(b1, r.board, { actor: asAgentSelf } as ChangeEntry)).toBe('cardDone');
  });

  test('no settle without the flag', () => {
    const r = run(allDone(), { type: 'card.setStatus', cardId: 'c1', statusId: 'not-started' }, false);
    expect(r.resolved.type).toBe('card.setStatus');
    expect(vc(r.board).achieved).not.toBeNull();
  });

  test('refuses a link across lanes', () => {
    const b = board();
    expect(() => run(b, { type: 'card.update', cardId: 'other', patch: { valueCardIds: ['v1'] } })).toThrow(
      CommandError,
    );
    expect(() => run(b, { type: 'card.create', card: { laneId: 'lane-b', title: 'x', valueCardIds: ['v1'] } })).toThrow(
      /lane/,
    );
  });

  test('moving a card to another lane drops its old links, and undo restores them', () => {
    const r = run(board(), { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 0, y: 0 });
    expect(r.board.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual([]);
    const back = run(r.board, r.inverse!).board;
    const c1 = back.cards.find((c) => c.id === 'c1')!;
    expect(c1.laneId).toBe('lane-a');
    expect(c1.valueCardIds).toEqual(['v1']);
  });

  test('a move away can auto-achieve the old value card', () => {
    let b = board();
    b = run(b, done('c1')).board;
    const r = run(b, { type: 'card.move', cardId: 'c2', laneId: 'lane-b', zoneId: 'must', x: 0, y: 0 });
    expect(vc(r.board).achieved).not.toBeNull();
    const back = run(r.board, r.inverse!).board;
    expect(vc(back).achieved).toBeNull();
    expect(back.cards.find((c) => c.id === 'c2')!.valueCardIds).toEqual(['v1']);
  });

  test('removing a value card drops links; undo restores them', () => {
    const r = run(board(), { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' });
    expect(r.board.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual([]);
    const back = run(r.board, r.inverse!).board;
    expect(back.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual(['v1']);
    expect(back.lanes[0]!.valueCards).toHaveLength(1);
  });

  test('delete then restore carries links; restore drops links to removed value cards', () => {
    const del = run(board(), { type: 'card.delete', cardId: 'c1' });
    expect(linkedProgress(del.board, 'lane-a', 'v1')).toEqual({ done: 0, total: 1 });
    const back = run(del.board, del.inverse!).board;
    expect(back.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual(['v1']);
    const removed = run(del.board, { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' }).board;
    const restored = run(removed, del.inverse!);
    expect(restored.board.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual([]);
  });
});
