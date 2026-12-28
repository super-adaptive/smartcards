import {
  type NodesStore,
  Panel,
  type ReactFlowState,
  useEqualSelector,
  useNodesStore,
  useOptionsStore,
  useReactFlowStoreApi,
  useShallow,
  useViewportStore,
  type ViewportStore,
} from '@xyflow/react';
import { XYMinimap, type XYMinimapInstance } from '@xyflow/system';
import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { CARD_H, CARD_W } from '../../shared/layout';
import type { Id } from '../../shared/types';
import type { CardFlowNode } from './CardNode';
import { areaNodeId, frameId } from './nodeIds';
import { type BoardScope, useBoardScope } from './scopes';
import type { Lod } from './zoom';

const WIDTH = 200;
const HEIGHT = 150;
const OFFSET_SCALE = 5;
const RADIUS = 5;
const UNKNOWN_STATUS = '#8a94a6';
const AREA_OPACITY = 0.35;

type Box = { x: number; y: number; width: number; height: number };
/** What the minimap draws from the nodes store: the frames and areas, where React Flow has them. */
interface Shapes {
  frames: (Box & { boardId: Id })[];
  areas: (Box & { areaId: Id })[];
}

const sameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const sameShapes = (a: Shapes, b: Shapes) =>
  a.frames.length === b.frames.length &&
  a.frames.every((f, i) => f.boardId === b.frames[i]?.boardId && sameBox(f, b.frames[i] as Box)) &&
  a.areas.length === b.areas.length &&
  a.areas.every((r, i) => r.areaId === b.areas[i]?.areaId && sameBox(r, b.areas[i] as Box));
/** The view in flow coordinates and the pane's size, from the viewport store. */
const viewOf = (s: ViewportStore) => {
  const [tx, ty, zoom] = s.transform;
  return {
    view: { x: -tx / zoom, y: -ty / zoom, width: s.width / zoom, height: s.height / zoom },
    flowWidth: s.width,
    flowHeight: s.height,
  };
};
const sameViewport = (a: ReturnType<typeof viewOf>, b: ReturnType<typeof viewOf>) =>
  sameBox(a.view, b.view) && a.flowWidth === b.flowWidth && a.flowHeight === b.flowHeight;
const panZoomOf = (s: ReactFlowState) => ({ panZoom: s.panZoom, translateExtent: s.translateExtent });

const nodesOf = (s: BoardScope) => s.nodes;
const statusesOf = (s: BoardScope) => s.lookups.statuses;
const hiddenOf = (s: BoardScope) => s.decor.hidden;

/**
 * One board's cards, one path per status colour, frame-relative: a board's change redraws a few path strings, and a
 * frame drag moves the group. Cards hidden on the board (a filter, a closed lane) are left out, as React Flow's minimap
 * leaves hidden nodes out; at Far the board draws every card, and so does this.
 */
const FrameCards = memo(function FrameCards({
  boardId,
  x,
  y,
  far,
}: {
  boardId: Id;
  x: number;
  y: number;
  far: boolean;
}) {
  const nodes = useBoardScope(boardId, nodesOf) as CardFlowNode[] | undefined;
  const statuses = useBoardScope(boardId, statusesOf);
  const hidden = useBoardScope(boardId, hiddenOf);
  const paths = useMemo(() => {
    const colour = new Map(statuses?.map((s) => [s.id, s.color]));
    const byFill = new Map<string, string[]>();
    for (const n of nodes ?? []) {
      if (!far && hidden?.has(n.data.card.id)) continue;
      const fill = colour.get(n.data.card.statusId) ?? UNKNOWN_STATUS;
      const d = byFill.get(fill) ?? [];
      d.push(`M${n.position.x} ${n.position.y}h${CARD_W}v${CARD_H}h${-CARD_W}z`);
      byFill.set(fill, d);
    }
    return [...byFill].map(([fill, d]) => ({ fill, d: d.join('') }));
  }, [nodes, statuses, hidden, far]);
  return (
    <g transform={`translate(${x} ${y})`} data-board={boardId}>
      {paths.map(({ fill, d }) => (
        <path key={fill} className="react-flow__minimap-node" d={d} style={{ fill }} />
      ))}
    </g>
  );
});

/**
 * The canvas's minimap: each board's frame and its cards, and the view. React Flow's own minimap keeps a subscription
 * per node and works out the bounds of every node on every change of its store (a pan step, a zoom step, a card
 * measured); with three 1,000-card boards that was most of the cost of swapping between Far and Mid. This one reads
 * the frames only, which hold every card, and draws the cards from the boards. Pan and zoom on it as on React Flow's
 * (the same XYMinimap). A card's rectangle moves when the card is dropped, not while it is dragged. The areas' tints
 * are drawn under the frames, read from React Flow as the frames are, so they follow an area being dragged.
 */
export function CanvasMinimap({
  boardIds,
  areas,
  frameColor,
  lod,
}: {
  boardIds: readonly Id[];
  /** Each area (drawn where its node is) and its tint at full strength. */
  areas: readonly { id: Id; color: string }[];
  frameColor: string;
  lod: Lod;
}) {
  const store = useReactFlowStoreApi().viewportStore;
  const svg = useRef<SVGSVGElement>(null);
  const select = useCallback(
    (s: NodesStore): Shapes => ({
      frames: boardIds.flatMap((boardId) => {
        const n = s.nodeLookup.get(frameId(boardId));
        if (!n || n.hidden) return [];
        const { x, y } = n.internals.positionAbsolute;
        return [{ boardId, x, y, width: n.measured.width ?? n.width ?? 0, height: n.measured.height ?? n.height ?? 0 }];
      }),
      areas: areas.flatMap(({ id: areaId }) => {
        const n = s.nodeLookup.get(areaNodeId(areaId));
        if (!n) return [];
        const { x, y } = n.internals.positionAbsolute;
        return [{ areaId, x, y, width: n.width ?? n.measured.width ?? 0, height: n.height ?? n.measured.height ?? 0 }];
      }),
    }),
    [boardIds, areas],
  );
  const { frames, areas: areaBoxes } = useNodesStore(useEqualSelector(select, sameShapes));
  const { view, flowWidth, flowHeight } = useViewportStore(useEqualSelector(viewOf, sameViewport));
  const { panZoom, translateExtent } = useOptionsStore(useShallow(panZoomOf));

  // The same viewBox arithmetic as React Flow's minimap: the frames, the areas and the view, centred, with a margin.
  let minX = view.x;
  let minY = view.y;
  let maxX = view.x + view.width;
  let maxY = view.y + view.height;
  for (const a of areaBoxes) {
    minX = Math.min(minX, a.x);
    minY = Math.min(minY, a.y);
    maxX = Math.max(maxX, a.x + a.width);
    maxY = Math.max(maxY, a.y + a.height);
  }
  const colorOf = new Map(areas.map((a) => [a.id, a.color]));
  for (const f of frames) {
    minX = Math.min(minX, f.x);
    minY = Math.min(minY, f.y);
    maxX = Math.max(maxX, f.x + f.width);
    maxY = Math.max(maxY, f.y + f.height);
  }
  const bw = maxX - minX;
  const bh = maxY - minY;
  const viewScale = Math.max(bw / WIDTH, bh / HEIGHT);
  const viewWidth = viewScale * WIDTH;
  const viewHeight = viewScale * HEIGHT;
  const offset = OFFSET_SCALE * viewScale;
  const x = minX - (viewWidth - bw) / 2 - offset;
  const y = minY - (viewHeight - bh) / 2 - offset;
  const width = viewWidth + offset * 2;
  const height = viewHeight + offset * 2;

  const viewScaleRef = useRef(0);
  viewScaleRef.current = viewScale;
  const minimap = useRef<XYMinimapInstance | null>(null);
  useEffect(() => {
    if (!svg.current || !panZoom) return;
    const instance = XYMinimap({
      domNode: svg.current,
      panZoom,
      getTransform: () => store.getState().transform,
      getViewScale: () => viewScaleRef.current,
    });
    minimap.current = instance;
    return () => {
      instance.destroy();
      minimap.current = null;
    };
  }, [panZoom, store]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `panZoom` makes a new instance, which needs the settings too
  useEffect(() => {
    minimap.current?.update({ translateExtent, width: flowWidth, height: flowHeight, pannable: true, zoomable: true });
  }, [translateExtent, flowWidth, flowHeight, panZoom]);

  const far = lod === 'far';
  return (
    <Panel position="bottom-right" className="react-flow__minimap" data-testid="rf__minimap">
      <svg
        width={WIDTH}
        height={HEIGHT}
        viewBox={`${x} ${y} ${width} ${height}`}
        className="react-flow__minimap-svg"
        role="img"
        aria-label="Minimap"
        ref={svg}
      >
        {areaBoxes.map((a) => (
          <rect
            key={a.areaId}
            className="minimap-area"
            x={a.x}
            y={a.y}
            rx={RADIUS * 2}
            ry={RADIUS * 2}
            width={a.width}
            height={a.height}
            style={{ fill: colorOf.get(a.areaId), fillOpacity: AREA_OPACITY }}
          />
        ))}
        {frames.map((f) => (
          <rect
            key={f.boardId}
            className="react-flow__minimap-node"
            x={f.x}
            y={f.y}
            rx={RADIUS}
            ry={RADIUS}
            width={f.width}
            height={f.height}
            style={{ fill: frameColor }}
          />
        ))}
        {frames.map((f) => (
          <FrameCards key={f.boardId} boardId={f.boardId} x={f.x} y={f.y} far={far} />
        ))}
        <path
          className="react-flow__minimap-mask"
          d={`M${x - offset},${y - offset}h${width + offset * 2}v${height + offset * 2}h${-width - offset * 2}z
        M${view.x},${view.y}h${view.width}v${view.height}h${-view.width}z`}
          fillRule="evenodd"
          pointerEvents="none"
        />
      </svg>
    </Panel>
  );
}
