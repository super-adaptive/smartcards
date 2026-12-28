// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole as EffectiveRole } from '../../shared/roles';
import { SLOT_PITCH, slotY } from '../../shared/storyMap';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { SlotTargetContext } from './boardContexts';
import { LaneLayer } from './LaneLayer';
import { RolesContext } from './roles';

afterEach(cleanup);

describe('story map release rights', () => {
  const map = (): Board => ({
    ...makeBoard(),
    id: 'map',
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: { must: 'lane-a' }, slice: 1 },
    lanes: [{ id: 'story', title: 'Story map', height: 600, valueCards: [] }],
    cards: [],
  });
  const release = (roles: [string, EffectiveRole][] | null) => {
    const board = map();
    // A card above the line so the count is not what disables the button.
    board.cards = [cardFixture({ id: 's1', laneId: 'story', zoneId: 'must', x: 0, y: slotY(0) })];
    render(
      <RolesContext.Provider
        value={
          roles && { roles: new Map(roles), canvas: null, orgAdmin: false, override: null, policies: DEFAULT_POLICIES }
        }
      >
        <ReactFlowProvider>
          <LaneLayer
            board={board}
            collapsed={new Set()}
            unfolded={new Set()}
            onToggleFold={vi.fn()}
            me={asPerson}
            send={vi.fn()}
            preview={null}
            onPreview={vi.fn()}
          />
        </ReactFlowProvider>
      </RolesContext.Provider>,
    );
    return screen.getByTestId('story-release-map') as HTMLButtonElement;
  };

  test('an editor of the story map who only views the main board cannot release', () => {
    expect(
      release([
        ['map', 'editor'],
        ['main', 'viewer'],
      ]).disabled,
    ).toBe(true);
  });

  test('an editor of both boards can; login off can', () => {
    expect(
      release([
        ['map', 'editor'],
        ['main', 'editor'],
      ]).disabled,
    ).toBe(false);
    cleanup();
    expect(release(null).disabled).toBe(false);
  });

  test('a viewer of the story map cannot release even with write on main', () => {
    expect(
      release([
        ['map', 'viewer'],
        ['main', 'editor'],
      ]).disabled,
    ).toBe(true);
  });
});

// Characterisation (PR 10 Task 7): the slice line is wired to the board's own writes, which keep the answer for undo.
describe('story map slice wiring', () => {
  beforeAll(() => {
    HTMLElement.prototype.setPointerCapture = () => {};
  });
  const map = (): Board => ({
    ...makeBoard(),
    id: 'map',
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: { must: 'lane-a' }, slice: 1 },
    lanes: [{ id: 'story', title: 'Story map', height: 600, valueCards: [] }],
    cards: [cardFixture({ id: 's1', laneId: 'story', zoneId: 'must', x: 0, y: slotY(0) })],
  });
  const draw = () => {
    const send = vi.fn();
    render(
      <ReactFlowProvider>
        <LaneLayer
          board={map()}
          collapsed={new Set()}
          unfolded={new Set()}
          onToggleFold={vi.fn()}
          me={asPerson}
          send={send}
          preview={null}
          onPreview={vi.fn()}
        />
      </ReactFlowProvider>,
    );
    return send;
  };

  test('letting go of the slice sends one setSlice', () => {
    const send = draw();
    const handle = screen.getByTestId('story-slice-map');
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 100 + 2 * SLOT_PITCH, pointerId: 1 });
    expect(send).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { clientY: 100 + 2 * SLOT_PITCH, pointerId: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'storyMap.setSlice', slice: 3 });
  });

  test('Release sends one storyMap.release with nothing else (the server picks the cards)', () => {
    const send = draw();
    fireEvent.click(screen.getByTestId('story-release-map'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'storyMap.release' });
  });
});

describe('story map slot target', () => {
  const board = (): Board => ({
    ...makeBoard(),
    id: 'map',
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: { must: 'lane-a' }, slice: 0 },
    lanes: [{ id: 'story', title: 'Story map', height: 600, valueCards: [] }],
    cards: [],
  });
  const draw = (target: { boardId: string; zoneId: string; slot: number } | null, b = board()) =>
    render(
      <SlotTargetContext.Provider value={target}>
        <ReactFlowProvider>
          <LaneLayer
            board={b}
            collapsed={new Set()}
            unfolded={new Set()}
            onToggleFold={vi.fn()}
            me={asPerson}
            send={vi.fn()}
            preview={null}
            onPreview={vi.fn()}
          />
        </ReactFlowProvider>
      </SlotTargetContext.Provider>,
    );

  test('one outline at the slot while a target is named, none otherwise, and it takes no pointer events', () => {
    const view = draw({ boardId: 'map', zoneId: 'must', slot: 2 });
    const outline = screen.getByTestId('story-slot-target');
    expect(outline.style.top).toBe(`${slotY(2)}px`);
    expect(outline.style.pointerEvents).toBe('none');
    expect(screen.getAllByTestId('story-slot-target')).toHaveLength(1);
    view.unmount();
    draw(null);
    expect(screen.queryByTestId('story-slot-target')).toBeNull();
  });

  test('a target on another board draws nothing here', () => {
    draw({ boardId: 'other', zoneId: 'must', slot: 2 });
    expect(screen.queryByTestId('story-slot-target')).toBeNull();
  });
});
