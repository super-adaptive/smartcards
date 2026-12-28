import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { escapeClosesLegend, keyLabel, SHORTCUT_GROUPS, UNLISTED_HANDLERS } from './shortcuts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const entries = SHORTCUT_GROUPS.flatMap((g) => g.entries);

describe('shortcut legend list', () => {
  test('documents every handler of useShortcuts', () => {
    const src = read('../interaction/useShortcuts.ts');
    const body = src.slice(src.indexOf('export interface Shortcuts'), src.indexOf('/** Keys a card type'));
    const handlers = [...body.matchAll(/^\s+(on[A-Z]\w*)\??:/gm)].map((m) => m[1] as string);
    expect(handlers.length).toBeGreaterThan(8);
    const documented = new Set(entries.flatMap((e) => e.handlers ?? []));
    const missing = handlers.filter((h) => !documented.has(h) && !UNLISTED_HANDLERS.has(h));
    expect(missing).toEqual([]);
  });

  test('documents every zoom key of ZoomControls', () => {
    const src = read('../canvas/ZoomControls.tsx');
    const table = src.slice(src.indexOf('const KEY_ACTIONS'), src.indexOf('const FIT_BOARD_KEY'));
    const codes = [...table.matchAll(/^\s+(\w+):/gm)].map((m) => m[1] as string);
    expect(codes).toEqual(expect.arrayContaining(['Digit0', 'KeyL']));
    const fitBoard = src.match(/const FIT_BOARD_KEY = '(\w+)'/)?.[1];
    expect(fitBoard).toBe('Digit0');
    const documented = new Set(entries.flatMap((e) => e.codes ?? []));
    expect(codes.filter((c) => !documented.has(c))).toEqual([]);
  });

  test('lists each line once', () => {
    const keys = entries.map((e) => e.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('Esc with the legend', () => {
  test('closes the legend and takes the key', () => {
    let closed = 0;
    expect(escapeClosesLegend(true, () => closed++)).toBe(true);
    expect(closed).toBe(1);
  });
  test('leaves the key to the rest when the legend is not shown', () => {
    let closed = 0;
    expect(escapeClosesLegend(false, () => closed++)).toBe(false);
    expect(closed).toBe(0);
  });
});

describe('key labels', () => {
  test('macOS uses symbols, other systems plain words', () => {
    expect(keyLabel('{alt}-click', true)).toBe('⌥-click');
    expect(keyLabel('{alt}-click', false)).toBe('Alt-click');
    expect(keyLabel('{ctrl}-click', false)).toBe('Ctrl-click');
    expect(keyLabel('{meta}-click', false)).toBe('Meta-click');
    expect(keyLabel('{shiftmod}Z', false)).toBe('Ctrl+Shift+Z');
  });
});
