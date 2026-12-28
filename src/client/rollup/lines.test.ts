import { describe, expect, test } from 'vitest';
import type { BlockingLink } from '../../shared/rollup';
import type { Id } from '../../shared/types';
import { ARROW_FLOW, type LineNames, lineCard, lineEnds, tileLines } from './lines';

/** The tile each board sits under: two Technology boards, one each for Commercial, Finance & Risk and Operations. */
const TILE_OF = new Map<Id, string>([
  ['tech1', 'rollup:technology'],
  ['tech2', 'rollup:technology'],
  ['com1', 'rollup:commercial'],
  ['fin1', 'rollup:finance-risk'],
  ['ops1', 'rollup:operations'],
]);
const tileOf = (id: Id) => TILE_OF.get(id);
let seq = 0;
const block = (blocker: [Id, Id], waiting: [Id, Id]): BlockingLink => ({
  linkId: `l${++seq}`,
  blockerBoard: blocker[0],
  blockerCard: blocker[1],
  waitingBoard: waiting[0],
  waitingCard: waiting[1],
});

describe('tileLines: one line per pair of tiles that block each other', () => {
  test('three links Technology → Commercial and one Commercial → Finance give two lines, waiting at the waiting tile', () => {
    const lines = tileLines(
      [
        block(['tech1', 'a'], ['com1', 'x']),
        block(['tech2', 'b'], ['com1', 'y']),
        block(['tech1', 'c'], ['com1', 'z']),
        block(['com1', 'x'], ['fin1', 'f']),
      ],
      tileOf,
    );
    expect(lines.map((l) => l.id)).toEqual([
      'rollup:commercial--rollup:finance-risk',
      'rollup:commercial--rollup:technology',
    ]);
    const [toFinance, fromTech] = lines;
    expect(fromTech).toMatchObject({ a: 'rollup:commercial', b: 'rollup:technology', waits: ['rollup:commercial'] });
    expect(fromTech?.links).toHaveLength(3);
    expect(toFinance).toMatchObject({
      a: 'rollup:commercial',
      b: 'rollup:finance-risk',
      waits: ['rollup:finance-risk'],
    });
    expect(toFinance?.links).toHaveLength(1);
  });

  test('links both ways between Operations and Technology give one line that waits at both ends', () => {
    const lines = tileLines([block(['ops1', 'a'], ['tech1', 'b']), block(['tech2', 'c'], ['ops1', 'd'])], tileOf);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.waits).toEqual(['rollup:operations', 'rollup:technology']);
    expect(lines[0]?.links).toHaveLength(2);
  });

  test('a link inside one tile, or with an end on a board no tile shows, gives no line', () => {
    expect(tileLines([block(['tech1', 'a'], ['tech2', 'b'])], tileOf)).toEqual([]);
    expect(tileLines([block(['tech1', 'a'], ['gone', 'b'])], tileOf)).toEqual([]);
    expect(tileLines([block(['gone', 'a'], ['tech1', 'b'])], tileOf)).toEqual([]);
  });
});

describe('lineEnds: from the edge of one tile to the edge of the other, a gap short of each', () => {
  test('side by side: 6 units right of the left tile, 6 units left of the right tile, on the centre line', () => {
    const left = { x: 0, y: 0, w: 400, h: 300 };
    const right = { x: 1000, y: 0, w: 400, h: 300 };
    expect(lineEnds(left, right, 6)).toEqual({ x1: 406, y1: 150, x2: 994, y2: 150 });
  });

  test('on a diagonal the ends stay on the line between the centres', () => {
    const a = { x: 0, y: 0, w: 200, h: 200 };
    const b = { x: 1000, y: 1000, w: 200, h: 200 };
    const { x1, y1, x2, y2 } = lineEnds(a, b, 10);
    expect(x1).toBeCloseTo(210);
    expect(y1).toBeCloseTo(210);
    expect(x2).toBeCloseTo(990);
    expect(y2).toBeCloseTo(990);
  });
});

describe('lineCard: what hovering a line says', () => {
  const names: LineNames = {
    tile: (id) => ({ 'rollup:technology': 'Technology', 'rollup:commercial': 'Commercial' })[id] ?? id,
    tileOf,
    board: (id) => `Board ${id}`,
    card: (_board, card) => `Card ${card}`,
    notLive: (id) => id === 'com1',
  };

  test('per direction a heading with the count, at most five pairs and "+ n more"; a note per board not live', () => {
    const links = Array.from({ length: 7 }, (_, i) => block(['tech1', `t${i}`], ['com1', `c${i}`]));
    const [line] = tileLines([...links, block(['com1', 'back'], ['tech2', 'w'])], tileOf);
    const card = lineCard(line as NonNullable<typeof line>, names);
    expect(card.directions).toEqual([
      {
        title: 'Technology blocks Commercial (7)',
        pairs: [
          'Card t0 → Card c0',
          'Card t1 → Card c1',
          'Card t2 → Card c2',
          'Card t3 → Card c3',
          'Card t4 → Card c4',
        ],
        more: '+ 2 more',
      },
      { title: 'Commercial blocks Technology (1)', pairs: ['Card back → Card w'], more: null },
    ]);
    expect(card.notLive).toEqual(['Board com1 is not live; this may be out of date']);
  });

  test('the arrowhead is 90 flow units', () => {
    expect(ARROW_FLOW).toBe(90);
  });
});
