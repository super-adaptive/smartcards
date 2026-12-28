// "Import document…" (#54): paste or upload Markdown, choose what sub-headings become and which table column is which,
// preview the board it builds (a dry run on the server), then confirm to apply exactly that: one change, one undo.

import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { COLUMN_ROLES, type ColumnRole, type Columns, type Subheadings } from '../../shared/documentImport';
import type { Command } from '../../shared/types';
import { errorText, type ImportAnswer, type ImportTarget, importDocument } from '../api';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import '../settings/BoardSettings.css';
import './ImportDocument.css';

const ROLE_LABELS: Record<ColumnRole, string> = {
  key: 'Key',
  title: 'Title',
  description: 'Description',
  status: 'Status',
  link: 'Link',
  after: 'After (needs)',
};
const NONE = '';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** One line per part of the plan: lanes, goals or groups, cards and relations. */
function Summary({ plan }: { plan: ImportAnswer }) {
  const newLanes = plan.lanes.filter((l) => l.new).length;
  const goals = plan.goals ?? [];
  const newGoals = goals.filter((g) => g.new).length;
  const { cards, relations } = plan;
  return (
    <ul className="imp-summary" data-testid="import-summary">
      <li>{`${plural(plan.lanes.length, 'lane')} (${newLanes} new): ${plan.lanes.map((l) => l.title).join(', ')}`}</li>
      {plan.subheadings === 'goal' ? (
        <li>{`${plural(goals.length, 'goal')} (${newGoals} new)`}</li>
      ) : (
        <li>{plural(plan.groups?.length ?? 0, 'group')}</li>
      )}
      <li>{`Cards: ${cards.new} new, ${cards.updated} updated, ${cards.unchanged} unchanged`}</li>
      <li>{`Relations: ${relations.new} new, ${relations.removed} removed, ${relations.unchanged} unchanged`}</li>
    </ul>
  );
}

/** Whether applying the plan would write anything. */
const writes = (p: ImportAnswer, newBoard: boolean) =>
  newBoard ||
  p.cards.new + p.cards.updated + p.relations.new + p.relations.removed > 0 ||
  p.lanes.some((l) => l.new) ||
  (p.goals ?? []).some((g) => g.new);

export function ImportDocument({
  target,
  boardTitle,
  onApplied,
  onClose,
}: {
  target: ImportTarget;
  /** The board imported into, for the heading; absent for a new board. */
  boardTitle?: string;
  /** After a confirmed import wrote something: its board and the change, for the undo stack. */
  onApplied: (boardId: string, change: { seq: number; inverse: Command | null } | null) => void;
  onClose: () => void;
}) {
  const newBoard = !('boardId' in target);
  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog, { onEscape: onClose, onBackdrop: onClose });
  const [markdown, setMarkdown] = useState('');
  const [title, setTitle] = useState('');
  const [subheadings, setSubheadings] = useState<Subheadings>('goal');
  const [columns, setColumns] = useState<Columns>({});
  const [preview, setPreview] = useState<ImportAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Any change to the input makes the preview stale: Confirm waits for a new one.
  const edited =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPreview(null);
    };
  const request = (dry_run: boolean) => ({
    markdown,
    ...(newBoard && title.trim() ? { title: title.trim() } : {}),
    ...(Object.keys(columns).length ? { columns } : {}),
    subheadings,
    dry_run,
  });
  const run = (dryRun: boolean) => {
    setBusy(true);
    setError(null);
    importDocument(target, request(dryRun))
      .then((answer) => {
        if (dryRun) return setPreview(answer);
        const boardId = answer.boardId ?? ('boardId' in target ? target.boardId : null);
        if (boardId) onApplied(boardId, answer.change);
        onClose();
      })
      .catch((e: Error) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const readFile = (file: File | undefined) => {
    if (!file) return;
    file
      .text()
      .then(edited(setMarkdown))
      .catch(() => setError(`Could not read ${file.name}`));
  };
  // The column picker offers the headers the last preview found; the choice is sent with the next preview.
  const headers = preview?.headers ?? [];
  const chosen = (role: ColumnRole) => (role in columns ? (columns[role] ?? NONE) : (preview?.columns[role] ?? NONE));

  return createPortal(
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        data-testid="import-document-dialog"
        className="modal cm-modal sd-modal imp-modal nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-document-title"
        tabIndex={-1}
        ref={dialog}
      >
        <header className="sd-head">
          <h2 id="import-document-title">
            {newBoard ? 'Import document as a new board' : `Import into ${boardTitle}`}
          </h2>
          <button
            type="button"
            className="cm-icon-btn cm-close"
            aria-label="Close import"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Cross />
          </button>
        </header>
        <div className="imp-body">
          <p className="pp-note">
            Each <code>##</code> heading is a lane, a <code>###</code> heading or a <b>bold</b> line a sub-heading, and
            each row of a table a card. Cards are matched by key, so importing again updates them.
          </p>
          {newBoard && (
            <label className="imp-field">
              Board title
              <input
                value={title}
                placeholder="The document's # heading"
                onChange={(e) => edited(setTitle)(e.target.value)}
              />
            </label>
          )}
          <label className="imp-field">
            Markdown
            <textarea
              data-testid="import-markdown"
              value={markdown}
              rows={10}
              spellCheck={false}
              onChange={(e) => edited(setMarkdown)(e.target.value)}
            />
          </label>
          <label className="imp-field imp-inline">
            Or upload a .md file
            <input
              type="file"
              accept=".md,.markdown,text/markdown,text/plain"
              onChange={(e) => readFile(e.target.files?.[0])}
            />
          </label>
          <fieldset className="imp-field imp-inline">
            <legend>Sub-headings become</legend>
            {(['goal', 'group'] as const).map((s) => (
              <label key={s}>
                <input
                  type="radio"
                  name="import-subheadings"
                  checked={subheadings === s}
                  onChange={() => edited(setSubheadings)(s)}
                />
                {s === 'goal' ? 'Goals' : 'Groups'}
              </label>
            ))}
          </fieldset>
          {headers.length > 0 && (
            <fieldset className="imp-columns" data-testid="import-columns">
              <legend>Columns</legend>
              {COLUMN_ROLES.map((role) => (
                <label key={role} className="imp-field">
                  {ROLE_LABELS[role]}
                  <select
                    aria-label={`${ROLE_LABELS[role]} column`}
                    value={chosen(role)}
                    onChange={(e) =>
                      edited(setColumns)({ ...columns, [role]: e.target.value === NONE ? null : e.target.value })
                    }
                  >
                    {role !== 'title' && <option value={NONE}>None</option>}
                    {headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </fieldset>
          )}
          {preview && (
            <section className="imp-preview" aria-label="Preview">
              <Summary plan={preview} />
              {preview.warnings.length > 0 && (
                <ul className="imp-warnings" data-testid="import-warnings">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {preview.missing.length > 0 && (
                <details>
                  <summary>{`Not in the document anymore (${preview.missing.length}); they stay`}</summary>
                  <ul>
                    {preview.missing.map((m) => (
                      <li key={m.key}>{`${m.key} · ${m.title} · ${m.lane}`}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
          {error && (
            <p className="imp-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="imp-actions">
          <button type="button" disabled={busy || markdown.trim() === ''} onClick={() => run(true)}>
            Preview
          </button>
          <button
            type="button"
            className="imp-confirm"
            disabled={busy || !preview || !writes(preview, newBoard)}
            title={preview && !writes(preview, newBoard) ? 'The board already shows this document' : undefined}
            onClick={() => run(false)}
          >
            Confirm import
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** "Import…" on the board decorator: the dialog for importing into this board. */
export function ImportButton({
  board,
  onApplied,
}: {
  board: { id: string; title: string };
  onApplied: (boardId: string, change: { seq: number; inverse: Command | null } | null) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="import-document"
        aria-haspopup="dialog"
        title="Import a Markdown document into this board"
        onClick={() => setOpen(true)}
      >
        Import…
      </button>
      {open && (
        <ImportDocument
          target={{ boardId: board.id }}
          boardTitle={board.title}
          onApplied={onApplied}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
