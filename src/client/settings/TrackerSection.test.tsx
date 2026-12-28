// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import type { PublicConnection } from '../../shared/trackers';

const api = vi.hoisted(() => ({
  fetchTrackerProviders: vi.fn(),
  fetchTracker: vi.fn(),
  fetchTrackerStates: vi.fn(),
  saveTracker: vi.fn(),
  removeTracker: vi.fn(),
  runTrackerSync: vi.fn(),
  runTrackerImport: vi.fn(),
  runTrackerExport: vi.fn(),
}));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { TrackerSection } from './TrackerSection';

const saved: PublicConnection = {
  boardId: 'b1',
  provider: 'github',
  target: 'acme/web',
  mapping: { laneId: null, statuses: [], types: [], people: [] },
  hasSecret: true,
  updatedAt: '2026-11-14T09:00:00.000Z',
  updatedBy: 'u-1',
};

afterEach(cleanup);
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.fetchTrackerProviders.mockResolvedValue([
    { id: 'github', label: 'GitHub' },
    { id: 'linear', label: 'Linear' },
  ]);
  api.fetchTracker.mockResolvedValue({ connection: null, health: null });
  api.saveTracker.mockResolvedValue(saved);
});

const show = () => render(<TrackerSection id="tracker" board={makeBoard()} active />);

test('the token is sent once and the field is empty again after saving', async () => {
  show();
  await userEvent.type(await screen.findByLabelText('Repository'), 'acme/web');
  await userEvent.type(screen.getByLabelText('Token'), 'ghp_secret');
  await userEvent.selectOptions(screen.getByLabelText('Done state'), 'closed');
  await userEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() => expect(api.saveTracker).toHaveBeenCalled());
  expect(api.saveTracker.mock.calls[0]).toEqual([
    'b1',
    {
      provider: 'github',
      target: 'acme/web',
      secret: 'ghp_secret',
      mapping: { laneId: null, statuses: [{ statusId: 'done', state: 'closed', label: null }], types: [], people: [] },
      sync: null,
    },
  ]);
  expect((await screen.findByTestId('tracker-result')).textContent).toContain('Connection saved');
  expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Token') as HTMLInputElement).placeholder).toMatch(/Saved/);
  expect(document.body.textContent).not.toContain('ghp_secret');
});

test('a saved connection offers import and export and says what they did', async () => {
  api.fetchTracker.mockResolvedValue({ connection: saved, health: null });
  api.runTrackerImport.mockResolvedValue({ created: 2, updated: 1, unchanged: 3, skipped: [], seq: 9 });
  show();
  await userEvent.click(await screen.findByRole('button', { name: 'Import issues' }));
  expect(api.runTrackerImport).toHaveBeenCalledWith('b1', { query: { state: 'open' } });
  expect((await screen.findByTestId('tracker-result')).textContent).toContain(
    'Imported: 2 new, 1 updated, 3 unchanged',
  );
});

test('a sync is set with its direction and interval, and its health shows with Sync now', async () => {
  show();
  await userEvent.type(await screen.findByLabelText('Repository'), 'acme/web');
  await userEvent.type(screen.getByLabelText('Token'), 'ghp_secret');
  await userEvent.selectOptions(screen.getByLabelText('Sync'), 'in');
  expect(document.body.textContent).toContain('read-only on the board');
  await userEvent.clear(screen.getByLabelText('Sync every'));
  await userEvent.type(screen.getByLabelText('Sync every'), '10');
  const synced: PublicConnection = { ...saved, sync: { direction: 'in', everyMinutes: 10 } };
  api.saveTracker.mockResolvedValue(synced);
  const health = {
    lastRun: {
      at: '2026-11-14T09:05:00.000Z',
      ok: false,
      error: 'the tracker is down',
      created: 0,
      updated: 0,
      skipped: [],
    },
    nextRunAt: '2026-11-14T09:15:00.000Z',
    running: false,
    failures: 1,
  };
  api.fetchTracker.mockResolvedValue({ connection: synced, health });
  await userEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() => expect(api.saveTracker).toHaveBeenCalled());
  expect(api.saveTracker.mock.calls[0]![1].sync).toEqual({ direction: 'in', everyMinutes: 10 });
  expect((await screen.findByTestId('tracker-health')).textContent).toMatch(/failed: the tracker is down · retry/);
  api.runTrackerSync.mockResolvedValue({
    ...health,
    lastRun: { ...health.lastRun, ok: true, error: undefined, created: 2 },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Sync now' }));
  await waitFor(() => expect(screen.getByTestId('tracker-health').textContent).toMatch(/: 2 new, 0 updated · next/));
});

const WORKFLOW = [
  { name: 'Backlog', role: 'open' },
  { name: 'Todo', role: 'open' },
  { name: 'In Progress', role: 'open' },
  { name: 'Done', role: 'closed' },
];

test('GitHub asks for a repository and Open/Closed with a label; Linear for a team, a project and its workflow states', async () => {
  show();
  expect(await screen.findByLabelText('Repository')).toBeTruthy();
  const options = (label: string) =>
    [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);
  expect(options('Done state')).toEqual(['Not mapped', 'Open', 'Closed']);
  expect(screen.getByLabelText('Done label')).toBeTruthy();

  await userEvent.selectOptions(screen.getByLabelText('Provider'), 'linear');
  expect(screen.queryByLabelText('Repository')).toBeNull();
  expect(screen.queryByLabelText('Done label')).toBeNull();
  await userEvent.type(screen.getByLabelText('Team'), 'MEM');
  await userEvent.type(screen.getByLabelText('Project'), 'Roadmap');
  await userEvent.type(screen.getByLabelText('API key'), 'lin_api_secret');
  expect(options('Done state')).toEqual(['Not mapped']);
  api.fetchTrackerStates.mockResolvedValue(WORKFLOW);
  await userEvent.click(screen.getByRole('button', { name: 'Load workflow states' }));
  expect(api.fetchTrackerStates).toHaveBeenCalledWith('b1', {
    provider: 'linear',
    target: 'MEM/Roadmap',
    secret: 'lin_api_secret',
  });
  await waitFor(() => expect(options('Done state')).toEqual(['Not mapped', 'Backlog', 'Todo', 'In Progress', 'Done']));
  await userEvent.selectOptions(screen.getByLabelText('In progress state'), 'In Progress');
  await userEvent.selectOptions(screen.getByLabelText('Done state'), 'Done');
  await userEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() => expect(api.saveTracker).toHaveBeenCalled());
  expect(api.saveTracker.mock.calls[0]![1]).toMatchObject({
    provider: 'linear',
    target: 'MEM/Roadmap',
    secret: 'lin_api_secret',
    mapping: {
      statuses: [
        { statusId: 'in-progress', state: 'In Progress', label: null },
        { statusId: 'done', state: 'Done', label: null },
      ],
    },
  });
});

test('a saved Linear connection loads its workflow states and shows its mapped ones', async () => {
  const linear: PublicConnection = {
    ...saved,
    provider: 'linear',
    target: 'MEM',
    mapping: { laneId: null, statuses: [{ statusId: 'done', state: 'Done', label: null }], types: [], people: [] },
  };
  api.fetchTracker.mockResolvedValue({ connection: linear, health: null });
  api.fetchTrackerStates.mockResolvedValue(WORKFLOW);
  show();
  expect(((await screen.findByLabelText('Team')) as HTMLInputElement).value).toBe('MEM');
  expect((screen.getByLabelText('Done state') as HTMLSelectElement).value).toBe('Done');
  await waitFor(() => expect(api.fetchTrackerStates).toHaveBeenCalledWith('b1', { provider: 'linear', target: 'MEM' }));
  await waitFor(() =>
    expect([...(screen.getByLabelText('Done state') as HTMLSelectElement).options].map((o) => o.value)).toContain(
      'Todo',
    ),
  );
  expect((screen.getByLabelText('API key') as HTMLInputElement).placeholder).toMatch(/Saved/);
});
