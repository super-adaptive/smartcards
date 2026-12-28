import { Position } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { CARD_W } from '../../shared/layout';
import { lineEnds } from './RelationEdge';

const DOT_W = 14;
const ends = (sourceX: number, targetX: number) => ({
  sourceX,
  sourceY: 50,
  targetX,
  targetY: 50,
  sourcePosition: Position.Right,
  targetPosition: Position.Left,
});

describe('lineEnds', () => {
  it('keeps the right dot to the left dot when the `to` card is on the right', () => {
    const line = ends(200, 400);
    expect(lineEnds(line)).toEqual(line);
  });

  it('takes the facing sides when the `to` card is entirely on the left', () => {
    const from = 1000; // the `from` card's right dot
    const to = 100; // the `to` card's left dot
    expect(lineEnds(ends(from, to))).toEqual({
      ...ends(from - CARD_W - DOT_W, to + CARD_W + DOT_W),
      sourcePosition: Position.Left,
      targetPosition: Position.Right,
    });
  });

  it('keeps the usual sides while the cards overlap horizontally, as there are no facing sides', () => {
    const line = ends(300, 200);
    expect(lineEnds(line)).toEqual(line);
  });
});
