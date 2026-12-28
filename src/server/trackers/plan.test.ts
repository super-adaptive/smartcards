// The card marker in an issue body: written by the board, read back from tracker text anyone may edit.
import { describe, expect, test } from 'vitest';
import { bodyWithMarker, cardMarker, markedCard, readMarker, stripMarker } from './plan';

describe('the card marker', () => {
  test('round-trips ids, and an import never shows it', () => {
    const body = bodyWithMarker('Steps', 'b 1', 'c/1');
    expect(markedCard(body, 'b 1')).toBe('c/1');
    expect(markedCard(body, 'b2')).toBeNull();
    expect(stripMarker(body)).toBe('Steps');
    expect(stripMarker(cardMarker('b', 'c'))).toBe('');
  });

  test('a marker from before the rename is still read and stripped, and new ones carry the new name', () => {
    const body = 'Steps\n\n<!-- super-adaptive:card b1/c1 -->';
    expect(markedCard(body, 'b1')).toBe('c1');
    expect(stripMarker(body)).toBe('Steps');
    expect(readMarker('<!-- super-adaptive:card b1 -->')).toBe('malformed');
    expect(cardMarker('b1', 'c1')).toBe('<!-- smartcards:card b1/c1 -->');
  });

  test('a malformed marker reads as malformed and never throws', () => {
    for (const body of [
      '<!-- smartcards:card %E0%A4%A/c1 -->',
      '<!-- smartcards:card b1/%E0%A4%A -->',
      '<!-- smartcards:card b1/<script> -->',
      '<!-- smartcards:card b1 -->',
    ]) {
      expect(readMarker(body)).toBe('malformed');
      expect(markedCard(body, 'b1')).toBeNull();
    }
    expect(readMarker('no marker')).toBeNull();
  });
});
