// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { memo, useState } from 'react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { GAP } from '../../shared/layout';
import { SLOT_PITCH } from '../../shared/storyMap';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { SliceLine } from './SliceLine';
import { sliceY } from './storyMap';

afterEach(cleanup);
beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {};
});

/** A story map with its slice at 2 and cards at slots 0, 1 (above the line) and 3 (below). */
const board = (slice = 2): Board => ({
  ...makeBoard(),
  id: 'map',
  type: 'story-map',
  storyMap: { mainBoardId: 'main', columns: { must: 'l1' }, slice },
  cards: [0, 1, 3].map((slot) =>
    cardFixture({ id: `s${slot}`, laneId: 'story', zoneId: 'must', y: slot * SLOT_PITCH + GAP }),
  ),
});

/** Render counters for the drag test: the host owns the board, the cards are memoised on their ids. */
const renders = { host: 0, card: 0 };
const Probe = memo(function Probe({ id }: { id: string }) {
  renders.card++;
  return <div data-testid={`probe-${id}`} />;
});
function Host() {
  renders.host++;
  const [b, setB] = useState(board());
  return (
    <>
      {b.cards.map((c) => (
        <Probe key={c.id} id={c.id} />
      ))}
      <SliceLine
        board={b}
        canRelease
        onSlice={(slice) => setB({ ...b, storyMap: { ...b.storyMap!, slice } })}
        onRelease={() => {}}
      />
    </>
  );
}

describe('SliceLine', () => {
  const setup = (over: Partial<Parameters<typeof SliceLine>[0]> = {}) => {
    const onSlice = vi.fn();
    const onRelease = vi.fn();
    const b = over.board ?? board();
    const view = render(<SliceLine board={b} canRelease onSlice={onSlice} onRelease={onRelease} {...over} />);
    return { onSlice, onRelease, ...view };
  };

  test('the slice line takes pointer events only on its handle', () => {
    setup();
    const line = screen.getByTestId('story-slice-line-map');
    expect(getComputedStyle(line).pointerEvents).toBe('none');
    expect(getComputedStyle(line.parentElement as HTMLElement).pointerEvents).toBe('none');
    expect(getComputedStyle(screen.getByTestId('story-slice-map')).pointerEvents).toBe('auto');
  });

  test('sits half a gap above the slot at the slice', () => {
    setup();
    const root = screen.getByTestId('story-slice-line-map').parentElement as HTMLElement;
    expect(root.style.top).toBe(`${sliceY(2)}px`);
  });

  test('the Release button shows how many cards it would release', () => {
    setup();
    const button = screen.getByTestId('story-release-map') as HTMLButtonElement;
    expect(button.textContent).toBe('Release slice · 2');
    expect(button.disabled).toBe(false);
  });

  test('the Release button is disabled at 0 cards', () => {
    setup({ board: board(0) });
    const button = screen.getByTestId('story-release-map') as HTMLButtonElement;
    expect(button.textContent).toBe('Release slice · 0');
    expect(button.disabled).toBe(true);
  });

  test('the Release button is disabled without write on both boards', () => {
    const { onRelease } = setup({ canRelease: false });
    const button = screen.getByTestId('story-release-map') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(/needs EDITOR/);
    fireEvent.click(button);
    expect(onRelease).not.toHaveBeenCalled();
  });

  test('pressing Release asks once', () => {
    const { onRelease } = setup();
    fireEvent.click(screen.getByTestId('story-release-map'));
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  test('dragging the handle moves the line by a transform and sends one slice when let go', () => {
    const { onSlice } = setup();
    const handle = screen.getByTestId('story-slice-map');
    const root = screen.getByTestId('story-slice-line-map').parentElement as HTMLElement;
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 100 + SLOT_PITCH, pointerId: 1 });
    expect(root.style.transform).toBe(`translateY(${SLOT_PITCH}px)`);
    expect(onSlice).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle, { clientY: 100 + 2 * SLOT_PITCH + 10, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 100 + 2 * SLOT_PITCH + 10, pointerId: 1 });
    expect(onSlice).toHaveBeenCalledTimes(1);
    expect(onSlice).toHaveBeenCalledWith(4);
    expect(root.style.transform).toBe('');
  });

  test('a drag to the line where it already is sends nothing; a drag above the top stops at 0', () => {
    const { onSlice } = setup();
    const handle = screen.getByTestId('story-slice-map');
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 110, pointerId: 1 });
    expect(onSlice).not.toHaveBeenCalled();
    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: -5000, pointerId: 1 });
    expect(onSlice).toHaveBeenCalledWith(0);
  });

  test('a viewer who may not write cannot drag the handle', () => {
    const { onSlice } = setup({ canSlice: false });
    const handle = screen.getByTestId('story-slice-map');
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 100 + 3 * SLOT_PITCH, pointerId: 1 });
    expect(onSlice).not.toHaveBeenCalled();
  });

  // PR10-RF6: the offset of the drag is local to the line; nothing above it renders while it moves.
  test('dragging the slice renders no card node', () => {
    renders.host = 0;
    renders.card = 0;
    render(<Host />);
    const handle = screen.getByTestId('story-slice-map');
    const before = { ...renders };
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    for (let i = 1; i <= 10; i++) fireEvent.pointerMove(handle, { clientY: 100 + i * 40, pointerId: 1 });
    expect(renders).toEqual(before);
    // Let go: the board has the new slice once, and the cards (unchanged) are still not rendered again.
    fireEvent.pointerUp(handle, { clientY: 500, pointerId: 1 });
    expect(renders.host).toBe(before.host + 1);
    expect(renders.card).toBe(before.card);
  });
});

// The count is memoised on the board: a re-render with the same board does not count the cards again.
describe('SliceLine release count', () => {
  test('is worked out once per board', () => {
    const b = board();
    let reads = 0;
    const spied = new Proxy(b, {
      get(target, key, receiver) {
        if (key === 'cards') reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const view = render(<SliceLine board={spied} canRelease onSlice={() => {}} onRelease={() => {}} />);
    const once = reads;
    expect(once).toBeGreaterThan(0);
    view.rerender(<SliceLine board={spied} canRelease={false} onSlice={() => {}} onRelease={() => {}} />);
    expect(reads).toBe(once);
  });
});
