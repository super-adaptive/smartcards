import { describe, expect, test } from 'vitest';
import type { TypeContext } from '../../src/shared/cardTypes/api';
import { checkTypeFields } from '../../src/shared/cardTypes/runtime';
import behavior, { BAND_COLORS, bandOf } from './behavior';
import manifest from './type.json';

const ctx = (data: Record<string, number | null>) => ({ data }) as unknown as TypeContext;

describe('risk behavior', () => {
  test('scores likelihood × impact', () => {
    expect(behavior.derive?.(ctx({ likelihood: 3, impact: 4 }))).toEqual({ score: 12, band: 'Medium' });
  });

  test('bands meet at their edges', () => {
    expect(bandOf(1)).toBe('Low');
    expect(bandOf(4)).toBe('Low');
    expect(bandOf(5)).toBe('Medium');
    expect(bandOf(12)).toBe('Medium');
    expect(bandOf(15)).toBe('High');
    expect(bandOf(25)).toBe('High');
  });

  test('unscored has no score and no heat', () => {
    expect(behavior.derive?.(ctx({ likelihood: 3 }))).toEqual({ score: null, band: null });
    expect(behavior.derive?.(ctx({ likelihood: 3, impact: null }))).toEqual({ score: null, band: null });
    expect(behavior.farColor?.(ctx({ likelihood: 3 }))).toBeNull();
    expect(behavior.farColor?.(ctx({}))).toBeNull();
  });

  test('heat colours', () => {
    expect(behavior.farColor?.(ctx({ likelihood: 1, impact: 2 }))).toBe(BAND_COLORS.Low);
    expect(behavior.farColor?.(ctx({ likelihood: 3, impact: 4 }))).toBe(BAND_COLORS.Medium);
    expect(behavior.farColor?.(ctx({ likelihood: 5, impact: 5 }))).toBe(BAND_COLORS.High);
    expect(new Set(Object.values(BAND_COLORS)).size).toBe(3);
  });

  test('the manifest refuses out-of-range and non-integer scores with a clear message', () => {
    const check = (data: Record<string, number | null>) => checkTypeFields(manifest as never, data);
    expect(check({ likelihood: 3, impact: 5 })).toEqual([]);
    expect(check({ likelihood: null })).toEqual([]);
    expect(check({ likelihood: 7 })).toEqual(['Likelihood must be a whole number from 1 to 5']);
    expect(check({ impact: 0 })).toEqual(['Impact must be a whole number from 1 to 5']);
    expect(check({ impact: 2.5 })).toEqual(['Impact must be a whole number from 1 to 5']);
  });
});
