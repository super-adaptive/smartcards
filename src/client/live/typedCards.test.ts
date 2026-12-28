import { describe, expect, it } from 'vitest';
import { claimTyped, endTyping, markTyped } from './typedCards';

describe('typedCards', () => {
  it('claims nothing for a card I did not type in, or on another connection', () => {
    const [a, b] = [{}, {}];
    markTyped(a, 'b1', 'c1');
    expect(claimTyped(a, 'b1', 'c2')).toBe(false);
    expect(claimTyped(b, 'b1', 'c1')).toBe(false);
  });

  it('claims nothing for the same card id on another board of the connection', () => {
    const a = {};
    markTyped(a, 'b1', 'c1');
    expect(claimTyped(a, 'b2', 'c1')).toBe(false);
    expect(claimTyped(a, 'b1', 'c1')).toBe(true);
  });

  it('keeps claiming while the session is open', () => {
    const a = {};
    markTyped(a, 'b1', 'c1');
    expect(claimTyped(a, 'b1', 'c1')).toBe(true);
    expect(claimTyped(a, 'b1', 'c1')).toBe(true);
  });

  it('is used up by the first save after the session ends', () => {
    const a = {};
    markTyped(a, 'b1', 'c1');
    endTyping(a, 'b1', 'c1', 1000);
    expect(claimTyped(a, 'b1', 'c1', 2000)).toBe(true);
    expect(claimTyped(a, 'b1', 'c1', 2100)).toBe(false);
  });

  it('lapses when no save claims it soon after the session ends', () => {
    const a = {};
    markTyped(a, 'b1', 'c1');
    endTyping(a, 'b1', 'c1', 1000);
    expect(claimTyped(a, 'b1', 'c1', 7000)).toBe(false);
  });
});
