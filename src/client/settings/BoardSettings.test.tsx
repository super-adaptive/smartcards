// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_POLICIES } from '../../shared/org';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { ApiError } from '../api';
import { RolesContext } from '../canvas/roles';
import { SessionProvider } from '../session';

const peopleApi = vi.hoisted(() => ({ fetchPeople: vi.fn().mockResolvedValue([]) }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...peopleApi }));

import { BoardSettings, slugId } from './BoardSettings';

afterEach(cleanup);

test('removing a used status shows the server conflict inline and keeps the list', async () => {
  const exec = vi.fn().mockRejectedValue(new ApiError(409, 'status "blocked" is used by 3 cards'));
  render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.click(
    within(within(panel).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );
  expect(within(panel).queryByTestId('status-row-blocked')).toBeNull();
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec).toHaveBeenCalledTimes(1);
  expect(exec.mock.calls[0]?.[0].type).toBe('config.update');
  expect(within(panel).getByRole('alert').textContent).toBe('status "blocked" is used by 3 cards');
  expect(within(panel).queryByTestId('status-row-blocked')).toBeNull(); // the edit is kept for fixing
});

test('validation blocks duplicate keys before sending', async () => {
  const exec = vi.fn();
  render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  const key = within(within(panel).getByTestId('status-row-in-progress')).getByLabelText('Key');
  await userEvent.clear(key);
  await userEvent.type(key, '1');
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec).not.toHaveBeenCalled();
  expect(within(panel).getByRole('alert').textContent).toMatch(/duplicate status key "1"/);
});

test('a saved list is sent whole in one config.update', async () => {
  const exec = vi.fn().mockResolvedValue({});
  render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Columns' }));
  const panel = screen.getByRole('tabpanel', { name: 'Columns' });
  await userEvent.type(within(panel).getByLabelText('New column name'), 'Later');
  await userEvent.click(within(panel).getByRole('button', { name: 'Add' }));
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec).toHaveBeenCalledWith({
    type: 'config.update',
    patch: {
      zones: [
        { id: 'must', name: 'Must', x: 0, width: 900 },
        { id: 'nice', name: 'Nice', x: 900, width: 500 },
        { id: 'later', name: 'Later', x: 1400, width: 400 },
      ],
    },
  });
});

test('the Relation types tab edits inverse names and drops an emptied one', async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  render(<BoardSettings board={board} exec={exec} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Relation types' }));
  const panel = screen.getByRole('tabpanel', { name: 'Relation types' });
  const first = board.relationTypes[0] as (typeof board.relationTypes)[number];
  const row = within(panel).getByTestId(`relation type-row-${first.id}`);
  const input = within(row).getByLabelText('Inverse name');
  expect(input.getAttribute('placeholder')).toBe('Blocked by');
  await userEvent.clear(input);
  await userEvent.type(input, 'Depended on by');
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec.mock.calls[0]?.[0].patch.relationTypes[0].inverse).toBe('Depended on by');
  await userEvent.clear(input);
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec.mock.calls[1]?.[0].patch.relationTypes[0]).not.toHaveProperty('inverse');
});

test('relation types show their dependency and blocking defaults and save them explicitly once changed', async () => {
  const exec = vi.fn().mockResolvedValue({});
  render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Relation types' }));
  const panel = screen.getByRole('tabpanel', { name: 'Relation types' });
  const row = (id: string) => within(within(panel).getByTestId(`relation type-row-${id}`));
  expect((row('blocks').getByLabelText('Depends') as HTMLSelectElement).value).toBe('to-depends');
  expect((row('needs').getByLabelText('Depends') as HTMLSelectElement).value).toBe('from-depends');
  expect((row('blocks').getByLabelText('Blocks') as HTMLInputElement).checked).toBe(true);
  const relates = row('relates-to');
  expect((relates.getByLabelText('Depends') as HTMLSelectElement).value).toBe('none');
  expect((relates.getByLabelText('Blocks') as HTMLInputElement).disabled).toBe(true);
  await userEvent.selectOptions(relates.getByLabelText('Depends'), 'from-depends');
  await userEvent.click(relates.getByLabelText('Blocks'));
  await userEvent.selectOptions(row('blocks').getByLabelText('Depends'), 'none');
  expect((row('blocks').getByLabelText('Blocks') as HTMLInputElement).checked).toBe(false);
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  const sent = exec.mock.calls[0]?.[0].patch.relationTypes;
  expect(sent[0]).toMatchObject({ id: 'blocks', dependency: 'none', blocking: false });
  expect(sent[1]).not.toHaveProperty('dependency');
  expect(sent[1]).not.toHaveProperty('blocking');
  expect(sent[2]).toMatchObject({ id: 'relates-to', dependency: 'from-depends', blocking: true });
});

test('statuses show Blocks (only Blocked by default) and save a changed one', async () => {
  const exec = vi.fn().mockResolvedValue({});
  render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  const blocks = (id: string) =>
    within(within(panel).getByTestId(`status-row-${id}`)).getByLabelText('Blocks') as HTMLInputElement;
  expect(blocks('blocked').checked).toBe(true);
  expect(blocks('needs-decision').checked).toBe(false);
  await userEvent.click(blocks('needs-decision'));
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  const sent = exec.mock.calls[0]?.[0].patch.statuses;
  expect(sent.find((s: { id: string }) => s.id === 'needs-decision')).toMatchObject({ blocking: true });
  expect(sent.find((s: { id: string }) => s.id === 'blocked')).not.toHaveProperty('blocking');
});

test('a whitespace-only inverse name is dropped, not sent', async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  render(<BoardSettings board={board} exec={exec} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Relation types' }));
  const panel = screen.getByRole('tabpanel', { name: 'Relation types' });
  const first = board.relationTypes[0] as (typeof board.relationTypes)[number];
  const input = within(within(panel).getByTestId(`relation type-row-${first.id}`)).getByLabelText('Inverse name');
  await userEvent.clear(input);
  await userEvent.type(input, '   ');
  await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
  expect(exec.mock.calls[0]?.[0].patch.relationTypes[0]).not.toHaveProperty('inverse');
});

test('new ids are slugs, de-duplicated, and never rewrite existing ones', () => {
  expect(slugId('Needs Decision!', ['a'])).toBe('needs-decision');
  expect(slugId('Blocked', ['blocked', 'blocked-2'])).toBe('blocked-3');
  expect(slugId('Ann', [], 'p-')).toBe('p-ann');
});

test('opens as a labelled modal dialog with the sections as a vertical tablist', () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  const dialog = screen.getByRole('dialog', { name: 'Board settings' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('vertical');
  expect(screen.getByRole('heading', { name: 'Statuses' })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Statuses' }));
});

test('arrow keys move through the sections', async () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  await userEvent.keyboard('{ArrowDown}{ArrowDown}');
  const fields = screen.getByRole('tab', { name: 'Fields' });
  expect(fields.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(fields);
  await userEvent.keyboard('{End}');
  expect(screen.getByRole('tab', { name: 'Tracker' }).getAttribute('aria-selected')).toBe('true');
  await userEvent.keyboard('{ArrowUp}');
  expect(screen.getByRole('tab', { name: 'Access' }).getAttribute('aria-selected')).toBe('true');
});

test('Esc closes the dialog when nothing is unsaved', async () => {
  const onClose = vi.fn();
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={onClose} />);
  screen.getByRole('tab', { name: 'Types' }).focus();
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('an unsaved edit survives switching sections and marks its section', async () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  const statuses = screen.getByRole('tabpanel', { name: 'Statuses' });
  const name = within(within(statuses).getByTestId('status-row-blocked')).getByLabelText('Name');
  await userEvent.type(name, ' hard');
  expect(screen.getByRole('tab', { name: 'Statuses' }).hasAttribute('data-dirty')).toBe(true);
  expect(screen.getByRole('tab', { name: 'Types' }).hasAttribute('data-dirty')).toBe(false);
  await userEvent.click(screen.getByRole('tab', { name: 'Types' }));
  await userEvent.click(screen.getByRole('tab', { name: 'Statuses' }));
  expect((name as HTMLInputElement).value).toBe('Blocked hard');
});

test("Revert drops the section's edit", async () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  const revert = within(panel).getByRole('button', { name: 'Revert' });
  expect((revert as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(
    within(within(panel).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );
  await userEvent.click(revert);
  expect(within(panel).getByTestId('status-row-blocked')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Statuses' }).hasAttribute('data-dirty')).toBe(false);
});

test('closing with unsaved edits asks inline, never with window.confirm', async () => {
  const confirm = vi.spyOn(window, 'confirm');
  const onClose = vi.fn();
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={onClose} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.click(
    within(within(panel).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );
  await userEvent.click(screen.getByRole('tab', { name: 'Columns' }));
  const zones = screen.getByRole('tabpanel', { name: 'Columns' });
  await userEvent.type(within(zones).getByLabelText('New column name'), 'Later{Enter}');

  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  const bar = screen.getByRole('alert');
  expect(bar.textContent).toContain('Unsaved changes in Statuses and Columns');
  expect(document.activeElement).toBe(within(bar).getByRole('button', { name: 'Keep editing' }));

  // Keep editing: the bar goes, the edits stay.
  await userEvent.click(within(bar).getByRole('button', { name: 'Keep editing' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(within(zones).getByTestId('column-row-later')).toBeTruthy();

  // The ✕ asks too; Discard closes.
  await userEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Discard' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

test('Esc while the unsaved bar shows keeps editing', async () => {
  const onClose = vi.fn();
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={onClose} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.click(
    within(within(panel).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('alert')).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test('a backdrop click closes a clean dialog', async () => {
  const onClose = vi.fn();
  const { container } = render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={onClose} />);
  await userEvent.click(container.querySelector('.modal-backdrop') as HTMLElement);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('focus returns to the given element on close', () => {
  const button = document.createElement('button');
  document.body.append(button);
  const { unmount } = render(
    <BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} returnFocus={() => button} />,
  );
  unmount();
  expect(document.activeElement).toBe(button);
  button.remove();
});

/** The board after a config.update with this patch, as the server would send it back. */
function applied(board: Board, exec: ReturnType<typeof vi.fn>, call = 0): Board {
  return { ...board, ...exec.mock.calls[call]?.[0].patch };
}

test('saving the asked-about section clears the bar for good: a later edit never brings it back', async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  const { rerender } = render(<BoardSettings board={board} exec={exec} onClose={() => {}} />);
  const statuses = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.type(within(within(statuses).getByTestId('status-row-blocked')).getByLabelText('Name'), '!');
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('alert').textContent).toContain('Unsaved changes in Statuses');

  await userEvent.click(within(statuses).getByRole('button', { name: /^Save/ }));
  rerender(<BoardSettings board={applied(board, exec)} exec={exec} onClose={() => {}} />);
  expect(screen.queryByRole('alert')).toBeNull();

  await userEvent.click(screen.getByRole('tab', { name: 'Types' }));
  const types = screen.getByRole('tabpanel', { name: 'Types' });
  const name = within(types).getAllByLabelText('Name')[0] as HTMLInputElement;
  await userEvent.click(name);
  await userEvent.type(name, ' kind');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(name);
  expect(name.value).toMatch(/ kind$/);
});

test('Esc on the bar returns focus to the active section tab', async () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.click(
    within(within(panel).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('alert')).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Statuses' }));
});

test('a clean section follows a live config change without ever reading as dirty', () => {
  const board = makeBoard();
  const { rerender } = render(<BoardSettings board={board} exec={vi.fn()} onClose={() => {}} />);
  const tab = screen.getByRole('tab', { name: 'Statuses' });
  const panel = screen.getByRole('tabpanel', { name: 'Statuses' });
  const save = within(panel).getByRole('button', { name: /^Save/ });
  const watch = new MutationObserver(() => {});
  watch.observe(tab, { attributes: true, attributeFilter: ['data-dirty'] });
  watch.observe(save, { attributes: true, attributeFilter: ['disabled'] });

  const renamed = { ...board, statuses: board.statuses.map((s) => (s.id === 'blocked' ? { ...s, name: 'Stuck' } : s)) };
  rerender(<BoardSettings board={renamed} exec={vi.fn()} onClose={() => {}} />);

  expect(watch.takeRecords()).toEqual([]);
  watch.disconnect();
  const name = within(within(panel).getByTestId('status-row-blocked')).getByLabelText('Name') as HTMLInputElement;
  expect(name.value).toBe('Stuck');
});

test("a live config change leaves another section's unsaved edit and dot alone", async () => {
  const board = makeBoard();
  const { rerender } = render(<BoardSettings board={board} exec={vi.fn()} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Columns' }));
  const zones = screen.getByRole('tabpanel', { name: 'Columns' });
  await userEvent.type(within(zones).getByLabelText('New column name'), 'Later{Enter}');

  const renamed = { ...board, statuses: board.statuses.map((s) => (s.id === 'blocked' ? { ...s, name: 'Stuck' } : s)) };
  rerender(<BoardSettings board={renamed} exec={vi.fn()} onClose={() => {}} />);

  expect(within(zones).getByTestId('column-row-later')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Columns' }).hasAttribute('data-dirty')).toBe(true);
  expect(screen.getByRole('tab', { name: 'Statuses' }).hasAttribute('data-dirty')).toBe(false);
  const statuses = document.getElementById('settings-panel-statuses') as HTMLElement;
  const name = within(within(statuses).getByTestId('status-row-blocked')).getByLabelText('Name') as HTMLInputElement;
  expect(name.value).toBe('Stuck');
});

test("saving one section keeps another section's draft and dot", async () => {
  const exec = vi.fn().mockResolvedValue({});
  const board = makeBoard();
  const { rerender } = render(<BoardSettings board={board} exec={exec} onClose={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: 'Columns' }));
  const zones = screen.getByRole('tabpanel', { name: 'Columns' });
  await userEvent.type(within(zones).getByLabelText('New column name'), 'Later{Enter}');
  await userEvent.click(screen.getByRole('tab', { name: 'Statuses' }));
  const statuses = screen.getByRole('tabpanel', { name: 'Statuses' });
  await userEvent.click(
    within(within(statuses).getByTestId('status-row-blocked')).getByRole('button', { name: 'Remove' }),
  );

  await userEvent.click(within(statuses).getByRole('button', { name: /^Save/ }));
  expect(exec).toHaveBeenCalledTimes(1);
  expect(Object.keys(exec.mock.calls[0]?.[0].patch)).toEqual(['statuses', 'doneStatusId']);
  rerender(<BoardSettings board={applied(board, exec)} exec={exec} onClose={() => {}} />);

  expect(screen.getByRole('tab', { name: 'Statuses' }).hasAttribute('data-dirty')).toBe(false);
  expect(screen.getByRole('tab', { name: 'Columns' }).hasAttribute('data-dirty')).toBe(true);
  expect(within(zones).getByTestId('column-row-later')).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('alert').textContent).toMatch(/Unsaved changes in Columns(?! and)/);
});

test('⌘, inside the open dialog is swallowed, so the browser does not open its own settings', () => {
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  const input = within(screen.getByRole('tabpanel', { name: 'Statuses' })).getAllByLabelText('Name')[0] as HTMLElement;
  expect(fireEvent.keyDown(input, { key: ',', metaKey: true })).toBe(false);
  expect(fireEvent.keyDown(input, { key: ',', ctrlKey: true })).toBe(false);
  expect(fireEvent.keyDown(input, { key: ',' })).toBe(true);
});

test('under a login the name and initials of a signed-in user are theirs, not editable; removing stays', async () => {
  const board = makeBoard();
  board.people = [
    { id: 'u-abc', name: 'Sam Signed', initials: 'SS' },
    { id: 'p-dylan', name: 'Dylan', initials: 'DV' },
  ];
  render(
    <SessionProvider
      session={{
        user: {
          id: 'u-abc',
          name: 'Sam Signed',
          orgAdmin: true,
          email: null,
          kind: 'member',
          mustChangePassword: false,
          hasPassword: false,
        },
        oidc: null,
      }}
    >
      <BoardSettings board={board} exec={vi.fn()} onClose={() => {}} />
    </SessionProvider>,
  );
  await userEvent.click(screen.getByRole('tab', { name: 'People & agents' }));
  const signedIn = screen.getByTestId('person-row-u-abc');
  expect((within(signedIn).getByLabelText('Name') as HTMLInputElement).readOnly).toBe(true);
  expect((within(signedIn).getByLabelText('Initials') as HTMLInputElement).readOnly).toBe(true);
  expect(within(signedIn).getByRole('button', { name: 'Remove' })).toBeTruthy();
  const other = screen.getByTestId('person-row-p-dylan');
  expect((within(other).getByLabelText('Name') as HTMLInputElement).readOnly).toBe(false);
});

describe('links from other teams', () => {
  test('BoardSettings sends config.update with incomingLinks and shows Anyone who may edit this board for a board without the setting', async () => {
    const exec = vi.fn().mockResolvedValue({});
    render(<BoardSettings board={makeBoard()} exec={exec} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Links' }));
    const select = screen.getByTestId('settings-incoming-links') as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe('Anyone who may edit this board');
    await userEvent.selectOptions(select, 'admin');
    const panel = screen.getByRole('tabpanel', { name: 'Links' });
    await userEvent.click(within(panel).getByRole('button', { name: /^Save/ }));
    expect(exec).toHaveBeenCalledWith({ type: 'config.update', patch: { incomingLinks: 'admin' } });
  });

  test('the options say who decides', async () => {
    render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Links' }));
    const select = screen.getByTestId('settings-incoming-links') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Open: links from other teams are active at once',
      'Anyone who may edit this board',
      'A board admin',
    ]);
  });
});

describe('the Access section', () => {
  const people = [
    { id: 'u-ann', name: 'Ann', email: 'ann@example.test', kind: 'member', disabled: false },
    { id: 'u-bob', name: 'Bob', email: 'bob@example.test', kind: 'member', disabled: false },
    { id: 'u-carol', name: 'Carol', email: 'carol@example.test', kind: 'member', disabled: false },
    { id: 'u-vera', name: 'Vera', email: null, kind: 'viewer', disabled: false },
    { id: 'u-dan', name: 'Dan', email: null, kind: 'member', disabled: true },
  ];
  const withAccess = (access: Board['access']): Board => ({ ...makeBoard(), access });
  const open = async (board: Board, exec = vi.fn().mockResolvedValue({})) => {
    peopleApi.fetchPeople.mockResolvedValue(people);
    render(<BoardSettings board={board} exec={exec} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Access' }));
    return { exec, panel: screen.getByRole('tabpanel', { name: 'Access' }) };
  };

  test('switching to Named editors only sends board.setEditing', async () => {
    const { exec, panel } = await open(withAccess({ admins: ['u-ann'], editors: [], editing: 'everyone' }));
    expect((within(panel).getByLabelText('Everyone may edit') as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(panel).getByLabelText('Named editors only'));
    expect(exec).toHaveBeenCalledWith({ type: 'board.setEditing', editing: 'named' });
  });

  test('adding Carol as a named editor sends board.addEditor; viewers and disabled accounts are not offered', async () => {
    const { exec, panel } = await open(withAccess({ admins: ['u-ann'], editors: ['u-bob'], editing: 'named' }));
    const editors = within(within(panel).getByRole('group', { name: 'Named editors' }));
    const pick = (await editors.findByLabelText('Person to add')) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Choose a person…', 'Ann', 'Carol']);
    await userEvent.selectOptions(pick, 'u-carol');
    await userEvent.click(editors.getByRole('button', { name: 'Add person' }));
    expect(exec).toHaveBeenCalledWith({ type: 'board.addEditor', userId: 'u-carol' });
  });

  test('adding a board admin sends board.addAdmin', async () => {
    const { exec, panel } = await open(withAccess({ admins: ['u-ann'], editors: [], editing: 'everyone' }));
    const admins = within(within(panel).getByRole('group', { name: 'Board admins' }));
    await userEvent.selectOptions(await admins.findByLabelText('Person to add'), 'u-bob');
    await userEvent.click(admins.getByRole('button', { name: 'Add person' }));
    expect(exec).toHaveBeenCalledWith({ type: 'board.addAdmin', userId: 'u-bob' });
  });

  test('the last admin cannot be removed', async () => {
    const { exec, panel } = await open(withAccess({ admins: ['u-ann'], editors: [], editing: 'everyone' }));
    const admins = within(within(panel).getByRole('group', { name: 'Board admins' }));
    const row = await admins.findByTestId('admin-row-u-ann');
    const remove = within(row).getByRole('button', { name: 'Remove' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(remove.title).toBe('A board keeps at least one board admin');
    await userEvent.click(remove);
    expect(exec).not.toHaveBeenCalled();
  });

  test('one of several admins is removed with board.removeAdmin', async () => {
    const { exec, panel } = await open(withAccess({ admins: ['u-ann', 'u-bob'], editors: [], editing: 'everyone' }));
    const row = await within(panel).findByTestId('admin-row-u-bob');
    await userEvent.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(exec).toHaveBeenCalledWith({ type: 'board.removeAdmin', userId: 'u-bob' });
  });

  test('a refusal is said inline', async () => {
    const exec = vi.fn().mockRejectedValue(new ApiError(400, 'a board keeps at least one board admin'));
    const { panel } = await open(withAccess({ admins: ['u-ann', 'u-bob'], editors: [], editing: 'everyone' }), exec);
    const row = await within(panel).findByTestId('admin-row-u-bob');
    await userEvent.click(within(row).getByRole('button', { name: 'Remove' }));
    expect((await within(panel).findByRole('alert')).textContent).toBe('a board keeps at least one board admin');
  });

  test('initialSection opens the dialog on that section', () => {
    peopleApi.fetchPeople.mockResolvedValue(people);
    render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} initialSection="access" />);
    expect(screen.getByRole('tab', { name: 'Access' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Access' })).toBeTruthy();
  });
});

test('a board type without columns has no Columns tab; a main board keeps it', () => {
  const tabs = () => screen.getAllByRole('tab').map((t) => t.textContent);
  const { unmount } = render(
    <BoardSettings board={{ ...makeBoard(), type: 'brainstorm' }} exec={vi.fn()} onClose={() => {}} />,
  );
  expect(tabs()).not.toContain('Columns');
  expect(tabs()).toContain('Statuses');
  unmount();
  render(<BoardSettings board={makeBoard()} exec={vi.fn()} onClose={() => {}} />);
  expect(tabs()).toContain('Columns');
});

describe('Save as template', () => {
  const asAdmin = (board: Board) => (
    <RolesContext.Provider
      value={{ roles: new Map(), canvas: 'admin', orgAdmin: true, override: null, policies: DEFAULT_POLICIES }}
    >
      <BoardSettings board={board} exec={vi.fn()} onClose={() => {}} />
    </RolesContext.Provider>
  );
  test('is offered to an organisation admin on a main board', () => {
    render(asAdmin(makeBoard()));
    expect(screen.getByRole('button', { name: 'Save as template…' })).toBeTruthy();
  });
  test('is not offered on a board of another type', () => {
    render(asAdmin({ ...makeBoard(), type: 'story-map' } as Board));
    expect(screen.queryByRole('button', { name: 'Save as template…' })).toBeNull();
  });
});
