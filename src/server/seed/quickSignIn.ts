/**
 * The quick sign-in buttons of `bun run dev`: one per Meridian Freight account, labelled with what it may do, so a tester
 * picks a role in one click. Each button posts the account's seed password to the ordinary `/auth/password`, so it
 * signs in only while the account still has that password and goes through the same checks and limits.
 */

import { BOARDS, CANVAS, CANVAS_ADMINS, type PersonKey, SANDBOX, SEED_PASSWORD, STORY_MAP, USERS } from './meridian';

export interface QuickSignIn {
  name: string;
  email: string;
  password: string;
  /** What the account may do, e.g. `Board admin: Data Platform · Canvas admin: Obeya 2027`. */
  role: string;
}

function roleOf(key: PersonKey, kind: 'member' | 'viewer', orgAdmin: boolean): string {
  if (orgAdmin) return 'Organisation admin';
  if (kind === 'viewer') return 'Viewer (read only)';
  const canvasNames = new Map([
    [CANVAS.id, CANVAS.name],
    [SANDBOX.id, SANDBOX.name],
  ]);
  const parts: string[] = [];
  const canvases = CANVAS_ADMINS.filter(([, keys]) => keys.includes(key)).map(([id]) => canvasNames.get(id) ?? id);
  if (canvases.length > 0) parts.push(`Canvas admin: ${canvases.join(', ')}`);
  const admin = [...BOARDS, STORY_MAP].filter((b) => b.admin === key).map((b) => b.title);
  if (admin.length > 0) parts.push(`Board admin: ${admin.join(', ')}`);
  const editor = BOARDS.filter((b) => b.editors?.includes(key)).map((b) => b.title);
  if (editor.length > 0) parts.push(`Named editor: ${editor.join(', ')}`);
  return parts.length > 0 ? parts.join(' · ') : 'Member';
}

export function quickSignIns(): QuickSignIn[] {
  return USERS.map((u) => ({
    name: u.name,
    email: u.email,
    password: SEED_PASSWORD,
    role: roleOf(u.key, u.kind, u.orgAdmin === true),
  }));
}
