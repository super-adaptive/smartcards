import type { Board, Command, Id } from '../types';
import type { BoardType, BoardTypeId, BoardTypeRegistry, Consent, CrossBoardRules } from './api';
import { brainstormBoardType } from './brainstorm';
import { mainBoardType } from './main';
import { storyMapBoardType } from './storyMap';

export { BRAINSTORM_TYPE } from '../brainstorm';
export { STORY_MAP_TYPE } from '../storyMap';

export const BOARD_TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const MAIN_BOARD_TYPE = 'main';

/**
 * Who applies each command type: 'core' (the shared `applyCommand` switch) or the board type that owns it. A record over
 * every command type, so a new command without a line here is a type error.
 */
export const COMMAND_OWNER: Readonly<Record<Command['type'], 'core' | BoardTypeId>> = {
  'card.create': 'core',
  'card.update': 'core',
  'card.setStatus': 'core',
  'card.toggleDone': 'core',
  'card.move': 'core',
  'card.delete': 'core',
  'card.setExternal': 'core',
  'card.syncMarks': 'core',
  'card.restore': 'core',
  'note.add': 'core',
  'note.remove': 'core',
  'note.restore': 'core',
  'relation.add': 'core',
  'relation.remove': 'core',
  'relation.reverse': 'core',
  'relation.retype': 'core',
  'lane.create': 'core',
  'lane.update': 'core',
  'lane.growUp': 'core',
  'lane.reorder': 'core',
  'lane.delete': 'core',
  'valueCard.add': 'core',
  'valueCard.update': 'core',
  'valueCard.setAchieved': 'core',
  'valueCard.remove': 'core',
  'zone.add': 'core',
  'zone.update': 'core',
  'zone.move': 'core',
  'zone.remove': 'core',
  'widget.add': 'core',
  'widget.update': 'core',
  'widget.move': 'core',
  'widget.remove': 'core',
  'config.update': 'core',
  'clone.add': 'core',
  'clone.move': 'core',
  'clone.remove': 'core',
  'clone.restore': 'core',
  'clone.noted': 'core',
  'card.arrive': 'core',
  'card.depart': 'core',
  'card.moveToBoard': 'core',
  'card.moveBack': 'core',
  'clone.repoint': 'core',
  batch: 'core',
  'checkIn.start': 'core',
  'checkIn.end': 'core',
  'board.addAdmin': 'core',
  'board.removeAdmin': 'core',
  'board.addEditor': 'core',
  'board.removeEditor': 'core',
  'board.setEditing': 'core',
  'board.retireLegacy': 'core',
  'board.delete': 'core',
  'board.restore': 'core',
  'storyMap.add': 'story-map',
  'storyMap.place': 'story-map',
  'storyMap.setSlice': 'story-map',
  'storyMap.addColumn': 'story-map',
  'storyMap.removeColumn': 'story-map',
  'storyMap.release': 'story-map',
  'storyMap.unrelease': 'story-map',
  'brainstorm.propose': 'brainstorm',
  'brainstorm.withdraw': 'brainstorm',
  'brainstorm.reject': 'brainstorm',
  'brainstorm.restoreProposal': 'brainstorm',
  'brainstorm.prune': 'brainstorm',
  'brainstorm.accept': 'brainstorm',
  'brainstorm.unaccept': 'brainstorm',
  'brainstorm.breakOpen': 'brainstorm',
  'brainstorm.regather': 'brainstorm',
  'brainstorm.archive': 'brainstorm',
  'brainstorm.restore': 'brainstorm',
};

/**
 * Every type allows these: undo and settled changes are batches, shared text saves, the roster join, board access and
 * the group migration's retire step, and deleting and restoring the board.
 */
export const REQUIRED_COMMANDS = [
  'batch',
  'board.addAdmin',
  'board.removeAdmin',
  'board.addEditor',
  'board.removeEditor',
  'board.setEditing',
  'board.retireLegacy',
  'board.delete',
  'board.restore',
  'card.update',
  'config.update',
] as const;

/** What a board type that takes clones must allow: the store and undo write these on its boards (`clone.add` is optional). */
export const CLONE_HOST_COMMANDS = [
  'clone.move',
  'clone.remove',
  'clone.restore',
  'clone.noted',
  'clone.repoint',
] as const;

const CONSENT_KEYS: (keyof CrossBoardRules)[] = [
  'cloneTo',
  'cloneFrom',
  'transferTo',
  'transferFrom',
  'linkTo',
  'linkFrom',
];

/** Builds a registry, refusing a broken definition before any board uses it. */
export function boardTypeRegistry(...types: BoardType[]): BoardTypeRegistry {
  const byId = new Map<BoardTypeId, BoardType>();
  for (const type of types) {
    const who = `board type "${type.id}"`;
    if (!BOARD_TYPE_ID.test(type.id)) throw new Error(`${who}: id must match ${BOARD_TYPE_ID}`);
    if (byId.has(type.id)) throw new Error(`${who} is registered twice`);
    if (type.commands === 'core') {
      if (type.id !== MAIN_BOARD_TYPE) {
        throw new Error(`${who} must list its commands: only "${MAIN_BOARD_TYPE}" allows every core command`);
      }
    } else {
      for (const required of REQUIRED_COMMANDS) {
        if (!type.commands.includes(required)) throw new Error(`${who} must allow "${required}"`);
      }
      for (const command of type.commands) {
        if (!Object.hasOwn(COMMAND_OWNER, command)) throw new Error(`${who} lists unknown command "${command}"`);
        const owner = COMMAND_OWNER[command];
        if (owner !== 'core' && owner !== type.id) {
          throw new Error(`${who} lists "${command}", which belongs to "${owner}"`);
        }
      }
    }
    for (const key of CONSENT_KEYS) {
      const consent: Consent = type.crossBoard[key];
      if (consent === 'any') continue;
      for (const named of consent) {
        if (!BOARD_TYPE_ID.test(named))
          throw new Error(`${who}: ${key} names "${named}", which is not a board type id`);
      }
    }
    const takesClones = !(Array.isArray(type.crossBoard.cloneFrom) && type.crossBoard.cloneFrom.length === 0);
    if (takesClones) {
      for (const command of CLONE_HOST_COMMANDS) {
        if (!typeAllows(type, command)) throw new Error(`${who} takes clones, so it must allow "${command}"`);
      }
    }
    // A type applies the commands it owns, and only such a type has an apply (the core switch calls it by owner).
    const owns = type.commands !== 'core' && type.commands.some((c) => COMMAND_OWNER[c] === type.id);
    if (owns && !type.apply) throw new Error(`${who} owns commands, so it must apply them`);
    if (!owns && type.apply) throw new Error(`${who} applies commands but owns none`);
    byId.set(type.id, type);
  }
  if (!byId.has(MAIN_BOARD_TYPE)) throw new Error(`a registry needs the "${MAIN_BOARD_TYPE}" type`);
  return { get: (id) => byId.get(id), list: () => [...byId.values()] };
}

/** The types this server knows. Tests build their own registry with extra types. */
export const BUILT_IN_BOARD_TYPES: BoardTypeRegistry = boardTypeRegistry(
  mainBoardType,
  storyMapBoardType,
  brainstormBoardType,
);

/** A board's type; a board without one is a `main` board. */
export function boardTypeOf(board: Pick<Board, 'type'>): BoardTypeId {
  return board.type ?? MAIN_BOARD_TYPE;
}

/** Whether the type accepts the command type. A type `COMMAND_OWNER` doesn't know isn't the type's to refuse. */
export function typeAllows(type: BoardType, commandType: string): boolean {
  if (!Object.hasOwn(COMMAND_OWNER, commandType)) return true;
  if (type.commands === 'core') return COMMAND_OWNER[commandType as Command['type']] === 'core';
  return (type.commands as readonly string[]).includes(commandType);
}

/** The command type of a command, or of each step of a batch. Total: malformed input yields what it can. */
export function stepTypes(command: Command | null): string[] {
  if (!command || typeof command !== 'object') return [];
  if (command.type === 'batch') {
    return Array.isArray(command.commands) ? command.commands.flatMap((c) => stepTypes(c)) : [];
  }
  return typeof command.type === 'string' ? [command.type] : [];
}

/** The first step of a type in a command or batch: a logged change may carry steps the write added (settle, #46). */
export function findStep<T extends Command['type']>(
  command: Command,
  type: T,
): Extract<Command, { type: T }> | undefined {
  if (command.type === 'batch') {
    for (const step of command.commands) {
      const found = findStep(step, type);
      if (found) return found;
    }
    return undefined;
  }
  return command.type === type ? (command as Extract<Command, { type: T }>) : undefined;
}

/** A board's frame on a canvas, by its type's layout; a type this registry doesn't know is laid out as `main`. */
export function frameSizeOf(
  board: Board,
  collapsed: ReadonlySet<Id>,
  registry: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
): { width: number; height: number } {
  const type = registry.get(boardTypeOf(board)) ?? mainBoardType;
  return type.layout.frameSize(board, collapsed);
}

const consents = (c: Consent, id: BoardTypeId): boolean => c === 'any' || c.includes(id);

/** Whether a cross-board operation from a board of type `from` to one of type `to` has both types' consent. */
export function crossBoard(
  registry: BoardTypeRegistry,
  kind: 'clone' | 'transfer' | 'link',
  from: BoardTypeId,
  to: BoardTypeId,
): boolean {
  const source = registry.get(from);
  const target = registry.get(to);
  if (!source || !target) return false;
  return consents(source.crossBoard[`${kind}To`], to) && consents(target.crossBoard[`${kind}From`], from);
}
