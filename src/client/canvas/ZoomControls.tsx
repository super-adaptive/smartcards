import {
  getViewportForBounds,
  type ReactFlowInstance,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
} from '@xyflow/react';
import { defaultFitViewPadding } from '@xyflow/system';
import { useCallback, useEffect, useRef } from 'react';
import { boardLayout, boardTop, CARD_H, CARD_W, cardRect, laneTops, type Rect } from '../../shared/layout';
import type { Board, Id } from '../../shared/types';
import { prefersReducedMotion } from '../effects/useCelebrations';
import { inNoShortcutsZone, isEditable } from '../interaction/useShortcuts';
import { type FitLevels, type FitPlan, fitTopPx, planFit } from '../rollup/canvasFit';
import { parseNodeId } from './nodeIds';
import {
  boardToFit,
  canvasBounds,
  fitRect,
  type Insets,
  type Lod,
  lodFor,
  nearestLaneId,
  PRESET_ZOOM,
  zoomKeepingCentre,
} from './zoom';

interface Point {
  x: number;
  y: number;
}

const DURATION = 300;
/** Camera moves are instant for people who asked their OS for reduced motion. */
const motion = () => (prefersReducedMotion() ? 0 : DURATION);
/** The fit margin per side: React Flow's own default (5 % of the pane), for every fit the canvas works out itself. */
export const PADDING = defaultFitViewPadding;
const LEVELS: { lod: Lod; label: string }[] = [
  { lod: 'far', label: 'Far' },
  { lod: 'mid', label: 'Mid' },
  { lod: 'close', label: 'Close' },
];

/** The current level of detail, with hysteresis against the previous one. */
export function useLod(): Lod {
  const prev = useRef<Lod>('close');
  return useViewportStore((s) => {
    prev.current = lodFor(s.transform[2], prev.current);
    return prev.current;
  });
}

/** ⇧ + key. Fit board is the 0 key alone (`FIT_BOARD_KEY`): ⇧0 fits the whole canvas. */
const KEY_ACTIONS: Record<string, Lod | 'fit-canvas' | 'fit-lane'> = {
  Digit1: 'far',
  Digit2: 'mid',
  Digit3: 'close',
  Digit0: 'fit-canvas',
  KeyL: 'fit-lane',
};
const FIT_BOARD_KEY = 'Digit0';

const AT_ZERO = { x: 0, y: 0 };

export interface FlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The canvas around a board, for Fit board on another board and Fit canvas. */
export interface CanvasNav {
  /** What Fit canvas fits: what each level draws, and the level shown (`planFit`). */
  fit: FitLevels;
  /** A board's lanes as this viewer draws them, on the canvas; null when the board isn't drawn. */
  lanesOf(boardId: Id): FlowRect | null;
}

/** Fits the view to `rects` (every board's frame and area, for Fit canvas) over `duration` ms; nothing without any. */
export function fitFrames(rf: Pick<ReactFlowInstance, 'fitBounds'>, rects: Iterable<Rect>, duration: number): void {
  const all = canvasBounds([...rects]);
  if (all) void rf.fitBounds({ x: all.x, y: all.y, width: all.w, height: all.h }, { duration, padding: PADDING });
}

/** A canvas with nothing to fit. */
export const NO_FIT: FitLevels = { level: 0, pinned: false, rectsAt: () => [], levelAt: () => 0 };

/**
 * Fit canvas: fits what will be drawn at the zoom it lands on (`planFit` over `nav.fit`) over `duration` ms; nothing
 * without any rect.
 */
export function fitCanvasTo(
  rf: Pick<ReactFlowInstance, 'setViewport'>,
  store: ReturnType<typeof useReactFlowStoreApi>,
  nav: Pick<CanvasNav, 'fit'>,
  duration: number,
): void {
  const { width, height } = store.viewportStore.getState();
  const { minZoom, maxZoom } = store.optionsStore.getState();
  // Fitted into the pane less the band its level keeps free at the top (an area tile's title), then moved below it.
  const viewportFor = (plan: FitPlan) => {
    const all = canvasBounds([...plan.rects]);
    if (!all) return null;
    const ceiling = Math.max(minZoom, Math.min(maxZoom, plan.maxZoom ?? maxZoom));
    const bounds = { x: all.x, y: all.y, width: all.w, height: all.h };
    const top = fitTopPx(plan.level);
    const viewport = getViewportForBounds(bounds, width, height - top, minZoom, ceiling, PADDING);
    return { ...viewport, y: viewport.y + top };
  };
  const viewport = viewportFor(planFit(nav.fit, (plan) => viewportFor(plan)?.zoom ?? null));
  if (viewport) void rf.setViewport(viewport, { duration });
}

/** A board's lanes (the column header row included) on the canvas, with `collapsed` lanes drawn collapsed. */
export function laneBounds(board: Board, collapsed: ReadonlySet<Id>, origin: Point): FlowRect {
  const tops = laneTops(board, collapsed);
  const h = [...tops.values()].reduce((sum, t) => sum + t.height, 0);
  const top = boardTop(board); // the column header row, if any
  return { x: origin.x, y: origin.y + top, width: boardWidth(board), height: h - top };
}

/**
 * The viewport moves behind the zoom buttons, keys and the check-in walk, for one board. `collapsed` is the board's set of
 * lanes drawn collapsed, so fitting frames the lanes as they are shown; `origin` is where the board's point (0, 0) is
 * on the canvas; `nav` is the rest of the canvas. With `minFitZoom` (a canvas with roll-up levels) Fit board and Fit lane
 * land at no lower a zoom, centred on what they fit, so they never land on a tile.
 */
export function useViewportPresets(
  board: Board,
  collapsed: ReadonlySet<Id>,
  origin: Point = AT_ZERO,
  nav?: CanvasNav,
  minFitZoom?: number,
) {
  const { x: ox, y: oy } = origin;
  const rf = useReactFlow();
  const store = useReactFlowStoreApi();

  const setPreset = useCallback(
    (level: Lod) => {
      const { width, height } = store.viewportStore.getState();
      void rf.setViewport(zoomKeepingCentre(rf.getViewport(), { width, height }, PRESET_ZOOM[level]), {
        duration: motion(),
      });
    },
    [rf, store],
  );

  /** Fits `bounds`, no lower than `minFitZoom` when there is one (React Flow's own fit takes no floor). */
  const fitTo = useCallback(
    (bounds: FlowRect) => {
      if (minFitZoom === undefined) return void rf.fitBounds(bounds, { duration: motion(), padding: PADDING });
      const { width, height } = store.viewportStore.getState();
      const { maxZoom } = store.optionsStore.getState();
      const camera = getViewportForBounds(bounds, width, height, minFitZoom, maxZoom, PADDING);
      void rf.setViewport(camera, { duration: motion() });
    },
    [rf, store, minFitZoom],
  );

  /** Fits a board's lanes: this board's, or another one's on the canvas. */
  const fitBoard = useCallback(
    (boardId?: Id) => {
      const own = laneBounds(board, collapsed, { x: ox, y: oy });
      fitTo(boardToFit(board.id, boardId, own, (id) => nav?.lanesOf(id) ?? null));
    },
    [fitTo, board, collapsed, ox, oy, nav],
  );

  /** Fits what the canvas draws: every frame and area, or a roll-up level's tiles. */
  const fitCanvas = useCallback(() => fitCanvasTo(rf, store, nav ?? { fit: NO_FIT }, motion()), [rf, store, nav]);

  /**
   * Fits `laneId`, else the selected card's lane, else the lane under the view centre. With `insets` the lane fits
   * the screen minus them (the check-in walk keeps clear of its bar).
   */
  const fitLane = useCallback(
    (laneId?: Id, insets?: Insets) => {
      const tops = laneTops(board, collapsed);
      const selected = rf.getNodes().find((n) => n.selected && parseNodeId(n.id)?.boardId === board.id);
      const selectedId = selected ? parseNodeId(selected.id)?.id : undefined;
      laneId ??= board.cards.find((c) => c.id === selectedId)?.laneId;
      if (!laneId) {
        const { height, transform } = store.viewportStore.getState();
        const centreY = (height / 2 - transform[1]) / transform[2] - oy;
        laneId = nearestLaneId(
          board.lanes.map((l) => l.id),
          tops,
          centreY,
        );
      }
      const t = laneId ? tops.get(laneId) : undefined;
      if (!t) return;
      const bounds = { x: ox, y: oy + t.top, width: boardWidth(board), height: t.height };
      if (insets) {
        const { width, height } = store.viewportStore.getState();
        const { minZoom, maxZoom } = store.optionsStore.getState();
        void rf.setViewport(fitRect(bounds, { width, height }, insets, { min: minZoom, max: maxZoom }), {
          duration: motion(),
        });
      } else fitTo(bounds);
    },
    [rf, store, fitTo, board, collapsed, ox, oy],
  );

  /** Centres a card at Mid zoom (the check-in look on a big screen) in the screen minus `insets`. */
  const centreCard = useCallback(
    (cardId: Id, insets: Insets = { top: 0, bottom: 0, side: 0 }) => {
      const card = board.cards.find((c) => c.id === cardId);
      if (!card) return;
      const r = cardRect(card, laneTops(board, collapsed), boardLayout(board));
      const { width, height } = store.viewportStore.getState();
      const zoom = PRESET_ZOOM.mid;
      void rf.setViewport(
        {
          x: width / 2 - (ox + r.x + CARD_W / 2) * zoom,
          y: insets.top + (height - insets.top - insets.bottom) / 2 - (oy + r.y + CARD_H / 2) * zoom,
          zoom,
        },
        { duration: motion() },
      );
    },
    [rf, store, board, collapsed, ox, oy],
  );

  return { setPreset, fitBoard, fitCanvas, fitLane, centreCard };
}

/**
 * The zoom buttons and keys, for the focused `board`; the buttons sit in the creation toolbar. Fit board (0) fits the board under the pointer
 * (`boardUnderPointer`), else the focused one; the button always fits the focused one.
 */
export function ZoomControls({
  board,
  collapsed,
  origin,
  nav,
  boardUnderPointer,
  lod,
  disabled,
  walking,
  minFitZoom,
  beforeFit,
}: {
  board: Board;
  collapsed: ReadonlySet<Id>;
  origin: Point;
  nav: CanvasNav;
  boardUnderPointer: () => Id | null;
  lod: Lod;
  disabled?: boolean;
  /** A check-in walk owns the camera: 0 and ⇧0 rest. */
  walking?: boolean;
  /** On a canvas with roll-up levels, the lowest zoom Fit board and Fit lane land at. */
  minFitZoom?: number;
  /** Called with the board Fit board or Fit lane is about to fit: a pinned tile over it is lifted, as a jump does. */
  beforeFit?: (boardId: Id) => void;
}) {
  const presets = useViewportPresets(board, collapsed, origin, nav, minFitZoom);
  const { setPreset, fitCanvas } = presets;
  const before = useRef(beforeFit);
  before.current = beforeFit;
  const fitBoard = useCallback(
    (boardId?: Id) => {
      before.current?.(boardId ?? board.id);
      presets.fitBoard(boardId);
    },
    [presets.fitBoard, board.id],
  );
  const fitLane = useCallback(() => {
    before.current?.(board.id);
    presets.fitLane();
  }, [presets.fitLane, board.id]);
  const under = useRef(boardUnderPointer);
  under.current = boardUnderPointer;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (disabled || e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target) || inNoShortcutsZone(e.target)) return;
      if (!e.shiftKey) {
        if (e.code !== FIT_BOARD_KEY || walking) return;
        e.preventDefault();
        fitBoard(under.current() ?? undefined);
        return;
      }
      const action = KEY_ACTIONS[e.code];
      if (!action || (action === 'fit-canvas' && walking)) return;
      e.preventDefault();
      if (action === 'fit-canvas') fitCanvas();
      else if (action === 'fit-lane') fitLane();
      else setPreset(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPreset, fitBoard, fitCanvas, fitLane, disabled, walking]);

  return (
    <div className="zoom-controls">
      {LEVELS.map(({ lod: level, label }) => (
        <button
          key={level}
          type="button"
          className={lod === level ? 'active' : undefined}
          title={`${label} (⇧${LEVELS.findIndex((l) => l.lod === level) + 1})`}
          onClick={() => setPreset(level)}
        >
          {label}
        </button>
      ))}
      <button type="button" title="Fit board (0)" disabled={walking} onClick={() => fitBoard()}>
        Fit board
      </button>
      <button
        type="button"
        data-testid="fit-canvas"
        title="Fit canvas (⇧0)"
        disabled={walking}
        onClick={() => fitCanvas()}
      >
        Fit canvas
      </button>
      <button type="button" title="Fit lane (⇧L)" onClick={() => fitLane()}>
        Fit lane
      </button>
    </div>
  );
}

/** Lane band width in flow pixels: value column plus the shared content width. */
export function boardWidth(board: Board): number {
  const { headerWidth, contentWidth } = boardLayout(board);
  return headerWidth + contentWidth;
}
