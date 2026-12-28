import { getViewportForBounds } from '@xyflow/react';
import { describe, expect, test } from 'vitest';
import { normalizeFilter } from '../../shared/filters';
import { laneTops } from '../../shared/layout';
import { makeBoard } from '../../shared/testing';
import type { PersonalView, View, ViewLevel } from '../../shared/views';
import { ROLLUP_EXIT_ZOOM } from '../rollup/levels';
import {
  type Camera,
  cameraFor,
  captureViewport,
  type JumpState,
  type JumpStep,
  pickerSections,
  planJump,
  type ScopeNames,
  scopeLabel,
  updateToCurrent,
  type ViewGeometry,
  viewGeometry,
} from './views';
import { PRESET_ZOOM } from './zoom';

const screen = { width: 1000, height: 800 };
const geometry: ViewGeometry = {
  lanesOf: (id) => (id === 'b1' ? { x: 100, y: 50, width: 1000, height: 400 } : null),
  laneOf: (b, l) => (b === 'b1' && l === 'l1' ? { x: 100, y: 150, width: 1000, height: 100 } : null),
  areaOf: (id) => (id === 'a1' ? { x: -500, y: -500, width: 2000, height: 1000 } : null),
};

test('cameraFor centres a viewport target on any screen size', () => {
  for (const s of [screen, { width: 400, height: 900 }]) {
    const cam = cameraFor({ kind: 'viewport', x: 300, y: 200, zoom: 0.5 }, geometry, s);
    expect(cam).toEqual({ x: s.width / 2 - 150, y: s.height / 2 - 100, zoom: 0.5 });
  }
});

test('captureViewport then cameraFor gives the same viewport', () => {
  const vp = { x: -123, y: 77, zoom: 0.8 };
  const target = captureViewport(vp, screen);
  const cam = cameraFor(target, geometry, screen);
  expect(cam?.x).toBeCloseTo(vp.x);
  expect(cam?.y).toBeCloseTo(vp.y);
  expect(cam?.zoom).toBeCloseTo(vp.zoom);
});

test("a board target fits its lanes, with a zoom preset puts their top-left at the screen's", () => {
  const fit = cameraFor({ kind: 'board', id: 'b1' }, geometry, screen);
  expect(fit?.zoom).toBeCloseTo(Math.min(900 / 1000, 720 / 400));
  const mid = cameraFor({ kind: 'board', id: 'b1', zoom: 'mid' }, geometry, screen);
  expect(mid).toEqual({ x: -100 * PRESET_ZOOM.mid, y: -50 * PRESET_ZOOM.mid, zoom: PRESET_ZOOM.mid });
});

test('an area target fits the area; a lane target fits the lane', () => {
  const area = cameraFor({ kind: 'area', id: 'a1' }, geometry, screen);
  expect(area?.zoom).toBeCloseTo(900 / 2000);
  const lane = cameraFor({ kind: 'lane', boardId: 'b1', laneId: 'l1' }, geometry, screen);
  expect(lane?.zoom).toBeCloseTo(900 / 1000);
  // the lane centre lands on the screen centre, to the pixel (React Flow floors its padding)
  expect(Math.abs(600 * (lane?.zoom ?? 0) + (lane?.x ?? 0) - 500)).toBeLessThanOrEqual(1);
  expect(Math.abs(200 * (lane?.zoom ?? 0) + (lane?.y ?? 0) - 400)).toBeLessThanOrEqual(1);
});

test('cameraFor answers null for a target that is gone', () => {
  expect(cameraFor({ kind: 'board', id: 'nope' }, geometry, screen)).toBeNull();
  expect(cameraFor({ kind: 'area', id: 'nope' }, geometry, screen)).toBeNull();
  expect(cameraFor({ kind: 'lane', boardId: 'b1', laneId: 'nope' }, geometry, screen)).toBeNull();
});

test('zoom is clamped', () => {
  const tiny = cameraFor(
    { kind: 'area', id: 'a1' },
    { ...geometry, areaOf: () => ({ x: 0, y: 0, width: 1e7, height: 1e7 }) },
    screen,
  );
  expect(tiny?.zoom).toBe(0.05);
  const huge = cameraFor(
    { kind: 'lane', boardId: 'b1', laneId: 'l1' },
    { ...geometry, laneOf: () => ({ x: 0, y: 0, width: 10, height: 10 }) },
    screen,
  );
  expect(huge?.zoom).toBe(2);
});

const names: ScopeNames = {
  board: (id) => ({ b1: 'Platform', b2: 'Payments' })[id],
  area: (id) => ({ a1: 'North' })[id],
};
const stamp: View['createdBy'] = { by: { kind: 'person', personId: 'u' }, at: '2026-11-07T10:00:00Z' };
const view = (id: string, name: string, scope: View['scope']): View => ({
  id,
  name,
  target: { kind: 'board', id: 'b1' },
  filter: null,
  scope,
  createdBy: stamp,
});
const mine = (id: string, name: string): PersonalView => ({
  id,
  ownerId: 'u',
  canvasId: 'c',
  name,
  target: { kind: 'board', id: 'b1' },
  filter: null,
  updatedAt: '',
});
const focus = { boardId: 'b1', areaId: 'a1' };

const shared = [
  view('v-else', 'Payments review', { kind: 'board', boardId: 'b2' }),
  view('v-canvas', 'Everything', { kind: 'canvas' }),
  view('v-area', 'North tour', { kind: 'area', areaId: 'a1' }),
  view('v-board', 'Platform walk', { kind: 'board', boardId: 'b1' }),
];

test('pickerSections orders Mine, this board, the area, Canvas, Elsewhere', () => {
  const sections = pickerSections(shared, [mine('m1', 'Mine one')], focus, '', names);
  expect(sections.map((s) => s.label)).toEqual(['Mine', 'This board', 'North', 'Canvas', 'Elsewhere']);
  // The keys are the test ids' suffixes: view-section-<key>.
  expect(sections.map((s) => s.key)).toEqual(['mine', 'board', 'area', 'canvas', 'elsewhere']);
  expect(sections.map((s) => s.rows[0]?.view.id)).toEqual(['m1', 'v-board', 'v-area', 'v-canvas', 'v-else']);
});

test('a leftover group-scoped view lands in Elsewhere and still reads', () => {
  const leftover = view('v-g', 'Company', { kind: 'cluster' } as unknown as View['scope']);
  const sections = pickerSections([leftover], [], focus, '', names);
  expect(sections.map((s) => s.key)).toEqual(['elsewhere']);
  expect(scopeLabel(leftover.scope, names)).toBe('Group');
});

test('names sort numerically ("2 …" before "10 …")', () => {
  const list = [
    view('a', '10 Close', { kind: 'canvas' }),
    view('b', '2 Open', { kind: 'canvas' }),
    view('c', '1 Start', { kind: 'canvas' }),
  ];
  const rows = pickerSections(list, [], { boardId: null, areaId: null }, '', names)[0]?.rows;
  expect(rows?.map((r) => r.view.name)).toEqual(['1 Start', '2 Open', '10 Close']);
});

test('numbers 1–9 run across sections', () => {
  const many = Array.from({ length: 8 }, (_, i) => view(`x${i}`, `V${i}`, { kind: 'canvas' }));
  const sections = pickerSections([...shared, ...many], [mine('m1', 'M')], focus, '', names);
  const numbers = sections.flatMap((s) => s.rows.map((r) => r.number));
  expect(numbers.slice(0, 9)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(numbers.slice(9).every((n) => n === undefined)).toBe(true);
  expect(sections[0]?.rows[0]?.number).toBe(1);
  expect(sections[1]?.rows[0]?.number).toBe(2);
});

test('search matches name and scope label, case-insensitive, and empty sections drop', () => {
  const byName = pickerSections(shared, [mine('m1', 'Platformer')], focus, 'PLATFORM', names);
  expect(byName.flatMap((s) => s.rows.map((r) => r.view.id)).sort()).toEqual(['m1', 'v-board']);
  const byScope = pickerSections(shared, [], focus, 'north · area', names);
  expect(byScope.map((s) => s.label)).toEqual(['North']);
  expect(pickerSections(shared, [], focus, 'zzz', names)).toEqual([]);
});

test('scopeLabel names the scope', () => {
  expect(scopeLabel({ kind: 'board', boardId: 'b1' }, names)).toBe('Platform · board');
  expect(scopeLabel({ kind: 'area', areaId: 'a1' }, names)).toBe('North · area');
  expect(scopeLabel({ kind: 'canvas' }, names)).toBe('Canvas');
});

test("a fitted target frames exactly as React Flow's fitBounds does with the canvas padding", async () => {
  const { PADDING } = await import('./ZoomControls');
  for (const s of [screen, { width: 1337, height: 611 }]) {
    const lane = geometry.laneOf('b1', 'l1');
    const board = geometry.lanesOf('b1');
    const area = geometry.areaOf('a1');
    const cases = [
      [cameraFor({ kind: 'lane', boardId: 'b1', laneId: 'l1' }, geometry, s), lane],
      [cameraFor({ kind: 'board', id: 'b1' }, geometry, s), board],
      [cameraFor({ kind: 'area', id: 'a1' }, geometry, s), area],
    ] as const;
    for (const [cam, rect] of cases) {
      expect(cam).toEqual(getViewportForBounds(rect as NonNullable<typeof rect>, s.width, s.height, 0.05, 2, PADDING));
    }
  }
});

// --- the jump --------------------------------------------------------------------------------------------------------
const jumpState = (parts: Partial<JumpState> = {}): JumpState => ({
  walking: false,
  boards: [{ id: 'b1' }, { id: 'b2' }],
  geometry,
  screen,
  ...parts,
});
const jumpView = (target: View['target'], filter: View['filter'] = null): View => ({
  ...view('j', 'Jump', { kind: 'canvas' }),
  target,
  filter,
});
const noDone = { ...normalizeFilter({}), hiddenStatusIds: ['done'] };
const toB1 = { kind: 'board', id: 'b1' } as const;

test('planJump: the filter first, then the camera, then the focus', () => {
  const plan = planJump(jumpView(toB1, { board: { boardId: 'b1', state: noDone } }), jumpState());
  expect(plan?.map((s) => s.kind)).toEqual(['boardFilter', 'camera', 'focus']);
  expect(plan?.[0]).toEqual({ kind: 'boardFilter', boardId: 'b1', state: noDone });
  expect(plan?.[1]).toEqual({ kind: 'camera', camera: cameraFor(toB1, geometry, screen) });
  expect(plan?.[2]).toEqual({ kind: 'focus', boardId: 'b1' });
});

test.each([
  { what: 'no filter leaves every filter as it is', filter: null, steps: ['camera', 'focus'] },
  {
    what: "a missing board's part is skipped",
    filter: { board: { boardId: 'gone', state: noDone } },
    steps: ['camera', 'focus'],
  },
  {
    what: 'a leftover cluster part (a view saved before groups went) is ignored, not applied',
    filter: { board: { boardId: 'b1', state: noDone }, cluster: { mode: 'hide' } },
    steps: ['boardFilter', 'camera', 'focus'],
  },
] as const)('planJump: $what', ({ filter, steps }) => {
  const plan = planJump(jumpView(toB1, filter as View['filter']), jumpState());
  expect(plan?.map((s) => s.kind)).toEqual(steps);
});

test('planJump: a board or lane target focuses its board; any other target the board most in view, once settled', () => {
  const focusOf = (target: View['target']) => planJump(jumpView(target), jumpState())?.find((s) => s.kind === 'focus');
  expect(focusOf({ kind: 'lane', boardId: 'b1', laneId: 'l1' })).toEqual({ kind: 'focus', boardId: 'b1' });
  expect(focusOf({ kind: 'area', id: 'a1' })).toEqual({ kind: 'focus', boardId: null });
  expect(focusOf({ kind: 'viewport', x: 0, y: 0, zoom: 1 })).toEqual({ kind: 'focus', boardId: null });
});

test('planJump: no jump during a check-in walk, nor to a target that is gone', () => {
  expect(
    planJump(jumpView(toB1, { board: { boardId: 'b1', state: noDone } }), jumpState({ walking: true })),
  ).toBeNull();
  expect(planJump(jumpView({ kind: 'board', id: 'gone' }), jumpState())).toBeNull();
});

test('viewGeometry draws a lane view as this viewer draws the board: folded lanes folded', () => {
  const board = makeBoard();
  board.lanes = [
    { id: 'l1', title: 'One', height: 400, valueCards: [] },
    { id: 'l2', title: 'Two', height: 300, valueCards: [] },
  ];
  const origin = { x: 1000, y: 2000 };
  const folded = new Set(['l1']);
  const geo = (collapsed: ReadonlySet<string>) =>
    viewGeometry(
      (id) => (id === board.id ? { board, collapsed, origin } : null),
      () => null,
    );
  const lane = geo(folded).laneOf(board.id, 'l2');
  const top = laneTops(board, folded).get('l2')?.top ?? Number.NaN;
  expect(top).toBeLessThan(400);
  expect(lane).toMatchObject({ x: 1000, y: 2000 + top, height: 300 });
  // Unfolded, the same lane sits lower: the view must not land where the board is not drawn.
  expect(geo(new Set()).laneOf(board.id, 'l2')?.y).toBe(2400);
  const target = { kind: 'lane', boardId: board.id, laneId: 'l2' } as const;
  expect(cameraFor(target, geo(folded), screen)).not.toEqual(cameraFor(target, geo(new Set()), screen));
  expect(geo(folded).laneOf(board.id, 'nope')).toBeNull();
  expect(geo(folded).lanesOf('other')).toBeNull();
});

// --- a canvas with roll-up levels (aggregation design, Pinning a level; F5, F22) ------------------------------------------
describe('board and lane jumps on a canvas with levels (PR11-RF4, F5)', () => {
  const big: ViewGeometry = {
    lanesOf: (id) => (id === 'big' ? { x: 1000, y: 500, width: 12000, height: 6000 } : null),
    laneOf: (b, l) => (b === 'big' && l === 'l1' ? { x: 1000, y: 800, width: 12000, height: 1200 } : null),
    areaOf: () => ({ x: 0, y: 0, width: 20000, height: 10000 }),
  };
  const cameraOf = (target: View['target'], levels?: number): Camera => {
    const step = planJump(jumpView(target), jumpState({ geometry: big, ...(levels === undefined ? {} : { levels }) }))
      ?.filter((s): s is Extract<JumpStep, { kind: 'camera' }> => s.kind === 'camera')
      .at(0);
    if (!step) throw new Error('no camera step');
    return step.camera;
  };

  test('a board view fitted below the first threshold lands at 0.2 on a canvas with levels, and as before without', () => {
    const fit = cameraOf({ kind: 'board', id: 'big' }, 2);
    expect(fit.zoom).toBe(ROLLUP_EXIT_ZOOM);
    // centred on the board: its middle (7000, 3500) is the screen's middle, to the pixel
    expect(Math.abs(7000 * fit.zoom + fit.x - 500)).toBeLessThanOrEqual(1);
    expect(Math.abs(3500 * fit.zoom + fit.y - 400)).toBeLessThanOrEqual(1);
    for (const levels of [0, undefined])
      expect(cameraOf({ kind: 'board', id: 'big' }, levels).zoom).toBeCloseTo(900 / 12000);
  });

  test('a lane target likewise', () => {
    const fit = cameraOf({ kind: 'lane', boardId: 'big', laneId: 'l1' }, 1);
    expect(fit.zoom).toBe(ROLLUP_EXIT_ZOOM);
    expect(Math.abs(7000 * fit.zoom + fit.x - 500)).toBeLessThanOrEqual(1);
    expect(Math.abs(1400 * fit.zoom + fit.y - 400)).toBeLessThanOrEqual(1);
    expect(cameraOf({ kind: 'lane', boardId: 'big', laneId: 'l1' }, 0).zoom).toBeCloseTo(900 / 12000);
  });

  test('a viewport and an area target are unchanged, and so is a zoom preset', () => {
    expect(cameraOf({ kind: 'viewport', x: 0, y: 0, zoom: 0.1 }, 2).zoom).toBe(0.1);
    expect(cameraOf({ kind: 'area', id: 'a1' }, 2)).toEqual(cameraOf({ kind: 'area', id: 'a1' }, 0));
    expect(cameraOf({ kind: 'area', id: 'a1' }, 2).zoom).toBeLessThan(ROLLUP_EXIT_ZOOM);
    const far = { kind: 'board', id: 'big', zoom: 'far' } as const;
    expect(cameraOf(far, 2)).toEqual(cameraOf(far, 0));
    expect(cameraOf(far, 2).zoom).toBe(PRESET_ZOOM.far);
  });

  test('cameraFor takes the floor as an option for fits and presets, and never lowers a zoom', () => {
    const floor = { minZoom: 0.3 };
    expect(cameraFor({ kind: 'board', id: 'big' }, big, screen, floor)?.zoom).toBe(0.3);
    expect(cameraFor({ kind: 'board', id: 'big', zoom: 'far' }, big, screen, floor)?.zoom).toBe(0.3);
    expect(cameraFor({ kind: 'board', id: 'b1' }, geometry, screen, floor)?.zoom).toBeCloseTo(
      Math.min(900 / 1000, 720 / 400),
    );
  });
});

describe('a view with a level (PR11-RF4, PR11-RF7, F22)', () => {
  const withLevel = { ...jumpView(toB1), level: { kind: 'rollUp', depth: 1 } } as View;
  const levels = 2;

  test('a jump to a view with a level pins it before the camera moves; one without leaves the pin alone', () => {
    const kinds = (v: View) => planJump(v, jumpState({ levels }))?.map((s) => s.kind);
    expect(kinds(withLevel)).toEqual(['level', 'camera', 'focus']);
    expect(kinds(jumpView(toB1))).toEqual(['camera', 'focus']);
    const step = planJump(withLevel, jumpState({ levels }))?.find((s) => s.kind === 'level');
    expect(step).toEqual({ kind: 'level', level: { kind: 'rollUp', depth: 1 } });
    const boards = { ...jumpView(toB1), level: { kind: 'boards' } } as View;
    expect(planJump(boards, jumpState({ levels }))?.find((s) => s.kind === 'level')).toEqual({
      kind: 'level',
      level: { kind: 'boards' },
    });
  });

  test('a canvas without levels takes no level step: there is no chip to show or clear it', () => {
    for (const levels of [0, undefined])
      expect(planJump(withLevel, jumpState(levels === undefined ? {} : { levels }))?.map((s) => s.kind)).toEqual([
        'camera',
        'focus',
      ]);
  });

  test('a level that replaces the target’s board is not pinned: the view shows its target (final review I1)', () => {
    const replacedAt = (level: ViewLevel, boardId: string) =>
      level.kind === 'rollUp' && level.depth === 1 && boardId === 'b1';
    const kinds = (v: View) => planJump(v, jumpState({ levels, replacedAt }))?.map((s) => s.kind);
    expect(kinds(withLevel)).toEqual(['camera', 'focus']);
    expect(kinds({ ...withLevel, target: { kind: 'lane', boardId: 'b1', laneId: 'l1' } } as View)).toEqual([
      'camera',
      'focus',
    ]);
    // A target that is no board, or a level that doesn't replace this one, is pinned as before.
    expect(kinds({ ...withLevel, target: { kind: 'viewport', x: 0, y: 0, zoom: 0.5 } } as View)).toEqual([
      'level',
      'camera',
      'focus',
    ]);
    expect(kinds({ ...withLevel, level: { kind: 'rollUp', depth: 0 } } as View)).toEqual(['level', 'camera', 'focus']);
  });

  test('the filter steps still come first, then the level, then the camera', () => {
    const filtered = { ...withLevel, filter: { board: { boardId: 'b1', state: noDone } } } as View;
    expect(planJump(filtered, jumpState({ levels }))?.map((s) => s.kind)).toEqual([
      'boardFilter',
      'level',
      'camera',
      'focus',
    ]);
  });

  test('"Update to current" re-captures the level only for a view that has one', () => {
    const now = {
      viewport: { kind: 'viewport', x: 1, y: 2, zoom: 0.5 },
      filter: null,
      level: { kind: 'rollUp', depth: 0 },
    } as const;
    const spot = { kind: 'viewport', x: 0, y: 0, zoom: 1 } as const;
    const pinned = { kind: 'rollUp', depth: 1 } as const;
    expect(updateToCurrent({ target: spot, filter: null, level: pinned }, now)).toEqual({
      target: now.viewport,
      level: now.level,
    });
    expect(updateToCurrent({ target: spot, filter: null }, now)).toEqual({ target: now.viewport });
    expect(updateToCurrent({ target: toB1, filter: null, level: pinned }, now)).toEqual({ level: now.level });
    expect(updateToCurrent({ target: toB1, filter: null }, now)).toBeNull();
  });
});
