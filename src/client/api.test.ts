// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { asPerson } from '../shared/testing';
import {
  ApiError,
  createBoard,
  createCanvas,
  createStoryMap,
  errorText,
  fetchBoard,
  fetchCanvasBoards,
  login,
  sendCanvasCommand,
} from './api';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => json({})),
  );
});
afterEach(() => vi.unstubAllGlobals());

test('a 401 sends the browser to sign in, back to this page', async () => {
  const go = vi.spyOn(login, 'go').mockImplementation(() => {});
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"sign in required"}', { status: 401 }));
  await expect(fetchBoard('b1')).rejects.toBeInstanceOf(ApiError);
  expect(go).toHaveBeenCalledWith(window.location.pathname + window.location.search);
});

test('a 403 for the role reads as a role change; other refusals keep their words', () => {
  expect(errorText(new ApiError(403, 'your role does not allow this'))).toBe(
    'Your role has changed: this was not saved.',
  );
  expect(errorText(new ApiError(403, 'a signed-in user joins a board by opening it'))).toBe(
    'a signed-in user joins a board by opening it',
  );
  expect(errorText(new Error('boom'))).toBe('boom');
});

test("a canvas's boards and commands go to the canvas's routes", async () => {
  await fetchCanvasBoards('ops 1');
  await sendCanvasCommand('ops 1', { type: 'canvas.unplaceBoard', boardId: 'b1' }, asPerson);
  const calls = vi.mocked(fetch).mock.calls as [string, RequestInit?][];
  expect(calls.map(([url]) => url)).toEqual(['/api/boards?canvas=ops%201', '/api/canvases/ops%201/commands']);
  expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({
    command: { type: 'canvas.unplaceBoard', boardId: 'b1' },
    actor: asPerson,
  });
});

test('createStoryMap posts a story map of the main board, in its canvas, and takes the next free id when the id is taken', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response('{"error":"board \\"delivery-map-2\\" already exists"}', { status: 409 }))
    .mockResolvedValueOnce(json({ id: 'delivery-map-3' }));
  const made = await createStoryMap({ id: 'delivery', title: 'Delivery', canvasId: 'ops' }, new Set(['delivery-map']));
  expect(made).toEqual({ id: 'delivery-map-3' });
  const calls = vi.mocked(fetch).mock.calls as [string, RequestInit?][];
  expect(calls.map(([url]) => url)).toEqual(['/api/boards', '/api/boards']);
  expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual({
    id: 'delivery-map-2',
    title: 'Delivery story map',
    canvasId: 'ops',
    type: 'story-map',
    mainBoardId: 'delivery',
  });
  expect(JSON.parse(String(calls[1]?.[1]?.body)).id).toBe('delivery-map-3');
});

test('createStoryMap says any other refusal as it is, without trying another id', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"your role does not allow this"}', { status: 403 }));
  await expect(createStoryMap({ id: 'delivery', title: 'Delivery' }, new Set())).rejects.toBeInstanceOf(ApiError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('createStoryMap does not try other ids when the main board already has a story map: it fetches that one', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(
      new Response('{"error":"board \\"delivery\\" already has a story map: \\"made-by-erin\\""}', { status: 409 }),
    )
    .mockResolvedValueOnce(json({ id: 'made-by-erin' }));
  const made = await createStoryMap({ id: 'delivery', title: 'Delivery' }, new Set());
  expect(made).toEqual({ id: 'made-by-erin' });
  const calls = vi.mocked(fetch).mock.calls as [string, RequestInit?][];
  expect(calls.map(([url]) => url)).toEqual(['/api/boards', '/api/boards/made-by-erin']);
});

test('createStoryMap gives up on a 409 that is neither, after one try', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"something else conflicts"}', { status: 409 }));
  await expect(createStoryMap({ id: 'delivery', title: 'Delivery' }, new Set())).rejects.toBeInstanceOf(ApiError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('createCanvas takes the next free id when the slug is taken', async () => {
  const taken = (id: string) => new Response(`{"error":"canvas "${id}" already exists"}`, { status: 409 });
  vi.mocked(fetch)
    .mockResolvedValueOnce(taken('ops'))
    .mockResolvedValueOnce(taken('ops-2'))
    .mockResolvedValueOnce(json({ id: 'ops-3', name: 'Ops', description: '', version: 0, admins: ['u1'] }));
  const made = await createCanvas(' Ops ');
  expect(made).toEqual({ id: 'ops-3', name: 'Ops', description: '', version: 0, boards: 0, changedAt: null });
  const ids = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).id);
  expect(ids).toEqual(['ops', 'ops-2', 'ops-3']);
});

test('createCanvas says any other refusal', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"nope"}', { status: 403 }));
  await expect(createCanvas('Ops')).rejects.toMatchObject({ status: 403 });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('createBoard posts the board type only when one is given', async () => {
  await createBoard('ideas', 'Ideas', 'ops', undefined, 'brainstorm');
  await createBoard('plain', 'Plain', 'ops', { x: 1, y: 2 });
  const calls = vi.mocked(fetch).mock.calls as [string, RequestInit?][];
  expect(calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { id: 'ideas', title: 'Ideas', canvasId: 'ops', type: 'brainstorm' },
    { id: 'plain', title: 'Plain', canvasId: 'ops', at: { x: 1, y: 2 } },
  ]);
});
