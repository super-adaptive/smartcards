/**
 * The content of the Meridian Freight seed, as data: a fictional mid-size logistics company whose Obeya room holds
 * high-level, cross-department work (initiatives, decisions, risks, integrations, migrations, capabilities), never
 * user stories or tasks. `org.ts` writes it through the server's apply path, in time order, on the seed clock.
 *
 * A time is `[daysAgo, hour]` (24-hour, UTC) counted back from `SEED_NOW`.
 */

import type { ColumnTint } from '../../shared/columns';
import type { Id } from '../../shared/types';

export const SEED_PASSWORD = 'meridian-2027!';

export type Key = 'admin' | 'ann' | 'bob' | 'carol' | 'dana' | 'erik' | 'frank' | 'grace' | 'viewer' | 'planner';
export type PersonKey = Exclude<Key, 'planner'>;
export type At = readonly [daysAgo: number, hour: number];
type StatusId = 'not-started' | 'in-progress' | 'blocked' | 'needs-decision' | 'done';

export interface UserSeed {
  key: PersonKey;
  id: Id;
  email: string;
  name: string;
  kind: 'member' | 'viewer';
  orgAdmin?: true;
}

export const USERS: readonly UserSeed[] = [
  { key: 'admin', id: 'u-admin', email: 'admin@example.test', name: 'Org Admin', kind: 'member', orgAdmin: true },
  { key: 'ann', id: 'u-ann', email: 'ann@example.test', name: 'Ann Visser', kind: 'member' },
  { key: 'bob', id: 'u-bob', email: 'bob@example.test', name: 'Bob Jansen', kind: 'member' },
  { key: 'carol', id: 'u-carol', email: 'carol@example.test', name: 'Carol de Wit', kind: 'member' },
  { key: 'dana', id: 'u-dana', email: 'dana@example.test', name: 'Dana Peters', kind: 'member' },
  { key: 'erik', id: 'u-erik', email: 'erik@example.test', name: 'Erik Smit', kind: 'member' },
  { key: 'frank', id: 'u-frank', email: 'frank@example.test', name: 'Frank Mulder', kind: 'member' },
  { key: 'grace', id: 'u-grace', email: 'grace@example.test', name: 'Grace Hendriks', kind: 'member' },
  { key: 'viewer', id: 'u-viewer', email: 'viewer@example.test', name: 'Hannah Bakker', kind: 'viewer' },
];

/** Dana's personal token, whose changes the logs show as an agent acting for her. */
export const PLANNER = {
  agentId: 'planning-agent',
  name: 'Planning agent',
  onBehalfOf: 'u-dana',
  tokenName: 'Planning agent',
};

export interface GoalSeed {
  id: Id;
  title: string;
  target?: { current: number; target: number; unit: string };
  /** Achieved by hand, by whom and when. */
  achieved?: { at: At; by: Key };
}
export interface LaneSeed {
  id: Id;
  title: string;
  goals: GoalSeed[];
}
export interface ColumnSeed {
  id: Id;
  name: string;
  description?: string;
  icon?: string;
  color?: ColumnTint;
}
export interface CardSeed {
  id: Id;
  lane: Id;
  col?: Id;
  title: string;
  type?: Id;
  /** The status it is made with (default not started); `via` then moves it on. */
  status?: StatusId;
  prio?: 1 | 2 | 3 | 4;
  owner?: PersonKey;
  by: Key;
  at: At;
  text?: string;
  /** Goals (value cards of its lane) it counts towards. */
  goals?: Id[];
  /**
   * When the goals were linked, if later than the card was made: a planning moment, so a burn-down's day one holds the
   * plan and only work found after it shows as added.
   */
  planned?: { at: At; by: Key };
  via?: readonly (readonly [At, StatusId, Key])[];
  notes?: readonly (readonly [At, Key, string])[];
}
/** A chart on a lane: of one goal of the lane, or of the whole lane; a burn-up unless `kind` says burn-down. */
export interface WidgetSeed {
  kind?: 'burnup' | 'burndown';
  lane: Id;
  goal?: Id;
  weeks?: number;
}
/** `from` blocks / needs / relates to `to`, drawn on one board. */
export type RelationSeed = readonly [
  id: Id,
  type: 'blocks' | 'needs' | 'relates-to',
  from: Id,
  to: Id,
  at: At,
  by: Key,
];

export interface BoardSeed {
  id: Id;
  title: string;
  description: string;
  area: Id;
  /** Its board admin. */
  admin: PersonKey;
  /** Named editors: when given, the board is restricted to them and its admin. */
  editors?: readonly PersonKey[];
  /** Who is on the board's roster: everyone who changes it. */
  roster: readonly PersonKey[];
  columns: readonly ColumnSeed[];
  lanes: readonly LaneSeed[];
  cards: readonly CardSeed[];
  relations: readonly RelationSeed[];
  /** Lane widgets made with the board: burn-ups and burn-downs of a goal of the lane, or of the whole lane. */
  widgets?: readonly WidgetSeed[];
  /** When the board is made and set up. */
  setup: At;
}

export const CANVAS = {
  id: 'obeya',
  name: 'Obeya 2027',
  description: 'Meridian Freight: the programme room for 2027.',
};
export const SANDBOX = { id: 'sandbox', name: 'Sandbox', description: 'A place to try the board out.' };

/** The canvas admins of each canvas. */
export const CANVAS_ADMINS: readonly (readonly [canvasId: Id, admins: readonly PersonKey[]])[] = [
  [CANVAS.id, ['admin', 'dana']],
  [SANDBOX.id, ['admin']],
];

export const AREAS = [
  { id: 'commercial', title: 'Commercial', color: 'blue' },
  { id: 'operations', title: 'Operations', color: 'orange' },
  { id: 'technology', title: 'Technology', color: 'violet' },
  { id: 'finance-risk', title: 'Finance & Risk', color: 'green' },
] as const;

const NOW_NEXT_LATER: ColumnSeed[] = [
  { id: 'now', name: 'Now', icon: 'Flag', color: 'green' },
  { id: 'next', name: 'Next', icon: 'Calendar', color: 'blue' },
  { id: 'later', name: 'Later', icon: 'Clock', color: 'slate' },
];

const CUSTOMER_EXPERIENCE: BoardSeed = {
  id: 'customer-experience',
  title: 'Customer Experience 2027',
  description: 'What customers notice: how they start with us, how they follow a shipment and how happy they stay.',
  area: 'commercial',
  admin: 'ann',
  roster: ['ann', 'frank', 'grace', 'dana'],
  setup: [41, 9],
  columns: NOW_NEXT_LATER,
  lanes: [
    {
      id: 'onboarding',
      title: 'Self-service onboarding',
      goals: [
        {
          id: 'g-ce-onboarding',
          title: 'Time to first shipment from 9 to 2 days',
          target: { current: 6, target: 2, unit: 'days' },
        },
      ],
    },
    {
      id: 'visibility',
      title: 'Real-time shipment visibility',
      goals: [
        {
          id: 'g-ce-visibility',
          title: 'Tracking coverage from 60 to 95 %',
          target: { current: 74, target: 95, unit: '%' },
        },
      ],
    },
    {
      id: 'satisfaction',
      title: 'Customer satisfaction',
      goals: [{ id: 'g-ce-nps', title: 'NPS from 32 to 45', target: { current: 37, target: 45, unit: 'points' } }],
    },
  ],
  cards: [
    {
      id: 'ce-1',
      lane: 'onboarding',
      col: 'now',
      title: 'Launch customer portal v2',
      type: 'capability',
      prio: 1,
      owner: 'ann',
      by: 'ann',
      at: [39, 10],
      text: 'One portal for quotes, bookings and invoices, replacing the three separate customer sites.',
      goals: ['g-ce-onboarding'],
      via: [[[33, 14], 'in-progress', 'ann']],
      notes: [[[12, 11], 'frank', 'Pilot with five key accounts starts once the credit check decision is made.']],
    },
    {
      id: 'ce-2',
      lane: 'onboarding',
      col: 'next',
      title: 'Digital contract signing',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [37, 15],
      text: 'Customers sign framework agreements online, with the signature stored in the contract archive.',
      goals: ['g-ce-onboarding'],
      via: [
        [[30, 10], 'in-progress', 'frank'],
        [[13, 15], 'done', 'frank'],
      ],
    },
    {
      id: 'ce-3',
      lane: 'onboarding',
      col: 'now',
      title: 'Customer credit check at sign-up',
      type: 'decision',
      status: 'needs-decision',
      prio: 2,
      owner: 'ann',
      by: 'grace',
      at: [30, 13],
      text: 'Check creditworthiness automatically for new accounts, or keep it manual for the first order?',
      goals: ['g-ce-onboarding'],
      notes: [[[9, 16], 'ann', 'Finance wants a limit per segment; raise at the next check-in.']],
    },
    {
      id: 'ce-4',
      lane: 'onboarding',
      col: 'later',
      title: 'Retire paper onboarding forms',
      type: 'migration',
      owner: 'grace',
      by: 'grace',
      at: [29, 10],
      goals: ['g-ce-onboarding'],
      via: [
        [[12, 9], 'in-progress', 'ann'],
        [[3, 11], 'done', 'ann'],
      ],
    },
    {
      id: 'ce-5',
      lane: 'onboarding',
      col: 'next',
      title: 'Key-account service model',
      type: 'decision',
      status: 'done',
      owner: 'ann',
      by: 'ann',
      at: [38, 14],
      text: 'Named service team for the twenty largest accounts, agreed with Operations.',
    },
    {
      id: 'ce-6',
      lane: 'visibility',
      col: 'now',
      title: 'Live tracking in the portal',
      type: 'capability',
      prio: 1,
      owner: 'ann',
      by: 'ann',
      at: [36, 11],
      text: 'Customers see where their shipment is on a map, with a reliable arrival time.',
      goals: ['g-ce-visibility'],
    },
    {
      id: 'ce-7',
      lane: 'visibility',
      col: 'next',
      title: 'Proof-of-delivery photos in the app',
      type: 'capability',
      owner: 'frank',
      by: 'frank',
      at: [34, 9],
      goals: ['g-ce-visibility'],
      via: [[[15, 15], 'in-progress', 'frank']],
    },
    {
      id: 'ce-8',
      lane: 'visibility',
      col: 'now',
      title: 'Delivery-window notifications',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [35, 16],
      text: 'Customers get a two-hour window by SMS and e-mail the evening before delivery.',
      goals: ['g-ce-visibility'],
      via: [
        [[27, 10], 'in-progress', 'grace'],
        [[11, 13], 'done', 'grace'],
      ],
    },
    {
      id: 'ce-9',
      lane: 'satisfaction',
      col: 'now',
      title: 'Customer feedback loop after delivery',
      type: 'capability',
      owner: 'grace',
      by: 'planner',
      at: [28, 11],
      via: [[[20, 9], 'in-progress', 'grace']],
    },
    {
      id: 'ce-10',
      lane: 'satisfaction',
      col: 'next',
      title: 'NPS dashboard for account managers',
      type: 'capability',
      owner: 'frank',
      by: 'frank',
      at: [32, 13],
      via: [
        [[24, 9], 'in-progress', 'frank'],
        [[8, 15], 'done', 'frank'],
      ],
    },
    {
      id: 'ce-11',
      lane: 'satisfaction',
      col: 'now',
      title: 'Customer churn in the SME segment',
      type: 'risk',
      status: 'needs-decision',
      prio: 2,
      owner: 'ann',
      by: 'planner',
      at: [18, 10],
      text: 'Three of our ten smallest accounts left last quarter; the cause is not yet clear.',
    },
    {
      id: 'ce-12',
      lane: 'satisfaction',
      col: 'next',
      title: 'Contact centre migration',
      type: 'migration',
      owner: 'ann',
      by: 'ann',
      at: [31, 15],
      text: 'Move the customer contact centre to the new telephony and ticketing platform.',
      via: [[[22, 11], 'in-progress', 'ann']],
    },
    {
      // Created here and moved to Partner Ecosystem on day 30 (deleted here, made there with a note).
      id: 'ce-moved',
      lane: 'onboarding',
      col: 'later',
      title: 'Carrier onboarding portal',
      type: 'capability',
      owner: 'ann',
      by: 'ann',
      at: [40, 9],
    },
    {
      id: 'ce-13',
      lane: 'onboarding',
      col: 'next',
      title: 'Welcome journey for new accounts',
      type: 'capability',
      owner: 'ann',
      by: 'ann',
      at: [34, 10],
      text: 'Three e-mails and a first-week call that walk a new account through the portal.',
      goals: ['g-ce-onboarding'],
      via: [
        [[28, 9], 'in-progress', 'ann'],
        [[21, 14], 'done', 'ann'],
      ],
    },
    {
      id: 'ce-14',
      lane: 'onboarding',
      col: 'later',
      title: 'Onboarding call for new key accounts',
      type: 'capability',
      owner: 'frank',
      by: 'frank',
      at: [25, 11],
      goals: ['g-ce-onboarding'],
      via: [
        [[18, 10], 'in-progress', 'frank'],
        [[8, 16], 'done', 'frank'],
      ],
    },
  ],
  widgets: [{ lane: 'onboarding', goal: 'g-ce-onboarding' }],
  relations: [
    ['ce-r1', 'needs', 'ce-6', 'ce-1', [35, 10], 'ann'],
    ['ce-r2', 'blocks', 'ce-3', 'ce-1', [29, 14], 'grace'],
    ['ce-r3', 'needs', 'ce-4', 'ce-2', [28, 9], 'grace'],
    ['ce-r4', 'relates-to', 'ce-9', 'ce-10', [19, 13], 'planner'],
    ['ce-r5', 'relates-to', 'ce-2', 'ce-3', [26, 16], 'frank'],
  ],
};

const PARTNER_ECOSYSTEM: BoardSeed = {
  id: 'partner-ecosystem',
  title: 'Partner Ecosystem',
  description: 'Carriers and partners that connect to Meridian, and the programmes that make connecting easy.',
  area: 'commercial',
  admin: 'ann',
  roster: ['ann', 'frank', 'grace', 'dana'],
  setup: [41, 10],
  columns: [],
  lanes: [
    {
      id: 'carrier-marketplace',
      title: 'Carrier marketplace',
      goals: [
        {
          id: 'g-pe-carriers',
          title: 'Carriers live on the marketplace',
          target: { current: 12, target: 40, unit: 'carriers' },
        },
      ],
    },
    {
      id: 'partner-api',
      title: 'Partner API programme',
      goals: [
        {
          id: 'g-pe-partners',
          title: 'Partners integrated through the API',
          target: { current: 5, target: 25, unit: 'partners' },
        },
        { id: 'g-pe-spec', title: 'Partner API specification published', achieved: { at: [14, 16], by: 'ann' } },
      ],
    },
  ],
  cards: [
    {
      id: 'pe-1',
      lane: 'carrier-marketplace',
      title: 'Carrier marketplace pilot',
      type: 'capability',
      prio: 1,
      owner: 'ann',
      by: 'ann',
      at: [38, 11],
      text: 'Open spare capacity to vetted carriers in two lanes: Benelux to Germany, and Benelux to France.',
      goals: ['g-pe-carriers'],
      via: [[[26, 9], 'in-progress', 'ann']],
    },
    {
      id: 'pe-2',
      lane: 'carrier-marketplace',
      title: 'Carrier onboarding portal',
      type: 'capability',
      owner: 'frank',
      by: 'ann',
      at: [30, 11],
      text: 'Moved from Customer Experience 2027: it serves carriers, not customers.',
      goals: ['g-pe-carriers'],
      via: [
        [[21, 10], 'in-progress', 'frank'],
        [[5, 10], 'done', 'frank'],
      ],
      notes: [[[30, 11], 'ann', 'Moved here from Customer Experience 2027 (it was made there on day 40).']],
    },
    {
      id: 'pe-3',
      lane: 'carrier-marketplace',
      title: 'Integrate carrier booking APIs',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [33, 14],
      goals: ['g-pe-carriers'],
      via: [
        [[19, 15], 'in-progress', 'grace'],
        [[8, 11], 'done', 'grace'],
      ],
    },
    {
      id: 'pe-4',
      lane: 'carrier-marketplace',
      title: 'Carrier rating and trust score',
      type: 'capability',
      owner: 'frank',
      by: 'frank',
      at: [27, 10],
      via: [
        [[15, 10], 'in-progress', 'frank'],
        [[3, 14], 'done', 'frank'],
      ],
    },
    {
      id: 'pe-5',
      lane: 'carrier-marketplace',
      title: 'Marketplace pricing model',
      type: 'decision',
      status: 'needs-decision',
      prio: 2,
      owner: 'ann',
      by: 'ann',
      at: [25, 14],
      text: 'Commission per booking, subscription per carrier, or a mix?',
    },
    {
      id: 'pe-6',
      lane: 'carrier-marketplace',
      title: 'Insurance liability for subcontracted carriers',
      type: 'risk',
      status: 'blocked',
      owner: 'ann',
      by: 'planner',
      at: [17, 11],
      text: 'Waiting for Legal on who carries damage claims when a marketplace carrier subcontracts.',
    },
    {
      id: 'pe-7',
      lane: 'partner-api',
      title: 'Partner API v1 specification',
      type: 'decision',
      status: 'done',
      owner: 'dana',
      by: 'dana',
      at: [37, 9],
      goals: ['g-pe-partners'],
      planned: { at: [29, 15], by: 'ann' },
    },
    {
      id: 'pe-8',
      lane: 'partner-api',
      title: 'Developer portal and sandbox',
      type: 'capability',
      owner: 'grace',
      by: 'grace',
      at: [35, 13],
      goals: ['g-pe-partners'],
      via: [
        [[23, 14], 'in-progress', 'grace'],
        [[9, 15], 'done', 'grace'],
      ],
      planned: { at: [29, 15], by: 'ann' },
    },
    {
      id: 'pe-9',
      lane: 'partner-api',
      title: 'Connect the first five key partners',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [29, 11],
      goals: ['g-pe-partners'],
      via: [
        [[16, 10], 'in-progress', 'frank'],
        [[2, 14], 'done', 'frank'],
      ],
      planned: { at: [29, 15], by: 'ann' },
    },
    {
      id: 'pe-10',
      lane: 'partner-api',
      title: 'Shipment status webhooks',
      type: 'integration',
      owner: 'grace',
      by: 'planner',
      at: [20, 14],
      goals: ['g-pe-partners'],
    },
    {
      id: 'pe-11',
      lane: 'partner-api',
      title: 'Usage-based API pricing',
      type: 'decision',
      owner: 'ann',
      by: 'ann',
      at: [13, 10],
    },
    {
      id: 'pe-12',
      lane: 'partner-api',
      title: 'Nordline Freight live on the Partner API',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [31, 10],
      goals: ['g-pe-partners'],
      via: [
        [[27, 9], 'in-progress', 'frank'],
        [[19, 14], 'done', 'frank'],
      ],
      planned: { at: [29, 15], by: 'ann' },
    },
    {
      id: 'pe-13',
      lane: 'partner-api',
      title: 'Baltic Cargo live on the Partner API',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [26, 11],
      goals: ['g-pe-partners'],
      via: [
        [[22, 10], 'in-progress', 'frank'],
        [[12, 16], 'done', 'frank'],
      ],
    },
    {
      id: 'pe-14',
      lane: 'partner-api',
      title: 'Alpenroute live on the Partner API',
      type: 'integration',
      owner: 'grace',
      by: 'planner',
      at: [18, 9],
      goals: ['g-pe-partners'],
      via: [
        [[11, 10], 'in-progress', 'grace'],
        [[4, 15], 'done', 'grace'],
      ],
    },
    {
      id: 'pe-15',
      lane: 'partner-api',
      title: 'Port community system link for Rotterdam',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [10, 14],
      goals: ['g-pe-partners'],
    },
  ],
  widgets: [
    { lane: 'carrier-marketplace' },
    { lane: 'partner-api', goal: 'g-pe-partners' },
    { kind: 'burndown', lane: 'partner-api', goal: 'g-pe-partners' },
  ],
  relations: [
    ['pe-r1', 'blocks', 'pe-5', 'pe-1', [24, 11], 'ann'],
    ['pe-r2', 'needs', 'pe-1', 'pe-3', [31, 15], 'frank'],
    ['pe-r3', 'needs', 'pe-2', 'pe-3', [28, 9], 'grace'],
    ['pe-r4', 'relates-to', 'pe-8', 'pe-7', [22, 13], 'grace'],
    ['pe-r5', 'needs', 'pe-10', 'pe-9', [18, 16], 'planner'],
    ['pe-r6', 'blocks', 'pe-6', 'pe-1', [16, 9], 'planner'],
  ],
};

const QUARTERS: ColumnSeed[] = [
  { id: 'q1', name: 'Q1 2027', color: 'slate' },
  { id: 'q2', name: 'Q2 2027', color: 'blue' },
  { id: 'q3', name: 'Q3 2027', color: 'teal' },
  { id: 'q4', name: 'Q4 2027', color: 'green' },
];

const NETWORK_FLEET: BoardSeed = {
  id: 'network-fleet',
  title: 'Network & Fleet Modernisation',
  description: 'Vehicles, depots and routes: the physical network we run in 2027. Restricted to its named editors.',
  area: 'operations',
  admin: 'bob',
  editors: ['carol'],
  roster: ['bob', 'carol', 'dana'],
  setup: [41, 11],
  columns: QUARTERS,
  lanes: [
    {
      id: 'electrification',
      title: 'Fleet electrification',
      goals: [{ id: 'g-nf-electric', title: '40 % electric vans', target: { current: 18, target: 40, unit: '%' } }],
    },
    {
      id: 'automation',
      title: 'Warehouse automation',
      goals: [
        { id: 'g-nf-pick', title: 'Pick rate up by 30 %', target: { current: 8, target: 30, unit: '%' } },
        { id: 'g-nf-shortlist', title: 'Automation vendor shortlist agreed', achieved: { at: [10, 15], by: 'bob' } },
      ],
    },
    {
      id: 'routing',
      title: 'Route optimisation',
      goals: [{ id: 'g-nf-fuel', title: 'Fuel use down by 12 %', target: { current: 3, target: 12, unit: '%' } }],
    },
  ],
  cards: [
    {
      id: 'nf-1',
      lane: 'electrification',
      col: 'q1',
      title: 'Electrify the last-mile van fleet, phase 1',
      type: 'migration',
      prio: 1,
      owner: 'bob',
      by: 'bob',
      at: [39, 9],
      text: 'Replace 120 diesel vans in the Randstad depots.',
      goals: ['g-nf-electric'],
      via: [[[32, 10], 'in-progress', 'bob']],
    },
    {
      id: 'nf-2',
      lane: 'electrification',
      col: 'q2',
      title: 'Charging infrastructure at 12 depots',
      type: 'integration',
      owner: 'carol',
      by: 'carol',
      at: [36, 13],
      goals: ['g-nf-electric'],
      via: [[[25, 14], 'in-progress', 'carol']],
    },
    {
      id: 'nf-3',
      lane: 'electrification',
      col: 'q1',
      title: 'Battery supply shortage',
      type: 'risk',
      status: 'blocked',
      prio: 1,
      owner: 'bob',
      by: 'carol',
      at: [24, 10],
      text: 'Delivery of the first 40 vans slips by roughly eight weeks.',
      notes: [[[7, 14], 'bob', 'Second supplier approached; answer expected next week.']],
    },
    {
      id: 'nf-4',
      lane: 'electrification',
      col: 'q1',
      title: 'Decide telematics vendor',
      type: 'decision',
      status: 'blocked',
      prio: 1,
      owner: 'bob',
      by: 'bob',
      at: [34, 11],
      text: 'One vendor for tracking, driver behaviour and charging data across the whole fleet.',
      notes: [[[6, 10], 'carol', 'Two bids remain; waiting for the security review of the second.']],
    },
    {
      id: 'nf-5',
      lane: 'electrification',
      col: 'q3',
      title: 'Driver training for electric vans',
      type: 'capability',
      owner: 'carol',
      by: 'carol',
      at: [21, 13],
    },
    {
      id: 'nf-6',
      lane: 'automation',
      col: 'q2',
      title: 'Warehouse robotics pilot at Venlo',
      type: 'capability',
      owner: 'bob',
      by: 'bob',
      at: [35, 15],
      goals: ['g-nf-pick'],
      via: [[[22, 9], 'in-progress', 'carol']],
    },
    {
      id: 'nf-7',
      lane: 'automation',
      col: 'q1',
      title: 'Automation vendor shortlist',
      type: 'decision',
      owner: 'bob',
      by: 'bob',
      at: [38, 10],
      via: [
        [[30, 11], 'in-progress', 'bob'],
        [[10, 15], 'done', 'bob'],
      ],
    },
    {
      id: 'nf-8',
      lane: 'automation',
      col: 'q2',
      title: 'Warehouse management system upgrade',
      type: 'migration',
      status: 'needs-decision',
      owner: 'carol',
      by: 'carol',
      at: [26, 16],
      text: 'Upgrade in place, or move to the vendor that comes with the robotics?',
      goals: ['g-nf-pick'],
    },
    {
      id: 'nf-9',
      lane: 'automation',
      col: 'q3',
      title: 'Pick-path optimisation rollout',
      type: 'capability',
      owner: 'carol',
      by: 'carol',
      at: [19, 9],
      goals: ['g-nf-pick'],
    },
    {
      id: 'nf-10',
      lane: 'automation',
      col: 'q3',
      title: 'Safety certification of autonomous carts',
      type: 'risk',
      owner: 'bob',
      by: 'planner',
      at: [15, 13],
    },
    {
      id: 'nf-11',
      lane: 'routing',
      col: 'q2',
      title: 'Dynamic route planning engine',
      type: 'capability',
      prio: 2,
      owner: 'bob',
      by: 'bob',
      at: [33, 9],
      goals: ['g-nf-fuel'],
      via: [
        [[20, 11], 'in-progress', 'carol'],
        [[6, 10], 'done', 'carol'],
      ],
    },
    {
      id: 'nf-12',
      lane: 'routing',
      col: 'q1',
      title: 'Live traffic and weather data',
      type: 'integration',
      owner: 'carol',
      by: 'carol',
      at: [31, 14],
      goals: ['g-nf-fuel'],
      via: [
        [[23, 10], 'in-progress', 'carol'],
        [[9, 11], 'done', 'carol'],
      ],
    },
    {
      id: 'nf-13',
      lane: 'routing',
      col: 'q4',
      title: 'Fuel card and consumption reporting',
      type: 'integration',
      owner: 'carol',
      by: 'carol',
      at: [16, 15],
      goals: ['g-nf-fuel'],
      via: [
        [[12, 10], 'in-progress', 'carol'],
        [[2, 15], 'done', 'carol'],
      ],
    },
    {
      id: 'nf-14',
      lane: 'routing',
      col: 'q4',
      title: 'Driver app for route changes',
      type: 'capability',
      owner: 'bob',
      by: 'bob',
      at: [14, 10],
    },
    {
      id: 'nf-15',
      lane: 'routing',
      col: 'q3',
      title: 'Route planning live in the Antwerp depot',
      type: 'capability',
      owner: 'carol',
      by: 'carol',
      at: [19, 10],
      goals: ['g-nf-fuel'],
      via: [
        [[14, 9], 'in-progress', 'carol'],
        [[5, 11], 'done', 'carol'],
      ],
    },
  ],
  widgets: [{ lane: 'routing' }],
  relations: [
    ['nf-r1', 'blocks', 'nf-3', 'nf-1', [23, 11], 'bob'],
    ['nf-r2', 'needs', 'nf-1', 'nf-2', [33, 16], 'carol'],
    ['nf-r3', 'blocks', 'nf-8', 'nf-6', [25, 10], 'carol'],
    ['nf-r4', 'needs', 'nf-9', 'nf-6', [18, 14], 'carol'],
    ['nf-r5', 'relates-to', 'nf-12', 'nf-11', [22, 13], 'carol'],
    ['nf-r6', 'needs', 'nf-4', 'nf-12', [13, 9], 'planner'],
  ],
};

const EXPLORE_COMMIT_DELIVER: ColumnSeed[] = [
  { id: 'explore', name: 'Explore', icon: 'Compass', color: 'violet' },
  { id: 'commit', name: 'Commit', icon: 'Target', color: 'blue' },
  { id: 'deliver', name: 'Deliver', icon: 'Rocket', color: 'green' },
];

const DATA_PLATFORM: BoardSeed = {
  id: 'data-platform',
  title: 'Data & Platform',
  description: 'The shared foundations: data, identity and the move out of our own data centres.',
  area: 'technology',
  admin: 'dana',
  roster: ['dana', 'frank', 'grace'],
  setup: [41, 12],
  columns: EXPLORE_COMMIT_DELIVER,
  lanes: [
    {
      id: 'data',
      title: 'Data platform',
      goals: [
        { id: 'g-dp-domains', title: 'Domains on the platform', target: { current: 4, target: 9, unit: 'of 9' } },
      ],
    },
    {
      id: 'identity',
      title: 'Identity & access',
      goals: [
        {
          id: 'g-dp-sso',
          title: 'Single sign-on for customer-facing apps',
          target: { current: 2, target: 6, unit: 'apps' },
        },
        { id: 'g-dp-roles', title: 'Partner role model agreed', achieved: { at: [13, 14], by: 'dana' } },
      ],
    },
    {
      id: 'cloud',
      title: 'Cloud migration',
      goals: [
        {
          id: 'g-dp-exit',
          title: 'Data centre exit: workloads migrated',
          target: { current: 35, target: 100, unit: '%' },
        },
      ],
    },
  ],
  cards: [
    {
      id: 'dp-1',
      lane: 'data',
      col: 'commit',
      title: 'Real-time tracking events',
      type: 'capability',
      prio: 1,
      owner: 'dana',
      by: 'dana',
      at: [37, 10],
      text: 'A single event stream of vehicle and shipment positions that products can subscribe to.',
      goals: ['g-dp-domains'],
    },
    {
      id: 'dp-2',
      lane: 'data',
      col: 'deliver',
      title: 'Shipment data lakehouse',
      type: 'capability',
      owner: 'dana',
      by: 'dana',
      at: [40, 13],
      goals: ['g-dp-domains'],
      via: [
        [[34, 9], 'in-progress', 'dana'],
        [[11, 15], 'done', 'dana'],
      ],
    },
    {
      id: 'dp-3',
      lane: 'data',
      col: 'commit',
      title: 'Data quality rules for master data',
      type: 'capability',
      owner: 'grace',
      by: 'grace',
      at: [28, 14],
      via: [[[17, 10], 'in-progress', 'grace']],
    },
    {
      id: 'dp-4',
      lane: 'data',
      col: 'explore',
      title: 'Ingest telematics feeds',
      type: 'integration',
      owner: 'dana',
      by: 'planner',
      at: [27, 11],
    },
    {
      id: 'dp-5',
      lane: 'data',
      col: 'explore',
      title: 'Data retention and deletion policy',
      type: 'decision',
      status: 'needs-decision',
      owner: 'dana',
      by: 'dana',
      at: [22, 15],
      text: 'How long do we keep position data and customer documents, and who decides exceptions?',
    },
    {
      // The source of a clone on Partner Ecosystem; deleted on day 11, which leaves the clone as a placeholder.
      id: 'dp-6',
      lane: 'data',
      col: 'explore',
      title: 'Legacy CRM export feed',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [29, 16],
    },
    {
      id: 'dp-7',
      lane: 'identity',
      col: 'commit',
      title: 'Single customer identity',
      type: 'capability',
      status: 'in-progress',
      prio: 1,
      owner: 'dana',
      by: 'dana',
      at: [39, 14],
      text: 'One customer record and login across portal, app, partner API and support.',
      goals: ['g-dp-sso'],
      notes: [
        [
          [14, 11],
          'frank',
          'Customer Experience and Partner Ecosystem both depend on this; shown on their boards as clones.',
        ],
      ],
    },
    {
      id: 'dp-8',
      lane: 'identity',
      col: 'deliver',
      title: 'Single sign-on for customer apps',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [31, 9],
      goals: ['g-dp-sso'],
      via: [[[21, 14], 'in-progress', 'grace']],
    },
    {
      id: 'dp-9',
      lane: 'identity',
      col: 'explore',
      title: 'Retire legacy customer logins',
      type: 'migration',
      owner: 'grace',
      by: 'grace',
      at: [18, 13],
      goals: ['g-dp-sso'],
    },
    {
      id: 'dp-10',
      lane: 'identity',
      col: 'commit',
      title: 'Role model for partner access',
      type: 'decision',
      owner: 'dana',
      by: 'dana',
      at: [35, 11],
      via: [
        [[28, 10], 'in-progress', 'dana'],
        [[13, 14], 'done', 'dana'],
      ],
    },
    {
      id: 'dp-11',
      lane: 'cloud',
      col: 'deliver',
      title: 'Migrate TMS to the cloud',
      type: 'migration',
      prio: 1,
      owner: 'dana',
      by: 'dana',
      at: [38, 9],
      text: 'The transport management system moves first; it is the largest workload in the data centre.',
      goals: ['g-dp-exit'],
      via: [[[29, 13], 'in-progress', 'dana']],
    },
    {
      id: 'dp-12',
      lane: 'cloud',
      col: 'commit',
      title: 'Data centre exit plan',
      type: 'decision',
      status: 'done',
      owner: 'dana',
      by: 'dana',
      at: [40, 15],
    },
    {
      id: 'dp-13',
      lane: 'cloud',
      col: 'commit',
      title: 'Network connectivity between depots and cloud',
      type: 'integration',
      status: 'blocked',
      owner: 'dana',
      by: 'planner',
      at: [26, 9],
      text: 'The carrier contract for redundant lines is not signed; depot cut-overs wait on it.',
      goals: ['g-dp-exit'],
    },
    {
      id: 'dp-14',
      lane: 'cloud',
      col: 'explore',
      title: 'Cloud cost guardrails',
      type: 'risk',
      owner: 'dana',
      by: 'grace',
      at: [15, 11],
    },
    {
      id: 'dp-15',
      lane: 'cloud',
      col: 'explore',
      title: 'Disaster recovery on the new platform',
      type: 'capability',
      owner: 'grace',
      by: 'grace',
      at: [12, 14],
      goals: ['g-dp-exit'],
    },
    {
      id: 'dp-16',
      lane: 'data',
      col: 'deliver',
      title: 'Billing domain on the platform',
      type: 'migration',
      owner: 'dana',
      by: 'dana',
      at: [33, 9],
      goals: ['g-dp-domains'],
      via: [
        [[30, 10], 'in-progress', 'dana'],
        [[24, 14], 'done', 'dana'],
      ],
    },
    {
      id: 'dp-17',
      lane: 'data',
      col: 'deliver',
      title: 'Warehouse domain on the platform',
      type: 'migration',
      owner: 'grace',
      by: 'dana',
      at: [30, 10],
      goals: ['g-dp-domains'],
      via: [
        [[25, 9], 'in-progress', 'grace'],
        [[15, 16], 'done', 'grace'],
      ],
    },
  ],
  widgets: [{ lane: 'data', goal: 'g-dp-domains', weeks: 6 }],
  relations: [
    ['dp-r1', 'needs', 'dp-1', 'dp-4', [26, 10], 'dana'],
    ['dp-r2', 'needs', 'dp-9', 'dp-8', [17, 15], 'grace'],
    ['dp-r3', 'blocks', 'dp-13', 'dp-11', [25, 11], 'planner'],
    ['dp-r4', 'relates-to', 'dp-5', 'dp-2', [21, 9], 'dana'],
    ['dp-r5', 'blocks', 'dp-7', 'dp-9', [16, 13], 'dana'],
  ],
};

const FINANCE_RISK: BoardSeed = {
  id: 'finance-risk',
  title: 'Finance, Risk & Compliance',
  description: 'Reporting, resilience and cost insight that the supervisory board asks about.',
  area: 'finance-risk',
  admin: 'erik',
  roster: ['erik', 'dana', 'frank', 'grace'],
  setup: [41, 13],
  columns: [],
  lanes: [
    {
      id: 'csrd',
      title: 'CSRD reporting',
      goals: [{ id: 'g-fr-csrd', title: 'First CSRD report filed for FY2027' }],
    },
    {
      id: 'cyber',
      title: 'Cyber resilience (NIS2)',
      goals: [
        { id: 'g-fr-nis2', title: 'NIS2 controls in place', target: { current: 31, target: 60, unit: 'controls' } },
        { id: 'g-fr-gap', title: 'NIS2 gap assessment complete', achieved: { at: [19, 11], by: 'erik' } },
      ],
    },
    {
      id: 'cost',
      title: 'Cost transparency',
      goals: [
        {
          id: 'g-fr-cost',
          title: 'Cost per shipment per business unit',
          target: { current: 1, target: 4, unit: 'units' },
        },
      ],
    },
  ],
  cards: [
    {
      id: 'fr-1',
      lane: 'csrd',
      title: 'Emissions data collection across depots',
      type: 'capability',
      owner: 'erik',
      by: 'erik',
      at: [38, 11],
      goals: ['g-fr-csrd'],
      via: [[[30, 14], 'in-progress', 'erik']],
    },
    {
      id: 'fr-2',
      lane: 'csrd',
      title: 'Select CSRD reporting tool',
      type: 'decision',
      owner: 'erik',
      by: 'erik',
      at: [40, 10],
      via: [
        [[33, 9], 'in-progress', 'erik'],
        [[24, 15], 'done', 'erik'],
      ],
    },
    {
      id: 'fr-3',
      lane: 'csrd',
      title: 'Scope 3 supplier emissions',
      type: 'risk',
      status: 'needs-decision',
      prio: 2,
      owner: 'erik',
      by: 'frank',
      at: [23, 13],
      text: 'Most subcontracted carriers cannot yet report emissions; accept estimates for the first year?',
      goals: ['g-fr-csrd'],
    },
    {
      id: 'fr-4',
      lane: 'csrd',
      title: 'Fuel and charging data into the reporting tool',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [20, 10],
      goals: ['g-fr-csrd'],
    },
    {
      id: 'fr-5',
      lane: 'cyber',
      title: 'NIS2 gap assessment',
      type: 'capability',
      owner: 'erik',
      by: 'erik',
      at: [39, 15],
      via: [
        [[31, 11], 'in-progress', 'erik'],
        [[19, 11], 'done', 'erik'],
      ],
    },
    {
      id: 'fr-6',
      lane: 'cyber',
      title: 'Incident response plan and exercise',
      type: 'capability',
      owner: 'erik',
      by: 'erik',
      at: [27, 9],
      goals: ['g-fr-nis2'],
      via: [
        [[14, 13], 'in-progress', 'erik'],
        [[6, 14], 'done', 'erik'],
      ],
      planned: { at: [24, 15], by: 'erik' },
    },
    {
      id: 'fr-7',
      lane: 'cyber',
      title: 'Ransomware exposure of depot systems',
      type: 'risk',
      status: 'blocked',
      prio: 1,
      owner: 'erik',
      by: 'planner',
      at: [16, 14],
      text: 'Depot systems run end-of-life software; replacing it depends on the cloud connectivity work.',
      goals: ['g-fr-nis2'],
    },
    {
      id: 'fr-8',
      lane: 'cyber',
      title: 'Security monitoring across cloud and depots',
      type: 'integration',
      owner: 'grace',
      by: 'grace',
      at: [12, 11],
      goals: ['g-fr-nis2'],
      via: [
        [[5, 10], 'in-progress', 'erik'],
        [[1, 11], 'done', 'erik'],
      ],
    },
    {
      id: 'fr-9',
      lane: 'cost',
      title: 'Cost per shipment model',
      type: 'capability',
      prio: 2,
      owner: 'erik',
      by: 'erik',
      at: [36, 10],
      goals: ['g-fr-cost'],
      via: [[[25, 9], 'in-progress', 'erik']],
    },
    {
      id: 'fr-10',
      lane: 'cost',
      title: 'Fuel-cost transparency per route',
      type: 'integration',
      owner: 'frank',
      by: 'frank',
      at: [21, 14],
      goals: ['g-fr-cost'],
    },
    {
      id: 'fr-11',
      lane: 'cost',
      title: 'Replace spreadsheet-based budgeting',
      type: 'migration',
      owner: 'erik',
      by: 'erik',
      at: [17, 13],
    },
    {
      id: 'fr-12',
      lane: 'cost',
      title: 'Cost allocation to business units',
      type: 'decision',
      status: 'needs-decision',
      owner: 'erik',
      by: 'erik',
      at: [13, 9],
      goals: ['g-fr-cost'],
    },
    {
      id: 'fr-13',
      lane: 'cyber',
      title: 'Access reviews for depot systems',
      type: 'risk',
      owner: 'erik',
      by: 'erik',
      at: [30, 10],
      goals: ['g-fr-nis2'],
      via: [
        [[26, 9], 'in-progress', 'erik'],
        [[17, 15], 'done', 'erik'],
      ],
      planned: { at: [24, 15], by: 'erik' },
    },
    {
      id: 'fr-14',
      lane: 'cyber',
      title: 'Security clauses in supplier contracts',
      type: 'decision',
      owner: 'erik',
      by: 'erik',
      at: [24, 11],
      goals: ['g-fr-nis2'],
      via: [
        [[20, 10], 'in-progress', 'erik'],
        [[10, 14], 'done', 'erik'],
      ],
      planned: { at: [24, 15], by: 'erik' },
    },
    {
      id: 'fr-15',
      lane: 'cyber',
      title: 'Restore test for core systems',
      type: 'risk',
      owner: 'erik',
      by: 'planner',
      at: [13, 9],
      goals: ['g-fr-nis2'],
      via: [
        [[9, 10], 'in-progress', 'erik'],
        [[2, 16], 'done', 'erik'],
      ],
    },
  ],
  widgets: [
    { lane: 'cyber', goal: 'g-fr-nis2' },
    { kind: 'burndown', lane: 'cyber', goal: 'g-fr-nis2', weeks: 2 },
  ],
  relations: [
    ['fr-r1', 'relates-to', 'fr-3', 'fr-1', [22, 10], 'frank'],
    ['fr-r2', 'relates-to', 'fr-7', 'fr-6', [15, 11], 'planner'],
    ['fr-r3', 'blocks', 'fr-12', 'fr-9', [12, 15], 'erik'],
    ['fr-r4', 'needs', 'fr-4', 'fr-1', [19, 9], 'grace'],
    ['fr-r5', 'needs', 'fr-8', 'fr-6', [11, 10], 'grace'],
  ],
};

export const BOARDS: readonly BoardSeed[] = [
  CUSTOMER_EXPERIENCE,
  PARTNER_ECOSYSTEM,
  NETWORK_FLEET,
  DATA_PLATFORM,
  FINANCE_RISK,
];

/** The story map beside Customer Experience: columns feed that board's lanes. */
export const STORY_MAP = {
  id: 'customer-experience-map',
  title: 'Customer Experience 2027: story map',
  main: 'customer-experience',
  admin: 'ann' as PersonKey,
  roster: ['ann', 'frank', 'grace'] as PersonKey[],
  setup: [40, 14] as At,
  columns: [
    { id: 'start', name: 'Get started', lane: 'onboarding' },
    { id: 'track', name: 'Follow the shipment', lane: 'visibility' },
    { id: 'stay', name: 'Stay happy', lane: 'satisfaction' },
  ],
  /** Slot rows are counted from the top; the slice line sits below row 1, so row 0 is released. */
  stories: [
    { id: 'sm-1', title: 'Self-service account set-up', col: 'start', slot: 0, by: 'ann' as Key, at: [39, 9] as At },
    {
      id: 'sm-2',
      title: 'Quote-to-booking in one flow',
      col: 'start',
      slot: 1,
      by: 'frank' as Key,
      at: [38, 15] as At,
    },
    {
      id: 'sm-3',
      title: 'Credit limit visible to the customer',
      col: 'start',
      slot: 2,
      by: 'grace' as Key,
      at: [37, 11] as At,
    },
    {
      id: 'sm-4',
      title: 'Shipment status without calling us',
      col: 'track',
      slot: 0,
      by: 'frank' as Key,
      at: [38, 10] as At,
    },
    {
      id: 'sm-5',
      title: 'Exception alerts with a proposed fix',
      col: 'track',
      slot: 1,
      by: 'grace' as Key,
      at: [36, 14] as At,
    },
    { id: 'sm-6', title: 'Claims handled online', col: 'stay', slot: 1, by: 'ann' as Key, at: [35, 9] as At },
  ],
  slice: 1,
  release: [6, 14] as At,
  releasedBy: 'ann' as Key,
};

export interface LinkSeed {
  id: Id;
  type: 'blocks' | 'needs' | 'relates-to';
  from: readonly [board: Id, card: Id];
  to: readonly [board: Id, card: Id];
  at: At;
  by: Key;
  /** Stays asked: the consenting board has not answered. Every other link is approved by that board's admin an hour on. */
  pending?: true;
  /** Refused by the consenting board's admin at this time. */
  refused?: { at: At; by: Key };
}

/** Cross-board links between all four areas, the blocked chain, a pending link into network-fleet and a rejected one. */
export const LINKS: readonly LinkSeed[] = [
  {
    id: 'l-telematics-events',
    type: 'blocks',
    from: ['network-fleet', 'nf-4'],
    to: ['data-platform', 'dp-1'],
    at: [32, 10],
    by: 'bob',
  },
  {
    id: 'l-events-portal',
    type: 'blocks',
    from: ['data-platform', 'dp-1'],
    to: ['customer-experience', 'ce-6'],
    at: [31, 11],
    by: 'dana',
  },
  {
    id: 'l-identity-devportal',
    type: 'blocks',
    from: ['data-platform', 'dp-7'],
    to: ['partner-ecosystem', 'pe-8'],
    at: [24, 10],
    by: 'dana',
  },
  {
    id: 'l-charging-reporting',
    type: 'relates-to',
    from: ['network-fleet', 'nf-2'],
    to: ['finance-risk', 'fr-4'],
    at: [18, 11],
    by: 'grace',
  },
  {
    id: 'l-tms-routing',
    type: 'blocks',
    from: ['data-platform', 'dp-11'],
    to: ['network-fleet', 'nf-11'],
    at: [19, 14],
    by: 'dana',
  },
  {
    id: 'l-booking-sso',
    type: 'needs',
    from: ['partner-ecosystem', 'pe-3'],
    to: ['data-platform', 'dp-8'],
    at: [17, 9],
    by: 'grace',
  },
  {
    id: 'l-cost-pricing',
    type: 'needs',
    from: ['finance-risk', 'fr-9'],
    to: ['partner-ecosystem', 'pe-5'],
    at: [15, 15],
    by: 'erik',
  },
  {
    id: 'l-network-robotics',
    type: 'blocks',
    from: ['data-platform', 'dp-13'],
    to: ['network-fleet', 'nf-6'],
    at: [14, 10],
    by: 'dana',
  },
  {
    id: 'l-ransomware-network',
    type: 'needs',
    from: ['finance-risk', 'fr-7'],
    to: ['data-platform', 'dp-13'],
    at: [13, 13],
    by: 'erik',
  },
  {
    id: 'l-fuelcost-routing',
    type: 'relates-to',
    from: ['finance-risk', 'fr-10'],
    to: ['network-fleet', 'nf-11'],
    at: [9, 10],
    by: 'frank',
    pending: true,
  },
  {
    id: 'l-allocation-fuelcard',
    type: 'needs',
    from: ['finance-risk', 'fr-12'],
    to: ['network-fleet', 'nf-13'],
    at: [11, 14],
    by: 'erik',
    refused: { at: [10, 9], by: 'bob' },
  },
];

/** Linked clones: the host board and the lane they sit in. */
export const CLONES = [
  {
    id: 'k-identity-ce',
    host: 'customer-experience',
    lane: 'onboarding',
    zone: 'now',
    of: ['data-platform', 'dp-7'],
    at: [20, 10],
    by: 'ann' as Key,
  },
  {
    id: 'k-identity-pe',
    host: 'partner-ecosystem',
    lane: 'partner-api',
    zone: null,
    of: ['data-platform', 'dp-7'],
    at: [20, 11],
    by: 'ann' as Key,
  },
  {
    id: 'k-crm-pe',
    host: 'partner-ecosystem',
    lane: 'partner-api',
    zone: null,
    of: ['data-platform', 'dp-6'],
    at: [28, 9],
    by: 'frank' as Key,
  },
] as const;

/** Deleted on its owning board, so its clone is a placeholder. */
export const DELETED = { board: 'data-platform', card: 'dp-6', at: [11, 10] as At, by: 'dana' as Key };
/** Moved from Customer Experience to Partner Ecosystem: deleted and re-created until the move command exists. */
export const MOVED = { from: 'customer-experience', card: 'ce-moved', at: [30, 11] as At, by: 'ann' as Key };

export const SANDBOX_BOARD = {
  id: 'sandbox-board',
  title: 'Practice board',
  cards: [
    { id: 'sb-1', title: 'Try dragging this card to another lane' },
    { id: 'sb-2', title: 'Flip a card to see its back' },
  ],
};
