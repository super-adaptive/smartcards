// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DEFAULT_POLICIES } from '../../shared/org';
import { ApiError, createBoard, fetchTemplates } from '../api';
import { type Roles, RolesContext } from '../canvas/roles';
import { NewBoardAtPoint, NewBoardButton } from './NewBoardButton';

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  createBoard: vi.fn(),
  fetchTemplates: vi.fn(),
}));

const TEMPLATES = [
  {
    id: 'builtin-act-and-respond',
    name: 'Act & Respond',
    description: '',
    boardType: 'main' as const,
    version: 1,
    builtIn: true,
    outline: { lanes: ['Inbox', 'Actions'], types: ['Action', 'Decision'] },
  },
  {
    id: 'mt',
    name: 'MT template',
    description: '',
    boardType: 'main' as const,
    version: 2,
    builtIn: false,
    outline: { lanes: ['Now'], types: [] },
  },
];

beforeEach(() => {
  vi.mocked(fetchTemplates).mockResolvedValue(TEMPLATES);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const roles = (over: Partial<Roles> = {}): Roles => ({
  roles: new Map(),
  canvas: 'member',
  orgAdmin: false,
  override: null,
  policies: DEFAULT_POLICIES,
  ...over,
});

const show = (r: Roles | null = roles(), taken: ReadonlySet<string> = new Set()) => {
  const onCreated = vi.fn();
  render(
    <RolesContext.Provider value={r}>
      <NewBoardButton canvasId="ops" taken={taken} onCreated={onCreated} />
    </RolesContext.Provider>,
  );
  return onCreated;
};

test('NewBoardButton is hidden without createBoard', () => {
  show(roles({ policies: { ...DEFAULT_POLICIES, createBoard: 'canvasAdmins' } }));
  expect(screen.queryByTestId('new-board')).toBeNull();
  cleanup();
  show(roles({ canvas: 'viewer' }));
  expect(screen.queryByTestId('new-board')).toBeNull();
});

test('creates with the name only and calls onCreated(board)', async () => {
  const made = { id: 'q3-planning', title: 'Q3 planning' };
  vi.mocked(createBoard).mockResolvedValue(made as never);
  const onCreated = show(roles(), new Set(['q3-planning-x']));
  fireEvent.click(screen.getByTestId('new-board'));
  const name = screen.getByLabelText('Board name');
  expect(document.activeElement).toBe(name);
  await userEvent.type(name, 'Q3 planning{Enter}');
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made));
  expect(createBoard).toHaveBeenCalledWith('q3-planning', 'Q3 planning', 'ops');
  // The form closes once the board is made.
  expect(screen.queryByLabelText('Board name')).toBeNull();
});

test('a taken id tries the next one', async () => {
  vi.mocked(createBoard)
    .mockRejectedValueOnce(new ApiError(409, 'board "plan-2" already exists'))
    .mockResolvedValue({ id: 'plan-3', title: 'Plan' } as never);
  const onCreated = show(roles(), new Set(['plan']));
  fireEvent.click(screen.getByTestId('new-board'));
  await userEvent.type(screen.getByLabelText('Board name'), 'Plan');
  fireEvent.click(screen.getByRole('button', { name: 'Create board' }));
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  expect(vi.mocked(createBoard).mock.calls.map((c) => c[0])).toEqual(['plan-2', 'plan-3']);
});

test("shows the server's refusal", async () => {
  vi.mocked(createBoard).mockRejectedValue(new ApiError(403, 'your role does not allow this'));
  const onCreated = show();
  fireEvent.click(screen.getByTestId('new-board'));
  await userEvent.type(screen.getByLabelText('Board name'), 'Plan{Enter}');
  expect((await screen.findByRole('alert')).textContent).toBe('Your role has changed: this was not saved.');
  expect(onCreated).not.toHaveBeenCalled();
  // The form stays open with the name, for another try.
  expect((screen.getByLabelText('Board name') as HTMLInputElement).value).toBe('Plan');
});

test('an empty name creates nothing; Esc closes the form and goes no further', async () => {
  const outer = vi.fn();
  window.addEventListener('keydown', outer);
  show();
  fireEvent.click(screen.getByTestId('new-board'));
  fireEvent.click(screen.getByRole('button', { name: 'Create board' }));
  expect(createBoard).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByLabelText('Board name')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('new-board'));
  expect(outer).not.toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
  window.removeEventListener('keydown', outer);
});

test('+ Board offers Brainstorm, gated by createsBoard', async () => {
  // Without createBoard there is no button, so no way to make a brainstorm either.
  show(roles({ canvas: 'viewer' }));
  expect(screen.queryByTestId('new-board')).toBeNull();
  cleanup();

  const made = { id: 'ideas', title: 'Ideas' };
  vi.mocked(createBoard).mockResolvedValue(made as never);
  const onCreated = show();
  fireEvent.click(screen.getByTestId('new-board'));
  // Board is the default: the plain request, as before.
  expect((screen.getByLabelText('Board') as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByLabelText('Brainstorm'));
  await userEvent.type(screen.getByLabelText('Brainstorm name'), 'Ideas{Enter}');
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made));
  expect(createBoard).toHaveBeenCalledWith('ideas', 'Ideas', 'ops', undefined, 'brainstorm');
});

test('New brainstorm here makes a brainstorm at the point', async () => {
  const made = { id: 'ideas', title: 'Ideas' };
  vi.mocked(createBoard).mockResolvedValue(made as never);
  const onCreated = vi.fn();
  render(
    <NewBoardAtPoint
      canvasId="ops"
      taken={new Set()}
      client={{ x: 10, y: 10 }}
      at={{ x: 40, y: 50 }}
      type="brainstorm"
      onCreated={onCreated}
      onClose={vi.fn()}
    />,
  );
  await userEvent.type(screen.getByLabelText('Brainstorm name'), 'Ideas{Enter}');
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made));
  expect(createBoard).toHaveBeenCalledWith('ideas', 'Ideas', 'ops', { x: 40, y: 50 }, 'brainstorm');
});

test('the Template select lists Blank, then the templates with their outline as the title', async () => {
  show();
  fireEvent.click(screen.getByTestId('new-board'));
  const select = (await screen.findByLabelText('Template')) as HTMLSelectElement;
  await waitFor(() => expect(select.options).toHaveLength(3));
  expect([...select.options].map((o) => o.text)).toEqual(['Blank', 'Act & Respond', 'MT template']);
  expect(select.options[1]?.title).toBe('Lanes: Inbox, Actions · Types: Action, Decision');
  expect(select.value).toBe('');
});

test('a chosen template is sent; a blank board sends none', async () => {
  vi.mocked(createBoard).mockResolvedValue({ id: 'q3', title: 'Q3' } as never);
  show();
  fireEvent.click(screen.getByTestId('new-board'));
  const select = await screen.findByLabelText('Template');
  await waitFor(() => expect((select as HTMLSelectElement).options).toHaveLength(3));
  await userEvent.selectOptions(select, 'mt');
  await userEvent.type(screen.getByLabelText('Board name'), 'Q3{Enter}');
  await waitFor(() => expect(createBoard).toHaveBeenCalledWith('q3', 'Q3', 'ops', undefined, undefined, 'mt'));
});

test('a vanished template says so and keeps the typed title', async () => {
  vi.mocked(createBoard).mockRejectedValue(new ApiError(404, 'template "mt" not found'));
  show();
  fireEvent.click(screen.getByTestId('new-board'));
  const select = await screen.findByLabelText('Template');
  await waitFor(() => expect((select as HTMLSelectElement).options).toHaveLength(3));
  await userEvent.selectOptions(select, 'mt');
  await userEvent.type(screen.getByLabelText('Board name'), 'Q3{Enter}');
  expect((await screen.findByRole('alert')).textContent).toBe('template "mt" not found');
  expect((screen.getByLabelText('Board name') as HTMLInputElement).value).toBe('Q3');
});
