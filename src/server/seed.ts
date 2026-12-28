import { isOrgAdmin } from '../shared/accounts';
import type { BoardTypeId } from '../shared/boardTypes/api';
import { BRAINSTORM_TYPE, IDEAS_LANE } from '../shared/brainstorm';
import { DEFAULT_CANVAS_ID } from '../shared/canvas';
import { isClosedStatus } from '../shared/derive';
import { minLaneHeight } from '../shared/layout';
import type { Actor, Board, Card, Command, Id, OwnerRef, Priority, ValueCard } from '../shared/types';
import type { BoardStore } from './store';

/**
 * The demo board: shaped like the crisis board that inspired the product (lanes opened by goals, Must do /
 * Nice-to-have, most work done and a few cards that need the room). Everything is written through `store.apply`, so
 * the change log is real: every change carries a person, an agent asked by a person, or an agent acting on its own.
 */
export interface SeedOptions {
  boardId: Id;
  title?: string;
  /** Generate this many cards over 10 lanes (the performance board) instead of the hand-written demo. */
  cards?: number;
  /**
   * With `cards`: enable the `risk` card type on the board (version of the loaded type) and give every risk card a score,
   * so the performance boards carry scored risk cards. The store must hold the loaded type registry.
   */
  riskCodeType?: string;
  /** The canvas to create the board on (default: the default canvas). It must exist. */
  canvasId?: Id;
  /**
   * With `cards`: the board type. `brainstorm` seeds that many stickies in a grid on its one lane (no columns, value
   * cards, relations or check-in), the lane grown to hold them; the default is the main board above.
   */
  type?: BoardTypeId;
}

const PEOPLE = [
  { id: 'p-dylan', name: 'Dylan van Iersel', initials: 'DV' },
  { id: 'p-sanne', name: 'Sanne de Vries', initials: 'SV' },
  { id: 'p-ahmed', name: 'Ahmed Benali', initials: 'AB' },
  { id: 'p-lotte', name: 'Lotte Jansen', initials: 'LJ' },
];

const ACTORS = {
  dylan: { kind: 'person', personId: 'p-dylan' },
  sanne: { kind: 'person', personId: 'p-sanne' },
  ahmed: { kind: 'person', personId: 'p-ahmed' },
  lotte: { kind: 'person', personId: 'p-lotte' },
  migrationForSanne: { kind: 'agent', agentId: 'migration-agent', initiative: 'request', onBehalfOf: 'p-sanne' },
  feedsForDylan: { kind: 'agent', agentId: 'feeds-bot', initiative: 'request', onBehalfOf: 'p-dylan' },
  research: { kind: 'agent', agentId: 'research-agent', initiative: 'self' },
  monitor: { kind: 'agent', agentId: 'monitor-agent', initiative: 'self' },
} satisfies Record<string, Actor>;
type By = keyof typeof ACTORS;
const ACTOR_KEYS = Object.keys(ACTORS) as By[];

const ZONES = [
  { id: 'must', name: 'Must do', x: 0, width: 1000 },
  { id: 'nice', name: 'Nice-to-have', x: 1000, width: 500 },
];
const CONTENT_WIDTH = 1500;

interface LaneSpec {
  id: Id;
  title: string;
  goals: { id: Id; title: string; target?: ValueCard['target'] }[];
}
interface CardSpec {
  id: Id;
  lane: Id;
  zone: 'must' | 'nice';
  title: string;
  status: Id;
  type?: Id;
  typeData?: Card['typeData'];
  priority?: Priority;
  owner?: OwnerRef;
  by: By;
  description?: string;
}
interface RelationSpec {
  type: 'blocks' | 'needs' | 'relates-to';
  from: Id;
  to: Id;
}
interface Plan {
  lanes: LaneSpec[];
  cards: CardSpec[];
  relations: RelationSpec[];
  notes: { card: Id; text: string; by: By }[];
}

const person = (id: Id): OwnerRef => ({ kind: 'person', id });
const agent = (id: Id): OwnerRef => ({ kind: 'agent', id });

const DEMO: Plan = {
  lanes: [
    {
      id: 'checkout',
      title: 'Customers can pay again',
      goals: [
        {
          id: 'g-checkout',
          title: 'Checkout success rate back above 99%',
          target: { current: 97.6, target: 99, unit: '%' },
        },
      ],
    },
    {
      id: 'orders',
      title: 'Restore order data',
      goals: [
        {
          id: 'g-orders',
          title: 'Every order since the outage reconciled',
          target: { current: 18400, target: 21000, unit: 'orders' },
        },
      ],
    },
    {
      id: 'partners',
      title: 'Partner integrations',
      goals: [
        {
          id: 'g-partners',
          title: 'Top partners live on the new gateway',
          target: { current: 3, target: 5, unit: 'partners' },
        },
      ],
    },
    {
      id: 'comms',
      title: 'Customer communication',
      goals: [{ id: 'g-comms', title: 'Every affected customer informed' }],
    },
    {
      id: 'infra',
      title: 'Infrastructure hardening',
      goals: [
        { id: 'g-infra-spof', title: 'No single point of failure in the payment path' },
        { id: 'g-infra-failover', title: 'Failover tested in production' },
      ],
    },
    {
      id: 'compliance',
      title: 'Fraud and compliance',
      goals: [{ id: 'g-compliance', title: 'Regulator report filed on time' }],
    },
    {
      id: 'support',
      title: 'Support backlog',
      goals: [
        {
          id: 'g-support',
          title: 'Every outage ticket answered',
          target: { current: 1450, target: 1800, unit: 'tickets' },
        },
      ],
    },
    {
      id: 'learning',
      title: 'Post-incident learning',
      goals: [{ id: 'g-learning', title: 'Post-mortem shared with the whole company' }],
    },
  ],
  cards: [
    {
      id: 'c-checkout-1',
      lane: 'checkout',
      zone: 'must',
      title: 'Roll back gateway config',
      status: 'done',
      type: 'migration',
      priority: 1,
      owner: person('p-ahmed'),
      by: 'ahmed',
    },
    {
      id: 'c-checkout-2',
      lane: 'checkout',
      zone: 'must',
      title: 'Re-enable card payments',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: person('p-ahmed'),
      by: 'ahmed',
    },
    {
      id: 'c-checkout-3',
      lane: 'checkout',
      zone: 'must',
      title: 'Re-enable iDEAL',
      status: 'in-progress',
      type: 'integration',
      priority: 1,
      owner: agent('migration-agent'),
      by: 'migrationForSanne',
      description: 'Waiting for the acquirer to whitelist the new IP range.',
    },
    {
      id: 'c-checkout-4',
      lane: 'checkout',
      zone: 'must',
      title: 'Retry queue for failed payments',
      status: 'done',
      type: 'capability',
      priority: 2,
      owner: person('p-sanne'),
      by: 'sanne',
    },
    {
      id: 'c-checkout-5',
      lane: 'checkout',
      zone: 'nice',
      title: 'Checkout latency dashboard',
      status: 'done',
      type: 'capability',
      owner: agent('monitor-agent'),
      by: 'monitor',
    },
    {
      id: 'c-orders-1',
      lane: 'orders',
      zone: 'must',
      title: 'Replay order events from Kafka',
      status: 'done',
      type: 'migration',
      priority: 1,
      owner: person('p-sanne'),
      by: 'sanne',
    },
    {
      id: 'c-orders-2',
      lane: 'orders',
      zone: 'must',
      title: 'Reconcile orders with the bank statement',
      status: 'blocked',
      type: 'migration',
      priority: 1,
      owner: agent('migration-agent'),
      by: 'migrationForSanne',
      description: 'Needs the bank export for the outage window.',
    },
    {
      id: 'c-orders-3',
      lane: 'orders',
      zone: 'must',
      title: 'Fix duplicate order numbers',
      status: 'done',
      type: 'migration',
      priority: 2,
      owner: person('p-ahmed'),
      by: 'ahmed',
    },
    {
      id: 'c-orders-4',
      lane: 'orders',
      zone: 'must',
      title: 'Request bank export',
      status: 'in-progress',
      type: 'decision',
      priority: 1,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-orders-5',
      lane: 'orders',
      zone: 'nice',
      title: 'Archive the broken order snapshots',
      status: 'not-started',
      type: 'migration',
      priority: 4,
      by: 'research',
    },
    {
      id: 'c-partners-1',
      lane: 'partners',
      zone: 'must',
      title: 'Bol.com on the new gateway',
      status: 'done',
      type: 'integration',
      priority: 1,
      owner: person('p-dylan'),
      by: 'dylan',
    },
    {
      id: 'c-partners-2',
      lane: 'partners',
      zone: 'must',
      title: 'Coolblue on the new gateway',
      status: 'done',
      type: 'integration',
      priority: 1,
      owner: person('p-dylan'),
      by: 'dylan',
    },
    {
      id: 'c-partners-3',
      lane: 'partners',
      zone: 'must',
      title: 'Zalando on the new gateway',
      status: 'done',
      type: 'integration',
      priority: 2,
      owner: agent('feeds-bot'),
      by: 'feedsForDylan',
    },
    {
      id: 'c-partners-4',
      lane: 'partners',
      zone: 'must',
      title: 'Wehkamp contract change',
      status: 'needs-decision',
      type: 'decision',
      priority: 2,
      owner: person('p-dylan'),
      by: 'dylan',
      description: 'Wehkamp asks for a new SLA before switching. Accept, or keep them on the old gateway for now?',
    },
    {
      id: 'c-partners-5',
      lane: 'partners',
      zone: 'must',
      title: 'Product feed sync for partners',
      status: 'done',
      type: 'integration',
      priority: 3,
      owner: agent('feeds-bot'),
      by: 'feedsForDylan',
    },
    {
      id: 'c-partners-6',
      lane: 'partners',
      zone: 'nice',
      title: 'Partner status page',
      status: 'not-started',
      type: 'capability',
      priority: 4,
      by: 'research',
    },
    {
      id: 'c-comms-1',
      lane: 'comms',
      zone: 'must',
      title: 'Status page updates',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-comms-2',
      lane: 'comms',
      zone: 'must',
      title: 'Email affected customers',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-comms-3',
      lane: 'comms',
      zone: 'must',
      title: 'Draft customer apology',
      status: 'done',
      type: 'decision',
      priority: 2,
      owner: agent('research-agent'),
      by: 'research',
    },
    {
      id: 'c-comms-4',
      lane: 'comms',
      zone: 'nice',
      title: 'Voucher for affected customers',
      status: 'done',
      type: 'decision',
      priority: 3,
      owner: person('p-dylan'),
      by: 'dylan',
    },
    {
      id: 'c-infra-1',
      lane: 'infra',
      zone: 'must',
      title: 'Second payment gateway region',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: person('p-ahmed'),
      by: 'ahmed',
    },
    {
      id: 'c-infra-2',
      lane: 'infra',
      zone: 'must',
      title: 'Failover drill',
      status: 'blocked',
      type: 'risk',
      priority: 1,
      owner: person('p-ahmed'),
      by: 'ahmed',
      description: 'Cannot run until the second region carries traffic.',
    },
    {
      id: 'c-infra-3',
      lane: 'infra',
      zone: 'must',
      title: 'Database connection pool limits',
      status: 'done',
      type: 'risk',
      priority: 2,
      owner: agent('monitor-agent'),
      by: 'monitor',
    },
    {
      id: 'c-infra-4',
      lane: 'infra',
      zone: 'must',
      title: 'Alert on gateway error rate',
      status: 'done',
      type: 'capability',
      priority: 2,
      owner: agent('monitor-agent'),
      by: 'monitor',
    },
    {
      id: 'c-infra-5',
      lane: 'infra',
      zone: 'nice',
      title: 'Chaos testing in staging',
      status: 'not-started',
      type: 'risk',
      priority: 4,
      by: 'research',
    },
    {
      id: 'c-compliance-1',
      lane: 'compliance',
      zone: 'must',
      title: 'Incident report for the regulator',
      status: 'in-progress',
      type: 'decision',
      priority: 1,
      owner: person('p-sanne'),
      by: 'sanne',
    },
    {
      id: 'c-compliance-2',
      lane: 'compliance',
      zone: 'must',
      title: 'Check payments for fraud during the outage',
      status: 'done',
      type: 'risk',
      priority: 1,
      owner: agent('research-agent'),
      by: 'research',
    },
    {
      id: 'c-compliance-3',
      lane: 'compliance',
      zone: 'must',
      title: 'Data protection assessment',
      status: 'done',
      type: 'decision',
      priority: 2,
      owner: person('p-sanne'),
      by: 'sanne',
    },
    {
      id: 'c-compliance-4',
      lane: 'compliance',
      zone: 'nice',
      title: 'Update the incident runbook',
      status: 'done',
      type: 'capability',
      priority: 3,
      owner: person('p-sanne'),
      by: 'sanne',
    },
    {
      id: 'c-support-1',
      lane: 'support',
      zone: 'must',
      title: 'Canned replies for outage tickets',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-support-2',
      lane: 'support',
      zone: 'must',
      title: 'Refund double charges',
      status: 'done',
      type: 'capability',
      priority: 1,
      owner: agent('feeds-bot'),
      by: 'feedsForDylan',
    },
    {
      id: 'c-support-3',
      lane: 'support',
      zone: 'must',
      title: 'Extra support shifts this week',
      status: 'done',
      type: 'decision',
      priority: 2,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-support-4',
      lane: 'support',
      zone: 'must',
      title: 'Escalated tickets from business customers',
      status: 'in-progress',
      type: 'capability',
      priority: 2,
      owner: person('p-lotte'),
      by: 'lotte',
    },
    {
      id: 'c-support-5',
      lane: 'support',
      zone: 'nice',
      title: 'Ticket tags for the outage',
      status: 'done',
      type: 'capability',
      priority: 4,
      owner: agent('research-agent'),
      by: 'research',
    },
    {
      id: 'c-learning-1',
      lane: 'learning',
      zone: 'must',
      title: 'Incident timeline',
      status: 'done',
      type: 'decision',
      priority: 2,
      owner: agent('research-agent'),
      by: 'research',
    },
    {
      id: 'c-learning-2',
      lane: 'learning',
      zone: 'must',
      title: 'Blameless post-mortem session',
      status: 'done',
      type: 'decision',
      priority: 2,
      owner: person('p-dylan'),
      by: 'dylan',
    },
    {
      id: 'c-learning-3',
      lane: 'learning',
      zone: 'nice',
      title: 'Write-up for the engineering blog',
      status: 'done',
      type: 'decision',
      priority: 4,
      owner: person('p-dylan'),
      by: 'dylan',
    },
  ],
  relations: [
    { type: 'blocks', from: 'c-orders-4', to: 'c-orders-2' },
    { type: 'blocks', from: 'c-infra-1', to: 'c-infra-2' },
    { type: 'blocks', from: 'c-orders-2', to: 'c-compliance-1' },
    { type: 'needs', from: 'c-checkout-1', to: 'c-checkout-2' },
    { type: 'needs', from: 'c-checkout-2', to: 'c-checkout-3' },
    { type: 'needs', from: 'c-orders-1', to: 'c-orders-2' },
    { type: 'needs', from: 'c-partners-5', to: 'c-partners-3' },
    { type: 'needs', from: 'c-learning-1', to: 'c-learning-2' },
    { type: 'relates-to', from: 'c-comms-2', to: 'c-support-1' },
    { type: 'relates-to', from: 'c-support-2', to: 'c-checkout-4' },
    { type: 'relates-to', from: 'c-compliance-2', to: 'c-support-2' },
  ],
  notes: [
    { card: 'c-orders-2', text: 'Waiting for the bank, promised for Thursday', by: 'lotte' },
    { card: 'c-infra-2', text: 'Planned for Saturday night, low traffic', by: 'ahmed' },
    { card: 'c-partners-4', text: 'Legal reviewed the SLA: acceptable with a 6-month term', by: 'research' },
  ],
};

/** Deterministic pseudo-random numbers (mulberry32), so a generated board is the same on every run. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LANE_TOPICS = [
  'Payments',
  'Orders',
  'Partners',
  'Customer communication',
  'Infrastructure',
  'Compliance',
  'Support',
  'Data platform',
  'Mobile app',
  'Learning',
];
const VERBS = ['Migrate', 'Integrate', 'Decide on', 'Harden', 'Monitor', 'Document', 'Test', 'Replace', 'Review'];
const THINGS = [
  'gateway',
  'order feed',
  'refund flow',
  'status page',
  'alerting',
  'database',
  'partner API',
  'runbook',
];
const TYPES = ['integration', 'migration', 'decision', 'capability', 'risk'];

/** `cards` cards over 10 lanes: mostly done, a few that need attention, relations of every type (within a lane or to the next). */
function generated(cards: number): Plan {
  const rnd = random(18);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const lanes: LaneSpec[] = LANE_TOPICS.map((topic, i) => ({
    id: `lane-${i + 1}`,
    title: topic,
    goals: [
      i % 3 === 0
        ? { id: `g-${i + 1}`, title: `${topic} back to normal`, target: { current: 40 + i, target: 100, unit: '%' } }
        : { id: `g-${i + 1}`, title: `${topic} back to normal` },
    ],
  }));
  const specs: CardSpec[] = [];
  for (let n = 0; n < cards; n++) {
    const lane = lanes[n % lanes.length]!.id;
    const r = rnd();
    const status =
      r < 0.7 ? 'done' : r < 0.8 ? 'in-progress' : r < 0.87 ? 'not-started' : r < 0.94 ? 'blocked' : 'needs-decision';
    const by = pick(ACTOR_KEYS);
    const actor: Actor = ACTORS[by];
    const type = pick(TYPES);
    specs.push({
      id: `c-${String(n + 1).padStart(4, '0')}`,
      lane,
      zone: rnd() < 0.7 ? 'must' : 'nice',
      title: `${pick(VERBS)} ${pick(THINGS)} #${n + 1}`,
      status,
      type,
      priority: pick([1, 2, 3, 4, null, null] as const),
      owner: actor.kind === 'person' ? person(actor.personId) : agent(actor.agentId),
      by,
    });
  }
  const relationTypes = ['blocks', 'needs', 'relates-to'] as const;
  const relations: RelationSpec[] = [];
  const seen = new Set<string>();
  for (let i = 0; relations.length < Math.floor(cards / 7) && i < cards * 4; i++) {
    const from = Math.floor(rnd() * cards);
    const to = (from + lanes.length * (1 + Math.floor(rnd() * 3)) + (rnd() < 0.3 ? 1 : 0)) % cards;
    const key = `${from}-${to}`;
    if (from === to || seen.has(key) || seen.has(`${to}-${from}`)) continue;
    seen.add(key);
    relations.push({ type: relationTypes[relations.length % 3]!, from: specs[from]!.id, to: specs[to]!.id });
  }
  return { lanes, cards: specs, relations, notes: [] };
}

/** A deterministic 1-5 score per risk card, spread over every band. */
function riskScore(cardId: Id, version: string): NonNullable<Card['typeData']> {
  const n = Number(cardId.replace(/\D/g, ''));
  return { risk: { v: version, data: { likelihood: (n % 5) + 1, impact: ((n * 3) % 5) + 1 } } };
}

/** The person the demo seed writes as. */
export const SEED_ACTOR: Actor = { kind: 'person', personId: 'p-dylan' };

/**
 * Creates the canvas a demo seed puts its boards on, unless it exists, with every enabled organisation admin of the
 * accounts storage as canvas admin from its creating write (Ruling F-e): the group migration no longer gives a canvas
 * its admins, so without them nobody could arrange it without the override. No accounts yet: no admins.
 */
export async function seedCanvas(store: BoardStore, canvasId: Id): Promise<void> {
  if (store.canvases.has(canvasId)) return;
  const admins = (await store.accounts.listUsers()).filter((u) => isOrgAdmin(u) && !u.disabled).map((u) => u.id);
  await store.canvases.create(canvasId, canvasId, '', SEED_ACTOR, { admins });
}

export async function seedDemo(store: BoardStore, opts: SeedOptions): Promise<Board> {
  if (opts.type === BRAINSTORM_TYPE) return seedBrainstorm(store, opts);
  if (opts.type !== undefined && opts.type !== 'main') throw new Error(`cannot seed a "${opts.type}" board`);
  const plan = opts.cards === undefined ? DEMO : generated(opts.cards);
  // The generated board goes in a batch per lane and author (one log entry each); the demo card by card.
  const bulk = opts.cards !== undefined;
  const id = opts.boardId;
  const riskVersion = bulk ? opts.riskCodeType : undefined;
  await store.canvases.createBoard(
    opts.canvasId ?? DEFAULT_CANVAS_ID,
    id,
    opts.title ?? (bulk ? `Load test (${opts.cards} cards)` : 'Payments outage recovery'),
    ACTORS.dylan,
  );
  const apply = (by: By, command: Command) => store.apply(id, command, ACTORS[by]);
  const applyAll = async (by: By, commands: Command[]) => {
    if (commands.length === 0) return;
    if (bulk) await apply(by, commands.length === 1 ? commands[0]! : { type: 'batch', commands });
    else for (const c of commands) await apply(by, c);
  };

  // The facilitator joins first (the only change someone not yet on the board may make), then sets the board up.
  await apply('dylan', { type: 'config.update', patch: { people: [PEOPLE[0]!] } });
  await apply('dylan', {
    type: 'config.update',
    patch: {
      description: bulk
        ? 'Generated board for the 1,000-card performance check.'
        : 'Recovery after the payment outage: what has to work again, and what needs the room today.',
      people: PEOPLE,
      zones: ZONES,
      layout: { headerWidth: 260, contentWidth: CONTENT_WIDTH },
    },
  });
  if (riskVersion) {
    const types = store.get(id).types.map((t) => (t.id === 'risk' ? { ...t, codeType: 'risk' } : t));
    await apply('dylan', { type: 'config.update', patch: { types } });
  }
  await apply('dylan', {
    type: 'batch',
    commands: plan.lanes.flatMap((lane): Command[] => [
      { type: 'lane.create', lane: { id: lane.id, title: lane.title } },
      ...lane.goals.map(
        (g): Command => ({
          type: 'valueCard.add',
          laneId: lane.id,
          valueCard: { id: g.id, title: g.title, target: g.target ?? null },
        }),
      ),
    ]),
  });

  for (const lane of plan.lanes) {
    const inLane = plan.cards.filter((c) => c.lane === lane.id);
    for (const by of ACTOR_KEYS) {
      const own = inLane.filter((c) => c.by === by);
      await applyAll(
        by,
        own.map((c) => ({
          type: 'card.create',
          card: {
            id: c.id,
            laneId: c.lane,
            zoneId: c.zone,
            title: c.title,
            statusId: c.status,
            typeId: c.type ?? null,
            ...(riskVersion && c.type === 'risk' ? { typeData: riskScore(c.id, riskVersion) } : {}),
            priority: c.priority ?? null,
            owner: c.owner ?? null,
            description: c.description ?? '',
          },
        })),
      );
    }
  }

  // Half the relations are drawn by the facilitator, half found by an agent.
  const relations = plan.relations.map(
    (r, i): Command => ({
      type: 'relation.add',
      relation: { id: `r-${i + 1}`, typeId: r.type, from: r.from, to: r.to },
    }),
  );
  await applyAll(
    'dylan',
    relations.filter((_, i) => i % 2 === 0),
  );
  await applyAll(
    'research',
    relations.filter((_, i) => i % 2 === 1),
  );
  for (const n of plan.notes) await apply(n.by, { type: 'note.add', cardId: n.card, text: n.text });

  // A finished check-in: a card turned done, a blocker annotated, a decision taken, a goal moved, a done lane closed.
  await apply('dylan', { type: 'checkIn.start', id: 'checkin-1', baseline: { kind: 'window', hours: 168 } });
  let board = store.get(id);
  const first = (statusId: Id) => board.cards.find((c) => c.statusId === statusId);
  const working = first('in-progress');
  if (working) await apply('dylan', { type: 'card.setStatus', cardId: working.id, statusId: 'done' });
  const blocked = first('blocked');
  if (blocked) await apply('sanne', { type: 'note.add', cardId: blocked.id, text: 'Escalated in the check-in' });
  const deciding = first('needs-decision');
  if (deciding) {
    await apply('migrationForSanne', { type: 'card.setStatus', cardId: deciding.id, statusId: 'in-progress' });
  }
  const lane0 = board.lanes[0]!;
  const goal = lane0.valueCards.find((v) => v.target);
  if (goal?.target) {
    const { current, target } = goal.target;
    await apply('monitor', {
      type: 'valueCard.update',
      laneId: lane0.id,
      valueCardId: goal.id,
      patch: { target: { ...goal.target, current: Math.min(target, Math.round((current + 1.4) * 10) / 10) } },
    });
  }
  board = store.get(id);
  const done = board.lanes.find((l) => {
    const cards = board.cards.filter((c) => c.laneId === l.id);
    return cards.length > 0 && cards.every((c) => isClosedStatus(board, c.statusId));
  });
  // One lane closes; any other fully done lane stays open, showing "ready to close?".
  for (const v of done?.valueCards ?? []) {
    await apply('dylan', { type: 'valueCard.setAchieved', laneId: done!.id, valueCardId: v.id, achieved: true });
  }
  await apply('dylan', { type: 'checkIn.end' });

  // Agents keep working after the meeting, so "changed since the last check-in" has something to show (a generated
  // board keeps exactly the card count asked for).
  if (!bulk) {
    await apply('research', {
      type: 'card.create',
      card: {
        id: 'c-support-6',
        laneId: 'support',
        zoneId: 'must',
        title: 'Spike in refund requests from Belgium',
        statusId: 'needs-decision',
        typeId: 'risk',
        priority: 2,
      },
    });
  } else if (blocked) {
    await apply('research', { type: 'note.add', cardId: blocked.id, text: 'Found a workaround, see the runbook' });
  }
  const waiting = store.get(id).cards.find((c) => c.statusId === 'not-started');
  if (waiting) await apply('feedsForDylan', { type: 'card.setStatus', cardId: waiting.id, statusId: 'in-progress' });
  // A generated board carries lane widgets, so the performance budget is measured with them: cards per status on every
  // lane and a burn-up of each lane's first goal.
  if (bulk) {
    const widgets = store.get(id).lanes.flatMap((lane): Command[] => {
      const goal = lane.valueCards[0];
      return [
        { type: 'widget.add', widget: { laneId: lane.id, kind: 'statusCounts' } },
        ...(goal
          ? [{ type: 'widget.add', widget: { laneId: lane.id, kind: 'burnup', valueCardId: goal.id } } as const]
          : []),
      ];
    });
    if (widgets.length) await apply('dylan', { type: 'batch', commands: widgets });
  }
  return store.get(id);
}

/** Stickies per row of a seeded brainstorm, and their pitch: 14 of 200 px with a 25 px gap fill its 3,200 px width. */
const STICKY_COLUMNS = 14;
const STICKY_PITCH = { x: 225, y: 150 };
const STICKY_MARGIN = 20;

/**
 * A brainstorm board of `opts.cards` stickies (the frame-time check of a full brainstorm): made with the type, so its
 * one lane, no columns and no value column are the type's own; stickies in a grid left to right, top to bottom, written
 * in a batch per author (people and agents), then the lane grown to hold them, as a drop below its edge would.
 */
async function seedBrainstorm(store: BoardStore, opts: SeedOptions): Promise<Board> {
  const count = opts.cards;
  if (count === undefined) throw new Error('a brainstorm is seeded with --cards');
  const id = opts.boardId;
  const rnd = random(23);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  await store.canvases.createBoard(
    opts.canvasId ?? DEFAULT_CANVAS_ID,
    id,
    opts.title ?? `Brainstorm (${count} stickies)`,
    ACTORS.dylan,
    { type: BRAINSTORM_TYPE },
  );
  const apply = (by: By, command: Command) => store.apply(id, command, ACTORS[by]);
  await apply('dylan', { type: 'config.update', patch: { people: [PEOPLE[0]!] } });
  await apply('dylan', {
    type: 'config.update',
    patch: { description: 'Generated brainstorm for the 1,000-sticky performance check.', people: PEOPLE },
  });
  const byAuthor = new Map<By, Command[]>();
  for (let n = 0; n < count; n++) {
    const by = pick(ACTOR_KEYS);
    const list = byAuthor.get(by) ?? [];
    list.push({
      type: 'card.create',
      card: {
        id: `s-${String(n + 1).padStart(4, '0')}`,
        laneId: IDEAS_LANE,
        zoneId: null,
        title: `${pick(VERBS)} ${pick(THINGS)} #${n + 1}`,
        x: STICKY_MARGIN + (n % STICKY_COLUMNS) * STICKY_PITCH.x,
        y: STICKY_MARGIN + Math.floor(n / STICKY_COLUMNS) * STICKY_PITCH.y,
      },
    });
    byAuthor.set(by, list);
  }
  for (const [by, commands] of byAuthor) {
    for (let at = 0; at < commands.length; at += 200) {
      await apply(by, { type: 'batch', commands: commands.slice(at, at + 200) });
    }
  }
  const board = store.get(id);
  const height = minLaneHeight(board, IDEAS_LANE) + STICKY_MARGIN;
  if (height > (board.lanes[0]?.height ?? 0)) {
    await apply('dylan', { type: 'lane.update', laneId: IDEAS_LANE, patch: { height } });
  }
  return store.get(id);
}
