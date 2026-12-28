// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type NodeProps, ReactFlowProvider } from '@xyflow/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Area } from '../../shared/areas';
import type { Id } from '../../shared/types';
import { AreaNode, AreasContext } from './AreaNode';
import type { AreaFlowNode } from './areaNodes';
import { AreaEditorContext } from './boardContexts';
import { useFlowTestStore } from './flowStoreTesting';

afterEach(cleanup);

const AREA: Area = {
  id: 'a1',
  title: 'Payments',
  description: 'Everything that moves money',
  icon: 'Users',
  color: 'teal',
  x: 0,
  y: 0,
  width: 1900,
  height: 1100,
};

function AtZoom({ zoom }: { zoom: number }) {
  const store = useFlowTestStore();
  useLayoutEffect(() => store.setState({ transform: [0, 0, zoom] }), [store, zoom]);
  return null;
}

function show(area: Area, { zoom = 1, draggable = false, dropTarget = false } = {}) {
  const props = {
    id: `area:${area.id}`,
    type: 'area',
    data: { areaId: area.id, dropTarget },
    draggable,
    width: area.width,
    height: area.height,
  } as unknown as NodeProps<AreaFlowNode>;
  render(
    <ReactFlowProvider>
      <AtZoom zoom={zoom} />
      <AreasContext.Provider value={new Map<Id, Area>([[area.id, area]])}>
        <AreaNode {...props} />
      </AreasContext.Provider>
    </ReactFlowProvider>,
  );
}

const titleOf = (id: Id) => screen.getByTestId(`area-title-${id}`);

test("the title's font size is 28 px at zoom 1 and 280 px at zoom 0.05", () => {
  show(AREA, { zoom: 1 });
  expect(titleOf('a1').style.fontSize).toBe('28px');
  cleanup();
  show(AREA, { zoom: 0.05 });
  expect(titleOf('a1').style.fontSize).toBe('280px');
});

test("the description is the band's title, and the area carries its tint", () => {
  show(AREA);
  const band = screen.getByTestId('area-a1').querySelector<HTMLElement>('.area-title');
  expect(band?.title).toBe('Everything that moves money');
  expect(titleOf('a1').textContent).toBe('Payments');
  expect(screen.getByTestId('area-a1').className).toBe('area tint-teal');
});

test('a logo renders as img, an icon as the Lucide svg with data-icon', () => {
  show(AREA);
  expect(screen.getByTestId('area-a1').querySelector('svg[data-icon="Users"]')).not.toBeNull();
  cleanup();
  const { icon: _icon, ...noIcon } = AREA;
  show({ ...noIcon, image: 'data:image/png;base64,iVBORw0KGgo=' });
  const img = screen.getByTestId('area-a1').querySelector('img');
  expect(img?.getAttribute('src')).toMatch(/^data:image\/png/);
  expect(img?.getAttribute('width')).toBe('24');
});

test('a drop target is lit, and the band shows a grab only when the area can be moved', () => {
  show(AREA, { dropTarget: true });
  const area = screen.getByTestId('area-a1');
  expect(area.classList.contains('drop-target')).toBe(true);
  expect(area.querySelector('.area-title')?.classList.contains('movable')).toBe(false);
  cleanup();
  show(AREA, { draggable: true });
  expect(screen.getByTestId('area-a1').querySelector('.area-title')?.classList.contains('movable')).toBe(true);
});

test('a click on the title band opens the editor with the band as anchor, only when the context is there', () => {
  const open = vi.fn();
  const props = {
    id: 'area:a1',
    type: 'area',
    data: { areaId: 'a1', dropTarget: false },
    draggable: true,
    width: 1900,
    height: 1100,
  } as unknown as NodeProps<AreaFlowNode>;
  const ui = (value: typeof open | null) => (
    <ReactFlowProvider>
      <AreasContext.Provider value={new Map<Id, Area>([[AREA.id, AREA]])}>
        <AreaEditorContext.Provider value={value}>
          <AreaNode {...props} />
        </AreaEditorContext.Provider>
      </AreasContext.Provider>
    </ReactFlowProvider>
  );
  const view = render(ui(null));
  fireEvent.click(screen.getByTestId('area-a1').querySelector('.area-title') as Element);
  expect(open).not.toHaveBeenCalled();
  view.rerender(ui(open));
  fireEvent.click(screen.getByTestId('area-a1').querySelector('.area-title') as Element);
  expect(open).toHaveBeenCalledWith(
    'a1',
    expect.objectContaining({ left: expect.any(Number), bottom: expect.any(Number) }),
  );
});

test('a press that moved is a drag, not a click: the editor stays shut', () => {
  const open = vi.fn();
  const props = {
    id: 'area:a1',
    type: 'area',
    data: { areaId: 'a1', dropTarget: false },
    draggable: true,
    width: 1900,
    height: 1100,
  } as unknown as NodeProps<AreaFlowNode>;
  render(
    <ReactFlowProvider>
      <AreasContext.Provider value={new Map<Id, Area>([[AREA.id, AREA]])}>
        <AreaEditorContext.Provider value={open}>
          <AreaNode {...props} />
        </AreaEditorContext.Provider>
      </AreasContext.Provider>
    </ReactFlowProvider>,
  );
  const band = screen.getByTestId('area-a1').querySelector('.area-title') as Element;
  fireEvent.pointerDown(band, { clientX: 10, clientY: 10 });
  fireEvent.pointerMove(band, { clientX: 80, clientY: 60 });
  fireEvent.pointerUp(band, { clientX: 80, clientY: 60 });
  fireEvent.click(band, { clientX: 80, clientY: 60 });
  expect(open).not.toHaveBeenCalled();
});
