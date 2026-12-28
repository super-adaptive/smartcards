import { describe, expect, test } from 'vitest';
import { type CanvasLink, LINK_TYPES, linkOutcome } from '../../shared/links';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Card, Id } from '../../shared/types';
import {
  type ClientLinkBoard,
  danglingCards,
  drawableLinks,
  linkEdges as edgesOf,
  farLinks as farOf,
  type LinkLook,
  linkDangling,
  linkEdgeId,
  linkRequests,
  outcomeText,
  parseLinkEdgeId,
  stateText,
} from './links';

const linkEdges = (
  links: CanvasLink[],
  of: (id: Id) => ClientLinkBoard,
  look: LinkLook,
  previous?: Parameters<typeof edgesOf>[1],
) => edgesOf(drawableLinks(links, of, look), previous);
const farLinks = (links: CanvasLink[], of: (id: Id) => ClientLinkBoard, look: LinkLook) =>
  farOf(drawableLinks(links, of, look));

const BLOCKS = LINK_TYPES[0]?.id ?? '';
const board = (id: Id, cardIds: Id[]): Board => ({
  ...makeBoard(),
  id,
  title: id,
  cards: cardIds.map((c) => cardFixture({ id: c })),
});

const link = (id: Id, over: Partial<CanvasLink> = {}): CanvasLink => ({
  id,
  typeId: BLOCKS,
  from: { boardId: 'a', cardId: 'a1' },
  to: { boardId: 'b', cardId: 'b1' },
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  decidedBy: null,
  ...over,
});

type World = { a: Board; b: Board };
const world = (): World => ({ a: board('a', ['a1', 'a2']), b: board('b', ['b1', 'b2']) });
const boardsOf =
  (w: Partial<Record<Id, Board>>, loading: Id[] = []) =>
  (id: Id): ClientLinkBoard =>
    loading.includes(id) ? 'loading' : w[id];
const look = (over: Partial<LinkLook> = {}): LinkLook => ({
  hidden: () => false,
  dimmed: () => false,
  typeHidden: () => false,
  chain: null,
  ...over,
});

describe('link edge ids', () => {
  test('round-trip', () => {
    expect(linkEdgeId('x')).toBe('link:x');
    expect(parseLinkEdgeId('link:x')).toBe('x');
    expect(parseLinkEdgeId('a/b')).toBeNull();
  });
});

describe('linkEdges', () => {
  test('linkEdges draws active and pending links and leaves out rejected ones', () => {
    const links = [link('l1'), link('l2', { state: 'pending', approval: 'editor' }), link('l3', { state: 'rejected' })];
    const { edges, byId } = linkEdges(links, boardsOf(world()), look());
    expect(edges.map((e) => e.id)).toEqual(['link:l1', 'link:l2']);
    expect(edges[0]).toMatchObject({ type: 'link', source: 'a/a1', target: 'b/b1', zIndex: 1 });
    expect(edges[0]?.data).toMatchObject({ pending: false, dimmed: false, type: LINK_TYPES[0] });
    expect(edges[1]?.data?.pending).toBe(true);
    expect(byId.get('l2')).toBe(edges[1]);
  });

  test('linkEdges leaves out dangling links and marks their live cards', () => {
    const w = world();
    w.b.cards = [cardFixture({ id: 'b2' })];
    const links = [
      link('gone-card'),
      link('gone-board', { from: { boardId: 'a', cardId: 'a2' }, to: { boardId: 'z', cardId: 'z1' } }),
      link('ok', { to: { boardId: 'b', cardId: 'b2' } }),
    ];
    expect(linkEdges(links, boardsOf(w), look()).edges.map((e) => e.id)).toEqual(['link:ok']);
    const marks = danglingCards(links, boardsOf(w));
    expect([...marks.keys()]).toEqual(['a']);
    expect([...(marks.get('a')?.keys() ?? [])].sort()).toEqual(['a1', 'a2']);
  });

  test('a board still loading is neither an edge nor a dangling mark', () => {
    const links = [link('l1')];
    const of = boardsOf(world(), ['b']);
    expect(linkEdges(links, of, look()).edges).toEqual([]);
    expect(danglingCards(links, of).size).toBe(0);
    expect(farLinks(links, of, look())).toEqual([]);
    // A board that is not listed at all is gone.
    expect(danglingCards(links, boardsOf({ a: world().a })).get('a')).toEqual(new Map([['a1', 'board']]));
  });

  test('a rejected dangling link marks nothing', () => {
    const w = world();
    w.b.cards = [];
    expect(danglingCards([link('l1', { state: 'rejected' })], boardsOf(w)).size).toBe(0);
  });

  test('a link is hidden when either end is hidden or its type is hidden on either board', () => {
    const links = [link('l1')];
    const w = boardsOf(world());
    const hide = (ref: { cardId: Id }) => ref.cardId === 'b1';
    expect(linkEdges(links, w, look({ hidden: hide })).edges).toEqual([]);
    expect(linkEdges(links, w, look({ hidden: (r) => r.cardId === 'a1' })).edges).toEqual([]);
    const typeId = BLOCKS;
    expect(linkEdges(links, w, look({ typeHidden: (b, t) => b === 'a' && t === typeId })).edges).toEqual([]);
    expect(linkEdges(links, w, look({ typeHidden: (b, t) => b === 'b' && t === typeId })).edges).toEqual([]);
    expect(linkEdges(links, w, look({ typeHidden: (b, t) => b === 'c' && t === typeId })).edges).toHaveLength(1);
  });

  test('a link is dimmed when either end is dimmed or the chain does not hold both ends', () => {
    const links = [link('l1')];
    const w = boardsOf(world());
    const dim = (card: Id) => linkEdges(links, w, look({ dimmed: (r) => r.cardId === card })).edges[0]?.data?.dimmed;
    expect(dim('a1')).toBe(true);
    expect(dim('b1')).toBe(true);
    expect(dim('a2')).toBe(false);
    const chain = (a: Id[], b: Id[]) => ({
      cards: new Map([
        ['a', new Set(a)],
        ['b', new Set(b)],
      ]),
    });
    const withChain = (c: ReturnType<typeof chain> | null) =>
      linkEdges(links, w, look({ chain: c })).edges[0]?.data?.dimmed;
    expect(withChain(chain(['a1'], ['b1']))).toBe(false);
    expect(withChain(chain(['a1'], []))).toBe(true);
    expect(withChain(chain([], ['b1']))).toBe(true);
    expect(withChain(null)).toBe(false);
  });

  test('linkEdges keeps edge identity when no end changes', () => {
    const links = [link('l1'), link('l2', { state: 'pending', approval: 'admin' })];
    const first = linkEdges(links, boardsOf(world()), look());
    // A board object whose cards changed elsewhere.
    const w2 = world();
    w2.a.cards = [...w2.a.cards, cardFixture({ id: 'a3' })];
    const second = linkEdges(links, boardsOf(w2), look(), first.byId);
    expect(second.edges[0]).toBe(first.edges[0]);
    expect(second.edges[1]).toBe(first.edges[1]);
  });

  test('a structuredClone of the links keeps every edge object (the doc is cloned on every canvas change)', () => {
    const links = [link('l1'), link('l2', { state: 'pending', approval: 'admin' })];
    const first = linkEdges(links, boardsOf(world()), look());
    const second = linkEdges(structuredClone(links), boardsOf(world()), look(), first.byId);
    expect(second.edges).toEqual(first.edges);
    second.edges.forEach((e, i) => {
      expect(e).toBe(first.edges[i]);
    });
  });

  test('an edge is renewed when its state or dimming changes', () => {
    const first = linkEdges([link('l1', { state: 'pending', approval: 'editor' })], boardsOf(world()), look());
    const active = linkEdges([link('l1')], boardsOf(world()), look(), first.byId);
    expect(active.edges[0]).not.toBe(first.edges[0]);
    expect(active.edges[0]?.data?.pending).toBe(false);
    const dimmed = linkEdges([link('l1')], boardsOf(world()), look({ dimmed: () => true }), active.byId);
    expect(dimmed.edges[0]).not.toBe(active.edges[0]);
  });

  test("resolving ends never iterates a board's cards per link", () => {
    const w = world();
    let iterations = 0;
    // Count every way of walking the array: a linear scan (find, some, indexOf, for-of) shows up as an iteration.
    const watch = (cards: Card[]) =>
      new Proxy(cards, {
        get(target, key, receiver) {
          if (key === 'find' || key === 'some' || key === 'filter' || key === 'findIndex' || key === 'indexOf')
            iterations++;
          if (key === Symbol.iterator) iterations++;
          return Reflect.get(target, key, receiver);
        },
      });
    w.a.cards = watch(w.a.cards);
    w.b.cards = watch(w.b.cards);
    const links = Array.from({ length: 50 }, (_, i) => link(`l${i}`));
    linkEdges(links, boardsOf(w), look());
    const building = iterations; // the cache is built once per board (map / iterator)
    linkEdges(links, boardsOf(w), look());
    danglingCards(links, boardsOf(w));
    farLinks(links, boardsOf(w), look());
    expect(iterations).toBe(building);
    expect(building).toBeLessThanOrEqual(4);
  });
});

describe('danglingCards', () => {
  test('keeps the same sets while their contents are equal', () => {
    const w = world();
    w.b.cards = [];
    const links = [link('l1')];
    const first = danglingCards(links, boardsOf(w));
    const second = danglingCards(structuredClone(links), boardsOf(w), first);
    expect(second).toBe(first);
    expect(second.get('a')).toBe(first.get('a'));
    // A second dangling link on the same board changes that board's set only.
    w.b.cards = [cardFixture({ id: 'b1' })];
    w.a.cards = [cardFixture({ id: 'a1' })];
    const more = [
      link('l1', { to: { boardId: 'b', cardId: 'gone' } }),
      link('l2', { from: { boardId: 'b', cardId: 'b1' }, to: { boardId: 'z', cardId: 'z' } }),
    ];
    const third = danglingCards(more, boardsOf(w), first);
    expect(third.get('a')).toBe(first.get('a'));
    expect(third.get('b')).toEqual(new Map([['b1', 'board']]));
    expect(first.get('a')).toEqual(new Map([['a1', 'card']]));
  });
});

describe('linkDangling', () => {
  test('a link is dangling when a card or a board of an end is gone, not while a board still loads', () => {
    const w = world();
    expect(linkDangling(link('l1'), boardsOf(w))).toBe(false);
    expect(linkDangling(link('l1', { to: { boardId: 'b', cardId: 'gone' } }), boardsOf(w))).toBe(true);
    expect(linkDangling(link('l1', { to: { boardId: 'z', cardId: 'z' } }), boardsOf(w))).toBe(true);
    expect(linkDangling(link('l1'), boardsOf(w, ['b']))).toBe(false);
  });
});

describe('danglingCards reasons', () => {
  test("a card dangling for both reasons keeps 'board', whichever link comes first", () => {
    const w = world();
    w.b.cards = [];
    const gone = link('gone'); // a1 to b1, which is deleted
    const away = link('away', { to: { boardId: 'z', cardId: 'z' } }); // a1 to a board off the canvas
    for (const links of [
      [gone, away],
      [away, gone],
    ]) {
      expect(danglingCards(links, boardsOf(w)).get('a')).toEqual(new Map([['a1', 'board']]));
    }
  });
});

describe('farLinks', () => {
  test('farLinks gives the drawable links with their state', () => {
    const links = [link('l1'), link('l2', { state: 'pending', approval: 'editor' }), link('l3', { state: 'rejected' })];
    expect(farLinks(links, boardsOf(world()), look())).toEqual([
      {
        from: { boardId: 'a', cardId: 'a1' },
        to: { boardId: 'b', cardId: 'b1' },
        pending: false,
        color: LINK_TYPES[0]?.color,
        dimmed: false,
      },
      {
        from: { boardId: 'a', cardId: 'a1' },
        to: { boardId: 'b', cardId: 'b1' },
        pending: true,
        color: LINK_TYPES[0]?.color,
        dimmed: false,
      },
    ]);
    expect(farLinks(links, boardsOf(world()), look({ hidden: (r) => r.cardId === 'a1' }))).toEqual([]);
  });
});

describe('linkRequests', () => {
  test('linkRequests splits asked and sent, newest first', () => {
    const at = (h: number) => ({ by: asPerson, at: `2026-11-08T${String(h).padStart(2, '0')}:00:00.000Z` });
    const links = [
      link('old-asked', { state: 'pending', approval: 'editor', askedFrom: 'to', createdBy: at(8) }), // a consents
      link('new-asked', { state: 'pending', approval: 'editor', askedFrom: 'to', createdBy: at(9) }),
      link('sent-pending', { state: 'pending', approval: 'admin', createdBy: at(7) }), // a asked
      link('sent-rejected', { state: 'rejected', createdBy: at(10) }),
      link('sent-active', { state: 'active', createdBy: at(11) }),
      link('elsewhere', {
        from: { boardId: 'c', cardId: 'c1' },
        state: 'pending',
        approval: 'editor',
        createdBy: at(12),
      }),
      link('rejected-asked', { state: 'rejected', askedFrom: 'to', createdBy: at(13) }),
    ];
    const r = linkRequests(links, 'a');
    expect(r.asked.map((l) => l.id)).toEqual(['new-asked', 'old-asked']);
    expect(r.sent.map((l) => l.id)).toEqual(['sent-rejected', 'sent-pending']);
  });
});

describe('texts', () => {
  test('outcomeText and stateText word every case', () => {
    expect(outcomeText(linkOutcome(true, 'admin'), 'Ops')).toBeNull();
    expect(outcomeText(linkOutcome(false, 'open'), 'Ops')).toBeNull();
    expect(outcomeText(linkOutcome(false, 'editor'), 'Ops')).toBe('Waits for an EDITOR of Ops');
    expect(outcomeText(linkOutcome(false, 'admin'), 'Ops')).toBe('Waits for an ADMIN of Ops');
    expect(stateText(link('l'), 'Ops', 'Dana')).toBe('Active');
    expect(stateText(link('l', { state: 'pending' }), 'Ops', 'Dana')).toBe('Waiting for Ops');
    expect(stateText(link('l', { state: 'rejected' }), 'Ops', 'Dana')).toBe('Rejected by Dana');
  });
});
