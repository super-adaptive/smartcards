import { useReactFlowStoreApi, useViewportStore, ViewportPortal } from '@xyflow/react';
import { memo, type PointerEvent, useEffect, useId, useMemo, useState } from 'react';
import type { Rect } from '../../shared/layout';
import { prefersReducedMotion } from '../effects/useCelebrations';
import { ROLLUP_FADE_MS } from './levels';
import { ARROW_FLOW, type LineNames, lineCard, lineEnds, type TileLine } from './lines';
import { ZOOM_STEP } from './panel';

/** Screen px: the stroke, a dot every so often, the gap left at each tile's border, the width that takes the pointer. */
const STROKE_PX = 2.5;
const DOT_EVERY_PX = 6;
const GAP_PX = 6;
const HIT_PX = 14;
/** The arrowhead's floor on screen, px. */
const ARROW_MIN_PX = 3;

/** The lines of one level, with the tile rects they were drawn between. */
interface Layer {
  level: number;
  lines: readonly TileLine[];
  rects: ReadonlyMap<string, Rect>;
}

interface Props {
  /** The level shown: its lines fade in with its tiles, and the last level's fade out with theirs. */
  level: number;
  lines: readonly TileLine[];
  /** The current level's tile rects, by node id. */
  rects: ReadonlyMap<string, Rect>;
  names: LineNames;
}

/**
 * The red dotted lines between tiles that block each other: one SVG in flow units in the viewport (a pan moves it with
 * the canvas and renders nothing), under the tiles and above any area or frame still drawn. Strokes and dots are
 * screen constant at the stepped zoom; arrowheads are flow units with a screen floor. Hovering a line shows who blocks
 * whom; a line has no click action.
 */
export const BlockingLines = memo(function BlockingLines({ level, lines, rects, names }: Props) {
  // Once per zoom step, as the tiles do, never per frame of a zoom.
  const step = useViewportStore((s) => Math.round(Math.log(s.transform[2]) / Math.log(ZOOM_STEP)));
  const zoom = ZOOM_STEP ** step;
  const store = useReactFlowStoreApi().optionsStore;

  // One object while the lines and their rects stay: the layer works its paths out again only then, or on a zoom step.
  const current = useMemo<Layer>(() => ({ level, lines, rects }), [level, lines, rects]);
  // A level change keeps the lines of the level left for the fade, as the tiles do.
  const [seen, setSeen] = useState<Layer>(current);
  const [leaving, setLeaving] = useState<Layer | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  if (seen !== current) {
    if (seen.level !== level) setLeaving(seen.lines.length > 0 && !prefersReducedMotion() ? seen : null);
    setSeen(current);
    // A hit path that unmounts fires no pointerleave: the hover goes with its level, or with its line.
    if (hover && (seen.level !== level || !lines.some((l) => l.id === hover.id))) setHover(null);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(null), ROLLUP_FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const hovered = hover ? lines.find((l) => l.id === hover.id) : undefined;
  const card = useMemo(() => (hovered ? lineCard(hovered, names) : null), [hovered, names]);
  const enter = (id: string, e: PointerEvent) => {
    const box = store.getState().domNode?.getBoundingClientRect();
    setHover({ id, x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) });
  };
  const leave = () => setHover(null);

  return (
    <>
      <ViewportPortal>
        {leaving && <LinesLayer key={`out-${leaving.level}`} layer={leaving} zoom={zoom} fading="out" />}
        {lines.length > 0 && (
          <LinesLayer key={level} layer={current} zoom={zoom} fading="in" onEnter={enter} onLeave={leave} />
        )}
      </ViewportPortal>
      {card && hover && (
        <div className="rollup-line-card" data-testid="rollup-line-card" style={{ left: hover.x, top: hover.y }}>
          {card.directions.map((d) => (
            <div key={d.title} className="rollup-line-direction">
              <div className="rollup-line-title">{d.title}</div>
              {d.pairs.map((p, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two links may join cards of the same titles; the list is replaced whole
                <div key={i} className="rollup-line-pair">
                  {p}
                </div>
              ))}
              {d.more && <div className="rollup-line-more">{d.more}</div>}
            </div>
          ))}
          {card.notLive.map((n) => (
            <div key={n} className="rollup-line-not-live">
              {n}
            </div>
          ))}
        </div>
      )}
    </>
  );
});

interface LayerProps {
  layer: Layer;
  zoom: number;
  fading: 'in' | 'out';
  onEnter?: (id: string, e: PointerEvent) => void;
  onLeave?: () => void;
}

/** One level's lines in one SVG, sized to the box they span (in flow units) so its hit paths are inside it. */
function LinesLayer({ layer, zoom, fading, onEnter, onLeave }: LayerProps) {
  // A plain id, so `url(#…)` needs no escaping.
  const marker = `rollup-arrow-${useId().replace(/[^\w-]/g, '')}`;
  const arrow = Math.max(ARROW_MIN_PX / zoom, ARROW_FLOW);
  const drawn = useMemo(() => {
    const out: { line: TileLine; d: string }[] = [];
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const line of layer.lines) {
      const a = layer.rects.get(line.a);
      const b = layer.rects.get(line.b);
      if (!a || !b) continue;
      const e = lineEnds(a, b, GAP_PX / zoom);
      out.push({ line, d: `M${e.x1},${e.y1} L${e.x2},${e.y2}` });
      x0 = Math.min(x0, e.x1, e.x2);
      y0 = Math.min(y0, e.y1, e.y2);
      x1 = Math.max(x1, e.x1, e.x2);
      y1 = Math.max(y1, e.y1, e.y2);
    }
    return { out, box: { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) } };
  }, [layer, zoom]);
  if (drawn.out.length === 0) return null;
  const { box } = drawn;
  const url = `url(#${marker})`;
  const live = fading === 'in';
  return (
    <svg
      className={`rollup-lines fading-${fading}`}
      style={{ left: box.x, top: box.y }}
      width={box.w}
      height={box.h}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      aria-hidden="true"
    >
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerUnits="userSpaceOnUse"
          markerWidth={arrow}
          markerHeight={arrow}
          orient="auto-start-reverse"
        >
          <path d="M0,1 L9,5 L0,9 z" />
        </marker>
      </defs>
      {drawn.out.map(({ line, d }) => (
        <g
          key={line.id}
          // The lines fading out are a copy: only the current level's lines carry their test ids.
          data-testid={live ? `rollup-line-${line.id}` : undefined}
          data-waits={line.waits.join(' ')}
          data-count={line.links.length}
        >
          <path
            className="rollup-line"
            d={d}
            strokeWidth={STROKE_PX / zoom}
            strokeDasharray={`${0.1 / zoom} ${DOT_EVERY_PX / zoom}`}
            markerStart={line.waits.includes(line.a) ? url : undefined}
            markerEnd={line.waits.includes(line.b) ? url : undefined}
          />
          {live && (
            <path
              className="rollup-line-hit"
              d={d}
              strokeWidth={HIT_PX / zoom}
              onPointerEnter={(e) => onEnter?.(line.id, e)}
              onPointerLeave={onLeave}
            />
          )}
        </g>
      ))}
    </svg>
  );
}
