// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { cardFixture, makeBoard } from '../../shared/testing';
import { CardBack, fitScale } from './CardBack';

afterEach(cleanup);

test('the back is read-only text: no controls, no anchors, even for links', () => {
  const board = makeBoard();
  board.fields = [{ id: 'f-site', name: 'Site', kind: 'link' }];
  const card = cardFixture({
    title: 'Read me',
    description: 'Why it exists',
    link: 'https://example.com/a',
    fields: { 'f-site': 'https://example.com/b' },
    notes: [{ id: 'n1', text: 'a note', by: { kind: 'person', personId: 'p-dylan' }, at: '2026-10-28T20:00:00.000Z' }],
  });
  board.cards = [card];
  const { container } = render(<CardBack card={card} board={board} />);
  expect(container.querySelector('input, select, textarea, button, a')).toBeNull();
  expect(container.textContent).toContain('Read me');
  expect(container.textContent).toContain('Why it exists');
  expect(container.textContent).toContain('https://example.com/a');
  expect(container.textContent).toContain('https://example.com/b');
  expect(container.textContent).toContain('a note');
});

test('fitScale never enlarges and shrinks content to fit the box', () => {
  const box = { width: 176, height: 110 };
  expect(fitScale({ width: 100, height: 50 }, box)).toBe(1);
  const tall = fitScale({ width: 176, height: 440 }, box);
  expect(tall).toBeLessThan(1);
  expect(440 * tall).toBeLessThanOrEqual(110 + 1e-9);
  const wide = fitScale({ width: 880, height: 60 }, box);
  expect(880 * wide).toBeLessThanOrEqual(176 + 1e-9);
  expect(fitScale({ width: 0, height: 0 }, box)).toBe(1);
});

test('the back says what this card does and what is done to it', () => {
  const board = makeBoard();
  const b = cardFixture({ id: 'b', title: 'B' });
  const a = cardFixture({ id: 'a', title: 'A' });
  board.cards = [a, b];
  board.relations = [{ id: 'r1', typeId: 'blocks', from: 'b', to: 'a' }];
  const back = (card: typeof a) => render(<CardBack card={card} board={board} />).container.textContent ?? '';
  const fromB = back(b);
  expect(fromB).toContain('Blocks A');
  cleanup();
  const fromA = back(a);
  expect(fromA).toContain('Blocked by B');
  expect(fromA).not.toMatch(/[←→]/);
  expect(fromB).not.toMatch(/[←→]/);
});

test('a custom type without inverse reads as a sentence with the other card as subject on the target', () => {
  const board = makeBoard();
  board.relationTypes = [
    ...board.relationTypes,
    { id: 'dep', name: 'Depends on', color: '#888', style: 'solid' } as never,
  ];
  const a = cardFixture({ id: 'a', title: 'A' });
  const b = cardFixture({ id: 'b', title: 'B' });
  board.cards = [a, b];
  board.relations = [{ id: 'r1', typeId: 'dep', from: 'a', to: 'b' }];
  expect(render(<CardBack card={a} board={board} />).container.textContent).toContain('Depends on B');
  cleanup();
  expect(render(<CardBack card={b} board={board} />).container.textContent).toContain('A depends on this card');
});

test('a relation of an unknown type falls back to its type id', () => {
  const board = makeBoard();
  const a = cardFixture({ id: 'a', title: 'A' });
  const b = cardFixture({ id: 'b', title: 'B' });
  board.cards = [a, b];
  board.relations = [{ id: 'r1', typeId: 'ghost', from: 'a', to: 'b' }];
  const text = render(<CardBack card={a} board={board} />).container.textContent ?? '';
  expect(text).toContain('ghost B');
  expect(text).not.toContain('undefined');
});

test('a linked card names its issue on the back, with when it was synced and the URL', () => {
  const board = makeBoard();
  const card = cardFixture({
    external: {
      provider: 'github',
      key: 'acme/web#12',
      url: 'https://github.com/acme/web/issues/12',
      importedVersion: 'v1',
      exportedVersion: null,
      syncedAt: '2026-11-14T09:00:00.000Z',
    },
  });
  board.cards = [card];
  const { getByTestId } = render(<CardBack card={card} board={board} />);
  const line = getByTestId('ext-back-c1').textContent ?? '';
  expect(line).toContain('GitHub acme/web#12');
  expect(line).toContain('imported');
  expect(line).toContain('https://github.com/acme/web/issues/12');
});

test('a card a two-way sync flagged says so on the back', () => {
  const board = makeBoard();
  const card = cardFixture({
    syncMarks: [
      { kind: 'conflict', field: 'title', at: '2026-11-14T09:00:00.000Z' },
      { kind: 'unmapped', field: 'status', at: '2026-11-14T09:00:00.000Z' },
    ],
  });
  board.cards = [card];
  const { getByTestId } = render(<CardBack card={card} board={board} />);
  expect(getByTestId('sync-back-c1').textContent).toBe('Sync conflict: title · Not synced: status');
});
