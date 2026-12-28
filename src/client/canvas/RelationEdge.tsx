import {
  BaseEdge,
  type Edge,
  type EdgeProps,
  type FinalConnectionState,
  getBezierPath,
  Position,
  useReactFlowStoreApi,
} from '@xyflow/react';
import { XYHandle } from '@xyflow/system';
import { useState } from 'react';
import { CARD_W } from '../../shared/layout';
import { edgeLabel } from '../../shared/links';
import type { Id, RelationTypeDef } from '../../shared/types';
import { EdgeLabel, labelPoint } from './EdgeLabel';
import { useLineShown } from './lineReveal';
import { parseNodeId } from './nodeIds';
import { type BoardScope, useBoardScope } from './scopes';

export type RelationEdgeData = {
  boardId: Id;
  type: RelationTypeDef;
  dimmed: boolean;
  /** Where on the line its label sits (0..1; the middle when absent). */
  labelAt?: number;
};
export type RelationFlowEdge = Edge<RelationEdgeData, 'relation'>;

export const DASH: Record<RelationTypeDef['line'], string | undefined> = {
  solid: undefined,
  dashed: '5 3',
  dotted: '1 3',
};

/** A dot's width (styles.css). React Flow gives a line's ends at the dot's outer edge, half of this off the card. */
const DOT_W = 14;

type LineEnds = Pick<EdgeProps, 'sourceX' | 'sourceY' | 'targetX' | 'targetY' | 'sourcePosition' | 'targetPosition'>;

/**
 * React Flow ties a line to the `from` card's right dot and the `to` card's left dot. When the `to` card lies entirely
 * to the left, the line takes the sides that face each other instead, so it does not loop behind both cards and its
 * arrow points the way the relation runs.
 */
export function lineEnds(ends: LineEnds): LineEnds {
  const fromLeft = ends.sourceX - CARD_W - DOT_W;
  const toRight = ends.targetX + CARD_W + DOT_W;
  if (toRight >= fromLeft) return ends;
  return {
    ...ends,
    sourceX: fromLeft,
    targetX: toRight,
    sourcePosition: Position.Left,
    targetPosition: Position.Right,
  };
}

/**
 * A drop of a relation's end (the board's own relation id). Null while the ends can't be moved, and then there is
 * nothing to grab.
 */
export type RelationEndDrop = (
  relationId: Id,
  end: 'from' | 'to',
  e: MouseEvent | TouchEvent,
  state: FinalConnectionState,
) => void;
const endDropOf = (s: BoardScope) => s.endDrop;

/** A grab area is a circle this big, this far out from the card along the line. */
const GRAB_RADIUS = 10;
const outFromCard = (x: number, side: Position) => (side === Position.Left ? x - GRAB_RADIUS : x + GRAB_RADIUS);

/** A relation: coloured and dashed by its type, arrow at the `to` card, faint when outside the focused chain. */
export function RelationEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data,
}: EdgeProps<RelationFlowEdge>) {
  const line = lineEnds({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const [path, labelX, labelY] = getBezierPath(line);
  const type = data?.type;
  const stroke = type?.color ?? '#8a94a6';
  const onEndDrop = useBoardScope(data?.boardId ?? '', endDropOf) ?? null;
  const store = useReactFlowStoreApi();
  const [moving, setMoving] = useState(false);
  const shown = useLineShown(source, target, selected);
  // Like React Flow's own reconnect anchors, whose place can't be set: those stay on the right of `from` and the left of
  // `to`, wherever lineEnds() draws the line. The drag runs from the end that stays, under the handle type of that end.
  const startMove = (e: React.MouseEvent<SVGCircleElement>, end: 'from' | 'to') => {
    if (e.button !== 0 || !onEndDrop) return;
    const s = store.optionsStore.getState();
    const stays =
      end === 'to' ? ({ nodeId: source, type: 'source' } as const) : ({ nodeId: target, type: 'target' } as const);
    XYHandle.onPointerDown(e.nativeEvent, {
      autoPanOnConnect: s.autoPanOnConnect,
      connectionMode: s.connectionMode,
      connectionRadius: s.connectionRadius,
      domNode: s.domNode,
      handleId: null,
      nodeId: stays.nodeId,
      nodeLookup: store.nodesStore.getState().nodeLookup,
      isTarget: stays.type === 'target',
      edgeUpdaterType: stays.type,
      // React Flow 13 keeps no `lib` in its store; its own handles pass 'react'.
      lib: 'react',
      flowId: s.rfId,
      cancelConnection: s.cancelConnection,
      panBy: s.panBy,
      updateConnection: s.updateConnection,
      getTransform: () => store.viewportStore.getState().transform,
      getFromHandle: () => store.connectionStore.getState().connection.fromHandle,
      dragThreshold: s.connectionDragThreshold,
      handleDomNode: e.currentTarget,
      onConnectStart: () => setMoving(true),
      onReconnectEnd: (event, state) => {
        setMoving(false);
        onEndDrop(parseNodeId(id)?.id ?? id, end, event, state);
      },
    });
  };
  if (moving) return null; // the connection line stands in for it until the drop
  if (!shown) return null; // drawn only for a hovered, selected or highlighted card (lineReveal)
  const ends = [
    { end: 'from', side: 'source', x: outFromCard(line.sourceX, line.sourcePosition), y: line.sourceY },
    { end: 'to', side: 'target', x: outFromCard(line.targetX, line.targetPosition), y: line.targetY },
  ] as const;
  return (
    <>
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke,
          strokeWidth: selected ? 3.5 : 2,
          strokeDasharray: type ? DASH[type.line] : undefined,
          opacity: data?.dimmed ? 0.25 : 1,
        }}
      />
      {type && (
        <g style={{ opacity: data?.dimmed ? 0.25 : 1 }}>
          <EdgeLabel
            {...labelPoint({ x: labelX, y: labelY }, line, data?.labelAt)}
            text={edgeLabel(type, false)}
            color={stroke}
            testId={`relation-label-${parseNodeId(id)?.id ?? id}`}
          />
        </g>
      )}
      {onEndDrop &&
        ends.map(({ end, side, x, y }) => (
          <g key={end}>
            <circle className="relation-end" cx={x} cy={y} r={4} style={{ stroke }} />
            {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer gesture; Backspace on a selected line is the keyboard's way */}
            <circle
              className={`relation-grab relation-grab-${side}`}
              cx={x}
              cy={y}
              r={GRAB_RADIUS}
              onMouseDown={(e) => startMove(e, end)}
            />
          </g>
        ))}
    </>
  );
}
