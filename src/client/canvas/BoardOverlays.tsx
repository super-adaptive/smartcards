import { type ComponentProps, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { themeLocked } from '../../shared/brainstorm';
import { type Clone, clonesOf } from '../../shared/clones';
import { actorKey } from '../../shared/live';
import type { Actor, Board, Card, Id } from '../../shared/types';
import { errorText } from '../api';
import { CheckInBar } from '../checkin/CheckInBar';
import { Summary } from '../checkin/Summary';
import type { useCheckIn } from '../checkin/useCheckIn';
import { StatusPopup } from '../interaction/StatusPopup';
import { PresenceContext, useOpenCard } from '../live/CardPresence';
import { pointerColor } from '../live/color';
import type { LiveHandle } from '../live/useLive';
import { BoardSettings, type SectionId } from '../settings/BoardSettings';
import { CanvasToolsContext, ClonedOnContext } from './boardContexts';
import type { AlsoOnRow } from './CardEditor';
import { CardModal } from './CardModal';
import { type Acting, actingOn, useCloneTools } from './cloneActing';
import { RelationPicker } from './RelationPicker';
import { useBoardAccess } from './roles';
import { type Point, useBoardScope } from './scopes';
import type { BoardWrites } from './useBoardWrites';

const NOTICE_MS = 5000;

interface Props {
  board: Board;
  live: LiveHandle | null;
  me: Actor;
  /** My name on this board, for the people typing beside me in the card modal. */
  myName: string;
  writes: Pick<BoardWrites, 'run' | 'exec' | 'setNotice'>;
  checkIn: Pick<
    ReturnType<typeof useCheckIn>,
    'active' | 'pos' | 'ending' | 'prev' | 'next' | 'leave' | 'end' | 'summary' | 'closeSummary'
  >;
  /** The celebration's banner text, if one is showing. */
  banner: string | null;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  settingsButton: React.RefObject<HTMLButtonElement | null>;
  /** The section Board settings opens on (the frame menu's Access…); the default one when absent. */
  settingsSection?: SectionId;
  picker: { from: Id; to: Id; at: Point } | null;
  setPicker: (picker: null) => void;
  /** The card the modal shows, if it is open. */
  modalCard: Card | undefined;
  /** The card is open from this clone of it (then `modalCard` is undefined): the owner's card, in the host's scope. */
  modalClone?: Clone;
  /** The tab the card opens on (History from the right-click menu). */
  modalTab?: ComponentProps<typeof CardModal>['initialTab'];
  setModalId: (id: null) => void;
  /** Someone else deleted the card I was in. */
  deletedNotice: string | null;
  popup: { cardId: Id; at: Point } | null;
  setPopup: (popup: null) => void;
}

/** The focused board's overlays: settings, relation picker, check-in bar, summary, card modal and status pop-up. */
export function BoardOverlays({
  board,
  live,
  me,
  myName,
  writes: { run, exec, setNotice },
  checkIn,
  banner,
  settingsOpen,
  setSettingsOpen,
  settingsButton,
  settingsSection,
  picker,
  setPicker,
  modalCard,
  modalClone,
  modalTab,
  setModalId,
  deletedNotice,
  popup,
  setPopup,
}: Props) {
  const { canWrite, canManageBoard } = useBoardAccess(board.id);
  const tools = useCloneTools();
  const { liveOf } = useContext(CanvasToolsContext);
  const clonedOn = useContext(ClonedOnContext);
  // The owner's board of a clone the modal or the pop-up is on, as it is now (the scope renders this again on a change).
  const popupClone = popup ? clonesOf(board).find((k) => k.id === popup.cardId) : undefined;
  const popupOwner = useBoardScope(popupClone?.of.boardId ?? '', boardOf);
  const modalOwner = useBoardScope(modalClone?.of.boardId ?? '', boardOf);
  const cloneCard = modalClone && modalOwner?.cards.find((c) => c.id === modalClone.of.cardId);
  // The card went from its board while its clone's modal was open: the modal goes with it.
  const ownerLostCard = !!modalClone && !!modalOwner && !cloneCard;
  useEffect(() => {
    if (ownerLostCard) setModalId(null);
  }, [ownerLostCard, setModalId]);
  // The card of the clone a pop-up is on went from its board: the pop-up goes with it.
  const popupOwnerLostCard =
    !!popupClone && !!popupOwner && !popupOwner.cards.some((c) => c.id === popupClone.of.cardId);
  useEffect(() => {
    if (popupOwnerLostCard) setPopup(null);
  }, [popupOwnerLostCard, setPopup]);
  const alsoOnFor = (boardId: Id, cardId: Id): AlsoOnRow[] =>
    (clonedOn.get(boardId)?.get(cardId) ?? []).map(({ boardId: hostId, cloneId }) => {
      const hostWrites = tools.writesOf(hostId);
      const host = hostWrites?.boardRef.current;
      const laneId = host && clonesOf(host).find((k) => k.id === cloneId)?.laneId;
      return {
        id: `${hostId}/${cloneId}`,
        boardTitle: host?.title ?? hostId,
        laneTitle: host?.lanes.find((l) => l.id === laneId)?.title ?? null,
        onRemove:
          hostWrites && tools.canWriteOf(hostId)
            ? () => hostWrites.run({ type: 'clone.remove', cloneId }, (e) => setNotice(errorText(e)))
            : undefined,
      };
    });
  /** What the pop-up changes: the clone's owner's card, with the owner's statuses, or the board's own card. */
  const popupTarget: Acting | null = popup ? actingOn({ board, canWrite, run }, popup.cardId, tools) : null;
  if (popupTarget?.clone && popupOwner) {
    popupTarget.board = popupOwner;
    popupTarget.card = popupOwner.cards.find((c) => c.id === popupTarget.cardId);
  }
  const summary = checkIn.summary;
  const meKey = actorKey(me);
  const sharedText = useMemo(() => sharedFor(live, myName, meKey), [live, myName, meKey]);
  // A clone's modal types in the OWNER's room, where the card's text lives: a solo commit would revert a coworker's text.
  const ownerLive = modalClone ? (liveOf?.(modalClone.of.boardId) ?? null) : null;
  const ownerShared = useMemo(() => sharedFor(ownerLive, myName, meKey), [ownerLive, myName, meKey]);
  useOpenCard(ownerLive, cloneCard?.id ?? null);
  const endCheckIn = () => {
    setNotice(null);
    checkIn.end().catch((e: Error) => setNotice(errorText(e)));
  };
  return (
    <>
      {banner && !summary && (
        <div className="celebration-banner" role="status" data-testid="celebration-banner">
          {banner}
        </div>
      )}
      {settingsOpen && canManageBoard && (
        <BoardSettings
          key={settingsSection ?? ''}
          board={board}
          initialSection={settingsSection}
          exec={exec}
          onClose={() => setSettingsOpen(false)}
          returnFocus={() => settingsButton.current}
        />
      )}
      {picker && (
        <RelationPicker
          board={board}
          at={picker.at}
          fromTitle={board.cards.find((c) => c.id === picker.from)?.title ?? ''}
          toTitle={board.cards.find((c) => c.id === picker.to)?.title ?? ''}
          onPick={(typeId) => {
            setPicker(null);
            run({ type: 'relation.add', relation: { typeId, from: picker.from, to: picker.to } });
          }}
          onClose={() => setPicker(null)}
        />
      )}
      {checkIn.active && (
        <CheckInBar
          board={board}
          pos={checkIn.pos}
          ending={checkIn.ending}
          onPrev={checkIn.prev}
          onNext={checkIn.next}
          canEnd={canWrite}
          onEnd={endCheckIn}
          onLeave={checkIn.leave}
        />
      )}
      {summary && <Summary board={board} summary={summary} onClose={checkIn.closeSummary} />}
      {modalClone && cloneCard && modalOwner && (
        <PresenceContext.Provider value={ownerLive?.presence ?? null}>
          <CardModal
            key={modalClone.id}
            card={cloneCard}
            board={modalOwner}
            onCommand={(command, onError) => tools.writesOf(modalOwner.id)?.run(command, onError)}
            readOnly={!tools.canWriteOf(modalOwner.id)}
            onClose={() => setModalId(null)}
            onNotice={setNotice}
            clone={{
              hostTitle: board.title,
              ownerTitle: modalOwner.title,
              onRemove: canWrite
                ? () => run({ type: 'clone.remove', cloneId: modalClone.id }, (e) => setNotice(errorText(e)))
                : undefined,
            }}
            sharedText={ownerShared}
            alsoOn={alsoOnFor(modalOwner.id, cloneCard.id)}
            initialTab={modalTab}
          />
        </PresenceContext.Provider>
      )}
      {modalCard && (
        <PresenceContext.Provider value={live?.presence ?? null}>
          <CardModal
            key={modalCard.id}
            card={modalCard}
            board={board}
            onCommand={run}
            // A brainstorm theme is its board admin's to edit (R14).
            readOnly={!canWrite || (!canManageBoard && themeLocked(board, modalCard))}
            onClose={() => setModalId(null)}
            onNotice={setNotice}
            sharedText={sharedText}
            alsoOn={alsoOnFor(board.id, modalCard.id)}
            initialTab={modalTab}
          />
        </PresenceContext.Provider>
      )}
      {deletedNotice && (
        <div className="live-toast" role="status">
          {deletedNotice}
        </div>
      )}
      {popup && popupTarget && (
        <StatusPopup
          board={popupTarget.board}
          at={popup.at}
          current={popupTarget.card?.statusId ?? ''}
          onPick={(statusId) => {
            setPopup(null);
            if (popupTarget.card?.statusId === statusId) return;
            const command = { type: 'card.setStatus', cardId: popupTarget.cardId, statusId } as const;
            // A refusal of the owner's board shows on this board's notice line.
            if (popupTarget.clone) popupTarget.run(command, (e) => setNotice(errorText(e)));
            else popupTarget.run(command);
          }}
          onClose={() => setPopup(null)}
        />
      )}
    </>
  );
}

const boardOf = (s: { board: Board }) => s.board;

/** What the card editor types together over: this room's socket and who I am in it. */
const sharedFor = (room: LiveHandle | null, name: string, meKey: string) =>
  room ? { connection: room.connection, boardId: room.boardId, me: { name, color: pointerColor(meKey) } } : undefined;

/** The card the modal shows, and what tells me someone else deleted it while I was in it. */
export function useCardModal(board: Board, live: LiveHandle | null, myName: string) {
  const [modalId, setModalId] = useState<Id | null>(null);
  // The card modal closes when its card is gone (undo, or someone else deleted it). A clone's modal is the owner's card:
  // its clone is what must still be here (the owner's side closes it when the card is gone there).
  const modalCard = modalId ? board.cards.find((c) => c.id === modalId) : undefined;
  const modalClone = modalId && !modalCard ? clonesOf(board).find((k) => k.id === modalId) : undefined;
  useOpenCard(live, modalCard?.id ?? null);
  useEffect(() => {
    if (modalId && !modalCard && !modalClone) setModalId(null);
  }, [modalId, modalCard, modalClone]);

  // Someone else deleted the card I'm in. The change may have closed the modal already, so this outlives it.
  const [deletedNotice, setDeletedNotice] = useState<string | null>(null);
  const nameForNotice = useRef(myName);
  nameForNotice.current = myName;
  useEffect(
    () =>
      live?.connection.on('message', (m) => {
        if (m.t !== 'text.closed' || m.b !== live.boardId) return;
        setModalId((open) => (open === m.cardId ? null : open));
        if (m.by !== nameForNotice.current) setDeletedNotice(m.by ? `Deleted by ${m.by}` : 'This card was deleted');
      }),
    [live],
  );
  useEffect(() => {
    if (!deletedNotice) return;
    const timer = setTimeout(() => setDeletedNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [deletedNotice]);

  return { modalId, setModalId, modalCard, modalClone, deletedNotice };
}
