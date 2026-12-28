import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Id } from '../../shared/types';
import { type BoardScope, useBoardScope } from '../canvas/scopes';
import { openCardText } from './cardText';
import { PresenceAvatar } from './PresenceBar';
import type { PresenceStore } from './PresenceStore';
import type { LiveHandle } from './useLive';
import './Presence.css';

/** The focused board's presence, for its card modal. Its identity never changes while the socket lives. */
export const PresenceContext = createContext<PresenceStore | null>(null);

const MAX_ON_CARD = 3;
const NOBODY = [] as const;
const noSubscribe = () => () => {};

/** The others on one card. Re-renders only when that card's list changes. */
function useCardPresence(store: PresenceStore | null, cardId: Id) {
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? () => store.forCard(cardId) : () => NOBODY,
  );
}

const presenceOf = (s: BoardScope) => s.presence;

/** Small avatars on a card at Mid and Close: whoever has it open, or an agent working on it. */
export function CardPresence({ boardId, cardId }: { boardId: Id; cardId: Id }) {
  const entries = useCardPresence(useBoardScope(boardId, presenceOf) ?? null, cardId);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, MAX_ON_CARD);
  return (
    <span className="card-presence" data-testid={`card-presence-${cardId}`}>
      {shown.map((e) => (
        <PresenceAvatar key={e.key} entry={e} small />
      ))}
      {entries.length > shown.length && <span className="pres-more">{`+${entries.length - shown.length}`}</span>}
    </span>
  );
}

/** The others in the open card, for its header. */
export function ModalPresence({ cardId }: { cardId: Id }) {
  const entries = useCardPresence(useContext(PresenceContext), cardId);
  if (entries.length === 0) return null;
  return (
    <span className="cm-presence" data-testid="modal-presence">
      {entries.map((e) => (
        <PresenceAvatar key={e.key} entry={e} />
      ))}
    </span>
  );
}

/** Tells the server this card is open for as long as it is, and again after a reconnect (a new connection knows nothing). */
export function useOpenCard(live: LiveHandle | null, cardId: Id | null): void {
  useEffect(() => {
    if (live && cardId) return openCardText(live.connection, live.boardId, cardId);
  }, [live, cardId]);
}

/**
 * The cards someone is on, per board, for the Far layer; the subscriptions live here so a presence change never renders
 * a board. `stores` is keyed by board id.
 */
export function usePresenceCards(stores: ReadonlyMap<Id, PresenceStore>): ReadonlyMap<Id, ReadonlySet<Id>> {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const offs = [...stores.values()].map((store) => store.subscribe(() => setTick((t) => t + 1)));
    return () => {
      for (const off of offs) off();
    };
  }, [stores]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` says a store changed
  return useMemo(() => {
    const out = new Map<Id, ReadonlySet<Id>>();
    for (const [id, store] of stores) out.set(id, store.cardsWithPresence());
    return out;
  }, [stores, tick]);
}
