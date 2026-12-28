// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { fixtureType } from '../../shared/cardTypes/fixture';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { CardTypes } from '../cardTypes/useCardTypes';
import { gestureCommand } from './typeGestures';
import { type Shortcuts, useShortcuts } from './useShortcuts';

afterEach(cleanup);

const types: CardTypes = {
  get: (id) => (id === 'fixture' ? fixtureType : undefined),
  list: [fixtureType],
  unavailable: [],
  ready: true,
};
const board = makeBoard();
board.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
board.cards = [
  cardFixture({ id: 'c1', typeId: 'fx', typeData: { fixture: { v: '1', data: { count: 2 } } } }),
  cardFixture({ id: 'c2' }),
];

test('a type gesture on the hovered card sends its patch', () => {
  expect(gestureCommand(types, board, 'c1', '+')).toEqual({
    type: 'card.update',
    cardId: 'c1',
    patch: { typeData: { fixture: { v: '1', data: { count: 3 } } } },
  });
  expect(gestureCommand(types, board, 'c1', 'x')).toBeNull();
  expect(gestureCommand(types, board, 'c2', '+')).toBeNull();
  expect(gestureCommand({ ...types, get: () => undefined }, board, 'c1', '+')).toBeNull();
});

function Harness({ handlers }: { handlers: Shortcuts }) {
  useShortcuts(handlers);
  return null;
}

test('N still creates a card over a typed card, and the meeting keys never reach a type', async () => {
  const h = {
    onNewCard: vi.fn(),
    onFlip: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onEscape: vi.fn(),
    onGesture: vi.fn(() => true),
  };
  render(<Harness handlers={h} />);
  await userEvent.keyboard('nf');
  await userEvent.keyboard('{Meta>}z{/Meta}');
  expect(h.onNewCard).toHaveBeenCalledTimes(1);
  expect(h.onFlip).toHaveBeenCalledTimes(1);
  expect(h.onUndo).toHaveBeenCalledTimes(1);
  expect(h.onGesture).not.toHaveBeenCalled();
  await userEvent.keyboard('+');
  expect(h.onGesture).toHaveBeenCalledWith('+');
});
