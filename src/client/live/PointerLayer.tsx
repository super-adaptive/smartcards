import { useReactFlow, useReactFlowStoreApi } from '@xyflow/react';
import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { laneTops, type Rect } from '../../shared/layout';
import { fromAnchor, POINTER_INTERVAL_MS, type PointerAnchor, toAnchor } from '../../shared/live';
import type { Board, Id } from '../../shared/types';
import { pointerColor } from './color';
import './PointerLayer.css';
import type { LiveHandle } from './useLive';

interface Props {
  live: LiveHandle | null;
  board: Board;
  /** The lanes this viewer sees folded. */
  closed: ReadonlySet<Id>;
  /** Someone with a card open is on the card, not on the board: no pointer sent, none shown. */
  modalOpen: boolean;
  /** The canvas point of board point (0, 0): pointers are anchored to the board's lanes, drawn on the canvas. */
  origin: { x: number; y: number };
  /** The board's frame on the canvas: my pointer is sent for this board only while it is inside. */
  frame: Rect;
}

const OFFSCREEN_MARGIN = 40;
const sameAnchor = (a: PointerAnchor, b: PointerAnchor) => a.laneId === b.laneId && a.x === b.x && a.dy === b.dy;

const inside = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

/**
 * Other people's pointers on one board, above the canvas. The one `requestAnimationFrame` loop below is the only thing
 * that writes their transform and opacity: React renders the elements when the set of connections changes, and never
 * again for movement, so a pointer can't re-render a card. My own pointer is sent to this board only while it is over
 * the board's frame; leaving the frame (for another board, or empty canvas) tells the board it is gone at once.
 */
function PointerLayerView({ live, board, closed, modalOpen, origin, frame: frameRect }: Props) {
  const rf = useReactFlow();
  const store = useReactFlowStoreApi().viewportStore;
  const rootRef = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const [ids, setIds] = useState<string[]>([]);

  const tops = useMemo(() => laneTops(board, closed), [board, closed]);
  const topsRef = useRef({ tops, closed, origin, frame: frameRect });
  topsRef.current = { tops, closed, origin, frame: frameRect };

  // --- drawing -------------------------------------------------------------------------------------------------
  const frame = useRef<number | null>(null);
  const written = useRef(new Map<string, string>());
  const modalRef = useRef(modalOpen); // while a card is open my own pointer stops being sent
  modalRef.current = modalOpen;

  const draw = useCallback(() => {
    frame.current = null;
    const root = rootRef.current;
    if (!live || !root) return;
    const now = performance.now();
    const { x: vx, y: vy, zoom } = rf.getViewport();
    const { tops, closed, origin: o } = topsRef.current;
    // The pane's size as React Flow measured it (the layer covers the pane): reading the element's own size here
    // would force a layout in the middle of a frame that has just added or removed hundreds of cards.
    const { width, height } = store.getState();
    const resolve = (a: PointerAnchor) => fromAnchor(a, tops, closed);
    let animating = false;
    for (const [id, p] of live.pointers) {
      const el = elements.current.get(id);
      if (p.buffer.active(now)) animating = true;
      if (!el) continue;
      const s = p.buffer.sample(now, resolve);
      let css = 'none';
      if (s) {
        const x = vx + (o.x + s.x) * zoom;
        const y = vy + (o.y + s.y) * zoom;
        if (
          x > -OFFSCREEN_MARGIN &&
          y > -OFFSCREEN_MARGIN &&
          x < width + OFFSCREEN_MARGIN &&
          y < height + OFFSCREEN_MARGIN
        )
          css = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)|${s.opacity.toFixed(3)}`;
      }
      if (written.current.get(id) === css) continue;
      written.current.set(id, css);
      if (css === 'none') {
        el.style.display = 'none';
      } else {
        const [transform = '', opacity = '1'] = css.split('|');
        el.style.display = 'block';
        el.style.transform = transform;
        el.style.opacity = opacity;
      }
    }
    if (animating) frame.current = requestAnimationFrame(draw);
  }, [live, rf, store]);

  const wake = useCallback(() => {
    if (frame.current === null) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  // A new connection mounts; moves, folds and the modal need a frame.
  useEffect(() => {
    if (!live) {
      setIds([]);
      return;
    }
    const sync = () => {
      setIds([...live.pointers.keys()]);
      wake();
    };
    sync();
    return live.onPointersChange(sync);
  }, [live, wake]);

  // Data arriving restarts the loop after it stopped.
  useEffect(() => {
    if (!live) return;
    return live.connection.on('message', (m) => {
      if (m.t === 'pointers' && m.b === live.boardId) wake();
    });
  }, [live, wake]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: folds and board changes move pointers
  useEffect(() => {
    written.current.clear();
    wake();
  }, [tops, closed, ids, wake, origin.x, origin.y]);

  // A pending frame belongs to the `draw` that scheduled it: a new one (another socket) cancels it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on `draw` on purpose
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [draw],
  );

  // --- sending -------------------------------------------------------------------------------------------------
  const lastSent = useRef<PointerAnchor | null>(null);
  const lastSendAt = useRef(0);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const client = useRef<{ x: number; y: number } | null>(null); // the mouse, in client coordinates
  const sentGone = useRef(true);

  const gone = useCallback(() => {
    if (sendTimer.current !== null) clearTimeout(sendTimer.current);
    sendTimer.current = null;
    lastSent.current = null;
    if (!sentGone.current) sentGone.current = live?.connection.send({ t: 'pointerGone', b: live.boardId }) ?? true;
  }, [live]);

  const flush = useCallback(() => {
    sendTimer.current = null;
    if (!live || !client.current || modalRef.current) return;
    const p = rf.screenToFlowPosition(client.current);
    const { origin: o, frame: f, tops } = topsRef.current;
    if (!inside(f, p)) return gone();
    const a = toAnchor({ x: p.x - o.x, y: p.y - o.y }, tops);
    if (!a || (lastSent.current && sameAnchor(a, lastSent.current))) return;
    if (!live.connection.send({ t: 'pointer', b: live.boardId, a, ts: performance.now() })) return;
    lastSent.current = a;
    lastSendAt.current = performance.now();
    sentGone.current = false;
  }, [live, rf, gone]);

  const schedule = useCallback(() => {
    if (sendTimer.current !== null) return;
    const wait = Math.max(0, POINTER_INTERVAL_MS - (performance.now() - lastSendAt.current));
    sendTimer.current = setTimeout(flush, wait);
  }, [flush]);

  useEffect(() => {
    const canvas = rootRef.current?.parentElement;
    if (!live || !canvas) return;
    const onMove = (e: PointerEvent) => {
      client.current = { x: e.clientX, y: e.clientY };
      if (modalRef.current) return;
      // Off this board: gone now, before the board under the pointer sends (it waits for its timer).
      if (!sentGone.current && !inside(topsRef.current.frame, rf.screenToFlowPosition(client.current))) gone();
      else schedule();
    };
    const onLeave = () => {
      client.current = null;
      gone();
    };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    // The viewport moving under a still mouse moves the pointer on the board.
    let transform = store.getState().transform;
    const off = store.subscribe((state) => {
      if (state.transform === transform) return;
      transform = state.transform;
      wake();
      if (client.current && !modalRef.current) schedule();
    });
    // A reconnect starts from nothing: send the next position even if it equals the last.
    const offState = live.connection.on('state', () => {
      lastSent.current = null;
      sentGone.current = true;
    });
    return () => {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      off();
      offState();
      if (sendTimer.current !== null) clearTimeout(sendTimer.current);
      sendTimer.current = null;
    };
  }, [live, store, schedule, gone, wake, rf]);

  // A card opened: hide for the others at once. Closed again: the next move (or the mouse where it is) shows it.
  useEffect(() => {
    if (modalOpen) gone();
    else if (client.current) schedule();
  }, [modalOpen, gone, schedule]);

  // A fold changes where the mouse is on the board.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refold -> re-anchor
  useEffect(() => {
    if (client.current && !modalRef.current) schedule();
  }, [tops, schedule]);

  return (
    <div ref={rootRef} className="live-pointers" data-testid="pointer-layer" data-pointer-count={ids.length}>
      {ids.map((id) => {
        const p = live?.pointers.get(id);
        if (!p) return null;
        return (
          <div
            key={id}
            className="live-pointer"
            data-testid={`pointer-${id}`}
            style={{ '--pointer': pointerColor(p.key) } as CSSProperties}
            ref={(el) => {
              if (el) elements.current.set(id, el);
              else {
                elements.current.delete(id);
                written.current.delete(id);
              }
            }}
          >
            <svg className="live-pointer-arrow" width="18" height="22" viewBox="0 0 18 22" aria-hidden="true">
              <path
                d="M1 1 L1 17 L5.5 13 L9 21 L12 19.7 L8.6 12 L15 12 Z"
                fill="currentColor"
                stroke="#fff"
                strokeWidth="1.5"
              />
            </svg>
            <span className="live-pointer-name">{p.name}</span>
          </div>
        );
      })}
    </div>
  );
}

export const PointerLayer = memo(PointerLayerView);
