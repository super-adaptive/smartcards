// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, test } from 'vitest';
import type { Rect } from '../../shared/layout';
import { type FlowTestState, useFlowTestStore } from '../canvas/flowStoreTesting';
import { panelPlacement, useFitBox, ZOOM_STEP } from './panel';

const pane = { width: 1000, height: 800 };
const at = (x: number, y: number, zoom: number) => ({ x, y, zoom, ...pane });
/** The pane minus its insets (12 left and right, 56 above, 72 below), in flow units at `zoom`. */
const paneBox = (zoom: number) => ({ w: (1000 - 24) / zoom, h: (800 - 128) / zoom });

describe('the box stays in view while its tile does', () => {
  test('a tile wholly in view leaves the box at its corner', () => {
    const p = panelPlacement({ x: 100, y: 100, w: 800, h: 600 }, at(0, 0, 1), { w: 800, h: 600 });
    expect(p).toEqual({ dx: 0, dy: 0 });
  });

  test('a tile reaching past the left and top edges moves the box to the visible corner, with an inset', () => {
    // The viewport shows flow x 400.., y 300..; the tile starts at 0.
    const p = panelPlacement({ x: 0, y: 0, w: 5000, h: 4000 }, at(-400 * 0.5, -300 * 0.5, 0.5), paneBox(0.5));
    expect(p.dx).toBeCloseTo(400 + 12 / 0.5, 6);
    expect(p.dy).toBeCloseTo(300 + 56 / 0.5, 6);
  });

  test('a tile whose far end is what is visible keeps the whole box inside it, at its far corner', () => {
    const box = paneBox(0.5);
    const p = panelPlacement({ x: 0, y: 0, w: 3000, h: 2000 }, at(-9000 * 0.5, -9000 * 0.5, 0.5), box);
    expect(p.dx).toBeCloseTo(3000 - box.w, 6);
    expect(p.dy).toBeCloseTo(2000 - box.h, 6);
  });

  test('a tile that fits in the pane keeps its box at its corner wherever it is panned', () => {
    const tile = { x: 0, y: 0, w: 2100, h: 1040 };
    for (const [x, y] of [
      [900, 300],
      [850, 20],
      [-100, -50],
      [400, 760],
    ] as const)
      expect(panelPlacement(tile, at(x, y, 0.1), { w: 2100, h: 1040 })).toEqual({ dx: 0, dy: 0 });
  });

  test('the box never leaves its tile, however small the tile and wherever the view is', () => {
    const tiles = [
      { x: 0, y: 0, w: 1000, h: 800 },
      { x: 50, y: 50, w: 3000, h: 9000 },
      { x: -500, y: 200, w: 9000, h: 300 },
    ];
    for (const tile of tiles)
      for (const zoom of [0.05, 0.1, 0.5, 1]) {
        const box = { w: Math.min(tile.w, paneBox(zoom).w), h: Math.min(tile.h, paneBox(zoom).h) };
        for (const x of [-5000, -800, 0, 300, 900])
          for (const y of [-5000, -400, 0, 300, 700]) {
            const p = panelPlacement(tile, at(x, y, zoom), box);
            expect(p.dx).toBeGreaterThanOrEqual(0);
            expect(p.dy).toBeGreaterThanOrEqual(0);
            expect(p.dx + box.w).toBeLessThanOrEqual(tile.w + 1e-9);
            expect(p.dy + box.h).toBeLessThanOrEqual(tile.h + 1e-9);
          }
      }
  });
});

describe('useFitBox: the box a tile lays out in, in screen px at the stepped zoom', () => {
  const stepZoom = ZOOM_STEP ** -10;
  function mount(rect: Rect, state: { transform: [number, number, number]; width: number; height: number }) {
    const store: { api: ReturnType<typeof useFlowTestStore> | null } = { api: null };
    const panel = { current: document.createElement('div') };
    let renders = 0;
    const hook = renderHook(
      () => {
        renders++;
        store.api = useFlowTestStore();
        return useFitBox(rect, panel);
      },
      { wrapper: ReactFlowProvider },
    );
    const set = (st: FlowTestState) => act(() => store.api?.setState(st));
    set(state);
    return { hook, set, panel, renders: () => renders };
  }

  test('a tile of 200 x 150 px at the step lays out in 194 x 144 (inside a 3 px border)', () => {
    const { hook } = mount(
      { x: 0, y: 0, w: 200 / stepZoom, h: 150 / stepZoom },
      { transform: [0, 0, stepZoom], ...pane },
    );
    expect(hook.result.current.zoom).toBeCloseTo(stepZoom, 9);
    expect(hook.result.current.box.w).toBeCloseTo(194, 6);
    expect(hook.result.current.box.h).toBeCloseTo(144, 6);
  });

  test('a tile larger than the pane lays out in the pane minus its insets, the same across a pan, with no render', () => {
    const { hook, set, panel, renders } = mount(
      { x: 0, y: 0, w: 20000, h: 20000 },
      { transform: [0, 0, 0.5], ...pane },
    );
    const box = hook.result.current.box;
    expect(box).toEqual({ w: 976, h: 672 });
    const settled = renders();
    const before = panel.current.style.transform;
    set({ transform: [-1500, -1000, 0.5] });
    expect(hook.result.current.box).toBe(box);
    expect(renders()).toBe(settled);
    expect(panel.current.style.transform).not.toBe(before);
  });

  test('a pane resize changes the box', () => {
    const { hook, set } = mount({ x: 0, y: 0, w: 20000, h: 20000 }, { transform: [0, 0, 0.5], ...pane });
    set({ width: 800, height: 600 });
    expect(hook.result.current.box).toEqual({ w: 776, h: 472 });
  });
});
