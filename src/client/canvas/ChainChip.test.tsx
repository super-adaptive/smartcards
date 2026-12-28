// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ChainMarks } from '../../shared/chain';
import type { Rect } from '../../shared/layout';
import type { CardRef } from '../../shared/links';
import { cardFixture, makeBoard } from '../../shared/testing';
import { ChainChip, chainLabel, chipShown, sortRootRefs } from './ChainChip';
import { CardJumpContext, type CardJumpOptions, type CardTarget } from './cardJump';

afterEach(cleanup);

const ref = (boardId: string, cardId: string): CardRef => ({ boardId, cardId });

function marks(boards: number, cardCount: number, rootRefs: CardRef[]): ChainMarks {
  const cards = new Map<string, Set<string>>();
  for (let i = 0; i < boards; i++) cards.set(`b${i}`, new Set([`c${i}`]));
  return { mode: 'full', cards, roots: new Map(), impacted: new Map(), cardCount, rootRefs };
}

test('chainLabel names the mode: Chain, Upstream or Downstream', () => {
  expect(chainLabel({ ...marks(1, 2, []), mode: 'up' })).toBe('Upstream: 2 cards on 1 board');
  expect(chainLabel({ ...marks(2, 3, [ref('b0', 'c0')]), mode: 'down' })).toBe(
    'Downstream: 3 cards on 2 boards · 1 root block',
  );
});

test('the chip shows a one-card chain only outside full mode', () => {
  expect(chipShown(marks(1, 1, []))).toBe(false);
  expect(chipShown({ ...marks(1, 1, []), mode: 'up' })).toBe(true);
  expect(chipShown(null)).toBe(false);
});

test('chainLabel counts cards, boards and root blocks', () => {
  expect(chainLabel(marks(3, 7, [ref('b0', 'c0')]))).toBe('Chain: 7 cards on 3 boards · 1 root block');
  expect(chainLabel(marks(1, 2, []))).toBe('Chain: 2 cards on 1 board');
  expect(chainLabel(marks(2, 3, [ref('b0', 'c0'), ref('b1', 'c1')]))).toBe(
    'Chain: 3 cards on 2 boards · 2 root blocks',
  );
});

function setup(m: ChainMarks | null) {
  const jump = vi.fn<(t: CardTarget, o?: CardJumpOptions) => void>();
  const ui = (x: ChainMarks | null) => (
    <CardJumpContext.Provider value={jump}>
      <ChainChip marks={x} />
    </CardJumpContext.Provider>
  );
  const r = render(ui(m));
  return { jump, rerender: (x: ChainMarks | null) => r.rerender(ui(x)) };
}

test('without roots the chip is text, not a button', () => {
  setup(marks(1, 2, []));
  expect(screen.getByTestId('chain-chip').textContent).toBe('Chain: 2 cards on 1 board');
  expect(screen.queryByRole('button')).toBeNull();
});

test('clicks jump to the roots in turn, keeping the selection, and cycle', () => {
  const roots = [ref('b0', 'c0'), ref('b1', 'c1')];
  const { jump } = setup(marks(2, 3, roots));
  const chip = screen.getByRole('button');
  fireEvent.click(chip);
  fireEvent.click(chip);
  fireEvent.click(chip);
  expect(jump.mock.calls).toEqual([
    [roots[0], { keepSelection: true }],
    [roots[1], { keepSelection: true }],
    [roots[0], { keepSelection: true }],
  ]);
});

test('other roots restart the tour at the first', () => {
  const { jump, rerender } = setup(marks(2, 3, [ref('b0', 'c0'), ref('b1', 'c1')]));
  fireEvent.click(screen.getByRole('button'));
  const other = [ref('b1', 'c9'), ref('b0', 'c8')];
  rerender(marks(2, 3, other));
  fireEvent.click(screen.getByRole('button'));
  expect(jump.mock.calls[1]?.[0]).toEqual(other[0]);
});

test('nothing for no marks or a lone card', () => {
  const { rerender } = setup(null);
  expect(screen.queryByTestId('chain-chip')).toBeNull();
  rerender(marks(1, 1, []));
  expect(screen.queryByTestId('chain-chip')).toBeNull();
});

test('sortRootRefs: boards top then left, unframed last, then card index', () => {
  const a = { ...makeBoard(), id: 'a' };
  const b = { ...makeBoard(), id: 'b' };
  const u = { ...makeBoard(), id: 'u' };
  const card = (id: string) => cardFixture({ id });
  a.cards = [card('a1'), card('a2')];
  b.cards = [card('b1')];
  u.cards = [card('u1')];
  const frames = new Map<string, Rect>([
    ['a', { x: 500, y: 0, w: 10, h: 10 }],
    ['b', { x: 0, y: 0, w: 10, h: 10 }],
  ]);
  const boards = new Map([a, b, u].map((x) => [x.id, x]));
  const sorted = sortRootRefs([ref('u', 'u1'), ref('a', 'a2'), ref('a', 'a1'), ref('b', 'b1')], frames, boards);
  expect(sorted).toEqual([ref('b', 'b1'), ref('a', 'a1'), ref('a', 'a2'), ref('u', 'u1')]);
});
