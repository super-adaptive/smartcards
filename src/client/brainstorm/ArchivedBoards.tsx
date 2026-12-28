import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isTheme } from '../../shared/brainstorm';
import type { Actor, Board, Id } from '../../shared/types';
import { type BoardSummary, errorText, fetchArchivedBoards, fetchBoard, sendCommand } from '../api';
import { boardAccess, RolesContext } from '../canvas/roles';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An archived board as it was closed: its stickies and themes by title, nothing to edit (§9: read-only for everyone). */
function ArchivedView({ board }: { board: Board }) {
  return (
    <section
      className="archived-view"
      data-testid={`archived-view-${board.id}`}
      aria-label={`${board.title}, archived`}
    >
      <p className="archived-note">Read-only: this board is archived.</p>
      {board.cards.length === 0 ? (
        <p>Nothing was left on it.</p>
      ) : (
        <ul>
          {board.cards.map((c) => (
            <li key={c.id}>
              {isTheme(c) ? `${c.title} · ${plural(c.gathered?.length ?? 0, 'sticky', 'stickies')}` : c.title}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * "Archived boards" from the canvas menu: a popover (no dialog) listing the canvas's archived boards. Anyone opens one
 * read-only; its board admin restores it with a bare `brainstorm.restore`, which the server answers by placing the board
 * again in a free spot (its old one while free), one commit; the canvas change brings it back for everyone.
 */
export function ArchivedBoards({
  canvasId,
  me,
  client,
  onClose,
}: {
  canvasId: Id;
  me: Actor;
  /** Where the pointer was, in the window. */
  client: { x: number; y: number };
  onClose: () => void;
}) {
  const roles = useContext(RolesContext);
  const [list, setList] = useState<BoardSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Board | null>(null);
  const [busy, setBusy] = useState<Id | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    fetchArchivedBoards(canvasId)
      .then((l) => live && setList(l))
      .catch((e: Error) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [canvasId]);
  useEffect(() => {
    pop.current?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);
  const open = (id: Id) => {
    setError(null);
    fetchBoard(id)
      .then(setOpened)
      .catch((e: Error) => setError(errorText(e)));
  };
  const restore = (id: Id) => {
    setError(null);
    setBusy(id);
    sendCommand(id, { type: 'brainstorm.restore' }, me)
      .then(() => {
        setList((l) => l?.filter((b) => b.id !== id) ?? null);
        if (opened?.id === id) setOpened(null);
      })
      .catch((e: Error) => setError(errorText(e)))
      .finally(() => setBusy(null));
  };
  const left = Math.max(0, Math.min(client.x, window.innerWidth - 380));
  const top = Math.max(0, Math.min(client.y, window.innerHeight - 200));
  return createPortal(
    <div
      ref={pop}
      className="archived-boards"
      role="dialog"
      aria-label="Archived boards"
      tabIndex={-1}
      data-no-shortcuts=""
      data-testid="archived-boards"
      style={{ left, top }}
    >
      <h4>Archived boards</h4>
      {list === null && !error && <p>Loading…</p>}
      {list?.length === 0 && <p>No archived boards on this canvas.</p>}
      {list && list.length > 0 && (
        <ul>
          {list.map((b) => (
            <li key={b.id} data-testid={`archived-board-${b.id}`}>
              <span className="archived-title">{b.title}</span>
              <button type="button" onClick={() => open(b.id)}>
                Open
              </button>
              {boardAccess(roles, b.id).canManageBoard && (
                <button type="button" disabled={busy === b.id} onClick={() => restore(b.id)}>
                  Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {opened && <ArchivedView board={opened} />}
      {error && <p className="error">{error}</p>}
    </div>,
    document.body,
  );
}
