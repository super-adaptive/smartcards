// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { CanvasLink } from '../../shared/links';
import { RequestsButton } from './BoardDecorator';
import { LinksContext } from './boardContexts';
import { testLink, testLinks } from './linkTesting';

afterEach(cleanup);

function setup(links: CanvasLink[]) {
  const outer = vi.fn();
  window.addEventListener('keydown', outer);
  render(
    <LinksContext.Provider value={testLinks(links, vi.fn().mockResolvedValue(undefined))}>
      <RequestsButton boardId="b" />
    </LinksContext.Provider>,
  );
  return outer;
}

test('the Requests button counts what is waiting on the board and mounts the list only while open', async () => {
  setup([testLink('l1'), testLink('l2', { to: { boardId: 'b', cardId: 'b2' } })]);
  const button = screen.getByTestId('link-requests-button');
  expect(button.textContent).toBe('Requests (2)');
  expect(screen.queryByTestId('link-requests')).toBeNull();
  await userEvent.click(button);
  expect(screen.getByTestId('link-requests')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
});

test('the Requests button is hidden when there is nothing to list', () => {
  setup([testLink('l1', { state: 'active', approval: null })]);
  expect(screen.queryByTestId('link-requests-button')).toBeNull();
});

test('Escape closes the list, returns the focus to the button and goes no further', async () => {
  setup([testLink('l1')]);
  const bubbled = vi.fn();
  document.addEventListener('keydown', bubbled);
  await userEvent.click(screen.getByTestId('link-requests-button'));
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('link-requests-button'));
  expect(bubbled).not.toHaveBeenCalled();
  document.removeEventListener('keydown', bubbled);
});

test('a press outside closes the list', async () => {
  setup([testLink('l1')]);
  await userEvent.click(screen.getByTestId('link-requests-button'));
  await userEvent.click(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
});
