// Argument helpers of the MCP tools: typed reads of the arguments an agent sent, and the errors they raise.

import { cardWithKey, KEY_REF } from '../../shared/cardKeys';
import type { CardTypeRegistry } from '../../shared/cardTypes/api';
import type { Actor, Board, Card, Id, JsonValue, OwnerRef, Priority, TypeData, ZonePatch } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import { iconExists } from '../icons';
import type { BoardStore } from '../store';

export class ToolError extends Error {}

/** A protocol-level failure (a JSON-RPC error), not a tool result with isError. */
export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

export type Args = Record<string, unknown>;
export type Json = unknown;

export function reqString(a: Args, key: string): string {
  const v = a[key];
  if (typeof v !== 'string' || v.trim() === '')
    throw new ToolError(`${key} is required and must be a non-empty string`);
  return v;
}
export function optString(a: Args, key: string): string | undefined {
  const v = a[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ToolError(`${key} must be a string`);
  return v;
}
/** The token's owner is who asked, on every request. */
export function actorOf(a: Args, principal: Principal): Actor {
  const agentId = reqString(a, 'agent_id');
  const initiative = a.initiative;
  if (initiative === 'self') return { kind: 'agent', agentId, initiative };
  if (initiative !== 'request') throw new ToolError('initiative is required: "request" or "self"');
  return { kind: 'agent', agentId, initiative, onBehalfOf: principal.user.id };
}
export function priorityOf(v: unknown): Priority {
  if (v === null || v === 1 || v === 2 || v === 3 || v === 4) return v;
  throw new ToolError('priority must be 1, 2, 3, 4 or null');
}

/** Resolves an id or an exact case-insensitive name; an unknown value throws a ToolError listing the known ids. */
export function resolve<T extends { id: Id }>(items: T[], value: string, nameOf: (t: T) => string, label: string): Id {
  const byId = items.find((i) => i.id === value);
  if (byId) return byId.id;
  const hits = items.filter((i) => nameOf(i).toLowerCase() === value.toLowerCase());
  if (hits.length === 1) return (hits[0] as T).id;
  if (hits.length > 1) {
    const list = hits.map((h) => `${h.id} ("${nameOf(h)}")`).join(', ');
    throw new ToolError(`${label} "${value}" is ambiguous; use one of the ids: ${list}`);
  }
  const known = items.map((i) => i.id).join(', ') || 'none';
  throw new ToolError(`unknown ${label} "${value}"; known ids: ${known}`);
}
export function ownerOf(b: Board, value: string): OwnerRef {
  const people = b.people.filter((p) => p.id === value || p.name.toLowerCase() === value.toLowerCase());
  const agents = b.agents.filter((p) => p.id === value || p.name.toLowerCase() === value.toLowerCase());
  const exact = [...people.filter((p) => p.id === value), ...agents.filter((p) => p.id === value)];
  const hits: OwnerRef[] =
    exact.length > 0
      ? [
          ...people.filter((p) => p.id === value).map((p) => ({ kind: 'person' as const, id: p.id })),
          ...agents.filter((p) => p.id === value).map((p) => ({ kind: 'agent' as const, id: p.id })),
        ]
      : [
          ...people.map((p) => ({ kind: 'person' as const, id: p.id })),
          ...agents.map((p) => ({ kind: 'agent' as const, id: p.id })),
        ];
  if (hits.length === 1) return hits[0] as OwnerRef;
  if (hits.length > 1) {
    throw new ToolError(`owner "${value}" is ambiguous: ${hits.map((h) => `${h.kind} ${h.id}`).join(', ')}`);
  }
  throw new ToolError(`unknown owner "${value}"; see list_people`);
}
export const laneId = (b: Board, v: string) => resolve(b.lanes, v, (l) => l.title, 'lane');
export const zoneId = (b: Board, v: string) => resolve(b.zones, v, (z) => z.name, 'column');
/** `column`, or the older `zone`. */
export const columnArg = (a: Args) => optString(a, 'column') ?? optString(a, 'zone');

/**
 * An `icon` argument must name a real icon. The board's validation checks only a pack icon's form (the browser has no
 * pack lists), so a guessed name is refused here, where the server holds them.
 */
export function demandRealIcon(a: Args): void {
  if (typeof a.icon === 'string' && !iconExists(a.icon)) {
    throw new ToolError(`unknown icon "${a.icon}"; find one with search_icons`);
  }
}

/** The look set_column asks for: fields given replace, null clears an optional one (checked by the board's validation). */
export function columnPatch(a: Args): ZonePatch {
  demandRealIcon(a);
  const patch: Record<string, unknown> = {};
  if (a.name !== undefined) patch.name = reqString(a, 'name');
  for (const key of ['description', 'icon', 'image', 'color', 'width'] as const) {
    if (a[key] !== undefined) patch[key] = a[key];
  }
  return patch as ZonePatch;
}
/** Value cards of one lane by id or title; a value card of another lane is refused with the lane named. */
export function valueCardIdsOf(b: Board, laneId: Id, values: unknown): Id[] {
  if (!Array.isArray(values) || values.some((v) => typeof v !== 'string')) {
    throw new ToolError('value_cards must be an array of value card ids or titles');
  }
  const lane = b.lanes.find((l) => l.id === laneId);
  const ids = (values as string[]).map((v) => {
    const own = lane?.valueCards ?? [];
    if (own.some((x) => x.id === v) || own.some((x) => x.title.toLowerCase() === v.toLowerCase())) {
      return resolve(own, v, (x) => x.title, 'value card');
    }
    const elsewhere = b.lanes.find((l) => l.valueCards.some((x) => x.id === v));
    if (elsewhere) {
      throw new ToolError(
        `value card "${v}" belongs to lane "${elsewhere.title}"; a card links only to value cards of its own lane ("${lane?.title}")`,
      );
    }
    return resolve(own, v, (x) => x.title, 'value card');
  });
  return [...new Set(ids)];
}
export const typeId = (b: Board, v: string) => resolve(b.types, v, (t) => t.name, 'type');
export const statusId = (b: Board, v: string) => resolve(b.statuses, v, (s) => s.name, 'status');
export const relationTypeId = (b: Board, v: string) => resolve(b.relationTypes, v, (t) => t.name, 'relation type');

/** Type data for a card of a code type: the given values merged over what it holds, field ids or names accepted. */
export function typeDataPatch(
  b: Board,
  registry: CardTypeRegistry | undefined,
  typeDefId: Id | null | undefined,
  input: unknown,
): Record<Id, TypeData> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ToolError('type_data must be an object of field values');
  }
  const codeType = b.types.find((t) => t.id === typeDefId)?.codeType;
  if (!codeType) throw new ToolError('type_data needs a card whose type is a code type (see codeTypes in get_board)');
  const type = registry?.get(codeType);
  if (!type) throw new ToolError(`card type ${codeType} is unavailable`);
  const data: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(input)) {
    data[resolve(type.manifest.fields, key, (f) => f.name, `${type.manifest.name} field`)] = value as JsonValue;
  }
  return { [codeType]: { v: type.manifest.version, data } };
}

export function fieldsOf(b: Board, v: unknown): Card['fields'] {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ToolError('fields must be an object');
  const out: Card['fields'] = {};
  for (const [key, value] of Object.entries(v)) {
    out[resolve(b.fields, key, (f) => f.name, 'field')] = value as string | number | null;
  }
  return out;
}
export function optNumber(a: Args, key: string): number | undefined {
  const v = a[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number') throw new ToolError(`${key} must be a number`);
  return v;
}
/** Both coordinates or none. */
export function optPoint(a: Args): { x: number; y: number } | undefined {
  const x = optNumber(a, 'x');
  const y = optNumber(a, 'y');
  if ((x === undefined) !== (y === undefined)) throw new ToolError('x and y must be given together');
  return x === undefined || y === undefined ? undefined : { x, y };
}

/**
 * A card id argument (#52): `ext:<key>` names the card holding that key on the board, anything else is an id. An unknown
 * key is refused, naming it; an unknown id is left for the tool to refuse as it always has.
 */
export function cardIdOn(
  store: Pick<BoardStore, 'peek'>,
  boardId: Id,
  value: string,
  /** For a board other than the tool's own: throws as a missing or unreadable board does, before any key is read. */
  demandRead?: (boardId: Id) => void,
): Id {
  if (!value.startsWith(KEY_REF)) return value;
  demandRead?.(boardId);
  const key = value.slice(KEY_REF.length);
  const board = store.peek(boardId)?.board;
  const card = board && cardWithKey(board, key);
  if (!card) throw new ToolError(`no card with key "${key}" on board "${boardId}"`);
  return card.id;
}

/** A `group` argument (#50), trimmed; `""` or null clears it, so null is returned for that. */
export function groupArg(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') throw new ToolError('group must be text, or "" or null to clear it');
  return v.trim() === '' ? null : v.trim();
}
