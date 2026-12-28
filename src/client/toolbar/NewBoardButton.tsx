import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BoardTypeId } from '../../shared/boardTypes/api';
import { BRAINSTORM_TYPE } from '../../shared/brainstorm';
import { outlineText } from '../../shared/templates/model';
import type { Board, Id } from '../../shared/types';
import { ApiError, createBoard, errorText, fetchTemplates, slugOf, type TemplateSummary } from '../api';
import { useCanvasAccess } from '../canvas/roles';

/**
 * Makes a board named `title` on a canvas; its id is the name as a slug ("board" for a name with no letters or digits),
 * skipping the ids this view knows are taken, and the next one when the server says an id is taken elsewhere. The
 * creator becomes its board admin. Without `at` the frame goes to the unplaced row.
 */
export async function createNamedBoard(
  title: string,
  canvasId: Id,
  taken: ReadonlySet<Id>,
  at?: { x: number; y: number },
  type?: BoardTypeId,
  template?: Id,
): Promise<Board> {
  const slug = slugOf(title, 'board');
  for (let n = 1, tries = 0; ; n++) {
    const id = n === 1 ? slug : `${slug}-${n}`;
    if (taken.has(id)) continue;
    try {
      return await (template
        ? createBoard(id, title, canvasId, at, type, template)
        : type
          ? createBoard(id, title, canvasId, at, type)
          : at
            ? createBoard(id, title, canvasId, at)
            : createBoard(id, title, canvasId));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || !/already exists/.test(e.message) || ++tries >= 10) throw e;
    }
  }
}

/**
 * The name form of a new board: Enter (or "Create board") makes it, Esc closes the form and goes no further; a
 * refusal is said under the field and the name stays for another try. `type` fixes the board's type (a brainstorm made
 * from the canvas menu); `choose` offers the choice, Board or Brainstorm.
 */
export function NewBoardForm({
  canvasId,
  taken,
  at,
  type: fixedType,
  choose,
  onCreated,
  onClose,
}: {
  canvasId: Id;
  taken: ReadonlySet<Id>;
  at?: { x: number; y: number };
  type?: BoardTypeId;
  choose?: boolean;
  onCreated: (board: Board) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<BoardTypeId | undefined>(undefined);
  const type = fixedType ?? chosen;
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [templateId, setTemplateId] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  // Without the list the form still makes a blank board.
  useEffect(() => {
    let live = true;
    fetchTemplates().then(
      (list) => live && setTemplates(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  // Templates set up a main board; a brainstorm has none.
  const pickable = !type && templates.length > 0;
  const submit = () => {
    const title = name.trim();
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    createNamedBoard(title, canvasId, taken, at, type, pickable && templateId ? templateId : undefined).then(
      (board) => {
        onClose();
        onCreated(board);
      },
      (e: Error) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };
  return (
    <form
      className="new-board-form"
      data-no-shortcuts=""
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      {choose && (
        <fieldset className="new-board-type">
          <legend className="visually-hidden">Board type</legend>
          <label>
            <input type="radio" name="board-type" checked={!type} onChange={() => setChosen(undefined)} /> Board
          </label>
          <label>
            <input
              type="radio"
              name="board-type"
              checked={type === BRAINSTORM_TYPE}
              onChange={() => setChosen(BRAINSTORM_TYPE)}
            />{' '}
            Brainstorm
          </label>
        </fieldset>
      )}
      <input
        ref={input}
        aria-label={type === BRAINSTORM_TYPE ? 'Brainstorm name' : 'Board name'}
        placeholder={type === BRAINSTORM_TYPE ? 'Brainstorm name' : 'Board name'}
        value={name}
        maxLength={200}
        onChange={(e) => setName(e.target.value)}
      />
      {pickable && (
        <select
          className="new-board-template"
          aria-label="Template"
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
        >
          <option value="">Blank</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id} title={outlineText(t.outline)}>
              {t.name}
            </option>
          ))}
        </select>
      )}
      <button type="submit" disabled={busy}>
        {type === BRAINSTORM_TYPE ? 'Create brainstorm' : 'Create board'}
      </button>
      {error && (
        <span role="alert" className="new-board-error">
          {error}
        </span>
      )}
    </form>
  );
}

/** "+ Board", for whoever may create a board on this canvas (`createBoard`): opens the name form under it. */
export function NewBoardButton({
  canvasId,
  taken,
  onCreated,
}: {
  canvasId: Id;
  taken: ReadonlySet<Id>;
  onCreated: (board: Board) => void;
}) {
  const { canCreateBoard } = useCanvasAccess();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  // A press outside the form closes it, as the other toolbar popovers do.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);
  if (!canCreateBoard) return null;
  return (
    <span className="new-board-anchor" ref={anchor}>
      <button
        type="button"
        ref={button}
        data-testid="new-board"
        aria-expanded={open}
        title="Make a board on this canvas"
        onClick={() => setOpen(!open)}
      >
        + Board
      </button>
      {open && (
        <div className="new-board-pop">
          <NewBoardForm
            canvasId={canvasId}
            taken={taken}
            choose
            onCreated={onCreated}
            onClose={() => {
              setOpen(false);
              button.current?.focus();
            }}
          />
        </div>
      )}
    </span>
  );
}

/**
 * The name form of a board made at a point (the canvas menu's "New board here"): it opens at the pointer, over the
 * canvas, and a press outside it or Esc closes it. The frame goes to `at`, in canvas coordinates.
 */
export function NewBoardAtPoint({
  canvasId,
  taken,
  client,
  at,
  type,
  onCreated,
  onClose,
}: {
  canvasId: Id;
  taken: ReadonlySet<Id>;
  /** "New brainstorm here" makes a brainstorm. */
  type?: BoardTypeId;
  /** Where the pointer was, in the window. */
  client: { x: number; y: number };
  at: { x: number; y: number };
  onCreated: (board: Board) => void;
  onClose: () => void;
}) {
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [onClose]);
  // Kept inside the window: the form is 280 px wide and about 40 px tall (more with an error under it).
  const left = Math.max(0, Math.min(client.x, window.innerWidth - 310));
  const top = Math.max(0, Math.min(client.y, window.innerHeight - 90));
  return createPortal(
    <div ref={pop} className="new-board-at" data-testid="new-board-at" style={{ left, top }}>
      <NewBoardForm canvasId={canvasId} taken={taken} at={at} type={type} onCreated={onCreated} onClose={onClose} />
    </div>,
    document.body,
  );
}
