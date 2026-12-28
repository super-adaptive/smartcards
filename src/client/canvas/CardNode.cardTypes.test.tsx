// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { NodeProps } from '@xyflow/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { FaceProps } from '../../shared/cardTypes/api';
import { cardFixture, makeBoard } from '../../shared/testing';
import { type CardTypes, CardTypesContext, NO_CARD_TYPES } from '../cardTypes/useCardTypes';
import { type CardFlowNode, CardNode, LodContext } from './CardNode';
import { ScopeRegistry, ScopeRegistryContext } from './scopes';
import { testScope } from './scopeTesting';

vi.mock('@xyflow/react', async (original) => ({ ...(await original<object>()), Handle: () => null }));
afterEach(cleanup);

const FrontFace = ({ derived, zoom }: FaceProps) => <b data-testid="front">{`${derived.score}@${zoom}`}</b>;
const BrokenFace = (): never => {
  throw new Error('bad face');
};

const board = makeBoard();
board.types.push({ id: 'risk-code', name: 'Risk', icon: '⚠️', codeType: 'risk' });
const card = cardFixture({
  title: 'Server down',
  typeId: 'risk-code',
  typeData: { risk: { v: '1', data: { n: 12 } } },
});
board.cards = [card];
const props = { id: `${board.id}/${card.id}`, data: { boardId: board.id, card } } as unknown as NodeProps<CardFlowNode>;
const lookups = { statuses: board.statuses, types: board.types, people: [], agents: [] };

const manifest = { id: 'risk', name: 'Risk', icon: '⚠️', version: '1', fields: [] };
const withFace: CardTypes = {
  get: () => ({
    manifest,
    behavior: { derive: ({ data }) => ({ score: Number(data.n) }) },
    face: { Front: FrontFace },
  }),
  list: [],
  unavailable: [],
  ready: true,
};

function view(types: CardTypes, lod: 'mid' | 'close' | 'far') {
  const registry = new ScopeRegistry();
  registry.set(board.id, testScope(board, { lookups }));
  return render(
    <CardTypesContext.Provider value={types}>
      <ScopeRegistryContext.Provider value={registry}>
        <LodContext.Provider value={lod}>
          <CardNode {...props} />
        </LodContext.Provider>
      </ScopeRegistryContext.Provider>
    </CardTypesContext.Provider>,
  );
}

test("renders the type's front face at mid and close, not at far", () => {
  view(withFace, 'close');
  expect(screen.getAllByTestId('front').map((n) => n.textContent)).toEqual(['12@mid', '12@close']);
  cleanup();
  view(withFace, 'far');
  expect(screen.queryByTestId('front')).toBeNull();
});

test('shows "type unavailable" for a code type that isn\'t loaded and keeps the title', () => {
  view({ ...NO_CARD_TYPES, ready: true }, 'close');
  expect(screen.getAllByTestId('type-unavailable').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Server down').length).toBeGreaterThan(0);
});

test('a face that throws falls back to the generic card', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const broken: CardTypes = {
    ...withFace,
    get: () => ({
      manifest,
      behavior: {},
      face: {
        Front: BrokenFace,
      },
    }),
  };
  view(broken, 'close');
  expect(screen.getAllByText('Server down').length).toBeGreaterThan(0);
  spy.mockRestore();
});

test('a card is not called unavailable before the server has answered', () => {
  view(NO_CARD_TYPES, 'close');
  expect(screen.queryByTestId('type-unavailable')).toBeNull();
});
