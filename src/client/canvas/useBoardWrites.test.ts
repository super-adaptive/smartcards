import { expect, test } from 'vitest';
import type { Actor, ChangeEntry, Command } from '../../shared/types';
import { execOwn } from './useBoardWrites';

const command: Command = { type: 'lane.create', lane: { id: 'l1', title: 'L1', height: 240 } };
const entryBy = (actor: Actor): ChangeEntry => ({
  seq: 1,
  at: '2026-11-06T09:00:00.000Z',
  actor,
  checkInId: null,
  command,
  inverse: null,
  cardIds: [],
});

test("the first write after a joiner's taken id was swapped for a fresh one joins the undo stack", async () => {
  const me: Actor = { kind: 'person', personId: 'ana' };
  const fresh: Actor = { kind: 'person', personId: 'ana-2' };
  // What the controller's write does on a collision: the roster join adopts a fresh id, and the command goes as it.
  const write = async (c: Command) => {
    const actor = fresh;
    return { entry: { ...entryBy(actor), command: c }, actor };
  };
  const pushed: ChangeEntry[] = [];
  const entry = await execOwn(write, command, (e) => pushed.push(e));
  expect(entry.actor).toEqual(fresh);
  expect(entry.actor).not.toEqual(me);
  expect(pushed).toEqual([entry]);
});

test('a change written as someone else (the server recorded another actor) stays off the undo stack', async () => {
  const me: Actor = { kind: 'person', personId: 'ana' };
  const write = async () => ({ entry: entryBy({ kind: 'agent', agentId: 'bot', initiative: 'self' }), actor: me });
  const pushed: ChangeEntry[] = [];
  await execOwn(write, command, (e) => pushed.push(e));
  expect(pushed).toEqual([]);
});
