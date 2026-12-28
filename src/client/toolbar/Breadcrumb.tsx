import { useContext } from 'react';
import type { CanvasSummary } from '../../shared/canvas';
import type { Id } from '../../shared/types';
import { ContextMenuContext } from '../interaction/ContextMenu';

const openHref = (href: string) => window.location.assign(href);

/**
 * Where I am: `Overview › <canvas> › <board>`. Overview leads to `/`; the canvas name opens a menu of the other
 * canvases; the board segment is the focused board's title, and a click on it fits the view to that board.
 */
export function Breadcrumb({
  canvasId,
  canvases,
  board,
  onFitBoard,
  go = openHref,
}: {
  canvasId: Id;
  canvases: readonly CanvasSummary[];
  board: { id: Id; title: string } | null;
  onFitBoard: () => void;
  /** Opens a page; the browser's own navigation unless a test watches it. */
  go?: (href: string) => void;
}) {
  const menu = useContext(ContextMenuContext);
  const name = canvases.find((c) => c.id === canvasId)?.name ?? canvasId;
  const others = canvases.filter((c) => c.id !== canvasId);
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb" data-testid="breadcrumb">
      <a href="/" data-testid="breadcrumb-overview">
        Overview
      </a>
      <span className="breadcrumb-sep" aria-hidden="true">
        ›
      </span>
      <button
        type="button"
        className="breadcrumb-canvas"
        data-testid="breadcrumb-canvas"
        aria-haspopup="menu"
        title={others.length ? 'Open another canvas' : name}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu?.open(
            { x: r.left, y: r.bottom + 4 },
            'Canvases',
            others.map((c) => ({
              id: `canvas-${c.id}`,
              label: c.name,
              onSelect: () => go(`/?canvas=${encodeURIComponent(c.id)}`),
            })),
          );
        }}
      >
        {name}
      </button>
      {board && (
        <>
          <span className="breadcrumb-sep" aria-hidden="true">
            ›
          </span>
          <button type="button" className="breadcrumb-board" title="Fit the board (0)" onClick={onFitBoard}>
            <strong title={board.title}>{board.title}</strong>
          </button>
        </>
      )}
    </nav>
  );
}
