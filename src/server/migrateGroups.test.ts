import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../shared/accounts';
import { type BoardAccess, boardAccessOf } from '../shared/boardAccess';
import type { CanvasDoc } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import { boardCommandAction, CANVAS_COMMAND_NEEDS } from '../shared/permissions';
import { boardRole, canvasRole } from '../shared/roles';
import type { Actor, Board, Id } from '../shared/types';
import type { CanvasAccess, GroupMember, GroupRole, UserGroup } from './legacyGroups';
import { migrateGroups, planBoardAccess, planCanvasAdmins, viewerOnly } from './migrateGroups';
import { MIGRATION_ACTOR } from './migrateRoles';
import type { AccountStorage, DocWrite, StorageBackend } from './storage/backend';
import { opts } from './storage/contract';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

/** While set, an open does not run the group migration: a test opens a legacy store and runs it itself. */
const gate = vi.hoisted(() => ({ skip: false }));
vi.mock('./migrateGroups', async (importOriginal) => {
  const real = await importOriginal<typeof import('./migrateGroups')>();
  return {
    ...real,
    migrateGroups: (...args: Parameters<typeof real.migrateGroups>) =>
      gate.skip ? Promise.resolve() : real.migrateGroups(...args),
  };
});

const T = '2026-11-06T09:00:00.000Z';
const SETUP: Actor = { kind: 'agent', agentId: 'setup', initiative: 'self' };
const person = (id: Id): Actor => ({ kind: 'person', personId: id });

const account = (id: Id, over: Partial<User> = {}): User => ({
  id,
  issuer: 'https://login.example',
  subject: id,
  email: `${id}@example.com`,
  name: id,
  role: 'viewer',
  disabled: false,
  createdAt: T,
  lastLoginAt: T,
  orgAdmin: false,
  kind: 'member',
  ...over,
});

// ---------------------------------------------------------------------------------------------------------------------
// PR 5's role logic, kept here as the oracle of what everyone could do before the migration (permissions.ts at 36d1cae).

type OldRole = 'superadmin' | 'admin' | 'editor' | 'viewer';
type OldAccount = Pick<User, 'id' | 'disabled' | 'orgAdmin' | 'kind'>;
type OldCanvas = { groups: readonly UserGroup[]; access: readonly CanvasAccess[] };

function oldChain(groups: readonly UserGroup[], groupId: Id): UserGroup[] {
  const index = new Map(groups.map((g) => [g.id, g]));
  const chain: UserGroup[] = [];
  const seen = new Set<Id>();
  let at = index.get(groupId);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    chain.push(at);
    at = at.parentId === null ? undefined : index.get(at.parentId);
  }
  return chain;
}

function oldMemberRole(groups: readonly UserGroup[], groupId: Id, userId: Id): GroupRole | null {
  let role: GroupRole | null = null;
  for (const group of oldChain(groups, groupId)) {
    const held = group.members.find((m) => m.userId === userId)?.role;
    if (held === 'admin') return 'admin';
    if (held === 'editor') role = 'editor';
  }
  return role;
}

function oldCanvasRole(account: OldAccount, canvas: OldCanvas): 'superadmin' | 'viewer' | null {
  if (account.disabled) return null;
  if (account.orgAdmin === true) return account.kind === 'viewer' ? 'viewer' : 'superadmin';
  const listed =
    canvas.access.some((a) => a.userId === account.id) ||
    canvas.groups.some((g) => g.members.some((m) => m.userId === account.id));
  return listed ? 'viewer' : null;
}

function oldEffectiveRole(
  account: OldAccount,
  canvas: OldCanvas,
  board: Pick<Board, 'legacyClusterId'>,
): OldRole | null {
  const role = oldCanvasRole(account, canvas);
  if (role !== 'viewer') return role;
  if (account.kind === 'viewer') return 'viewer';
  return oldMemberRole(canvas.groups, board.legacyClusterId ?? 'default', account.id) ?? 'viewer';
}

const OLD_RANK: Record<OldRole, number> = { viewer: 0, editor: 1, admin: 2, superadmin: 3 };
const oldCan = (role: OldRole | null, least: OldRole) => role !== null && OLD_RANK[role] >= OLD_RANK[least];

// ---------------------------------------------------------------------------------------------------------------------
// Stores with legacy groups, as PR 5 stored them: the canvas's `groups`, `access` and cluster views, each board's
// `clusterId`. The store is built through today's commands, closed, given the PR 5 fields on disk, and opened again
// with the group migration held back (`gate`), so each test runs it itself.

interface LegacySpec {
  users: User[];
  /** Listed in order, so a parent comes before its children. */
  groups?: { id: Id; parentId?: Id | null; members?: [Id, GroupRole][] }[];
  /** Members of the default group. */
  defaultMembers?: [Id, GroupRole][];
  access?: Id[];
  /**
   * `firstWriter` writes the board's first log entry, a roster self-join: not a record of who made the board. `admins`
   * already hold the board when the migration runs.
   */
  boards?: { id: Id; cluster?: Id; firstWriter?: Id; admins?: Id[] }[];
  canvasCreator?: Id;
  /** Writes the canvas's first log entry, a rename: not a record of who made the canvas. */
  firstCanvasWriter?: Id;
  /** Shared views as PR 5 stored them, cluster scopes and cluster filters included. */
  views?: { id: Id; name: string; target: unknown; filter?: unknown; scope: unknown }[];
}

const CANVAS = 'ops';

const members = (list: [Id, GroupRole][] = []): GroupMember[] =>
  [...list].sort(([a], [b]) => (a < b ? -1 : 1)).map(([userId, role]) => ({ userId, role }));

async function writeLegacy(dir: string, store: BoardStore, spec: LegacySpec): Promise<void> {
  for (const u of spec.users) await store.accounts.putUser(u);
  await store.canvases.create(CANVAS, 'Ops', '', spec.canvasCreator ? person(spec.canvasCreator) : SETUP);
  if (spec.firstCanvasWriter) {
    for (const canvas of ['default', CANVAS]) {
      await store.canvases.apply(
        canvas,
        { type: 'canvas.update', patch: { name: 'Renamed' } },
        person(spec.firstCanvasWriter),
      );
    }
  }
  for (const b of spec.boards ?? []) {
    await store.canvases.createBoard(CANVAS, b.id, `Board ${b.id}`, SETUP);
    // Someone joins the roster first: the board's first log entry is theirs.
    if (b.firstWriter) {
      const self = { id: b.firstWriter, name: b.firstWriter, initials: 'XX' };
      await store.apply(b.id, { type: 'config.update', patch: { people: [self] } }, person(b.firstWriter));
    }
    await store.apply(b.id, { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, SETUP);
    for (const userId of b.admins ?? []) await store.apply(b.id, { type: 'board.addAdmin', userId }, SETUP);
  }
  await close(store);

  const json = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  const canvasFile = join(dir, '_canvases', CANVAS, 'canvas.json');
  const canvas = await json(canvasFile);
  const groups: UserGroup[] = [
    { id: 'default', name: 'Default group', parentId: null, members: members(spec.defaultMembers) },
    ...(spec.groups ?? []).map((g) => ({
      id: g.id,
      name: `Group ${g.id}`,
      parentId: g.parentId ?? null,
      members: members(g.members),
    })),
  ];
  const stamp = { by: SETUP, at: T };
  const access: CanvasAccess[] = [...(spec.access ?? [])].sort().map((userId) => ({ userId, grantedBy: stamp }));
  const views = (spec.views ?? []).map((v) => ({ ...v, filter: v.filter ?? null, createdBy: stamp }));
  await writeFile(canvasFile, JSON.stringify({ ...canvas, groups, access, views }));
  for (const b of spec.boards ?? []) {
    if (!b.cluster) continue;
    const boardFile = join(dir, b.id, 'board.json');
    await writeFile(boardFile, JSON.stringify({ ...(await json(boardFile)), clusterId: b.cluster }));
  }
}

const accessOf = (store: BoardStore, id: Id) => boardAccessOf(store.get(id));
const access = (admins: Id[], editors: Id[] = [], editing: BoardAccess['editing'] = 'everyone'): BoardAccess => ({
  admins,
  editors,
  editing,
});

let dirs: string[];
let stores: BoardStore[];

beforeEach(() => {
  dirs = [];
  stores = [];
  gate.skip = false;
});
afterEach(async () => {
  for (const s of stores) await s.close().catch(() => {});
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

const freshDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sab-migrate-groups-'));
  dirs.push(dir);
  return dir;
};
const openAt = async (dir: string, backend: StorageBackend = new FileBackend(dir)) => {
  const store = await BoardStore.open(backend, opts());
  stores.push(store);
  return store;
};
async function close(store: BoardStore) {
  stores.splice(stores.indexOf(store), 1);
  await store.close();
}
/**
 * A store holding the legacy spec, opened without running the group migration. The migration ran at the first open, on
 * the empty store, and wrote nothing.
 */
async function legacyStore(spec: LegacySpec): Promise<{ dir: string; store: BoardStore }> {
  const dir = await freshDir();
  await writeLegacy(dir, await openAt(dir), spec);
  gate.skip = true;
  try {
    return { dir, store: await openAt(dir) };
  } finally {
    gate.skip = false;
  }
}
const lines = () => {
  const out: string[] = [];
  return { out, log: (line: string) => out.push(line) };
};

describe('the group migration: the spec rules', () => {
  test("a group's ADMIN is board admin of a board it owns through a parent, its EDITOR a named editor", async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-bob'), account('u-cat')],
      groups: [
        { id: 'dept', members: [['u-ann', 'admin']] },
        {
          id: 'team',
          parentId: 'dept',
          members: [
            ['u-bob', 'editor'],
            ['u-cat', 'admin'],
          ],
        },
      ],
      boards: [{ id: 'b1', cluster: 'team' }],
    });
    await migrateGroups(store);
    expect(accessOf(store, 'b1')).toEqual(access(['u-ann', 'u-cat'], ['u-bob'], 'named'));
    const log = store.changes('b1').filter((e) => e.actor.kind === 'agent' && e.actor.agentId === 'migration');
    expect(log.map((e) => e.command)).toEqual([
      { type: 'board.addAdmin', userId: 'u-ann' },
      { type: 'board.addAdmin', userId: 'u-cat' },
      { type: 'board.addEditor', userId: 'u-bob' },
      { type: 'board.setEditing', editing: 'named' },
      { type: 'board.retireLegacy' },
    ]);
  });

  test("a group with an EDITOR restricts its boards; the default group's boards stay open", async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-bob'), account('u-cat')],
      defaultMembers: [
        ['u-ann', 'admin'],
        ['u-cat', 'editor'],
      ],
      groups: [{ id: 'team', members: [['u-bob', 'editor']] }],
      boards: [{ id: 'b-open' }, { id: 'b-team', cluster: 'team' }],
    });
    await migrateGroups(store);
    expect(accessOf(store, 'b-open')).toEqual(access(['u-ann'], ['u-cat'], 'everyone'));
    // No ADMIN in the chain and no creator: every SUPERADMIN, of whom there are none here.
    expect(accessOf(store, 'b-team')).toEqual(access([], ['u-bob'], 'named'));
  });

  test("whoever wrote a board's first log entry is not made its admin: a board records no creator (T5-c)", async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-frank'), account('u-boss', { orgAdmin: true })],
      groups: [{ id: 'team', members: [['u-ann', 'admin']] }],
      boards: [
        { id: 'b1', cluster: 'team', firstWriter: 'u-frank' },
        { id: 'b2', firstWriter: 'u-frank' },
      ],
    });
    await migrateGroups(store);
    expect(accessOf(store, 'b1').admins).toEqual(['u-ann']);
    // No ADMIN in the chain: every SUPERADMIN, and still not the first writer.
    expect(accessOf(store, 'b2').admins).toEqual(['u-boss']);
  });

  test('a board with no admin gets every SUPERADMIN who can still administer', async () => {
    const { store } = await legacyStore({
      users: [
        account('u-boss', { orgAdmin: true }),
        account('u-chief', { orgAdmin: true }),
        account('u-gone', { orgAdmin: true, disabled: true }),
        account('u-ann'),
      ],
      groups: [{ id: 'team', members: [['u-ann', 'admin']] }],
      boards: [{ id: 'b-none' }, { id: 'b-team', cluster: 'team' }],
    });
    await migrateGroups(store);
    expect(accessOf(store, 'b-none')).toEqual(access(['u-boss', 'u-chief']));
    expect(accessOf(store, 'b-team')).toEqual(access(['u-ann']));
  });

  test('a board that has an admin now gets no SUPERADMIN in their place (Ruling F-b)', async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-boss', { orgAdmin: true })],
      groups: [{ id: 'team' }],
      boards: [
        { id: 'b-held', admins: ['u-ann'] },
        { id: 'b-team', cluster: 'team', admins: ['u-ann'] },
        { id: 'b-none' },
      ],
    });
    await migrateGroups(store);
    expect(accessOf(store, 'b-held')).toEqual(access(['u-ann']));
    expect(accessOf(store, 'b-team').admins).toEqual(['u-ann']);
    expect(accessOf(store, 'b-none')).toEqual(access(['u-boss']));
    const given = (id: Id) =>
      store
        .changes(id)
        .filter(
          (e) => e.actor.kind === 'agent' && e.actor.agentId === 'migration' && e.command.type === 'board.addAdmin',
        );
    expect(given('b-held')).toEqual([]);
    expect(given('b-team')).toEqual([]);
  });

  test('a VIEWER-only account, or one with no right at all, becomes kind viewer; anyone in a group or given a right stays a member', async () => {
    const { store } = await legacyStore({
      users: [
        account('u-ann'),
        account('u-vic'),
        account('u-cre'),
        account('u-boss', { orgAdmin: true }),
        // In no group and on no list: no right before 3b (Ruling F-a).
        account('u-nob'),
      ],
      groups: [{ id: 'team', members: [['u-ann', 'editor']] }],
      access: ['u-ann', 'u-boss', 'u-cre', 'u-vic'],
      boards: [{ id: 'b1', cluster: 'team' }],
      // The canvas's creator becomes its admin, a right of its own.
      canvasCreator: 'u-cre',
    });
    await migrateGroups(store);
    const kinds = Object.fromEntries((await store.accounts.listUsers()).map((u) => [u.id, u.kind]));
    expect(kinds).toEqual({
      'u-ann': 'member',
      'u-boss': 'member',
      'u-cre': 'member',
      'u-nob': 'viewer',
      'u-vic': 'viewer',
    });
    const changes = (await store.accounts.listOrgLog()).flatMap((e) =>
      e.event.type === 'account.change' ? [[e.event.userId, e.event.change, e.actor]] : [],
    );
    expect(changes).toEqual([
      ['u-nob', 'kind member -> viewer', MIGRATION_ACTOR],
      ['u-vic', 'kind member -> viewer', MIGRATION_ACTOR],
    ]);
  });

  test("canvas admins: the canvas's creator and every SUPERADMIN; the default canvas gets the SUPERADMINs", async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-boss', { orgAdmin: true })],
      canvasCreator: 'u-ann',
    });
    await migrateGroups(store);
    expect(store.canvases.get(CANVAS).admins).toEqual(['u-ann', 'u-boss']);
    expect(store.canvases.get('default').admins).toEqual(['u-boss']);
  });

  test("whoever wrote a canvas's first log entry is not made its admin: only its creation record counts (T5-c)", async () => {
    // `ops` is made by an agent; the default canvas has no creation record at all. Ann renames both first.
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-boss', { orgAdmin: true })],
      firstCanvasWriter: 'u-ann',
    });
    await migrateGroups(store);
    expect(store.canvases.get(CANVAS).admins).toEqual(['u-boss']);
    expect(store.canvases.get('default').admins).toEqual(['u-boss']);
  });

  test('a cluster view becomes a board view of the first board the group owns, or is dropped with a log line', async () => {
    const { store } = await legacyStore({
      users: [account('u-ann')],
      groups: [{ id: 'dept' }, { id: 'team', parentId: 'dept' }, { id: 'empty' }],
      boards: [
        { id: 'b3', cluster: 'team' },
        { id: 'b2', cluster: 'team' },
        { id: 'b9', cluster: 'dept' },
      ],
      views: [
        {
          id: 'v-team',
          name: 'Team',
          target: { kind: 'viewport', x: 1, y: 2, zoom: 1 },
          filter: { cluster: { groupId: 'team', mode: 'dim' } },
          scope: { kind: 'cluster', groupId: 'team' },
        },
        {
          id: 'v-dept',
          name: 'Department',
          target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
          scope: { kind: 'cluster', groupId: 'dept' },
        },
        {
          id: 'v-empty',
          name: 'Empty',
          target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
          scope: { kind: 'cluster', groupId: 'empty' },
        },
        {
          id: 'v-canvas',
          name: 'Dimmed',
          target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
          filter: { cluster: { groupId: 'team', mode: 'hide' } },
          scope: { kind: 'canvas' },
        },
      ],
    });
    const { out, log } = lines();
    await migrateGroups(store, log);
    const views = Object.fromEntries(store.canvases.get(CANVAS).views.map((v) => [v.id, v]));
    expect(Object.keys(views).sort()).toEqual(['v-canvas', 'v-dept', 'v-team']);
    expect(views['v-team']).toMatchObject({
      name: 'Team',
      target: { kind: 'viewport', x: 1, y: 2, zoom: 1 },
      filter: null,
      scope: { kind: 'board', boardId: 'b2' },
    });
    // A department's boards are its teams' boards too.
    expect(views['v-dept']!.scope).toEqual({ kind: 'board', boardId: 'b2' });
    expect(views['v-canvas']).toMatchObject({ filter: null, scope: { kind: 'canvas' } });
    expect(out).toEqual(['view "v-empty": dropped: group "empty" owns no board']);
  });

  test('the legacy fields are retired last, by server-only entries without an undo', async () => {
    const { store } = await legacyStore({
      users: [account('u-ann'), account('u-vic')],
      groups: [{ id: 'team', members: [['u-ann', 'admin']] }],
      access: ['u-vic'],
      boards: [{ id: 'b1', cluster: 'team' }, { id: 'b2' }],
    });
    await migrateGroups(store);
    const doc = store.canvases.get(CANVAS);
    expect('legacyGroups' in doc || 'legacyAccess' in doc).toBe(false);
    expect('legacyClusterId' in store.get('b1')).toBe(false);
    const last = store.canvases.changes(CANVAS).at(-1)!;
    expect(last).toMatchObject({ actor: MIGRATION_ACTOR, command: { type: 'canvas.retireLegacy' }, inverse: null });
    expect(store.changes('b1').at(-1)).toMatchObject({
      actor: MIGRATION_ACTOR,
      command: { type: 'board.retireLegacy' },
      inverse: null,
    });
    // A board the default group owned has nothing to retire.
    expect(store.changes('b2').some((e) => e.command.type === 'board.retireLegacy')).toBe(false);
  });

  test('the retire commands are the server’s only', async () => {
    const { store } = await legacyStore({
      users: [account('u-ann')],
      groups: [{ id: 'team' }],
      boards: [{ id: 'b1', cluster: 'team' }],
    });
    const refused = async (p: Promise<unknown>) => {
      const e = await p.then(
        () => null,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(CommandError);
      return (e as CommandError).message;
    };
    expect(await refused(store.canvases.apply(CANVAS, { type: 'canvas.retireLegacy' }, person('u-ann')))).toBe(
      '"canvas.retireLegacy" is written by the server only',
    );
    expect(await refused(store.apply('b1', { type: 'board.retireLegacy' }, SETUP))).toBe(
      '"board.retireLegacy" is written by the server only',
    );
    expect(store.canvases.get(CANVAS).legacyGroups).toHaveLength(2);
    expect(store.get('b1').legacyClusterId).toBe('team');
    // No role holds them, the organisation admin's override included.
    expect(boardCommandAction({ type: 'board.retireLegacy' })).toBe('serverOnly');
    expect(CANVAS_COMMAND_NEEDS['canvas.retireLegacy']).toEqual({ action: 'serverOnly', on: 'canvas' });
  });
});

describe('the group migration: once and only once', () => {
  const SPEC: LegacySpec = {
    users: [
      account('u-ann'),
      account('u-bob'),
      account('u-vic'),
      account('u-boss', { orgAdmin: true }),
      account('u-cre'),
    ],
    groups: [
      { id: 'dept', members: [['u-ann', 'admin']] },
      { id: 'team', parentId: 'dept', members: [['u-bob', 'editor']] },
      { id: 'empty' },
    ],
    access: ['u-vic', 'u-bob'],
    boards: [{ id: 'b1', cluster: 'team', firstWriter: 'u-cre' }, { id: 'b2' }],
    canvasCreator: 'u-ann',
    views: [
      {
        id: 'v-team',
        name: 'Team',
        target: { kind: 'viewport', x: 1, y: 2, zoom: 1 },
        scope: { kind: 'cluster', groupId: 'team' },
      },
      {
        id: 'v-empty',
        name: 'Empty',
        target: { kind: 'viewport', x: 1, y: 2, zoom: 1 },
        scope: { kind: 'cluster', groupId: 'empty' },
      },
    ],
  };

  /** Everything the migration can write, with times left out (each open restarts the test clock). */
  async function everything(store: BoardStore) {
    const state = {
      canvases: store.canvases
        .list()
        .map((c) => ({ doc: store.canvases.get(c.id), log: store.canvases.changes(c.id) })),
      boards: store.list().map((b) => ({ board: store.get(b.id), log: store.changes(b.id) })),
      users: await store.accounts.listUsers(),
      orgLog: await store.accounts.listOrgLog(),
    };
    return JSON.parse(JSON.stringify(state), (key, value) => (key === 'at' ? '<at>' : value));
  }

  test('a second run, and a reopen, write nothing', async () => {
    const { dir, store } = await legacyStore(SPEC);
    await migrateGroups(store);
    const after = await everything(store);
    await migrateGroups(store);
    expect(await everything(store)).toEqual(after);
    await close(store);
    const again = await openAt(dir);
    expect(await everything(again)).toEqual(after);
  });

  test('a canvas made since the roles rewrite is left alone: a later organisation admin is not made its admin', async () => {
    const dir = await freshDir();
    const store = await openAt(dir);
    await store.accounts.putUser(account('u-ann'));
    await store.canvases.create('new', 'New', '', person('u-ann'), { admin: 'u-ann' });
    await store.accounts.putUser(account('u-boss', { orgAdmin: true }));
    await migrateGroups(store);
    expect(store.canvases.get('new').admins).toEqual(['u-ann']);
    expect(store.canvases.changes('new')).toEqual([]);
  });

  test('a fresh store is never migrated: a board made by a member keeps its access when an organisation admin appears (Ruling F-b)', async () => {
    const dir = await freshDir();
    const first = await openAt(dir);
    await first.accounts.putUser(account('u-ann'));
    await first.create('anns', 'Ann’s board', { admin: 'u-ann' });
    await first.canvases.create('new', 'New', '', person('u-ann'), { admin: 'u-ann' });
    await close(first);
    // The first organisation admin appears after the first boot, as bootstrap makes one.
    const second = await openAt(dir);
    await second.accounts.putUser(account('u-boss', { orgAdmin: true }));
    const board = { access: accessOf(second, 'anns'), log: second.changes('anns') };
    const orgLog = await second.accounts.listOrgLog();
    await close(second);

    const third = await openAt(dir);
    expect(accessOf(third, 'anns')).toEqual(access(['u-ann']));
    expect(third.changes('anns')).toEqual(board.log);
    expect(board.access).toEqual(access(['u-ann']));
    expect(third.canvases.get('default').admins).toEqual([]);
    expect(third.canvases.changes('default')).toEqual([]);
    expect(third.canvases.changes('new')).toEqual([]);
    expect(await third.accounts.listOrgLog()).toEqual(orgLog);
    expect((await third.accounts.getUser('u-ann'))?.kind).toBe('member');
  });

  /** Counts every write the migration can make and fails the one after the limit, as a crash would. */
  class CrashingBackend extends FileBackend {
    writes = 0;
    constructor(
      dir: string,
      private readonly limit: number,
    ) {
      super(dir);
      // A kind change is a write too: the accounts are wrapped so it counts.
      const inner = this.accounts;
      const setKind: AccountStorage['setKind'] = async (...args) => {
        this.count();
        return inner.setKind(...args);
      };
      const accounts = new Proxy(inner, {
        get: (target, key) => {
          if (key === 'setKind') return setKind;
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      Object.defineProperty(this, 'accounts', { value: accounts });
    }
    private count() {
      if (this.writes >= this.limit) throw new Error('simulated crash');
      this.writes++;
    }
    override async commit(...args: Parameters<FileBackend['commit']>) {
      this.count();
      return super.commit(...args);
    }
    override async commitMany(writes: readonly DocWrite[]) {
      this.count();
      return super.commitMany(writes);
    }
    override async commitCanvas(...args: Parameters<FileBackend['commitCanvas']>) {
      this.count();
      return super.commitCanvas(...args);
    }
  }

  async function storedLegacy(dir: string) {
    const backend = new FileBackend(dir);
    const boards = await backend.open();
    try {
      const canvas = (await backend.openCanvases()).find((c) => c.doc.id === CANVAS)!.doc;
      return { canvas: { groups: canvas.legacyGroups, access: canvas.legacyAccess }, boards };
    } finally {
      await backend.close();
    }
  }

  test('a crash after any write finishes on the next open as a clean run does, the legacy data kept until then', async () => {
    const clean = await legacyStore(SPEC);
    await close(clean.store);
    const counting = new CrashingBackend(clean.dir, Number.POSITIVE_INFINITY);
    const migrated = await openAt(clean.dir, counting);
    const n = counting.writes;
    const expected = await everything(migrated);
    expect(n).toBeGreaterThan(10);

    for (let k = 1; k < n; k++) {
      const { dir, store } = await legacyStore(SPEC);
      await close(store);
      const before = await storedLegacy(dir);
      await expect(BoardStore.open(new CrashingBackend(dir, k), opts())).rejects.toThrow('simulated crash');
      const kept = await storedLegacy(dir);
      expect(kept.canvas, `after ${k} writes`).toEqual(before.canvas);
      for (const { board, changes } of kept.boards) {
        const retired = changes.some((e) => e.command.type === 'board.retireLegacy');
        const was = before.boards.find((b) => b.board.id === board.id)!.board.legacyClusterId;
        expect(board.legacyClusterId, `board ${board.id} after ${k} writes`).toBe(retired ? undefined : was);
      }
      const resumed = await openAt(dir);
      expect(await everything(resumed), `resumed after ${k} writes`).toEqual(expected);
      await close(resumed);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The property (R22): 200 seeded trees, old rights by PR 5's roles, new rights by the planned access.

/** mulberry32: a small seeded generator, so every run checks the same trees. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Tree {
  users: User[];
  groups: UserGroup[];
  access: CanvasAccess[];
  boards: { id: Id; legacyClusterId?: Id; firstWriter: Id | null }[];
  canvasCreator: Id | null;
}

function tree(seed: number): Tree {
  const rnd = random(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const users = Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, i) =>
    account(`u-${i}`, {
      kind: rnd() < 0.2 ? 'viewer' : 'member',
      orgAdmin: rnd() < 0.15,
      disabled: rnd() < 0.1,
    }),
  );
  const ids = users.map((u) => u.id);
  const members = () =>
    ids.filter(() => rnd() < 0.3).map((userId) => ({ userId, role: (rnd() < 0.4 ? 'admin' : 'editor') as GroupRole }));
  const groups: UserGroup[] = [{ id: 'default', name: 'Default group', parentId: null, members: members() }];
  const depth = new Map<Id, number>([['default', 1]]);
  for (let i = 0; i < Math.floor(rnd() * 7); i++) {
    const parents = groups.filter((g) => g.id !== 'default' && depth.get(g.id)! < 4);
    const parent = parents.length > 0 && rnd() < 0.6 ? pick(parents) : null;
    const id = `g-${i}`;
    depth.set(id, parent ? depth.get(parent.id)! + 1 : 1);
    groups.push({ id, name: id, parentId: parent?.id ?? null, members: members() });
  }
  const access = ids.filter(() => rnd() < 0.3).map((userId) => ({ userId, grantedBy: null }));
  const creators = [null, null, 'u-ghost', ...ids];
  const boards = Array.from({ length: Math.floor(rnd() * 7) }, (_, i) => {
    const owner = pick(groups).id;
    return { id: `b-${i}`, ...(owner === 'default' ? {} : { legacyClusterId: owner }), firstWriter: pick(creators) };
  });
  return { users, groups, access, boards, canvasCreator: pick(creators) };
}

describe('the group migration: nobody gains or loses rights (R22)', () => {
  test('200 generated trees', () => {
    let checked = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const t = tree(seed);
      const users = new Map(t.users.map((u) => [u.id, u]));
      const old: OldCanvas = { groups: t.groups, access: t.access };
      const planned = new Map(t.boards.map((b) => [b.id, planBoardAccess(t.groups, b, users)]));
      const admins = planCanvasAdmins(t.canvasCreator, users);
      const listed = new Set([...admins, ...[...planned.values()].flatMap((a) => [...a.admins, ...a.editors])]);
      const viewers = new Set(viewerOnly([old], users, listed));
      const after = (u: User): User => (viewers.has(u.id) ? { ...u, kind: 'viewer' } : u);
      const superadmin = (u: User) => u.orgAdmin === true && u.kind !== 'viewer' && !u.disabled;
      const where = (u: User, b?: Id) => `seed ${seed}, ${u.id}${b ? ` on ${b}` : ''}`;

      for (const u of t.users) {
        const now = after(u);
        // A SUPERADMIN holds the rest through the override.
        const overriding = superadmin(u);
        for (const b of t.boards) {
          const access = planned.get(b.id)!;
          // A board stays restricted where PR 5 restricted it: owned by a group other than the default whose chain
          // holds an EDITOR.
          const restricted =
            b.legacyClusterId !== undefined &&
            oldChain(t.groups, b.legacyClusterId).some((g) => g.members.some((m) => m.role === 'editor'));
          expect(access.editing, where(u, b.id)).toBe(restricted ? 'named' : 'everyone');
          const before = oldEffectiveRole(u, old, b);
          const role = boardRole(now, { access }, overriding);
          const oldWrite = oldCan(before, 'editor');
          const newWrite = role === 'editor' || role === 'admin';
          if (oldWrite) expect(newWrite, where(u, b.id)).toBe(true);
          if (oldCan(before, 'admin')) expect(role === 'admin' || superadmin(u), where(u, b.id)).toBe(true);
          if (newWrite && !oldWrite) {
            // The spec opens boards (editing everyone); it never lets a viewer write.
            expect(access.editing, where(u, b.id)).toBe('everyone');
            expect(now.kind, where(u, b.id)).not.toBe('viewer');
          }
          checked++;
        }
        // Canvas rights follow R5: the creator and every SUPERADMIN, nobody else.
        const creator = t.canvasCreator === u.id && users.get(u.id)!.kind !== 'viewer';
        expect(admins.includes(u.id), where(u)).toBe(creator || superadmin(u));
        expect(canvasRole(now, { admins }, false) === 'admin', where(u)).toBe(
          !u.disabled && (creator || superadmin(u)),
        );
        // Viewer-kind after: a viewer before, or an account in no group, not an organisation admin and given no right
        // of its own: one that held canvas VIEWER at most (Ruling F-a).
        const inGroup = t.groups.some((g) => g.members.some((m) => m.userId === u.id));
        expect(now.kind === 'viewer', where(u)).toBe(
          u.kind === 'viewer' || (u.orgAdmin !== true && !inGroup && !listed.has(u.id)),
        );
        if (now.kind === 'viewer' && u.kind !== 'viewer') {
          expect([null, 'viewer'], where(u)).toContain(oldCanvasRole(u, old));
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test('the store ends with the planned access on generated trees', async () => {
    for (const seed of [3, 17, 42, 99, 150]) {
      const t = tree(seed);
      const users = new Map(t.users.map((u) => [u.id, u]));
      const known = (id: Id | null) => (id !== null && users.has(id) ? id : undefined);
      const { store } = await legacyStore({
        users: t.users,
        defaultMembers: t.groups[0]!.members.map((m) => [m.userId, m.role]),
        groups: t.groups.slice(1).map((g) => ({
          id: g.id,
          parentId: g.parentId,
          members: g.members.map((m) => [m.userId, m.role] as [Id, GroupRole]),
        })),
        access: t.access.map((a) => a.userId),
        boards: t.boards.map((b) => ({ id: b.id, cluster: b.legacyClusterId, firstWriter: known(b.firstWriter) })),
        canvasCreator: known(t.canvasCreator),
      });
      await migrateGroups(store);
      for (const b of t.boards) {
        const planned = planBoardAccess(t.groups, b, users);
        expect(accessOf(store, b.id), `seed ${seed} board ${b.id}`).toEqual(planned);
      }
      const doc: CanvasDoc = store.canvases.get(CANVAS);
      expect(doc.admins, `seed ${seed}`).toEqual(planCanvasAdmins(known(t.canvasCreator) ?? null, users));
      await close(store);
    }
  });
});
