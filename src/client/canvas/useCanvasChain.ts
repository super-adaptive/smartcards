import { useRef } from 'react';
import { type ChainMarks, type ChainMode, chainMarks } from '../../shared/chain';
import { sameValue } from '../../shared/json';
import type { CanvasLink, CardRef } from '../../shared/links';
import type { Board, Id } from '../../shared/types';

interface Last {
  root: string;
  links: readonly CanvasLink[];
  boards: readonly Board[];
  marks: ChainMarks;
}

type Sets = Map<Id, Set<Id>>;

const sameSet = (a: ReadonlySet<Id>, b: ReadonlySet<Id>) => a.size === b.size && [...a].every((id) => b.has(id));

/** `next` with every board's set taken from `was` where the contents are equal; true when the whole map is equal. */
function keepSets(next: Sets, was: Sets): boolean {
  let same = was.size === next.size;
  for (const [boardId, ids] of next) {
    const old = was.get(boardId);
    if (old && sameSet(old, ids)) next.set(boardId, old);
    else same = false;
  }
  return same;
}

/** The new marks with every per-board set kept from `was` while equal, or `was` itself when nothing changed. */
function keepEqual(next: ChainMarks, was: ChainMarks | null): ChainMarks {
  if (!was) return next;
  const cards = keepSets(next.cards, was.cards);
  const roots = keepSets(next.roots, was.roots);
  const impacted = keepSets(next.impacted, was.impacted);
  return cards &&
    roots &&
    impacted &&
    next.mode === was.mode &&
    next.cardCount === was.cardCount &&
    sameValue(next.rootRefs, was.rootRefs)
    ? was
    : next;
}

/**
 * The chain of `root` in `mode` with its root blocks and impacted cards (`chainMarks`), for one board or many; null only
 * without a root, and then it does no work. A lone card is a chain of one: the rest of its board dims as for any
 * chain. With a root it is worked out again when the root, the links or any board changes (a board is a new object
 * after every command; statuses, relations and clones all decide the marks), and the result keeps its identity, and
 * each board's sets theirs, while equal, so unchanged cards don't render again. `boards` is in canvas board order: the
 * order of `rootRefs` follows it.
 */
export function useCanvasChain(
  boards: readonly Board[],
  links: readonly CanvasLink[],
  root: CardRef | null,
  mode: ChainMode = 'full',
): ChainMarks | null {
  const last = useRef<Last | null>(null);
  if (!root) {
    last.current = null;
    return null;
  }
  const key = `${mode}:${root.boardId}/${root.cardId}`;
  const was = last.current;
  if (
    was &&
    was.root === key &&
    was.links === links &&
    was.boards.length === boards.length &&
    was.boards.every((b, i) => b === boards[i])
  )
    return was.marks;
  const next = chainMarks(new Map(boards.map((b) => [b.id, b])), links, root, mode);
  const marks = keepEqual(next, was?.marks ?? null);
  last.current = { root: key, links, boards, marks };
  return marks;
}
