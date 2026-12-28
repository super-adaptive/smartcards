import { DEFAULT_RELATION_TYPES } from '../defaults';
import { DEFAULT_CONTENT_WIDTH, DEFAULT_HEADER_WIDTH, DEFAULT_LANE_H } from '../layout';
import type { BoardTemplate } from './model';

const DESCRIPTION = `Act & Respond · 30 minutes, 2 or 3 times a week · MT + facilitator.
1. Check-in: is everyone here and focused? What do we do better this time (last retro point)?
2. Inbox: new problems and requests, put up before the session. Explain your own card; each one ends in an action or a decision.
3. Ongoing actions: an update per person.
4. Important context: developments, insights, successes worth sharing.
5. Closure: are your actions and decisions on the board? What should others know, and how do we tell them? One retro point.
At the wall we see, learn and do together: no more than 2 minutes per item.`;

export const ACT_AND_RESPOND: BoardTemplate = {
  id: 'builtin-act-and-respond',
  name: 'Act & Respond',
  description:
    "Obeya's Act & Respond routine for a management team: act on new problems and requests, follow up on actions, share context.",
  boardType: 'main',
  version: 1,
  builtIn: true,
  setup: {
    description: DESCRIPTION,
    statuses: [
      { id: 'new', name: 'New', color: '#8a94a6', badge: '○', key: '1', role: 'open' },
      { id: 'ongoing', name: 'Ongoing', color: '#e0a100', badge: '⧗', key: '2', role: 'open' },
      { id: 'blocked', name: 'Blocked', color: '#d64545', badge: '✕', key: '3', role: 'attention' },
      { id: 'done', name: 'Done', color: '#2e9e5b', badge: '✓', key: '5', role: 'done' },
    ],
    doneStatusId: 'done',
    types: [
      { id: 'problem', name: 'Problem', icon: '!' },
      { id: 'request', name: 'Request', icon: '?' },
      { id: 'action', name: 'Action', icon: '▶' },
      { id: 'decision', name: 'Decision', icon: '◇' },
      { id: 'context', name: 'Context', icon: 'ℹ' },
      { id: 'retro', name: 'Retro point', icon: '↻' },
    ],
    fields: [
      { id: 'due', name: 'Due date', kind: 'date' },
      { id: 'outcome', name: 'Outcome', kind: 'text' },
      { id: 'share', name: 'Share with', kind: 'text' },
    ],
    relationTypes: structuredClone(DEFAULT_RELATION_TYPES),
    zones: [],
    layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: DEFAULT_CONTENT_WIDTH },
    lanes: [
      { id: 'inbox', title: 'Inbox', height: DEFAULT_LANE_H },
      { id: 'actions', title: 'Actions', height: DEFAULT_LANE_H },
      { id: 'decisions', title: 'Decisions', height: DEFAULT_LANE_H },
      { id: 'context', title: 'Context', height: DEFAULT_LANE_H },
      { id: 'retro', title: 'Retro', height: DEFAULT_LANE_H },
    ],
  },
};
