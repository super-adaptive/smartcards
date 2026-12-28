import { type KeyboardEvent, useState } from 'react';
import type { CanvasSummary } from '../../shared/canvas';
import { DEFAULT_CANVAS_ID } from '../../shared/canvas';
import { formatStamp } from '../canvas/formatStamp';

/**
 * One canvas on the Overview: its name, how many boards it holds and when it last changed. The whole card opens the
 * canvas; rename (in place: Enter commits, Esc cancels) and Delete are a canvas admin's, and the default canvas is
 * never deleted.
 */
export function CanvasCard({
  canvas,
  canAdmin,
  onOpen,
  onRename,
  onDelete,
}: {
  canvas: CanvasSummary;
  canAdmin: boolean;
  onOpen: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const name = (draft ?? '').trim();
    setDraft(null);
    if (name && name !== canvas.name) onRename(name);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') setDraft(null);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the name inside is a real link for the keyboard
    <article
      className="ov-card"
      data-testid={`canvas-card-${canvas.id}`}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('a, button, input')) onOpen();
      }}
    >
      {draft === null ? (
        <h2>
          <a href={`?canvas=${encodeURIComponent(canvas.id)}`}>{canvas.name}</a>
        </h2>
      ) : (
        <input
          className="ov-rename"
          aria-label={`Canvas name for ${canvas.id}`}
          value={draft}
          // biome-ignore lint/a11y/noAutofocus: the field replaces the name the person just chose to edit
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onBlur={() => setDraft(null)}
        />
      )}
      <p className="ov-meta">
        {canvas.boards} {canvas.boards === 1 ? 'board' : 'boards'}
      </p>
      <p className="ov-meta">{canvas.changedAt ? `Changed ${formatStamp(canvas.changedAt)}` : 'No changes yet'}</p>
      {canAdmin && draft === null && (
        <div className="ov-actions">
          <button type="button" data-testid={`rename-canvas-${canvas.id}`} onClick={() => setDraft(canvas.name)}>
            Rename
          </button>
          {canvas.id !== DEFAULT_CANVAS_ID && (
            <button type="button" data-testid={`delete-canvas-${canvas.id}`} onClick={onDelete}>
              Delete
            </button>
          )}
        </div>
      )}
    </article>
  );
}
