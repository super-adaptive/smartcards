import { describe, expect, test } from 'vitest';
import { stripRegistry } from './boardTypes/fixture';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { type Clone, type CloneSource, cloneEnd, cloneErrors, clonesOf, MAX_CLONES, placedItems } from './clones';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { CARD_W, GAP } from './layout';
import { boardCommandAction, boardCommandNeeds, can } from './permissions';
import { asAgentFor, asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, Command } from './types';
import { validateBoard } from './validate';

const STAMP = { by: asPerson, at: '2026-10-28T20:00:00.000Z' };

/** The owner board `own` (`main`) with cards c1, c2 and a clone k9 of x/c1; every other board is off the canvas. */
const SOURCES: Record<string, CloneSource> = {
  'own/c1': { boardType: 'main', card: 'card' },
  'own/c2': { boardType: 'main', card: 'card' },
  'own/k9': { boardType: 'main', card: { cloneOf: { boardId: 'x', cardId: 'c1' } } },
  'own/gone': { boardType: 'main', card: 'missing' },
  'strip/s1': { boardType: 'test-strip', card: 'card' },
  'off/c1': null,
};
const cloneSource: ApplyContext['cloneSource'] = (ref) => SOURCES[`${ref.boardId}/${ref.cardId}`] ?? null;

/** A new write, as the store applies it. */
const write = (over: Partial<ApplyContext> = {}, actor: Actor = asPerson): ApplyContext => ({
  actor,
  ...ctx(),
  boardTypes: BUILT_IN_BOARD_TYPES,
  cloneSource,
  ...over,
});
const verified: Partial<ApplyContext> = { verifiedRestore: () => true };
/** A replay: no board types, no clone source. */
const replay = (actor: Actor = asPerson): ApplyContext => ({ actor, ...ctx() });

const clone = (over: Partial<Clone> = {}): Clone => ({
  id: 'k1',
  of: { boardId: 'own', cardId: 'c1' },
  laneId: 'lane-a',
  zoneId: 'must',
  x: GAP,
  y: GAP,
  createdBy: STAMP,
  ...over,
});
const host = (...clones: Clone[]): Board => {
  const b = makeBoard();
  if (clones.length) b.clones = clones;
  return b;
};
const add = (over: object = {}): Command => ({
  type: 'clone.add',
  clone: { id: 'k1', of: { boardId: 'own', cardId: 'c1' }, laneId: 'lane-a', ...over },
});
const refusal = (board: Board, cmd: Command, c: ApplyContext = write()) => {
  try {
    applyCommand(board, cmd, c);
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('cloneErrors', () => {
  const errors = (...clones: unknown[]) => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c1' }));
    b.clones = clones as Clone[];
    return cloneErrors(b);
  };

  test('a board without clones, and a good one, have none', () => {
    expect(cloneErrors(makeBoard())).toEqual([]);
    expect(errors(clone())).toEqual([]);
    expect(validateBoard(host(clone()))).toEqual([]);
  });

  test('refuses a bad id, a duplicate id and an id a card holds', () => {
    expect(errors(clone({ id: 'no spaces' }))).toEqual(['clone no spaces: id must match /^[A-Za-z0-9_-]{1,128}$/']);
    expect(errors(clone({ id: 'k1' }), clone({ id: 'k1', of: { boardId: 'own', cardId: 'c2' } }))).toEqual([
      'duplicate card id "k1"',
    ]);
    expect(errors(clone({ id: 'c1' }))).toEqual(['duplicate card id "c1"']);
  });

  test('refuses a 501st clone', () => {
    const many = Array.from({ length: MAX_CLONES + 1 }, (_, i) =>
      clone({ id: `k${i}`, of: { boardId: 'own', cardId: `c${i}` } }),
    );
    expect(errors(...many)).toEqual(['a board holds at most 500 linked clones']);
  });

  test('refuses a clone of a card on this very board, and the same card twice', () => {
    expect(errors(clone({ of: { boardId: 'b1', cardId: 'c1' } }))).toEqual([
      'clone k1: of must be a card of another board',
    ]);
    expect(errors(clone(), clone({ id: 'k2' }))).toEqual(['card "c1" of board "own" is on this board twice']);
    expect(errors(clone({ of: { boardId: 'Bad Id', cardId: 'c1' } }))).toEqual([
      'clone k1: of must be a { boardId, cardId } with a valid board id',
    ]);
  });

  test('refuses a missing lane or column, a non-finite position and a missing createdBy', () => {
    expect(errors(clone({ laneId: 'nope' }))).toEqual(['clone k1: unknown lane "nope"']);
    expect(errors(clone({ zoneId: 'nope' }))).toEqual(['clone k1: unknown zone "nope"']);
    expect(errors(clone({ x: Number.NaN }))).toEqual(['clone k1: x must be a finite number']);
    expect(errors(clone({ y: Number.POSITIVE_INFINITY }))).toEqual(['clone k1: y must be a finite number']);
    expect(errors({ ...clone(), createdBy: undefined })).toEqual(['clone k1: createdBy must be a { by, at } stamp']);
  });

  test('a clone of a card that is gone is not an error (checked when made, never after)', () => {
    expect(errors(clone({ of: { boardId: 'never-existed', cardId: 'nope' } }))).toEqual([]);
  });

  test('is wired into validateBoard', () => {
    expect(validateBoard(host(clone({ laneId: 'nope' })))).toEqual(['clone k1: unknown lane "nope"']);
  });
});

describe('clone.add', () => {
  test('fills the whole clone, and its inverse removes it', () => {
    const b = makeBoard();
    const r = applyCommand(b, add({ x: 600, y: 40 }), write({ ...ctx(3) }));
    const whole = {
      id: 'k1',
      of: { boardId: 'own', cardId: 'c1' },
      laneId: 'lane-a',
      zoneId: 'must',
      x: 600,
      y: 40,
      createdBy: { by: asPerson, at: '2026-10-28T20:00:03.000Z' },
    };
    expect(r.board.clones).toEqual([whole]);
    expect(r.resolved).toEqual({ type: 'clone.add', clone: whole });
    expect(r.inverse).toEqual({ type: 'clone.remove', cloneId: 'k1' });
    expect(r.cardIds).toEqual(['k1']);
    expect(b.clones).toBeUndefined();
  });

  test("without x and y it lands on placeCard's free spot, clear of a card already there", () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c9', zoneId: 'must', x: GAP, y: GAP }));
    const r = applyCommand(b, add({ zoneId: 'must' }), write());
    expect(r.board.clones?.[0]).toMatchObject({ x: GAP * 2 + CARD_W, y: GAP, zoneId: 'must' });
  });

  test('without zoneId it joins the column under its x', () => {
    const r = applyCommand(makeBoard(), add({ x: 1000, y: GAP }), write());
    expect(r.board.clones?.[0]?.zoneId).toBe('nice');
  });

  test('a new id is drawn when none is sent', () => {
    const r = applyCommand(
      makeBoard(),
      { type: 'clone.add', clone: { of: { boardId: 'own', cardId: 'c1' }, laneId: 'lane-a' } },
      write(),
    );
    expect(r.board.clones?.[0]?.id).toBe('id-1');
    expect(r.cardIds).toEqual(['id-1']);
  });

  test('refuses, with the design phrases and codes', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'taken' }));
    const full = host(
      ...Array.from({ length: MAX_CLONES }, (_, i) => clone({ id: `f${i}`, of: { boardId: 'own', cardId: `f${i}` } })),
    );
    const cases: [string, Board, Command, ApplyContext, { code: string; message: string }][] = [
      [
        'a sent createdBy',
        b,
        add({ createdBy: STAMP }),
        write(),
        { code: 'invalid', message: "a clone's createdBy is set by the server" },
      ],
      [
        'a sent createdBy, undo flag on',
        b,
        add({ createdBy: STAMP }),
        write({ skipReactions: true }),
        { code: 'invalid', message: "a clone's createdBy is set by the server" },
      ],
      [
        'a malformed of',
        b,
        add({ of: { boardId: 'own' } }),
        write(),
        { code: 'invalid', message: 'a clone needs of: { boardId, cardId }' },
      ],
      [
        'of on this board',
        b,
        add({ of: { boardId: 'b1', cardId: 'c1' } }),
        write(),
        { code: 'invalid', message: 'card "c1" is already on this board' },
      ],
      [
        'no cloneSource',
        b,
        add(),
        write({ cloneSource: undefined }),
        { code: 'invalid', message: "clone sources can't be checked here" },
      ],
      [
        'a board off the canvas',
        b,
        add({ of: { boardId: 'off', cardId: 'c1' } }),
        write(),
        { code: 'not_found', message: 'board "off" is not on canvas "default"' },
      ],
      [
        'a missing card',
        b,
        add({ of: { boardId: 'own', cardId: 'gone' } }),
        write(),
        { code: 'not_found', message: 'card "gone" is not on board "own"' },
      ],
      [
        'a card that is a clone there',
        b,
        add({ of: { boardId: 'own', cardId: 'k9' } }),
        write(),
        {
          code: 'invalid',
          message: 'card "k9" on board "own" is a linked clone of card "c1" on board "x": clone that card',
        },
      ],
      [
        'a type pair without consent',
        b,
        add({ of: { boardId: 'strip', cardId: 's1' } }),
        write({ boardTypes: stripRegistry }),
        { code: 'invalid', message: 'a "test-strip" board\'s cards can\'t be cloned onto a "main" board' },
      ],
      [
        'a second clone of the same card',
        host(clone({ id: 'k2' })),
        add(),
        write(),
        { code: 'conflict', message: 'card "c1" of board "own" is already on this board: "k2"' },
      ],
      ['a 501st clone', full, add(), write(), { code: 'invalid', message: 'a board holds at most 500 linked clones' }],
      [
        'an id a card holds',
        b,
        add({ id: 'taken' }),
        write(),
        { code: 'conflict', message: 'card "taken" already exists' },
      ],
      [
        'an id a clone holds',
        host(clone({ id: 'k2', of: { boardId: 'own', cardId: 'c2' } })),
        add({ id: 'k2' }),
        write(),
        { code: 'conflict', message: 'card "k2" already exists' },
      ],
      ['a missing lane', b, add({ laneId: 'nope' }), write(), { code: 'not_found', message: 'lane "nope" not found' }],
      [
        'a missing column',
        b,
        add({ zoneId: 'nope' }),
        write(),
        { code: 'not_found', message: 'column "nope" not found' },
      ],
    ];
    for (const [what, board, cmd, c, want] of cases) expect([what, refusal(board, cmd, c)]).toEqual([what, want]);
  });

  test("a host of a type that doesn't take clone commands is refused by the type", () => {
    const strip = makeBoard();
    strip.type = 'test-strip';
    expect(refusal(strip, add(), write({ boardTypes: stripRegistry })).message).toBe(
      'board "b1" is a "test-strip" board, which does not allow "clone.add"',
    );
  });

  test('a card with the same id as a clone cannot be created', () => {
    expect(
      refusal(host(clone({ id: 'k1' })), { type: 'card.create', card: { id: 'k1', laneId: 'lane-a', title: 'T' } }),
    ).toEqual({ code: 'conflict', message: 'card "k1" already exists' });
  });

  test('on a host with value cards and settle on adds no settle step (characterisation)', () => {
    const b = makeBoard();
    b.lanes[0]!.valueCards.push({ id: 'v1', title: 'Goal', target: null, achieved: null });
    b.cards.push(cardFixture({ id: 'c1', valueCardIds: ['v1'] }));
    const r = applyCommand(b, add({ id: 'k1' }), write({ settle: true }));
    expect(r.resolved.type).toBe('clone.add');
    expect(r.inverse).toEqual({ type: 'clone.remove', cloneId: 'k1' });
    expect(r.board.lanes[0]!.valueCards[0]!.achieved).toBeNull();
  });

  test('replay takes the resolved clone as logged, with no source and its logged createdBy', () => {
    const logged = {
      ...clone({ id: 'k5', of: { boardId: 'off', cardId: 'anything' } }),
      createdBy: { by: asAgentSelf, at: '2026-01-01T00:00:00.000Z' },
    };
    const r = applyCommand(makeBoard(), { type: 'clone.add', clone: logged }, replay());
    expect(r.board.clones).toEqual([logged]);
    expect(r.resolved).toEqual({ type: 'clone.add', clone: logged });
  });
});

describe('clone.move, clone.remove and clone.restore', () => {
  test('move and remove refuse a missing clone', () => {
    const move: Command = { type: 'clone.move', cloneId: 'nope', laneId: 'lane-a', zoneId: 'must', x: 0, y: 0 };
    expect(refusal(host(clone()), move)).toEqual({ code: 'not_found', message: 'linked clone "nope" not found' });
    expect(refusal(host(clone()), { type: 'clone.remove', cloneId: 'nope' })).toEqual({
      code: 'not_found',
      message: 'linked clone "nope" not found',
    });
  });

  test('move refuses a missing lane or column', () => {
    const to = (laneId: string, zoneId: string | null): Command => ({
      type: 'clone.move',
      cloneId: 'k1',
      laneId,
      zoneId,
      x: 0,
      y: 0,
    });
    expect(refusal(host(clone()), to('nope', null)).code).toBe('not_found');
    expect(refusal(host(clone()), to('lane-a', 'nope')).code).toBe('not_found');
  });

  test("remove's inverse is the whole clone, and restore puts it back", () => {
    const b = host(clone({ id: 'k1' }), clone({ id: 'k2', of: { boardId: 'own', cardId: 'c2' } }));
    const r = applyCommand(b, { type: 'clone.remove', cloneId: 'k1' }, write());
    expect(r.inverse).toEqual({ type: 'clone.restore', clone: clone({ id: 'k1' }) });
    expect(r.cardIds).toEqual(['k1']);
    expect(r.board.clones?.map((k) => k.id)).toEqual(['k2']);
  });

  test('the four host commands report the clone as touched and run the layout check (F20)', () => {
    const b = host(clone({ id: 'k1', y: 40 }));
    const move: Command = { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: 'must', x: 100, y: 60 };
    expect(applyCommand(b, move, write()).cardIds).toEqual(['k1']);
    expect(applyCommand(b, { type: 'clone.remove', cloneId: 'k1' }, write()).cardIds).toEqual(['k1']);
    expect(applyCommand(makeBoard(), add(), write()).cardIds).toEqual(['k1']);
    expect(applyCommand(makeBoard(), { type: 'clone.restore', clone: clone() }, write(verified)).cardIds).toEqual([
      'k1',
    ]);
    // The layout check: a move below the lane's bottom (240) would cut the clone off.
    const below: Command = { ...move, y: 200 };
    expect(refusal(b, below).message).toBe(
      'linked clone "k1" would be cut off by lane "lane-a" (it needs a height of 330)',
    );
    const past: Command = { ...move, x: 1400 - CARD_W + 1 };
    expect(refusal(b, past).message).toBe('linked clone "k1" would be cut off by the right edge of the lanes');
    // Restoring is not a move and is never fit-checked: an undo of a remove always lands.
    expect(
      applyCommand(makeBoard(), { type: 'clone.restore', clone: clone({ y: 500 }) }, write(verified)).board.clones,
    ).toHaveLength(1);
  });

  test('restore is refused when the host already shows that card (F17), before validateBoard speaks', () => {
    const start = host(clone({ id: 'k1' }));
    const removed = applyCommand(start, { type: 'clone.remove', cloneId: 'k1' }, write());
    const second = applyCommand(removed.board, add({ id: 'k2' }), write());
    expect(refusal(second.board, removed.inverse!, write(verified))).toEqual({
      code: 'conflict',
      message: 'card "c1" of board "own" is already on this board: "k2"',
    });
  });

  test('restore refuses an id a card or clone holds, and a 501st', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'k1' }));
    expect(refusal(b, { type: 'clone.restore', clone: clone() }, write(verified)).code).toBe('conflict');
    const full = host(
      ...Array.from({ length: MAX_CLONES }, (_, i) => clone({ id: `f${i}`, of: { boardId: 'own', cardId: `f${i}` } })),
    );
    expect(refusal(full, { type: 'clone.restore', clone: clone() }, write(verified)).message).toBe(
      'a board holds at most 500 linked clones',
    );
  });

  test('restore puts the clone back exactly and skips the source checks', () => {
    const asked: string[] = [];
    const c = write({
      ...verified,
      cloneSource: (ref) => {
        asked.push(ref.cardId);
        return null;
      },
      boardTypes: stripRegistry,
    });
    const r = applyCommand(
      makeBoard(),
      { type: 'clone.restore', clone: clone({ of: { boardId: 'off', cardId: 'c1' } }) },
      c,
    );
    expect(r.board.clones).toEqual([clone({ of: { boardId: 'off', cardId: 'c1' } })]);
    expect(asked).toEqual([]);
  });

  test('a restore of a dangling clone succeeds (the card is gone, as it was when it left)', () => {
    const dangling = clone({ of: { boardId: 'own', cardId: 'gone' } });
    const r = applyCommand(makeBoard(), { type: 'clone.restore', clone: dangling }, write(verified));
    expect(r.board.clones).toEqual([dangling]);
    expect(r.inverse).toEqual({ type: 'clone.remove', cloneId: 'k1' });
  });
});

describe('inverses undo exactly', () => {
  const undone = (start: Board, cmd: Command, c = write(verified)) => {
    const r = applyCommand(start, cmd, c);
    const back = applyCommand(r.board, r.inverse!, write(verified));
    return { r, back: back.board };
  };

  test('add, move, remove, restore and a batch of two adds', () => {
    const empty = makeBoard();
    const one = host(clone({ id: 'k1' }));
    const move: Command = { type: 'clone.move', cloneId: 'k1', laneId: 'lane-b', zoneId: 'nice', x: 950, y: 70 };
    const batch: Command = {
      type: 'batch',
      commands: [add({ id: 'ka' }), add({ id: 'kb', of: { boardId: 'own', cardId: 'c2' } })],
    };
    const cases: [string, Board, Command][] = [
      ['add', empty, add()],
      ['move', one, move],
      ['remove', one, { type: 'clone.remove', cloneId: 'k1' }],
      ['restore', empty, { type: 'clone.restore', clone: clone() }],
      ['batch of two adds', empty, batch],
    ];
    for (const [what, start, cmd] of cases) {
      const { back } = undone(start, cmd);
      expect([what, back]).toEqual([what, start]);
    }
    expect('clones' in undone(empty, add()).back).toBe(false);
    expect('clones' in undone(empty, batch).back).toBe(false);
    expect('clones' in undone(one, { type: 'clone.remove', cloneId: 'k1' }).r.board).toBe(false);
  });
});

describe('a sent createdBy (PR9-RF4)', () => {
  test('is refused on a new write even when the undo flag is set', () => {
    for (const skipReactions of [false, true]) {
      expect(refusal(makeBoard(), add({ createdBy: STAMP }), write({ skipReactions })).message).toBe(
        "a clone's createdBy is set by the server",
      );
    }
  });
});

describe('clone.noted', () => {
  const noted = (cloneIds: string[] = ['k1']): Command => ({
    type: 'clone.noted',
    owner: { boardId: 'own', seq: 42, command: 'card.setStatus' },
    cloneIds,
  });

  test("changes nothing but the version's input; its inverse is null and its cardIds are its cloneIds", () => {
    const b = host(clone({ id: 'k1' }), clone({ id: 'k2', of: { boardId: 'own', cardId: 'c2' } }));
    const r = applyCommand(b, noted(['k1', 'k2']), write({ serverNote: true }));
    expect(r.board).toEqual(b);
    expect(r.inverse).toBeNull();
    expect(r.cardIds).toEqual(['k1', 'k2']);
    expect(r.resolved).toEqual(noted(['k1', 'k2']));
  });

  test('refuses an unknown clone on a new write, never on replay', () => {
    expect(refusal(host(), noted(), write({ serverNote: true }))).toEqual({
      code: 'not_found',
      message: 'linked clone "k1" not found',
    });
    expect(applyCommand(host(), noted(), replay()).cardIds).toEqual(['k1']);
  });

  test('refuses a malformed entry on a new write', () => {
    const bad = { type: 'clone.noted', owner: { boardId: 'own' }, cloneIds: ['k1'] } as unknown as Command;
    expect(refusal(host(clone()), bad, write({ serverNote: true })).code).toBe('invalid');
  });

  test('a batch may not carry it', () => {
    expect(refusal(host(clone()), { type: 'batch', commands: [noted()] }).message).toBe(
      'clone.noted cannot be part of a batch',
    );
  });

  test("with an actor off the host's roster changes nothing but the version (F1)", () => {
    const b = host(clone());
    const actors: Actor[] = [
      { kind: 'person', personId: 'p-olga' },
      { kind: 'agent', agentId: 'a-newcomer', initiative: 'self' },
      { kind: 'agent', agentId: 'a-newcomer', initiative: 'request', onBehalfOf: 'p-olga' },
    ];
    for (const actor of actors) {
      for (const c of [write({ serverNote: true }, actor), replay(actor)]) {
        const r = applyCommand(b, noted(), c);
        expect(r.board).toEqual(b);
        expect(r.board.people).toEqual(b.people);
        expect(r.board.agents).toEqual(b.agents);
      }
    }
    // Control: any other command from those actors still has to be on the roster.
    expect(refusal(b, { type: 'clone.remove', cloneId: 'k1' }, write({}, actors[0])).message).toBe(
      'unknown person "p-olga"',
    );
    expect(applyCommand(b, { type: 'clone.remove', cloneId: 'k1' }, write({}, asAgentFor)).board.agents).toHaveLength(
      1,
    );
  });
});

describe('a card command naming a clone', () => {
  test('says which board owns the card', () => {
    const b = host(clone({ id: 'k9', of: { boardId: 'x', cardId: 'c1' } }));
    expect(refusal(b, { type: 'card.setStatus', cardId: 'k9', statusId: 'done' })).toEqual({
      code: 'invalid',
      message: 'card "k9" is a linked clone of card "c1" on board "x": change it on that board',
    });
    expect(refusal(b, { type: 'card.setStatus', cardId: 'zzz', statusId: 'done' }).code).toBe('not_found');
  });
});

describe('cloneEnd', () => {
  test('reports card, card-gone and board-gone, and never throws (PR9-RF2)', () => {
    const own = makeBoard();
    own.id = 'own';
    own.cards.push(cardFixture({ id: 'c1' }));
    const k = clone({ of: { boardId: 'own', cardId: 'c1' } });
    const boards = new Map([['own', own]]);
    const lookup = (id: string) => boards.get(id);

    expect(cloneEnd(k, lookup)).toMatchObject({ kind: 'card', card: { id: 'c1' } });

    const deleted = applyCommand(own, { type: 'card.delete', cardId: 'c1' }, write());
    boards.set('own', deleted.board);
    expect(cloneEnd(k, lookup)).toEqual({ kind: 'card-gone', boardId: 'own', cardId: 'c1' });

    boards.delete('own');
    expect(cloneEnd(k, lookup)).toEqual({ kind: 'board-gone', boardId: 'own', cardId: 'c1' });

    boards.set('own', applyCommand(deleted.board, deleted.inverse!, write()).board);
    expect(cloneEnd(k, lookup)).toMatchObject({ kind: 'card', card: { id: 'c1' } });
  });

  test('passes a faster card lookup through', () => {
    const own = makeBoard();
    own.cards.push(cardFixture({ id: 'c1' }));
    const seen: string[] = [];
    cloneEnd(
      clone(),
      () => own,
      (b, id) => {
        seen.push(id);
        return b.cards[0];
      },
    );
    expect(seen).toEqual(['c1']);
  });
});

describe('clones in lanes and columns', () => {
  test("lane.growUp moves a lane's clones with its cards", () => {
    const b = host(
      clone({ id: 'k1', y: 20 }),
      clone({ id: 'k2', laneId: 'lane-b', y: 20, of: { boardId: 'own', cardId: 'c2' } }),
    );
    b.cards.push(cardFixture({ id: 'c5', y: 20 }));
    const r = applyCommand(b, { type: 'lane.growUp', laneId: 'lane-a', by: 40 }, write());
    expect(r.board.cards[0]!.y).toBe(60);
    expect(r.board.clones?.map((k) => [k.id, k.y])).toEqual([
      ['k1', 60],
      ['k2', 20],
    ]);
    expect(r.cardIds).toEqual([]);
    expect(applyCommand(r.board, r.inverse!, write()).board).toEqual(b);
  });

  test('lane.delete refuses a lane that holds clones', () => {
    const b = host(clone({ laneId: 'lane-b' }));
    expect(refusal(b, { type: 'lane.delete', laneId: 'lane-b' })).toEqual({
      code: 'conflict',
      message: 'lane "lane-b" still has 1 linked clone',
    });
    expect(applyCommand(b, { type: 'lane.delete', laneId: 'lane-a' }, write()).board.lanes).toHaveLength(1);
  });

  test("a lane can't shrink under a clone", () => {
    const b = host(clone({ y: 100 }));
    const shrink = (height: number): Command => ({ type: 'lane.update', laneId: 'lane-a', patch: { height } });
    expect(refusal(b, shrink(200)).message).toBe(
      'linked clone "k1" would be cut off by lane "lane-a" (it needs a height of 230)',
    );
    expect(applyCommand(b, shrink(230), write()).board.lanes[0]!.height).toBe(230);
    expect(applyCommand(b, shrink(400), write()).board.lanes[0]!.height).toBe(400);
  });

  test('the content width cannot shrink under a clone', () => {
    const b = host(clone({ x: 900, zoneId: null }));
    b.zones = [];
    const narrow: Command = { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 700 } } };
    expect(refusal(b, narrow).message).toContain('would cut off a card or zone (minimum 1120)');
  });

  test('placedItems lists the cards, then the clones', () => {
    const b = host(clone());
    b.cards.push(cardFixture({ id: 'c5' }));
    expect(placedItems(b).map((i) => i.id)).toEqual(['c5', 'k1']);
    expect(clonesOf(makeBoard())).toEqual([]);
  });

  test('a column that still holds a clone cannot go through config.update', () => {
    const b = host(clone({ zoneId: 'nice', x: 1000 }));
    const without: Command = { type: 'config.update', patch: { zones: [b.zones[0]!] } };
    expect(refusal(b, without)).toEqual({ code: 'conflict', message: 'zone "nice" is used by 1 card' });
  });
});

describe('a clone always fits (I1)', () => {
  test('a new clone.add that would be cut off is refused; replay takes it as logged', () => {
    expect(refusal(makeBoard(), add({ x: GAP, y: 200 })).message).toBe(
      'linked clone "k1" would be cut off by lane "lane-a" (it needs a height of 330)',
    );
    expect(refusal(makeBoard(), add({ x: 1300, y: GAP })).message).toBe(
      'linked clone "k1" would be cut off by the right edge of the lanes',
    );
    const logged = { ...clone({ y: 500 }) };
    expect(applyCommand(makeBoard(), { type: 'clone.add', clone: logged }, replay()).board.clones).toEqual([logged]);
  });

  test('an automatic spot below a full lane is refused, not placed cut off', () => {
    const b = makeBoard();
    b.lanes[0]!.height = 160;
    b.clones = [clone({ id: 'f1', of: { boardId: 'own', cardId: 'f1' }, x: GAP, y: GAP })];
    for (let i = 0; i < 4; i++) b.cards.push(cardFixture({ id: `c${i}`, x: GAP + (i + 1) * (CARD_W + GAP), y: GAP }));
    expect(refusal(b, add({ zoneId: 'must' })).message).toContain('would be cut off by lane "lane-a"');
  });

  test('a fitting add, then a move, then its inverse lands', () => {
    const added = applyCommand(makeBoard(), add({ x: GAP, y: 100 }), write());
    const move: Command = { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: 'must', x: 300, y: 60 };
    const moved = applyCommand(added.board, move, write());
    expect(applyCommand(moved.board, moved.inverse!, write()).board).toEqual(added.board);
  });
});

describe("clone.restore and clone.noted are the store's to vouch for (I3)", () => {
  const restore = (c: object = clone()): Command => ({ type: 'clone.restore', clone: c as Clone });
  const noted: Command = {
    type: 'clone.noted',
    owner: { boardId: 'own', seq: 1, command: 'card.update' },
    cloneIds: ['k1'],
  };

  test('a restore is refused on a new write unless the store verified it', () => {
    const forged = [
      clone(),
      clone({ of: { boardId: 'own', cardId: 'c2' } }),
      clone({ createdBy: { by: asAgentSelf, at: '1999-01-01T00:00:00.000Z' } }),
      { ...clone(), extra: 'junk' },
    ];
    for (const f of forged) {
      expect(refusal(makeBoard(), restore(f))).toEqual({
        code: 'conflict',
        message: 'restore must match a recorded deletion',
      });
      expect(refusal(makeBoard(), restore(f), write({ skipReactions: true })).code).toBe('conflict');
    }
  });

  test('the verification is asked about the command it will apply', () => {
    const seen: Command[] = [];
    const c = write({
      verifiedRestore: (cmd) => {
        seen.push(cmd);
        return false;
      },
    });
    expect(refusal(makeBoard(), restore(), c).code).toBe('conflict');
    expect(seen).toEqual([restore()]);
  });

  test('a verified restore is accepted, and stores only the named fields (M1)', () => {
    const r = applyCommand(makeBoard(), restore({ ...clone(), extra: 'junk' }), write(verified));
    expect(r.board.clones).toEqual([clone()]);
    expect(Object.keys(r.board.clones![0]!).sort()).toEqual(['createdBy', 'id', 'laneId', 'of', 'x', 'y', 'zoneId']);
  });

  test('a restore inside a batch goes through the same verification', () => {
    const batch: Command = { type: 'batch', commands: [restore()] };
    expect(refusal(makeBoard(), batch).message).toBe('restore must match a recorded deletion');
    expect(applyCommand(makeBoard(), batch, write(verified)).board.clones).toEqual([clone()]);
  });

  test('replay accepts a restore as logged', () => {
    expect(applyCommand(makeBoard(), restore(), replay()).board.clones).toEqual([clone()]);
  });

  test('clone.noted is refused on a new write unless the server marked it', () => {
    expect(refusal(host(clone()), noted)).toEqual({
      code: 'invalid',
      message: '"clone.noted" is written by the server only',
    });
    expect(refusal(host(clone()), noted, write({ skipReactions: true })).code).toBe('invalid');
    expect(applyCommand(host(clone()), noted, write({ serverNote: true })).cardIds).toEqual(['k1']);
  });

  test('replay accepts clone.noted as logged', () => {
    expect(applyCommand(host(), noted, replay()).cardIds).toEqual(['k1']);
  });

  test('no principal holds the need of clone.noted', () => {
    const needs = boardCommandNeeds(noted);
    expect(needs).toEqual([{ action: 'serverOnly', on: 'board' }]);
    for (const role of ['viewer', 'editor', 'admin'] as const) expect(can(role, 'serverOnly')).toBe(false);
    // A batch does not collapse it to a canvas manager's action either, wherever the step sits.
    for (const commands of [[noted], [add(), noted], [noted, add()]]) {
      expect(boardCommandNeeds({ type: 'batch', commands })).toEqual([{ action: 'serverOnly', on: 'board' }]);
    }
    for (const role of ['viewer', 'editor', 'admin'] as const) {
      expect(can(role, boardCommandAction({ type: 'batch', commands: [noted] }))).toBe(false);
    }
    expect(can(null, 'serverOnly')).toBe(false);
  });
});

describe('clone.repoint', () => {
  const repoint = (clones: object[]): Command =>
    ({ type: 'clone.repoint', from: { boardId: 'src', seq: 4 }, clones }) as Command;
  const to = { cloneId: 'k1', of: { boardId: 'new', cardId: 'c1' } };

  test('points the clone at the card on its new owner', () => {
    const r = applyCommand(host(clone()), repoint([to]), write({ serverNote: true }));
    expect(r.board.clones?.[0]?.of).toEqual({ boardId: 'new', cardId: 'c1' });
    expect(r.inverse).toBeNull();
    expect(r.cardIds).toEqual(['k1']);
  });

  test('refuses an unknown clone id, and a client (no serverNote)', () => {
    const unknown = repoint([{ ...to, cloneId: 'nope' }]);
    expect(refusal(host(clone()), unknown, write({ serverNote: true })).code).toBe('not_found');
    expect(refusal(host(clone()), repoint([to])).code).toBe('invalid');
  });

  test('is server-only for every role, and replays', () => {
    expect(boardCommandNeeds(repoint([]))[0]?.action).toBe('serverOnly');
    expect(applyCommand(host(clone()), repoint([to]), replay()).board.clones?.[0]?.of.boardId).toBe('new');
  });
});
