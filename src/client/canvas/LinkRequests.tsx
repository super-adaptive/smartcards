import { useContext, useMemo, useState } from 'react';
import { type CanvasLink, LINK_TYPES, linkSentence } from '../../shared/links';
import type { Id } from '../../shared/types';
import { errorText } from '../api';
import { LinksContext } from './boardContexts';
import { decideAccess, removeVia } from './linkAccess';
import { linkRequests, stateText } from './links';
import { RolesContext } from './roles';

/** A link as a sentence, source first; a type that is gone reads as its id. */
const sentence = (link: CanvasLink, fromTitle: string, toTitle: string) =>
  linkSentence(LINK_TYPES.find((t) => t.id === link.typeId) ?? { name: link.typeId }, fromTitle, toTitle);

/**
 * The links waiting on a board and those it sent that haven't been accepted, each with the buttons the viewer's role
 * allows. A refusal is said on the line below.
 */
export function LinkRequests({ boardId }: { boardId: Id }) {
  const { links, boardTitleOf, endOf, actorLabel, sendLink } = useContext(LinksContext);
  const roles = useContext(RolesContext);
  const { asked, sent } = useMemo(() => linkRequests(links, boardId), [links, boardId]);
  const [notice, setNotice] = useState<string | null>(null);
  const send = (command: Parameters<typeof sendLink>[0]) => {
    setNotice(null);
    sendLink(command).catch((e: Error) => setNotice(errorText(e)));
  };
  const label = (link: CanvasLink) => sentence(link, endOf(link.from).cardTitle, endOf(link.to).cardTitle);
  const line = (link: CanvasLink) => {
    const from = endOf(link.from);
    const to = endOf(link.to);
    return (
      <span className="link-request-text">
        {sentence(link, `${from.cardTitle} (${from.boardTitle})`, `${to.cardTitle} (${to.boardTitle})`)}
      </span>
    );
  };
  return (
    <div className="link-requests" data-testid="link-requests">
      <h4>Asked of this board</h4>
      {asked.length === 0 && <p className="muted">Nothing is waiting</p>}
      <ul>
        {asked.map((link) => {
          const access = decideAccess(roles, link);
          return (
            <li key={link.id} data-testid={`link-request-${link.id}`}>
              {line(link)}
              <span className="muted">{`from ${actorLabel(boardId, link.createdBy.by)}`}</span>
              <span className="link-request-actions">
                <button
                  type="button"
                  aria-label={`Approve ${label(link)}`}
                  aria-describedby={access.allowed ? undefined : `need-${link.id}`}
                  disabled={!access.allowed}
                  onClick={() => send({ type: 'link.decide', linkId: link.id, state: 'active' })}
                >
                  Approve
                </button>
                <button
                  type="button"
                  aria-label={`Reject ${label(link)}`}
                  aria-describedby={access.allowed ? undefined : `need-${link.id}`}
                  disabled={!access.allowed}
                  onClick={() => send({ type: 'link.decide', linkId: link.id, state: 'rejected' })}
                >
                  Reject
                </button>
                {!access.allowed && <span className="muted" id={`need-${link.id}`}>{`Needs an ${access.needs}`}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <h4>Sent from this board</h4>
      {sent.length === 0 && <p className="muted">Nothing sent is waiting</p>}
      <ul>
        {sent.map((link) => {
          const via = removeVia(roles, link, boardId);
          const rejected = link.state === 'rejected';
          const other = link.askedFrom === 'from' ? link.to : link.from;
          return (
            <li key={link.id} data-testid={`link-sent-${link.id}`}>
              {line(link)}
              <span className="muted">
                {stateText(
                  link,
                  boardTitleOf(other.boardId),
                  link.decidedBy ? actorLabel(other.boardId, link.decidedBy.by) : '',
                )}
              </span>
              <span className="link-request-actions">
                <button
                  type="button"
                  disabled={via === null}
                  onClick={() => via !== null && send({ type: 'link.remove', linkId: link.id, boardId: via })}
                >
                  {rejected ? 'Dismiss' : 'Withdraw'}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {notice && (
        <p role="alert" className="error" data-testid="link-requests-notice">
          {notice}
        </p>
      )}
    </div>
  );
}
