import { useState } from 'react';
import { DEFAULT_POLICIES, type Policies as PolicySet } from '../../shared/org';
import { errorText, setPolicy } from '../api';
import { useSession } from '../session';

const FIELDS: {
  policy: keyof PolicySet;
  label: string;
  options: { value: string; label: string }[];
}[] = [
  {
    policy: 'createCanvas',
    label: 'Who may create a canvas',
    options: [
      { value: 'orgAdmins', label: 'Organisation admins' },
      { value: 'members', label: 'Members' },
    ],
  },
  {
    policy: 'createBoard',
    label: 'Who may create a board',
    options: [
      { value: 'members', label: 'Members' },
      { value: 'canvasAdmins', label: 'Canvas admins of the canvas' },
    ],
  },
];

/** What the organisation lets members do. Only an organisation admin sees this (the Users screen); a change applies at once. */
export function Policies() {
  const { session, refresh } = useSession();
  const policies = session.policies ?? DEFAULT_POLICIES;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = async (policy: keyof PolicySet, value: string) => {
    setError(null);
    setBusy(true);
    try {
      await setPolicy(policy, value);
      await refresh();
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="us-policies" aria-label="Policies">
      <h4 className="sd-subhead">Policies</h4>
      {FIELDS.map((f) => (
        <label key={f.policy} className="sd-field">
          {f.label}
          <select
            data-testid={`policy-${f.policy}`}
            value={policies[f.policy]}
            disabled={busy}
            onChange={(e) => change(f.policy, e.target.value)}
          >
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
    </section>
  );
}
