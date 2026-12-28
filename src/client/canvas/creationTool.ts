import { useCallback, useEffect, useRef, useState } from 'react';

/** What a click on the canvas does: the usual select, or place a card. */
export type CreationTool = 'select' | 'card';

interface ToolState {
  tool: CreationTool;
  /** Kept after a placement (shift-click on the tool); Esc leaves it. */
  sticky: boolean;
}

const SELECT: ToolState = { tool: 'select', sticky: false };

/**
 * The creation toolbar's tool. A plain arm is one-shot: `placed()` returns to Select; a sticky arm stays until
 * `escape()`. While `disabled` (Far zoom, a check-in walk) the tool is Select and arming does nothing.
 */
export function useCreationTool({ disabled }: { disabled: boolean }): {
  tool: CreationTool;
  sticky: boolean;
  arm(tool: CreationTool, sticky: boolean): void;
  placed(): void;
  escape(): boolean;
} {
  const [state, setState] = useState<ToolState>(SELECT);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  // Disabling disarms for good: re-enabling does not bring the tool back.
  useEffect(() => {
    if (disabled) setState(SELECT);
  }, [disabled]);
  const shown = disabled ? SELECT : state;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const arm = useCallback((tool: CreationTool, sticky: boolean) => {
    if (disabledRef.current) return;
    setState(tool === 'select' ? SELECT : { tool, sticky });
  }, []);
  const placed = useCallback(() => setState((s) => (s.sticky ? s : SELECT)), []);
  const disarm = useCallback(() => {
    if (shownRef.current.tool === 'select') return false;
    shownRef.current = SELECT;
    setState(SELECT);
    return true;
  }, []);
  return { tool: shown.tool, sticky: shown.sticky, arm, placed, escape: disarm };
}
