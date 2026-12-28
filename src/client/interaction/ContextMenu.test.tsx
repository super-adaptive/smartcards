// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useContext } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContextMenu, ContextMenuContext, ContextMenuHost, type MenuItem } from './ContextMenu';
import { type Shortcuts, useShortcuts } from './useShortcuts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});

const items = (onSelect: () => void = vi.fn()): MenuItem[] => [
  { id: 'a', label: 'Alpha', onSelect },
  { id: 'b', label: 'Beta', onSelect },
  { id: 'c', label: 'Gamma', danger: true, onSelect },
];

const nested = (): MenuItem[] => [
  {
    id: 'more',
    label: 'More',
    submenu: [
      { id: 'x', label: 'Ex', onSelect: vi.fn() },
      { id: 'y', label: 'Why', onSelect: vi.fn() },
    ],
  },
  { id: 'z', label: 'Zed', onSelect: vi.fn() },
];

function setup(list = items(), at = { x: 20, y: 30 }) {
  const onClose = vi.fn();
  const view = render(
    <>
      <button type="button" data-testid="opener">
        opener
      </button>
      <ContextMenu x={at.x} y={at.y} items={list} label="Card menu" onClose={onClose} />
    </>,
  );
  return { onClose, ...view };
}

function mockRects() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = Number.parseFloat(this.style.left) || 0;
    const top = Number.parseFloat(this.style.top) || 0;
    return { left, top, right: left + 160, bottom: top + 100, width: 160, height: 100, x: left, y: top, toJSON() {} };
  });
}

test('renders items as menuitems and focuses the first', () => {
  setup();
  expect(screen.getByRole('menu', { name: 'Card menu' })).toBeTruthy();
  expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
  expect(document.activeElement).toBe(screen.getByTestId('menu-a'));
});

test('ArrowDown and ArrowUp wrap', async () => {
  setup();
  await userEvent.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-b'));
  await userEvent.keyboard('{ArrowDown}{ArrowDown}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-a'));
  await userEvent.keyboard('{ArrowUp}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-c'));
});

test('Enter selects and closes', async () => {
  const onSelect = vi.fn();
  const { onClose } = setup(items(onSelect));
  await userEvent.keyboard('{ArrowDown}{Enter}');
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('Esc closes and returns focus to the element focused before', async () => {
  const holder = document.createElement('button');
  document.body.append(holder);
  holder.focus();
  const { onClose } = setup();
  expect(document.activeElement).toBe(screen.getByTestId('menu-a'));
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(holder);
  holder.remove();
});

test('a pointerdown outside closes, one inside does not', async () => {
  const { onClose } = setup();
  await userEvent.pointer({ keys: '[MouseLeft>]', target: screen.getByTestId('menu-a') });
  expect(onClose).not.toHaveBeenCalled();
  await userEvent.pointer({ keys: '[MouseLeft>]', target: screen.getByTestId('opener') });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('ArrowRight opens a submenu and focuses its first item; ArrowLeft and Esc close just the submenu', async () => {
  const { onClose } = setup(nested());
  expect(screen.getByTestId('menu-more').textContent).toContain('▸');
  expect(screen.queryByTestId('menu-x')).toBeNull();
  await userEvent.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-x'));
  await userEvent.keyboard('{ArrowLeft}');
  expect(screen.queryByTestId('menu-x')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('menu-more'));
  await userEvent.keyboard('{Enter}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-x'));
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByTestId('menu-x')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('hover opens a submenu and selecting a submenu leaf closes the whole menu', async () => {
  const list = nested();
  const { onClose } = setup(list);
  await userEvent.hover(screen.getByTestId('menu-more'));
  await userEvent.click(screen.getByTestId('menu-y'));
  expect(list[0]?.submenu?.[1]?.onSelect).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a submenu inside a submenu opens, takes the keyboard and selects its leaf', async () => {
  const leaf = vi.fn();
  const list: MenuItem[] = [
    {
      id: 'move',
      label: 'Move to board',
      submenu: [{ id: 'ops', label: 'Ops', submenu: [{ id: 'now', label: 'Now', onSelect: leaf }] }],
    },
  ];
  const { onClose } = setup(list);
  await userEvent.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-ops'));
  await userEvent.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-now'));
  await userEvent.keyboard('{ArrowLeft}');
  expect(screen.queryByTestId('menu-now')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('menu-ops'));
  await userEvent.keyboard('{Enter}');
  expect(document.activeElement).toBe(screen.getByTestId('menu-now'));
  await userEvent.keyboard('{Enter}');
  expect(leaf).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('clamps inside the window', () => {
  mockRects();
  setup(items(), { x: window.innerWidth - 5, y: window.innerHeight - 5 });
  const r = screen.getByRole('menu').getBoundingClientRect();
  expect(r.right).toBeLessThanOrEqual(window.innerWidth);
  expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(r.left).toBeGreaterThanOrEqual(0);
});

test('a submenu that would overflow the right edge opens to the left', async () => {
  mockRects();
  setup(nested(), { x: window.innerWidth - 170, y: 10 });
  await userEvent.keyboard('{ArrowRight}');
  const parent = screen.getByRole('menu', { name: 'Card menu' });
  const sub = screen.getByTestId('menu-x').closest('[role="menu"]') as HTMLElement;
  expect(sub).not.toBe(parent);
  expect(sub.getBoundingClientRect().right).toBeLessThanOrEqual(parent.getBoundingClientRect().left + 1);
});

test('an empty item list renders nothing', () => {
  setup([]);
  expect(screen.queryByRole('menu')).toBeNull();
});

function Opener({ onSelect }: { onSelect: () => void }) {
  const menu = useContext(ContextMenuContext);
  return (
    <>
      <button type="button" onClick={() => menu?.open({ x: 5, y: 5 }, 'First', items(onSelect))}>
        one
      </button>
      <button type="button" onClick={() => menu?.open({ x: 9, y: 9 }, 'Second', items(onSelect))}>
        two
      </button>
      <button type="button" onClick={() => menu?.close()}>
        shut
      </button>
    </>
  );
}

function hostWith(onSelect = vi.fn()) {
  return render(
    <ContextMenuHost>
      <Opener onSelect={onSelect} />
    </ContextMenuHost>,
  );
}

test('the host renders one menu in a portal; opening a second replaces the first', async () => {
  const { container } = hostWith();
  await act(async () => screen.getByText('one').click());
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  expect(container.querySelector('[role="menu"]')).toBeNull();
  await act(async () => screen.getByText('two').click());
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('Second');
  await act(async () => screen.getByText('shut').click());
  expect(screen.queryByRole('menu')).toBeNull();
});

test('selecting through the host calls onSelect and closes the menu', async () => {
  const onSelect = vi.fn();
  hostWith(onSelect);
  await act(async () => screen.getByText('one').click());
  await userEvent.click(screen.getByTestId('menu-b'));
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

function Keys({ shortcuts }: { shortcuts: Shortcuts }) {
  useShortcuts(shortcuts);
  return null;
}

test('the board keys stay out while the menu has focus; Space presses the focused item', async () => {
  const shortcuts = {
    onNewCard: vi.fn(),
    onFlip: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onEscape: vi.fn(),
    onDelete: vi.fn(),
    onNext: vi.fn(),
    onPrev: vi.fn(),
    onSettings: vi.fn(),
    onGesture: vi.fn(() => true),
    onViews: vi.fn(),
  };
  const onSelect = vi.fn();
  render(<Keys shortcuts={shortcuts} />);
  const { onClose } = setup(items(onSelect));
  await userEvent.keyboard('nfvq{Delete}{Backspace}{Control>}z{/Control}{Control>}{Shift>}z{/Shift}{/Control}');
  await userEvent.keyboard('{ArrowRight}{ArrowLeft}');
  for (const [name, fn] of Object.entries(shortcuts)) expect(fn, name).not.toHaveBeenCalled();
  await userEvent.keyboard(' ');
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
  for (const [name, fn] of Object.entries(shortcuts)) expect(fn, name).not.toHaveBeenCalled();
});
