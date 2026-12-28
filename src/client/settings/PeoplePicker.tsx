import { useEffect, useMemo, useState } from 'react';
import type { Id } from '../../shared/types';
import { errorText, fetchPeople, type Person } from '../api';
import './PeoplePicker.css';

export interface People {
  /** Null until the list is in (or when it could not be read: see `error`). */
  list: Person[] | null;
  error: string | null;
}

/** Everyone with an account (`GET /api/people`), read once per mount. */
export function usePeople(): People {
  const [state, setState] = useState<People>({ list: null, error: null });
  useEffect(() => {
    let live = true;
    fetchPeople().then(
      (list) => live && setState({ list, error: null }),
      (e: Error) => live && setState({ list: null, error: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** Whom a role can be given to: members that are not disabled. */
export const assignable = (p: Person) => p.kind !== 'viewer' && !p.disabled;

interface PickerProps {
  people: People;
  /** Ids already on the list, not offered again. */
  taken: readonly Id[];
  /** Adds the person; rejects with the server's refusal, which is shown. */
  onAdd: (userId: Id) => Promise<unknown>;
  onError: (message: string | null) => void;
}

/** A select of the people who may be added, and the button that adds the one chosen. */
export function PeoplePicker({ people, taken, onAdd, onError }: PickerProps) {
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const offered = useMemo(
    () =>
      (people.list ?? [])
        .filter((p) => assignable(p) && !taken.includes(p.id))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [people.list, taken],
  );
  const add = async () => {
    if (!chosen) return;
    setBusy(true);
    onError(null);
    try {
      await onAdd(chosen);
      setChosen('');
    } catch (e) {
      onError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pp-add">
      <select aria-label="Person to add" value={chosen} onChange={(e) => setChosen(e.target.value)}>
        <option value="">Choose a person…</option>
        {offered.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button type="button" className="cm-btn" disabled={!chosen || busy} onClick={add}>
        Add person
      </button>
    </div>
  );
}

interface ListProps {
  /** The group's name: "Board admins", "Named editors", "Canvas admins". */
  label: string;
  ids: readonly Id[];
  people: People;
  rowTestId: (userId: Id) => string;
  /** When set, the only person left cannot be removed, with this as the reason. */
  keepOne?: string;
  onAdd: (userId: Id) => Promise<unknown>;
  onRemove: (userId: Id) => Promise<unknown>;
}

/** People on a list, each with Remove, and the picker to add one. Refusals are said under the list. */
export function PeopleList({ label, ids, people, rowTestId, keepOne, onAdd, onRemove }: ListProps) {
  const [error, setError] = useState<string | null>(null);
  const byId = useMemo(() => new Map((people.list ?? []).map((p) => [p.id, p])), [people.list]);
  const remove = async (id: Id) => {
    setError(null);
    try {
      await onRemove(id);
    } catch (e) {
      setError(errorText(e as Error));
    }
  };
  return (
    <fieldset className="pp-list">
      <legend>{label}</legend>
      <ul>
        {ids.map((id) => {
          const person = byId.get(id);
          const last = keepOne !== undefined && ids.length === 1;
          return (
            <li key={id} data-testid={rowTestId(id)} data-disabled={person?.disabled ? '' : undefined}>
              <span className="pp-name">{person?.name ?? id}</span>
              {person?.disabled && <span className="pp-note">disabled</span>}
              <button
                type="button"
                className="cm-btn cm-btn-quiet-danger"
                disabled={last}
                title={last ? keepOne : undefined}
                onClick={() => remove(id)}
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      <PeoplePicker people={people} taken={ids} onAdd={onAdd} onError={setError} />
      {people.error && <p className="pp-note">People could not be read: {people.error}</p>}
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
