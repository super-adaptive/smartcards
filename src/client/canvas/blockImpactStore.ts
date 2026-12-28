import { createContext, useContext, useSyncExternalStore } from 'react';
import { blockImpact } from '../../shared/chain';
import type { CanvasLink } from '../../shared/links';
import type { Board, Id } from '../../shared/types';

const NONE: ReadonlySet<Id> = new Set();

const sameSet = (a: ReadonlySet<Id>, b: ReadonlySet<Id>) => a.size === b.size && [...a].every((id) => b.has(id));

/**
 * The canvas's `blockImpact` for the "Impacted by a block" filter (chain-modes design 4): worked out only when a board
 * asks, once per change of the boards or links, and shared by every board that asks. Each board's set keeps its
 * identity while equal, so a board re-renders only when its own answer changes; a board without the filter never
 * subscribes and never pays for it.
 */
export class BlockImpactStore {
  private boards: readonly Board[] = [];
  private links: readonly CanvasLink[] = [];
  private result: Map<Id, Set<Id>> | null = null;
  private readonly given = new Map<Id, ReadonlySet<Id>>();
  private readonly listeners = new Set<() => void>();
  private stale = false;

  /** New inputs, during render: read at once by the boards rendered after it; `flush` tells the others. */
  update(boards: readonly Board[], links: readonly CanvasLink[]): void {
    if (boards === this.boards && links === this.links) return;
    this.boards = boards;
    this.links = links;
    this.result = null;
    this.stale = true;
  }

  /** After a commit: tells the subscribed boards when the inputs changed. */
  flush(): void {
    if (!this.stale) return;
    this.stale = false;
    for (const l of this.listeners) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** This board's holders and impacted cards (clones under their own ids), the same set while equal. */
  boardSet(boardId: Id): ReadonlySet<Id> {
    if (!this.result) this.result = blockImpact(new Map(this.boards.map((b) => [b.id, b])), this.links);
    const next = this.result.get(boardId) ?? NONE;
    const was = this.given.get(boardId);
    if (was && sameSet(was, next)) return was;
    this.given.set(boardId, next);
    return next;
  }
}

export const BlockImpactContext = createContext<BlockImpactStore | null>(null);

const noSubscribe = () => () => {};
const nothing = () => undefined;

/** The board's blocked set while `on`; undefined (and no work, no subscription) while off or outside a canvas. */
export function useBlockImpact(boardId: Id, on: boolean): ReadonlySet<Id> | undefined {
  const store = useContext(BlockImpactContext);
  const active = on && store ? store : null;
  return useSyncExternalStore(
    active ? active.subscribe : noSubscribe,
    active ? () => active.boardSet(boardId) : nothing,
  );
}
