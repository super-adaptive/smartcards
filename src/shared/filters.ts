import { MAX_GROUP_LENGTH } from './cardGroups';
import { MAX_ID_LENGTH } from './live';
import type { Actor, Board, Card, FilterState, Id, Relation } from './types';

/** Entries of `ownerIds` / `zoneIds` that stand for cards without an owner / zone. */
export const NO_OWNER = '__nobody__';
export const NO_ZONE = '__no-zone__';

export type Visibility = 'visible' | 'dimmed' | 'hidden';

/** The most ids each list of a stored `FilterState` holds (views design call 14). */
export const MAX_FILTER_IDS = 500;

const asList = (v: unknown): string[] | null => (Array.isArray(v) ? v : null);

/** A filter from untrusted JSON (localStorage, a saved view): missing or malformed parts fall back to the defaults. */
export function normalizeFilter(raw: unknown): FilterState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    hiddenStatusIds: asList(r.hiddenStatusIds) ?? [],
    hiddenTypeIds: asList(r.hiddenTypeIds) ?? [],
    priorities: asList(r.priorities) as FilterState['priorities'],
    ownerIds: asList(r.ownerIds),
    laneIds: asList(r.laneIds),
    zoneIds: asList(r.zoneIds),
    provenance: asList(r.provenance) as FilterState['provenance'],
    changedOnly: r.changedOnly === true,
    hiddenRelationTypeIds: asList(r.hiddenRelationTypeIds) ?? [],
    mode: r.mode === 'dim' ? 'dim' : 'hide',
    // Written only when on: filters and views stored before it keep their exact shape.
    ...(r.blockedOnly === true ? { blockedOnly: true } : {}),
    // The same for groups (#50): absent unless set, so a filter saved before keeps its shape.
    ...(Array.isArray(r.groups) ? { groups: asList(r.groups) } : {}),
  };
}

const PRIORITIES: readonly unknown[] = [1, 2, 3, 4, null];
const PROVENANCE: readonly unknown[] = ['person', 'request', 'self'];
/** Every id a stored filter holds is at most this long (`MAX_ID_LENGTH`): a view's filter can't grow without bound. */
export const MAX_FILTER_VALUE_LENGTH = MAX_ID_LENGTH;
export const isFilterValue = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_FILTER_VALUE_LENGTH;
const isString = isFilterValue;

/**
 * Problems with a stored `FilterState` (in a view): every field present with its type, at most `MAX_FILTER_IDS` ids in
 * each list. Ids that name nothing are fine: they hide nothing.
 */
export function filterStateErrors(f: unknown): string[] {
  if (typeof f !== 'object' || f === null || Array.isArray(f)) return ['filter state must be an object'];
  const r = f as Record<string, unknown>;
  const errors: string[] = [];
  const list = (key: keyof FilterState, nullable: boolean, ok: (v: unknown) => boolean) => {
    const v = r[key];
    if (v === null && nullable) return;
    if (!Array.isArray(v) || !v.every(ok)) {
      errors.push(
        `filter ${key} must be a list${nullable ? ' or null' : ''} of valid values (ids of at most ${MAX_FILTER_VALUE_LENGTH} characters)`,
      );
    } else if (v.length > MAX_FILTER_IDS) {
      errors.push(`filter ${key} holds at most ${MAX_FILTER_IDS} values`);
    }
  };
  list('hiddenStatusIds', false, isString);
  list('hiddenTypeIds', false, isString);
  list('priorities', true, (v) => PRIORITIES.includes(v));
  list('ownerIds', true, isString);
  list('laneIds', true, isString);
  list('zoneIds', true, isString);
  list('provenance', true, (v) => PROVENANCE.includes(v));
  list('hiddenRelationTypeIds', false, isString);
  if (typeof r.changedOnly !== 'boolean') errors.push('filter changedOnly must be true or false');
  if (r.mode !== 'hide' && r.mode !== 'dim') errors.push('filter mode must be "hide" or "dim"');
  if (r.blockedOnly !== undefined && typeof r.blockedOnly !== 'boolean')
    errors.push('filter blockedOnly must be true or false');
  if (r.groups !== undefined) list('groups', true, (v) => typeof v === 'string' && v.length <= MAX_GROUP_LENGTH);
  return errors;
}

export function provenanceKind(actor: Actor): 'person' | 'request' | 'self' {
  if (actor.kind === 'person') return 'person';
  return actor.initiative;
}

/** Person and agent ids may collide, so an owner only matches through the roster of its own kind. */
function ownerMatches(board: Board, card: Card, ownerIds: Id[]): boolean {
  const owner = card.owner;
  if (!owner || !ownerIds.includes(owner.id)) return false;
  return (owner.kind === 'person' ? board.people : board.agents).some((p) => p.id === owner.id);
}

/**
 * A card failing any filter is hidden in `hide` mode and dimmed in `dim` mode. Unknown ids in filter lists are ignored.
 * `blocked` is the board's entry of `blockImpact` (the blocks and what they hold up), read only with `blockedOnly`.
 */
export function cardVisibility(
  board: Board,
  card: Card,
  filter: FilterState,
  changed: Set<Id>,
  blocked?: ReadonlySet<Id>,
): Visibility {
  const passes =
    !filter.hiddenStatusIds.includes(card.statusId) &&
    !(card.typeId !== null && filter.hiddenTypeIds.includes(card.typeId)) &&
    (filter.priorities === null || filter.priorities.includes(card.priority)) &&
    (filter.ownerIds === null ||
      (card.owner ? ownerMatches(board, card, filter.ownerIds) : filter.ownerIds.includes(NO_OWNER))) &&
    (filter.laneIds === null || filter.laneIds.includes(card.laneId)) &&
    (filter.zoneIds === null || filter.zoneIds.includes(card.zoneId ?? NO_ZONE)) &&
    (filter.provenance === null || filter.provenance.includes(provenanceKind(card.createdBy.by))) &&
    (!filter.groups || filter.groups.includes(card.group ?? '')) &&
    (!filter.changedOnly || changed.has(card.id)) &&
    (!filter.blockedOnly || !!blocked?.has(card.id));
  if (passes) return 'visible';
  return filter.mode === 'dim' ? 'dimmed' : 'hidden';
}

export function relationVisible(relation: Relation, filter: FilterState, cardVis: Map<Id, Visibility>): boolean {
  if (filter.hiddenRelationTypeIds.includes(relation.typeId)) return false;
  return cardVis.get(relation.from) !== 'hidden' && cardVis.get(relation.to) !== 'hidden';
}
