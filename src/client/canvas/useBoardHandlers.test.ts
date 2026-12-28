// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import { IDEAS_LANE, initBrainstorm } from '../../shared/brainstorm';
import { fixtureType } from '../../shared/cardTypes/fixture';
import type { Clone } from '../../shared/clones';
import { applyCommand } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { boardLayout } from '../../shared/layout';
import { asPerson, cardFixture, ctx, makeBoard } from '../../shared/testing';
import type { Actor, Board, ChangeEntry, Command } from '../../shared/types';
import { ApiError } from '../api';
import type { CardTypes } from '../cardTypes/useCardTypes';
import { UndoStack } from '../interaction/undo';
import type { BoardFeed } from '../live/boardFeed';
import { rectAtSlot, storyMapFixture } from '../storyMap/storyMapTesting';
import type { CardFlowNode } from './CardNode';
import type { CloneTools } from './cloneActing';
import type { RelationEndDrop } from './RelationEdge';
import { boardHandlers, type HandlerDeps, useEndDrop } from './useBoardHandlers';
import { useBoardWrites } from './useBoardWrites';

const ME: Actor = { kind: 'person', personId: 'p-dylan' };

const entryFor = (command: Command, inverse: Command | null): ChangeEntry => ({
  seq: 7,
  at: '2026-11-06T09:00:00.000Z',
  actor: ME,
  checkInId: null,
  command,
  inverse,
  cardIds: [],
});

describe('clones', () => {
  const kStamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };
  const k1: Clone = {
    id: 'k1',
    of: { boardId: 'a', cardId: 'c1' },
    laneId: 'lane-a',
    zoneId: null,
    x: 600,
    y: 0,
    createdBy: kStamp,
  };
  const ownerBoard = (): Board => ({
    ...makeBoard(),
    id: 'a',
    title: 'Owner',
    cards: [cardFixture({ id: 'c1', title: 'Order trays' })],
  });
  const hostBoard = (clones: Clone[] = [k1]): Board => ({ ...makeBoard(), id: 'b', title: 'Host', clones });
  const click = (over: Partial<MouseEvent> = {}) =>
    ({
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      button: 0,
      clientX: 5,
      clientY: 6,
      target: document.body,
      preventDefault: () => {},
      ...over,
    }) as unknown as React.MouseEvent;

  /** The owner's and the host's real writes over fake feeds, and handlers for the host that act through both. */
  function both(
    opts: {
      ownerCanWrite?: boolean;
      hostCanWrite?: boolean;
      owner?: Board;
      walking?: boolean;
      cardTypes?: CardTypes;
    } = {},
  ) {
    const undo = new UndoStack();
    const inverseOf = (c: Command): Command =>
      c.type === 'clone.remove'
        ? { type: 'clone.restore', clone: k1 }
        : c.type === 'clone.move'
          ? { type: 'clone.move', cloneId: c.cloneId, laneId: 'lane-a', zoneId: null, x: 600, y: 0 }
          : c.type === 'batch'
            ? { type: 'batch', commands: [{ type: 'clone.remove', cloneId: 'new' }] }
            : { type: 'card.toggleDone', cardId: 'c1' };
    const answer = (command: Command) => Promise.resolve(entryFor(command, inverseOf(command)));
    const ownerApply = vi.fn(async (command: Command) => ({ change: await answer(command) }));
    const hostApply = vi.fn(async (command: Command) => ({ change: await answer(command) }));
    const ownerBoardValue = opts.owner ?? ownerBoard();
    const host = hostBoard();
    const ownerWrites = renderHook(() =>
      useBoardWrites({
        board: ownerBoardValue,
        feed: { apply: ownerApply } as unknown as BoardFeed,
        me: ME,
        undo,
        focused: false,
      }),
    ).result;
    const hostWrites = renderHook(() =>
      useBoardWrites({
        board: host,
        feed: { apply: hostApply } as unknown as BoardFeed,
        me: ME,
        undo,
        focused: true,
      }),
    ).result;
    const tools: CloneTools = {
      writesOf: (id) => (id === 'a' ? ownerWrites.current : null),
      canWriteOf: (id) => (id === 'a' ? (opts.ownerCanWrite ?? true) : (opts.hostCanWrite ?? true)),
      titleOf: () => 'Kitchen',
    };
    const deps = {
      setPopup: vi.fn(),
      setModalId: vi.fn(),
      toggleFlip: vi.fn(),
      setMyNodes: vi.fn(),
    };
    const handlers = () =>
      boardHandlers({
        board: host,
        writes: hostWrites.current,
        tools,
        canWrite: opts.hostCanWrite ?? true,
        cards: { setMyNodes: deps.setMyNodes, derivedRef: { current: [] }, setSelectedEdgeId: vi.fn() },
        checkIn: { active: opts.walking ?? false },
        editingRef: { current: null },
        setPopup: deps.setPopup,
        setModalId: deps.setModalId,
        toggleFlip: deps.toggleFlip,
        offset: { x: 0, y: 0 },
        closed: new Set(),
        busy: false,
        cardTypes: opts.cardTypes ?? { get: () => undefined, list: [], unavailable: [], ready: true },
      } as unknown as HandlerDeps);
    return { undo, ownerApply, hostApply, hostWrites, ownerWrites, handlers, deps, host };
  }

  test('gestures on a clone go to the owner: ⌥-click toggles Done there and the step undoes there', async () => {
    const t = both();
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    await waitFor(() => expect(t.ownerApply).toHaveBeenCalledTimes(1));
    expect(t.ownerApply.mock.calls[0]?.[0]).toEqual({ type: 'card.toggleDone', cardId: 'c1' });
    expect(t.hostApply).not.toHaveBeenCalled();
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    expect(t.undo.peek('undo')).toEqual({ kind: 'board', boardId: 'a' });
  });

  test('the same ⌥-click runs during a check-in walk on the host', async () => {
    const t = both({ walking: true });
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    await waitFor(() => expect(t.ownerApply).toHaveBeenCalledTimes(1));
    expect(t.hostApply).not.toHaveBeenCalled();
  });

  test('⌃-click opens the status pop-up keyed by the clone, with the browser menu suppressed', () => {
    const t = both();
    const preventDefault = vi.fn();
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true, preventDefault }), 'k1', true));
    expect(preventDefault).toHaveBeenCalled();
    expect(t.deps.setPopup).toHaveBeenCalledWith({ cardId: 'k1', at: { x: 5, y: 6 } });
  });

  test("a refusal from the owner shows on the host's notice line", async () => {
    const t = both();
    t.ownerApply.mockRejectedValueOnce(new ApiError(409, 'no good'));
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    await waitFor(() => expect(t.hostWrites.current.notice).toBe('no good'));
  });

  test('a placeholder takes no content gesture, and opens neither the modal nor the pop-up', () => {
    const t = both({ owner: { ...ownerBoard(), cards: [] } });
    const h = t.handlers();
    act(() => h.onNodeClick(click({ altKey: true }), 'k1', true));
    act(() => h.onNodeClick(click({ metaKey: true }), 'k1', true));
    act(() => h.onNodeContextMenu(click({ ctrlKey: true }), 'k1', true));
    expect(t.ownerApply).not.toHaveBeenCalled();
    expect(t.hostApply).not.toHaveBeenCalled();
    expect(t.deps.setModalId).not.toHaveBeenCalled();
    expect(t.deps.setPopup).not.toHaveBeenCalled();
  });

  test("a clone is read-only by its owner's role: ⌥-click sends nothing and says so", () => {
    const t = both({ ownerCanWrite: false });
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true }), 'k1', true));
    expect(t.ownerApply).not.toHaveBeenCalled();
    expect(t.hostApply).not.toHaveBeenCalled();
    expect(t.deps.setPopup).not.toHaveBeenCalled();
    expect(t.hostWrites.current.notice).toBe('Read-only: you may not edit Kitchen');
  });

  test("a clone is movable by its host's role: the drop sends clone.move to the host", async () => {
    const t = both({ ownerCanWrite: false });
    const node = {
      id: 'b/k1',
      position: { x: 700, y: 20 },
      data: { boardId: 'b', card: cardFixture({ id: 'k1' }), clone: { of: k1.of } },
    } as unknown as CardFlowNode;
    act(() => t.handlers().onDrop([node]));
    await waitFor(() => expect(t.hostApply).toHaveBeenCalledTimes(1));
    expect(t.hostApply.mock.calls[0]?.[0]).toMatchObject({
      type: 'batch',
      commands: [{ type: 'clone.move', cloneId: 'k1' }],
    });
    expect(t.ownerApply).not.toHaveBeenCalled();
  });

  test('a dropped selection of a card and a clone is one batch of card.move and clone.move', async () => {
    const t = both();
    t.host.cards = [cardFixture({ id: 'h1' })];
    const card = {
      id: 'b/h1',
      position: { x: 300, y: 20 },
      data: { boardId: 'b', card: cardFixture({ id: 'h1' }) },
    } as unknown as CardFlowNode;
    const clone = {
      id: 'b/k1',
      position: { x: 700, y: 20 },
      data: { boardId: 'b', card: cardFixture({ id: 'k1' }), clone: { of: k1.of } },
    } as unknown as CardFlowNode;
    act(() => t.handlers().onDrop([card, clone]));
    await waitFor(() => expect(t.hostApply).toHaveBeenCalledTimes(1));
    const batch = t.hostApply.mock.calls[0]?.[0] as Extract<Command, { type: 'batch' }>;
    expect(batch.commands.map((c) => c.type)).toEqual(['card.move', 'clone.move']);
  });

  test('placeClones places a linked clone of each dropped card, in one batch on the host', async () => {
    const t = both();
    const rect = { x: 300, y: 20, w: 100, h: 60 };
    act(() => t.handlers().placeClones([{ of: { boardId: 'z', cardId: 'z1' }, rect }]));
    await waitFor(() => expect(t.hostApply).toHaveBeenCalledTimes(1));
    const batch = t.hostApply.mock.calls[0]?.[0] as Extract<Command, { type: 'batch' }>;
    expect(batch.type).toBe('batch');
    expect(batch.commands.at(-1)).toMatchObject({ type: 'clone.add', clone: { of: { boardId: 'z', cardId: 'z1' } } });
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    expect(t.undo.peek('undo')).toEqual({ kind: 'board', boardId: 'b' });
  });

  test('placeClones on a board the viewer only views says why and sends nothing', () => {
    const t = both({ hostCanWrite: false });
    act(() =>
      t.handlers().placeClones([{ of: { boardId: 'z', cardId: 'z1' }, rect: { x: 300, y: 20, w: 100, h: 60 } }]),
    );
    expect(t.hostApply).not.toHaveBeenCalled();
    expect(t.hostWrites.current.notice).toBe("You can't place cards on Host: you may not edit it");
  });

  test('⌘Z after a clone remove, a clone move and a cross-board drop undoes on the host, during a walk too', async () => {
    const t = both({ walking: true });
    const undoOnHost = async () => {
      await t.undo.undo((target, command, opts) => {
        expect(target).toEqual({ kind: 'board', boardId: 'b' });
        return t.handlers().send(command as Command, opts);
      });
    };
    // A clone removed: the undo restores it, flagged as an undo.
    act(() => t.hostWrites.current.run({ type: 'clone.remove', cloneId: 'k1' }));
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    await undoOnHost();
    expect(t.hostApply.mock.calls.at(-1)?.[0]).toEqual({ type: 'clone.restore', clone: k1 });
    expect((t.hostApply.mock.calls.at(-1) as unknown[])[2]).toEqual({ undo: true });
    // A clone moved: the undo moves it back.
    act(() =>
      t.hostWrites.current.run({ type: 'clone.move', cloneId: 'k1', laneId: 'lane-b', zoneId: null, x: 9, y: 9 }),
    );
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    await undoOnHost();
    expect(t.hostApply.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'clone.move', cloneId: 'k1', x: 600 });
    // A cross-board drop: one batch, one undo step, which removes the clone again.
    act(() =>
      t.handlers().placeClones([{ of: { boardId: 'z', cardId: 'z1' }, rect: { x: 300, y: 20, w: 100, h: 60 } }]),
    );
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    await undoOnHost();
    expect(t.hostApply.mock.calls.at(-1)?.[0]).toEqual({
      type: 'batch',
      commands: [{ type: 'clone.remove', cloneId: 'new' }],
    });
    expect(t.undo.canUndo).toBe(false);
    expect(t.ownerApply).not.toHaveBeenCalled();
  });

  // Review R1: the guard puts a dropped node back; it does not rely on the writes refusing.
  test('a moved clone node snaps back when the host cannot be written', () => {
    const t = both({ hostCanWrite: false });
    const node = {
      id: 'b/k1',
      position: { x: 700, y: 20 },
      data: { boardId: 'b', card: cardFixture({ id: 'k1' }), clone: { of: k1.of } },
    } as unknown as CardFlowNode;
    act(() => t.handlers().onDrop([node]));
    expect(t.deps.setMyNodes).toHaveBeenCalledTimes(1);
    expect(t.hostApply).not.toHaveBeenCalled();
  });

  // Review I1: the owner's role decides the content gestures, whatever the viewer's role on the host.
  test('EDITOR of the owner only, viewer of the host: gestures reach the owner, a drag sends nothing', async () => {
    const t = both({ hostCanWrite: false, ownerCanWrite: true });
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    await waitFor(() => expect(t.ownerApply).toHaveBeenCalledTimes(1));
    expect(t.ownerApply.mock.calls[0]?.[0]).toEqual({ type: 'card.toggleDone', cardId: 'c1' });
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true }), 'k1', true));
    expect(t.deps.setPopup).toHaveBeenCalledWith({ cardId: 'k1', at: { x: 5, y: 6 } });
    const node = {
      id: 'b/k1',
      position: { x: 700, y: 20 },
      data: { boardId: 'b', card: cardFixture({ id: 'k1' }), clone: { of: k1.of } },
    } as unknown as CardFlowNode;
    // The viewer's role on the host makes its writes refuse; no command reaches the host.
    act(() => t.handlers().onDrop([node]));
    expect(t.hostApply).not.toHaveBeenCalled();
  });

  test('a card-type key on a clone acts on the owner, and says the read-only line when the viewer may not', async () => {
    const typedOwner = ownerBoard();
    typedOwner.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
    typedOwner.cards = [cardFixture({ id: 'c1', typeId: 'fx', typeData: { fixture: { v: '1', data: { count: 2 } } } })];
    const cardTypes: CardTypes = {
      get: (id) => (id === 'fixture' ? fixtureType : undefined),
      list: [fixtureType],
      unavailable: [],
      ready: true,
    };
    const ok = both({ owner: typedOwner, cardTypes });
    expect(ok.handlers().gesture('k1', '+')).toBe(true);
    await waitFor(() => expect(ok.ownerApply).toHaveBeenCalledTimes(1));
    expect(ok.ownerApply.mock.calls[0]?.[0]).toMatchObject({ type: 'card.update', cardId: 'c1' });
    expect(ok.hostApply).not.toHaveBeenCalled();
    const ro = both({ owner: typedOwner, cardTypes, ownerCanWrite: false });
    let taken = true;
    act(() => {
      taken = ro.handlers().gesture('k1', '+');
    });
    expect(taken).toBe(false);
    expect(ro.ownerApply).not.toHaveBeenCalled();
    expect(ro.hostWrites.current.notice).toBe('Read-only: you may not edit Kitchen');
  });
});

describe('story map', () => {
  const kStamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };
  const click = (over: Partial<MouseEvent> = {}) =>
    ({
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      button: 0,
      clientX: 5,
      clientY: 6,
      target: document.body,
      preventDefault: () => {},
      ...over,
    }) as unknown as React.MouseEvent;
  const nodeAt = (boardId: string, id: string, at: { x: number; y: number }, clone?: Clone) =>
    ({
      id: `${boardId}/${id}`,
      position: { x: at.x, y: at.y },
      data: { boardId, card: cardFixture({ id }), ...(clone && { clone: { of: clone.of } }) },
    }) as unknown as CardFlowNode;

  /** A story map's real writes over a fake feed; `answer` is what the server says to each command. */
  function mapSetup(
    board: Board,
    opts: {
      answer?: (command: Command) => Promise<ChangeEntry>;
      owner?: { board: Board; apply: ReturnType<typeof vi.fn> };
      onUndoError?: (message: string) => void;
      lod?: 'far' | 'mid' | 'close';
      canWrite?: boolean;
    } = {},
  ) {
    const undo = new UndoStack((m) => opts.onUndoError?.(m));
    const answer =
      opts.answer ?? ((c: Command) => Promise.resolve(entryFor(c, { type: 'card.toggleDone', cardId: 'x' })));
    const apply = vi.fn(async (command: Command, _actor?: unknown, _opts?: unknown) => ({
      change: await answer(command),
    }));
    const writes = renderHook(() =>
      useBoardWrites({ board, feed: { apply } as unknown as BoardFeed, me: ME, undo, focused: true }),
    ).result;
    const ownerWrites = opts.owner
      ? renderHook(() =>
          useBoardWrites({
            board: opts.owner!.board,
            feed: { apply: opts.owner!.apply } as unknown as BoardFeed,
            me: ME,
            undo,
            focused: false,
          }),
        ).result
      : null;
    const tools: CloneTools = {
      writesOf: (id) => (id === opts.owner?.board.id ? (ownerWrites?.current ?? null) : null),
      canWriteOf: () => true,
      titleOf: () => 'Kitchen',
    };
    const deps = { setMyNodes: vi.fn(), setEditing: vi.fn(), setPopup: vi.fn() };
    const handlers = () =>
      boardHandlers({
        board,
        writes: writes.current,
        tools,
        canWrite: opts.canWrite ?? true,
        cards: { setMyNodes: deps.setMyNodes, derivedRef: { current: [] }, setSelectedEdgeId: vi.fn() },
        checkIn: { active: false },
        editingRef: { current: null },
        setEditing: deps.setEditing,
        setPopup: deps.setPopup,
        setModalId: vi.fn(),
        toggleFlip: vi.fn(),
        offset: { x: 0, y: 0 },
        origin: { x: 0, y: 0 },
        closed: new Set(),
        busy: false,
        lod: opts.lod ?? 'close',
        pointer: { current: null },
        rf: { screenToFlowPosition: (p: { x: number; y: number }) => p },
        cardTypes: { get: () => undefined, list: [], unavailable: [], ready: true },
      } as unknown as HandlerDeps);
    return { undo, apply, writes, handlers, deps };
  }

  test('a drop on a story map is one storyMap.place in the slot under the card', async () => {
    const board = storyMapFixture({ s1: ['a', 0], s2: ['a', 1] });
    const t = mapSetup(board);
    // s1 let go over the slot of s2 in column a: the slot under the card's centre.
    act(() => t.handlers().onDrop([nodeAt('map', 's1', rectAtSlot(board, 'a', 1))]));
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    expect(t.apply.mock.calls[0]?.[0]).toEqual({ type: 'storyMap.place', itemId: 's1', zoneId: 'a', slot: 1 });
    // And across columns, onto an empty slot.
    act(() => t.handlers().onDrop([nodeAt('map', 's2', rectAtSlot(board, 'b', 3))]));
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(2));
    expect(t.apply.mock.calls[1]?.[0]).toEqual({ type: 'storyMap.place', itemId: 's2', zoneId: 'b', slot: 3 });
  });

  test('a selection dropped on a story map is one batch, one undo step', async () => {
    const board = storyMapFixture({ s1: ['a', 0], s2: ['a', 1] });
    const t = mapSetup(board, {
      answer: (c) => Promise.resolve(entryFor(c, { type: 'batch', commands: [] })),
    });
    act(() =>
      t
        .handlers()
        .onDrop([nodeAt('map', 's2', rectAtSlot(board, 'b', 5)), nodeAt('map', 's1', rectAtSlot(board, 'b', 4))]),
    );
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    const batch = t.apply.mock.calls[0]?.[0] as Extract<Command, { type: 'batch' }>;
    expect(batch.type).toBe('batch');
    expect(batch.commands).toEqual([
      { type: 'storyMap.place', itemId: 's1', zoneId: 'b', slot: 4 },
      { type: 'storyMap.place', itemId: 's2', zoneId: 'b', slot: 5 },
    ]);
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    expect(t.undo.peek('undo')).toEqual({ kind: 'board', boardId: 'map' });
    await t.undo.undo((_target, command, opts) => t.handlers().send(command as Command, opts));
    expect(t.undo.canUndo).toBe(false);
  });

  test('⌘Z after dragging two cards down a column puts the story map back as it was', async () => {
    const board = storyMapFixture({ s1: ['a', 0], s2: ['a', 1], s3: ['b', 0] });
    // A fake server that applies what it is sent, as the store does, and answers with the logged inverse.
    let server = board;
    const said: string[] = [];
    const t = mapSetup(board, {
      answer: (c) => {
        const r = applyCommand(server, c, {
          actor: asPerson,
          ...ctx(),
          boardTypes: BUILT_IN_BOARD_TYPES,
          linkedLanes: () => ['l1', 'l2'],
        });
        server = r.board;
        return Promise.resolve(entryFor(r.resolved, r.inverse));
      },
      onUndoError: (m) => said.push(m),
    });
    // s1 and s2 dragged onto b's first two slots: the second pushes s3 down, the first one pushes it again.
    act(() =>
      t
        .handlers()
        .onDrop([nodeAt('map', 's1', rectAtSlot(board, 'b', 0)), nodeAt('map', 's2', rectAtSlot(board, 'b', 1))]),
    );
    await waitFor(() => expect(t.undo.canUndo).toBe(true));
    expect(server).not.toEqual(board);
    const dropped = server;
    // Mutation check: without the core batch's flatten the logged inverse nests and the undo is refused.
    await t.undo.undo((_target, command, opts) => t.handlers().send(command as Command, opts));
    expect(said).toEqual([]);
    expect(server).toEqual(board);
    await t.undo.redo((_target, command, opts) => t.handlers().send(command as Command, opts));
    expect(server).toEqual(dropped);
  });

  test('a card let go on its own slot, or outside the columns, snaps back and sends nothing', () => {
    const board = storyMapFixture({ s1: ['a', 0] });
    const t = mapSetup(board);
    act(() => t.handlers().onDrop([nodeAt('map', 's1', rectAtSlot(board, 'a', 0))]));
    act(() => t.handlers().onDrop([nodeAt('map', 's1', { x: 0, y: 40 })]));
    expect(t.apply).not.toHaveBeenCalled();
    expect(t.deps.setMyNodes).toHaveBeenCalledTimes(2);
  });

  test('a rejected drop puts the card back where the board has it', async () => {
    const board = storyMapFixture({ s1: ['a', 0] });
    const t = mapSetup(board, { answer: () => Promise.reject(new Error('column "Column b" is full')) });
    act(() => t.handlers().onDrop([nodeAt('map', 's1', rectAtSlot(board, 'b', 2))]));
    await waitFor(() => expect(t.deps.setMyNodes).toHaveBeenCalledTimes(1));
    expect(t.writes.current.notice).toBe('column "Column b" is full');
  });

  test('N over a taken slot inserts there: storyMap.add with that slot, and the title starts editing on the new id', async () => {
    const board = storyMapFixture({ s1: ['a', 0], s2: ['a', 1] });
    const t = mapSetup(board);
    const p = rectAtSlot(board, 'a', 1);
    act(() => t.handlers().newCardAt({ x: p.x + p.w / 2, y: p.y + p.h / 2 }));
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    const sent = t.apply.mock.calls[0]?.[0] as Extract<Command, { type: 'storyMap.add' }>;
    expect(sent).toMatchObject({ type: 'storyMap.add', zoneId: 'a', slot: 1, card: { title: 'New card' } });
    expect(sent.card.id).toEqual(expect.any(String));
    await waitFor(() => expect(t.deps.setEditing).toHaveBeenCalledWith({ cardId: sent.card.id, seq: 7 }));
  });

  describe('newCardAt reports its outcome', () => {
    const main = () => ({ ...makeBoard(), id: 'main' });
    test("returns 'no-lane' left of the lane header", () => {
      const t = mapSetup(main());
      let outcome: unknown;
      act(() => {
        outcome = t.handlers().newCardAt({ x: 5, y: 50 });
      });
      expect(outcome).toBe('no-lane');
      expect(t.apply).not.toHaveBeenCalled();
    });
    test("returns 'created' and sends card.create inside a lane", async () => {
      const board = main();
      const t = mapSetup(board);
      let outcome: unknown;
      act(() => {
        outcome = t.handlers().newCardAt({ x: boardLayout(board).headerWidth + 300, y: 50 });
      });
      expect(outcome).toBe('created');
      await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
      expect(t.apply.mock.calls[0]?.[0]).toMatchObject({ type: 'card.create', card: { laneId: 'lane-a' } });
    });
    test("returns 'not-allowed' at far and without a write right", () => {
      const board = main();
      const at = { x: boardLayout(board).headerWidth + 300, y: 50 };
      const farSetup = mapSetup(board, { lod: 'far' });
      const roSetup = mapSetup(board, { canWrite: false });
      let far: unknown;
      let ro: unknown;
      act(() => {
        far = farSetup.handlers().newCardAt(at);
        ro = roSetup.handlers().newCardAt(at);
      });
      expect(far).toBe('not-allowed');
      expect(ro).toBe('not-allowed');
    });
    test("a story map returns 'created' in a slot and 'no-lane' outside every column", () => {
      const board = storyMapFixture();
      const t = mapSetup(board);
      let outside: unknown;
      act(() => {
        outside = t.handlers().newCardAt({ x: 5, y: 5 });
      });
      expect(outside).toBe('no-lane');
      const p = rectAtSlot(board, 'a', 0);
      let inside: unknown;
      act(() => {
        inside = t.handlers().newCardAt({ x: p.x + p.w / 2, y: p.y + p.h / 2 });
      });
      expect(inside).toBe('created');
    });
  });

  test('N outside every column makes nothing', () => {
    const board = storyMapFixture();
    const t = mapSetup(board);
    act(() => t.handlers().newCardAt({ x: 5, y: 5 }));
    expect(t.apply).not.toHaveBeenCalled();
  });

  test('gestures on a released item go to the main board (characterisation of PR 9 on a story map host)', async () => {
    const board = storyMapFixture();
    const k: Clone = {
      id: 'k1',
      of: { boardId: 'main', cardId: 'c1' },
      laneId: 'story',
      zoneId: 'a',
      x: 0,
      y: 0,
      createdBy: kStamp,
    };
    board.clones = [k];
    const main: Board = { ...makeBoard(), id: 'main', cards: [cardFixture({ id: 'c1' })] };
    const ownerApply = vi.fn(async (command: Command) => ({
      change: await Promise.resolve(entryFor(command, { type: 'card.toggleDone', cardId: 'c1' })),
    }));
    const t = mapSetup(board, { owner: { board: main, apply: ownerApply } });
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'k1', true));
    await waitFor(() => expect(ownerApply).toHaveBeenCalledTimes(1));
    expect(ownerApply.mock.calls[0]?.[0]).toEqual({ type: 'card.toggleDone', cardId: 'c1' });
    expect(t.apply).not.toHaveBeenCalled();
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true }), 'k1', true));
    expect(t.deps.setPopup).toHaveBeenCalledWith({ cardId: 'k1', at: { x: 5, y: 6 } });
  });

  test('N, ⌥-click and ⌃-click on a story map card need no dialog: they act at once', async () => {
    const board = storyMapFixture({ s1: ['a', 0] });
    const t = mapSetup(board);
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 's1', true));
    await waitFor(() => expect(t.apply).toHaveBeenCalledTimes(1));
    expect(t.apply.mock.calls[0]?.[0]).toEqual({ type: 'card.toggleDone', cardId: 's1' });
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true }), 's1', true));
    expect(t.deps.setPopup).toHaveBeenCalledWith({ cardId: 's1', at: { x: 5, y: 6 } });
  });

  test('a brainstorm board takes no status gesture: ⌥-click and ⌃-click on a sticky send nothing and open nothing', () => {
    const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
    if (Array.isArray(made)) throw new Error(made.join());
    const board: Board = { ...made, cards: [cardFixture({ id: 'st1', laneId: IDEAS_LANE, zoneId: null })] };
    const t = mapSetup(board);
    act(() => t.handlers().onNodeClick(click({ altKey: true }), 'st1', true));
    act(() => t.handlers().onNodeClick(click({ ctrlKey: true }), 'st1', true));
    act(() => t.handlers().onNodeContextMenu(click({ ctrlKey: true }), 'st1', true));
    expect(t.apply).not.toHaveBeenCalled();
    expect(t.deps.setPopup).not.toHaveBeenCalled();
  });

  describe('release and its undo', () => {
    const released = (c: Command): ChangeEntry => entryFor(c, { type: 'storyMap.unrelease', releaseSeq: 7 });
    const answer = (c: Command): Promise<ChangeEntry> =>
      Promise.resolve(
        c.type === 'storyMap.unrelease'
          ? entryFor(c, { type: 'storyMap.release', cardIds: ['s1', 's2'] })
          : c.type === 'storyMap.release'
            ? released(c)
            : entryFor(c, null),
      );

    test('Release pushes one undo step; ⌘Z and ⇧⌘Z send unrelease and release', async () => {
      const board = storyMapFixture({ s1: ['a', 0], s2: ['a', 1] });
      const t = mapSetup(board, { answer });
      const send = (_target: unknown, command: unknown, opts: unknown) =>
        t.handlers().send(command as Command, opts as { undo?: boolean });
      act(() => t.writes.current.run({ type: 'storyMap.release' }));
      await waitFor(() => expect(t.undo.canUndo).toBe(true));
      // One step, on the story map.
      expect(t.undo.peek('undo')).toEqual({ kind: 'board', boardId: 'map' });
      await t.undo.undo(send);
      expect(t.apply.mock.calls.at(-1)?.[0]).toEqual({ type: 'storyMap.unrelease', releaseSeq: 7 });
      expect((t.apply.mock.calls.at(-1) as unknown[])[2]).toEqual({ undo: true });
      expect(t.undo.canUndo).toBe(false);
      await t.undo.redo(send);
      expect(t.apply.mock.calls.at(-1)?.[0]).toEqual({ type: 'storyMap.release', cardIds: ['s1', 's2'] });
      expect(t.undo.canUndo).toBe(true);
    });

    test('a refused undo shows the server message on the story map notice line', async () => {
      const board = storyMapFixture({ s1: ['a', 0] });
      let refuse = false;
      const refused: string[] = [];
      const t = mapSetup(board, {
        answer: (c) => (refuse ? Promise.reject(new ApiError(409, 'a released card changed on Delivery')) : answer(c)),
        onUndoError: (m) => refused.push(m),
      });
      act(() => t.writes.current.run({ type: 'storyMap.release' }));
      await waitFor(() => expect(t.undo.canUndo).toBe(true));
      refuse = true;
      await t.undo.undo((_target, command, opts) => t.handlers().send(command as Command, opts));
      expect(refused).toEqual(["Can't undo: a released card changed on Delivery"]);
    });
  });
});

describe('letting go of a relation end (useEndDrop)', () => {
  const board = (() => {
    const b = makeBoard();
    b.cards = ['a', 'b', 'c'].map((id) => cardFixture({ id }));
    b.relations = [{ id: 'r1', typeId: 'blocks', from: 'a', to: 'b' }];
    return b;
  })();
  /** Cards drawn at the drop point, topmost first, as `elementsFromPoint` gives them, over the canvas pane. */
  const cardsAtPoint = (ids: string[]) => {
    document.body.replaceChildren();
    const els = ids.map((id) => {
      const el = document.createElement('div');
      el.className = 'react-flow__node react-flow__node-card';
      el.setAttribute('data-id', `${board.id}/${id}`);
      document.body.append(el);
      return el;
    });
    const pane = document.createElement('div');
    pane.className = 'react-flow';
    document.body.append(pane);
    Object.assign(document, {
      elementsFromPoint: () => [...els, pane],
      elementFromPoint: () => els[0] ?? pane,
    });
  };
  const snappedTo = (id: string | null) =>
    ({ toNode: id ? { id: `${board.id}/${id}` } : null }) as unknown as Parameters<RelationEndDrop>[3];
  const drop = (snap: string | null) => {
    const run = vi.fn();
    const { result } = renderHook(() => useEndDrop(board, run, true));
    result.current?.('r1', 'to', new MouseEvent('mouseup', { clientX: 10, clientY: 10 }), snappedTo(snap));
    return run;
  };
  const movedTo = (card: string) => ({
    type: 'batch',
    commands: [
      { type: 'relation.remove', relationId: 'r1' },
      { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'a', to: card } },
    ],
  });

  test('the card under the pointer wins over the dot of a card beneath it that the drop snapped to', () => {
    cardsAtPoint(['c', 'b']); // c lies over b; b's dot is the nearest one (#38)
    expect(drop('b')).toHaveBeenCalledWith(movedTo('c'));
  });
  test('near a dot, off every card, the snapped card is the target', () => {
    cardsAtPoint([]);
    expect(drop('c')).toHaveBeenCalledWith(movedTo('c'));
  });
  test("on the snapped card's own body, it is the target", () => {
    cardsAtPoint(['c']);
    expect(drop('c')).toHaveBeenCalledWith(movedTo('c'));
  });
});
