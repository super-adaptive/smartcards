import type { TextField } from '../../shared/live';
import { ApiError } from '../api';

/** A field's edit, as it would go into the board's text now. */
export type UnconfirmedEdit = (board: string) => string;
export type UnconfirmedEdits = Partial<Record<TextField, UnconfirmedEdit>>;

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
const GIVE_UP_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 15_000;

const withTimeout = <T>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('reading the board timed out')), READ_TIMEOUT_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/**
 * Saves over REST what a closed modal's fields couldn't hand to a session. Each try merges my edit into the board as it
 * is then, so a try that lands late can't overwrite what others saved since. A card that is gone needs nothing. The server
 * refusing it (a 4xx) is final and says so. Anything else is the connection, or a server on its way back: tried again
 * for 5 minutes, then it says so too.
 */
export function saveUnconfirmed({
  edits,
  latest,
  send,
  onGiveUp,
}: {
  edits: UnconfirmedEdits;
  latest: () => Promise<Record<TextField, string> | undefined>;
  send: (patch: Partial<Record<TextField, string>>, onError: (e: Error) => void) => void;
  onGiveUp: (why: 'refused' | 'unreachable') => void;
}): void {
  const started = Date.now();
  const attempt = (wait: number) => {
    const retry = (e: Error) => {
      if (e instanceof ApiError && e.status < 500) return onGiveUp('refused');
      if (Date.now() - started >= GIVE_UP_MS) return onGiveUp('unreachable');
      setTimeout(() => attempt(Math.min(wait * 2, RETRY_MAX_MS)), wait);
    };
    withTimeout(latest()).then((card) => {
      if (!card) return;
      const patch: Partial<Record<TextField, string>> = {};
      for (const field of Object.keys(edits) as TextField[]) {
        const merged = (edits[field] as UnconfirmedEdit)(card[field]);
        if (merged !== card[field] && (field !== 'title' || merged.trim() !== '')) patch[field] = merged;
      }
      if (Object.keys(patch).length) send(patch, retry);
    }, retry);
  };
  attempt(RETRY_FIRST_MS);
}
