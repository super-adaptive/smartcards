import { describe, expect, test } from 'vitest';
import { cardRect, laneTops } from '../layout';
import { cardFixture, makeBoard } from '../testing';
import type { Board } from '../types';
import { renderBoardSvg } from './boardSvg';

/** 2 lanes, 2 columns (must, nice), 3 cards and 1 relation. */
function small(): Board {
  const b = makeBoard();
  b.layout = { headerWidth: 260, contentWidth: 1400 };
  b.cards = [
    cardFixture({ id: 'a', title: 'Alpha', statusId: 'done', x: 20, y: 20 }),
    cardFixture({ id: 'b', title: 'Beta', statusId: 'blocked', x: 240, y: 20 }),
    cardFixture({ id: 'c', title: 'Gamma', laneId: 'lane-b', zoneId: 'nice', x: 920, y: 20 }),
  ];
  b.relations = [{ id: 'r1', typeId: 'blocks', from: 'a', to: 'c' }];
  return b;
}
const count = (svg: string, re: RegExp) => svg.match(re)?.length ?? 0;

describe('renderBoardSvg (#56)', () => {
  test('a band per lane, a rect per card at its layout place in its status colour, a line per relation', () => {
    const b = small();
    const { svg, width } = renderBoardSvg(b);
    expect(width).toBe(260 + 1400);
    // Lane bands span the whole width.
    expect(count(svg, new RegExp(`<rect x="0" y="\\d+" width="${width}" height="240"`, 'g'))).toBe(2);
    const tops = laneTops(b, new Set());
    for (const c of b.cards) {
      const r = cardRect(c, tops, { headerWidth: 260 });
      const color = b.statuses.find((s) => s.id === c.statusId)!.color;
      // Shifted down by the column header row.
      expect(svg).toContain(`<rect x="${r.x}" y="${r.y + 44}" width="200" height="130" rx="8" fill="${color}"`);
    }
    expect(count(svg, /<line /g)).toBe(1);
    expect(svg).toContain('stroke-dasharray="8 6"');
    expect(svg).toContain('>Alpha<');
  });

  test('lane draws only that lane; problems outlines a cut-off card in red with a legend', () => {
    const b = small();
    expect(renderBoardSvg(b, { laneId: 'lane-b' }).svg).not.toContain('>Alpha<');
    b.cards[0]!.y = 200;
    const { svg } = renderBoardSvg(b, { problems: true });
    expect(svg).toContain('stroke="#d64545" stroke-width="4"');
    expect(svg).toContain('1 layout problem, outlined in red');
  });

  test('text is escaped', () => {
    const b = small();
    b.cards[0]!.title = '<script>&"';
    expect(renderBoardSvg(b).svg).toContain('&lt;script&gt;&amp;&quot;');
  });
});
