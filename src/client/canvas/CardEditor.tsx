import {
  type ComponentProps,
  type CSSProperties,
  lazy,
  type MutableRefObject,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { authorLabel } from '../../shared/authors';
import { isTheme } from '../../shared/brainstorm';
import { groupsOf, MAX_GROUP_LENGTH } from '../../shared/cardGroups';
import { MAX_KEY_LENGTH } from '../../shared/cardKeys';
import {
  consentingEnd,
  hasInverse,
  isSymmetric,
  LINK_TYPES,
  phraseForTypeId,
  relationReading,
} from '../../shared/links';
import type { TextField } from '../../shared/live';
import { lockedCard, providerLabel, type SyncedField } from '../../shared/trackers';
import type { Actor, Board, Card, CardPatch, Command, FieldDef, Id, RelationTypeDef } from '../../shared/types';
import { errorText } from '../api';
import { StatusPopup } from '../interaction/StatusPopup';
import { ModalPresence } from '../live/CardPresence';
import type { LiveConnection } from '../live/connection';
import { boardAllows } from './boardAllows';
import { LinksContext } from './boardContexts';
import { CardHistory } from './CardHistory';
import { formatStamp } from './formatStamp';
import { removeVia, reverseVia } from './linkAccess';
import { stateText } from './links';
import { PriorityBadge } from './PriorityBadge';
import { RolesContext } from './roles';
import { safeHref } from './safeHref';
import type { UnconfirmedEdit } from './saveUnconfirmed';
import { TypeFields } from './TypeFields';
import { useSyncLock } from './useSyncLock';

function actorName(board: Board, actor: Actor): string {
  if (actor.kind === 'person') return board.people.find((p) => p.id === actor.personId)?.name ?? actor.personId;
  return board.agents.find((a) => a.id === actor.agentId)?.name ?? actor.agentId;
}

const CARD_TABS = ['details', 'history'] as const;
export type CardTab = (typeof CARD_TABS)[number];

export { formatStamp };

/** "Created by feeds-bot on behalf of Dylan · 28 Oct 20:00" / "… on its own initiative ✦ · …" / "Created by Dylan · …". */
export function provenanceText(board: Board, card: Card): string {
  const { by, at } = card.createdBy;
  let who = `Created by ${actorName(board, by)}`;
  if (by.kind === 'agent') {
    who +=
      by.initiative === 'request'
        ? ` on behalf of ${board.people.find((p) => p.id === by.onBehalfOf)?.name ?? by.onBehalfOf}`
        : ' on its own initiative ✦';
  }
  return `${who} · ${formatStamp(at)}`;
}

type Send = (command: Command, onError?: (e: Error) => void) => void;

/** Set when the card is shown through one of its linked clones: where it lives, and taking the clone off the host. */
export interface CloneHeader {
  hostTitle: string;
  ownerTitle: string;
  /** Only for those who may write the host. */
  onRemove?: () => void;
}

/** A board that also shows the card as a linked clone. `id` is `<hostId>/<cloneId>`. */
export interface AlsoOnRow {
  id: string;
  boardTitle: string;
  laneTitle: string | null;
  /** Only for those who may write that board. */
  onRemove?: () => void;
}

/** What's left when the chunk with the editor can't be loaded: the card goes solo. */
function ChunkUnavailable({ fallback, onUnavailable }: { fallback: ReactNode; onUnavailable: () => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it's clear there's no editor
  useEffect(() => onUnavailable(), []);
  return <>{fallback}</>;
}

// CodeMirror and Yjs stay out of the first load.
const loadSharedField = () => import('./SharedField');
const SharedField = lazy(() => loadSharedField().catch(() => ({ default: ChunkUnavailable })));

/** At most this long for a card's text to arrive, however it's late: a stuck chunk or a session that doesn't answer. */
const LIVE_WAIT_MS = 5000;
const PRELOAD_WAIT_MS = 2000;

/** Fetches the editor once the browser is idle, so that opening a card costs one round trip. Returns a cancel. */
export function preloadSharedField(): () => void {
  const load = () => void loadSharedField().catch(() => {}); // opening a card finds out, and goes solo
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(load, { timeout: PRELOAD_WAIT_MS });
    return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(load, PRELOAD_WAIT_MS);
  return () => clearTimeout(timer);
}

/** A text-like control that sends one value when it loses focus (or Enter), and only if it changed. */
function Commit({
  id,
  label,
  value,
  multiline,
  singleLine,
  type = 'text',
  className,
  placeholder,
  autoFocus,
  readOnly,
  tabIndex,
  list,
  maxLength,
  onCommit,
}: {
  id?: string;
  /** A datalist's id: suggestions for a single-line input. */
  list?: string;
  maxLength?: number;
  label: string;
  value: string;
  /** A growing textarea; Enter adds a line. */
  multiline?: boolean;
  /** A growing textarea that wraps long text but takes no newline: Enter commits. */
  singleLine?: boolean;
  type?: 'text' | 'number' | 'date' | 'url';
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** Shows the value without taking edits. */
  readOnly?: boolean;
  tabIndex?: number;
  /** Return false to refuse the value: the control shows the saved value again. */
  onCommit: (value: string) => unknown;
}) {
  const props = {
    id,
    'aria-label': label,
    defaultValue: value,
    className,
    placeholder,
    autoFocus,
    readOnly,
    tabIndex,
    onBlur: (e: { currentTarget: { value: string } }) => {
      if (!readOnly && e.currentTarget.value !== value && onCommit(e.currentTarget.value) === false)
        e.currentTarget.value = value;
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !multiline) {
        e.preventDefault();
        e.currentTarget.blur();
      }
    },
  };
  // key: a remote edit remounts the control with the new value
  return multiline || singleLine ? (
    <textarea key={value} {...props} rows={1} />
  ) : (
    <input key={value} {...props} type={type} list={list} maxLength={maxLength} />
  );
}

function fieldValue(field: FieldDef, raw: string): string | number | null {
  if (raw.trim() === '') return null;
  if (field.kind === 'number') return Number.isFinite(Number(raw)) ? Number(raw) : null;
  return raw;
}

/** Round for a person, square for an agent — the same language as on the card. */
function Avatar({ board, owner }: { board: Board; owner: NonNullable<Card['owner']> }) {
  if (owner.kind === 'person') {
    const person = board.people.find((p) => p.id === owner.id);
    return <span className="cm-av">{person?.initials ?? '?'}</span>;
  }
  const name = board.agents.find((a) => a.id === owner.id)?.name ?? owner.id;
  return <span className="cm-av agent">{name.slice(0, 2).toUpperCase()}</span>;
}

function ActorAvatar({ board, actor }: { board: Board; actor: Actor }) {
  return (
    <Avatar
      board={board}
      owner={actor.kind === 'person' ? { kind: 'person', id: actor.personId } : { kind: 'agent', id: actor.agentId }}
    />
  );
}

/** A short sample of the relation's line, in its colour and dash style. */
function LineSample({ type }: { type: RelationTypeDef | undefined }) {
  const dash = type?.line === 'dashed' ? '5 3' : type?.line === 'dotted' ? '1.5 3' : undefined;
  return (
    <svg className="cm-line" viewBox="0 0 28 6" aria-hidden="true">
      <line
        x1="1"
        y1="3"
        x2="27"
        y2="3"
        stroke={type?.color ?? '#8a94a6'}
        strokeWidth="2.5"
        strokeDasharray={dash}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Cross() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function Swap() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 5.5h10M10.5 3l2.5 2.5-2.5 2.5M13 10.5H3M5.5 8L3 10.5 5.5 13" />
    </svg>
  );
}

function Chevron() {
  return (
    <svg className="cm-chevron" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M3 4.5l3 3 3-3" />
    </svg>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cm-section">
      <h3 className="cm-label">{title}</h3>
      {children}
    </section>
  );
}

/**
 * A title or description typed in together. Until its text is there, a stand-in shows the saved text as loading, and
 * takes neither focus nor typing. If that lasts, the card goes solo rather than stay read-only.
 */
function SharedSlot({
  card,
  field,
  shared,
  fallback,
  onUnavailable,
  ...rest
}: {
  card: Card;
  field: TextField;
  shared: NonNullable<ComponentProps<typeof CardEditor>['sharedText']>;
  fallback: ReactNode;
  label: string;
  className: string;
  placeholder?: string;
  readOnly: boolean;
  onUnavailable: () => void;
  unconfirmed?: (read: () => Promise<UnconfirmedEdit | null>) => void;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(onUnavailable, LIVE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [ready, onUnavailable]);
  const loading = (
    <div data-shared-fallback="" aria-busy="true">
      {fallback}
    </div>
  );
  return (
    <Suspense fallback={loading}>
      <SharedField
        boardId={shared.boardId}
        cardId={card.id}
        field={field}
        connection={shared.connection}
        me={shared.me}
        saved={card[field]}
        fallback={loading}
        onUnavailable={onUnavailable}
        onReady={() => setReady(true)}
        {...rest}
      />
    </Suspense>
  );
}

const GONE_TEXT = { card: 'The other card was deleted', board: 'The other board is not on this canvas' } as const;

/** The card's links to cards on other boards: each with its state, why it dangles, and Remove for those who may. */
function CardLinks({ card, board, readOnly }: { card: Card; board: Board; readOnly: boolean }) {
  const { links, endOf, boardTitleOf, actorLabel, sendLink } = useContext(LinksContext);
  const roles = useContext(RolesContext);
  const [error, setError] = useState<string | null>(null);
  const mine = links.filter(
    (l) =>
      (l.from.boardId === board.id && l.from.cardId === card.id) ||
      (l.to.boardId === board.id && l.to.cardId === card.id),
  );
  if (mine.length === 0) return null;
  return (
    <Section title="Links to other boards">
      <ul className="cm-list" data-testid="card-links">
        {mine.map((l) => {
          const out = l.from.boardId === board.id && l.from.cardId === card.id;
          const otherRef = out ? l.to : l.from;
          const other = endOf(otherRef);
          const type = LINK_TYPES.find((t) => t.id === l.typeId);
          const via = readOnly ? null : removeVia(roles, l, board.id);
          const reverse = readOnly ? null : reverseVia(roles, l, board.id);
          const decidedBy = l.decidedBy ? actorLabel(l[consentingEnd(l)].boardId, l.decidedBy.by) : '';
          return (
            <li className="cm-row cm-rel" key={l.id} data-testid={`card-link-${l.id}`}>
              <span className="cm-rel-title">
                {`${type ? relationReading(type, out ? 'from' : 'to', other.cardTitle) : `${l.typeId} ${other.cardTitle}`} (${other.boardTitle})`}
              </span>
              <span className="muted">{stateText(l, boardTitleOf(otherRef.boardId), decidedBy)}</span>
              {other.gone && <span className="error">{GONE_TEXT[other.gone]}</span>}
              {reverse !== null && !(type && isSymmetric(type)) && (
                <button
                  type="button"
                  className="cm-icon-btn cm-reveal"
                  aria-label="Reverse link"
                  title="Reverse link"
                  onClick={() => {
                    setError(null);
                    sendLink({ type: 'link.reverse', linkId: l.id, via: reverse }).catch((e: Error) =>
                      setError(errorText(e)),
                    );
                  }}
                >
                  <Swap />
                </button>
              )}
              {via !== null && (
                <button
                  type="button"
                  className="cm-icon-btn cm-reveal"
                  aria-label="Remove link"
                  title="Remove link"
                  onClick={() => {
                    setError(null);
                    sendLink({ type: 'link.remove', linkId: l.id, boardId: via }).catch((e: Error) =>
                      setError(errorText(e)),
                    );
                  }}
                >
                  <Cross />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Section>
  );
}

/**
 * The full card editor (shown in the card modal): every control sends one `card.update` (or status / note / relation /
 * delete command) when it settles.
 */
/** The heading of a relation group: the phrase, or "<Name> this card" for the target side of a type without an inverse. */
function groupName(types: readonly RelationTypeDef[], typeId: string, side: 'from' | 'to'): string {
  const type = types.find((t) => t.id === typeId);
  if (type && side === 'to' && !hasInverse(type)) return `${type.name} this card`;
  return phraseForTypeId(types, typeId, side);
}

export function CardEditor({
  card,
  board,
  onCommand,
  readOnly = false,
  onClose,
  escapeRef,
  sharedText,
  clone,
  alsoOn,
  initialTab = 'details',
}: {
  card: Card;
  board: Board;
  onCommand: Send;
  /** The tab a card opens on (the right-click menu's History). */
  initialTab?: CardTab;
  /** The card is open from a clone of it: it is deleted on its own board, so there is Remove instead of Delete. */
  clone?: CloneHeader;
  /** The boards that also show this card. */
  alsoOn?: readonly AlsoOnRow[];
  /** Viewers: every value shows, nothing offers a change. */
  readOnly?: boolean;
  /** Shows the ✕ in the header. */
  onClose?: () => void;
  /** Set while a pop-up is open to a function that closes it: the modal's Esc calls it before closing itself. */
  escapeRef?: MutableRefObject<(() => void) | null>;
  /** The socket to type together over. Without it, or if it isn't open when the card opens, the fields are solo. */
  sharedText?: {
    connection: LiveConnection;
    /** The card's board: what is typed goes to that board's session. */
    boardId: Id;
    me: { name: string; color: string };
    /** Told how to read a field's text that only this client holds, when the socket is down. */
    unconfirmed?: (field: TextField, read: () => Promise<UnconfirmedEdit | null>) => void;
  };
}) {
  // Decided once per open: a socket arriving later doesn't switch an open card.
  const [solo, setSolo] = useState(() => sharedText?.connection.state !== 'open');
  // Link changes are canvas-log entries: an open History tab refetches when the canvas's links change.
  const { links: canvasLinks } = useContext(LinksContext);
  const linksKey = useMemo(() => JSON.stringify(canvasLinks), [canvasLinks]);
  const goSolo = useCallback(() => setSolo(true), []);
  const [confirming, setConfirming] = useState(false);
  // The tab belongs to a card: another card in the same editor opens on Details.
  const [tabOf, setTabOf] = useState<{ cardId: Id; tab: CardTab }>({ cardId: card.id, tab: initialTab });
  const tab: CardTab = tabOf.cardId === card.id ? tabOf.tab : initialTab;
  const setTab = (next: CardTab) => setTabOf({ cardId: card.id, tab: next });
  const onTabKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const next = CARD_TABS[(CARD_TABS.indexOf(tab) + 1) % CARD_TABS.length] as CardTab;
    setTab(next);
    document.getElementById(`cm-tab-${next}`)?.focus();
  };
  const [note, setNote] = useState('');
  const [statusAt, setStatusAt] = useState<{ x: number; y: number } | null>(null);
  const statusChip = useRef<HTMLButtonElement>(null);
  // A brainstorm board's stickies carry no status: its type refuses card.setStatus, so the chip is not drawn.
  const allowsStatus = boardAllows(board, 'card.setStatus');
  if (escapeRef) escapeRef.current = statusAt ? () => setStatusAt(null) : null;
  const [editingLink, setEditingLink] = useState(false);
  const laneValueCards = board.lanes.find((l) => l.id === card.laneId)?.valueCards ?? [];
  const linkedIds = card.valueCardIds ?? [];
  const update = (patch: CardPatch) => onCommand({ type: 'card.update', cardId: card.id, patch });
  // A key another card holds is refused by the server (#52): its reason shows under the input.
  const [keyError, setKeyError] = useState<string | null>(null);
  const setKey = (v: string) => {
    setKeyError(null);
    onCommand({ type: 'card.update', cardId: card.id, patch: { key: v.trim() } }, (e) => setKeyError(errorText(e)));
  };
  // Reading the history is what the sync marks ask for: opening it clears them (design D12), once per open.
  const hasMarks = (card.syncMarks?.length ?? 0) > 0;
  const clearedFor = useRef<Id | null>(null);
  useEffect(() => {
    if (tab === 'history' && hasMarks && !readOnly && clearedFor.current !== card.id) {
      clearedFor.current = card.id;
      onCommand({ type: 'card.syncMarks', cardId: card.id, marks: null });
    }
  }, [tab, hasMarks, readOnly, card.id, onCommand]);
  // A sync from the tracker owns these fields of a linked card (T2): shown read-only, with the reason.
  const syncLock = useSyncLock(board.id, card.external !== undefined);
  const synced = new Set<SyncedField>(lockedCard(card, syncLock) ? syncLock?.fields : []);
  const locked = (field: SyncedField) => readOnly || synced.has(field);
  const status = board.statuses.find((s) => s.id === card.statusId);
  const type = board.types.find((t) => t.id === card.typeId);
  const lane = board.lanes.find((l) => l.id === card.laneId);
  const ownerValue = card.owner ? `${card.owner.kind}:${card.owner.id}` : '';
  const ownerName = card.owner
    ? card.owner.kind === 'person'
      ? board.people.find((p) => p.id === card.owner?.id)?.name
      : board.agents.find((a) => a.id === card.owner?.id)?.name
    : undefined;
  const relations = board.relations.filter((r) => r.from === card.id || r.to === card.id);
  const typeIds = [...new Set([...board.relationTypes.map((t) => t.id), ...relations.map((r) => r.typeId)])];
  // One group per phrase this card reads: "Blocks" and "Blocked by" are two groups of the same type.
  const groups = typeIds
    .flatMap((id) =>
      (['from', 'to'] as const).map((side) => ({
        id: `${id}:${side}`,
        type: board.relationTypes.find((t) => t.id === id),
        symmetric: (() => {
          const t = board.relationTypes.find((x) => x.id === id);
          return t ? isSymmetric(t) : false;
        })(),
        name: groupName(board.relationTypes, id, side),
        items: relations.filter((r) => r.typeId === id && (r.from === card.id) === (side === 'from')),
      })),
    )
    .filter((g) => g.items.length > 0);
  const linkHref = safeHref(card.link);
  const addNote = () => {
    const text = note.trim();
    if (!text) return;
    onCommand({ type: 'note.add', cardId: card.id, text });
    setNote('');
  };

  return (
    <div className="cm" style={{ '--status': status?.color ?? '#8a94a6' } as CSSProperties}>
      {clone && (
        <div className="cm-clone" data-testid="card-clone-header">
          <span>{`Linked clone on ${clone.hostTitle}: the card lives on ${clone.ownerTitle}`}</span>
          {clone.onRemove && (
            <button type="button" className="cm-btn" data-testid="card-clone-remove" onClick={clone.onRemove}>
              {`Remove from ${clone.hostTitle}`}
            </button>
          )}
        </div>
      )}
      <header className="cm-head">
        <div className="cm-head-top">
          <span className="cm-crumb">{lane?.title ?? 'Card'}</span>
          <ModalPresence cardId={card.id} />
          {solo && (
            <span className="cm-solo" role="status">
              Live editing unavailable
            </span>
          )}
          {onClose && (
            <button
              type="button"
              className="cm-icon-btn cm-close"
              aria-label="Close"
              title="Close (Esc)"
              onClick={onClose}
            >
              <Cross />
            </button>
          )}
        </div>
        {solo || !sharedText || synced.has('title') ? (
          <Commit
            label="Title"
            readOnly={locked('title')}
            singleLine
            className="cm-title"
            value={card.title}
            onCommit={(v) => {
              if (v.trim() === '') return false;
              update({ title: v.trim() });
            }}
          />
        ) : (
          <SharedSlot
            card={card}
            field="title"
            label="Title"
            className="cm-title"
            shared={sharedText}
            readOnly={readOnly}
            onUnavailable={goSolo}
            unconfirmed={(read) => sharedText.unconfirmed?.('title', read)}
            fallback={
              <Commit
                label="Title"
                readOnly
                tabIndex={-1}
                singleLine
                className="cm-title"
                value={card.title}
                onCommit={() => {}}
              />
            }
          />
        )}
        {synced.size > 0 && syncLock && (
          <p className="cm-synced" data-testid="cm-synced">
            {`${[...synced].map((f) => f[0]!.toUpperCase() + f.slice(1)).join(', ')} synced from ${providerLabel(syncLock.provider)}: change them there.`}
          </p>
        )}
        <div className="cm-chips">
          {allowsStatus && (
            <button
              type="button"
              ref={statusChip}
              className="cm-chip cm-status"
              aria-label={`Status: ${status?.name ?? card.statusId}`}
              disabled={locked('status')}
              aria-haspopup="true"
              aria-expanded={!!statusAt}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setStatusAt(statusAt ? null : { x: r.left, y: r.bottom + 6 });
              }}
            >
              <span className="cm-status-badge" aria-hidden="true">
                {status?.badge}
              </span>
              {status?.name ?? card.statusId}
              <Chevron />
            </button>
          )}
          <label className="cm-chip cm-select">
            {type ? (
              <span aria-hidden="true">
                <span className="cm-type-icon">{type.icon}</span> {type.name}
              </span>
            ) : (
              <span aria-hidden="true" className="cm-chip-empty">
                No type
              </span>
            )}
            <Chevron />
            <select
              aria-label="Type"
              disabled={locked('type')}
              value={card.typeId ?? ''}
              onChange={(e) => update({ typeId: e.target.value || null })}
            >
              <option value="">None</option>
              {board.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.icon} {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className={`cm-chip cm-select${card.priority ? ' cm-prio' : ''}`}>
            {card.priority ? (
              <PriorityBadge priority={card.priority} size="chip" />
            ) : (
              <>
                <span aria-hidden="true" className="cm-chip-empty">
                  No priority
                </span>
                <Chevron />
              </>
            )}
            <select
              aria-label="Priority"
              disabled={readOnly}
              value={card.priority ?? ''}
              onChange={(e) => update({ priority: e.target.value ? (Number(e.target.value) as 1 | 2 | 3 | 4) : null })}
            >
              <option value="">None</option>
              {[1, 2, 3, 4].map((p) => (
                <option key={p} value={p}>
                  P{p}
                </option>
              ))}
            </select>
          </label>
          <label className="cm-chip cm-select">
            {card.owner ? (
              <span aria-hidden="true" className="cm-owner">
                <Avatar board={board} owner={card.owner} />
                {ownerName ?? card.owner.id}
              </span>
            ) : (
              <span aria-hidden="true" className="cm-chip-empty">
                Unassigned
              </span>
            )}
            <Chevron />
            <select
              aria-label="Owner"
              disabled={locked('owner')}
              value={ownerValue}
              onChange={(e) => {
                const [kind, ...rest] = e.target.value.split(':');
                update({ owner: kind ? { kind: kind as 'person' | 'agent', id: rest.join(':') } : null });
              }}
            >
              <option value="">Nobody</option>
              {board.people.map((p) => (
                <option key={p.id} value={`person:${p.id}`}>
                  {p.name}
                </option>
              ))}
              {board.agents.map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {allowsStatus && statusAt && (
          <StatusPopup
            board={board}
            at={statusAt}
            anchor={statusChip}
            current={card.statusId}
            onPick={(statusId) => {
              setStatusAt(null);
              if (statusId !== card.statusId) onCommand({ type: 'card.setStatus', cardId: card.id, statusId });
            }}
            onClose={() => setStatusAt(null)}
          />
        )}
      </header>

      <div className="cm-tabs" role="tablist" aria-label="Card sections" onKeyDown={onTabKey}>
        {CARD_TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`cm-tab-${id}`}
            aria-controls={`cm-panel-${id}`}
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
          >
            {id === 'details' ? 'Details' : 'History'}
          </button>
        ))}
      </div>

      {tab === 'history' && (
        <div className="cm-body cm-body-history" role="tabpanel" id="cm-panel-history" aria-labelledby="cm-tab-history">
          <CardHistory boardId={board.id} cardId={card.id} version={board.version} linksKey={linksKey} />
        </div>
      )}
      {/* Hidden, not unmounted: the shared text sessions in it must outlive a look at the history. */}
      <div
        hidden={tab !== 'details'}
        className="cm-body"
        role="tabpanel"
        id="cm-panel-details"
        aria-labelledby="cm-tab-details"
      >
        <div className="cm-main">
          <Section title="Description">
            {solo || !sharedText || synced.has('description') ? (
              <Commit
                label="Description"
                readOnly={locked('description')}
                multiline
                className="cm-input cm-desc"
                placeholder="No description"
                value={card.description}
                onCommit={(v) => update({ description: v })}
              />
            ) : (
              <SharedSlot
                card={card}
                field="description"
                label="Description"
                className="cm-input cm-desc"
                placeholder="No description"
                shared={sharedText}
                readOnly={readOnly}
                onUnavailable={goSolo}
                unconfirmed={(read) => sharedText.unconfirmed?.('description', read)}
                fallback={
                  <Commit
                    label="Description"
                    readOnly
                    tabIndex={-1}
                    multiline
                    className="cm-input cm-desc"
                    placeholder="No description"
                    value={card.description}
                    onCommit={() => {}}
                  />
                }
              />
            )}
          </Section>
          {isTheme(card) && (
            <Section title="Gathered stickies">
              <ol className="cm-gathered" data-testid="gathered-list">
                {card.gathered?.map((g) => (
                  <li key={g.id}>
                    <strong>{g.title}</strong>
                    <span className="cm-gathered-by"> · {authorLabel(board, g.createdBy.by)}</span>
                    {g.description && <div className="cm-gathered-desc">{g.description}</div>}
                    {g.notes.length > 0 && (
                      <ul className="cm-gathered-notes">
                        {g.notes.map((n) => (
                          <li key={n.id} data-testid={`gathered-note-${n.id}`}>
                            <b>{authorLabel(board, n.by)}</b> <time dateTime={n.at}>{formatStamp(n.at)}</time>
                            <p>{n.text}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            </Section>
          )}
          <TypeFields card={card} board={board} onCommand={onCommand} readOnly={readOnly} />
          {board.fields.length > 0 && (
            <Section title="Fields">
              <div className="cm-fields">
                {board.fields.map((f) => {
                  const raw = card.fields[f.id];
                  const set = (value: string | number | null) => update({ fields: { [f.id]: value } });
                  const href = f.kind === 'link' && typeof raw === 'string' ? safeHref(raw) : null;
                  return (
                    <div className={`cm-field${f.kind === 'longtext' ? ' wide' : ''}`} key={f.id}>
                      <label className="cm-field-label" htmlFor={`cm-field-${f.id}`}>
                        {f.name}
                      </label>
                      {f.kind === 'person' ? (
                        <select
                          id={`cm-field-${f.id}`}
                          className="cm-input"
                          aria-label={f.name}
                          disabled={readOnly}
                          value={String(raw ?? '')}
                          onChange={(e) => set(e.target.value || null)}
                        >
                          <option value="">Nobody</option>
                          {board.people.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Commit
                          id={`cm-field-${f.id}`}
                          label={f.name}
                          readOnly={readOnly}
                          className="cm-input"
                          value={raw == null ? '' : String(raw)}
                          multiline={f.kind === 'longtext'}
                          placeholder={f.kind === 'link' ? 'Paste a link' : 'Empty'}
                          type={
                            f.kind === 'number'
                              ? 'number'
                              : f.kind === 'date'
                                ? 'date'
                                : f.kind === 'link'
                                  ? 'url'
                                  : 'text'
                          }
                          onCommit={(v) => set(fieldValue(f, v))}
                        />
                      )}
                      {href && (
                        <a href={href} target="_blank" rel="noreferrer noopener" className="cm-field-open">
                          Open ↗
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </Section>
          )}
        </div>

        <aside className="cm-side">
          {laneValueCards.length > 0 && (
            <Section title="Value cards">
              <div className="cm-fields" data-testid="vc-picker">
                {laneValueCards.map((v) => {
                  const on = linkedIds.includes(v.id);
                  return (
                    <label key={v.id} className="cm-vc-toggle">
                      <input
                        type="checkbox"
                        disabled={readOnly}
                        checked={on}
                        onChange={() =>
                          update({ valueCardIds: on ? linkedIds.filter((id) => id !== v.id) : [...linkedIds, v.id] })
                        }
                      />{' '}
                      {v.title}
                    </label>
                  );
                })}
              </div>
            </Section>
          )}
          <Section title="Relations">
            {groups.length === 0 ? (
              <p className="cm-empty">
                {readOnly ? 'No relations yet' : "No relations yet — drag from a card's handle to add one"}
              </p>
            ) : (
              groups.map((g) => {
                const name = g.name;
                return (
                  <fieldset className="cm-rel-group" key={g.id}>
                    <legend className="cm-rel-type">
                      <LineSample type={g.type} />
                      {name}
                    </legend>
                    <ul className="cm-list">
                      {g.items.map((r) => {
                        const otherId = r.from === card.id ? r.to : r.from;
                        const other = board.cards.find((c) => c.id === otherId);
                        const otherStatus = board.statuses.find((s) => s.id === other?.statusId);
                        return (
                          <li className="cm-row cm-rel" key={r.id}>
                            <span
                              className="cm-dot"
                              style={{ background: otherStatus?.color ?? '#8a94a6' }}
                              title={otherStatus?.name}
                            />
                            <span className="cm-rel-title">{other?.title ?? otherId}</span>
                            {!readOnly && !g.symmetric && (
                              <button
                                type="button"
                                className="cm-icon-btn cm-reveal"
                                aria-label="Reverse relation"
                                title="Reverse relation"
                                onClick={() => onCommand({ type: 'relation.reverse', relationId: r.id })}
                              >
                                <Swap />
                              </button>
                            )}
                            {!readOnly && (
                              <button
                                type="button"
                                className="cm-icon-btn cm-reveal"
                                aria-label="Remove relation"
                                title="Remove relation"
                                onClick={() => onCommand({ type: 'relation.remove', relationId: r.id })}
                              >
                                <Cross />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </fieldset>
                );
              })
            )}
          </Section>

          <CardLinks card={card} board={board} readOnly={readOnly} />

          <Section title="Group">
            <Commit
              label="Group"
              readOnly={readOnly}
              className="cm-input"
              placeholder="A theme, e.g. Calendar"
              list={`cm-groups-${card.id}`}
              maxLength={MAX_GROUP_LENGTH}
              value={card.group ?? ''}
              onCommit={(v) => update({ group: v.trim() })}
            />
            <datalist id={`cm-groups-${card.id}`}>
              {groupsOf(board, card.laneId).map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Section>

          <Section title="Key">
            <Commit
              label="Key"
              readOnly={readOnly}
              className="cm-input"
              placeholder="Your stable name, e.g. MEM-482"
              maxLength={MAX_KEY_LENGTH}
              value={card.key ?? ''}
              onCommit={setKey}
            />
            {keyError && (
              <p role="alert" className="error">
                {keyError}
              </p>
            )}
          </Section>

          <Section title="Link">
            {card.link && !editingLink ? (
              <div className="cm-link">
                {linkHref ? (
                  <a href={linkHref} target="_blank" rel="noreferrer noopener" title={linkHref}>
                    {linkHref.replace(/^https?:\/\//, '')}
                  </a>
                ) : (
                  <span className="cm-link-text">{card.link}</span>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    className="cm-text-btn"
                    aria-label="Edit link"
                    onClick={() => setEditingLink(true)}
                  >
                    Edit
                  </button>
                )}
              </div>
            ) : (
              <Commit
                label="Link"
                readOnly={readOnly}
                type="url"
                className="cm-input"
                placeholder="Paste a link"
                autoFocus={editingLink}
                value={card.link ?? ''}
                onCommit={(v) => {
                  setEditingLink(false);
                  update({ link: v.trim() || null });
                }}
              />
            )}
          </Section>

          <Section title="Notes">
            {card.notes.length === 0 ? (
              <p className="cm-empty">No notes yet</p>
            ) : (
              <ul className="cm-list cm-notes">
                {card.notes.map((n) => (
                  <li className="cm-row cm-note" key={n.id}>
                    <ActorAvatar board={board} actor={n.by} />
                    <div className="cm-note-body">
                      <div className="cm-note-meta">
                        <b>{authorLabel(board, n.by)}</b>
                        <time dateTime={n.at}>{formatStamp(n.at)}</time>
                      </div>
                      <p>{n.text}</p>
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        className="cm-icon-btn cm-reveal"
                        aria-label="Remove note"
                        title="Remove note"
                        onClick={() => onCommand({ type: 'note.remove', cardId: card.id, noteId: n.id })}
                      >
                        <Cross />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <input
                className="cm-input"
                aria-label="New note"
                placeholder="Add a note — Enter to save"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addNote();
                }}
              />
            )}
          </Section>

          {alsoOn && alsoOn.length > 0 && (
            <Section title="Also on">
              <ul className="cm-list" data-testid="card-clones">
                {alsoOn.map((row) => (
                  <li className="cm-row" key={row.id} data-testid={`card-clone-${row.id}`}>
                    <span className="cm-rel-title">
                      {row.laneTitle ? `${row.boardTitle} · ${row.laneTitle}` : row.boardTitle}
                    </span>
                    {row.onRemove && (
                      <button type="button" className="cm-btn" onClick={row.onRemove}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title="Activity">
            <ul className="cm-list cm-activity">
              <li className="cm-row">
                <ActorAvatar board={board} actor={card.createdBy.by} />
                <span>{provenanceText(board, card)}</span>
              </li>
              {card.updatedAt !== card.createdBy.at && (
                <li className="cm-row cm-muted">Last changed {formatStamp(card.updatedAt)}</li>
              )}
            </ul>
          </Section>
        </aside>
      </div>

      {!readOnly && !clone && (
        <footer hidden={tab !== 'details'} className={`cm-foot${confirming ? ' confirming' : ''}`}>
          {confirming ? (
            <>
              <span className="cm-foot-warn">Delete this card for everyone on the board?</span>
              <button type="button" className="cm-btn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="cm-btn cm-btn-danger"
                onClick={() => onCommand({ type: 'card.delete', cardId: card.id as Id })}
              >
                Confirm delete
              </button>
            </>
          ) : (
            <button type="button" className="cm-btn cm-btn-quiet-danger" onClick={() => setConfirming(true)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
              </svg>
              Delete
            </button>
          )}
        </footer>
      )}
    </div>
  );
}
