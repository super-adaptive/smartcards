import { describe, expect, it, vi } from 'vitest';
import { createLineReveal, LINGER_MS, type LineRevealState, lineShown } from './lineReveal';

const state = (s: Partial<LineRevealState>): LineRevealState => ({ hovered: null, lit: new Set(), chain: null, ...s });

describe('lineShown', () => {
  it('hides a line nobody looks at', () => {
    expect(lineShown(state({}), 'a', 'b', false)).toBe(false);
  });
  it('shows a selected line', () => {
    expect(lineShown(state({}), 'a', 'b', true)).toBe(true);
  });
  it('shows the lines of a hovered card, either end', () => {
    expect(lineShown(state({ hovered: 'a' }), 'a', 'b', false)).toBe(true);
    expect(lineShown(state({ hovered: 'b' }), 'a', 'b', false)).toBe(true);
    expect(lineShown(state({ hovered: 'c' }), 'a', 'b', false)).toBe(false);
  });
  it('shows the lines of a lit (selected or walked) card', () => {
    expect(lineShown(state({ lit: new Set(['b']) }), 'a', 'b', false)).toBe(true);
  });
  it('shows a chain line only when both ends are in the chain', () => {
    const chain = new Set(['a', 'b']);
    expect(lineShown(state({ chain }), 'a', 'b', false)).toBe(true);
    expect(lineShown(state({ chain }), 'a', 'c', false)).toBe(false);
  });
});

describe('createLineReveal', () => {
  it('tells listeners of a hover change, and not of the same hover again', () => {
    const reveal = createLineReveal();
    const listener = vi.fn();
    reveal.subscribe(listener);
    reveal.hover('a');
    reveal.hover('a');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(reveal.get().hovered).toBe('a');
    reveal.hover(null);
    expect(listener).toHaveBeenCalledTimes(2);
  });
  it('keeps the hover when the lit cards change', () => {
    const reveal = createLineReveal();
    reveal.hover('a');
    reveal.light(new Set(['b']), null);
    expect(reveal.get()).toMatchObject({ hovered: 'a', chain: null });
    expect(reveal.get().lit.has('b')).toBe(true);
  });
  it('ends a hover only after the linger, and a held line keeps it', () => {
    vi.useFakeTimers();
    try {
      const reveal = createLineReveal();
      reveal.hover('a');
      reveal.leave();
      vi.advanceTimersByTime(LINGER_MS - 1);
      expect(reveal.get().hovered).toBe('a');
      reveal.hold();
      vi.advanceTimersByTime(LINGER_MS * 2);
      expect(reveal.get().hovered).toBe('a');
      reveal.leave();
      vi.advanceTimersByTime(LINGER_MS);
      expect(reveal.get().hovered).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not stretch a running linger when the pointer keeps moving', () => {
    vi.useFakeTimers();
    try {
      const reveal = createLineReveal();
      reveal.hover('a');
      reveal.leave();
      vi.advanceTimersByTime(LINGER_MS - 100);
      reveal.leave();
      vi.advanceTimersByTime(100);
      expect(reveal.get().hovered).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });
});
