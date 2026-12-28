import { describe, expect, test } from 'vitest';
import {
  activeOverrides,
  DEFAULT_POLICIES,
  type OrgLogEntry,
  type Override,
  parseOrgLogEntry,
  parsePolicies,
} from './org';

const actor = { kind: 'person', personId: 'u-ann' } as const;
const override = (id: string, until: string): Override => ({
  id,
  userId: 'u-ann',
  reason: 'the build is down',
  startedAt: '2026-11-11T10:00:00.000Z',
  until,
});
const start = (seq: number, o: Override): OrgLogEntry => ({
  seq,
  at: o.startedAt,
  actor,
  event: { type: 'override.start', override: o },
});
const end = (seq: number, overrideId: string, why: 'stopped' | 'expired'): OrgLogEntry => ({
  seq,
  at: '2026-11-11T10:30:00.000Z',
  actor,
  event: { type: 'override.end', overrideId, why },
});

describe('activeOverrides', () => {
  const NOW = '2026-11-11T10:45:00.000Z';

  test('keeps a start without an end whose until is after now', () => {
    const o = override('o-1', '2026-11-11T11:00:00.000Z');
    expect(activeOverrides([start(1, o)], NOW)).toEqual([o]);
  });

  test('drops one with an override.end', () => {
    const o = override('o-1', '2026-11-11T11:00:00.000Z');
    expect(activeOverrides([start(1, o), end(2, 'o-1', 'stopped')], NOW)).toEqual([]);
  });

  test('drops one whose until has passed, or is now', () => {
    expect(activeOverrides([start(1, override('o-1', '2026-11-11T10:44:59.000Z'))], NOW)).toEqual([]);
    expect(activeOverrides([start(1, override('o-1', NOW))], NOW)).toEqual([]);
  });

  test('judges each override on its own, in log order', () => {
    const a = override('o-1', '2026-11-11T11:00:00.000Z');
    const b = override('o-2', '2026-11-11T11:15:00.000Z');
    expect(activeOverrides([start(1, a), start(2, b), end(3, 'o-1', 'expired')], NOW)).toEqual([b]);
  });

  test('ignores lines that are not overrides', () => {
    const legacy: OrgLogEntry = { seq: 1, at: NOW, actor, event: { type: 'legacy', userId: 'u-b', change: 'enabled' } };
    expect(activeOverrides([legacy], NOW)).toEqual([]);
  });
});

describe('parsePolicies', () => {
  test('gives the defaults for an empty record and fills in what is missing', () => {
    expect(parsePolicies({})).toEqual(DEFAULT_POLICIES);
    expect(parsePolicies({ createBoard: 'canvasAdmins' })).toEqual({
      ...DEFAULT_POLICIES,
      createBoard: 'canvasAdmins',
    });
  });

  test('refuses a value the policy does not take, and a record that is not an object', () => {
    expect(() => parsePolicies({ createCanvas: 'nobody' })).toThrow('invalid "createCanvas"');
    expect(() => parsePolicies([])).toThrow('not an object');
  });
});

describe('parseOrgLogEntry', () => {
  test('reads a well formed line and refuses an unknown event', () => {
    const line: OrgLogEntry = { seq: 1, at: 'x', actor, event: { type: 'account.password', userId: 'u', by: 'self' } };
    expect(parseOrgLogEntry(line)).toEqual(line);
    expect(() => parseOrgLogEntry({ ...line, event: { type: 'nope' } })).toThrow('invalid "event"');
    expect(() => parseOrgLogEntry({ ...line, seq: '1' })).toThrow('invalid "seq"');
  });
});
