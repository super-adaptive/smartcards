import { type NodeProps, useViewportStore } from '@xyflow/react';
import { createContext, memo, useContext, useRef } from 'react';
import { AREA_PADDING, AREA_TITLE_FONT, AREA_TITLE_H, AREA_TITLE_MIN_PX, type Area } from '../../shared/areas';
import type { Id } from '../../shared/types';
import type { AreaFlowNode } from './areaNodes';
import { AreaEditorContext } from './boardContexts';
import { LookBadge } from './columnIcon';
import './AreaNode.css';

/** The canvas's areas by id: an area node's data names its area, and the node reads the rest here. */
export const AreasContext = createContext<ReadonlyMap<Id, Area>>(new Map());

const BADGE_PX = 24;
/** A press that moved further than this (screen px) is a drag, not a click. */
const CLICK_SLOP = 4;

/**
 * An area: a tinted region under its boards, whose frames are its child nodes, and its title band. The title is never
 * under `AREA_TITLE_MIN_PX` on screen: at a zoom where that is taller than the band it stands on the band's bottom and
 * rises above the area, so it never covers a board.
 */
export const AreaNode = memo(function AreaNode({ data, draggable }: NodeProps<AreaFlowNode>) {
  const area = useContext(AreasContext).get(data.areaId);
  const openEditor = useContext(AreaEditorContext);
  // Only a zoom below AREA_TITLE_MIN_PX / AREA_TITLE_FONT changes the size, so most zoom steps render nothing here.
  const fontSize = useViewportStore((s) => Math.max(AREA_TITLE_FONT, AREA_TITLE_MIN_PX / s.transform[2]));
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  if (!area) return null;
  const tint = area.color && area.color !== 'none' ? ` tint-${area.color}` : '';
  return (
    <div className={`area${tint}${data.dropTarget ? ' drop-target' : ''}`} data-testid={`area-${area.id}`}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a deliberate gap: editing an existing area is a pointer gesture (React Flow nodes are focusable but this band has no key handler); "+ Area" is a real button and opens the editor of the area it adds. Listed in the spec's known limitations. */}
      <div
        className={draggable ? 'area-title movable' : 'area-title'}
        style={{ height: AREA_TITLE_H, paddingLeft: AREA_PADDING, paddingRight: AREA_PADDING }}
        title={area.description || undefined}
        onPointerDown={(e) => {
          pressedAt.current = { x: e.clientX, y: e.clientY };
        }}
        // Only a press that stayed put opens the editor: dragging the band moves the area.
        onClick={
          openEditor
            ? (e) => {
                const down = pressedAt.current;
                pressedAt.current = null;
                if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
                openEditor(area.id, e.currentTarget.getBoundingClientRect());
              }
            : undefined
        }
      >
        <LookBadge look={area} size={BADGE_PX} />
        <span className="area-title-text" data-testid={`area-title-${area.id}`} style={{ fontSize }}>
          {area.title}
        </span>
      </div>
    </div>
  );
});
