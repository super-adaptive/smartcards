import { RELATION_DEPENDENCIES, relationBlocks, relationDependency } from './blocking';
import { boardAccessErrors } from './boardAccess';
import { deletedShapeErrors } from './boardLifecycle';
import { BOARD_TYPE_ID, MAIN_BOARD_TYPE } from './boardTypes/registry';
import { brainstormShapeErrors, gatheredErrors } from './brainstorm';
import { MAX_GROUP_LENGTH, validGroup } from './cardGroups';
import { keyErrors } from './cardKeys';
import { cloneErrors } from './clones';
import { lookErrors } from './columns';
import { CANVAS_ID } from './ids';
import { isObject } from './json';
import { hasValueColumn, MAX_HEADER_WIDTH, MIN_CONTENT_WIDTH, MIN_HEADER_WIDTH, MIN_LANE_H } from './layout';
import { INCOMING_LINKS } from './links';
import { storyMapShapeErrors } from './storyMap';
import { externalBoardErrors } from './trackers';
import type { Actor, Board, Id, ZoneDef } from './types';
import { widgetErrors, widgetsOf } from './widgets';

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTitle = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/** Check-in ids name snapshot files, so they must be safe as a file name. */
export const CHECK_IN_ID = /^[a-z0-9_-]{1,64}$/;

/** An absolute http: or https: URL; anything else (javascript:, data:, relative paths) is not a link. */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

function duplicates(ids: Id[]): Id[] {
  const seen = new Set<Id>();
  const dupes = new Set<Id>();
  for (const id of ids) (seen.has(id) ? dupes : seen).add(id);
  return [...dupes];
}

/** Returns human-readable problems; an empty array means the board is consistent. */
export function validateBoard(board: Board): string[] {
  const errors: string[] = [];
  if (board.canvasId !== undefined && !(typeof board.canvasId === 'string' && CANVAS_ID.test(board.canvasId))) {
    errors.push('canvasId must be a valid canvas id');
  }
  errors.push(...boardAccessErrors(board));
  errors.push(...widgetErrors(board));
  if (board.incomingLinks !== undefined && !(INCOMING_LINKS as readonly unknown[]).includes(board.incomingLinks)) {
    errors.push(`incomingLinks must be one of ${INCOMING_LINKS.join(', ')}`);
  }
  if (board.template !== undefined) {
    const t = board.template as unknown;
    const ok =
      isObject(t) &&
      typeof t.id === 'string' &&
      typeof t.name === 'string' &&
      Number.isInteger(t.version) &&
      (t.version as number) >= 1;
    if (!ok) errors.push('template must be { id, version, name }');
  }
  if (
    board.type !== undefined &&
    !(typeof board.type === 'string' && BOARD_TYPE_ID.test(board.type) && board.type !== MAIN_BOARD_TYPE)
  ) {
    errors.push(`type must be a board type id other than "${MAIN_BOARD_TYPE}"`);
  }

  const collections: [string, { id: Id }[]][] = [
    ['status', board.statuses],
    ['type', board.types],
    ['field', board.fields],
    ['relation type', board.relationTypes],
    ['zone', board.zones],
    ['person', board.people],
    ['agent', board.agents],
    ['lane', board.lanes],
    ['card', board.cards],
    ['relation', board.relations],
    ['view', board.views],
    ['widget', Array.isArray(board.widgets) ? widgetsOf(board) : []],
  ];
  for (const [label, items] of collections) {
    for (const id of duplicates(items.map((i) => i.id))) errors.push(`duplicate ${label} id "${id}"`);
  }

  const statusIds = new Set(board.statuses.map((s) => s.id));
  const typeIds = new Set(board.types.map((t) => t.id));
  const relationTypeIds = new Set(board.relationTypes.map((t) => t.id));
  const zoneIds = new Set(board.zones.map((z) => z.id));
  const laneIds = new Set(board.lanes.map((l) => l.id));
  const personIds = new Set(board.people.map((p) => p.id));
  const agentIds = new Set(board.agents.map((a) => a.id));
  const cardIds = new Set(board.cards.map((c) => c.id));
  const fieldIds = new Set(board.fields.map((f) => f.id));
  const fieldKinds = new Map(board.fields.map((f) => [f.id, f.kind]));

  for (const s of board.statuses) {
    if (!COLOR.test(s.color)) errors.push(`status ${s.id}: color must be #rrggbb`);
    if ([...s.key].length !== 1) errors.push(`status ${s.id}: key must be a single character`);
    if (s.blocking !== undefined && typeof s.blocking !== 'boolean')
      errors.push(`status ${s.id}: blocking must be true or false`);
  }
  for (const key of duplicates(board.statuses.map((s) => s.key))) errors.push(`duplicate status key "${key}"`);
  for (const t of board.types) {
    if (t.codeType !== undefined && typeof t.codeType !== 'string')
      errors.push(`type ${t.id}: codeType must be a string`);
  }
  for (const t of board.relationTypes) {
    if (!COLOR.test(t.color)) errors.push(`relation type ${t.id}: color must be #rrggbb`);
    if (t.inverse !== undefined && (typeof t.inverse !== 'string' || t.inverse.trim() === ''))
      errors.push(`relation type ${t.id}: inverse must be a non-blank string`);
    if (t.dependency !== undefined && !RELATION_DEPENDENCIES.includes(t.dependency))
      errors.push(`relation type ${t.id}: dependency must be one of ${RELATION_DEPENDENCIES.join(', ')}`);
    else if (t.blocking !== undefined && typeof t.blocking !== 'boolean')
      errors.push(`relation type ${t.id}: blocking must be true or false`);
    else if ((t.blocking ?? relationBlocks({ id: t.id })) && relationDependency(t) === 'none')
      errors.push(`relation type ${t.id}: a blocking type needs a dependency direction`);
  }
  for (const z of board.zones) errors.push(...columnErrors(z));

  const done = board.statuses.find((s) => s.id === board.doneStatusId);
  if (!done) errors.push(`doneStatusId "${board.doneStatusId}" is not a known status`);
  else if (done.role !== 'done') errors.push(`doneStatusId "${board.doneStatusId}" must have role "done"`);

  const checkActor = (actor: Actor, where: string) => {
    if (actor.kind === 'person') {
      if (!personIds.has(actor.personId)) errors.push(`${where}: unknown person "${actor.personId}"`);
      return;
    }
    if (!agentIds.has(actor.agentId)) errors.push(`${where}: unknown agent "${actor.agentId}"`);
    if (actor.initiative === 'request' && !personIds.has(actor.onBehalfOf)) {
      errors.push(`${where}: unknown onBehalfOf person "${actor.onBehalfOf}"`);
    }
  };

  for (const c of board.cards) {
    const w = `card ${c.id}`;
    if (!isTitle(c.title)) errors.push(`${w}: title must be a non-empty string`);
    if (![1, 2, 3, 4, null].includes(c.priority)) errors.push(`${w}: priority must be 1, 2, 3, 4 or null`);
    if (!isFiniteNumber(c.x)) errors.push(`${w}: x must be a finite number`);
    if (!isFiniteNumber(c.y)) errors.push(`${w}: y must be a finite number`);
    if (c.link !== null && typeof c.link !== 'string') errors.push(`${w}: link must be a string or null`);
    else if (c.link !== null && !isHttpUrl(c.link)) errors.push(`${w}: link must be an http(s) URL`);
    if (typeof c.description !== 'string') errors.push(`${w}: description must be a string`);
    for (const [key, value] of Object.entries(c.fields ?? {})) {
      if (!fieldIds.has(key)) errors.push(`${w}: unknown field "${key}"`);
      else if (value !== null && typeof value !== 'string' && !isFiniteNumber(value)) {
        errors.push(`${w}: field "${key}" must be a string, number or null`);
      } else if (value !== null && fieldKinds.get(key) === 'link' && !(typeof value === 'string' && isHttpUrl(value))) {
        errors.push(`${w}: field "${key}" must be an http(s) URL`);
      }
    }
    if (c.typeData !== undefined) {
      if (typeof c.typeData !== 'object' || c.typeData === null || Array.isArray(c.typeData)) {
        errors.push(`${w}: typeData must be an object`);
      } else {
        for (const [key, td] of Object.entries(c.typeData)) {
          const ok =
            typeof td === 'object' &&
            td !== null &&
            typeof td.v === 'string' &&
            typeof td.data === 'object' &&
            td.data !== null &&
            !Array.isArray(td.data);
          if (!ok) errors.push(`${w}: typeData "${key}" must be { v: string, data: object }`);
        }
      }
    }
    if (!laneIds.has(c.laneId)) errors.push(`${w}: unknown lane "${c.laneId}"`);
    if (c.zoneId !== null && !zoneIds.has(c.zoneId)) errors.push(`${w}: unknown zone "${c.zoneId}"`);
    if (c.typeId !== null && !typeIds.has(c.typeId)) errors.push(`${w}: unknown type "${c.typeId}"`);
    if (!statusIds.has(c.statusId)) errors.push(`${w}: unknown status "${c.statusId}"`);
    if (c.previousStatusId !== null && !statusIds.has(c.previousStatusId)) {
      errors.push(`${w}: unknown previous status "${c.previousStatusId}"`);
    }
    if (c.owner) {
      const known = c.owner.kind === 'person' ? personIds : agentIds;
      if (!known.has(c.owner.id)) errors.push(`${w}: unknown owner ${c.owner.kind} "${c.owner.id}"`);
    }
    if (c.group !== undefined && !validGroup(c.group)) {
      errors.push(`${w}: group must be text of 1 to ${MAX_GROUP_LENGTH} characters without leading or trailing spaces`);
    }
    if (c.valueCardIds !== undefined) {
      const lane = board.lanes.find((l) => l.id === c.laneId);
      const seen = new Set<string>();
      for (const id of c.valueCardIds) {
        if (!lane?.valueCards.some((v) => v.id === id)) {
          errors.push(`${w}: value card "${id}" is not in the card's lane`);
        }
        if (seen.has(id)) errors.push(`${w}: value card "${id}" linked twice`);
        seen.add(id);
      }
    }
    errors.push(...gatheredErrors(c));
    checkActor(c.createdBy.by, w);
    for (const n of c.notes) checkActor(n.by, `${w} note ${n.id}`);
  }

  for (const l of board.lanes) {
    if (!isTitle(l.title)) errors.push(`lane ${l.id}: title must be a non-empty string`);
    if (!isFiniteNumber(l.height) || l.height < MIN_LANE_H) {
      errors.push(`lane ${l.id}: height must be a finite number of at least ${MIN_LANE_H}`);
    }
    for (const v of l.valueCards) {
      const w = `lane ${l.id} value card ${v.id}`;
      if (!isTitle(v.title)) errors.push(`${w}: title must be a non-empty string`);
      if (
        v.target &&
        !(isFiniteNumber(v.target.current) && isFiniteNumber(v.target.target) && typeof v.target.unit === 'string')
      ) {
        errors.push(`${w}: target must have finite current and target numbers and a unit string`);
      }
      if (v.achieved) checkActor(v.achieved.by, w);
    }
  }
  if (board.layout !== undefined) {
    const { headerWidth, contentWidth, ...rest } = board.layout ?? {};
    for (const key of Object.keys(rest)) errors.push(`layout: unknown key "${key}"`);
    // A board without a value column stores 0 (or, made before that, any valid width, which is then ignored).
    const noColumn = !hasValueColumn(board) && headerWidth === 0;
    if (
      !noColumn &&
      (!isFiniteNumber(headerWidth) || headerWidth < MIN_HEADER_WIDTH || headerWidth > MAX_HEADER_WIDTH)
    ) {
      errors.push(`layout: headerWidth must be a number from ${MIN_HEADER_WIDTH} to ${MAX_HEADER_WIDTH}`);
    }
    if (!isFiniteNumber(contentWidth) || contentWidth < MIN_CONTENT_WIDTH) {
      errors.push(`layout: contentWidth must be a finite number of at least ${MIN_CONTENT_WIDTH}`);
    }
  }
  if (board.activeCheckIn) {
    checkActor(board.activeCheckIn.startedBy, `check-in ${board.activeCheckIn.id}`);
    if (!CHECK_IN_ID.test(board.activeCheckIn.id)) errors.push('activeCheckIn: id must be file-name safe');
  }
  if (board.lastCheckIn && !CHECK_IN_ID.test(board.lastCheckIn.id)) {
    errors.push('lastCheckIn: id must be file-name safe');
  }

  const seenRelations = new Map<string, Id>();
  for (const r of board.relations) {
    const w = `relation ${r.id}`;
    if (!relationTypeIds.has(r.typeId)) errors.push(`${w}: unknown relation type "${r.typeId}"`);
    if (!cardIds.has(r.from)) errors.push(`${w}: unknown card "${r.from}"`);
    if (!cardIds.has(r.to)) errors.push(`${w}: unknown card "${r.to}"`);
    if (r.from === r.to) errors.push(`${w}: cannot relate card "${r.from}" to itself`);
    const key = JSON.stringify([r.typeId, r.from, r.to]);
    const first = seenRelations.get(key);
    if (first !== undefined) errors.push(`${w}: duplicates relation ${first}`);
    else seenRelations.set(key, r.id);
  }

  errors.push(...cloneErrors(board));
  errors.push(...storyMapShapeErrors(board));
  errors.push(...brainstormShapeErrors(board));
  errors.push(...deletedShapeErrors(board));
  errors.push(...externalBoardErrors(board));
  errors.push(...keyErrors(board));
  return errors;
}

function columnErrors(z: ZoneDef): string[] {
  const errors: string[] = [];
  const w = `zone ${z.id}`;
  if (typeof z.name !== 'string' || z.name.trim() === '') errors.push(`${w}: name must be a non-empty string`);
  if (!isFiniteNumber(z.x) || !isFiniteNumber(z.width) || z.width <= 0) {
    errors.push(`${w}: x must be a finite number and width above 0`);
  }
  if (z.description !== undefined && typeof z.description !== 'string') {
    errors.push(`${w}: description must be a string`);
  }
  errors.push(...lookErrors(w, z));
  return errors;
}
