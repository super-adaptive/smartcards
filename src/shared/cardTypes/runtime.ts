import { CommandError } from '../commands';
import type { Board, Card, Command, Id, JsonValue, TypeData } from '../types';
import type { CardTypeManifest, CardTypeRegistry, RegisteredCardType, TypeContext, TypeEvent } from './api';

export type { CardTypeRegistry } from './api';

/** The code type a card currently uses, if its board type has one. */
export function codeTypeOf(board: Board, card: Pick<Card, 'typeId'>): Id | null {
  return board.types.find((t) => t.id === card.typeId)?.codeType ?? null;
}

const isInteger = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function rangeText(min?: number, max?: number): string {
  if (min !== undefined && max !== undefined) return ` from ${min} to ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  if (max !== undefined) return ` of at most ${max}`;
  return '';
}

/** The built-in checks from `type.json`: kind, range, choice membership and unknown keys. Empty or null is unset. */
export function checkTypeFields(manifest: CardTypeManifest, data: Record<string, JsonValue>): string[] {
  const errors: string[] = [];
  const known = new Map(manifest.fields.map((f) => [f.id, f]));
  for (const [key, value] of Object.entries(data)) {
    const f = known.get(key);
    if (!f) {
      if (value !== undefined) errors.push(`${manifest.name}: unknown field "${key}"`);
      continue;
    }
    if (value === null || value === undefined) continue;
    const range = rangeText(f.min, f.max);
    const out = (v: number) => (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max);
    if (f.kind === 'integer') {
      if (!isInteger(value) || out(value)) errors.push(`${f.name} must be a whole number${range}`);
    } else if (f.kind === 'number') {
      if (!isNumber(value) || out(value)) errors.push(`${f.name} must be a number${range}`);
    } else if (f.kind === 'text') {
      if (typeof value !== 'string') errors.push(`${f.name} must be text`);
    } else if (typeof value !== 'string' || !(f.options ?? []).includes(value)) {
      errors.push(`${f.name} must be one of ${(f.options ?? []).join(', ')}`);
    }
  }
  return errors;
}

const frozenClone = <T>(v: T): T => structuredClone(v);

function ctxFor(board: Board, card: Card, data: Record<string, JsonValue>): TypeContext {
  return { board: frozenClone(board), card: frozenClone(card), data: frozenClone(data) };
}

/** Runs a type's own code; a throw becomes a refusal naming the type. */
function guarded<T>(codeType: Id, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CommandError) throw e;
    throw new CommandError('invalid', `card type ${codeType} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The built-in checks on what this write sets, then the type's own on the data the card ends up with. */
function checkData(
  type: RegisteredCardType,
  board: Board,
  card: Card,
  written: Record<string, JsonValue>,
  whole: Record<string, JsonValue>,
) {
  const errors = checkTypeFields(type.manifest, written);
  if (!errors.length && type.behavior.validate) {
    errors.push(...guarded(type.manifest.id, () => type.behavior.validate!(ctxFor(board, card, whole))));
  }
  if (errors.length) throw new CommandError('invalid', errors.join('; '));
}

const flatten = (cmd: Command): Command[] => (cmd.type === 'batch' ? cmd.commands : [cmd]);

/**
 * Validates the type data this write sets (a `typeData` patch or a created card's), against the registry. Data a
 * card already stores is never looked at, so older shapes never block an unrelated change.
 */
export function validateTypeWrites(after: Board, resolved: Command, registry: CardTypeRegistry): void {
  for (const cmd of flatten(resolved)) {
    const entries: [Id, Record<Id, TypeData | null>][] = [];
    if (cmd.type === 'card.update' && cmd.patch.typeData) entries.push([cmd.cardId, cmd.patch.typeData]);
    if (cmd.type === 'card.create' && cmd.card.typeData) entries.push([cmd.card.id ?? '', cmd.card.typeData]);
    // A story map's add creates a card like card.create does (its resolved form always carries the id).
    if (cmd.type === 'storyMap.add' && cmd.card.typeData) entries.push([cmd.card.id ?? '', cmd.card.typeData]);
    // A release's arrivals carry whole cards, their (mapped) type data included, onto the main board.
    if (cmd.type === 'card.arrive') {
      for (const card of cmd.cards) if (card.typeData) entries.push([card.id, card.typeData]);
    }
    for (const [cardId, typeData] of entries) {
      const card = after.cards.find((c) => c.id === cardId);
      for (const [codeType, td] of Object.entries(typeData)) {
        if (td === null || !card) continue;
        const type = registry.get(codeType);
        if (!type || !after.types.some((t) => t.codeType === codeType)) {
          throw new CommandError('invalid', `card type ${codeType} is unavailable`);
        }
        checkData(type, after, card, td.data, card.typeData?.[codeType]?.data ?? td.data);
      }
    }
  }
}

function eventsOf(before: Card, after: Card): TypeEvent[] {
  const events: TypeEvent[] = [];
  if (before.statusId !== after.statusId) events.push({ kind: 'status', from: before.statusId, to: after.statusId });
  if (before.laneId !== after.laneId) events.push({ kind: 'lane', from: before.laneId, to: after.laneId });
  if (before.zoneId !== after.zoneId) events.push({ kind: 'zone', from: before.zoneId, to: after.zoneId });
  return events;
}

/**
 * Lets the types of the touched cards react to what this write did. Returns the patch commands (own card only) to
 * fold into the same change; throws a `CommandError` on a refusal. Cards whose type is unavailable are skipped.
 * Column edits carry cards along, which is not a move of the card, so they never react.
 */
export function runReactions(
  before: Board,
  after: Board,
  resolved: Command,
  cardIds: Id[],
  registry: CardTypeRegistry,
): Command[] {
  const kinds = flatten(resolved).map((c) => c.type);
  if (kinds.some((k) => k.startsWith('zone.') || k.startsWith('config.'))) return [];
  const patches: Command[] = [];
  for (const id of new Set(cardIds)) {
    const was = before.cards.find((c) => c.id === id);
    const card = after.cards.find((c) => c.id === id);
    if (!was || !card) continue;
    const codeType = codeTypeOf(after, card);
    const type = codeType ? registry.get(codeType) : undefined;
    if (!codeType || !type?.behavior.react) continue;
    const data = { ...(card.typeData?.[codeType]?.data ?? {}) };
    const merged: Record<string, JsonValue> = {};
    let statusId: Id | undefined;
    let fields: Card['fields'] | undefined;
    for (const event of eventsOf(was, card)) {
      const result = guarded(codeType, () => type.behavior.react!(event, ctxFor(after, card, { ...data, ...merged })));
      if (!result) continue;
      if ('refuse' in result) throw new CommandError('invalid', result.refuse);
      Object.assign(merged, result.patch.data);
      if (result.patch.statusId !== undefined) statusId = result.patch.statusId;
      if (result.patch.fields) fields = { ...fields, ...result.patch.fields };
    }
    if (Object.keys(merged).length) {
      checkData(type, after, card, merged, { ...data, ...merged });
      // Only what the reaction set: the patch merges into the data, so it never overwrites a concurrent edit.
      patches.push({
        type: 'card.update',
        cardId: id,
        patch: { typeData: { [codeType]: { v: type.manifest.version, data: merged } } },
      });
    }
    if (fields) patches.push({ type: 'card.update', cardId: id, patch: { fields } });
    if (statusId !== undefined && statusId !== card.statusId) {
      patches.push({ type: 'card.setStatus', cardId: id, statusId });
    }
  }
  return patches;
}
