import { type CSSProperties, useSyncExternalStore } from 'react';
import type { PresenceEntry } from '../../shared/live';
import { pointerColor } from './color';
import type { PresenceStore } from './PresenceStore';
import './Presence.css';

export const MAX_BAR_AVATARS = 8;

const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? '')
    .join('')
    .toUpperCase() || '?';

/** What the tooltip says: the name, plus what an agent reports it is doing. Plain text. */
export const presenceLabel = (e: PresenceEntry) => (e.kind === 'agent' && e.doing ? `${e.name}: ${e.doing}` : e.name);

/** Round for a person, square for an agent; the colour is the one of their pointer. */
export function PresenceAvatar({ entry, small = false }: { entry: PresenceEntry; small?: boolean }) {
  return (
    <span
      className={`pres-av ${entry.kind}${small ? ' small' : ''}${small && entry.kind === 'agent' ? ' working' : ''}`}
      style={{ '--pres': pointerColor(entry.key) } as CSSProperties}
      title={presenceLabel(entry)}
      data-testid={`presence-${entry.key}`}
    >
      {initialsOf(entry.name)}
    </span>
  );
}

/** Everyone else on the board, in the toolbar; past eight it collapses to "+N". */
export function PresenceBar({ store }: { store: PresenceStore }) {
  const entries = useSyncExternalStore(store.subscribe, store.all);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, MAX_BAR_AVATARS);
  const extra = entries.length - shown.length;
  return (
    <span className="presence-bar" data-testid="presence-bar">
      {shown.map((e) => (
        <PresenceAvatar key={e.key} entry={e} />
      ))}
      {extra > 0 && (
        <span className="pres-more" title={entries.slice(MAX_BAR_AVATARS).map(presenceLabel).join(', ')}>
          {`+${extra}`}
        </span>
      )}
    </span>
  );
}
