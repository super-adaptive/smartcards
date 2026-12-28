// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { NodeProps } from '@xyflow/react';
import { type ReactNode, useContext, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CanvasDoc } from '../../shared/canvas';
import { EMPTY_FILTER } from '../../shared/defaults';
import type { CanvasLink } from '../../shared/links';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import { testMe, WithSession } from '../testSession';
import { CanvasView } from './CanvasView';
import { type CardFlowNode, CardNode } from './CardNode';
import { setFlowTestState } from './flowStoreTesting';
import { nodeId } from './nodeIds';

/** Every `nodes` list the canvas hands React Flow, in order. React Flow itself is left out: jsdom can't measure. */
type SeenNode = {
  id: string;
  type?: string;
  className?: string;
  selected?: boolean;
  handles?: unknown;
  draggable?: boolean;
  data?: {
    clone?: {
      gone: string | null;
      ownerTitle: string;
      laneTitle: string | null;
      released?: boolean;
      movedTo?: string | null;
      lookups?: { statuses: { id: string; color: string }[] };
    };
    clonedOn?: { boardId: string; cloneId: string }[];
  };
};
const seen = vi.hoisted(() => ({
  nodes: [] as SeenNode[][],
  edges: [] as { id: string; data?: { dimmed?: boolean } }[][],
  /** The canvas's scopes, read from the registry the mocked React Flow sits under. */
  registry: null as null | {
    get(id: string):
      | {
          decor: { dangling?: ReadonlyMap<string, string> };
          handlers: unknown;
          openCardId: string | null;
          openCardBoardId: string | null;
        }
      | undefined;
  },
  /** The card node React Flow's store holds as selected. */
  select: null as string | null,
  /** Draw the card nodes for real (the clone tests count what they render). */
  drawCards: false,
  /** The pane's size in px (jsdom has none, so no board would be in view and none subscribed). */
  pane: null as null | { w: number; h: number },
  /** How often each board's cards read their board's scope: a card that renders reads it. */
  scopeReads: {} as Record<string, number>,
}));
vi.mock('./scopes', async (original) => {
  const actual = await original<typeof import('./scopes')>();
  return {
    ...actual,
    useBoardScope: ((boardId: string, select: never) => {
      seen.scopeReads[boardId] = (seen.scopeReads[boardId] ?? 0) + 1;
      return actual.useBoardScope(boardId, select);
    }) as typeof actual.useBoardScope,
  };
});
vi.mock('@xyflow/react', async (original) => {
  const actual = await original<typeof import('@xyflow/react')>();
  const { ScopeRegistryContext } = await import('./scopes');
  return {
    ...actual,
    ReactFlow: ({ nodes, edges, children }: { nodes: SeenNode[]; edges: { id: string }[]; children?: ReactNode }) => {
      seen.nodes.push(nodes);
      seen.edges.push(edges);
      seen.registry = useContext(ScopeRegistryContext);
      // The real React Flow keeps the nodes, and which are selected, in its store: stand in for that.
      const store = actual.useReactFlowStoreApi();
      useLayoutEffect(() => {
        if (seen.pane) setFlowTestState(store, { width: seen.pane.w, height: seen.pane.h });
      }, [store]);
      useLayoutEffect(() => {
        setFlowTestState(store, { nodes: nodes.map((n) => ({ ...n, selected: n.id === seen.select })) as never });
      }, [store, nodes]);
      return (
        <>
          {seen.drawCards &&
            nodes
              .filter((n) => n.type === 'card')
              .map((n) => <CardNode key={n.id} {...(n as unknown as NodeProps<CardFlowNode>)} />)}
          {children}
        </>
      );
    },
    Handle: () => null,
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});

class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = '';
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  sent: string[] = [];
  send(m: string) {
    this.sent.push(m);
  }
  close() {}
  message(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

const doc: CanvasDoc = {
  id: 'cv',
  name: 'Canvas',
  description: '',
  placements: {},
  areas: [],
  admins: [],
  views: [],
  links: [],
  version: 3,
  createdBy: null,
  deleted: null,
};
const board = {
  ...makeBoard(),
  canvasId: 'cv',
  cards: [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2', laneId: 'lane-b' }), cardFixture({ id: 'c3', x: 300 })],
};
const board2 = {
  ...makeBoard(),
  id: 'b2',
  title: 'Second board',
  canvasId: 'cv',
  cards: [cardFixture({ id: 'd1' }), cardFixture({ id: 'd2' })],
};
/** The boards the stubbed server lists; a test may add a second one. */
let served = [board];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  FakeSocket.all = [];
  seen.nodes = [];
  seen.edges = [];
  seen.select = null;
  seen.drawCards = false;
  seen.pane = null;
  seen.scopeReads = {};
  served = [board];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/me?canvas=cv') {
        // An organisation admin with the override on: admin of the canvas and of every board served.
        const roles = Object.fromEntries(served.map((b) => [b.id, 'admin']));
        return json({ ...testMe(), canvas: { role: 'admin' }, roles });
      }
      if (url === '/api/canvases/cv') return json(doc);
      if (url === '/api/canvases') return json([{ id: 'cv', name: 'Canvas' }]);
      if (url === '/api/boards?canvas=cv')
        return json(served.map((b) => ({ id: b.id, title: b.title, canvasId: 'cv' })));
      const one = served.find((b) => url === `/api/boards/${b.id}`);
      if (one) return json(one);
      if (served.some((b) => url.startsWith(`/api/boards/${b.id}/changes`))) return json([]);
      if (url.startsWith('/api/card-types')) return json([]);
      return json({ error: 'not found' }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const cardNodes = (list: { id: string; type?: string }[] | undefined) => (list ?? []).filter((n) => n.type === 'card');

test("a view-only canvas change keeps the card nodes' identity (PR6-RF5)", async () => {
  render(
    <WithSession>
      <CanvasView canvasId="cv" />
    </WithSession>,
  );
  await waitFor(() => expect(cardNodes(seen.nodes.at(-1)).length).toBe(3));
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.all[0] as FakeSocket;
  await act(async () => socket.onopen?.());
  // The picker open, so the view's arrival can be seen.
  await userEvent.keyboard('v');
  await screen.findByTestId('view-picker');
  const before = cardNodes(seen.nodes.at(-1));
  const renders = seen.nodes.length;

  await act(async () =>
    socket.message({
      t: 'canvas.change',
      change: {
        seq: doc.version + 1,
        at: '2026-11-07T10:00:00.000Z',
        actor: asPerson,
        command: {
          type: 'view.add',
          view: {
            id: 'v-1',
            name: 'Payments',
            target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
            scope: { kind: 'canvas' },
          },
        },
        inverse: { type: 'view.remove', viewId: 'v-1', scope: { kind: 'canvas' } },
      },
    }),
  );
  await screen.findByTestId('view-row-v-1');
  // The canvas did render again with the new doc, and handed React Flow the very same card nodes.
  expect(seen.nodes.length).toBeGreaterThan(renders);
  const after = cardNodes(seen.nodes.at(-1));
  expect(after.length).toBe(before.length);
  for (const [i, n] of after.entries()) expect(n).toBe(before[i]);
});

const linkTo = (id: string, to: { boardId: string; cardId: string }): CanvasLink => ({
  id,
  typeId: 'blocks',
  from: { boardId: board.id, cardId: 'c1' },
  to,
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  decidedBy: null,
});

/** One `canvas.change` from the socket, as the server would send it. */
const linkChange = (socket: FakeSocket, seq: number, command: unknown, inverse: unknown) =>
  socket.message({
    t: 'canvas.change',
    change: { seq, at: '2026-11-08T10:00:00.000Z', actor: asPerson, command, inverse },
  });

describe('links', () => {
  async function open() {
    served = [board, board2];
    render(
      <WithSession>
        <CanvasView canvasId="cv" />
      </WithSession>,
    );
    await waitFor(() => expect(cardNodes(seen.nodes.at(-1)).length).toBe(5));
    await waitFor(() => expect(FakeSocket.all.length).toBe(1));
    const socket = FakeSocket.all[0] as FakeSocket;
    await act(async () => socket.onopen?.());
    return socket;
  }

  // Characterisation (plan call 6): links never touch the card nodes, so this passes before any drawing code.
  test("a link-only canvas change keeps the card nodes' identity (PR8-RF4)", async () => {
    const socket = await open();
    const before = cardNodes(seen.nodes.at(-1));
    const link = linkTo('l1', { boardId: 'b2', cardId: 'd1' });
    let seq = doc.version;
    const send = async (command: unknown, inverse: unknown) => {
      const renders = seen.nodes.length;
      await act(async () => linkChange(socket, ++seq, command, inverse));
      await waitFor(() => expect(seen.nodes.length).toBeGreaterThan(renders));
    };
    await send({ type: 'link.add', link, via: 'from' }, { type: 'link.remove', linkId: 'l1', boardId: board.id });
    expect(seen.edges.at(-1)?.map((e) => e.id)).toContain('link:l1');
    await send({ type: 'link.remove', linkId: 'l1', boardId: board.id }, { type: 'link.add', link, via: 'from' });
    expect(seen.edges.at(-1)?.map((e) => e.id)).not.toContain('link:l1');
    const after = cardNodes(seen.nodes.at(-1));
    expect(after.length).toBe(before.length);
    for (const [i, n] of after.entries()) expect(n).toBe(before[i]);
  });

  test('a dangling link marks only its live card', async () => {
    const socket = await open();
    const before = cardNodes(seen.nodes.at(-1));
    const renders = seen.nodes.length;
    // The other end is a card that does not exist: only c1, the live end, is marked.
    const link = linkTo('l2', { boardId: 'b2', cardId: 'deleted' });
    await act(async () =>
      linkChange(
        socket,
        doc.version + 1,
        { type: 'link.add', link, via: 'from' },
        { type: 'link.remove', linkId: 'l2', boardId: board.id },
      ),
    );
    await waitFor(() => expect(seen.nodes.length).toBeGreaterThan(renders));
    const after = cardNodes(seen.nodes.at(-1));
    expect(seen.edges.at(-1)?.map((e) => e.id) ?? []).not.toContain('link:l2');
    // The mark reaches the board's scope: the live card c1, for the card that is gone; nothing for the others.
    expect(seen.registry?.get(board.id)?.decor.dangling).toEqual(new Map([['c1', 'card']]));
    expect(seen.registry?.get('b2')?.decor.dangling).toBeUndefined();
    // No card node object is new: the mark reaches the card through the board's scope, not its node data.
    for (const [i, n] of after.entries()) expect(n).toBe(before[i]);
  });

  test('a selected card dims what is outside its chain on the board an active link reaches', async () => {
    seen.select = nodeId(board.id, 'c1');
    const socket = await open();
    const link = linkTo('l4', { boardId: 'b2', cardId: 'd1' });
    await act(async () =>
      linkChange(
        socket,
        doc.version + 1,
        { type: 'link.add', link, via: 'from' },
        { type: 'link.remove', linkId: 'l4', boardId: board.id },
      ),
    );
    const cls = (id: string) => seen.nodes.at(-1)?.find((n) => n.id === nodeId('b2', id))?.className;
    await waitFor(() => expect(cls('d2')).toBe('dimmed'));
    // d1 is in the chain, so it is not dimmed; the link holds it up, so it is tinted as impacted.
    expect(cls('d1')).toBe('chain-impacted');
    // And the link between the two chain cards is not dimmed.
    expect(seen.edges.at(-1)?.find((e) => e.id === 'link:l4')?.data?.dimmed).toBe(false);
  });

  // F32: a board's saved filter applies while it is focused only; the others are drawn unfiltered.
  test.each([
    ['an unfocused board', 'b2', true],
    ['the focused board', 'b1', false],
  ])("a saved filter hiding the link's type on %s", async (_name, boardId, drawn) => {
    localStorage.setItem(
      `sab.filter.${boardId}`,
      JSON.stringify({ filter: { ...EMPTY_FILTER, hiddenRelationTypeIds: ['blocks'] } }),
    );
    const socket = await open();
    const link = linkTo('l3', { boardId: 'b2', cardId: 'd1' });
    await act(async () =>
      linkChange(
        socket,
        doc.version + 1,
        { type: 'link.add', link, via: 'from' },
        { type: 'link.remove', linkId: 'l3', boardId: board.id },
      ),
    );
    await waitFor(() =>
      expect(
        seen.edges
          .at(-1)
          ?.map((e) => e.id)
          .includes('link:l3') ?? false,
      ).toBe(drawn),
    );
  });
});

describe('clones', () => {
  const clone = {
    id: 'k1',
    of: { boardId: 'b2', cardId: 'd1' },
    laneId: 'lane-a',
    zoneId: null,
    x: 600,
    y: 0,
    createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  };
  const host = { ...board, clones: [clone] };
  let version = { b1: 0, b2: 0 };
  /** The owner board's GET waits for this while set. */
  let hold: Promise<void> | null = null;

  beforeEach(() => {
    version = { b1: 0, b2: 0 };
    hold = null;
    const real = fetch as unknown as (i: string | URL | Request) => Promise<Response>;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      if (String(input) === '/api/boards/b2' && hold) await hold;
      return real(input);
    });
  });

  async function open() {
    served = [host, board2];
    seen.drawCards = true;
    seen.pane = { w: 1200, h: 800 };
    render(
      <WithSession>
        <CanvasView canvasId="cv" />
      </WithSession>,
    );
    await waitFor(() => expect(cardNodes(seen.nodes.at(-1)).length).toBe(6));
    await waitFor(() => expect(FakeSocket.all.length).toBe(1));
    const socket = FakeSocket.all[0] as FakeSocket;
    await act(async () => socket.onopen?.());
    for (const b of ['b1', 'b2'])
      await act(async () => socket.message({ t: 'welcome', b, connectionId: `${b}-1`, presence: [] }));
    return socket;
  }

  /** A change as the server sends it to the board's subscribers. */
  const change = async (socket: FakeSocket, b: 'b1' | 'b2', command: unknown) => {
    const renders = seen.nodes.length;
    await act(async () => {
      socket.message({
        t: 'change',
        b,
        change: {
          seq: ++version[b],
          at: '2026-11-08T10:00:00.000Z',
          actor: asPerson,
          checkInId: null,
          command,
          inverse: null,
          cardIds: [],
        },
      });
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });
    await waitFor(() => expect(seen.nodes.length).toBeGreaterThan(renders));
  };
  const node = (id: string) => seen.nodes.at(-1)?.find((n) => n.id === id);
  const nodesOf = () => new Map(cardNodes(seen.nodes.at(-1)).map((n) => [n.id, n]));

  test('the owner of a clone is kept subscribed with the host, in view or not', async () => {
    const socket = await open();
    const subscribed = socket.sent.map((m) => JSON.parse(m)).filter((m) => m.t === 'subscribe');
    expect(subscribed.flatMap((m) => m.boards)).toContain('b2');
  });

  test('a clone node has no handles and is dragged by its host: the host role decides', async () => {
    await open();
    const k1 = node('b1/k1');
    expect(k1?.type).toBe('card');
    expect(k1?.handles).toBeUndefined();
    expect(k1?.draggable).toBe(true);
    expect(node('b1/c1')?.handles).toBeDefined();
  });

  // Review I2: the pop-up is keyed by the clone's id; it must neither close at once nor outlive the clone.
  test('the status pop-up on a clone stays open for the clone id and closes when the clone is removed', async () => {
    const socket = await open();
    const handlers = seen.registry?.get('b1')?.handlers as unknown as {
      onNodeContextMenu(e: unknown, id: string, focused: boolean): void;
    };
    act(() =>
      handlers.onNodeContextMenu({ ctrlKey: true, button: 0, clientX: 4, clientY: 5, preventDefault() {} }, 'k1', true),
    );
    await waitFor(() => expect(screen.getByTestId('status-popup')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('status-popup')).toBeTruthy();
    await change(socket, 'b1', { type: 'clone.remove', cloneId: 'k1' });
    await waitFor(() => expect(screen.queryByTestId('status-popup')).toBeNull());
  });

  // Review R3a: the owner of the clone in the modal stays subscribed (the region reads the scope's open-card board).
  test("a clone's open modal reports the card on the owner's board, which keeps it subscribed", async () => {
    await open();
    const scope = () => seen.registry?.get('b1');
    const handlers = scope()?.handlers as unknown as { onNodeClick(e: unknown, id: string, focused: boolean): void };
    expect(scope()?.openCardBoardId).toBeNull();
    act(() => handlers.onNodeClick({ metaKey: true, button: 0, target: document.body }, 'k1', true));
    await waitFor(() => expect(scope()?.openCardId).toBe('d1'));
    expect(scope()?.openCardBoardId).toBe('b2');
  });

  // PR9-RF5, F5: the feed makes every board entirely new on every change, so identity is by value.
  test("an owner change that touches no cloned card keeps every clone node's identity", async () => {
    const socket = await open();
    const before = nodesOf();
    await change(socket, 'b2', { type: 'card.update', cardId: 'd2', patch: { title: 'Another' } });
    const after = nodesOf();
    expect(after.size).toBe(before.size);
    for (const id of ['b1/c1', 'b1/c2', 'b1/c3', 'b1/k1', 'b2/d1']) expect(after.get(id)).toBe(before.get(id));
    expect(after.get('b2/d2')).not.toBe(before.get('b2/d2'));
    // The cloned card itself changing gives a new node for that clone only.
    await change(socket, 'b2', { type: 'card.update', cardId: 'd1', patch: { title: 'Renamed' } });
    const changed = nodesOf();
    expect(changed.get('b1/k1')).not.toBe(after.get('b1/k1'));
    for (const id of ['b1/c1', 'b1/c2', 'b1/c3']) expect(changed.get(id)).toBe(after.get(id));
  });

  // Task 6 minor 1: a stale label on a clone is a wrong label.
  test('a renamed owner board or lane gives the clone its new labels', async () => {
    const socket = await open();
    expect(node('b1/k1')?.data?.clone).toMatchObject({ ownerTitle: 'Second board', laneTitle: 'Lane A' });
    await change(socket, 'b2', { type: 'config.update', patch: { title: 'Payments' } });
    expect(node('b1/k1')?.data?.clone?.ownerTitle).toBe('Payments');
    await change(socket, 'b2', { type: 'lane.update', laneId: 'lane-a', patch: { title: 'Lane Z' } });
    expect(node('b1/k1')?.data?.clone?.laneTitle).toBe('Lane Z');
  });

  // F15: the owner's "Also on" mark and a clone's lookups travel in node data, not through a canvas-wide context.
  test('a clone.move on the host renders no owner CardNode', async () => {
    const socket = await open();
    const before = nodesOf();
    const reads = { ...seen.scopeReads };
    await change(socket, 'b1', { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: null, x: 700, y: 20 });
    // The clone moved: its node is new, and nothing else is.
    expect(node('b1/k1')).not.toBe(before.get('b1/k1'));
    for (const id of ['b1/c1', 'b1/c2', 'b1/c3', 'b2/d1', 'b2/d2']) expect(node(id)).toBe(before.get(id));
    // The owner's cards did not render again. The moved clone reads the owner's room once, for its presence (M3); an
    // owner card that rendered would read the owner's scope at least six times.
    expect(seen.scopeReads.b2! - reads.b2!).toBe(1);
  });

  test('the owning card learns of its clone through its node data', async () => {
    await open();
    expect(screen.getByTestId('also-on-d1').textContent).toBe('Test board');
    expect(screen.queryByTestId('also-on-d2')).toBeNull();
  });

  // Task 6's note: every LISTED board goes in the map, 'loading' for the ones still coming. Opened at a board (`?board=`),
  // the canvas draws before the other boards have loaded: their clones must not flash a "board gone" placeholder.
  test('a clone of a board that is still loading draws no false placeholder', async () => {
    let release = () => {};
    hold = new Promise<void>((r) => {
      release = r;
    });
    served = [host, board2];
    seen.drawCards = true;
    render(
      <WithSession>
        <CanvasView canvasId="cv" boardId="b1" />
      </WithSession>,
    );
    await waitFor(() => expect(cardNodes(seen.nodes.at(-1)).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.nodes.flat().some((n) => n.data?.clone?.gone === 'board')).toBe(false);
    expect(node('b1/k1')).toBeUndefined();
    release();
    await waitFor(() => expect(node('b1/k1')?.data?.clone?.gone).toBeNull());
  });

  // The owner's node must follow clones made and removed on other boards (a stale "Also on" is a wrong answer).
  test("an owner card's clonedOn follows a clone made, then removed, on a host", async () => {
    const socket = await open();
    const second = { ...clone, id: 'k2', of: { boardId: 'b2', cardId: 'd2' }, x: 300 };
    expect(node('b2/d2')?.data?.clonedOn).toBeUndefined();
    await change(socket, 'b1', { type: 'clone.add', clone: second });
    expect(node('b2/d2')?.data?.clonedOn).toEqual([{ boardId: 'b1', cloneId: 'k2' }]);
    await change(socket, 'b1', { type: 'clone.remove', cloneId: 'k2' });
    expect(node('b2/d2')?.data?.clonedOn).toBeUndefined();
  });

  test('a status recoloured on the owner board gives the clone the new look', async () => {
    const socket = await open();
    const statuses = board2.statuses.map((st) => ({ ...st, color: '#123456' }));
    await change(socket, 'b2', { type: 'config.update', patch: { statuses } });
    const colors = node('b1/k1')?.data?.clone?.lookups?.statuses.map((st) => st.color);
    expect(colors?.length).toBeGreaterThan(0);
    expect(new Set(colors)).toEqual(new Set(['#123456']));
  });

  // PR10 M3: the released flag belongs to story maps; PR 9's clone keeps its generic mark.
  test("a main board's clone node is not a released one", async () => {
    await open();
    expect(node('b1/k1')?.data?.clone).toBeDefined();
    expect(node('b1/k1')?.data?.clone?.released ?? false).toBe(false);
  });

  test('a clone of a card that was deleted becomes a placeholder', async () => {
    const socket = await open();
    await change(socket, 'b2', { type: 'card.delete', cardId: 'd1' });
    expect(node('b1/k1')?.data?.clone?.gone).toBe('card');
    expect(node('b1/c1')).toBeDefined();
  });
});

describe('story map', () => {
  const stamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };
  // Delivery is b1: c1 sits in lane-a, the lane column "must" feeds.
  const map = {
    ...makeBoard(),
    id: 'map',
    title: 'Story map',
    canvasId: 'cv',
    type: 'story-map',
    storyMap: { mainBoardId: 'b1', columns: { must: 'lane-a' }, slice: 1 },
    lanes: [{ id: 'story', title: 'Story map', height: 900, valueCards: [] }],
    cards: [cardFixture({ id: 's1', laneId: 'story', zoneId: 'must', x: 20, y: 20 })],
    clones: [
      {
        id: 'k1',
        of: { boardId: 'b1', cardId: 'c1' },
        laneId: 'story',
        zoneId: 'must',
        x: 20,
        y: 190,
        createdBy: stamp,
      },
    ],
  };
  const version = { b1: 0, map: 0 };

  async function open() {
    served = [board, map as never];
    version.b1 = 0;
    version.map = 0;
    seen.drawCards = true;
    seen.pane = { w: 1200, h: 800 };
    render(
      <WithSession>
        <CanvasView canvasId="cv" />
      </WithSession>,
    );
    await waitFor(() => expect(cardNodes(seen.nodes.at(-1)).length).toBe(5));
    await waitFor(() => expect(FakeSocket.all.length).toBe(1));
    const socket = FakeSocket.all[0] as FakeSocket;
    await act(async () => socket.onopen?.());
    for (const b of ['b1', 'map'])
      await act(async () => socket.message({ t: 'welcome', b, connectionId: `${b}-1`, presence: [] }));
    return socket;
  }
  const change = async (socket: FakeSocket, b: 'b1' | 'map', command: unknown, draws = true) => {
    const renders = seen.nodes.length;
    await act(async () => {
      socket.message({
        t: 'change',
        b,
        change: {
          seq: ++version[b],
          at: '2026-11-09T10:00:00.000Z',
          actor: asPerson,
          checkInId: null,
          command,
          inverse: null,
          cardIds: [],
        },
      });
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });
    // A change that alters no node may not hand React Flow a new list at all.
    if (draws) await waitFor(() => expect(seen.nodes.length).toBeGreaterThan(renders));
  };
  const node = (id: string) => seen.nodes.at(-1)?.find((n) => n.id === id);
  const nodesOf = () => new Map(cardNodes(seen.nodes.at(-1)).map((n) => [n.id, n]));

  test('a released slot is a released clone with no note while its main card is in the column lane', async () => {
    await open();
    expect(node('map/k1')?.data?.clone).toMatchObject({ released: true, movedTo: null, ownerTitle: 'Test board' });
    // The main board's own clone nodes are not released ones.
    expect(node('b1/c1')?.data?.clone).toBeUndefined();
  });

  // PR10 value identity (F5, F15): the note is by value, so an unrelated main change renders no story map card.
  test("a main board change that touches no released card keeps every story map node's identity", async () => {
    const socket = await open();
    const before = nodesOf();
    const reads = { ...seen.scopeReads };
    await change(socket, 'b1', { type: 'card.update', cardId: 'c2', patch: { title: 'Another' } });
    const after = nodesOf();
    for (const id of ['map/s1', 'map/k1', 'b1/c1', 'b1/c3']) expect(after.get(id)).toBe(before.get(id));
    expect(after.get('b1/c2')).not.toBe(before.get('b1/c2'));
    // Only the changed main card rendered: no story map card read its scope.
    expect(seen.scopeReads.map! - (reads.map ?? 0)).toBe(0);
  });

  test('moving the main card out of the column lane notes it, once, and moving it back clears the note', async () => {
    const socket = await open();
    const move = (laneId: string) => ({ type: 'card.move', cardId: 'c1', laneId, zoneId: null, x: 0, y: 0 });
    await change(socket, 'b1', move('lane-b'));
    expect(node('map/k1')?.data?.clone?.movedTo).toBe('Lane B');
    const noted = node('map/k1');
    // The same lane titles again (another card changing) keeps the very node.
    await change(socket, 'b1', { type: 'card.update', cardId: 'c3', patch: { title: 'Third' } });
    expect(node('map/k1')).toBe(noted);
    // The lane is renamed: the note follows.
    await change(socket, 'b1', { type: 'lane.update', laneId: 'lane-b', patch: { title: 'Reports' } });
    expect(node('map/k1')?.data?.clone?.movedTo).toBe('Reports');
    await change(socket, 'b1', move('lane-a'));
    expect(node('map/k1')?.data?.clone?.movedTo).toBeNull();
  });

  test('a deleted main card turns the released slot into the placeholder without a note', async () => {
    const socket = await open();
    await change(socket, 'b1', { type: 'card.delete', cardId: 'c1' });
    expect(node('map/k1')?.data?.clone).toMatchObject({ gone: 'card', movedTo: null });
  });

  // PR10-RF6: moving the slice line changes the story map's board and nothing a card shows.
  test('moving the slice line renders no card node', async () => {
    const socket = await open();
    const before = nodesOf();
    const reads = { ...seen.scopeReads };
    await change(socket, 'map', { type: 'storyMap.setSlice', slice: 3 }, false);
    expect(node('map/s1')).toBeDefined();
    const after = nodesOf();
    for (const id of ['map/s1', 'map/k1']) expect(after.get(id)).toBe(before.get(id));
    expect(seen.scopeReads.map! - (reads.map ?? 0)).toBe(0);
  });
});
