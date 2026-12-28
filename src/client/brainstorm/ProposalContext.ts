import { createContext } from 'react';
import type { Id } from '../../shared/types';

/** The pending proposal that has the keyboard (Enter accepts, Esc rejects), and what its card's buttons and menu do. */
export interface ProposalActions {
  selected: { boardId: Id; proposalId: Id } | null;
  select(boardId: Id, proposalId: Id | null): void;
  accept(boardId: Id, proposalId: Id): void;
  reject(boardId: Id, proposalId: Id): void;
  /** The right-click (or menu key) on a proposal card. */
  menu(e: React.MouseEvent, boardId: Id, proposalId: Id): void;
}

const none = () => {};
export const ProposalContext = createContext<ProposalActions>({
  selected: null,
  select: none,
  accept: none,
  reject: none,
  menu: none,
});
