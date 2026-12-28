import type { User } from './accounts';
import type { Person } from './types';

/** Two capitals for a name: the first letters of its words, or the first two letters of a single word. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((w) => w[0]).join('') : name.slice(0, 2);
  return letters.slice(0, 2).toUpperCase();
}

/** What `userIdFor` starts every signed-in user's id with; older roster entries don't have it. */
export const USER_ID_PREFIX = 'u-';

/**
 * Whether this id or name would read as a signed-in user or as a person on the list. The rule an agent has to pass
 * wherever it joins a board: under login in `roster.ts`, and when a released card brings its agent author to the main board.
 */
export function passesForPerson(value: unknown, people: readonly { id: string; name: string }[]): boolean {
  if (typeof value !== 'string') return false; // malformed: applyCommand deals with it
  const wanted = value.trim().toLowerCase();
  if (wanted.startsWith(USER_ID_PREFIX)) return true;
  return people.some((p) => [p?.id, p?.name].some((v) => typeof v === 'string' && v.trim().toLowerCase() === wanted));
}

/** A signed-in user as a roster entry: the name comes from the login, so the entry is the same wherever it is made. */
export const personOf = (user: Pick<User, 'id' | 'name'>): Person => ({
  id: user.id,
  name: user.name,
  initials: initialsOf(user.name),
});
