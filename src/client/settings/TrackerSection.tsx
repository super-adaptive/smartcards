import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SYNC_MINUTES,
  EMPTY_MAPPING,
  type IssueState,
  MIN_SYNC_MINUTES,
  type PublicConnection,
  providerForm,
  providerLabel,
  type SyncHealth,
  type TrackerMapping,
  type TrackerState,
  type TrackerSync,
} from '../../shared/trackers';
import type { Board, Id } from '../../shared/types';
import {
  errorText,
  fetchTracker,
  fetchTrackerProviders,
  fetchTrackerStates,
  removeTracker,
  runTrackerExport,
  runTrackerImport,
  runTrackerSync,
  saveTracker,
  type TrackerRun,
} from '../api';
import { formatStamp } from '../canvas/formatStamp';
import { useBoardAccess } from '../canvas/roles';
import { forgetSyncLock } from '../canvas/useSyncLock';

interface Props {
  id: string;
  board: Board;
  active: boolean;
}

interface Form {
  provider: string;
  target: string;
  secret: string;
  mapping: TrackerMapping;
  sync: TrackerSync | null;
}

const blankForm = (provider: string): Form => ({
  provider,
  target: '',
  secret: '',
  mapping: structuredClone(EMPTY_MAPPING),
  sync: null,
});

const formOf = (c: PublicConnection): Form => ({
  provider: c.provider,
  target: c.target,
  secret: '',
  mapping: structuredClone(c.mapping),
  sync: c.sync ?? null,
});

/** A team target's two parts: "MEM/Roadmap" is team "MEM" and project "Roadmap". */
const teamOf = (target: string) => {
  const slash = target.indexOf('/');
  return slash < 0 ? { team: target, project: '' } : { team: target.slice(0, slash), project: target.slice(slash + 1) };
};
const teamTarget = (team: string, project: string) =>
  project.trim() === '' ? team.trim() : `${team.trim()}/${project.trim()}`;

/** "Last sync 14:05, 2 new, 1 updated · next 14:10", or the failure and when it is tried again. */
function healthText(h: SyncHealth): string {
  const next = h.nextRunAt ? ` · next ${formatStamp(h.nextRunAt)}` : '';
  if (h.running) return `Syncing…${next}`;
  if (!h.lastRun) return `Not synced yet${next}`;
  const r = h.lastRun;
  const skipped = r.skipped.length
    ? `, ${r.skipped.length} skipped (${r.skipped.map((x) => x.reason).join('; ')})`
    : '';
  if (!r.ok)
    return `Last sync ${formatStamp(r.at)} failed: ${r.error ?? 'unknown error'}${skipped}${next.replace('next', 'retry')}`;
  return `Last sync ${formatStamp(r.at)}: ${r.created} new, ${r.updated} updated${skipped}${next}`;
}

function runText(what: 'Imported' | 'Exported', r: TrackerRun): string {
  const parts = [`${r.created} new`, `${r.updated} updated`];
  if (what === 'Imported') parts.push(`${r.unchanged} unchanged`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped (${r.skipped.map((s) => s.reason).join('; ')})`);
  return `${what}: ${parts.join(', ')}`;
}

/**
 * The board's issue tracker: the connection and its mapping (a board admin's; the secret is sent once and never shown
 * again), and the import and export runs (anyone who may edit the board). Saves on its own, like Access.
 */
export function TrackerSection({ id, board, active }: Props) {
  const { canWrite, canManageBoard } = useBoardAccess(board.id);
  const [providers, setProviders] = useState<{ id: string; label: string }[]>([]);
  const [connection, setConnection] = useState<PublicConnection | null>(null);
  const [health, setHealth] = useState<SyncHealth | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<Form>(blankForm('github'));
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importState, setImportState] = useState<'open' | 'all' | 'closed'>('open');
  const [exportLane, setExportLane] = useState<Id>(board.lanes[0]?.id ?? '');
  /** The listed states of the form's target (Linear's workflow states), once loaded; null before. */
  const [states, setStates] = useState<TrackerState[] | null>(null);
  const shape = providerForm(form.provider);

  const load = useCallback(async () => {
    try {
      const [list, { connection: c, health: h }] = await Promise.all([fetchTrackerProviders(), fetchTracker(board.id)]);
      setProviders(list);
      setConnection(c);
      setHealth(h);
      setForm(c ? formOf(c) : blankForm(list[0]?.id ?? 'github'));
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setLoaded(true);
    }
  }, [board.id]);
  useEffect(() => {
    if (active && !loaded) void load();
  }, [active, loaded, load]);

  // A saved connection whose states are listed per target loads them once, for the board admin who edits the rows.
  useEffect(() => {
    if (!active || !canManageBoard || !connection || states !== null) return;
    if (providerForm(connection.provider).states !== 'listed' || form.target.trim() !== connection.target) return;
    fetchTrackerStates(board.id, { provider: connection.provider, target: connection.target }).then(setStates, (e) =>
      setError(errorText(e as Error)),
    );
  }, [active, canManageBoard, connection, states, board.id, form.target]);

  // While a synced connection's tab is open, its health is read again every few seconds.
  const synced = connection?.sync != null;
  useEffect(() => {
    if (!active || !synced) return;
    const timer = setInterval(() => {
      fetchTracker(board.id).then(
        ({ health: h }) => setHealth(h),
        () => {},
      );
    }, 5_000);
    return () => clearInterval(timer);
  }, [active, synced, board.id]);

  const act = async (go: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      await go();
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    act(async () => {
      const saved = await saveTracker(board.id, {
        provider: form.provider,
        target: form.target,
        mapping: form.mapping,
        sync: form.sync,
        ...(form.secret.trim() !== '' ? { secret: form.secret } : {}),
      });
      forgetSyncLock(board.id);
      setConnection(saved);
      setHealth((await fetchTracker(board.id)).health);
      // The secret leaves the form once sent: it is never shown again.
      setForm(formOf(saved));
      setResult('Connection saved');
    });
  const remove = () =>
    act(async () => {
      await removeTracker(board.id);
      forgetSyncLock(board.id);
      setConnection(null);
      setHealth(null);
      setForm(blankForm(form.provider));
      setResult('Connection removed');
    });
  const runImport = () =>
    act(async () =>
      setResult(runText('Imported', await runTrackerImport(board.id, { query: { state: importState } }))),
    );
  const syncNow = () =>
    act(async () => {
      setHealth(await runTrackerSync(board.id));
      setResult('Synced');
    });
  const loadStates = () =>
    act(async () => {
      setStates(
        await fetchTrackerStates(board.id, {
          provider: form.provider,
          target: form.target.trim(),
          ...(form.secret.trim() !== '' ? { secret: form.secret } : {}),
        }),
      );
    });
  const runExport = () =>
    act(async () => setResult(runText('Exported', await runTrackerExport(board.id, { laneId: exportLane }))));

  const m = form.mapping;
  const setMapping = (next: Partial<TrackerMapping>) => setForm({ ...form, mapping: { ...m, ...next } });
  const statusRow = (statusId: Id) => m.statuses.find((r) => r.statusId === statusId);
  const setStatus = (statusId: Id, state: IssueState, label: string) => {
    const rest = m.statuses.filter((r) => r.statusId !== statusId);
    setMapping({
      statuses:
        state === ''
          ? rest
          : [...rest, { statusId, state, label: label.trim() === '' ? null : label }].sort(
              (a, b) =>
                board.statuses.findIndex((s) => s.id === a.statusId) -
                board.statuses.findIndex((s) => s.id === b.statusId),
            ),
    });
  };
  const setLabel = <K extends 'types' | 'people'>(
    key: K,
    idKey: string,
    valueKey: string,
    rowId: Id,
    value: string,
  ) => {
    const rows = (m[key] as Record<string, string>[]).filter((r) => r[idKey] !== rowId);
    setMapping({ [key]: value.trim() === '' ? rows : [...rows, { [idKey]: rowId, [valueKey]: value }] });
  };
  const readOnly = !canManageBoard || busy;

  return (
    <section role="tabpanel" id={`settings-panel-${id}`} aria-label="Tracker" hidden={!active} className="sd-panel">
      <header className="sd-panel-head">
        <h3>Tracker</h3>
        <p>
          Import issues as cards and export cards as issues. Running either again updates what it made before; it never
          duplicates.
        </p>
      </header>
      <div className="sd-panel-body tr-body">
        {!loaded ? (
          <p>Loading…</p>
        ) : (
          <>
            <h4 className="sd-subhead">Connection</h4>
            {!canManageBoard && <p className="pp-note">A board admin sets up the connection.</p>}
            <div className="tr-grid">
              <label>
                Provider
                <select
                  aria-label="Provider"
                  value={form.provider}
                  disabled={readOnly}
                  onChange={(e) => {
                    // States differ per provider: a row made for one means nothing to another.
                    setStates(null);
                    setForm({ ...form, provider: e.target.value, target: '', mapping: { ...m, statuses: [] } });
                  }}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {shape.target === 'team' ? (
                <>
                  <label>
                    Team
                    <input
                      aria-label="Team"
                      placeholder="team key, e.g. MEM"
                      value={teamOf(form.target).team}
                      disabled={readOnly}
                      onChange={(e) => {
                        setStates(null);
                        setForm({ ...form, target: teamTarget(e.target.value, teamOf(form.target).project) });
                      }}
                    />
                  </label>
                  <label>
                    Project
                    <input
                      aria-label="Project"
                      placeholder="optional: only this project's issues"
                      value={teamOf(form.target).project}
                      disabled={readOnly}
                      onChange={(e) =>
                        setForm({ ...form, target: teamTarget(teamOf(form.target).team, e.target.value) })
                      }
                    />
                  </label>
                </>
              ) : (
                <label>
                  Repository
                  <input
                    aria-label="Repository"
                    placeholder="owner/repo"
                    value={form.target}
                    disabled={readOnly}
                    onChange={(e) => setForm({ ...form, target: e.target.value })}
                  />
                </label>
              )}
              {canManageBoard && (
                <label>
                  {shape.target === 'team' ? 'API key' : 'Token'}
                  <input
                    aria-label={shape.target === 'team' ? 'API key' : 'Token'}
                    type="password"
                    autoComplete="off"
                    placeholder={
                      // A saved token stays only for the same provider and repository (the server refuses otherwise).
                      connection?.hasSecret &&
                      connection.provider === form.provider &&
                      connection.target === form.target.trim()
                        ? 'Saved; leave empty to keep it'
                        : shape.target === 'team'
                          ? 'A personal API key'
                          : 'A token with access to issues'
                    }
                    value={form.secret}
                    disabled={busy}
                    onChange={(e) => setForm({ ...form, secret: e.target.value })}
                  />
                </label>
              )}
              <label>
                Imported cards go to
                <select
                  aria-label="Import lane"
                  value={m.laneId ?? ''}
                  disabled={readOnly}
                  onChange={(e) => setMapping({ laneId: e.target.value === '' ? null : e.target.value })}
                >
                  <option value="">The first lane</option>
                  {board.lanes.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <h4 className="sd-subhead">Sync</h4>
            <div className="tr-grid">
              <label>
                Sync by itself
                <select
                  aria-label="Sync"
                  value={form.sync?.direction ?? ''}
                  disabled={readOnly}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      sync:
                        e.target.value === ''
                          ? null
                          : {
                              direction: e.target.value as TrackerSync['direction'],
                              everyMinutes: form.sync?.everyMinutes ?? DEFAULT_SYNC_MINUTES,
                            },
                    })
                  }
                >
                  <option value="">Off: import and export by hand</option>
                  <option value="in">{`${providerLabel(form.provider)} → board`}</option>
                  <option value="out">{`Board → ${providerLabel(form.provider)}`}</option>
                  <option value="both">Both ways</option>
                </select>
              </label>
              {form.sync && (
                <label>
                  Every (minutes)
                  <input
                    aria-label="Sync every"
                    type="number"
                    min={MIN_SYNC_MINUTES}
                    value={form.sync.everyMinutes}
                    disabled={readOnly}
                    onChange={(e) =>
                      form.sync && setForm({ ...form, sync: { ...form.sync, everyMinutes: Number(e.target.value) } })
                    }
                  />
                </label>
              )}
            </div>
            {form.sync?.direction === 'in' && (
              <p className="pp-note">
                Title, description and status (and type and owner when mapped) of linked cards are read-only on the
                board; position, notes and relations stay yours.
              </p>
            )}
            {form.sync?.direction === 'out' && (
              <p className="pp-note">
                Board changes are pushed soon after they happen. Edits made on the tracker to synced fields are
                overwritten by the next push.
              </p>
            )}
            {form.sync?.direction === 'both' && (
              <p className="pp-note">
                Both sides stay editable. A field changed on both sides between two syncs keeps the later change; the
                other value is kept in the card's history and the card is marked. Every status needs its own state
                {shape.states === 'fixed' ? ' and label' : ''}.
              </p>
            )}
            {connection?.sync && health && (
              <div className="tr-run">
                <p className={health.lastRun?.ok === false ? 'sd-error' : 'tr-health'} data-testid="tracker-health">
                  {healthText(health)}
                </p>
                {canWrite && (
                  <button type="button" className="cm-btn" disabled={busy} onClick={syncNow}>
                    Sync now
                  </button>
                )}
              </div>
            )}

            <h4 className="sd-subhead">Statuses</h4>
            {shape.states === 'listed' && canManageBoard && (
              <div className="tr-run">
                <p className="pp-note">
                  {states === null
                    ? `Load the team's workflow states to map each status to one.`
                    : `${states.length} workflow states of ${form.target.trim() || 'the team'}.`}
                </p>
                <button
                  type="button"
                  className="cm-btn"
                  disabled={busy || teamOf(form.target).team.trim() === ''}
                  onClick={loadStates}
                >
                  Load workflow states
                </button>
              </div>
            )}
            <table className="tr-table">
              <tbody>
                {board.statuses.map((s) => {
                  const row = statusRow(s.id);
                  // Listed states: the loaded ones, and a mapped one not among them (so a saved row still reads).
                  const listed = (states ?? []).map((x) => x.name);
                  const choices =
                    shape.states === 'listed'
                      ? [...listed, ...(row && !listed.includes(row.state) ? [row.state] : [])]
                      : ['open', 'closed'];
                  return (
                    <tr key={s.id}>
                      <th scope="row">{s.name}</th>
                      <td>
                        <select
                          aria-label={`${s.name} state`}
                          value={row?.state ?? ''}
                          disabled={readOnly}
                          onChange={(e) => setStatus(s.id, e.target.value, row?.label ?? '')}
                        >
                          <option value="">Not mapped</option>
                          {choices.map((name) => (
                            <option key={name} value={name}>
                              {shape.states === 'fixed' ? name[0]!.toUpperCase() + name.slice(1) : name}
                            </option>
                          ))}
                        </select>
                      </td>
                      {shape.states === 'fixed' && (
                        <td>
                          <input
                            aria-label={`${s.name} label`}
                            placeholder="label (optional)"
                            value={row?.label ?? ''}
                            disabled={readOnly || !row}
                            onChange={(e) => row && setStatus(s.id, row.state, e.target.value)}
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <h4 className="sd-subhead">Types and people</h4>
            <table className="tr-table">
              <tbody>
                {board.types.map((t) => (
                  <tr key={t.id}>
                    <th scope="row">
                      {t.icon} {t.name}
                    </th>
                    <td>
                      <input
                        aria-label={`${t.name} label`}
                        placeholder="label"
                        value={m.types.find((r) => r.typeId === t.id)?.label ?? ''}
                        disabled={readOnly}
                        onChange={(e) => setLabel('types', 'typeId', 'label', t.id, e.target.value)}
                      />
                    </td>
                  </tr>
                ))}
                {board.people.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    <td>
                      <input
                        aria-label={`${p.name} login`}
                        placeholder={shape.target === 'team' ? 'e-mail address' : 'login'}
                        value={m.people.find((r) => r.personId === p.id)?.login ?? ''}
                        disabled={readOnly}
                        onChange={(e) => setLabel('people', 'personId', 'login', p.id, e.target.value)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {connection && canWrite && (
              <>
                <h4 className="sd-subhead">Run</h4>
                <div className="tr-run">
                  <select
                    aria-label="Issues to import"
                    value={importState}
                    onChange={(e) => setImportState(e.target.value as typeof importState)}
                  >
                    <option value="open">Open issues</option>
                    <option value="all">All issues</option>
                    <option value="closed">Closed issues</option>
                  </select>
                  <button type="button" className="cm-btn" disabled={busy} onClick={runImport}>
                    Import issues
                  </button>
                </div>
                <div className="tr-run">
                  <select
                    aria-label="Lane to export"
                    value={exportLane}
                    onChange={(e) => setExportLane(e.target.value)}
                  >
                    {board.lanes.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.title}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="cm-btn" disabled={busy || exportLane === ''} onClick={runExport}>
                    Export lane
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
      <footer className="sd-panel-foot">
        {error && (
          <p role="alert" className="sd-error" data-testid="tracker-error">
            {error}
          </p>
        )}
        {!error && result && (
          <p role="status" className="tr-result" data-testid="tracker-result">
            {result}
          </p>
        )}
        {canManageBoard && connection && (
          <button type="button" className="cm-btn cm-btn-quiet-danger" disabled={busy} onClick={remove}>
            Remove connection
          </button>
        )}
        {canManageBoard && (
          <button
            type="button"
            className="cm-btn sd-primary"
            disabled={busy || form.target.trim() === ''}
            onClick={save}
          >
            Save connection
          </button>
        )}
      </footer>
    </section>
  );
}
