import { useCallback, useEffect, useRef, useState } from 'react';
import type { CanvasSummary } from '../../shared/canvas';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { Actor, Id } from '../../shared/types';
import { createCanvas, errorText, fetchCanvases, fetchMe, sendCanvasCommand } from '../api';
import { mayCreateCanvas } from '../canvas/roles';
import { useSession } from '../session';
import { AccountBadge } from '../settings/Account';
import { Users } from '../settings/Users';
import { CanvasCard } from './CanvasCard';
import { Templates } from './Templates';
import './Overview.css';

/** A seam so tests can watch where the page goes instead of navigating. */
export const nav = {
  go: (search: string) => {
    window.location.search = search;
  },
};

type Tab = 'canvases' | 'users' | 'templates';
const NOTICE_MS = 10_000;

const canvasLink = (id: Id) => `?canvas=${encodeURIComponent(id)}`;

/**
 * The page at `/`: every canvas as a card, a New canvas form where the `createCanvas` policy lets you, and for the
 * organisation admin a Users tab (`/?tab=users`).
 */
export function Overview() {
  const { session, canManageUsers } = useSession();
  const me: Actor = { kind: 'person', personId: session.user.id };
  const [tab, setTab] = useState<Tab>(() => {
    const asked = new URLSearchParams(window.location.search).get('tab');
    return canManageUsers && (asked === 'users' || asked === 'templates') ? asked : 'canvases';
  });
  const [canvases, setCanvases] = useState<CanvasSummary[] | null>(null);
  const [admins, setAdmins] = useState<ReadonlySet<Id>>(new Set());
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<{ id: Id; name: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(async () => {
    try {
      const list = await fetchCanvases();
      setCanvases(list);
      // A canvas admin per canvas; one that can't be read offers no admin controls.
      const found = new Set<Id>();
      await Promise.all(
        list.map(async (c) => {
          try {
            if ((await fetchMe(c.id)).canvas?.role === 'admin') found.add(c.id);
          } catch {
            // nothing to offer
          }
        }),
      );
      setAdmins(found);
    } catch (e) {
      setError(errorText(e as Error));
    }
  }, []);
  useEffect(() => {
    void load();
    return () => clearTimeout(timer.current);
  }, [load]);

  const showTab = (next: Tab) => {
    setTab(next);
    window.history.replaceState(null, '', next === 'canvases' ? '/' : `/?tab=${next}`);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    try {
      const made = await createCanvas(name);
      nav.go(canvasLink(made.id));
    } catch (err) {
      setError(errorText(err as Error));
    }
  };

  // Each action starts by clearing the last one's error.
  const rename = (c: CanvasSummary) => async (next: string) => {
    setError(null);
    try {
      await sendCanvasCommand(c.id, { type: 'canvas.update', patch: { name: next } }, me);
      setCanvases((all) => all?.map((x) => (x.id === c.id ? { ...x, name: next } : x)) ?? null);
    } catch (err) {
      setError(errorText(err as Error));
    }
  };

  const remove = (c: CanvasSummary) => async () => {
    setError(null);
    try {
      await sendCanvasCommand(c.id, { type: 'canvas.delete' }, me);
      setCanvases((all) => all?.filter((x) => x.id !== c.id) ?? null);
      setDeleted({ id: c.id, name: c.name });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDeleted(null), NOTICE_MS);
    } catch (err) {
      setError(errorText(err as Error));
    }
  };

  const undoDelete = async () => {
    if (!deleted) return;
    clearTimeout(timer.current);
    setError(null);
    try {
      await sendCanvasCommand(deleted.id, { type: 'canvas.restore' }, me);
      setDeleted(null);
      await load();
    } catch (err) {
      setError(errorText(err as Error));
    }
  };

  const mayCreate = mayCreateCanvas(session.user, session.policies ?? DEFAULT_POLICIES);
  return (
    <main className="overview" data-testid="overview">
      <header className="ov-head">
        <h1>Smartcards</h1>
        <AccountBadge />
      </header>
      <div role="tablist" aria-label="Overview" className="ov-tabs">
        {(canManageUsers ? (['canvases', 'users', 'templates'] as const) : (['canvases'] as const)).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => showTab(id)}>
            {id === 'canvases' ? 'Canvases' : id === 'users' ? 'Users' : 'Templates'}
          </button>
        ))}
      </div>
      {tab === 'users' && canManageUsers ? (
        <Users meId={session.user.id} />
      ) : tab === 'templates' && canManageUsers ? (
        <Templates />
      ) : (
        <>
          {mayCreate && (
            <form onSubmit={create} data-testid="new-canvas" className="ov-new">
              <label>
                Canvas name
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <button type="submit" disabled={!name.trim()}>
                Create canvas
              </button>
            </form>
          )}
          {!canvases && !error && <p>Loading…</p>}
          <div className="ov-grid">
            {canvases?.map((c) => (
              <CanvasCard
                key={c.id}
                canvas={c}
                canAdmin={admins.has(c.id)}
                onOpen={() => nav.go(canvasLink(c.id))}
                onRename={rename(c)}
                onDelete={remove(c)}
              />
            ))}
          </div>
        </>
      )}
      {deleted && (
        <p className="ov-notice" role="status">
          <span>Deleted "{deleted.name}"</span>
          <button type="button" onClick={undoDelete}>
            Undo
          </button>
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </main>
  );
}
