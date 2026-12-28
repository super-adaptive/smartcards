import { Handle, type Node, type NodeProps, Position } from '@xyflow/react';
import { Link } from 'lucide-react';
import { createContext, memo, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { authorLabel } from '../../shared/authors';
import { brainstormOf, isTheme } from '../../shared/brainstorm';
import { CARD_H, CARD_W } from '../../shared/layout';
import type { CardRef } from '../../shared/links';
import { externalMark, externalName } from '../../shared/trackers';
import type { AgentDef, Board, Card, CardTypeDef, Command, Id, Person, StatusDef } from '../../shared/types';
import { stickyCount } from '../brainstorm/brainstorm';
import '../brainstorm/Brainstorm.css';
import '../effects/celebrations.css';
import { TypeFace } from '../cardTypes/TypeFace';
import { cardTypeState, useCardTypes } from '../cardTypes/useCardTypes';
import { CardPresence } from '../live/CardPresence';
import { CardBack } from './CardBack';
import { ClonedOnChip, CloneLocationChip } from './CloneChip';
import { type ClonedOn, cloneMarkText, goneText } from './clones';
import { useDragCloneMark } from './dragMode';
import '../storyMap/StoryMap.css';
import { PriorityBadge } from './PriorityBadge';
import { useBoardAccess } from './roles';
import { type BoardScope, useBoardScope } from './scopes';
import type { Lod } from './zoom';

export const NO_LOOKUPS: CardLookups = { statuses: [], types: [], people: [], agents: [] };
const NO_BOARD: { current: Board | null } = { current: null };

/** The level of detail every card renders at (one for the whole canvas); far never reaches a CardNode (hidden there). */
export const LodContext = createContext<Lod>('close');

/** Flip and title-edit state shared with a board's cards, so changing them never rebuilds the React Flow nodes. */
export interface CardUi {
  flipped: ReadonlySet<Id>;
  editingId: Id | null;
  finishEdit: (cardId: Id, title: string, escaped: boolean) => void;
  /** Send one of my own commands (undoable, errors shown as a notice). */
  run: (command: Command) => void;
  /** Cards changed since the baseline; they carry a blue dot. */
  changedIds: ReadonlySet<Id>;
  /** Cards that arrived during the running check-in; they carry a "New" flag. */
  newIds: ReadonlySet<Id>;
}

/**
 * What a card's front reads from the board besides the card itself. Its identity changes only when one of these lists
 * does, so a change to one card (a remote drop, a neighbour's title) leaves every other card's node untouched.
 */
export interface CardLookups {
  statuses: StatusDef[];
  types: CardTypeDef[];
  people: Person[];
  agents: AgentDef[];
}

/**
 * The node holds its board's id and the card alone: a node whose card is unchanged keeps its identity and is not
 * rendered again. Everything else a card shows comes from its board's scope.
 */
export type CardNodeData = {
  boardId: Id;
  card: Card;
  /** Set on a linked clone: the card is the owner's, drawn at the clone's place in the owner's look. */
  clone?: CloneNodeData;
  /** Set on an owning card that other boards show: where (F15: node data, never a canvas-wide context). */
  clonedOn?: readonly ClonedOn[];
};
/** What a clone's node needs of its owner. `ownerTitle` is the board's id when the board is gone: not a title. */
export interface CloneNodeData {
  of: CardRef;
  gone: 'card' | 'board' | null;
  ownerTitle: string;
  laneTitle: string | null;
  lookups: CardLookups;
  /** On a story map: a released slot, which says "Released" instead of the generic clone mark. */
  released?: boolean;
  /** On a story map: the lane the main card moved to when it left its column's lane ("Now in …"). */
  movedTo?: string | null;
}
export type CardFlowNode = Node<CardNodeData, 'card'>;

function Owner({ card, lookups }: { card: Card; lookups: CardLookups }) {
  if (!card.owner) return <span />;
  const { kind, id } = card.owner;
  if (kind === 'person') {
    const person = lookups.people.find((p) => p.id === id);
    return (
      <span className="owner">
        <span className="av">{person?.initials ?? '?'}</span>
        {person?.name ?? id}
      </span>
    );
  }
  const agent = lookups.agents.find((a) => a.id === id);
  return (
    <span className="owner">
      <span className="av agent">{(agent?.name ?? id).slice(0, 2).toUpperCase()}</span>
      {agent?.name ?? id}
    </span>
  );
}

/** Agent avatar plus "for DV" (asked by a person) or ✦ (own initiative) for cards an agent created. */
function Provenance({ card, lookups }: { card: Card; lookups: CardLookups }) {
  const by = card.createdBy.by;
  if (by.kind !== 'agent') return null;
  const name = lookups.agents.find((a) => a.id === by.agentId)?.name ?? by.agentId;
  const person = by.initiative === 'request' ? lookups.people.find((p) => p.id === by.onBehalfOf) : undefined;
  return (
    <span className="prov" title={`Created by ${name}`}>
      <span className="av agent">{name.slice(0, 2).toUpperCase()}</span>
      {by.initiative === 'request' ? (
        <span className="prov-for">for {person?.initials ?? by.onBehalfOf}</span>
      ) : (
        <span className="prov-self">✦</span>
      )}
    </span>
  );
}

/** A card whose code type is not loaded: it stays a generic card, and its type data is kept read-only. */
function UnavailableBadge() {
  return (
    <span className="type-unavailable" data-testid="type-unavailable" title="This card's type is not installed">
      type unavailable
    </span>
  );
}

function TitleEditor({ card, finish }: { card: Card; finish: (title: string, escaped: boolean) => void }) {
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // React Flow keeps a new node hidden until it has measured it, and a hidden input cannot take focus: retry.
  useEffect(() => {
    let tries = 0;
    const timer = setInterval(() => {
      input.current?.focus();
      if (document.activeElement === input.current || ++tries > 40) clearInterval(timer);
    }, 25);
    return () => clearInterval(timer);
  }, []);
  const end = (value: string, escaped = false) => {
    if (done.current) return;
    done.current = true;
    finish(value, escaped);
  };
  return (
    <input
      className="title-edit nodrag nopan"
      ref={input}
      placeholder={card.title}
      aria-label="Card title"
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          end(e.currentTarget.value, e.key === 'Escape');
        }
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  );
}

/** The back reads the whole board, which changes with every change: only a flipped card subscribes to it. */
function LiveCardBack({ boardId, card, marks }: { boardId: Id; card: Card; marks?: ReactNode }) {
  const board = useBoardScope(boardId, boardOf);
  return board ? <CardBack card={card} board={board} marks={marks} /> : null;
}

const boardOf = (s: BoardScope) => s.board;
const lookupsOf = (s: BoardScope) => s.lookups;
const uiOf = (s: BoardScope) => s.ui;
const popIdsOf = (s: BoardScope) => s.celebrating.popIds;
const boardRefOf = (s: BoardScope) => s.boardRef;
/** Whether the board is a brainstorm board, where cards are stickies and themes (a boolean: cheap to compare). */
const brainstormBoardOf = (s: BoardScope) => brainstormOf(s.board) !== null;
/** Why this card's link has lost its other end, if it has (a string, so a card re-renders only when it changes). */
const danglingOf = (cardId: Id) => (s: BoardScope) => s.decor.dangling?.get(cardId);
/** Marks are drawn over the card and never take a click: meeting gestures reach the card beneath (PR9-RF6). */
const NO_POINTER = { pointerEvents: 'none' } as const;

/** A clone whose card (or board) is gone: greyed, and the host's editors may take it off the board. */
function ClonePlaceholder({
  boardId,
  card,
  clone,
  showClose,
  run,
}: {
  boardId: Id;
  card: Card;
  clone: CloneNodeData & { gone: 'card' | 'board' };
  showClose: boolean;
  run: ((command: Command) => void) | undefined;
}) {
  const { canWrite } = useBoardAccess(boardId);
  return (
    <div className="flip" style={{ width: CARD_W, height: CARD_H }}>
      <div className="card-inner">
        <div
          className="card face clone-gone"
          data-testid={`clone-gone-${card.id}`}
          style={{ width: CARD_W, height: CARD_H, background: '#eceef2', borderTop: '6px solid #b8bec9' }}
        >
          <span className="clone-mark" title="Linked clone" style={NO_POINTER}>
            <Link aria-hidden size={11} />
          </span>
          <div className="clone-gone-text" data-testid={`clone-gone-${card.id}-text`} style={NO_POINTER}>
            {goneText(clone.gone, clone.ownerTitle)}
          </div>
          {showClose && canWrite && (
            <button
              type="button"
              className="clone-remove nodrag nopan"
              data-testid={`clone-remove-${card.id}`}
              onClick={() => run?.({ type: 'clone.remove', cloneId: card.id })}
            >
              Remove
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The tracker issue a card is linked to, as a small mark on the front: "GH #12", the full key as its title. */
function ExternalMark({ card, size }: { card: Card; size?: 'mid' }) {
  if (!card.external) return null;
  return (
    <span
      className={size === 'mid' ? 'ext-mark ext-mark-mid' : 'ext-mark'}
      data-testid={`ext-mark-${card.id}`}
      title={`Linked to ${externalName(card.external)}`}
    >
      {externalMark(card.external)}
    </span>
  );
}

/** A two-way sync flagged this card (a conflict or a value with no mapping): a dot on the front until its history is read. */
function SyncMark({ card }: { card: Card }) {
  if (!card.syncMarks?.length) return null;
  const conflict = card.syncMarks.some((m) => m.kind === 'conflict');
  return (
    <span
      className={conflict ? 'sync-mark sync-mark-conflict' : 'sync-mark'}
      data-testid={`sync-mark-${card.id}`}
      title={conflict ? 'Sync conflict: see the card history' : 'Not synced: see the card history'}
    />
  );
}

const DANGLING_TITLE = { card: 'Linked card was deleted', board: "Linked board isn't on this canvas" } as const;

/**
 * Mid and close looks are stacked and crossfaded; the footprint is the same at every level. Memoised: React Flow hands
 * the same props to a card nothing happened to, and that card is then not rendered again.
 */
export const CardNode = memo(function CardNode({ id, data }: NodeProps<CardFlowNode>) {
  const { card, boardId, clone, clonedOn } = data;
  // ⌥-dragged onto a board that takes a clone (M11): a drag-time mark, on the front only.
  const dragClone = useDragCloneMark(id);
  const hostLookups = useBoardScope(boardId, lookupsOf) ?? NO_LOOKUPS;
  // A clone is drawn in its owner's look: its statuses, types and people, not the host's.
  const lookups = clone?.lookups ?? hostLookups;
  const lod = useContext(LodContext);
  const ui = useBoardScope(boardId, uiOf);
  const { canWrite } = useBoardAccess(boardId);
  const popping = useBoardScope(boardId, popIdsOf)?.has(card.id) ?? false;
  const dangling = useBoardScope(boardId, danglingOf(card.id));
  const flipped = ui?.flipped.has(card.id) ?? false;
  const editing = ui?.editingId === card.id;
  // The back is built on the first flip and kept, so flipping back can animate.
  const [backBuilt, setBackBuilt] = useState(false);
  if (flipped && !backBuilt) setBackBuilt(true);
  const status = lookups.statuses.find((s) => s.id === card.statusId);
  const type = lookups.types.find((t) => t.id === card.typeId);
  const cardTypes = useCardTypes();
  const boardRef = useBoardScope(boardId, boardRefOf) ?? NO_BOARD;
  const brainstorm = useBoardScope(boardId, brainstormBoardOf) ?? false;
  const theme = brainstorm && isTheme(card);
  const sticky = brainstorm && !theme;
  const codeState = cardTypeState(cardTypes, { types: lookups.types }, card);
  const typeUnavailable = codeState?.unavailable === true;
  const front = (zoom: 'mid' | 'close') =>
    !clone && codeState?.type && boardRef.current ? (
      <TypeFace
        part="Front"
        codeType={codeState.codeType}
        type={codeState.type}
        card={card}
        board={boardRef.current}
        zoom={zoom}
      />
    ) : null;
  const color = status?.color ?? '#8a94a6';
  // Opaque: the status colour is mixed onto white, never laid over the canvas as alpha.
  const tint = `color-mix(in srgb, ${color} 18%, white)`;
  const showClose = lod === 'close';
  // Far: the canvas hides card nodes there (the far canvas and the minimap draw the cards from the board), so this is
  // a guard for a render that sees Far before its node is hidden: an empty box, cheap to draw. The handles stay
  // (unusable): React Flow keeps the handle positions it measures, and a relation line needs them at Mid and Close.
  if (lod === 'far')
    return (
      <div style={{ width: CARD_W, height: CARD_H }}>
        <Handle type="target" position={Position.Left} className="handle-off" />
        <Handle type="source" position={Position.Right} className="handle-off" />
      </div>
    );
  if (clone?.gone)
    return (
      <ClonePlaceholder
        boardId={boardId}
        card={card}
        clone={clone as CloneNodeData & { gone: 'card' | 'board' }}
        showClose={showClose}
        run={ui?.run}
      />
    );
  const markText = clone ? cloneMarkText(clone) : null;
  const released = clone?.released === true;
  const chip = (side: 'front' | 'back') =>
    clone && markText ? (
      <CloneLocationChip
        cardId={card.id}
        location={markText.location}
        title={markText.title}
        target={clone.of}
        side={side}
        detail={showClose ? 'full' : 'icon'}
      />
    ) : null;
  // At Close the chip sits in the layout flow of the close look (the title makes room); as an icon it is absolute.
  const frontChips = (
    <>
      {chip('front')}
      {clonedOn && <ClonedOnChip cardId={card.id} hosts={clonedOn} side="front" detail={showClose ? 'full' : 'icon'} />}
    </>
  );
  return (
    <div className={popping ? 'flip sab-done-pop' : 'flip'} style={{ width: CARD_W, height: CARD_H }}>
      {/* Outside the flipping box so the flip never mirrors them. Only usable (and visible) at close zoom, to who may write. */}
      {!clone && (
        <>
          <Handle type="target" position={Position.Left} className={showClose && canWrite ? undefined : 'handle-off'} />
          <Handle
            type="source"
            position={Position.Right}
            className={showClose && canWrite ? undefined : 'handle-off'}
          />
        </>
      )}
      {/* A 3D box only once it has a back (styles.css, `.turnable`): flat, a card is no layer of its own. */}
      <div className={`card-inner${backBuilt || flipped ? ' turnable' : ''}${flipped ? ' flipped' : ''}`}>
        <div
          className={`${dragClone ? 'card face drag-clone' : 'card face'}${sticky ? ' sticky' : ''}${theme ? ' theme' : ''}`}
          data-testid={`card-${card.id}`}
          data-status={card.statusId}
          // A sticky or a theme has its own look (Brainstorm.css), not the status colour.
          style={
            brainstorm
              ? { width: CARD_W, height: CARD_H }
              : { width: CARD_W, height: CARD_H, background: tint, borderTop: `6px solid ${color}` }
          }
        >
          {editing ? (
            <TitleEditor card={card} finish={(title, escaped) => ui?.finishEdit(card.id, title, escaped)} />
          ) : (
            <>
              <CardPresence boardId={clone?.of.boardId ?? boardId} cardId={clone?.of.cardId ?? card.id} />
              {dragClone && (
                <span className="drag-clone-mark" title="Let go to clone here" style={NO_POINTER}>
                  <Link size={14} aria-hidden="true" />
                </span>
              )}
              {markText && released && (
                <span
                  className="clone-mark story-released"
                  data-testid={`story-released-${card.id}`}
                  title={markText.title}
                  style={NO_POINTER}
                >
                  Released
                </span>
              )}
              {markText && brainstorm && clone && (
                <span
                  className="clone-mark sent-mark"
                  data-testid={`sent-${card.id}`}
                  title={markText.title}
                  style={NO_POINTER}
                >
                  Sent · now on {clone.ownerTitle}
                  {clone.laneTitle !== null && ` / ${clone.laneTitle}`}
                </span>
              )}
              {clone?.movedTo != null && (
                <div className="story-moved" data-testid={`story-moved-${card.id}`} style={NO_POINTER}>
                  Now in {clone.movedTo}
                </div>
              )}
              {!showClose && frontChips}
              {dangling && (
                <span
                  className="link-dangling"
                  data-testid={`link-dangling-${boardId}/${card.id}`}
                  title={DANGLING_TITLE[dangling]}
                >
                  ⛓
                </span>
              )}
              {ui?.changedIds.has(card.id) && (
                <span className="changed-dot" data-testid={`changed-${card.id}`} title="Changed since the baseline" />
              )}
              {ui?.newIds.has(card.id) && (
                <span className="new-flag" data-testid={`new-${card.id}`} title="Arrived during this check-in">
                  New
                </span>
              )}
              <div className={`look mid-look${showClose ? '' : ' on'}`} aria-hidden={showClose}>
                {!brainstorm && <span className="mid-dot" style={{ background: color }} title={status?.name} />}
                <span className="mid-title">{card.title}</span>
                <PriorityBadge priority={card.priority} size="mid" />
                {!showClose && <ExternalMark card={card} size="mid" />}
                {!showClose && <SyncMark card={card} />}
                {front('mid')}
                {typeUnavailable && <UnavailableBadge />}
              </div>
              <div className={`look close-look${showClose ? ' on' : ''}`} aria-hidden={!showClose}>
                <div className={card.priority ? 'meta with-prio' : 'meta'}>
                  <span>
                    {type ? `${type.icon} ${type.name}` : ''}
                    {typeUnavailable && <UnavailableBadge />}
                  </span>
                  <span className="meta-right">
                    {showClose && <ExternalMark card={card} />}
                    {showClose && <SyncMark card={card} />}
                    <Provenance card={card} lookups={lookups} />
                    <PriorityBadge priority={card.priority} />
                  </span>
                </div>
                <div className="title">{card.title}</div>
                {sticky && (
                  <div className="sticky-author" data-testid={`sticky-author-${card.id}`}>
                    {authorLabel(lookups, card.createdBy.by)}
                  </div>
                )}
                {theme && (
                  <div className="theme-count" data-testid={`theme-count-${card.id}`}>
                    {stickyCount(card.gathered?.length ?? 0)}
                  </div>
                )}
                {front('close')}
                {showClose && frontChips}
                <div className="foot">
                  <Owner card={card} lookups={lookups} />
                  {!brainstorm && (
                    <span className="badge" style={{ background: color }}>
                      {status ? `${status.badge} ${status.name}` : card.statusId}
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
        {backBuilt && (
          <div
            className="card face back"
            data-testid={`card-back-${card.id}`}
            style={{ width: CARD_W, height: CARD_H, background: tint, borderTop: `6px solid ${color}` }}
          >
            {/* A clone's back is the owner's card on the owner's board: its relations and fields are there. */}
            {clone ? (
              <LiveCardBack boardId={clone.of.boardId} card={{ ...card, id: clone.of.cardId }} marks={chip('back')} />
            ) : (
              <LiveCardBack
                boardId={boardId}
                card={card}
                marks={
                  clonedOn && (
                    <ClonedOnChip cardId={card.id} hosts={clonedOn} side="back" detail={showClose ? 'full' : 'icon'} />
                  )
                }
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
});
