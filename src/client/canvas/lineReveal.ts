import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';

/**
 * Which relation and link lines draw at Mid and Close. Drawing every line clutters the board, so a line shows only
 * when it is wanted: one of its cards is hovered or selected (or is the check-in walk's card), both its cards are in
 * the highlighted chain, or the line itself is selected.
 *
 * Hover lives in this store rather than in React state, so a pointer moving over cards re-renders only the lines that
 * appear or go, never the canvas. A hover lingers for `LINGER_MS` after the pointer leaves its card, and holds while the
 * pointer is on a line, so a line can be reached from its card to be clicked, dragged or opened.
 */
export const LINGER_MS = 400;
export interface LineRevealState {
  /** The card node under the pointer (a React Flow node id). */
  hovered: string | null;
  /** Card nodes whose every line shows: the selected cards and the walk's card. */
  lit: ReadonlySet<string>;
  /** Card nodes of the highlighted chain: a line shows when both its ends are in it. */
  chain: ReadonlySet<string> | null;
}

const NONE: ReadonlySet<string> = new Set();

/** Whether a line between these two card nodes draws. */
export function lineShown(state: LineRevealState, source: string, target: string, selected: boolean): boolean {
  if (selected) return true;
  const { hovered, lit, chain } = state;
  if (hovered !== null && (hovered === source || hovered === target)) return true;
  if (lit.has(source) || lit.has(target)) return true;
  return !!chain && chain.has(source) && chain.has(target);
}

export interface LineReveal {
  get(): LineRevealState;
  subscribe(listener: () => void): () => void;
  hover(nodeId: string | null): void;
  /**
   * The pointer left the hovered card or a line, or is on empty canvas or off it: the hover ends after `LINGER_MS`
   * unless `hold` or `hover` comes first.
   */
  leave(): void;
  /** The pointer is on a line: the hover stays. */
  hold(): void;
  light(lit: ReadonlySet<string>, chain: ReadonlySet<string> | null): void;
}

export function createLineReveal(): LineReveal {
  let state: LineRevealState = { hovered: null, lit: NONE, chain: null };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const set = (next: LineRevealState) => {
    state = next;
    for (const l of listeners) l();
  };
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hover(nodeId) {
      cancel();
      if (nodeId !== state.hovered) set({ ...state, hovered: nodeId });
    },
    leave() {
      // A linger already running is not restarted: the pointer moving over empty canvas does not stretch it.
      if (timer !== undefined || state.hovered === null) return;
      timer = setTimeout(() => {
        timer = undefined;
        set({ ...state, hovered: null });
      }, LINGER_MS);
    },
    hold: cancel,
    light(lit, chain) {
      if (lit !== state.lit || chain !== state.chain) set({ ...state, lit, chain });
    },
  };
}

/** Without a provider (a line drawn on its own, as in unit tests) every line shows. */
export const LineRevealContext = createContext<LineReveal | null>(null);

const always = () => () => {};

/** Whether the line between `source` and `target` draws now. */
export function useLineShown(source: string, target: string, selected: boolean | undefined): boolean {
  const reveal = useContext(LineRevealContext);
  const snapshot = useCallback(
    () => !reveal || lineShown(reveal.get(), source, target, !!selected),
    [reveal, source, target, selected],
  );
  return useSyncExternalStore(reveal?.subscribe ?? always, snapshot);
}
