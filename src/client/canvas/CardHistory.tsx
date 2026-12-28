import { useEffect, useState } from 'react';
import type { HistoryItem } from '../../shared/history';
import type { Id } from '../../shared/types';
import { errorText, fetchCardHistory } from '../api';
import { formatStamp } from './formatStamp';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: HistoryItem[] };

/** The card's history from the server, newest first. Fetches on mount and when the board's version or the canvas's links move. */
export function CardHistory({
  boardId,
  cardId,
  version,
  linksKey = '',
}: {
  boardId: Id;
  cardId: Id;
  version: number;
  /** Moves when the canvas's links do: link changes sit in the canvas log, not the board's. */
  linksKey?: string;
}) {
  const [state, setState] = useState<State>({ status: 'loading' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` and `linksKey` are the refetch triggers
  useEffect(() => {
    let live = true;
    fetchCardHistory(boardId, cardId).then(
      (items) => live && setState({ status: 'ready', items }),
      (e) => live && setState({ status: 'error', message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [boardId, cardId, version, linksKey]);

  if (state.status === 'loading') return <p className="cm-history-note cm-muted">Loading history…</p>;
  if (state.status === 'error') return <p className="cm-history-note error">{state.message}</p>;
  if (state.items.length === 0) return <p className="cm-history-note cm-muted">No history yet.</p>;
  return (
    <ul className="cm-history">
      {state.items.map((it) => (
        <li key={`${it.log}:${it.boardId}:${it.seq}`} className="cm-history-item">
          <div className="cm-history-head">
            {`${it.by} · ${formatStamp(it.at)}`}
            {it.boardId !== boardId && ` · on ${it.boardTitle}`}
            {it.override && ' · under emergency override'}
          </div>
          {it.lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are a fixed list per entry
            <div key={i} className="cm-history-line">
              {line}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}
