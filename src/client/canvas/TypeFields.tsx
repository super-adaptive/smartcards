import { useState } from 'react';
import type { TypeFieldDef } from '../../shared/cardTypes/api';
import { checkTypeFields } from '../../shared/cardTypes/runtime';
import type { Board, Card, Command, JsonValue } from '../../shared/types';
import { cardTypeState, dataOf, useCardTypes } from '../cardTypes/useCardTypes';

type Send = (command: Command, onError?: (e: Error) => void) => void;

function asValue(field: TypeFieldDef, raw: string): JsonValue {
  if (raw.trim() === '') return null;
  if (field.kind === 'integer' || field.kind === 'number') return Number(raw);
  return raw;
}

/**
 * The fields of the card's code type, validated before they are sent and again by the server. An unavailable type
 * shows what it stored, read-only: the data is kept untouched until the type is back.
 */
export function TypeFields({
  card,
  board,
  onCommand,
  readOnly,
}: {
  card: Card;
  board: Board;
  onCommand: Send;
  readOnly: boolean;
}) {
  const state = cardTypeState(useCardTypes(), board, card);
  const [error, setError] = useState<string | null>(null);
  if (!state) return null;
  const { codeType, type } = state;
  const stored = dataOf(card, codeType);

  if (!type) {
    const entries = Object.entries(stored);
    return (
      <section className="cm-section" data-testid="type-fields-unavailable">
        <h3 className="cm-label">Type data</h3>
        <p className="cm-empty">type unavailable: this data is kept as it was and cannot be edited</p>
        {entries.map(([key, value]) => (
          <div className="cm-field" key={key}>
            <span className="cm-field-label">{key}</span>
            <input className="cm-input" aria-label={key} readOnly value={String(value ?? '')} />
          </div>
        ))}
      </section>
    );
  }

  const commit = (field: TypeFieldDef, raw: string) => {
    const value = asValue(field, raw);
    const problems = checkTypeFields(type.manifest, { [field.id]: value });
    if (problems.length) {
      setError(problems.join('; '));
      return false;
    }
    setError(null);
    onCommand(
      {
        type: 'card.update',
        cardId: card.id,
        // Only this field: the patch merges into the card's data, so a simultaneous edit of another field stays.
        patch: { typeData: { [codeType]: { v: type.manifest.version, data: { [field.id]: value } } } },
      },
      (e) => setError(e.message),
    );
    return true;
  };

  return (
    <section className="cm-section" data-testid="type-fields">
      <h3 className="cm-label">{type.manifest.name}</h3>
      <div className="cm-fields">
        {type.manifest.fields.map((f) => {
          const current = stored[f.id];
          const text = current == null ? '' : String(current);
          return (
            <div className="cm-field" key={f.id}>
              <label className="cm-field-label" htmlFor={`cm-type-${f.id}`}>
                {f.name}
              </label>
              {f.kind === 'choice' ? (
                <select
                  id={`cm-type-${f.id}`}
                  className="cm-input"
                  aria-label={f.name}
                  disabled={readOnly}
                  value={text}
                  onChange={(e) => commit(f, e.target.value)}
                >
                  <option value="">Empty</option>
                  {(f.options ?? []).map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  // A saved, remote or refused value remounts the control with the value the card holds.
                  key={`${f.id}:${text}:${error ?? ''}`}
                  id={`cm-type-${f.id}`}
                  className="cm-input"
                  aria-label={f.name}
                  readOnly={readOnly}
                  type={f.kind === 'integer' || f.kind === 'number' ? 'number' : 'text'}
                  step={f.kind === 'integer' ? 1 : 'any'}
                  min={f.min}
                  max={f.max}
                  defaultValue={text}
                  placeholder="Empty"
                  onBlur={(e) => {
                    if (!readOnly && e.currentTarget.value !== text) commit(f, e.currentTarget.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {error && (
        <p className="cm-error" role="alert" data-testid="type-field-error">
          {error}
        </p>
      )}
    </section>
  );
}
