// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MOVING_CLASS, MOVING_IDLE_MS, viewMotion } from './viewMotion';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(hasLinks = true) {
  const el = document.createElement('div');
  let links = hasLinks;
  const motion = viewMotion(
    () => el,
    () => links,
  );
  return { el, motion, setLinks: (v: boolean) => (links = v) };
}
const moving = (el: Element) => el.classList.contains(MOVING_CLASS);

test('a move sets the class and the end of the move clears it', () => {
  const { el, motion } = setup();
  expect(moving(el)).toBe(false);
  motion.moved();
  expect(moving(el)).toBe(true);
  motion.moved();
  expect(moving(el)).toBe(true);
  motion.ended();
  expect(moving(el)).toBe(false);
});

test('without an end (an interrupted drag, a wheel zoom, a glide) the class clears once the view stops moving', () => {
  const { el, motion } = setup();
  motion.moved();
  vi.advanceTimersByTime(MOVING_IDLE_MS - 1);
  expect(moving(el)).toBe(true);
  motion.moved(); // still moving: the wait starts again
  vi.advanceTimersByTime(MOVING_IDLE_MS - 1);
  expect(moving(el)).toBe(true);
  vi.advanceTimersByTime(1);
  expect(moving(el)).toBe(false);
});

test('a canvas without links never gets the class', () => {
  const { el, motion, setLinks } = setup(false);
  motion.moved();
  expect(moving(el)).toBe(false);
  // Links gone in the middle of a move: the class goes with them.
  setLinks(true);
  motion.moved();
  setLinks(false);
  motion.moved();
  expect(moving(el)).toBe(false);
});

test('dispose clears the class and the pending wait', () => {
  const { el, motion } = setup();
  motion.moved();
  motion.dispose();
  expect(moving(el)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
