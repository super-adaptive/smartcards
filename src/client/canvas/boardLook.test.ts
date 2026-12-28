import { expect, test } from 'vitest';
import { nodeLook } from './boardLook';
import type { NodeDecor } from './scopes';

test('nodeLook: focus beats hidden beats dimmed, from the board or the card filter', () => {
  const decor: NodeDecor = { focusCardId: 'f', hidden: new Set(['f', 'h']), dimmed: new Set(['f', 'h', 'd']) };
  expect(nodeLook('f', decor, 'hidden')).toBe('focus');
  expect(nodeLook('h', decor, 'dimmed')).toBe('hidden');
  expect(nodeLook('d', decor, 'hidden')).toBe('hidden');
  expect(nodeLook('d', decor, 'dimmed')).toBe('dimmed');
  expect(nodeLook('x', decor, 'dimmed')).toBe('dimmed');
  expect(nodeLook('x', decor, undefined)).toBeNull();
  expect(nodeLook('x', undefined, 'hidden')).toBe('hidden');
  expect(nodeLook('h', { focusCardId: null, hidden: new Set(['h']) }, 'dimmed')).toBe('hidden');
});

test('nodeLook: the chain root ring beats the impact tint, and any filter look beats both', () => {
  const decor: NodeDecor = {
    focusCardId: 'f',
    hidden: new Set(['h']),
    dimmed: new Set(['d']),
    roots: new Set(['r', 'both', 'd', 'h', 'f']),
    impacted: new Set(['i', 'both']),
  };
  expect(nodeLook('r', decor, undefined)).toBe('chain-root');
  expect(nodeLook('i', decor, undefined)).toBe('chain-impacted');
  expect(nodeLook('both', decor, undefined)).toBe('chain-root');
  expect(nodeLook('d', decor, undefined)).toBe('dimmed');
  expect(nodeLook('h', decor, undefined)).toBe('hidden');
  expect(nodeLook('f', decor, undefined)).toBe('focus');
  expect(nodeLook('r', decor, 'dimmed')).toBe('dimmed');
  expect(nodeLook('x', decor, undefined)).toBeNull();
});
