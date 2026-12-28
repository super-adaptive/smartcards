import type { User } from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import { passesForPerson, personOf, USER_ID_PREFIX } from '../../shared/people';
import type { Actor, Board, Command, Id, Person } from '../../shared/types';
import type { ApplyOptions, BoardStore } from '../store';
import type { Authorize } from './authorize';

const ATTEMPTS = 5;

const stepsOf = (command: Command): Command[] =>
  command.type === 'batch' && Array.isArray(command.commands) ? command.commands : [command];

/**
 * Under login a person's name comes from their login, so `people` may not change how a user appears, nor plant one.
 * Removing an entry stays allowed: they rejoin on their next open. One's own new entry has to match the login, or
 * removing yourself and adding yourself back would be a rename. A batch is walked step by step for the same reason.
 */
export function checkRosterEdit(board: Board, command: Command, user: User): void {
  let current = board.people;
  for (const step of stepsOf(command)) {
    const people = step?.type === 'config.update' ? step.patch?.people : undefined;
    if (!Array.isArray(people)) continue; // malformed or no roster change: applyCommand deals with it
    for (const entry of people) {
      if (typeof entry?.id !== 'string' || !entry.id.startsWith(USER_ID_PREFIX)) continue;
      const known = current.find((p) => p?.id === entry.id) ?? (entry.id === user.id ? personOf(user) : null);
      if (!known) throw new CommandError('forbidden', 'a signed-in user joins a board by opening it');
      if (entry.name !== known.name || entry.initials !== known.initials) {
        throw new CommandError('forbidden', "a signed-in user's name comes from their login");
      }
    }
    current = people;
  }
}

const refusingPersons = (people: Person[]) => (value: unknown) => {
  if (passesForPerson(value, people))
    throw new CommandError('forbidden', `an agent may not go by "${value}": it reads as a person`);
};

function checkActorName(board: Board, actor: Actor, refuse: (value: unknown) => void): void {
  if (actor.kind !== 'agent') return;
  refuse(actor.agentId);
  refuse(board.agents.find((a) => a.id === actor.agentId)?.name);
}

/** The same rule for presence under login: an agent can't show on the board as a person. Nothing is stored. */
export function checkAgentPresence(board: Board, actor: Actor): void {
  checkActorName(board, actor, refusingPersons(board.people));
}

/**
 * Under login an agent may not pass for a person: the name is all a note's reader sees, and `owner` resolves ids and
 * names across both lists. Covers every way an agent gets on a board: as the actor, in `agents`, or as a card's owner.
 * An entry that stays as it is may stay, so a board from before login can still save its settings.
 */
export function checkAgentEdit(board: Board, command: Command, actor: Actor): void {
  const steps = stepsOf(command);
  const people = [
    ...board.people,
    ...steps.flatMap((s) => (s?.type === 'config.update' && Array.isArray(s.patch?.people) ? s.patch.people : [])),
  ];
  const refuse = refusingPersons(people);
  checkActorName(board, actor, refuse);
  const refuseOwner = (owner: unknown) => {
    const { kind, id } = (owner ?? {}) as { kind?: unknown; id?: unknown };
    if (kind === 'agent' && !board.agents.some((a) => a.id === id)) refuse(id);
  };
  for (const step of steps) {
    if (step?.type === 'card.create') refuseOwner(step.card?.owner);
    if (step?.type === 'card.update') refuseOwner(step.patch?.owner);
    if (step?.type !== 'config.update' || !Array.isArray(step.patch?.agents)) continue;
    for (const entry of step.patch.agents) {
      if (board.agents.some((a) => a.id === entry?.id && a.name === entry?.name)) continue;
      refuse(entry?.id);
      refuse(entry?.name);
    }
  }
}

/**
 * How a write under login reaches the store: on record as this user's, checked by the guard in the board's queue turn
 * (so a demotion that landed while it waited refuses it), and held to the rules above.
 */
export const loginWrite = (authorize: Pick<Authorize, 'boardCommand'>, user: User): ApplyOptions => ({
  principal: user.id,
  check: (board, command, actor, other) => {
    authorize.boardCommand(user, board, command, other, actor);
    checkRosterEdit(board, command, user);
    checkAgentEdit(board, command, actor);
  },
});

/**
 * Joins run one at a time per board. A room of editors opening a board together would otherwise conflict in rounds, and
 * a patch from someone who joined meanwhile counts as an edit by a known person, overwriting the list with a stale one.
 */
const joins = new WeakMap<BoardStore, Map<Id, Promise<unknown>>>();

async function join(store: BoardStore, boardId: Id, user: User): Promise<void> {
  const person = personOf(user);
  for (let attempt = 1; ; attempt++) {
    const { people } = store.get(boardId);
    if (people.some((p) => p.id === user.id)) return;
    try {
      await store.apply(
        boardId,
        { type: 'config.update', patch: { people: [...people, person] } },
        { kind: 'person', personId: user.id },
        { principal: user.id },
      );
      return;
    } catch (e) {
      // Someone changed the list in board settings since the read above.
      if (!(e instanceof CommandError && e.code === 'conflict') || attempt === ATTEMPTS) throw e;
    }
  }
}

/**
 * Adds a signed-in user to a board's roster unless they are on it: a logged change, acting as themselves. A deleted
 * board takes no join (its restore needs none, and reading it adds no one).
 */
export async function ensureOnRoster(store: BoardStore, boardId: Id, user: User): Promise<void> {
  const board = store.peek(boardId)?.board ?? store.get(boardId);
  if (board.deleted || board.people.some((p) => p.id === user.id)) return;
  const queues = joins.get(store) ?? new Map<Id, Promise<unknown>>();
  joins.set(store, queues);
  const result = (queues.get(boardId) ?? Promise.resolve()).then(() => join(store, boardId, user));
  queues.set(
    boardId,
    result.catch(() => {}),
  );
  return result;
}
