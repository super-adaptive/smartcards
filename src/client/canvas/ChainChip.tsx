import { Panel, useReactFlowStoreApi } from '@xyflow/react';
import { useContext, useEffect, useState } from 'react';
import type { ChainMarks, ChainMode } from '../../shared/chain';
import type { Rect } from '../../shared/layout';
import type { CardRef } from '../../shared/links';
import type { Board, Id } from '../../shared/types';
import { TOOLBAR_BOTTOM } from './boardContexts';
import { CardJumpContext } from './cardJump';
import './ChainChip.css';

/** The board decorator is 28 px tall and docks right under the toolbar; the chip sits below it. */
const DECORATOR_CLEARANCE = 36;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const MODE_NAMES: Record<ChainMode, string> = { full: 'Chain', up: 'Upstream', down: 'Downstream' };

/**
 * `Chain: 7 cards on 3 boards · 1 root block`, with `Upstream` or `Downstream` in place of `Chain` in those modes; the
 * root part is left out without roots.
 */
export function chainLabel(m: Pick<ChainMarks, 'cardCount' | 'cards' | 'rootRefs'> & { mode?: ChainMode }): string {
  const boards = [...m.cards.values()].filter((ids) => ids.size > 0).length;
  const name = MODE_NAMES[m.mode ?? 'full'];
  const head = `${name}: ${plural(m.cardCount, 'card', 'cards')} on ${plural(boards, 'board', 'boards')}`;
  return m.rootRefs.length > 0 ? `${head} · ${plural(m.rootRefs.length, 'root block', 'root blocks')}` : head;
}

/**
 * Root cards in the order the chip visits them: by where their boards sit on the canvas (top, then left; a board
 * without a frame last), then by the card's place in its board.
 */
export function sortRootRefs(
  refs: readonly CardRef[],
  frames: ReadonlyMap<Id, Rect>,
  boards: ReadonlyMap<Id, Board>,
): CardRef[] {
  const positions = new Map<Id, Map<Id, number>>();
  const indexOf = (r: CardRef) => {
    const board = boards.get(r.boardId);
    if (!board) return -1;
    let at = positions.get(r.boardId);
    if (!at) {
      at = new Map(board.cards.map((c, i) => [c.id, i]));
      positions.set(r.boardId, at);
    }
    return at.get(r.cardId) ?? -1;
  };
  return refs
    .map((ref, i) => ({ ref, i, frame: frames.get(ref.boardId), at: indexOf(ref) }))
    .sort((a, b) => {
      if (a.frame && b.frame) {
        if (a.frame.y !== b.frame.y) return a.frame.y - b.frame.y;
        if (a.frame.x !== b.frame.x) return a.frame.x - b.frame.x;
      } else if (a.frame || b.frame) return a.frame ? -1 : 1;
      if (a.ref.boardId !== b.ref.boardId) return a.ref.boardId < b.ref.boardId ? -1 : 1;
      return a.at - b.at || a.i - b.i;
    })
    .map((x) => x.ref);
}

/** A full chain shows the chip from two cards; an upstream or downstream one always, so the mode can be read. */
export const chipShown = (marks: ChainMarks | null): marks is ChainMarks =>
  !!marks && (marks.cardCount >= 2 || (marks.mode !== undefined && marks.mode !== 'full'));

/** The chain of the selected card: how big it is, and a click jumps to its next root block (the chain stays lit). */
export function ChainChip({ marks }: { marks: ChainMarks | null }) {
  const jump = useContext(CardJumpContext);
  const [next, setNext] = useState(0);
  const roots = marks?.rootRefs ?? [];
  const key = roots.map((r) => `${r.boardId}/${r.cardId}`).join(' ');
  // biome-ignore lint/correctness/useExhaustiveDependencies: other roots start the tour again
  useEffect(() => setNext(0), [key]);
  if (!chipShown(marks)) return null;
  const label = chainLabel(marks);
  if (roots.length === 0)
    return (
      <div className="chain-chip" data-testid="chain-chip">
        {label}
      </div>
    );
  return (
    <button
      type="button"
      className="chain-chip chain-chip-button"
      data-testid="chain-chip"
      title="Jump to a root block"
      onClick={() => {
        const at = next % roots.length;
        const target = roots[at];
        if (target) jump(target, { keepSelection: true });
        setNext(at + 1);
      }}
    >
      {label}
    </button>
  );
}

/** Top centre of the pane, under the canvas toolbar and the board decorator that docks there. */
export function ChainChipPanel({ marks }: { marks: ChainMarks | null }) {
  const store = useReactFlowStoreApi().optionsStore;
  const [top, setTop] = useState(TOOLBAR_BOTTOM + DECORATOR_CLEARANCE);
  const shown = chipShown(marks);
  useEffect(() => {
    if (!shown) return;
    const pane = store.getState().domNode;
    if (!pane) return;
    const toolbars = () => [...pane.querySelectorAll<HTMLElement>('[data-canvas-toolbar]')];
    const measure = () => {
      const p = pane.getBoundingClientRect();
      const bottoms = toolbars()
        .map((t) => t.getBoundingClientRect())
        .filter((r) => r.height > 0)
        .map((r) => r.bottom);
      const bottom = bottoms.length > 0 ? Math.round(Math.max(...bottoms) - p.top) : TOOLBAR_BOTTOM;
      setTop(bottom + DECORATOR_CLEARANCE);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    for (const t of toolbars()) ro.observe(t);
    return () => ro.disconnect();
  }, [shown, store]);
  if (!shown) return null;
  return (
    <Panel position="top-center" className="chain-chip-panel" style={{ top, margin: 0 }}>
      <ChainChip marks={marks} />
    </Panel>
  );
}
