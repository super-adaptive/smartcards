import { DEFAULT_CONTENT_WIDTH, DEFAULT_HEADER_WIDTH } from './layout';
import type { Board, CardTypeDef, FilterState, Id, RelationTypeDef, StatusDef } from './types';

export const DEFAULT_STATUSES: StatusDef[] = [
  { id: 'not-started', name: 'Not started', color: '#8a94a6', badge: '○', key: '1', role: 'open' },
  { id: 'in-progress', name: 'In progress', color: '#e0a100', badge: '⧗', key: '2', role: 'open' },
  { id: 'blocked', name: 'Blocked', color: '#d64545', badge: '✕', key: '3', role: 'attention' },
  { id: 'needs-decision', name: 'Needs decision', color: '#8a5cd6', badge: '?', key: '4', role: 'attention' },
  { id: 'done', name: 'Done', color: '#2e9e5b', badge: '✓', key: '5', role: 'done' },
];

export const DEFAULT_TYPES: CardTypeDef[] = [
  { id: 'integration', name: 'Integration', icon: '⬡' },
  { id: 'migration', name: 'Migration', icon: '◆' },
  { id: 'decision', name: 'Decision', icon: '◇' },
  { id: 'capability', name: 'Capability', icon: '▣' },
  { id: 'risk', name: 'Risk', icon: '⚠' },
];

export const DEFAULT_RELATION_TYPES: RelationTypeDef[] = [
  { id: 'blocks', name: 'Blocks', color: '#d64545', line: 'dashed', inverse: 'Blocked by' },
  { id: 'needs', name: 'Needs', color: '#555555', line: 'solid', inverse: 'Needed by' },
  { id: 'relates-to', name: 'Relates to', color: '#8a94a6', line: 'dotted', inverse: 'Relates to' },
];

export const EMPTY_FILTER: FilterState = {
  hiddenStatusIds: [],
  hiddenTypeIds: [],
  priorities: null,
  ownerIds: null,
  laneIds: null,
  zoneIds: null,
  provenance: null,
  changedOnly: false,
  hiddenRelationTypeIds: [],
  mode: 'hide',
};

export function createBoard(id: Id, title: string): Board {
  return {
    id,
    title,
    description: '',
    version: 0,
    statuses: structuredClone(DEFAULT_STATUSES),
    doneStatusId: 'done',
    types: structuredClone(DEFAULT_TYPES),
    fields: [],
    relationTypes: structuredClone(DEFAULT_RELATION_TYPES),
    zones: [],
    people: [],
    agents: [],
    lanes: [],
    cards: [],
    relations: [],
    views: [],
    activeCheckIn: null,
    lastCheckIn: null,
    layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: DEFAULT_CONTENT_WIDTH },
  };
}
