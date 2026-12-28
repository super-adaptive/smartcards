import type { AreaFlowNode } from './areaNodes';
import type { BoardFrameNode } from './BoardFrame';
import type { CardFlowNode } from './CardNode';

type FlowNode = CardFlowNode | BoardFrameNode | AreaFlowNode;

type Position = FlowNode['position'];

/**
 * Carries React Flow's state (selection, measurements, a drag under way) over to freshly derived nodes. A node being
 * dragged keeps the position React Flow has for it, also when it changed parents meanwhile (a remote change took its
 * frame out of an area, or into one): its position is then converted from the old parent to the new one, so it stays
 * where it is drawn. Parents are areas, top-level nodes, so their positions are on the canvas.
 */
export function reconcile(prev: FlowNode[], next: FlowNode[]): FlowNode[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  let fresh: Map<string, FlowNode> | null = null;
  const dragged = (p: FlowNode, n: FlowNode): Position => {
    if (p.parentId === n.parentId) return p.position;
    fresh ??= new Map(next.map((m) => [m.id, m]));
    const from = p.parentId ? old.get(p.parentId)?.position : undefined;
    const to = n.parentId ? fresh.get(n.parentId)?.position : undefined;
    return {
      x: p.position.x + (from?.x ?? 0) - (to?.x ?? 0),
      y: p.position.y + (from?.y ?? 0) - (to?.y ?? 0),
    };
  };
  const out = next.map((n) => {
    const p = old.get(n.id);
    if (!p) return n;
    // Unchanged since last time: keep the node React Flow already holds (measurements and all).
    if (
      p.data === n.data &&
      p.parentId === n.parentId &&
      p.draggable === n.draggable &&
      p.width === n.width &&
      p.height === n.height &&
      !p.dragging &&
      p.position.x === n.position.x &&
      p.position.y === n.position.y
    )
      return p;
    return {
      ...n,
      measured: p.measured,
      ...(p.selected ? { selected: true } : {}),
      ...(p.dragging ? { position: dragged(p, n), dragging: true } : {}),
    } as FlowNode;
  });
  // Nothing changed for React Flow: hand it the very same array.
  return out.length === prev.length && out.every((n, i) => n === prev[i]) ? prev : out;
}
