import type { PresenceEntry } from '../../shared/live';
import type { Id } from '../../shared/types';

const NONE: readonly PresenceEntry[] = [];
const NO_CARDS: ReadonlySet<Id> = new Set();

const sameEntry = (a: PresenceEntry, b: PresenceEntry) =>
  a.key === b.key && a.name === b.name && a.kind === b.kind && a.doing === b.doing;
const sameList = (a: readonly PresenceEntry[], b: readonly PresenceEntry[]) =>
  a.length === b.length && a.every((e, i) => sameEntry(e, b[i] as PresenceEntry));

/**
 * Who is on the board and which cards they have open. Built for `useSyncExternalStore`: every list it hands out keeps
 * its reference until its own content changes, so a presence change re-renders only the cards it touches.
 * `ownKey` (me) is left out of everything; the bar and the cards show other people.
 */
export class PresenceStore {
  private entries: readonly PresenceEntry[] = NONE;
  private byCard = new Map<Id, readonly PresenceEntry[]>();
  private cards: ReadonlySet<Id> = NO_CARDS;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly ownKey: string | null) {}

  apply(incoming: PresenceEntry[]): void {
    const others = incoming.filter((e) => e.key !== this.ownKey);
    const listChanged = !sameList(this.entries, others);
    const next = new Map<Id, PresenceEntry[]>();
    for (const e of others) {
      for (const id of e.cardIds) {
        const list = next.get(id);
        if (list) list.push(e);
        else next.set(id, [e]);
      }
    }
    // Keep the previous list for a card whose content did not change.
    let cardsChanged = next.size !== this.byCard.size;
    const merged = new Map<Id, readonly PresenceEntry[]>();
    for (const [id, list] of next) {
      const before = this.byCard.get(id);
      if (before && sameList(before, list)) merged.set(id, before);
      else {
        merged.set(id, list);
        cardsChanged = true;
      }
    }
    if (!listChanged && !cardsChanged) return;
    this.entries = others.map((e) => ({ ...e, cardIds: [...e.cardIds] }));
    if (next.size !== this.byCard.size || [...next.keys()].some((id) => !this.byCard.has(id))) {
      this.cards = next.size === 0 ? NO_CARDS : new Set(next.keys());
    }
    this.byCard = merged;
    for (const fn of [...this.listeners]) fn();
  }

  clear(): void {
    this.apply([]);
  }

  /** Others on this card; the same array until it changes. */
  forCard(cardId: Id): readonly PresenceEntry[] {
    return this.byCard.get(cardId) ?? NONE;
  }

  /** Arrows, so `useSyncExternalStore` can take them as they are. */
  all = (): readonly PresenceEntry[] => this.entries;

  /** The cards someone else is on; the same set until it gains or loses a card. */
  cardsWithPresence = (): ReadonlySet<Id> => this.cards;

  /** An arrow, so `useSyncExternalStore` gets one stable function. */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
}
