import { expect, test } from 'vitest';
import type { Rect } from '../../shared/layout';
import { focusTarget } from './focusTarget';

const view: Rect = { x: 0, y: 0, w: 1000, h: 800 };
const frame = (x: number, y: number, w = 400, h = 300): Rect => ({ x, y, w, h });
const none: ReadonlySet<string> = new Set();

test('most of the frame in view wins', () => {
  const frames = new Map([
    ['a', frame(-3000, 0)], // off screen, first by id
    ['b', frame(800, 0)], // half in view
    ['c', frame(100, 100)], // wholly in view
  ]);
  expect(focusTarget(frames, none, view)).toBe('c');
});

test('then the nearest centre', () => {
  // Neither is in view: the one whose centre is closer to the viewport's wins, whatever its id.
  const frames = new Map([
    ['a', frame(-5000, 0)],
    ['b', frame(1500, 200)],
  ]);
  expect(focusTarget(frames, none, view)).toBe('b');
});

test('then the id', () => {
  const frames = new Map([
    ['b', frame(100, 100)],
    ['a', frame(100, 100)],
  ]);
  expect(focusTarget(frames, none, view)).toBe('a');
});

test('hidden boards are never chosen, and null when all are hidden', () => {
  const frames = new Map([
    ['a', frame(100, 100)],
    ['b', frame(-4000, 0)],
  ]);
  expect(focusTarget(frames, new Set(['a']), view)).toBe('b');
  expect(focusTarget(frames, new Set(['a', 'b']), view)).toBeNull();
  expect(focusTarget(new Map(), none, view)).toBeNull();
});
