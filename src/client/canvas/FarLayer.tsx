import { type NodesStore, useNodesStore, useViewportStore } from '@xyflow/react';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import {
  boardLayout,
  CARD_H,
  CARD_W,
  COLUMN_HEAD_H,
  cardRect,
  columnBands,
  FRAME_MARGIN,
  FRAME_TITLE_H,
  laneTops,
  type Rect,
} from '../../shared/layout';
import type { Board, Id } from '../../shared/types';
import { sliceY } from '../storyMap/storyMap';
import type { FarClone } from './clones';
import type { FarLink } from './links';
import { frameId } from './nodeIds';

export type { FarLink };

export interface FarRelation {
  from: Id;
  to: Id;
}

/** One board as the Far layer draws it: what FarLayer took for one board, plus where its frame is on the canvas. */
export interface FarBoard {
  board: Board;
  /** Relations to draw as straight lines between card centres (already filtered to the visible ones). */
  relations?: FarRelation[];
  /** Cards filtered out; drawn faint. */
  dimmedCardIds?: ReadonlySet<Id>;
  /** The whole board is dimmed; drawn at the filter's faint alpha. */
  dimmed?: boolean;
  /** Cards filtered out in hide mode; not drawn. */
  hiddenCardIds?: ReadonlySet<Id>;
  /** Lanes drawn collapsed (closed, not celebrating, not unfolded by this viewer). */
  collapsed: ReadonlySet<Id>;
  /** Cards changed since the baseline; a small blue corner on the tile. */
  changedCardIds?: ReadonlySet<Id>;
  /** Cards that just turned Done; their tile flashes white (the far look of the done pop). */
  flashCardIds?: ReadonlySet<Id>;
  /** Cards someone else has open or is working on; a violet ring round the tile (drawn here, no DOM). */
  presenceCardIds?: ReadonlySet<Id>;
  /** Chain roots (a red ring) and impacted cards (a red tint); a hidden or dimmed card shows neither. */
  rootCardIds?: ReadonlySet<Id>;
  impactedCardIds?: ReadonlySet<Id>;
  /** A colour per card from its card type, drawn as a marker on the tile (computed outside this draw loop). */
  typeColors?: ReadonlyMap<Id, string>;
  /** Linked clones, drawn after the cards (memoised on the views, not worked out here). */
  clones?: readonly FarClone[];
  /** The canvas point of board point (0, 0). */
  origin: { x: number; y: number };
  /** The board's frame on the canvas, as placed. */
  frame: Rect;
}

interface Tile {
  id: Id;
  x: number;
  y: number;
  color: string;
  /** Priority 1: a red corner mark top-right (the changed marker then moves top-left). */
  p1: boolean;
  /** The card type's marker colour, if it supplies one. */
  mark: string | null;
}

/** What is worked out once per board change, not on every frame of a pan. */
export interface Drawn {
  board: Board;
  collapsed: ReadonlySet<Id>;
  typeColors: ReadonlyMap<Id, string> | undefined;
  clones: readonly FarClone[] | undefined;
  hasRelations: boolean;
  tops: ReturnType<typeof laneTops>;
  tiles: Tile[];
  /** A story map's slice line, as lane-relative points (`y` from the top of the board); null on any other board. */
  slice: { y: number; x0: number; x1: number } | null;
  /** Card centres, worked out when a relation or a link needs them. */
  centres: Map<Id, { x: number; y: number }> | null;
}

/** A clone whose card is gone. */
const GONE_COLOR = '#b8bec9';
const NO_RELATIONS: FarRelation[] = [];
const NO_LINKS: FarLink[] = [];
const FILTERED_ALPHA = 0.15;
/** Frame titles are never smaller than this on screen. */
const TITLE_MIN_PX = 14;
const TITLE_PX = 22;

export function drawnFor(b: FarBoard, was: Drawn | undefined): Drawn {
  const hasRelations = (b.relations ?? NO_RELATIONS).length > 0;
  if (
    was &&
    was.board === b.board &&
    was.collapsed === b.collapsed &&
    was.typeColors === b.typeColors &&
    was.clones === b.clones &&
    was.hasRelations === hasRelations
  )
    return was;
  const { board, collapsed, typeColors, clones } = b;
  const tops = laneTops(board, collapsed);
  const colors = new Map(board.statuses.map((s) => [s.id, s.color]));
  const layout = boardLayout(board);
  const tiles = board.cards.map((card) => {
    const r = cardRect(card, tops, layout);
    return {
      id: card.id,
      x: r.x,
      y: r.y,
      color: colors.get(card.statusId) ?? '#8a94a6',
      p1: card.priority === 1,
      mark: typeColors?.get(card.id) ?? null,
    };
  });
  // A clone is a tile like a card, drawn after them; one whose card is gone is grey.
  for (const k of clones ?? []) {
    const top = tops.get(k.laneId)?.top ?? 0;
    tiles.push({
      id: k.id,
      x: layout.headerWidth + k.x,
      y: top + k.y,
      color: k.gone ? GONE_COLOR : k.color,
      p1: false,
      mark: null,
    });
  }
  const first = board.lanes[0];
  const slice =
    board.storyMap && first
      ? {
          y: (tops.get(first.id)?.top ?? 0) + sliceY(board.storyMap.slice),
          x0: layout.headerWidth,
          x1: layout.headerWidth + layout.contentWidth,
        }
      : null;
  return { board, collapsed, typeColors, clones, hasRelations, tops, tiles, slice, centres: null };
}

/**
 * The drawings for `boards`, and the cache to hand back next time. A board not passed now keeps its entry while it is
 * in `keep` (a roll-up level replaces boards and then returns them: each would otherwise be worked out again); without
 * `keep` only the boards passed are kept. `drawn` holds only the boards passed.
 */
export function deriveDrawn(
  boards: readonly FarBoard[],
  cache: ReadonlyMap<Id, Drawn>,
  keep: ReadonlySet<Id> | undefined,
  draw: typeof drawnFor = drawnFor,
): { drawn: Map<Id, Drawn>; cache: Map<Id, Drawn> } {
  const drawn = new Map<Id, Drawn>();
  for (const b of boards) drawn.set(b.board.id, draw(b, cache.get(b.board.id)));
  const next = new Map<Id, Drawn>(drawn);
  if (keep) for (const [id, d] of cache) if (keep.has(id) && !next.has(id)) next.set(id, d);
  return { drawn, cache: next };
}

/** The card centres of a board's tiles, made on first use and kept with the board's drawing. */
function centresOf(d: Drawn): Map<Id, { x: number; y: number }> {
  d.centres ??= new Map(d.tiles.map((t) => [t.id, { x: t.x + CARD_W / 2, y: t.y + CARD_H / 2 }]));
  return d.centres;
}

const NOT_MOVED = { dx: 0, dy: 0 };

/**
 * Where each board's card (0, 0) is on the canvas now (`x`, `y`) and how far its frame is from where it was placed
 * (`dx`, `dy`), for every board: a frame being dragged (listed in `moved`, see `framePositions`) is where it is dragged
 * to. Links need it for boards that are off-screen too.
 */
export function liveOrigins(
  boards: readonly Pick<FarBoard, 'board' | 'frame' | 'origin'>[],
  moved: string,
): Map<Id, { x: number; y: number; dx: number; dy: number }> {
  const at = new Map(
    moved
      .split(';')
      .filter(Boolean)
      .map((part) => {
        const [id = '', xy = ''] = part.split(':');
        const [x, y] = xy.split(',').map(Number);
        return [id, { x: x ?? 0, y: y ?? 0 }] as const;
      }),
  );
  const out = new Map<Id, { x: number; y: number; dx: number; dy: number }>();
  for (const b of boards) {
    const p = at.get(b.board.id);
    const dx = p ? p.x - b.frame.x : 0;
    const dy = p ? p.y - b.frame.y : 0;
    out.set(b.board.id, { x: b.origin.x + dx, y: b.origin.y + dy, dx, dy });
  }
  return out;
}

/**
 * Where each board's frame is while React Flow holds it somewhere else than placed: the frame, or the area it is a child
 * of, being dragged. A child's absolute position follows its parent, so the Far drawing follows an area drag too.
 */
function framePositions(s: NodesStore, boards: FarBoard[]): string {
  let key = '';
  for (const b of boards) {
    const p = s.nodeLookup.get(frameId(b.board.id))?.internals.positionAbsolute;
    if (p && (p.x !== b.frame.x || p.y !== b.frame.y)) key += `${b.board.id}:${p.x},${p.y};`;
  }
  return key;
}

/**
 * Far zoom: every board's frame and title, lane bands, relations and every card as a status-coloured tile on one
 * canvas, instead of one DOM node per card. Boards whose frame is off-screen are skipped. Sized to the pane at
 * devicePixelRatio, redrawn on the next animation frame after any change. Lane colours come from the same CSS
 * variables as LaneLayer, so the switch between looks does not jump.
 */
export function FarLayer({
  boards,
  links = NO_LINKS,
  keep,
}: {
  boards: FarBoard[];
  links?: FarLink[];
  /** The canvas's board ids: a drawing is kept for any of them that is not passed now (a roll-up level replaced it). */
  keep?: ReadonlySet<Id>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [tx, ty, zoom] = useViewportStore((s) => s.transform);
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const moved = useNodesStore(useCallback((s: NodesStore) => framePositions(s, boards), [boards]));
  const cache = useRef(new Map<Id, Drawn>());
  const drawn = useMemo(() => {
    const out = deriveDrawn(boards, cache.current, keep);
    cache.current = out.cache;
    return out.drawn;
  }, [boards, keep]);

  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const frame = requestAnimationFrame(() => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const pxW = Math.max(1, Math.round(width * dpr));
      const pxH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pxW, pxH);
      const view = { x: -tx / zoom, y: -ty / zoom, w: width / zoom, h: height / zoom };
      const css = getComputedStyle(canvas);
      const live = liveOrigins(boards, moved);
      for (const b of boards) {
        const d = drawn.get(b.board.id);
        if (!d) continue;
        const { dx, dy } = live.get(b.board.id) ?? NOT_MOVED;
        const f = { x: b.frame.x + dx, y: b.frame.y + dy, w: b.frame.w, h: b.frame.h };
        if (!overlaps(view, f.x, f.y, f.w, f.h)) continue;
        ctx.globalAlpha = b.dimmed ? FILTERED_ALPHA : 1;
        ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * tx, dpr * ty);
        drawFrame(ctx, b.board.title, f, zoom, css);
        const ox = b.origin.x + dx;
        const oy = b.origin.y + dy;
        ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * (tx + ox * zoom), dpr * (ty + oy * zoom));
        const local = { x: view.x - ox, y: view.y - oy, w: view.w, h: view.h };
        drawLanes(ctx, b.board, d.tops, local, css);
        drawSlice(ctx, d, local, css);
        drawRelations(ctx, b.relations ?? NO_RELATIONS, d.hasRelations ? centresOf(d) : null, zoom);
        drawTiles(
          ctx,
          d.tiles,
          {
            dimmed: b.dimmedCardIds,
            boardDimmed: b.dimmed,
            hidden: b.hiddenCardIds,
            changed: b.changedCardIds,
            flash: b.flashCardIds,
            present: b.presenceCardIds,
            roots: b.rootCardIds,
            impacted: b.impactedCardIds,
          },
          local,
        );
      }
      if (links.length) {
        ctx.globalAlpha = 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawLinks(ctx, links, drawn, live, view, { x: tx, y: ty, zoom });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [boards, links, drawn, moved, tx, ty, zoom, width, height]);

  return <canvas ref={ref} className="far-layer" data-testid="far-canvas" style={{ width, height }} />;
}

/** The frame's outline, and its title in the title bar, never under TITLE_MIN_PX on screen. */
function drawFrame(ctx: CanvasRenderingContext2D, title: string, f: Rect, zoom: number, css: CSSStyleDeclaration) {
  ctx.strokeStyle = getPropertyOr(css, '--line', '#cfd3d9');
  ctx.lineWidth = 1.5 / zoom;
  ctx.strokeRect(f.x, f.y, f.w, f.h);
  const size = Math.max(TITLE_PX, TITLE_MIN_PX / zoom);
  ctx.font = `700 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillStyle = getPropertyOr(css, '--ink', '#1d2330');
  ctx.textBaseline = 'bottom';
  ctx.fillText(title, f.x + FRAME_MARGIN, f.y + FRAME_TITLE_H - 10);
}

export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (view: View, x: number, y: number, w: number, h: number) =>
  x < view.x + view.w && x + w > view.x && y < view.y + view.h && y + h > view.y;

function drawLanes(
  ctx: CanvasRenderingContext2D,
  board: Board,
  tops: ReturnType<typeof laneTops>,
  view: View,
  css: CSSStyleDeclaration,
) {
  const { headerWidth, contentWidth } = boardLayout(board);
  const bandW = headerWidth + contentWidth;
  const even = css.getPropertyValue('--lane-even');
  const odd = css.getPropertyValue('--lane-odd');
  const header = css.getPropertyValue('--lane-header');
  const line = css.getPropertyValue('--line');
  ctx.textBaseline = 'top';
  ctx.font = '700 18px system-ui, -apple-system, "Segoe UI", sans-serif';
  board.lanes.forEach((lane, i) => {
    const t = tops.get(lane.id);
    if (!t || !overlaps(view, 0, t.top, bandW, t.height)) return;
    ctx.fillStyle = i % 2 ? odd : even;
    ctx.fillRect(0, t.top, bandW, t.height);
    ctx.fillStyle = header;
    ctx.fillRect(0, t.top, headerWidth, t.height);
    ctx.fillStyle = line;
    ctx.fillRect(0, t.top, bandW, 1);
    ctx.fillRect(headerWidth - 1, t.top, 1, t.height);
    ctx.fillStyle = getPropertyOr(css, '--ink', '#1d2330');
    ctx.fillText(lane.title, 14, t.top + 12, headerWidth - 29);
  });
  drawColumns(ctx, board, tops, headerWidth, css);
}

/** Column tints through every lane, separators, and the names in the header row (no icons: too small to read here). */
function drawColumns(
  ctx: CanvasRenderingContext2D,
  board: Board,
  tops: ReturnType<typeof laneTops>,
  headerWidth: number,
  css: CSSStyleDeclaration,
) {
  if (board.zones.length === 0) return;
  const total = [...tops.values()].reduce((sum, t) => sum + t.height, 0);
  ctx.font = '700 22px system-ui, -apple-system, "Segoe UI", sans-serif';
  for (const z of columnBands(board)) {
    const left = headerWidth + z.x;
    if (z.color && z.color !== 'none') {
      ctx.fillStyle = css.getPropertyValue(`--tint-${z.color}`);
      ctx.fillRect(left, -COLUMN_HEAD_H, z.width, total + COLUMN_HEAD_H);
    }
    ctx.fillStyle = getPropertyOr(css, '--line', '#cfd3d9');
    ctx.fillRect(left, -COLUMN_HEAD_H, 1, total + COLUMN_HEAD_H);
    ctx.fillStyle = getPropertyOr(css, '--ink', '#1d2330');
    ctx.fillText(z.name, left + 10, -COLUMN_HEAD_H + 10, z.width - 20);
  }
}

/** A story map's slice line: one dashed stroke across the lane content, drawn when the view reaches it. */
export function drawSlice(ctx: CanvasRenderingContext2D, d: Drawn, view: View, css: CSSStyleDeclaration) {
  const s = d.slice;
  if (!s || s.y < view.y || s.y > view.y + view.h || s.x0 > view.x + view.w || s.x1 < view.x) return;
  ctx.strokeStyle = getPropertyOr(css, '--slice', '#2f7d5b');
  ctx.lineWidth = 6;
  ctx.setLineDash([24, 16]);
  ctx.beginPath();
  ctx.moveTo(s.x0, s.y);
  ctx.lineTo(s.x1, s.y);
  ctx.stroke();
  ctx.setLineDash([]);
}

const getPropertyOr = (css: CSSStyleDeclaration, name: string, fallback: string) =>
  css.getPropertyValue(name) || fallback;

function drawRelations(
  ctx: CanvasRenderingContext2D,
  relations: FarRelation[],
  centres: Map<Id, { x: number; y: number }> | null,
  zoom: number,
) {
  if (!centres) return;
  ctx.strokeStyle = '#4b5563';
  ctx.lineWidth = Math.max(2, 1.5 / zoom);
  ctx.beginPath();
  for (const rel of relations) {
    const a = centres.get(rel.from);
    const b = centres.get(rel.to);
    if (!a || !b) continue;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
}

/**
 * Links between cards of two boards, straight between the card centres: solid when active, dashed and faint while
 * waiting. Drawn in screen pixels (so the dashes keep their size at any zoom) from canvas points, whichever boards'
 * frames are on screen; `view` is in canvas coordinates.
 */
export function drawLinks(
  ctx: CanvasRenderingContext2D,
  links: FarLink[],
  drawn: ReadonlyMap<Id, Drawn>,
  origins: ReadonlyMap<Id, { x: number; y: number }>,
  view: View,
  at: { x: number; y: number; zoom: number },
) {
  ctx.lineWidth = 2;
  for (const link of links) {
    const a = endPoint(link.from, drawn, origins);
    const b = endPoint(link.to, drawn, origins);
    if (!a || !b) continue;
    if (!overlaps(view, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y))) continue;
    ctx.strokeStyle = link.color;
    ctx.globalAlpha = link.dimmed ? FILTERED_ALPHA : link.pending ? 0.5 : 1;
    ctx.setLineDash(link.pending ? [6, 4] : []);
    ctx.beginPath();
    ctx.moveTo(a.x * at.zoom + at.x, a.y * at.zoom + at.y);
    ctx.lineTo(b.x * at.zoom + at.x, b.y * at.zoom + at.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

function endPoint(
  ref: { boardId: Id; cardId: Id },
  drawn: ReadonlyMap<Id, Drawn>,
  origins: ReadonlyMap<Id, { x: number; y: number }>,
) {
  const d = drawn.get(ref.boardId);
  const origin = origins.get(ref.boardId);
  const centre = d && origin ? centresOf(d).get(ref.cardId) : undefined;
  return centre && origin ? { x: origin.x + centre.x, y: origin.y + centre.y } : null;
}

interface TileMarks {
  boardDimmed?: boolean;
  dimmed?: ReadonlySet<Id>;
  hidden?: ReadonlySet<Id>;
  changed?: ReadonlySet<Id>;
  flash?: ReadonlySet<Id>;
  present?: ReadonlySet<Id>;
  roots?: ReadonlySet<Id>;
  impacted?: ReadonlySet<Id>;
}

/** The chain colour of the root ring and the impact tint, as at Close and Mid. */
const CHAIN_RED = '#d64545';
const CHAIN_TINT = 'rgba(214, 69, 69, 0.45)';
const CHAIN_RING = 12;

const PRESENCE_VIOLET = '#5a4fcf';
const CHANGED_BLUE = '#2f6fed';
const CORNER = 26;
/** The agreed P1 red, shared with the priority badge. */
const P1_RED = '#b42318';
const P1_CORNER = Math.round(CARD_H * 0.4);
const RADIUS = 12;

/** A right-angled triangle filling one top corner of a tile, following its rounded edge. */
function topCorner(ctx: CanvasRenderingContext2D, tile: Tile, side: 'left' | 'right', size: number) {
  const edge = side === 'right' ? tile.x + CARD_W : tile.x;
  const inward = side === 'right' ? -1 : 1;
  ctx.beginPath();
  ctx.moveTo(edge + inward * size, tile.y);
  ctx.lineTo(edge + inward * RADIUS, tile.y);
  ctx.arcTo(edge, tile.y, edge, tile.y + RADIUS, RADIUS);
  ctx.lineTo(edge, tile.y + size);
  ctx.closePath();
  ctx.fill();
}

export function drawTiles(ctx: CanvasRenderingContext2D, tiles: Tile[], marks: TileMarks, view: View) {
  for (const tile of tiles) {
    if (marks.hidden?.has(tile.id) || !overlaps(view, tile.x, tile.y, CARD_W, CARD_H)) continue;
    const faint = marks.boardDimmed || marks.dimmed?.has(tile.id);
    ctx.globalAlpha = faint ? FILTERED_ALPHA : 1;
    if (marks.flash?.has(tile.id)) {
      ctx.fillStyle = 'rgba(255, 196, 0, 0.9)';
      ctx.beginPath();
      ctx.roundRect(tile.x - 8, tile.y - 8, CARD_W + 16, CARD_H + 16, RADIUS + 8);
      ctx.fill();
    }
    if (marks.present?.has(tile.id)) {
      ctx.fillStyle = PRESENCE_VIOLET;
      ctx.beginPath();
      ctx.roundRect(tile.x - 10, tile.y - 10, CARD_W + 20, CARD_H + 20, RADIUS + 10);
      ctx.fill();
    }
    ctx.fillStyle = tile.color;
    ctx.beginPath();
    ctx.roundRect(tile.x, tile.y, CARD_W, CARD_H, RADIUS);
    ctx.fill();
    if (!faint) {
      if (marks.roots?.has(tile.id)) {
        // Root wins over impacted: a ring just outside the tile.
        ctx.strokeStyle = CHAIN_RED;
        ctx.lineWidth = CHAIN_RING;
        ctx.beginPath();
        const o = CHAIN_RING / 2;
        ctx.roundRect(tile.x - o, tile.y - o, CARD_W + CHAIN_RING, CARD_H + CHAIN_RING, RADIUS + o);
        ctx.stroke();
      } else if (marks.impacted?.has(tile.id)) {
        ctx.fillStyle = CHAIN_TINT;
        ctx.beginPath();
        ctx.roundRect(tile.x, tile.y, CARD_W, CARD_H, RADIUS);
        ctx.fill();
      }
    }
    if (tile.p1) {
      ctx.fillStyle = P1_RED;
      topCorner(ctx, tile, 'right', P1_CORNER);
    }
    if (tile.mark) {
      // The type's marker: a disc with a white rim at the bottom right, large enough to read from far away.
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(tile.x + CARD_W - 36, tile.y + CARD_H - 36, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = tile.mark;
      ctx.beginPath();
      ctx.arc(tile.x + CARD_W - 36, tile.y + CARD_H - 36, 24, 0, Math.PI * 2);
      ctx.fill();
    }
    if (marks.changed?.has(tile.id)) {
      ctx.fillStyle = CHANGED_BLUE;
      topCorner(ctx, tile, tile.p1 ? 'left' : 'right', CORNER);
    }
  }
  ctx.globalAlpha = 1;
}
