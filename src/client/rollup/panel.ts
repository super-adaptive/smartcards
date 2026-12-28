import { useReactFlowStoreApi, useViewportStore } from '@xyflow/react';
import { type RefObject, useLayoutEffect, useMemo } from 'react';
import type { Rect } from '../../shared/layout';
import type { Box } from './fit';

/** Screen px kept clear: the left and right edges, the toolbar above, the zoom controls below. */
const INSET_LEFT = 12;
const INSET_RIGHT = 12;
const INSET_TOP = 56;
const INSET_BOTTOM = 72;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

export interface PanelViewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * Where a tile's box sits: an offset from the tile's top-left corner, in flow units, that keeps `box` (flow units, no
 * larger than the tile) inside the tile. A tile that fits in the pane (inside its insets) is its own box, at its corner,
 * so panning never moves it. A box smaller than its tile (the tile is larger than the pane) follows the pane's inset
 * corner over the tile, and stops at the tile's far edges.
 */
export function panelPlacement(tile: Rect, vp: PanelViewport, box: Box): { dx: number; dy: number } {
  const paneLeft = (INSET_LEFT - vp.x) / vp.zoom;
  const paneTop = (INSET_TOP - vp.y) / vp.zoom;
  return {
    dx: clamp(paneLeft - tile.x, 0, Math.max(0, tile.w - box.w)),
    dy: clamp(paneTop - tile.y, 0, Math.max(0, tile.h - box.h)),
  };
}

/** A tile's border on screen (px); the box is laid out inside it. */
export const BORDER_PX = 3;
/** The zoom a tile is sized for moves in steps of this much, so a zoom sweep renders a tile once per step. */
export const ZOOM_STEP = 1.05;

/**
 * The box a tile lays out in: `min(the tile inside its border, the pane minus its insets)` in screen px at the stepped
 * zoom, which changes (and renders) only on a zoom step or a pane resize. `zoom` is that stepped zoom. The `panel`
 * element is placed with no render as the viewport moves (`panelPlacement`), so a tile larger than the pane keeps its
 * box in view; the caller sizes the element to `box / zoom`.
 */
export function useFitBox(rect: Rect, panel: RefObject<HTMLElement | null>): { zoom: number; box: Box } {
  const step = useViewportStore((s) => Math.round(Math.log(s.transform[2]) / Math.log(ZOOM_STEP)));
  const paneW = useViewportStore((s) => s.width);
  const paneH = useViewportStore((s) => s.height);
  const store = useReactFlowStoreApi().viewportStore;
  const zoom = ZOOM_STEP ** step;
  const box = useMemo(
    () => ({
      w: Math.max(0, Math.min(rect.w * zoom - 2 * BORDER_PX, paneW - INSET_LEFT - INSET_RIGHT)),
      h: Math.max(0, Math.min(rect.h * zoom - 2 * BORDER_PX, paneH - INSET_TOP - INSET_BOTTOM)),
    }),
    [rect.w, rect.h, zoom, paneW, paneH],
  );
  useLayoutEffect(() => {
    // The box is laid out inside the tile's border, so it is placed in the rect within it.
    const b = BORDER_PX / zoom;
    const inner = { x: rect.x + b, y: rect.y + b, w: rect.w - 2 * b, h: rect.h - 2 * b };
    const flowBox = { w: box.w / zoom, h: box.h / zoom };
    const place = (st: { transform: [number, number, number] }) => {
      const el = panel.current;
      if (!el) return;
      const [x, y, z] = st.transform;
      const p = panelPlacement(inner, { x, y, zoom: z }, flowBox);
      el.style.transform = `translate(${p.dx}px, ${p.dy}px)`;
    };
    place(store.getState());
    return store.subscribe(place);
  }, [store, rect, zoom, box, panel]);
  return { zoom, box };
}
