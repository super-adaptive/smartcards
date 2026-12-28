import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import './ContextMenu.css';

export interface MenuItem {
  id: string;
  label: string;
  onSelect?: () => void;
  submenu?: MenuItem[];
  danger?: boolean;
}

interface MenuApi {
  open: (at: { x: number; y: number }, label: string, items: MenuItem[]) => void;
  close: () => void;
}

export const ContextMenuContext = createContext<MenuApi | null>(null);

const EDGE = 4;

type Place = { kind: 'point'; x: number; y: number } | { kind: 'side'; anchor: HTMLElement };

interface PanelProps {
  items: MenuItem[];
  label: string;
  place: Place;
  depth: number;
  /** The ids of the open submenus, outermost first. */
  path: string[];
  focusFirst: boolean;
  onPath: (path: string[], focus: boolean) => void;
  onSelect: (item: MenuItem) => void;
}

/** One list of items. A submenu is another Panel placed beside the item that opened it. */
function Panel({ items, label, place, depth, path, focusFirst, onPath, onSelect }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(
    place.kind === 'point' ? { left: place.x, top: place.y } : { left: 0, top: 0 },
  );
  const openId = path[depth];
  const open = items.find((i) => i.id === openId);

  // Measure once mounted: keep the list inside the window; a submenu flips to the left of its parent when it would
  // overflow the right edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const maxLeft = Math.max(0, window.innerWidth - width - EDGE);
    const maxTop = Math.max(0, window.innerHeight - height - EDGE);
    if (place.kind === 'point') {
      setPos({ left: Math.max(0, Math.min(place.x, maxLeft)), top: Math.max(0, Math.min(place.y, maxTop)) });
      return;
    }
    const a = place.anchor.getBoundingClientRect();
    const parent = place.anchor.closest<HTMLElement>('[data-context-menu]')?.getBoundingClientRect();
    const right = (parent?.right ?? a.right) - 1;
    const left = right + width > window.innerWidth - EDGE ? (parent?.left ?? a.left) - width + 1 : right;
    setPos({ left: Math.max(0, left), top: Math.max(0, Math.min(a.top - 4, maxTop)) });
  }, [place]);

  // Only the deepest open panel takes the focus: with a submenu inside a submenu, the ones above must not steal it back.
  const deepest = useRef(!open);
  deepest.current = !open;
  useEffect(() => {
    if (focusFirst && deepest.current) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [focusFirst]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const els = [...(ref.current?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]') ?? [])];
    const at = els.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      e.stopPropagation();
      els[(to + els.length) % els.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(-1);
    else if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
      const item = items.find((i) => i.id === (document.activeElement as HTMLElement | null)?.dataset.itemId);
      if (!item?.submenu) return; // a leaf's Enter is its button click
      e.preventDefault();
      e.stopPropagation();
      onPath([...path.slice(0, depth), item.id], true);
    } else if (e.key === 'ArrowLeft' && depth > 0) {
      e.preventDefault();
      e.stopPropagation();
      onPath(path.slice(0, depth - 1), false);
      document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(path[depth - 1] ?? '')}"]`)?.focus();
    }
  };

  return (
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        className="context-menu"
        data-context-menu=""
        // Owns the keyboard: N, Delete, ⌘Z, the walk's arrows and Space stay out of the board while the menu has focus.
        data-no-shortcuts=""
        style={{ left: pos.left, top: pos.top }}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-testid={`menu-${item.id}`}
            data-item-id={item.id}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            aria-expanded={item.submenu ? item.id === openId : undefined}
            className={`context-menu-item${item.danger ? ' danger' : ''}${item.id === openId ? ' open' : ''}`}
            onMouseEnter={() => onPath(item.submenu ? [...path.slice(0, depth), item.id] : path.slice(0, depth), false)}
            onClick={() => {
              if (item.submenu) onPath([...path.slice(0, depth), item.id], true);
              else onSelect(item);
            }}
          >
            <span className="context-menu-label">{item.label}</span>
            {item.submenu ? <span aria-hidden="true">▸</span> : null}
          </button>
        ))}
      </div>
      {open?.submenu ? (
        <SubPanel
          parent={ref}
          item={open}
          depth={depth + 1}
          path={path}
          focusFirst={focusFirst}
          onPath={onPath}
          onSelect={onSelect}
        />
      ) : null}
    </>
  );
}

function SubPanel({
  parent,
  item,
  depth,
  path,
  focusFirst,
  onPath,
  onSelect,
}: Omit<PanelProps, 'items' | 'label' | 'place'> & { parent: React.RefObject<HTMLDivElement | null>; item: MenuItem }) {
  const anchor = parent.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(item.id)}"]`);
  const place = useMemo<Place | null>(() => (anchor ? { kind: 'side', anchor } : null), [anchor]);
  if (!place || !item.submenu) return null;
  return (
    <Panel
      items={item.submenu}
      label={item.label}
      place={place}
      depth={depth}
      path={path}
      focusFirst={focusFirst}
      onPath={onPath}
      onSelect={onSelect}
    />
  );
}

/**
 * The one right-click menu. Opens at the pointer, keeps inside the window, and is driven by the keyboard: arrows move
 * and wrap, → / Enter opens a submenu, ← or Esc closes just that submenu, Esc at the top closes the menu and gives
 * focus back to where it was. A press outside closes it (window capture listeners, as the status pop-up does).
 */
export function ContextMenu({
  x,
  y,
  items,
  label,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  label: string;
  onClose: () => void;
}) {
  const [path, setPath] = useState<string[]>([]);
  const [focusSub, setFocusSub] = useState(false);
  const before = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  const latest = useRef({ path, onClose });
  latest.current = { path, onClose };
  const place = useMemo<Place>(() => ({ kind: 'point', x, y }), [x, y]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      const { path, onClose } = latest.current;
      if (path.length > 0) {
        document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(path[path.length - 1] ?? '')}"]`)?.focus();
        setPath(path.slice(0, -1));
        return;
      }
      onClose();
      before.current?.focus();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('[data-context-menu]')) latest.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  if (items.length === 0) return null;
  return (
    <Panel
      items={items}
      label={label}
      place={place}
      depth={0}
      path={path}
      focusFirst={path.length === 0 ? true : focusSub}
      onPath={(next, focus) => {
        setFocusSub(focus);
        setPath(next);
      }}
      onSelect={(item) => {
        item.onSelect?.();
        onClose();
      }}
    />
  );
}

/** Provides `ContextMenuContext` and renders at most one menu, in a portal on the body. Opening another replaces it. */
export function ContextMenuHost({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<{ id: number; x: number; y: number; label: string; items: MenuItem[] } | null>(null);
  const counter = useRef(0);
  const close = useCallback(() => setMenu(null), []);
  const api = useMemo<MenuApi>(
    () => ({
      open: (at, label, items) => setMenu({ id: ++counter.current, x: at.x, y: at.y, label, items }),
      close,
    }),
    [close],
  );
  return (
    <ContextMenuContext.Provider value={api}>
      {children}
      {menu
        ? createPortal(
            <ContextMenu key={menu.id} x={menu.x} y={menu.y} items={menu.items} label={menu.label} onClose={close} />,
            document.body,
          )
        : null}
    </ContextMenuContext.Provider>
  );
}
