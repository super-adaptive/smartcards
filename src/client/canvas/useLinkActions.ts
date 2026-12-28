import { type RefObject, useCallback, useState } from 'react';
import type { CanvasChangeEntry, CanvasCommand } from '../../shared/canvas';
import { type CanvasLink, incomingLinksOf, LINK_TYPES, linkOutcome } from '../../shared/links';
import type { Actor, Board, Id } from '../../shared/types';
import { errorText } from '../api';
import type { UndoStack } from '../interaction/undo';
import { removeVia } from './linkAccess';
import { outcomeText } from './links';
import { parseNodeId } from './nodeIds';
import { boardAccess, type Roles } from './roles';

interface Inputs {
  sendCanvas: (command: CanvasCommand, actor: Actor) => Promise<CanvasChangeEntry>;
  undo: UndoStack;
  meRef: RefObject<Actor>;
  roles: Roles | null;
  links: readonly CanvasLink[];
  boardOf: (boardId: Id) => Board | undefined;
  /** Says a refusal where the canvas says things. */
  say: (message: string | null) => void;
}

/** A link being drawn: its ends, and where the type picker goes. */
interface Draft {
  from: { boardId: Id; cardId: Id };
  to: { boardId: Id; cardId: Id };
  at: { x: number; y: number };
}

/** What the picker for a draft shows: the start board's vocabulary is not used, the link types are. */
export interface LinkPickerProps {
  board: Board;
  fromTitle: string;
  toTitle: string;
  at: Draft['at'];
  types: typeof LINK_TYPES;
  outcome: string | null;
  onPick: (typeId: Id) => void;
  onClose: () => void;
}

/**
 * The client's side of links on the canvas: each link change is one step on the canvas undo stack; drawing a link
 * between two boards (the picker, then `link.add` through the start end); and the selected link edge, which Delete
 * removes and ⌘Z brings back. A person who may write neither end of a link removes nothing.
 */
export function useLinkActions({ sendCanvas, undo, meRef, roles, links, boardOf, say }: Inputs) {
  const sendLink = useCallback(
    (command: CanvasCommand): Promise<void> =>
      undo.track(
        sendCanvas(command, meRef.current).then((entry) => {
          undo.push(entry, { kind: 'canvas' });
        }),
      ),
    [sendCanvas, undo, meRef],
  );
  const sendSaying = (command: CanvasCommand) => {
    say(null);
    sendLink(command).catch((e: Error) => say(errorText(e)));
  };

  const [selectedId, setSelectedId] = useState<Id | null>(null);
  /** Delete on the selected link. True when a link was selected: the key is then not for a card or relation. */
  const removeSelected = (): boolean => {
    if (selectedId === null) return false;
    const link = links.find((l) => l.id === selectedId);
    setSelectedId(null);
    if (!link) return false;
    const boardId = removeVia(roles, link);
    if (boardId !== null) sendSaying({ type: 'link.remove', linkId: link.id, boardId });
    return true;
  };

  const [draft, setDraft] = useState<Draft | null>(null);
  /** A connection drawn between two boards: opens the picker when the start board may be written. */
  const draw = (fromNode: string, toNode: string, at: Draft['at'] | null) => {
    const from = parseNodeId(fromNode);
    const to = parseNodeId(toNode);
    if (!from || !to || from.boardId === to.boardId) return;
    if (!boardAccess(roles, from.boardId).canWrite) return;
    setDraft({
      from: { boardId: from.boardId, cardId: from.id },
      to: { boardId: to.boardId, cardId: to.id },
      at: at ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    });
  };
  const start = draft ? boardOf(draft.from.boardId) : undefined;
  const target = draft ? boardOf(draft.to.boardId) : undefined;
  let picker: LinkPickerProps | null = null;
  if (draft && start && target) {
    const outcome = linkOutcome(boardAccess(roles, target.id).canWrite, incomingLinksOf(target));
    picker = {
      board: start,
      fromTitle: start.cards.find((c) => c.id === draft.from.cardId)?.title ?? '',
      toTitle: target.cards.find((c) => c.id === draft.to.cardId)?.title ?? '',
      at: draft.at,
      types: LINK_TYPES,
      outcome: outcomeText(outcome, target.title),
      onPick: (typeId) => {
        setDraft(null);
        sendSaying({ type: 'link.add', link: { typeId, from: draft.from, to: draft.to }, via: 'from' });
      },
      onClose: () => setDraft(null),
    };
  }
  return { sendLink, selectedId, select: setSelectedId, removeSelected, draw, picker };
}
