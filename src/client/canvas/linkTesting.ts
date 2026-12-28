import type { CanvasLink } from '../../shared/links';
import { LINK_TYPES } from '../../shared/links';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole as EffectiveRole } from '../../shared/roles';
import { asPerson } from '../../shared/testing';
import type { Id } from '../../shared/types';
import type { LinksValue } from './boardContexts';
import type { Roles } from './roles';

/** A link from board a to board b, waiting at the editor level unless said otherwise. */
export const testLink = (id: Id, over: Partial<CanvasLink> = {}): CanvasLink => ({
  id,
  typeId: LINK_TYPES[0]?.id ?? '',
  from: { boardId: 'a', cardId: 'a1' },
  to: { boardId: 'b', cardId: 'b1' },
  state: 'pending',
  askedFrom: 'from',
  approval: 'editor',
  createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  decidedBy: null,
  ...over,
});

export const rolesOf = (roles: Record<Id, EffectiveRole>): Roles => ({
  roles: new Map(Object.entries(roles)),
  canvas: null,
  orgAdmin: false,
  override: null,
  policies: DEFAULT_POLICIES,
});

/** A links context over two boards "Alpha" and "Beta" whose cards are titled by their ids. */
export const testLinks = (links: CanvasLink[], sendLink: LinksValue['sendLink']): LinksValue => ({
  links,
  sendLink,
  boardTitleOf: (id) => (id === 'a' ? 'Alpha' : id === 'b' ? 'Beta' : id),
  endOf: (ref) => ({ boardTitle: ref.boardId === 'a' ? 'Alpha' : 'Beta', cardTitle: `Card ${ref.cardId}`, gone: null }),
  actorLabel: () => 'Dana',
});
