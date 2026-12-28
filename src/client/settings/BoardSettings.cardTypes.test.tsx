// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import { type CardTypes, CardTypesContext } from '../cardTypes/useCardTypes';
import { BoardSettings } from './BoardSettings';

afterEach(cleanup);

const manifest = { id: 'risk', name: 'Risk', icon: '⚠️', version: '1', fields: [] };
const types: CardTypes = {
  get: (id) => (id === 'risk' ? { manifest, behavior: {} } : undefined),
  list: [{ manifest, behavior: {} }],
  unavailable: [{ id: 'broken', reason: 'syntax error' }],
  ready: true,
};

test('enables a code type', async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  board.types = board.types.filter((t) => t.id !== 'risk'); // a board without the built-in simple risk type
  render(
    <CardTypesContext.Provider value={types}>
      <BoardSettings board={board} exec={exec} onClose={() => {}} />
    </CardTypesContext.Provider>,
  );
  await userEvent.click(screen.getByRole('tab', { name: 'Types' }));
  const panel = screen.getByRole('tabpanel', { name: 'Types' });
  expect(within(panel).getByRole('note').textContent).toContain('syntax error');
  await userEvent.selectOptions(within(panel).getByLabelText('Code type'), 'risk');
  await userEvent.click(within(panel).getByRole('button', { name: 'Add code type' }));
  expect(within(panel).getByTestId('code-type-risk')).toBeTruthy();
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  const patch = exec.mock.calls[0]?.[0].patch;
  expect(patch.types.find((t: { id: string }) => t.id === 'risk')).toEqual({
    id: 'risk',
    name: 'Risk',
    icon: '⚠️',
    codeType: 'risk',
  });
});

test('the built-in simple risk type becomes the code type in place', async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  const count = board.types.length;
  render(
    <CardTypesContext.Provider value={types}>
      <BoardSettings board={board} exec={exec} onClose={() => {}} />
    </CardTypesContext.Provider>,
  );
  await userEvent.click(screen.getByRole('tab', { name: 'Types' }));
  const panel = screen.getByRole('tabpanel', { name: 'Types' });
  await userEvent.selectOptions(within(panel).getByLabelText('Code type'), 'risk');
  await userEvent.click(within(panel).getByRole('button', { name: 'Add code type' }));
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  const saved = exec.mock.calls[0]?.[0].patch.types;
  expect(saved).toHaveLength(count);
  expect(saved.find((t: { id: string }) => t.id === 'risk').codeType).toBe('risk');
});
