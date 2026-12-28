import { spawn } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import { applyCanvasCommand, type CanvasCommand } from '../../shared/canvas';
import { applyCommand, CommandError } from '../../shared/commands';
import { createBoard, EMPTY_FILTER } from '../../shared/defaults';
import { noNewId } from '../../shared/ids';
import { asAgentSelf, asPerson } from '../../shared/testing';
import type { Board, ChangeEntry, Command, SavedView } from '../../shared/types';
import { type Applied, BoardStore } from '../store';
import { describeAccountsContract, makeOrgDraft, makeToken, makeUser } from './accounts-contract';
import { describeCanvasContract, linkBoards, linkSteps, makeCanvas, renameCanvas } from './canvas-contract';
import {
  boardWrite,
  cardWrite,
  createCard,
  describeBackendContract,
  opts,
  rejection,
  releasedStoryMap,
  seeded,
} from './contract';
import { FileBackend, type FileBackendOptions } from './file';

type FsPromises = typeof import('node:fs/promises');
/** Fault injection: when set, these replace the store's filesystem calls (they get the real module to delegate to). */
const faults = vi.hoisted(() => ({
  appendFile: null as null | ((real: FsPromises, path: string, data: string) => Promise<void>),
  writeFile: null as null | ((real: FsPromises, path: string, data: string) => Promise<void>),
  truncate: null as null | ((real: FsPromises, path: string, len: number) => Promise<void>),
  stat: null as null | ((real: FsPromises, path: string) => ReturnType<FsPromises['stat']>),
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<FsPromises>();
  return {
    ...real,
    appendFile: (path: string, data: string, ...rest: []) =>
      faults.appendFile ? faults.appendFile(real, path, data) : real.appendFile(path, data, ...rest),
    writeFile: (path: string, data: string, ...rest: []) =>
      faults.writeFile ? faults.writeFile(real, path, data) : real.writeFile(path, data, ...rest),
    truncate: (path: string, len: number) =>
      faults.truncate ? faults.truncate(real, path, len) : real.truncate(path, len),
    stat: (path: string, ...rest: []) => (faults.stat ? faults.stat(real, path) : real.stat(path, ...rest)),
  };
});

const ioError = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-store-'));
});
afterEach(async () => {
  faults.appendFile = null;
  faults.writeFile = null;
  faults.truncate = null;
  faults.stat = null;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const open = () => BoardStore.open(new FileBackend(dir), opts());

const readLog = async (id = 'b1') =>
  (await readFile(join(dir, id, 'changes.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ChangeEntry);

const readBoard = async (id = 'b1') => JSON.parse(await readFile(join(dir, id, 'board.json'), 'utf8')) as Board;

describe('FileBackend', () => {
  test('create + apply persists board.json and one changes.jsonl line with seq 1', async () => {
    const store = await open();
    const created = await store.create('b1', 'Board one');
    expect(created.version).toBe(0);
    expect((await readBoard()).title).toBe('Board one');
    expect(await readLog()).toEqual([]);

    const { change } = await store.apply('b1', { type: 'lane.create', lane: { title: 'Lane A' } }, asAgentSelf);
    const log = await readLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toEqual(change);
    expect(change).toMatchObject({ seq: 1, actor: asAgentSelf, checkInId: null, at: '2026-10-28T20:00:00.000Z' });
    expect(change.command).toEqual({
      type: 'lane.create',
      lane: { id: 'id-1', title: 'Lane A', index: 0, height: 240 },
    });
    const disk = await readBoard();
    expect(disk.version).toBe(1);
    expect(disk.lanes.map((l) => l.id)).toEqual(['id-1']);
    expect(store.list()).toEqual([
      {
        id: 'b1',
        title: 'Board one',
        type: 'main',
        canvasId: 'default',
        cards: 0,
        lanes: 1,
        version: 1,
        archived: false,
      },
    ]);
  });

  test('invalid command leaves files untouched and rejects with the CommandError', async () => {
    const store = await open();
    await seeded(store);
    const before = [
      await readFile(join(dir, 'b1', 'board.json'), 'utf8'),
      await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8'),
    ];
    const err = await rejection(
      store.apply('b1', { type: 'card.setStatus', cardId: 'nope', statusId: 'done' }, asPerson),
    );
    expect(err.code).toBe('not_found');
    expect(await readFile(join(dir, 'b1', 'board.json'), 'utf8')).toBe(before[0]);
    expect(await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8')).toBe(before[1]);
    expect(store.get('b1').version).toBe(2);
    expect((await rejection(store.apply('nope', createCard('c1'), asPerson))).code).toBe('not_found');
  });

  test('recovers from truncated log', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', createCard('c1'), asPerson);
    const full = await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8');
    await appendFile(join(dir, 'b1', 'changes.jsonl'), '{"seq":4,"at":"2026-10-28T09:');

    const reopened = await open();
    expect(reopened.get('b1').version).toBe(3);
    expect(reopened.changes('b1').map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8')).toBe(full);
    const { change } = await reopened.apply('b1', createCard('c2'), asPerson);
    expect(change.seq).toBe(4);
    expect((await readLog()).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  test('replays entries newer than board.version', async () => {
    const store = await open();
    await store.create('b1', 'Board one');
    await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, asAgentSelf);
    const stale = await readFile(join(dir, 'b1', 'board.json'), 'utf8');
    await store.apply('b1', createCard('c1', 'First'), asAgentSelf);
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asAgentSelf);
    const expected = store.get('b1');
    await writeFile(join(dir, 'b1', 'board.json'), stale);
    expect((await readBoard()).version).toBe(1);

    const reopened = await open();
    const board = reopened.get('b1');
    expect(board.version).toBe(3);
    expect(board.cards).toEqual(expected.cards);
    expect(board).toEqual(expected);
  });

  test('a logged config.update setting views replays from the log, then migrates', async () => {
    const view: SavedView = { id: 'sv-a', name: 'Mine', filter: { ...EMPTY_FILTER }, viewport: 'mid' };
    const setViews: Command = { type: 'config.update', patch: { views: [view] } };
    const at = '2026-10-28T19:00:00.000Z';
    const fresh = createBoard('b1', 'Board one');
    const result = applyCommand(fresh, setViews, { actor: asAgentSelf, now: at, newId: noNewId });
    const entry: ChangeEntry = {
      seq: 1,
      at,
      actor: asAgentSelf,
      checkInId: null,
      command: result.resolved,
      inverse: result.inverse,
      cardIds: result.cardIds,
    };
    // A stage-1 log line whose board.json write never happened: board.json is still at version 0.
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.createBoard(fresh);
    await backend.commit('b1', entry, fresh);
    await backend.close();
    expect((await readBoard()).views).toEqual([]);

    const store = await open();
    expect(store.canvases.get('default').views.map((v) => [v.id, v.target])).toEqual([
      ['b1.sv-a', { kind: 'board', id: 'b1', zoom: 'mid' }],
    ]);
    expect(store.changes('b1').map((e) => e.command)).toEqual([
      setViews,
      { type: 'config.update', patch: { views: [] } },
    ]);
    expect(store.get('b1').views).toEqual([]);
    await store.close();
  });

  test('a logged entry that fails to replay makes open fail, naming board, seq and reason', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', createCard('c1'), asPerson);
    const stale = await readFile(join(dir, 'b1', 'board.json'), 'utf8');
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson);
    await writeFile(join(dir, 'b1', 'board.json'), stale);
    const log = await readLog();
    log[3] = { ...log[3]!, command: { type: 'card.setStatus', cardId: 'ghost', statusId: 'done' } };
    await writeFile(join(dir, 'b1', 'changes.jsonl'), log.map((e) => `${JSON.stringify(e)}\n`).join(''));

    await expect(open()).rejects.toThrow(/board "b1".*seq 4.*card "ghost" not found/);
  });

  test('reopen recreates a snapshot lost to a crash after the checkIn.end log line (replayed end)', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', createCard('c1'), asPerson);
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson);
    const stale = await readFile(join(dir, 'b1', 'board.json'), 'utf8');
    const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    await store.apply('b1', createCard('c2'), asPerson);
    // crash right after the end line was appended: board.json and the snapshot were never written
    await writeFile(join(dir, 'b1', 'board.json'), stale);
    await rm(join(dir, 'b1', 'snapshots'), { recursive: true });

    const reopened = await open();
    expect(await reopened.snapshot('b1', 'ci1')).toEqual(end.board);
    expect(reopened.get('b1').version).toBe(7);
  });

  test('reopen recreates a missing snapshot of an end entry board.json already covers', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', { type: 'config.update', patch: { title: 'Renamed' } }, asPerson);
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    await store.apply('b1', createCard('c1'), asPerson);
    const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));

    // crash between board.json and the snapshot: the end entry is the last one
    expect(await (await open()).snapshot('b1', 'ci1')).toEqual(end.board);

    // missing older snapshot with later entries: rebuilt by replaying the log from the start
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));
    const later = await open();
    await later.apply('b1', createCard('c2'), asPerson);
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));
    expect(await (await open()).snapshot('b1', 'ci1')).toEqual(end.board);
  });

  test('a lost snapshot of a typed board is rebuilt by replaying the log (the type is carried into the rebuild)', async () => {
    // Strip boards take no check-ins through the store, so the log is written through the backend, as an older or
    // richer type's would be; replay runs the commands without the type's rules.
    let board: Board = { ...createBoard('b1', 'One'), type: 'test-strip' };
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.createBoard(board);
    let n = 0;
    const commit = async (command: Command, withSnapshot = false) => {
      const at = `2026-11-08T10:00:${String(n).padStart(2, '0')}.000Z`;
      const r = applyCommand(board, command, { actor: asAgentSelf, now: at, newId: () => `id-${++n}` });
      board = { ...r.board, version: board.version + 1 };
      const entry: ChangeEntry = {
        seq: board.version,
        at,
        actor: asAgentSelf,
        checkInId: r.resolved.type === 'checkIn.end' ? 'ci1' : null,
        command: r.resolved,
        inverse: r.inverse,
        cardIds: r.cardIds,
      };
      await backend.commit('b1', entry, board, withSnapshot ? { checkInId: 'ci1', board } : undefined);
    };
    await commit({ type: 'lane.create', lane: { id: 'l1', title: 'Lane' } });
    await commit({ type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' });
    await commit({ type: 'checkIn.end' }, true);
    const atEnd = board;
    await commit({ type: 'card.create', card: { id: 'c2', laneId: 'l1', title: 'c2' } });
    await backend.close();
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));

    const store = await BoardStore.open(new FileBackend(dir), { ...opts(), boardTypes: stripRegistry });
    expect(await store.snapshot('b1', 'ci1')).toEqual(atEnd);
    await store.close();
  });

  test('a lost snapshot of a board on a non-default canvas is rebuilt by replaying the log', async () => {
    const store = await open();
    await store.canvases.create('ops', 'Ops', '', asPerson);
    await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
    await store.apply(
      'b1',
      { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
      asAgentSelf,
    );
    await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, asAgentSelf);
    await store.apply('b1', createCard('c1'), asPerson);
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson);
    const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    await store.apply('b1', createCard('c2'), asPerson);
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));

    const reopened = await open();
    expect(reopened.get('b1').canvasId).toBe('ops');
    expect(await reopened.snapshot('b1', 'ci1')).toEqual(end.board);
  });

  test('an imported board directory gets the same mode as one made by createBoard', async () => {
    const backend = new FileBackend(join(dir, 'import'));
    await backend.open();
    await backend.createBoard(createBoard('made', 'Made'));
    await backend.importBoard({ board: createBoard('imported', 'Imported'), changes: [], snapshots: [] });
    await backend.close();
    const mode = async (name: string) => (await stat(join(dir, 'import', name))).mode & 0o777;
    expect(await mode('imported')).toBe(await mode('made'));
  });

  test('a copied board directory refuses to open, naming the copy, and leaves the original alone', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', createCard('c1'), asPerson);
    await store.close();
    await cp(join(dir, 'b1'), join(dir, 'b1-backup'), { recursive: true });
    const log = await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8');

    await expect(open()).rejects.toThrow(/board "b1-backup".*b1-backup.*holds the board "b1".*copy/);
    expect(await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8')).toBe(log);
    expect(await readFile(join(dir, 'b1-backup', 'changes.jsonl'), 'utf8')).toBe(log);

    await rm(join(dir, 'b1-backup'), { recursive: true });
    expect((await open()).get('b1').version).toBe(3);
  });

  test('an existing snapshot file is never overwritten by checkIn.end', async () => {
    const store = await open();
    await seeded(store);
    await mkdir(join(dir, 'b1', 'snapshots'), { recursive: true });
    await writeFile(join(dir, 'b1', 'snapshots', 'ci1.json'), 'planted');
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    expect(errorLog).toHaveBeenCalled();
    expect(await readFile(join(dir, 'b1', 'snapshots', 'ci1.json'), 'utf8')).toBe('planted');
  });

  describe('write failures', () => {
    test('a failed partial append is cut back, so the next apply reuses the seq on a clean log', async () => {
      const store = await open();
      await seeded(store);
      const clean = await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8');
      faults.appendFile = async (real, path, data) => {
        await real.appendFile(path, data.slice(0, 20));
        throw ioError('ENOSPC');
      };
      await expect(store.apply('b1', createCard('c1'), asPerson)).rejects.toThrow('ENOSPC');
      expect(await readFile(join(dir, 'b1', 'changes.jsonl'), 'utf8')).toBe(clean);
      expect(store.get('b1').version).toBe(2);

      faults.appendFile = null;
      const { change } = await store.apply('b1', createCard('c2'), asPerson);
      expect(change.seq).toBe(3);
      const reopened = await open();
      expect(reopened.get('b1').cards.map((c) => c.id)).toEqual(['c2']);
    });

    test('when the log cannot be cut back the board refuses further applies', async () => {
      const store = await open();
      await seeded(store);
      faults.appendFile = async (real, path, data) => {
        await real.appendFile(path, data.slice(0, 20));
        throw ioError('EIO');
      };
      faults.truncate = async () => {
        throw ioError('EIO');
      };
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(store.apply('b1', createCard('c1'), asPerson)).rejects.toThrow('EIO');
      faults.appendFile = null;
      faults.truncate = null;
      await expect(store.apply('b1', createCard('c2'), asPerson)).rejects.toThrow(
        /board "b1" is unavailable after a failed change log write/,
      );
      expect(store.get('b1').version).toBe(2);
      // reopening recovers: the fragment is the last line and gets dropped
      const reopened = await open();
      expect((await reopened.apply('b1', createCard('c3'), asPerson)).change.seq).toBe(3);
    });

    test('a failed board.json write after the log commit still resolves and notifies', async () => {
      const store = await open();
      await seeded(store);
      const seen: Applied[] = [];
      store.subscribe('b1', (a) => seen.push(a));
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      faults.writeFile = async (real, path, data) => {
        if (path.endsWith('board.json.tmp')) throw ioError('ENOSPC');
        await real.writeFile(path, data);
      };
      const applied = await store.apply('b1', createCard('c1'), asPerson);
      expect(applied.change.seq).toBe(3);
      expect(seen).toHaveLength(1);
      expect(errors).toHaveBeenCalled();
      expect((await readBoard()).version).toBe(2);
      faults.writeFile = null;
      expect((await open()).get('b1').cards.map((c) => c.id)).toEqual(['c1']);
    });

    test('a failed snapshot write still resolves with the summary; reopen recreates the snapshot', async () => {
      const store = await open();
      await seeded(store);
      await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      faults.writeFile = async (real, path, data) => {
        if (path.includes('snapshots')) throw ioError('ENOSPC');
        await real.writeFile(path, data);
      };
      const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
      expect(end.summary).toBeDefined();
      await expect(store.snapshot('b1', 'ci1')).rejects.toThrow(CommandError);
      faults.writeFile = null;
      expect(await (await open()).snapshot('b1', 'ci1')).toEqual(end.board);
    });
  });

  test('a full-log rebuild that disagrees with board.json skips the snapshot with a warning', async () => {
    const store = await open();
    await seeded(store);
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    await store.apply('b1', createCard('c1'), asPerson);
    await rm(join(dir, 'b1', 'snapshots', 'ci1.json'));
    const disk = await readBoard();
    await writeFile(join(dir, 'b1', 'board.json'), JSON.stringify({ ...disk, description: 'edited by hand' }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const reopened = await open();
    expect(reopened.get('b1').version).toBe(5);
    await expect(reopened.snapshot('b1', 'ci1')).rejects.toThrow(CommandError);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/board "b1".*ci1/));
  });

  test('a second process opening the directory is refused while the first holds it', async () => {
    const root = resolve(import.meta.dirname, '../../..');
    // Another process holds the directory (as a running server would) until its stdin closes.
    const holder = spawn(
      'bun',
      [
        '-e',
        `const { FileBackend } = await import(${JSON.stringify(join(root, 'src/server/storage/file.ts'))});
         await new FileBackend(${JSON.stringify(dir)}).open();
         console.log('ready');
         process.stdin.on('end', () => process.exit(0));
         process.stdin.resume();`,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    await new Promise<void>((ok) => holder.stdout.once('data', () => ok()));
    await expect(new FileBackend(dir).open()).rejects.toThrow(new RegExp(`in use by process ${holder.pid}`));

    const exited = new Promise((ok) => holder.once('exit', ok));
    holder.stdin.end();
    await exited;
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.close();
  }, 20_000);
});

// The data directory lock is shared and counted within one process, so refusal of a second open is proven above
// with a second process instead of by the contract.
describeBackendContract(
  'FileBackend',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'sab-contract-'));
    return { backend: () => new FileBackend(root), cleanup: () => rm(root, { recursive: true, force: true }) };
  },
  { refusesConcurrentOpen: false },
);

describeCanvasContract('FileBackend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sab-canvas-'));
  return { backend: () => new FileBackend(root), cleanup: () => rm(root, { recursive: true, force: true }) };
});

describe('the commit journal', () => {
  const lane = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane' } } as const;
  const logOf = async (id: string) =>
    (await readFile(join(dir, id, 'changes.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ChangeEntry);
  const journals = async () =>
    (await readdir(join(dir, '_commits')).catch(() => [] as string[])).filter((n) => !n.startsWith('.'));
  /** Boards `a` and `b`, one lane each, and the next card write on both. */
  async function twoBoards(options?: FileBackendOptions) {
    const backend = new FileBackend(dir, options);
    await backend.open();
    const state: Record<string, Board> = {};
    for (const id of ['a', 'b']) {
      const fresh = createBoard(id, id);
      await backend.createBoard(fresh);
      const first = boardWrite(fresh, lane);
      await backend.commit(id, first.write.change as ChangeEntry, first.board);
      state[id] = first.board;
    }
    return { backend, wa: cardWrite(state.a!, 'c1'), wb: cardWrite(state.b!, 'c2') };
  }
  const reopen = async () => {
    const backend = new FileBackend(dir);
    const boards = await backend.open();
    await backend.close();
    return new Map(boards.map((l) => [l.board.id, l]));
  };

  test('a commitMany interrupted after its journal is rolled forward on reopen', async () => {
    const { backend, wa, wb } = await twoBoards({
      afterJournal: async () => {
        throw new Error('power cut');
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await backend.commitMany([wa.write, wb.write]); // committed: it resolves
    expect(await logOf('a')).toHaveLength(1); // nothing was written yet
    expect(await journals()).toHaveLength(1);
    await expect(backend.commitMany([cardWrite(wa.board, 'c9').write])).rejects.toThrow(/unavailable/);
    await backend.close();

    const boards = await reopen();
    expect((await logOf('a')).map((c) => c.seq)).toEqual([1, 2]);
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1, 2]);
    expect(boards.get('a')!.board).toEqual(wa.board);
    expect(boards.get('b')!.board).toEqual(wb.board);
    expect(await journals()).toEqual([]);
  });

  test('a commitMany failing before the journal is renamed writes nothing', async () => {
    const { backend, wa, wb } = await twoBoards();
    const before = [await logOf('a'), await logOf('b')];
    faults.writeFile = async (real, path, data) => {
      if (path.includes('_commits')) throw ioError('ENOSPC');
      return real.writeFile(path, data);
    };
    await expect(backend.commitMany([wa.write, wb.write])).rejects.toThrow('ENOSPC');
    faults.writeFile = null;
    expect([await logOf('a'), await logOf('b')]).toEqual(before);
    expect(await readdir(join(dir, '_commits')).catch(() => [])).toEqual([]);
    // Nothing was committed, so the same writes are still the next ones.
    await backend.commitMany([wa.write, wb.write]);
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1, 2]);
    await backend.close();
  });

  test('a journal whose second append fails stays, the board is refused until reopen, and reopen holds both lines once', async () => {
    const { backend, wa, wb } = await twoBoards();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    faults.appendFile = async (real, path, data) => {
      if (path.includes(join(dir, 'b'))) {
        await real.appendFile(path, data.slice(0, 20)); // a torn line, as a full disk leaves
        throw ioError('ENOSPC');
      }
      return real.appendFile(path, data);
    };
    await backend.commitMany([wa.write, wb.write]); // committed at the journal: it resolves
    faults.appendFile = null;
    expect((await logOf('a')).map((c) => c.seq)).toEqual([1, 2]);
    expect(await journals()).toHaveLength(1);
    await expect(backend.commitMany([cardWrite(wb.board, 'c9').write])).rejects.toThrow(/board "b" is unavailable/);
    await expect(backend.commit('b', cardWrite(wb.board, 'c9').write.change as ChangeEntry, wb.board)).rejects.toThrow(
      /unavailable/,
    );
    // The line of `a` is certainly in, so `a` stays usable.
    const next = cardWrite(wa.board, 'c3');
    await backend.commitMany([next.write]);
    await backend.close();

    const boards = await reopen();
    expect((await logOf('a')).map((c) => c.seq)).toEqual([1, 2, 3]);
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1, 2]);
    expect(boards.get('b')!.board).toEqual(wb.board);
    expect(boards.get('a')!.board).toEqual(next.board);
    expect(await journals()).toEqual([]);
  });

  test('a journal already applied is removed without doubling', async () => {
    const { backend, wa, wb } = await twoBoards();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Both lines are in; only the state files fail, so the journal outlives the call.
    faults.writeFile = async (real, path, data) => {
      if (path.endsWith('board.json.tmp')) throw ioError('EIO');
      return real.writeFile(path, data);
    };
    await backend.commitMany([wa.write, wb.write]);
    faults.writeFile = null;
    expect(await journals()).toHaveLength(1);
    await backend.close();

    const boards = await reopen();
    expect((await logOf('a')).map((c) => c.seq)).toEqual([1, 2]);
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1, 2]);
    expect(boards.get('a')!.board).toEqual(wa.board);
    expect(await journals()).toEqual([]);
  });

  test('a journal that disagrees with a log refuses open and releases the lock', async () => {
    const { backend, wa, wb } = await twoBoards({
      afterJournal: async () => {
        throw new Error('power cut');
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await backend.commitMany([wa.write, wb.write]);
    await backend.close();
    // Board a's log holds seq 2 already, but not the journal's entry.
    const other = { ...wa.write.change, at: '2026-01-01T00:00:00.000Z' };
    await appendFile(join(dir, 'a', 'changes.jsonl'), `${JSON.stringify(other)}\n`);

    const [file] = await journals();
    await expect(new FileBackend(dir).open()).rejects.toThrow(
      /storage holds a multi-document commit ".+" that disagrees with board "a"'s log/,
    );
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1]); // nothing was applied half way through the refusal
    await rm(join(dir, '_commits', file!));
    const again = new FileBackend(dir);
    await again.open();
    await again.close();
  });

  test.each([
    ['zero-length', ''],
    ['truncated', '{\n  "writes": [\n    {"kind": "bo'],
    ['without writes', '{"writes": []}'],
    ['not an object', 'null'],
  ])(
    'a %s journal is set aside as .corrupt with a warning and the store opens with the boards unchanged',
    async (_, text) => {
      const { backend } = await twoBoards();
      await backend.close();
      const before = await reopen();
      await mkdir(join(dir, '_commits'), { recursive: true });
      await writeFile(join(dir, '_commits', 'torn.json'), text);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const after = await reopen();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"torn"'));
      expect(after.get('a')!.board).toEqual(before.get('a')!.board);
      expect(after.get('b')!.changes).toEqual(before.get('b')!.changes);
      expect(await journals()).toEqual(['torn.json.corrupt']);
      expect(await readFile(join(dir, '_commits', 'torn.json.corrupt'), 'utf8')).toBe(text);
      await reopen(); // a .corrupt file is skipped, not set aside again
      expect(await journals()).toEqual(['torn.json.corrupt']);
    },
  );

  test('a journal that cannot be read refuses open, releases the lock and stays', async () => {
    const { backend } = await twoBoards();
    await backend.close();
    // A directory where the journal should be: readFile fails with EISDIR, a read error that says nothing about the content.
    await mkdir(join(dir, '_commits', 'x.json'), { recursive: true });
    await expect(new FileBackend(dir).open()).rejects.toThrow(/EISDIR/);
    expect(await journals()).toEqual(['x.json']);
    await rm(join(dir, '_commits', 'x.json'), { recursive: true });
    await reopen();
  });

  test.each([
    ['an id that leaves the data directory', (w: { id: string }) => (w.id = '../../outside')],
    ['a seq that is not a positive integer', (w: { change: { seq: number } }) => (w.change.seq = 1.5)],
    ['an unknown kind', (w: { kind: string }) => (w.kind = 'user')],
  ])('a journal with %s is set aside and none of its writes is applied', async (_, damage) => {
    const { backend, wa, wb } = await twoBoards({
      afterJournal: async () => {
        throw new Error('power cut');
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await backend.commitMany([wa.write, wb.write]);
    await backend.close();
    const [file] = await journals();
    const path = join(dir, '_commits', file!);
    const journal = JSON.parse(await readFile(path, 'utf8'));
    damage(journal.writes[1]); // the second entry is bad; the first is fine and must not be applied either
    await writeFile(path, JSON.stringify(journal));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await reopen();
    expect((await logOf('a')).map((c) => c.seq)).toEqual([1]);
    expect((await logOf('b')).map((c) => c.seq)).toEqual([1]);
    expect(await journals()).toEqual([`${file}.corrupt`]);
  });

  test('file replay of clone.add, clone.move, clone.remove, clone.restore and clone.noted gives the same board', async () => {
    const cloneSource = () => ({ boardType: 'main', card: 'card' }) as const;
    const ctx = { boardTypes: BUILT_IN_BOARD_TYPES, cloneSource, verifiedRestore: () => true };
    const fresh = createBoard('host', 'Host');
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.createBoard(fresh); // board.json stays at version 0: open has to replay every line
    let board = fresh;
    const steps: Command[] = [
      lane,
      { type: 'clone.add', clone: { id: 'k1', of: { boardId: 'own', cardId: 'c1' }, laneId: 'lane-a' } },
      { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: null, x: 40, y: 60 },
      { type: 'clone.noted', owner: { boardId: 'own', seq: 7, command: 'card.setStatus' }, cloneIds: ['k1'] },
      { type: 'clone.remove', cloneId: 'k1' },
    ];
    let removed: ChangeEntry | undefined;
    for (const step of steps) {
      const w = boardWrite(board, step, asAgentSelf, false, {
        ...ctx,
        ...(step.type === 'clone.noted' ? { serverNote: true } : {}),
      });
      await backend.commit('host', w.write.change as ChangeEntry, fresh);
      if (step.type === 'clone.remove') removed = w.write.change as ChangeEntry;
      board = w.board;
    }
    const restore = boardWrite(board, removed!.inverse!, asAgentSelf, false, ctx);
    await backend.commit('host', restore.write.change as ChangeEntry, fresh);
    await backend.close();
    expect(restore.board.clones).toHaveLength(1);
    expect((await readBoard('host')).version).toBe(0);

    const loaded = await reopen();
    expect(loaded.get('host')!.board).toEqual(restore.board);
    expect(loaded.get('host')!.changes).toHaveLength(6);
    expect((await readBoard('host')).version).toBe(6); // open repaired board.json from the log
  });
});

describe('FileBackend story maps', () => {
  test('file replay of every story map command, card.arrive and card.depart gives the same board', async () => {
    const store = await open();
    await seeded(store, 'b1');
    await store.create('map', 'Map', { type: 'story-map', mainBoardId: 'b1' });
    const stale = {
      map: await readFile(join(dir, 'map', 'board.json'), 'utf8'),
      main: await readFile(join(dir, 'b1', 'board.json'), 'utf8'),
    };
    const send = (command: Command, undo = false) => store.apply('map', command, asAgentSelf, undo ? { undo } : {});
    await send({ type: 'storyMap.addColumn', column: { id: 'ca', name: 'A' }, laneId: 'lane-a' });
    await send({ type: 'storyMap.addColumn', column: { id: 'cb', name: 'B' }, laneId: 'lane-a', index: 0 });
    await send({ type: 'storyMap.removeColumn', zoneId: 'cb' });
    await send({ type: 'storyMap.add', card: { id: 's1', title: 'S1' }, zoneId: 'ca', slot: 0 });
    await send({ type: 'storyMap.add', card: { id: 's2', title: 'S2' }, zoneId: 'ca', slot: 0 }); // pushes s1
    await send({ type: 'storyMap.place', itemId: 's1', zoneId: 'ca', slot: 3 });
    await send({ type: 'storyMap.setSlice', slice: 5 });
    const released = await send({ type: 'storyMap.release' });
    const undone = await send(released.change.inverse!, true);
    await send(undone.change.inverse!, true); // the redo
    const expected = { map: store.get('map'), main: store.get('b1') };
    expect(expected.map.clones).toHaveLength(2);
    expect(store.changes('b1').map((c) => c.command.type)).toEqual(
      expect.arrayContaining(['card.arrive', 'card.depart']),
    );
    await store.close();
    await writeFile(join(dir, 'map', 'board.json'), stale.map);
    await writeFile(join(dir, 'b1', 'board.json'), stale.main);
    expect((await readBoard('map')).version).toBe(0);

    const reopened = await open();
    expect(reopened.get('map')).toEqual(expected.map);
    expect(reopened.get('b1')).toEqual(expected.main);
    expect(reopened.storyMapsOf('b1')).toEqual(['map']);
    await reopened.close();
  });

  test('a released story map is left as it is by an open', async () => {
    const store = await open();
    await releasedStoryMap(store);
    const logs = await Promise.all([readLog('map'), readLog('b1')]);
    await store.close();
    const reopened = await open();
    await reopened.close();
    expect(await Promise.all([readLog('map'), readLog('b1')])).toEqual(logs);
  });
});

describe('FileBackend canvases', () => {
  const canvasDir = (id = 'ops') => join(dir, '_canvases', id);

  test('a stale canvas.json is replayed from the log', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const doc = makeCanvas();
    await backend.createCanvas(doc);
    const { entry, doc: next } = renameCanvas(doc, 'Operations 2');
    await backend.commitCanvas('ops', entry, next);
    await backend.close();
    await writeFile(join(canvasDir(), 'canvas.json'), JSON.stringify(doc));

    const again = new FileBackend(dir);
    await again.open();
    const [loaded] = await again.openCanvases();
    expect(loaded!.doc).toEqual(next);
    await again.close();
    expect(JSON.parse(await readFile(join(canvasDir(), 'canvas.json'), 'utf8')).version).toBe(1);
  });

  test('a canvas.json that lags a logged placeBoard reopens without any boards', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const doc = makeCanvas();
    await backend.createCanvas(doc);
    const at = '2026-11-05T09:00:01.000Z';
    const {
      doc: placed,
      resolved,
      inverse,
    } = applyCanvasCommand(
      doc,
      { type: 'canvas.placeBoard', boardId: 'gone', x: 12, y: 34 },
      {
        actor: asPerson,
        now: at,
        boardCount: 1,
        boards: [{ id: 'gone', width: 500, height: 400 }],
        lanesOf: () => null,
        newId: noNewId,
      },
    );
    const next = { ...placed, version: 1 };
    await backend.commitCanvas('ops', { seq: 1, at, actor: asPerson, command: resolved, inverse }, next);
    await backend.close();
    await writeFile(join(canvasDir(), 'canvas.json'), JSON.stringify(doc));

    // No board "gone" exists any more: replay must not need it.
    const again = new FileBackend(dir);
    await again.open();
    const [loaded] = await again.openCanvases();
    expect(loaded!.doc).toEqual(next);
    await again.close();
  });

  // Characterisation: replay applies each logged area command from the rects it carries, never from boards or sizes.
  test('a log ahead of canvas.json replays area commands, a two-area move and their undos', async () => {
    const store = await open();
    await store.canvases.create('ops', 'Ops', '', asPerson);
    for (const [id, title] of [
      ['b1', 'One'],
      ['b2', 'Two'],
      ['b3', 'Three'],
    ] as const) {
      await store.canvases.createBoard('ops', id, title, asPerson);
    }
    const atThree = await readFile(join(canvasDir(), 'canvas.json'), 'utf8');
    expect(JSON.parse(atThree).version).toBe(3);
    const apply = (command: CanvasCommand, actor = asPerson) => store.canvases.apply('ops', command, actor);
    const size = (id: string) => store.framesOnCanvas('ops').find((f) => f.id === id)!;
    const x = (id: string) => store.canvases.get('ops').placements[id]!.x;
    const rect = { x: 0, y: 0, width: 1900, height: 1100 };
    await apply({ type: 'area.add', area: { id: 'X', title: 'X', ...rect }, boardIds: ['b1', 'b2'] });
    await apply({
      type: 'area.add',
      area: { id: 'Y', title: 'Y', x: x('b3') - 48, y: -64, width: 480, height: 320 },
      boardIds: ['b3'],
    });
    // b2 leaves X for the right padding of Y, which grows.
    const b2Home = x('b2');
    const move = await apply(
      { type: 'canvas.placeBoard', boardId: 'b2', x: x('b3') + size('b3').width + 20, y: 0, areaId: 'Y' },
      asAgentSelf,
    );
    // X moves left, so that returning b2 to it makes X grow as well: the undo carries the rects of both areas.
    await apply({ type: 'area.move', areaId: 'X', x: -300, y: 0 });
    const back = await apply(move.change.inverse as CanvasCommand);
    expect(store.canvases.get('ops').placements.b2).toMatchObject({ x: b2Home, areaId: 'X' });
    const undone = back.change.command;
    expect(undone.type).toBe('canvas.placeBoard');
    expect(undone.type === 'canvas.placeBoard' ? undone.areaRects?.map((r) => r.areaId) : null).toEqual(['X', 'Y']);
    const edit = await apply({ type: 'area.update', areaId: 'Y', patch: { icon: 'Users' } });
    await apply(edit.change.inverse as CanvasCommand);
    const added = await apply({ type: 'area.add', area: { id: 'Z', title: 'Z', ...rect, y: 5000 } });
    await apply(added.change.inverse as CanvasCommand);
    const expected = store.canvases.get('ops');
    await store.close();
    expect(expected.version).toBe(12);
    expect(expected.areas.map((a) => a.id)).toEqual(['X', 'Y']);
    await writeFile(join(canvasDir(), 'canvas.json'), atThree);

    const again = new FileBackend(dir);
    await again.open();
    const [loaded] = await again.openCanvases();
    expect(loaded!.doc).toEqual(expected);
    expect(loaded!.changes).toHaveLength(12);
    await again.close();
    expect(JSON.parse(await readFile(join(canvasDir(), 'canvas.json'), 'utf8')).version).toBe(12);
  });

  test('opening PR 3 data rewrites neither canvas.json nor board.json', async () => {
    const writer = new FileBackend(dir);
    await writer.open();
    await writer.createCanvas(makeCanvas());
    await writer.createBoard({ ...createBoard('b1', 'One'), canvasId: 'ops' });
    await writer.close();
    const files = [join(canvasDir(), 'canvas.json'), join(canvasDir(), 'changes.jsonl'), join(dir, 'b1', 'board.json')];
    const before = await Promise.all(files.map((f) => readFile(f, 'utf8')));
    expect(before[0]).not.toContain('groups');
    expect(before[2]).not.toContain('clusterId');

    const store = await open();
    expect(Object.keys(store.canvases.get('ops')).filter((k) => k.startsWith('legacy'))).toEqual([]);
    expect('legacyClusterId' in store.get('b1')).toBe(false);
    await store.close();
    expect(await Promise.all(files.map((f) => readFile(f, 'utf8')))).toEqual(before);
  });

  // A log a crash left ahead of its stored doc may still hold PR 5's group, access and owner commands: they replay onto
  // the legacy fields, from what each entry carries (never from boards), including a move and its undo.
  test("logs ahead of their snapshots replay PR 5's group commands and owner changes onto the legacy fields", async () => {
    const store = await open();
    await store.canvases.create('ops', 'Ops', '', asPerson);
    await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
    await store.apply(
      'b1',
      { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
      asAgentSelf,
    );
    const userId = makeUser(1).id;
    const canvasAtOne = JSON.parse(await readFile(join(canvasDir(), 'canvas.json'), 'utf8'));
    const boardAtOne = JSON.parse(await readFile(join(dir, 'b1', 'board.json'), 'utf8'));
    await store.close();
    expect(canvasAtOne.version).toBe(1);
    expect(boardAtOne.version).toBe(1);
    // As PR 5 stored them: the canvas with its `groups`, the logged commands as that version resolved them.
    const team = { id: 'team', name: 'Team', parentId: null };
    const canvasCommands: [Record<string, unknown>, typeof asPerson | typeof asAgentSelf][] = [
      [{ type: 'group.add', group: { id: 'org', name: 'Organisation', parentId: null } }, asPerson],
      [{ type: 'group.add', group: team }, asAgentSelf],
      [{ type: 'group.setMember', groupId: 'team', userId, role: 'editor' }, asPerson],
      [{ type: 'group.update', groupId: 'team', patch: { parentId: 'org' } }, asPerson],
      [{ type: 'group.update', groupId: 'team', patch: { parentId: null } }, asAgentSelf],
      [{ type: 'group.update', groupId: 'team', patch: { parentId: 'org' } }, asPerson],
      [{ type: 'access.grant', userId: 'u-vic', grantedBy: null }, asPerson],
      [{ type: 'access.grant', userId: 'u-ann', grantedBy: null }, asPerson],
      [{ type: 'access.revoke', userId: 'u-vic' }, asPerson],
    ];
    const at = '2026-11-06T09:00:00.000Z';
    const lines = (commands: [Record<string, unknown>, unknown][]) =>
      commands.map(([command, actor], i) => `${JSON.stringify({ seq: i + 2, at, actor, command, inverse: null })}\n`);
    const pr5Canvas = {
      ...canvasAtOne,
      groups: [{ id: 'default', name: 'Default group', parentId: null, members: [] }],
    };
    await writeFile(join(canvasDir(), 'canvas.json'), JSON.stringify(pr5Canvas));
    await appendFile(join(canvasDir(), 'changes.jsonl'), lines(canvasCommands).join(''));
    const boardCommands: [Record<string, unknown>, unknown][] = [
      [{ type: 'board.setCluster', clusterId: 'team' }, asPerson],
      [{ type: 'board.setCluster', clusterId: 'org' }, asAgentSelf],
    ];
    await appendFile(join(dir, 'b1', 'changes.jsonl'), lines(boardCommands).join(''));

    const again = new FileBackend(dir);
    const [board] = await again.open();
    const [loaded] = await again.openCanvases();
    await again.close();
    expect(loaded!.doc.version).toBe(10);
    expect(loaded!.doc.legacyGroups).toEqual([
      { id: 'default', name: 'Default group', parentId: null, members: [] },
      { id: 'org', name: 'Organisation', parentId: null, members: [] },
      { ...team, parentId: 'org', members: [{ userId, role: 'editor' }] },
    ]);
    expect(loaded!.doc.legacyAccess).toEqual([{ userId: 'u-ann', grantedBy: null }]);
    expect(board!.board.version).toBe(3);
    expect(board!.board.legacyClusterId).toBe('org');
    // The replayed state was written back, under the legacy names.
    const written = JSON.parse(await readFile(join(canvasDir(), 'canvas.json'), 'utf8'));
    expect(written.version).toBe(10);
    expect(written.legacyGroups).toEqual(loaded!.doc.legacyGroups);
    expect('groups' in written).toBe(false);
  });

  test('a partial last log line is cut', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const doc = makeCanvas();
    await backend.createCanvas(doc);
    const { entry, doc: next } = renameCanvas(doc, 'Operations 2');
    await backend.commitCanvas('ops', entry, next);
    await backend.close();
    await appendFile(join(canvasDir(), 'changes.jsonl'), '{"seq":2,"at":');

    const again = new FileBackend(dir);
    await again.open();
    expect(await again.openCanvases()).toEqual([{ doc: next, changes: [entry] }]);
    await again.close();
    expect(await readFile(join(canvasDir(), 'changes.jsonl'), 'utf8')).toBe(`${JSON.stringify(entry)}\n`);
  });

  test('an unreadable canvas refuses openCanvases, naming the canvas', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.createCanvas(makeCanvas());
    await backend.close();
    await writeFile(join(canvasDir(), 'canvas.json'), JSON.stringify({ ...makeCanvas(), name: '' }));

    const again = new FileBackend(dir);
    await again.open();
    await expect(again.openCanvases()).rejects.toThrow(/canvas "ops"/);
    await again.close();
  });
});

describe('FileBackend canvas links', () => {
  // Replay applies each logged link step from what it carries: no board, card or role is asked again.
  test('file replay of link.add, link.decide and link.remove gives the same doc', async () => {
    const store = await open();
    await linkBoards(store);
    const canvasFile = join(dir, '_canvases', 'ops', 'canvas.json');
    const beforeLinks = await readFile(canvasFile, 'utf8');
    const steps = await linkSteps(store);
    const expected = store.canvases.get('ops');
    await store.close();
    expect(expected.version).toBe(JSON.parse(beforeLinks).version + steps);
    expect(expected.links.map((l) => [l.id, l.state, l.approval])).toEqual([['l1', 'active', 'admin']]);
    await writeFile(canvasFile, beforeLinks);

    const again = new FileBackend(dir);
    await again.open();
    const [loaded] = await again.openCanvases();
    expect(loaded!.doc).toEqual(expected);
    await again.close();
    expect(JSON.parse(await readFile(canvasFile, 'utf8'))).toEqual(expected);
  });
});

describeAccountsContract('FileBackend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sab-accounts-'));
  return {
    backend: () => new FileBackend(root),
    cleanup: () => {
      faults.writeFile = null;
      return rm(root, { recursive: true, force: true });
    },
    breakHistory: async () => {
      faults.appendFile = (real, path, data) =>
        path.includes('org-log') ? Promise.reject(new Error('disk full')) : real.appendFile(path, data);
    },
    seedLegacy: async (changes) => {
      const dir = join(root, '_accounts');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'role-changes.json'), JSON.stringify(changes));
      await rm(join(dir, 'org-log.jsonl'), { force: true });
    },
  };
});

describe('FileBackend accounts', () => {
  const accountsDir = () => join(dir, '_accounts');
  const ADMIN = { kind: 'person', personId: 'u-admin' } as const;
  const logOnDisk = async () =>
    (await readFile(join(accountsDir(), 'org-log.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  test('changeAccess writes history, then sessions, then the user, so a crash can only over-log', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const { accounts } = backend;
    const ann = makeUser(1, { disabled: true });
    await accounts.putUser(ann);
    await accounts.putSession({ hash: 'hash-1', userId: ann.id, expiresAt: '2026-11-30T09:49:29.000Z' });
    const onDisk = async (file: string) => JSON.parse(await readFile(join(accountsDir(), file), 'utf8'));
    // A failed write of users.json stands in for a crash right before it.
    faults.writeFile = (real, path, data) =>
      path.includes('users.json') ? Promise.reject(new Error('disk full')) : real.writeFile(path, data);
    await expect(
      accounts.changeAccess(ann.id, { disabled: false }, { at: '2026-10-31T06:47:24.536Z', actor: ADMIN }),
    ).rejects.toThrow('disk full');
    faults.writeFile = null;
    expect(await onDisk('users.json')).toEqual([ann]);
    expect(await logOnDisk()).toEqual([
      {
        seq: 1,
        at: '2026-10-31T06:47:24.536Z',
        actor: ADMIN,
        event: { type: 'account.change', userId: ann.id, change: 'enabled' },
      },
    ]);
    expect(await onDisk('sessions.json')).toEqual([]);
    expect(await accounts.getUser(ann.id)).toEqual(ann);
    await backend.close();
  });

  test('a torn last line of the organisation log is cut on open, and the whole lines stay', async () => {
    const first = new FileBackend(dir);
    await first.open();
    await first.accounts.appendOrgLog(makeOrgDraft(1, 'u-a'));
    await first.close();
    await appendFile(join(accountsDir(), 'org-log.jsonl'), '{"seq":2,"at":"2026-10');
    const again = new FileBackend(dir);
    await again.open();
    expect((await again.accounts.listOrgLog()).map((e) => e.seq)).toEqual([1]);
    await again.accounts.appendOrgLog(makeOrgDraft(2, 'u-b'));
    await again.close();
    expect((await logOnDisk()).map((e) => e.seq)).toEqual([1, 2]);
    const third = new FileBackend(dir);
    await third.open();
    expect(await third.accounts.listOrgLog()).toHaveLength(2);
    await third.close();
  });

  test('a failed stat of the log refuses the append and never cuts the log back to nothing', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.accounts.appendOrgLog(makeOrgDraft(1, 'u-a'));
    await backend.accounts.appendOrgLog(makeOrgDraft(2, 'u-b'));
    const before = await readFile(join(accountsDir(), 'org-log.jsonl'), 'utf8');
    faults.stat = (real, path) => (path.includes('org-log') ? Promise.reject(ioError('EACCES')) : real.stat(path));
    faults.appendFile = (real, path, data) =>
      path.includes('org-log') ? Promise.reject(ioError('EIO')) : real.appendFile(path, data);
    await expect(backend.accounts.appendOrgLog(makeOrgDraft(3, 'u-c'))).rejects.toThrow();
    faults.stat = null;
    faults.appendFile = null;
    expect(await readFile(join(accountsDir(), 'org-log.jsonl'), 'utf8')).toBe(before);
    expect((await backend.accounts.appendOrgLog(makeOrgDraft(3, 'u-c'))).seq).toBe(3);
  });

  test('an append that failed after writing a fragment is cut back, so the next line is whole', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.accounts.appendOrgLog(makeOrgDraft(1, 'u-a'));
    faults.appendFile = async (real, path, data) => {
      await real.appendFile(path, data.slice(0, 15));
      throw new Error('disk full');
    };
    await expect(backend.accounts.appendOrgLog(makeOrgDraft(2, 'u-b'))).rejects.toThrow('disk full');
    faults.appendFile = null;
    await backend.accounts.appendOrgLog(makeOrgDraft(2, 'u-c'));
    await backend.close();
    const again = new FileBackend(dir);
    await again.open();
    expect(
      (await again.accounts.listOrgLog()).map((e) => [e.seq, 'userId' in e.event ? e.event.userId : null]),
    ).toEqual([
      [1, 'u-a'],
      [2, 'u-c'],
    ]);
    await again.close();
  });

  test('a failed history write leaves every file as it was', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const ann = makeUser(1);
    const session = { hash: 'hash-1', userId: ann.id, expiresAt: '2026-11-30T09:49:29.000Z' };
    await backend.accounts.putUser(ann);
    await backend.accounts.putSession(session);
    faults.appendFile = (real, path, data) =>
      path.includes('org-log') ? Promise.reject(new Error('disk full')) : real.appendFile(path, data);
    await expect(
      backend.accounts.changeAccess(ann.id, { disabled: true }, { at: '2026-10-31T06:47:24.536Z', actor: ADMIN }),
    ).rejects.toThrow('disk full');
    faults.appendFile = null;
    const onDisk = async (file: string) => JSON.parse(await readFile(join(accountsDir(), file), 'utf8'));
    expect(await onDisk('users.json')).toEqual([ann]);
    expect(await onDisk('sessions.json')).toEqual([session]);
    await backend.close();
  });

  test('the board scan ignores _accounts, so it never shows up as a board', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.createBoard(createBoard('b1', 'One'));
    await backend.accounts.putUser(makeUser(1));
    await backend.close();
    const reopened = new FileBackend(dir);
    expect((await reopened.open()).map((b) => b.board.id)).toEqual(['b1']);
    expect(await reopened.accounts.listUsers()).toHaveLength(1);
    await reopened.close();
  });

  test('accounts are kept in one JSON file per kind that only the owner can read', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.accounts.putUser(makeUser(1));
    await backend.accounts.putToken(makeToken(1, makeUser(1).id));
    await backend.close();
    expect((await readdir(accountsDir())).sort()).toEqual(['tokens.json', 'users.json']);
    expect((await stat(join(accountsDir(), 'users.json'))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(join(accountsDir(), 'tokens.json'), 'utf8'))).toEqual([
      makeToken(1, makeUser(1).id),
    ]);
  });

  test.each([
    ['users.json', '{ not json'],
    ['users.json', '{"id":"u-x"}'],
    ['users.json', '[{"id":"u-x"}]'],
    ['tokens.json', '[1]'],
    ['sessions.json', '[{"hash":1}]'],
    ['role-changes.json', 'null'],
    ['views.json', '{ not json'],
    ['views.json', '[{"id":"v-1"}]'],
    [
      'views.json',
      '[{"id":"v-1","ownerId":"u","canvasId":"main","name":"","target":{"kind":"area","id":"a"},"filter":null,"updatedAt":"x"}]',
    ],
  ])('an unreadable %s (%s) refuses open and releases the lock', async (file, text) => {
    await mkdir(accountsDir(), { recursive: true });
    await writeFile(join(accountsDir(), file), text);
    await expect(new FileBackend(dir).open()).rejects.toThrow(new RegExp(`_accounts/${file} is unreadable`));
    await rm(join(accountsDir(), file));
    const again = new FileBackend(dir);
    await again.open();
    await again.close();
  });

  test('a failed write leaves memory and the file as they were, and the next write still works', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    await backend.accounts.putUser(makeUser(1));
    faults.writeFile = async () => {
      throw ioError('ENOSPC');
    };
    await expect(backend.accounts.putUser(makeUser(2))).rejects.toThrow(/ENOSPC/);
    faults.writeFile = null;
    expect((await backend.accounts.listUsers()).map((u) => u.id)).toEqual([makeUser(1).id]);
    await backend.accounts.putUser(makeUser(3));
    await backend.close();
    const reopened = new FileBackend(dir);
    await reopened.open();
    expect(await reopened.accounts.listUsers()).toHaveLength(2);
    await reopened.close();
  });

  test('accounts refuse to be used before open', async () => {
    await expect(new FileBackend(dir).accounts.listUsers()).rejects.toThrow(/not open/);
    await expect(new FileBackend(dir).accounts.putUser(makeUser(1))).rejects.toThrow(/not open/);
  });
});

describe('FileBackend view levels', () => {
  const lvlDir = () => join(dir, '_canvases', 'lvl');

  test('a canvas log with a level set and removed replays to the same doc', async () => {
    const backend = new FileBackend(dir);
    await backend.open();
    const doc0 = makeCanvas('lvl', 'Levels');
    await backend.createCanvas(doc0);
    const ctx = {
      actor: asPerson,
      now: '2026-11-10T09:00:00.000Z',
      boardCount: 0,
      boards: [],
      lanesOf: () => null,
      newId: noNewId,
    };
    let doc = doc0;
    let seq = 0;
    const commands: CanvasCommand[] = [
      { type: 'area.add', area: { id: 'ar', title: 'A', x: 0, y: 0, width: 1900, height: 1100 } },
      {
        type: 'view.add',
        view: { id: 'v1', name: 'Depts', target: { kind: 'area', id: 'ar' }, scope: { kind: 'canvas' } },
      },
      { type: 'view.update', viewId: 'v1', scope: { kind: 'canvas' }, patch: { level: { kind: 'rollUp', depth: 1 } } },
      { type: 'view.update', viewId: 'v1', scope: { kind: 'canvas' }, patch: { level: null } },
      { type: 'view.update', viewId: 'v1', scope: { kind: 'canvas' }, patch: { level: { kind: 'boards' } } },
      { type: 'view.update', viewId: 'v1', scope: { kind: 'canvas' }, patch: { level: null } },
    ];
    for (const command of commands) {
      const r = applyCanvasCommand(doc, command, ctx);
      doc = { ...r.doc, version: ++seq };
      await backend.commitCanvas(
        'lvl',
        { seq, at: ctx.now, actor: asPerson, command: r.resolved, inverse: r.inverse },
        doc,
      );
    }
    await backend.close();
    expect(Object.hasOwn(doc.views[0]!, 'level')).toBe(false);
    // canvas.json lags the whole log: open replays every line.
    await writeFile(join(lvlDir(), 'canvas.json'), JSON.stringify(doc0));

    const again = new FileBackend(dir);
    await again.open();
    const [loaded] = await again.openCanvases();
    expect(loaded!.doc).toEqual(doc);
    expect(Object.hasOwn(loaded!.doc.views[0]!, 'level')).toBe(false);
    expect(loaded!.changes.map((c) => c.command)).toHaveLength(commands.length);
    await again.close();
    expect(JSON.parse(await readFile(join(lvlDir(), 'canvas.json'), 'utf8'))).toEqual(doc);
  });

  test('a views.json holding a malformed level refuses open', async () => {
    await mkdir(join(dir, '_accounts'), { recursive: true });
    const bad = {
      id: 'v-1',
      ownerId: 'u',
      canvasId: 'main',
      name: 'X',
      target: { kind: 'area', id: 'a' },
      filter: null,
      level: { kind: 'rollUp', depth: 1.5 },
      updatedAt: 'x',
    };
    await writeFile(join(dir, '_accounts', 'views.json'), JSON.stringify([bad]));
    await expect(new FileBackend(dir).open()).rejects.toThrow(
      /_accounts\/views.json is unreadable.*depth must be a whole number/,
    );
  });

  test('a personal view saved with a cluster filter still reads, without its cluster part (T6-a)', async () => {
    await mkdir(join(dir, '_accounts'), { recursive: true });
    const view = (id: string, filter: unknown) => ({
      id,
      ownerId: 'u',
      canvasId: 'main',
      name: 'Dimmed',
      target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
      filter,
      updatedAt: 'x',
    });
    const board = { boardId: 'b1', state: EMPTY_FILTER };
    const stored = [view('v-1', { cluster: { mode: 'dim' } }), view('v-2', { board, cluster: { mode: 'hide' } })];
    await writeFile(join(dir, '_accounts', 'views.json'), JSON.stringify(stored));
    const backend = new FileBackend(dir);
    await backend.open();
    const views = await backend.accounts.listViews('u', 'main');
    await backend.close();
    expect(views.map((v) => [v.id, v.filter])).toEqual([
      ['v-1', null],
      ['v-2', { board }],
    ]);
  });
});
