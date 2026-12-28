// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { IDEAS_LANE, initBrainstorm } from '../../shared/brainstorm';
import { createBoard } from '../../shared/defaults';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import { LinksContext, type LinksValue } from './boardContexts';
import { CardEditor } from './CardEditor';
import { rolesOf, testLink, testLinks } from './linkTesting';
import { RolesContext } from './roles';

afterEach(cleanup);

function setup(overrides = {}) {
  const board = makeBoard();
  board.fields = [
    { id: 'f-site', name: 'Site', kind: 'link' },
    { id: 'f-n', name: 'Points', kind: 'number' },
  ];
  const card = cardFixture({ title: 'Old', ...overrides });
  board.cards = [card];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} />);
  return { card, onCommand };
}

test('the Group input saves a trimmed group through card.update and suggests the lane groups (#50)', async () => {
  const { onCommand } = setup({ group: 'Search' });
  const input = screen.getByLabelText('Group') as HTMLInputElement;
  expect(input.value).toBe('Search');
  const list = document.getElementById(input.getAttribute('list')!);
  expect([...(list?.querySelectorAll('option') ?? [])].map((o) => o.getAttribute('value'))).toEqual(['Search']);
  await userEvent.clear(input);
  await userEvent.type(input, '  Calendar ');
  await userEvent.tab();
  expect(onCommand).toHaveBeenCalledWith({ type: 'card.update', cardId: 'c1', patch: { group: 'Calendar' } });
});

test('the Key input saves through card.update and shows the refusal of a key another card holds (#52)', async () => {
  const { onCommand } = setup();
  const input = screen.getByLabelText('Key');
  await userEvent.type(input, 'MEM-482');
  await userEvent.tab();
  expect(onCommand).toHaveBeenCalledWith(
    { type: 'card.update', cardId: 'c1', patch: { key: 'MEM-482' } },
    expect.any(Function),
  );
  const onError = onCommand.mock.calls.at(-1)![1] as (e: Error) => void;
  act(() => onError(new Error('key "MEM-482" is already card "c9"\'s (Other)')));
  expect(screen.getByRole('alert').textContent).toContain('is already card "c9"');
});

test('editing a field sends a single card.update with only that field', async () => {
  const { onCommand } = setup();
  const title = screen.getByLabelText('Title');
  await userEvent.clear(title);
  await userEvent.type(title, 'New');
  expect(onCommand).not.toHaveBeenCalled();
  await userEvent.tab();
  expect(onCommand).toHaveBeenCalledTimes(1);
  expect(onCommand).toHaveBeenCalledWith({ type: 'card.update', cardId: 'c1', patch: { title: 'New' } });

  await userEvent.selectOptions(screen.getByLabelText('Priority'), '2');
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'card.update', cardId: 'c1', patch: { priority: 2 } });
  await userEvent.type(screen.getByLabelText('Points'), '5');
  await userEvent.tab();
  expect(onCommand).toHaveBeenLastCalledWith({
    type: 'card.update',
    cardId: 'c1',
    patch: { fields: { 'f-n': 5 } },
  });
});

test('unchanged blur sends nothing', async () => {
  const { onCommand } = setup();
  await userEvent.click(screen.getByLabelText('Title'));
  await userEvent.tab();
  expect(onCommand).not.toHaveBeenCalled();
});

test('delete needs the confirm step and never calls window.confirm', async () => {
  const confirm = vi.spyOn(window, 'confirm');
  const { onCommand } = setup();
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(onCommand).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  expect(onCommand).toHaveBeenCalledWith({ type: 'card.delete', cardId: 'c1' });
  expect(confirm).not.toHaveBeenCalled();
});

test('notes can be added and removed', async () => {
  const { onCommand } = setup({
    notes: [{ id: 'n1', text: 'hi', by: { kind: 'person', personId: 'p-dylan' }, at: '2026-10-28T20:00:00.000Z' }],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Remove note' }));
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'note.remove', cardId: 'c1', noteId: 'n1' });
  await userEvent.type(screen.getByLabelText('New note'), 'later{Enter}');
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'note.add', cardId: 'c1', text: 'later' });
});

test('an unsafe link renders as text, never an anchor', () => {
  setup({ link: 'javascript:alert(1)', fields: { 'f-site': 'javascript:alert(2)' } });
  expect(document.querySelector('a[href^="javascript"]')).toBeNull();
});

test('the status chip offers the pop-up choices and sets the status', async () => {
  const { onCommand } = setup();
  await userEvent.click(screen.getByRole('button', { name: 'Status: Not started' }));
  await userEvent.click(screen.getByRole('button', { name: /Blocked/ }));
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' });
  expect(screen.queryByTestId('status-popup')).toBeNull();
});

test('a brainstorm board draws no status chip', () => {
  const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
  if (Array.isArray(made)) throw new Error(made.join());
  const card = cardFixture({ id: 'st1', laneId: IDEAS_LANE, zoneId: null });
  render(<CardEditor card={card} board={{ ...made, cards: [card] }} onCommand={vi.fn()} />);
  expect(screen.queryByRole('button', { name: /^Status:/ })).toBeNull();
});

test('an empty card shows its empty states', () => {
  setup();
  expect(screen.getByPlaceholderText('No description')).toBeTruthy();
  expect(screen.getByText("No relations yet — drag from a card's handle to add one")).toBeTruthy();
  expect(screen.getByText('No notes yet')).toBeTruthy();
});

test('relations are grouped by type and can be removed', async () => {
  const board = makeBoard();
  const card = cardFixture({ title: 'Me' });
  board.cards = [card, cardFixture({ id: 'c2', title: 'Other' }), cardFixture({ id: 'c3', title: 'Third' })];
  board.relations = [
    { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
    { id: 'r2', typeId: 'blocks', from: 'c3', to: 'c1' },
  ];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} />);
  const blocks = screen.getByRole('group', { name: 'Blocks' });
  const blockedBy = screen.getByRole('group', { name: 'Blocked by' });
  expect(blocks.textContent).toContain('Other');
  expect(blocks.textContent).not.toContain('Third');
  expect(blockedBy.textContent).toContain('Third');
  expect(document.querySelector('.cm-rel-dir')).toBeNull();
  await userEvent.click(within(blocks).getByRole('button', { name: 'Remove relation' }));
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'relation.remove', relationId: 'r1' });
});

test('the editor offers Reverse on each relation row', async () => {
  const board = makeBoard();
  const card = cardFixture({ title: 'Me' });
  board.cards = [card, cardFixture({ id: 'c2', title: 'Other' })];
  board.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} />);
  await userEvent.click(screen.getByRole('button', { name: 'Reverse relation' }));
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'relation.reverse', relationId: 'r1' });
});

test('a type without an inverse groups the target side as "<Name> this card"', () => {
  const board = makeBoard();
  board.relationTypes = [
    ...board.relationTypes,
    { id: 'dep', name: 'Depends on', color: '#888', line: 'solid' } as never,
  ];
  const card = cardFixture({ title: 'Me' });
  board.cards = [card, cardFixture({ id: 'c2', title: 'Other' })];
  board.relations = [{ id: 'r1', typeId: 'dep', from: 'c2', to: 'c1' }];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
  expect(screen.getByRole('group', { name: 'Depends on this card' }).textContent).toContain('Other');
  expect(document.body.textContent).not.toContain('undefined');
});

test('Reverse is hidden on a symmetric type', () => {
  const board = makeBoard();
  const card = cardFixture({ title: 'Me' });
  board.cards = [card, cardFixture({ id: 'c2', title: 'Other' })];
  board.relations = [{ id: 'r1', typeId: 'relates-to', from: 'c1', to: 'c2' }];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Remove relation' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Reverse relation' })).toBeNull();
});

test('clicking the status chip while its pop-up is open just closes it', async () => {
  setup();
  const chip = screen.getByRole('button', { name: 'Status: Not started' });
  await userEvent.click(chip);
  expect(screen.getByTestId('status-popup')).toBeTruthy();
  await userEvent.click(chip);
  expect(screen.queryByTestId('status-popup')).toBeNull();
  await userEvent.click(chip);
  expect(screen.getByTestId('status-popup')).toBeTruthy();
});

test('an empty or blank title is refused and the saved title comes back', async () => {
  const { onCommand } = setup();
  const title = screen.getByLabelText('Title') as HTMLTextAreaElement;
  await userEvent.clear(title);
  await userEvent.type(title, '   ');
  await userEvent.tab();
  expect(onCommand).not.toHaveBeenCalled();
  expect(title.value).toBe('Old');
});

test('a viewer reads the card: values show, nothing offers a change', async () => {
  const board = makeBoard();
  const card = cardFixture({
    title: 'Old',
    description: 'Why',
    notes: [{ id: 'n1', text: 'hi', by: { kind: 'person', personId: 'p-dylan' }, at: '2026-10-28T20:00:00.000Z' }],
    link: 'https://example.com',
  });
  board.cards = [card, cardFixture({ id: 'c2', title: 'Other' })];
  board.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} readOnly />);
  expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(true);
  expect((screen.getByLabelText('Description') as HTMLTextAreaElement).readOnly).toBe(true);
  expect((screen.getByLabelText('Priority') as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Status: Not started' }) as HTMLButtonElement).disabled).toBe(true);
  for (const name of ['Remove note', 'Remove relation', 'Reverse relation', 'Edit link', 'Delete'] as const) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.queryByLabelText('New note')).toBeNull();
  await userEvent.type(screen.getByLabelText('Title'), 'x{Enter}');
  await userEvent.tab();
  expect(onCommand).not.toHaveBeenCalled();
});

test('an agent author is labelled as one, with who asked when the roster knows', () => {
  const at = '2026-10-28T20:00:00.000Z';
  const board = makeBoard();
  board.agents = [{ id: 'a-bot', name: 'Claude' }];
  const card = cardFixture({
    notes: [
      {
        id: 'n1',
        text: 'asked',
        by: { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'p-dylan' },
        at,
      },
      { id: 'n2', text: 'own', by: { kind: 'agent', agentId: 'a-bot', initiative: 'self' }, at },
      { id: 'n3', text: 'person', by: { kind: 'person', personId: 'p-dylan' }, at },
    ],
  });
  board.cards = [card];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
  const metas = Array.from(document.querySelectorAll('.cm-note-meta b')).map((b) => b.textContent);
  expect(metas).toEqual(['Claude (agent) for Dylan', 'Claude (agent)', 'Dylan']);
});

test("the value card picker toggles links of the card's own lane", async () => {
  const board = makeBoard();
  board.lanes[0]!.valueCards = [
    { id: 'v1', title: 'Goal one', target: null, achieved: null },
    { id: 'v2', title: 'Goal two', target: null, achieved: null },
  ];
  board.lanes[1]!.valueCards = [{ id: 'vb', title: 'Other lane goal', target: null, achieved: null }];
  const card = cardFixture({ valueCardIds: ['v1'] });
  board.cards = [card];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} />);
  expect(screen.queryByLabelText('Other lane goal')).toBeNull();
  await userEvent.click(screen.getByLabelText('Goal two'));
  expect(onCommand).toHaveBeenLastCalledWith({
    type: 'card.update',
    cardId: 'c1',
    patch: { valueCardIds: ['v1', 'v2'] },
  });
  await userEvent.click(screen.getByLabelText('Goal one'));
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'card.update', cardId: 'c1', patch: { valueCardIds: [] } });
});

describe('links to other boards', () => {
  const ROLES = rolesOf({ a: 'editor', b: 'viewer' });
  function withLinks(readOnly = false, endOf?: LinksValue['endOf']) {
    const board = { ...makeBoard(), id: 'a' };
    const card = cardFixture({ id: 'a1' });
    board.cards = [card];
    const sendLink = vi.fn().mockResolvedValue(undefined);
    const value = {
      ...testLinks(
        [
          testLink('l1'),
          testLink('l2', {
            state: 'active',
            approval: null,
            from: { boardId: 'b', cardId: 'b9' },
            to: { boardId: 'a', cardId: 'a1' },
          }),
        ],
        sendLink,
      ),
      ...(endOf ? { endOf } : {}),
    };
    render(
      <RolesContext.Provider value={ROLES}>
        <LinksContext.Provider value={value}>
          <CardEditor card={card} board={board} onCommand={vi.fn()} readOnly={readOnly} />
        </LinksContext.Provider>
      </RolesContext.Provider>,
    );
    return sendLink;
  }

  test("the card's links list each link with its state and a dangling reason, and Remove only for those who may", async () => {
    const send = withLinks(false, (ref) => ({
      boardTitle: 'Beta',
      cardTitle: `Card ${ref.cardId}`,
      gone: ref.cardId === 'b9' ? 'card' : null,
    }));
    const list = screen.getByTestId('card-links');
    expect(within(list).getByTestId('card-link-l1').textContent).toContain('Waiting for Beta');
    expect(within(list).getByTestId('card-link-l2').textContent).toContain('Active');
    expect(within(list).getByTestId('card-link-l2').textContent).toContain('The other card was deleted');
    expect(within(list).getAllByRole('button', { name: 'Remove link' })).toHaveLength(2);
    await userEvent.click(within(list).getAllByRole('button', { name: 'Remove link' })[0] as HTMLElement);
    expect(send).toHaveBeenCalledWith({ type: 'link.remove', linkId: 'l1', boardId: 'a' });
  });

  test('a link row reads from this card’s side, with the other card and board', () => {
    withLinks(false);
    const row = screen.getByTestId('card-link-l1').textContent ?? '';
    expect(row).toContain('Blocks');
    expect(row).toContain('Card b1 (Beta)');
    expect(row).not.toMatch(/[←→]/);
    cleanup();
    const board = { ...makeBoard(), id: 'b' };
    const card = cardFixture({ id: 'b1', title: 'Mine' });
    board.cards = [card];
    render(
      <RolesContext.Provider value={ROLES}>
        <LinksContext.Provider value={testLinks([testLink('l1')], vi.fn())}>
          <CardEditor card={card} board={board} onCommand={vi.fn()} readOnly={false} />
        </LinksContext.Provider>
      </RolesContext.Provider>,
    );
    expect(screen.getByTestId('card-link-l1').textContent).toContain('Blocked by');
    expect(screen.getByTestId('card-link-l1').textContent).toContain('Card a1 (Alpha)');
  });

  test("a rejected link names its decider from the consenting board's roster, not this card's board", () => {
    const board = { ...makeBoard(), id: 'a' };
    const card = cardFixture({ id: 'a1' });
    board.cards = [card];
    const asked = testLink('l1', { state: 'rejected', decidedBy: { by: asPerson, at: '2026-11-08T11:00:00.000Z' } });
    const value = {
      ...testLinks([asked], vi.fn()),
      actorLabel: (boardId: string) => (boardId === 'b' ? 'Bea of Beta' : 'a raw user id'),
    };
    render(
      <RolesContext.Provider value={ROLES}>
        <LinksContext.Provider value={value}>
          <CardEditor card={card} board={board} onCommand={vi.fn()} readOnly={false} />
        </LinksContext.Provider>
      </RolesContext.Provider>,
    );
    expect(screen.getByTestId('card-link-l1').textContent).toContain('Bea of Beta');
  });

  test('a read-only card shows its links without Remove', () => {
    withLinks(true);
    expect(screen.getByTestId('card-links')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reverse link' })).toBeNull();
  });

  test("each link row offers Reverse, asked from this card's board", async () => {
    const send = withLinks(false);
    const list = screen.getByTestId('card-links');
    const reverse = within(list).getAllByRole('button', { name: 'Reverse link' });
    expect(reverse).toHaveLength(2);
    // l1 runs a1 → b1: reversed, this card is its target. l2 runs b9 → a1: reversed, this card is its source.
    await userEvent.click(reverse[0] as HTMLElement);
    expect(send).toHaveBeenCalledWith({ type: 'link.reverse', linkId: 'l1', via: 'to' });
    await userEvent.click(reverse[1] as HTMLElement);
    expect(send).toHaveBeenCalledWith({ type: 'link.reverse', linkId: 'l2', via: 'from' });
  });

  test("Reverse is hidden without write on the card's board", () => {
    const board = { ...makeBoard(), id: 'a' };
    const card = cardFixture({ id: 'a1' });
    board.cards = [card];
    render(
      <RolesContext.Provider value={rolesOf({ a: 'viewer', b: 'editor' })}>
        <LinksContext.Provider value={testLinks([testLink('l1')], vi.fn())}>
          <CardEditor card={card} board={board} onCommand={vi.fn()} />
        </LinksContext.Provider>
      </RolesContext.Provider>,
    );
    expect(screen.getByTestId('card-link-l1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reverse link' })).toBeNull();
  });
});

describe('clones', () => {
  const board = () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'c1', title: 'Order trays' })];
    return b;
  };

  test('opened from a clone it says where the card lives and offers Remove, not Delete', async () => {
    const onRemove = vi.fn();
    const onCommand = vi.fn();
    const b = board();
    render(
      <CardEditor
        card={b.cards[0]!}
        board={b}
        onCommand={onCommand}
        clone={{ hostTitle: 'Host', ownerTitle: 'Owner', onRemove }}
      />,
    );
    expect(screen.getByTestId('card-clone-header').textContent).toContain(
      'Linked clone on Host: the card lives on Owner',
    );
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await userEvent.click(screen.getByTestId('card-clone-remove'));
    expect(screen.getByTestId('card-clone-remove').textContent).toContain('Remove from Host');
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onCommand).not.toHaveBeenCalled();
  });

  test('someone who may not write the host gets the header without Remove', () => {
    const b = board();
    render(
      <CardEditor
        card={b.cards[0]!}
        board={b}
        onCommand={vi.fn()}
        clone={{ hostTitle: 'Host', ownerTitle: 'Owner' }}
      />,
    );
    expect(screen.getByTestId('card-clone-header')).toBeTruthy();
    expect(screen.queryByTestId('card-clone-remove')).toBeNull();
  });

  test('a card with clones lists the boards that also show it, with Remove only where the viewer may write', async () => {
    const remove = vi.fn();
    const b = board();
    render(
      <CardEditor
        card={b.cards[0]!}
        board={b}
        onCommand={vi.fn()}
        alsoOn={[
          { id: 'h1/k1', boardTitle: 'Host one', laneTitle: 'Lane A', onRemove: remove },
          { id: 'h2/k2', boardTitle: 'Host two', laneTitle: null },
        ]}
      />,
    );
    const list = screen.getByTestId('card-clones');
    const one = within(list).getByTestId('card-clone-h1/k1');
    expect(one.textContent).toContain('Host one');
    expect(one.textContent).toContain('Lane A');
    expect(within(list).getByTestId('card-clone-h2/k2').textContent).toContain('Host two');
    expect(within(list).getAllByRole('button', { name: /Remove/ })).toHaveLength(1);
    await userEvent.click(within(one).getByRole('button', { name: /Remove/ }));
    expect(remove).toHaveBeenCalledTimes(1);
    // A card nobody shows has no such list, and keeps its Delete.
    cleanup();
    render(<CardEditor card={b.cards[0]!} board={b} onCommand={vi.fn()} />);
    expect(screen.queryByTestId('card-clones')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });
});

test('CardEditor initialTab="history" opens on History', () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  );
  const board = makeBoard();
  const card = cardFixture({ title: 'Old' });
  board.cards = [card];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} initialTab="history" />);
  expect(screen.getByRole('tab', { name: 'History' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('false');
  vi.unstubAllGlobals();
});
