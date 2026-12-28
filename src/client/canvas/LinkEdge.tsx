import { BaseEdge, type EdgeProps, getBezierPath } from '@xyflow/react';
import { edgeLabel } from '../../shared/links';
import { EdgeLabel, labelPoint } from './EdgeLabel';
import { useLineShown } from './lineReveal';
import type { LinkFlowEdge } from './links';
import { DASH, lineEnds } from './RelationEdge';

/** A waiting link: dashed whatever its type's line, and faint. */
const PENDING_DASH = '6 4';
const PENDING_OPACITY = 0.5;

/**
 * A link between cards of two boards, drawn like a relation (same path, same arrow): an active one in its type's colour
 * and line, a pending one dashed and faint, either one fainter when it lies outside the focused chain.
 */
export function LinkEdge({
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
}: EdgeProps<LinkFlowEdge>) {
  const line = lineEnds({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const [path, labelX, labelY] = getBezierPath(line);
  const shown = useLineShown(source, target, selected);
  if (!data || !shown) return null; // drawn only for a hovered, selected or highlighted card (lineReveal)
  const { link, type, pending, dimmed } = data;
  return (
    <g className="link-edge" data-testid={`link-edge-${link.id}`} data-pending={pending}>
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke: type.color,
          strokeWidth: selected ? 3.5 : 2,
          strokeDasharray: pending ? PENDING_DASH : DASH[type.line],
          opacity: dimmed ? 0.25 : pending ? PENDING_OPACITY : 1,
        }}
      />
      <g style={{ opacity: dimmed ? 0.25 : pending ? PENDING_OPACITY : 1 }}>
        <EdgeLabel
          {...labelPoint({ x: labelX, y: labelY }, line, data.labelAt)}
          text={edgeLabel(type, pending)}
          color={type.color}
          testId={`link-label-${link.id}`}
        />
      </g>
    </g>
  );
}
