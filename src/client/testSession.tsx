import type { ReactNode } from 'react';
import type { Me } from './api';
import { SessionProvider } from './session';

/** A signed-in account for component tests: `/api/me` as the server answers it. */
export const testMe = (over: Partial<Me['user']> = {}): Me => ({
  user: {
    id: 'p-dylan',
    name: 'Dylan',
    email: null,
    orgAdmin: true,
    kind: 'member',
    mustChangePassword: false,
    hasPassword: true,
    ...over,
  },
  oidc: null,
});

/** The session every component below `SessionGate` has. */
export const WithSession = ({ me = testMe(), children }: { me?: Me; children: ReactNode }) => (
  <SessionProvider session={me}>{children}</SessionProvider>
);
