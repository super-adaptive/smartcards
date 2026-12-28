// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getViewportForBounds, type NodeProps } from '@xyflow/react';
import { memo, type ReactNode, useLayoutEffect, useMemo } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CanvasDoc } from '../../shared/canvas';
import type { CanvasLink } from '../../shared/links';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { BOARD_TILE_LEVEL } from '../../shared/views';
import { LINGER_MS } from '../live/subscriptions';
import { type BoardTileFlowNode, BoardTileNode } from '../rollup/BoardTileNode';
import { enterZoom, exitZoom, ROLLUP_EXIT_ZOOM, ROLLUP_FADE_MS } from '../rollup/levels';
import { ZOOM_STEP } from '../rollup/panel';
import type { Pin } from '../rollup/pin';
import { type RollUpFlowNode, RollUpNode } from '../rollup/RollUpNode';
import { testMe, WithSession } from '../testSession';
import { CanvasView } from './CanvasView';
import { type FlowTestState, setFlowTestState } from './flowStoreTesting';
import { PADDING } from './ZoomControls';

/** What the canvas handed React Flow, and the handles a test needs into it. React Flow itself is left out: jsdom can't measure. */
type SeenNode = {
  id: string;
  type?: string;
  parentId?: string;
  hidden?: boolean;
  className?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  draggable?: boolean;
  selectable?: boolean;
  connectable?: boolean;
  focusable?: boolean;
  zIndex?: number;
  data?: {
    tile?: {
      rollUp: unknown;
      look: string;
      fading: string | null;
      rect: { x: number; y: number; w: number; h: number };
    };
  };
};
const seen = vi.hoisted(() => ({
  nodes: [] as SeenNode[][],
  edges: [] as { id: string }[][],
  far: [] as { boards: { board: { id: string } }[]; keep?: ReadonlySet<string> }[],
  /** The React Flow store, to move the zoom the way a wheel would. */
  store: null as null | { setState(s: object): void },
  pane: { w: 1000, h: 800 },
  drawTiles: false,
  /** Draw the board tiles too (their goals jump to a lane). */
  drawBoardTiles: false,
  tileRenders: {} as Record<string, number>,
  /** The camera moves the canvas asked React Flow for: `setViewport` (applied to the store) and `fitBounds` (not). */
  viewports: [] as { x: number; y: number; zoom: number }[],
  fits: [] as { x: number; y: number; width: number; height: number }[],
  figures: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));
vi.mock('../../shared/rollup', async (original) => {
  const actual = await original<typeof import('../../shared/rollup')>();
  seen.figures = vi.fn(actual.boardTileFigures);
  return { ...actual, boardTileFigures: seen.figures };
});
vi.mock('./FarLayer', async (original) => {
  const actual = await original<typeof import('./FarLayer')>();
  return {
    ...actual,
    FarLayer: (props: (typeof seen.far)[number]) => {
      seen.far.push(props);
      return null;
    },
  };
});
/**
 * React Flow renders a node again only when its object is a new one. This stands in for that: a render counter that
 * moves only when the node it is given is not the same object as last time.
 */
const Probe = memo(function Probe({ node }: { node: SeenNode }) {
  seen.tileRenders[node.id] = (seen.tileRenders[node.id] ?? 0) + 1;
  return <RollUpNode {...(node as unknown as NodeProps<RollUpFlowNode>)} />;
});
vi.mock('@xyflow/react', async (original) => {
  const actual = await original<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: ({ nodes, edges, children }: { nodes: SeenNode[]; edges: { id: string }[]; children?: ReactNode }) => {
      seen.nodes.push(nodes);
      seen.edges.push(edges);
      const api = actual.useReactFlowStoreApi();
      const store = useMemo(() => ({ setState: (st: FlowTestState) => setFlowTestState(api, st) }), [api]);
      seen.store = store;
      useLayoutEffect(() => {
        store.setState({ width: seen.pane.w, height: seen.pane.h });
      }, [store]);
      useLayoutEffect(() => {
        store.setState({ nodes: nodes as never });
      }, [store, nodes]);
      return (
        <>
          {seen.drawTiles && nodes.filter((n) => n.type === 'rollup').map((n) => <Probe key={n.id} node={n} />)}
          {seen.drawBoardTiles &&
            nodes
              .filter((n) => n.type === 'boardTile')
              .map((n) => <BoardTileNode key={n.id} {...(n as unknown as NodeProps<BoardTileFlowNode>)} />)}
          {children}
        </>
      );
    },
    useReactFlow: () => {
      const rf = actual.useReactFlow();
      return useMemo(
        () => ({
          ...rf,
          setViewport: async (vp: { x: number; y: number; zoom: number }) => {
            seen.viewports.push(vp);
            seen.store?.setState({ transform: [vp.x, vp.y, vp.zoom] });
            return true;
          },
          fitBounds: async (bounds: { x: number; y: number; width: number; height: number }) => {
            seen.fits.push(bounds);
            return true;
          },
        }),
        [rf],
      );
    },
    // jsdom has no viewport element to portal into: the layer is drawn in place.
    ViewportPortal: ({ children }: { children?: ReactNode }) => <>{children}</>,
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
  sent: string[] = [];
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(m: string) {
    this.sent.push(m);
  }
  close() {}
  message(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  /** The ids asked for in every `subscribe` message so far. */
  get subscribed(): string[] {
    return this.idsOf('subscribe');
  }
  /** The ids given up in every `unsubscribe` message so far. */
  get unsubscribed(): string[] {
    return this.idsOf('unsubscribe');
  }
  private idsOf(t: string): string[] {
    return this.sent.flatMap((m) => {
      const j = JSON.parse(m) as { t: string; boards?: string[] };
      return j.t === t ? (j.boards ?? []) : [];
    });
  }
}

/** Two areas, Product (four boards) and Platform (one); `d1` sits in no area and keeps its board tile at the area level. */
const area = (id: string, x: number, y: number, width: number, height: number) => ({
  id,
  title: id === 'product' ? 'Product' : 'Platform',
  x,
  y,
  width,
  height,
});
const AREAS = [area('product', -100, -100, 4200, 1800), area('platform', 4300, -100, 2000, 900)];
/** Frames are about 1,756 px wide and 630 px tall: a 2x2 block for Product, Platform to its right, `d1` below. */
const PLACED = {
  s1: { x: 0, y: 0, areaId: 'product' },
  s2: { x: 2000, y: 0, areaId: 'product' },
  a1: { x: 0, y: 800, areaId: 'product' },
  a2: { x: 2000, y: 800, areaId: 'product' },
  i1: { x: 4400, y: 0, areaId: 'platform' },
  d1: { x: 0, y: 1800, areaId: null },
};
/** The same places with no board in an area. */
const looseOf = (p: Record<string, { x: number; y: number; areaId: string | null }>) =>
  Object.fromEntries(Object.entries(p).map(([id, at]) => [id, { ...at, areaId: null }]));
const asDoc = (over: Partial<CanvasDoc> = {}): CanvasDoc => ({
  id: 'cv',
  name: 'Canvas',
  description: '',
  placements: PLACED,
  areas: AREAS,
  admins: [],
  views: [],
  links: [],
  version: 3,
  createdBy: null,
  deleted: null,
  ...over,
});
const board = (id: string): Board => ({
  ...makeBoard(),
  id,
  title: `Board ${id}`,
  canvasId: 'cv',
  cards: [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2', x: 300 })],
  relations: [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }],
});
/** Five boards in two areas, and `d1` in neither. */
const BOARDS = [board('s1'), board('s2'), board('a1'), board('a2'), board('i1'), board('d1')];
/** Every board far from the others: a small pane's region holds one at a time. */
const farApart = {
  s1: { x: 0, y: 0, areaId: 'product' },
  s2: { x: 400_000, y: 0, areaId: 'product' },
  a1: { x: 800_000, y: 0, areaId: 'product' },
  a2: { x: 1_200_000, y: 0, areaId: 'product' },
  i1: { x: 1_600_000, y: 0, areaId: 'platform' },
  d1: { x: 2_000_000, y: 0, areaId: null },
};
let doc = asDoc();
let served: Board[] = BOARDS;
/** Boards the canvas lists but whose documents never arrive: no frame for them. */
const unloadable = new Set<string>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  FakeSocket.all = [];
  Object.assign(seen, {
    nodes: [],
    edges: [],
    far: [],
    tileRenders: {},
    viewports: [],
    fits: [],
    drawTiles: false,
    drawBoardTiles: false,
    pane: { w: 1000, h: 800 },
  });
  unloadable.clear();
  myViewsServed = [];
  doc = asDoc();
  served = BOARDS;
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
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/canvases/cv/my-views') {
        if (init?.method === 'POST') {
          const made = {
            id: `mv${myViewsServed.length + 1}`,
            ownerId: 'p-dylan',
            canvasId: 'cv',
            updatedAt: 'T',
            ...JSON.parse(String(init.body)),
          };
          myViewsServed.push(made);
          return json(made, 201);
        }
        return json(myViewsServed);
      }
      if (url === '/api/me?canvas=cv') {
        // An organisation admin with the override on: admin of the canvas and of every board served.
        const roles = Object.fromEntries(served.map((b) => [b.id, 'admin']));
        return json({ ...testMe(), canvas: { role: 'admin' }, roles });
      }
      if (url === '/api/canvases/cv') return json(doc);
      if (url === '/api/canvases') return json([{ id: 'cv', name: 'Canvas' }]);
      if (url === '/api/boards?canvas=cv')
        return json(served.map((b) => ({ id: b.id, title: b.title, canvasId: 'cv' })));
      const one = served.find((b) => url === `/api/boards/${b.id}` && !unloadable.has(b.id));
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The signed-in user's personal views on canvas `cv`, as the server keeps them. */
let myViewsServed: Record<string, unknown>[] = [];

const last = () => seen.nodes.at(-1) ?? [];
const byType = (type: string) => last().filter((n) => n.type === type);
const node = (id: string) => last().find((n) => n.id === id);
const chip = () => screen.getByTestId('rollup-level');
/** Where a node is on the canvas: frames are children of their area, so their own position is relative to it. */
const abs = (n: SeenNode) => {
  const parent = n.parentId ? node(n.parentId) : undefined;
  return { x: n.position.x + (parent?.position.x ?? 0), y: n.position.y + (parent?.position.y ?? 0) };
};
const zoomTo = (z: number) => act(() => seen.store?.setState({ transform: [0, 0, z] }));
const fade = () => act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));

async function open(startPin?: Pin, loadable = served.length) {
  render(
    <WithSession>
      <CanvasView canvasId="cv" startPin={startPin} />
    </WithSession>,
  );
  await waitFor(() => expect(byType('card').length).toBe(loadable * 2));
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.all[0] as FakeSocket;
  await act(async () => socket.onopen?.());
  return socket;
}
const change = (socket: FakeSocket, seq: number, command: unknown, inverse: unknown) =>
  socket.message({
    t: 'canvas.change',
    change: { seq, at: '2026-11-10T10:00:00.000Z', actor: asPerson, command, inverse },
  });

describe('a canvas without areas has board tiles and never the area level (B3)', () => {
  test('no areas: past 18 px the chip still reads Board tiles, no area tile is drawn, and every frame is replaced', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    doc = asDoc({ areas: [], placements: looseOf(PLACED) });
    await open();
    await zoomTo(0.25);
    await zoomTo(0.12);
    expect(chip().dataset.depth).toBe('1');
    await zoomTo(0.07);
    expect(chip().textContent).toContain('Board tiles');
    expect(chip().dataset.depth).toBe('1');
    fade();
    expect(byType('rollup')).toEqual([]);
    for (const b of BOARDS) expect(node(`frame:${b.id}`)?.hidden).toBe(true);
  });

  test('a subscription change renders the canvas not at all (final review I2)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    doc = asDoc({ areas: [], placements: looseOf(farApart) });
    seen.pane = { w: 400, h: 300 };
    const socket = await open();
    await waitFor(() => expect(socket.subscribed).toContain('s1'));
    await zoomTo(0.8);
    // The region moves onto s2 (a pane size change runs the region again): one render for the size, none for the
    // subscription it adds.
    await act(async () => seen.store?.setState({ transform: [-400_000 * 0.8, 0, 0.8] }));
    const beforeResize = seen.nodes.length;
    await act(async () => seen.store?.setState({ width: 401, height: 300 }));
    await waitFor(() => expect(socket.subscribed).toContain('s2'));
    expect(seen.nodes.length).toBe(beforeResize + 1);
    // s1's linger runs out: it is unsubscribed, and nothing renders.
    const renders = seen.nodes.length;
    await act(async () => void vi.advanceTimersByTime(LINGER_MS + 100));
    expect(socket.unsubscribed).toContain('s1');
    expect(seen.nodes.length).toBe(renders);
  });

  test('areas that hold no board: the same', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    doc = asDoc({ placements: looseOf(PLACED) });
    await open();
    await zoomTo(0.25);
    await zoomTo(0.07);
    expect(chip().dataset.depth).toBe('1');
    fade();
    expect(byType('rollup')).toEqual([]);
    expect(node('frame:s1')?.hidden).toBe(true);
  });

  test('an Areas pin on a canvas without areas shows board tiles, and the chip reads Pinned: Board tiles', async () => {
    doc = asDoc({ areas: [], placements: looseOf(PLACED) });
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    expect(byType('rollup')).toEqual([]);
    expect(chip().textContent).toContain('Pinned: Board tiles');
    expect(chip().dataset.depth).toBe('1');
  });

  test('a pinned board-tile level shows board tiles at Mid, and the chip says so', async () => {
    await open(BOARD_TILE_LEVEL);
    await zoomTo(0.5);
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    for (const b of BOARDS) expect(node(`frame:${b.id}`)?.hidden).toBe(true);
    expect(byType('rollup')).toEqual([]);
    expect(chip().textContent).toContain('Pinned: Board tiles');
    expect(chip().dataset.depth).toBe('1');
  });
});

describe('a level draws the tiles and hides the boards they replace', () => {
  test('a level hides the replaced frames and card nodes and draws their tile (AC 1, F6)', async () => {
    const socket = await open();
    await zoomTo(0.25);
    vi.useFakeTimers();
    await zoomTo(0.07);
    expect(byType('rollup').map((n) => n.id)).toEqual(['rollup:product', 'rollup:platform']);
    // Fading in: the boards are still shown under it.
    expect(node('frame:s1')?.hidden).toBeFalsy();
    fade();
    const replaced = ['s1', 's2', 'a1', 'a2', 'i1'];
    for (const id of replaced) {
      expect(node(`frame:${id}`)?.hidden).toBe(true);
      const cards = last().filter((n) => n.id.startsWith(`${id}/`));
      expect(cards).toHaveLength(2);
      expect(cards.every((n) => n.hidden)).toBe(true);
    }
    // The board outside every area keeps its board tile (B4): it is replaced too, and the Far layer draws no board.
    expect(node('frame:d1')?.hidden).toBe(true);
    expect(seen.far.at(-1)?.boards.map((b) => b.board.id)).toEqual([]);
    expect([...(seen.far.at(-1)?.keep ?? [])].sort()).toEqual(BOARDS.map((b) => b.id).sort());

    // The same objects across a canvas change that touches no board, and across leaving and re-entering the level.
    const frame = node('frame:s1');
    const card = node('s1/c1');
    await act(async () =>
      change(
        socket,
        doc.version + 1,
        {
          type: 'view.add',
          view: { id: 'v1', name: 'V', target: { kind: 'viewport', x: 0, y: 0, zoom: 1 }, scope: { kind: 'canvas' } },
        },
        { type: 'view.remove', viewId: 'v1', scope: { kind: 'canvas' } },
      ),
    );
    expect(node('frame:s1')).toBe(frame);
    expect(node('s1/c1')).toBe(card);
    await zoomTo(0.25);
    expect(node('frame:s1')?.hidden).toBeFalsy();
    await zoomTo(0.07);
    fade();
    expect(node('frame:s1')).toBe(frame);
    expect(node('s1/c1')).toBe(card);
  });

  test('a pinned level at Close hides the replaced boards’ card nodes, relation edges and link lines (F6)', async () => {
    const link: CanvasLink = {
      id: 'l1',
      typeId: 'blocks',
      from: { boardId: 's1', cardId: 'c1' },
      to: { boardId: 'd1', cardId: 'c1' },
      state: 'active',
      askedFrom: 'from',
      approval: null,
      createdBy: { by: asPerson, at: '2026-11-10T10:00:00.000Z' },
      decidedBy: null,
    };
    doc = asDoc({ links: [link] });
    await open({ kind: 'rollUp', depth: 1 });
    const edgeIds = () => (seen.edges.at(-1) ?? []).map((e) => e.id);
    // The fade runs on real time here (the pin is in force from the start).
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    expect(byType('rollup').length).toBe(2);
    expect(
      last()
        .filter((n) => n.type === 'card' && n.id.startsWith('s1/'))
        .every((n) => n.hidden),
    ).toBe(true);
    // d1, in no area, is replaced by its own board tile (B4).
    expect(
      last()
        .filter((n) => n.type === 'card' && n.id.startsWith('d1/'))
        .every((n) => n.hidden),
    ).toBe(true);
    // The relations of the replaced boards are not drawn, nor is a link into one.
    expect(edgeIds().filter((id) => id.endsWith('/r1'))).toEqual([]);
    expect(edgeIds()).not.toContain('link:l1');
  });

  describe('N over a replaced board (boardAt ignores it, F6)', () => {
    /** Presses N with the pointer in the first lane of `s1`'s frame; the commands the canvas sent for it. */
    async function pressN() {
      const frame = node('frame:s1') as SeenNode;
      const canvas = document.querySelector('.canvas') as HTMLElement;
      const before = (fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } }).mock.calls.length;
      await act(async () => {
        canvas.dispatchEvent(
          new MouseEvent('pointermove', {
            clientX: abs(frame).x + 700,
            clientY: abs(frame).y + 160,
            bubbles: true,
          }),
        );
      });
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true }));
      });
      const calls = (fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } }).mock.calls.slice(before);
      return calls.filter(([, init]) => init?.method === 'POST');
    }

    test('creates a card on a board that is drawn, and nothing on one a tile has replaced', async () => {
      await open({ kind: 'boards' });
      expect((await pressN()).length).toBeGreaterThan(0);
    });

    test('a pinned level: the board under the pointer is a replaced one, so N does nothing', async () => {
      await open({ kind: 'rollUp', depth: 1 });
      await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
      expect(await pressN()).toEqual([]);
    });
  });

  test('tile nodes are plain nodes sized to their rect (F18), above the frames', async () => {
    await open();
    await zoomTo(0.07);
    const product = node('rollup:product') as SeenNode;
    const rect = product.data?.tile?.rect;
    expect(rect).toBeDefined();
    // The area tile is a 4:3 box, shrunk apart from its neighbours; the node is exactly that rect.
    expect(product.position).toEqual({ x: rect?.x, y: rect?.y });
    expect(product.width).toBe(rect?.w);
    expect(product.height).toBe(rect?.h);
    expect((rect?.w ?? 0) / (rect?.h ?? 1)).toBeCloseTo(4 / 3, 5);
    for (const n of byType('rollup')) {
      expect([n.draggable, n.selectable, n.connectable, n.focusable]).toEqual([false, false, false, false]);
      expect(n.zIndex).toBeGreaterThan(0);
      expect(n.className).toBeUndefined();
    }
  });
});

describe('the tile replaces its area', () => {
  test('after the fade the area node of an area with a tile is hidden; leaving the level shows it again', async () => {
    await open();
    vi.useFakeTimers();
    await zoomTo(0.07);
    // Fading in: the area is still drawn under its tile.
    expect(node('area:product')?.hidden).toBeFalsy();
    fade();
    expect(node('area:product')?.hidden).toBe(true);
    expect(node('area:platform')?.hidden).toBe(true);
    await zoomTo(0.25);
    expect(node('area:product')?.hidden).toBeFalsy();
    expect(node('area:platform')?.hidden).toBeFalsy();
  });

  test('an area with no placed boards has no tile and stays drawn', async () => {
    doc = asDoc({
      areas: [...AREAS, area('empty', 7000, -100, 800, 600)],
    });
    await open();
    vi.useFakeTimers();
    await zoomTo(0.07);
    fade();
    expect(node('area:product')?.hidden).toBe(true);
    expect(node('area:empty')?.hidden).toBeFalsy();
  });
});

describe('the fade, on the canvas (PR11-RF4)', () => {
  test('a fade keeps the boards drawn under a tile until it ends, and going back returns them at once', async () => {
    seen.drawTiles = true;
    await open();
    vi.useFakeTimers();
    await zoomTo(0.07);
    const tile = () => document.querySelector('[data-testid="rollup-tile-product"]');
    expect(tile()?.className).toContain('fading-in');
    expect(node('frame:s1')?.hidden).toBeFalsy();
    fade();
    expect(tile()?.className).not.toContain('fading-in');
    expect(node('frame:s1')?.hidden).toBe(true);
    await zoomTo(0.25);
    expect(node('frame:s1')?.hidden).toBeFalsy();
    expect(tile()?.className).toContain('fading-out');
    fade();
    expect(tile()).toBeNull();
    expect(byType('rollup')).toEqual([]);
  });

  test('reduced motion switches at once, both ways', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    seen.drawTiles = true;
    await open();
    await zoomTo(0.07);
    const tile = () => document.querySelector('[data-testid="rollup-tile-product"]');
    expect(tile()?.className).not.toMatch(/fading/);
    expect(node('frame:s1')?.hidden).toBe(true);
    await zoomTo(0.25);
    expect(node('frame:s1')?.hidden).toBeFalsy();
    expect(tile()).toBeNull();
  });
});

describe('a board change re-renders only its tile (PR11-RF5)', () => {
  const setDone = (socket: FakeSocket, seq: number) =>
    socket.message({
      t: 'change',
      b: 's1',
      change: {
        seq,
        at: '2026-11-10T10:00:00.000Z',
        actor: asPerson,
        checkInId: null,
        command: { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
        inverse: { type: 'card.setStatus', cardId: 'c1', statusId: 'not-started' },
        cardIds: ['c1'],
      },
    });

  test('the other tile keeps its object and its render count; the changed one is drawn again with the new numbers', async () => {
    seen.drawTiles = true;
    const socket = await open();
    await zoomTo(0.07);
    await waitFor(() => expect(socket.subscribed).toContain('s1'));
    // The tiles fade in on real time here. A fade that ends between the two reads gives every tile a new object, so
    // the reads wait for it: on a loaded machine it used to end after `before` and fail the test.
    await waitFor(() =>
      expect(byType('rollup').map((n) => (n.data as { tile: { fading: unknown } }).tile.fading)).toEqual([null, null]),
    );
    const tiles = () => new Map(byType('rollup').map((n) => [n.id, n]));
    const before = tiles();
    const renders = { ...seen.tileRenders };
    seen.figures.mockClear();
    await act(async () => setDone(socket, 1));
    // The feed shows a live change on the next frame.
    const done = () => document.querySelector('[data-testid="rollup-row-board-s1"]')?.getAttribute('data-done');
    await waitFor(() => expect(done()).toBe('1'));
    const after = tiles();
    expect(after.get('rollup:platform')).toBe(before.get('rollup:platform'));
    expect(seen.tileRenders['rollup:platform']).toBe(renders['rollup:platform']);
    expect(after.get('rollup:product')).not.toBe(before.get('rollup:product'));
    expect(seen.tileRenders['rollup:product']).toBeGreaterThan(renders['rollup:product'] ?? 0);
    // One board's figures were worked out again, not six.
    expect(seen.figures).toHaveBeenCalledTimes(1);
  });

  test('a canvas change that only edits a view changes no tile', async () => {
    const socket = await open();
    await zoomTo(0.07);
    const before = byType('rollup');
    await act(async () =>
      change(
        socket,
        doc.version + 1,
        {
          type: 'view.add',
          view: { id: 'v2', name: 'V', target: { kind: 'viewport', x: 0, y: 0, zoom: 1 }, scope: { kind: 'canvas' } },
        },
        { type: 'view.remove', viewId: 'v2', scope: { kind: 'canvas' } },
      ),
    );
    expect(byType('rollup')).toHaveLength(before.length);
    for (const [i, n] of byType('rollup').entries()) expect(n).toBe(before[i]);
  });
});

describe('moving a board into another area re-shapes the tiles live (PR11-RF3)', () => {
  test('a1 dropped into Platform leaves Product’s tile for Platform’s', async () => {
    seen.drawTiles = true;
    const socket = await open();
    await zoomTo(0.07);
    const boardsOf = (area: string) =>
      [...document.querySelectorAll(`[data-testid="rollup-tile-${area}"] [data-testid^="rollup-row-"]`)].map((e) =>
        e.getAttribute('data-testid'),
      );
    expect(boardsOf('product')).toContain('rollup-row-board-a1');
    await act(async () =>
      change(
        socket,
        doc.version + 1,
        { type: 'canvas.placeBoard', boardId: 'a1', x: 4400, y: 800, areaId: 'platform' },
        { type: 'canvas.placeBoard', boardId: 'a1', x: 0, y: 800, areaId: 'product' },
      ),
    );
    expect(boardsOf('product')).not.toContain('rollup-row-board-a1');
    expect(boardsOf('platform')).toContain('rollup-row-board-a1');
  });
});

describe('live: Not live and tile mates (AC 2, F2, F13)', () => {
  test('rows of boards not subscribed say Not live: the socket’s refusals, not liveOf', async () => {
    seen.drawTiles = true;
    const socket = await open();
    await zoomTo(0.07);
    // As far in as the area level goes: the tile is large enough for a layout that counts boards not live.
    await zoomTo(exitZoom(2) * 0.97);
    await waitFor(() => expect(socket.subscribed).toContain('s2'));
    // Subscribed, and `liveOf` answers a handle for every board: nothing says Not live.
    expect(document.querySelector('[data-testid="rollup-totals-product"]')?.textContent).not.toContain('not live');
    await act(async () => socket.message({ t: 'denied', b: 's2', reason: 'at most 64 boards per socket' }));
    expect(document.querySelector('[data-testid="rollup-totals-product"]')?.textContent).toContain('1 board not live');
    // The row of the board itself says it too, unless the layout is one line per board (the header's count says it).
    const layout = (document.querySelector('[data-testid="rollup-tile-product"]') as HTMLElement).dataset.layout;
    const mark = document.querySelector('[data-testid="rollup-not-live-s2"]');
    if (layout === 'line') expect(mark).toBeNull();
    else expect(mark).not.toBeNull();
  });

  test('a subscription running out while a level is shown says Not live at once (final review I2)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    doc = asDoc({ placements: farApart });
    seen.pane = { w: 400, h: 300 };
    seen.drawTiles = true;
    const socket = await open();
    await zoomTo(0.07);
    await waitFor(() => expect(socket.subscribed).toEqual(expect.arrayContaining(['s1', 's2', 'a1', 'a2'])));
    const totals = () => document.querySelector('[data-testid="rollup-totals-product"]')?.textContent;
    expect(totals()).not.toContain('not live');
    // The region moves onto d1, far from the product tile, whose boards linger and then go.
    await act(async () => seen.store?.setState({ transform: [-2_000_000 * 0.07, 0, 0.07] }));
    await act(async () => seen.store?.setState({ width: 401, height: 300 }));
    await waitFor(() => expect(socket.subscribed).toContain('d1'));
    expect(totals()).not.toContain('not live');
    await act(async () => void vi.advanceTimersByTime(LINGER_MS + 100));
    expect(socket.unsubscribed).toEqual(expect.arrayContaining(['s1', 's2', 'a1', 'a2']));
    expect(totals()).toContain('4 boards not live');
  });

  test('subscriptions that ran out at Close are current when a level appears (final review R2)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    doc = asDoc({ placements: farApart });
    seen.pane = { w: 400, h: 300 };
    seen.drawTiles = true;
    const socket = await open();
    await zoomTo(0.8);
    await waitFor(() => expect(socket.subscribed).toContain('s1'));
    // At Close nothing watches the set: the region moves onto d1 and s1 lingers out without a render.
    await act(async () => seen.store?.setState({ transform: [-2_000_000 * 0.8, 0, 0.8] }));
    await act(async () => seen.store?.setState({ width: 401, height: 300 }));
    await waitFor(() => expect(socket.subscribed).toContain('d1'));
    await act(async () => void vi.advanceTimersByTime(LINGER_MS + 100));
    expect(socket.unsubscribed).toContain('s1');
    // Zoomed out to the area level over d1: the product tile counts all four of its boards not live, s1 included.
    await act(async () => seen.store?.setState({ transform: [-2_000_000 * 0.07, 0, 0.07] }));
    const notLive = (n: SeenNode | undefined) => (n?.data?.tile as { notLive?: number } | undefined)?.notLive;
    expect(notLive(node('rollup:product'))).toBe(4);
    expect(document.querySelector('[data-testid="rollup-totals-product"]')?.textContent).toContain('4 boards not live');
  });

  test('tile mates stay subscribed: the whole of a tile meeting the region is asked for', async () => {
    // s2 is far from everything else, outside the region around a pane of this size.
    doc = asDoc({
      placements: {
        s1: { x: 0, y: 0, areaId: 'product' },
        a1: { x: 6000, y: 0, areaId: 'product' },
        s2: { x: 400_000, y: 0, areaId: 'product' },
        a2: { x: 410_000, y: 0, areaId: 'product' },
        i1: { x: 800_000, y: 0, areaId: 'platform' },
        d1: { x: 900_000, y: 0, areaId: null },
      },
    });
    seen.pane = { w: 400, h: 300 };
    const socket = await open();
    await waitFor(() => expect(socket.subscribed).toContain('s1'));
    expect(socket.subscribed).not.toContain('s2');
    await zoomTo(0.07);
    await waitFor(() => expect(socket.subscribed).toContain('s2'));
    expect(socket.subscribed).toContain('a2');
    expect(socket.subscribed).not.toContain('i1');
  });
});

// --- acting on a tile: jumps, the level chip, Fit (Task 6) -----------------------------------------------------------
const viewport = () => seen.viewports.at(-1) as { x: number; y: number; zoom: number };
/** The flow point at the screen's centre for a viewport. */
const centre = (vp: { x: number; y: number; zoom: number }) => ({
  x: (seen.pane.w / 2 - vp.x) / vp.zoom,
  y: (seen.pane.h / 2 - vp.y) / vp.zoom,
});
const inside = (id: string, p: { x: number; y: number }) => {
  const f = node(`frame:${id}`) as SeenNode;
  const at = abs(f);
  return p.x >= at.x && p.x <= at.x + (f.width ?? 0) && p.y >= at.y && p.y <= at.y + (f.height ?? 0);
};

/** `p1` sits in the Product area, so the product tile has a row for it. */
const withOwnBoard = (mutate: (b: Board) => Board = (b) => b) => {
  served = [...BOARDS, mutate(board('p1'))];
  doc = asDoc({ placements: { ...PLACED, p1: { x: 4400, y: 800, areaId: 'product' } } });
};
/**
 * p1 runs a check-in, so "Join check-in" is on screen only while p1 is the focused board (the toolbar is the focused
 * board's), and p1 is never the initial focus: it is the last board loaded.
 */
const withFocusProbe = (b: Board): Board => ({
  ...b,
  activeCheckIn: {
    id: 'ck',
    startedAt: '2026-11-10T09:00:00.000Z',
    startedBy: asPerson,
    baseline: { kind: 'lastCheckIn' },
  },
});
const p1Focused = () => screen.queryByText('Join check-in') !== null;

describe('a click on a row jumps to its source (AC 3, PR11-RF4, F1)', () => {
  test('a board row click lifts a roll-up pin and fits the board', async () => {
    withOwnBoard(withFocusProbe);
    seen.drawTiles = true;
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(node('frame:p1')?.hidden).toBe(true));
    expect(chip().textContent).toContain('Pinned');
    expect(p1Focused()).toBe(false);
    await userEvent.click(screen.getByTestId('rollup-row-board-p1'));
    expect(viewport().zoom).toBeGreaterThanOrEqual(ROLLUP_EXIT_ZOOM);
    expect(inside('p1', centre(viewport()))).toBe(true);
    // The pin is lifted at once, and the board is drawn again.
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
    expect(node('frame:p1')?.hidden).toBeFalsy();
    expect(p1Focused()).toBe(true);
  });

  test('a goal click lands on its lane', async () => {
    withOwnBoard((b) => ({
      ...withFocusProbe(b),
      lanes: b.lanes.map((l) =>
        l.id === 'lane-b'
          ? { ...l, valueCards: [{ id: 'vc1', title: 'Ship search', target: null, achieved: null }] }
          : l,
      ),
    }));
    seen.drawBoardTiles = true;
    await open(BOARD_TILE_LEVEL);
    await waitFor(() => expect(node('frame:p1')?.hidden).toBe(true));
    expect(p1Focused()).toBe(false);
    await userEvent.click(screen.getByTestId('board-tile-goal-p1-vc1'));
    expect(p1Focused()).toBe(true);
    expect(viewport().zoom).toBeGreaterThanOrEqual(ROLLUP_EXIT_ZOOM);
    expect(inside('p1', centre(viewport()))).toBe(true);
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
  });

  test('the header lands on the area’s boards inside the board-tile band, and the next render shows board tiles (B9)', async () => {
    seen.drawTiles = true;
    await open();
    await zoomTo(0.25);
    await zoomTo(0.07);
    await waitFor(() => expect(screen.getByTestId('rollup-totals-product')).toBeTruthy());
    expect(chip().dataset.depth).toBe('2');
    await userEvent.click(screen.getByTestId('rollup-totals-product'));
    expect(viewport().zoom).toBeGreaterThanOrEqual(exitZoom(2) * 1.01 - 1e-9);
    expect(viewport().zoom).toBeLessThan(enterZoom(1));
    await waitFor(() => expect(chip().dataset.depth).toBe('1'));

    await zoomTo(0.07);
    await userEvent.click(screen.getByTestId('rollup-totals-platform'));
    expect(viewport().zoom).toBeGreaterThanOrEqual(exitZoom(2) * 1.01 - 1e-9);
    expect(viewport().zoom).toBeLessThan(enterZoom(1));
    // Platform's one board is centred.
    expect(inside('i1', centre(viewport()))).toBe(true);
  });

  test('pinned, the header moves the pin one level in, to board tiles, and fits the area unclamped', async () => {
    seen.drawTiles = true;
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(screen.getByTestId('rollup-totals-product')).toBeTruthy());
    expect(chip().dataset.depth).toBe('2');
    await userEvent.click(screen.getByTestId('rollup-totals-product'));
    await waitFor(() => expect(chip().dataset.depth).toBe('1'));
    expect(chip().textContent).toContain('Pinned: Board tiles');
    expect(screen.getByTestId('rollup-unpin')).toBeTruthy();
    const frames = ['s1', 's2', 'a1', 'a2'].map((id) => node(`frame:${id}`) as SeenNode);
    const x = Math.min(...frames.map((f) => abs(f).x));
    const y = Math.min(...frames.map((f) => abs(f).y));
    const box = {
      x,
      y,
      width: Math.max(...frames.map((f) => abs(f).x + (f.width ?? 0))) - x,
      height: Math.max(...frames.map((f) => abs(f).y + (f.height ?? 0))) - y,
    };
    const want = getViewportForBounds(box, seen.pane.w, seen.pane.h, 0.05, 2, PADDING);
    expect(viewport().zoom).toBeCloseTo(want.zoom);
    expect(viewport().x).toBeCloseTo(want.x);
    expect(viewport().y).toBeCloseTo(want.y);
  });

  test('a board the browser has no document for says so and moves nothing', async () => {
    doc = asDoc({ placements: { ...PLACED, g1: { x: 4400, y: 800, areaId: 'product' } } });
    served = [...BOARDS, board('g1')];
    unloadable.add('g1');
    seen.drawTiles = true;
    // Pinned to the area level and zoomed in, the tile is large enough to list every board, so g1 has its row.
    await open({ kind: 'rollUp', depth: 1 }, BOARDS.length);
    await zoomTo(0.3);
    await waitFor(() => expect(screen.getByTestId('rollup-row-board-g1')).toBeTruthy());
    const before = seen.viewports.length;
    await userEvent.click(screen.getByTestId('rollup-row-board-g1'));
    expect(seen.viewports.length).toBe(before);
    expect(screen.getByRole('status').textContent).toMatch(/Nothing to show/);
  });

  test('a modified click on a tile does nothing and sends no command', async () => {
    withOwnBoard();
    seen.drawTiles = true;
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(screen.getByTestId('rollup-row-board-p1')).toBeTruthy());
    const before = (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    for (const mod of ['altKey', 'ctrlKey', 'shiftKey', 'metaKey'] as const)
      await act(async () => {
        screen
          .getByTestId('rollup-row-board-p1')
          .dispatchEvent(new MouseEvent('click', { bubbles: true, [mod]: true }));
      });
    expect(seen.viewports).toEqual([]);
    expect((fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(before);
    expect(screen.getByTestId('rollup-unpin')).toBeTruthy();
  });

  test('rows answer Enter: the same jump as a click', async () => {
    withOwnBoard(withFocusProbe);
    seen.drawTiles = true;
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(screen.getByTestId('rollup-row-board-p1')).toBeTruthy());
    expect(p1Focused()).toBe(false);
    screen.getByTestId('rollup-row-board-p1').focus();
    await userEvent.keyboard('{Enter}');
    expect(p1Focused()).toBe(true);
    expect(inside('p1', centre(viewport()))).toBe(true);
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
  });
});

describe('the level chip pins and unpins in one click each (PR11-RF4, F16)', () => {
  test('pins the current level at any zoom, and unpinning returns the boards', async () => {
    seen.drawTiles = true;
    await open();
    await zoomTo(0.25);
    await zoomTo(0.07);
    expect(chip().dataset.depth).toBe('2');
    expect(chip().textContent).toContain('Areas');
    await userEvent.click(screen.getByTestId('rollup-pin'));
    expect(chip().textContent).toContain('Pinned: Areas');
    expect(chip().dataset.depth).toBe('2');
    // Zooming in to Close keeps the tiles.
    await zoomTo(0.8);
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    expect(byType('rollup').map((n) => n.id)).toEqual(['rollup:product', 'rollup:platform']);
    await userEvent.click(screen.getByTestId('rollup-unpin'));
    expect(node('frame:s1')?.hidden).toBeFalsy();
    await waitFor(() => expect(byType('rollup')).toEqual([]));
    expect(chip().hasAttribute('data-depth')).toBe(false);
  });

  test('pins boards at Far, so the zoom never brings a tile', async () => {
    await open();
    await zoomTo(0.25);
    await userEvent.click(screen.getByTestId('rollup-pin'));
    expect(chip().textContent).toContain('Pinned: Boards');
    await zoomTo(0.07);
    expect(byType('rollup')).toEqual([]);
    expect(node('frame:s1')?.hidden).toBeFalsy();
  });

  test('pins board tiles between 18 and 30 px, and a jump to a board lifts that pin', async () => {
    await open();
    await zoomTo(0.25);
    await zoomTo(0.12);
    expect(chip().dataset.depth).toBe('1');
    expect(chip().textContent).toContain('Board tiles');
    await userEvent.click(screen.getByTestId('rollup-pin'));
    expect(chip().textContent).toContain('Pinned: Board tiles');
    await zoomTo(0.8);
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    expect(byType('rollup')).toEqual([]);
    await userEvent.click(screen.getByTitle('Fit board (0)'));
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
  });
});

describe('saving a view captures the level shown (PR11-RF7, F22)', () => {
  const openPicker = async () => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', bubbles: true }));
    });
    return (await screen.findByTestId('view-save-level')) as HTMLInputElement;
  };
  const saved = () => myViewsServed as { name: string; level?: unknown }[];

  test('the zoom’s own level when nothing is pinned, boards at Close, and the pin when there is one', async () => {
    await open();
    await zoomTo(0.12);
    let box = await openPicker();
    expect(box.checked).toBe(false);
    expect(screen.getByLabelText('Pin level: Board tiles')).toBe(box);
    await userEvent.click(box);
    await userEvent.type(screen.getByLabelText('View name'), 'At board tiles{Enter}');
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]?.level).toEqual({ kind: 'boardTiles' });
    await userEvent.keyboard('{Escape}');

    await zoomTo(0.8);
    box = await openPicker();
    expect(screen.getByLabelText('Pin level: Boards')).toBe(box);
    await userEvent.click(box);
    await userEvent.type(screen.getByLabelText('View name'), 'At Close{Enter}');
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1]?.level).toEqual({ kind: 'boards' });
    await userEvent.keyboard('{Escape}');

    // A pin stands for the zoom, and a view saved while pinned takes it without asking; Areas save at depth 1.
    await zoomTo(0.07);
    await userEvent.click(screen.getByTestId('rollup-pin'));
    await zoomTo(0.8);
    box = await openPicker();
    expect(box.checked).toBe(true);
    await userEvent.type(screen.getByLabelText('View name'), 'Pinned{Enter}');
    await waitFor(() => expect(saved()).toHaveLength(3));
    expect(saved()[2]?.level).toEqual({ kind: 'rollUp', depth: 1 });
  });

  test('a board or lane frame whose board the shown level replaces can’t pin it (final review I1)', async () => {
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    const box = await openPicker();
    const frame = screen.getByLabelText('Frame') as HTMLSelectElement;
    const option = (label: string) => [...frame.options].find((o) => o.text.startsWith(label)) as HTMLOptionElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    // The focused board is one the area level replaces (any but d1).
    expect(option('Board "').text).not.toBe('Board "Board d1"');
    await userEvent.selectOptions(frame, option('Board "'));
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(screen.getByTestId('view-save-level-reason').textContent).toContain('hides this board');
    await userEvent.selectOptions(frame, option('Lane "'));
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    // Exact position takes the pin again.
    await userEvent.selectOptions(frame, option('Exact position'));
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(screen.queryByTestId('view-save-level-reason')).toBeNull();
    await userEvent.selectOptions(frame, option('Board "'));
    await userEvent.type(screen.getByLabelText('View name'), 'On the board{Enter}');
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]?.level).toBeUndefined();
  });
});

describe('a jump to a view with a level (PR11-RF4, F5)', () => {
  const stamp = { by: asPerson, at: '2026-11-10T10:00:00.000Z' };
  const sharedView = (id: string, target: object, level?: object) => ({
    id,
    name: id,
    target,
    filter: null,
    ...(level ? { level } : {}),
    scope: { kind: 'canvas' },
    createdBy: stamp,
  });
  const jump = async (id: string) => {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', bubbles: true }));
    });
    await userEvent.click(await screen.findByTestId(`view-row-${id}`));
  };

  test('a view with a level pins it before the camera moves', async () => {
    // An exact position: no board of the target is replaced, so the level is pinned.
    const at = { kind: 'viewport', x: 0, y: 0, zoom: 1 };
    doc = asDoc({ views: [sharedView('v-dept', at, { kind: 'rollUp', depth: 1 })] as never });
    await open();
    await zoomTo(0.8);
    await jump('v-dept');
    expect(chip().textContent).toContain('Pinned');
    expect(chip().dataset.depth).toBe('2');
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    // d1 sits in no area: it keeps its board tile (B4).
    expect(node('frame:d1')?.hidden).toBe(true);
  });

  test('a view whose level replaces its own board target shows the target: the level is not pinned (final review I1)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // A stored depth of 3 reads as the area level (R2), which would replace s1.
    doc = asDoc({ views: [sharedView('v-deep', { kind: 'board', id: 's1' }, { kind: 'rollUp', depth: 3 })] as never });
    await open();
    await zoomTo(0.8);
    await jump('v-deep');
    await fade();
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
    expect(byType('rollup')).toEqual([]);
    expect(node('frame:s1')?.hidden).toBeFalsy();
    expect(viewport().zoom).toBeGreaterThanOrEqual(ROLLUP_EXIT_ZOOM);
    expect(inside('s1', centre(viewport()))).toBe(true);
  });

  test('a view without a level leaves the pin, unless its target is under the pinned tile', async () => {
    doc = asDoc({
      views: [
        sharedView('v-at', { kind: 'viewport', x: 0, y: 0, zoom: 1 }),
        sharedView('v-s1', { kind: 'board', id: 's1' }),
      ] as never,
    });
    await open({ kind: 'rollUp', depth: 1 });
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    await jump('v-at');
    expect(screen.getByTestId('rollup-unpin')).toBeTruthy();
    await jump('v-s1');
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
    expect(inside('s1', centre(viewport()))).toBe(true);
  });
});

describe('Fit board and Fit lane on a canvas with levels (PR11-RF4, F5)', () => {
  // A narrow pane: the board fits below 0.2.
  const narrow = () => {
    seen.pane = { w: 100, h: 60 };
  };

  test('Fit board never lands on a roll-up level, centred on the board', async () => {
    narrow();
    await open();
    await userEvent.click(screen.getByTitle('Fit board (0)'));
    expect(viewport().zoom).toBe(ROLLUP_EXIT_ZOOM);
    // Centred on the focused board, whichever it is, and fitted by the canvas, not by React Flow's own fit.
    expect(BOARDS.some((b) => inside(b.id, centre(viewport())))).toBe(true);
    expect(seen.fits).toEqual([]);
  });

  test('Fit lane never lands on a roll-up level', async () => {
    narrow();
    await open();
    await userEvent.click(screen.getByTitle('Fit lane (⇧L)'));
    expect(viewport().zoom).toBeGreaterThanOrEqual(ROLLUP_EXIT_ZOOM);
    expect(BOARDS.some((b) => inside(b.id, centre(viewport())))).toBe(true);
  });

  test('pinned over the focused board, Fit board and Fit lane lift the pin, as a jump does (final review M1)', async () => {
    for (const title of ['Fit board (0)', 'Fit lane (⇧L)']) {
      await open({ kind: 'rollUp', depth: 1 });
      await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
      expect(screen.getByTestId('rollup-unpin')).toBeTruthy();
      await userEvent.click(screen.getByTitle(title));
      expect(screen.queryByTestId('rollup-unpin')).toBeNull();
      await waitFor(() => expect(byType('rollup')).toEqual([]));
      expect(node('frame:s1')).toBeDefined();
      for (const b of BOARDS) expect(node(`frame:${b.id}`)?.hidden).toBeFalsy();
      expect(viewport().zoom).toBeGreaterThanOrEqual(ROLLUP_EXIT_ZOOM);
      cleanup();
      FakeSocket.all = [];
    }
  });

  test('a canvas without areas has board tiles, so its Fit board never lands on them either', async () => {
    narrow();
    doc = asDoc({ areas: [], placements: looseOf(PLACED) });
    await open();
    await userEvent.click(screen.getByTitle('Fit board (0)'));
    expect(viewport().zoom).toBe(ROLLUP_EXIT_ZOOM);
  });
});

describe('a check-in walk shows boards (PR11-RF4)', () => {
  test('at the area level’s zoom, and with a pin, no tile and no chip while a walk lasts (the hook brings them back when it ends)', async () => {
    const session = {
      id: 'ck',
      startedAt: '2026-11-10T09:00:00.000Z',
      startedBy: asPerson,
      baseline: { kind: 'lastCheckIn' },
    };
    served = BOARDS.map((b) => ({ ...b, activeCheckIn: session }) as Board);
    seen.drawTiles = true;
    await open();
    await zoomTo(0.25);
    await zoomTo(0.07);
    await userEvent.click(screen.getByTestId('rollup-pin'));
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    expect(byType('rollup').length).toBe(2);
    // Join is on the board's decorator, which Far does not show: the pin keeps the tiles at Mid, where it is.
    await zoomTo(0.8);
    expect(byType('rollup').length).toBe(2);

    await userEvent.click(await screen.findByText('Join check-in'));
    await waitFor(() => expect(byType('rollup')).toEqual([]));
    expect(node('frame:s1')?.hidden).toBeFalsy();
    expect(screen.queryByTestId('rollup-level')).toBeNull();
  });
});

describe('N over a tile creates nothing (PR11-RF6)', () => {
  test('a level pinned from the chip: the pointer over a replaced board’s frame, N sends no command', async () => {
    await open();
    await zoomTo(0.25);
    await zoomTo(0.12);
    await userEvent.click(screen.getByTestId('rollup-pin'));
    await waitFor(() => expect(node('frame:s1')?.hidden).toBe(true));
    await zoomTo(0.8);
    const frame = node('frame:s1') as SeenNode;
    const calls = () => (fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } }).mock.calls;
    const before = calls().length;
    await act(async () => {
      (document.querySelector('.canvas') as HTMLElement).dispatchEvent(
        new MouseEvent('pointermove', {
          clientX: abs(frame).x + 700,
          clientY: abs(frame).y + 160,
          bubbles: true,
        }),
      );
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true }));
    });
    expect(
      calls()
        .slice(before)
        .filter(([, init]) => init?.method === 'POST'),
    ).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('blocking lines between tiles (Task 7)', () => {
  const blocks = (id: string, from: [string, string], to: [string, string]): CanvasLink => ({
    id,
    typeId: 'blocks',
    from: { boardId: from[0], cardId: from[1] },
    to: { boardId: to[0], cardId: to[1] },
    state: 'active',
    askedFrom: 'from',
    approval: null,
    createdBy: { by: asPerson, at: '2026-11-10T10:00:00.000Z' },
    decidedBy: null,
  });
  const line = (id: string) => document.querySelector(`[data-testid="rollup-line-${id}"]`);
  const marker = () => document.querySelector('.rollup-lines marker');

  test('at the area level a line joins the two area tiles, and a board tile outside every area', async () => {
    doc = asDoc({ links: [blocks('l1', ['s1', 'c1'], ['i1', 'c1']), blocks('l2', ['s2', 'c1'], ['d1', 'c2'])] });
    await open();
    await zoomTo(0.07);
    const areas = line('rollup:platform--rollup:product');
    expect(areas).not.toBeNull();
    expect(areas?.getAttribute('data-waits')).toBe('rollup:platform');
    expect(areas?.getAttribute('data-count')).toBe('1');
    expect(line('board-tile:d1--rollup:product')?.getAttribute('data-waits')).toBe('board-tile:d1');
    // Back to boards: no line.
    await zoomTo(0.8);
    await waitFor(() => expect(line('rollup:platform--rollup:product')).toBeNull());
  });

  test('at the board-tile level the line joins the board tiles', async () => {
    doc = asDoc({ links: [blocks('l1', ['s1', 'c1'], ['i1', 'c1'])] });
    await open(BOARD_TILE_LEVEL);
    await waitFor(() => expect(line('board-tile:i1--board-tile:s1')).not.toBeNull());
    expect(line('board-tile:i1--board-tile:s1')?.getAttribute('data-waits')).toBe('board-tile:i1');
    expect(line('rollup:platform--rollup:product')).toBeNull();
  });

  test('the arrowhead is 90 flow units, with a 3 px floor on screen, at the stepped zoom', async () => {
    doc = asDoc({ links: [blocks('l1', ['s1', 'c1'], ['i1', 'c1'])] });
    await open();
    const stepped = (z: number) => ZOOM_STEP ** Math.round(Math.log(z) / Math.log(ZOOM_STEP));
    await zoomTo(0.07);
    expect(marker()?.getAttribute('markerUnits')).toBe('userSpaceOnUse');
    expect(Number(marker()?.getAttribute('markerWidth'))).toBeCloseTo(Math.max(3 / stepped(0.07), 90));
    await zoomTo(0.02);
    expect(Number(marker()?.getAttribute('markerWidth'))).toBeCloseTo(3 / stepped(0.02));
    expect(Number(marker()?.getAttribute('markerHeight'))).toBeCloseTo(3 / stepped(0.02));
    // The arrow is at the waiting end only: the path runs from Platform (a) to Product (b).
    const path = line('rollup:platform--rollup:product')?.querySelector('.rollup-line');
    expect(path?.getAttribute('marker-start')).toMatch(/^url\(#/);
    expect(path?.getAttribute('marker-end')).toBeNull();
  });

  test('the hover card goes with its level: away and back, it is not shown again without a pointer', async () => {
    doc = asDoc({ links: [blocks('l1', ['s1', 'c1'], ['i1', 'c1'])] });
    await open();
    await zoomTo(0.07);
    await userEvent.hover(line('rollup:platform--rollup:product')?.querySelector('.rollup-line-hit') as Element);
    expect(screen.getByTestId('rollup-line-card')).toBeDefined();
    await zoomTo(0.8);
    expect(screen.queryByTestId('rollup-line-card')).toBeNull();
    await zoomTo(0.07);
    expect(line('rollup:platform--rollup:product')).not.toBeNull();
    expect(screen.queryByTestId('rollup-line-card')).toBeNull();
  });

  test('the hover card goes with its line: removed and added back, it is not shown again without a pointer', async () => {
    const l1 = blocks('l1', ['s1', 'c1'], ['i1', 'c1']);
    doc = asDoc({ links: [l1] });
    const socket = await open();
    await zoomTo(0.07);
    await userEvent.hover(line('rollup:platform--rollup:product')?.querySelector('.rollup-line-hit') as Element);
    expect(screen.getByTestId('rollup-line-card')).toBeDefined();
    const remove = { type: 'link.remove', linkId: 'l1', boardId: 's1' };
    const add = { type: 'link.add', link: l1, via: 'from' };
    await act(async () => change(socket, doc.version + 1, remove, add));
    await waitFor(() => expect(line('rollup:platform--rollup:product')).toBeNull());
    expect(screen.queryByTestId('rollup-line-card')).toBeNull();
    await act(async () => change(socket, doc.version + 2, add, remove));
    await waitFor(() => expect(line('rollup:platform--rollup:product')).not.toBeNull());
    expect(screen.queryByTestId('rollup-line-card')).toBeNull();
  });

  test('hovering a line shows who blocks whom, at most five pairs and + n more, and the boards not live', async () => {
    const titled = (b: Board): Board => ({
      ...b,
      cards: b.cards.map((c) => ({ ...c, title: `${b.id} ${c.id}` })),
    });
    served = BOARDS.map(titled);
    const from: [string, string][] = [
      ['s1', 'c1'],
      ['s1', 'c2'],
      ['s2', 'c1'],
      ['s2', 'c2'],
      ['a1', 'c1'],
      ['a1', 'c2'],
      ['a2', 'c1'],
    ];
    doc = asDoc({ links: from.map((f, i) => blocks(`l${i}`, f, ['i1', 'c1'])) });
    const socket = await open();
    await zoomTo(0.07);
    const hit = line('rollup:platform--rollup:product')?.querySelector('.rollup-line-hit') as Element;
    expect(line('rollup:platform--rollup:product')?.getAttribute('data-count')).toBe('7');
    await userEvent.hover(hit);
    const card = screen.getByTestId('rollup-line-card');
    expect(card.textContent).toContain('Product blocks Platform (7)');
    expect(card.querySelectorAll('.rollup-line-pair')).toHaveLength(5);
    expect(card.textContent).toContain('s1 c1 → i1 c1');
    expect(card.textContent).toContain('+ 2 more');
    expect(card.textContent).not.toContain('not live');
    await userEvent.unhover(hit);
    expect(screen.queryByTestId('rollup-line-card')).toBeNull();

    await act(async () => socket.message({ t: 'denied', b: 'i1', reason: 'at most 64 boards per socket' }));
    await userEvent.hover(hit);
    expect(screen.getByTestId('rollup-line-card').textContent).toContain(
      'Board i1 is not live; this may be out of date',
    );
  });
});
