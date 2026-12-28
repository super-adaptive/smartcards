import { describe, expect, test } from 'vitest';
import { DEFAULT_POLICIES, type Policies } from './org';
import { allows, type BoardRole, boardRole, type CanvasRole, canvasRole, type RoleAccount } from './roles';
import type { Board } from './types';

const account = (over: Partial<RoleAccount> = {}): RoleAccount => ({ id: 'u-ann', disabled: false, ...over });
const access = (admins: string[], editors: string[], editing: 'everyone' | 'named'): Pick<Board, 'access'> => ({
  access: { admins, editors, editing },
});
const openBoard = access(['u-zed'], [], 'everyone');
const namedBoard = access(['u-zed'], ['u-eve'], 'named');

describe('boardRole', () => {
  test.each<[string, RoleAccount, Pick<Board, 'access'>, boolean, BoardRole | null]>([
    ['a disabled account has no role', account({ disabled: true }), openBoard, false, null],
    ['a disabled admin has no role', account({ disabled: true, id: 'u-zed' }), openBoard, false, null],
    ['a viewer kind in admins is a viewer', account({ kind: 'viewer', id: 'u-zed' }), openBoard, false, 'viewer'],
    ['an org admin without the override is a member', account({ orgAdmin: true }), openBoard, false, 'editor'],
    ['an org admin on a named board is a plain viewer', account({ orgAdmin: true }), namedBoard, false, 'viewer'],
    ['an org admin with the override is admin', account({ orgAdmin: true }), namedBoard, true, 'admin'],
    ['the override does nothing for a non-org-admin', account(), namedBoard, true, 'viewer'],
    ['a listed admin', account({ id: 'u-zed' }), namedBoard, false, 'admin'],
    ['a listed editor on a named board', account({ id: 'u-eve' }), namedBoard, false, 'editor'],
    ['a member not listed on a named board is a viewer', account(), namedBoard, false, 'viewer'],
    ['a member on an open board is an editor', account(), openBoard, false, 'editor'],
    ['a board without access is open', account(), {}, false, 'editor'],
  ])('%s', (_name, who, board, overriding, expected) => {
    expect(boardRole(who, board, overriding)).toBe(expected);
  });
});

describe('canvasRole', () => {
  test.each<[string, RoleAccount, Array<string>, boolean, CanvasRole | null]>([
    ['a disabled account has no role', account({ disabled: true, id: 'u-zed' }), ['u-zed'], false, null],
    ['a viewer kind is a viewer', account({ kind: 'viewer', id: 'u-zed' }), ['u-zed'], false, 'viewer'],
    ['a listed admin', account({ id: 'u-zed' }), ['u-zed'], false, 'admin'],
    ['anyone else is a member', account(), ['u-zed'], false, 'member'],
    ['an org admin without the override is a member', account({ orgAdmin: true }), ['u-zed'], false, 'member'],
    ['an org admin with the override is admin', account({ orgAdmin: true }), ['u-zed'], true, 'admin'],
  ])('%s', (_name, who, admins, overriding, expected) => {
    expect(canvasRole(who, { admins }, overriding)).toBe(expected);
  });

  test('a canvas admin is not a board admin of its boards', () => {
    const who = account({ id: 'u-zed' });
    expect(canvasRole(who, { admins: ['u-zed'] }, false)).toBe('admin');
    expect(boardRole(who, access(['u-other'], [], 'named'), false)).toBe('viewer');
  });
});

describe('allows', () => {
  const members: Policies = { ...DEFAULT_POLICIES, createBoard: 'members' };
  const adminsOnly: Policies = { ...DEFAULT_POLICIES, createBoard: 'canvasAdmins' };
  type Roles = Parameters<typeof allows>[0];
  const r = (
    board: BoardRole | null,
    canvas: CanvasRole | null,
    orgAdmin = false,
    account: Roles['account'] = 'member',
  ): Roles => ({ board, canvas, orgAdmin, account });
  const membersCanvas: Policies = { ...DEFAULT_POLICIES, createCanvas: 'members' };

  test.each<[string, Roles, Parameters<typeof allows>[1], Policies, boolean]>([
    ['createBoard for a member under canvasAdmins', r(null, 'member'), 'createBoard', adminsOnly, false],
    ['createBoard for a canvas admin under canvasAdmins', r(null, 'admin'), 'createBoard', adminsOnly, true],
    ['createBoard for a member under members', r(null, 'member'), 'createBoard', members, true],
    ['createBoard for a canvas viewer', r(null, 'viewer'), 'createBoard', members, false],
    ['arrangeBoard for a board admin and a canvas member', r('admin', 'member'), 'arrangeBoard', members, true],
    ['arrangeBoard for a board editor and a canvas admin', r('editor', 'admin'), 'arrangeBoard', members, true],
    ['arrangeBoard for an editor and a member', r('editor', 'member'), 'arrangeBoard', members, false],
    ['read for a viewer', r('viewer', 'viewer'), 'read', members, true],
    ['read without a role', r(null, null), 'read', members, false],
    ['write for a viewer', r('viewer', 'member'), 'write', members, false],
    ['write for an editor', r('editor', 'member'), 'write', members, true],
    ['manageBoard for an editor', r('editor', 'admin'), 'manageBoard', members, false],
    ['manageBoard for an admin', r('admin', 'member'), 'manageBoard', members, true],
    ['approveLink for an admin', r('admin', 'member'), 'approveLink', members, true],
    ['approveLink for an editor', r('editor', 'member'), 'approveLink', members, false],
    ['manageCanvas for a member', r('admin', 'member'), 'manageCanvas', members, false],
    ['manageCanvas for a canvas admin', r(null, 'admin'), 'manageCanvas', members, true],
    ['createCanvas for an org admin', r(null, null, true), 'createCanvas', DEFAULT_POLICIES, true],
    ['createCanvas for a member under orgAdmins', r(null, null), 'createCanvas', DEFAULT_POLICIES, false],
    [
      'createCanvas for a member under members',
      r(null, null),
      'createCanvas',
      { ...DEFAULT_POLICIES, createCanvas: 'members' },
      true,
    ],
    [
      'createCanvas for a viewer kind under members',
      r(null, null, false, 'viewer'),
      'createCanvas',
      membersCanvas,
      false,
    ],
    [
      'createCanvas for a disabled account under members',
      r(null, null, false, null),
      'createCanvas',
      membersCanvas,
      false,
    ],
    [
      'createCanvas for a viewer-kind org admin',
      r(null, null, true, 'viewer'),
      'createCanvas',
      DEFAULT_POLICIES,
      false,
    ],
    ['manageOrg for a disabled org admin', r(null, null, true, null), 'manageOrg', members, false],
    ['manageOrg for a viewer-kind org admin', r(null, null, true, 'viewer'), 'manageOrg', members, false],
    ['manageOrg for an org admin', r(null, null, true), 'manageOrg', members, true],
    ['manageOrg for a canvas admin', r('admin', 'admin'), 'manageOrg', members, false],
    ['serverOnly for everyone', r('admin', 'admin', true), 'serverOnly', members, false],
  ])('%s', (_name, roles, action, policies, expected) => {
    expect(allows(roles, action, policies)).toBe(expected);
  });
});
