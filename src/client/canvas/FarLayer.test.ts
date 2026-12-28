import { describe, expect, test, vi } from 'vitest';
import { boardLayout, CARD_H, CARD_W } from '../../shared/layout';
import { cardFixture, makeBoard } from '../../shared/testing';
import { sliceY } from '../storyMap/storyMap';
import {
  type Drawn,
  deriveDrawn,
  drawLinks,
  drawnFor,
  drawSlice,
  drawTiles,
  type FarBoard,
  type FarLink,
  liveOrigins,
} from './FarLayer';

/** Two boards' drawings with one tile each, so a card centre is its tile's corner plus half a card. */
const drawn = (id: string): Drawn =>
  ({
    board: { id },
    tiles: [{ id: `${id}1`, x: 0, y: 0 }],
    centres: null,
  }) as unknown as Drawn;

const ctx = () => {
  const calls: string[] = [];
  const mock = {
    setLineDash: vi.fn((d: number[]) => calls.push(`dash ${d.join(',')}`)),
    beginPath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => calls.push(`move ${x},${y}`)),
    lineTo: vi.fn((x: number, y: number) => calls.push(`line ${x},${y}`)),
    stroke: vi.fn(() => calls.push('stroke')),
    lineWidth: 0,
    strokeStyle: '',
    globalAlpha: 1,
  };
  return { mock: mock as unknown as CanvasRenderingContext2D & { globalAlpha: number }, calls };
};

const link = (pending: boolean, dimmed = false): FarLink => ({
  from: { boardId: 'a', cardId: 'a1' },
  to: { boardId: 'b', cardId: 'b1' },
  pending,
  color: '#123456',
  dimmed,
});
const boards = new Map([
  ['a', drawn('a')],
  ['b', drawn('b')],
]);
// Board b sits far to the right, off the view; both boards' frames follow their live origin.
const origins = new Map([
  ['a', { x: 0, y: 0 }],
  ['b', { x: 100_000, y: 0 }],
]);
const view = { x: 0, y: 0, w: 1000, h: 1000 };
const at = { x: 10, y: 20, zoom: 0.1 };

test('FarLayer strokes a link to a board that is off-screen, a pending one with setLineDash([6, 4])', () => {
  const { mock, calls } = ctx();
  drawLinks(mock, [link(true)], boards, origins, view, at);
  const centre = { x: CARD_W / 2, y: CARD_H / 2 };
  expect(calls).toContain('dash 6,4');
  expect(calls).toContain(`move ${centre.x * 0.1 + 10},${centre.y * 0.1 + 20}`);
  expect(calls).toContain(`line ${(100_000 + centre.x) * 0.1 + 10},${centre.y * 0.1 + 20}`);
  expect(calls).toContain('stroke');
  expect(mock.strokeStyle).toBe('#123456');
  // And leaves the context as it found it for what is drawn after.
  expect(calls.at(-1)).toBe('dash ');
  expect(mock.globalAlpha).toBe(1);
});

test('FarLayer strokes an active link solid, and follows a frame being dragged', () => {
  const first = ctx();
  drawLinks(first.mock, [link(false)], boards, origins, view, at);
  expect(first.calls).toContain('dash ');
  expect(first.calls).not.toContain('dash 6,4');
  const moved = ctx();
  drawLinks(moved.mock, [link(false)], boards, new Map([...origins, ['b', { x: 500, y: 300 }]]), view, at);
  expect(moved.calls).toContain(`line ${(500 + CARD_W / 2) * 0.1 + 10},${(300 + CARD_H / 2) * 0.1 + 20}`);
});

test('FarLayer leaves out a link that never crosses the view, and one whose end is not drawn', () => {
  const away = ctx();
  drawLinks(
    away.mock,
    [link(false)],
    boards,
    new Map([
      ['a', { x: 50_000, y: 0 }],
      ['b', { x: 100_000, y: 0 }],
    ]),
    view,
    at,
  );
  expect(away.calls).not.toContain('stroke');
  const missing = ctx();
  drawLinks(missing.mock, [link(false)], new Map([['a', drawn('a')]]), origins, view, at);
  expect(missing.calls).not.toContain('stroke');
});

test('FarLayer strokes a dimmed link faint, as Mid and Close do', () => {
  const alphas: number[] = [];
  const { mock } = ctx();
  const c = mock as unknown as { stroke: () => void; globalAlpha: number };
  c.stroke = () => alphas.push(c.globalAlpha);
  drawLinks(mock, [link(false, true), link(true, true), link(false)], boards, origins, view, at);
  expect(alphas).toEqual([0.15, 0.15, 1]);
});

test('liveOrigins puts a board being dragged where it is dragged to, and the others where they are placed', () => {
  const placed = [
    { board: { id: 'a' }, frame: { x: 100, y: 200, w: 10, h: 10 }, origin: { x: 110, y: 260 } },
    { board: { id: 'b' }, frame: { x: 500, y: 0, w: 10, h: 10 }, origin: { x: 510, y: 60 } },
  ] as unknown as Parameters<typeof liveOrigins>[0];
  const live = liveOrigins(placed, 'b:530,-20;');
  expect(live.get('a')).toEqual({ x: 110, y: 260, dx: 0, dy: 0 });
  expect(live.get('b')).toEqual({ x: 540, y: 40, dx: 30, dy: -20 });
  expect(liveOrigins(placed, '').get('b')).toEqual({ x: 510, y: 60, dx: 0, dy: 0 });
});

describe('clones', () => {
  const board = { ...makeBoard(), cards: [cardFixture({ id: 'c1', laneId: 'lane-b', x: 10, y: 20 })] };
  const base = { board, collapsed: new Set<string>(), origin: { x: 0, y: 0 }, frame: { x: 0, y: 0, w: 1, h: 1 } };

  test("the Far layer draws clones in their card's colour and placeholders grey, after the cards", () => {
    const clones = [
      { id: 'k1', laneId: 'lane-b', x: 10, y: 20, color: '#00aa00', gone: false },
      { id: 'k2', laneId: 'lane-a', x: 30, y: 40, color: '#00aa00', gone: true },
    ];
    const d = drawnFor({ ...base, clones }, undefined);
    expect(d.tiles.map((t) => t.id)).toEqual(['c1', 'k1', 'k2']);
    const [card, live, gone] = d.tiles;
    expect(live?.color).toBe('#00aa00');
    expect(gone?.color).not.toBe('#00aa00');
    expect(gone?.color).toBe('#b8bec9');
    // A clone sits where a card of its lane at the same place does.
    expect(live?.x).toBe(card?.x);
    expect(live?.y).toBe(card?.y);
  });

  test('the drawing is kept while the board and the clones are the same', () => {
    const clones = [{ id: 'k1', laneId: 'lane-b', x: 10, y: 20, color: '#00aa00', gone: false }];
    const d = drawnFor({ ...base, clones }, undefined);
    expect(drawnFor({ ...base, clones }, d)).toBe(d);
    expect(drawnFor({ ...base, clones: [...clones] }, d)).not.toBe(d);
  });
});

describe('story map', () => {
  const map = (slice: number) => ({
    ...makeBoard(),
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: {}, slice },
    lanes: [{ id: 'story', title: 'Story map', height: 900, valueCards: [] }],
  });
  const collapsed = new Set<string>();
  const base = (board: ReturnType<typeof map>) => ({
    board,
    collapsed,
    origin: { x: 0, y: 0 },
    frame: { x: 0, y: 0, w: 1, h: 1 },
  });

  test('the Far layer draws the slice line across the lane content, at the slot boundary', () => {
    const d = drawnFor(base(map(2)), undefined);
    const { headerWidth, contentWidth } = boardLayout(d.board);
    expect(d.slice).toEqual({ y: sliceY(2), x0: headerWidth, x1: headerWidth + contentWidth });
    const { mock, calls } = ctx();
    drawSlice(mock, d, { x: -1e6, y: -1e6, w: 2e6, h: 2e6 }, { getPropertyValue: () => '' } as never);
    expect(calls).toContain('dash 24,16');
    expect(calls).toContain(`move ${headerWidth},${sliceY(2)}`);
    expect(calls).toContain(`line ${headerWidth + contentWidth},${sliceY(2)}`);
    expect(calls.at(-1)).toBe('dash ');
  });

  test('a board without a story map has no slice, and a line out of the view is not stroked', () => {
    expect(drawnFor(base(makeBoard() as never), undefined).slice).toBeNull();
    const d = drawnFor(base(map(2)), undefined);
    const { mock, calls } = ctx();
    drawSlice(mock, d, { x: 0, y: 5000, w: 100, h: 100 }, { getPropertyValue: () => '' } as never);
    expect(calls).not.toContain('stroke');
  });

  test('the slice is worked out with the drawing, so a moved slice is a new drawing and a same board is the same one', () => {
    const board = map(2);
    const d = drawnFor(base(board), undefined);
    expect(drawnFor(base(board), d)).toBe(d);
    expect(drawnFor(base(map(3)), d)).not.toBe(d);
    expect(drawnFor(base(map(3)), d).slice?.y).toBe(sliceY(3));
  });
});

describe('the Far layer keeps a returning board’s drawing (roll-up levels)', () => {
  const mk = (id: string): FarBoard => ({
    board: { ...makeBoard(), id, cards: [cardFixture({ id: `${id}1` })] },
    collapsed: new Set<string>(),
    origin: { x: 0, y: 0 },
    frame: { x: 0, y: 0, w: 1, h: 1 },
  });
  const [a, b, c] = [mk('a'), mk('b'), mk('c')] as [FarBoard, FarBoard, FarBoard];
  const keep = new Set(['a', 'b', 'c']);

  test('a board dropped for a level and passed again is not re-derived', () => {
    const draw = vi.fn(drawnFor);
    const first = deriveDrawn([a, b, c], new Map(), keep, draw);
    // A level replaces b and c: only a is passed.
    const during = deriveDrawn([a], first.cache, keep, draw);
    expect(during.drawn.size).toBe(1);
    draw.mockClear();
    // The level is left: b and c return with the inputs they had.
    const back = deriveDrawn([a, b, c], during.cache, keep, draw);
    for (const id of ['b', 'c']) expect(back.drawn.get(id)).toBe(first.drawn.get(id));
    // Handed their old drawing, which `drawnFor` returns as it is: none is derived again.
    for (const call of draw.mock.calls) expect(call[1]).toBeDefined();
  });

  test('a board that is no longer on the canvas is pruned', () => {
    const first = deriveDrawn([a, b, c], new Map(), keep, drawnFor);
    const during = deriveDrawn([a], first.cache, new Set(['a', 'b']), drawnFor);
    expect([...during.cache.keys()].sort()).toEqual(['a', 'b']);
  });

  test('the drawing holds only the boards passed this time', () => {
    const first = deriveDrawn([a, b, c], new Map(), keep, drawnFor);
    expect([...deriveDrawn([a], first.cache, keep, drawnFor).drawn.keys()]).toEqual(['a']);
  });
});

describe('drawTiles chain marks', () => {
  const tile = (id: string) => ({ id, x: 0, y: 0, color: '#8a94a6', p1: false, mark: null });
  const run = (marks: Parameters<typeof drawTiles>[2]) => {
    const log: string[] = [];
    const g = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      beginPath: () => {},
      roundRect: () => {},
      fill() {
        log.push(`fill ${this.fillStyle} @${this.globalAlpha}`);
      },
      stroke() {
        log.push(`stroke ${this.strokeStyle} @${this.globalAlpha}`);
      },
    };
    drawTiles(g as unknown as CanvasRenderingContext2D, [tile('c')], marks, { x: 0, y: 0, w: 5000, h: 5000 });
    return log;
  };
  const ids = new Set(['c']);
  test('a root gets a red ring, an impacted tile a red tint over its fill', () => {
    expect(run({ roots: ids })).toEqual(['fill #8a94a6 @1', 'stroke #d64545 @1']);
    expect(run({ impacted: ids })).toEqual(['fill #8a94a6 @1', 'fill rgba(214, 69, 69, 0.45) @1']);
  });
  test('root wins over impacted', () => {
    expect(run({ roots: ids, impacted: ids })).toEqual(['fill #8a94a6 @1', 'stroke #d64545 @1']);
  });
  test('a dimmed tile is faint with no mark, a hidden one is not drawn', () => {
    expect(run({ roots: ids, impacted: ids, dimmed: ids })).toEqual(['fill #8a94a6 @0.15']);
    expect(run({ roots: ids, hidden: ids })).toEqual([]);
  });
});
