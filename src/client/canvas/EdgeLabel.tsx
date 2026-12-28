import { useViewportStore } from '@xyflow/react';

/** Room between the labels of lines that run between the same two cards, as a fraction of the line. */
const LABEL_STEP = 0.2;

/**
 * Where on each line its label sits, as a fraction of the line from its start (0.5 is the middle). Lines between the
 * same two cards, in either direction, take places spread around the middle by their order of id, measured from the
 * card with the smaller key, so two opposite lines never put their labels on the same spot.
 */
export function labelFractions(
  lines: readonly { id: string; from: string; to: string }[],
): ReadonlyMap<string, number> {
  const groups = new Map<string, { id: string; forward: boolean }[]>();
  for (const { id, from, to } of lines) {
    const forward = from <= to;
    const key = forward ? `${from}\u0000${to}` : `${to}\u0000${from}`;
    const group = groups.get(key);
    if (group) group.push({ id, forward });
    else groups.set(key, [{ id, forward }]);
  }
  const at = new Map<string, number>();
  for (const group of groups.values()) {
    group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    group.forEach(({ id, forward }, i) => {
      const fromSmaller = 0.5 + (i - (group.length - 1) / 2) * LABEL_STEP;
      at.set(id, forward ? fromSmaller : 1 - fromSmaller);
    });
  }
  return at;
}

/** The label's place: the middle of the path, moved along the chord to the line's own fraction. */
export function labelPoint(
  mid: { x: number; y: number },
  line: { sourceX: number; sourceY: number; targetX: number; targetY: number },
  at = 0.5,
) {
  return {
    x: mid.x + (at - 0.5) * (line.targetX - line.sourceX),
    y: mid.y + (at - 0.5) * (line.targetY - line.sourceY),
  };
}

/** The label's size on screen, in pixels, kept up as the view zooms out. */
const LABEL_PX = 11;
const HALO_PX = 4;

/** How many times larger than at full size the label is drawn: whole steps, so only a few zoom changes redraw it. */
export const labelScale = (zoom: number): number => Math.min(4, Math.max(1, Math.ceil(1 / zoom - 0.25)));

/** The words on a line (SVG text, so it is culled and dimmed with its line); a halo keeps it readable over lanes. */
export function EdgeLabel({
  x,
  y,
  text,
  color,
  testId,
}: {
  x: number;
  y: number;
  text: string;
  color: string;
  testId: string;
}) {
  const scale = useViewportStore((s) => labelScale(s.transform[2]));
  return (
    <text
      className="edge-label"
      data-scale={scale}
      style={{ fontSize: LABEL_PX * scale, strokeWidth: HALO_PX * scale }}
      data-testid={testId}
      x={x}
      y={y}
      fill={color}
      textAnchor="middle"
      dominantBaseline="middle"
    >
      {text}
    </text>
  );
}
