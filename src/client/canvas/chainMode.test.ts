import { expect, test } from 'vitest';
import { chainModeFor, clickedChainMode } from './chainMode';

const click = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, button: 0 };

test('a plain click chooses full, ⇧-click up, ⇧⌘-click down; other clicks keep the mode', () => {
  expect(clickedChainMode(click)).toBe('full');
  expect(clickedChainMode({ ...click, shiftKey: true })).toBe('up');
  expect(clickedChainMode({ ...click, shiftKey: true, metaKey: true })).toBe('down');
  expect(clickedChainMode({ ...click, metaKey: true })).toBeNull();
  expect(clickedChainMode({ ...click, altKey: true })).toBeNull();
  expect(clickedChainMode({ ...click, ctrlKey: true })).toBeNull();
  expect(clickedChainMode({ ...click, altKey: true, shiftKey: true })).toBeNull();
});

test('the mode lives with its card: another root shows the full chain', () => {
  const pick = { boardId: 'a', cardId: 'x', mode: 'up' as const };
  expect(chainModeFor(pick, { boardId: 'a', cardId: 'x' })).toBe('up');
  expect(chainModeFor(pick, { boardId: 'a', cardId: 'y' })).toBe('full');
  expect(chainModeFor(pick, { boardId: 'b', cardId: 'x' })).toBe('full');
  expect(chainModeFor(pick, null)).toBe('full');
  expect(chainModeFor(null, { boardId: 'a', cardId: 'x' })).toBe('full');
});
