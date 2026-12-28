import { describe, expect, test } from 'vitest';
import {
  appendColumn,
  COMMON_COLUMN_ICONS,
  ICON_PACKS,
  isColumnIcon,
  isColumnImage,
  isPackIcon,
  lookErrors,
  lucideFileName,
  moveColumn,
  NEW_COLUMN_W,
  resizeColumn,
  searchColumnIcons,
} from './columns';
import { applyCommand } from './commands';
import { asPerson, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

const zones = [
  { id: 'a', name: 'A', x: 0, width: 400 },
  { id: 'b', name: 'B', x: 400, width: 300 },
  { id: 'c', name: 'C', x: 700, width: 200 },
];

describe('column geometry', () => {
  test('append puts a new column at the right edge', () => {
    expect(appendColumn(zones, { id: 'd', name: 'D' }, 1400).at(-1)).toEqual({
      id: 'd',
      name: 'D',
      x: 900,
      width: NEW_COLUMN_W,
    });
  });
  test("a board's first column spans the content width", () => {
    expect(appendColumn<(typeof zones)[number]>([], { id: 'd', name: 'D' }, 1400)).toEqual([
      { id: 'd', name: 'D', x: 0, width: 1400 },
    ]);
  });
  test('resize moves the columns to the right along', () => {
    expect(resizeColumn(zones, 'b', 500).map((z) => [z.x, z.width])).toEqual([
      [0, 400],
      [400, 500],
      [900, 200],
    ]);
  });
  test('move swaps neighbours and packs from the left', () => {
    expect(moveColumn(zones, 'b', -1).map((z) => [z.id, z.x])).toEqual([
      ['b', 0],
      ['a', 300],
      ['c', 700],
    ]);
    expect(moveColumn(zones, 'c', 1)).toEqual(zones);
  });
  test('images are raster data URLs only', () => {
    expect(isColumnImage('data:image/webp;base64,UklGRg==')).toBe(true);
    expect(isColumnImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isColumnImage('https://example.com/logo.png')).toBe(false);
  });
});

describe('clones move with their column', () => {
  const board = (): Board => {
    const b = makeBoard();
    b.clones = [
      {
        id: 'k1',
        of: { boardId: 'own', cardId: 'c1' },
        laneId: 'lane-a',
        zoneId: 'nice',
        x: 920,
        y: 20,
        createdBy: { by: asPerson, at: '2026-10-28T20:00:00.000Z' },
      },
    ];
    return b;
  };
  const run = (b: Board, cmd: Command) => applyCommand(b, cmd, { actor: asPerson, ...ctx() });

  test('zone.update width: the column to the right moves, and so does its clone', () => {
    const r = run(board(), { type: 'zone.update', zoneId: 'must', patch: { width: 1000 } });
    expect(r.board.clones?.[0]).toMatchObject({ x: 1020, zoneId: 'nice' });
    expect(r.cardIds).toEqual([]);
    expect(run(r.board, r.inverse!).board).toEqual(board());
  });

  test('zone.move: the swapped columns carry their clones', () => {
    const r = run(board(), { type: 'zone.move', zoneId: 'nice', step: -1 });
    expect(r.board.clones?.[0]).toMatchObject({ zoneId: 'nice', x: 20 });
  });

  test("zone.remove is refused while a clone is in the column, and a column's first adopters include clones", () => {
    const b = board();
    expect(() => run(b, { type: 'zone.remove', zoneId: 'nice' })).toThrow('zone "nice" is used by 1 card');
    // A board with no columns: its first column takes in the clone, and undoing it sends the clone back to no column.
    const none = board();
    none.zones = [];
    none.clones![0]!.zoneId = null;
    const r = run(none, { type: 'zone.add', zone: { id: 'col', name: 'Col' } });
    expect(r.board.clones?.[0]?.zoneId).toBe('col');
    expect(run(r.board, r.inverse!).board).toEqual(none);
  });
});

describe('column icons', () => {
  test('any Lucide icon is accepted by its component name, nothing else', () => {
    for (const name of ['Users', 'Store', 'Building2', 'ChartBar', 'Map', 'ShoppingBasket']) {
      expect(isColumnIcon(name)).toBe(true);
    }
    for (const name of ['store', 'shopping-cart', 'NoSuchIcon', '', 'constructor', 'toString']) {
      expect(isColumnIcon(name)).toBe(false);
    }
    expect(lookErrors('Column "a"', { icon: 'Store' })).toEqual([]);
    expect(lookErrors('Column "a"', { icon: 'Nope' })).toEqual(['Column "a": unknown icon "Nope"']);
  });

  test('a pack icon is accepted by the form of its id: a known pack and a kebab-case name', () => {
    expect(ICON_PACKS.map((p) => p.prefix)).toEqual(['tabler', 'ph', 'mdi', 'simple-icons']);
    for (const id of [
      'tabler:building-store',
      'ph:storefront-bold',
      'mdi:store',
      'simple-icons:jira',
      'mdi:numeric-1',
    ]) {
      expect(isPackIcon(id)).toBe(true);
      expect(isColumnIcon(id)).toBe(true);
    }
    for (const id of [
      'lucide:store',
      'fa:store',
      'tabler:',
      'tabler:Store',
      'tabler:a--b',
      'tabler:a/b',
      ':store',
      'tabler:-a',
    ]) {
      expect(isPackIcon(id)).toBe(false);
      expect(isColumnIcon(id)).toBe(false);
    }
  });

  test('every common icon is a Lucide icon', () => {
    expect(COMMON_COLUMN_ICONS.filter((n) => !isColumnIcon(n))).toEqual([]);
  });

  test('a name maps to the file Lucide loads it from', () => {
    expect(lucideFileName('Building2')).toBe('building-2');
    expect(lucideFileName('ChartBar')).toBe('chart-bar');
    expect(lucideFileName('Nope')).toBeUndefined();
  });

  test('search matches the words of a name, common icons first', () => {
    const store = searchColumnIcons('store');
    expect(store.names).toContain('Store');
    expect(searchColumnIcons('chart bar').names).toContain('ChartBar');
    expect(searchColumnIcons('chart').names.slice(0, 3)).toEqual(['ChartBar', 'ChartLine', 'ChartPie']);
    expect(searchColumnIcons('zzzz')).toEqual({ names: [], more: 0 });
  });

  test('search returns at most the limit and counts the rest', () => {
    const all = searchColumnIcons('a', 1_000_000);
    const some = searchColumnIcons('a', 10);
    expect(some.names).toEqual(all.names.slice(0, 10));
    expect(some.more).toBe(all.names.length - 10);
  });
});
