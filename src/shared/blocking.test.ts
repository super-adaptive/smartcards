import { describe, expect, test } from 'vitest';
import {
  blockingStatusIds,
  linkWaitingOn,
  relationBlocks,
  relationDependency,
  relationWaitingOn,
  statusBlocks,
} from './blocking';
import { DEFAULT_RELATION_TYPES, DEFAULT_STATUSES } from './defaults';
import { waitingOn } from './rollup';

describe('flags read with UR7 defaults', () => {
  test('built-in relation types without fields mean what UR7 fixed', () => {
    const [blocks, needs, relates] = DEFAULT_RELATION_TYPES;
    expect([relationDependency(blocks!), relationBlocks(blocks!)]).toEqual(['to-depends', true]);
    expect([relationDependency(needs!), relationBlocks(needs!)]).toEqual(['from-depends', true]);
    expect([relationDependency(relates!), relationBlocks(relates!)]).toEqual(['none', false]);
    const custom = { id: 'waits-for', name: 'Waits for', color: '#000000', line: 'solid' as const };
    expect([relationDependency(custom), relationBlocks(custom)]).toEqual(['none', false]);
  });

  test('a renamed blocks keeps its meaning; explicit fields win', () => {
    expect(relationBlocks({ id: 'blocks', name: 'Stops' } as never)).toBe(true);
    expect(relationBlocks({ id: 'blocks', blocking: false })).toBe(false);
    expect(relationBlocks({ id: 'blocks', dependency: 'none' })).toBe(false);
    expect(relationDependency({ id: 'needs', dependency: 'to-depends' })).toBe('to-depends');
    expect(relationBlocks({ id: 'waits-for', dependency: 'from-depends', blocking: true })).toBe(true);
    expect(relationBlocks({ id: 'waits-for', blocking: true })).toBe(false);
  });

  test('statuses: only blocked by default', () => {
    expect(DEFAULT_STATUSES.filter(statusBlocks).map((s) => s.id)).toEqual(['blocked']);
    expect(statusBlocks({ id: 'blocked', blocking: false })).toBe(false);
    expect(statusBlocks({ id: 'on-hold', blocking: true })).toBe(true);
    expect([...blockingStatusIds({ statuses: DEFAULT_STATUSES })]).toEqual(['blocked']);
  });

  test('default boards give the same pairs as the fixed waitingOn; links stay fixed', () => {
    const board = { relationTypes: DEFAULT_RELATION_TYPES };
    for (const id of ['blocks', 'needs', 'relates-to', 'unknown']) {
      const fixed = id === 'unknown' ? null : waitingOn(id, 'a', 'b');
      expect(relationWaitingOn(board, id, 'a', 'b')).toEqual(fixed);
      expect(linkWaitingOn(id, 'a', 'b')).toEqual(fixed);
    }
    const custom = {
      relationTypes: DEFAULT_RELATION_TYPES.map((t) => (t.id === 'blocks' ? { ...t, blocking: false } : t)),
    };
    expect(relationWaitingOn(custom, 'blocks', 'a', 'b')).toBeNull();
    expect(linkWaitingOn('blocks', 'a', 'b')).toEqual({ waiting: 'b', blocker: 'a' });
  });
});
