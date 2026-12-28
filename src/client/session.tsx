import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { fetchMe, type Me } from './api';

interface SessionState {
  session: Me;
  /** The users screen and the policies: an organisation admin's. What a role allows on a board or canvas is `useBoardAccess`'s and `useCanvasAccess`'s. */
  canManageUsers: boolean;
  /** Reads `/api/me` again and replaces the session: after a change of the organisation admin flag, without a refresh. */
  refresh: () => Promise<void>;
}

const noRefresh = async () => {};
/** setTimeout's longest delay; an override lasts an hour, so this is only a guard. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function stateOf(session: Me, refresh: () => Promise<void>): SessionState {
  const orgAdmin = session.user.orgAdmin;
  return { session, canManageUsers: orgAdmin, refresh };
}

// There is always a signed-in session below `SessionGate`; a component used without one is a mistake.
const SessionContext = createContext<SessionState | null>(null);

export function useSession(): SessionState {
  const state = useContext(SessionContext);
  if (!state) throw new Error('useSession needs a SessionProvider (SessionGate provides it)');
  return state;
}

/** Who is signed in; never null below `SessionGate`. The acting person of every write is `useMe().user.id`. */
export const useMe = (): Me => useSession().session;

/** Hands a known session to what is below; `SessionGate` is the one that asks the server. */
export function SessionProvider({
  session,
  refresh = noRefresh,
  children,
}: {
  session: Me;
  refresh?: () => Promise<void>;
  children: ReactNode;
}) {
  const state = useMemo(() => stateOf(session, refresh), [session, refresh]);
  // An override ends by itself: read the session again then, so the banner and every admin control go with it.
  const until = session.override?.until;
  useEffect(() => {
    if (!until) return;
    const wait = Math.min(Math.max(0, new Date(until).getTime() - Date.now()), MAX_TIMER_MS);
    const timer = setTimeout(() => void refresh(), wait);
    return () => clearTimeout(timer);
  }, [until, refresh]);
  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}

/**
 * Asks who is signed in before showing anything. A 401 sends the browser to the login (fetchMe does that), so the
 * page stays on "Loading…" until it leaves. `refresh` asks again, and keeps the session it has when that fails.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchMe()
      .then(setSession)
      .catch((e: Error) => setError(e.message));
  }, []);
  const refresh = useCallback(async () => {
    const next = await fetchMe().catch(() => null);
    if (next) setSession(next);
  }, []);
  if (!session) return <main className="picker">{error ? <p className="error">{error}</p> : <p>Loading…</p>}</main>;
  return (
    <SessionProvider session={session} refresh={refresh}>
      {children}
    </SessionProvider>
  );
}
