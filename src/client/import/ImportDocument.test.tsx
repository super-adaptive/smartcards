// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ImportAnswer } from '../api';

const api = vi.hoisted(() => ({ importDocument: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { ImportDocument } from './ImportDocument';

const MD = '## Wave 1\n**Theme**\n| Ticket | Description | Status |\n|---|---|---|\n| T-1 | One | Someday |';

const plan = (over: Partial<ImportAnswer> = {}): ImportAnswer => ({
  boardId: null,
  headers: ['Ticket', 'Description', 'Status'],
  columns: { key: 'Ticket', title: 'Description', description: null, status: 'Status', link: null, after: null },
  subheadings: 'goal',
  lanes: [{ title: 'Wave 1', new: true, cards: 1 }],
  goals: [{ lane: 'Wave 1', title: 'Theme', new: true, cards: 1 }],
  cards: { new: 1, updated: 0, unchanged: 0, items: [{ key: 'T-1', title: 'One', lane: 'Wave 1', outcome: 'new' }] },
  relations: { new: 0, removed: 0, unchanged: 0 },
  warnings: ['unknown status "Someday": new cards get "Not started", known cards keep theirs'],
  missing: [],
  applied: false,
  change: null,
  ...over,
});

afterEach(cleanup);
beforeEach(() => api.importDocument.mockReset());

test('paste, preview, pick a column, preview again, then confirm: the preview is exactly what is applied', async () => {
  const onApplied = vi.fn();
  const onClose = vi.fn();
  render(<ImportDocument target={{ canvasId: 'cv', at: { x: 1, y: 2 } }} onApplied={onApplied} onClose={onClose} />);
  const confirm = screen.getByRole('button', { name: 'Confirm import' });
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Preview' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: MD } });
  await userEvent.type(screen.getByLabelText('Board title'), 'Roadmap');

  api.importDocument.mockResolvedValueOnce(plan());
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(api.importDocument).toHaveBeenLastCalledWith(
    { canvasId: 'cv', at: { x: 1, y: 2 } },
    { markdown: MD, title: 'Roadmap', subheadings: 'goal', dry_run: true },
  );
  const summary = await screen.findByTestId('import-summary');
  expect(summary.textContent).toContain('1 lane (1 new): Wave 1');
  expect(summary.textContent).toContain('Cards: 1 new, 0 updated, 0 unchanged');
  expect(screen.getByTestId('import-warnings').textContent).toContain('unknown status "Someday"');
  expect((confirm as HTMLButtonElement).disabled).toBe(false);

  // The column picker shows the defaults; a change makes the preview stale until it is run again.
  const status = screen.getByLabelText('Status column') as HTMLSelectElement;
  expect(status.value).toBe('Status');
  await userEvent.selectOptions(status, '');
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  api.importDocument.mockResolvedValueOnce(plan({ warnings: [] }));
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(api.importDocument.mock.lastCall?.[1]).toMatchObject({ columns: { status: null }, dry_run: true });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));

  api.importDocument.mockResolvedValueOnce(
    plan({ boardId: 'roadmap', applied: true, change: { seq: 2, inverse: { type: 'batch', commands: [] } } }),
  );
  await userEvent.click(confirm);
  expect(api.importDocument.mock.lastCall?.[1]).toMatchObject({ columns: { status: null }, dry_run: false });
  await waitFor(() =>
    expect(onApplied).toHaveBeenCalledWith('roadmap', { seq: 2, inverse: { type: 'batch', commands: [] } }),
  );
  expect(onClose).toHaveBeenCalled();
});

test('into a board: a document the board already shows cannot be confirmed; a refusal is said', async () => {
  render(<ImportDocument target={{ boardId: 'b1' }} boardTitle="Plan" onApplied={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByRole('heading', { name: 'Import into Plan' })).toBeTruthy();
  expect(screen.queryByLabelText('Board title')).toBeNull();
  fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: MD } });
  api.importDocument.mockResolvedValueOnce(
    plan({
      boardId: 'b1',
      lanes: [{ title: 'Wave 1', new: false, cards: 1 }],
      goals: [{ lane: 'Wave 1', title: 'Theme', new: false, cards: 1 }],
      cards: { new: 0, updated: 0, unchanged: 1, items: [] },
      missing: [{ key: 'T-9', title: 'Gone', lane: 'Wave 1' }],
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(await screen.findByText('Not in the document anymore (1); they stay')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Confirm import' }) as HTMLButtonElement).disabled).toBe(true);

  await userEvent.click(screen.getByLabelText('Groups'));
  api.importDocument.mockRejectedValueOnce(new Error('the document has 1,001 rows; at most 1,000 cards'));
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(api.importDocument.mock.lastCall?.[1]).toMatchObject({ subheadings: 'group' });
  expect((await screen.findByRole('alert')).textContent).toBe('the document has 1,001 rows; at most 1,000 cards');
});

test('an uploaded .md file fills the paste area', async () => {
  render(<ImportDocument target={{ boardId: 'b1' }} boardTitle="Plan" onApplied={vi.fn()} onClose={vi.fn()} />);
  const file = new File([MD], 'roadmap.md', { type: 'text/markdown' });
  await userEvent.upload(screen.getByLabelText('Or upload a .md file'), file);
  await waitFor(() => expect((screen.getByLabelText('Markdown') as HTMLTextAreaElement).value).toBe(MD));
});
