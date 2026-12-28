// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import type { NodeProps } from '@xyflow/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import type { Board, Id } from '../../shared/types';
import type { Person } from '../api';
import type { StoryMain } from '../storyMap/storyMap';
import { BoardFrame, type BoardFrameNode } from './BoardFrame';
import { PeopleContext, StoryMainsContext } from './boardContexts';
import { LodContext } from './CardNode';
import { type BoardScope, ScopeRegistry, ScopeRegistryContext } from './scopes';
import { testScope } from './scopeTesting';
import type { Lod } from './zoom';

// The lanes are not what these tests are about.
vi.mock('./LaneLayer', () => ({ LaneLayer: () => null }));

afterEach(cleanup);

const person = (id: Id, name: string): Person => ({ id, name, email: null, kind: 'member', disabled: false });
const PEOPLE = new Map<Id, Person>([
  ['u-ann', person('u-ann', 'Ann')],
  ['u-bob', person('u-bob', 'Bob')],
  ['u-cy', person('u-cy', 'Cy')],
]);
const withAdmins = (admins: Id[]): Board => ({ ...makeBoard(), access: { admins, editors: [], editing: 'everyone' } });

function frame(board: Board, { lod = 'mid' as Lod, people = PEOPLE as ReadonlyMap<Id, Person> } = {}) {
  const registry = new ScopeRegistry();
  registry.set(board.id, testScope(board, { lane: { board } as BoardScope['lane'] }));
  const props = { id: `frame:${board.id}`, type: 'board', data: { boardId: board.id } } as NodeProps<BoardFrameNode>;
  const ui = (p: ReadonlyMap<Id, Person>) => (
    <ScopeRegistryContext.Provider value={registry}>
      <LodContext.Provider value={lod}>
        <PeopleContext.Provider value={p}>
          <BoardFrame {...props} />
        </PeopleContext.Provider>
      </LodContext.Provider>
    </ScopeRegistryContext.Provider>
  );
  const r = render(ui(people));
  return { rerender: (p: ReadonlyMap<Id, Person>) => r.rerender(ui(p)) };
}

const owner = (boardId: Id) => screen.queryByTestId(`frame-owner-${boardId}`);

test("the frame shows the first board admin's name at Mid, with +N for the others", () => {
  const one = withAdmins(['u-ann']);
  frame(one);
  expect(owner(one.id)?.textContent).toBe('Ann');
  expect(owner(one.id)?.tagName).toBe('SPAN');
  cleanup();
  frame(withAdmins(['u-ann', 'u-bob', 'u-cy']));
  expect(owner('b1')?.textContent).toBe('Ann +2');
  expect(owner('b1')?.title).toBe('Ann, Bob, Cy');
  // The title keeps its own element, so its text is the title alone.
  expect(screen.getByTestId('board-frame-b1').querySelector('.board-frame-name')?.textContent).toBe('Test board');
});

test('no owner at Far', () => {
  const board = withAdmins(['u-ann']);
  frame(board, { lod: 'far' });
  expect(owner(board.id)).toBeNull();
  cleanup();
  frame(board, { lod: 'close' });
  expect(owner(board.id)).not.toBeNull();
});

test('a board with no admins, or whose admin is not known yet, shows nothing', () => {
  frame(makeBoard());
  expect(owner('b1')).toBeNull();
  cleanup();
  frame(withAdmins(['u-ann']), { people: new Map() });
  expect(owner('b1')).toBeNull();
});

test('a name that arrives later shows at once', () => {
  const board = withAdmins(['u-ann']);
  const { rerender } = frame(board, { people: new Map() });
  expect(owner(board.id)).toBeNull();
  rerender(PEOPLE);
  expect(owner(board.id)?.textContent).toBe('Ann');
});

describe('story map frame', () => {
  const drawn = (board: Board, mains: ReadonlyMap<Id, StoryMain>, lod: Lod = 'mid') => {
    const registry = new ScopeRegistry();
    registry.set(board.id, testScope(board, { lane: { board } as BoardScope['lane'] }));
    const props = { id: `frame:${board.id}`, type: 'board', data: { boardId: board.id } } as NodeProps<BoardFrameNode>;
    return render(
      <ScopeRegistryContext.Provider value={registry}>
        <LodContext.Provider value={lod}>
          <StoryMainsContext.Provider value={mains}>
            <BoardFrame {...props} />
          </StoryMainsContext.Provider>
        </LodContext.Provider>
      </ScopeRegistryContext.Provider>,
    );
  };
  const map = (): Board => ({
    ...makeBoard(),
    id: 'map',
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
  });

  test('the frame says it is a story map and names its main board', () => {
    drawn(map(), new Map([['map', { title: 'Delivery', lanes: [] }]]));
    expect(screen.getByTestId('story-map-frame-map').textContent).toBe('Story map · Delivery');
  });

  test('while the main board loads the frame still says it is a story map', () => {
    drawn(map(), new Map());
    expect(screen.getByTestId('story-map-frame-map').textContent).toBe('Story map');
  });

  test('a main board frame has no story map line, and Far leaves it to the Far layer', () => {
    drawn(makeBoard(), new Map([['b', { title: 'x', lanes: [] }]]));
    expect(document.querySelector('[data-testid^="story-map-frame-"]')).toBeNull();
    cleanup();
    drawn(map(), new Map(), 'far');
    expect(screen.queryByTestId('story-map-frame-map')).toBeNull();
  });
});
