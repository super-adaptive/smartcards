import { describe, expect, test, vi } from 'vitest';
import { fixtureManifest } from '../../shared/cardTypes/fixture';
import { cardFixture, makeBoard } from '../../shared/testing';
import { cardTypeState, loadClientTypes, NO_CARD_TYPES } from './useCardTypes';

describe('loadClientTypes', () => {
  test('loads listed types once and reports unavailable ones', async () => {
    const importModule = vi.fn(async (url: string) =>
      url.includes('boom') ? Promise.reject(new Error('cannot import')) : { default: { marker: url } },
    );
    const fetchList = vi.fn(async () => ({
      types: [
        { manifest: fixtureManifest, hasFace: true },
        { manifest: { ...fixtureManifest, id: 'boom' }, hasFace: false },
      ],
      unavailable: [{ id: 'broken', reason: 'syntax error' }],
    }));
    const types = await loadClientTypes({ fetchList, importModule });
    expect(fetchList).toHaveBeenCalledTimes(1);
    expect(importModule).toHaveBeenCalledWith('/api/card-types/fixture/behavior.js');
    expect(importModule).toHaveBeenCalledWith('/api/card-types/fixture/face.js');
    expect(types.ready).toBe(true);
    expect(types.get('fixture')?.face).toBeDefined();
    expect(types.get('boom')).toBeUndefined();
    expect(types.unavailable).toEqual([
      { id: 'broken', reason: 'syntax error' },
      { id: 'boom', reason: 'cannot import' },
    ]);
  });
});

describe('cardTypeState', () => {
  const board = makeBoard();
  board.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
  const card = cardFixture({ typeId: 'fx' });

  test('a card without a code type has no state', () => {
    expect(cardTypeState(NO_CARD_TYPES, board, cardFixture())).toBeNull();
  });

  test('is not called unavailable before the server answered, and is once it did', async () => {
    expect(cardTypeState(NO_CARD_TYPES, board, card)?.unavailable).toBe(false);
    const empty = await loadClientTypes({
      fetchList: async () => ({ types: [], unavailable: [] }),
      importModule: vi.fn(),
    });
    expect(cardTypeState(empty, board, card)).toMatchObject({ codeType: 'fixture', unavailable: true });
  });
});
