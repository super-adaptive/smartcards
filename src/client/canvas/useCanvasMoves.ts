import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { areaAt } from '../../shared/areas';
import { type CanvasCommand, type CanvasDoc, placementOf } from '../../shared/canvas';
import type { BoardFrameSize } from '../../shared/framePlacement';
import type { Actor, Id } from '../../shared/types';
import { errorText } from '../api';
import type { UndoStack } from '../interaction/undo';
import type { useCanvas } from '../live/useCanvas';
import { afterDrops, areaDrop, dropNotice } from './areaDrag';
import type { AreaFlowNode } from './areaNodes';
import type { BoardFrameNode } from './BoardFrame';
import type { CardFlowNode } from './CardNode';
import { frameDrop } from './frameDrag';
import { areaNodeId, frameId } from './nodeIds';
import type { Point } from './scopes';

type FlowNode = CardFlowNode | BoardFrameNode | AreaFlowNode;

/**
 * A frame or an area I let go of, drawn where I dropped it (`x`, `y` on the canvas) until the server has answered;
 * `token` tells the latest drop of it, `command` is what was sent.
 */
export interface MovingAt {
  x: number;
  y: number;
  token: number;
  command: CanvasCommand;
}

const CANVAS_NOTICE_MS = 5000;

/**
 * Moving boards and areas: each drop is one canvas command and one undo step. A drop is checked by the server's own
 * command logic first; a refused one, before sending or by the server, puts the node back and says why.
 */
export function useCanvasMoves({
  doc,
  sizes,
  sendCanvas,
  undo,
  meRef,
  frameNodesRef,
  setFlow,
}: {
  doc: CanvasDoc | null;
  /** The boards as stored (closed lanes collapsed), as the server checks overlaps with. */
  sizes: BoardFrameSize[];
  sendCanvas: ReturnType<typeof useCanvas>['sendCanvas'];
  undo: UndoStack;
  meRef: { current: Actor };
  /** The frame nodes at their canvas positions (before nesting in areas): a refused drop goes back there. */
  frameNodesRef: { current: BoardFrameNode[] };
  setFlow: Dispatch<SetStateAction<{ derived: FlowNode[]; nodes: FlowNode[] }>>;
}): {
  /** By node id (`frame:<board>`, `area:<area>`). */
  moving: ReadonlyMap<string, MovingAt>;
  /** The doc as drawn: the doc with the drops still waiting on the server in. */
  shown: CanvasDoc | null;
  dropFrame(boardId: Id, at: Point): void;
  dropArea(areaId: Id, at: Point): void;
  /** The area a frame dropped with its top-left corner at `at` would join, for the highlight. */
  dropTargetFor(boardId: Id, at: Point): Id | null;
  notice: string | null;
  say(m: string | null): void;
} {
  const [moving, setMoving] = useState<ReadonlyMap<string, MovingAt>>(new Map());
  const [canvasNotice, setCanvasNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!canvasNotice) return;
    const t = setTimeout(() => setCanvasNotice(null), CANVAS_NOTICE_MS);
    return () => clearTimeout(t);
  }, [canvasNotice]);
  const shown = useMemo(
    () =>
      doc
        ? afterDrops(
            doc,
            sizes,
            [...moving.values()].map((m) => m.command),
            meRef.current,
          )
        : null,
    [doc, sizes, moving, meRef],
  );
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const docRef = useRef(doc);
  docRef.current = doc;

  /**
   * Puts a node where the canvas has it (`at`, on the canvas): React Flow held it while it was dragged. A member
   * frame's node position is relative to its area, so `at` is taken from the area the node is a child of. A node being
   * dragged again meanwhile is left to the pointer.
   */
  const settle = useCallback(
    (id: string, at: Point, opts: { unlessDragging?: boolean } = {}) =>
      setFlow((f) => ({
        ...f,
        nodes: f.nodes.map((n) => {
          if (n.id !== id || (opts.unlessDragging && n.dragging)) return n;
          const parent = n.parentId ? shownRef.current?.areas.find((a) => areaNodeId(a.id) === n.parentId) : undefined;
          const position = parent ? { x: at.x - parent.x, y: at.y - parent.y } : { x: at.x, y: at.y };
          return { ...n, position, dragging: false };
        }),
      })),
    [setFlow],
  );

  const moveToken = useRef(0);
  /** Sends a drop that passed; until the answer, the node stays where it was dropped. */
  const send = (id: string, command: CanvasCommand, at: Point, back: () => Point | undefined) => {
    const loose = command.type === 'canvas.placeBoard' && (command.areaId ?? null) === null;
    const token = ++moveToken.current;
    setMoving((m) => new Map(m).set(id, { x: at.x, y: at.y, token, command }));
    settle(id, at);
    setCanvasNotice(null);
    // Tracked until the step is on the stack: an undo meanwhile waits for it.
    void undo
      .track(
        sendCanvas(command, meRef.current).then(
          (entry) => undo.push(entry, { kind: 'canvas' }),
          // Someone else's board or area got there first (or another refusal): the node goes back.
          (e: Error) => {
            setCanvasNotice(dropNotice(errorText(e), { loose }));
            const to = back();
            if (to) settle(id, to, { unlessDragging: true });
          },
        ),
      )
      .finally(() =>
        setMoving((m) => {
          if (m.get(id)?.token !== token) return m;
          const next = new Map(m);
          next.delete(id);
          return next;
        }),
      );
  };

  const dropFrame = (boardId: Id, at: Point) => {
    const result = shown ? frameDrop(shown, sizes, boardId, at, meRef.current) : null;
    if (result === null || 'refused' in result) {
      const drawn = frameNodesRef.current.find((n) => n.data.boardId === boardId)?.position;
      if (drawn) settle(frameId(boardId), drawn);
      if (result) setCanvasNotice(result.refused);
      return;
    }
    if (result.type !== 'canvas.placeBoard') return;
    send(frameId(boardId), result, result, () => {
      const now = docRef.current;
      return now ? placementOf(now, sizes).get(boardId) : undefined;
    });
  };

  const dropArea = (areaId: Id, at: Point) => {
    const result = shown ? areaDrop(shown, sizes, areaId, at, meRef.current) : null;
    const id = areaNodeId(areaId);
    if (result === null || 'refused' in result) {
      const drawn = shown?.areas.find((a) => a.id === areaId);
      if (drawn) settle(id, drawn);
      if (result) setCanvasNotice(result.refused);
      return;
    }
    if (result.type !== 'area.move') return;
    send(id, result, result, () => docRef.current?.areas.find((a) => a.id === areaId));
  };

  const dropTargetFor = (_boardId: Id, at: Point): Id | null => (shown ? (areaAt(shown, at)?.id ?? null) : null);

  return { moving, shown, dropFrame, dropArea, dropTargetFor, notice: canvasNotice, say: setCanvasNotice };
}
