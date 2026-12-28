// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Policies } from '../../shared/org';
import type { Me } from '../api';
import { testMe } from '../testSession';

const api = vi.hoisted(() => ({
  fetchCanvases: vi.fn(),
  fetchMe: vi.fn(),
  createCanvas: vi.fn(),
  sendCanvasCommand: vi.fn(),
  fetchUsers: vi.fn(),
}));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { SessionProvider } from '../session';
import { nav, Overview } from './Overview';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

const orgPolicy: Policies = { createCanvas: 'orgAdmins', createBoard: 'members' };
const memberPolicy: Policies = { createCanvas: 'members', createBoard: 'members' };

const stamp = '2026-11-12T09:30:00';
const canvases = () => [
  { id: 'default', name: 'Default', description: '', version: 1, boards: 3, changedAt: new Date(stamp).toISOString() },
  { id: 'ops', name: 'Ops', description: '', version: 1, boards: 1, changedAt: null },
];

/** The role on `ops` is `opsRole`; on `default` a member's. */
const roleOn = (opsRole: 'admin' | 'member') =>
  api.fetchMe.mockImplementation(async (id: string) => ({
    ...testMe(),
    canvas: { role: id === 'ops' ? opsRole : 'admin' },
    roles: {},
  }));

const renderAs = (me: Me, policies: Policies = orgPolicy) =>
  render(
    <SessionProvider session={{ ...me, policies }}>
      <Overview />
    </SessionProvider>,
  );

beforeEach(() => {
  api.fetchCanvases.mockReset().mockImplementation(async () => canvases());
  api.fetchMe.mockReset();
  api.createCanvas.mockReset();
  api.sendCanvasCommand.mockReset().mockResolvedValue({});
  api.fetchUsers.mockReset().mockResolvedValue([]);
  roleOn('member');
  vi.spyOn(nav, 'go').mockImplementation(() => {});
});

test('lists canvases with their board count and last change', async () => {
  renderAs(testMe({ orgAdmin: false }));
  const def = await screen.findByTestId('canvas-card-default');
  expect(within(def).getByText('3 boards')).toBeTruthy();
  expect(within(def).getByText('Changed 12 Nov 09:30')).toBeTruthy();
  const ops = screen.getByTestId('canvas-card-ops');
  expect(within(ops).getByText('1 board')).toBeTruthy();
  expect(within(ops).getByText('No changes yet')).toBeTruthy();
});

test('a click on a card opens ?canvas=<id>', async () => {
  renderAs(testMe({ orgAdmin: false }));
  fireEvent.click(await screen.findByTestId('canvas-card-ops'));
  expect(nav.go).toHaveBeenCalledWith('?canvas=ops');
});

test('New canvas is shown only when the createCanvas policy allows it', async () => {
  const { unmount } = renderAs(testMe({ orgAdmin: false }));
  await screen.findByTestId('canvas-card-ops');
  expect(screen.queryByTestId('new-canvas')).toBeNull();
  unmount();
  renderAs(testMe({ orgAdmin: false }), memberPolicy);
  expect(await screen.findByTestId('new-canvas')).toBeTruthy();
});

test('submitting a name makes the canvas and opens it', async () => {
  api.createCanvas.mockResolvedValue({ id: 'ops-2', name: 'Ops', boards: 0, changedAt: null });
  renderAs(testMe({ orgAdmin: true }));
  fireEvent.change(await screen.findByLabelText('Canvas name'), { target: { value: 'Ops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create canvas' }));
  await waitFor(() => expect(api.createCanvas).toHaveBeenCalledWith('Ops'));
  await waitFor(() => expect(nav.go).toHaveBeenCalledWith('?canvas=ops-2'));
});

test('rename and delete are shown to a canvas admin only, and the default canvas has no delete', async () => {
  renderAs(testMe({ orgAdmin: false }));
  await screen.findByTestId('canvas-card-ops');
  await waitFor(() => expect(screen.queryByTestId('rename-canvas-default')).not.toBeNull());
  expect(screen.queryByTestId('rename-canvas-ops')).toBeNull();
  expect(screen.queryByTestId('delete-canvas-ops')).toBeNull();
  expect(screen.queryByTestId('delete-canvas-default')).toBeNull();
});

test('rename is in place: Enter commits, Esc cancels', async () => {
  roleOn('admin');
  renderAs(testMe({ orgAdmin: false }));
  fireEvent.click(await screen.findByTestId('rename-canvas-ops'));
  const input = screen.getByLabelText('Canvas name for ops') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Operations' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(api.sendCanvasCommand).not.toHaveBeenCalled();
  expect(screen.getByTestId('canvas-card-ops').textContent).toContain('Ops');
  fireEvent.click(screen.getByTestId('rename-canvas-ops'));
  const again = screen.getByLabelText('Canvas name for ops') as HTMLInputElement;
  fireEvent.change(again, { target: { value: 'Operations' } });
  fireEvent.keyDown(again, { key: 'Enter' });
  await waitFor(() =>
    expect(api.sendCanvasCommand).toHaveBeenCalledWith(
      'ops',
      { type: 'canvas.update', patch: { name: 'Operations' } },
      expect.objectContaining({ kind: 'person' }),
    ),
  );
  expect(await screen.findByText('Operations')).toBeTruthy();
});

test('delete takes the canvas off the list and offers Undo, which restores it', async () => {
  roleOn('admin');
  renderAs(testMe({ orgAdmin: false }));
  fireEvent.click(await screen.findByTestId('delete-canvas-ops'));
  await waitFor(() =>
    expect(api.sendCanvasCommand).toHaveBeenCalledWith('ops', { type: 'canvas.delete' }, expect.anything()),
  );
  expect(await screen.findByText('Deleted "Ops"')).toBeTruthy();
  expect(screen.queryByTestId('canvas-card-ops')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(api.sendCanvasCommand).toHaveBeenCalledWith('ops', { type: 'canvas.restore' }, expect.anything()),
  );
  expect(await screen.findByTestId('canvas-card-ops')).toBeTruthy();
});

test('the delete notice goes after 10 seconds', async () => {
  roleOn('admin');
  renderAs(testMe({ orgAdmin: false }));
  const button = await screen.findByTestId('delete-canvas-ops');
  const timeout = vi.spyOn(globalThis, 'setTimeout');
  fireEvent.click(button);
  await screen.findByText('Deleted "Ops"');
  const call = timeout.mock.calls.find(([, ms]) => ms === 10_000);
  const expire = call?.[0] as () => void;
  expect(expire).toBeTypeOf('function');
  await act(async () => {
    expire();
  });
  expect(screen.queryByText('Deleted "Ops"')).toBeNull();
  timeout.mockRestore();
});

test('the Users tab is shown to the organisation admin only', async () => {
  const { unmount } = renderAs(testMe({ orgAdmin: false }));
  await screen.findByTestId('canvas-card-ops');
  expect(screen.getByRole('tab', { name: 'Canvases' })).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Users' })).toBeNull();
  unmount();
  renderAs(testMe({ orgAdmin: true }));
  expect(await screen.findByRole('tab', { name: 'Users' })).toBeTruthy();
});

test('?tab=users opens the Users tab for the organisation admin', async () => {
  window.history.replaceState(null, '', '/?tab=users');
  renderAs(testMe({ orgAdmin: true }));
  const tab = await screen.findByRole('tab', { name: 'Users' });
  expect(tab.getAttribute('aria-selected')).toBe('true');
  await waitFor(() => expect(api.fetchUsers).toHaveBeenCalled());
});

test('?tab=users shows the canvases to anyone else', async () => {
  window.history.replaceState(null, '', '/?tab=users');
  renderAs(testMe({ orgAdmin: false }));
  expect(await screen.findByTestId('canvas-card-ops')).toBeTruthy();
  expect(api.fetchUsers).not.toHaveBeenCalled();
});

test('an error goes when the next action starts', async () => {
  roleOn('admin');
  renderAs(testMe({ orgAdmin: false }));
  api.sendCanvasCommand.mockRejectedValueOnce(new Error('canvas "ops" is busy'));
  fireEvent.click(await screen.findByTestId('delete-canvas-ops'));
  expect(await screen.findByText('canvas "ops" is busy')).toBeTruthy();
  // The next action (a rename that succeeds) clears it.
  fireEvent.click(screen.getByTestId('rename-canvas-ops'));
  const input = screen.getByLabelText('Canvas name for ops') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Operations' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByText('Operations')).toBeTruthy();
  expect(screen.queryByText('canvas "ops" is busy')).toBeNull();
});
