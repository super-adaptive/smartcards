import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Area, type AreaPatch, MAX_AREA_DESCRIPTION, MAX_AREA_TITLE } from '../../shared/areas';
import type { CanvasCommand } from '../../shared/canvas';
import type { LookPatch } from '../../shared/columns';
import { LookFields } from './LookFields';

/** The `.column-editor` width. */
const POPOVER_W = 320;

interface Props {
  area: Area;
  /** How many boards are placed in it. */
  members: number;
  anchor: Pick<DOMRect, 'left' | 'bottom'>;
  send: (command: CanvasCommand) => void;
  /** Grows or shrinks the area to its boards exactly (one `area.resize`). */
  onFit: () => void;
  onClose: () => void;
  /** Focus the title with its text selected: a new area is named first. */
  autoFocusTitle?: boolean;
  /** A check-in walk is on: no board or area moves or changes size, so Fit to boards waits. */
  walking?: boolean;
}

/**
 * Popover (not a dialog) to edit one area; the column editor's parts and look. Every change is sent right away as its
 * own command, so ⌘Z undoes each one. Deleting is never refused: the boards stay where they are, outside any area.
 */
export function AreaEditor({ area, members, anchor, send, onFit, onClose, autoFocusTitle, walking }: Props) {
  const [title, setTitle] = useState(area.title);
  const [titleDirty, setTitleDirty] = useState(false);
  const [description, setDescription] = useState(area.description ?? '');
  const [descriptionDirty, setDescriptionDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // The popover's own height, so it can be kept on screen below an anchor near the window's bottom.
  const [height, setHeight] = useState(0);
  // No deps, on purpose: re-measured after every render. It cannot loop, as an equal height bails out of the render.
  useLayoutEffect(() => setHeight(ref.current?.offsetHeight ?? 0));

  useEffect(() => {
    if (!autoFocusTitle) return;
    titleRef.current?.focus();
    titleRef.current?.select();
  }, [autoFocusTitle]);

  // Closing blurs the focused field first, so a title or description being typed is saved, not lost.
  const close = useRef(onClose);
  close.current = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && ref.current?.contains(focused)) focused.blur();
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close.current();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, []);

  // Each edit names only what it changes, so quick edits in a row, or someone else's, never overwrite each other.
  const patch = (changes: AreaPatch | LookPatch) => send({ type: 'area.update', areaId: area.id, patch: changes });
  // A field the viewer has not typed in follows the canvas, so closing never writes back a title someone else changed.
  if (!titleDirty && title !== area.title) setTitle(area.title);
  if (!descriptionDirty && description !== (area.description ?? '')) setDescription(area.description ?? '');
  const saveTitle = () => {
    if (!titleDirty) return;
    setTitleDirty(false);
    const trimmed = title.trim();
    if (!trimmed) setTitle(area.title);
    else if (trimmed !== area.title) patch({ title: trimmed });
  };
  const saveDescription = () => {
    if (!descriptionDirty) return;
    setDescriptionDirty(false);
    const trimmed = description.trim();
    if (trimmed !== (area.description ?? '')) patch({ description: trimmed || null });
  };

  return (
    <section
      ref={ref}
      className="column-editor area-editor"
      aria-label={`Area ${area.title}`}
      data-testid="area-editor"
      style={{
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - POPOVER_W - 8)),
        top: Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - height - 8)),
        maxHeight: window.innerHeight - 16,
        overflowY: 'auto',
      }}
    >
      <label className="column-editor-row">
        <span>Title</span>
        <input
          ref={titleRef}
          value={title}
          aria-label="Area title"
          maxLength={MAX_AREA_TITLE}
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleDirty(true);
          }}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </label>
      <label className="column-editor-row">
        <span>Description</span>
        <textarea
          value={description}
          rows={2}
          aria-label="Area description"
          maxLength={MAX_AREA_DESCRIPTION}
          onChange={(e) => {
            setDescription(e.target.value);
            setDescriptionDirty(true);
          }}
          onBlur={saveDescription}
        />
      </label>
      <LookFields look={area} onPatch={patch} onError={setMessage} />
      <div className="column-editor-actions">
        <button
          type="button"
          data-testid="fit-area"
          disabled={members === 0 || walking}
          title={walking ? 'Boards do not move during a check-in' : 'Make the area fit its boards exactly'}
          onClick={onFit}
        >
          Fit to boards
        </button>
        <span className="column-editor-spacer" />
        <button
          type="button"
          className="column-delete"
          data-testid="delete-area"
          onClick={() => {
            send({ type: 'area.remove', areaId: area.id });
            onClose();
          }}
        >
          Delete area
        </button>
        <button type="button" onClick={() => close.current()}>
          Done
        </button>
      </div>
      {members > 0 && (
        <p className="column-editor-message">{`Its ${members} board${members === 1 ? '' : 's'} stay where they are`}</p>
      )}
      {message && (
        <p className="column-editor-message" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
