import { describe, expect, it } from 'vitest';
import { CARD_W } from '../../shared/layout';
import { MIN_ZOOM, PRESET_ZOOM } from '../canvas/zoom';
import {
  enterZoom,
  exitZoom,
  levelFor,
  levelLabel,
  ROLLUP_BELOW,
  ROLLUP_EXIT_ZOOM,
  ROLLUP_FADE_MS,
  ROLLUP_HYSTERESIS,
} from './levels';

/** The zoom at which a card is `w` px wide on screen. */
const at = (w: number) => w / CARD_W;

describe('roll-up levels', () => {
  it('has two levels, board tiles and areas, with the constants of the design', () => {
    expect(ROLLUP_BELOW).toEqual([30, 18]);
    expect(ROLLUP_HYSTERESIS).toBe(0.1);
    expect(ROLLUP_FADE_MS).toBe(200);
    expect(ROLLUP_EXIT_ZOOM).toBe(PRESET_ZOOM.far);
  });

  it('levelFor enters below 30 px and leaves only past 10 %', () => {
    expect(levelFor(at(27.1), 0, 1)).toBe(0);
    expect(levelFor(at(26.9), 0, 1)).toBe(1);
    expect(levelFor(at(32.9), 1, 1)).toBe(1);
    expect(levelFor(at(33.1), 1, 1)).toBe(0);
    // With one level (`levels` 1), the smallest zoom stays at it.
    expect(levelFor(MIN_ZOOM, 0, 1)).toBe(1);
  });

  it('leaves the level at its exact edge', () => {
    expect(levelFor(exitZoom(1), 1, 1)).toBe(0);
  });

  it('stays put inside the hysteresis band from either side', () => {
    expect(levelFor(at(28), 0, 1)).toBe(0);
    expect(levelFor(at(32), 1, 1)).toBe(1);
  });

  it('a canvas without levels never leaves boards', () => {
    for (const w of [200, 50, 20, 10]) expect(levelFor(at(w), 0, 0)).toBe(0);
    // A previous level the canvas no longer has.
    expect(levelFor(at(50), 1, 0)).toBe(0);
  });

  it('walks two levels with hysteresis', () => {
    expect(levelFor(0.14, 0, 2)).toBe(0);
    expect(levelFor(0.13, 0, 2)).toBe(1);
    expect(levelFor(0.09, 1, 2)).toBe(1);
    expect(levelFor(0.08, 1, 2)).toBe(2);
    expect(levelFor(0.098, 2, 2)).toBe(2);
    expect(levelFor(0.1, 2, 2)).toBe(1);
    expect(levelFor(0.17, 1, 2)).toBe(0);
    expect(levelFor(0.05, 0, 1)).toBe(1);
    expect(levelFor(MIN_ZOOM, 0, 2)).toBe(2);
  });

  it('exitZoom and enterZoom for level 2', () => {
    expect(enterZoom(2)).toBeCloseTo(0.081, 10);
    expect(exitZoom(2)).toBeCloseTo(0.099, 10);
  });

  it('exitZoom and enterZoom are the band edges of the level', () => {
    expect(exitZoom(1)).toBeCloseTo(0.165, 10);
    expect(enterZoom(1)).toBeCloseTo(0.135, 10);
  });

  it('levelLabel reads Boards, Board tiles or Areas', () => {
    expect(levelLabel(0)).toBe('Boards');
    expect(levelLabel(1)).toBe('Board tiles');
    expect(levelLabel(2)).toBe('Areas');
  });
});
