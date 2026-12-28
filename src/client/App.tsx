import { useEffect, useState } from 'react';
import { canvasOf } from '../shared/canvas';
import type { Id } from '../shared/types';
import { fetchBoard } from './api';
import { CanvasView } from './canvas/CanvasView';
import { CardTypesProvider } from './cardTypes/useCardTypes';
import { Overview } from './overview/Overview';
import { SessionGate } from './session';
import { OverrideBanner } from './settings/Override';

/** `?board=`: the canvas that board is on, opened on that board. */
function BoardLink({ boardId }: { boardId: Id }) {
  const [canvasId, setCanvasId] = useState<Id | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt asks again
  useEffect(() => {
    let current = true;
    setCanvasId(null);
    setError(null);
    fetchBoard(boardId)
      .then((board) => current && setCanvasId(canvasOf(board)))
      .catch((e) => current && setError((e as Error).message));
    return () => {
      current = false;
    };
  }, [boardId, attempt]);
  if (!canvasId)
    return (
      <main className="picker">
        {error ? (
          <>
            <p className="error">{error}</p>
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          </>
        ) : (
          <p>Loading…</p>
        )}
      </main>
    );
  return <CanvasView canvasId={canvasId} boardId={boardId} />;
}

export function App() {
  const params = new URLSearchParams(window.location.search);
  const canvasId = params.get('canvas');
  const boardId = params.get('board');
  return (
    <SessionGate>
      <OverrideBanner />
      {canvasId ? (
        <CardTypesProvider>
          <CanvasView canvasId={canvasId} />
        </CardTypesProvider>
      ) : boardId ? (
        <CardTypesProvider>
          <BoardLink boardId={boardId} />
        </CardTypesProvider>
      ) : (
        <Overview />
      )}
    </SessionGate>
  );
}
