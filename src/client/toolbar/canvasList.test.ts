// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { CanvasSummary } from '../../shared/canvas';
import { useCanvasList } from './canvasList';

const canvases: CanvasSummary[] = [
  { id: 'default', name: 'Default canvas', description: '', version: 0, boards: 2, changedAt: null },
  { id: 'ops', name: 'Operations', description: '', version: 3, boards: 1, changedAt: null },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('the list is fetched once per canvas, however often it is rendered', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(canvases), { headers: { 'content-type': 'application/json' } })),
  );
  const { result, rerender } = renderHook(({ id }) => useCanvasList(id), { initialProps: { id: 'ops' } });
  await waitFor(() => expect(result.current).toEqual(canvases));
  rerender({ id: 'ops' });
  rerender({ id: 'ops' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/canvases', undefined);
  rerender({ id: 'default' });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});
