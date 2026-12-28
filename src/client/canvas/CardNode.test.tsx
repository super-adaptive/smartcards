// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NodeProps } from '@xyflow/react';
import type { ContextType } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { IDEAS_LANE, initBrainstorm } from '../../shared/brainstorm';
import { createBoard } from '../../shared/defaults';
import { DEFAULT_POLICIES } from '../../shared/org';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Command } from '../../shared/types';
import { PresenceStore } from '../live/PresenceStore';
import { LinksContext } from './boardContexts';
import { type CardFlowNode, type CardLookups, CardNode, LodContext } from './CardNode';
import { CardJumpContext } from './cardJump';
import { type Roles, RolesContext } from './roles';
import { ScopeRegistry, ScopeRegistryContext } from './scopes';
import { testScope } from './scopeTesting';

// The handles need a running React Flow; the card is what is under test.
vi.mock('@xyflow/react', async (original) => ({ ...(await original<object>()), Handle: () => null }));
afterEach(cleanup);

test('a settings edit and a renamed person reach a card whose own data did not change', () => {
  const board = makeBoard();
  const card = cardFixture({ owner: { kind: 'person', id: 'p-dylan' } });
  // Props as React Flow hands them to a card nothing happened to: the very same object each time.
  const shared = { id: `b/${card.id}`, data: { boardId: board.id, card } } as unknown as NodeProps<CardFlowNode>;
  const registry = new ScopeRegistry();
  const lookups = (statusName: string, person: string): CardLookups => ({
    statuses: board.statuses.map((s) => (s.id === card.statusId ? { ...s, name: statusName, color: '#123456' } : s)),
    types: board.types,
    people: board.people.map((p) => ({ ...p, name: person })),
    agents: board.agents,
  });
  const scope = (l: CardLookups) => testScope(board, { lookups: l });
  registry.set(board.id, scope(lookups('Before', 'Dylan')));
  render(
    <ScopeRegistryContext.Provider value={registry}>
      <CardNode {...shared} />
    </ScopeRegistryContext.Provider>,
  );
  expect(screen.getByText(/Before/)).toBeTruthy();
  expect(screen.getByText('Dylan')).toBeTruthy();

  act(() => registry.set(board.id, scope(lookups('After', 'Dylan van Iersel'))));
  expect(screen.getByText(/After/)).toBeTruthy();
  expect(screen.queryByText(/Before/)).toBeNull();
  expect(screen.getByText('Dylan van Iersel')).toBeTruthy();
});

test('a brainstorm sticky draws no status badge and no status dot, whatever status is stored', () => {
  const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
  if (Array.isArray(made)) throw new Error(made.join());
  const card = cardFixture({ id: 'st1', laneId: IDEAS_LANE, zoneId: null, statusId: 'blocked' });
  const board = { ...made, cards: [card] };
  const registry = new ScopeRegistry();
  registry.set(board.id, testScope(board));
  const { container } = render(
    <ScopeRegistryContext.Provider value={registry}>
      <CardNode {...({ id: `bs/st1`, data: { boardId: 'bs', card } } as unknown as NodeProps<CardFlowNode>)} />
    </ScopeRegistryContext.Provider>,
  );
  expect(container.querySelector('.sticky')).not.toBeNull();
  expect(container.querySelector('.badge')).toBeNull();
  expect(container.querySelector('.mid-dot')).toBeNull();
});

test('a card is a 3D box only from its first flip on, and stays one to flip back', () => {
  const board = makeBoard();
  const card = cardFixture();
  const registry = new ScopeRegistry();
  const scope = testScope(board);
  registry.set(board.id, scope);
  const { container } = render(
    <ScopeRegistryContext.Provider value={registry}>
      <CardNode
        {...({ id: `b/${card.id}`, data: { boardId: board.id, card } } as unknown as NodeProps<CardFlowNode>)}
      />
    </ScopeRegistryContext.Provider>,
  );
  const inner = () => container.querySelector('.card-inner') as HTMLElement;
  // Flat: no back, so no layer of its own to re-raster at every zoom step.
  expect(inner().className).toBe('card-inner');
  act(() => registry.set(board.id, { ...scope, ui: { ...scope.ui, flipped: new Set([card.id]) } }));
  expect(inner().className).toBe('card-inner turnable flipped');
  act(() => registry.set(board.id, scope));
  expect(inner().className).toBe('card-inner turnable');
});

describe('the dangling mark', () => {
  const board = makeBoard();
  const cards = [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2' })];
  const props = (card: (typeof cards)[number]) =>
    ({ id: `${board.id}/${card.id}`, data: { boardId: board.id, card } }) as unknown as NodeProps<CardFlowNode>;
  const shown = (lod: 'mid' | 'close' | 'far') => {
    const registry = new ScopeRegistry();
    registry.set(
      board.id,
      testScope(board, { decor: { focusCardId: null, dangling: new Map([['c1', 'card' as const]]) } }),
    );
    return render(
      <ScopeRegistryContext.Provider value={registry}>
        <LodContext.Provider value={lod}>
          <CardNode {...props(cards[0]!)} />
          <CardNode {...props(cards[1]!)} />
        </LodContext.Provider>
      </ScopeRegistryContext.Provider>,
    );
  };

  test.each(['mid', 'close'] as const)('CardNode shows the dangling mark at %s on its live card only', (lod) => {
    shown(lod);
    const mark = screen.getByTestId(`link-dangling-${board.id}/c1`);
    expect(mark.getAttribute('title')).toBe('Linked card was deleted');
    expect(screen.queryByTestId(`link-dangling-${board.id}/c2`)).toBeNull();
  });

  test('CardNode shows no dangling mark at Far', () => {
    shown('far');
    expect(screen.queryByTestId(`link-dangling-${board.id}/c1`)).toBeNull();
  });

  test('the mark says when the other board is not on the canvas, and goes when the link does', () => {
    const registry = new ScopeRegistry();
    const set = (dangling?: Map<string, 'card' | 'board'>) =>
      registry.set(board.id, testScope(board, { decor: { focusCardId: null, dangling } }));
    set(new Map([['c1', 'board']]));
    render(
      <ScopeRegistryContext.Provider value={registry}>
        <CardNode {...props(cards[0]!)} />
      </ScopeRegistryContext.Provider>,
    );
    expect(screen.getByTestId(`link-dangling-${board.id}/c1`).getAttribute('title')).toBe(
      "Linked board isn't on this canvas",
    );
    act(() => set());
    expect(screen.queryByTestId(`link-dangling-${board.id}/c1`)).toBeNull();
  });
});

const noLinks = (): ContextType<typeof LinksContext> => ({
  links: [],
  boardTitleOf: (id) => id,
  endOf: (ref) => ({ boardTitle: ref.boardId, cardTitle: ref.cardId, gone: null }),
  actorLabel: () => '',
  sendLink: () => Promise.reject(new Error('no canvas')),
});

describe('clones', () => {
  const host = makeBoard();
  // The host's "open" is red and called "Host open"; the owner's is green and called "Owner open" (AC 1).
  const hostScope = { ...host, statuses: host.statuses.map((s) => ({ ...s, name: 'Host open', color: '#ff0000' })) };
  const ownerLookups: CardLookups = {
    statuses: host.statuses.map((s) => ({ ...s, name: 'Owner open', color: '#00aa00' })),
    types: host.types,
    people: host.people,
    agents: host.agents,
  };
  const owned = cardFixture({ id: 'k1', title: 'Pay the invoice' });
  const cloneData = (over: Partial<NonNullable<CardFlowNode['data']['clone']>> = {}): CardFlowNode['data'] => ({
    boardId: host.id,
    card: owned,
    clone: {
      of: { boardId: 'owner', cardId: 'c9' },
      gone: null,
      ownerTitle: 'Payments',
      laneTitle: 'Lane A',
      lookups: ownerLookups,
      ...over,
    },
  });
  const props = (data: CardFlowNode['data']) => ({ id: `${host.id}/k1`, data }) as unknown as NodeProps<CardFlowNode>;
  const run = vi.fn<(c: Command) => void>();
  const shown = (
    data: CardFlowNode['data'],
    lod: 'mid' | 'close' = 'close',
    roles: Roles | null = null,
    titles: (id: string) => string = (id) => id,
    jump: (t: { boardId: string; cardId: string }) => void = () => {},
    parentClick: () => void = () => {},
  ) => {
    const registry = new ScopeRegistry();
    const scope = testScope(hostScope);
    registry.set(host.id, { ...scope, ui: { ...scope.ui, run } });
    return render(
      <RolesContext.Provider value={roles}>
        <LinksContext.Provider value={{ ...noLinks(), boardTitleOf: titles }}>
          <ScopeRegistryContext.Provider value={registry}>
            <LodContext.Provider value={lod}>
              <CardJumpContext.Provider value={jump}>
                {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: stands in for the canvas's gesture handler */}
                <div onClick={parentClick}>
                  <CardNode {...props(data)} />
                </div>
              </CardJumpContext.Provider>
            </LodContext.Provider>
          </ScopeRegistryContext.Provider>
        </LinksContext.Provider>
      </RolesContext.Provider>,
    );
  };
  const as = (role: 'viewer' | 'editor'): Roles => ({
    roles: new Map([[host.id, role]]),
    canvas: null,
    orgAdmin: false,
    override: null,
    policies: DEFAULT_POLICIES,
  });

  test("a clone reads its owner's statuses and fields", () => {
    shown(cloneData());
    expect(screen.getAllByText(/Owner open/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Host open/)).toBeNull();
    expect(screen.getByTestId('card-k1').style.borderTop).toContain('rgb(0, 170, 0)');
  });

  test('a clone shows the link icon in front of its location, inside the card', () => {
    shown(cloneData(), 'close');
    const chip = screen.getByTestId('clone-mark-k1');
    expect(chip.textContent).toBe('Payments · Lane A');
    expect(chip.querySelector('svg.lucide-link')).not.toBeNull();
    expect(chip.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(chip.getAttribute('title')).toContain('Payments');
    expect(screen.queryByTestId('clone-foot-k1')).toBeNull();
  });

  test('at mid zoom a clone shows the icon only', () => {
    shown(cloneData(), 'mid');
    const chip = screen.getByTestId('clone-mark-k1');
    expect(chip.querySelector('svg.lucide-link')).not.toBeNull();
    expect(chip.textContent).toBe('');
    expect(chip.getAttribute('title')).toBe('Linked clone: the card lives on Payments (Payments · Lane A)');
  });

  test('a long location keeps its full text in the title', () => {
    shown(cloneData({ ownerTitle: 'Network & Fleet Modernisation', laneTitle: 'Warehouse automation' }));
    const chip = screen.getByTestId('clone-mark-k1');
    expect(chip.getAttribute('title')).toContain('Network & Fleet Modernisation · Warehouse automation');
    expect(chip.classList.contains('clone-chip')).toBe(true);
  });

  test('a flipped clone shows the same chip on its back', () => {
    const owner = { ...makeBoard(), id: 'owner', cards: [cardFixture({ id: 'c9', title: 'Pay the invoice' })] };
    const registry = new ScopeRegistry();
    const scope = testScope(hostScope);
    registry.set(host.id, { ...scope, ui: { ...scope.ui, run, flipped: new Set(['k1']) } });
    registry.set('owner', testScope(owner));
    render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="close">
            <CardNode {...props(cloneData())} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    const back = screen.getByTestId('clone-mark-k1-back');
    expect(back.textContent).toBe('Payments · Lane A');
    expect(back.querySelector('svg.lucide-link')).not.toBeNull();
    expect(screen.getByTestId('card-back-k1').contains(back)).toBe(true);
  });

  test('a flipped source card shows the chip on its back', () => {
    const registry = new ScopeRegistry();
    const scope = testScope(hostScope);
    registry.set(host.id, { ...scope, ui: { ...scope.ui, run, flipped: new Set([owned.id]) } });
    render(
      <LinksContext.Provider value={{ ...noLinks(), boardTitleOf: (id: string) => (id === 'b2' ? 'Second' : id) }}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="close">
            <CardNode {...props({ boardId: host.id, card: owned, clonedOn: [{ boardId: 'b2', cloneId: 'x1' }] })} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    const back = screen.getByTestId(`also-on-${owned.id}-back`);
    expect(back.textContent).toBe(screen.getByTestId(`also-on-${owned.id}`).textContent);
    expect(back.textContent).toBe('Second');
    expect(back.querySelector('svg.lucide-link')).not.toBeNull();
    expect(screen.getByTestId(`card-back-${owned.id}`).contains(back)).toBe(true);
  });

  test('a plain click on a clone location jumps to its source', () => {
    const jump = vi.fn();
    const parent = vi.fn();
    shown(cloneData(), 'close', null, undefined, jump, parent);
    fireEvent.click(screen.getByRole('button', { name: /Payments · Lane A/ }));
    expect(jump).toHaveBeenCalledWith({ boardId: 'owner', cardId: 'c9' });
    expect(parent).not.toHaveBeenCalled();
  });

  test.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey'] as const)(
    'a click with %s on the location reaches the card, not the jump',
    (key) => {
      const jump = vi.fn();
      const parent = vi.fn();
      shown(cloneData(), 'close', null, undefined, jump, parent);
      fireEvent.click(screen.getByRole('button', { name: /Payments · Lane A/ }), { [key]: true });
      expect(jump).not.toHaveBeenCalled();
      expect(parent).toHaveBeenCalledTimes(1);
    },
  );

  test('at mid zoom there is no location button', () => {
    shown(cloneData(), 'mid');
    expect(screen.queryByRole('button', { name: /Payments/ })).toBeNull();
  });

  test('a source with one clone jumps to it', () => {
    const jump = vi.fn();
    shown(
      { boardId: host.id, card: owned, clonedOn: [{ boardId: 'b2', cloneId: 'x1' }] },
      'close',
      null,
      (id) => id,
      jump,
    );
    fireEvent.click(screen.getByRole('button', { name: /b2/ }));
    expect(jump).toHaveBeenCalledWith({ boardId: 'b2', cardId: 'x1' });
  });

  test('a source with several clones lists them, and Esc closes the list', () => {
    const jump = vi.fn();
    const hosts = ['b2', 'b3', 'b4', 'b5'].map((b, i) => ({ boardId: b, cloneId: `x${i}` }));
    shown({ boardId: host.id, card: owned, clonedOn: hosts }, 'close', null, (id) => `T${id}`, jump);
    fireEvent.click(screen.getByRole('button', { name: /Tb2 \+3/ }));
    expect(jump).not.toHaveBeenCalled();
    const list = screen.getByTestId(`also-on-list-${owned.id}`);
    expect(list.querySelectorAll('button').length).toBe(4);
    fireEvent.keyDown(list, { key: 'Escape' });
    expect(screen.queryByTestId(`also-on-list-${owned.id}`)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Tb2 \+3/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tb4' }));
    expect(jump).toHaveBeenCalledWith({ boardId: 'b4', cardId: 'x2' });
    expect(screen.queryByTestId(`also-on-list-${owned.id}`)).toBeNull();
  });

  test('clicking the chip again closes its open list', () => {
    const hosts = ['b2', 'b3'].map((b, i) => ({ boardId: b, cloneId: `x${i}` }));
    shown({ boardId: host.id, card: owned, clonedOn: hosts }, 'close', null, (id) => `T${id}`);
    const trigger = screen.getByRole('button', { name: /Tb2 \+1/ });
    fireEvent.click(trigger);
    expect(screen.getByTestId(`also-on-list-${owned.id}`)).toBeTruthy();
    // A real click is pointerdown first: the outside-click handler must leave the chip alone.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByTestId(`also-on-list-${owned.id}`)).toBeNull();
    // A pointerdown elsewhere still closes it.
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId(`also-on-list-${owned.id}`)).toBeNull();
  });

  test('Esc and a pick return focus to the chip; arrows move through the list and wrap', () => {
    const hosts = ['b2', 'b3', 'b4'].map((b, i) => ({ boardId: b, cloneId: `x${i}` }));
    shown({ boardId: host.id, card: owned, clonedOn: hosts }, 'close', null, (id) => `T${id}`);
    const trigger = screen.getByRole('button', { name: /Tb2 \+2/ });
    fireEvent.click(trigger);
    const list = screen.getByTestId(`also-on-list-${owned.id}`);
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(list, { key: 'Escape' });
    expect(screen.queryByTestId(`also-on-list-${owned.id}`)).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tb3' }));
    expect(document.activeElement).toBe(trigger);
  });

  test('a source card flipped at Close and zoomed to Mid has no text button on its back', () => {
    const registry = new ScopeRegistry();
    const scope = testScope(hostScope);
    registry.set(host.id, { ...scope, ui: { ...scope.ui, run, flipped: new Set([owned.id]) } });
    render(
      <LinksContext.Provider value={{ ...noLinks(), boardTitleOf: (id: string) => id }}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="mid">
            <CardNode {...props({ boardId: host.id, card: owned, clonedOn: [{ boardId: 'b2', cloneId: 'x1' }] })} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    const back = screen.getByTestId(`also-on-${owned.id}-back`);
    expect(back.querySelector('button')).toBeNull();
    expect(back.textContent).toBe('');
  });

  test('a re-render keeps focus on the list item the user tabbed to', () => {
    const hosts = ['b2', 'b3', 'b4'].map((b, i) => ({ boardId: b, cloneId: `x${i}` }));
    const view = (extra: string) => (
      <LinksContext.Provider value={{ ...noLinks(), boardTitleOf: (id: string) => `T${id}` }}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="close">
            <CardNode {...props({ boardId: host.id, card: { ...owned, title: extra }, clonedOn: hosts })} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>
    );
    const registry = new ScopeRegistry();
    registry.set(host.id, testScope(hostScope));
    const { rerender } = render(view('one'));
    fireEvent.click(screen.getByRole('button', { name: /Tb2 \+2/ }));
    const second = screen.getByRole('menuitem', { name: 'Tb3' });
    second.focus();
    rerender(view('two'));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Tb3' }));
  });

  test('a card that is not a clone has no mark', () => {
    shown({ boardId: host.id, card: owned });
    expect(screen.queryByTestId('clone-mark-k1')).toBeNull();
    expect(screen.queryByTestId('also-on-k1')).toBeNull();
  });

  test('the owning card says where else it is', () => {
    shown(
      {
        boardId: host.id,
        card: owned,
        clonedOn: [
          { boardId: 'b2', cloneId: 'x1' },
          { boardId: 'b3', cloneId: 'x2' },
        ],
      },
      'close',
      null,
      (id) => ({ b2: 'Second', b3: 'Third' })[id] ?? id,
    );
    const chip = screen.getByTestId('also-on-k1');
    expect(chip.textContent).toBe('Second +1');
    expect(chip.querySelector('svg.lucide-link')).not.toBeNull();
    expect(chip.getAttribute('title')).toBe('Also on Second, Third');
  });

  test("a flipped clone's back is the owner's card on the owner's board, relations included", () => {
    const owner = {
      ...makeBoard(),
      id: 'owner',
      cards: [cardFixture({ id: 'c9', title: 'Pay the invoice' }), cardFixture({ id: 'c8', title: 'Approve budget' })],
    };
    owner.relations = [{ id: 'r1', typeId: owner.relationTypes[0]!.id, from: 'c9', to: 'c8' }];
    const registry = new ScopeRegistry();
    const scope = testScope(hostScope);
    registry.set(host.id, { ...scope, ui: { ...scope.ui, run, flipped: new Set(['k1']) } });
    registry.set('owner', testScope(owner));
    render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="close">
            <CardNode {...props(cloneData())} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    expect(screen.getByTestId('card-back-k1').textContent).toContain('Approve budget');
  });

  test("a clone shows who has the owner's card open, from the owner's room", () => {
    const room = (cardId: string, name: string) => {
      const store = new PresenceStore(null);
      store.apply([{ key: `p:${name}`, name, kind: 'person', cardIds: [cardId] }]);
      return store;
    };
    const owner = { ...makeBoard(), id: 'owner', cards: [cardFixture({ id: 'c9' })] };
    const registry = new ScopeRegistry();
    // The host's room has someone on a card whose id is the clone's: that is not the clone's card.
    registry.set(host.id, testScope(hostScope, { presence: room('k1', 'Hanna Host') }));
    registry.set('owner', testScope(owner, { presence: room('c9', 'Olga Owner') }));
    render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value="close">
            <CardNode {...props(cloneData())} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    expect(screen.getByTestId('presence-p:Olga Owner')).toBeTruthy();
    expect(screen.queryByTestId('presence-p:Hanna Host')).toBeNull();
  });

  test('a gone card draws the placeholder', () => {
    shown(cloneData({ gone: 'card', lookups: { ...ownerLookups, statuses: [] } }));
    expect(screen.getByTestId('clone-gone-k1').textContent).toContain('Deleted on Payments');
    expect(screen.queryByText(/Owner open/)).toBeNull();
    // A board that left the canvas says so without a title (the id is no title).
    cleanup();
    shown(cloneData({ gone: 'board', ownerTitle: 'b-gone' }));
    expect(screen.getByTestId('clone-gone-k1').textContent).toContain("Its board isn't on this canvas");
    expect(screen.getByTestId('clone-gone-k1').textContent).not.toContain('b-gone');
  });

  test('Remove on the placeholder is for an editor of the host only', () => {
    run.mockClear();
    const gone = cloneData({ gone: 'card' });
    shown(gone, 'close', as('editor'));
    fireEvent.click(screen.getByTestId('clone-remove-k1'));
    expect(run).toHaveBeenCalledWith({ type: 'clone.remove', cloneId: 'k1' });
    cleanup();
    shown(gone, 'close', as('viewer'));
    expect(screen.queryByTestId('clone-remove-k1')).toBeNull();
    expect(screen.getByTestId('clone-gone-k1')).toBeTruthy();
  });

  test('marks take no pointer events', () => {
    shown({ ...cloneData(), clonedOn: [{ boardId: 'b2', cloneId: 'x1' }] });
    for (const id of ['clone-mark-k1', 'also-on-k1'])
      expect(getComputedStyle(screen.getByTestId(id)).pointerEvents).toBe('none');
    cleanup();
    shown(cloneData({ gone: 'card' }));
    expect(getComputedStyle(screen.getByTestId('clone-gone-k1-text')).pointerEvents).toBe('none');
  });
});

describe('story map', () => {
  const host = makeBoard();
  const ownerLookups: CardLookups = {
    statuses: host.statuses.map((s) => ({ ...s, name: 'Owner open', color: '#00aa00' })),
    types: host.types,
    people: host.people,
    agents: host.agents,
  };
  const owned = cardFixture({ id: 'k1', title: 'Pay the invoice' });
  const released = (over: Partial<NonNullable<CardFlowNode['data']['clone']>> = {}): CardFlowNode['data'] => ({
    boardId: host.id,
    card: owned,
    clone: {
      of: { boardId: 'main', cardId: 'c9' },
      gone: null,
      ownerTitle: 'Delivery',
      laneTitle: 'Build',
      lookups: ownerLookups,
      released: true,
      movedTo: null,
      ...over,
    },
  });
  const shown = (data: CardFlowNode['data'], lod: 'mid' | 'close' = 'close') => {
    const registry = new ScopeRegistry();
    registry.set(host.id, testScope(host));
    return render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <LodContext.Provider value={lod}>
            <CardNode {...({ id: `${host.id}/k1`, data } as unknown as NodeProps<CardFlowNode>)} />
          </LodContext.Provider>
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
  };

  test("a released item shows its main card's title and status with the Released mark, not the generic one", () => {
    for (const lod of ['mid', 'close'] as const) {
      shown(released(), lod);
      expect(screen.getByTestId('story-released-k1').textContent).toBe('Released');
      expect(screen.getAllByText('Pay the invoice').length).toBeGreaterThan(0);
      cleanup();
    }
    shown(released(), 'close');
    expect(screen.getAllByText(/Owner open/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('clone-mark-k1').textContent).toBe('Delivery · Build');
  });

  test('"Now in <lane>" shows only when the main card left the column lane', () => {
    shown(released());
    expect(screen.queryByTestId('story-moved-k1')).toBeNull();
    cleanup();
    for (const lod of ['mid', 'close'] as const) {
      shown(released({ movedTo: 'Reports' }), lod);
      expect(screen.getByTestId('story-moved-k1').textContent).toBe('Now in Reports');
      cleanup();
    }
  });

  test('a clone that is not on a story map keeps the generic mark and no story marks', () => {
    shown(released({ released: false, movedTo: null }));
    expect(screen.getByTestId('clone-mark-k1')).toBeTruthy();
    expect(screen.queryByTestId('story-released-k1')).toBeNull();
    expect(screen.queryByTestId('story-moved-k1')).toBeNull();
  });

  // Characterisation (PR 9's placeholder serves a released card whose main card was deleted): passes at once.
  test('a deleted released card is the greyed placeholder, with no Released mark', () => {
    shown(released({ gone: 'card', movedTo: null }));
    expect(screen.getByTestId('clone-gone-k1').textContent).toContain('Deleted on Delivery');
    expect(screen.queryByTestId('story-released-k1')).toBeNull();
    expect(screen.queryByTestId('story-moved-k1')).toBeNull();
  });

  test('the story marks take no pointer events', () => {
    shown(released({ movedTo: 'Reports' }));
    for (const id of ['story-released-k1', 'story-moved-k1'])
      expect(getComputedStyle(screen.getByTestId(id)).pointerEvents).toBe('none');
  });
});

describe('sent mark (brainstorm §8)', () => {
  const brain: Board = { ...makeBoard(), id: 'br', type: 'brainstorm', brainstorm: { proposals: [] } };
  const sent = (laneTitle: string | null, over: Partial<NonNullable<CardFlowNode['data']['clone']>> = {}) => {
    const data: CardFlowNode['data'] = {
      boardId: brain.id,
      card: cardFixture({ id: 'k1', title: 'Idea' }),
      clone: {
        of: { boardId: 'main', cardId: 'k1' },
        gone: null,
        ownerTitle: 'Delivery',
        laneTitle,
        lookups: { statuses: brain.statuses, types: brain.types, people: brain.people, agents: brain.agents },
        ...over,
      },
    };
    const registry = new ScopeRegistry();
    registry.set(brain.id, testScope(brain));
    return render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <CardNode {...({ id: `${brain.id}/k1`, data } as unknown as NodeProps<CardFlowNode>)} />
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
  };

  test('a clone left on a brainstorm board reads "Sent · now on <board> / <lane>", beside the location chip', () => {
    sent('Build');
    expect(screen.getByTestId('sent-k1').textContent).toBe('Sent · now on Delivery / Build');
    expect(screen.getByTestId('clone-mark-k1')).toBeTruthy();
    expect(getComputedStyle(screen.getByTestId('sent-k1')).pointerEvents).toBe('none');
  });

  test('with no lane it names the board only, and a card sent onto a story map names its column board', () => {
    sent(null);
    expect(screen.getByTestId('sent-k1').textContent).toBe('Sent · now on Delivery');
  });

  test('a clone on another kind of board has no sent mark', () => {
    const registry = new ScopeRegistry();
    registry.set('b1', testScope(makeBoard()));
    render(
      <LinksContext.Provider value={noLinks()}>
        <ScopeRegistryContext.Provider value={registry}>
          <CardNode
            {...({
              id: 'b1/k1',
              data: {
                boardId: 'b1',
                card: cardFixture({ id: 'k1' }),
                clone: {
                  of: { boardId: 'main', cardId: 'k1' },
                  gone: null,
                  ownerTitle: 'Delivery',
                  laneTitle: 'Build',
                  lookups: brain && { statuses: [], types: [], people: [], agents: [] },
                },
              },
            } as unknown as NodeProps<CardFlowNode>)}
          />
        </ScopeRegistryContext.Provider>
      </LinksContext.Provider>,
    );
    expect(screen.queryByTestId('sent-k1')).toBeNull();
  });
});
