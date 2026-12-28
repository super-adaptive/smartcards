// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { cardFixture, makeBoard } from '../../shared/testing';
import { type CardTypes, CardTypesContext, NO_CARD_TYPES } from '../cardTypes/useCardTypes';
import { CardEditor } from './CardEditor';

afterEach(cleanup);

const riskManifest = {
  id: 'risk',
  name: 'Risk',
  icon: '⚠️',
  version: '1',
  fields: [
    { id: 'likelihood', name: 'Likelihood', kind: 'integer' as const, min: 1, max: 5 },
    { id: 'impact', name: 'Impact', kind: 'integer' as const, min: 1, max: 5 },
  ],
};
const loaded: CardTypes = {
  get: (id) => (id === 'risk' ? { manifest: riskManifest, behavior: {} } : undefined),
  list: [{ manifest: riskManifest, behavior: {} }],
  unavailable: [],
  ready: true,
};

function setup(types: CardTypes, typeData?: object) {
  const board = makeBoard();
  board.types.push({ id: 'risk-code', name: 'Risk', icon: '⚠️', codeType: 'risk' });
  const card = cardFixture({ typeId: 'risk-code', ...(typeData ? { typeData: typeData as never } : {}) });
  board.cards = [card];
  const onCommand = vi.fn();
  render(
    <CardTypesContext.Provider value={types}>
      <CardEditor card={card} board={board} onCommand={onCommand} />
    </CardTypesContext.Provider>,
  );
  return { onCommand };
}

test('edits type fields and sends typeData', async () => {
  const { onCommand } = setup(loaded);
  await userEvent.type(screen.getByLabelText('Likelihood'), '3');
  await userEvent.tab();
  expect(onCommand).toHaveBeenCalledTimes(1);
  expect(onCommand.mock.calls[0]?.[0]).toEqual({
    type: 'card.update',
    cardId: 'c1',
    patch: { typeData: { risk: { v: '1', data: { likelihood: 3 } } } },
  });
});

test('refuses an out-of-range or fractional value inline, sending nothing', async () => {
  const { onCommand } = setup(loaded);
  await userEvent.type(screen.getByLabelText('Impact'), '7');
  await userEvent.tab();
  expect(onCommand).not.toHaveBeenCalled();
  expect((await screen.findByTestId('type-field-error')).textContent).toBe('Impact must be a whole number from 1 to 5');
  await userEvent.type(screen.getByLabelText('Impact'), '2.5');
  await userEvent.tab();
  expect(onCommand).not.toHaveBeenCalled();
});

test("shows the server's refusal inline", async () => {
  const { onCommand } = setup(loaded);
  onCommand.mockImplementation((_c, onError) => onError(new Error('server says no')));
  await userEvent.type(screen.getByLabelText('Likelihood'), '4');
  await userEvent.tab();
  expect((await screen.findByTestId('type-field-error')).textContent).toBe('server says no');
});

test('type fields are read-only when the type is unavailable', () => {
  const { onCommand } = setup({ ...NO_CARD_TYPES, ready: true }, { risk: { v: '1', data: { likelihood: 3 } } });
  expect(screen.getByTestId('type-fields-unavailable').textContent).toContain('type unavailable');
  const input = screen.getByLabelText('likelihood') as HTMLInputElement;
  expect(input.readOnly).toBe(true);
  expect(input.value).toBe('3');
  expect(onCommand).not.toHaveBeenCalled();
});
