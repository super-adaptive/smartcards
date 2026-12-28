import { describe, expect, test } from 'vitest';
import type { BoardType } from './boardTypes/api';
import { mainBoardType } from './boardTypes/main';
import { BUILT_IN_BOARD_TYPES, boardTypeRegistry, CLONE_HOST_COMMANDS, REQUIRED_COMMANDS } from './boardTypes/registry';
import { IDEAS_LANE, initBrainstorm } from './brainstorm';
import { applyCanvasCommand, type CanvasApplyContext, type CanvasCommand, createCanvasDoc } from './canvas';
import {
  type MovePlan,
  type MoveWorld,
  moveStepOf,
  NO_CARDS_ONTO_STORY_MAP,
  planMove,
  planUnmove,
  STORY_CARDS_REACH_MAIN_BY_RELEASE,
  touchedSince,
  type UnmoveWorld,
  undoMoveRefusal,
} from './cardMove';
import { type Clone, MAX_CLONES } from './clones';
import { type ApplyContext, applyCommand } from './commands';
import { createBoard } from './defaults';
import { CARD_H, GAP } from './layout';
import type { CanvasLink } from './links';
import { defaultPlace } from './placement';
import { initStoryMap, itemsOf, SLOT_PITCH, slotErrors, slotX, slotY } from './storyMap';
import { asPerson, cardFixture, ctx } from './testing';
import type { Board, Card, ChangeEntry, Command, Id, MovePlace } from './types';

const AT = '2026-11-12T10:00:00.000Z';
const STAMP = { by: asPerson, at: AT };
const DYLAN = { id: 'p-dylan', name: 'Dylan', initials: 'DV' };
const ANN = { id: 'p-ann', name: 'Ann', initials: 'AN' };

const boardOf = (id: Id, title: string): Board => {
  const b = createBoard(id, title);
  b.canvasId = 'ops';
  b.lanes = [
    { id: 'l1', title: 'Lane l1', height: 240, valueCards: [] },
    { id: 'l2', title: 'Lane l2', height: 240, valueCards: [] },
  ];
  b.people = [structuredClone(DYLAN)];
  return b;
};
const card = (id: Id, over: Partial<Card> = {}): Card =>
  cardFixture({ id, title: `Card ${id}`, laneId: 'l1', zoneId: null, x: GAP, y: GAP, ...over });
const clone = (id: Id, of: { boardId: Id; cardId: Id }, over: Partial<Clone> = {}): Clone => ({
  id,
  of,
  laneId: 'l1',
  zoneId: null,
  x: 300,
  y: GAP,
  createdBy: STAMP,
  ...over,
});
const link = (id: Id, over: Partial<CanvasLink> = {}): CanvasLink => ({
  id,
  typeId: 'blocks',
  from: { boardId: 'a', cardId: 'c1' },
  to: { boardId: 'b', cardId: 'x1' },
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: STAMP,
  decidedBy: null,
  ...over,
});
const place = (cardId: Id, over: Partial<MovePlace> = {}): MovePlace => ({
  cardId,
  laneId: 'l1',
  zoneId: null,
  x: 200,
  y: GAP,
  ...over,
});

/** Board A holds c1 (moving) and c2 (staying); board B holds x1; board C is a third board. */
const boardA = () => {
  const a = boardOf('a', 'Board A');
  a.cards = [card('c1'), card('c2', { x: 300 })];
  return a;
};
const boardB = () => {
  const b = boardOf('b', 'Board B');
  b.cards = [card('x1', { x: 600 })];
  return b;
};
const boardC = () => {
  const c = boardOf('c', 'Board C');
  c.cards = [card('y1')];
  return c;
};

const idsFrom = (prefix = 'n') => {
  let n = 0;
  return () => `${prefix}${++n}`;
};
const world = (over: Partial<MoveWorld> = {}): MoveWorld => ({
  source: boardA(),
  target: boardB(),
  places: [place('c1')],
  links: [],
  hosts: [],
  sourceSeq: 8,
  targetSeq: 4,
  actor: STAMP,
  newId: idsFrom(),
  ...over,
});

const plan = (w: MoveWorld): MovePlan => {
  const p = planMove(w);
  if ('refused' in p) throw new Error(`refused: ${p.refused}`);
  return p;
};
const refusal = (w: MoveWorld) => {
  const p = planMove(w);
  if (!('refused' in p)) throw new Error('expected a refusal');
  return p.refused;
};

/** A new write as the store applies it: the board's type, the settle pass and the server's note. */
const write = (seq: number): ApplyContext => ({
  actor: asPerson,
  ...ctx(),
  boardTypes: BUILT_IN_BOARD_TYPES,
  settle: true,
  serverNote: true,
  seq,
});
const canvasWrite = (): CanvasApplyContext => ({
  actor: asPerson,
  now: AT,
  boardCount: 3,
  boards: [],
  lanesOf: () => null,
  newId: () => 'unused',
  serverNote: true,
});

interface Applied {
  source: Board;
  target: Board;
  hosts: Map<Id, Board>;
  links: CanvasLink[];
  moveEntry: ChangeEntry;
  arrival: ChangeEntry;
  rehome: CanvasCommand | null;
}

const entry = (seq: number, command: Command, inverse: Command | null, cardIds: Id[]): ChangeEntry => ({
  seq,
  at: AT,
  actor: asPerson,
  checkInId: null,
  command,
  inverse,
  cardIds,
});

/** Applies every command of a plan through the shared apply functions, as new server writes, and logs them. */
function applyPlan(
  w: {
    source: Board;
    target: Board;
    hosts: readonly Board[];
    links: readonly CanvasLink[];
    sourceSeq: number;
    targetSeq: number;
  },
  p: { source: Command; target: Command; repoints: { boardId: Id; command: Command }[]; rehome: CanvasCommand | null },
): Applied {
  const s = applyCommand(w.source, p.source, write(w.sourceSeq));
  const t = applyCommand(w.target, p.target, write(w.targetSeq));
  const hosts = new Map(w.hosts.map((h) => [h.id, h] as const));
  for (const r of p.repoints) {
    const host = hosts.get(r.boardId) ?? (r.boardId === w.source.id ? s.board : undefined);
    if (!host) throw new Error(`no host ${r.boardId}`);
    hosts.set(r.boardId, applyCommand(host, r.command, write(host.version + 1)).board);
  }
  const doc = { ...createCanvasDoc('ops', 'Ops', '', null), links: structuredClone([...w.links]) };
  const links = p.rehome ? applyCanvasCommand(doc, p.rehome, canvasWrite()).doc.links : doc.links;
  return {
    source: { ...s.board, version: w.sourceSeq },
    target: { ...t.board, version: w.targetSeq },
    hosts,
    links,
    moveEntry: entry(w.sourceSeq, s.resolved, s.inverse, s.cardIds),
    arrival: entry(w.targetSeq, t.resolved, t.inverse, t.cardIds),
    rehome: p.rehome,
  };
}
const runMove = (w: MoveWorld, p: MovePlan = plan(w)) =>
  applyPlan(w, { source: p.move, target: p.arrive, repoints: p.repoints, rehome: p.rehome });

const arriveOf = (p: MovePlan) => p.arrive as Extract<Command, { type: 'card.arrive' }>;
const movedOf = (p: MovePlan) => (p.move as Extract<Command, { type: 'card.moveToBoard' }>).moved!;
const rehomeOf = (p: MovePlan) => p.rehome as Extract<CanvasCommand, { type: 'link.rehome' }>;

describe('planMove: relations and links (M4)', () => {
  test('a blocks relation to a staying card becomes an active blocks link, same direction', () => {
    const a = boardA();
    a.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
      { id: 'r2', typeId: 'needs', from: 'c2', to: 'c1' },
    ];
    const w = world({ source: a });
    const p = plan(w);
    expect(rehomeOf(p).add).toEqual([
      link('n1', { from: { boardId: 'b', cardId: 'c1' }, to: { boardId: 'a', cardId: 'c2' } }),
      link('n2', { typeId: 'needs', from: { boardId: 'a', cardId: 'c2' }, to: { boardId: 'b', cardId: 'c1' } }),
    ]);
    expect(rehomeOf(p).retyped).toEqual([]);
    expect(rehomeOf(p).from).toEqual({ boardId: 'a', seq: 8 });
    expect(movedOf(p).relations.map((r) => r.id)).toEqual(['r1', 'r2']);
    const after = runMove(w, p);
    expect(after.source.relations).toEqual([]);
    expect(after.source.cards.map((c) => c.id)).toEqual(['c2']);
    expect(after.target.cards.map((c) => c.id)).toEqual(['x1', 'c1']);
    expect(after.links.map((l) => [l.id, l.state])).toEqual([
      ['n1', 'active'],
      ['n2', 'active'],
    ]);
  });

  test('a custom type (depends-on) becomes a relates-to link, named in retyped', () => {
    const a = boardA();
    a.relationTypes.push({ id: 'depends-on', name: 'Depends on', color: '#123456', line: 'solid' });
    a.relations = [{ id: 'r1', typeId: 'depends-on', from: 'c1', to: 'c2' }];
    const w = world({ source: a });
    const p = plan(w);
    expect(rehomeOf(p).add.map((l) => [l.id, l.typeId])).toEqual([['n1', 'relates-to']]);
    expect(rehomeOf(p).retyped).toEqual([{ linkId: 'n1', relationTypeId: 'depends-on' }]);
    expect(runMove(w, p).links[0]?.typeId).toBe('relates-to');
  });

  test('a pending link to a target card becomes a relation there, and the link goes', () => {
    const pending = link('k-pend', { state: 'pending', approval: 'editor', askedFrom: 'from' });
    const w = world({ links: [pending] });
    const p = plan(w);
    expect(arriveOf(p).relations).toEqual([{ id: 'n1', typeId: 'blocks', from: 'c1', to: 'x1' }]);
    expect(rehomeOf(p).remove).toEqual([pending]);
    const after = runMove(w, p);
    expect(after.target.relations).toEqual([{ id: 'n1', typeId: 'blocks', from: 'c1', to: 'x1' }]);
    expect(after.links).toEqual([]);
  });

  test('an active link to a target card becomes a relation in its direction', () => {
    const active = link('k1', {
      typeId: 'needs',
      from: { boardId: 'b', cardId: 'x1' },
      to: { boardId: 'a', cardId: 'c1' },
    });
    const p = plan(world({ links: [active] }));
    expect(arriveOf(p).relations).toEqual([{ id: 'n1', typeId: 'needs', from: 'x1', to: 'c1' }]);
  });

  test('a rejected link to a target card is removed, not turned into a relation', () => {
    const rejected = link('k-rej', { state: 'rejected', approval: 'editor', decidedBy: STAMP });
    const w = world({ links: [rejected] });
    const p = plan(w);
    expect(rehomeOf(p).remove).toEqual([rejected]);
    expect(arriveOf(p).relations ?? []).toEqual([]);
    const after = runMove(w, p);
    expect(after.target.relations).toEqual([]);
    expect(after.links).toEqual([]);
  });

  test('a link to a third board is re-pointed at the card on the target', () => {
    const third = link('k3', { from: { boardId: 'c', cardId: 'y1' }, to: { boardId: 'a', cardId: 'c1' } });
    const w = world({ links: [third] });
    const p = plan(w);
    expect(rehomeOf(p).repoint).toEqual([
      { linkId: 'k3', from: { boardId: 'c', cardId: 'y1' }, to: { boardId: 'b', cardId: 'c1' } },
    ]);
    expect(runMove(w, p).links[0]?.to).toEqual({ boardId: 'b', cardId: 'c1' });
  });

  test('a relation between two moved cards moves with them, under its own id', () => {
    const a = boardA();
    a.cards.push(card('c3', { x: 600 }));
    a.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c3' }];
    const w = world({ source: a, places: [place('c1'), place('c3', { x: 400 })] });
    const p = plan(w);
    expect(arriveOf(p).relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c3' }]);
    expect(p.rehome).toBeNull();
    const after = runMove(w, p);
    expect(after.target.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c3' }]);
    expect(after.source.relations).toEqual([]);
  });

  test('two links that would make the same relation make it once', () => {
    const one = link('k1');
    const two = link('k2', { state: 'pending', approval: 'editor' });
    const w = world({ links: [one, two] });
    const p = plan(w);
    expect(arriveOf(p).relations).toHaveLength(1);
    expect(rehomeOf(p).remove.map((l) => l.id)).toEqual(['k1', 'k2']);
    expect(runMove(w, p).target.relations).toHaveLength(1);
  });
});

describe('planMove: what else moves (M5–M7)', () => {
  test('a moved card loses its value links on the target, staying cards keep theirs, and the undo restores them', () => {
    const a = boardA();
    a.lanes[0]!.valueCards = [{ id: 'v1', title: 'Goal', target: null, achieved: null }];
    a.cards[0]!.valueCardIds = ['v1'];
    a.cards[1]!.valueCardIds = ['v1'];
    const w = world({ source: a });
    const p = plan(w);
    expect(arriveOf(p).cards[0]?.valueCardIds).toBeUndefined();
    expect(movedOf(p).valueRefs).toEqual([]);
    expect(movedOf(p).cards[0]?.valueCardIds).toEqual(['v1']);
    const after = runMove(w, p);
    expect(after.source.cards.find((c) => c.id === 'c2')?.valueCardIds).toEqual(['v1']);
    const back = planUnmove(unmoveWorld(after));
    if ('refused' in back) throw new Error(back.refused);
    const undone = runUnmove(after, back);
    expect(undone.source.cards.find((c) => c.id === 'c1')?.valueCardIds).toEqual(['v1']);
  });

  test('an owner off the target roster arrives with the card', () => {
    const a = boardA();
    a.people.push(structuredClone(ANN));
    a.cards[0]!.owner = { kind: 'person', id: 'p-ann' };
    const w = world({ source: a });
    const p = plan(w);
    expect(arriveOf(p).people).toEqual([ANN]);
    expect(arriveOf(p).cards[0]?.owner).toEqual({ kind: 'person', id: 'p-ann' });
    const after = runMove(w, p);
    expect(after.target.people.map((x) => x.id)).toEqual(['p-dylan', 'p-ann']);
    expect(after.target.cards.find((c) => c.id === 'c1')?.owner).toEqual({ kind: 'person', id: 'p-ann' });
  });

  test('an agent owner arrives too', () => {
    const a = boardA();
    a.agents = [{ id: 'a-feed', name: 'Feeder' }];
    a.cards[0]!.owner = { kind: 'agent', id: 'a-feed' };
    const p = plan(world({ source: a }));
    expect(arriveOf(p).agents).toEqual([{ id: 'a-feed', name: 'Feeder' }]);
    expect(arriveOf(p).cards[0]?.owner).toEqual({ kind: 'agent', id: 'a-feed' });
  });

  test('a clone of the card on the target is removed in the same step', () => {
    const b = boardB();
    b.clones = [clone('k1', { boardId: 'a', cardId: 'c1' })];
    const w = world({ target: b, hosts: [b] });
    const p = plan(w);
    expect(arriveOf(p).removeClones).toEqual([b.clones[0]]);
    expect(p.repoints).toEqual([]);
    const after = runMove(w, p);
    expect(after.target.clones).toBeUndefined();
    expect(after.target.cards.map((c) => c.id)).toEqual(['x1', 'c1']);
  });

  test('a third host gets one clone.repoint at the card on the target', () => {
    const c = boardC();
    c.clones = [clone('k2', { boardId: 'a', cardId: 'c1' })];
    const w = world({ hosts: [c] });
    const p = plan(w);
    expect(p.repoints).toEqual([
      {
        boardId: 'c',
        command: {
          type: 'clone.repoint',
          from: { boardId: 'a', seq: 8 },
          clones: [{ cloneId: 'k2', of: { boardId: 'b', cardId: 'c1' } }],
        },
      },
    ]);
    expect(runMove(w, p).hosts.get('c')?.clones?.[0]?.of).toEqual({ boardId: 'b', cardId: 'c1' });
  });

  test('the card lands where it was dropped, mapped onto the target, and its lane grows to hold it', () => {
    const w = world({ places: [place('c1', { laneId: 'l2', x: 120, y: 230 })] });
    const p = plan(w);
    expect(arriveOf(p).cards[0]).toMatchObject({ id: 'c1', laneId: 'l2', zoneId: null, x: 120, y: 230 });
    expect(arriveOf(p).heights).toEqual([{ laneId: 'l2', from: 240, to: 230 + CARD_H + GAP }]);
    expect(movedOf(p)).toMatchObject({ toSeq: 4, cards: [boardA().cards[0]] });
    expect(arriveOf(p).from).toEqual({ boardId: 'a', seq: 8 });
    runMove(w, p);
  });
});

describe('planMove: refusals (M8)', () => {
  const mapOf = (id: Id, title: string, mainBoardId: Id): Board => {
    const m = createBoard(id, title);
    m.type = 'story-map';
    m.storyMap = { mainBoardId, columns: {}, slice: 0 };
    return m;
  };

  test('a story map is neither a source nor a target', () => {
    expect(refusal(world({ source: { ...boardA(), type: 'story-map' } }))).toBe(STORY_CARDS_REACH_MAIN_BY_RELEASE);
    expect(refusal(world({ target: { ...boardB(), type: 'story-map' } }))).toBe(NO_CARDS_ONTO_STORY_MAP);
  });

  test('a card a story map holds as released stays on its main board', () => {
    const map = mapOf('map', 'Map', 'a');
    map.clones = [clone('c1', { boardId: 'a', cardId: 'c1' })];
    expect(refusal(world({ hosts: [map] }))).toBe('"Card c1" was released from Map: it stays on Board A');
  });

  test("a third host whose type can't show a clone from the target", () => {
    const picky: BoardType = {
      ...mainBoardType,
      id: 'picky',
      commands: [...REQUIRED_COMMANDS, ...CLONE_HOST_COMMANDS],
      checkWrite: undefined,
      settle: undefined,
      crossBoard: { ...mainBoardType.crossBoard, cloneFrom: ['story-map'] },
    };
    const registry = boardTypeRegistry(mainBoardType, picky);
    const c = { ...boardC(), type: 'picky', clones: [clone('k2', { boardId: 'a', cardId: 'c1' })] };
    expect(refusal(world({ hosts: [c], registry }))).toBe("Board C can't show a clone of a card on Board B");
  });

  test('a missing or closed lane, a missing column, a clone and an unknown card', () => {
    expect(refusal(world({ places: [place('c1', { laneId: 'zz' })] }))).toBe('lane "zz" not found');
    const closed = boardB();
    closed.lanes[1]!.valueCards = [{ id: 'v', title: 'Goal', target: null, achieved: STAMP }];
    expect(refusal(world({ target: closed, places: [place('c1', { laneId: 'l2' })] }))).toBe(
      'lane "Lane l2" on Board B is closed',
    );
    expect(refusal(world({ places: [place('c1', { zoneId: 'nope' })] }))).toBe('column "nope" not found');
    const a = boardA();
    a.clones = [clone('k1', { boardId: 'c', cardId: 'y1' })];
    expect(refusal(world({ source: a, places: [place('k1')] }))).toBe(
      '"k1" is a linked clone: only cards move to another board',
    );
    expect(refusal(world({ places: [place('zz')] }))).toBe('card "zz" not found');
    expect(refusal(world({ places: [] }))).toBe('a move takes 1 to 50 cards');
  });

  test('a card id the target already holds', () => {
    const b = boardB();
    b.cards.push(card('c1', { x: 900 }));
    expect(refusal(world({ target: b }))).toBe('card "c1" is already on Board B');
  });
});

describe('Review Focus 3: A→B, then B→A by a new move', () => {
  test('the link turns back into one relation and the clone A got meanwhile is removed', () => {
    const a = boardA();
    a.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const there = runMove(world({ source: a }));
    expect(there.links).toHaveLength(1);
    // While c1 is on B, A shows a clone of it.
    const aWithClone = { ...there.source, clones: [clone('k9', { boardId: 'b', cardId: 'c1' })] };
    const back: MoveWorld = {
      source: there.target,
      target: aWithClone,
      places: [place('c1', { x: GAP })],
      links: there.links,
      hosts: [aWithClone],
      sourceSeq: 5,
      targetSeq: 9,
      actor: STAMP,
      newId: idsFrom('m'),
    };
    const p = plan(back);
    expect(arriveOf(p).removeClones?.map((k) => k.id)).toEqual(['k9']);
    expect(rehomeOf(p).remove.map((l) => l.id)).toEqual(['n1']);
    const after = runMove(back, p);
    expect(after.target.relations).toEqual([{ id: 'm1', typeId: 'blocks', from: 'c1', to: 'c2' }]);
    expect(after.target.clones).toBeUndefined();
    expect(after.target.cards.map((c) => c.id).sort()).toEqual(['c1', 'c2']);
    expect(after.links).toEqual([]);
    expect(after.source.cards.map((c) => c.id)).toEqual(['x1']);
  });
});

// ---- the way back ----

function unmoveWorld(after: Applied, over: Partial<UnmoveWorld> = {}): UnmoveWorld {
  return {
    source: after.source,
    target: after.target,
    moveEntry: after.moveEntry,
    arrival: after.arrival,
    rehome: after.rehome,
    targetChanges: [],
    links: after.links,
    hosts: [...after.hosts.values()],
    sourceSeq: after.source.version + 1,
    targetSeq: after.target.version + 1,
    actor: STAMP,
    ...over,
  };
}
function runUnmove(
  after: Applied,
  p: Exclude<ReturnType<typeof planUnmove>, { refused: string }>,
  w = unmoveWorld(after),
) {
  return applyPlan(w, { source: p.unmove, target: p.depart, repoints: p.repoints, rehome: p.rehome });
}
const undoRefusal = (w: UnmoveWorld) => {
  const p = planUnmove(w);
  if (!('refused' in p)) throw new Error('expected a refusal');
  return p.refused;
};

describe('planUnmove', () => {
  /** c1 moves with a relation to c2, a pending link to x1, a link to C, a clone on B and one on C. */
  const busyMove = () => {
    const a = boardA();
    a.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const b = boardB();
    b.clones = [clone('k1', { boardId: 'a', cardId: 'c1' })];
    const c = boardC();
    c.clones = [clone('k2', { boardId: 'a', cardId: 'c1' })];
    const links = [
      link('k-pend', { state: 'pending', approval: 'editor' }),
      link('k3', { from: { boardId: 'c', cardId: 'y1' }, to: { boardId: 'a', cardId: 'c1' } }),
    ];
    return runMove(world({ source: a, target: b, hosts: [b, c], links }));
  };

  test('a clean undo puts everything back, and re-points every clone of the card, one made after the move too', () => {
    const after = busyMove();
    const d = boardOf('d', 'Board D');
    d.clones = [clone('k5', { boardId: 'b', cardId: 'c1' })];
    const w = unmoveWorld(after, { hosts: [after.hosts.get('c')!, d] });
    const p = planUnmove(w);
    if ('refused' in p) throw new Error(p.refused);
    expect(p.repoints).toEqual([
      {
        boardId: 'c',
        command: {
          type: 'clone.repoint',
          from: { boardId: 'a', seq: 9 },
          clones: [{ cloneId: 'k2', of: { boardId: 'a', cardId: 'c1' } }],
        },
      },
      {
        boardId: 'd',
        command: {
          type: 'clone.repoint',
          from: { boardId: 'a', seq: 9 },
          clones: [{ cloneId: 'k5', of: { boardId: 'a', cardId: 'c1' } }],
        },
      },
    ]);
    expect(p.unmove).toMatchObject({ type: 'card.moveBack', moveSeq: 8, moved: { to: 'b', places: [place('c1')] } });
    const undone = runUnmove(after, p, w);
    expect(undone.source.cards.map((x) => x.id).sort()).toEqual(['c1', 'c2']);
    expect(undone.source.cards.find((x) => x.id === 'c1')).toEqual(boardA().cards[0]);
    expect(undone.source.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }]);
    expect(undone.target.cards.map((x) => x.id)).toEqual(['x1']);
    expect(undone.target.relations).toEqual([]);
    expect(undone.target.clones?.map((k) => k.id)).toEqual(['k1']);
    expect(undone.hosts.get('d')?.clones?.[0]?.of).toEqual({ boardId: 'a', cardId: 'c1' });
    expect(undone.links.map((l) => l.id).sort()).toEqual(['k-pend', 'k3']);
    expect(undone.links.find((l) => l.id === 'k3')?.to).toEqual({ boardId: 'a', cardId: 'c1' });
    expect(undone.links.find((l) => l.id === 'k-pend')?.state).toBe('pending');
    // Its inverse is the move again (redo).
    expect(undone.moveEntry.inverse).toEqual({ type: 'card.moveToBoard', to: 'b', places: [place('c1')] });
  });

  test('refused when a moved card changed on the target since', () => {
    const after = busyMove();
    const edit = entry(5, { type: 'card.update', cardId: 'c1', patch: { title: 'Edited' } }, null, ['c1']);
    expect(undoRefusal(unmoveWorld(after, { targetChanges: [edit] }))).toBe(
      undoMoveRefusal('"Card c1" changed on Board B since'),
    );
    expect(undoMoveRefusal('x')).toBe("Can't undo the move: x");
  });

  test('refused when a link the move made or re-pointed changed or is gone', () => {
    const a = boardA();
    a.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const third = link('k3', { from: { boardId: 'c', cardId: 'y1' }, to: { boardId: 'a', cardId: 'c1' } });
    const after = runMove(world({ source: a, links: [third] }));
    const words = undoMoveRefusal('a link of "Card c1" changed since');
    const made = after.links.find((l) => l.id === 'n1')!;
    expect(undoRefusal(unmoveWorld(after, { links: after.links.filter((l) => l !== made) }))).toBe(words);
    const decided = after.links.map((l) => (l.id === 'n1' ? { ...l, typeId: 'needs' } : l));
    expect(undoRefusal(unmoveWorld(after, { links: decided }))).toBe(words);
    expect(undoRefusal(unmoveWorld(after, { links: after.links.filter((l) => l.id !== 'k3') }))).toBe(words);
  });

  test('refused when a source lane is gone, or either board is', () => {
    const after = busyMove();
    const source = { ...after.source, lanes: after.source.lanes.filter((l) => l.id !== 'l1') };
    expect(undoRefusal(unmoveWorld(after, { source }))).toBe(undoMoveRefusal('lane "l1" on Board A is gone'));
    expect(undoRefusal(unmoveWorld(after, { gone: ['b'] }))).toBe(undoMoveRefusal('Board B is gone'));
    expect(undoRefusal(unmoveWorld(after, { gone: ['a'] }))).toBe(undoMoveRefusal('Board A is gone'));
  });

  test('refused for an entry that is not a planned move', () => {
    const after = busyMove();
    const other = entry(8, { type: 'card.update', cardId: 'c2', patch: { title: 'x' } }, null, ['c2']);
    expect(undoRefusal(unmoveWorld(after, { moveEntry: other }))).toBe(undoMoveRefusal('no move at that change'));
  });

  test('refused when a link made since names a moved card: to a third board, or to a source card', () => {
    const after = busyMove();
    const words = undoMoveRefusal('a link of "Card c1" changed since');
    const toThird = link('new3', { from: { boardId: 'b', cardId: 'c1' }, to: { boardId: 'c', cardId: 'y1' } });
    expect(undoRefusal(unmoveWorld(after, { links: [...after.links, toThird] }))).toBe(words);
    const toSource = link('newA', { from: { boardId: 'a', cardId: 'c2' }, to: { boardId: 'b', cardId: 'c1' } });
    expect(undoRefusal(unmoveWorld(after, { links: [...after.links, toSource] }))).toBe(words);
  });

  test("refused when a relation's staying card or its type is gone from the source", () => {
    const a = boardA();
    a.relationTypes.push({ id: 'depends-on', name: 'Depends on', color: '#123456', line: 'solid' });
    a.cards.push(card('c3', { x: 600 }));
    a.relations = [
      { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
      { id: 'r2', typeId: 'depends-on', from: 'c1', to: 'c3' },
    ];
    const after = runMove(world({ source: a }));
    const noC2 = { ...after.source, cards: after.source.cards.filter((c) => c.id !== 'c2') };
    expect(undoRefusal(unmoveWorld(after, { source: noC2 }))).toBe(undoMoveRefusal('"c2" on Board A is gone'));
    const noType = { ...after.source, relationTypes: after.source.relationTypes.filter((t) => t.id !== 'depends-on') };
    expect(undoRefusal(unmoveWorld(after, { source: noType }))).toBe(
      undoMoveRefusal('relation type "depends-on" on Board A is gone'),
    );
  });

  test('refused when the rehome handed in is not this move’s', () => {
    const a = boardA();
    a.relations = [{ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' }];
    const after = runMove(world({ source: a }));
    const other = {
      ...(after.rehome as Extract<CanvasCommand, { type: 'link.rehome' }>),
      from: { boardId: 'a', seq: 3 },
    };
    expect(undoRefusal(unmoveWorld(after, { rehome: other }))).toBe(
      undoMoveRefusal('its links are not in the log of the canvas'),
    );
  });
});

describe('a dangling link to a card deleted on the target', () => {
  test('the move removes it and makes no relation; the undo puts it back', () => {
    const b = boardB();
    b.cards = [];
    const dangling = link('k-dang');
    const w = world({ target: b, links: [dangling] });
    const p = plan(w);
    expect(rehomeOf(p).remove).toEqual([dangling]);
    expect(arriveOf(p).relations).toEqual([]);
    const after = runMove(w, p);
    expect(after.target.relations).toEqual([]);
    expect(after.links).toEqual([]);
    const back = planUnmove(unmoveWorld(after));
    if ('refused' in back) throw new Error(back.refused);
    const undone = runUnmove(after, back);
    expect(undone.links).toEqual([dangling]);
    expect(undone.source.cards.map((c) => c.id).sort()).toEqual(['c1', 'c2']);
  });
});

describe('touchedSince', () => {
  test('names a card any later change touched', () => {
    const changes = [entry(5, { type: 'card.update', cardId: 'c1', patch: {} }, null, ['c1'])];
    expect(touchedSince(changes, 'c1')).toBe(true);
    expect(touchedSince(changes, 'c2')).toBe(false);
    expect(touchedSince([], 'c1')).toBe(false);
  });
});

describe('defaultPlace', () => {
  test("the lane's or the column's inner top-left", () => {
    const b = boardB();
    b.zones = [
      { id: 'must', name: 'Must', x: 0, width: 900 },
      { id: 'nice', name: 'Nice', x: 900, width: 500 },
    ];
    expect(defaultPlace(b, 'l2')).toEqual({ x: GAP, y: GAP, zoneId: 'must' });
    expect(defaultPlace(b, 'l2', 'nice')).toEqual({ x: 900 + GAP, y: GAP, zoneId: 'nice' });
  });
});

// ---- sending from a brainstorm board (brainstorm design §8, call 10) ----

describe('send: a move from a brainstorm board leaves a clone', () => {
  const brainstorm = (): Board => {
    const made = initBrainstorm(createBoard('bs', 'Ideas'), { linked: null });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    made.canvasId = 'ops';
    made.people = [structuredClone(DYLAN)];
    made.cards = [
      card('s1', { laneId: IDEAS_LANE, x: 100, y: 100, statusId: 'blocked' }),
      card('s2', { laneId: IDEAS_LANE, x: 400, y: 100 }),
      card('s3', { laneId: IDEAS_LANE, x: 700, y: 100 }),
    ];
    return made;
  };
  const send = (over: Partial<MoveWorld> = {}) => world({ source: brainstorm(), places: [place('s1')], ...over });

  /** A story map fed by "m", with column "a" holding st0 and st1 on slots 0 and 1. */
  const storyMapWith = (): Board => {
    const main = { ...createBoard('m', 'Main'), lanes: boardB().lanes };
    const made = initStoryMap(createBoard('b', 'Map'), { linked: main });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    made.canvasId = 'ops';
    made.people = [structuredClone(DYLAN)];
    const addColumn: Command = { type: 'storyMap.addColumn', column: { id: 'a', name: 'Column a' }, laneId: 'l1' };
    const map = applyCommand(made, addColumn, { ...write(1), linkedLanes: () => ['l1', 'l2'] }).board;
    const x = slotX(map, 'a');
    map.cards = [
      card('st0', { laneId: 'story', zoneId: 'a', x, y: slotY(0) }),
      card('st1', { laneId: 'story', zoneId: 'a', x, y: slotY(1) }),
    ];
    map.lanes[0]!.height = Math.max(map.lanes[0]!.height, GAP + 3 * SLOT_PITCH);
    return map;
  };
  const slotPlace = (map: Board, cardId: Id, slot: number): MovePlace => ({
    cardId,
    laneId: 'story',
    zoneId: 'a',
    x: slotX(map, 'a'),
    y: slotY(slot),
  });
  const slotsOf = (board: Board) => Object.fromEntries(itemsOf(board).map((i) => [i.id, i.slot]));

  test('a sticky sent to main arrives as a plain card with the first status and leaves a clone with its id', () => {
    const w = send();
    const p = plan(w);
    const arrived = arriveOf(p).cards[0]!;
    expect(arrived.statusId).toBe(w.target.statuses[0]!.id);
    expect(arrived.previousStatusId).toBeNull();
    expect(arrived.typeId).toBeNull();
    expect(arrived).toMatchObject({ id: 's1', title: 'Card s1', laneId: 'l1', x: 200, y: GAP });
    const left: Clone = {
      id: 's1',
      of: { boardId: 'b', cardId: 's1' },
      laneId: IDEAS_LANE,
      zoneId: null,
      x: 100,
      y: 100,
      createdBy: STAMP,
    };
    expect(movedOf(p).leftClones).toEqual([left]);
    const after = runMove(w, p);
    expect(after.source.cards.map((c) => c.id)).toEqual(['s2', 's3']);
    expect(after.source.clones).toEqual([left]);
    expect(after.target.cards.map((c) => c.id)).toEqual(['x1', 's1']);
  });

  test('a theme carries its gathered stickies', () => {
    const source = brainstorm();
    const gathered = [card('g1', { laneId: IDEAS_LANE }), card('g2', { laneId: IDEAS_LANE })];
    source.cards.push(card('t1', { laneId: IDEAS_LANE, x: 1000, y: 100, gathered }));
    const after = runMove(send({ source, places: [place('t1')] }));
    expect(after.target.cards.find((c) => c.id === 't1')?.gathered).toEqual(gathered);
    expect(after.source.clones?.map((k) => k.id)).toEqual(['t1']);
  });

  test('a send to a taken story-map slot inserts and pushes like storyMap.place', () => {
    const map = storyMapWith();
    const w = send({ target: map, places: [slotPlace(map, 's1', 0)] });
    const p = plan(w);
    expect(arriveOf(p).moves).toEqual([
      { id: 'st1', from: { zoneId: 'a', slot: 1 }, to: { zoneId: 'a', slot: 2 } },
      { id: 'st0', from: { zoneId: 'a', slot: 0 }, to: { zoneId: 'a', slot: 1 } },
    ]);
    const after = runMove(w, p);
    expect(slotsOf(after.target)).toEqual({ s1: 0, st0: 1, st1: 2 });
    expect(after.source.clones?.[0]?.of).toEqual({ boardId: 'b', cardId: 's1' });
    // The story map's own command lands the same drop the same way.
    const own = storyMapWith();
    own.cards.push(card('s1', { laneId: 'story', zoneId: null, x: 0, y: -SLOT_PITCH }));
    const placed = applyCommand(own, { type: 'storyMap.place', itemId: 's1', zoneId: 'a', slot: 0 }, write(1)).board;
    expect(slotsOf(placed)).toEqual(slotsOf(after.target));
  });

  test('a send onto a story map lands only in a column slot', () => {
    const map = storyMapWith();
    const words = 'a story map takes a card into a column slot';
    expect(refusal(send({ target: map, places: [{ ...slotPlace(map, 's1', 0), zoneId: null }] }))).toBe(words);
    expect(refusal(send({ target: map, places: [{ ...slotPlace(map, 's1', 0), y: 5 }] }))).toBe(words);
  });

  test('moves onto a story map from any other board are still refused', () => {
    const map = storyMapWith();
    expect(refusal(world({ target: map, places: [slotPlace(map, 'c1', 0)] }))).toBe(NO_CARDS_ONTO_STORY_MAP);
  });

  /**
   * Sends s1 out of a pending proposal of `members`, then undoes it as the store must (R11): the logged inverse's steps
   * in order, the move's undo planned by `planUnmove` where the log holds the bare `card.moveBack`.
   */
  const sendAndUndo = (members: Id[]) => {
    const propose: Command = { type: 'brainstorm.propose', title: 'Theme', description: '', cardIds: members };
    const source = { ...applyCommand(brainstorm(), propose, write(1)).board, version: 7 };
    const w = send({ source });
    const p = plan(w);
    const after = runMove(w, p);
    const logged = after.moveEntry;
    const move = moveStepOf(logged.command)!;
    const back = planUnmove(unmoveWorld(after, { moveEntry: { ...logged, command: move } }));
    if ('refused' in back) throw new Error(back.refused);
    const inverse = logged.inverse!.type === 'batch' ? logged.inverse!.commands : [logged.inverse!];
    let board = after.source;
    for (const [i, step] of inverse.entries()) {
      const command = step.type === 'card.moveBack' ? back.unmove : step;
      board = { ...applyCommand(board, command, write(after.source.version + 1 + i)).board };
    }
    return { source, p, after, inverse, undone: board };
  };
  const byId = (cards: Card[]) => [...cards].sort((a, b) => a.id.localeCompare(b.id));

  test('a send prunes a member of a 3-member proposal before it moves, and its inverse restores it (R11)', () => {
    const { source, p, after, inverse, undone } = sendAndUndo(['s1', 's2', 's3']);
    expect(p.move.type).toBe('batch');
    const steps = after.moveEntry.command.type === 'batch' ? after.moveEntry.command.commands : [];
    // The prune comes first, so the settle pass finds nothing left to prune.
    expect(steps.map((c) => c.type)).toEqual(['brainstorm.prune', 'card.moveToBoard']);
    expect(steps[0]).toMatchObject({ cardIds: ['s1'], withdraw: false });
    expect(after.source.brainstorm?.proposals[0]?.cardIds).toEqual(['s2', 's3']);
    expect(after.source.clones?.map((k) => k.id)).toEqual(['s1']);
    // The card comes back before its membership does.
    expect(inverse.map((c) => c.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
    expect(byId(undone.cards)).toEqual(byId(source.cards));
    expect(undone.brainstorm).toEqual(source.brainstorm);
    expect(undone.clones).toBeUndefined();
  });

  test('a send of a member of a 2-member proposal withdraws it, and its inverse restores it (R11)', () => {
    const { source, after, inverse, undone } = sendAndUndo(['s1', 's2']);
    const steps = after.moveEntry.command.type === 'batch' ? after.moveEntry.command.commands : [];
    expect(steps.map((c) => c.type)).toEqual(['brainstorm.prune', 'card.moveToBoard']);
    expect(steps[0]).toMatchObject({ cardIds: ['s1'], withdraw: true });
    expect(after.source.brainstorm?.proposals).toEqual([]);
    expect(inverse.map((c) => c.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
    expect(byId(undone.cards)).toEqual(byId(source.cards));
    expect(undone.brainstorm).toEqual(source.brainstorm);
  });

  test('a send outside every proposal is a bare move', () => {
    expect(plan(send()).move.type).toBe('card.moveToBoard');
  });

  test('only the server puts a move in a batch, and only behind its prunes', () => {
    const propose: Command = {
      type: 'brainstorm.propose',
      title: 'Theme',
      description: '',
      cardIds: ['s1', 's2', 's3'],
    };
    const source = applyCommand(brainstorm(), propose, write(1)).board;
    const batch = plan(send({ source })).move as Extract<Command, { type: 'batch' }>;
    // Sent by anyone else, its prune is held to the settle pass's rule and refused first.
    expect(() => applyCommand(source, batch, { ...write(2), serverNote: undefined })).toThrow(
      'sticky "s1" is still inside proposal "Theme"',
    );
    const [, bare] = batch.commands;
    expect(() => applyCommand(source, { type: 'batch', commands: [bare!, bare!] }, write(2))).toThrow(
      'cannot be part of a batch',
    );
    const [prune, move] = batch.commands;
    const other: Command = { type: 'card.update', cardId: 's2', patch: { title: 'X' } };
    for (const commands of [[move!, prune!], [other, move!], [move!]]) {
      expect(() => applyCommand(source, { type: 'batch', commands }, write(2))).toThrow('cannot be part of a batch');
    }
  });

  test('a left clone must show its own card on the target', () => {
    const w = send();
    const move = plan(w).move as Extract<Command, { type: 'card.moveToBoard' }>;
    const forge = (k: Partial<Clone>) => ({
      ...move,
      moved: { ...move.moved!, leftClones: [{ ...move.moved!.leftClones![0]!, ...k }] },
    });
    for (const bad of [forge({ of: { boardId: 'c', cardId: 's1' } }), forge({ of: { boardId: 'b', cardId: 'x1' } })]) {
      expect(() => applyCommand(w.source, bad, write(w.sourceSeq))).toThrow(/left clone "s1"/);
    }
  });

  test('undoing a send onto a story map puts the stories it pushed back, across the slice line too', () => {
    const map = storyMapWith();
    map.storyMap!.slice = 1;
    const w = send({ target: map, places: [slotPlace(map, 's1', 0)] });
    const after = runMove(w);
    expect(slotsOf(after.target)).toEqual({ s1: 0, st0: 1, st1: 2 });
    const p = planUnmove(unmoveWorld(after));
    if ('refused' in p) throw new Error(p.refused);
    expect((p.depart as Extract<Command, { type: 'card.depart' }>).moves).toEqual([
      { id: 'st0', from: { zoneId: 'a', slot: 1 }, to: { zoneId: 'a', slot: 0 } },
      { id: 'st1', from: { zoneId: 'a', slot: 2 }, to: { zoneId: 'a', slot: 1 } },
    ]);
    const undone = runUnmove(after, p);
    const spots = (b: Board) => b.cards.map((c) => [c.id, c.zoneId, c.x, c.y]);
    expect(spots(undone.target)).toEqual(spots(map));
    expect(slotsOf(undone.target)).toEqual(slotsOf(map));
    expect(undone.target.lanes).toEqual(map.lanes);
    // Slice membership: st0 is above the line again.
    const above = (b: Board) =>
      itemsOf(b)
        .filter((i) => i.slot < b.storyMap!.slice)
        .map((i) => i.id);
    expect(above(undone.target)).toEqual(['st0']);
  });

  /** A send of s1 onto slot 0 (pushing st0 to 1 and st1 to 2), then `command` on the map, logged at the map's next seq. */
  const sentThen = (command: Command) => {
    const map = storyMapWith();
    const after = runMove(send({ target: map, places: [slotPlace(map, 's1', 0)] }));
    const seq = after.target.version + 1;
    const r = applyCommand(after.target, command, write(seq));
    const later: Applied = { ...after, target: { ...r.board, version: seq } };
    const w = unmoveWorld(later, { targetChanges: [entry(seq, r.resolved, r.inverse, r.cardIds)] });
    const p = planUnmove(w);
    if ('refused' in p) throw new Error(p.refused);
    return { map, p, undone: runUnmove(later, p, w) };
  };
  const departMoves = (p: { depart: Command }) => (p.depart as Extract<Command, { type: 'card.depart' }>).moves;

  test('undoing a send onto a story map puts back a pushed story whose text was edited since', () => {
    const { map, p, undone } = sentThen({ type: 'card.update', cardId: 'st0', patch: { title: 'Edited' } });
    expect(departMoves(p)).toEqual([
      { id: 'st0', from: { zoneId: 'a', slot: 1 }, to: { zoneId: 'a', slot: 0 } },
      { id: 'st1', from: { zoneId: 'a', slot: 2 }, to: { zoneId: 'a', slot: 1 } },
    ]);
    expect(slotsOf(undone.target)).toEqual(slotsOf(map));
    expect(undone.target.lanes).toEqual(map.lanes);
    expect(slotErrors(undone.target)).toEqual([]);
  });

  test('undoing a send onto a story map leaves the top pushed story someone moved, and the stories below it', () => {
    const { p, undone } = sentThen({ type: 'storyMap.place', itemId: 'st0', zoneId: 'a', slot: 5 });
    expect(departMoves(p)).toBeUndefined();
    expect(slotsOf(undone.target)).toEqual({ st1: 2, st0: 5 });
    expect(slotErrors(undone.target)).toEqual([]);
  });

  test("a main board's move leaves no clone", () => {
    const p = plan(world());
    expect(movedOf(p).leftClones).toBeUndefined();
    expect(runMove(world(), p).source.clones).toBeUndefined();
  });

  test('planUnmove removes the left clone', () => {
    const after = runMove(send());
    const p = planUnmove(unmoveWorld(after));
    if ('refused' in p) throw new Error(p.refused);
    const undone = runUnmove(after, p);
    expect(undone.source.clones).toBeUndefined();
    expect(undone.source.cards.find((c) => c.id === 's1')).toEqual(brainstorm().cards[0]);
    expect(undone.target.cards.map((c) => c.id)).toEqual(['x1']);
  });

  test('more than MAX_CLONES sent is refused', () => {
    const source = brainstorm();
    source.clones = Array.from({ length: MAX_CLONES - 1 }, (_, i) =>
      clone(`k${i}`, { boardId: 'b', cardId: 'x1' }, { laneId: IDEAS_LANE }),
    );
    expect(refusal(send({ source, places: [place('s1'), place('s2', { x: 500 })] }))).toBe(
      `Ideas holds at most ${MAX_CLONES} linked clones`,
    );
    expect('refused' in planMove(send({ source }))).toBe(false);
  });
});
