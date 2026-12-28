import { type FormEvent, useEffect, useRef, useState } from 'react';
import { outlineText } from '../../shared/templates/model';
import {
  errorText,
  fetchTemplates,
  removeTemplate,
  type TemplateSummary,
  type TemplateWritten,
  updateTemplate,
} from '../api';
import '../settings/Account.css';

const pick = ({ name, description, version }: TemplateWritten) => ({ name, description, version });

/** An organisation template's row: rename and describe, or delete after a confirmation. */
function TemplateItem({
  template,
  onChange,
  onRemoved,
}: {
  template: TemplateSummary;
  onChange: (next: TemplateWritten) => void;
  onRemoved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Focus moves to Cancel when the confirmation opens, so Escape reaches the row.
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);
  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      onChange(await updateTemplate(template.id, { name, description }));
      setEditing(false);
    });
  };
  return (
    <li
      className="ac-user ac-template"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && confirming) {
          e.stopPropagation();
          setConfirming(false);
        }
      }}
    >
      {editing ? (
        <form className="ac-new-user" onSubmit={save}>
          <label>
            Name
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Description
            <input value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="ac-password-actions">
            <button
              type="button"
              className="cm-btn"
              onClick={() => {
                setEditing(false);
                setError(null);
                setName(template.name);
                setDescription(template.description);
              }}
            >
              Cancel
            </button>
            <button type="submit" className="cm-btn sd-primary" disabled={busy || !name.trim()}>
              Save
            </button>
          </div>
        </form>
      ) : (
        <div className="ac-template-row">
          <span>
            <span className="sd-name">{template.name}</span>
            {template.builtIn ? (
              <span className="ac-tag">Built in</span>
            ) : (
              <span className="ac-email">v{template.version}</span>
            )}
            {template.description && <span className="ac-template-note">{template.description}</span>}
            <span className="ac-template-note">{outlineText(template.outline)}</span>
          </span>
          {!template.builtIn && (
            <span className="ac-template-actions">
              <button
                type="button"
                className="cm-btn"
                aria-label={`Edit ${template.name}`}
                onClick={() => setEditing(true)}
              >
                Edit
              </button>
              {confirming ? (
                <>
                  <button
                    type="button"
                    className="cm-btn cm-btn-quiet-danger"
                    disabled={busy}
                    aria-label={`Confirm deleting ${template.name}`}
                    onClick={() =>
                      void run(async () => {
                        await removeTemplate(template.id);
                        onRemoved();
                      })
                    }
                  >
                    Delete?
                  </button>
                  <button type="button" className="cm-btn" ref={cancelRef} onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="cm-btn"
                  aria-label={`Delete ${template.name}`}
                  onClick={() => setConfirming(true)}
                >
                  Delete
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {confirming && !template.builtIn && (
        <p role="status">{`Delete template "${template.name}"? Boards made from it keep their setup.`}</p>
      )}
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
    </li>
  );
}

/** The Templates tab of the Overview (organisation admin): the built-in and saved templates, with rename and delete. */
export function Templates() {
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchTemplates()
      .then(setTemplates)
      .catch((e: Error) => setError(errorText(e)));
  }, []);
  if (error) {
    return (
      <p role="alert" className="sd-error">
        {error}
      </p>
    );
  }
  if (!templates) return <p>Loading…</p>;
  return (
    <div className="sd-list">
      <ul>
        {templates.map((t) => (
          <TemplateItem
            key={t.id}
            template={t}
            onChange={(next) =>
              setTemplates((all) => all?.map((x) => (x.id === next.id ? { ...x, ...pick(next) } : x)) ?? null)
            }
            onRemoved={() => setTemplates((all) => all?.filter((x) => x.id !== t.id) ?? null)}
          />
        ))}
      </ul>
    </div>
  );
}
