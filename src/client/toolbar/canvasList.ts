import { createContext, useEffect, useState } from 'react';
import type { CanvasSummary } from '../../shared/canvas';
import type { Id } from '../../shared/types';
import { fetchCanvases } from '../api';

/** The canvases the breadcrumb lists: loaded once by the canvas view. */
export const CanvasListContext = createContext<CanvasSummary[]>([]);

/** Every canvas, asked for once per open canvas (empty until it arrives, and when it can't be had). */
export function useCanvasList(canvasId: Id): CanvasSummary[] {
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another canvas is the one reason to ask again
  useEffect(() => {
    let live = true;
    fetchCanvases()
      .then((list) => live && setCanvases(list))
      // Without the list the breadcrumb only shows where I am; the canvas itself works on.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [canvasId]);
  return canvases;
}
