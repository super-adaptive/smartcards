import { getViewportForBounds } from '@xyflow/react';
import { normalizeFilter } from '../../shared/filters';
import { laneTops } from '../../shared/layout';
import type { Board, FilterState, Id } from '../../shared/types';
import type { PersonalView, View, ViewFilter, ViewLevel, ViewScope, ViewTarget } from '../../shared/views';
import { VIEW_MAX_ZOOM, VIEW_MIN_ZOOM } from '../../shared/views';
import { ROLLUP_EXIT_ZOOM } from '../rollup/levels';
import { boardAccess, managesCanvas, type Roles } from './roles';
import type { Point } from './scopes';
import { boardWidth, type FlowRect, laneBounds, PADDING } from './ZoomControls';
import { PRESET_ZOOM } from './zoom';

/** Where things are on the canvas as this viewer draws them (folded lanes folded); null for what is gone. */
export interface ViewGeometry {
  lanesOf(boardId: Id): FlowRect | null;
  laneOf(boardId: Id, laneId: Id): FlowRect | null;
  areaOf(areaId: Id): FlowRect | null;
}

/** A board as this viewer draws it: its lanes, the ones it sees folded, and where its point (0, 0) is on the canvas. */
export interface DrawnBoard {
  board: Board;
  collapsed: ReadonlySet<Id>;
  origin: Point;
}

/** The geometry Fit board and Fit lane use: a board's lanes and one lane as drawn, folded lanes folded. */
export function viewGeometry(
  boardOf: (boardId: Id) => DrawnBoard | null,
  areaOf: (areaId: Id) => FlowRect | null,
): ViewGeometry {
  return {
    lanesOf(boardId) {
      const drawn = boardOf(boardId);
      return drawn ? laneBounds(drawn.board, drawn.collapsed, drawn.origin) : null;
    },
    laneOf(boardId, laneId) {
      const drawn = boardOf(boardId);
      const t = drawn ? laneTops(drawn.board, drawn.collapsed).get(laneId) : undefined;
      if (!drawn || !t) return null;
      return { x: drawn.origin.x, y: drawn.origin.y + t.top, width: boardWidth(drawn.board), height: t.height };
    },
    areaOf,
  };
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

type Screen = { width: number; height: number };
export type ViewportTarget = Extract<ViewTarget, { kind: 'viewport' }>;

const clampZoom = (zoom: number) => Math.min(VIEW_MAX_ZOOM, Math.max(VIEW_MIN_ZOOM, zoom));

/** Fit board, fit lane and fit area frame the rect as React Flow's fitBounds does, with the canvas's own padding. */
const fitted = (rect: FlowRect, screen: Screen, minZoom = VIEW_MIN_ZOOM): Camera =>
  getViewportForBounds(rect, screen.width, screen.height, Math.max(VIEW_MIN_ZOOM, minZoom), VIEW_MAX_ZOOM, PADDING);

/** The options of `cameraFor`. */
export interface CameraOptions {
  /** A floor for the zoom of a board or lane target, fitted or with a preset; the fit stays centred on the target. */
  minZoom?: number;
}

/**
 * The React Flow viewport that shows `target` on a screen of `screen`: null when what it names is gone. A viewport
 * target keeps its canvas point at the screen's centre; a board with a zoom preset puts its lanes' top-left at the
 * screen's top-left; every other target is fitted. With `opts.minZoom` a board or lane target never lands below it
 * (on a canvas with roll-up levels: a view shows its target, not the tile that replaces it).
 */
export function cameraFor(
  target: ViewTarget,
  geometry: ViewGeometry,
  screen: Screen,
  opts: CameraOptions = {},
): Camera | null {
  switch (target.kind) {
    case 'viewport': {
      const zoom = clampZoom(target.zoom);
      return { x: screen.width / 2 - target.x * zoom, y: screen.height / 2 - target.y * zoom, zoom };
    }
    case 'board': {
      const rect = geometry.lanesOf(target.id);
      if (!rect) return null;
      if (!target.zoom) return fitted(rect, screen, opts.minZoom);
      const zoom = Math.max(clampZoom(PRESET_ZOOM[target.zoom]), opts.minZoom ?? 0);
      return { x: -rect.x * zoom, y: -rect.y * zoom, zoom };
    }
    case 'area': {
      const rect = geometry.areaOf(target.id);
      return rect ? fitted(rect, screen) : null;
    }
    case 'lane': {
      const rect = geometry.laneOf(target.boardId, target.laneId);
      return rect ? fitted(rect, screen, opts.minZoom) : null;
    }
  }
}

/** The viewport target of the camera as it is now: the inverse of `cameraFor` for a viewport target. */
export function captureViewport(viewport: Camera, screen: Screen): ViewportTarget {
  return {
    kind: 'viewport',
    x: (screen.width / 2 - viewport.x) / viewport.zoom,
    y: (screen.height / 2 - viewport.y) / viewport.zoom,
    zoom: viewport.zoom,
  };
}

/** The names a scope label and a section title need. */
export interface ScopeNames {
  board(id: Id): string | undefined;
  area(id: Id): string | undefined;
}

/** `Platform · board`, `North · area`, `Canvas`. */
export function scopeLabel(scope: ViewScope, names: ScopeNames): string {
  switch (scope.kind) {
    case 'canvas':
      return 'Canvas';
    case 'board':
      return `${names.board(scope.boardId) ?? scope.boardId} · board`;
    case 'area':
      return `${names.area(scope.areaId) ?? scope.areaId} · area`;
    default:
      // A leftover scope of the groups that are gone: never offered, but it must still read.
      return 'Group';
  }
}

/** Where the person is looking: the focused board and its area. */
export interface ViewFocus {
  boardId: Id | null;
  areaId: Id | null;
}

export interface SectionRow {
  view: View | PersonalView;
  /** 1–9 for the first nine rows listed. */
  number?: number;
}

export interface Section {
  /** The test id's suffix, `view-section-<key>`: mine, board, area, canvas, elsewhere. */
  key: string;
  label: string;
  rows: SectionRow[];
}

const collator = new Intl.Collator(undefined, { numeric: true });
const byName = (a: { name: string; id: Id }, b: { name: string; id: Id }) =>
  collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The picker's sections, in order: Mine, This board, its area, Canvas, Elsewhere. Names sort numerically, so a walk is ordered by naming views "1 …", "2 …". `search` matches the name
 * and the scope label of shared views, case-insensitively; empty sections drop.
 */
export function pickerSections(
  shared: readonly View[],
  personal: readonly PersonalView[],
  focus: ViewFocus,
  search: string,
  names: ScopeNames,
): Section[] {
  const q = search.trim().toLowerCase();
  const matches = (v: View | PersonalView) =>
    !q || v.name.toLowerCase().includes(q) || ('scope' in v && scopeLabel(v.scope, names).toLowerCase().includes(q));

  const sections: { key: string; label: string; views: (View | PersonalView)[] }[] = [
    { key: 'mine', label: 'Mine', views: [...personal] },
  ];
  const taken = new Set<Id>();
  const take = (key: string, label: string, pick: (v: View) => boolean) => {
    const views = shared.filter((v) => !taken.has(v.id) && pick(v));
    for (const v of views) taken.add(v.id);
    sections.push({ key, label, views });
  };
  if (focus.boardId) {
    const id = focus.boardId;
    take('board', 'This board', (v) => v.scope.kind === 'board' && v.scope.boardId === id);
  }
  if (focus.areaId) {
    const id = focus.areaId;
    take('area', names.area(id) ?? id, (v) => v.scope.kind === 'area' && v.scope.areaId === id);
  }
  take('canvas', 'Canvas', (v) => v.scope.kind === 'canvas');
  take('elsewhere', 'Elsewhere', () => true);

  let next = 1;
  const out: Section[] = [];
  for (const s of sections) {
    const rows: SectionRow[] = s.views
      .filter(matches)
      .sort(byName)
      .map((view) => (next <= 9 ? { view, number: next++ } : { view }));
    if (rows.length > 0) out.push({ key: s.key, label: s.label, rows });
  }
  return out;
}

/** How long a jump's camera move takes; none with reduced motion (design call 18). */
export const VIEW_JUMP_MS = 400;

/** What a jump reads of the canvas as this viewer has it. */
export interface JumpState {
  /** A check-in walk owns the camera. */
  walking: boolean;
  /** The boards on the canvas. */
  boards: readonly { id: Id }[];
  geometry: ViewGeometry;
  screen: Screen;
  /** How many roll-up levels the canvas has (0 or absent: none): board and lane jumps then land where boards are drawn. */
  levels?: number;
  /**
   * Whether a tile of `level` replaces the board (a board tile always does; an area tile when the board sits in an area); absent, none does. A view's level that
   * would replace its own board or lane target is not pinned: a view shows its target.
   */
  replacedAt?: (level: ViewLevel, boardId: Id) => boolean;
}

/** One step of a jump, in the order they are taken. */
export type JumpStep =
  | { kind: 'boardFilter'; boardId: Id; state: FilterState }
  /** The view pins this level, before the camera moves. */
  | { kind: 'level'; level: ViewLevel }
  | { kind: 'camera'; camera: Camera }
  /** The target's board; null: the board most in view once the camera has settled (`focusTarget`). */
  | { kind: 'focus'; boardId: Id | null };

/**
 * A jump to `view`: its filter first (the board part replaces that board's filter; a part naming a board the canvas
 * lacks is skipped; a leftover cluster part is ignored; no filter leaves every filter alone), then the level when the view has one and the canvas has levels (no level leaves the pin alone; a level that
 * replaces the view's own board or lane target is dropped too), then the camera, then the focus. Null during a walk or
 * when the target is gone (design calls 4, 18, 19, 20).
 */
export function planJump(view: View | PersonalView, state: JumpState): JumpStep[] | null {
  if (state.walking) return null;
  const camera = cameraFor(
    view.target,
    state.geometry,
    state.screen,
    state.levels ? { minZoom: ROLLUP_EXIT_ZOOM } : undefined,
  );
  if (!camera) return null;
  const steps: JumpStep[] = [];
  const { filter } = view;
  if (filter) {
    const board = filter.board;
    if (board && state.boards.some((b) => b.id === board.boardId))
      steps.push({ kind: 'boardFilter', boardId: board.boardId, state: board.state });
  }
  const target = view.target;
  const boardId = target.kind === 'board' ? target.id : target.kind === 'lane' ? target.boardId : null;
  // A canvas without levels has no chip to show or clear a pin, so it takes none. A level that replaces the target's
  // board would draw its tile over the target.
  if (view.level && state.levels && !(boardId && state.replacedAt?.(view.level, boardId)))
    steps.push({ kind: 'level', level: view.level });
  steps.push({ kind: 'camera', camera }, { kind: 'focus', boardId });
  return steps;
}

// --- saving and managing views (views design, Saving and Managing) ------------------------------------------------

/** Who a new view is for: the person alone, or a scope it is shared with. */
export type ShareOption = 'personal' | ViewScope;

/**
 * The scopes a person may save the view they are looking at for, as the server will take them: Just me always; the
 * focused board with `manageBoard` on it; its area and the canvas for a canvas admin. No roles: all of them.
 */
export function shareOptions(focus: ViewFocus, roles: Roles | null): ShareOption[] {
  const canvasAdmin = managesCanvas(roles);
  const out: ShareOption[] = ['personal'];
  if (focus.boardId && boardAccess(roles, focus.boardId).canManageBoard)
    out.push({ kind: 'board', boardId: focus.boardId });
  if (canvasAdmin && focus.areaId) out.push({ kind: 'area', areaId: focus.areaId });
  if (canvasAdmin) out.push({ kind: 'canvas' });
  return out;
}

/** `Just me`, `Board "Platform"`, `Area "North"`, `Canvas`. */
export function shareLabel(option: ShareOption, names: ScopeNames): string {
  if (option === 'personal') return 'Just me';
  switch (option.kind) {
    case 'canvas':
      return 'Canvas';
    case 'board':
      return `Board "${names.board(option.boardId) ?? option.boardId}"`;
    case 'area':
      return `Area "${names.area(option.areaId) ?? option.areaId}"`;
    default:
      return 'Group';
  }
}

/** A lane of the focused board as this viewer draws it. */
export interface DrawnLane {
  id: Id;
  rect: FlowRect;
}

/** How far `p` is from `rect`: 0 inside it. */
const distance = (rect: FlowRect, p: { x: number; y: number }) =>
  Math.hypot(
    Math.max(rect.x - p.x, 0, p.x - (rect.x + rect.width)),
    Math.max(rect.y - p.y, 0, p.y - (rect.y + rect.height)),
  );

/**
 * What a new view may frame: the exact position `here` first (the default), then the focused board's lane nearest the
 * screen's centre, the focused board, fitted, and its area when it is in one.
 */
export function frameOptions(focus: ViewFocus, lanes: readonly DrawnLane[], here: ViewportTarget): ViewTarget[] {
  const out: ViewTarget[] = [here];
  const boardId = focus.boardId;
  if (!boardId) return out;
  let nearest: DrawnLane | null = null;
  for (const lane of lanes) if (!nearest || distance(lane.rect, here) < distance(nearest.rect, here)) nearest = lane;
  if (nearest) out.push({ kind: 'lane', boardId, laneId: nearest.id });
  out.push({ kind: 'board', id: boardId });
  if (focus.areaId) out.push({ kind: 'area', id: focus.areaId });
  return out;
}

/** `Exact position`, `Lane "Now"`, `Board "Platform"`, `Area "North"`. */
export function frameLabel(target: ViewTarget, names: ScopeNames, laneTitle: (laneId: Id) => string | undefined) {
  switch (target.kind) {
    case 'viewport':
      return 'Exact position';
    case 'lane':
      return `Lane "${laneTitle(target.laneId) ?? target.laneId}"`;
    case 'board':
      return `Board "${names.board(target.id) ?? target.id}"`;
    case 'area':
      return `Area "${names.area(target.id) ?? target.id}"`;
  }
}

/** Where the person is looking, and the filters a view would take, read at the moment they are needed. */
export interface ViewCapture {
  viewport: ViewportTarget;
  /** The focused board's filter; null without a focused board. */
  filter: ViewFilter | null;
  /** The level shown (the pin when one is set, else the zoom's own); absent on a canvas without levels. */
  level?: ViewLevel;
}

/** The filter a view takes: the focused board's whole filter. */
export function captureFilter(board: { boardId: Id; state: FilterState } | null): ViewFilter | null {
  return board ? { board: { boardId: board.boardId, state: normalizeFilter(board.state) } } : null;
}

export type ViewPatch = Partial<Pick<View, 'name' | 'target' | 'filter' | 'level'>>;

/**
 * "Update to current" re-captures the frame kind a view already has: an exact position takes the current one; a framing
 * target stays. The filter is re-captured when the view has one (it was saved with Include filters), and so is the level
 * (the one shown now). Null when there is nothing to re-capture: a framing target with neither.
 */
export function updateToCurrent(view: Pick<View, 'target' | 'filter' | 'level'>, now: ViewCapture): ViewPatch | null {
  const patch: ViewPatch = {};
  if (view.target.kind === 'viewport') patch.target = now.viewport;
  if (view.filter) patch.filter = now.filter;
  if (view.level && now.level) patch.level = now.level;
  return Object.keys(patch).length > 0 ? patch : null;
}
