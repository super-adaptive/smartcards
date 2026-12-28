// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { NodeProps } from '@xyflow/react';
import { createElement } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import { IDEAS_LANE, initBrainstorm, proposalRect } from '../../shared/brainstorm';
import { applyCommand } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { boardLayout, CARD_H, CARD_W } from '../../shared/layout';
import { DEFAULT_POLICIES } from '../../shared/org';
import { asPerson, cardFixture, ctx } from '../../shared/testing';
import type { Actor, Board, Card, ChangeEntry, Command } from '../../shared/types';
import { CloseSessionButton } from '../canvas/BoardDecorator';
import { CardEditor } from '../canvas/CardEditor';
import { type CardFlowNode, CardNode } from '../canvas/CardNode';
import type { CloneTools } from '../canvas/cloneActing';
import { boardAccess, type Roles, RolesContext } from '../canvas/roles';
import { ScopeRegistry, ScopeRegistryContext } from '../canvas/scopes';
import { testScope } from '../canvas/scopeTesting';
import { boardHandlers, type HandlerDeps } from '../canvas/useBoardHandlers';
import { useBoardWrites } from '../canvas/useBoardWrites';
import { UndoStack } from '../interaction/undo';
import type { BoardFeed } from '../live/boardFeed';
import { ArchivedBoards } from './ArchivedBoards';
import { proposalKeysLive, proposalOrder, proposalViews, stepProposal, tabWalksProposals } from './brainstorm';
import { ProposalContext } from './ProposalContext';
import { ProposalOverlay } from './ProposalOverlay';

vi.mock('@xyflow/react', async (original) => ({ ...(await original<object>()), Handle: () => null }));
afterEach(cleanup);

const fresh = (): Board => {
  const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
  if (Array.isArray(made)) throw new Error(made.join());
  return { ...made, people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] };
};
const sticky = (id: string, x: number, y: number, extra: Partial<Card> = {}) =>
  cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, x, y, ...extra });
const live = () => ({ actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true });
const withProposal = () => {
  const board: Board = { ...fresh(), cards: [sticky('a', 100, 100), sticky('b', 400, 120)] };
  return applyCommand(
    board,
    { type: 'brainstorm.propose', title: 'Onboarding', description: 'why', cardIds: ['a', 'b'] },
    live(),
  ).board;
};

describe('proposalViews', () => {
  test('proposalViews matches proposalRect', () => {
    const board = withProposal();
    const p = board.brainstorm!.proposals[0]!;
    const [view] = proposalViews(board);
    expect(view).toMatchObject({ id: p.id, title: 'Onboarding', description: 'why', count: 2, by: 'Dylan' });
    expect(view!.rect).toEqual(proposalRect(board, p));
    expect(view!.card).toEqual({ x: p.at.x, y: p.at.y, w: CARD_W, h: CARD_H });
  });

  test('a board that is not a brainstorm has none', () => {
    expect(proposalViews(createBoard('m', 'Main'))).toEqual([]);
  });
});

describe('the proposal overlay', () => {
  test('the outline takes no pointer events except its card', () => {
    const board = withProposal();
    const id = board.brainstorm!.proposals[0]!.id;
    render(createElement(ProposalOverlay, { board, headerWidth: 0 }));
    const outline = screen.getByTestId(`proposal-outline-${id}`);
    expect(outline.style.pointerEvents).toBe('none');
    const card = screen.getByTestId(`proposal-${id}`);
    expect(card.style.pointerEvents).toBe('auto');
    expect(card.textContent).toContain('Onboarding');
    expect(card.textContent).toContain('Proposed by Dylan · 2 stickies');
  });
});

describe('Far zoom', () => {
  test('the lane layer, where the overlay mounts, is not rendered at Far', () => {
    // BoardFrame draws LaneLayer (and so ProposalOverlay) only when lod !== 'far'; the Far layer draws boards from data.
    const frame = readFileSync(resolve(__dirname, '../canvas/BoardFrame.tsx'), 'utf8');
    expect(frame).toMatch(/lod !== 'far' && \(\s*<CelebrationContext\.Provider[\s\S]*<LaneLayer/);
  });
});

describe('stickies and themes on the card', () => {
  const show = (board: Board, card: Card) => {
    const registry = new ScopeRegistry();
    registry.set(board.id, testScope(board));
    const props = {
      id: `${board.id}/${card.id}`,
      data: { boardId: board.id, card },
    } as unknown as NodeProps<CardFlowNode>;
    return render(createElement(ScopeRegistryContext.Provider, { value: registry }, createElement(CardNode, props)));
  };

  test("a sticky shows its author's name", () => {
    const card = sticky('s1', 10, 10, { createdBy: { by: asPerson, at: '2026-11-10T10:00:00Z' } });
    show(fresh(), card);
    expect(screen.getByTestId('sticky-author-s1').textContent).toBe('Dylan');
  });

  test('a theme shows N stickies', () => {
    const theme = sticky('t1', 10, 10, { gathered: [sticky('g1', 0, 0), sticky('g2', 0, 0), sticky('g3', 0, 0)] });
    show(fresh(), theme);
    expect(screen.getByTestId('theme-count-t1').textContent).toBe('3 stickies');
  });

  test('a theme shows N stickies and its editor lists them read-only', () => {
    const board = fresh();
    const theme = sticky('t1', 10, 10, {
      gathered: [
        sticky('g1', 0, 0, {
          title: 'First idea',
          notes: [{ id: 'n1', text: 'Check with sales', by: asPerson, at: '2026-11-10T14:05:00Z' }],
          createdBy: { by: asPerson, at: '2026-11-10T10:00:00Z' },
        }),
        sticky('g2', 0, 0, { title: 'Second idea' }),
      ],
    });
    board.cards = [theme];
    render(createElement(CardEditor, { card: theme, board, onCommand: vi.fn() }));
    const list = screen.getByTestId('gathered-list');
    expect(list.querySelectorAll(':scope > li')).toHaveLength(2);
    expect(list.textContent).toContain('First idea');
    expect(list.textContent).toContain('Dylan');
    const note = screen.getByTestId('gathered-note-n1');
    expect(note.textContent).toContain('Check with sales');
    expect(note.textContent).toContain('Dylan');
    expect(note.querySelector('time')?.textContent).toMatch(/\d{2}:\d{2}/);
    expect(list.querySelector('input, textarea, button')).toBeNull();
  });
});

describe('walking the pending proposals', () => {
  const at = [
    { id: 'far', x: 900, y: 0 },
    { id: 'near', x: 110, y: 0 },
    { id: 'mid', x: 400, y: 0 },
  ];
  test('Tab cycles pending proposals nearest the centre first', () => {
    const order = proposalOrder(at, { x: 100, y: 0 });
    expect(order).toEqual(['near', 'mid', 'far']);
    expect(stepProposal(order, null, 1)).toBe('near');
    expect(stepProposal(order, 'near', 1)).toBe('mid');
    expect(stepProposal(order, 'far', 1)).toBe('near');
    expect(stepProposal(order, null, -1)).toBe('far');
    expect(stepProposal(order, 'near', -1)).toBe('far');
    // A proposal that is no longer pending counts as nothing selected.
    expect(stepProposal(order, 'gone', 1)).toBe('near');
    expect(stepProposal([], null, 1)).toBeNull();
  });
});

describe("the proposal card's buttons and menu", () => {
  const actions = () => ({
    selected: null,
    select: vi.fn(),
    accept: vi.fn(),
    reject: vi.fn(),
    menu: vi.fn(),
  });
  const show = (a = actions(), board = withProposal()) => {
    render(
      createElement(ProposalContext.Provider, { value: a }, createElement(ProposalOverlay, { board, headerWidth: 0 })),
    );
    return { a, id: board.brainstorm!.proposals[0]!.id, board };
  };

  test('the proposal card selects on click, and its buttons and menu do the same as Enter and Esc', () => {
    const { a, id, board } = show();
    fireEvent.click(screen.getByTestId(`proposal-${id}`));
    expect(a.select).toHaveBeenCalledWith(board.id, id);
    fireEvent.click(screen.getByTestId(`proposal-accept-${id}`));
    expect(a.accept).toHaveBeenCalledWith(board.id, id);
    fireEvent.click(screen.getByTestId(`proposal-reject-${id}`));
    expect(a.reject).toHaveBeenCalledWith(board.id, id);
    // The buttons are their own gesture: they do not also select.
    expect(a.select).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByTestId(`proposal-${id}`));
    expect(a.menu).toHaveBeenCalledWith(expect.anything(), board.id, id);
  });

  test('the selected proposal is marked', () => {
    const board = withProposal();
    const id = board.brainstorm!.proposals[0]!.id;
    show({ ...actions(), selected: { boardId: board.id, proposalId: id } } as never, board);
    expect(screen.getByTestId(`proposal-${id}`).classList.contains('selected')).toBe(true);
  });
});

describe('a board viewer member on a brainstorm board', () => {
  const ME: Actor = { kind: 'person', personId: 'p-dylan' };
  const roles = (role: 'viewer' | 'editor' | 'admin', over: Partial<Roles> = {}): Roles => ({
    roles: new Map([['bs', role]]),
    canvas: 'member',
    orgAdmin: false,
    override: null,
    policies: DEFAULT_POLICIES,
    kind: 'member',
    ...over,
  });
  const mine = (id: string, x: number, y: number) =>
    sticky(id, x, y, { createdBy: { by: ME, at: '2026-11-10T10:00:00Z' } });
  const bobs = (id: string, x: number, y: number) =>
    sticky(id, x, y, { createdBy: { by: { kind: 'person', personId: 'p-bob' }, at: '2026-11-10T10:00:00Z' } });
  const node = (card: Card, x: number, y: number) =>
    ({ id: `bs/${card.id}`, position: { x, y }, data: { boardId: 'bs', card } }) as unknown as CardFlowNode;
  const entry = (command: Command): ChangeEntry => ({
    seq: 3,
    at: '2026-11-10T10:00:00.000Z',
    actor: ME,
    checkInId: null,
    command,
    inverse: { type: 'card.toggleDone', cardId: 'x' },
    cardIds: [],
  });

  function setup(board: Board, access: { canWrite: boolean; canWriteOwn: boolean; canManageBoard?: boolean }) {
    const undo = new UndoStack();
    const apply = vi.fn(async (command: Command, _actor?: unknown) => ({ change: entry(command) }));
    // The real writes, as the controller builds them: the role decides what the client lets through.
    const writes = renderHook(() =>
      useBoardWrites({ board, feed: { apply } as unknown as BoardFeed, me: ME, undo, focused: true }),
    ).result;
    const deps = { setMyNodes: vi.fn(), setEditing: vi.fn() };
    const handlers = () =>
      boardHandlers({
        board,
        writes: writes.current,
        tools: { writesOf: () => null, canWriteOf: () => false, titleOf: () => '' } as CloneTools,
        canWrite: access.canWrite,
        canWriteOwn: access.canWriteOwn,
        ownerId: access.canWriteOwn ? 'p-dylan' : null,
        canManageBoard: access.canManageBoard ?? false,
        cards: { setMyNodes: deps.setMyNodes, derivedRef: { current: [] }, setSelectedEdgeId: vi.fn() },
        checkIn: { active: false },
        editingRef: { current: null },
        setEditing: deps.setEditing,
        setPopup: vi.fn(),
        setModalId: vi.fn(),
        toggleFlip: vi.fn(),
        offset: { x: 0, y: 0 },
        origin: { x: 0, y: 0 },
        closed: new Set(),
        busy: false,
        lod: 'close',
        pointer: { current: null },
        rf: { screenToFlowPosition: (p: { x: number; y: number }) => p },
        cardTypes: { get: () => undefined, list: [], unavailable: [], ready: true },
      } as unknown as HandlerDeps);
    return { undo, apply, handlers, deps };
  }

  test('boardAccess: a member viewer may write their own; an editor, a viewer account and a main board do not need it', () => {
    const bs = fresh();
    expect(boardAccess(roles('viewer'), 'bs', bs)).toMatchObject({ canWrite: false, canWriteOwn: true });
    expect(boardAccess(roles('viewer', { kind: 'viewer' }), 'bs', bs).canWriteOwn).toBe(false);
    expect(boardAccess(roles('viewer'), 'bs', createBoard('bs', 'Main')).canWriteOwn).toBe(false);
    expect(boardAccess(roles('viewer'), 'bs').canWriteOwn).toBe(false);
    expect(boardAccess(roles('editor'), 'bs', bs)).toMatchObject({ canWrite: true, canWriteOwn: false });
  });

  test("a board viewer member drags own sticky, not Bob's", async () => {
    const board: Board = { ...fresh(), cards: [mine('m1', 100, 100), bobs('b1', 400, 100)] };
    const t = setup(board, { canWrite: false, canWriteOwn: true });
    const { headerWidth } = boardLayout(board);
    act(() =>
      t
        .handlers()
        .onDrop([
          node(mine('m1', 100, 100), headerWidth + 150, 120),
          node(bobs('b1', 400, 100), headerWidth + 450, 120),
        ]),
    );
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    const sent = t.apply.mock.calls[0]?.[0] as Command;
    const moves = sent.type === 'batch' ? sent.commands : [sent];
    // Only my sticky moves, and as the server's rule demands: lane ideas, no column.
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ type: 'card.move', cardId: 'm1', laneId: IDEAS_LANE, zoneId: null });
    // Bob's goes back where the board has it.
    expect(t.deps.setMyNodes).toHaveBeenCalled();
  });

  test('a viewer who may write nothing drags nothing', () => {
    const board: Board = { ...fresh(), cards: [bobs('b1', 400, 100)] };
    const t = setup(board, { canWrite: false, canWriteOwn: false });
    act(() => t.handlers().onDrop([node(bobs('b1', 400, 100), 450, 120)]));
    expect(t.apply).not.toHaveBeenCalled();
  });

  test('N works for a board viewer member on a brainstorm board, not on a main board', async () => {
    const t = setup(fresh(), { canWrite: false, canWriteOwn: true });
    act(() => t.handlers().newCardAt({ x: boardLayout(fresh()).headerWidth + 300, y: 120 }));
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    expect(t.apply.mock.calls[0]?.[0]).toMatchObject({
      type: 'card.create',
      card: { laneId: IDEAS_LANE, zoneId: null },
    });
    await waitFor(() => expect(t.deps.setEditing).toHaveBeenCalled());
    // On a main board the role gives no own-write, so N does nothing.
    const main = setup(createBoard('m', 'Main'), { canWrite: false, canWriteOwn: false });
    act(() => main.handlers().newCardAt({ x: 300, y: 120 }));
    expect(main.apply).not.toHaveBeenCalled();
  });

  test('accepting, rejecting and breaking open are one command each, for a board admin only', async () => {
    const board = withProposal();
    const id = board.brainstorm!.proposals[0]!.id;
    const admin = setup(board, { canWrite: true, canWriteOwn: false, canManageBoard: true });
    act(() => {
      admin.handlers().brainstorm.accept(id);
      admin.handlers().brainstorm.reject(id);
      admin.handlers().brainstorm.breakOpen('t1');
    });
    await waitFor(() => expect(admin.apply).toHaveBeenCalledTimes(3));
    expect(admin.apply.mock.calls.map((c) => c[0])).toEqual([
      { type: 'brainstorm.accept', proposalId: id },
      { type: 'brainstorm.reject', proposalId: id },
      { type: 'brainstorm.breakOpen', themeId: 't1' },
    ]);
    // Each is a step of its own on the undo stack.
    await waitFor(() => expect(admin.undo.canUndo).toBe(true));
    const editor = setup(board, { canWrite: true, canWriteOwn: false, canManageBoard: false });
    act(() => editor.handlers().brainstorm.accept(id));
    expect(editor.apply).not.toHaveBeenCalled();
  });
});

describe('what owns Esc, Enter and Tab', () => {
  const live = { selected: true, canManage: true, legendOpen: false, dropOpen: false, busy: false };
  test("with the legend open and a proposal selected, Esc is the legend's: no reject is bound", () => {
    expect(proposalKeysLive(live)).toBe(true);
    expect(proposalKeysLive({ ...live, legendOpen: true })).toBe(false);
    expect(proposalKeysLive({ ...live, dropOpen: true })).toBe(false);
    expect(proposalKeysLive({ ...live, busy: true })).toBe(false);
    expect(proposalKeysLive({ ...live, canManage: false })).toBe(false);
    expect(proposalKeysLive({ ...live, selected: false })).toBe(false);
  });
  test('Tab walks proposals from a selection or the canvas pane, never from the page or toolbar', () => {
    document.body.innerHTML = '<div class="react-flow__pane"></div><button id="tb">Toolbar</button>';
    expect(tabWalksProposals(false, document.body)).toBe(false);
    expect(tabWalksProposals(false, document.getElementById('tb'))).toBe(false);
    expect(tabWalksProposals(false, document.querySelector('.react-flow__pane'))).toBe(true);
    expect(tabWalksProposals(true, document.body)).toBe(true);
    document.body.innerHTML = '';
  });
});

describe('closing the session and archived boards (§9)', () => {
  const roles = (role: 'viewer' | 'editor' | 'admin', id = 'bs'): Roles => ({
    roles: new Map([[id, role]]),
    canvas: 'member',
    orgAdmin: false,
    override: null,
    policies: DEFAULT_POLICIES,
    kind: 'member',
  });
  const withRoles = (r: Roles, child: React.ReactElement) => createElement(RolesContext.Provider, { value: r }, child);
  const open = () => {
    const board = withProposal();
    return { ...board, cards: [...board.cards, sticky('t', 900, 100, { gathered: [sticky('g', 0, 0)] })] };
  };

  test('Close session lists what is unsent and archives with one click', () => {
    const run = vi.fn();
    render(withRoles(roles('admin'), createElement(CloseSessionButton, { board: open(), run })));
    fireEvent.click(screen.getByTestId('close-session'));
    const pop = screen.getByRole('dialog', { name: 'Close session' });
    expect(screen.getByTestId('unsent-stickies').textContent).toBe('2 stickies');
    expect(screen.getByTestId('unsent-themes').textContent).toBe('1 theme');
    expect(screen.getByTestId('unsent-proposals').textContent).toBe('1 pending proposal (withdrawn)');
    expect(pop.textContent).not.toContain('Cancel');
    fireEvent.click(screen.getByRole('button', { name: 'Archive with 3 unsent' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ type: 'brainstorm.archive' });
    expect(screen.queryByRole('dialog', { name: 'Close session' })).toBeNull();
  });

  test('Close session is for the board admin of a live brainstorm board only', () => {
    const run = vi.fn();
    const { rerender } = render(withRoles(roles('editor'), createElement(CloseSessionButton, { board: open(), run })));
    expect(screen.queryByTestId('close-session')).toBeNull();
    const archived = { ...open(), archived: { by: asPerson, at: '2026-11-14T10:00:00Z' } };
    rerender(withRoles(roles('admin'), createElement(CloseSessionButton, { board: archived, run })));
    expect(screen.queryByTestId('close-session')).toBeNull();
    rerender(withRoles(roles('admin', 'm'), createElement(CloseSessionButton, { board: createBoard('m', 'M'), run })));
    expect(screen.queryByTestId('close-session')).toBeNull();
  });

  describe('Archived boards', () => {
    const archivedBoard = { ...open(), archived: { by: asPerson, at: '2026-11-14T10:00:00Z' } };
    let posted: unknown[];
    let listed: { id: string; title: string; canvasId: string; archived: boolean }[];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    afterEach(() => vi.unstubAllGlobals());
    const stub = () => {
      posted = [];
      listed = [
        { id: 'bs', title: 'Brainstorm', canvasId: 'cv', archived: true },
        { id: 'main', title: 'Main', canvasId: 'cv', archived: false },
      ];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (url === '/api/boards?canvas=cv&archived=1') return json(listed);
          if (url === '/api/boards/bs') return json(archivedBoard);
          if (url === '/api/boards/bs/commands') {
            posted.push(JSON.parse(String(init?.body)));
            return json({ board: { ...archivedBoard, archived: undefined }, change: {} });
          }
          return new Response('{}', { status: 404 });
        }),
      );
    };
    const show = (r: Roles) =>
      render(
        withRoles(
          r,
          createElement(ArchivedBoards, { canvasId: 'cv', me: asPerson, client: { x: 10, y: 10 }, onClose: () => {} }),
        ),
      );

    test('Restore places the board again', async () => {
      stub();
      show(roles('admin'));
      const row = await screen.findByTestId('archived-board-bs');
      expect(screen.queryByTestId('archived-board-main')).toBeNull();
      fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
      // A bare restore: the server lifts the archive and places the board in a free spot, one commit.
      await waitFor(() => expect(posted).toEqual([{ command: { type: 'brainstorm.restore' }, actor: asPerson }]));
      await waitFor(() => expect(screen.queryByTestId('archived-board-bs')).toBeNull());
    });

    test('anyone opens an archived board read-only; Restore is its board admin only', async () => {
      stub();
      show(roles('editor'));
      const row = await screen.findByTestId('archived-board-bs');
      expect(within(row).queryByRole('button', { name: 'Restore' })).toBeNull();
      fireEvent.click(within(row).getByRole('button', { name: 'Open' }));
      const view = await screen.findByTestId('archived-view-bs');
      expect(view.textContent).toContain('Read-only');
      expect(view.textContent).toContain('Card · 1 sticky');
      expect(within(view).queryAllByRole('textbox')).toEqual([]);
      expect(posted).toEqual([]);
    });
  });
});
