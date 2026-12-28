import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mergeOutsideEdit } from '../../shared/mergeEdit';
import { ApiError } from '../api';
import { saveUnconfirmed, type UnconfirmedEdits } from './saveUnconfirmed';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(edits: UnconfirmedEdits, card: { title: string; description: string } | undefined) {
  const state = { card };
  const latest = vi.fn(async () => state.card);
  const send = vi.fn();
  const onGiveUp = vi.fn();
  saveUnconfirmed({ edits, latest, send, onGiveUp });
  return { state, latest, send, onGiveUp };
}

const edit = { description: (board: string) => mergeOutsideEdit('S', board, 'S Aoffline') };

test('sends my edit merged with what the board has now, not a copy of my whole text', async () => {
  const { send } = setup(edit, { title: 'T', description: 'S Bwork' });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toEqual({ description: 'S Aoffline Bwork' });
});

test('every try goes by the board as it is then', async () => {
  const { state, send } = setup(edit, { title: 'T', description: 'S' });
  await vi.advanceTimersByTimeAsync(0);
  expect(send.mock.calls[0]?.[0]).toEqual({ description: 'S Aoffline' });

  if (state.card) state.card.description = 'S Bwork';
  send.mock.calls[0]?.[1](new Error('Failed to fetch'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(send.mock.calls[1]?.[0]).toEqual({ description: 'S Aoffline Bwork' });
});

test('sends nothing when the board already has it, or the card is gone', async () => {
  const has = setup(edit, { title: 'T', description: 'S Aoffline' });
  const gone = setup(edit, undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(has.send).not.toHaveBeenCalled();
  expect(gone.send).not.toHaveBeenCalled();
  expect(gone.onGiveUp).not.toHaveBeenCalled();
});

test('a title that would be blank is left out, and the other field still goes', async () => {
  const { send } = setup({ title: () => '  ', description: edit.description }, { title: 'T', description: 'S' });
  await vi.advanceTimersByTimeAsync(0);
  expect(send.mock.calls[0]?.[0]).toEqual({ description: 'S Aoffline' });
});

test('a board that can not be read is tried again, with doubling waits', async () => {
  const send = vi.fn();
  const latest = vi.fn(async (): Promise<{ title: string; description: string }> => {
    throw new TypeError('Failed to fetch');
  });
  saveUnconfirmed({ edits: edit, latest, send, onGiveUp: vi.fn() });
  await vi.advanceTimersByTimeAsync(0);
  expect(latest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(latest).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1999);
  expect(latest).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(latest).toHaveBeenCalledTimes(3);
});

test('a refusal is final, and says so; a server error is tried again', async () => {
  const { send, latest, onGiveUp } = setup(edit, { title: 'T', description: 'S' });
  await vi.advanceTimersByTimeAsync(0);
  send.mock.calls[0]?.[1](new ApiError(502, 'Bad gateway'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(2);
  send.mock.calls[1]?.[1](new ApiError(400, 'no'));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(latest).toHaveBeenCalledTimes(2);
  expect(onGiveUp).toHaveBeenCalledExactlyOnceWith('refused');
});

test('a read that hangs counts as a failed try, so the 5 minutes end in a notice', async () => {
  const send = vi.fn();
  const onGiveUp = vi.fn();
  const latest = vi.fn(() => new Promise<{ title: string; description: string }>(() => {}));
  saveUnconfirmed({ edits: edit, latest, send, onGiveUp });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(latest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(latest).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  expect(onGiveUp).toHaveBeenCalledExactlyOnceWith('unreachable');
  expect(send).not.toHaveBeenCalled();
});

test('stops after 5 minutes and says so, once', async () => {
  const { send, onGiveUp } = setup(edit, { title: 'T', description: 'S' });
  await vi.advanceTimersByTimeAsync(0);
  const fail = () => send.mock.calls.at(-1)?.[1](new TypeError('Failed to fetch'));
  for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += 30_000) {
    fail();
    await vi.advanceTimersByTimeAsync(30_000);
  }
  fail();
  await vi.advanceTimersByTimeAsync(0);
  expect(onGiveUp).toHaveBeenCalledExactlyOnceWith('unreachable');
  const tries = send.mock.calls.length;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(send).toHaveBeenCalledTimes(tries);
});
