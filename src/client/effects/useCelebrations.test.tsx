// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyCommand } from '../../shared/commands';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from '../../shared/testing';
import type { Actor, Board, ChangeEntry, Command } from '../../shared/types';
import { type CelebrationOpts, DONE_POP_MS, GOAL_GLOW_MS, LANE_CLOSED_MS, useCelebrations } from './useCelebrations';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lane A has one open goal (achieving it closes the lane); lane B has two (achieving one only glows). */
function board(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [{ id: 'g1', title: 'Ship the feed', target: null, achieved: null }];
  b.lanes[1]!.valueCards = [
    { id: 'g2', title: 'Two', target: null, achieved: null },
    { id: 'g3', title: 'Three', target: null, achieved: null },
  ];
  b.cards = [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2', laneId: 'lane-b' })];
  return b;
}

function setup(over: Partial<CelebrationOpts> = {}) {
  let listener: ((before: Board, after: Board, entry: ChangeEntry, meta: { live: boolean }) => void) | null = null;
  const onChange = vi.fn((fn: typeof listener) => {
    listener = fn;
    return () => {
      listener = null;
    };
  });
  const fire = vi.fn();
  const opts: CelebrationOpts = {
    enabled: true,
    lod: 'close',
    fire,
    locate: {
      card: () => ({ x: 400, y: 300 }),
      lane: () => ({ x: 100, y: 200, w: 800, h: 240 }),
      header: () => ({ x: 150, y: 300 }),
    },
    ...over,
  };
  const view = renderHook(() => useCelebrations(onChange as never, opts));
  const emit = (command: Command, actor: Actor = asPerson, before = board(), live = true) => {
    const r = applyCommand(before, command, { actor, ...ctx() });
    const entry: ChangeEntry = {
      seq: 1,
      at: ctx().now,
      actor,
      checkInId: null,
      command: r.resolved,
      inverse: r.inverse,
      cardIds: r.cardIds,
    };
    act(() => listener?.(before, r.board, entry, { live }));
  };
  return { view, fire, emit, onChange, hasListener: () => listener !== null };
}

const markDone: Command = { type: 'card.toggleDone', cardId: 'c1' };
const achieve = (laneId: string, valueCardId: string): Command => ({
  type: 'valueCard.setAchieved',
  laneId,
  valueCardId,
  achieved: true,
});

test('a card marked done pops for 500 ms with a small burst at its centre', () => {
  const s = setup();
  s.emit(markDone);
  expect([...s.view.result.current.popIds]).toEqual(['c1']);
  expect(s.fire).toHaveBeenCalledTimes(1);
  expect(s.fire).toHaveBeenCalledWith(
    expect.objectContaining({
      particleCount: 24,
      spread: 50,
      origin: { x: 400 / window.innerWidth, y: 300 / window.innerHeight },
    }),
  );
  act(() => void vi.advanceTimersByTime(DONE_POP_MS));
  expect(s.view.result.current.popIds.size).toBe(0);
});

test('agent completing a card triggers only the small effect', () => {
  const s = setup();
  // An agent finishing the last goal of a lane still only gets the card burst, no glow and no banner.
  const b = board();
  b.lanes[0]!.valueCards[0]!.achieved = null;
  s.emit(achieve('lane-a', 'g1'), asAgentSelf, b);
  expect(s.view.result.current.glowIds.size).toBe(0);
  expect(s.view.result.current.banner).toBeNull();
  s.emit(markDone, asAgentSelf);
  expect([...s.view.result.current.popIds]).toEqual(['c1']);
  expect(s.fire).toHaveBeenCalledTimes(1);
  expect(s.fire).toHaveBeenLastCalledWith(expect.objectContaining({ particleCount: 24 }));
  expect(s.view.result.current.banner).toBeNull();
});

test('a goal achieved glows its value card for 800 ms and bursts at the lane header', () => {
  const s = setup();
  s.emit(achieve('lane-b', 'g2'));
  expect([...s.view.result.current.glowIds]).toEqual(['g2']);
  expect(s.view.result.current.banner).toBeNull();
  expect(s.fire).toHaveBeenCalledTimes(1);
  expect(s.fire.mock.calls[0]![0].particleCount).toBeGreaterThan(24);
  act(() => void vi.advanceTimersByTime(GOAL_GLOW_MS));
  expect(s.view.result.current.glowIds.size).toBe(0);
});

test('a lane closed glows, sweeps and shows the banner for 2.5 s', () => {
  const s = setup();
  s.emit(achieve('lane-a', 'g1'));
  expect([...s.view.result.current.glowIds]).toEqual(['g1']);
  expect(s.view.result.current.banner).toBe('🎉 Ship the feed — achieved by Dylan');
  act(() => void vi.advanceTimersByTime(1200));
  expect(s.fire.mock.calls.length).toBeGreaterThan(1); // a sweep, not one burst
  act(() => void vi.advanceTimersByTime(LANE_CLOSED_MS - 1201));
  expect(s.view.result.current.banner).not.toBeNull();
  act(() => void vi.advanceTimersByTime(1));
  expect(s.view.result.current.banner).toBeNull();
  expect(s.view.result.current.glowIds.size).toBe(0);
});

test('reduced motion disables all effects', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
  const s = setup();
  s.emit(markDone);
  s.emit(achieve('lane-a', 'g1'));
  expect(s.fire).not.toHaveBeenCalled();
  expect(s.view.result.current.popIds.size).toBe(0);
  expect(s.view.result.current.glowIds.size).toBe(0);
  expect(s.view.result.current.banner).toBeNull();
});

test('entries replayed by a catch-up do not celebrate', () => {
  const s = setup();
  s.emit(markDone, asPerson, board(), false);
  s.emit(achieve('lane-a', 'g1'), asPerson, board(), false);
  expect(s.fire).not.toHaveBeenCalled();
  expect(s.view.result.current.popIds.size).toBe(0);
  expect(s.view.result.current.closingLaneIds.size).toBe(0);
  expect(s.view.result.current.banner).toBeNull();
});

test('a closing lane is held open for the whole celebration, then released', () => {
  const s = setup();
  s.emit(achieve('lane-a', 'g1'));
  expect([...s.view.result.current.closingLaneIds]).toEqual(['lane-a']);
  act(() => void vi.advanceTimersByTime(LANE_CLOSED_MS - 1));
  expect(s.view.result.current.closingLaneIds.size).toBe(1);
  act(() => void vi.advanceTimersByTime(1));
  expect(s.view.result.current.closingLaneIds.size).toBe(0);
});

test('marking the same card done again within the pop is not cut short by the first timer', () => {
  const s = setup();
  s.emit(markDone);
  act(() => void vi.advanceTimersByTime(DONE_POP_MS - 100));
  s.emit(markDone);
  act(() => void vi.advanceTimersByTime(150)); // the first pop's timer has fired by now
  expect([...s.view.result.current.popIds]).toEqual(['c1']);
  act(() => void vi.advanceTimersByTime(DONE_POP_MS));
  expect(s.view.result.current.popIds.size).toBe(0);
});

test('an agent closing many cards in a row gets one burst, not a storm', () => {
  const s = setup();
  s.emit(markDone, asAgentSelf);
  s.emit({ type: 'card.toggleDone', cardId: 'c2' }, asAgentSelf);
  expect(s.fire).toHaveBeenCalledTimes(1);
  expect([...s.view.result.current.popIds].sort()).toEqual(['c1', 'c2']);
});

test('unmounting while a sweep is queued fires nothing more', () => {
  const s = setup();
  s.emit(achieve('lane-a', 'g1'));
  const fired = s.fire.mock.calls.length;
  s.view.unmount();
  vi.advanceTimersByTime(LANE_CLOSED_MS);
  expect(s.fire).toHaveBeenCalledTimes(fired);
});

test('the setting off disables all effects', () => {
  const s = setup({ enabled: false });
  s.emit(markDone);
  expect(s.fire).not.toHaveBeenCalled();
  expect(s.view.result.current.popIds.size).toBe(0);
});

test('at far zoom a done card only flashes its tile: no confetti', () => {
  const s = setup({ lod: 'far' });
  s.emit(markDone);
  expect([...s.view.result.current.popIds]).toEqual(['c1']);
  expect(s.fire).not.toHaveBeenCalled();
});

test('an unrelated change does nothing, and unmounting unsubscribes', () => {
  const s = setup();
  s.emit({ type: 'card.update', cardId: 'c1', patch: { title: 'Renamed' } });
  expect(s.fire).not.toHaveBeenCalled();
  expect(s.hasListener()).toBe(true);
  s.view.unmount();
  expect(s.hasListener()).toBe(false);
});
