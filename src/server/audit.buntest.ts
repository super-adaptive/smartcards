import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvasDoc } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import type { OrgLogEntry } from '../shared/org';
import type { Board, ChangeEntry } from '../shared/types';
import { type AuditSource, auditLines, parseAuditFilter, storeAuditSource } from './audit';
import { seedOrg } from './seed/org';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

const collect = async (source: AuditSource, q: Parameters<typeof parseAuditFilter>[0] = {}) => {
  const out: string[] = [];
  for await (const l of await auditLines(source, parseAuditFilter(q))) out.push(l);
  return out;
};
const parsed = (lines: string[]) => lines.map((l) => JSON.parse(l) as Record<string, unknown>);

const cmd = { type: 'card.delete', cardId: 'c' } as never;
const bEntry = (seq: number, at: string, extra: object = {}): ChangeEntry =>
  ({
    seq,
    at,
    actor: { kind: 'person', personId: 'u' },
    checkInId: null,
    command: cmd,
    inverse: null,
    cardIds: [],
    ...extra,
  }) as ChangeEntry;
const board = (id: string, canvasId?: string) => ({ id, canvasId }) as Board;
const orgEntry = (seq: number, at: string): OrgLogEntry =>
  ({ seq, at, actor: { kind: 'person', personId: 'u' }, event: { type: 'account.create' } }) as unknown as OrgLogEntry;

function fake(): AuditSource {
  return {
    boards: () => [
      {
        board: board('b1', 'c1'),
        changes: [bEntry(1, '2026-01-01T00:00:00.000Z'), bEntry(2, '2026-01-03T00:00:00.000Z', { override: 'admin' })],
      },
      { board: board('b2'), changes: [bEntry(1, '2026-01-02T00:00:00.000Z')] },
    ],
    canvases: () => [
      {
        doc: createCanvasDoc('c1', 'C1', '', null),
        changes: [
          {
            seq: 1,
            at: '2026-01-02T00:00:00.000Z',
            actor: { kind: 'person', personId: 'u' },
            command: {} as never,
            inverse: null,
          },
        ],
      },
    ],
    orgLog: async () => [orgEntry(1, '2026-01-02T00:00:00.000Z')],
  };
}

describe('auditLines over a fake source', () => {
  test('merges the three logs by at, then org < canvas < board', async () => {
    const rows = parsed(await collect(fake()));
    expect(rows.map((r) => `${r.log}:${r.seq}`)).toEqual(['board:1', 'org:1', 'canvas:1', 'board:1', 'board:2']);
    expect(rows[0]).toMatchObject({ log: 'board', canvasId: 'c1', boardId: 'b1' });
    expect(rows[3]).toMatchObject({ canvasId: 'default', boardId: 'b2' });
    expect(rows[2]).toMatchObject({ log: 'canvas', canvasId: 'c1' });
  });
  test('every line ends in a newline', async () => {
    for (const l of await collect(fake())) expect(l.endsWith('\n')).toBe(true);
  });
  test('since is inclusive and until exclusive', async () => {
    const rows = parsed(await collect(fake(), { since: '2026-01-02', until: '2026-01-03' }));
    expect(rows.map((r) => r.log)).toEqual(['org', 'canvas', 'board']);
  });
  test('an override entry keeps override', async () => {
    const rows = parsed(await collect(fake(), { board: 'b1' }));
    expect(rows[1]?.override).toBe('admin');
  });
  test('canvas keeps its canvas and board lines and no org lines', async () => {
    const rows = parsed(await collect(fake(), { canvas: 'c1' }));
    expect(rows.map((r) => r.log).sort()).toEqual(['board', 'board', 'canvas']);
  });
  test('board keeps that board only', async () => {
    expect((await collect(fake(), { board: 'b2' })).map((l) => JSON.parse(l).boardId)).toEqual(['b2']);
  });
  test('errors', async () => {
    await expect(collect(fake(), { board: 'b2', canvas: 'c1' })).rejects.toMatchObject({
      code: 'invalid',
      message: 'board "b2" is not on canvas "c1"',
    });
    await expect(collect(fake(), { board: 'nope' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'no board "nope"',
    });
    await expect(collect(fake(), { canvas: 'nope' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'no canvas "nope"',
    });
    expect(() => parseAuditFilter({ since: 'yesterday' })).toThrow('"since" is not a date');
    expect(() => parseAuditFilter({ until: 'x' })).toThrow(CommandError);
  });
  test('a date-time without an offset is UTC', () => {
    expect(parseAuditFilter({ since: '2026-11-01T00:00' })).toEqual(parseAuditFilter({ since: '2026-11-01T00:00Z' }));
    expect(parseAuditFilter({ since: '2026-11-01T00:00' }).since).toBe(Date.UTC(2026, 10, 1));
  });
  test('a space before the time reads like T: UTC', () => {
    expect(parseAuditFilter({ since: '2026-11-01 00:00' })).toEqual(parseAuditFilter({ since: '2026-11-01T00:00Z' }));
    expect(parseAuditFilter({ until: '2026-11-01 08:30:15' }).until).toBe(Date.UTC(2026, 10, 1, 8, 30, 15));
  });
  test('5,000 entries give 5,000 lines', async () => {
    const changes = Array.from({ length: 5000 }, (_, i) =>
      bEntry(i + 1, new Date(1_700_000_000_000 + i).toISOString()),
    );
    const lines = await collect({
      boards: () => [{ board: board('big'), changes }],
      canvases: () => [],
      orgLog: async () => [],
    });
    expect(lines.length).toBe(5000);
  });
});

describe('over a store and the CLI', () => {
  let dir: string;
  let boardId: string;
  let canvasId: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-audit-'));
    await seedOrg((now, newId) => BoardStore.open(new FileBackend(dir), { now, newId }));
    const store = await BoardStore.open(new FileBackend(dir));
    const b = store.list().find((s) => s.canvasId !== 'default')!;
    boardId = b.id;
    canvasId = b.canvasId;
    await store.close();
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test('storeAuditSource: all logs, sorted, and a board filter', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    try {
      const src = storeAuditSource(store);
      const all = parsed(await collect(src));
      expect(new Set(all.map((r) => r.log))).toEqual(new Set(['board', 'canvas', 'org']));
      const ats = all.map((r) => Date.parse(r.at as string));
      expect(ats).toEqual([...ats].sort((a, b) => a - b));
      const one = parsed(await collect(src, { board: boardId }));
      expect(one.length).toBeGreaterThan(0);
      expect(one.every((r) => r.boardId === boardId && r.canvasId === canvasId)).toBe(true);
    } finally {
      await store.close();
    }
  });

  const run = (args: string[]) =>
    Bun.spawn(['bun', 'scripts/audit-export.ts', ...args], { stdout: 'pipe', stderr: 'pipe' });

  test('the CLI writes the lines to --out', async () => {
    const out = join(dir, 'out.jsonl');
    const p = run(['--data', dir, '--board', boardId, '--out', out]);
    expect(await p.exited).toBe(0);
    const lines = (await readFile(out, 'utf8')).split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    expect(parsed(lines).every((r) => r.boardId === boardId)).toBe(true);
  });

  test('a failure after open closes the backend', async () => {
    const p = run(['--data', dir, '--board', 'nope']);
    expect(await p.exited).toBe(1);
    expect(await new Response(p.stderr).text()).toContain('no board "nope"');
    const store = await BoardStore.open(new FileBackend(dir));
    await store.close();
    const again = Bun.spawn(['bun', 'scripts/audit-export.ts', '--data', dir, '--out', join(dir, 'again.jsonl')]);
    expect(await again.exited).toBe(0);
  });

  test('a filter error exits 1 on stderr', async () => {
    const p = run(['--data', dir, '--since', 'yesterday']);
    expect(await p.exited).toBe(1);
    expect(await new Response(p.stderr).text()).toContain('"since" is not a date');
  });

  test('a store held by a server exits 1 with the in-use message', async () => {
    const code = `import {BoardStore} from './src/server/store';import {FileBackend} from './src/server/storage/file';await BoardStore.open(new FileBackend(${JSON.stringify(dir)}));console.log('ready');await new Promise(()=>{})`;
    const holder = Bun.spawn(['bun', '-e', code], { stdout: 'pipe' });
    try {
      await holder.stdout.getReader().read();
      const p = run(['--data', dir]);
      expect(await p.exited).toBe(1);
      expect(await new Response(p.stderr).text()).toContain(
        'the store is in use by a running server; stop it or use GET /api/audit',
      );
    } finally {
      holder.kill();
      await holder.exited;
    }
  });
});
