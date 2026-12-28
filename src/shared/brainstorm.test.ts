import { describe, expect, test } from 'vitest';
import { brainstormBoardType } from './boardTypes/brainstorm';
import { mainBoardType } from './boardTypes/main';
import {
  BUILT_IN_BOARD_TYPES,
  CLONE_HOST_COMMANDS,
  COMMAND_OWNER,
  crossBoard,
  REQUIRED_COMMANDS,
  typeAllows,
} from './boardTypes/registry';
import {
  archivedOf,
  BRAINSTORM_TYPE,
  BREAK_OPEN_MAX_RINGS,
  brainstormOf,
  breakOpenLayout,
  GATHER_GAP,
  gatherLayout,
  IDEAS_LANE,
  initBrainstorm,
  proposalRect,
  unsentOf,
} from './brainstorm';
import { type ApplyContext, applyCommand } from './commands';
import { createBoard } from './defaults';
import { boardLayout, CARD_H, CARD_W, GAP, rectsOverlap } from './layout';
import { BOARD_COMMAND_ACTIONS, boardCommandNeeds } from './permissions';
import { asAgentFor, asPerson, cardFixture, ctx } from './testing';
import type { Board, Card, Command } from './types';
import { validateBoard } from './validate';

const fresh = (): Board => {
  const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
  if (Array.isArray(made)) throw new Error(made.join());
  return made;
};
const withPerson = (b: Board): Board => ({ ...b, people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] });

describe('the brainstorm board', () => {
  test('init makes one lane and no columns', () => {
    const b = fresh();
    expect(b.type).toBe(BRAINSTORM_TYPE);
    expect(b.lanes).toEqual([{ id: IDEAS_LANE, title: 'Ideas', height: 2400, valueCards: [] }]);
    expect(b.zones).toEqual([]);
    expect(b.layout).toEqual({ headerWidth: 0, contentWidth: 3200 });
    expect(b.brainstorm).toEqual({ proposals: [] });
    expect(brainstormOf(b)).toEqual({ proposals: [] });
    expect(validateBoard(b)).toEqual([]);
  });

  test('has no value column, even when its stored layout still has one', () => {
    const old = { ...fresh(), layout: { headerWidth: 260, contentWidth: 3200 } };
    expect(validateBoard(old)).toEqual([]);
    expect(boardLayout(old)).toEqual({ headerWidth: 0, contentWidth: 3200 });
    // Only a brainstorm board may store a zero-width value column.
    const main = { ...createBoard('m', 'Main'), layout: { headerWidth: 0, contentWidth: 1400 } };
    expect(validateBoard(main).join()).toContain('headerWidth');
  });

  test('the registry holds the brainstorm type', () => {
    expect(BUILT_IN_BOARD_TYPES.list().map((t) => t.id)).toEqual(['main', 'story-map', 'brainstorm']);
    const owned = Object.entries(COMMAND_OWNER).filter(([c]) => c.startsWith('brainstorm.'));
    expect(owned.length).toBe(11);
    for (const [, owner] of owned) expect(owner).toBe('brainstorm');
  });

  test("main refuses brainstorm commands with PR 7's message", () => {
    const main = createBoard('m', 'Main');
    const c: ApplyContext = { actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true };
    const cmd: Command = { type: 'brainstorm.restore' };
    expect(() => applyCommand(main, cmd, c)).toThrow(
      'board "m" is a "main" board, which does not allow "brainstorm.restore"',
    );
  });

  test('the brainstorm type allows exactly its list', () => {
    const own = Object.keys(COMMAND_OWNER).filter((c) => c.startsWith('brainstorm.'));
    const allowed = [
      ...REQUIRED_COMMANDS,
      'card.create',
      'card.move',
      'card.delete',
      'card.restore',
      'card.moveToBoard',
      'card.moveBack',
      'note.add',
      'note.remove',
      'note.restore',
      'lane.update',
      'lane.growUp',
      ...CLONE_HOST_COMMANDS,
      ...own,
    ];
    expect(CLONE_HOST_COMMANDS).toContain('clone.repoint');
    for (const c of allowed) expect(typeAllows(brainstormBoardType, c), c).toBe(true);
    for (const c of [
      'card.setStatus',
      'card.toggleDone',
      'lane.create',
      'lane.delete',
      'lane.reorder',
      'checkIn.start',
      'clone.add',
      'card.arrive',
    ]) {
      expect(typeAllows(brainstormBoardType, c), c).toBe(false);
    }
    const listed = new Set<string>(allowed);
    for (const c of Object.keys(COMMAND_OWNER)) expect(typeAllows(brainstormBoardType, c), c).toBe(listed.has(c));
  });

  test("card.setStatus and card.toggleDone are refused on a brainstorm board, with PR 7's message", () => {
    const b = withPerson(fresh());
    const c: ApplyContext = { actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true };
    const card = cardFixture({ id: 's1', laneId: IDEAS_LANE, zoneId: null });
    const withCard = { ...b, cards: [card] };
    for (const cmd of [
      { type: 'card.setStatus', cardId: 's1', statusId: 'done' },
      { type: 'card.toggleDone', cardId: 's1' },
    ] as Command[]) {
      expect(() => applyCommand(withCard, cmd, c)).toThrow(
        `board "bs" is a "brainstorm" board, which does not allow "${cmd.type}"`,
      );
    }
  });

  test('crossBoard', () => {
    expect(brainstormBoardType.crossBoard).toEqual({
      cloneTo: [],
      cloneFrom: ['main', 'story-map'],
      transferTo: ['main', 'story-map'],
      transferFrom: [],
      linkTo: [],
      linkFrom: [],
    });
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'transfer', 'brainstorm', 'main')).toBe(true);
  });

  test('validate refuses a malformed gathered card', () => {
    const b = withPerson(fresh());
    const good = cardFixture({ id: 'g1', laneId: IDEAS_LANE, zoneId: null });
    const theme = cardFixture({ id: 't1', laneId: IDEAS_LANE, zoneId: null, gathered: [good] });
    expect(validateBoard({ ...b, cards: [theme] })).toEqual([]);

    const noAuthor = { ...good } as Record<string, unknown>;
    delete noAuthor.createdBy;
    const e1 = validateBoard({ ...b, cards: [{ ...theme, gathered: [noAuthor as never] }] });
    expect(e1.join()).toMatch(/card t1/);
    expect(e1.join()).toMatch(/createdBy/);
    const e2 = validateBoard({ ...b, cards: [{ ...theme, gathered: [{ ...good, title: 3 as never }] }] });
    expect(e2.join()).toMatch(/card t1.*title/);
    const e3 = validateBoard({ ...b, cards: [{ ...theme, gathered: [] }] });
    expect(e3.join()).toMatch(/card t1: a theme holds at least one sticky/);
  });
});

describe('brainstorm proposals', () => {
  const clock = ctx();
  const live = (): ApplyContext => ({
    actor: asPerson,
    ...clock,
    boardTypes: BUILT_IN_BOARD_TYPES,
    settle: true,
  });
  const sticky = (id: string, x: number, y: number) => cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, x, y });
  const boardWith = (...cards: Card[]): Board => ({ ...withPerson(fresh()), cards });
  const four = () =>
    boardWith(sticky('a', 100, 100), sticky('b', 400, 120), sticky('c', 700, 100), sticky('d', 1000, 100));
  const pos = (b: Board, id: string) => {
    const c = b.cards.find((x) => x.id === id)!;
    return { x: c.x, y: c.y };
  };
  type Propose = Extract<Command, { type: 'brainstorm.propose' }>;
  const propose = (b: Board, cardIds: string[], extra: Partial<Propose> = {}) =>
    applyCommand(b, { type: 'brainstorm.propose', title: 'Theme', description: 'why', cardIds, ...extra }, live());
  const steps = (c: Command): Command[] => (c.type === 'batch' ? c.commands : [c]);
  const move = (cardId: string, x: number, y: number): Command => ({
    type: 'card.move',
    cardId,
    laneId: IDEAS_LANE,
    zoneId: null,
    x,
    y,
  });

  test('propose gathers the members under the proposal card', () => {
    const b = four();
    const r = propose(b, ['a', 'b', 'c'], { at: { x: 200, y: 300 } });
    const p = brainstormOf(r.board)!.proposals[0]!;
    expect(p.cardIds).toEqual(['a', 'b', 'c']);
    expect(p.homes).toEqual({ a: { x: 100, y: 100 }, b: { x: 400, y: 120 }, c: { x: 700, y: 100 } });
    expect(p.at).toEqual({ x: 200, y: 300 });
    for (const id of p.cardIds) expect(pos(r.board, id)).toEqual(p.gathered[id]);
    // two columns; the first row is one card height and a gap below the proposal card
    expect(p.gathered.a!.y).toBe(300 + CARD_H + GATHER_GAP);
    expect(p.gathered.b!.x - p.gathered.a!.x).toBe(CARD_W + GATHER_GAP);
    expect(p.gathered.c!.y - p.gathered.a!.y).toBe(CARD_H + GATHER_GAP);
    expect(p.createdBy.by).toEqual(asPerson);
    const logged = r.resolved as Propose;
    expect(logged.proposalId).toBe(p.id);
    expect(logged.gathered).toEqual(p.gathered);
    expect(logged.homes).toEqual(p.homes);
    expect(logged.at).toEqual(p.at);
    expect(r.inverse?.type).toBe('brainstorm.withdraw');
  });

  test('without at, the block sits at the members centroid', () => {
    const p = brainstormOf(propose(four(), ['a', 'b']).board)!.proposals[0]!;
    expect(p.at).toEqual({ x: 250, y: 110 });
  });

  test('a sticky is in at most one proposal', () => {
    const r = propose(four(), ['a', 'b']);
    expect(() => propose(r.board, ['b', 'c'])).toThrow('sticky "b" is already in proposal "Theme"');
  });

  test('a proposal needs two stickies, and never a theme or a clone', () => {
    const b = four();
    expect(() => propose(b, ['a'])).toThrow('a proposal gathers at least 2 stickies');
    expect(() => propose(b, [])).toThrow('a proposal gathers at least 2 stickies');
    const themed: Board = { ...b, cards: [...b.cards, { ...sticky('t', 1300, 100), gathered: [sticky('g', 0, 0)] }] };
    expect(() => propose(themed, ['a', 't'])).toThrow('"t" is a theme, not a sticky');
    const cloned = { ...b, clones: [{ id: 'k' }] } as unknown as Board;
    expect(() => propose(cloned, ['a', 'k'])).toThrow('"k" is a clone, not a sticky');
  });

  test('propose refuses a sticky listed twice', () => {
    expect(() => propose(four(), ['a', 'b', 'a'])).toThrow('sticky "a" is listed twice');
  });

  test('proposals never overlap', () => {
    const b = boardWith(sticky('a', 100, 100), sticky('b', 140, 100), sticky('c', 120, 130), sticky('d', 160, 130));
    const one = propose(b, ['a', 'b']);
    const two = propose(one.board, ['c', 'd']);
    const [p, q] = brainstormOf(two.board)!.proposals;
    expect(rectsOverlap(proposalRect(two.board, p!), proposalRect(two.board, q!))).toBe(false);
    expect(q!.at.x).toBeGreaterThan(p!.at.x);
    // an explicit spot that would overlap is refused
    expect(() => propose(one.board, ['c', 'd'], { at: p!.at })).toThrow(/overlap/);
  });

  test('withdraw puts back members still where gathering left them', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    const p = brainstormOf(r.board)!.proposals[0]!;
    // b is nudged by someone, but stays inside the outline
    const moved = applyCommand(r.board, move('b', p.gathered.b!.x + 10, p.gathered.b!.y), live()).board;
    const w = applyCommand(moved, { type: 'brainstorm.withdraw', proposalId: p.id }, live());
    expect(brainstormOf(w.board)!.proposals).toEqual([]);
    expect(pos(w.board, 'a')).toEqual({ x: 100, y: 100 });
    expect(pos(w.board, 'c')).toEqual({ x: 700, y: 100 });
    expect(pos(w.board, 'b')).toEqual({ x: p.gathered.b!.x + 10, y: p.gathered.b!.y });
    const logged = w.resolved as Extract<Command, { type: 'brainstorm.withdraw' }>;
    expect(logged.moves).toEqual([
      { cardId: 'a', x: 100, y: 100 },
      { cardId: 'c', x: 700, y: 100 },
    ]);
    // the inverse re-applies the exact moves
    const back = applyCommand(w.board, w.inverse!, live());
    expect(brainstormOf(back.board)).toEqual(brainstormOf(moved));
    expect(pos(back.board, 'a')).toEqual(p.gathered.a);
    expect(pos(back.board, 'c')).toEqual(p.gathered.c);
    expect(pos(back.board, 'b')).toEqual(pos(moved, 'b'));
  });

  test('undoing a propose withdraws it', () => {
    const b = four();
    const r = propose(b, ['a', 'b']);
    const undone = applyCommand(r.board, r.inverse!, live());
    expect(brainstormOf(undone.board)!.proposals).toEqual([]);
    for (const id of ['a', 'b']) expect(pos(undone.board, id)).toEqual(pos(b, id));
  });

  test('reject is withdraw by the facilitator', () => {
    expect(BOARD_COMMAND_ACTIONS['brainstorm.reject']).toBe('manageBoard');
    expect(BOARD_COMMAND_ACTIONS['brainstorm.withdraw']).toBe('write');
    const r = propose(four(), ['a', 'b']);
    const p = brainstormOf(r.board)!.proposals[0]!;
    const rej = applyCommand(r.board, { type: 'brainstorm.reject', proposalId: p.id }, live());
    expect(rej.resolved.type).toBe('brainstorm.reject');
    expect(brainstormOf(rej.board)!.proposals).toEqual([]);
    expect(pos(rej.board, 'a')).toEqual({ x: 100, y: 100 });
    expect(rej.inverse?.type).toBe('brainstorm.restoreProposal');
    expect(() => applyCommand(r.board, { type: 'brainstorm.reject', proposalId: 'nope' }, live())).toThrow(/not found/);
  });

  test('prune: a member moved out of the outline leaves the proposal', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    const p = brainstormOf(r.board)!.proposals[0]!;
    const out = applyCommand(r.board, move('c', 2000, 1500), live());
    const parts = steps(out.resolved);
    expect(parts.map((s) => s.type)).toEqual(['card.move', 'brainstorm.prune']);
    expect(parts[1]).toEqual({ type: 'brainstorm.prune', proposalId: p.id, cardIds: ['c'], withdraw: false });
    expect(brainstormOf(out.board)!.proposals[0]!.cardIds).toEqual(['a', 'b']);
    // one undo step restores both
    const undo = applyCommand(out.board, out.inverse!, live());
    expect(brainstormOf(undo.board)!.proposals[0]!.cardIds).toEqual(['a', 'b', 'c']);
    expect(pos(undo.board, 'c')).toEqual(p.gathered.c);
    // a second one out leaves one: the proposal is withdrawn and no card else moves
    const out2 = applyCommand(out.board, move('b', 2000, 1000), live());
    const prune = steps(out2.resolved)[1] as Extract<Command, { type: 'brainstorm.prune' }>;
    expect(prune.withdraw).toBe(true);
    expect(brainstormOf(out2.board)!.proposals).toEqual([]);
    expect(pos(out2.board, 'a')).toEqual(p.gathered.a);
  });

  test('a deleted member is pruned', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    const del = applyCommand(r.board, { type: 'card.delete', cardId: 'a' }, live());
    expect(brainstormOf(del.board)!.proposals[0]!.cardIds).toEqual(['b', 'c']);
    // undo: the proposal comes back first, then the card
    const undo = applyCommand(del.board, del.inverse!, live());
    expect(brainstormOf(undo.board)!.proposals[0]!.cardIds).toEqual(['a', 'b', 'c']);
    expect(undo.board.cards.some((c) => c.id === 'a')).toBe(true);
  });

  test('a sticky dragged into an outline is not added', () => {
    const r = propose(four(), ['a', 'b']);
    const p = brainstormOf(r.board)!.proposals[0]!;
    const drop = applyCommand(r.board, move('d', p.gathered.a!.x, p.gathered.a!.y), live());
    expect(drop.resolved.type).toBe('card.move');
    expect(brainstormOf(drop.board)!.proposals[0]!.cardIds).toEqual(['a', 'b']);
  });

  test('replay applies the logged positions', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    // Replay onto a board where a layout would choose another spot: the logged positions still win.
    const crowded = four();
    const replayCtx: ApplyContext = { actor: asPerson, ...ctx() };
    const again = applyCommand(crowded, r.resolved, replayCtx);
    expect(brainstormOf(again.board)).toEqual(brainstormOf(r.board));
    for (const id of ['a', 'b', 'c']) expect(pos(again.board, id)).toEqual(pos(r.board, id));
    const id = brainstormOf(r.board)!.proposals[0]!.id;
    const w = applyCommand(r.board, { type: 'brainstorm.withdraw', proposalId: id }, live());
    const replayed = applyCommand(r.board, w.resolved, replayCtx);
    for (const c of ['a', 'b', 'c']) expect(pos(replayed.board, c)).toEqual(pos(w.board, c));
  });

  test('a forged restoreProposal is refused', () => {
    const r = propose(four(), ['a', 'b']);
    const real = brainstormOf(r.board)!.proposals[0]!;
    const forge = (board: Board, patch: Record<string, unknown>) =>
      applyCommand(
        board,
        {
          type: 'brainstorm.restoreProposal',
          proposal: { ...structuredClone(real), id: 'forged', cardIds: ['c', 'd'], ...patch } as never,
          moves: [],
        },
        live(),
      );
    const withGathered = {
      gathered: { c: { x: 5, y: 5 }, d: { x: 6, y: 6 } },
      homes: { c: { x: 5, y: 5 }, d: { x: 6, y: 6 } },
    };
    expect(forge(r.board, withGathered).board).toBeDefined();
    expect(() => forge(r.board, { ...withGathered, gathered: undefined })).toThrow(/gathered/);
    expect(() => forge(r.board, { ...withGathered, at: undefined })).toThrow(/at must be a point/);
    expect(() => forge(r.board, { ...withGathered, gathered: { c: { x: 5, y: 5 } } })).toThrow(/sticky "d"/);
    expect(() => forge(r.board, { ...withGathered, createdBy: 3 })).toThrow(/stamp/);
    expect(() => forge(r.board, { ...withGathered, cardIds: ['c', 'c'] })).toThrow(/repeat/);
    expect(() => forge(r.board, { ...withGathered, cardIds: ['c'] })).toThrow(/at least 2/);
    const themed: Board = {
      ...r.board,
      cards: r.board.cards.map((c) => (c.id === 'c' ? { ...c, gathered: [sticky('g', 0, 0)] } : c)),
    };
    expect(() => forge(themed, withGathered)).toThrow('"c" is a theme, not a sticky');
    const cloned = { ...r.board, clones: [{ id: 'c' }] } as unknown as Board;
    expect(() => forge(cloned, withGathered)).toThrow('"c" is a clone, not a sticky');
    // a member of another proposal
    const pts = { b: { x: 1, y: 1 }, c: { x: 2, y: 2 } };
    expect(() => forge(r.board, { ...withGathered, cardIds: ['b', 'c'], gathered: pts, homes: pts })).toThrow(
      /already in proposal/,
    );
    // a pending proposal id with another record
    expect(() => forge(r.board, { ...withGathered, id: real.id })).toThrow(/already pending/);
    expect(() =>
      applyCommand(
        r.board,
        {
          type: 'brainstorm.restoreProposal',
          proposal: { ...structuredClone(real), description: 'changed' },
          moves: [],
        },
        live(),
      ),
    ).toThrow(/already pending/);
    // moves of a card that is not a member
    expect(() =>
      applyCommand(
        r.board,
        { type: 'brainstorm.restoreProposal', proposal: real, moves: [{ cardId: 'd', x: 1, y: 1 }] },
        live(),
      ),
    ).toThrow(/cannot be moved/);
  });

  test('prune, undo, redo and undo again end in the right state', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    const full = brainstormOf(r.board)!.proposals[0]!;
    const pruned = applyCommand(r.board, move('c', 2000, 1500), live());
    const members = (b: Board) => brainstormOf(b)!.proposals[0]!.cardIds;
    expect(members(pruned.board)).toEqual(['a', 'b']);
    const undone = applyCommand(pruned.board, pruned.inverse!, live());
    expect(members(undone.board)).toEqual(['a', 'b', 'c']);
    expect(pos(undone.board, 'c')).toEqual(full.gathered.c);
    // redo: the logged change again; the undo's own inverse must be accepted too
    const redone = applyCommand(undone.board, pruned.resolved, live());
    expect(members(redone.board)).toEqual(['a', 'b']);
    const undoneAgain = applyCommand(redone.board, redone.inverse!, live());
    expect(members(undoneAgain.board)).toEqual(['a', 'b', 'c']);
    // the inverse of the undo (restoring the pruned record over the full one) is accepted
    const back = applyCommand(undone.board, undone.inverse!, live());
    expect(members(back.board)).toEqual(['a', 'b']);
  });

  test('validate refuses a stored proposal without its positions', () => {
    const r = propose(four(), ['a', 'b']);
    const bad = structuredClone(r.board);
    delete (bad.brainstorm!.proposals[0] as { gathered?: unknown }).gathered;
    expect(validateBoard(bad).join()).toMatch(/gathered must be a record/);
  });

  test('a sent prune only drops members that left', () => {
    const r = propose(four(), ['a', 'b', 'c']);
    const id = brainstormOf(r.board)!.proposals[0]!.id;
    const prune = (cardIds: string[]) =>
      applyCommand(r.board, { type: 'brainstorm.prune', proposalId: id, cardIds }, live());
    expect(() => prune(['a'])).toThrow('sticky "a" is still inside proposal "Theme"');
    expect(() => prune([])).toThrow('a prune names at least one sticky');
    expect(() => prune(['d'])).toThrow(/is not in proposal/);
  });

  test('gatherLayout is a grid of ceil(sqrt(n)) columns under the card', () => {
    const b = four();
    const l = gatherLayout(b, ['a', 'b', 'c', 'd'], { x: 400, y: 100 });
    expect(l.gathered.a!.y).toBe(100 + CARD_H + GATHER_GAP);
    expect(l.gathered.c!.y).toBe(l.gathered.a!.y + CARD_H + GATHER_GAP);
    expect(l.gathered.b!.x).toBe(l.gathered.a!.x + CARD_W + GATHER_GAP);
    expect(l.gathered.a!.x + (CARD_W * 2 + GATHER_GAP) / 2).toBe(400 + CARD_W / 2);
  });
});

describe('brainstorm themes', () => {
  const clock = ctx();
  const live = (): ApplyContext => ({
    actor: asPerson,
    ...clock,
    boardTypes: BUILT_IN_BOARD_TYPES,
    settle: true,
  });
  const replayCtx = (): ApplyContext => ({ actor: asPerson, ...clock });
  const sticky = (id: string, x: number, y: number) => cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, x, y });
  const boardWith = (...cards: Card[]): Board => ({ ...withPerson(fresh()), cards });
  const four = () =>
    boardWith(sticky('a', 100, 100), sticky('b', 400, 120), sticky('c', 700, 100), sticky('d', 1000, 100));
  const proposed = () =>
    applyCommand(
      four(),
      {
        type: 'brainstorm.propose',
        title: 'Theme',
        description: 'why',
        cardIds: ['a', 'b', 'c'],
        at: { x: 200, y: 300 },
      },
      live(),
    );
  const ids = (b: Board) => b.cards.map((c) => c.id);
  const themeOf = (b: Board) => b.cards.find((c) => c.gathered)!;
  const accepted = (extra: Record<string, unknown> = {}) => {
    const r = proposed();
    const proposalId = brainstormOf(r.board)!.proposals[0]!.id;
    const a = applyCommand(r.board, { type: 'brainstorm.accept', proposalId, ...extra } as Command, live());
    return { r, a, proposalId };
  };
  type Accept = Extract<Command, { type: 'brainstorm.accept' }>;
  type BreakOpen = Extract<Command, { type: 'brainstorm.breakOpen' }>;
  type Unaccept = Extract<Command, { type: 'brainstorm.unaccept' }>;
  const box = (x: number, y: number) => ({ x, y, w: CARD_W, h: CARD_H });

  test('accept makes one theme holding the members', () => {
    const { r, a, proposalId } = accepted();
    const p = brainstormOf(r.board)!.proposals[0]!;
    const theme = themeOf(a.board);
    expect(theme.x).toBe(200);
    expect(theme.y).toBe(300);
    expect(theme.title).toBe('Theme');
    expect(theme.description).toBe('why');
    expect(theme.typeId).toBeNull();
    expect(theme.laneId).toBe(IDEAS_LANE);
    expect(theme.statusId).toBe(a.board.statuses[0]!.id);
    expect(theme.createdBy.by).toEqual(asPerson);
    expect(theme.gathered!.map((g) => g.id)).toEqual(['a', 'b', 'c']);
    expect(theme.gathered).toEqual(p.cardIds.map((id) => r.board.cards.find((c) => c.id === id)));
    expect(ids(a.board)).toEqual([theme.id, 'd']);
    expect(brainstormOf(a.board)!.proposals).toEqual([]);
    expect(validateBoard(a.board)).toEqual([]);
    const logged = a.resolved as Accept;
    expect(logged).toMatchObject({ proposalId, themeId: theme.id, title: 'Theme', description: 'why' });
    expect(logged.createdBy).toEqual(theme.createdBy);
    expect(a.inverse?.type).toBe('brainstorm.unaccept');
  });

  test('accept takes the title and description given', () => {
    const theme = themeOf(accepted({ title: ' Better ', description: 'new' }).a.board);
    expect([theme.title, theme.description]).toEqual(['Better', 'new']);
    expect(() => accepted({ title: ' ' })).toThrow('a theme needs a title');
  });

  test('accept takes the members as they are in the turn', () => {
    const r = proposed();
    const id = brainstormOf(r.board)!.proposals[0]!.id;
    const gone = { ...r.board, cards: r.board.cards.filter((c) => c.id !== 'b') };
    const a = applyCommand(gone, { type: 'brainstorm.accept', proposalId: id }, live());
    expect(themeOf(a.board).gathered!.map((g) => g.id)).toEqual(['a', 'c']);
    const none = { ...r.board, cards: r.board.cards.filter((c) => c.id === 'd') };
    expect(() => applyCommand(none, { type: 'brainstorm.accept', proposalId: id }, live())).toThrow(/no stickies left/);
  });

  test('unaccept restores the board exactly', () => {
    const { r, a } = accepted();
    const u = applyCommand(a.board, a.inverse!, live());
    expect(u.board).toEqual(r.board);
    expect(u.inverse?.type).toBe('brainstorm.accept');
    const redo = applyCommand(u.board, u.inverse!, live());
    expect(redo.board).toEqual(a.board);
  });

  test('replay of an accept applies the logged theme', () => {
    const { r, a } = accepted();
    expect(applyCommand(r.board, a.resolved, replayCtx()).board).toEqual(a.board);
    const unlogged = { ...a.resolved, themeId: undefined } as Command;
    expect(() => applyCommand(r.board, unlogged, replayCtx())).toThrow(/logged accept/);
  });

  test('break open puts the stickies back with their ids', () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const b = applyCommand(a.board, { type: 'brainstorm.breakOpen', themeId: theme.id }, live());
    expect(ids(b.board).sort()).toEqual(['a', 'b', 'c', 'd']);
    const moves = (b.resolved as BreakOpen).moves!;
    expect(moves.map((m) => m.cardId)).toEqual(['a', 'b', 'c']);
    for (const m of moves) expect(b.board.cards.find((c) => c.id === m.cardId)).toMatchObject({ x: m.x, y: m.y });
    for (const x of b.board.cards) {
      for (const y of b.board.cards) {
        if (x !== y) expect(rectsOverlap(box(x.x, x.y), box(y.x, y.y))).toBe(false);
      }
    }
    expect(b.inverse).toEqual({ type: 'brainstorm.regather', theme });
    expect(validateBoard(b.board)).toEqual([]);
    const back = applyCommand(b.board, b.inverse!, live());
    expect(back.board).toEqual(a.board);
    expect(back.inverse?.type).toBe('brainstorm.breakOpen');
    expect(applyCommand(a.board, b.resolved, replayCtx()).board).toEqual(b.board);
  });

  test('breakOpenLayout skips cells that overlap cards', () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const open = breakOpenLayout(a.board, theme);
    const blocker = sticky('x', open[0]!.x, open[0]!.y);
    const next = breakOpenLayout({ ...a.board, cards: [...a.board.cards, blocker] }, theme);
    expect(next.map((n) => n.cardId)).toEqual(['a', 'b', 'c']);
    for (const n of next) expect(rectsOverlap(box(n.x, n.y), box(blocker.x, blocker.y))).toBe(false);
  });

  test("themes don't nest", () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const two = { ...a.board, cards: [...a.board.cards, sticky('e', 1400, 100)] };
    expect(() =>
      applyCommand(two, { type: 'brainstorm.propose', title: 'T', description: '', cardIds: [theme.id, 'e'] }, live()),
    ).toThrow(`"${theme.id}" is a theme, not a sticky`);
  });

  test('ids stay stable through accept, break open and undo', () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const b = applyCommand(a.board, { type: 'brainstorm.breakOpen', themeId: theme.id }, live());
    expect(['a', 'b', 'c'].every((id) => ids(b.board).includes(id))).toBe(true);
    const re = applyCommand(b.board, b.inverse!, live());
    expect(themeOf(re.board).id).toBe(theme.id);
    const un = applyCommand(re.board, a.inverse!, live());
    expect(ids(un.board)).toEqual(['a', 'b', 'c', 'd']);
  });

  test('a forged unaccept is refused', () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const real = (a.inverse as Unaccept).proposal;
    const un = (board: Board, patch: Record<string, unknown>, themeId = theme.id) =>
      applyCommand(
        board,
        { type: 'brainstorm.unaccept', themeId, proposal: { ...structuredClone(real), ...patch } as never },
        live(),
      );
    expect(un(a.board, {}).board).toBeDefined();
    expect(() => un(a.board, { gathered: undefined })).toThrow(/gathered/);
    expect(() => un(a.board, { cardIds: ['a'] })).toThrow(/at least 2/);
    const spots = { a: { x: 1, y: 1 }, b: { x: 1, y: 1 } };
    expect(() => un(a.board, { cardIds: ['a', 'b'], gathered: spots, homes: spots })).toThrow(
      /sticky "c" is not in proposal/,
    );
    expect(() => un(a.board, {}, 'd')).toThrow('"d" is not a theme');
    const clash = { ...a.board, cards: [...a.board.cards, sticky('b', 5, 5)] };
    expect(() => un(clash, {})).toThrow('card "b" already exists');
    const [first, ...rest] = theme.gathered!;
    const broken = {
      ...a.board,
      cards: a.board.cards.map((c) =>
        c.gathered ? { ...c, gathered: [{ ...first!, title: 3 as never }, ...rest] } : c,
      ),
    };
    expect(() => un(broken, {})).toThrow(/title/);
  });

  test('a forged regather is refused', () => {
    const { a } = accepted();
    const theme = themeOf(a.board);
    const b = applyCommand(a.board, { type: 'brainstorm.breakOpen', themeId: theme.id }, live());
    const re = (board: Board, patch: Record<string, unknown>) =>
      applyCommand(
        board,
        { type: 'brainstorm.regather', theme: { ...structuredClone(theme), ...patch } as never },
        live(),
      );
    const [first, ...rest] = theme.gathered!;
    expect(re(b.board, {}).board).toBeDefined();
    expect(() => re(b.board, { gathered: [] })).toThrow(/holds no stickies/);
    expect(() => re(b.board, { title: 3 })).toThrow(/title/);
    expect(() => re(b.board, { laneId: 'nope' })).toThrow(/lane/);
    expect(() => re(b.board, { statusId: 'nope' })).toThrow(/status/);
    expect(() => re(b.board, { createdBy: 3 })).toThrow(/stamp/);
    expect(() => re(b.board, { id: 'd' })).toThrow('card "d" already exists');
    expect(() => re(b.board, { gathered: [{ ...first!, title: '' }, ...rest] })).toThrow(/title/);
    expect(() => re(b.board, { gathered: [{ ...first!, id: 'zz' }] })).toThrow(/not found/);
    expect(() => re(a.board, {})).toThrow(`card "${theme.id}" already exists`);
  });
});

describe('the own-sticky rule (call 7)', () => {
  const rule = brainstormBoardType.viewerWrites!;
  const carol = 'u-carol';
  const by = (personId: string) => ({ at: '2026-11-10T09:00:00.000Z', by: { kind: 'person' as const, personId } });
  const sticky = (id: string, personId: string): Card =>
    cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, createdBy: by(personId) });
  const board = (): Board => ({ ...fresh(), cards: [sticky('mine', carol), sticky('bobs', 'u-bob')] });
  const move = (cardId: string): Command => ({
    type: 'card.move',
    cardId,
    laneId: IDEAS_LANE,
    zoneId: null,
    x: 1,
    y: 2,
  });

  test('names exactly the sticky commands, and the proposal restore of their undo (R14)', () => {
    expect([...rule.commands].sort()).toEqual([
      'brainstorm.restoreProposal',
      'card.create',
      'card.delete',
      'card.move',
      'card.restore',
      'card.update',
      'lane.update',
    ]);
  });

  test('the ideas lane height that a sticky write grew may come back with its undo, never alone (#46)', () => {
    const b = { ...board(), cards: [sticky('mine', carol), { ...sticky('bobs', 'u-bob'), y: 600 }] };
    const height = (h: number): Command => ({ type: 'lane.update', laneId: IDEAS_LANE, patch: { height: h } });
    const undo = (h: number): Command => ({
      type: 'batch',
      commands: [height(h), { type: 'card.delete', cardId: 'mine' }],
    });
    expect(rule.mayWrite(b, undo(2400), carol)).toBe(true);
    // Not alone, not cutting off someone else's sticky, not the title, not with someone else's sticky.
    expect(rule.mayWrite(b, height(2400), carol)).toBe(false);
    expect(rule.mayWrite(b, undo(700), carol)).toBe(false);
    const titled: Command = { type: 'lane.update', laneId: IDEAS_LANE, patch: { title: 'Mine', height: 2400 } };
    expect(rule.mayWrite(b, { type: 'batch', commands: [titled, move('mine')] }, carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'batch', commands: [height(2400), move('bobs')] }, carol)).toBe(false);
    // A growth only as far as the batch's own stickies need (the redo of a write that grew the lane), never further.
    const low = (y: number): Command => ({
      type: 'card.move',
      cardId: 'mine',
      laneId: IDEAS_LANE,
      zoneId: null,
      x: 1,
      y,
    });
    const redo = (y: number, h: number): Command => ({ type: 'batch', commands: [low(y), height(h)] });
    expect(rule.mayWrite(b, redo(2400, 2400 + CARD_H + GAP), carol)).toBe(true);
    expect(rule.mayWrite(b, redo(2400, 3000), carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'batch', commands: [move('mine'), height(100_000)] }, carol)).toBe(false);
  });

  test("a person's own sticky, and a new one, are theirs to write", () => {
    const b = board();
    expect(rule.mayWrite(b, { type: 'card.create', card: { laneId: IDEAS_LANE, title: 'Idea' } }, carol)).toBe(true);
    expect(rule.mayWrite(b, { type: 'card.update', cardId: 'mine', patch: { title: 'X' } }, carol)).toBe(true);
    expect(rule.mayWrite(b, move('mine'), carol)).toBe(true);
    expect(rule.mayWrite(b, { type: 'card.delete', cardId: 'mine' }, carol)).toBe(true);
    const gone = { ...b, cards: b.cards.filter((c) => c.id !== 'mine') };
    expect(rule.mayWrite(gone, { type: 'card.restore', card: sticky('mine', carol), relations: [] }, carol)).toBe(true);
  });

  test("someone else's sticky, a missing one, an agent's or a theme is not", () => {
    const b = board();
    expect(rule.mayWrite(b, move('bobs'), carol)).toBe(false);
    expect(rule.mayWrite(b, move('nope'), carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'card.delete', cardId: 'bobs' }, carol)).toBe(false);
    expect(rule.mayWrite(b, move('mine'), 'u-bob')).toBe(false);
    const agents = { ...sticky('bot', carol), createdBy: { at: by(carol).at, by: asAgentFor } };
    expect(rule.mayWrite({ ...b, cards: [agents] }, move('bot'), carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'card.restore', card: sticky('x', 'u-bob'), relations: [] }, carol)).toBe(false);
    const theme = { ...sticky('t', carol), gathered: [sticky('g', carol)] };
    expect(rule.mayWrite(b, { type: 'card.restore', card: theme, relations: [] }, carol)).toBe(false);
    expect(rule.mayWrite({ ...b, cards: [theme] }, move('t'), carol)).toBe(false);
  });

  test('a new sticky that relates to other cards, and a restore that brings relations, are not', () => {
    const b = board();
    expect(
      rule.mayWrite(b, { type: 'card.create', card: { laneId: IDEAS_LANE, title: 'I', relatedTo: [] } }, carol),
    ).toBe(true);
    const relating: Command = { type: 'card.create', card: { laneId: IDEAS_LANE, title: 'I', relatedTo: ['bobs'] } };
    expect(rule.mayWrite(b, relating, carol)).toBe(false);
    const relation = { id: 'r1', typeId: 'blocks', from: 'z', to: 'bobs' } as never;
    expect(rule.mayWrite(b, { type: 'card.restore', card: sticky('z', carol), relations: [relation] }, carol)).toBe(
      false,
    );
  });

  test("only a sticky's text and place are a viewer's to change (R6)", () => {
    const b = board();
    const update = (patch: object): Command => ({ type: 'card.update', cardId: 'mine', patch }) as Command;
    expect(rule.mayWrite(b, update({ title: 'T', description: 'D' }), carol)).toBe(true);
    expect(rule.mayWrite(b, update({}), carol)).toBe(true);
    for (const patch of [
      { owner: { kind: 'person', id: carol } },
      { link: 'https://example.com' },
      { typeId: 'risk' },
      { priority: 1 },
      { fields: {} },
      { typeData: {} },
      { valueCardIds: [] },
      { title: 'T', owner: null },
    ]) {
      expect(rule.mayWrite(b, update(patch), carol), JSON.stringify(patch)).toBe(false);
    }
    expect(rule.mayWrite(b, { type: 'card.update', cardId: 'mine' } as unknown as Command, carol)).toBe(false);
    const create = (extra: object): Command =>
      ({ type: 'card.create', card: { laneId: IDEAS_LANE, title: 'I', ...extra } }) as Command;
    expect(rule.mayWrite(b, create({ id: 'n', description: 'D', x: 1, y: 2, zoneId: null }), carol)).toBe(true);
    for (const extra of [
      { priority: 1 },
      { owner: null },
      { statusId: 'done' },
      { typeId: 'risk' },
      { typeData: {} },
      { fields: {} },
      { link: 'x' },
      { valueCardIds: [] },
      { zoneId: 'z' },
      { laneId: 'other' },
    ]) {
      expect(rule.mayWrite(b, create(extra), carol), JSON.stringify(extra)).toBe(false);
    }
    const moved = (extra: object) => ({ ...move('mine'), ...extra }) as Command;
    expect(rule.mayWrite(b, moved({ laneId: 'other' }), carol)).toBe(false);
    expect(rule.mayWrite(b, moved({ zoneId: 'z' }), carol)).toBe(false);
  });

  test('a batch qualifies only when every step does; anything else fails closed', () => {
    const b = board();
    const create: Command = { type: 'card.create', card: { id: 'new', laneId: IDEAS_LANE, title: 'I' } };
    expect(rule.mayWrite(b, { type: 'batch', commands: [create, move('new'), move('mine')] }, carol)).toBe(true);
    expect(rule.mayWrite(b, { type: 'batch', commands: [move('mine'), move('bobs')] }, carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'batch', commands: [] }, carol)).toBe(false);
    const nested: Command = { type: 'batch', commands: [{ type: 'batch', commands: [move('mine')] }] };
    expect(rule.mayWrite(b, nested, carol)).toBe(false);
    const lane: Command = { type: 'lane.update', laneId: IDEAS_LANE, patch: { title: 'X' } };
    expect(rule.mayWrite(b, lane, carol)).toBe(false);
    expect(rule.mayWrite(b, null as unknown as Command, carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'card.restore' } as unknown as Command, carol)).toBe(false);
    expect(rule.mayWrite(b, { type: 'card.move', cardId: 7 } as unknown as Command, carol)).toBe(false);
  });
});

describe('brainstorm theme undo is not forgeable', () => {
  const clock = ctx();
  const live = (): ApplyContext => ({ actor: asPerson, ...clock, boardTypes: BUILT_IN_BOARD_TYPES, settle: true });
  const sticky = (id: string, x: number, y: number) => cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, x, y });
  const base = (): Board => ({
    ...withPerson(fresh()),
    cards: [sticky('a', 100, 100), sticky('b', 400, 120), sticky('c', 700, 100), sticky('d', 1000, 100)],
  });
  const opened = () => {
    const r = applyCommand(
      base(),
      { type: 'brainstorm.propose', title: 'T', description: 'why', cardIds: ['a', 'b'], at: { x: 200, y: 300 } },
      live(),
    );
    const proposalId = brainstormOf(r.board)!.proposals[0]!.id;
    const a = applyCommand(r.board, { type: 'brainstorm.accept', proposalId }, live());
    const theme = a.board.cards.find((c) => c.gathered)!;
    const b = applyCommand(a.board, { type: 'brainstorm.breakOpen', themeId: theme.id }, live());
    return { a, b, theme };
  };
  const regather = (board: Board, theme: Card) => applyCommand(board, { type: 'brainstorm.regather', theme }, live());

  test('regather stores the card that sits on the board, not the sender copy', () => {
    const { b, theme } = opened();
    const lie = { ...theme.gathered![0]!, title: 'Forged', description: 'forged', statusId: 'x' };
    const r = regather(b.board, { ...theme, gathered: [lie, theme.gathered![1]!] });
    const stored = r.board.cards.find((c) => c.gathered)!.gathered![0]!;
    expect(stored.title).toBe(theme.gathered![0]!.title);
    expect(stored.statusId).toBe(theme.gathered![0]!.statusId);
    expect([stored.x, stored.y]).toEqual([theme.gathered![0]!.x, theme.gathered![0]!.y]);
  });

  test('regather refuses a theme, a clone, another lane and a repeat among the stickies', () => {
    const { b, theme } = opened();
    const [g1, g2] = theme.gathered!;
    const holder = cardFixture({ id: 'h', laneId: IDEAS_LANE, zoneId: null, gathered: [sticky('in', 0, 0)] });
    const withHolder = { ...b.board, cards: [...b.board.cards, holder] };
    expect(() => regather(withHolder, { ...theme, gathered: [{ ...g1!, id: 'h' }, g2!] })).toThrow(
      '"h" is a theme, not a sticky',
    );
    const cloned = {
      ...b.board,
      cards: [...b.board.cards, sticky('k', 0, 0)],
      clones: [{ id: 'k' }],
    } as unknown as Board;
    expect(() => regather(cloned, { ...theme, gathered: [{ ...g1!, id: 'k' }, g2!] })).toThrow(
      '"k" is a clone, not a sticky',
    );
    const elsewhere = {
      ...b.board,
      cards: b.board.cards.map((c) => (c.id === g1!.id ? { ...c, laneId: 'other' } : c)),
    };
    expect(() => regather(elsewhere, theme)).toThrow(/not in the ideas lane/);
    expect(() => regather(b.board, { ...theme, gathered: [g1!, g1!] })).toThrow('names a sticky twice');
  });

  test('the logged form of a forged regather replays to the live board', () => {
    const { b, theme } = opened();
    const lie = { ...theme.gathered![0]!, title: 'Forged', description: 'forged', statusId: 'x' };
    const r = regather(b.board, { ...theme, gathered: [lie, theme.gathered![1]!] });
    const replayed = applyCommand(b.board, r.resolved, { actor: asPerson, ...clock });
    expect(replayed.board).toEqual(r.board);
    expect(JSON.stringify(r.resolved)).not.toContain('Forged');
  });

  test('unaccept refuses a proposal naming a theme or a clone', () => {
    const { a, theme } = opened();
    const real = (a.inverse as Extract<Command, { type: 'brainstorm.unaccept' }>).proposal;
    const spot = { x: 5, y: 5 };
    const forged = {
      ...real,
      cardIds: [...real.cardIds, 'd'],
      gathered: { ...real.gathered, d: spot },
      homes: { ...real.homes, d: spot },
    };
    const un = (board: Board) =>
      applyCommand(board, { type: 'brainstorm.unaccept', themeId: theme.id, proposal: forged }, live());
    expect(un(a.board).board).toBeDefined();
    const dTheme = {
      ...a.board,
      cards: a.board.cards.map((c) => (c.id === 'd' ? { ...c, gathered: [sticky('q', 0, 0)] } : c)),
    };
    expect(() => un(dTheme)).toThrow('"d" is a theme, not a sticky');
    const dClone = { ...a.board, clones: [{ id: 'd' }] } as unknown as Board;
    expect(() => un(dClone)).toThrow('"d" is a clone, not a sticky');
  });

  test('breakOpenLayout refuses a theme outside the lane', () => {
    const { a, theme } = opened();
    expect(() => breakOpenLayout(a.board, { ...theme, x: 5000 })).toThrow('the theme is outside the lane');
    expect(() => breakOpenLayout(a.board, { ...theme, y: -50 })).toThrow('the theme is outside the lane');
  });

  test('a crowded lane hits the ring cap and is refused as no room, quickly', () => {
    const { a, theme } = opened();
    const t = { ...theme, x: 1600, y: 1200 };
    const crowd: Card[] = [];
    const reach = BREAK_OPEN_MAX_RINGS + 2;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        if (i || j) crowd.push(sticky(`z${i}_${j}`, t.x + i * (CARD_W + GATHER_GAP), t.y + j * (CARD_H + GATHER_GAP)));
      }
    }
    const board = { ...a.board, cards: [t, ...crowd] };
    const start = performance.now();
    expect(() => breakOpenLayout(board, t)).toThrow('there is no room to break the theme open');
    expect(() => applyCommand(board, { type: 'brainstorm.breakOpen', themeId: t.id }, live())).toThrow(
      'there is no room to break the theme open',
    );
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('sending (§8, call 6)', () => {
  const places = [{ cardId: 's1', laneId: 'l1', zoneId: null, x: 0, y: 0 }];
  const sendTo: Command = { type: 'card.moveToBoard', to: 'main', places };

  test('a send needs board admin on the brainstorm board, and write on both boards', () => {
    // The board's own type (fourth argument), never the own-sticky one, which the guard passes only to a viewer.
    expect(boardCommandNeeds(sendTo, undefined, undefined, brainstormBoardType)).toEqual([
      { action: 'write', on: 'board' },
      { action: 'manageBoard', on: 'board' },
      { action: 'write', on: { boardId: 'main' } },
    ]);
    // Its undo too, with the target the server names.
    const back: Command = { type: 'card.moveBack', moveSeq: 3 };
    expect(boardCommandNeeds(back, 'main', undefined, brainstormBoardType)).toContainEqual({
      action: 'manageBoard',
      on: 'board',
    });
    // A move from a main board needs no more than UR5's.
    expect(boardCommandNeeds(sendTo, undefined, undefined, mainBoardType)).toEqual([
      { action: 'write', on: 'board' },
      { action: 'write', on: { boardId: 'main' } },
    ]);
  });

  test('the story map takes sent cards and shows their clones', () => {
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'transfer', 'brainstorm', 'story-map')).toBe(true);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'clone', 'story-map', 'brainstorm')).toBe(true);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'transfer', 'main', 'story-map')).toBe(false);
    const map = BUILT_IN_BOARD_TYPES.get('story-map')!;
    expect(typeAllows(map, 'card.arrive')).toBe(true);
    expect(typeAllows(map, 'card.depart')).toBe(true);
    expect(brainstormBoardType.leavesCloneOnMove).toBe(true);
  });
});

describe('closing the session (§9)', () => {
  const clock = ctx();
  const live = (): ApplyContext => ({ actor: asPerson, ...clock, boardTypes: BUILT_IN_BOARD_TYPES, settle: true });
  const replay = (): ApplyContext => ({ actor: asPerson, ...ctx() });
  const sticky = (id: string, x: number, y: number) => cardFixture({ id, laneId: IDEAS_LANE, zoneId: null, x, y });
  const pos = (b: Board, id: string) => {
    const c = b.cards.find((x) => x.id === id)!;
    return { x: c.x, y: c.y };
  };
  /** Stickies a to e: a pending proposal of a and b, another of c and d (d nudged inside its outline), e loose. */
  const session = () => {
    let b: Board = {
      ...withPerson(fresh()),
      cards: [
        sticky('a', 100, 100),
        sticky('b', 400, 100),
        sticky('c', 900, 100),
        sticky('d', 1200, 100),
        sticky('e', 2000, 1500),
      ],
    };
    const run = (cmd: Command) => {
      b = applyCommand(b, cmd, live()).board;
    };
    run({ type: 'brainstorm.propose', title: 'One', description: '', cardIds: ['a', 'b'] });
    run({ type: 'brainstorm.propose', title: 'Two', description: '', cardIds: ['c', 'd'] });
    const two = brainstormOf(b)!.proposals[1]!;
    run({
      type: 'card.move',
      cardId: 'd',
      laneId: IDEAS_LANE,
      zoneId: null,
      x: two.gathered.d!.x + 8,
      y: two.gathered.d!.y,
    });
    return b;
  };
  type Archive = Extract<Command, { type: 'brainstorm.archive' }>;

  test('archive withdraws pending proposals and stamps the board', () => {
    const b = session();
    const pending = structuredClone(brainstormOf(b)!.proposals);
    expect(pending.map((p) => p.cardIds)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    const nudged = pos(b, 'd');
    const r = applyCommand(b, { type: 'brainstorm.archive' }, live());
    expect(brainstormOf(r.board)!.proposals).toEqual([]);
    expect(archivedOf(r.board)).toEqual({ by: asPerson, at: clock.now });
    // Members still where gathering left them go home, as a withdraw sends them; the nudged one stays.
    expect(pos(r.board, 'a')).toEqual({ x: 100, y: 100 });
    expect(pos(r.board, 'b')).toEqual({ x: 400, y: 100 });
    expect(pos(r.board, 'c')).toEqual({ x: 900, y: 100 });
    expect(pos(r.board, 'd')).toEqual(nudged);
    // The logged form carries what it withdrew, where it moved cards and the stamp: replay recomputes nothing.
    const logged = r.resolved as Archive;
    expect(logged.withdrawn).toEqual(pending);
    expect(logged.moves).toEqual([
      { cardId: 'a', x: 100, y: 100 },
      { cardId: 'b', x: 400, y: 100 },
      { cardId: 'c', x: 900, y: 100 },
    ]);
    expect(logged.archived).toEqual({ by: asPerson, at: clock.now });
    const again = applyCommand(b, logged, replay());
    expect(brainstormOf(again.board)).toEqual(brainstormOf(r.board));
    expect(archivedOf(again.board)).toEqual(archivedOf(r.board));
    for (const id of ['a', 'b', 'c', 'd', 'e']) expect(pos(again.board, id)).toEqual(pos(r.board, id));
    expect(BOARD_COMMAND_ACTIONS['brainstorm.archive']).toBe('manageBoard');
    expect(BOARD_COMMAND_ACTIONS['brainstorm.restore']).toBe('manageBoard');
    // Once.
    expect(() => applyCommand(r.board, { type: 'brainstorm.archive' }, live())).toThrow(
      'board "bs" is already archived',
    );
  });

  test('an archived board refuses every write but restore', () => {
    const archived = applyCommand(session(), { type: 'brainstorm.archive' }, live()).board;
    const rename: Command = { type: 'card.update', cardId: 'e', patch: { title: 'Changed' } };
    const refused: Command[] = [
      { type: 'card.create', card: { id: 'n', laneId: IDEAS_LANE, title: 'New', x: 10, y: 10 } },
      rename,
      { type: 'card.move', cardId: 'e', laneId: IDEAS_LANE, zoneId: null, x: 30, y: 30 },
      { type: 'card.delete', cardId: 'e' },
      { type: 'brainstorm.propose', title: 'Late', description: '', cardIds: ['a', 'e'] },
      { type: 'lane.update', laneId: IDEAS_LANE, patch: { title: 'Renamed' } },
      { type: 'board.setEditing', editing: 'named' },
      { type: 'batch', commands: [rename] },
    ];
    for (const cmd of refused) {
      expect(() => applyCommand(archived, cmd, live()), cmd.type).toThrow('board "bs" is archived');
    }
    const back = applyCommand(archived, { type: 'brainstorm.restore' }, live());
    expect(archivedOf(back.board)).toBeNull();
    // Live again: writes land.
    expect(applyCommand(back.board, rename, live()).board.cards.find((c) => c.id === 'e')!.title).toBe('Changed');
    // A restore or an archive is never part of a new batch (R14): the store re-places a restored board on its own.
    const both: Command = { type: 'batch', commands: [{ type: 'brainstorm.restore' }, rename] };
    expect(() => applyCommand(archived, both, live())).toThrow('brainstorm.restore cannot be part of a batch');
    const closing: Command = { type: 'batch', commands: [rename, { type: 'brainstorm.archive' }] };
    expect(() => applyCommand(back.board, closing, live())).toThrow('brainstorm.archive cannot be part of a batch');
    expect(() => applyCommand(back.board, { type: 'brainstorm.restore' }, live())).toThrow(
      'board "bs" is not archived',
    );
  });

  test('restore undoes archive exactly', () => {
    const b = session();
    const r = applyCommand(b, { type: 'brainstorm.archive' }, live());
    expect(r.inverse?.type).toBe('brainstorm.restore');
    const back = applyCommand(r.board, r.inverse!, live());
    expect(archivedOf(back.board)).toBeNull();
    expect(back.board.archived).toBeUndefined();
    expect(brainstormOf(back.board)).toEqual(brainstormOf(b));
    for (const id of ['a', 'b', 'c', 'd', 'e']) expect(pos(back.board, id)).toEqual(pos(b, id));
    // Its own undo archives again; replay of the logged restore gives the same board.
    expect(back.inverse).toEqual({ type: 'brainstorm.archive' });
    const replayed = applyCommand(r.board, back.resolved, replay());
    expect(brainstormOf(replayed.board)).toEqual(brainstormOf(back.board));
    for (const id of ['a', 'b', 'c', 'd']) expect(pos(replayed.board, id)).toEqual(pos(b, id));
    // A plain restore (the canvas menu's) brings the board back without the withdrawn proposals.
    const plain = applyCommand(r.board, { type: 'brainstorm.restore' }, live());
    expect(archivedOf(plain.board)).toBeNull();
    expect(brainstormOf(plain.board)!.proposals).toEqual([]);
  });

  test('unsentOf counts what a close leaves on the board', () => {
    const b = session();
    const themed: Board = { ...b, cards: [...b.cards, { ...sticky('t', 2400, 900), gathered: [sticky('g', 0, 0)] }] };
    expect(unsentOf(themed)).toEqual({ stickies: 5, themes: 1, proposals: 2, total: 6 });
  });
});
