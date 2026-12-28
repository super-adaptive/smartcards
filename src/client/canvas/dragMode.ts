import { useCallback, useSyncExternalStore } from 'react';
import type { Id } from '../../shared/types';

export type DragMode = 'clone' | 'plain';

/**
 * What letting go does right now (M11): with ⌥ held over another board that would take a clone, the drop clones at once;
 * anything else is a plain drag (a drop on the own board, or the drop pop-up over another board).
 */
export function dragMode(
  altKey: boolean,
  overBoardId: Id | null,
  homeBoardId: Id | null,
  wouldClone: boolean,
): DragMode {
  return altKey && overBoardId !== null && overBoardId !== homeBoardId && wouldClone ? 'clone' : 'plain';
}

/**
 * The card nodes that carry the ⌥-drag mark. Each card subscribes to its own id only, so a change of the mark renders
 * the dragged cards and none of the others (a thousand cards subscribe; a change tells only the ones it touches).
 */
class DragCloneMarks {
  private marked = new Set<string>();
  private listeners = new Map<string, Set<() => void>>();

  has(nodeId: string): boolean {
    return this.marked.has(nodeId);
  }

  set(nodeIds: readonly string[]): void {
    const next = new Set(nodeIds);
    const changed = [...this.marked].filter((id) => !next.has(id));
    for (const id of next) if (!this.marked.has(id)) changed.push(id);
    if (changed.length === 0) return;
    this.marked = next;
    for (const id of changed) for (const l of this.listeners.get(id) ?? []) l();
  }

  subscribe(nodeId: string, listener: () => void): () => void {
    const set = this.listeners.get(nodeId) ?? new Set<() => void>();
    this.listeners.set(nodeId, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(nodeId);
    };
  }
}

/** One canvas is shown at a time, so one store of marks serves it. */
export const dragCloneMarks = new DragCloneMarks();

/** Whether the card node `nodeId` is being ⌥-dragged onto a board that will take a clone of it. */
export function useDragCloneMark(nodeId: string): boolean {
  const subscribe = useCallback((l: () => void) => dragCloneMarks.subscribe(nodeId, l), [nodeId]);
  return useSyncExternalStore(subscribe, () => dragCloneMarks.has(nodeId));
}

/**
 * One card drag's ⌥ state (M11). ⌥ is read from each drag event and from Alt's `keydown`/`keyup` while the drag lasts, so
 * pressing or releasing it without moving the pointer flips the mark, and the drop does what the mark showed (`end`).
 * Whether the board under the pointer takes a clone is asked once per board entered, never on every pointer move.
 */
export class AltDrag {
  private alt = false;
  private over: Id | null = null;
  private home: Id | null = null;
  private nodeIds: readonly string[] = [];
  private wouldClone = false;
  private current: DragMode = 'plain';
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Alt') return;
    this.alt = e.type === 'keydown';
    this.update();
  };

  constructor(private readonly wouldCloneOn: (boardId: Id) => boolean) {
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKey, true);
  }

  /** A drag step: the event's ⌥, the dragged card nodes, the board under the pointer and the cards' own board. */
  move(e: { altKey: boolean }, nodeIds: readonly string[], over: Id | null, home: Id | null): void {
    this.alt = e.altKey;
    this.nodeIds = nodeIds;
    if (over !== this.over || home !== this.home) {
      this.over = over;
      this.home = home;
      this.wouldClone = over !== null && over !== home && this.wouldCloneOn(over);
    }
    this.update();
  }

  mode(): DragMode {
    return this.current;
  }

  /** The drag is over: the marks go and the keys are no longer read. Returns what the drop does. */
  end(): DragMode {
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKey, true);
    const was = this.current;
    this.current = 'plain';
    dragCloneMarks.set([]);
    return was;
  }

  private update() {
    this.current = dragMode(this.alt, this.over, this.home, this.wouldClone);
    dragCloneMarks.set(this.current === 'clone' ? this.nodeIds : []);
  }
}
