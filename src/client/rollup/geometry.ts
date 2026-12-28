import type { Rect } from '../../shared/layout';
import { MIN_ZOOM } from '../canvas/zoom';
import type { Box } from './fit';
import { enterZoom } from './levels';
import { BORDER_PX, ZOOM_STEP } from './panel';

/** An area's title, drawn just above its tile at a fixed size on screen: font and line height, and the gap under it. */
export const AREA_TITLE = { fontPx: 13, lineHeight: 1.25, gapPx: 3 } as const;

/**
 * The most screen px an area's title takes above its tile: drawn at the stepped zoom, which may sit half a step under the
 * zoom, it can be that much larger on screen.
 */
export const AREA_TITLE_PX = (AREA_TITLE.fontPx * AREA_TITLE.lineHeight + AREA_TITLE.gapPx) * Math.sqrt(ZOOM_STEP);

/**
 * The height an area's title takes above its tile, in flow units, at the least zoom a tile is drawn at: what the tiles
 * keep clear for it, at every zoom of the level.
 */
export const AREA_TITLE_BAND = AREA_TITLE_PX / MIN_ZOOM;

/** The area tile for a box of boards: the same area as `base`, 4:3, about the same centre. */
export function areaTileRect(base: Rect): Rect {
  const area = base.w * base.h;
  const w = Math.sqrt((area * 4) / 3);
  const h = Math.sqrt((area * 3) / 4);
  return { x: base.x + base.w / 2 - w / 2, y: base.y + base.h / 2 - h / 2, w, h };
}

/**
 * The zoom a board tile's minimum is measured at: where the board tiles are entered, half a zoom step under (a tile lays
 * out at the stepped zoom), so the minimum layout fits as the level is reached (owner, 2026-11-20: compact tiles over
 * statuses at every zoom of the level).
 */
export const BOARD_TILE_MIN_ZOOM = enterZoom(1) / Math.sqrt(ZOOM_STEP);

/**
 * A board's tile: 4:3 with its frame's surface about the frame's centre (as `areaTileRect`), grown about that centre,
 * still 4:3, until it holds `min` (flow units).
 */
export function boardTileRect(frame: Rect, min: Box): Rect {
  const r = areaTileRect(frame);
  const grow = Math.max(1, min.w / r.w, min.h / r.h);
  if (grow === 1) return r;
  const w = r.w * grow;
  const h = r.h * grow;
  return { x: r.x + r.w / 2 - w / 2, y: r.y + r.h / 2 - h / 2, w, h };
}

export interface TileItem {
  id: string;
  rect: Rect;
  /** A fixed item never changes; the others shrink to keep clear of it. */
  fixed: boolean;
  /**
   * A band just above the rect that must stay clear as well (an area tile's title), in flow units; it keeps its height
   * when the rect shrinks. None by default.
   */
  top?: number;
}

const MAX_PASSES = 100;
const EPS = 1e-9;

/**
 * Takes overlapping tiles apart by shrinking the shrinkable ones about their centres, never below `minScale` of their
 * size (an overlap that remains is accepted). A tile's `top` band counts as part of it: of two stacked tiles, the lower
 * one's band must clear the upper one too. Pairs are visited in input order until nothing changes, so the same input
 * gives the same result.
 */
export function shrinkApart(items: readonly TileItem[], minScale = 0.5): Map<string, Rect> {
  const nodes = items.map((item) => ({
    item,
    hw: item.rect.w / 2,
    hh: item.rect.h / 2,
    cx: item.rect.x + item.rect.w / 2,
    cy: item.rect.y + item.rect.h / 2,
    top: item.top ?? 0,
    scale: 1,
  }));
  type Node = (typeof nodes)[number];

  /** Lowers a node's scale to `target` (not below the minimum); true when it moved. */
  const lower = (n: Node, target: number): boolean => {
    const next = Math.max(minScale, target);
    if (next >= n.scale - EPS) return false;
    n.scale = next;
    return true;
  };

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changed = false;
    nodes.forEach((a, i) => {
      for (const b of nodes.slice(i + 1)) {
        if (a.item.fixed && b.item.fixed) continue;
        const dx = Math.abs(a.cx - b.cx);
        // The vertical room left once the lower tile's band is set aside: the band never shrinks.
        const dy = Math.abs(a.cy - b.cy) - (a.cy <= b.cy ? b.top : a.top);
        const wa = a.hw * a.scale;
        const wb = b.hw * b.scale;
        const ha = a.hh * a.scale;
        const hb = b.hh * b.scale;
        if (dx >= wa + wb - EPS || dy >= ha + hb - EPS) continue;
        if (a.item.fixed || b.item.fixed) {
          // Only the shrinkable one gives way; the gentler axis wins.
          const [s, o] = a.item.fixed ? [b, a] : [a, b];
          const f = Math.max(
            Math.max(0, dx - o.hw * o.scale) / (s.hw * s.scale),
            Math.max(0, dy - o.hh * o.scale) / (s.hh * s.scale),
          );
          if (lower(s, s.scale * f)) changed = true;
        } else {
          const f = Math.max(dx / (wa + wb), dy / (ha + hb));
          const moved = [lower(a, a.scale * f), lower(b, b.scale * f)];
          if (moved.some(Boolean)) changed = true;
        }
      }
    });
    if (!changed) break;
  }

  const out = new Map<string, Rect>();
  for (const n of nodes) {
    const { rect } = n.item;
    out.set(
      n.item.id,
      n.scale === 1
        ? rect
        : { x: n.cx - n.hw * n.scale, y: n.cy - n.hh * n.scale, w: rect.w * n.scale, h: rect.h * n.scale },
    );
  }
  return out;
}

/** The room kept between two tiles pushed apart, in flow units: two borders at the zoom board tiles are entered at. */
export const PUSH_GAP = (2 * BORDER_PX) / BOARD_TILE_MIN_ZOOM;

const PUSH_PASSES = 500;

/**
 * Takes overlapping tiles apart by moving the movable ones, never changing a size (owner, 2026-11-20: board tiles keep
 * at least what their title and status counts need). Each overlapping pair moves apart along the axis that needs the
 * shorter move, to `gap` apart; two movable tiles share the move, a fixed one never moves. A tile's `top` band counts as
 * part of it. Pairs are visited in input order until nothing overlaps (or a pass limit), so the same input gives the same
 * result.
 */
export function pushApart(items: readonly TileItem[], gap = PUSH_GAP): Map<string, Rect> {
  const nodes = items.map((item) => ({ item, x: item.rect.x, y: item.rect.y, top: item.top ?? 0 }));
  for (let pass = 0; pass < PUSH_PASSES; pass++) {
    let moved = false;
    nodes.forEach((a, i) => {
      for (const b of nodes.slice(i + 1)) {
        if (a.item.fixed && b.item.fixed) continue;
        const { w: aw, h: ah } = a.item.rect;
        const { w: bw, h: bh } = b.item.rect;
        // Centres and heights with each tile's band above it.
        const dx = b.x + bw / 2 - (a.x + aw / 2);
        const dy = b.y + (bh - b.top) / 2 - (a.y + (ah - a.top) / 2);
        const px = (aw + bw) / 2 + gap - Math.abs(dx);
        const py = (ah + a.top + bh + b.top) / 2 + gap - Math.abs(dy);
        if (px <= EPS || py <= EPS) continue;
        const alongX = px <= py;
        const sign = (alongX ? dx : dy) < 0 ? -1 : 1;
        const need = alongX ? px : py;
        const [shareA, shareB] = a.item.fixed ? [0, 1] : b.item.fixed ? [1, 0] : [0.5, 0.5];
        if (alongX) {
          a.x -= sign * need * shareA;
          b.x += sign * need * shareB;
        } else {
          a.y -= sign * need * shareA;
          b.y += sign * need * shareB;
        }
        moved = true;
      }
    });
    if (!moved) break;
  }
  return new Map(nodes.map((n) => [n.item.id, { ...n.item.rect, x: n.x, y: n.y }]));
}
