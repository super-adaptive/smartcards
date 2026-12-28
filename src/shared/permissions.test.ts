import { describe, expect, test } from 'vitest';
import type { BoardAccess } from './boardAccess';
import type { CanvasCommand } from './canvas';
import type { CanvasLink } from './links';
import { DEFAULT_POLICIES } from './org';
import {
  type Action,
  BOARD_COMMAND_ACTIONS,
  boardCommandAction,
  boardCommandNeeds,
  CANVAS_COMMAND_NEEDS,
  can,
  canvasCommandNeeds,
  deniedMessage,
  linkNeed,
  viewScopeNeed,
} from './permissions';
import { accountLevel, allows, boardRole, canvasRole, type RoleAccount } from './roles';
import type { Command } from './types';

const ACTIONS: readonly Action[] = [
  'read',
  'write',
  'manageBoard',
  'approveLink',
  'manageCanvas',
  'createBoard',
  'arrangeBoard',
  'createCanvas',
  'manageOrg',
  'serverOnly',
];

const account = (id: string, extra: Partial<RoleAccount> = {}): RoleAccount => ({ id, disabled: false, ...extra });
const access = (over: Partial<BoardAccess> = {}): { access: BoardAccess } => ({
  access: { admins: [], editors: [], editing: 'everyone', ...over },
});

/** Whether the account meets every need, on canvas `cv` with these boards, without an override. */
const meets = (
  who: RoleAccount,
  needs: { action: Action; on: 'board' | 'canvas' | { boardId: string } }[],
  boards: Record<string, { access: BoardAccess }>,
  cv: { admins: string[] } = { admins: [] },
) =>
  needs.every((n) => {
    const canvas = canvasRole(who, cv, false);
    const board = typeof n.on === 'object' ? boards[n.on.boardId] : undefined;
    if (typeof n.on === 'object' && board === undefined) return false;
    const roles = { canvas, board: board ? boardRole(who, board, false) : undefined, orgAdmin: who.orgAdmin === true };
    return allows({ ...roles, account: accountLevel(who) }, n.action, DEFAULT_POLICIES);
  });

describe('can (a board role on its own board)', () => {
  test('read is any role, write an editor and up, manageBoard and approveLink an admin', () => {
    const rows: [Action, (string | null)[]][] = [
      ['read', ['viewer', 'editor', 'admin']],
      ['write', ['editor', 'admin']],
      ['manageBoard', ['admin']],
      ['approveLink', ['admin']],
    ];
    for (const [action, yes] of rows) {
      for (const role of ['viewer', 'editor', 'admin', null] as const) {
        expect(can(role, action), `${action} ${role}`).toBe(yes.includes(role));
      }
    }
  });

  test('canvas, organisation and server actions are never met by a board role alone', () => {
    for (const action of ['manageCanvas', 'createBoard', 'createCanvas', 'manageOrg', 'serverOnly'] as const) {
      for (const role of ['viewer', 'editor', 'admin', null] as const) expect(can(role, action)).toBe(false);
    }
  });
});

describe('command needs', () => {
  test('every board and canvas command type has a need', () => {
    for (const [type, action] of Object.entries(BOARD_COMMAND_ACTIONS)) {
      expect(ACTIONS, type).toContain(action);
    }
    for (const [type, need] of Object.entries(CANVAS_COMMAND_NEEDS)) {
      expect(['canvas', 'boardId', 'viewScope', 'link'], type).toContain(need.on);
      // A view command's action comes from its scope (viewScopeNeed); every other line names one.
      if ('action' in need) expect(ACTIONS, type).toContain(need.action);
    }
    for (const type of ['view.add', 'view.update', 'view.remove']) {
      expect(CANVAS_COMMAND_NEEDS[type as CanvasCommand['type']], type).toEqual({ on: 'viewScope' });
    }
  });

  test('a viewer may not reverse a relation', () => {
    const cmd = { type: 'relation.reverse', relationId: 'r1' } as const;
    expect(boardCommandAction(cmd)).toBe('write');
    expect(can('viewer', boardCommandAction(cmd))).toBe(false);
    expect(can('editor', boardCommandAction(cmd))).toBe(true);
  });

  test.each(['nope', 'constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'unknown types fail closed (%s)',
    (type) => {
      expect(boardCommandAction({ type } as unknown as Command)).toBe('manageCanvas');
      expect(boardCommandNeeds({ type } as unknown as Command)).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
      expect(canvasCommandNeeds({ type } as unknown as CanvasCommand)).toEqual([
        { action: 'manageCanvas', on: 'canvas' },
      ]);
      expect(can('admin', boardCommandAction({ type } as unknown as Command))).toBe(false);
    },
  );

  test('cards, lanes, columns and check-ins are write', () => {
    const cmds: Command[] = [
      { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } },
      { type: 'card.delete', cardId: 'c1' },
      { type: 'zone.remove', zoneId: 'z1' },
      { type: 'checkIn.end' },
    ];
    for (const cmd of cmds) expect(boardCommandNeeds(cmd)).toEqual([{ action: 'write', on: 'board' }]);
  });

  test("a board's access is its board admin's (R15)", () => {
    const cmds: Command[] = [
      { type: 'board.addAdmin', userId: 'u' },
      { type: 'board.removeAdmin', userId: 'u' },
      { type: 'board.addEditor', userId: 'u' },
      { type: 'board.removeEditor', userId: 'u' },
      { type: 'board.setEditing', editing: 'named' },
    ];
    for (const cmd of cmds) expect(boardCommandNeeds(cmd), cmd.type).toEqual([{ action: 'manageBoard', on: 'board' }]);
  });

  test('config.update of layout alone is write; with any other key manageBoard', () => {
    const layout = { layout: { headerWidth: 200, contentWidth: 1600 } };
    expect(boardCommandAction({ type: 'config.update', patch: layout })).toBe('write');
    expect(boardCommandAction({ type: 'config.update', patch: { title: 'Renamed' } })).toBe('manageBoard');
    expect(boardCommandAction({ type: 'config.update', patch: { ...layout, views: [] } })).toBe('manageBoard');
    expect(boardCommandAction({ type: 'config.update', patch: null } as unknown as Command)).toBe('manageBoard');
  });

  test('a batch needs its strongest step', () => {
    const write: Command = { type: 'card.delete', cardId: 'c1' };
    const manage: Command = { type: 'config.update', patch: { title: 'Renamed' } };
    expect(boardCommandAction({ type: 'batch', commands: [write, write] })).toBe('write');
    expect(boardCommandAction({ type: 'batch', commands: [write, manage] })).toBe('manageBoard');
    expect(boardCommandAction({ type: 'batch', commands: [] })).toBe('write');
    expect(boardCommandAction({ type: 'batch' } as unknown as Command)).toBe('write');
    // A step no table knows, or one that may not be in a batch, fails closed.
    expect(boardCommandAction({ type: 'batch', commands: [write, { type: 'nope' }] } as unknown as Command)).toBe(
      'manageCanvas',
    );
    expect(boardCommandAction({ type: 'batch', commands: [{ type: 'board.setCluster' }] } as unknown as Command)).toBe(
      'manageCanvas',
    );
    expect(boardCommandAction({ type: 'batch', commands: [null] } as unknown as Command)).toBe('manageCanvas');
    expect(boardCommandNeeds({ type: 'batch', commands: [write, { type: 'nope' }] } as unknown as Command)).toEqual([
      { action: 'manageCanvas', on: 'canvas' },
    ]);
    expect(boardCommandNeeds({ type: 'batch', commands: [write, manage] })).toEqual([
      { action: 'manageBoard', on: 'board' },
    ]);
  });

  test("a type's viewer writes drop the board need to read, and only for its commands (call 7)", () => {
    const type = { viewerWrites: { commands: ['card.move', 'card.delete'], mayWrite: () => true } } as never;
    const del: Command = { type: 'card.delete', cardId: 'c1' };
    const move: Command = { type: 'card.move', cardId: 'c1', laneId: 'l', zoneId: null, x: 0, y: 0 };
    const status: Command = { type: 'card.toggleDone', cardId: 'c1' };
    expect(boardCommandNeeds(del, undefined, type)).toEqual([{ action: 'read', on: 'board' }]);
    expect(boardCommandNeeds({ type: 'batch', commands: [del, move] }, undefined, type)).toEqual([
      { action: 'read', on: 'board' },
    ]);
    // A step it doesn't name, an empty batch or a nested one keeps the normal need.
    expect(boardCommandNeeds(status, undefined, type)).toEqual([{ action: 'write', on: 'board' }]);
    expect(boardCommandNeeds({ type: 'batch', commands: [del, status] }, undefined, type)).toEqual([
      { action: 'write', on: 'board' },
    ]);
    expect(boardCommandNeeds({ type: 'batch', commands: [] }, undefined, type)).toEqual([
      { action: 'write', on: 'board' },
    ]);
    const nested: Command = { type: 'batch', commands: [{ type: 'batch', commands: [del] }] };
    expect(boardCommandNeeds(nested, undefined, type)).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
    // A type without the rule, or none, changes nothing.
    expect(boardCommandNeeds(del, undefined, {} as never)).toEqual([{ action: 'write', on: 'board' }]);
    expect(boardCommandNeeds(del)).toEqual([{ action: 'write', on: 'board' }]);
  });

  test('a removed owner, group or access command fails closed', () => {
    expect(boardCommandNeeds({ type: 'board.setCluster', clusterId: 'team' } as unknown as Command)).toEqual([
      { action: 'manageCanvas', on: 'canvas' },
    ]);
    for (const type of ['group.add', 'group.setMember', 'access.grant', 'access.revoke']) {
      expect(canvasCommandNeeds({ type, userId: 'u-1' } as unknown as CanvasCommand)).toEqual([
        { action: 'manageCanvas', on: 'canvas' },
      ]);
    }
  });

  test("placing a board is its board admin's or a canvas admin's (arrangeBoard)", () => {
    expect(canvasCommandNeeds({ type: 'canvas.placeBoard', boardId: 'b1', x: 0, y: 0, areaId: 'a1' })).toEqual([
      { action: 'arrangeBoard', on: { boardId: 'b1' } },
    ]);
    expect(canvasCommandNeeds({ type: 'canvas.unplaceBoard', boardId: 'b1' })).toEqual([
      { action: 'arrangeBoard', on: { boardId: 'b1' } },
    ]);
    const boards = { b1: access({ admins: ['bob'] }) };
    const place: CanvasCommand = { type: 'canvas.unplaceBoard', boardId: 'b1' };
    const who = (a: RoleAccount, cv?: { admins: string[] }) => meets(a, canvasCommandNeeds(place), boards, cv);
    expect(who(account('bob'))).toBe(true);
    expect(who(account('dana'), { admins: ['dana'] })).toBe(true);
    expect(who(account('frank'))).toBe(false);
  });

  test('canvas admins are manageCanvas on the canvas', () => {
    const cmds = [
      { type: 'canvas.addAdmin', userId: 'u' },
      { type: 'canvas.removeAdmin', userId: 'u' },
    ] as unknown as CanvasCommand[];
    for (const cmd of cmds)
      expect(canvasCommandNeeds(cmd), cmd.type).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
  });

  test('a named target that is not a string fails closed', () => {
    expect(canvasCommandNeeds({ type: 'canvas.placeBoard' } as unknown as CanvasCommand)).toEqual([
      { action: 'manageCanvas', on: 'canvas' },
    ]);
  });

  test('the structure of the canvas is manageCanvas', () => {
    const cmds: CanvasCommand[] = [
      { type: 'canvas.update', patch: { name: 'x' } },
      { type: 'area.remove', areaId: 'a1' },
      { type: 'canvas.delete' },
    ];
    for (const cmd of cmds) expect(canvasCommandNeeds(cmd)).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
  });

  test('R15: who meets each board need', () => {
    const boards = {
      open: access({ admins: ['bob'] }),
      named: access({ admins: ['bob'], editors: ['carol'], editing: 'named' }),
    };
    const people: [string, RoleAccount][] = [
      ['bob', account('bob')],
      ['carol', account('carol')],
      ['frank', account('frank')],
      ['dana (canvas admin)', account('dana')],
      ['org admin', account('root', { orgAdmin: true })],
      ['viewer', account('vic', { kind: 'viewer' })],
      ['viewer listed', account('carol', { kind: 'viewer' })],
      ['disabled', account('bob', { disabled: true })],
    ];
    const cv = { admins: ['dana'] };
    const who = (cmd: Command, boardId: string) =>
      people
        .filter(([, a]) =>
          meets(
            a,
            boardCommandNeeds(cmd).map((n) => (n.on === 'board' ? { ...n, on: { boardId } } : n)),
            boards,
            cv,
          ),
        )
        .map(([n]) => n);
    const card: Command = { type: 'card.delete', cardId: 'c1' };
    const settings: Command = { type: 'config.update', patch: { title: 'x' } };
    expect(who(card, 'open')).toEqual(['bob', 'carol', 'frank', 'dana (canvas admin)', 'org admin']);
    expect(who(card, 'named')).toEqual(['bob', 'carol']);
    // A canvas admin is not a board admin, and neither is an organisation admin without the override.
    expect(who(settings, 'open')).toEqual(['bob']);
    expect(who(settings, 'named')).toEqual(['bob']);
  });
});

describe('view needs', () => {
  const target = { kind: 'area', id: 'ar' } as const;
  const commands = (scope: unknown): CanvasCommand[] =>
    [
      { type: 'view.add', view: { name: 'V', target, scope } },
      { type: 'view.update', viewId: 'v1', scope, patch: { name: 'W' } },
      { type: 'view.remove', viewId: 'v1', scope },
    ] as unknown as CanvasCommand[];

  test('each scope needs its own role', () => {
    expect(viewScopeNeed({ kind: 'board', boardId: 'b1' })).toEqual({ action: 'manageBoard', on: { boardId: 'b1' } });
    // The retired cluster scope, like any unknown kind, fails closed.
    expect(viewScopeNeed({ kind: 'cluster' })).toEqual({ action: 'manageCanvas', on: 'canvas' });
    expect(viewScopeNeed({ kind: 'area', areaId: 'ar' })).toEqual({ action: 'manageCanvas', on: 'canvas' });
    expect(viewScopeNeed({ kind: 'canvas' })).toEqual({ action: 'manageCanvas', on: 'canvas' });
    for (const [scope, need] of [
      [
        { kind: 'board', boardId: 'b1' },
        { action: 'manageBoard', on: { boardId: 'b1' } },
      ],
      [{ kind: 'cluster' }, { action: 'manageCanvas', on: 'canvas' }],
      [
        { kind: 'area', areaId: 'ar' },
        { action: 'manageCanvas', on: 'canvas' },
      ],
      [{ kind: 'canvas' }, { action: 'manageCanvas', on: 'canvas' }],
    ] as const) {
      for (const cmd of commands(scope)) expect(canvasCommandNeeds(cmd), cmd.type).toEqual([need]);
    }
  });

  test('a malformed or unknown scope needs manageCanvas', () => {
    const scopes: unknown[] = [
      null,
      undefined,
      'board',
      { kind: 'nope' },
      { kind: 'board' },
      { kind: 'board', boardId: 7 },
      { kind: 'cluster' },
      { kind: 'constructor' },
      { kind: 'toString' },
    ];
    for (const scope of scopes) {
      expect(viewScopeNeed(scope), JSON.stringify(scope)).toEqual({ action: 'manageCanvas', on: 'canvas' });
      for (const cmd of commands(scope)) {
        expect(canvasCommandNeeds(cmd), `${cmd.type} ${JSON.stringify(scope)}`).toEqual([
          { action: 'manageCanvas', on: 'canvas' },
        ]);
      }
    }
    // view.add reads the scope inside its view, never a top-level one.
    const outside = { type: 'view.add', scope: { kind: 'board', boardId: 'b1' }, view: { name: 'V', target } };
    expect(canvasCommandNeeds(outside as unknown as CanvasCommand)).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
    expect(canvasCommandNeeds({ type: 'view.add' } as unknown as CanvasCommand)).toEqual([
      { action: 'manageCanvas', on: 'canvas' },
    ]);
  });

  test("a board scope whose board isn't on the canvas needs manageCanvas, so a canvas admin can remove its view", () => {
    const onCanvas = (boardId: string) => boardId === 'b1';
    expect(viewScopeNeed({ kind: 'board', boardId: 'b1' }, onCanvas)).toEqual({
      action: 'manageBoard',
      on: { boardId: 'b1' },
    });
    expect(viewScopeNeed({ kind: 'board', boardId: 'gone' }, onCanvas)).toEqual({
      action: 'manageCanvas',
      on: 'canvas',
    });
    for (const cmd of commands({ kind: 'board', boardId: 'gone' })) {
      expect(canvasCommandNeeds(cmd, onCanvas), cmd.type).toEqual([{ action: 'manageCanvas', on: 'canvas' }]);
    }
    // Other commands that name a board keep their need: the guard answers for a board elsewhere.
    expect(canvasCommandNeeds({ type: 'canvas.unplaceBoard', boardId: 'gone' }, onCanvas)).toEqual([
      { action: 'arrangeBoard', on: { boardId: 'gone' } },
    ]);
  });
});

describe('link needs', () => {
  const ends = { from: { boardId: 'a', cardId: 'a1' }, to: { boardId: 'b', cardId: 'b1' } };
  const stored = (over: Partial<CanvasLink> = {}): CanvasLink => ({
    id: 'l1',
    typeId: 'relates-to',
    ...ends,
    state: 'pending',
    askedFrom: 'from',
    approval: 'editor',
    createdBy: { by: { kind: 'person', personId: 'u' }, at: 'x' },
    decidedBy: null,
    ...over,
  });
  const add = (via: unknown): CanvasCommand =>
    ({ type: 'link.add', link: { typeId: 'relates-to', ...ends }, via }) as unknown as CanvasCommand;
  const decide = (linkId: unknown = 'l1'): CanvasCommand =>
    ({ type: 'link.decide', linkId, state: 'active' }) as unknown as CanvasCommand;
  const remove = (boardId: unknown, linkId: unknown = 'l1'): CanvasCommand =>
    ({ type: 'link.remove', linkId, boardId }) as unknown as CanvasCommand;
  const root = { action: 'manageCanvas', on: 'canvas' } as const;

  test('each link command has its need', () => {
    expect(canvasCommandNeeds(add('from'))).toEqual([{ action: 'write', on: { boardId: 'a' } }]);
    expect(canvasCommandNeeds(add('to'))).toEqual([{ action: 'write', on: { boardId: 'b' } }]);
    expect(canvasCommandNeeds(remove('b'))).toEqual([{ action: 'write', on: { boardId: 'b' } }]);
  });

  test("a decision's need is read from the stored link", () => {
    const of = (l: CanvasLink | undefined) => () => l;
    // The consenting end is the one the asker did not act for, whichever that is.
    for (const [askedFrom, consenting] of [
      ['from', 'b'],
      ['to', 'a'],
    ] as const) {
      expect(canvasCommandNeeds(decide(), undefined, of(stored({ askedFrom })))).toEqual([
        { action: 'write', on: { boardId: consenting } },
      ]);
      expect(canvasCommandNeeds(decide(), undefined, of(stored({ askedFrom, approval: 'admin' })))).toEqual([
        { action: 'approveLink', on: { boardId: consenting } },
      ]);
    }
    const read = [{ action: 'read', on: 'canvas' }];
    expect(canvasCommandNeeds(decide(), undefined, of(undefined))).toEqual(read);
    expect(canvasCommandNeeds(decide(), undefined, of(stored({ state: 'active', approval: null })))).toEqual(read);
  });

  test('the link is asked by id, and what the sender wrote about it is not read', () => {
    const asked: string[] = [];
    const sneaky = { ...decide('l9'), approval: null, askedFrom: 'to' } as unknown as CanvasCommand;
    canvasCommandNeeds(sneaky, undefined, (id) => {
      asked.push(id);
      return stored({ id, approval: 'admin' });
    });
    expect(asked).toEqual(['l9']);
  });

  test('malformed link commands need manageCanvas', () => {
    const bad: unknown[] = [
      add('up'),
      add(undefined),
      { type: 'link.add', link: null, via: 'from' },
      { type: 'link.add', via: 'from' },
      { type: 'link.add', link: { from: {}, to: ends.to }, via: 'from' },
      { type: 'link.add', link: { from: { boardId: 7 }, to: ends.to }, via: 'from' },
      { type: 'link.add', link: { from: [], to: ends.to }, via: 'from' },
      remove(7),
      remove(undefined),
      { type: 'link.remove', boardId: 'a' },
      remove('a', 3),
    ];
    for (const cmd of bad) expect(canvasCommandNeeds(cmd as CanvasCommand), JSON.stringify(cmd)).toEqual([root]);
    // A decision without the stored link to read, or about a malformed id, or of a link with a malformed end.
    expect(canvasCommandNeeds(decide())).toEqual([root]);
    expect(
      canvasCommandNeeds({ type: 'link.decide', state: 'active' } as CanvasCommand, undefined, () => stored()),
    ).toEqual([root]);
    expect(canvasCommandNeeds(decide(9), undefined, () => stored())).toEqual([root]);
    const broken = stored({ to: { boardId: 7 } as unknown as CanvasLink['to'] });
    expect(canvasCommandNeeds(decide(), undefined, () => broken)).toEqual([root]);
  });

  test('a board that left the canvas needs manageCanvas, so a canvas admin can still clean up', () => {
    const onCanvas = (id: string) => id !== 'b';
    expect(canvasCommandNeeds(add('to'), onCanvas)).toEqual([root]);
    expect(canvasCommandNeeds(add('from'), onCanvas)).toEqual([{ action: 'write', on: { boardId: 'a' } }]);
    expect(canvasCommandNeeds(remove('b'), onCanvas)).toEqual([root]);
    expect(canvasCommandNeeds(remove('a'), onCanvas)).toEqual([{ action: 'write', on: { boardId: 'a' } }]);
    expect(canvasCommandNeeds(decide(), onCanvas, () => stored())).toEqual([root]);
    expect(canvasCommandNeeds(decide(), onCanvas, () => stored({ askedFrom: 'to' }))).toEqual([
      { action: 'write', on: { boardId: 'a' } },
    ]);
  });

  test('link.reverse needs write on the board at via of the reversed link, read from the stored link', () => {
    const link = { from: { boardId: 'a', cardId: 'a1' }, to: { boardId: 'b', cardId: 'b1' } } as CanvasLink;
    const reverse = (via: unknown) => ({ type: 'link.reverse', linkId: 'l1', via });
    // Reversed, b is the source and a the target.
    expect(linkNeed(reverse('from'), () => link)).toEqual({ action: 'write', on: { boardId: 'b' } });
    expect(linkNeed(reverse('to'), () => link)).toEqual({ action: 'write', on: { boardId: 'a' } });
    expect(linkNeed(reverse('from'), () => undefined)).toEqual({ action: 'read', on: 'canvas' });
    expect(linkNeed(reverse('from'))).toEqual(root);
    expect(linkNeed(reverse('x'), () => link)).toEqual(root);
  });

  test('relation.retype needs write; link.retype needs write on the board at its own via end', () => {
    expect(boardCommandAction({ type: 'relation.retype', relationId: 'r1', typeId: 'needs' })).toBe('write');
    const link = { from: { boardId: 'a', cardId: 'a1' }, to: { boardId: 'b', cardId: 'b1' } } as CanvasLink;
    const retype = (via: unknown) => ({ type: 'link.retype', linkId: 'l1', typeId: 'needs', via });
    expect(linkNeed(retype('from'), () => link)).toEqual({ action: 'write', on: { boardId: 'a' } });
    expect(linkNeed(retype('to'), () => link)).toEqual({ action: 'write', on: { boardId: 'b' } });
    expect(linkNeed(retype('from'), () => undefined)).toEqual({ action: 'read', on: 'canvas' });
    expect(linkNeed(retype('from'))).toEqual(root);
    expect(linkNeed(retype('x'), () => link)).toEqual(root);
  });

  test('linkNeed answers anything that is not a link command with manageCanvas', () => {
    for (const cmd of [null, 'x', [], {}, { type: 'view.add' }]) expect(linkNeed(cmd)).toEqual(root);
  });

  test('every role against every link command (R18)', () => {
    // a is open, b is restricted to its named editors; Bob is b's board admin, Carol its named editor.
    const boards = {
      a: access({ admins: ['ann'] }),
      b: access({ admins: ['bob'], editors: ['carol'], editing: 'named' }),
    };
    const people: [string, RoleAccount][] = [
      ['viewer', account('vic', { kind: 'viewer' })],
      ['frank', account('frank')],
      ['carol', account('carol')],
      ['ann', account('ann')],
      ['bob', account('bob')],
      ['org admin', account('root', { orgAdmin: true })],
      ['disabled', account('carol', { disabled: true })],
    ];
    const who = (cmd: CanvasCommand, link?: CanvasLink) =>
      people
        .filter(([, a]) =>
          meets(
            a,
            canvasCommandNeeds(cmd, undefined, () => link),
            boards,
          ),
        )
        .map(([n]) => n);
    // Asking acts for the via end: anyone who may edit it.
    expect(who(add('from'))).toEqual(['frank', 'carol', 'ann', 'bob', 'org admin']);
    expect(who(add('to'))).toEqual(['carol', 'bob']);
    expect(who(remove('a'))).toEqual(['frank', 'carol', 'ann', 'bob', 'org admin']);
    expect(who(remove('b'))).toEqual(['carol', 'bob']);
    // Deciding is the consenting board's: who may edit it at the editor level, its board admin at the admin level.
    expect(who(decide(), stored())).toEqual(['carol', 'bob']);
    expect(who(decide(), stored({ approval: 'admin' }))).toEqual(['bob']);
    expect(who(decide(), stored({ askedFrom: 'to' }))).toEqual(['frank', 'carol', 'ann', 'bob', 'org admin']);
    expect(who(decide(), stored({ askedFrom: 'to', approval: 'admin' }))).toEqual(['ann']);
    // Nothing to decide needs only a reader; the apply refuses it.
    expect(who(decide(), stored({ state: 'active', approval: null }))).toEqual([
      'viewer',
      'frank',
      'carol',
      'ann',
      'bob',
      'org admin',
    ]);
  });

  test('an approval level that is neither editor nor admin needs manageCanvas', () => {
    for (const approval of ['owner', 'Admin', '', 0, undefined]) {
      const odd = stored({ approval: approval as CanvasLink['approval'] });
      expect(
        canvasCommandNeeds(decide(), undefined, () => odd),
        String(approval),
      ).toEqual([root]);
    }
  });
});

describe('deniedMessage', () => {
  test('names the role needed (Global Constraints)', () => {
    expect(deniedMessage({ action: 'write', on: 'board' }, { boardId: 'b1' })).toBe(
      'you can read board "b1" but not change it: it is restricted to named editors',
    );
    expect(deniedMessage({ action: 'write', on: { boardId: 'b2' } }, {})).toBe(
      'you can read board "b2" but not change it: it is restricted to named editors',
    );
    expect(deniedMessage({ action: 'manageBoard', on: { boardId: 'network-fleet' } }, {})).toBe(
      'that needs a board admin of "network-fleet"',
    );
    expect(deniedMessage({ action: 'approveLink', on: { boardId: 'b2' } }, {})).toBe(
      'that needs a board admin of "b2"',
    );
    expect(deniedMessage({ action: 'manageCanvas', on: 'canvas' }, { canvasId: 'obeya' })).toBe(
      'that needs a canvas admin of "obeya"',
    );
    expect(deniedMessage({ action: 'createBoard', on: 'canvas' }, { canvasId: 'obeya' })).toBe(
      'that needs a canvas admin of "obeya"',
    );
    expect(deniedMessage({ action: 'createCanvas', on: 'canvas' }, {})).toBe('that needs an organisation admin');
    expect(deniedMessage({ action: 'manageOrg', on: 'canvas' }, {})).toBe('that needs an organisation admin');
    // A member account is told the role it needs, as above.
    expect(deniedMessage({ action: 'write', on: { boardId: 'b2' } }, {}, 'member')).toBe(
      'you can read board "b2" but not change it: it is restricted to named editors',
    );
  });

  test('a viewer-kind account is told viewer accounts change nothing (Ruling T4-b)', () => {
    const viewer = (need: Parameters<typeof deniedMessage>[0], ids: Parameters<typeof deniedMessage>[1] = {}) =>
      deniedMessage(need, ids, 'viewer');
    expect(viewer({ action: 'write', on: 'board' }, { boardId: 'b1' })).toBe(
      'you can read board "b1" but not change it: viewer accounts change nothing',
    );
    expect(viewer({ action: 'write', on: { boardId: 'b2' } })).toBe(
      'you can read board "b2" but not change it: viewer accounts change nothing',
    );
    for (const action of ['manageBoard', 'approveLink', 'arrangeBoard'] as const) {
      expect(viewer({ action, on: { boardId: 'nf' } }), action).toBe(
        'you can\'t manage board "nf": viewer accounts change nothing',
      );
    }
    expect(viewer({ action: 'createBoard', on: 'canvas' }, { canvasId: 'obeya' })).toBe(
      "you can't create boards: viewer accounts change nothing",
    );
    expect(viewer({ action: 'manageCanvas', on: 'canvas' }, { canvasId: 'obeya' })).toBe(
      'you can\'t manage canvas "obeya": viewer accounts change nothing',
    );
    expect(viewer({ action: 'createCanvas', on: 'canvas' })).toBe(
      "you can't create canvases: viewer accounts change nothing",
    );
    expect(viewer({ action: 'manageOrg', on: 'canvas' })).toBe(
      "you can't manage the organisation: viewer accounts change nothing",
    );
  });
});

describe('clone command needs', () => {
  const move: Command = { type: 'clone.move', cloneId: 'k1', laneId: 'l', zoneId: null, x: 0, y: 0 };
  const noted: Command = {
    type: 'clone.noted',
    owner: { boardId: 'b', seq: 1, command: 'card.update' },
    cloneIds: ['k1'],
  };
  const hostCommands: Command[] = [
    move,
    { type: 'clone.remove', cloneId: 'k1' },
    { type: 'clone.restore', clone: { id: 'k1', of: { boardId: 'b', cardId: 'c' } } as never },
    { type: 'clone.add', clone: {} as never },
  ];

  test('clone commands need write on the host', () => {
    for (const cmd of hostCommands)
      expect(boardCommandNeeds(cmd), cmd.type).toEqual([{ action: 'write', on: 'board' }]);
    const batch: Command = {
      type: 'batch',
      commands: [{ type: 'card.move', cardId: 'c', laneId: 'l', zoneId: null, x: 0, y: 0 }, move],
    };
    expect(boardCommandNeeds(batch)).toEqual([{ action: 'write', on: 'board' }]);
  });

  test('clone.noted fails closed, alone and as a batch step, for every principal', () => {
    for (const cmd of [noted, { type: 'batch', commands: [move, noted] } as Command]) {
      const [need] = boardCommandNeeds(cmd);
      expect(need?.action).toBe('serverOnly');
      for (const role of ['admin', 'editor', 'viewer', null] as const) {
        expect(can(role, need?.action as Action)).toBe(false);
      }
    }
  });
});

describe('release, unrelease and addColumn need write on the main board too (PR10-RF5, F1)', () => {
  const kinds: Command[] = [
    { type: 'storyMap.release' },
    { type: 'storyMap.unrelease', releaseSeq: 3 },
    {
      type: 'storyMap.addColumn',
      column: { name: 'A' },
      laneId: 'l1',
    },
  ];
  test('they add write on the main board', () => {
    // Mutation check: leaving `storyMap.addColumn` out of the list fails this.
    for (const cmd of kinds) {
      expect(boardCommandNeeds(cmd, 'main'), cmd.type).toEqual([
        { action: 'write', on: 'board' },
        { action: 'write', on: { boardId: 'main' } },
      ]);
      expect(boardCommandNeeds(cmd), cmd.type).toEqual([{ action: 'write', on: 'board' }]);
    }
  });

  test('the other story map commands need only the story map', () => {
    for (const cmd of [
      { type: 'storyMap.removeColumn', zoneId: 'a' },
      { type: 'storyMap.place', itemId: 'c', zoneId: 'a', slot: 0 },
      { type: 'storyMap.add', card: { title: 'x' }, zoneId: 'a', slot: 0 },
      { type: 'storyMap.setSlice', slice: 1 },
    ] as Command[]) {
      expect(boardCommandNeeds(cmd, 'main'), cmd.type).toEqual([{ action: 'write', on: 'board' }]);
    }
  });
});

describe('card.arrive and card.depart need', () => {
  const arrive: Command = { type: 'card.arrive', from: { boardId: 'm', seq: 1 }, cards: [], heights: [] };
  const depart: Command = { type: 'card.depart', to: { boardId: 'm', seq: 1 }, cardIds: [], heights: [] };

  test('serverOnly: fail closed, alone and as a batch step, for every principal', () => {
    for (const cmd of [arrive, depart, { type: 'batch', commands: [arrive] } as Command]) {
      const [need] = boardCommandNeeds(cmd);
      expect(need?.action).toBe('serverOnly');
      for (const role of ['admin', 'editor', 'viewer', null] as const) {
        expect(can(role, need?.action as Action)).toBe(false);
      }
    }
  });
});

describe('card.moveToBoard and card.moveBack need', () => {
  const to: Command = { type: 'card.moveToBoard', to: 'b2', places: [] };
  const back: Command = { type: 'card.moveBack', moveSeq: 3 };

  test('write on both boards', () => {
    expect(boardCommandNeeds(to)).toEqual([
      { action: 'write', on: 'board' },
      { action: 'write', on: { boardId: 'b2' } },
    ]);
    expect(boardCommandNeeds(back, 'b2')).toEqual([
      { action: 'write', on: 'board' },
      { action: 'write', on: { boardId: 'b2' } },
    ]);
  });

  test('moveBack without a known target fails closed', () => {
    expect(boardCommandNeeds(back).some((n) => n.action === 'manageCanvas')).toBe(true);
  });
});
